import { Router } from "express";
import {
  db, onlineAppointmentsTable, onlineSlotsTable, onlineSlotSessionsTable,
  prescriptionsTable, patientsTable, siteSettingsTable, patientDocumentsTable,
} from "@workspace/db";
import { eq, and, desc, asc, ne, or, inArray, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { requirePatient } from "../lib/patient-auth";
import { requireAdmin } from "../lib/auth";
import { requireDoctor } from "../lib/doctor-auth";
import { sendAppointmentAckEmail, sendAppointmentRescheduleEmail, sendOnlineRescheduleConfirmedEmail } from "../lib/email";
import type { DocumentFile } from "@workspace/db";
import { notifyPatientJoinEnabled, notifyPatientSessionEnded, notifyPatientPermissionRequest, notifyPatientAppointmentUpdated } from "./patient";
import { notifyGuestsJoinEnabled, notifyGuestsSessionEnded } from "../lib/guestSse";
import { roomService, makeRoomName, createGuestToken } from "./livekit";
import { broadcastNewOnlineAppointment, broadcastAppointmentUpdated, broadcastPermissionUpdate, addAppointmentSseClient } from "../lib/appointmentSse";
import { setPermission, getPermissions } from "../lib/permissionStore";
import { notifyAdminCallEnded, notifyAdminNewOnlineAppointment } from "./appointments";
import { extractClinicalNotes } from "./doctor";
import { resolvePrescriptionMedicines } from "../lib/prescription-medicine-resolver";
import { invalidateCachedPrescriptionPdf } from "../lib/prescription-service";
import { formatToken } from "../lib/token-utils";

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

const router = Router();

// ── POST /api/online-appointments — Patient books a slot or token ──────
const BookBody = z.object({
  slotId: z.number().int().optional(),
  sessionId: z.number().int().optional(),
  date: z.string().optional(),
  sessionName: z.string().optional(),
  reason: z.string().optional(),
  documents: z.array(z.object({
    name: z.string(),
    objectPath: z.string(),
    contentType: z.string(),
    size: z.number(),
  })).default([]),
});

router.post("/", requirePatient, async (req: any, res) => {
  const patient = req.patient;

  let [settings] = await db.select().from(siteSettingsTable);
  if (settings && settings.appointmentBookingEnabled === false) {
    res.status(403).json({ error: "online_booking_disabled", message: "Online booking is currently disabled." });
    return;
  }

  const parsed = BookBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", issues: parsed.error.issues });
    return;
  }

  const { slotId, sessionId, date, sessionName, reason, documents } = parsed.data;

  // Check if slotId corresponds to a slot
  let slot: any = null;
  let slotSession: any = null;
  if (slotId) {
    const [foundSlot] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, slotId));
    slot = foundSlot;
    if (slot) {
      const [foundSession] = await db.select().from(onlineSlotSessionsTable).where(eq(onlineSlotSessionsTable.id, slot.sessionId));
      slotSession = foundSession;
    }
  }

  if (sessionId && !slotSession) {
    const [foundSession] = await db.select().from(onlineSlotSessionsTable).where(eq(onlineSlotSessionsTable.id, sessionId));
    slotSession = foundSession;
  }

  const isTokenMode = (settings?.onlineSchedulingType === "TOKEN_BASED") || Boolean(sessionName) || (slotSession?.schedulingType === "TOKEN_BASED");

  // ════════════════════════════════════════════════════════════
  // ── TOKEN-BASED ONLINE BOOKING ──────────────────────────────
  // ════════════════════════════════════════════════════════════
  if (isTokenMode) {
    const effectiveDate = date || slotSession?.date || slot?.date;
    if (!effectiveDate) {
      res.status(400).json({ error: "missing_date", message: "Date is required for token-based booking." });
      return;
    }

    // Target session record in onlineSlotSessionsTable
    let sessionRecord = slotSession;
    if (!sessionRecord && sessionId) {
      const [found] = await db.select().from(onlineSlotSessionsTable).where(eq(onlineSlotSessionsTable.id, sessionId));
      sessionRecord = found;
    }

    // Fallback: lookup by date and sessionName if legacy sessionName provided
    if (!sessionRecord && sessionName) {
      const [found] = await db
        .select()
        .from(onlineSlotSessionsTable)
        .where(
          and(
            eq(onlineSlotSessionsTable.date, effectiveDate),
            eq(onlineSlotSessionsTable.sessionName, sessionName),
            eq(onlineSlotSessionsTable.deleteColumn, 0)
          )
        );
      sessionRecord = found;
    }

    // Fallback: any session for that date if only 1 exists
    if (!sessionRecord) {
      const dateSessions = await db
        .select()
        .from(onlineSlotSessionsTable)
        .where(
          and(
            eq(onlineSlotSessionsTable.date, effectiveDate),
            eq(onlineSlotSessionsTable.deleteColumn, 0)
          )
        );
      if (dateSessions.length === 1) {
        sessionRecord = dateSessions[0];
      }
    }

    const maxCapacity = sessionRecord?.maxTokens || sessionRecord?.maxBookings || 30;

    try {
      const bookingResult = await db.transaction(async (tx) => {
        // 1. Concurrency-safe advisory transaction lock for online token allocation
        const lockKey = sessionRecord
          ? `online_token_alloc_sess_${sessionRecord.id}`
          : `online_token_alloc_${effectiveDate}`;
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`
        );

        // 2. Fetch existing appointments for this session
        let existingAppts: Array<{ id: number; status: string; tokenNumber: number | null; slotId: number }> = [];

        if (sessionRecord) {
          existingAppts = await tx
            .select({
              id: onlineAppointmentsTable.id,
              status: onlineAppointmentsTable.status,
              tokenNumber: onlineAppointmentsTable.tokenNumber,
              slotId: onlineAppointmentsTable.slotId,
            })
            .from(onlineAppointmentsTable)
            .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
            .where(
              and(
                eq(onlineAppointmentsTable.deleteColumn, 0),
                eq(onlineSlotsTable.sessionId, sessionRecord.id)
              )
            );
        } else {
          existingAppts = await tx
            .select({
              id: onlineAppointmentsTable.id,
              status: onlineAppointmentsTable.status,
              tokenNumber: onlineAppointmentsTable.tokenNumber,
              slotId: onlineAppointmentsTable.slotId,
            })
            .from(onlineAppointmentsTable)
            .leftJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
            .where(
              and(
                eq(onlineAppointmentsTable.deleteColumn, 0),
                eq(onlineSlotsTable.date, effectiveDate)
              )
            );
        }

        const activeBooked = existingAppts.filter((a) => a.status !== "cancelled");
        if (activeBooked.length >= maxCapacity) {
          throw {
            status: 409,
            error: "tokens_exhausted",
            message: `Maximum tokens reached for this session on ${effectiveDate}.`,
          };
        }

        // 3. Compute next sequential token (never reuse cancelled tokens)
        let maxTokenNum = 0;
        for (const a of existingAppts) {
          if (typeof a.tokenNumber === "number" && a.tokenNumber > maxTokenNum) {
            maxTokenNum = a.tokenNumber;
          }
        }
        const allocatedToken = maxTokenNum + 1;

        // 4. Ensure session slot exists in onlineSlotsTable
        let targetSlotId = slotId;
        if (!targetSlotId) {
          if (!sessionRecord) {
            const [newSess] = await tx
              .insert(onlineSlotSessionsTable)
              .values({
                date: effectiveDate,
                startTime: "10:00",
                endTime: "13:30",
                intervalMinutes: 0,
                maxBookings: maxCapacity,
                schedulingType: "TOKEN_BASED",
                sessionName: null,
                maxTokens: maxCapacity,
                deleteColumn: 0,
              })
              .returning();
            sessionRecord = newSess;
          }

          const [existingSlot] = await tx
            .select({ id: onlineSlotsTable.id })
            .from(onlineSlotsTable)
            .where(and(eq(onlineSlotsTable.sessionId, sessionRecord.id), eq(onlineSlotsTable.deleteColumn, 0)));

          if (existingSlot) {
            targetSlotId = existingSlot.id;
          } else {
            const [createdSlot] = await tx
              .insert(onlineSlotsTable)
              .values({
                sessionId: sessionRecord.id,
                date: effectiveDate,
                startTime: sessionRecord.startTime || "10:00",
                endTime: sessionRecord.endTime || "13:30",
                isBooked: false,
                deleteColumn: 0,
              })
              .returning();
            targetSlotId = createdSlot.id;
          }
        }

        // 5. Create online appointment record
        const [created] = await tx
          .insert(onlineAppointmentsTable)
          .values({
            slotId: targetSlotId,
            patientId: patient.id,
            reason: reason ?? null,
            documents: documents as DocumentFile[],
            status: "pending",
            schedulingType: "TOKEN_BASED",
            sessionName: sessionRecord?.sessionName ?? null,
            tokenNumber: allocatedToken,
            tokenStatus: "waiting",
            deleteColumn: 0,
          })
          .returning();

        // 6. Save documents
        for (const document of documents) {
          const [saved] = await tx
            .select({ id: patientDocumentsTable.id })
            .from(patientDocumentsTable)
            .where(
              and(
                eq(patientDocumentsTable.patientId, patient.id),
                eq(patientDocumentsTable.objectPath, document.objectPath),
                eq(patientDocumentsTable.deleteColumn, 0)
              )
            );
          if (!saved) {
            await tx.insert(patientDocumentsTable).values({ ...document, patientId: patient.id, deleteColumn: 0 });
          }
        }

        return {
          appt: created,
          allocatedToken,
          targetSlotId,
          sessionRecord,
        };
      });

      // Send acknowledgement email (fire and forget)
      if (patient.email) {
        sendAppointmentAckEmail({
          to: patient.email,
          patientName: patient.name,
          type: "online",
          date: effectiveDate,
          slotStartTime: bookingResult.sessionRecord?.startTime || "10:00",
          slotEndTime: bookingResult.sessionRecord?.endTime || "13:30",
          reason: reason,
        }).catch((err) => console.error("[email] ack failed:", err));
      }

      const sessionTimingLabel = bookingResult.sessionRecord
        ? `${fmtTime(bookingResult.sessionRecord.startTime)} – ${fmtTime(bookingResult.sessionRecord.endTime)}`
        : "Online Consultation";

      // Notify doctor portal in real-time
      broadcastNewOnlineAppointment({
        id: bookingResult.appt.id,
        type: "online",
        status: bookingResult.appt.status,
        reason: bookingResult.appt.reason ?? null,
        documents: bookingResult.appt.documents,
        joinEnabled: bookingResult.appt.joinEnabled,
        createdAt: bookingResult.appt.createdAt.toISOString(),
        date: effectiveDate,
        timeLabel: `${sessionTimingLabel} (Token #${formatToken(bookingResult.allocatedToken)})`,
        slotId: bookingResult.targetSlotId,
        schedulingType: "TOKEN_BASED",
        sessionName: bookingResult.sessionRecord?.sessionName ?? null,
        tokenNumber: bookingResult.allocatedToken,
        token: formatToken(bookingResult.allocatedToken),
        tokenStatus: "waiting",
        patient: {
          id: patient.id,
          patientCode: patient.patientCode ?? null,
          name: patient.name,
          email: patient.email,
          phone: patient.phone ?? null,
        },
        prescription: null,
      });

      notifyAdminNewOnlineAppointment({
        patient: {
          name: patient.name,
          patientCode: patient.patientCode ?? null,
        },
      });

      res.status(201).json({
        ...bookingResult.appt,
        token: formatToken(bookingResult.allocatedToken),
      });
      return;
    } catch (err: any) {
      if (err.status) {
        res.status(err.status).json({ error: err.error, message: err.message });
        return;
      }
      console.error("[POST /online-appointments (TOKEN_BASED)] error:", err);
      res.status(500).json({ error: "booking_failed", message: "Failed to book token appointment." });
      return;
    }
  }

  // ════════════════════════════════════════════════════════════
  // ── TIME-BASED ONLINE BOOKING (Existing) ────────────────────
  // ════════════════════════════════════════════════════════════
  if (!slotId) {
    res.status(400).json({ error: "missing_slot_id", message: "Slot ID is required for time-based booking." });
    return;
  }

  if (!slot) { res.status(404).json({ error: "slot_not_found" }); return; }
  if (slot.isBooked) { res.status(409).json({ error: "slot_taken", message: "This slot has already been booked." }); return; }

  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;

  const [slotH, slotM] = slot.startTime.split(":").map(Number);
  const slotMinutes = (slotH || 0) * 60 + (slotM || 0);

  if (slot.date < todayStr || (slot.date === todayStr && slotMinutes <= currentMinutes)) {
    res.status(400).json({ error: "slot_expired", message: "This slot has already passed. Please select an upcoming slot." });
    return;
  }

  const existing = await db.select().from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.slotId, slotId), eq(onlineAppointmentsTable.patientId, patient.id), eq(onlineAppointmentsTable.deleteColumn, 0)));
  if (existing.length > 0) { res.status(409).json({ error: "already_booked" }); return; }

  // Commit the booking and its document library entries together.
  const appt = await db.transaction(async (tx) => {
    const [claimedSlot] = await tx.update(onlineSlotsTable).set({ isBooked: true })
      .where(and(eq(onlineSlotsTable.id, slotId), eq(onlineSlotsTable.isBooked, false), eq(onlineSlotsTable.deleteColumn, 0)))
      .returning();
    if (!claimedSlot) return null;

    const [created] = await tx.insert(onlineAppointmentsTable)
      .values({ slotId, patientId: patient.id, reason: reason ?? null, documents: documents as DocumentFile[], status: "pending", schedulingType: "TIME_BASED", deleteColumn: 0 })
      .returning();

    for (const document of documents) {
      const [saved] = await tx.select({ id: patientDocumentsTable.id }).from(patientDocumentsTable)
        .where(and(eq(patientDocumentsTable.patientId, patient.id), eq(patientDocumentsTable.objectPath, document.objectPath), eq(patientDocumentsTable.deleteColumn, 0)));
      if (!saved) {
        await tx.insert(patientDocumentsTable).values({ ...document, patientId: patient.id, deleteColumn: 0 });
      }
    }
    return created;
  });
  if (!appt) { res.status(409).json({ error: "slot_taken", message: "This slot has already been booked." }); return; }

  // Send acknowledgement email (fire and forget)
  if (patient.email) {
    console.log("[appointment-email] Sending online appointment notification.");
    sendAppointmentAckEmail({
      to: patient.email,
      patientName: patient.name,
      type: "online",
      date: slot.date,
      slotStartTime: slot.startTime,
      slotEndTime: slot.endTime,
      reason: reason,
    }).catch((err) => console.error("[email] ack failed:", err));
  }

  // Notify doctor portal in real-time
  broadcastNewOnlineAppointment({
    id: appt.id,
    type: "online",
    status: appt.status,
    reason: appt.reason ?? null,
    documents: appt.documents,
    joinEnabled: appt.joinEnabled,
    createdAt: appt.createdAt.toISOString(),
    date: slot.date,
    timeLabel: `${fmtTime(slot.startTime)} \u2013 ${fmtTime(slot.endTime)}`,
    slotId: slot.id,
    schedulingType: "TIME_BASED",
    patient: {
      id: patient.id,
      patientCode: patient.patientCode ?? null,
      name: patient.name,
      email: patient.email,
      phone: patient.phone ?? null,
    },
    prescription: null,
  });

  notifyAdminNewOnlineAppointment({
    patient: {
      name: patient.name,
      patientCode: patient.patientCode ?? null,
    },
  });

  res.status(201).json(appt);
});

// ── GET /api/online-appointments/mine — Patient's bookings ────
router.get("/mine", requirePatient, async (req: any, res) => {
  const patient = req.patient;

  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      prescription: prescriptionsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .leftJoin(prescriptionsTable, and(eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id), eq(prescriptionsTable.deleteColumn, 0)))
    .where(and(eq(onlineAppointmentsTable.patientId, patient.id), eq(onlineAppointmentsTable.deleteColumn, 0)))
    .orderBy(desc(onlineSlotsTable.date));

  res.json(rows.map((r) => {
    const rawNotes = r.prescription?.notes ?? null;
    const clinicalNotes = extractClinicalNotes(rawNotes);
    const photoPath = r.prescription?.photoObjectPath ?? null;
    return {
      id: r.appt.id,
      status: r.appt.status,
      reason: r.appt.reason,
      documents: r.appt.documents,
      joinEnabled: r.appt.joinEnabled,
      joinEnabledAt: r.appt.joinEnabledAt?.toISOString() ?? null,
      patientJoinedAt: r.appt.patientJoinedAt?.toISOString() ?? null,
      livekitRoomName: r.appt.livekitRoomName ?? null,
      guestToken: r.appt.guestToken ?? null,
      schedulingType: r.appt.schedulingType || "TIME_BASED",
      sessionName: r.appt.sessionName || null,
      tokenNumber: r.appt.tokenNumber || null,
      token: r.appt.tokenNumber ? formatToken(r.appt.tokenNumber) : null,
      tokenStatus: r.appt.tokenStatus || "waiting",
      createdAt: r.appt.createdAt.toISOString(),
      slot: {
        id: r.slot.id,
        date: r.slot.date,
        startTime: r.slot.startTime,
        endTime: r.slot.endTime,
      },
      rescheduleDates: r.appt.rescheduleDates ?? null,
      rescheduleChosen: r.appt.rescheduleChosen ?? null,
      prescription: (photoPath || rawNotes || clinicalNotes) ? {
        id: r.prescription?.id ?? r.appt.id,
        photoObjectPath: photoPath,
        notes: rawNotes ?? clinicalNotes,
        updatedAt: r.prescription?.updatedAt?.toISOString() ?? r.appt.createdAt.toISOString(),
      } : null,
    };
  }));
});

// ── POST /api/online-appointments/:id/patient-joined ──────────
// Called when the patient clicks "Join" — records the timestamp so admin sees "Live"
router.post("/:id/patient-joined", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [appt] = await db.select().from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id)));
  if (!appt) return res.status(404).json({ error: "Not found" });

  const now = new Date();
  await db.update(onlineAppointmentsTable)
    .set({ patientJoinedAt: now })
    .where(eq(onlineAppointmentsTable.id, id));

  broadcastAppointmentUpdated({
    id,
    joinEnabled: appt.joinEnabled,
    status: appt.status,
    patientJoinedAt: now.toISOString(),
  });

  return res.json({ ok: true });
});

// ── POST /api/online-appointments/:id/patient-joined ───────────
router.post("/:id/patient-joined", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [appt] = await db.select().from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id)));
  if (!appt) return res.status(404).json({ error: "Not found" });

  const now = new Date();
  await db.update(onlineAppointmentsTable)
    .set({ patientJoinedAt: now })
    .where(eq(onlineAppointmentsTable.id, id));

  broadcastAppointmentUpdated({
    id,
    joinEnabled: appt.joinEnabled,
    status: appt.status,
    patientJoinedAt: now.toISOString(),
  });

  return res.json({ ok: true, patientJoinedAt: now.toISOString() });
});

// ── POST /api/online-appointments/doctor/:id/joined ───────────
router.post("/doctor/:id/joined", requireDoctor, async (req: any, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [appt] = await db.select().from(onlineAppointmentsTable)
    .where(eq(onlineAppointmentsTable.id, id));
  if (!appt) return res.status(404).json({ error: "Not found" });

  const now = new Date();
  await db.update(onlineAppointmentsTable)
    .set({ patientJoinedAt: now })
    .where(eq(onlineAppointmentsTable.id, id));

  broadcastAppointmentUpdated({
    id,
    joinEnabled: appt.joinEnabled,
    status: appt.status,
    patientJoinedAt: now.toISOString(),
  });

  return res.json({ ok: true, patientJoinedAt: now.toISOString() });
});

// ── GET /api/online-appointments/admin/stream — Admin SSE stream ─
router.get("/admin/stream", requireAdmin, (req, res) => {
  addAppointmentSseClient(res);
});

// ── GET /api/online-appointments/admin — Admin: list all ──────
router.get("/admin", requireAdmin, async (req, res) => {
  const { status } = req.query as Record<string, string>;
  const conditions = [eq(onlineAppointmentsTable.deleteColumn, 0)];
  if (status && status !== "all") {
    if (status === "rescheduled" || status === "reschedule_proposed") {
      conditions.push(inArray(onlineAppointmentsTable.status, ["rescheduled", "reschedule_proposed"]));
    } else {
      conditions.push(eq(onlineAppointmentsTable.status, status));
    }
  }

  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      patient: patientsTable,
      prescription: prescriptionsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .leftJoin(prescriptionsTable, and(eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id), eq(prescriptionsTable.deleteColumn, 0)))
    .where(and(...conditions))
    .orderBy(desc(onlineSlotsTable.date), asc(onlineSlotsTable.startTime), asc(onlineAppointmentsTable.tokenNumber), asc(onlineAppointmentsTable.id));

  res.json(rows.map((r) => ({
    id: r.appt.id,
    status: r.appt.status,
    reason: r.appt.reason,
    documents: r.appt.documents,
    joinEnabled: r.appt.joinEnabled,
    joinEnabledAt: r.appt.joinEnabledAt?.toISOString() ?? null,
    patientJoinedAt: r.appt.patientJoinedAt?.toISOString() ?? null,
    createdAt: r.appt.createdAt.toISOString(),
    slot: {
      id: r.slot.id,
      date: r.slot.date,
      startTime: r.slot.startTime,
      endTime: r.slot.endTime,
    },
    patient: {
      id: r.patient.id,
      patientCode: r.patient.patientCode ?? null,
      name: r.patient.name,
      email: r.patient.email,
      phone: r.patient.phone,
    },
    rescheduleDates: r.appt.rescheduleDates ?? null,
    rescheduleChosen: r.appt.rescheduleChosen ?? null,
    schedulingType: r.appt.schedulingType || "TIME_BASED",
    sessionName: r.appt.sessionName || null,
    tokenNumber: r.appt.tokenNumber || null,
    token: r.appt.tokenNumber ? formatToken(r.appt.tokenNumber) : null,
    tokenStatus: r.appt.tokenStatus || "waiting",
    prescription: r.prescription ? {
      photoObjectPath: r.prescription.photoObjectPath ?? null,
      notes: r.prescription.notes ?? null,
      updatedAt: r.prescription.updatedAt.toISOString(),
    } : null,
    permissions: getPermissions(r.appt.id),
  })));
});

// ── ONLINE TOKEN MANAGEMENT QUEUE (GET /tokens, PATCH /tokens/:id/status, POST /tokens/call-next, POST /tokens/recall) ──
router.get("/tokens", requireAdmin, async (req, res) => {
  const date = (req.query.date as string)?.trim() || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const session = (req.query.session as string)?.trim()?.toLowerCase(); // "morning" | "evening" | undefined
  const sessionId = req.query.sessionId ? parseInt(req.query.sessionId as string, 10) : undefined;

  const conditions = [
    eq(onlineAppointmentsTable.deleteColumn, 0),
    eq(onlineAppointmentsTable.schedulingType, "TOKEN_BASED"),
  ];

  if (sessionId && !isNaN(sessionId)) {
    conditions.push(eq(onlineSlotsTable.sessionId, sessionId));
  } else if (session && (session === "morning" || session === "evening")) {
    conditions.push(eq(onlineAppointmentsTable.sessionName, session));
  }

  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      patient: patientsTable,
      slot: onlineSlotsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .leftJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .where(
      and(
        ...conditions,
        sql`COALESCE(${onlineSlotsTable.date}, CURRENT_DATE) = ${date}::date`
      )
    )
    .orderBy(asc(onlineAppointmentsTable.tokenNumber));

  const tokens = rows.map((r) => ({
    id: r.appt.id,
    tokenNumber: r.appt.tokenNumber,
    token: r.appt.tokenNumber ? formatToken(r.appt.tokenNumber) : null,
    tokenStatus: r.appt.tokenStatus || "waiting",
    sessionName: r.appt.sessionName,
    status: r.appt.status,
    date: r.slot?.date || date,
    startTime: r.slot?.startTime,
    endTime: r.slot?.endTime,
    reason: r.appt.reason,
    joinEnabled: r.appt.joinEnabled,
    joinEnabledAt: r.appt.joinEnabledAt?.toISOString() ?? null,
    patientJoinedAt: r.appt.patientJoinedAt?.toISOString() ?? null,
    livekitRoomName: r.appt.livekitRoomName ?? null,
    createdAt: r.appt.createdAt.toISOString(),
    patientId: r.patient.id,
    patientName: r.patient.name,
    patientPhone: r.patient.phone,
    patientCode: r.patient.patientCode ?? null,
    patient: {
      id: r.patient.id,
      patientCode: r.patient.patientCode ?? null,
      name: r.patient.name,
      email: r.patient.email,
      phone: r.patient.phone,
    },
  }));

  res.json(tokens);
});

router.patch("/tokens/:id/status", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const { tokenStatus } = req.body;
  if (!["waiting", "called", "skipped", "completed"].includes(tokenStatus)) {
    return res.status(400).json({ error: "invalid_status", message: "Valid statuses are waiting, called, skipped, completed" });
  }

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) return res.status(404).json({ error: "not_found", message: "Online appointment not found" });

  // If transitioning to called, trigger video join enablement!
  if (tokenStatus === "called") {
    // Disable join on any other currently-enabled appointments
    const prevEnabled = await db
      .select({ appt: onlineAppointmentsTable })
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.joinEnabled, true), ne(onlineAppointmentsTable.id, id)));

    for (const prev of prevEnabled) {
      await db
        .update(onlineAppointmentsTable)
        .set({ joinEnabled: false, status: "completed", tokenStatus: "completed" })
        .where(eq(onlineAppointmentsTable.id, prev.appt.id));
      broadcastAppointmentUpdated({ id: prev.appt.id, joinEnabled: false, status: "completed", tokenStatus: "completed" });
    }

    const roomName = makeRoomName(id);
    try {
      await roomService.createRoom({ name: roomName, emptyTimeout: 10 * 60, maxParticipants: 5 });
    } catch {}

    let guestToken: string | null = null;
    try {
      guestToken = await createGuestToken(id);
    } catch {}

    const [updated] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "called",
        joinEnabled: true,
        joinEnabledAt: new Date(),
        patientJoinedAt: null,
        status: "confirmed",
        livekitRoomName: roomName,
        guestToken,
      })
      .where(eq(onlineAppointmentsTable.id, id))
      .returning();

    broadcastAppointmentUpdated({
      id,
      joinEnabled: true,
      status: "confirmed",
      tokenStatus: "called",
      tokenNumber: updated.tokenNumber,
      sessionName: updated.sessionName,
    });

    return res.json(updated);
  }

  // If completing:
  if (tokenStatus === "completed") {
    const [updated] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "completed",
        status: "completed",
        joinEnabled: false,
      })
      .where(eq(onlineAppointmentsTable.id, id))
      .returning();

    broadcastAppointmentUpdated({
      id,
      joinEnabled: false,
      status: "completed",
      tokenStatus: "completed",
    });

    return res.json(updated);
  }

  // If skipped or waiting:
  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({
      tokenStatus,
      joinEnabled: false,
    })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({
    id,
    joinEnabled: false,
    tokenStatus,
  });

  return res.json(updated);
});

router.post("/tokens/call-next", requireAdmin, async (req, res) => {
  const date = (req.body.date as string)?.trim() || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const sessionName = req.body.sessionName as string | undefined;
  const sessionId = req.body.sessionId ? parseInt(req.body.sessionId, 10) : undefined;

  const conditions = [
    eq(onlineAppointmentsTable.deleteColumn, 0),
    eq(onlineAppointmentsTable.schedulingType, "TOKEN_BASED"),
    eq(onlineAppointmentsTable.tokenStatus, "waiting"),
    ne(onlineAppointmentsTable.status, "cancelled"),
  ];

  if (sessionId && !isNaN(sessionId)) {
    conditions.push(eq(onlineSlotsTable.sessionId, sessionId));
  } else if (sessionName && (sessionName === "morning" || sessionName === "evening")) {
    conditions.push(eq(onlineAppointmentsTable.sessionName, sessionName));
  }

  const eligible = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
    })
    .from(onlineAppointmentsTable)
    .leftJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
    .where(
      and(
        ...conditions,
        sql`COALESCE(${onlineSlotsTable.date}, CURRENT_DATE) = ${date}::date`
      )
    )
    .orderBy(asc(onlineAppointmentsTable.tokenNumber))
    .limit(1);

  if (eligible.length === 0) {
    return res.status(404).json({ error: "no_waiting_tokens", message: "No waiting tokens in the queue." });
  }

  const target = eligible[0].appt;
  const id = target.id;

  // Disable any currently enabled appointments
  const prevEnabled = await db
    .select({ appt: onlineAppointmentsTable })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.joinEnabled, true), ne(onlineAppointmentsTable.id, id)));

  for (const prev of prevEnabled) {
    await db
      .update(onlineAppointmentsTable)
      .set({ joinEnabled: false, status: "completed", tokenStatus: "completed" })
      .where(eq(onlineAppointmentsTable.id, prev.appt.id));
    broadcastAppointmentUpdated({ id: prev.appt.id, joinEnabled: false, status: "completed", tokenStatus: "completed" });
  }

  const roomName = makeRoomName(id);
  try {
    await roomService.createRoom({ name: roomName, emptyTimeout: 10 * 60, maxParticipants: 5 });
  } catch {}

  let guestToken: string | null = null;
  try {
    guestToken = await createGuestToken(id);
  } catch {}

  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({
      tokenStatus: "called",
      joinEnabled: true,
      joinEnabledAt: new Date(),
      patientJoinedAt: null,
      status: "confirmed",
      livekitRoomName: roomName,
      guestToken,
    })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({
    id,
    joinEnabled: true,
    status: "confirmed",
    tokenStatus: "called",
    tokenNumber: updated.tokenNumber,
    sessionName: updated.sessionName,
  });

  return res.json(updated);
});

router.post("/tokens/recall", requireAdmin, async (req, res) => {
  const id = parseInt(req.body.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [target] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!target) return res.status(404).json({ error: "not_found", message: "Appointment not found." });

  // Disable any currently enabled appointments
  const prevEnabled = await db
    .select({ appt: onlineAppointmentsTable })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.joinEnabled, true), ne(onlineAppointmentsTable.id, id)));

  for (const prev of prevEnabled) {
    await db
      .update(onlineAppointmentsTable)
      .set({ joinEnabled: false, status: "completed", tokenStatus: "completed" })
      .where(eq(onlineAppointmentsTable.id, prev.appt.id));
    broadcastAppointmentUpdated({ id: prev.appt.id, joinEnabled: false, status: "completed", tokenStatus: "completed" });
  }

  const roomName = makeRoomName(id);
  try {
    await roomService.createRoom({ name: roomName, emptyTimeout: 10 * 60, maxParticipants: 5 });
  } catch {}

  let guestToken: string | null = null;
  try {
    guestToken = await createGuestToken(id);
  } catch {}

  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({
      tokenStatus: "called",
      joinEnabled: true,
      joinEnabledAt: new Date(),
      patientJoinedAt: null,
      status: "confirmed",
      livekitRoomName: roomName,
      guestToken,
    })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({
    id,
    joinEnabled: true,
    status: "confirmed",
    tokenStatus: "called",
    tokenNumber: updated.tokenNumber,
    sessionName: updated.sessionName,
  });

  return res.json(updated);
});

// ── POST /api/online-appointments/admin/:id/enable-join ───────
// Enables the join button for this patient — disables all others first
// and sends SSE notifications
router.post("/admin/:id/enable-join", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);

  const rows = await db
    .select({ appt: onlineAppointmentsTable, patient: patientsTable })
    .from(onlineAppointmentsTable)
    .innerJoin(patientsTable, eq(onlineAppointmentsTable.patientId, patientsTable.id))
    .where(eq(onlineAppointmentsTable.id, id));

  if (rows.length === 0) { res.status(404).json({ error: "not_found" }); return; }
  const { appt, patient } = rows[0];

  // Get settings for PhonePe QR (used in session-ended notifications)
  const [settings] = await db.select().from(siteSettingsTable);

  // Disable join on any other currently-enabled appointments and notify their patients
  const prevEnabled = await db
    .select({ appt: onlineAppointmentsTable })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.joinEnabled, true), ne(onlineAppointmentsTable.id, id)));

  for (const prev of prevEnabled) {
    await db
      .update(onlineAppointmentsTable)
      .set({ joinEnabled: false, status: "completed" })
      .where(eq(onlineAppointmentsTable.id, prev.appt.id));
    // Notify that patient their session has ended
    notifyPatientSessionEnded(prev.appt.patientId, prev.appt.id, settings?.phonepeQrObjectPath ?? null);
    broadcastAppointmentUpdated({ id: prev.appt.id, joinEnabled: false, status: "completed" });
  }

  // Create LiveKit room for this appointment
  const roomName = makeRoomName(id);
  try {
    await roomService.createRoom({ name: roomName, emptyTimeout: 10 * 60, maxParticipants: 5 });
  } catch (err) {
    console.error("[livekit] room create failed (may already exist):", err);
    // Continue even if room already exists
  }

  // Generate guest token for caregiver sharing (best-effort)
  let guestToken: string | null = null;
  try {
    guestToken = await createGuestToken(id);
  } catch (err) {
    console.error("[livekit] guest token generation failed:", err);
    // Continue — token can be generated on demand by guests
  }

  // Enable join for this appointment — always save livekitRoomName even if guestToken failed
  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({
      joinEnabled: true,
      joinEnabledAt: new Date(),
      patientJoinedAt: null,
      status: "confirmed",
      livekitRoomName: roomName,
      guestToken,
    })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  // Notify this patient via SSE — include roomName + guestToken so frontend can skip re-fetching
  notifyPatientJoinEnabled(patient.id, id, roomName, guestToken ?? undefined);

  // Notify any guests already waiting in the waiting room
  notifyGuestsJoinEnabled(id);

  // Notify doctor portal in real-time
  broadcastAppointmentUpdated({
    id,
    joinEnabled: true,
    status: "confirmed",
    patientName: patient.name,
    patientCode: patient.patientCode,
    roomName,
  });

  res.json({ ok: true, joinEnabled: true, roomName, apptId: id });
});

// ── POST /api/online-appointments/admin/:id/disable-join ──────
router.post("/admin/:id/disable-join", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);

  const rows = await db
    .select({ appt: onlineAppointmentsTable, patient: patientsTable })
    .from(onlineAppointmentsTable)
    .innerJoin(patientsTable, eq(onlineAppointmentsTable.patientId, patientsTable.id))
    .where(eq(onlineAppointmentsTable.id, id));

  if (rows.length === 0) { res.status(404).json({ error: "not_found" }); return; }
  const { appt, patient } = rows[0];

  const [settings] = await db.select().from(siteSettingsTable);

  await db.update(onlineAppointmentsTable)
    .set({ joinEnabled: false, status: "completed" })
    .where(eq(onlineAppointmentsTable.id, id));

  // Close the LiveKit room if it exists
  if (appt.livekitRoomName) {
    roomService.deleteRoom(appt.livekitRoomName).catch((err: any) =>
      console.error("[livekit] delete room failed:", err)
    );
  }

  notifyPatientSessionEnded(appt.patientId, id, settings?.phonepeQrObjectPath ?? null);
  notifyGuestsSessionEnded(id);
  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "completed", patientName: patient.name });
  notifyAdminCallEnded(id, patient.name);

  res.json({ ok: true, joinEnabled: false });
});

// ── POST /api/online-appointments/:id/report-permissions ─────
// Patient's browser silently reports its camera/mic permission state
router.post("/:id/report-permissions", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const { camera, mic } = req.body;

  const [appt] = await db.select({ id: onlineAppointmentsTable.id })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id)));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  setPermission(id, `patient-${patient.id}`, {
    name: patient.name,
    role: "patient",
    camera: typeof camera === "boolean" ? camera : null,
    mic: typeof mic === "boolean" ? mic : null,
    updatedAt: Date.now(),
  });
  broadcastPermissionUpdate(id, getPermissions(id));
  res.json({ ok: true });
});

// ── POST /api/online-appointments/admin/:id/request-permissions ─
// Admin sends a permission-check prompt to the patient's browser via SSE
router.post("/admin/:id/request-permissions", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }
  if (!appt.joinEnabled) { res.status(409).json({ error: "session_not_active" }); return; }
  notifyPatientPermissionRequest(appt.patientId, id);
  res.json({ ok: true });
});

// ── POST /api/online-appointments/admin/:id/reset-pending ─────
router.post("/admin/:id/reset-pending", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  await db.update(onlineAppointmentsTable)
    .set({ status: "pending", joinEnabled: false, joinEnabledAt: null, livekitRoomName: null, guestToken: null })
    .where(eq(onlineAppointmentsTable.id, id));

  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "pending" });

  res.json({ ok: true });
});

// ── PATCH /api/online-appointments/admin/:id/approve ──────────
// Approve appointment (keep existing flow)
router.patch("/admin/:id/approve", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);

  const rows = await db
    .select({ appt: onlineAppointmentsTable, slot: onlineSlotsTable, patient: patientsTable })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
    .innerJoin(patientsTable, eq(onlineAppointmentsTable.patientId, patientsTable.id))
    .where(eq(onlineAppointmentsTable.id, id));

  if (rows.length === 0) { res.status(404).json({ error: "not_found" }); return; }
  const { appt, slot, patient } = rows[0];
  if (appt.status === "confirmed") { res.status(409).json({ error: "already_confirmed" }); return; }

  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({ status: "confirmed" })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "confirmed" });

  res.json({ ...updated, slot, patient });
});

// ── PATCH /api/online-appointments/admin/:id/cancel ───────────
router.patch("/admin/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  await db.update(onlineSlotsTable).set({ isBooked: false }).where(eq(onlineSlotsTable.id, appt.slotId));
  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({ status: "cancelled" })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "cancelled" });
  if (appt.patientId) {
    notifyPatientAppointmentUpdated(appt.patientId);
  }

  res.json(updated);
});


// ── Admin: Propose Reschedule for Online Appointment ─────────
router.patch("/admin/:id/reschedule", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const { option1, option2, dates } = req.body;

  const rawOptions: Array<{ date: string; time: string; slotId?: number }> = [];
  if (option1 && typeof option1 === "object" && option1.date) {
    rawOptions.push({
      date: String(option1.date).trim().slice(0, 10),
      time: String(option1.time || "").trim().slice(0, 30),
      slotId: option1.slotId ? Number(option1.slotId) : undefined,
    });
  }
  if (option2 && typeof option2 === "object" && option2.date) {
    rawOptions.push({
      date: String(option2.date).trim().slice(0, 10),
      time: String(option2.time || "").trim().slice(0, 30),
      slotId: option2.slotId ? Number(option2.slotId) : undefined,
    });
  }

  if (rawOptions.length === 0 && Array.isArray(dates)) {
    for (const item of dates) {
      if (!item) continue;
      if (typeof item === "object" && item.date) {
        rawOptions.push({
          date: String(item.date).trim().slice(0, 10),
          time: String(item.time || "").trim().slice(0, 30),
          slotId: item.slotId ? Number(item.slotId) : undefined,
        });
      }
    }
  }

  // 1. Validation: Exactly two options required with date and time
  if (rawOptions.length < 2 || !rawOptions[0].date || !rawOptions[0].time || !rawOptions[1].date || !rawOptions[1].time) {
    res.status(400).json({ error: "invalid_dates", message: "Option 1 and Option 2 dates and times are required." });
    return;
  }

  // 2. Validation: No past dates
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  if (rawOptions[0].date < todayStr || rawOptions[1].date < todayStr) {
    res.status(400).json({ error: "past_date", message: "Past dates are not allowed. Please choose upcoming dates." });
    return;
  }

  // 3. Validation: No duplicate options
  const norm1 = rawOptions[0].time.toLowerCase().replace(/[\s–-]+/g, "");
  const norm2 = rawOptions[1].time.toLowerCase().replace(/[\s–-]+/g, "");
  if (rawOptions[0].date === rawOptions[1].date && (norm1 === norm2 || (rawOptions[0].slotId && rawOptions[0].slotId === rawOptions[1].slotId))) {
    res.status(400).json({ error: "duplicate_options", message: "Option 1 and Option 2 cannot have the same date and time slot." });
    return;
  }

  // Check appointment exists
  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      patient: patientsTable,
      slot: onlineSlotsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)));

  if (rows.length === 0) {
    res.status(404).json({ error: "not_found", message: "Online appointment not found." });
    return;
  }

  const { appt, patient, slot } = rows[0];

  // Resolve slotId for options if not provided
  for (const opt of rawOptions) {
    if (!opt.slotId) {
      const dateSlots = await db
        .select()
        .from(onlineSlotsTable)
        .where(and(eq(onlineSlotsTable.date, opt.date), eq(onlineSlotsTable.deleteColumn, 0)));
      const matchedSlot = dateSlots.find((s) => {
        const timeFormatted = `${fmtTime(s.startTime)} – ${fmtTime(s.endTime)}`;
        return timeFormatted.toLowerCase().replace(/[\s–-]+/g, "") === opt.time.toLowerCase().replace(/[\s–-]+/g, "") ||
               s.startTime === opt.time.trim();
      });
      if (matchedSlot) {
        opt.slotId = matchedSlot.id;
      }
    }
  }

  // Update appointment: store proposals in rescheduleDates, set status = reschedule_proposed
  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify(rawOptions),
      rescheduleChosen: null,
      joinEnabled: false,
    })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  // Send ONE reschedule proposal notification email containing both options
  if (patient.email && patient.email.includes("@")) {
    try {
      await sendAppointmentRescheduleEmail({
        to: patient.email,
        patientName: patient.name,
        type: "online",
        originalDate: slot.date,
        originalTimeSlot: `${fmtTime(slot.startTime)} – ${fmtTime(slot.endTime)}`,
        options: rawOptions.map(o => ({ date: o.date, time: o.time })),
      });
    } catch (emailErr) {
      console.error("[email] Failed to send online reschedule notification email:", emailErr);
    }
  }

  broadcastAppointmentUpdated({
    id,
    joinEnabled: false,
    status: "reschedule_proposed",
    rescheduleDates: JSON.stringify(rawOptions),
    rescheduleChosen: null,
  });

  notifyPatientAppointmentUpdated(patient.id);

  res.json({
    ...updated,
    slot,
    patient,
    rescheduleDates: JSON.stringify(rawOptions),
    rescheduleChosen: null,
  });
});

// ── Patient: Choose Reschedule Option for Online Appointment ──
router.patch("/:id/choose-reschedule", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const { chosenDate, chosenTime, optionIndex, slotId } = req.body;

  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      patient: patientsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .where(and(
      eq(onlineAppointmentsTable.id, id),
      eq(onlineAppointmentsTable.patientId, patient.id),
      eq(onlineAppointmentsTable.deleteColumn, 0)
    ));

  if (rows.length === 0) {
    res.status(404).json({ error: "not_found", message: "Online appointment not found." });
    return;
  }

  const { appt, slot: oldSlot } = rows[0];
  if (appt.status !== "reschedule_proposed") {
    res.status(400).json({ error: "invalid_state", message: "Appointment is not awaiting reschedule confirmation." });
    return;
  }

  const rawOptions: any[] = JSON.parse(appt.rescheduleDates ?? "[]");
  if (!rawOptions || rawOptions.length === 0) {
    res.status(400).json({ error: "no_options", message: "No reschedule options available." });
    return;
  }

  let matched: { date: string; time?: string; slotId?: number } | null = null;
  if (typeof optionIndex === "number" && rawOptions[optionIndex]) {
    matched = rawOptions[optionIndex];
  } else if (slotId) {
    matched = rawOptions.find((d: any) => d.slotId === slotId) || null;
  }
  if (!matched && chosenDate) {
    matched = rawOptions.find((d: any) => {
      const dStr = typeof d === "string" ? d : d?.date;
      const tStr = typeof d === "object" ? d?.time : "";
      if (chosenTime && tStr) {
        return dStr === chosenDate && tStr.toLowerCase().replace(/[\s–-]+/g, "") === chosenTime.toLowerCase().replace(/[\s–-]+/g, "");
      }
      return dStr === chosenDate;
    }) || null;
  }

  if (!matched) {
    res.status(400).json({ error: "invalid_option", message: "Selected reschedule option is invalid." });
    return;
  }

  // Find target slot in onlineSlotsTable
  let targetSlotId = matched.slotId;
  if (!targetSlotId) {
    const dateSlots = await db
      .select()
      .from(onlineSlotsTable)
      .where(and(eq(onlineSlotsTable.date, matched.date), eq(onlineSlotsTable.deleteColumn, 0)));
    const s = dateSlots.find((s) => {
      const timeFormatted = `${fmtTime(s.startTime)} – ${fmtTime(s.endTime)}`;
      return timeFormatted.toLowerCase().replace(/[\s–-]+/g, "") === (matched?.time || "").toLowerCase().replace(/[\s–-]+/g, "");
    });
    if (s) targetSlotId = s.id;
  }

  if (!targetSlotId) {
    res.status(400).json({ error: "slot_not_found", message: "Selected slot could not be found." });
    return;
  }

  // CRITICAL RE-VALIDATION: Check slot is still available (isBooked: false)
  const [targetSlot] = await db
    .select()
    .from(onlineSlotsTable)
    .where(and(eq(onlineSlotsTable.id, targetSlotId), eq(onlineSlotsTable.deleteColumn, 0)));

  if (!targetSlot || targetSlot.isBooked) {
    res.status(409).json({
      error: "slot_taken",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Check slot is not passed
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;
  const [slotH, slotM] = targetSlot.startTime.split(":").map(Number);
  const slotMinutes = (slotH || 0) * 60 + (slotM || 0);

  if (targetSlot.date < todayStr || (targetSlot.date === todayStr && slotMinutes <= currentMinutes)) {
    res.status(400).json({
      error: "slot_expired",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Update in transaction: claim target slot, release old slot, update appointment
  const updatedAppt = await db.transaction(async (tx) => {
    // 1. Claim new slot
    const [claimed] = await tx
      .update(onlineSlotsTable)
      .set({ isBooked: true })
      .where(and(eq(onlineSlotsTable.id, targetSlot.id), eq(onlineSlotsTable.isBooked, false), eq(onlineSlotsTable.deleteColumn, 0)))
      .returning();
    if (!claimed) return null;

    // 2. Release old slot (if different)
    if (oldSlot.id !== targetSlot.id) {
      await tx
        .update(onlineSlotsTable)
        .set({ isBooked: false })
        .where(eq(onlineSlotsTable.id, oldSlot.id));
    }

    // 3. Update appointment
    const [up] = await tx
      .update(onlineAppointmentsTable)
      .set({
        slotId: targetSlot.id,
        status: "confirmed",
        rescheduleChosen: targetSlot.date,
        rescheduleDates: null,
      })
      .where(eq(onlineAppointmentsTable.id, id))
      .returning();

    return up;
  });

  if (!updatedAppt) {
    res.status(409).json({
      error: "slot_taken",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Send ONE confirmation email to patient
  if (patient.email && patient.email.includes("@")) {
    try {
      await sendOnlineRescheduleConfirmedEmail({
        to: patient.email,
        patientName: patient.name,
        slotDate: targetSlot.date,
        startTime: targetSlot.startTime,
        endTime: targetSlot.endTime,
      });
    } catch (emailErr) {
      console.error("[email] Failed to send reschedule confirmation email:", emailErr);
    }
  }

  broadcastAppointmentUpdated({
    id,
    joinEnabled: false,
    status: "confirmed",
    patientName: patient.name,
  });

  notifyPatientAppointmentUpdated(patient.id);

  res.json({
    ...updatedAppt,
    slot: targetSlot,
    patient,
  });
});

// ── PUT /api/online-appointments/:id/prescription ─────────────
// Upload prescription photo — accessible by admin or doctor
const PrescriptionBody = z.object({
  photoObjectPath: z.string().min(1),
  notes: z.string().optional(),
});

async function upsertPrescriptionPhoto(apptId: number, photoObjectPath: string, rawNotes: string | undefined, res: any) {
  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, apptId));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  let notes = rawNotes;
  if (typeof notes === "string") {
    notes = await resolvePrescriptionMedicines(notes);
  }

  const [existing] = await db.select().from(prescriptionsTable).where(eq(prescriptionsTable.onlineAppointmentId, apptId));

  if (existing) {
    const [updated] = await db
      .update(prescriptionsTable)
      .set({ photoObjectPath, notes: notes ?? existing.notes, updatedAt: new Date() })
      .where(eq(prescriptionsTable.onlineAppointmentId, apptId))
      .returning();
    invalidateCachedPrescriptionPdf({ rxId: updated.id, type: "online", appointmentId: apptId });
    res.json({ id: updated.id, photoObjectPath: updated.photoObjectPath, notes: updated.notes, updatedAt: updated.updatedAt.toISOString() });
  } else {
    const [created] = await db
      .insert(prescriptionsTable)
      .values({ onlineAppointmentId: apptId, photoObjectPath, notes: notes ?? null })
      .returning();
    invalidateCachedPrescriptionPdf({ rxId: created.id, type: "online", appointmentId: apptId });
    res.status(201).json({ id: created.id, photoObjectPath: created.photoObjectPath, notes: created.notes, updatedAt: created.updatedAt.toISOString() });
  }
}

router.put("/admin/:id/prescription", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const parsed = PrescriptionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "validation_error" }); return; }
  await upsertPrescriptionPhoto(id, parsed.data.photoObjectPath, parsed.data.notes, res);
});

router.put("/doctor/:id/prescription", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  const parsed = PrescriptionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "validation_error" }); return; }
  await upsertPrescriptionPhoto(id, parsed.data.photoObjectPath, parsed.data.notes, res);
});

// ── PATCH /api/online-appointments/doctor/:id/notes — save notes only ─
router.patch("/doctor/:id/notes", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  let { notes } = req.body;
  if (typeof notes !== "string") { res.status(400).json({ error: "notes must be a string" }); return; }

  notes = await resolvePrescriptionMedicines(notes);

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  const [existing] = await db.select().from(prescriptionsTable).where(eq(prescriptionsTable.onlineAppointmentId, id));

  if (existing) {
    const [updated] = await db
      .update(prescriptionsTable)
      .set({ notes, updatedAt: new Date() })
      .where(eq(prescriptionsTable.onlineAppointmentId, id))
      .returning();
    invalidateCachedPrescriptionPdf({ rxId: updated.id, type: "online", appointmentId: id });
    res.json({ id: updated.id, photoObjectPath: updated.photoObjectPath, notes: updated.notes, updatedAt: updated.updatedAt.toISOString() });
  } else {
    const [created] = await db
      .insert(prescriptionsTable)
      .values({ onlineAppointmentId: id, photoObjectPath: null, notes })
      .returning();
    invalidateCachedPrescriptionPdf({ rxId: created.id, type: "online", appointmentId: id });
    res.status(201).json({ id: created.id, photoObjectPath: created.photoObjectPath, notes: created.notes, updatedAt: created.updatedAt.toISOString() });
  }
});

// ── DELETE /api/online-appointments/:id/documents — Remove a document ──
router.delete("/:id/documents", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id);
  const { objectPath } = req.body;

  if (!objectPath || typeof objectPath !== "string") {
    res.status(400).json({ error: "invalid_body", message: "objectPath is required." });
    return;
  }

  const [appt] = await db.select().from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id)));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  const currentDocs: DocumentFile[] = (appt.documents ?? []) as DocumentFile[];
  const newDocs = currentDocs.filter((d: DocumentFile) => d.objectPath !== objectPath);

  if (newDocs.length === currentDocs.length) {
    res.status(404).json({ error: "document_not_found", message: "Document not found in this appointment." });
    return;
  }

  await db.update(onlineAppointmentsTable).set({ documents: newDocs }).where(eq(onlineAppointmentsTable.id, id));

  // Best-effort: delete the file from object storage
  try {
    const { ObjectStorageService } = await import("../lib/objectStorage");
    const storageService = new ObjectStorageService();
    const file = await storageService.getObjectEntityFile(objectPath);
    await file.delete();
  } catch { /* non-critical — DB record is already updated */ }

  res.json({ ok: true, documents: newDocs });
});

// ── POST /api/online-appointments/:id/add-document — Upload during call ──
// Accessible by patient (auth) or guest (no auth) when joinEnabled = true
router.post("/:id/add-document", async (req: any, res) => {
  const id = parseInt(req.params.id);
  const parsed = z.object({
    name: z.string(),
    objectPath: z.string(),
    contentType: z.string(),
    size: z.number(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "invalid_body" }); return; }

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }
  if (!appt.joinEnabled) { res.status(403).json({ error: "call_not_active" }); return; }

  const updated = [...(appt.documents ?? []), parsed.data];
  await db.update(onlineAppointmentsTable).set({ documents: updated }).where(eq(onlineAppointmentsTable.id, id));
  res.json({ ok: true, documents: updated });
});

// ── POST & PATCH /api/online-appointments/admin/:id/complete — Mark as Done ────
async function handleCompleteAppointment(req: any, res: any) {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  await db
    .update(onlineAppointmentsTable)
    .set({ joinEnabled: false, status: "completed" })
    .where(eq(onlineAppointmentsTable.id, id));

  if (appt) {
    const [settings] = await db.select().from(siteSettingsTable);
    const roomName = appt.livekitRoomName || makeRoomName(id);
    roomService.deleteRoom(roomName).catch(() => {});
    notifyPatientSessionEnded(appt.patientId, id, settings?.phonepeQrObjectPath ?? null);
    notifyGuestsSessionEnded(id);
    notifyAdminCallEnded(id);
  }

  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "completed" });
  res.json({ ok: true });
}
router.patch("/admin/:id/complete", requireAdmin, handleCompleteAppointment);
router.post("/admin/:id/complete", requireAdmin, handleCompleteAppointment);
router.post("/:id/complete", requireDoctor, handleCompleteAppointment);

// ── DELETE /api/online-appointments/admin/:id — Admin soft-deletes ──────
router.delete("/admin/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const [appt] = await db.select().from(onlineAppointmentsTable).where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  // Close any live room first (best effort)
  if (appt.livekitRoomName) {
    const { roomService } = await import("./livekit");
    roomService.deleteRoom(appt.livekitRoomName).catch(() => {});
  }

  // Soft-delete prescription, free the slot, then soft-delete the appointment
  await db.update(prescriptionsTable).set({ deleteColumn: 1 }).where(and(eq(prescriptionsTable.onlineAppointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));
  await db.update(onlineSlotsTable).set({ isBooked: false }).where(eq(onlineSlotsTable.id, appt.slotId));
  await db.update(onlineAppointmentsTable).set({ deleteColumn: 1 }).where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)));

  res.json({ ok: true });
});

// ── DELETE /api/online-appointments/:id — Patient cancels ─────
router.delete("/:id", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id);

  const [appt] = await db.select().from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id)));

  if (!appt) { res.status(404).json({ error: "not_found" }); return; }
  if (appt.status === "confirmed") {
    res.status(400).json({ error: "cannot_cancel", message: "Confirmed appointments cannot be cancelled here. Please call us." });
    return;
  }

  await db.update(onlineSlotsTable).set({ isBooked: false }).where(eq(onlineSlotsTable.id, appt.slotId));
  await db.update(onlineAppointmentsTable).set({ status: "cancelled" }).where(eq(onlineAppointmentsTable.id, id));

  res.json({ ok: true });
});

export default router;
