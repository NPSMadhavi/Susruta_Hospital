import {
  db,
  notificationDeliveriesTable,
  patientNotificationsTable,
  patientsTable,
  pushSubscriptionsTable,
} from "@workspace/db";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { ensureNotificationsTables } from "../migrations/ensure_notifications_tables";
import { ensurePushNotificationsTables } from "../migrations/ensure_push_notifications_tables";
import { broadcastPatientNotification } from "./appointmentSse";
import { getWebPushStatus, sendWebPushNotification } from "./web-push-service";
import {
  sendAffectedBlockedDateEmail,
  sendAffectedTimingUpdatedEmail,
  sendGeneralBlockedDatesEmail,
  sendGeneralSessionBlockedEmail,
  sendGeneralTimingUpdatedEmail,
  sendMailSafely,
} from "./email";

export const NOTIFICATION_EVENT_TYPES = {
  APPOINTMENT_BOOKED: "APPOINTMENT_BOOKED",
  APPOINTMENT_CONFIRMED: "APPOINTMENT_CONFIRMED",
  APPOINTMENT_CANCELLED: "APPOINTMENT_CANCELLED",
  APPOINTMENT_REJECTED: "APPOINTMENT_REJECTED",
  APPOINTMENT_RESCHEDULED: "APPOINTMENT_RESCHEDULED",
  PAYMENT_SUCCESS: "PAYMENT_SUCCESS",
  PAYMENT_FAILED: "PAYMENT_FAILED",
  APPOINTMENT_DATE_BLOCKED: "APPOINTMENT_DATE_BLOCKED",
  APPOINTMENT_SESSION_BLOCKED: "APPOINTMENT_SESSION_BLOCKED",
  CONSULTATION_TIMING_UPDATED: "CONSULTATION_TIMING_UPDATED",
  PRESCRIPTION_UPLOADED: "PRESCRIPTION_UPLOADED",
  CONSULTATION_DOCUMENTS_AVAILABLE: "CONSULTATION_DOCUMENTS_AVAILABLE",
  APPOINTMENT_REMINDER: "APPOINTMENT_REMINDER",
} as const;

export type NotificationEventType =
  (typeof NOTIFICATION_EVENT_TYPES)[keyof typeof NOTIFICATION_EVENT_TYPES];

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_RETRIES = 3;

export function isValidEmailAddress(email?: string | null): email is string {
  return Boolean(email && EMAIL_REGEX.test(email.trim()));
}

function formatLongDateIN(dateStr: string): string {
  try {
    return new Date(dateStr + "T00:00:00+05:30").toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export interface CreateNotificationInput {
  patientId: number;
  appointmentId?: number | null;
  appointmentType?: "offline" | "online" | null;
  notificationType: string;
  title: string;
  message: string;
  relatedEntity?: "appointment" | "prescription" | "queue" | "payment" | string | null;
  navTarget?: string | null;
  dedupeKey?: string | null;
}

export async function getPatientUnreadCount(patientId: number): Promise<number> {
  await ensureNotificationsTables();
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(patientNotificationsTable)
    .where(
      and(
        eq(patientNotificationsTable.patientId, patientId),
        eq(patientNotificationsTable.isRead, false)
      )
    );
  return count ?? 0;
}

export function resolvePushTargetUrl(opts: {
  id?: number | null;
  navTarget?: string | null;
  relatedEntity?: string | null;
  notificationType?: string | null;
}): string {
  const nav = (opts.navTarget || "").trim();
  const entity = (opts.relatedEntity || "").trim().toLowerCase();
  const typeUpper = (opts.notificationType || "").trim().toUpperCase();
  const notifParam = opts.id ? `&notificationId=${opts.id}` : "";

  if (
    nav.startsWith("prescriptions") ||
    entity === "prescription" ||
    typeUpper.includes("PRESCRIPTION") ||
    typeUpper.includes("DOCUMENT")
  ) {
    return `/portal/dashboard?tab=prescriptions${notifParam}`;
  }

  if (nav.startsWith("reschedule:")) {
    return `/portal/dashboard?tab=appointments&reschedule=${encodeURIComponent(nav)}${notifParam}`;
  }

  if (
    nav.startsWith("appointments") ||
    entity === "appointment" ||
    entity === "queue" ||
    entity === "payment" ||
    typeUpper.includes("APPOINTMENT") ||
    typeUpper.includes("REMINDER") ||
    typeUpper.includes("CONSULTATION") ||
    typeUpper.includes("PAYMENT")
  ) {
    return `/portal/dashboard?tab=appointments${notifParam}`;
  }

  return `/portal/dashboard?tab=dashboard${notifParam}`;
}

export async function deliverWebPushForPatientNotification(notification: {
  id: number;
  patientId: number;
  title: string;
  message: string;
  navTarget?: string | null;
  relatedEntity?: string | null;
  notificationType?: string | null;
}): Promise<void> {
  if (!getWebPushStatus().configured) return;

  try {
    await ensurePushNotificationsTables();
    const subs = await db
      .select()
      .from(pushSubscriptionsTable)
      .where(
        and(
          eq(pushSubscriptionsTable.patientId, notification.patientId),
          eq(pushSubscriptionsTable.isActive, true)
        )
      );

    if (subs.length === 0) return;

    const url = resolvePushTargetUrl(notification);
    const body = notification.message.replace(/\s+/g, " ").trim().slice(0, 180);

    await Promise.allSettled(
      subs.map((sub) =>
        sendWebPushNotification(
          {
            id: sub.id,
            endpoint: sub.endpoint,
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
          {
            title: notification.title,
            body,
            url,
            icon: "/logo.png",
            tag: `susruta-notif-${notification.id}`,
          },
          10000
        )
      )
    );
  } catch (err) {
    console.warn("[notification-service] Web Push delivery failed:", err);
  }
}

export async function createPatientNotification(input: CreateNotificationInput) {
  await ensureNotificationsTables();

  if (input.dedupeKey) {
    const [existing] = await db
      .select()
      .from(patientNotificationsTable)
      .where(eq(patientNotificationsTable.dedupeKey, input.dedupeKey));
    if (existing) {
      return existing;
    }
  }

  const [created] = await db
    .insert(patientNotificationsTable)
    .values({
      patientId: input.patientId,
      appointmentId: input.appointmentId ?? null,
      appointmentType: input.appointmentType ?? null,
      notificationType: input.notificationType,
      title: input.title,
      message: input.message,
      relatedEntity: input.relatedEntity ?? "appointment",
      navTarget: input.navTarget ?? null,
      isRead: false,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing({ target: patientNotificationsTable.dedupeKey })
    .returning();

  if (!created) return null;

  const unreadCount = await getPatientUnreadCount(input.patientId).catch(() => undefined);
  broadcastPatientNotification(input.patientId, {
    type: "new_notification",
    notification: {
      ...created,
      createdAt: created.createdAt.toISOString(),
      readAt: created.readAt ? created.readAt.toISOString() : null,
    },
    unreadCount,
  });

  await deliverWebPushForPatientNotification(created);

  return created;
}

export async function getPatientNotifications(patientId: number, limit = 30, offset = 0) {
  await ensureNotificationsTables();

  const rows = await db
    .select()
    .from(patientNotificationsTable)
    .where(eq(patientNotificationsTable.patientId, patientId))
    .orderBy(desc(patientNotificationsTable.createdAt), desc(patientNotificationsTable.id))
    .limit(Math.min(100, Math.max(1, limit)))
    .offset(Math.max(0, offset));

  const unreadCount = await getPatientUnreadCount(patientId);

  return {
    notifications: rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt ? r.readAt.toISOString() : null,
    })),
    unreadCount,
  };
}

export async function markNotificationAsRead(patientId: number, notificationId: number) {
  await ensureNotificationsTables();

  const [updated] = await db
    .update(patientNotificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(
      and(
        eq(patientNotificationsTable.id, notificationId),
        eq(patientNotificationsTable.patientId, patientId)
      )
    )
    .returning();

  if (!updated) return null;

  const unreadCount = await getPatientUnreadCount(patientId);
  broadcastPatientNotification(patientId, {
    type: "notifications_read",
    unreadCount,
  });

  return {
    ...updated,
    createdAt: updated.createdAt.toISOString(),
    readAt: updated.readAt ? updated.readAt.toISOString() : null,
    unreadCount,
  };
}

export async function markAllNotificationsAsRead(patientId: number) {
  await ensureNotificationsTables();

  await db
    .update(patientNotificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(
      and(
        eq(patientNotificationsTable.patientId, patientId),
        eq(patientNotificationsTable.isRead, false)
      )
    );

  broadcastPatientNotification(patientId, {
    type: "notifications_read",
    unreadCount: 0,
  });

  return { success: true, unreadCount: 0 };
}

export interface EmailDeliveryResult {
  sent: boolean;
  skipped?: boolean;
  error?: string;
}

export async function deliverEmailWithTracking(opts: {
  patientId?: number | null;
  recipientEmail?: string | null;
  eventType: string;
  dedupeKey?: string | null;
  retryPayload?: { subject: string; html: string; text: string } | null;
  sendFn: () => Promise<{ ok: boolean; error?: string; subject: string }>;
}): Promise<EmailDeliveryResult> {
  const email = opts.recipientEmail?.trim();
  if (!isValidEmailAddress(email)) {
    return { sent: false, skipped: true, error: "Invalid or missing email" };
  }

  await ensureNotificationsTables();

  if (opts.dedupeKey) {
    const [existing] = await db
      .select()
      .from(notificationDeliveriesTable)
      .where(eq(notificationDeliveriesTable.dedupeKey, opts.dedupeKey));
    if (existing && existing.status === "sent") {
      return { sent: true, skipped: true };
    }
  }

  const subjectPlaceholder = opts.retryPayload?.subject || opts.eventType;
  let deliveryId: number | null = null;

  try {
    const [inserted] = await db
      .insert(notificationDeliveriesTable)
      .values({
        patientId: opts.patientId ?? null,
        recipientEmail: email,
        eventType: opts.eventType,
        subject: subjectPlaceholder.slice(0, 255),
        payloadJson: opts.retryPayload ? JSON.stringify(opts.retryPayload) : null,
        status: "pending",
        retryCount: 0,
        dedupeKey: opts.dedupeKey ?? null,
      })
      .onConflictDoNothing({ target: notificationDeliveriesTable.dedupeKey })
      .returning();

    if (inserted) {
      deliveryId = inserted.id;
    } else if (opts.dedupeKey) {
      const [existing] = await db
        .select()
        .from(notificationDeliveriesTable)
        .where(eq(notificationDeliveriesTable.dedupeKey, opts.dedupeKey));
      if (existing?.status === "sent") return { sent: true, skipped: true };
      deliveryId = existing?.id ?? null;
    }
  } catch (dbErr) {
    console.error("[notification-service] Failed to log email delivery:", dbErr);
  }

  try {
    const res = await opts.sendFn();
    if (deliveryId !== null) {
      await db
        .update(notificationDeliveriesTable)
        .set({
          subject: (res.subject || subjectPlaceholder).slice(0, 255),
          status: res.ok ? "sent" : "failed",
          sentAt: res.ok ? new Date() : null,
          lastError: res.ok ? null : (res.error || "Email delivery failed"),
          retryCount: res.ok ? 0 : sql`${notificationDeliveriesTable.retryCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(notificationDeliveriesTable.id, deliveryId));
    }
    return { sent: res.ok, error: res.error };
  } catch (err: any) {
    const msg = err?.message || "Unexpected email error";
    if (deliveryId !== null) {
      await db
        .update(notificationDeliveriesTable)
        .set({
          status: "failed",
          lastError: msg,
          retryCount: sql`${notificationDeliveriesTable.retryCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(notificationDeliveriesTable.id, deliveryId))
        .catch(() => {});
    }
    return { sent: false, error: msg };
  }
}

export async function retryFailedNotificationDeliveries(): Promise<{ attempted: number; succeeded: number }> {
  await ensureNotificationsTables();
  const failedRows = await db
    .select()
    .from(notificationDeliveriesTable)
    .where(
      and(
        eq(notificationDeliveriesTable.status, "failed"),
        lt(notificationDeliveriesTable.retryCount, MAX_EMAIL_RETRIES)
      )
    )
    .orderBy(asc(notificationDeliveriesTable.updatedAt))
    .limit(25);

  let succeeded = 0;
  for (const row of failedRows) {
    if (!row.payloadJson || !isValidEmailAddress(row.recipientEmail)) continue;
    try {
      const payload = JSON.parse(row.payloadJson);
      const res = await sendMailSafely({
        to: row.recipientEmail,
        subject: payload.subject || row.subject,
        html: payload.html,
        text: payload.text,
      });
      await db
        .update(notificationDeliveriesTable)
        .set({
          status: res.ok ? "sent" : "failed",
          sentAt: res.ok ? new Date() : null,
          lastError: res.ok ? null : (res.error || "Retry failed"),
          retryCount: row.retryCount + 1,
          updatedAt: new Date(),
        })
        .where(eq(notificationDeliveriesTable.id, row.id));
      if (res.ok) succeeded += 1;
    } catch (err: any) {
      await db
        .update(notificationDeliveriesTable)
        .set({
          retryCount: row.retryCount + 1,
          lastError: err?.message || "Retry exception",
          updatedAt: new Date(),
        })
        .where(eq(notificationDeliveriesTable.id, row.id))
        .catch(() => {});
    }
  }
  return { attempted: failedRows.length, succeeded };
}

let retryIntervalHandle: NodeJS.Timeout | null = null;
export function startNotificationRetryWorker() {
  if (retryIntervalHandle) return;
  retryIntervalHandle = setInterval(() => {
    retryFailedNotificationDeliveries().catch((err) => {
      console.warn("[notification-retry] Warning:", err?.message || err);
    });
  }, 5 * 60 * 1000);
}

export async function dispatchPatientEvent(opts: {
  patientId?: number | null;
  recipientEmail?: string | null;
  appointmentId?: number | null;
  appointmentType?: "offline" | "online" | null;
  notificationType: string;
  title: string;
  message: string;
  relatedEntity?: "appointment" | "prescription" | "queue" | "payment" | string | null;
  navTarget?: string | null;
  dedupeKey?: string | null;
  sendEmail?: (email: string) => Promise<{ ok: boolean; error?: string; subject: string }>;
}) {
  let resolvedEmail = opts.recipientEmail?.trim() || null;
  if (!isValidEmailAddress(resolvedEmail) && opts.patientId) {
    const [p] = await db
      .select({ email: patientsTable.email })
      .from(patientsTable)
      .where(eq(patientsTable.id, opts.patientId));
    if (p?.email) resolvedEmail = p.email.trim();
  }

  if (opts.patientId) {
    await createPatientNotification({
      patientId: opts.patientId,
      appointmentId: opts.appointmentId,
      appointmentType: opts.appointmentType,
      notificationType: opts.notificationType,
      title: opts.title,
      message: opts.message,
      relatedEntity: opts.relatedEntity,
      navTarget: opts.navTarget,
      dedupeKey: opts.dedupeKey ? `inapp:${opts.dedupeKey}` : null,
    }).catch((err) => {
      console.error("[notification-service] Failed to create in-app notification:", err);
    });
  }

  if (opts.sendEmail && isValidEmailAddress(resolvedEmail)) {
    await deliverEmailWithTracking({
      patientId: opts.patientId,
      recipientEmail: resolvedEmail,
      eventType: opts.notificationType,
      dedupeKey: opts.dedupeKey ? `email:${opts.dedupeKey}` : null,
      sendFn: () => opts.sendEmail!(resolvedEmail!),
    }).catch((err) => {
      console.error("[notification-service] Failed to deliver email:", err);
    });
  }
}

export async function forEachRegisteredPatientBatch(
  batchSize: number,
  handler: (patients: Array<{ id: number; name: string; email: string | null }>) => Promise<void>
): Promise<number> {
  let lastId = 0;
  let totalProcessed = 0;
  while (true) {
    const rows = await db
      .select({
        id: patientsTable.id,
        name: patientsTable.name,
        email: patientsTable.email,
      })
      .from(patientsTable)
      .where(and(eq(patientsTable.deleteColumn, 0), gt(patientsTable.id, lastId)))
      .orderBy(asc(patientsTable.id))
      .limit(batchSize);

    if (rows.length === 0) break;
    await handler(rows);
    totalProcessed += rows.length;
    lastId = rows[rows.length - 1].id;
    if (rows.length < batchSize) break;
  }
  return totalProcessed;
}

export interface AffectedAppointmentItem {
  patientId?: number | null;
  patientName: string;
  patientEmail?: string | null;
  appointmentId: number;
  appointmentType: "online" | "offline";
  date: string;
  timeSlot: string;
  sessionName?: string | null;
}

export async function dispatchDateBlockedNotifications(opts: {
  dates: string[];
  reason?: string;
  affectedAppointments: AffectedAppointmentItem[];
  eventKey?: string;
}): Promise<{ totalPatientsNotified: number; affectedNotified: number }> {
  const uniqueDates = Array.from(new Set(opts.dates.filter(Boolean))).sort();
  if (uniqueDates.length === 0) return { totalPatientsNotified: 0, affectedNotified: 0 };

  const eventKey = opts.eventKey || `date_block:${uniqueDates.join(",")}:${Date.now()}`;
  const formattedDates = uniqueDates.map(formatLongDateIN).join(", ");
  const generalTitle = "Appointment Schedule Update";
  const generalMessage = `Susruta Hospital has blocked appointments for ${formattedDates} due to a schedule update. Please check the available appointment dates before booking your consultation.`;

  let totalPatientsNotified = 0;
  const EMAIL_CHUNK = 5;

  // 1. General in-app notification + general email to ALL registered patients in batches
  await forEachRegisteredPatientBatch(50, async (batch) => {
    for (let i = 0; i < batch.length; i += EMAIL_CHUNK) {
      const chunk = batch.slice(i, i + EMAIL_CHUNK);
      await Promise.allSettled(
        chunk.map((p) =>
          dispatchPatientEvent({
            patientId: p.id,
            recipientEmail: p.email,
            notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_DATE_BLOCKED,
            title: generalTitle,
            message: generalMessage,
            relatedEntity: "appointment",
            navTarget: "appointments",
            dedupeKey: `${eventKey}:general:p${p.id}`,
            sendEmail: (email) =>
              sendGeneralBlockedDatesEmail({
                to: email,
                patientName: p.name,
                dates: uniqueDates,
                reason: opts.reason,
              }),
          })
        )
      );
      totalPatientsNotified += chunk.length;
    }
  });

  // 2. Additional personalized in-app notification + personalized email ONLY for affected patients
  let affectedNotified = 0;
  for (let i = 0; i < opts.affectedAppointments.length; i += EMAIL_CHUNK) {
    const chunk = opts.affectedAppointments.slice(i, i + EMAIL_CHUNK);
    await Promise.allSettled(
      chunk.map((appt) => {
        const formattedApptDate = formatLongDateIN(appt.date);
        return dispatchPatientEvent({
          patientId: appt.patientId,
          recipientEmail: appt.patientEmail,
          appointmentId: appt.appointmentId,
          appointmentType: appt.appointmentType,
          notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_DATE_BLOCKED,
          title: "Your Appointment Needs Rescheduling",
          message: `Your appointment scheduled for ${formattedApptDate}, ${appt.timeSlot}, is affected because the hospital has blocked this appointment date. Please log in to your Patient Portal and reschedule your appointment.`,
          relatedEntity: "appointment",
          navTarget: `reschedule:${appt.appointmentType}:${appt.appointmentId}`,
          dedupeKey: `${eventKey}:affected:${appt.appointmentType}:${appt.appointmentId}`,
          sendEmail: (email) =>
            sendAffectedBlockedDateEmail({
              to: email,
              patientName: appt.patientName,
              date: appt.date,
              timeSlot: appt.timeSlot,
              consultationType: appt.appointmentType,
            }),
        });
      })
    );
    affectedNotified += chunk.length;
  }

  return { totalPatientsNotified, affectedNotified };
}

export async function dispatchScheduleChangeNotifications(opts: {
  date: string;
  previousTiming: string;
  newTiming: string;
  affectedSessionsLabel?: string;
  blockedSession?: { sessionName: string; blockedTiming: string } | null;
  affectedAppointments: AffectedAppointmentItem[];
  eventKey?: string;
}): Promise<{ totalPatientsNotified: number; affectedNotified: number }> {
  const eventKey = opts.eventKey || `timing_change:${opts.date}:${Date.now()}`;
  const formattedDate = formatLongDateIN(opts.date);
  const isSessionBlockedOnly = Boolean(opts.blockedSession);
  const notifType = isSessionBlockedOnly
    ? NOTIFICATION_EVENT_TYPES.APPOINTMENT_SESSION_BLOCKED
    : NOTIFICATION_EVENT_TYPES.CONSULTATION_TIMING_UPDATED;

  const generalTitle = opts.blockedSession
    ? "Consultation Session Blocked"
    : "Consultation Timing Updated";
  const generalMessage = opts.blockedSession
    ? `Susruta Hospital has blocked the ${opts.blockedSession.sessionName} consultation session (${opts.blockedSession.blockedTiming}) on ${formattedDate}. Please check the Patient Portal for available sessions.`
    : `Susruta Hospital has updated its consultation timings for ${formattedDate} (Previous: ${opts.previousTiming}; Updated: ${opts.newTiming}). Please check the latest available consultation schedule before booking your appointment.`;

  let totalPatientsNotified = 0;
  const EMAIL_CHUNK = 5;

  // 1. General in-app notification + general email to ALL registered patients
  await forEachRegisteredPatientBatch(50, async (batch) => {
    for (let i = 0; i < batch.length; i += EMAIL_CHUNK) {
      const chunk = batch.slice(i, i + EMAIL_CHUNK);
      await Promise.allSettled(
        chunk.map((p) =>
          dispatchPatientEvent({
            patientId: p.id,
            recipientEmail: p.email,
            notificationType: notifType,
            title: generalTitle,
            message: generalMessage,
            relatedEntity: "appointment",
            navTarget: "appointments",
            dedupeKey: `${eventKey}:general:p${p.id}`,
            sendEmail: (email) =>
              opts.blockedSession
                ? sendGeneralSessionBlockedEmail({
                    to: email,
                    date: opts.date,
                    sessionName: opts.blockedSession.sessionName,
                    blockedTiming: opts.blockedSession.blockedTiming,
                  })
                : sendGeneralTimingUpdatedEmail({
                    to: email,
                    date: opts.date,
                    previousTiming: opts.previousTiming,
                    newTiming: opts.newTiming,
                    affectedSessions: opts.affectedSessionsLabel,
                  }),
          })
        )
      );
      totalPatientsNotified += chunk.length;
    }
  });

  // 2. Additional personalized in-app notification + email ONLY for affected patients
  let affectedNotified = 0;
  for (let i = 0; i < opts.affectedAppointments.length; i += EMAIL_CHUNK) {
    const chunk = opts.affectedAppointments.slice(i, i + EMAIL_CHUNK);
    await Promise.allSettled(
      chunk.map((appt) => {
        const sessionLabel = appt.sessionName || "Consultation";
        const reasonText = opts.blockedSession
          ? `The ${opts.blockedSession.sessionName} consultation session (${opts.blockedSession.blockedTiming}) on ${formattedDate} has been blocked.`
          : `Consultation timings on ${formattedDate} were updated from ${opts.previousTiming} to ${opts.newTiming}.`;
        return dispatchPatientEvent({
          patientId: appt.patientId,
          recipientEmail: appt.patientEmail,
          appointmentId: appt.appointmentId,
          appointmentType: appt.appointmentType,
          notificationType: notifType,
          title: "Your Appointment Needs Rescheduling",
          message: `Your ${sessionLabel} appointment on ${formattedDate} (${appt.timeSlot}) is affected: ${reasonText} Please reschedule in the Patient Portal.`,
          relatedEntity: "appointment",
          navTarget: `reschedule:${appt.appointmentType}:${appt.appointmentId}`,
          dedupeKey: `${eventKey}:affected:${appt.appointmentType}:${appt.appointmentId}`,
          sendEmail: (email) =>
            sendAffectedTimingUpdatedEmail({
              to: email,
              date: opts.date,
              originalSession: sessionLabel,
              originalTimeSlot: appt.timeSlot,
              updatedTiming: opts.blockedSession
                ? `${opts.blockedSession.sessionName} Blocked`
                : opts.newTiming,
              reason: reasonText,
            }),
        });
      })
    );
    affectedNotified += chunk.length;
  }

  return { totalPatientsNotified, affectedNotified };
}
