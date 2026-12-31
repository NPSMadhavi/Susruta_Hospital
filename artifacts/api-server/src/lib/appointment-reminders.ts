import {
  db,
  appointmentRemindersTable,
  appointmentsTable,
  onlineAppointmentsTable,
  onlineSlotsTable,
  patientsTable,
} from "@workspace/db";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { ensureNotificationsTables } from "../migrations/ensure_notifications_tables";
import { createPatientNotification } from "./notification-service";
import { sendAppointmentReminderEmail } from "./email";
import { resolvePatientOnlineTimings } from "./online-session-timings";
import { logAuditEvent } from "./audit-logger";
import { sendWhatsAppNotification } from "../services/whatsapp/whatsapp.service";

const MAX_EMAIL_RETRIES = 3;
const WORKER_INTERVAL_MS = 60_000;

export type ReminderInterval = "48H" | "24H" | "2H";

const INTERVAL_HOURS: Record<ReminderInterval, number> = {
  "48H": 48,
  "24H": 24,
  "2H": 2,
};

/**
 * Extracts HH:mm (24h) from strings like "10:00", "10:00 AM - 1:30 PM", "6:00 PM", or "Morning".
 */
export function parseStartTime24h(timeStr?: string | null, sessionName?: string | null): string {
  const raw = (timeStr || "").trim();
  const match12 = raw.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (match12) {
    let h = Number(match12[1]);
    const m = Number(match12[2]);
    const ampm = match12[3].toUpperCase();
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  const match24 = raw.match(/(\d{1,2}):(\d{2})/);
  if (match24) {
    const h = Math.min(23, Math.max(0, Number(match24[1])));
    const m = Math.min(59, Math.max(0, Number(match24[2])));
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  const lower = `${raw} ${sessionName || ""}`.toLowerCase();
  if (lower.includes("evening") || lower.includes("pm")) return "18:00";
  return "10:00";
}

export function buildIstDateTime(dateYmd: string, startTime24h: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) return null;
  const [hh, mm] = startTime24h.split(":");
  const d = new Date(`${dateYmd}T${hh.padStart(2, "0")}:${mm.padStart(2, "0")}:00+05:30`);
  return isNaN(d.getTime()) ? null : d;
}

function formatDateLong(dateYmd: string): string {
  const d = new Date(`${dateYmd}T00:00:00+05:30`);
  if (isNaN(d.getTime())) return dateYmd;
  return d.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatTime12h(t24: string): string {
  const [hStr, mStr] = t24.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (isNaN(h) || isNaN(m)) return t24;
  const ampm = h >= 12 ? "PM" : "AM";
  const hr12 = h % 12 || 12;
  return m === 0 ? `${hr12} ${ampm}` : `${hr12}:${String(m).padStart(2, "0")} ${ampm}`;
}

export async function scheduleAppointmentReminders(opts: {
  patientId: number;
  appointmentId: number;
  appointmentType: "offline" | "online";
  schedulingType?: "TOKEN_BASED" | "SLOT_BASED" | string | null;
  date: string;
  startTime?: string | null;
  sessionName?: string | null;
}) {
  await ensureNotificationsTables();

  const resolvedSchedulingType: "TOKEN_BASED" | "SLOT_BASED" =
    opts.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED";

  const startTime24 = parseStartTime24h(opts.startTime, opts.sessionName);
  const appointmentStartAt = buildIstDateTime(opts.date, startTime24);
  if (!appointmentStartAt) return;

  const now = new Date();
  if (appointmentStartAt <= now) return;

  const intervals: ReminderInterval[] = ["48H", "24H", "2H"];
  for (const interval of intervals) {
    const scheduledAt = new Date(appointmentStartAt.getTime() - INTERVAL_HOURS[interval] * 60 * 60 * 1000);
    // Skip elapsed reminder intervals for late bookings
    if (scheduledAt <= now) continue;

    const idempotencyKey = `${opts.appointmentType}:${opts.appointmentId}:${interval}:${appointmentStartAt.toISOString()}`;

    await db
      .insert(appointmentRemindersTable)
      .values({
        patientId: opts.patientId,
        appointmentId: opts.appointmentId,
        appointmentType: opts.appointmentType,
        schedulingType: resolvedSchedulingType,
        intervalType: interval,
        scheduledAt,
        appointmentStartAt,
        status: "pending",
        emailStatus: "pending",
        inAppStatus: "pending",
        retryCount: 0,
        idempotencyKey,
      })
      .onConflictDoNothing({ target: appointmentRemindersTable.idempotencyKey });
  }
}

export async function cancelAppointmentReminders(
  appointmentType: "offline" | "online",
  appointmentId: number,
  reason = "appointment_cancelled_or_completed"
) {
  await ensureNotificationsTables();

  const cancelled = await db
    .update(appointmentRemindersTable)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(appointmentRemindersTable.appointmentType, appointmentType),
        eq(appointmentRemindersTable.appointmentId, appointmentId),
        inArray(appointmentRemindersTable.status, ["pending", "processing"])
      )
    )
    .returning();

  if (cancelled.length > 0) {
    logAuditEvent({
      action: "APPOINTMENT_REMINDER_CANCELLED",
      module: "reminders",
      portal: "System",
      actorRole: "system",
      actorName: "Reminder Scheduler",
      targetType: "appointment",
      targetId: appointmentId,
      entityLabel: `${appointmentType} #${appointmentId}`,
      status: "success",
      details: {
        appointmentType,
        cancelledCount: cancelled.length,
        intervals: cancelled.map((c) => c.intervalType),
        reason,
      },
    }).catch(() => {});
  }
}

export async function rescheduleAppointmentReminders(opts: {
  patientId: number;
  appointmentId: number;
  appointmentType: "offline" | "online";
  schedulingType?: "TOKEN_BASED" | "SLOT_BASED" | string | null;
  date: string;
  startTime?: string | null;
  sessionName?: string | null;
}) {
  await cancelAppointmentReminders(opts.appointmentType, opts.appointmentId, "appointment_rescheduled");
  await scheduleAppointmentReminders(opts);

  logAuditEvent({
    action: "APPOINTMENT_REMINDER_RESCHEDULED",
    module: "reminders",
    portal: "System",
    actorRole: "system",
    actorName: "Reminder Scheduler",
    targetType: "appointment",
    targetId: opts.appointmentId,
    entityLabel: `${opts.appointmentType} #${opts.appointmentId}`,
    status: "success",
    details: {
      appointmentType: opts.appointmentType,
      newDate: opts.date,
      schedulingType: opts.schedulingType || "SLOT_BASED",
    },
  }).catch(() => {});
}

function buildInAppReminderCopy(opts: {
  consultationType: "offline" | "online";
  schedulingType: "TOKEN_BASED" | "SLOT_BASED";
  intervalType: ReminderInterval;
  dateFormatted: string;
  timingsDisplay: string;
}): { title: string; message: string } {
  const isOnline = opts.consultationType === "online";
  const noun = isOnline
    ? "online consultation"
    : opts.schedulingType === "TOKEN_BASED"
    ? "offline consultation session"
    : "offline consultation";

  if (opts.intervalType === "48H") {
    return {
      title: "Appointment Reminder – In 2 Days",
      message: isOnline
        ? `Your ${noun} is scheduled for ${opts.dateFormatted}, ${opts.timingsDisplay}. Please ensure a stable internet connection and join from your portal.`
        : `Your ${noun} is scheduled for ${opts.dateFormatted}, ${opts.timingsDisplay}.`,
    };
  }
  if (opts.intervalType === "24H") {
    return {
      title: "Appointment Reminder – Tomorrow",
      message: isOnline
        ? `Your ${noun} is scheduled for tomorrow, ${opts.timingsDisplay}. Log in to your Patient Portal before the scheduled time.`
        : `Your ${noun} is scheduled for tomorrow, ${opts.timingsDisplay}.`,
    };
  }
  return {
    title: "Appointment Reminder – In 2 Hours",
    message: isOnline
      ? `Your ${noun} begins in 2 hours (${opts.timingsDisplay}). Please log in to your Patient Portal and follow the joining instructions.`
      : `Your ${noun} begins in 2 hours. Please be prepared for your visit.`,
  };
}

async function processSingleReminder(reminder: typeof appointmentRemindersTable.$inferSelect) {
  const now = new Date();

  // Do not send stale reminders after appointment/session start
  if (reminder.appointmentStartAt <= now) {
    await db
      .update(appointmentRemindersTable)
      .set({ status: "skipped", lastError: "Appointment start time already passed", updatedAt: now })
      .where(eq(appointmentRemindersTable.id, reminder.id));
    return;
  }

  let isEligible = false;
  let patientEmail: string | null = null;
  let patientName = "Patient";
  let patientPhone: string | null = null;
  let appointmentDate = "";
  let rawDate = "";
  let appointmentTimings = "";
  let tokenNumber: number | null = null;
  let sessionName: string | null = null;

  if (reminder.appointmentType === "offline") {
    const [appt] = await db
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, reminder.appointmentId), eq(appointmentsTable.deleteColumn, 0)));

    if (appt && ["pending", "confirmed", "approved", "rescheduled"].includes(appt.status)) {
      isEligible = true;
      rawDate = appt.date;
      appointmentDate = formatDateLong(appt.date);
      appointmentTimings = appt.timeSlot || formatTime12h(parseStartTime24h(appt.timeSlot, appt.sessionName));
      tokenNumber = appt.tokenNumber ?? null;
      sessionName = appt.sessionName ?? null;
      if (appt.patientId) {
        const [pat] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
        if (pat) {
          patientEmail = pat.email;
          patientName = pat.name;
          if (!patientPhone) patientPhone = pat.phone ?? null;
        }
      }
    }
  } else {
    const [appt] = await db
      .select()
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.id, reminder.appointmentId), eq(onlineAppointmentsTable.deleteColumn, 0)));

    if (appt && ["pending", "approved", "confirmed", "rescheduled"].includes(appt.status)) {
      isEligible = true;
      const [slot] = await db.select().from(onlineSlotsTable).where(eq(onlineSlotsTable.id, appt.slotId));
      if (slot) {
        rawDate = slot.date;
        appointmentDate = formatDateLong(slot.date);
        const patientTimings = await resolvePatientOnlineTimings(slot, appt.schedulingType);
        appointmentTimings = patientTimings.formattedRange;
      }
      tokenNumber = appt.tokenNumber ?? null;
      sessionName = appt.sessionName ?? null;
      if (appt.patientId) {
        const [pat] = await db.select().from(patientsTable).where(eq(patientsTable.id, appt.patientId));
        if (pat) {
          patientEmail = pat.email;
          patientName = pat.name;
          if (!patientPhone) patientPhone = pat.phone ?? null;
        }
      }
    }
  }

  if (!isEligible) {
    await db
      .update(appointmentRemindersTable)
      .set({ status: "cancelled", lastError: "Appointment no longer eligible", updatedAt: new Date() })
      .where(eq(appointmentRemindersTable.id, reminder.id));
    return;
  }

  const interval = reminder.intervalType as ReminderInterval;
  const consultationType = reminder.appointmentType as "offline" | "online";
  const schedulingType = (reminder.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED") as
    | "TOKEN_BASED"
    | "SLOT_BASED";

  // 1. In-App Notification (independent of email delivery)
  let inAppStatus = reminder.inAppStatus;
  if (inAppStatus !== "sent") {
    try {
      const copy = buildInAppReminderCopy({
        consultationType,
        schedulingType,
        intervalType: interval,
        dateFormatted: appointmentDate,
        timingsDisplay: appointmentTimings,
      });

      await createPatientNotification({
        patientId: reminder.patientId,
        appointmentId: reminder.appointmentId,
        appointmentType: consultationType,
        notificationType: `APPOINTMENT_REMINDER_${interval}`,
        title: copy.title,
        message: copy.message,
        relatedEntity: "appointment",
        navTarget: `appointments:${reminder.appointmentId}`,
        dedupeKey: `notif:${reminder.idempotencyKey}`,
      });
      inAppStatus = "sent";
    } catch {
      inAppStatus = "failed";
    }
  }

  // 2. Email Notification
  let emailStatus = reminder.emailStatus;
  let emailErr: string | undefined;
  if (emailStatus !== "sent") {
    if (patientEmail) {
      const res = await sendAppointmentReminderEmail({
        to: patientEmail,
        patientName,
        appointmentId: reminder.appointmentId,
        consultationType,
        schedulingType,
        intervalType: interval,
        appointmentDate,
        appointmentTime: appointmentTimings,
      });
      if (res.ok) {
        emailStatus = "sent";
      } else {
        emailStatus = "failed";
        emailErr = res.error;
      }
    } else {
      emailStatus = "skipped";
    }
  }

  // 3. WhatsApp Reminder (24H and 2H)
  if (interval === "24H" || interval === "2H") {
    sendWhatsAppNotification({
      event: interval === "24H" ? "APPOINTMENT_REMINDER_24H" : "APPOINTMENT_REMINDER_2H",
      patientId: reminder.patientId,
      recipientPhone: patientPhone,
      appointmentId: reminder.appointmentId,
      appointmentType: consultationType,
      dedupeKey: `wa:${reminder.idempotencyKey}`,
      data: {
        patientName,
        date: rawDate || appointmentDate,
        timeSlot: appointmentTimings,
        schedulingType,
        tokenNumber,
        sessionName,
      },
    }).catch(() => {});
  }

  const emailFailed = emailStatus === "failed";
  const nextRetryCount = emailFailed ? reminder.retryCount + 1 : reminder.retryCount;

  if (emailFailed && nextRetryCount < MAX_EMAIL_RETRIES) {
    const nextRetryAt = new Date(Date.now() + 5 * 60 * 1000);
    if (nextRetryAt < reminder.appointmentStartAt) {
      await db
        .update(appointmentRemindersTable)
        .set({
          status: "pending",
          inAppStatus,
          emailStatus: "failed",
          retryCount: nextRetryCount,
          lastError: emailErr || "Email retry scheduled",
          scheduledAt: nextRetryAt,
          updatedAt: new Date(),
        })
        .where(eq(appointmentRemindersTable.id, reminder.id));

      logAuditEvent({
        action: "APPOINTMENT_REMINDER_FAILED",
        module: "reminders",
        portal: "System",
        actorRole: "system",
        actorName: "Reminder Scheduler",
        targetType: "appointment",
        targetId: reminder.appointmentId,
        entityLabel: `${consultationType} #${reminder.appointmentId}`,
        status: "failure",
        details: {
          intervalType: interval,
          channel: "email",
          retryCount: nextRetryCount,
          willRetry: true,
        },
      }).catch(() => {});
      return;
    }
  }

  const finalStatus = emailFailed ? "failed" : "sent";
  await db
    .update(appointmentRemindersTable)
    .set({
      status: finalStatus,
      inAppStatus,
      emailStatus,
      retryCount: nextRetryCount,
      lastError: emailErr || null,
      sentAt: finalStatus === "sent" ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(appointmentRemindersTable.id, reminder.id));

  logAuditEvent({
    action: finalStatus === "sent" ? "APPOINTMENT_REMINDER_SENT" : "APPOINTMENT_REMINDER_FAILED",
    module: "reminders",
    portal: "System",
    actorRole: "system",
    actorName: "Reminder Scheduler",
    targetType: "appointment",
    targetId: reminder.appointmentId,
    entityLabel: `${consultationType} #${reminder.appointmentId}`,
    status: finalStatus === "sent" ? "success" : "failure",
    details: {
      intervalType: interval,
      channel: emailStatus === "sent" ? "email,in_app" : "in_app",
      emailStatus,
      inAppStatus,
    },
  }).catch(() => {});
}

let isWorkerRunning = false;

export async function processDueAppointmentReminders() {
  if (isWorkerRunning) return;
  isWorkerRunning = true;
  try {
    await ensureNotificationsTables();
    const now = new Date();
    const due = await db
      .select()
      .from(appointmentRemindersTable)
      .where(and(eq(appointmentRemindersTable.status, "pending"), lte(appointmentRemindersTable.scheduledAt, now)))
      .limit(25);

    for (const item of due) {
      // Atomic claim prevents duplicate processing under concurrent executions
      const [claimed] = await db
        .update(appointmentRemindersTable)
        .set({ status: "processing", updatedAt: new Date() })
        .where(and(eq(appointmentRemindersTable.id, item.id), eq(appointmentRemindersTable.status, "pending")))
        .returning();

      if (!claimed) continue;
      await processSingleReminder(claimed);
    }
  } catch (err) {
    console.error("[AppointmentReminders] Worker tick failed:", err);
  } finally {
    isWorkerRunning = false;
  }
}

export function startAppointmentReminderWorker() {
  // Recover any pending due reminders on startup, then run every 60s
  setTimeout(() => {
    processDueAppointmentReminders().catch(() => {});
  }, 5_000);

  setInterval(() => {
    processDueAppointmentReminders().catch(() => {});
  }, WORKER_INTERVAL_MS);
}
