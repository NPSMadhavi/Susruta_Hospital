import { Router } from "express";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { z } from "zod";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  db,
  appointmentsTable,
  offlineQrTokensTable,
  patientsTable,
  prescriptionsTable,
  siteSettingsTable,
} from "@workspace/db";
import { verifyRecaptcha } from "../lib/recaptcha";
import {
  INHOUSE_ADMIN_COOKIE,
  INHOUSE_ADMIN_SESSION_DAYS,
  checkInHouseLoginRateLimit,
  clearInHouseLoginAttempts,
  createInHouseAdminSession,
  deleteInHouseAdminSession,
  getInHouseClientIp,
  recordInHouseLoginAttempt,
  requireInHouseAdmin,
  verifyInHouseAdminSession,
} from "../lib/inhouse-admin-auth";
import { findExistingPatientByPhoneOrEmail, searchPatients } from "../lib/patient-id";
import { formatToken } from "../lib/token-utils";
import { sendAppointmentRescheduleEmail } from "../lib/email";
import { getFrontendUrl, notifyPatientAppointmentUpdated } from "./patient";
import {
  MAX_ACTIVE_QUEUE_PER_SESSION,
  allocateQueuePosition,
  allocateSessionToken,
  getFullAppointment,
  handleOfflineRegister,
  isMorningSessionEnded,
  notifyAdminAppointmentUpdated,
  promoteNextInSessionQueue,
  serializeAppt,
} from "./appointments";
import {
  addInhouseAdminSseClient,
  broadcastAppointmentUpdated,
  broadcastInHouseQueueUpdated,
} from "../lib/appointmentSse";

function todayIST(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

const ALLOWED_STATUSES = [
  "pending",
  "confirmed",
  "arrived",
  "in_queue",
  "in_progress",
  "completed",
  "cancelled",
] as const;

const UpdateStatusBody = z.object({
  status: z.enum(ALLOWED_STATUSES),
});

const router = Router();

// ── POST /api/inhouse-admin/login ────────────────────────────
router.post("/login", verifyRecaptcha("inhouse_admin_login"), async (req, res) => {
  const clientIp = getInHouseClientIp(req);
  const limit = checkInHouseLoginRateLimit(clientIp);
  if (!limit.allowed) {
    res.status(429).json({
      ok: false,
      error: "too_many_requests",
      message: `Too many login attempts. Please try again in ${Math.max(1, Math.ceil(limit.retryAfterSec / 60))} minute(s).`,
    });
    return;
  }

  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const { password } = body || {};
    if (!password || typeof password !== "string") {
      res.status(400).json({ ok: false, error: "password_required", message: "Password is required." });
      return;
    }

    const [settings] = await db.select().from(siteSettingsTable);
    if (!settings?.inhouseAdminPasswordHash) {
      res.json({
        ok: false,
        error: "not_configured",
        message: "In-House Admin portal is not yet configured. Ask the admin to set the password in Settings.",
      });
      return;
    }

    const ok = await bcrypt.compare(password, settings.inhouseAdminPasswordHash);
    if (!ok) {
      recordInHouseLoginAttempt(clientIp);
      res.json({ ok: false, error: "invalid_password", message: "Incorrect password." });
      return;
    }

    clearInHouseLoginAttempts(clientIp);
    const token = await createInHouseAdminSession();
    res.cookie(INHOUSE_ADMIN_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: INHOUSE_ADMIN_SESSION_DAYS * 24 * 60 * 60 * 1000,
    });
    res.json({ ok: true, success: true });
  } catch (err: any) {
    console.error("[In-House Admin Login Error]:", err);
    res.status(500).json({
      error: "login_error",
      message: err?.message || "An unexpected error occurred during login.",
    });
  }
});

// ── POST /api/inhouse-admin/logout ───────────────────────────
router.post("/logout", async (req, res) => {
  const token = req.cookies?.[INHOUSE_ADMIN_COOKIE];
  if (token) {
    await deleteInHouseAdminSession(token);
  }
  res.clearCookie(INHOUSE_ADMIN_COOKIE);
  res.json({ ok: true });
});

// ── GET /api/inhouse-admin/me ────────────────────────────────
router.get("/me", async (req, res) => {
  const token = req.cookies?.[INHOUSE_ADMIN_COOKIE];
  if (!token) {
    res.json(null);
    return;
  }
  const valid = await verifyInHouseAdminSession(token);
  if (!valid) {
    res.clearCookie(INHOUSE_ADMIN_COOKIE);
    res.json(null);
    return;
  }
  res.json({ name: "In-House Admin", role: "inhouse_admin" });
});

// ── GET /api/inhouse-admin/dashboard (Protected) ─────────────
router.get("/dashboard", requireInHouseAdmin, async (_req, res) => {
  res.json({ ok: true, role: "inhouse_admin", today: todayIST() });
});

// ── GET /api/inhouse-admin/appointments/stream (SSE) ─────────
router.get("/appointments/stream", requireInHouseAdmin, (_req, res) => {
  addInhouseAdminSseClient(res);
  res.write(": connected\n\n");
});

async function fetchSerializedAppointments(whereClause: any, orderByClauses: any[], req: any) {
  const appts = await db
    .select({
      id: appointmentsTable.id,
      patientName: appointmentsTable.patientName,
      patientPhone: appointmentsTable.patientPhone,
      patientEmail: appointmentsTable.patientEmail,
      patientId: appointmentsTable.patientId,
      date: appointmentsTable.date,
      timeSlot: appointmentsTable.timeSlot,
      reason: appointmentsTable.reason,
      status: appointmentsTable.status,
      notes: appointmentsTable.notes,
      arrivedAt: appointmentsTable.arrivedAt,
      paymentStatus: appointmentsTable.paymentStatus,
      paymentMode: appointmentsTable.paymentMode,
      paymentThrough: appointmentsTable.paymentThrough,
      paymentAmount: appointmentsTable.paymentAmount,
      paidAt: appointmentsTable.paidAt,
      queueEnteredAt: appointmentsTable.queueEnteredAt,
      queuePosition: appointmentsTable.queuePosition,
      sentToDoctorAt: appointmentsTable.sentToDoctorAt,
      completedAt: appointmentsTable.completedAt,
      cancelledAt: appointmentsTable.cancelledAt,
      rescheduleDates: appointmentsTable.rescheduleDates,
      rescheduleChosen: appointmentsTable.rescheduleChosen,
      followUpDate: appointmentsTable.followUpDate,
      followUpConfirmed: appointmentsTable.followUpConfirmed,
      createdAt: appointmentsTable.createdAt,
      schedulingType: appointmentsTable.schedulingType,
      sessionName: appointmentsTable.sessionName,
      tokenNumber: appointmentsTable.tokenNumber,
      tokenStatus: appointmentsTable.tokenStatus,
      patientCode: patientsTable.patientCode,
      age: patientsTable.age,
      gender: patientsTable.gender,
      address: patientsTable.address,
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .where(whereClause)
    .orderBy(...orderByClauses);

  for (const a of appts) {
    if (!a.patientCode) {
      const existing = await findExistingPatientByPhoneOrEmail(a.patientPhone, a.patientEmail);
      if (existing) {
        a.patientCode = existing.patientCode;
        if (a.age === null) a.age = existing.age;
        if (!a.gender) a.gender = existing.gender;
        if (!a.address) a.address = existing.address;
        if (!a.patientId) {
          db.update(appointmentsTable)
            .set({ patientId: existing.id })
            .where(eq(appointmentsTable.id, a.id))
            .catch(() => {});
        }
      }
    }
  }

  const apptIds = appts.map((a) => a.id).filter(Boolean);
  const qrRecords =
    apptIds.length > 0
      ? await db
          .select()
          .from(offlineQrTokensTable)
          .where(inArray(offlineQrTokensTable.appointmentId, apptIds))
          .orderBy(desc(offlineQrTokensTable.id))
      : [];

  const tokenMap = new Map<number, string>();
  for (const qr of qrRecords) {
    if (!tokenMap.has(qr.appointmentId)) {
      tokenMap.set(qr.appointmentId, qr.token);
    }
  }

  const frontendUrl = getFrontendUrl(req);
  return Promise.all(
    appts.map(async (a) => {
      let uploadToken = tokenMap.get(a.id) || null;
      if (!uploadToken && a.notes && typeof a.notes === "string" && a.notes.includes("uploadToken")) {
        try {
          const parsed = JSON.parse(a.notes);
          if (parsed.uploadToken && typeof parsed.uploadToken === "string") {
            const tok: string = parsed.uploadToken;
            uploadToken = tok;
            if (a.patientId) {
              const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
              await db
                .insert(offlineQrTokensTable)
                .values({
                  token: tok,
                  patientId: a.patientId,
                  appointmentId: a.id,
                  expiresAt,
                })
                .onConflictDoNothing()
                .catch(() => {});
            }
          }
        } catch {}
      }

      if (!uploadToken && a.patientId) {
        uploadToken = randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        try {
          await db
            .insert(offlineQrTokensTable)
            .values({
              token: uploadToken,
              patientId: a.patientId,
              appointmentId: a.id,
              expiresAt,
            })
            .onConflictDoNothing();
        } catch {}
      }

      const uploadUrl = uploadToken
        ? `${frontendUrl}/portal/document-upload?token=${uploadToken}`
        : null;
      const base = serializeAppt(a, uploadToken, uploadUrl);
      return {
        ...base,
        status: base.status === "confirmed" ? "pending" : base.status,
        age: a.age ?? null,
        gender: a.gender ?? null,
        address: a.address ?? null,
      };
    })
  );
}

// ── GET /api/inhouse-admin/appointments (Date-filtered, defaults to today) ──
router.get("/appointments", requireInHouseAdmin, async (req, res) => {
  try {
    const today = todayIST();
    const rawDate = req.query.date ? String(req.query.date).trim() : today;
    const isAllDates = rawDate === "all";
    const targetDate = !isAllDates && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;

    const whereClause = isAllDates
      ? eq(appointmentsTable.deleteColumn, 0)
      : and(eq(appointmentsTable.deleteColumn, 0), eq(appointmentsTable.date, targetDate));

    const orderClauses = isAllDates
      ? [
          asc(appointmentsTable.date),
          sql`CASE WHEN ${appointmentsTable.rescheduleChosen} = 'priority' THEN 0 ELSE 1 END ASC`,
          sql`${appointmentsTable.queuePosition} ASC NULLS LAST`,
          sql`${appointmentsTable.queueEnteredAt} ASC NULLS LAST`,
          sql`${appointmentsTable.tokenNumber} ASC NULLS LAST`,
          asc(appointmentsTable.createdAt),
          asc(appointmentsTable.id),
        ]
      : [
          sql`CASE WHEN ${appointmentsTable.rescheduleChosen} = 'priority' THEN 0 ELSE 1 END ASC`,
          sql`${appointmentsTable.queuePosition} ASC NULLS LAST`,
          sql`${appointmentsTable.queueEnteredAt} ASC NULLS LAST`,
          sql`${appointmentsTable.tokenNumber} ASC NULLS LAST`,
          asc(appointmentsTable.createdAt),
          asc(appointmentsTable.id),
        ];

    if (!isAllDates && targetDate === today) {
      await db.transaction(async (tx) => {
        await promoteNextInSessionQueue(tx, today, "morning");
        await promoteNextInSessionQueue(tx, today, "evening");
      });
    }

    const eveningQueueActive = isAllDates
      ? await isMorningSessionEnded(db, today)
      : await isMorningSessionEnded(db, targetDate);

    const serializedList = await fetchSerializedAppointments(whereClause, orderClauses, req);

    res.json({
      date: isAllDates ? "all" : targetDate,
      today,
      eveningQueueActive,
      totalCount: serializedList.length,
      appointments: serializedList,
    });
  } catch (err: any) {
    console.error("[In-House Admin Appointments Error]:", err);
    res.status(500).json({
      error: "fetch_error",
      message: err?.message || "Failed to fetch appointments.",
    });
  }
});

// ── GET /api/inhouse-admin/appointments/today ────────────────
router.get("/appointments/today", requireInHouseAdmin, async (req, res) => {
  try {
    const today = todayIST();
    await db.transaction(async (tx) => {
      await promoteNextInSessionQueue(tx, today, "morning");
      await promoteNextInSessionQueue(tx, today, "evening");
    });
    const eveningQueueActive = await isMorningSessionEnded(db, today);

    const serializedList = await fetchSerializedAppointments(
      and(eq(appointmentsTable.deleteColumn, 0), eq(appointmentsTable.date, today)),
      [
        sql`CASE WHEN ${appointmentsTable.rescheduleChosen} = 'priority' THEN 0 ELSE 1 END ASC`,
        sql`${appointmentsTable.queuePosition} ASC NULLS LAST`,
        sql`${appointmentsTable.queueEnteredAt} ASC NULLS LAST`,
        sql`${appointmentsTable.tokenNumber} ASC NULLS LAST`,
        asc(appointmentsTable.createdAt),
        asc(appointmentsTable.id),
      ],
      req
    );

    res.json({
      date: today,
      eveningQueueActive,
      totalCount: serializedList.length,
      appointments: serializedList,
    });
  } catch (err: any) {
    console.error("[In-House Admin Today Appointments Error]:", err);
    res.status(500).json({
      error: "fetch_error",
      message: err?.message || "Failed to fetch today's appointments.",
    });
  }
});

// ── GET /api/inhouse-admin/appointments/upcoming ─────────────
router.get("/appointments/upcoming", requireInHouseAdmin, async (req, res) => {
  try {
    const today = todayIST();
    const serializedList = await fetchSerializedAppointments(
      and(eq(appointmentsTable.deleteColumn, 0), gt(appointmentsTable.date, today)),
      [asc(appointmentsTable.date), asc(appointmentsTable.createdAt), asc(appointmentsTable.id)],
      req
    );

    res.json({
      today,
      totalCount: serializedList.length,
      appointments: serializedList,
    });
  } catch (err: any) {
    console.error("[In-House Admin Upcoming Appointments Error]:", err);
    res.status(500).json({
      error: "fetch_error",
      message: err?.message || "Failed to fetch upcoming appointments.",
    });
  }
});

// ── GET /api/inhouse-admin/appointments/:id ──────────────────
router.get("/appointments/:id", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const serialized = await getFullAppointment(id, req);
  if (!serialized) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json(serialized);
});

// ── PATCH /api/inhouse-admin/appointments/:id/status ─────────
router.patch("/appointments/:id/status", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const parsed = UpdateStatusBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: parsed.error.message });
    return;
  }

  const [existing] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (!existing) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const nextStatus = parsed.data.status;
  const updates: Record<string, unknown> = { status: nextStatus };
  if (nextStatus === "arrived" && !existing.arrivedAt) {
    updates.arrivedAt = new Date();
  }
  if (existing.schedulingType === "TOKEN_BASED") {
    if (nextStatus === "in_progress") updates.tokenStatus = "called";
    else if (nextStatus === "completed") updates.tokenStatus = "completed";
    else if (["pending", "confirmed", "arrived", "in_queue"].includes(nextStatus)) {
      updates.tokenStatus = "waiting";
    }
  }

  const [updated] = await db
    .update(appointmentsTable)
    .set(updates)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── PATCH /api/inhouse-admin/appointments/:id/arrive ─────────
router.patch("/appointments/:id/arrive", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.status === "arrived") {
      return { alreadyArrived: true, updated: appt };
    }
    if (!["pending", "confirmed"].includes(appt.status)) {
      return {
        errorStatus: 400 as const,
        error: "invalid_status",
        message: `Cannot mark appointment as Arrived from status "${appt.status}".`,
      };
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        arrivedAt: appt.arrivedAt ?? new Date(),
        status: "arrived",
      })
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
      .returning();

    return { alreadyArrived: false, updated };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (!result.alreadyArrived && result.updated) {
    if (result.updated.patientId) {
      notifyPatientAppointmentUpdated(result.updated.patientId);
    }
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: "arrived" });
    notifyAdminAppointmentUpdated({ id: result.updated.id, status: "arrived" });
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── POST /api/inhouse-admin/appointments/bulk-reschedule ─────
router.post("/appointments/bulk-reschedule", requireInHouseAdmin, async (req, res) => {
  const { appointmentIds, date, sessionName, timeSlot } = req.body || {};
  if (!Array.isArray(appointmentIds) || appointmentIds.length === 0) {
    res.status(400).json({ error: "missing_ids", message: "Select at least one pending appointment to reschedule." });
    return;
  }
  const ids = appointmentIds.map((x: any) => parseInt(String(x), 10)).filter((n: number) => !isNaN(n) && n > 0);
  if (ids.length === 0) {
    res.status(400).json({ error: "invalid_ids", message: "Invalid appointment IDs." });
    return;
  }
  if (!date || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "invalid_date", message: "Valid target date (YYYY-MM-DD) is required." });
    return;
  }
  const today = todayIST();
  if (date < today) {
    res.status(400).json({ error: "past_date", message: "Cannot reschedule to a past date." });
    return;
  }

  const normalizedSession = sessionName === "evening" ? "evening" : "morning";
  const resolvedTimeSlot =
    typeof timeSlot === "string" && timeSlot.trim()
      ? timeSlot.trim()
      : normalizedSession === "morning"
      ? "10:00 AM – 01:30 PM"
      : "06:00 PM – 10:00 PM";

  const updatedList = await db.transaction(async (tx) => {
    const idListSql = sql.join(ids.map((n: number) => sql`${n}`), sql`, `);
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id IN (${idListSql}) AND delete_column = 0 FOR UPDATE`);
    const existingRows = await tx
      .select()
      .from(appointmentsTable)
      .where(and(inArray(appointmentsTable.id, ids), eq(appointmentsTable.deleteColumn, 0)));

    const results = [];
    for (const appt of existingRows) {
      if (!["pending", "confirmed"].includes(appt.status)) continue;
      let notesObj: Record<string, any> = {};
      if (appt.notes) {
        try {
          notesObj = JSON.parse(appt.notes);
        } catch {}
      }
      notesObj.sessionName = normalizedSession;

      const [updated] = await tx
        .update(appointmentsTable)
        .set({
          date,
          sessionName: normalizedSession,
          timeSlot: resolvedTimeSlot,
          status: "pending",
          rescheduleChosen: "priority",
          arrivedAt: null,
          queueEnteredAt: null,
          queuePosition: null,
          notes: JSON.stringify(notesObj),
        })
        .where(eq(appointmentsTable.id, appt.id))
        .returning();

      if (updated) results.push(updated);
    }
    return results;
  });

  if (updatedList.length === 0) {
    res.status(400).json({ error: "no_eligible", message: "No eligible pending appointments were rescheduled." });
    return;
  }

  for (const u of updatedList) {
    if (u.patientId) {
      notifyPatientAppointmentUpdated(u.patientId);
    }
    broadcastInHouseQueueUpdated({ id: u.id, status: u.status });
    notifyAdminAppointmentUpdated({ id: u.id, status: u.status });
  }

  res.json({ ok: true, count: updatedList.length, date, sessionName: normalizedSession });
});

// ── PATCH /api/inhouse-admin/appointments/:id/reschedule ─────
router.patch("/appointments/:id/reschedule", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const { option1, option2, dates } = req.body || {};
  let formattedDates: Array<{ date: string; time: string }> = [];
  if (option1 && option2 && option1.date && option1.time && option2.date && option2.time) {
    formattedDates = [
      { date: String(option1.date).slice(0, 10), time: String(option1.time).trim() },
      { date: String(option2.date).slice(0, 10), time: String(option2.time).trim() },
    ];
  } else if (Array.isArray(dates) && dates.length >= 2) {
    formattedDates = dates.slice(0, 2).map((d: any) => ({
      date: String(d?.date || "").slice(0, 10),
      time: String(d?.time || "").trim(),
    }));
  }

  if (
    formattedDates.length < 2 ||
    !formattedDates[0].date ||
    !formattedDates[0].time ||
    !formattedDates[1].date ||
    !formattedDates[1].time
  ) {
    res.status(400).json({ error: "invalid_dates", message: "Option 1 and Option 2 dates and times are required." });
    return;
  }

  const today = todayIST();
  if (formattedDates[0].date < today || formattedDates[1].date < today) {
    res.status(400).json({ error: "past_date", message: "Past dates are not allowed. Please choose upcoming dates." });
    return;
  }

  const normTime1 = formattedDates[0].time.toLowerCase().replace(/[\s–-]+/g, "");
  const normTime2 = formattedDates[1].time.toLowerCase().replace(/[\s–-]+/g, "");
  if (formattedDates[0].date === formattedDates[1].date && normTime1 === normTime2) {
    res.status(400).json({ error: "duplicate_options", message: "Option 1 and Option 2 cannot have the same date and time range." });
    return;
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (!["pending", "confirmed"].includes(appt.status)) {
      return {
        errorStatus: 400 as const,
        error: "invalid_status",
        message: `Only Pending appointments can be rescheduled (current status: ${appt.status}).`,
      };
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        rescheduleDates: JSON.stringify(formattedDates),
        rescheduleChosen: null,
        status: "reschedule_proposed",
      })
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
      .returning();

    return { existingAppt: appt, updated };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (result.updated) {
    if (result.updated.patientId) {
      notifyPatientAppointmentUpdated(result.updated.patientId);
    }
    try {
      let recipientEmail = result.updated.patientEmail;
      if (!recipientEmail && result.updated.patientId) {
        const [p] = await db
          .select({ email: patientsTable.email })
          .from(patientsTable)
          .where(eq(patientsTable.id, result.updated.patientId));
        recipientEmail = p?.email || null;
      }
      if (recipientEmail && recipientEmail.includes("@")) {
        await sendAppointmentRescheduleEmail({
          to: recipientEmail,
          patientName: result.updated.patientName,
          type: "offline",
          originalDate: result.existingAppt.date,
          originalTimeSlot: result.existingAppt.timeSlot,
          options: formattedDates,
        });
      }
    } catch (emailErr) {
      console.error("[email] Failed to send reschedule notification email:", emailErr);
    }
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: result.updated.status });
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

function resolveSessionKey(appt: { sessionName: string | null; timeSlot: string }): string {
  if (appt.sessionName === "morning" || appt.sessionName === "evening") {
    return appt.sessionName;
  }
  const ts = (appt.timeSlot || "").toLowerCase();
  if (ts.includes("evening") || ts.includes("6 pm") || ts.includes("4 pm") || ts.includes("5 pm")) {
    return "evening";
  }
  return "morning";
}

// ── PATCH /api/inhouse-admin/appointments/:id/pay ────────────
router.patch("/appointments/:id/pay", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const { mode, amount } = req.body || {};
  if (!["cash", "upi"].includes(mode)) {
    res.status(400).json({ error: "invalid_mode", message: "mode must be cash or upi" });
    return;
  }

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
      const [appt] = await tx
        .select()
        .from(appointmentsTable)
        .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

      if (!appt) {
        return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
      }
      if (appt.status === "cancelled") {
        return { errorStatus: 400 as const, error: "invalid_status", message: "Cannot record payment for a cancelled appointment." };
      }
      if (appt.status === "completed") {
        return { errorStatus: 400 as const, error: "invalid_status", message: "Appointment is already completed." };
      }

      // Idempotent guard: never create duplicate payment records or re-transition
      if (appt.paymentStatus === "paid") {
        return { alreadyPaid: true, updated: appt };
      }

      let notesObj: any = {};
      if (appt.notes) {
        try {
          notesObj = JSON.parse(appt.notes);
        } catch {}
      }

      const sessionKey = resolveSessionKey(appt) as "morning" | "evening";
      let tokenNumber = appt.tokenNumber ?? null;
      let token = tokenNumber ? formatToken(tokenNumber) : (notesObj.token ? formatToken(notesObj.token) : "");

      // Generate a unique token ONLY after successful payment, and never generate duplicates
      if (!tokenNumber) {
        const allocated = await allocateSessionToken(tx, appt.date, sessionKey, 999);
        tokenNumber = allocated.tokenNumber;
        token = allocated.tokenStr;
      }

      notesObj.token = token;
      notesObj.tokenNumber = tokenNumber;
      const resolvedAmount = Number(amount) || appt.paymentAmount || Number(notesObj.amount) || 200;
      notesObj.amount = resolvedAmount;
      notesObj.paymentMode = mode;
      notesObj.paymentThrough = mode === "cash" ? "Cash" : "UPI";

      const nowTs = new Date();
      const today = todayIST();
      const isTodayOrPastAppt = appt.date <= today;
      const canQueueNow =
        isTodayOrPastAppt &&
        (sessionKey === "morning" || (await isMorningSessionEnded(tx, appt.date)));

      // Morning (or Evening after Morning end time) -> Paid + Arrived -> promote up to 3;
      // Evening before Morning end time (or Advance future) -> Paid + Pending
      const initialPaidStatus = canQueueNow ? "arrived" : "pending";

      const [paidRow] = await tx
        .update(appointmentsTable)
        .set({
          paymentStatus: "paid",
          paymentMode: mode,
          paymentThrough: mode === "cash" ? "Cash" : "UPI",
          paymentAmount: resolvedAmount,
          paidAt: nowTs,
          tokenNumber,
          status: initialPaidStatus,
          ...(canQueueNow
            ? {
                arrivedAt: appt.arrivedAt ?? nowTs,
                tokenStatus: "waiting",
              }
            : {
                arrivedAt: null,
                queueEnteredAt: null,
                queuePosition: null,
                tokenStatus: "waiting",
              }),
          notes: JSON.stringify(notesObj),
        })
        .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
        .returning();

      let updated = paidRow;
      if (canQueueNow && paidRow) {
        const promoted = await promoteNextInSessionQueue(tx, appt.date, sessionKey);
        const match = promoted.find((p) => p.id === paidRow.id);
        if (match) updated = match;
      }

      return { alreadyPaid: false, updated };
    });

    if ("errorStatus" in result && result.errorStatus) {
      res.status(result.errorStatus).json({ error: result.error, message: result.message });
      return;
    }

    if (!result.alreadyPaid && result.updated) {
      if (result.updated.patientId) {
        notifyPatientAppointmentUpdated(result.updated.patientId);
      }
      broadcastInHouseQueueUpdated({
        id: result.updated.id,
        status: result.updated.status,
        paymentStatus: result.updated.paymentStatus,
      });
      notifyAdminAppointmentUpdated({
        id: result.updated.id,
        status: result.updated.status,
        paymentStatus: result.updated.paymentStatus,
      });
    }

    const serialized = await getFullAppointment(id, req);
    res.json(serialized);
  } catch (err: any) {
    console.error("[In-House Admin Pay Error]:", err);
    res.status(500).json({ error: "pay_error", message: err?.message || "Failed to record payment." });
  }
});

// ── PATCH /api/inhouse-admin/appointments/:id/confirm ────────
router.patch("/appointments/:id/confirm", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    if (appt.status === "cancelled" || appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: `Cannot confirm a ${appt.status} appointment.` };
    }
    if (appt.status === "confirmed") {
      return { alreadyConfirmed: true, updated: appt };
    }
    if (appt.status !== "pending") {
      return { errorStatus: 400 as const, error: "invalid_status", message: `Cannot confirm appointment from status "${appt.status}".` };
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({ status: "confirmed" })
      .where(eq(appointmentsTable.id, id))
      .returning();

    return { alreadyConfirmed: false, updated };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (!result.alreadyConfirmed && result.updated) {
    if (result.updated.patientId) notifyPatientAppointmentUpdated(result.updated.patientId);
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: result.updated.status });
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── PATCH /api/inhouse-admin/appointments/:id/add-to-queue ───
router.patch("/appointments/:id/add-to-queue", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const today = todayIST();
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date > today) {
      return { errorStatus: 400 as const, error: "future_appointment", message: "Future appointments cannot be added to today's queue before their appointment date." };
    }
    if (appt.status === "cancelled" || appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: `Cannot add a ${appt.status} appointment to the queue.` };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "already_in_progress", message: "Patient is already in consultation with the doctor." };
    }
    if (appt.paymentStatus !== "paid") {
      return { errorStatus: 400 as const, error: "payment_required", message: "Payment must be completed before adding the patient to the queue." };
    }
    if (appt.status === "in_queue") {
      return { alreadyQueued: true, updated: appt };
    }

    const nowTs = new Date();
    const sessionKey = resolveSessionKey(appt) as "morning" | "evening";

    // Lock date queue and enforce Morning-first priority + max 3 active patients in queue
    const lockKey = `queue_date_${appt.date}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
    const sameDateRows = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.date, appt.date), eq(appointmentsTable.deleteColumn, 0)));

    if (sessionKey === "evening" && !(await isMorningSessionEnded(tx, appt.date))) {
      return {
        errorStatus: 409 as const,
        error: "morning_session_active",
        message: "Evening session queue activates automatically after the Morning session end time.",
      };
    }

    const activeInSessionQueue = sameDateRows.filter(
      (r) => resolveSessionKey(r) === sessionKey && r.status === "in_queue"
    ).length;

    if (activeInSessionQueue >= MAX_ACTIVE_QUEUE_PER_SESSION) {
      return {
        errorStatus: 409 as const,
        error: "queue_full",
        message: `Maximum ${MAX_ACTIVE_QUEUE_PER_SESSION} patients are already In Queue for the ${sessionKey} session. Send a patient to the doctor first.`,
      };
    }

    const queuePos = appt.queuePosition ?? (await allocateQueuePosition(tx, appt.date, sessionKey));

    let notesObj: any = {};
    if (appt.notes) {
      try {
        notesObj = JSON.parse(appt.notes);
      } catch {}
    }
    let tokenNumber = appt.tokenNumber ?? null;
    if (!tokenNumber) {
      const allocated = await allocateSessionToken(tx, appt.date, sessionKey, 999);
      tokenNumber = allocated.tokenNumber;
      notesObj.token = allocated.tokenStr;
      notesObj.tokenNumber = allocated.tokenNumber;
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "in_queue",
        tokenStatus: "waiting",
        tokenNumber,
        notes: JSON.stringify(notesObj),
        arrivedAt: appt.arrivedAt ?? nowTs,
        queueEnteredAt: appt.queueEnteredAt ?? nowTs,
        queuePosition: queuePos,
      })
      .where(eq(appointmentsTable.id, id))
      .returning();

    return { alreadyQueued: false, updated };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (!result.alreadyQueued && result.updated) {
    if (result.updated.patientId) notifyPatientAppointmentUpdated(result.updated.patientId);
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: result.updated.status });
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── PATCH /api/inhouse-admin/appointments/:id/send-to-doctor ─
router.patch("/appointments/:id/send-to-doctor", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const today = todayIST();
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date > today) {
      return { errorStatus: 400 as const, error: "future_appointment", message: "Cannot send a future appointment to the doctor before its appointment date." };
    }
    if (appt.paymentStatus !== "paid") {
      return { errorStatus: 400 as const, error: "payment_required", message: "Payment must be completed before sending the patient to the doctor." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "already_in_progress", message: "This patient has already been sent to the doctor." };
    }
    if (appt.status !== "in_queue") {
      return { errorStatus: 400 as const, error: "not_in_queue", message: "Patient must be In Queue before sending to the doctor." };
    }

    const nowTs = new Date();
    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "in_progress",
        tokenStatus: "called",
        sentToDoctorAt: nowTs,
      })
      .where(eq(appointmentsTable.id, id))
      .returning();

    const sessionKey = resolveSessionKey(appt) as "morning" | "evening";
    const promoted = await promoteNextInSessionQueue(tx, appt.date, sessionKey);

    return { updated, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (result.updated) {
    if (result.updated.patientId) notifyPatientAppointmentUpdated(result.updated.patientId);
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: "in_progress" });
    notifyAdminAppointmentUpdated({ id: result.updated.id, status: "in_progress" });
    broadcastAppointmentUpdated({
      id: result.updated.id,
      status: "in_progress",
      tokenStatus: result.updated.tokenStatus,
      tokenNumber: result.updated.tokenNumber,
      sessionName: result.updated.sessionName,
      schedulingType: result.updated.schedulingType,
    });
    for (const p of result.promoted || []) {
      if (p.patientId) notifyPatientAppointmentUpdated(p.patientId);
      broadcastInHouseQueueUpdated({ id: p.id, status: p.status });
      notifyAdminAppointmentUpdated({ id: p.id, status: p.status });
    }
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── PATCH /api/inhouse-admin/appointments/:id/cancel ─────────
router.patch("/appointments/:id/cancel", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "cancelled") {
      return { alreadyCancelled: true, updated: appt };
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
      })
      .where(eq(appointmentsTable.id, id))
      .returning();

    const promotedMorning = await promoteNextInSessionQueue(tx, appt.date, "morning");
    const promotedEvening = await promoteNextInSessionQueue(tx, appt.date, "evening");
    const promoted = [...promotedMorning, ...promotedEvening];

    return { alreadyCancelled: false, updated, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  if (!result.alreadyCancelled && result.updated) {
    if (result.updated.patientId) notifyPatientAppointmentUpdated(result.updated.patientId);
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: "cancelled" });
    notifyAdminAppointmentUpdated({ id: result.updated.id, status: "cancelled" });
    broadcastAppointmentUpdated({ id: result.updated.id, status: "cancelled" });
    for (const p of result.promoted || []) {
      if (p.patientId) notifyPatientAppointmentUpdated(p.patientId);
      broadcastInHouseQueueUpdated({ id: p.id, status: p.status });
      notifyAdminAppointmentUpdated({ id: p.id, status: p.status });
    }
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── DELETE /api/inhouse-admin/appointments/:id ───────────────
router.delete("/appointments/:id", requireInHouseAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  const [appt] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (!appt) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  await db
    .update(prescriptionsTable)
    .set({ deleteColumn: 1 })
    .where(and(eq(prescriptionsTable.appointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));
  await db
    .update(appointmentsTable)
    .set({ deleteColumn: 1 })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (appt.patientId) {
    notifyPatientAppointmentUpdated(appt.patientId);
  }
  res.status(204).send();
});

// ── POST /api/inhouse-admin/appointments/offline ─────────────
router.post("/appointments/offline", requireInHouseAdmin, handleOfflineRegister);

// ── GET /api/inhouse-admin/patients/search ───────────────────
router.get("/patients/search", requireInHouseAdmin, async (req, res) => {
  const query = req.query.query ? String(req.query.query).trim() : "";
  if (!query) {
    res.json([]);
    return;
  }
  try {
    const results = await searchPatients(query);
    res.json(results);
  } catch (err: any) {
    console.error("[In-House Admin Patient Search Error]:", err);
    res.status(500).json({ error: "search_error", message: "Failed to search patients." });
  }
});

export default router;
