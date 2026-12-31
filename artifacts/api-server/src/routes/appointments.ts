import { Router, Response } from "express";
import { randomBytes } from "crypto";
import { db, appointmentsTable, onlineAppointmentsTable, patientsTable, onlineSlotsTable, customDayTimingsTable, onlineSlotSessionsTable, offlineQrTokensTable, patientDocumentsTable, prescriptionsTable, siteSettingsTable, blockedDatesTable, openMonthsTable } from "@workspace/db";
import { eq, and, desc, ne, sql, inArray, count } from "drizzle-orm";
import { parseTimeString, generateTimeSlots } from "./availability";
import { CreateAppointmentBody, UpdateAppointmentBody } from "@workspace/api-zod";
import { validatePatientPhone, detectCountryFromPhone } from "@workspace/patient-contact";
import { requireAdmin } from "../lib/auth";
import { verifyPatientSession } from "../lib/patient-auth";
import { sendAppointmentAckEmail, sendAppointmentEventEmail, sendAppointmentRescheduleEmail, sendDocumentOrPrescriptionEmail, sendOnlineRescheduleConfirmedEmail, sendPaymentEventEmail } from "../lib/email";
import { resolvePatientOnlineTimings } from "../lib/online-session-timings";
import { findOrRegisterPatient, findExistingPatientByPhoneOrEmail, batchFindPatientsByPhoneOrEmail, registerNewPatientWithNextId } from "../lib/patient-id";
import { logAuditEvent } from "../lib/audit-logger";
import { sendWhatsAppNotification } from "../services/whatsapp/whatsapp.service";
import {
  createAdminNotification,
  registerAdminNotificationBroadcaster,
} from "../lib/admin-notification-center";
import { createPatientNotification, dispatchPatientEvent, NOTIFICATION_EVENT_TYPES } from "../lib/notification-service";
import { scheduleAppointmentReminders, cancelAppointmentReminders, rescheduleAppointmentReminders } from "../lib/appointment-reminders";
import { notifyPatientAppointmentUpdated, getFrontendUrl } from "./patient";
import { broadcastAppointmentUpdated, broadcastInHouseQueueUpdated, addQueueDisplaySseClient } from "../lib/appointmentSse";
import { verifyRecaptcha } from "../lib/recaptcha";
import { formatToken, computeNextDailyToken } from "../lib/token-utils";
import {
  arriveAppointmentLifecycle,
  payAppointmentLifecycle,
  sendAppointmentToDoctorLifecycle,
  lockAppointmentQueue,
  promoteInhouseQueue as promoteInhouseQueueShared,
  broadcastInhousePromotions as broadcastInhousePromotionsShared,
  type QueueLifecycleDeps,
} from "../lib/appointment-queue-service";

function getQueueLifecycleDeps(): QueueLifecycleDeps {
  return {
    maxActiveQueuePerSession: MAX_ACTIVE_QUEUE_PER_SESSION,
    allocateSessionToken,
    isMorningSessionEnded,
    parseTimeToMinutes,
    notifyAdminAppointmentUpdated,
  };
}

const router = Router();

// Ensure offline_qr_tokens table exists in PostgreSQL database
async function ensureOfflineQrTokensTable() {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS public.offline_qr_tokens (
        id SERIAL PRIMARY KEY,
        token VARCHAR(128) NOT NULL UNIQUE,
        patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
        appointment_id INTEGER NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
        expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);
  } catch (err: any) {
    console.error("⚠️ Failed to ensure offline_qr_tokens table:", err.message);
  }
}
ensureOfflineQrTokensTable();

async function ensureAppointmentQueueColumns() {
  try {
    await db.execute(sql`
      ALTER TABLE public.appointments
        ADD COLUMN IF NOT EXISTS payment_amount INTEGER,
        ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS queue_entered_at TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS queue_position INTEGER,
        ADD COLUMN IF NOT EXISTS sent_to_doctor_at TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE,
        ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;
    `);
  } catch (err: any) {
    console.error("⚠️ Failed to ensure appointment queue columns:", err.message);
  }
}
ensureAppointmentQueueColumns();

export const MAX_ACTIVE_QUEUE_PER_SESSION = 3;

export function resolveSessionKey(appt: { sessionName?: string | null; timeSlot?: string | null }): "morning" | "evening" {
  if (appt.sessionName === "morning" || appt.sessionName === "evening") {
    return appt.sessionName;
  }
  const ts = (appt.timeSlot || "").toLowerCase();
  if (ts.includes("evening") || ts.includes("6 pm") || ts.includes("4 pm") || ts.includes("5 pm") || ts.includes("18:") || ts.includes("19:") || ts.includes("20:") || ts.includes("21:")) {
    return "evening";
  }
  return "morning";
}

export async function allocateQueuePosition(
  tx: any,
  date: string,
  sessionName: string
): Promise<number> {
  const lockKey = `queue_pos_${date}_${sessionName}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
  const existing = await tx
    .select({ queuePosition: appointmentsTable.queuePosition })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.sessionName, sessionName),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );
  const maxPos = existing.reduce(
    (max: number, r: { queuePosition: number | null }) =>
      r.queuePosition && r.queuePosition > max ? r.queuePosition : max,
    0
  );
  return maxPos + 1;
}

export function nowISTMinutesServer(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
  return hour * 60 + minute;
}

export function parseTimeToMinutes(timeStr: string | null | undefined, fallbackMinutes: number): number {
  if (!timeStr || typeof timeStr !== "string") return fallbackMinutes;
  const trimmed = timeStr.trim();
  const match12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
  if (match12) {
    let hh = parseInt(match12[1], 10);
    const mm = parseInt(match12[2], 10);
    const ampm = match12[3].toLowerCase();
    if (ampm === "pm" && hh !== 12) hh += 12;
    if (ampm === "am" && hh === 12) hh = 0;
    return hh * 60 + mm;
  }
  const match24 = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (match24) {
    return parseInt(match24[1], 10) * 60 + parseInt(match24[2], 10);
  }
  return fallbackMinutes;
}

/**
 * Determines whether the Morning session end time has passed for `date` in IST (Asia/Kolkata).
 * Uses custom_day_timings.morning_end, falling back to site_settings.token_morning_end,
 * or default 13:30 (13:00 on Sunday).
 */
export async function isMorningSessionEnded(tx: any, date: string): Promise<boolean> {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  if (date < today) return true;
  if (date > today) return false;

  const isSunday = new Date(`${date}T12:00:00+05:30`).getDay() === 0;
  const defaultEndMinutes = isSunday ? 13 * 60 : 13 * 60 + 30;

  const [customTiming] = await tx
    .select({ morningEnd: customDayTimingsTable.morningEnd })
    .from(customDayTimingsTable)
    .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

  const [settings] = await tx
    .select({ tokenMorningEnd: siteSettingsTable.tokenMorningEnd })
    .from(siteSettingsTable);

  const configuredEndStr = customTiming?.morningEnd || settings?.tokenMorningEnd || null;
  const morningEndMinutes = parseTimeToMinutes(configuredEndStr, defaultEndMinutes);

  return nowISTMinutesServer() >= morningEndMinutes;
}

/**
 * Promotes eligible paid+arrived waiting patients into `in_queue` for a given (date, sessionName)
 * up to MAX_ACTIVE_QUEUE_PER_SESSION (3).
 * Enforces session-time-based Evening activation: Evening patients never enter `in_queue`
 * before the configured Morning session end time has passed in IST.
 */
export async function promoteNextInSessionQueue(
  tx: any,
  date: string,
  sessionName: "morning" | "evening"
): Promise<Array<typeof appointmentsTable.$inferSelect>> {
  const lockKey = `queue_date_${date}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  if (sessionName === "morning") {
    const morningEnded = await isMorningSessionEnded(tx, date);
    if (morningEnded) {
      // Once Morning session end time has passed, move remaining in_queue/arrived Morning appointments to pending so Admin can reschedule them
      const allOnDate = await tx
        .select()
        .from(appointmentsTable)
        .where(and(eq(appointmentsTable.date, date), eq(appointmentsTable.deleteColumn, 0)));
      const expiredMorning = allOnDate.filter(
        (a: any) =>
          resolveSessionKey(a) === "morning" &&
          (a.status === "in_queue" || a.status === "arrived")
      );
      for (const m of expiredMorning) {
        await tx
          .update(appointmentsTable)
          .set({
            status: "pending",
            queueEnteredAt: null,
            queuePosition: null,
          })
          .where(eq(appointmentsTable.id, m.id));
      }
      return [];
    }
  }

  if (sessionName === "evening") {
    const morningEnded = await isMorningSessionEnded(tx, date);
    if (!morningEnded) {
      // Ensure no Evening appointment sits in_queue before Morning session end time
      const allOnDate = await tx
        .select()
        .from(appointmentsTable)
        .where(and(eq(appointmentsTable.date, date), eq(appointmentsTable.deleteColumn, 0)));
      const prematureEveningInQueue = allOnDate.filter(
        (a: any) => resolveSessionKey(a) === "evening" && a.status === "in_queue"
      );
      for (const ev of prematureEveningInQueue) {
        await tx
          .update(appointmentsTable)
          .set({
            status: "pending",
            queueEnteredAt: null,
            queuePosition: null,
          })
          .where(eq(appointmentsTable.id, ev.id));
      }
      return [];
    }
  }

  const allOnDate = await tx
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.date, date), eq(appointmentsTable.deleteColumn, 0)));

  const sessionRows = allOnDate.filter((a: any) => resolveSessionKey(a) === sessionName);
  let inQueueCount = sessionRows.filter((a: any) => a.status === "in_queue").length;
  let maxQueuePos = sessionRows.reduce(
    (max: number, a: any) => (a.queuePosition && a.queuePosition > max ? a.queuePosition : max),
    0
  );

  if (inQueueCount >= MAX_ACTIVE_QUEUE_PER_SESSION) {
    return [];
  }

  const waitingCandidates = sessionRows
    .filter((a: any) => {
      if (a.paymentStatus !== "paid") return false;
      if (sessionName === "evening") {
        return a.status === "arrived" || a.status === "pending" || a.status === "rescheduled";
      }
      return (
        a.status === "arrived" ||
        ((a.status === "pending" || a.status === "rescheduled") &&
          (Boolean(a.rescheduleChosen) || a.status === "rescheduled"))
      );
    })
    .sort((a: any, b: any) => {
      const tokA = a.tokenNumber ?? 999999;
      const tokB = b.tokenNumber ?? 999999;
      if (tokA !== tokB) return tokA - tokB;
      const paidA = a.paidAt ? new Date(a.paidAt).getTime() : 0;
      const paidB = b.paidAt ? new Date(b.paidAt).getTime() : 0;
      if (paidA !== paidB) return paidA - paidB;
      return a.id - b.id;
    });

  const promoted: Array<typeof appointmentsTable.$inferSelect> = [];
  const nowTs = new Date();

  for (const candidate of waitingCandidates) {
    if (inQueueCount >= MAX_ACTIVE_QUEUE_PER_SESSION) break;
    maxQueuePos += 1;
    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "in_queue",
        tokenStatus: "waiting",
        sessionName,
        arrivedAt: candidate.arrivedAt ?? nowTs,
        queueEnteredAt: candidate.queueEnteredAt ?? nowTs,
        queuePosition: candidate.queuePosition ?? maxQueuePos,
      })
      .where(and(eq(appointmentsTable.id, candidate.id), inArray(appointmentsTable.status, ["arrived", "pending"])))
      .returning();

    if (updated) {
      promoted.push(updated);
      inQueueCount += 1;
    }
  }

  return promoted;
}

// ── SSE Notification Clients ──────────────────────────────────
const sseClients = new Set<Response>();

registerAdminNotificationBroadcaster((payload: object) => {
  const msg = JSON.stringify(payload);
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
});

export function notifyNewAppointment(appt: any) {
  const payload = JSON.stringify({ type: "new_appointment", appointment: appt });
  for (const client of sseClients) {
    try { client.write(`data: ${payload}\n\n`); } catch { sseClients.delete(client); }
  }
  createAdminNotification({
    title: "New Offline Appointment",
    description: `${appt?.patientName || "A patient"} booked an offline appointment${appt?.date ? ` for ${appt.date}` : ""}.`,
    category: "appointment",
    referenceLabel: null,
    navTarget: "/admin/appointments",
    dedupeKey: appt?.id ? `admin_new_offline:${appt.id}` : null,
  }).catch(() => {});
}

export function notifyAdminCallEnded(apptId: number, patientName?: string) {
  const payload = JSON.stringify({ type: "call_ended", apptId, patientName: patientName ?? null });
  for (const client of sseClients) {
    try { client.write(`data: ${payload}\n\n`); } catch { sseClients.delete(client); }
  }
  createAdminNotification({
    title: "Video Consultation Ended",
    description: patientName
      ? `${patientName}'s consultation call ended. Review & upload prescription.`
      : "A consultation video call ended.",
    category: "appointment",
    referenceLabel: `Online #${apptId}`,
    navTarget: "/admin/appointments",
    dedupeKey: `admin_call_ended:${apptId}:${Math.floor(Date.now() / 10_000)}`,
  }).catch(() => {});
}

export function notifyAdminDirectCallUpdated(payload: { id: number; status: string; patientJoined?: boolean }) {
  const msg = JSON.stringify({ type: "direct_call_updated", ...payload });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
}

export function notifyAdminNewOnlineAppointment(data: any) {
  const msg = JSON.stringify({ type: "new_online_appointment", ...data });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
  const apptId = data?.id ?? data?.appointment?.id;
  createAdminNotification({
    title: "New Online Appointment",
    description: `${data?.patient?.name || "A patient"} booked an online appointment${data?.date ? ` for ${data.date}` : ""}.`,
    category: "appointment",
    referenceLabel: null,
    navTarget: "/admin/appointments",
    dedupeKey: apptId ? `admin_new_online:${apptId}` : null,
  }).catch(() => {});
}

export function notifyAdminNewDonation(donation: any) {
  const msg = JSON.stringify({ type: "new_donation", donation });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
  const amountText = donation?.amount ? ` of ₹${donation.amount}` : "";
  createAdminNotification({
    title: "Donation / Payment Received",
    description: `${donation?.patientName || "A donor"} submitted a payment${amountText}.`,
    category: "payment",
    referenceLabel: donation?.id ? `Donation #${donation.id}` : null,
    navTarget: "/admin/donations",
    dedupeKey: donation?.id ? `admin_donation:${donation.id}` : null,
  }).catch(() => {});
}

export function notifyAdminNewAccountDeletionRequest(deletionRequest: any) {
  const msg = JSON.stringify({ type: "new_deletion_request", request: deletionRequest });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
  createAdminNotification({
    title: "Account Deletion Requested",
    description: `${deletionRequest?.patientName || "A patient"} requested account deletion (15-day grace period).`,
    category: "system",
    referenceLabel: deletionRequest?.id ? `Req #${deletionRequest.id}` : null,
    navTarget: "/admin/account-delete-requests",
    dedupeKey: deletionRequest?.id ? `admin_del_req:${deletionRequest.id}` : null,
  }).catch(() => {});
}

export function notifyAdminAccountDeletionRequestCancelled(deletionRequest: any) {
  const msg = JSON.stringify({ type: "deletion_request_cancelled", request: deletionRequest });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
  createAdminNotification({
    title: "Deletion Request Cancelled",
    description: `${deletionRequest?.patientName || "A patient"} cancelled their account deletion request.`,
    category: "system",
    referenceLabel: deletionRequest?.id ? `Req #${deletionRequest.id}` : null,
    navTarget: "/admin/account-delete-requests",
    dedupeKey: deletionRequest?.id ? `admin_del_cancel:${deletionRequest.id}` : null,
  }).catch(() => {});
}

export function notifyAdminAppointmentUpdated(payload: { id: number; status?: string; paymentStatus?: string; type?: string }) {
  const msg = JSON.stringify({ type: "appointment_updated", ...payload });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
  if (payload.status === "cancelled" || payload.status === "rescheduled") {
    createAdminNotification({
      title: payload.status === "cancelled" ? "Appointment Cancelled" : "Appointment Rescheduled",
      description: `${payload.type === "online" ? "Online" : "Offline"} appointment was ${payload.status}.`,
      category: "appointment",
      referenceLabel: null,
      navTarget: "/admin/appointments",
      dedupeKey: `admin_appt_${payload.status}:${payload.id}:${Math.floor(Date.now() / 5_000)}`,
    }).catch(() => {});
  } else if (payload.paymentStatus === "paid" || payload.paymentStatus === "failed") {
    createAdminNotification({
      title: payload.paymentStatus === "paid" ? "Payment Received" : "Payment Failed",
      description: `Payment ${payload.paymentStatus} for appointment #${payload.id}.`,
      category: "payment",
      referenceLabel: `Appt #${payload.id}`,
      navTarget: "/admin/appointments",
      dedupeKey: `admin_pay_${payload.paymentStatus}:${payload.id}:${Math.floor(Date.now() / 5_000)}`,
    }).catch(() => {});
  }
}

router.get("/notifications", requireAdmin, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // Disable Nginx/Replit proxy buffering
  res.setHeader("Transfer-Encoding", "chunked");
  res.flushHeaders();

  res.write(": connected\n\n");
  // Heartbeat every 10s to keep the connection alive through proxies
  const heartbeat = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); }
  }, 10000);

  sseClients.add(res);
  req.on("close", () => { sseClients.delete(res); clearInterval(heartbeat); });
});

function extractClinicalNotes(notes: string | null | undefined): string | null {
  if (!notes || typeof notes !== "string") return null;
  const trimmed = notes.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed.notes === "string" && parsed.notes.trim()) {
        return parsed.notes.trim();
      }
      return null;
    } catch {
      return null;
    }
  }
  if (trimmed.includes("DOCTOR NOTES:")) {
    const parts = trimmed.split("DOCTOR NOTES:");
    const extracted = parts[parts.length - 1].trim();
    return extracted || null;
  }
  if (trimmed.startsWith("AYURVEDIC MEDICINAL FORMULATIONS:")) {
    return null;
  }
  return trimmed;
}

export function formatSessionTimingLabel(startStr: string, endStr: string): string {
  const clean = (s: string) => {
    let res = (s || "").trim();
    res = res.replace(/^0/, ""); // remove leading 0 e.g. "01:30 PM" -> "1:30 PM"
    res = res.replace(":00 ", " "); // "10:00 AM" -> "10 AM"
    return res;
  };
  return `${clean(startStr)} - ${clean(endStr)}`;
}

export function serializeAppt(a: any) {
  let extra: any = {};
  let userNotes: string | null = extractClinicalNotes(a.notes);
  if (a.notes && typeof a.notes === "string" && a.notes.startsWith("{")) {
    try {
      const parsed = JSON.parse(a.notes);
      if (parsed.token) extra.token = formatToken(parsed.token);
      if (parsed.amount) extra.amount = parsed.amount;
      if (parsed.patientCode) extra.patientCode = parsed.patientCode;
      if (parsed.paymentThrough) extra.paymentThrough = parsed.paymentThrough;
    } catch {}
  }
  if (!extra.amount) {
    extra.amount = 200;
  }
  if (!extra.paymentThrough) {
    extra.paymentThrough = a.paymentThrough || (a.paymentMode ? (a.paymentMode.toLowerCase() === "cash" ? "Cash" : "UPI") : "UPI");
  }
  const patientCode = a.patientCode || extra.patientCode || null;
  extra.patientCode = patientCode;

  return {
    id: a.id,
    patientId: a.patientId ?? null,
    patientName: a.patientName,
    patientPhone: a.patientPhone,
    patientEmail: a.patientEmail ?? null,
    date: a.date,
    timeSlot: a.timeSlot,
    reason: a.reason ?? null,
    status: a.status,
    notes: userNotes,
    arrivedAt: a.arrivedAt?.toISOString() ?? null,
    paymentStatus: a.paymentStatus,
    paymentMode: a.paymentMode ?? null,
    paymentThrough: extra.paymentThrough,
    token: (a.paymentStatus === "paid" || a.isCompanion)
      ? (a.tokenNumber ? formatToken(a.tokenNumber) : (extra.token ? formatToken(extra.token) : null))
      : null,
    schedulingType: a.schedulingType ?? extra.schedulingType ?? "TIME_BASED",
    sessionName: a.sessionName ?? extra.sessionName ?? null,
    tokenNumber: (a.paymentStatus === "paid" || a.isCompanion)
      ? (a.tokenNumber ?? extra.tokenNumber ?? null)
      : null,
    tokenStatus: (a.schedulingType ?? extra.schedulingType) === "TIME_BASED" && a.paymentStatus !== "paid" && !a.isCompanion
      ? null
      : (a.tokenStatus ?? extra.tokenStatus ?? "waiting"),
    isCompanion: !!a.isCompanion,
    parentAppointmentId: a.parentAppointmentId ?? null,
    parentOnlineAppointmentId: a.parentOnlineAppointmentId ?? null,
    patientCode: extra.patientCode,
    amount: a.paymentAmount ?? extra.amount,
    paymentAmount: a.paymentAmount ?? extra.amount ?? null,
    paidAt: a.paidAt?.toISOString() ?? null,
    queueEnteredAt: a.queueEnteredAt?.toISOString() ?? null,
    queuePosition: a.queuePosition ?? null,
    sentToDoctorAt: a.sentToDoctorAt?.toISOString() ?? null,
    completedAt: a.completedAt?.toISOString() ?? null,
    cancelledAt: a.cancelledAt?.toISOString() ?? null,
    followUpDate: a.followUpDate ?? null,
    followUpConfirmed: !!a.followUpConfirmed,
    rescheduleDates: a.rescheduleDates ?? null,
    rescheduleChosen: a.rescheduleChosen ?? null,
    createdAt: a.createdAt?.toISOString() ?? null,
  };
}

// ── Get offline slots status for a date ──────────────
router.get("/offline/slots-status", async (req, res) => {
  const { date } = req.query as { date: string };
  if (!date) {
    res.status(400).json({ error: "missing_date", message: "Date is required" });
    return;
  }

  const existingOffline = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  const existingOnlineSlots = await db
    .select()
    .from(onlineSlotsTable)
    .where(
      and(
        eq(onlineSlotsTable.date, date),
        eq(onlineSlotsTable.isBooked, true),
        eq(onlineSlotsTable.deleteColumn, 0)
      )
    );

  const offlineMorningBooked = existingOffline.filter((a) =>
    a.timeSlot.includes("10 AM") ||
    a.timeSlot.includes("1:30 PM") ||
    a.timeSlot.includes("1 PM") ||
    a.timeSlot.includes("9 AM") ||
    a.timeSlot.includes("Morning") ||
    a.timeSlot.startsWith("08:") ||
    a.timeSlot.startsWith("09:") ||
    a.timeSlot.startsWith("10:") ||
    a.timeSlot.startsWith("11:") ||
    a.timeSlot.startsWith("12:") ||
    a.timeSlot.startsWith("13:") ||
    a.timeSlot.startsWith("01:") ||
    a.timeSlot.startsWith("1:")
  ).length;

  const onlineMorningBooked = existingOnlineSlots.filter((s) => {
    const [h] = s.startTime.split(":").map(Number);
    return h < 12;
  }).length;

  const morningBooked = offlineMorningBooked + onlineMorningBooked;

  const offlineEveningBooked = existingOffline.filter((a) =>
    a.timeSlot.includes("6 PM") ||
    a.timeSlot.includes("4 PM") ||
    a.timeSlot.includes("5 PM") ||
    a.timeSlot.includes("Evening") ||
    a.timeSlot.startsWith("16:") ||
    a.timeSlot.startsWith("17:") ||
    a.timeSlot.startsWith("18:") ||
    a.timeSlot.startsWith("19:") ||
    a.timeSlot.startsWith("20:") ||
    a.timeSlot.startsWith("21:") ||
    a.timeSlot.startsWith("04:") ||
    a.timeSlot.startsWith("05:") ||
    a.timeSlot.startsWith("06:") ||
    a.timeSlot.startsWith("07:") ||
    a.timeSlot.startsWith("08:") ||
    a.timeSlot.startsWith("09:")
  ).length;

  const onlineEveningBooked = existingOnlineSlots.filter((s) => {
    const [h] = s.startTime.split(":").map(Number);
    return h >= 12;
  }).length;

  const eveningBooked = offlineEveningBooked + onlineEveningBooked;

  function formatHHMMTo12Hour(hhmm: string): string {
    if (!hhmm) return "";
    const [hStr, mStr] = hhmm.split(":");
    let h = parseInt(hStr, 10);
    const m = parseInt(mStr || "0", 10);
    const period = h >= 12 ? "PM" : "AM";
    if (h > 12) h -= 12;
    if (h === 0) h = 12;
    return `${h}:${String(m).padStart(2, "0")} ${period}`;
  }

  const [customTiming] = await db
    .select()
    .from(customDayTimingsTable)
    .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

  const allOnlineSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(eq(onlineSlotSessionsTable.date, date), eq(onlineSlotSessionsTable.deleteColumn, 0)));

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

  const isPastDate = date < todayStr;
  const isToday = date === todayStr;
  const isSunday = new Date(date + "T12:00:00+05:30").getDay() === 0;

  let [settings] = await db.select().from(siteSettingsTable);
  const requestedType =
    req.query.schedulingType === "TOKEN_BASED" || req.query.schedulingType === "TIME_BASED"
      ? (req.query.schedulingType as "TOKEN_BASED" | "TIME_BASED")
      : null;
  const schedulingType = requestedType || settings?.offlineSchedulingType || "TIME_BASED";
  const activeOnlineMode = settings?.onlineSchedulingType || "TIME_BASED";
  const onlineSessions = allOnlineSessions.filter(
    (s) => (s.schedulingType || "TIME_BASED") === activeOnlineMode
  );

  const configuredTimeMStart = settings?.timeMorningStart || "10:00 AM";
  const configuredTimeMEnd = settings?.timeMorningEnd || "01:30 PM";
  const configuredTimeMEnabled = settings?.timeMorningEnabled ?? true;
  const configuredTimeEStart = settings?.timeEveningStart || "06:00 PM";
  const configuredTimeEEnd = settings?.timeEveningEnd || "10:00 PM";
  const configuredTimeEEnabled = settings?.timeEveningEnabled ?? true;
  const interval = settings?.timeSlotIntervalMinutes || 15;

  let morningLabel = formatSessionTimingLabel(configuredTimeMStart, configuredTimeMEnd);
  let morningStart = configuredTimeMStart;
  let morningEnd = configuredTimeMEnd;
  let morningCutoffMins = parseTimeString(configuredTimeMEnd);
  let morningEnabled = configuredTimeMEnabled;
  let morningTotal = morningEnabled ? generateTimeSlots(configuredTimeMStart, configuredTimeMEnd, interval).length : 0;

  let eveningLabel = formatSessionTimingLabel(configuredTimeEStart, configuredTimeEEnd);
  let eveningStart = configuredTimeEStart;
  let eveningEnd = configuredTimeEEnd;
  let eveningCutoffMins = parseTimeString(configuredTimeEEnd);
  let eveningEnabled = configuredTimeEEnabled;
  let eveningTotal = eveningEnabled ? generateTimeSlots(configuredTimeEStart, configuredTimeEEnd, interval).length : 0;

  if (schedulingType === "TOKEN_BASED") {
    // ── TOKEN-BASED CONFIGURATION ──
    if (isSunday && !customTiming) {
      const mOnline = onlineSessions.find((s) => Number(s.startTime.split(":")[0]) < 12);
      const eOnline = onlineSessions.find((s) => Number(s.startTime.split(":")[0]) >= 12);
      if (mOnline) {
        morningEnabled = true;
        morningStart = formatHHMMTo12Hour(mOnline.startTime);
        morningEnd = formatHHMMTo12Hour(mOnline.endTime);
        morningTotal = mOnline.maxTokens || mOnline.maxBookings || 30;
        morningLabel = formatSessionTimingLabel(morningStart, morningEnd);
        morningCutoffMins = parseTimeString(morningEnd);
      } else {
        morningEnabled = false;
        morningTotal = 0;
        morningLabel = "Closed";
        morningCutoffMins = 0;
      }
      if (eOnline) {
        eveningEnabled = true;
        eveningStart = formatHHMMTo12Hour(eOnline.startTime);
        eveningEnd = formatHHMMTo12Hour(eOnline.endTime);
        eveningTotal = eOnline.maxTokens || eOnline.maxBookings || 40;
        eveningLabel = formatSessionTimingLabel(eveningStart, eveningEnd);
        eveningCutoffMins = parseTimeString(eveningEnd);
      } else {
        eveningEnabled = false;
        eveningTotal = 0;
        eveningLabel = "Closed";
        eveningCutoffMins = 0;
      }
    } else {
      morningEnabled = customTiming ? customTiming.morningEnabled : (settings?.tokenMorningEnabled ?? true);
      morningStart = customTiming ? customTiming.morningStart : (settings?.tokenMorningStart || "10:00 AM");
      morningEnd = customTiming ? customTiming.morningEnd : (settings?.tokenMorningEnd || "01:30 PM");
      const morningMaxTokens = customTiming ? customTiming.morningMaxTokens : (settings?.tokenMorningMaxTokens || 30);
      morningTotal = morningEnabled ? morningMaxTokens : 0;
      morningLabel = morningEnabled ? formatSessionTimingLabel(morningStart, morningEnd) : "Closed";
      morningCutoffMins = parseTimeString(morningEnd);

      eveningEnabled = customTiming ? customTiming.eveningEnabled : (settings?.tokenEveningEnabled ?? true);
      eveningStart = customTiming ? customTiming.eveningStart : (settings?.tokenEveningStart || "06:00 PM");
      eveningEnd = customTiming ? customTiming.eveningEnd : (settings?.tokenEveningEnd || "10:00 PM");
      const eveningMaxTokens = customTiming ? customTiming.eveningMaxTokens : (settings?.tokenEveningMaxTokens || 40);
      eveningTotal = eveningEnabled ? eveningMaxTokens : 0;
      eveningLabel = eveningEnabled ? formatSessionTimingLabel(eveningStart, eveningEnd) : "Closed";
      eveningCutoffMins = parseTimeString(eveningEnd);
    }
  } else {
    // ── TIME-BASED CONFIGURATION ──
    if (customTiming) {
      morningEnabled = customTiming.morningEnabled;
      morningStart = customTiming.morningStart;
      morningEnd = customTiming.morningEnd;
      morningLabel = morningEnabled ? formatSessionTimingLabel(customTiming.morningStart, customTiming.morningEnd) : "Closed";
      morningTotal = morningEnabled
        ? generateTimeSlots(customTiming.morningStart, customTiming.morningEnd, customTiming.slotIntervalMinutes).length
        : 0;
      morningCutoffMins = parseTimeString(customTiming.morningEnd);

      eveningEnabled = customTiming.eveningEnabled;
      eveningStart = customTiming.eveningStart;
      eveningEnd = customTiming.eveningEnd;
      eveningLabel = eveningEnabled ? formatSessionTimingLabel(customTiming.eveningStart, customTiming.eveningEnd) : "Closed";
      eveningTotal = eveningEnabled
        ? generateTimeSlots(customTiming.eveningStart, customTiming.eveningEnd, customTiming.slotIntervalMinutes).length
        : 0;
      eveningCutoffMins = parseTimeString(customTiming.eveningEnd);
    } else {
      const morningOnlineSession = onlineSessions.find((s) => {
        const [h] = s.startTime.split(":").map(Number);
        return h < 12;
      });

      const eveningOnlineSession = onlineSessions.find((s) => {
        const [h] = s.startTime.split(":").map(Number);
        return h >= 12;
      });

      if (isSunday) {
        if (onlineSessions.length > 0) {
          if (morningOnlineSession) {
            morningStart = formatHHMMTo12Hour(morningOnlineSession.startTime);
            morningEnd = formatHHMMTo12Hour(morningOnlineSession.endTime);
            morningLabel = formatSessionTimingLabel(morningStart, morningEnd);
            morningTotal = morningOnlineSession.maxBookings || 12;
            morningCutoffMins = parseTimeString(morningEnd);
            morningEnabled = true;
          } else {
            morningLabel = "Closed on Sunday";
            morningTotal = 0;
            morningCutoffMins = 0;
            morningEnabled = false;
          }

          if (eveningOnlineSession) {
            eveningStart = formatHHMMTo12Hour(eveningOnlineSession.startTime);
            eveningEnd = formatHHMMTo12Hour(eveningOnlineSession.endTime);
            eveningLabel = formatSessionTimingLabel(eveningStart, eveningEnd);
            eveningTotal = eveningOnlineSession.maxBookings || 16;
            eveningCutoffMins = parseTimeString(eveningEnd);
            eveningEnabled = true;
          } else {
            eveningLabel = "Closed on Sunday";
            eveningTotal = 0;
            eveningCutoffMins = 0;
            eveningEnabled = false;
          }
        } else {
          morningLabel = "Closed";
          morningTotal = 0;
          morningCutoffMins = 0;
          morningEnabled = false;

          eveningLabel = "Closed";
          eveningTotal = 0;
          eveningCutoffMins = 0;
          eveningEnabled = false;
        }
      } else {
        if (morningOnlineSession) {
          morningStart = formatHHMMTo12Hour(morningOnlineSession.startTime);
          morningEnd = formatHHMMTo12Hour(morningOnlineSession.endTime);
          morningLabel = formatSessionTimingLabel(morningStart, morningEnd);
          morningTotal = morningOnlineSession.maxBookings || 14;
          morningCutoffMins = parseTimeString(morningEnd);
          morningEnabled = true;
        } else {
          morningStart = configuredTimeMStart;
          morningEnd = configuredTimeMEnd;
          morningEnabled = configuredTimeMEnabled;
          morningLabel = morningEnabled ? formatSessionTimingLabel(morningStart, morningEnd) : "Closed";
          morningCutoffMins = parseTimeString(morningEnd);
          morningTotal = morningEnabled ? generateTimeSlots(morningStart, morningEnd, interval).length : 0;
        }

        if (eveningOnlineSession) {
          eveningStart = formatHHMMTo12Hour(eveningOnlineSession.startTime);
          eveningEnd = formatHHMMTo12Hour(eveningOnlineSession.endTime);
          eveningLabel = formatSessionTimingLabel(eveningStart, eveningEnd);
          eveningTotal = eveningOnlineSession.maxBookings || 16;
          eveningCutoffMins = parseTimeString(eveningEnd);
          eveningEnabled = true;
        } else {
          eveningStart = configuredTimeEStart;
          eveningEnd = configuredTimeEEnd;
          eveningEnabled = configuredTimeEEnabled;
          eveningLabel = eveningEnabled ? formatSessionTimingLabel(eveningStart, eveningEnd) : "Closed";
          eveningCutoffMins = parseTimeString(eveningEnd);
          eveningTotal = eveningEnabled ? generateTimeSlots(eveningStart, eveningEnd, interval).length : 0;
        }
      }
    }
  }

  const [blockedRecord] = await db
    .select()
    .from(blockedDatesTable)
    .where(and(eq(blockedDatesTable.date, date), eq(blockedDatesTable.deleteColumn, 0)));
  const [openMonthRecord] = await db
    .select()
    .from(openMonthsTable)
    .where(and(eq(openMonthsTable.month, date.slice(0, 7)), eq(openMonthsTable.deleteColumn, 0)));
  const isDateBlocked = Boolean(blockedRecord) || (openMonthRecord ? !openMonthRecord.isOpen : false);

  const morningExceeded = isDateBlocked || !morningEnabled || isPastDate || (isToday && currentMinutes >= morningCutoffMins);
  const eveningExceeded = isDateBlocked || !eveningEnabled || isPastDate || (isToday && currentMinutes >= eveningCutoffMins);

  const morningRemaining = morningExceeded ? 0 : Math.max(0, morningTotal - morningBooked);
  const morningAvailable = !morningExceeded && morningBooked < morningTotal && morningEnabled;

  const eveningRemaining = eveningExceeded ? 0 : Math.max(0, eveningTotal - eveningBooked);
  const eveningAvailable = !eveningExceeded && eveningBooked < eveningTotal && eveningEnabled;

  if (isDateBlocked) {
    morningLabel = "Blocked";
    eveningLabel = "Blocked";
  }

  // Next available sequential token preview for token-based scheduling
  const allMorningAppts = await db
    .select({ tokenNumber: appointmentsTable.tokenNumber })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.deleteColumn, 0),
        sql`(${appointmentsTable.sessionName} = 'morning' OR (${appointmentsTable.sessionName} IS NULL AND (${appointmentsTable.timeSlot} LIKE '%10 AM%' OR ${appointmentsTable.timeSlot} LIKE '%Morning%' OR ${appointmentsTable.timeSlot} LIKE '%1:30 PM%' OR ${appointmentsTable.timeSlot} LIKE '%1 PM%')))`
      )
    );
  const maxMorningToken = allMorningAppts.reduce((max, a) => Math.max(max, a.tokenNumber || 0), 0);
  const nextAvailableMorningToken = maxMorningToken + 1;

  const allEveningAppts = await db
    .select({ tokenNumber: appointmentsTable.tokenNumber })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.deleteColumn, 0),
        sql`(${appointmentsTable.sessionName} = 'evening' OR (${appointmentsTable.sessionName} IS NULL AND (${appointmentsTable.timeSlot} LIKE '%6 PM%' OR ${appointmentsTable.timeSlot} LIKE '%Evening%' OR ${appointmentsTable.timeSlot} LIKE '%4 PM%')))`
      )
    );
  const maxEveningToken = allEveningAppts.reduce((max, a) => Math.max(max, a.tokenNumber || 0), 0);
  const nextAvailableEveningToken = maxEveningToken + 1;

  const effectiveSchedulingType =
    isSunday && !customTiming && onlineSessions.length > 0
      ? activeOnlineMode
      : schedulingType;

  res.json({
    date,
    schedulingType: effectiveSchedulingType,
    isBlocked: isDateBlocked,
    hasCustomTiming: Boolean(customTiming),
    hasCreatedSundaySlots: Boolean(customTiming || onlineSessions.length > 0),
    note: customTiming?.note || null,
    morning: {
      label: morningLabel,
      enabled: morningEnabled,
      total: morningTotal,
      maxTokens: morningTotal,
      booked: morningBooked,
      remaining: morningRemaining,
      isAvailable: morningAvailable,
      isExceeded: morningExceeded,
      startTime: morningStart,
      endTime: morningEnd,
      nextAvailableToken: nextAvailableMorningToken,
      schedulingType: effectiveSchedulingType,
    },
    evening: {
      label: eveningLabel,
      enabled: eveningEnabled,
      total: eveningTotal,
      maxTokens: eveningTotal,
      booked: eveningBooked,
      remaining: eveningRemaining,
      isAvailable: eveningAvailable,
      isExceeded: eveningExceeded,
      startTime: eveningStart,
      endTime: eveningEnd,
      nextAvailableToken: nextAvailableEveningToken,
      schedulingType: effectiveSchedulingType,
    },
  });
});

// ── Get offline calendar availability for an entire month ──
router.get("/offline/month-status", async (req, res) => {
  const { month } = req.query as { month?: string };
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    res.status(400).json({ error: "invalid_month", message: "Month must be in YYYY-MM format" });
    return;
  }

  const [year, monthNum] = month.split("-").map(Number);
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const monthPrefix = `${month}-`;

  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;

  const [settings] = await db.select().from(siteSettingsTable);
  const requestedType =
    req.query.schedulingType === "TOKEN_BASED" || req.query.schedulingType === "TIME_BASED"
      ? (req.query.schedulingType as "TOKEN_BASED" | "TIME_BASED")
      : null;
  const schedulingType = requestedType || settings?.offlineSchedulingType || "TIME_BASED";
  const activeOnlineMode = settings?.onlineSchedulingType || "TIME_BASED";

  const [openMonthRecord] = await db
    .select()
    .from(openMonthsTable)
    .where(and(eq(openMonthsTable.month, month), eq(openMonthsTable.deleteColumn, 0)));
  const isMonthOpen = openMonthRecord ? openMonthRecord.isOpen : true;

  const blockedRecords = await db
    .select()
    .from(blockedDatesTable)
    .where(eq(blockedDatesTable.deleteColumn, 0));
  const blockedSet = new Set(blockedRecords.map((b) => b.date));

  const customTimings = await db
    .select()
    .from(customDayTimingsTable)
    .where(sql`${customDayTimingsTable.date} LIKE ${monthPrefix + "%"}`);
  const customTimingMap = new Map(customTimings.map((c) => [c.date, c]));

  const onlineSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(sql`${onlineSlotSessionsTable.date}::text LIKE ${monthPrefix + "%"}`, eq(onlineSlotSessionsTable.deleteColumn, 0)));
  const onlineSessionsByDate = new Map<string, typeof onlineSessions>();
  for (const s of onlineSessions) {
    if ((s.schedulingType || "TIME_BASED") !== activeOnlineMode) continue;
    const arr = onlineSessionsByDate.get(s.date) || [];
    arr.push(s);
    onlineSessionsByDate.set(s.date, arr);
  }

  const existingOffline = await db
    .select({ date: appointmentsTable.date, timeSlot: appointmentsTable.timeSlot })
    .from(appointmentsTable)
    .where(
      and(
        sql`${appointmentsTable.date} LIKE ${monthPrefix + "%"}`,
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  const existingOnlineSlots = await db
    .select({ date: onlineSlotsTable.date, startTime: onlineSlotsTable.startTime })
    .from(onlineSlotsTable)
    .where(
      and(
        sql`${onlineSlotsTable.date}::text LIKE ${monthPrefix + "%"}`,
        eq(onlineSlotsTable.isBooked, true),
        eq(onlineSlotsTable.deleteColumn, 0)
      )
    );

  const morningBookedMap = new Map<string, number>();
  const eveningBookedMap = new Map<string, number>();

  for (const a of existingOffline) {
    const isM =
      a.timeSlot.includes("10 AM") ||
      a.timeSlot.includes("1:30 PM") ||
      a.timeSlot.includes("1 PM") ||
      a.timeSlot.includes("9 AM") ||
      a.timeSlot.includes("Morning") ||
      a.timeSlot.startsWith("08:") ||
      a.timeSlot.startsWith("09:") ||
      a.timeSlot.startsWith("10:") ||
      a.timeSlot.startsWith("11:") ||
      a.timeSlot.startsWith("12:") ||
      a.timeSlot.startsWith("13:") ||
      a.timeSlot.startsWith("01:") ||
      a.timeSlot.startsWith("1:");
    const isE =
      a.timeSlot.includes("6 PM") ||
      a.timeSlot.includes("4 PM") ||
      a.timeSlot.includes("5 PM") ||
      a.timeSlot.includes("Evening") ||
      a.timeSlot.startsWith("16:") ||
      a.timeSlot.startsWith("17:") ||
      a.timeSlot.startsWith("18:") ||
      a.timeSlot.startsWith("19:") ||
      a.timeSlot.startsWith("20:") ||
      a.timeSlot.startsWith("21:") ||
      a.timeSlot.startsWith("04:") ||
      a.timeSlot.startsWith("05:") ||
      a.timeSlot.startsWith("06:") ||
      a.timeSlot.startsWith("07:") ||
      a.timeSlot.startsWith("08:") ||
      a.timeSlot.startsWith("09:");
    if (isM) morningBookedMap.set(a.date, (morningBookedMap.get(a.date) || 0) + 1);
    if (isE) eveningBookedMap.set(a.date, (eveningBookedMap.get(a.date) || 0) + 1);
  }

  for (const s of existingOnlineSlots) {
    const [h] = s.startTime.split(":").map(Number);
    if (h < 12) morningBookedMap.set(s.date, (morningBookedMap.get(s.date) || 0) + 1);
    else eveningBookedMap.set(s.date, (eveningBookedMap.get(s.date) || 0) + 1);
  }

  const formatHHMMTo12Hour = (hhmm: string): string => {
    if (!hhmm) return "";
    const [hStr, mStr] = hhmm.split(":");
    let h = parseInt(hStr, 10);
    const m = parseInt(mStr || "0", 10);
    const period = h >= 12 ? "PM" : "AM";
    if (h > 12) h -= 12;
    if (h === 0) h = 12;
    return `${h}:${String(m).padStart(2, "0")} ${period}`;
  };

  const defaultMorningStart = schedulingType === "TOKEN_BASED" ? (settings?.tokenMorningStart || "10:00 AM") : (settings?.timeMorningStart || "10:00 AM");
  const defaultMorningEnd = schedulingType === "TOKEN_BASED" ? (settings?.tokenMorningEnd || "01:30 PM") : (settings?.timeMorningEnd || "01:30 PM");
  const defaultEveningStart = schedulingType === "TOKEN_BASED" ? (settings?.tokenEveningStart || "06:00 PM") : (settings?.timeEveningStart || "06:00 PM");
  const defaultEveningEnd = schedulingType === "TOKEN_BASED" ? (settings?.tokenEveningEnd || "10:00 PM") : (settings?.timeEveningEnd || "10:00 PM");
  const interval = settings?.timeSlotIntervalMinutes || 15;

  const days: Record<string, { status: "available" | "unavailable" | "blocked" | "passed"; remainingMorning: number; remainingEvening: number }> = {};
  let earliestAvailableDate: string | null = null;

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${month}-${String(d).padStart(2, "0")}`;
    if (dateStr < todayStr) {
      days[dateStr] = { status: "passed", remainingMorning: 0, remainingEvening: 0 };
      continue;
    }

    if (!isMonthOpen || blockedSet.has(dateStr)) {
      days[dateStr] = { status: "blocked", remainingMorning: 0, remainingEvening: 0 };
      continue;
    }

    const isToday = dateStr === todayStr;
    const isSunday = new Date(dateStr + "T12:00:00+05:30").getDay() === 0;
    const customTiming = customTimingMap.get(dateStr);
    const dayOnlineSessions = onlineSessionsByDate.get(dateStr) || [];

    let morningEnabled = true;
    let morningTotal = 0;
    let morningCutoffMins = parseTimeString(defaultMorningEnd);

    let eveningEnabled = true;
    let eveningTotal = 0;
    let eveningCutoffMins = parseTimeString(defaultEveningEnd);

    if (schedulingType === "TOKEN_BASED") {
      if (isSunday && !customTiming) {
        const mOnline = dayOnlineSessions.find((s) => Number(s.startTime.split(":")[0]) < 12);
        const eOnline = dayOnlineSessions.find((s) => Number(s.startTime.split(":")[0]) >= 12);
        morningEnabled = Boolean(mOnline);
        morningTotal = mOnline ? (mOnline.maxTokens || mOnline.maxBookings || 30) : 0;
        morningCutoffMins = mOnline ? parseTimeString(formatHHMMTo12Hour(mOnline.endTime)) : 0;

        eveningEnabled = Boolean(eOnline);
        eveningTotal = eOnline ? (eOnline.maxTokens || eOnline.maxBookings || 40) : 0;
        eveningCutoffMins = eOnline ? parseTimeString(formatHHMMTo12Hour(eOnline.endTime)) : 0;
      } else {
        morningEnabled = customTiming ? customTiming.morningEnabled : (settings?.tokenMorningEnabled ?? true);
        const mEnd = customTiming ? customTiming.morningEnd : defaultMorningEnd;
        const mMax = customTiming ? customTiming.morningMaxTokens : (settings?.tokenMorningMaxTokens || 30);
        morningTotal = morningEnabled ? mMax : 0;
        morningCutoffMins = parseTimeString(mEnd);

        eveningEnabled = customTiming ? customTiming.eveningEnabled : (settings?.tokenEveningEnabled ?? true);
        const eEnd = customTiming ? customTiming.eveningEnd : defaultEveningEnd;
        const eMax = customTiming ? customTiming.eveningMaxTokens : (settings?.tokenEveningMaxTokens || 40);
        eveningTotal = eveningEnabled ? eMax : 0;
        eveningCutoffMins = parseTimeString(eEnd);
      }
    } else if (customTiming) {
      morningEnabled = customTiming.morningEnabled;
      morningTotal = morningEnabled ? generateTimeSlots(customTiming.morningStart, customTiming.morningEnd, customTiming.slotIntervalMinutes).length : 0;
      morningCutoffMins = parseTimeString(customTiming.morningEnd);

      eveningEnabled = customTiming.eveningEnabled;
      eveningTotal = eveningEnabled ? generateTimeSlots(customTiming.eveningStart, customTiming.eveningEnd, customTiming.slotIntervalMinutes).length : 0;
      eveningCutoffMins = parseTimeString(customTiming.eveningEnd);
    } else {
      const mOnline = dayOnlineSessions.find((s) => Number(s.startTime.split(":")[0]) < 12);
      const eOnline = dayOnlineSessions.find((s) => Number(s.startTime.split(":")[0]) >= 12);
      if (isSunday) {
        if (dayOnlineSessions.length > 0) {
          morningEnabled = Boolean(mOnline);
          morningTotal = mOnline ? (mOnline.maxBookings || 12) : 0;
          morningCutoffMins = mOnline ? parseTimeString(formatHHMMTo12Hour(mOnline.endTime)) : 0;

          eveningEnabled = Boolean(eOnline);
          eveningTotal = eOnline ? (eOnline.maxBookings || 16) : 0;
          eveningCutoffMins = eOnline ? parseTimeString(formatHHMMTo12Hour(eOnline.endTime)) : 0;
        } else {
          morningEnabled = false;
          morningTotal = 0;
          morningCutoffMins = 0;

          eveningEnabled = false;
          eveningTotal = 0;
          eveningCutoffMins = 0;
        }
      } else {
        morningEnabled = mOnline ? true : (settings?.timeMorningEnabled ?? true);
        morningTotal = mOnline ? (mOnline.maxBookings || 14) : (morningEnabled ? generateTimeSlots(defaultMorningStart, defaultMorningEnd, interval).length : 0);
        morningCutoffMins = mOnline ? parseTimeString(formatHHMMTo12Hour(mOnline.endTime)) : parseTimeString(defaultMorningEnd);

        eveningEnabled = eOnline ? true : (settings?.timeEveningEnabled ?? true);
        eveningTotal = eOnline ? (eOnline.maxBookings || 16) : (eveningEnabled ? generateTimeSlots(defaultEveningStart, defaultEveningEnd, interval).length : 0);
        eveningCutoffMins = eOnline ? parseTimeString(formatHHMMTo12Hour(eOnline.endTime)) : parseTimeString(defaultEveningEnd);
      }
    }

    const mBooked = morningBookedMap.get(dateStr) || 0;
    const eBooked = eveningBookedMap.get(dateStr) || 0;
    const mExceeded = !morningEnabled || (isToday && currentMinutes >= morningCutoffMins);
    const eExceeded = !eveningEnabled || (isToday && currentMinutes >= eveningCutoffMins);

    const remainingMorning = mExceeded ? 0 : Math.max(0, morningTotal - mBooked);
    const remainingEvening = eExceeded ? 0 : Math.max(0, eveningTotal - eBooked);

    const isAvailable = remainingMorning > 0 || remainingEvening > 0;
    days[dateStr] = {
      status: isAvailable ? "available" : "unavailable",
      remainingMorning,
      remainingEvening,
    };
    if (isAvailable && !earliestAvailableDate) {
      earliestAvailableDate = dateStr;
    }
  }

  res.json({
    month,
    today: todayStr,
    isMonthOpen,
    schedulingType,
    morningLabel: formatSessionTimingLabel(defaultMorningStart, defaultMorningEnd),
    eveningLabel: formatSessionTimingLabel(defaultEveningStart, defaultEveningEnd),
    earliestAvailableDate,
    days,
  });
});

/**
 * Concurrency-safe sequential token allocation within a transaction.
 * Uses PostgreSQL advisory transaction lock per date to eliminate race conditions.
 * Guarantees strictly sequential token numbers per day across sessions: 1, 2, 3...
 * Morning session tokens are prefixed with "M" (e.g. M1, M3, M4)
 * Evening session tokens are prefixed with "E" (e.g. E2, E5)
 * Session capacity limits (maxTokens) are enforced per session.
 */
function isAppointmentInSession(
  a: { sessionName?: string | null; timeSlot?: string | null },
  sessionName: "morning" | "evening"
): boolean {
  if (a.sessionName) return a.sessionName === sessionName;
  const ts = (a.timeSlot || "").toLowerCase();
  if (sessionName === "morning") {
    return ts.includes("10 am") || ts.includes("morning") || ts.includes("1:30 pm") || ts.includes("1 pm");
  }
  return ts.includes("6 pm") || ts.includes("evening") || ts.includes("4 pm") || ts.includes("10 pm");
}

function hasAllocatedTokenOwnership(a: {
  tokenNumber?: number | null;
  status?: string | null;
  paymentStatus?: string | null;
  rescheduleChosen?: string | null;
  isCompanion?: boolean | null;
}): boolean {
  if (!a.tokenNumber) return false;
  if (a.paymentStatus === "paid" || a.rescheduleChosen === "priority" || a.isCompanion) return true;
  // Unpaid pending/confirmed online bookings must not reserve a token number before arrival/payment.
  return !["pending", "confirmed"].includes(a.status || "");
}

/**
 * Checks session capacity under the date advisory lock without allocating a token.
 * Used for unpaid advance/online bookings where the token is issued on arrival/payment.
 */
export async function assertSessionCapacity(
  tx: any,
  date: string,
  sessionName: "morning" | "evening",
  maxTokens: number
): Promise<void> {
  const lockKey = `token_alloc_${date}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  const existingOnDate = await tx
    .select({
      status: appointmentsTable.status,
      timeSlot: appointmentsTable.timeSlot,
      sessionName: appointmentsTable.sessionName,
    })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  const activeBookedInSession = existingOnDate.filter(
    (a: any) => a.status !== "cancelled" && isAppointmentInSession(a, sessionName)
  ).length;

  if (activeBookedInSession >= maxTokens) {
    throw new Error(`Maximum token capacity (${maxTokens}) has been reached for the ${sessionName === "morning" ? "Morning" : "Evening"} session on ${date}.`);
  }
}

export async function allocateSessionToken(
  tx: any,
  date: string,
  sessionName: "morning" | "evening",
  maxTokens: number
): Promise<{ tokenNumber: number; tokenStr: string }> {
  const lockKey = `token_alloc_${date}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  // Query all appointments for this date
  const existingOnDate = await tx
    .select({
      id: appointmentsTable.id,
      tokenNumber: appointmentsTable.tokenNumber,
      status: appointmentsTable.status,
      paymentStatus: appointmentsTable.paymentStatus,
      rescheduleChosen: appointmentsTable.rescheduleChosen,
      isCompanion: appointmentsTable.isCompanion,
      deleteColumn: appointmentsTable.deleteColumn,
      timeSlot: appointmentsTable.timeSlot,
      sessionName: appointmentsTable.sessionName,
    })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  const activeBookedInSession = existingOnDate.filter(
    (a: any) => a.status !== "cancelled" && isAppointmentInSession(a, sessionName)
  ).length;

  if (activeBookedInSession >= maxTokens) {
    throw new Error(`Maximum token capacity (${maxTokens}) has been reached for the ${sessionName === "morning" ? "Morning" : "Evening"} session on ${date}.`);
  }

  // Find maximum token number actually issued across ALL sessions on this date
  let maxTokenNum = 0;
  for (const a of existingOnDate) {
    if (hasAllocatedTokenOwnership(a) && a.tokenNumber! > maxTokenNum) {
      maxTokenNum = a.tokenNumber!;
    }
  }

  const nextNum = maxTokenNum + 1;
  const tokenStr = String(nextNum).padStart(3, "0");
  return { tokenNumber: nextNum, tokenStr };
}

export async function getNextDailyToken(date: string): Promise<string> {
  const existingForDate = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  return computeNextDailyToken(existingForDate);
}

// ── Admin: Offline Register Patient & Generate Token ─────────
export async function handleOfflineRegister(req: any, res: Response) {
  const {
    patientName,
    patientPhone,
    patientEmail,
    countryCode,
    date,
    timeSlot,
    amount,
    notes,
    paymentStatus,
    paymentThrough,
    age,
    gender,
    address,
    selectedPatientId,
  } = req.body;

  if (!patientName || !patientPhone || !date || !timeSlot) {
    res.status(400).json({ error: "missing_fields", message: "Patient name, phone, date, and time slot are required." });
    return;
  }

  // Validate phone number according to country code (or detected country, default "IN")
  const detected = detectCountryFromPhone(String(patientPhone));
  const effectiveCountry = countryCode || detected?.code || "IN";
  const phoneValidation = validatePatientPhone(String(patientPhone), effectiveCountry);
  if (!phoneValidation.valid) {
    res.status(400).json({
      error: "invalid_phone",
      message: phoneValidation.message
    });
    return;
  }
  const formattedPhone = phoneValidation.e164;

  // Age validation: numeric, reasonable human age (0 to 150)
  const parsedAge = age !== undefined && age !== null && String(age).trim() !== "" ? Number(age) : null;
  if (parsedAge === null || isNaN(parsedAge) || parsedAge < 0 || parsedAge > 150) {
    res.status(400).json({
      error: "invalid_age",
      message: "Please enter a valid age between 0 and 150."
    });
    return;
  }

  // Gender validation: Male, Female, Other
  const rawGender = gender ? String(gender).trim() : "";
  if (!rawGender) {
    res.status(400).json({
      error: "invalid_gender",
      message: "Please select gender."
    });
    return;
  }

  // Mandatory address validation
  const rawAddress = address ? String(address).trim() : "";
  if (!rawAddress) {
    res.status(400).json({
      error: "invalid_address",
      message: "Patient address is required for offline patient registration."
    });
    return;
  }

  const resolvedPaymentThrough =
    paymentThrough === "Cash" || paymentThrough === "cash"
      ? "Cash"
      : paymentThrough === "UPI" || paymentThrough === "upi"
      ? "UPI"
      : null;

  // Optional email validation (validate format only if provided)
  const rawEmail = patientEmail ? String(patientEmail).trim() : "";
  if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    res.status(400).json({
      error: "invalid_email",
      message: "Please enter a valid email address, or leave it blank."
    });
    return;
  }
  const cleanEmail = rawEmail ? rawEmail.toLowerCase() : null;
  const cleanAddress = address ? String(address).trim() : null;

  let patient: typeof patientsTable.$inferSelect | null = null;

  // 1. Existing Patient Reuse vs New Patient Creation
  if (selectedPatientId) {
    // Admin explicitly selected an existing patient
    const [existing] = await db
      .select()
      .from(patientsTable)
      .where(
        typeof selectedPatientId === "number"
          ? eq(patientsTable.id, selectedPatientId)
          : eq(patientsTable.patientCode, String(selectedPatientId).trim())
      );

    if (existing) {
      // Check if email belongs to ANOTHER patient
      if (cleanEmail) {
        const [emailConflict] = await db
          .select({ id: patientsTable.id })
          .from(patientsTable)
          .where(and(sql`lower(${patientsTable.email}) = ${cleanEmail}`, ne(patientsTable.id, existing.id)))
          .limit(1);

        if (emailConflict) {
          res.status(409).json({
            error: "email_taken",
            message: "This email is already registered. Please use another email or search for the existing patient.",
          });
          return;
        }
      }

      // Check if phone belongs to ANOTHER patient
      if (formattedPhone) {
        const cleanDigits = formattedPhone.replace(/\D/g, "").slice(-10);
        if (cleanDigits.length === 10) {
          const [phoneConflict] = await db
            .select({ id: patientsTable.id })
            .from(patientsTable)
            .where(
              and(
                sql`regexp_replace(${patientsTable.phone}, '\\D', '', 'g') LIKE '%' || ${cleanDigits}`,
                ne(patientsTable.id, existing.id)
              )
            )
            .limit(1);

          if (phoneConflict) {
            res.status(409).json({
              error: "phone_taken",
              message: "This phone number is already registered to another patient. Please use a different phone number or search for the existing patient.",
            });
            return;
          }
        }
      }

      // Update existing patient details (Name, Phone, Email, Age, Gender, Address)
      // Patient ID (patientCode) MUST NEVER CHANGE
      const updates: Record<string, any> = {
        name: patientName.trim(),
        phone: formattedPhone,
        age: parsedAge,
        gender: rawGender,
      };
      if (cleanEmail) {
        updates.email = cleanEmail;
      }
      if (cleanAddress) {
        updates.address = cleanAddress;
      }

      await db.update(patientsTable).set(updates).where(eq(patientsTable.id, existing.id));
      patient = { ...existing, ...updates };
    } else {
      res.status(404).json({ error: "patient_not_found", message: "Selected patient was not found." });
      return;
    }
  } else {
    // Admin selected "New Patient" (selectedPatientId is NOT passed)

    // 1. Check if the provided email already belongs to an existing patient
    if (cleanEmail) {
      const [existingByEmail] = await db
        .select({ id: patientsTable.id })
        .from(patientsTable)
        .where(sql`lower(${patientsTable.email}) = ${cleanEmail}`)
        .limit(1);

      if (existingByEmail) {
        res.status(409).json({
          error: "email_taken",
          message: "This email is already registered. Please use another email or search for the existing patient.",
        });
        return;
      }
    }

    // 2. Check if the provided phone number already belongs to an existing patient
    if (formattedPhone) {
      const cleanDigits = formattedPhone.replace(/\D/g, "").slice(-10);
      if (cleanDigits.length === 10) {
        const [existingByPhone] = await db
          .select({ id: patientsTable.id })
          .from(patientsTable)
          .where(sql`regexp_replace(${patientsTable.phone}, '\\D', '', 'g') LIKE '%' || ${cleanDigits}`)
          .limit(1);

        if (existingByPhone) {
          res.status(409).json({
            error: "phone_taken",
            message: "This phone number is already registered to another patient. Please use a different phone number or search for the existing patient.",
          });
          return;
        }
      }
    }

    // 3. Brand-new patient: allocate next unique Patient ID and insert atomically
    patient = await registerNewPatientWithNextId({
      name: patientName.trim(),
      phone: formattedPhone,
      email: cleanEmail,
      age: parsedAge,
      gender: rawGender,
      address: cleanAddress,
    });
  }

  if (!patient) {
    res.status(500).json({ error: "patient_error", message: "Failed to process patient record." });
    return;
  }

  const [settings] = await db.select().from(siteSettingsTable);
  const requestedType =
    req.query.schedulingType === "TOKEN_BASED" || req.query.schedulingType === "TIME_BASED"
      ? (req.query.schedulingType as "TOKEN_BASED" | "TIME_BASED")
      : null;
  const schedulingType = requestedType || settings?.offlineSchedulingType || "TIME_BASED";
  const activeOnlineMode = settings?.onlineSchedulingType || "TIME_BASED";

  const isMorning =
    timeSlot.toLowerCase().includes("morning") ||
    timeSlot.includes("10 AM") ||
    timeSlot.includes("10:00") ||
    timeSlot.includes("1:30 PM") ||
    timeSlot.includes("1 PM") ||
    timeSlot.includes("9 AM");
  const effectiveSessionName: "morning" | "evening" = isMorning ? "morning" : "evening";

  const todayISTStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const isTodayBooking = date === todayISTStr;
  const isPaid = paymentStatus === "paid";

  // 2. Token allocation: ONLY allocate a token after successful payment!
  let token: string | null = null;
  let allocatedTokenNumber: number | null = null;
  let effectiveTimeSlot = timeSlot;

  if (schedulingType === "TOKEN_BASED") {
    const [customTiming] = await db
      .select()
      .from(customDayTimingsTable)
      .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

    const isEnabled = effectiveSessionName === "morning"
      ? (customTiming ? customTiming.morningEnabled : (settings?.tokenMorningEnabled ?? true))
      : (customTiming ? customTiming.eveningEnabled : (settings?.tokenEveningEnabled ?? true));

    if (!isEnabled) {
      res.status(400).json({
        error: "session_disabled",
        message: `${effectiveSessionName === "morning" ? "Morning" : "Evening"} session is disabled for ${date}.`,
      });
      return;
    }

    const maxCap = effectiveSessionName === "morning"
      ? (customTiming?.morningMaxTokens ?? settings?.tokenMorningMaxTokens ?? 30)
      : (customTiming?.eveningMaxTokens ?? settings?.tokenEveningMaxTokens ?? 40);

    const sessionStart = effectiveSessionName === "morning"
      ? (customTiming?.morningStart ?? settings?.tokenMorningStart ?? "10:00 AM")
      : (customTiming?.eveningStart ?? settings?.tokenEveningStart ?? "06:00 PM");
    const sessionEnd = effectiveSessionName === "morning"
      ? (customTiming?.morningEnd ?? settings?.tokenMorningEnd ?? "01:30 PM")
      : (customTiming?.eveningEnd ?? settings?.tokenEveningEnd ?? "10:00 PM");

    effectiveTimeSlot = formatSessionTimingLabel(sessionStart, sessionEnd);

    if (isPaid) {
      try {
        const allocated = await db.transaction(async (tx) => {
          return await allocateSessionToken(tx, date, effectiveSessionName, maxCap);
        });
        allocatedTokenNumber = allocated.tokenNumber;
        token = allocated.tokenStr;
      } catch (err: any) {
        res.status(409).json({
          error: "capacity_reached",
          message: err.message || `Maximum token capacity (${maxCap}) reached for ${effectiveSessionName} session on ${date}.`,
        });
        return;
      }
    }
  } else if (isPaid) {
    try {
      token = await getNextDailyToken(date);
      const parsedNum = parseInt(token, 10);
      if (!isNaN(parsedNum)) allocatedTokenNumber = parsedNum;
    } catch (err: any) {
      res.status(400).json({
        error: "tokens_exhausted",
        message: err.message || "Daily token limit of 500 reached for this date."
      });
      return;
    }
  }

  // 3. Generate 24-hour secure QR token for temporary document upload access ONLY
  const uploadToken = randomBytes(32).toString("hex");

  const notesObj = {
    ...(token ? { token } : {}),
    ...(allocatedTokenNumber !== null ? { tokenNumber: allocatedTokenNumber } : {}),
    sessionName: effectiveSessionName,
    schedulingType,
    amount: amount ? Number(amount) : 200,
    paymentThrough: resolvedPaymentThrough,
    patientCode: patient.patientCode,
    notes: notes || "",
    isOfflineRegister: true,
    uploadToken,
  };

  const resolvedAmount = amount ? Number(amount) : 200;
  const nowTs = new Date();

  const initialPaymentStatus = isPaid ? "paid" : "unpaid";

  const appointment = await db.transaction(async (tx) => {
    const canQueueToday =
      isPaid &&
      isTodayBooking &&
      (effectiveSessionName === "morning" || (await isMorningSessionEnded(tx, date)));

    const [created] = await tx
      .insert(appointmentsTable)
      .values({
        patientId: patient!.id,
        patientName: patientName.trim(),
        patientPhone: formattedPhone,
        patientEmail: cleanEmail,
        date,
        timeSlot: effectiveTimeSlot,
        schedulingType,
        sessionName: effectiveSessionName,
        tokenNumber: allocatedTokenNumber,
        tokenStatus: "waiting",
        reason: "Offline Walk-in Registration",
        notes: JSON.stringify(notesObj),
        status: canQueueToday ? "arrived" : "pending",
        paymentStatus: initialPaymentStatus,
        paymentMode: resolvedPaymentThrough ? resolvedPaymentThrough.toLowerCase() : null,
        paymentThrough: resolvedPaymentThrough,
        paymentAmount: resolvedAmount,
        paidAt: isPaid ? nowTs : null,
        queueEnteredAt: null,
        queuePosition: null,
        arrivedAt: canQueueToday ? nowTs : null,
      })
      .returning();

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
    await tx.insert(offlineQrTokensTable).values({
      token: uploadToken,
      patientId: patient!.id,
      appointmentId: created.id,
      expiresAt,
    });

    if (canQueueToday) {
      const promoted = await promoteNextInSessionQueue(tx, date, effectiveSessionName);
      const match = promoted.find((p) => p.id === created.id);
      if (match) return match;
    }

    return created;
  });

  const serialized = {
    ...serializeAppt(appointment),
    patientId: patient.id,
    patientCode: patient.patientCode,
    patientName: patient.name,
    patientPhone: formattedPhone,
    patientEmail: patient.email || "",
    age: patient.age,
    gender: patient.gender,
    address: patient.address || "",
    token: formatToken(token),
    amount: amount ? Number(amount) : 200,
    paymentThrough: resolvedPaymentThrough,
  };

  notifyNewAppointment(serialized);
  broadcastInHouseQueueUpdated({
    id: appointment.id,
    status: appointment.status,
    paymentStatus: appointment.paymentStatus,
  });

  console.log("[appointment-email] Offline notification skipped.");

  res.status(201).json(serialized);
}

router.post("/offline", requireAdmin, handleOfflineRegister);

// ── Public: Book (walk-in) ────────────────────────────────────
router.post("/", verifyRecaptcha("appointment_booking"), async (req, res) => {
  const parsed = CreateAppointmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: parsed.error.message });
    return;
  }
  const data = parsed.data;

  const isSunday = new Date(data.date + "T12:00:00+05:30").getDay() === 0;
  const [settings] = await db.select().from(siteSettingsTable);
  const requestedType =
    req.query.schedulingType === "TOKEN_BASED" || req.query.schedulingType === "TIME_BASED"
      ? (req.query.schedulingType as "TOKEN_BASED" | "TIME_BASED")
      : null;
  const schedulingType = requestedType || settings?.offlineSchedulingType || "TIME_BASED";
  const activeOnlineMode = settings?.onlineSchedulingType || "TIME_BASED";

  const configuredTimeMStart = settings?.timeMorningStart || "10:00 AM";
  const configuredTimeMEnd = settings?.timeMorningEnd || "01:30 PM";
  const configuredTimeEStart = settings?.timeEveningStart || "06:00 PM";
  const configuredTimeEEnd = settings?.timeEveningEnd || "10:00 PM";
  const interval = settings?.timeSlotIntervalMinutes || 15;

  const isMorningSession =
    data.timeSlot.includes("10 AM") ||
    data.timeSlot.includes("1:30 PM") ||
    data.timeSlot.includes("12:30 PM") ||
    data.timeSlot.includes("1 PM") ||
    data.timeSlot.includes("9 AM") ||
    data.timeSlot.includes("Morning") ||
    data.timeSlot.includes(configuredTimeMStart) ||
    data.timeSlot.includes(configuredTimeMEnd);
  const isEveningSession =
    data.timeSlot.includes("6 PM") ||
    data.timeSlot.includes("10 PM") ||
    data.timeSlot.includes("4 PM") ||
    data.timeSlot.includes("5 PM") ||
    data.timeSlot.includes("Evening") ||
    data.timeSlot.includes(configuredTimeEStart) ||
    data.timeSlot.includes(configuredTimeEEnd);

  let generatedToken: string | null = null;
  let allocatedTokenNum: number | null = null;
  const sessionNameForBooking: "morning" | "evening" | null = isMorningSession ? "morning" : isEveningSession ? "evening" : null;

  if (schedulingType === "TOKEN_BASED" && sessionNameForBooking) {
    const [customTiming] = await db
      .select()
      .from(customDayTimingsTable)
      .where(and(eq(customDayTimingsTable.date, data.date), eq(customDayTimingsTable.deleteColumn, 0)));

    const isEnabled = sessionNameForBooking === "morning"
      ? (customTiming ? customTiming.morningEnabled : (settings?.tokenMorningEnabled ?? true))
      : (customTiming ? customTiming.eveningEnabled : (settings?.tokenEveningEnabled ?? true));

    if (!isEnabled) {
      res.status(400).json({ error: "session_disabled", message: `${sessionNameForBooking === "morning" ? "Morning" : "Evening"} session is closed on this date.` });
      return;
    }

    const maxTokens = sessionNameForBooking === "morning"
      ? (customTiming?.morningMaxTokens ?? settings?.tokenMorningMaxTokens ?? 30)
      : (customTiming?.eveningMaxTokens ?? settings?.tokenEveningMaxTokens ?? 40);

    try {
      await db.transaction(async (tx) => {
        await assertSessionCapacity(tx, data.date, sessionNameForBooking, maxTokens);
      });
    } catch (err: any) {
      res.status(409).json({ error: "slot_unavailable", message: err.message || "Maximum capacity reached for this session." });
      return;
    }
  } else if (isMorningSession || isEveningSession) {
    const [customTiming] = await db
      .select()
      .from(customDayTimingsTable)
      .where(and(eq(customDayTimingsTable.date, data.date), eq(customDayTimingsTable.deleteColumn, 0)));

    const defaultMorningSlots = generateTimeSlots(configuredTimeMStart, isSunday ? "01:00 PM" : configuredTimeMEnd, interval).length;
    const defaultEveningSlots = isSunday ? 0 : generateTimeSlots(configuredTimeEStart, configuredTimeEEnd, interval).length;
    let maxSlots = isMorningSession ? defaultMorningSlots : defaultEveningSlots;
    if (customTiming) {
      if (isMorningSession) {
        maxSlots = customTiming.morningEnabled
          ? generateTimeSlots(customTiming.morningStart, customTiming.morningEnd, customTiming.slotIntervalMinutes).length
          : 0;
      } else {
        maxSlots = customTiming.eveningEnabled
          ? generateTimeSlots(customTiming.eveningStart, customTiming.eveningEnd, customTiming.slotIntervalMinutes).length
          : 0;
      }
    }

    const existing = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.date, data.date),
          ne(appointmentsTable.status, "cancelled"),
          eq(appointmentsTable.deleteColumn, 0)
        )
      );

    const sessionBooked = existing.filter((a) => {
      if (isMorningSession) {
        return (
          a.timeSlot.includes("10 AM") ||
          a.timeSlot.includes("1:30 PM") ||
          a.timeSlot.includes("1 PM") ||
          a.timeSlot.includes("9 AM") ||
          a.timeSlot.includes("Morning") ||
          a.timeSlot.startsWith("08:") ||
          a.timeSlot.startsWith("09:") ||
          a.timeSlot.startsWith("10:") ||
          a.timeSlot.startsWith("11:") ||
          a.timeSlot.startsWith("12:") ||
          a.timeSlot.startsWith("13:") ||
          a.timeSlot.startsWith("01:") ||
          a.timeSlot.startsWith("1:")
        );
      } else {
        return (
          a.timeSlot.includes("6 PM") ||
          a.timeSlot.includes("4 PM") ||
          a.timeSlot.includes("Evening") ||
          a.timeSlot.startsWith("16:") ||
          a.timeSlot.startsWith("17:") ||
          a.timeSlot.startsWith("18:") ||
          a.timeSlot.startsWith("19:") ||
          a.timeSlot.startsWith("20:") ||
          a.timeSlot.startsWith("21:") ||
          a.timeSlot.startsWith("04:") ||
          a.timeSlot.startsWith("05:") ||
          a.timeSlot.startsWith("06:") ||
          a.timeSlot.startsWith("07:") ||
          a.timeSlot.startsWith("08:") ||
          a.timeSlot.startsWith("09:")
        );
      }
    });

    if (sessionBooked.length >= maxSlots) {
      res.status(409).json({ error: "slot_unavailable", message: `No slots available for ${data.timeSlot} on this date.` });
      return;
    }
  } else {
    const existing = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.date, data.date),
          eq(appointmentsTable.timeSlot, data.timeSlot),
          eq(appointmentsTable.status, "confirmed"),
          eq(appointmentsTable.deleteColumn, 0)
        )
      );

    if (existing.length > 0) {
      res.status(409).json({ error: "slot_unavailable", message: "This time slot is already booked" });
      return;
    }
  }

  // Optionally link to a logged-in or existing patient account
  let patientId: number | null = null;
  let linkedPatientCode: string | null = null;

  const patientToken = req.cookies?.patient_session;
  if (patientToken) {
    const linkedPatient = await verifyPatientSession(patientToken);
    if (linkedPatient) {
      patientId = linkedPatient.id;
      linkedPatientCode = linkedPatient.patientCode ?? null;
    }
  }

  if (!patientId) {
    const existingPatient = await findExistingPatientByPhoneOrEmail(data.patientPhone, data.patientEmail);
    if (existingPatient) {
      patientId = existingPatient.id;
      linkedPatientCode = existingPatient.patientCode ?? null;
    } else {
      const allocated = await registerNewPatientWithNextId({
        name: data.patientName,
        phone: data.patientPhone,
        email: data.patientEmail,
      });
      patientId = allocated.id;
      linkedPatientCode = allocated.patientCode ?? null;
    }
  }

  const uploadToken = randomBytes(32).toString("hex");

  const notesObj: any = {
    ...(generatedToken ? { token: generatedToken } : {}),
    ...(allocatedTokenNum !== null ? { tokenNumber: allocatedTokenNum } : {}),
    sessionName: sessionNameForBooking,
    schedulingType: (isMorningSession || isEveningSession) ? schedulingType : "TIME_BASED",
    isOfflineRegister: true,
    ...(linkedPatientCode ? { patientCode: linkedPatientCode } : {}),
    uploadToken,
  };
  const notesPayload = JSON.stringify(notesObj);

  const [appointment] = await db
    .insert(appointmentsTable)
    .values({
      patientName: data.patientName,
      patientPhone: data.patientPhone,
      patientEmail: data.patientEmail ?? null,
      date: data.date,
      timeSlot: data.timeSlot,
      schedulingType: (isMorningSession || isEveningSession) ? schedulingType : "TIME_BASED",
      sessionName: sessionNameForBooking,
      tokenNumber: allocatedTokenNum,
      tokenStatus: "waiting",
      reason: data.reason ?? null,
      notes: notesPayload,
      status: "pending",
      patientId,
      deleteColumn: 0,
    })
    .returning();

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  await db.insert(offlineQrTokensTable).values({
    token: uploadToken,
    patientId,
    appointmentId: appointment.id,
    expiresAt,
  });

  const frontendUrl = getFrontendUrl(req);
  const uploadUrl = `${frontendUrl}/portal/document-upload?token=${uploadToken}`;

  const serialized = {
    ...serializeAppt(appointment),
    ...(linkedPatientCode ? { patientCode: linkedPatientCode } : {}),
  };
  notifyNewAppointment(serialized);
  broadcastInHouseQueueUpdated({
    id: appointment.id,
    status: appointment.status,
    paymentStatus: appointment.paymentStatus,
  });

  // Send acknowledgement email if patient provided email (fire and forget)
  if (data.patientEmail) {
    console.log("[appointment-email] Sending offline appointment notification.");
    sendAppointmentAckEmail({
      to: data.patientEmail,
      patientName: data.patientName,
      type: "offline",
      date: data.date,
      timeSlot: data.timeSlot,
      reason: data.reason ?? undefined,
    }).catch((err) => console.error("[email] offline ack failed:", err));
  }

  if (appointment.patientId) {
    createPatientNotification({
      patientId: appointment.patientId,
      appointmentId: appointment.id,
      appointmentType: "offline",
      notificationType: "APPOINTMENT_BOOKED",
      title: "Offline Appointment Booked",
      message: `Your offline consultation on ${appointment.date}${appointment.timeSlot ? ` (${appointment.timeSlot})` : ""} has been booked.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${appointment.id}`,
      dedupeKey: `appt_booked:offline:${appointment.id}`,
    }).catch(() => {});

    sendWhatsAppNotification({
      event: "APPOINTMENT_BOOKED",
      patientId: appointment.patientId,
      recipientPhone: appointment.patientPhone,
      appointmentId: appointment.id,
      appointmentType: "offline",
      dedupeKey: `wa:appt_booked:offline:${appointment.id}`,
      data: {
        patientName: appointment.patientName,
        date: appointment.date,
        timeSlot: appointment.timeSlot,
        schedulingType: appointment.schedulingType,
        sessionName: appointment.sessionName,
        tokenNumber: appointment.tokenNumber,
      },
    }).catch(() => {});

    if (appointment.schedulingType === "TOKEN_BASED" && appointment.tokenNumber) {
      sendWhatsAppNotification({
        event: "TOKEN_ASSIGNED",
        patientId: appointment.patientId,
        recipientPhone: appointment.patientPhone,
        appointmentId: appointment.id,
        appointmentType: "offline",
        dedupeKey: `wa:token_assigned:offline:${appointment.id}:${appointment.tokenNumber}`,
        data: {
          patientName: appointment.patientName,
          date: appointment.date,
          sessionName: appointment.sessionName,
          tokenNumber: appointment.tokenNumber,
        },
      }).catch(() => {});
    }

    scheduleAppointmentReminders({
      patientId: appointment.patientId,
      appointmentId: appointment.id,
      appointmentType: "offline",
      schedulingType: appointment.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED",
      date: appointment.date,
      startTime: appointment.timeSlot,
      sessionName: appointment.sessionName,
    }).catch(() => {});
  }

  res.status(201).json(serialized);
});

// ── Admin: List ───────────────────────────────────────────────
// Lightweight summary used by the admin dashboard. Keep the legacy list API
// unchanged for clients that need full appointment records and upload links.
router.get("/summary", requireAdmin, async (_req, res) => {
  const [counts] = await db
    .select({
      totalCount: count(),
      pendingCount: sql<number>`count(*) FILTER (WHERE ${appointmentsTable.status} IN ('pending', 'confirmed'))::int`,
      completedCount: sql<number>`count(*) FILTER (WHERE ${appointmentsTable.status} = 'completed')::int`,
    })
    .from(appointmentsTable)
    .where(eq(appointmentsTable.deleteColumn, 0));

  const recentAppointments = await db
    .select({
      id: appointmentsTable.id,
      patientName: appointmentsTable.patientName,
      patientPhone: appointmentsTable.patientPhone,
      date: appointmentsTable.date,
      timeSlot: appointmentsTable.timeSlot,
      status: appointmentsTable.status,
      createdAt: appointmentsTable.createdAt,
      patient: {
        name: patientsTable.name,
        phone: patientsTable.phone,
      },
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .where(eq(appointmentsTable.deleteColumn, 0))
    .orderBy(desc(appointmentsTable.createdAt))
    .limit(10);

  res.json({ ...counts, recentAppointments });
});

router.get("/", requireAdmin, async (req, res) => {
  const { status, date, month } = req.query as Record<string, string>;

  const conditions = [eq(appointmentsTable.deleteColumn, 0)];
  if (status && status !== "all") {
    if (status === "rescheduled" || status === "reschedule_proposed") {
      conditions.push(inArray(appointmentsTable.status, ["rescheduled", "reschedule_proposed", "reschedule_accepted"]));
    } else {
      conditions.push(eq(appointmentsTable.status, status));
    }
  }
  if (date) conditions.push(eq(appointmentsTable.date, date));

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
      rescheduleDates: appointmentsTable.rescheduleDates,
      rescheduleChosen: appointmentsTable.rescheduleChosen,
      followUpDate: appointmentsTable.followUpDate,
      followUpConfirmed: appointmentsTable.followUpConfirmed,
      createdAt: appointmentsTable.createdAt,
      schedulingType: appointmentsTable.schedulingType,
      sessionName: appointmentsTable.sessionName,
      tokenNumber: appointmentsTable.tokenNumber,
      tokenStatus: appointmentsTable.tokenStatus,
      isCompanion: appointmentsTable.isCompanion,
      parentAppointmentId: appointmentsTable.parentAppointmentId,
      parentOnlineAppointmentId: appointmentsTable.parentOnlineAppointmentId,
      patientCode: patientsTable.patientCode,
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .where(and(...conditions))
    .orderBy(desc(appointmentsTable.createdAt));

  const missingCodeAppts = appts.filter((a) => !a.patientCode);
  if (missingCodeAppts.length > 0) {
    const { byPhone, byEmail } = await batchFindPatientsByPhoneOrEmail(
      missingCodeAppts.map((a) => ({ phone: a.patientPhone, email: a.patientEmail }))
    );
    for (const a of missingCodeAppts) {
      const digits = a.patientPhone ? a.patientPhone.replace(/\D/g, "").slice(-10) : "";
      const email = a.patientEmail ? a.patientEmail.trim().toLowerCase() : "";
      const existing = (digits.length === 10 ? byPhone.get(digits) : undefined) || (email ? byEmail.get(email) : undefined);
      if (existing) {
        a.patientCode = existing.patientCode;
        if (!a.patientId) {
          a.patientId = existing.id;
          db.update(appointmentsTable).set({ patientId: existing.id }).where(eq(appointmentsTable.id, a.id)).catch(() => {});
        }
      }
    }
  }

  let filtered = appts;
  if (month) filtered = appts.filter((a) => a.date.startsWith(month));

  const apptIds = filtered.map((a) => a.id).filter(Boolean);
  const qrRecords = apptIds.length > 0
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
  const tokensToInsert: Array<{ token: string; patientId: number; appointmentId: number; expiresAt: Date }> = [];
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const serializedList = filtered.map((a) => {
    let uploadToken = tokenMap.get(a.id);
    if (!uploadToken && a.notes && typeof a.notes === "string" && a.notes.includes("uploadToken")) {
      try {
        const parsed = JSON.parse(a.notes);
        if (parsed.uploadToken && typeof parsed.uploadToken === "string") {
          uploadToken = parsed.uploadToken;
          if (a.patientId) {
            tokensToInsert.push({ token: parsed.uploadToken, patientId: a.patientId, appointmentId: a.id, expiresAt });
          }
        }
      } catch {}
    }

    if (!uploadToken && a.patientId) {
      uploadToken = randomBytes(32).toString("hex");
      tokensToInsert.push({ token: uploadToken, patientId: a.patientId, appointmentId: a.id, expiresAt });
    }

    return serializeAppt(a);
  });

  if (tokensToInsert.length > 0) {
    db.insert(offlineQrTokensTable).values(tokensToInsert).onConflictDoNothing().catch(() => {});
  }

  res.json(serializedList);
});

// ── Helper to fetch full appointment with patientCode ─────────
export async function getFullAppointment(id: number, req?: any) {
  const [appt] = await db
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
      rescheduleDates: appointmentsTable.rescheduleDates,
      rescheduleChosen: appointmentsTable.rescheduleChosen,
      followUpDate: appointmentsTable.followUpDate,
      followUpConfirmed: appointmentsTable.followUpConfirmed,
      createdAt: appointmentsTable.createdAt,
      schedulingType: appointmentsTable.schedulingType,
      sessionName: appointmentsTable.sessionName,
      tokenNumber: appointmentsTable.tokenNumber,
      tokenStatus: appointmentsTable.tokenStatus,
      isCompanion: appointmentsTable.isCompanion,
      parentAppointmentId: appointmentsTable.parentAppointmentId,
      parentOnlineAppointmentId: appointmentsTable.parentOnlineAppointmentId,
      patientCode: patientsTable.patientCode,
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

  if (!appt) return null;

  if (!appt.patientCode) {
    const existing = await findExistingPatientByPhoneOrEmail(appt.patientPhone, appt.patientEmail);
    if (existing) {
      if (!appt.patientId) {
        await db.update(appointmentsTable).set({ patientId: existing.id }).where(eq(appointmentsTable.id, id)).catch(() => {});
      }
      appt.patientCode = existing.patientCode;
    }
  }

  // Look for latest upload token in offlineQrTokensTable
  let [qrRecord] = await db
    .select()
    .from(offlineQrTokensTable)
    .where(eq(offlineQrTokensTable.appointmentId, id))
    .orderBy(desc(offlineQrTokensTable.id));

  let uploadToken = qrRecord?.token || null;
  if (!uploadToken && appt.notes && typeof appt.notes === "string" && appt.notes.includes("uploadToken")) {
    try {
      const parsed = JSON.parse(appt.notes);
      if (parsed.uploadToken && typeof parsed.uploadToken === "string") {
        const tok: string = parsed.uploadToken;
        uploadToken = tok;
        if (appt.patientId) {
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
          await db
            .insert(offlineQrTokensTable)
            .values({
              token: tok,
              patientId: appt.patientId,
              appointmentId: appt.id,
              expiresAt,
            })
            .onConflictDoNothing()
            .catch(() => {});
        }
      }
    } catch {}
  }

  if (!uploadToken && appt.patientId) {
    uploadToken = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    try {
      await db
        .insert(offlineQrTokensTable)
        .values({
          token: uploadToken,
          patientId: appt.patientId,
          appointmentId: appt.id,
          expiresAt,
        })
        .onConflictDoNothing();
    } catch {}
  }

  return {
    ...serializeAppt(appt),
    uploadToken: uploadToken ?? null,
  };
}

async function resolveQrRecord(rawToken: string) {
  if (!rawToken || typeof rawToken !== "string") return null;
  const tokenStr = rawToken.trim();
  if (!tokenStr) return null;

  // 1. Direct lookup in offlineQrTokensTable
  let [qrRecord] = await db
    .select()
    .from(offlineQrTokensTable)
    .where(eq(offlineQrTokensTable.token, tokenStr));

  if (qrRecord) return qrRecord;

  // 2. Safe fallback: check if any appointment notes JSON contains this exact uploadToken
  const [candidateByNotes] = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        sql`notes LIKE '%' || ${tokenStr} || '%'`,
        eq(appointmentsTable.deleteColumn, 0)
      )
    )
    .limit(1);

  if (candidateByNotes && candidateByNotes.patientId) {
    let parsedNotes: any = null;
    try {
      parsedNotes = JSON.parse(candidateByNotes.notes || "{}");
    } catch {}

    if (parsedNotes && parsedNotes.uploadToken === tokenStr) {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const [inserted] = await db
        .insert(offlineQrTokensTable)
        .values({
          token: tokenStr,
          patientId: candidateByNotes.patientId,
          appointmentId: candidateByNotes.id,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted) return inserted;

      const [existing] = await db
        .select()
        .from(offlineQrTokensTable)
        .where(eq(offlineQrTokensTable.token, tokenStr));
      return existing || null;
    }
  }

  return null;
}

// ── Temporary QR Code Medical Document Upload Verification ─────
router.get([
  "/upload-documents",
  "/upload-documents/:token",
  "/patient/offline-upload/:token",
  "/portal/offline-upload/:token",
  "/portal/document-upload",
  "/portal/document-upload/:token"
], async (req, res) => {
  const token = (req.params.token || req.query.token) as string;
  if (!token || typeof token !== "string" || !token.trim()) {
    res.status(400).json({
      valid: false,
      error: "missing_token",
      message: "Please scan the QR code provided by Susruta Hospital."
    });
    return;
  }

  const cleanToken = token.trim();
  const qrRecord = await resolveQrRecord(cleanToken);

  if (!qrRecord) {
    res.status(404).json({
      valid: false,
      error: "invalid_token",
      message: "This QR code is invalid or not recognized. Please scan the QR code provided by Susruta Hospital."
    });
    return;
  }

  if (qrRecord.expiresAt < new Date()) {
    res.status(410).json({
      valid: false,
      error: "expired",
      message: "This QR code has expired (valid for 24 hours). Please contact Susruta Hospital or request a new QR code."
    });
    return;
  }

  const [patient] = await db.select().from(patientsTable).where(and(eq(patientsTable.id, qrRecord.patientId), eq(patientsTable.deleteColumn, 0)));
  const [appointment] = await db.select().from(appointmentsTable).where(and(eq(appointmentsTable.id, qrRecord.appointmentId), eq(appointmentsTable.deleteColumn, 0)));

  if (!patient || !appointment) {
    res.status(404).json({
      valid: false,
      error: "invalid_token",
      message: "This QR code is invalid or not recognized. Please contact Susruta Hospital."
    });
    return;
  }

  let tokenStr = "001";
  try {
    const parsed = JSON.parse(appointment.notes || "{}");
    if (parsed.token) tokenStr = formatToken(parsed.token);
  } catch {}

  res.json({
    valid: true,
    patientName: patient.name,
    patientCode: patient.patientCode || `ID #${patient.id}`,
    appointmentDate: appointment.date,
    timeSlot: appointment.timeSlot,
    token: formatToken(tokenStr),
    expiresAt: qrRecord.expiresAt,
  });
});

// ── Temporary QR Code Medical Document Upload Submission ────────
router.post([
  "/upload-documents/documents",
  "/upload-documents/:token/documents",
  "/patient/offline-upload/:token/documents",
  "/portal/offline-upload/:token/documents",
  "/portal/document-upload/documents",
  "/portal/document-upload/:token/documents"
], async (req, res) => {
  const token = (req.params.token || req.query.token || req.body.token) as string;
  const { name, objectPath, contentType, size } = req.body;

  if (!token || typeof token !== "string" || !token.trim()) {
    res.status(400).json({ error: "missing_token", message: "Please scan the QR code provided by Susruta Hospital." });
    return;
  }

  if (!name || !objectPath || typeof name !== "string" || typeof objectPath !== "string") {
    res.status(400).json({ error: "missing_fields", message: "Document name and objectPath are required." });
    return;
  }

  const cleanObjectPath = objectPath.trim();
  if (!cleanObjectPath.startsWith("/objects/") || cleanObjectPath.includes("..")) {
    res.status(400).json({ error: "invalid_object_path", message: "Invalid document storage path." });
    return;
  }

  const fileSize = Number(size) || 0;
  if (fileSize < 0 || fileSize > 15 * 1024 * 1024) {
    res.status(400).json({ error: "invalid_file_size", message: "Document exceeds maximum allowed size (15MB)." });
    return;
  }

  const cleanToken = token.trim();
  const qrRecord = await resolveQrRecord(cleanToken);

  if (!qrRecord) {
    res.status(404).json({ error: "invalid_token", message: "This QR code is invalid or not recognized. Please scan the QR code provided by Susruta Hospital." });
    return;
  }

  if (qrRecord.expiresAt < new Date()) {
    res.status(410).json({
      error: "expired",
      message: "This QR code has expired (valid for 24 hours). Please contact Susruta Hospital or request a new QR code."
    });
    return;
  }

  const [doc] = await db.insert(patientDocumentsTable).values({
    patientId: qrRecord.patientId,
    name: String(name).trim().slice(0, 255),
    objectPath: cleanObjectPath,
    contentType: String(contentType || "application/octet-stream").trim().slice(0, 150),
    size: fileSize,
    deleteColumn: 0,
  }).returning();

  // Also record metadata in appointment.notes while preserving existing properties
  const [appointment] = await db.select().from(appointmentsTable).where(and(eq(appointmentsTable.id, qrRecord.appointmentId), eq(appointmentsTable.deleteColumn, 0)));
  if (appointment) {
    let parsedNotes: any = {};
    try {
      parsedNotes = JSON.parse(appointment.notes || "{}");
    } catch {
      parsedNotes = { notes: appointment.notes || "" };
    }
    const existingDocs = Array.isArray(parsedNotes.documents) ? parsedNotes.documents : [];
    existingDocs.push({
      id: doc.id,
      name: doc.name,
      objectPath: doc.objectPath,
      contentType: doc.contentType,
      size: doc.size,
    });
    parsedNotes.documents = existingDocs;
    if (!parsedNotes.uploadToken) {
      parsedNotes.uploadToken = qrRecord.token;
    }
    await db.update(appointmentsTable).set({ notes: JSON.stringify(parsedNotes) }).where(eq(appointmentsTable.id, appointment.id));
  }

  res.json({ success: true, message: "Document uploaded successfully", document: doc });
});

// ── GET /api/appointments/queue-display — public waiting-room snapshot (minimum info) ──
router.get("/queue-display", async (_req, res) => {
  try {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

    const rows = await db
      .select({
        id: appointmentsTable.id,
        patientId: appointmentsTable.patientId,
        patientPhone: appointmentsTable.patientPhone,
        patientEmail: appointmentsTable.patientEmail,
        status: appointmentsTable.status,
        queuePosition: appointmentsTable.queuePosition,
        queueEnteredAt: appointmentsTable.queueEnteredAt,
        tokenNumber: appointmentsTable.tokenNumber,
        realPatientCode: patientsTable.patientCode,
      })
      .from(appointmentsTable)
      .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
      .where(
        and(
          eq(appointmentsTable.date, today),
          eq(appointmentsTable.status, "in_queue"),
          eq(appointmentsTable.deleteColumn, 0)
        )
      );

    const missingCodes = rows.filter((r) => !r.realPatientCode);
    const { byPhone, byEmail } = missingCodes.length > 0
      ? await batchFindPatientsByPhoneOrEmail(
          missingCodes.map((r) => ({ phone: r.patientPhone, email: r.patientEmail }))
        )
      : { byPhone: new Map(), byEmail: new Map() };

    const queue = rows
      .sort((a, b) => {
        const pa = a.queuePosition ?? 999999;
        const pb = b.queuePosition ?? 999999;
        if (pa !== pb) return pa - pb;
        const ta = a.queueEnteredAt ? new Date(a.queueEnteredAt).getTime() : 0;
        const tb = b.queueEnteredAt ? new Date(b.queueEnteredAt).getTime() : 0;
        if (ta !== tb) return ta - tb;
        const tokA = a.tokenNumber ?? 999999;
        const tokB = b.tokenNumber ?? 999999;
        if (tokA !== tokB) return tokA - tokB;
        return a.id - b.id;
      })
      .slice(0, MAX_ACTIVE_QUEUE_PER_SESSION)
      .map((r) => {
        const digits = r.patientPhone ? r.patientPhone.replace(/\D/g, "").slice(-10) : "";
        const email = r.patientEmail ? r.patientEmail.trim().toLowerCase() : "";
        const fallbackPatient =
          (digits.length === 10 ? byPhone.get(digits) : undefined) ||
          (email ? byEmail.get(email) : undefined);
        const resolvedCode =
          r.realPatientCode ||
          fallbackPatient?.patientCode ||
          (r.patientId ? `P${String(r.patientId).padStart(3, "0")}` : null);
        return {
          patientCode: resolvedCode || "—",
          status: r.status,
        };
      });

    res.json({ queue, capacity: MAX_ACTIVE_QUEUE_PER_SESSION, count: queue.length });
  } catch (err: any) {
    console.error("[Queue Display Error]:", err);
    res.status(500).json({ error: "fetch_error", message: "Failed to load queue." });
  }
});

// ── GET /api/appointments/queue-display/stream — public SSE for live queue-display updates ──
router.get("/queue-display/stream", (_req, res) => {
  addQueueDisplaySseClient(res);
  res.write(": connected\n\n");
});

// ── Admin: Get one ────────────────────────────────────────────
router.get("/:id", requireAdmin, async (req, res, next) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { return next(); }
  const serialized = await getFullAppointment(id, req);
  if (!serialized) { res.status(404).json({ error: "not_found" }); return; }
  res.json(serialized);
});

// ── Admin: Update (approve / cancel / notes) ──────────────────
router.patch("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const parsed = UpdateAppointmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: parsed.error.message });
    return;
  }
  const updates: Record<string, unknown> = {};
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;
  if (parsed.data.status === "confirmed") {
    const [existing] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, id));
    if (existing && existing.status === "reschedule_proposed" && existing.rescheduleDates) {
      try {
        const rawOptions = JSON.parse(existing.rescheduleDates);
        const chosen = existing.rescheduleChosen;
        const opt = rawOptions.find((o: any) => (typeof o === "string" ? o : o.date) === chosen) || rawOptions[0];
        if (opt) {
          const optDate = typeof opt === "string" ? opt : opt.date;
          const optTime = typeof opt === "object" && opt.time ? opt.time : existing.timeSlot;
          if (optDate) updates.date = optDate.slice(0, 10);
          if (optTime) updates.timeSlot = optTime.slice(0, 20);
          updates.rescheduleChosen = optDate.slice(0, 10);
        }
      } catch {}
    }
  }
  if (parsed.data.notes !== undefined) {
    const [existing] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, id));
    if (existing && existing.notes && existing.notes.startsWith("{")) {
      try {
        const parsedExisting = JSON.parse(existing.notes);
        parsedExisting.notes = parsed.data.notes;
        updates.notes = JSON.stringify(parsedExisting);
      } catch {
        updates.notes = parsed.data.notes;
      }
    } else {
      updates.notes = parsed.data.notes;
    }
  }

  const [updated] = await db.update(appointmentsTable).set(updates).where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0))).returning();
  if (!updated) { res.status(404).json({ error: "not_found" }); return; }
  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
    if (parsed.data.status === "confirmed") {
      dispatchPatientEvent({
        patientId: updated.patientId,
        recipientEmail: updated.patientEmail,
        appointmentId: updated.id,
        appointmentType: "offline",
        notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CONFIRMED,
        title: "Appointment Confirmed",
        message: `Your offline consultation on ${updated.date}${updated.timeSlot ? ` (${updated.timeSlot})` : ""} is confirmed.`,
        relatedEntity: "appointment",
        navTarget: `appointments:${updated.id}`,
        dedupeKey: `appt_confirmed:offline:${updated.id}:${updated.date}:${updated.timeSlot}`,
        sendEmail: (email) =>
          sendAppointmentEventEmail({
            to: email,
            patientName: updated.patientName,
            eventType: "APPOINTMENT_CONFIRMED",
            consultationType: "offline",
            date: updated.date,
            timeSlot: updated.timeSlot,
            statusLabel: "Confirmed",
          }),
      }).catch(() => {});

      sendWhatsAppNotification({
        event: "APPOINTMENT_CONFIRMED",
        patientId: updated.patientId,
        recipientPhone: updated.patientPhone,
        appointmentId: updated.id,
        appointmentType: "offline",
        dedupeKey: `wa:appt_confirmed:offline:${updated.id}:${updated.date}:${updated.timeSlot}`,
        data: {
          patientName: updated.patientName,
          date: updated.date,
          timeSlot: updated.timeSlot,
          schedulingType: updated.schedulingType,
          sessionName: updated.sessionName,
          tokenNumber: updated.tokenNumber,
        },
      }).catch(() => {});

      if (updates.date || updates.timeSlot) {
        rescheduleAppointmentReminders({
          patientId: updated.patientId,
          appointmentId: updated.id,
          appointmentType: "offline",
          schedulingType: updated.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED",
          date: updated.date,
          startTime: updated.timeSlot,
          sessionName: updated.sessionName,
        }).catch(() => {});
      }
    } else if (parsed.data.status === "cancelled") {
      cancelAppointmentReminders("offline", updated.id, "admin_cancelled").catch(() => {});
      dispatchPatientEvent({
        patientId: updated.patientId,
        recipientEmail: updated.patientEmail,
        appointmentId: updated.id,
        appointmentType: "offline",
        notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
        title: "Appointment Cancelled",
        message: `Your offline consultation on ${updated.date} has been cancelled.`,
        relatedEntity: "appointment",
        navTarget: `appointments:${updated.id}`,
        dedupeKey: `appt_cancelled:offline:${updated.id}`,
        sendEmail: (email) =>
          sendAppointmentEventEmail({
            to: email,
            patientName: updated.patientName,
            eventType: "APPOINTMENT_CANCELLED",
            consultationType: "offline",
            date: updated.date,
            timeSlot: updated.timeSlot,
            statusLabel: "Cancelled",
          }),
      }).catch(() => {});
      sendWhatsAppNotification({
        event: "APPOINTMENT_CANCELLED",
        patientId: updated.patientId,
        recipientPhone: updated.patientPhone,
        appointmentId: updated.id,
        appointmentType: "offline",
        dedupeKey: `wa:appt_cancelled:offline:${updated.id}`,
        data: {
          patientName: updated.patientName,
          date: updated.date,
          timeSlot: updated.timeSlot,
          schedulingType: updated.schedulingType,
          sessionName: updated.sessionName,
          tokenNumber: updated.tokenNumber,
        },
      }).catch(() => {});
    } else if ((parsed.data.status as string) === "completed") {
      cancelAppointmentReminders("offline", updated.id, "consultation_completed").catch(() => {});
      createPatientNotification({
        patientId: updated.patientId,
        appointmentId: updated.id,
        appointmentType: "offline",
        notificationType: "CONSULTATION_COMPLETED",
        title: "Consultation Completed",
        message: `Your offline consultation on ${updated.date} has been marked completed.`,
        relatedEntity: "appointment",
        navTarget: `appointments:${updated.id}`,
        dedupeKey: `appt_completed:offline:${updated.id}`,
      }).catch(() => {});
      sendWhatsAppNotification({
        event: "CONSULTATION_COMPLETED",
        patientId: updated.patientId,
        recipientPhone: updated.patientPhone,
        appointmentId: updated.id,
        appointmentType: "offline",
        dedupeKey: `wa:appt_completed:offline:${updated.id}`,
        data: { patientName: updated.patientName },
      }).catch(() => {});
    } else if ((parsed.data.status as string) === "in_progress") {
      createPatientNotification({
        patientId: updated.patientId,
        appointmentId: updated.id,
        appointmentType: "offline",
        notificationType: "CONSULTATION_STARTED",
        title: "Consultation Started",
        message: `Your offline consultation with Dr. P. Murali Krishna has started.`,
        relatedEntity: "appointment",
        navTarget: `appointments:${updated.id}`,
        dedupeKey: `appt_started:offline:${updated.id}`,
      }).catch(() => {});
    }
  }
  broadcastInHouseQueueUpdated({ id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus });
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Cancel Appointment (preserves record with status="cancelled") ──
router.patch("/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const lifecycleDeps = getQueueLifecycleDeps();
  const result = await db.transaction(async (tx) => {
    const scheduledDate = await lockAppointmentQueue(tx, id);
    if (!scheduledDate) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date !== scheduledDate) {
      return { errorStatus: 409 as const, error: "schedule_changed", message: "The appointment was rescheduled. Refresh and try again." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "consultation_in_progress", message: "Complete the consultation before changing this appointment." };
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

    const promoted = await promoteInhouseQueueShared(tx, appt.date, lifecycleDeps);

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
    await broadcastInhousePromotionsShared(result.promoted || [], notifyAdminAppointmentUpdated);
  }
  const serialized = await getFullAppointment(id, req);
  if (!result.alreadyCancelled && result.updated && serialized) {
    cancelAppointmentReminders("offline", id, "admin_cancelled").catch(() => {});
    dispatchPatientEvent({
      patientId: serialized.patientId,
      recipientEmail: serialized.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your offline consultation on ${serialized.date} (${serialized.timeSlot}) has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:offline:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: serialized.patientName,
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "offline",
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Mark Arrived ───────────────────────────────────────
router.patch("/:id/arrive", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const result = await arriveAppointmentLifecycle(id, getQueueLifecycleDeps());
  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Cancel Appointment (preserves record with status="cancelled") ──
router.patch("/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const lifecycleDeps = getQueueLifecycleDeps();
  const result = await db.transaction(async (tx) => {
    const scheduledDate = await lockAppointmentQueue(tx, id);
    if (!scheduledDate) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date !== scheduledDate) {
      return { errorStatus: 409 as const, error: "schedule_changed", message: "The appointment was rescheduled. Refresh and try again." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "consultation_in_progress", message: "Complete the consultation before changing this appointment." };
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

    const promoted = await promoteInhouseQueueShared(tx, appt.date, lifecycleDeps);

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
    await broadcastInhousePromotionsShared(result.promoted || [], notifyAdminAppointmentUpdated);
  }
  const serialized = await getFullAppointment(id, req);
  if (!result.alreadyCancelled && result.updated && serialized) {
    cancelAppointmentReminders("offline", id, "admin_cancelled").catch(() => {});
    dispatchPatientEvent({
      patientId: serialized.patientId,
      recipientEmail: serialized.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your offline consultation on ${serialized.date} (${serialized.timeSlot}) has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:offline:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: serialized.patientName,
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "offline",
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Mark Paid ──────────────────────────────────────────
router.patch("/:id/pay", requireAdmin, async (req, res) => {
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
    const result = await payAppointmentLifecycle(id, mode, amount, req.ip || null, getQueueLifecycleDeps());
    if ("errorStatus" in result && result.errorStatus) {
      res.status(result.errorStatus).json({ error: result.error, message: result.message });
      return;
    }

    const serialized = await getFullAppointment(id, req);
    if (serialized?.patientId || serialized?.patientEmail) {
      dispatchPatientEvent({
        patientId: serialized.patientId,
        recipientEmail: serialized.patientEmail,
        appointmentId: id,
        appointmentType: "offline",
        notificationType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUCCESS,
        title: "Payment Successful",
        message: `Payment received (${String(mode).toUpperCase()}) for your offline consultation on ${serialized.date}.`,
        relatedEntity: "payment",
        navTarget: `appointments:${id}`,
        dedupeKey: `payment_success:offline:${id}`,
        sendEmail: (email) =>
          sendPaymentEventEmail({
            to: email,
            patientName: serialized.patientName,
            eventType: "PAYMENT_SUCCESS",
            date: serialized.date,
            timeSlot: serialized.timeSlot,
            paymentMode: String(mode).toUpperCase(),
            amount: typeof amount === "number" ? amount : undefined,
          }),
      }).catch(() => {});
      sendWhatsAppNotification({
        event: "PAYMENT_SUCCESS",
        patientId: serialized.patientId,
        recipientPhone: serialized.patientPhone,
        appointmentId: id,
        appointmentType: "offline",
        dedupeKey: `wa:payment_success:offline:${id}`,
        data: {
          patientName: serialized.patientName,
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          amount: typeof amount === "number" ? amount : undefined,
        },
      }).catch(() => {});
    }
    res.json(serialized);
  } catch (err: any) {
    console.error("[Admin Pay Error]:", err);
    res.status(500).json({ error: "pay_error", message: err?.message || "Failed to record payment." });
  }
});

// ── Admin: Send to Doctor ─────────────────────────────────────
router.patch("/:id/send-to-doctor", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const result = await sendAppointmentToDoctorLifecycle(id, getQueueLifecycleDeps());
  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  const serialized = await getFullAppointment(id, req);
  if (serialized?.patientId) {
    createPatientNotification({
      patientId: serialized.patientId,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: "QUEUE_UPDATED",
      title: "Queue Status Updated",
      message: `Your appointment is now ready and sent to the doctor for consultation.`,
      relatedEntity: "queue",
      navTarget: `appointments:${id}`,
      dedupeKey: `queue_doctor:offline:${id}`,
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Cancel Appointment (preserves record with status="cancelled") ──
router.patch("/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const lifecycleDeps = getQueueLifecycleDeps();
  const result = await db.transaction(async (tx) => {
    const scheduledDate = await lockAppointmentQueue(tx, id);
    if (!scheduledDate) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date !== scheduledDate) {
      return { errorStatus: 409 as const, error: "schedule_changed", message: "The appointment was rescheduled. Refresh and try again." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "consultation_in_progress", message: "Complete the consultation before changing this appointment." };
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

    const promoted = await promoteInhouseQueueShared(tx, appt.date, lifecycleDeps);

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
    await broadcastInhousePromotionsShared(result.promoted || [], notifyAdminAppointmentUpdated);
  }
  const serialized = await getFullAppointment(id, req);
  if (!result.alreadyCancelled && result.updated && serialized) {
    cancelAppointmentReminders("offline", id, "admin_cancelled").catch(() => {});
    dispatchPatientEvent({
      patientId: serialized.patientId,
      recipientEmail: serialized.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your offline consultation on ${serialized.date} (${serialized.timeSlot}) has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:offline:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: serialized.patientName,
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "offline",
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Propose Reschedule ─────────────────────────────────
router.patch("/:id/reschedule", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id", message: "Invalid appointment ID." });
    return;
  }

  const { date, timeSlot, slotId, sessionName } = req.body || {};
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  // Check if offline appointment exists
  const [existingAppt] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

  if (!existingAppt) {
    // Check if it is an online appointment
    const onlineRows = await db
      .select({
        appt: onlineAppointmentsTable,
        patient: patientsTable,
        slot: onlineSlotsTable,
      })
      .from(onlineAppointmentsTable)
      .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
      .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
      .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)));

    if (onlineRows.length === 0) {
      res.status(404).json({ error: "not_found", message: "Appointment not found." });
      return;
    }

    const { appt: onlineAppt, patient: onlinePatient, slot: oldSlot } = onlineRows[0];
    const targetSlotId = Number(slotId);
    if (!Number.isFinite(targetSlotId) || targetSlotId <= 0) {
      res.status(400).json({ error: "invalid_slot", message: "Please select an available online slot." });
      return;
    }

    const [targetSlot] = await db
      .select()
      .from(onlineSlotsTable)
      .where(and(eq(onlineSlotsTable.id, targetSlotId), eq(onlineSlotsTable.deleteColumn, 0)));

    if (!targetSlot) {
      res.status(404).json({ error: "slot_not_found", message: "Selected slot was not found." });
      return;
    }
    if (targetSlot.date < todayStr) {
      res.status(400).json({ error: "past_date", message: "Cannot reschedule to a past date." });
      return;
    }
    if (targetSlot.isBooked && targetSlot.id !== onlineAppt.slotId) {
      res.status(409).json({ error: "slot_taken", message: "That slot was just booked. Please select another slot." });
    }

    const onlineUpdated = await db.transaction(async (tx) => {
      if (onlineAppt.slotId !== targetSlot.id) {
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
        })
        .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)))
        .returning();

      return up;
    });

    if (!onlineUpdated) {
      res.status(409).json({ error: "slot_taken", message: "That slot was just booked. Please select another slot." });
      return;
    }

    if (onlinePatient.email && onlinePatient.email.includes("@")) {
      try {
        const rescheduleTimings = await resolvePatientOnlineTimings(targetSlot, onlineUpdated.schedulingType);
        await sendOnlineRescheduleConfirmedEmail({
          to: onlinePatient.email,
          patientName: onlinePatient.name,
          slotDate: targetSlot.date,
          startTime: rescheduleTimings.startTime,
          endTime: rescheduleTimings.endTime,
        });
      } catch (emailErr) {
        console.error("[email] Failed to send online reschedule confirmation email:", emailErr);
      }
    }

    broadcastAppointmentUpdated({
      id: onlineAppt.id,
      joinEnabled: false,
      status: "rescheduled",
      slot: targetSlot,
      rescheduleDates: null,
      rescheduleChosen: targetSlot.date,
    });

    if (onlineUpdated.patientId) {
      notifyPatientAppointmentUpdated(onlineUpdated.patientId);
    }

    rescheduleAppointmentReminders({
      patientId: onlineUpdated.patientId,
      appointmentId: onlineUpdated.id,
      appointmentType: "online",
      schedulingType: "SLOT_BASED",
      date: targetSlot.date,
      startTime: targetSlot.startTime,
    }).catch(() => {});

    res.json({
      id: onlineUpdated.id,
      patientName: onlinePatient.name,
      patientPhone: onlinePatient.phone || "",
      date: targetSlot.date,
      timeSlot: `${targetSlot.startTime} – ${targetSlot.endTime}`,
      status: "rescheduled",
      rescheduleDates: null,
      rescheduleChosen: targetSlot.date,
      paymentStatus: "paid",
      followUpConfirmed: false,
      createdAt: onlineUpdated.createdAt,
    });
    return;
  }

  // Offline direct reschedule
  const targetDate = typeof date === "string" ? date.trim().slice(0, 10) : "";
  const targetTimeSlot = typeof timeSlot === "string" ? timeSlot.trim() : "";

  if (!targetDate || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    res.status(400).json({ error: "invalid_date", message: "Please select a valid date." });
    return;
  }
  if (targetDate < todayStr) {
    res.status(400).json({ error: "past_date", message: "Cannot reschedule to a past date." });
    return;
  }
  if (!targetTimeSlot) {
    res.status(400).json({ error: "invalid_slot", message: "Please select a consultation session or time slot." });
    return;
  }

  const resolvedSession: "morning" | "evening" =
    sessionName === "evening" || targetTimeSlot.toLowerCase().includes("evening") || targetTimeSlot.toLowerCase().includes("pm") && !targetTimeSlot.toLowerCase().includes("1:30") && !targetTimeSlot.toLowerCase().includes("1:00")
      ? "evening"
      : "morning";

  const [updated] = await db
    .update(appointmentsTable)
    .set({
      date: targetDate,
      timeSlot: targetTimeSlot,
      sessionName: existingAppt.schedulingType === "TOKEN_BASED" || sessionName ? resolvedSession : existingAppt.sessionName,
      status: "pending",
      rescheduleChosen: targetDate,
      rescheduleDates: null,
      arrivedAt: null,
      queueEnteredAt: null,
      queuePosition: null,
      sentToDoctorAt: null,
    })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();

  if (updated.patientId || updated.patientEmail) {
    if (updated.patientId) notifyPatientAppointmentUpdated(updated.patientId);
    dispatchPatientEvent({
      patientId: updated.patientId,
      recipientEmail: updated.patientEmail,
      appointmentId: updated.id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
      title: "Appointment Rescheduled",
      message: `Your offline consultation has been rescheduled from ${existingAppt.date} (${existingAppt.timeSlot}) to ${updated.date} (${updated.timeSlot}).`,
      relatedEntity: "appointment",
      navTarget: `appointments:${updated.id}`,
      dedupeKey: `appt_resched:offline:${updated.id}:${updated.date}:${updated.timeSlot}:${Date.now()}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: updated.patientName,
          eventType: "APPOINTMENT_RESCHEDULED",
          consultationType: "offline",
          date: updated.date,
          timeSlot: updated.timeSlot,
          statusLabel: "Rescheduled",
          previousDate: existingAppt.date,
          previousTimeSlot: existingAppt.timeSlot,
        }),
    }).catch(() => {});
    sendWhatsAppNotification({
      event: "APPOINTMENT_RESCHEDULED",
      patientId: updated.patientId,
      recipientPhone: updated.patientPhone,
      appointmentId: updated.id,
      appointmentType: "offline",
      dedupeKey: `wa:appt_resched:offline:${updated.id}:${updated.date}:${updated.timeSlot}:${updated.tokenNumber ?? ""}`,
      data: {
        patientName: updated.patientName,
        previousDate: existingAppt.date,
        previousTimeSlot: existingAppt.timeSlot,
        previousSessionName: existingAppt.sessionName,
        previousTokenNumber: existingAppt.tokenNumber,
        date: updated.date,
        timeSlot: updated.timeSlot,
        schedulingType: updated.schedulingType,
        sessionName: updated.sessionName,
        tokenNumber: updated.tokenNumber,
      },
    }).catch(() => {});
  }
  broadcastInHouseQueueUpdated({ id: updated.id, status: updated.status });
  notifyAdminAppointmentUpdated({ id: updated.id, status: updated.status });

  if (updated.patientId) {
    rescheduleAppointmentReminders({
      patientId: updated.patientId,
      appointmentId: updated.id,
      appointmentType: "offline",
      schedulingType: updated.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED",
      date: updated.date,
      startTime: updated.timeSlot,
      sessionName: updated.sessionName,
    }).catch(() => {});
  }

  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Cancel Appointment (preserves record with status="cancelled") ──
router.patch("/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const lifecycleDeps = getQueueLifecycleDeps();
  const result = await db.transaction(async (tx) => {
    const scheduledDate = await lockAppointmentQueue(tx, id);
    if (!scheduledDate) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date !== scheduledDate) {
      return { errorStatus: 409 as const, error: "schedule_changed", message: "The appointment was rescheduled. Refresh and try again." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "consultation_in_progress", message: "Complete the consultation before changing this appointment." };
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

    const promoted = await promoteInhouseQueueShared(tx, appt.date, lifecycleDeps);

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
    await broadcastInhousePromotionsShared(result.promoted || [], notifyAdminAppointmentUpdated);
  }
  const serialized = await getFullAppointment(id, req);
  if (!result.alreadyCancelled && result.updated && serialized) {
    cancelAppointmentReminders("offline", id, "admin_cancelled").catch(() => {});
    dispatchPatientEvent({
      patientId: serialized.patientId,
      recipientEmail: serialized.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your offline consultation on ${serialized.date} (${serialized.timeSlot}) has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:offline:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: serialized.patientName,
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "offline",
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Set Follow-up Date ─────────────────────────────────
router.patch("/:id/followup", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const { followUpDate } = req.body;
  if (!followUpDate) { res.status(400).json({ error: "missing_date" }); return; }
  const [updated] = await db.update(appointmentsTable)
    .set({ followUpDate, followUpConfirmed: false })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();
  if (!updated) { res.status(404).json({ error: "not_found" }); return; }
  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
  }
  broadcastInHouseQueueUpdated({ id: updated.id, status: updated.status, paymentStatus: updated.paymentStatus });
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Cancel Appointment (preserves record with status="cancelled") ──
router.patch("/:id/cancel", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const lifecycleDeps = getQueueLifecycleDeps();
  const result = await db.transaction(async (tx) => {
    const scheduledDate = await lockAppointmentQueue(tx, id);
    if (!scheduledDate) return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.date !== scheduledDate) {
      return { errorStatus: 409 as const, error: "schedule_changed", message: "The appointment was rescheduled. Refresh and try again." };
    }
    if (appt.status === "completed") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Completed appointments cannot be cancelled." };
    }
    if (appt.status === "in_progress") {
      return { errorStatus: 409 as const, error: "consultation_in_progress", message: "Complete the consultation before changing this appointment." };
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

    const promoted = await promoteInhouseQueueShared(tx, appt.date, lifecycleDeps);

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
    await broadcastInhousePromotionsShared(result.promoted || [], notifyAdminAppointmentUpdated);
  }
  const serialized = await getFullAppointment(id, req);
  if (!result.alreadyCancelled && result.updated && serialized) {
    cancelAppointmentReminders("offline", id, "admin_cancelled").catch(() => {});
    dispatchPatientEvent({
      patientId: serialized.patientId,
      recipientEmail: serialized.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your offline consultation on ${serialized.date} (${serialized.timeSlot}) has been cancelled.`,
      relatedEntity: "appointment",
      navTarget: `appointments:${id}`,
      dedupeKey: `appt_cancelled:offline:${id}`,
      sendEmail: (email) =>
        sendAppointmentEventEmail({
          to: email,
          patientName: serialized.patientName,
          eventType: "APPOINTMENT_CANCELLED",
          consultationType: "offline",
          date: serialized.date,
          timeSlot: serialized.timeSlot,
          statusLabel: "Cancelled",
        }),
    }).catch(() => {});
  }
  res.json(serialized);
});

// ── Admin: Delete ─────────────────────────────────────────────
router.delete("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const [appt] = await db.select().from(appointmentsTable).where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (!appt) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  await db.update(prescriptionsTable).set({ deleteColumn: 1 }).where(and(eq(prescriptionsTable.appointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));
  await db.update(appointmentsTable).set({ deleteColumn: 1 }).where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (appt?.patientId) {
    notifyPatientAppointmentUpdated(appt.patientId);
  }
  res.status(204).send();
});

// ── Token Management Operations (Section 9) ─────────────────
router.get("/tokens", requireAdmin, async (req, res) => {
  const { date, session } = req.query as { date?: string; session?: string };
  if (!date) {
    res.status(400).json({ error: "missing_date", message: "Date is required (YYYY-MM-DD)" });
    return;
  }

  const conditions = [
    eq(appointmentsTable.date, date),
    ne(appointmentsTable.status, "cancelled"),
    eq(appointmentsTable.deleteColumn, 0),
  ];

  if (session && (session === "morning" || session === "evening")) {
    conditions.push(
      sql`(${appointmentsTable.sessionName} = ${session} OR (${appointmentsTable.sessionName} IS NULL AND ${
        session === "morning"
          ? sql`${appointmentsTable.timeSlot} LIKE '%10 AM%' OR ${appointmentsTable.timeSlot} LIKE '%Morning%' OR ${appointmentsTable.timeSlot} LIKE '%1:30 PM%' OR ${appointmentsTable.timeSlot} LIKE '%1 PM%'`
          : sql`${appointmentsTable.timeSlot} LIKE '%6 PM%' OR ${appointmentsTable.timeSlot} LIKE '%Evening%' OR ${appointmentsTable.timeSlot} LIKE '%4 PM%'`
      }))`
    );
  }

  const appts = await db
    .select()
    .from(appointmentsTable)
    .where(and(...conditions))
    .orderBy(appointmentsTable.tokenNumber, appointmentsTable.id);

  const tokens = appts.map((a) => {
    let parsedNotes: any = {};
    try { if (a.notes) parsedNotes = JSON.parse(a.notes); } catch {}
    const rawToken = a.tokenNumber || parsedNotes.token || a.id;
    const inferredSession = a.sessionName || (
      a.timeSlot.includes("10 AM") || a.timeSlot.includes("1:30 PM") || a.timeSlot.includes("Morning") || a.timeSlot.includes("1 PM")
        ? "morning"
        : "evening"
    );

    return {
      id: a.id,
      patientId: a.patientId,
      patientName: a.patientName,
      patientPhone: a.patientPhone,
      patientEmail: a.patientEmail,
      date: a.date,
      timeSlot: a.timeSlot,
      sessionName: inferredSession,
      schedulingType: a.schedulingType || "TIME_BASED",
      tokenNumber: a.tokenNumber,
      token: formatToken(rawToken),
      tokenStatus: a.tokenStatus || "waiting",
      status: a.status,
      arrivedAt: a.arrivedAt ? a.arrivedAt.toISOString() : null,
      createdAt: a.createdAt ? a.createdAt.toISOString() : null,
    };
  });

  res.json(tokens);
});

router.patch("/tokens/:id/status", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const { tokenStatus } = req.body as { tokenStatus: string };
  const validStatuses = ["waiting", "called", "skipped", "completed"];
  if (!tokenStatus || !validStatuses.includes(tokenStatus)) {
    res.status(400).json({
      error: "invalid_status",
      message: `Token status must be one of: ${validStatuses.join(", ")}`,
    });
    return;
  }

  const [existing] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

  if (!existing) {
    res.status(404).json({ error: "appointment_not_found" });
    return;
  }

  const updates: Record<string, any> = { tokenStatus };
  if (tokenStatus === "completed" && existing.status !== "completed") {
    updates.status = "completed";
  }

  const [updated] = await db
    .update(appointmentsTable)
    .set(updates)
    .where(eq(appointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({ id, status: updated.status });

  let parsedNotes: any = {};
  try { if (updated.notes) parsedNotes = JSON.parse(updated.notes); } catch {}
  const rawToken = updated.tokenNumber || parsedNotes.token || updated.id;

  res.json({
    id: updated.id,
    tokenNumber: updated.tokenNumber,
    token: formatToken(rawToken),
    tokenStatus: updated.tokenStatus,
    status: updated.status,
    patientName: updated.patientName,
    date: updated.date,
    sessionName: updated.sessionName,
  });
});

router.post("/tokens/call-next", requireAdmin, async (req, res) => {
  const { date, session } = req.body as { date: string; session: "morning" | "evening" };
  if (!date || !session) {
    res.status(400).json({ error: "missing_fields", message: "Date and session ('morning' or 'evening') are required" });
    return;
  }

  // Find next waiting token ordered sequentially
  const [nextAppt] = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        sql`(${appointmentsTable.sessionName} = ${session} OR (${appointmentsTable.sessionName} IS NULL AND ${
          session === "morning"
            ? sql`${appointmentsTable.timeSlot} LIKE '%10 AM%' OR ${appointmentsTable.timeSlot} LIKE '%Morning%' OR ${appointmentsTable.timeSlot} LIKE '%1:30 PM%' OR ${appointmentsTable.timeSlot} LIKE '%1 PM%'`
            : sql`${appointmentsTable.timeSlot} LIKE '%6 PM%' OR ${appointmentsTable.timeSlot} LIKE '%Evening%' OR ${appointmentsTable.timeSlot} LIKE '%4 PM%'`
        }))`,
        eq(appointmentsTable.tokenStatus, "waiting"),
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    )
    .orderBy(appointmentsTable.tokenNumber, appointmentsTable.id)
    .limit(1);

  if (!nextAppt) {
    res.json({ message: "No waiting tokens found for this session.", appointment: null });
    return;
  }

  const [updated] = await db
    .update(appointmentsTable)
    .set({ tokenStatus: "called" })
    .where(eq(appointmentsTable.id, nextAppt.id))
    .returning();

  broadcastAppointmentUpdated({ id: updated.id, status: updated.status });

  let parsedNotes: any = {};
  try { if (updated.notes) parsedNotes = JSON.parse(updated.notes); } catch {}
  const rawToken = updated.tokenNumber || parsedNotes.token || updated.id;

  res.json({
    message: `Token #${formatToken(rawToken)} is now called`,
    appointment: {
      id: updated.id,
      patientName: updated.patientName,
      patientPhone: updated.patientPhone,
      tokenNumber: updated.tokenNumber,
      token: formatToken(rawToken),
      tokenStatus: updated.tokenStatus,
      sessionName: updated.sessionName,
      date: updated.date,
    },
  });
});

router.post("/tokens/recall", requireAdmin, async (req, res) => {
  const { id } = req.body as { id: number };
  if (!id) {
    res.status(400).json({ error: "missing_id", message: "Appointment id is required" });
    return;
  }

  const [existing] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

  if (!existing) {
    res.status(404).json({ error: "appointment_not_found" });
    return;
  }

  const [updated] = await db
    .update(appointmentsTable)
    .set({ tokenStatus: "called" })
    .where(eq(appointmentsTable.id, id))
    .returning();

  broadcastAppointmentUpdated({ id, status: updated.status });

  let parsedNotes: any = {};
  try { if (updated.notes) parsedNotes = JSON.parse(updated.notes); } catch {}
  const rawToken = updated.tokenNumber || parsedNotes.token || updated.id;

  res.json({
    message: `Token #${formatToken(rawToken)} recalled`,
    appointment: {
      id: updated.id,
      patientName: updated.patientName,
      tokenNumber: updated.tokenNumber,
      token: formatToken(rawToken),
      tokenStatus: updated.tokenStatus,
    },
  });
});

export default router;

