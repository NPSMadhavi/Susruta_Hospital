import { Router } from "express";
import {
  db, onlineAppointmentsTable, onlineSlotsTable, onlineSlotSessionsTable,
  prescriptionsTable, patientsTable, siteSettingsTable, patientDocumentsTable,
} from "@workspace/db";
import { eq, and, desc, asc, ne, or, inArray, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { requirePatient } from "../lib/patient-auth";
import { requireAdmin, verifyAdminSession } from "../lib/auth";
import { requireDoctor, verifyDoctorSession } from "../lib/doctor-auth";
import { sendAppointmentAckEmail, sendAppointmentEventEmail, sendAppointmentRescheduleEmail, sendDocumentOrPrescriptionEmail, sendOnlineRescheduleConfirmedEmail, sendOnlineNextNotifyEmail, sendOnlineCustomNotifyEmail } from "../lib/email";
import { resolvePatientOnlineTimings } from "../lib/online-session-timings";
import { getOpenWaStatus, sendWhatsAppText } from "../lib/openwa-client";
import type { DocumentFile } from "@workspace/db";
import { notifyPatientJoinEnabled, notifyPatientSessionEnded, notifyPatientPermissionRequest, notifyPatientAppointmentUpdated, notifyPatientNextUp } from "./patient";
import { notifyGuestsJoinEnabled, notifyGuestsSessionEnded } from "../lib/guestSse";
import { roomService, makeRoomName, createGuestToken } from "./livekit";
import { broadcastNewOnlineAppointment, broadcastAppointmentUpdated, broadcastPermissionUpdate, addAppointmentSseClient } from "../lib/appointmentSse";
import { setPermission, getPermissions } from "../lib/permissionStore";
import { notifyAdminCallEnded, notifyAdminNewOnlineAppointment } from "./appointments";
import { extractClinicalNotes } from "./doctor";
import { resolvePrescriptionMedicines } from "../lib/prescription-medicine-resolver";
import { invalidateCachedPrescriptionPdf } from "../lib/prescription-service";
import { createPatientNotification, dispatchPatientEvent, NOTIFICATION_EVENT_TYPES } from "../lib/notification-service";
import { scheduleAppointmentReminders, cancelAppointmentReminders } from "../lib/appointment-reminders";
import { formatToken } from "../lib/token-utils";
import { sendWhatsAppNotification } from "../services/whatsapp/whatsapp.service";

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
  autoAllocate: z.boolean().optional(),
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

  const { slotId, sessionId, date, sessionName, reason, documents, autoAllocate } = parsed.data;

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

  const activeOnlineMode = settings?.onlineSchedulingType || "TIME_BASED";
  if (slotSession && slotSession.schedulingType !== activeOnlineMode) {
    res.status(400).json({
      error: "mode_mismatch",
      message: `Selected session belongs to ${slotSession.schedulingType} scheduling, but ${activeOnlineMode} mode is active.`,
    });
    return;
  }

  const isTokenMode = activeOnlineMode === "TOKEN_BASED";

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
            eq(onlineSlotSessionsTable.schedulingType, "TOKEN_BASED"),
            eq(onlineSlotSessionsTable.deleteColumn, 0)
          )
        );
      sessionRecord = found;
    }

    // Fallback: any TOKEN_BASED session for that date if only 1 exists
    if (!sessionRecord) {
      const dateSessions = await db
        .select()
        .from(onlineSlotSessionsTable)
        .where(
          and(
            eq(onlineSlotSessionsTable.date, effectiveDate),
            eq(onlineSlotSessionsTable.schedulingType, "TOKEN_BASED"),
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
  // ── TIME-BASED ONLINE BOOKING (Atomic earliest-slot allocation)
  // ════════════════════════════════════════════════════════════
  const targetDate = date || slot?.date;
  if (!slotId && !targetDate) {
    res.status(400).json({ error: "missing_slot_id", message: "Slot ID or date is required for time-based booking." });
    return;
  }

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

  const isSlotEligibleTime = (s: { date: string; startTime: string }) => {
    const [sH, sM] = s.startTime.split(":").map(Number);
    const sMins = (sH || 0) * 60 + (sM || 0);
    return s.date > todayStr || (s.date === todayStr && sMins > currentMinutes);
  };

  const bookingOutcome = await db.transaction(async (tx) => {
    let claimedSlot: any = null;

    if (autoAllocate && targetDate) {
      const candidates = await tx
        .select()
        .from(onlineSlotsTable)
        .where(
          and(
            eq(onlineSlotsTable.date, targetDate),
            eq(onlineSlotsTable.isBooked, false),
            eq(onlineSlotsTable.deleteColumn, 0)
          )
        )
        .orderBy(asc(onlineSlotsTable.startTime), asc(onlineSlotsTable.id));

      for (const candidate of candidates) {
        if (!isSlotEligibleTime(candidate)) continue;
        const [claimed] = await tx
          .update(onlineSlotsTable)
          .set({ isBooked: true })
          .where(
            and(
              eq(onlineSlotsTable.id, candidate.id),
              eq(onlineSlotsTable.isBooked, false),
              eq(onlineSlotsTable.deleteColumn, 0)
            )
          )
          .returning();
        if (claimed) {
          claimedSlot = claimed;
          break;
        }
      }
    } else if (slotId) {
      if (!slot) return { errorStatus: 404, error: "slot_not_found", message: "Slot not found." };
      if (!isSlotEligibleTime(slot)) {
        return { errorStatus: 400, error: "slot_expired", message: "This slot has already passed. Please select an upcoming slot." };
      }
      const [claimed] = await tx
        .update(onlineSlotsTable)
        .set({ isBooked: true })
        .where(and(eq(onlineSlotsTable.id, slotId), eq(onlineSlotsTable.isBooked, false), eq(onlineSlotsTable.deleteColumn, 0)))
        .returning();
      if (claimed) {
        claimedSlot = claimed;
      }
    }

    if (!claimedSlot) {
      return {
        errorStatus: 409,
        error: "slot_taken",
        message: autoAllocate
          ? "No available slots remain for this session. Please select another session."
          : "This slot has already been booked.",
      };
    }

    const [created] = await tx
      .insert(onlineAppointmentsTable)
      .values({
        slotId: claimedSlot.id,
        patientId: patient.id,
        reason: reason ?? null,
        documents: documents as DocumentFile[],
        status: "pending",
        schedulingType: "TIME_BASED",
        deleteColumn: 0,
      })
      .returning();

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

    return { appt: created, slot: claimedSlot };
  });

  if ("errorStatus" in bookingOutcome && bookingOutcome.errorStatus) {
    res.status(bookingOutcome.errorStatus).json({ error: bookingOutcome.error, message: bookingOutcome.message });
    return;
  }

  const appt = bookingOutcome.appt!;
  slot = bookingOutcome.slot!;
  const patientTimings = await resolvePatientOnlineTimings(slot, appt.schedulingType);

  // Send acknowledgement email (fire and forget)
  if (patient.email) {
    console.log("[appointment-email] Sending online appointment notification.");
    sendAppointmentAckEmail({
      to: patient.email,
      patientName: patient.name,
      type: "online",
      date: slot.date,
      slotStartTime: patientTimings.startTime,
      slotEndTime: patientTimings.endTime,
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

  createPatientNotification({
    patientId: patient.id,
    appointmentId: appt.id,
    appointmentType: "online",
    notificationType: "APPOINTMENT_BOOKED",
    title: "Online Appointment Booked",
    message: `Your online consultation on ${slot.date} (${patientTimings.formattedRange}) has been booked.`,
    relatedEntity: "appointment",
    navTarget: `appointments:${appt.id}`,
    dedupeKey: `appt_booked:online:${appt.id}`,
  }).catch(() => {});

  sendWhatsAppNotification({
    event: "APPOINTMENT_BOOKED",
    patientId: patient.id,
    recipientPhone: patient.phone,
    appointmentId: appt.id,
    appointmentType: "online",
    dedupeKey: `wa:appt_booked:online:${appt.id}`,
    data: {
      patientName: patient.name,
      date: slot.date,
      timeSlot: patientTimings.formattedRange,
      schedulingType: appt.schedulingType || "SLOT_BASED",
      sessionName: appt.sessionName,
      tokenNumber: appt.tokenNumber,
    },
  }).catch(() => {});

  scheduleAppointmentReminders({
    patientId: patient.id,
    appointmentId: appt.id,
    appointmentType: "online",
    schedulingType: "SLOT_BASED",
    date: slot.date,
    startTime: slot.startTime,
  }).catch(() => {});

  notifyAdminNewOnlineAppointment({
    patient: {
      name: patient.name,
      patientCode: patient.patientCode ?? null,
    },
  });

  res.status(201).json({ ...appt, slot });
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

  const [siteSettings] = await db.select().from(siteSettingsTable);
  const doctorName = (siteSettings as any)?.doctorName || "Dr. P. Murali Krishna";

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
      nextNotifiedAt: r.appt.nextNotifiedAt?.toISOString() ?? null,
      nextNotifyAckAt: r.appt.nextNotifyAckAt?.toISOString() ?? null,
      doctorName,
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

// ── POST /api/online-appointments/:id/next-notify-ack ─────────
router.post("/:id/next-notify-ack", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });

  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({ nextNotifyAckAt: new Date() })
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.patientId, patient.id), eq(onlineAppointmentsTable.deleteColumn, 0)))
    .returning();

  if (!updated) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, nextNotifyAckAt: updated.nextNotifyAckAt?.toISOString() ?? null });
});

async function requireAdminOrDoctor(req: any, res: any, next: any) {
  const adminToken = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
  if (adminToken && (await verifyAdminSession(adminToken))) {
    return next();
  }
  const doctorToken = req.cookies?.doctor_session;
  if (doctorToken && (await verifyDoctorSession(doctorToken))) {
    return next();
  }
  res.status(401).json({ error: "unauthorized", message: "Admin or Doctor access required" });
}

// ── POST /api/online-appointments/admin/:id/next-notify ──────
router.post("/admin/:id/next-notify", requireAdminOrDoctor, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid appointment ID." });

  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      patient: patientsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)));

  if (rows.length === 0) {
    return res.status(404).json({ error: "not_found", message: "Online appointment not found." });
  }

  const { appt, slot, patient } = rows[0];
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  if (slot.date < todayStr) {
    return res.status(400).json({
      error: "past_date",
      message: "Next Notify is not available for past consultations.",
    });
  }

  if (appt.joinEnabled || !["pending", "confirmed"].includes(appt.status)) {
    return res.status(400).json({
      error: "not_eligible",
      message: "Next Notify is only available for pending online consultations that have not started.",
    });
  }

  const messageType = req.body?.messageType === "custom" ? "custom" : "default";
  const customMessage = typeof req.body?.customMessage === "string" ? req.body.customMessage.trim() : "";
  if (messageType === "custom" && !customMessage) {
    return res.status(400).json({
      error: "validation_error",
      message: "Please enter a custom message.",
    });
  }

  const notifiedAt = new Date();
  const [updated] = await db
    .update(onlineAppointmentsTable)
    .set({ nextNotifiedAt: notifiedAt })
    .where(eq(onlineAppointmentsTable.id, id))
    .returning();

  const [siteSettings] = await db.select().from(siteSettingsTable);
  const doctorName = (siteSettings as any)?.doctorName || "Dr. P. Murali Krishna";
  const notifiedAtIso = (updated.nextNotifiedAt ?? notifiedAt).toISOString();

  broadcastAppointmentUpdated({
    id,
    joinEnabled: updated.joinEnabled,
    status: updated.status,
    nextNotifiedAt: notifiedAtIso,
  });

  // 1. Patient Portal (real-time popup/SSE + persisted Notification Bell + Web Push)
  let portalSent = false;
  try {
    if (messageType === "default") {
      notifyPatientNextUp(patient.id, {
        apptId: id,
        doctorName,
        notifiedAt: notifiedAtIso,
      });
    }
    notifyPatientAppointmentUpdated(patient.id);

    const createdNotif = await createPatientNotification({
      patientId: patient.id,
      appointmentId: id,
      appointmentType: "online",
      notificationType: "APPOINTMENT_NEXT_NOTIFY",
      title:
        messageType === "custom"
          ? "Online Consultation Update"
          : "You're Next! – Online Consultation",
      message:
        messageType === "custom"
          ? customMessage
          : `Your online consultation with ${doctorName} is coming up next. Please get ready and stay available.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `next_notify:online:${id}:${notifiedAt.getTime()}`,
    });
    portalSent = Boolean(createdNotif);
  } catch (err) {
    console.error("[next-notify] Patient portal notification failed:", err);
  }

  // 2. Email delivery
  const patientNotifyTimings = await resolvePatientOnlineTimings(slot, appt.schedulingType);
  let emailResult: { ok: boolean; error?: string } = { ok: false };
  if (patient.email && patient.email.includes("@")) {
    try {
      emailResult =
        messageType === "custom"
          ? await sendOnlineCustomNotifyEmail({
              to: patient.email,
              patientName: patient.name || "Patient",
              doctorName,
              date: slot.date,
              startTime: patientNotifyTimings.startTime,
              endTime: patientNotifyTimings.endTime,
              customMessage,
            })
          : await sendOnlineNextNotifyEmail({
              to: patient.email,
              patientName: patient.name || "Patient",
              doctorName,
              date: slot.date,
              startTime: patientNotifyTimings.startTime,
              endTime: patientNotifyTimings.endTime,
            });
      if (!emailResult.ok) {
        console.error("[next-notify] Email delivery failed:", emailResult.error);
      }
    } catch (err: any) {
      console.error("[next-notify] Email delivery exception:", err?.message || err);
    }
  }

  // 3. WhatsApp delivery via OpenWA Gateway
  let whatsappResult: { ok: boolean; error?: string } = { ok: false };
  if (patient.phone && getOpenWaStatus().configured) {
    try {
      const formattedDate = new Date(slot.date + "T00:00:00+05:30").toLocaleDateString("en-IN", {
        timeZone: "Asia/Kolkata",
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      });
      const formattedTime =
        patientNotifyTimings.startTime && patientNotifyTimings.endTime
          ? `${patientNotifyTimings.formattedRange} IST`
          : "";

      const waLines =
        messageType === "custom"
          ? [
              "*Susruta Hospital – Online Consultation Update*",
              "",
              `Dear ${patient.name || "Patient"},`,
              customMessage,
              "",
              `Doctor: ${doctorName}`,
              `Date: ${formattedDate}`,
              formattedTime ? `Time: ${formattedTime}` : "",
            ]
          : [
              "*Susruta Hospital – You're Next!*",
              "",
              `Dear ${patient.name || "Patient"},`,
              `Your online consultation with ${doctorName} is coming up next. Please get ready and stay available in the Patient Portal.`,
              "",
              `Date: ${formattedDate}`,
              formattedTime ? `Time: ${formattedTime}` : "",
            ];

      const waRes = await sendWhatsAppText(patient.phone, waLines.filter(Boolean).join("\n"));
      whatsappResult = { ok: waRes.ok, error: waRes.error };
      if (!waRes.ok) {
        console.error("[next-notify] WhatsApp delivery failed:", waRes.error);
      }
    } catch (err: any) {
      console.error("[next-notify] WhatsApp delivery exception:", err?.message || err);
    }
  }

  return res.json({
    ok: true,
    nextNotifiedAt: notifiedAtIso,
    portalSent,
    emailSent: emailResult.ok,
    whatsappSent: whatsappResult.ok,
  });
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
    .orderBy(asc(onlineAppointmentsTable.createdAt), asc(onlineAppointmentsTable.id));

  res.json(rows.map((r) => ({
    id: r.appt.id,
    status: r.appt.status,
    reason: r.appt.reason,
    documents: r.appt.documents,
    joinEnabled: r.appt.joinEnabled,
    joinEnabledAt: r.appt.joinEnabledAt?.toISOString() ?? null,
    patientJoinedAt: r.appt.patientJoinedAt?.toISOString() ?? null,
    nextNotifiedAt: r.appt.nextNotifiedAt?.toISOString() ?? null,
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
router.post("/admin/:id/enable-join", requireAdminOrDoctor, async (req, res) => {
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
router.post("/admin/:id/disable-join", requireAdminOrDoctor, async (req, res) => {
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
    .set({
      status: "pending",
      joinEnabled: false,
      joinEnabledAt: null,
      livekitRoomName: null,
      guestToken: null,
      nextNotifiedAt: null,
      nextNotifyAckAt: null,
    })
    .where(eq(onlineAppointmentsTable.id, id));

  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "pending", nextNotifiedAt: null });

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
  if (appt.patientId) {
    dispatchPatientEvent({
      patientId: appt.patientId,
      recipientEmail: patient.email,
      appointmentId: id,
      appointmentType: "online",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CONFIRMED,
      title: "Online Appointment Confirmed",
      message: `Your online consultation on ${slot.date} (${slot.startTime} – ${slot.endTime}) is confirmed.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_confirmed:online:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: patient.name || "Patient",
          eventType: "APPOINTMENT_CONFIRMED",
          consultationType: "online",
          date: slot.date,
          timeSlot: `${slot.startTime} – ${slot.endTime}`,
          statusLabel: "Confirmed",
        }),
    }).catch(() => {});
  }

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
  cancelAppointmentReminders("online", id, "admin_cancelled").catch(() => {});
  if (appt.patientId) {
    notifyPatientAppointmentUpdated(appt.patientId);
    const [slotRow] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, appt.slotId));
    const [patientRow] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
    dispatchPatientEvent({
      patientId: appt.patientId,
      recipientEmail: patientRow?.email,
      appointmentId: id,
      appointmentType: "online",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Online Appointment Cancelled",
      message: `Your online consultation${slotRow ? ` on ${slotRow.date} (${slotRow.startTime} – ${slotRow.endTime})` : ""} has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:online:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: patientRow?.name || "Patient",
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "online",
          date: slotRow?.date || new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
          timeSlot: slotRow ? `${slotRow.startTime} – ${slotRow.endTime}` : "Online Video Consultation",
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }

  res.json(updated);
});


// ── Admin: Direct Reschedule for Online Appointment ────────────
router.patch("/admin/:id/reschedule", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id", message: "Invalid appointment ID." });
    return;
  }

  const targetSlotId = Number(req.body?.slotId);
  if (!Number.isFinite(targetSlotId) || targetSlotId <= 0) {
    res.status(400).json({ error: "invalid_slot", message: "Please select an available online slot." });
    return;
  }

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

  const { appt, patient, slot: oldSlot } = rows[0];
  const [targetSlot] = await db
    .select()
    .from(onlineSlotsTable)
    .where(and(eq(onlineSlotsTable.id, targetSlotId), eq(onlineSlotsTable.deleteColumn, 0)));

  if (!targetSlot) {
    res.status(404).json({ error: "slot_not_found", message: "Selected slot was not found." });
    return;
  }

  const [targetSession] = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(eq(onlineSlotSessionsTable.id, targetSlot.sessionId), eq(onlineSlotSessionsTable.deleteColumn, 0)));
  const [siteSettings] = await db.select().from(siteSettingsTable);
  const activeOnlineMode = siteSettings?.onlineSchedulingType || "TIME_BASED";
  if (targetSession && targetSession.schedulingType !== activeOnlineMode) {
    res.status(400).json({
      error: "mode_mismatch",
      message: `Selected slot belongs to ${targetSession.schedulingType} scheduling, but ${activeOnlineMode} mode is active.`,
    });
    return;
  }

  const isTargetTokenBased = targetSession?.schedulingType === "TOKEN_BASED";

  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  if (targetSlot.date < todayStr) {
    res.status(400).json({ error: "past_date", message: "Cannot reschedule to a past date." });
    return;
  }
  if (!isTargetTokenBased && targetSlot.isBooked && targetSlot.id !== appt.slotId) {
    res.status(409).json({ error: "slot_taken", message: "That slot was just booked. Please select another slot." });
    return;
  }

  const updated = await db.transaction(async (tx) => {
    let nextTokenNumber: number | null | undefined = undefined;
    if (isTargetTokenBased && targetSession) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`online_token_alloc_sess_${targetSession.id}`}))`);
      const existingAppts = await tx
        .select({
          id: onlineAppointmentsTable.id,
          status: onlineAppointmentsTable.status,
          tokenNumber: onlineAppointmentsTable.tokenNumber,
        })
        .from(onlineAppointmentsTable)
        .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
        .where(and(eq(onlineAppointmentsTable.deleteColumn, 0), eq(onlineSlotsTable.sessionId, targetSession.id)));

      const activeBooked = existingAppts.filter((a) => a.status !== "cancelled" && a.id !== id);
      const maxCap = targetSession.maxTokens || targetSession.maxBookings || 30;
      if (activeBooked.length >= maxCap) return null;

      let maxTok = 0;
      for (const a of existingAppts) {
        if (typeof a.tokenNumber === "number" && a.tokenNumber > maxTok) maxTok = a.tokenNumber;
      }
      nextTokenNumber = maxTok + 1;
    } else if (appt.slotId !== targetSlot.id) {
      const [claimed] = await tx
        .update(onlineSlotsTable)
        .set({ isBooked: true })
        .where(and(eq(onlineSlotsTable.id, targetSlot.id), eq(onlineSlotsTable.isBooked, false), eq(onlineSlotsTable.deleteColumn, 0)))
        .returning();
      if (!claimed) return null;

      await tx
        .update(onlineSlotsTable)
        .set({ isBooked: false })
        .where(eq(onlineSlotsTable.id, oldSlot.id));
    }

    const [up] = await tx
      .update(onlineAppointmentsTable)
      .set({
        slotId: targetSlot.id,
        status: "rescheduled",
        rescheduleChosen: targetSlot.date,
        rescheduleDates: null,
        joinEnabled: false,
        ...(nextTokenNumber !== undefined ? { tokenNumber: nextTokenNumber, schedulingType: "TOKEN_BASED" } : {}),
      })
      .where(eq(onlineAppointmentsTable.id, id))
      .returning();

    return up;
  });

  if (!updated) {
    res.status(409).json({ error: "slot_taken", message: "That slot was just booked. Please select another slot." });
    return;
  }

  if (patient.email && patient.email.includes("@")) {
    try {
      const rescheduleTimings = await resolvePatientOnlineTimings(targetSlot, updated.schedulingType);
      await sendOnlineRescheduleConfirmedEmail({
        to: patient.email,
        patientName: patient.name,
        slotDate: targetSlot.date,
        startTime: rescheduleTimings.startTime,
        endTime: rescheduleTimings.endTime,
      });
    } catch (emailErr) {
      console.error("[email] Failed to send online reschedule confirmation email:", emailErr);
    }
  }

  broadcastAppointmentUpdated({
    id,
    joinEnabled: false,
    status: "rescheduled",
    slot: targetSlot,
    rescheduleDates: null,
    rescheduleChosen: targetSlot.date,
  });

  notifyPatientAppointmentUpdated(patient.id);
  createPatientNotification({
    patientId: patient.id,
    appointmentId: id,
    appointmentType: "online",
    notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
    title: "Online Appointment Rescheduled",
    message: `Your online consultation has been rescheduled from ${oldSlot.date} (${oldSlot.startTime} – ${oldSlot.endTime}) to ${targetSlot.date} (${targetSlot.startTime} – ${targetSlot.endTime}).`,
    relatedEntity: "appointment",
    navTarget: `appointments:${id}`,
    dedupeKey: `appt_resched:online:${id}:${targetSlot.id}:${Date.now()}`,
  }).catch(() => {});

  res.json({
    ...updated,
    slot: targetSlot,
    patient,
    rescheduleDates: null,
    rescheduleChosen: targetSlot.date,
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
      const rescheduleTimings = await resolvePatientOnlineTimings(targetSlot, updatedAppt.schedulingType);
      await sendOnlineRescheduleConfirmedEmail({
        to: patient.email,
        patientName: patient.name,
        slotDate: targetSlot.date,
        startTime: rescheduleTimings.startTime,
        endTime: rescheduleTimings.endTime,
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
  createPatientNotification({
    patientId: patient.id,
    appointmentId: id,
    appointmentType: "online",
    notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
    title: "Online Appointment Rescheduled",
    message: `Your online consultation has been rescheduled from ${oldSlot.date} (${oldSlot.startTime} – ${oldSlot.endTime}) to ${targetSlot.date} (${targetSlot.startTime} – ${targetSlot.endTime}).`,
    relatedEntity: "appointment",
    navTarget: `appointments:${id}`,
    dedupeKey: `appt_resched:online:${id}:${targetSlot.id}:${Date.now()}`,
  }).catch(() => {});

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
    if (appt.patientId) {
      const [slotRow] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, appt.slotId));
      const [patientRow] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
      dispatchPatientEvent({
        patientId: appt.patientId,
        recipientEmail: patientRow?.email,
        appointmentId: id,
        appointmentType: "online",
        notificationType: NOTIFICATION_EVENT_TYPES.PRESCRIPTION_UPLOADED,
        title: "New Prescription Available",
        message: `Your prescription for your online consultation${slotRow ? ` on ${slotRow.date}` : ""} is now available in your portal.`,
        relatedEntity: "prescription",
        navTarget: "prescriptions",
        dedupeKey: `rx_uploaded:online:${id}:${updated.id}:${updated.updatedAt.getTime()}`,
        sendEmail: (email) =>
          sendDocumentOrPrescriptionEmail({
            to: email,
            patientName: patientRow?.name || "Patient",
            eventType: "PRESCRIPTION_UPLOADED",
            date: slotRow?.date,
            consultationType: "online",
          }),
      }).catch(() => {});
      sendWhatsAppNotification({
        event: "PRESCRIPTION_AVAILABLE",
        patientId: appt.patientId,
        recipientPhone: patientRow?.phone,
        appointmentId: id,
        appointmentType: "online",
        dedupeKey: `wa:rx_uploaded:online:${id}:${updated.id}:${updated.updatedAt.getTime()}`,
        data: { patientName: patientRow?.name || "Patient" },
      }).catch(() => {});
    }
    res.json({ id: updated.id, photoObjectPath: updated.photoObjectPath, notes: updated.notes, updatedAt: updated.updatedAt.toISOString() });
  } else {
    const [created] = await db
      .insert(prescriptionsTable)
      .values({ onlineAppointmentId: id, photoObjectPath: null, notes })
      .returning();
    invalidateCachedPrescriptionPdf({ rxId: created.id, type: "online", appointmentId: id });
    if (appt.patientId) {
      const [slotRow] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, appt.slotId));
      const [patientRow] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
      dispatchPatientEvent({
        patientId: appt.patientId,
        recipientEmail: patientRow?.email,
        appointmentId: id,
        appointmentType: "online",
        notificationType: NOTIFICATION_EVENT_TYPES.PRESCRIPTION_UPLOADED,
        title: "New Prescription Available",
        message: `Your prescription for your online consultation${slotRow ? ` on ${slotRow.date}` : ""} is now available in your portal.`,
        relatedEntity: "prescription",
        navTarget: "prescriptions",
        dedupeKey: `rx_uploaded:online:${id}:${created.id}`,
        sendEmail: (email) =>
          sendDocumentOrPrescriptionEmail({
            to: email,
            patientName: patientRow?.name || "Patient",
            eventType: "PRESCRIPTION_UPLOADED",
            date: slotRow?.date,
            consultationType: "online",
          }),
      }).catch(() => {});
      sendWhatsAppNotification({
        event: "PRESCRIPTION_GENERATED",
        patientId: appt.patientId,
        recipientPhone: patientRow?.phone,
        appointmentId: id,
        appointmentType: "online",
        dedupeKey: `wa:rx_created:online:${id}:${created.id}`,
        data: { patientName: patientRow?.name || "Patient" },
      }).catch(() => {});
    }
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
// Accessible by authenticated patient (owner), doctor, or admin when joinEnabled = true
router.post("/:id/add-document", async (req: any, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const { verifyPatientSession } = await import("../lib/patient-auth");
  const patientToken = req.cookies?.patient_session;
  const adminToken = req.cookies?.admin_session;
  const doctorToken = req.cookies?.doctor_session;

  const authedPatient = patientToken ? await verifyPatientSession(patientToken) : null;
  const isAuthedAdmin = adminToken ? await verifyAdminSession(adminToken) : false;
  const isAuthedDoctor = doctorToken ? await verifyDoctorSession(doctorToken) : false;

  if (!authedPatient && !isAuthedAdmin && !isAuthedDoctor) {
    res.status(401).json({ error: "unauthorized", message: "Authentication required to attach documents." });
    return;
  }

  const parsed = z.object({
    name: z.string().min(1).max(255),
    objectPath: z.string().min(1).max(500),
    contentType: z.string().min(1).max(150),
    size: z.number().int().nonnegative().max(15 * 1024 * 1024),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "invalid_body" }); return; }

  const [appt] = await db.select().from(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.id, id));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }
  if (authedPatient && !isAuthedAdmin && !isAuthedDoctor && appt.patientId !== authedPatient.id) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  if (!appt.joinEnabled) { res.status(403).json({ error: "call_not_active" }); return; }

  const updated = [...(appt.documents ?? []), parsed.data];
  await db.update(onlineAppointmentsTable).set({ documents: updated }).where(eq(onlineAppointmentsTable.id, id));
  if (appt.patientId) {
    const [slotRow] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, appt.slotId));
    const [patientRow] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
    dispatchPatientEvent({
      patientId: appt.patientId,
      recipientEmail: patientRow?.email,
      appointmentId: id,
      appointmentType: "online",
      notificationType: NOTIFICATION_EVENT_TYPES.CONSULTATION_DOCUMENTS_AVAILABLE,
      title: "Consultation Documents Available",
      message: `Document "${parsed.data.name}" has been uploaded for your online consultation${slotRow ? ` on ${slotRow.date}` : ""}.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `doc_uploaded:online:${id}:${parsed.data.objectPath}`,
      sendEmail: (email) =>
        sendDocumentOrPrescriptionEmail({
          to: email,
          patientName: patientRow?.name || "Patient",
          eventType: "CONSULTATION_DOCUMENTS_AVAILABLE",
          date: slotRow?.date,
          consultationType: "online",
        }),
    }).catch(() => {});
  }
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
