import { Router, Response } from "express";
import { randomBytes } from "crypto";
import { db, appointmentsTable, onlineAppointmentsTable, patientsTable, onlineSlotsTable, customDayTimingsTable, onlineSlotSessionsTable, offlineQrTokensTable, patientDocumentsTable, prescriptionsTable, siteSettingsTable } from "@workspace/db";
import { eq, and, desc, ne, sql, inArray } from "drizzle-orm";
import { parseTimeString, generateTimeSlots } from "./availability";
import { CreateAppointmentBody, UpdateAppointmentBody } from "@workspace/api-zod";
import { validatePatientPhone, detectCountryFromPhone } from "@workspace/patient-contact";
import { requireAdmin } from "../lib/auth";
import { verifyPatientSession } from "../lib/patient-auth";
import { sendAppointmentAckEmail, sendAppointmentRescheduleEmail } from "../lib/email";
import { findOrRegisterPatient, findExistingPatientByPhoneOrEmail, registerNewPatientWithNextId } from "../lib/patient-id";
import { notifyPatientAppointmentUpdated, getFrontendUrl } from "./patient";
import { broadcastAppointmentUpdated } from "../lib/appointmentSse";
import { verifyRecaptcha } from "../lib/recaptcha";
import { formatToken, computeNextDailyToken } from "../lib/token-utils";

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

// ── SSE Notification Clients ──────────────────────────────────
const sseClients = new Set<Response>();

export function notifyNewAppointment(appt: any) {
  const payload = JSON.stringify({ type: "new_appointment", appointment: appt });
  for (const client of sseClients) {
    try { client.write(`data: ${payload}\n\n`); } catch { sseClients.delete(client); }
  }
}

export function notifyAdminCallEnded(apptId: number, patientName?: string) {
  const payload = JSON.stringify({ type: "call_ended", apptId, patientName: patientName ?? null });
  for (const client of sseClients) {
    try { client.write(`data: ${payload}\n\n`); } catch { sseClients.delete(client); }
  }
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
}

export function notifyAdminNewDonation(donation: any) {
  const msg = JSON.stringify({ type: "new_donation", donation });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
}

export function notifyAdminNewAccountDeletionRequest(deletionRequest: any) {
  const msg = JSON.stringify({ type: "new_deletion_request", request: deletionRequest });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
  }
}

export function notifyAdminAccountDeletionRequestCancelled(deletionRequest: any) {
  const msg = JSON.stringify({ type: "deletion_request_cancelled", request: deletionRequest });
  for (const client of sseClients) {
    try { client.write(`data: ${msg}\n\n`); } catch { sseClients.delete(client); }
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

function serializeAppt(a: any, uploadToken?: string | null, uploadUrl?: string | null) {
  let extra: any = {};
  let userNotes: string | null = extractClinicalNotes(a.notes);
  if (a.notes && typeof a.notes === "string" && a.notes.startsWith("{")) {
    try {
      const parsed = JSON.parse(a.notes);
      if (parsed.token) extra.token = formatToken(parsed.token);
      if (parsed.amount) extra.amount = parsed.amount;
      if (parsed.patientCode) extra.patientCode = parsed.patientCode;
      if (parsed.paymentThrough) extra.paymentThrough = parsed.paymentThrough;
      if (parsed.uploadToken) extra.uploadToken = parsed.uploadToken;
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

  const finalUploadToken = uploadToken || a.uploadToken || extra.uploadToken || null;
  const finalUploadUrl = uploadUrl || a.uploadUrl || null;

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
    token: (a.schedulingType ?? extra.schedulingType) === "TIME_BASED"
      ? null
      : (extra.token ? formatToken(extra.token) : (a.tokenNumber ? formatToken(a.tokenNumber) : null)),
    schedulingType: a.schedulingType ?? extra.schedulingType ?? "TIME_BASED",
    sessionName: a.sessionName ?? extra.sessionName ?? null,
    tokenNumber: (a.schedulingType ?? extra.schedulingType) === "TIME_BASED"
      ? null
      : (a.tokenNumber ?? extra.tokenNumber ?? null),
    tokenStatus: (a.schedulingType ?? extra.schedulingType) === "TIME_BASED"
      ? null
      : (a.tokenStatus ?? extra.tokenStatus ?? "waiting"),
    patientCode: extra.patientCode,
    amount: extra.amount,
    followUpDate: a.followUpDate ?? null,
    followUpConfirmed: !!a.followUpConfirmed,
    rescheduleDates: a.rescheduleDates ?? null,
    rescheduleChosen: a.rescheduleChosen ?? null,
    createdAt: a.createdAt?.toISOString() ?? null,
    uploadToken: finalUploadToken,
    uploadUrl: finalUploadUrl,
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
    .where(eq(customDayTimingsTable.date, date));

  const onlineSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(eq(onlineSlotSessionsTable.date, date));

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
  const schedulingType = settings?.offlineSchedulingType || "TIME_BASED";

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
    morningEnabled = customTiming ? customTiming.morningEnabled : (isSunday ? false : (settings?.tokenMorningEnabled ?? true));
    morningStart = customTiming ? customTiming.morningStart : (settings?.tokenMorningStart || "10:00 AM");
    morningEnd = customTiming ? customTiming.morningEnd : (settings?.tokenMorningEnd || "01:30 PM");
    const morningMaxTokens = customTiming ? customTiming.morningMaxTokens : (settings?.tokenMorningMaxTokens || 30);
    morningTotal = morningEnabled ? morningMaxTokens : 0;
    morningLabel = morningEnabled ? formatSessionTimingLabel(morningStart, morningEnd) : (isSunday ? "Closed on Sunday" : "Closed");
    morningCutoffMins = parseTimeString(morningEnd);

    eveningEnabled = customTiming ? customTiming.eveningEnabled : (isSunday ? false : (settings?.tokenEveningEnabled ?? true));
    eveningStart = customTiming ? customTiming.eveningStart : (settings?.tokenEveningStart || "06:00 PM");
    eveningEnd = customTiming ? customTiming.eveningEnd : (settings?.tokenEveningEnd || "10:00 PM");
    const eveningMaxTokens = customTiming ? customTiming.eveningMaxTokens : (settings?.tokenEveningMaxTokens || 40);
    eveningTotal = eveningEnabled ? eveningMaxTokens : 0;
    eveningLabel = eveningEnabled ? formatSessionTimingLabel(eveningStart, eveningEnd) : (isSunday ? "Closed on Sunday" : "Closed");
    eveningCutoffMins = parseTimeString(eveningEnd);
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
          morningStart = configuredTimeMStart;
          morningEnd = "01:00 PM";
          morningLabel = formatSessionTimingLabel(morningStart, morningEnd);
          morningTotal = generateTimeSlots(morningStart, morningEnd, interval).length;
          morningCutoffMins = parseTimeString(morningEnd);
          morningEnabled = true;

          eveningLabel = "Closed on Sunday";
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
          morningLabel = formatSessionTimingLabel(morningStart, morningEnd);
          morningCutoffMins = parseTimeString(morningEnd);
          morningEnabled = configuredTimeMEnabled;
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
          eveningLabel = formatSessionTimingLabel(eveningStart, eveningEnd);
          eveningCutoffMins = parseTimeString(eveningEnd);
          eveningEnabled = configuredTimeEEnabled;
          eveningTotal = eveningEnabled ? generateTimeSlots(eveningStart, eveningEnd, interval).length : 0;
        }
      }
    }
  }

  const morningExceeded = !morningEnabled || isPastDate || (isToday && currentMinutes >= morningCutoffMins);
  const eveningExceeded = !eveningEnabled || isPastDate || (isToday && currentMinutes >= eveningCutoffMins);

  const morningRemaining = morningExceeded ? 0 : Math.max(0, morningTotal - morningBooked);
  const morningAvailable = !morningExceeded && morningBooked < morningTotal && morningEnabled;

  const eveningRemaining = eveningExceeded ? 0 : Math.max(0, eveningTotal - eveningBooked);
  const eveningAvailable = !eveningExceeded && eveningBooked < eveningTotal && eveningEnabled;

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

  res.json({
    date,
    schedulingType,
    note: customTiming?.note || null,
    morning: {
      label: morningLabel,
      total: morningTotal,
      maxTokens: morningTotal,
      booked: morningBooked,
      remaining: morningRemaining,
      isAvailable: morningAvailable,
      isExceeded: morningExceeded,
      startTime: morningStart,
      endTime: morningEnd,
      nextAvailableToken: nextAvailableMorningToken,
    },
    evening: {
      label: eveningLabel,
      total: eveningTotal,
      maxTokens: eveningTotal,
      booked: eveningBooked,
      remaining: eveningRemaining,
      isAvailable: eveningAvailable,
      isExceeded: eveningExceeded,
      startTime: eveningStart,
      endTime: eveningEnd,
      nextAvailableToken: nextAvailableEveningToken,
    },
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

  // Check capacity specifically for the target session
  const isThisSession = (a: any) => {
    if (a.sessionName) return a.sessionName === sessionName;
    const ts = (a.timeSlot || "").toLowerCase();
    if (sessionName === "morning") {
      return ts.includes("10 am") || ts.includes("morning") || ts.includes("1:30 pm") || ts.includes("1 pm");
    }
    return ts.includes("6 pm") || ts.includes("evening") || ts.includes("4 pm") || ts.includes("10 pm");
  };

  const activeBookedInSession = existingOnDate.filter(
    (a: any) => a.status !== "cancelled" && isThisSession(a)
  ).length;

  if (activeBookedInSession >= maxTokens) {
    throw new Error(`Maximum token capacity (${maxTokens}) has been reached for the ${sessionName === "morning" ? "Morning" : "Evening"} session on ${date}.`);
  }

  // Find maximum token number allocated across ALL sessions on this date (including cancelled to avoid duplicate tokens)
  let maxTokenNum = 0;
  for (const a of existingOnDate) {
    if (a.tokenNumber && a.tokenNumber > maxTokenNum) {
      maxTokenNum = a.tokenNumber;
    }
  }

  const nextNum = maxTokenNum + 1;
  const tokenStr = String(nextNum).padStart(3, "0");
  return { tokenNumber: nextNum, tokenStr };
}

async function getNextDailyToken(date: string): Promise<string> {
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
router.post("/offline", requireAdmin, async (req, res) => {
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

  const resolvedPaymentThrough = paymentThrough === "Cash" || paymentThrough === "cash" ? "Cash" : "UPI";

  // Mandatory email validation
  const rawEmail = patientEmail ? String(patientEmail).trim() : "";
  if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    res.status(400).json({
      error: "invalid_email",
      message: "A valid email address is required for offline patient registration."
    });
    return;
  }
  const cleanEmail = rawEmail.toLowerCase();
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
        email: cleanEmail,
        age: parsedAge,
        gender: rawGender,
      };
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
  const schedulingType = settings?.offlineSchedulingType || "TIME_BASED";

  const isMorning =
    timeSlot.toLowerCase().includes("morning") ||
    timeSlot.includes("10 AM") ||
    timeSlot.includes("10:00") ||
    timeSlot.includes("1:30 PM") ||
    timeSlot.includes("1 PM") ||
    timeSlot.includes("9 AM");
  const effectiveSessionName: "morning" | "evening" = isMorning ? "morning" : "evening";

  // 2. Token allocation for appointment queue
  let token: string;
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
  } else {
    try {
      token = await getNextDailyToken(date);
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
    token,
    tokenNumber: allocatedTokenNumber,
    sessionName: effectiveSessionName,
    schedulingType,
    amount: amount ? Number(amount) : 200,
    paymentThrough: resolvedPaymentThrough,
    patientCode: patient.patientCode,
    notes: notes || "",
    isOfflineRegister: true,
    uploadToken,
  };

  const [appointment] = await db
    .insert(appointmentsTable)
    .values({
      patientId: patient.id,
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
      status: "completed",
      paymentStatus: paymentStatus || "paid",
      paymentMode: resolvedPaymentThrough.toLowerCase(),
      paymentThrough: resolvedPaymentThrough,
      arrivedAt: new Date(),
    })
    .returning();

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  await db.insert(offlineQrTokensTable).values({
    token: uploadToken,
    patientId: patient.id,
    appointmentId: appointment.id,
    expiresAt,
  });

  const frontendUrl = getFrontendUrl(req);
  const uploadUrl = `${frontendUrl}/portal/document-upload?token=${uploadToken}`;

  const serialized = {
    ...serializeAppt(appointment, uploadToken, uploadUrl),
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
    uploadToken,
    uploadUrl,
  };

  notifyNewAppointment(serialized);

  console.log(`[appointment-email] source: admin_offline_registration type: offline email: skipped`);

  res.status(201).json(serialized);
});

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
  const schedulingType = settings?.offlineSchedulingType || "TIME_BASED";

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
      ? (customTiming ? customTiming.morningEnabled : (isSunday ? false : (settings?.tokenMorningEnabled ?? true)))
      : (customTiming ? customTiming.eveningEnabled : (isSunday ? false : (settings?.tokenEveningEnabled ?? true)));

    if (!isEnabled) {
      res.status(400).json({ error: "session_disabled", message: `${sessionNameForBooking === "morning" ? "Morning" : "Evening"} session is closed on this date.` });
      return;
    }

    const maxTokens = sessionNameForBooking === "morning"
      ? (customTiming?.morningMaxTokens ?? settings?.tokenMorningMaxTokens ?? 30)
      : (customTiming?.eveningMaxTokens ?? settings?.tokenEveningMaxTokens ?? 40);

    try {
      const allocated = await db.transaction(async (tx) => {
        return await allocateSessionToken(tx, data.date, sessionNameForBooking, maxTokens);
      });
      generatedToken = allocated.tokenStr;
      allocatedTokenNum = allocated.tokenNumber;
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

    // Allocate sequential token for the day
    const effectiveSession = sessionNameForBooking || (isMorningSession ? "morning" : "evening");
    try {
      const allocated = await db.transaction(async (tx) => {
        return await allocateSessionToken(tx, data.date, effectiveSession, maxSlots);
      });
      generatedToken = allocated.tokenStr;
      allocatedTokenNum = allocated.tokenNumber;
    } catch (err: any) {
      res.status(409).json({ error: "slot_unavailable", message: err.message || "Maximum capacity reached for this session." });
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

    try {
      const allocated = await db.transaction(async (tx) => {
        return await allocateSessionToken(tx, data.date, sessionNameForBooking || "morning", 999);
      });
      generatedToken = allocated.tokenStr;
      allocatedTokenNum = allocated.tokenNumber;
    } catch (err: any) {
      res.status(409).json({ error: "slot_unavailable", message: err.message || "Maximum capacity reached for this date." });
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
    token: generatedToken,
    tokenNumber: allocatedTokenNum,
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
      status: "confirmed",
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
    ...serializeAppt(appointment, uploadToken, uploadUrl),
    ...(linkedPatientCode ? { patientCode: linkedPatientCode } : {}),
    uploadToken,
    uploadUrl,
  };
  notifyNewAppointment(serialized);

  // Send acknowledgement email if patient provided email (fire and forget)
  if (data.patientEmail) {
    console.log(`[appointment-email] source: patient_request type: offline email: sending to ${data.patientEmail}`);
    sendAppointmentAckEmail({
      to: data.patientEmail,
      patientName: data.patientName,
      type: "offline",
      date: data.date,
      timeSlot: data.timeSlot,
      reason: data.reason ?? undefined,
    }).catch((err) => console.error("[email] offline ack failed:", err));
  }

  res.status(201).json(serialized);
});

// ── Admin: List ───────────────────────────────────────────────
router.get("/", requireAdmin, async (req, res) => {
  // Ensure any existing offline walk-in registrations are marked as completed
  await db.update(appointmentsTable)
    .set({ status: "completed" })
    .where(
      and(
        eq(appointmentsTable.reason, "Offline Walk-in Registration"),
        eq(appointmentsTable.status, "confirmed")
      )
    )
    .catch(() => {});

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
      patientCode: patientsTable.patientCode,
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .where(and(...conditions))
    .orderBy(desc(appointmentsTable.createdAt));

  for (const a of appts) {
    if (!a.patientCode) {
      const existing = await findExistingPatientByPhoneOrEmail(a.patientPhone, a.patientEmail);
      if (existing) {
        a.patientCode = existing.patientCode;
        if (!a.patientId) {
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
  const serializedList = await Promise.all(
    filtered.map(async (a) => {
      let uploadToken = tokenMap.get(a.id);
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

      return serializeAppt(a, uploadToken, uploadUrl);
    })
  );

  res.json(serializedList);
});

// ── Helper to fetch full appointment with patientCode ─────────
async function getFullAppointment(id: number, req?: any) {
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

  const frontendUrl = getFrontendUrl(req);
  const uploadUrl = uploadToken
    ? `${frontendUrl}/portal/document-upload?token=${uploadToken}`
    : null;

  return serializeAppt(appt, uploadToken, uploadUrl);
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

  if (!name || !objectPath) {
    res.status(400).json({ error: "missing_fields", message: "Document name and objectPath are required." });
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
    name: String(name).trim(),
    objectPath: String(objectPath).trim(),
    contentType: String(contentType || "application/octet-stream").trim(),
    size: Number(size) || 0,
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
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Mark Arrived ───────────────────────────────────────
router.patch("/:id/arrive", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const [updated] = await db.update(appointmentsTable)
    .set({ arrivedAt: new Date(), status: "arrived" })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();
  if (!updated) { res.status(404).json({ error: "not_found" }); return; }
  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Mark Paid ──────────────────────────────────────────
router.patch("/:id/pay", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const { mode } = req.body;
  if (!["cash", "upi"].includes(mode)) {
    res.status(400).json({ error: "invalid_mode", message: "mode must be cash or upi" });
    return;
  }

  const [appt] = await db.select().from(appointmentsTable).where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  let notesObj: any = {};
  let token = "";
  if (appt.notes) {
    try {
      notesObj = JSON.parse(appt.notes);
      token = notesObj.token || "";
    } catch {}
  }

  if (!token) {
    try {
      token = await getNextDailyToken(appt.date);
    } catch {
      token = formatToken(appt.id);
    }
  } else {
    token = formatToken(token);
  }

  notesObj.token = token;
  if (!notesObj.amount) {
    notesObj.amount = 200;
  }
  notesObj.paymentMode = mode;
  notesObj.paymentThrough = mode === "cash" ? "Cash" : "UPI";

  const [updated] = await db.update(appointmentsTable)
    .set({
      paymentStatus: "paid",
      paymentMode: mode,
      paymentThrough: mode === "cash" ? "Cash" : "UPI",
      status: "completed",
      notes: JSON.stringify(notesObj),
    })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();

  if (!updated) { res.status(404).json({ error: "not_found" }); return; }
  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
  }
  const serialized = await getFullAppointment(id, req);
  res.json(serialized);
});

// ── Admin: Propose Reschedule ─────────────────────────────────
router.patch("/:id/reschedule", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  const { dates, date: directDate, timeSlot: directTimeSlot, option1, option2 } = req.body;

  // Parse options from option1/option2 or dates array
  const formattedDates: Array<{ date: string; time: string }> = [];
  if (option1 && typeof option1 === "object" && option1.date) {
    formattedDates.push({
      date: String(option1.date).trim().slice(0, 10),
      time: String(option1.time || "").trim().slice(0, 20),
    });
  }
  if (option2 && typeof option2 === "object" && option2.date) {
    formattedDates.push({
      date: String(option2.date).trim().slice(0, 10),
      time: String(option2.time || "").trim().slice(0, 20),
    });
  }

  if (formattedDates.length === 0 && Array.isArray(dates)) {
    for (const item of dates) {
      if (!item) continue;
      if (typeof item === "string" && item.trim()) {
        formattedDates.push({ date: item.trim().slice(0, 10), time: directTimeSlot ? String(directTimeSlot).trim().slice(0, 20) : "" });
      } else if (typeof item === "object" && item.date) {
        formattedDates.push({
          date: String(item.date).trim().slice(0, 10),
          time: item.time ? String(item.time).trim().slice(0, 20) : (directTimeSlot ? String(directTimeSlot).trim().slice(0, 20) : ""),
        });
      }
    }
  }

  if (formattedDates.length === 0 && directDate) {
    formattedDates.push({
      date: String(directDate).trim().slice(0, 10),
      time: String(directTimeSlot || "10:00 AM – 1:30 PM").trim().slice(0, 20),
    });
  }

  // Check if offline appointment exists
  const [existingAppt] = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

  if (!existingAppt) {
    // 1. Validation: exactly two options required with date and time
    if (formattedDates.length < 2 || !formattedDates[0].date || !formattedDates[0].time || !formattedDates[1].date || !formattedDates[1].time) {
      res.status(400).json({ error: "invalid_dates", message: "Option 1 and Option 2 dates and times are required." });
      return;
    }

    const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    if (formattedDates[0].date < todayStr || formattedDates[1].date < todayStr) {
      res.status(400).json({ error: "past_date", message: "Past dates are not allowed. Please choose upcoming dates." });
      return;
    }

    const normTime1 = formattedDates[0].time.toLowerCase().replace(/[\s–-]+/g, "");
    const normTime2 = formattedDates[1].time.toLowerCase().replace(/[\s–-]+/g, "");
    if (formattedDates[0].date === formattedDates[1].date && normTime1 === normTime2) {
      res.status(400).json({ error: "duplicate_options", message: "Option 1 and Option 2 cannot have the same date and time range." });
      return;
    }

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

    const { appt: onlineAppt, patient: onlinePatient, slot: onlineSlot } = onlineRows[0];

    // Resolve slotId for options if possible
    const resolvedDates = [...formattedDates];
    for (const opt of resolvedDates as any[]) {
      if (!opt.slotId) {
        const dateSlots = await db
          .select()
          .from(onlineSlotsTable)
          .where(and(eq(onlineSlotsTable.date, opt.date), eq(onlineSlotsTable.deleteColumn, 0)));
        const matchedSlot = dateSlots.find((s) => {
          const timeFormatted = `${s.startTime} – ${s.endTime}`;
          return s.startTime === opt.time.trim() || timeFormatted === opt.time.trim();
        });
        if (matchedSlot) {
          opt.slotId = matchedSlot.id;
        }
      }
    }

    const [onlineUpdated] = await db.update(onlineAppointmentsTable)
      .set({
        status: "reschedule_proposed",
        rescheduleDates: JSON.stringify(resolvedDates),
        rescheduleChosen: null,
        joinEnabled: false,
      })
      .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)))
      .returning();

    // Send ONE reschedule proposal notification email containing both options
    if (onlinePatient.email && onlinePatient.email.includes("@")) {
      try {
        await sendAppointmentRescheduleEmail({
          to: onlinePatient.email,
          patientName: onlinePatient.name,
          type: "online",
          originalDate: onlineSlot.date,
          originalTimeSlot: `${onlineSlot.startTime} – ${onlineSlot.endTime}`,
          options: resolvedDates,
        });
      } catch (emailErr) {
        console.error("[email] Failed to send online reschedule notification email:", emailErr);
      }
    }

    broadcastAppointmentUpdated({
      id: onlineAppt.id,
      joinEnabled: false,
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify(resolvedDates),
      rescheduleChosen: null,
    });

    if (onlineUpdated.patientId) {
      notifyPatientAppointmentUpdated(onlineUpdated.patientId);
    }

    res.json({
      id: onlineUpdated.id,
      patientName: onlinePatient.name,
      patientPhone: onlinePatient.phone || "",
      date: resolvedDates[0]?.date || onlineSlot.date,
      timeSlot: resolvedDates[0]?.time || "",
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify(resolvedDates),
      rescheduleChosen: null,
      paymentStatus: "paid",
      followUpConfirmed: false,
      createdAt: onlineUpdated.createdAt,
    });
    return;
  }

  // Validation: exactly two options required with date and time
  if (formattedDates.length < 2 || !formattedDates[0].date || !formattedDates[0].time || !formattedDates[1].date || !formattedDates[1].time) {
    res.status(400).json({ error: "invalid_dates", message: "Option 1 and Option 2 dates and times are required." });
    return;
  }

  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  if (formattedDates[0].date < todayStr || formattedDates[1].date < todayStr) {
    res.status(400).json({ error: "past_date", message: "Past dates are not allowed. Please choose upcoming dates." });
    return;
  }

  const normTime1 = formattedDates[0].time.toLowerCase().replace(/[\s–-]+/g, "");
  const normTime2 = formattedDates[1].time.toLowerCase().replace(/[\s–-]+/g, "");
  if (formattedDates[0].date === formattedDates[1].date && normTime1 === normTime2) {
    res.status(400).json({ error: "duplicate_options", message: "Option 1 and Option 2 cannot have the same date and time range." });
    return;
  }

  // 5. DATABASE:
  // Do NOT immediately overwrite the appointment's original date/time with Option 1 or Option 2.
  // Store both proposed schedules in rescheduleDates. Set status to reschedule_proposed.
  const [updated] = await db.update(appointmentsTable)
    .set({
      rescheduleDates: JSON.stringify(formattedDates),
      rescheduleChosen: null,
      status: "reschedule_proposed",
    })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();

  if (updated.patientId) {
    notifyPatientAppointmentUpdated(updated.patientId);
  }

  // 6. EMAIL: Send ONE reschedule notification email containing both proposed schedules
  try {
    let recipientEmail = updated.patientEmail;
    if (!recipientEmail && updated.patientId) {
      const [p] = await db.select({ email: patientsTable.email }).from(patientsTable).where(eq(patientsTable.id, updated.patientId));
      recipientEmail = p?.email || null;
    }
    if (recipientEmail && recipientEmail.includes("@")) {
      await sendAppointmentRescheduleEmail({
        to: recipientEmail,
        patientName: updated.patientName,
        type: "offline",
        originalDate: existingAppt.date,
        originalTimeSlot: existingAppt.timeSlot,
        options: formattedDates,
      });
    }
  } catch (emailErr) {
    console.error("[email] Failed to send reschedule notification email:", emailErr);
  }

  const serialized = await getFullAppointment(id, req);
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
  const serialized = await getFullAppointment(id, req);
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

