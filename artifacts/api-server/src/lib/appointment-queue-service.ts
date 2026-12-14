import { and, eq, inArray, lte, sql } from "drizzle-orm";
import {
  db,
  appointmentsTable,
  customDayTimingsTable,
  siteSettingsTable,
} from "@workspace/db";
import { logAuditEvent } from "./audit-logger";
import { canStartInhouseConsultation, selectInhouseQueueCandidates } from "./inhouse-queue-workflow";
import { broadcastAppointmentUpdated, broadcastInHouseQueueUpdated } from "./appointmentSse";
import { notifyPatientAppointmentUpdated } from "../routes/patient";

export interface QueueLifecycleDeps {
  maxActiveQueuePerSession: number;
  allocateSessionToken: (
    tx: any,
    date: string,
    sessionName: "morning" | "evening",
    maxTokens: number
  ) => Promise<{ tokenNumber: number; tokenStr: string }>;
  isMorningSessionEnded: (tx: any, date: string) => Promise<boolean>;
  parseTimeToMinutes: (timeStr: string | null | undefined, fallbackMinutes: number) => number;
  notifyAdminAppointmentUpdated: (payload: { id: number; status?: string; paymentStatus?: string }) => void;
}

export function todayIST(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

export function nowISTMinutes(): number {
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

export function resolveSessionKey(appt: { sessionName: string | null; timeSlot: string }): string {
  if (appt.sessionName === "morning" || appt.sessionName === "evening") {
    return appt.sessionName;
  }
  const ts = (appt.timeSlot || "").toLowerCase();
  if (ts.includes("evening") || ts.includes("6 pm") || ts.includes("4 pm") || ts.includes("5 pm")) {
    return "evening";
  }
  return "morning";
}

export async function isEveningSessionEnded(
  tx: any,
  date: string,
  parseTimeToMinutes: QueueLifecycleDeps["parseTimeToMinutes"]
): Promise<boolean> {
  const today = todayIST();
  if (date < today) return true;
  if (date > today) return false;

  const [customTiming] = await tx
    .select({ eveningEnd: customDayTimingsTable.eveningEnd })
    .from(customDayTimingsTable)
    .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

  const [settings] = await tx
    .select({ tokenEveningEnd: siteSettingsTable.tokenEveningEnd })
    .from(siteSettingsTable);

  const configuredEndStr = customTiming?.eveningEnd || settings?.tokenEveningEnd || null;
  const eveningEndMinutes = parseTimeToMinutes(configuredEndStr, 22 * 60);

  return nowISTMinutes() >= eveningEndMinutes;
}

/**
 * Moves any non-completed, non-cancelled appointments whose date and session end time
 * have passed back to `pending` so they appear under Pending and can be rescheduled.
 */
export async function resetExpiredInhouseAppointments(
  tx: any,
  targetDate: string | "all",
  deps: Pick<QueueLifecycleDeps, "isMorningSessionEnded" | "parseTimeToMinutes">
) {
  const today = todayIST();
  if (targetDate !== "all" && targetDate > today) return;

  const dateCondition =
    targetDate === "all"
      ? lte(appointmentsTable.date, today)
      : eq(appointmentsTable.date, targetDate);

  const rows = await tx
    .select()
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.deleteColumn, 0),
        dateCondition,
        sql`${appointmentsTable.status} NOT IN ('pending', 'completed', 'cancelled')`
      )
    );

  if (rows.length === 0) return;

  const sessionEndCache = new Map<string, { morning: boolean; evening: boolean }>();

  for (const appt of rows) {
    let ended = sessionEndCache.get(appt.date);
    if (!ended) {
      if (appt.date < today) {
        ended = { morning: true, evening: true };
      } else {
        ended = {
          morning: await deps.isMorningSessionEnded(tx, appt.date),
          evening: await isEveningSessionEnded(tx, appt.date, deps.parseTimeToMinutes),
        };
      }
      sessionEndCache.set(appt.date, ended);
    }

    const session = resolveSessionKey(appt);
    const isExpired = session === "evening" ? ended.evening : ended.morning;
    if (!isExpired) continue;

    await tx
      .update(appointmentsTable)
      .set({
        status: "pending",
        queueEnteredAt: null,
        queuePosition: null,
        ...(appt.schedulingType === "TOKEN_BASED" ? { tokenStatus: "waiting" } : {}),
      })
      .where(
        and(
          eq(appointmentsTable.id, appt.id),
          sql`${appointmentsTable.status} NOT IN ('pending', 'completed', 'cancelled')`
        )
      );
  }
}

export async function lockInhouseQueue(tx: any, date: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`inhouse_queue_${date}`}))`);
}

export async function lockAppointmentQueue(tx: any, id: number): Promise<string | null> {
  const [schedule] = await tx
    .select({ date: appointmentsTable.date })
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));
  if (!schedule) return null;
  await lockInhouseQueue(tx, schedule.date);
  return schedule.date;
}

export async function promoteInhouseQueue(
  tx: any,
  date: string,
  deps: QueueLifecycleDeps
) {
  await lockInhouseQueue(tx, date);
  const today = todayIST();
  if (date !== today) return [];
  await resetExpiredInhouseAppointments(tx, date, deps);
  const rows = await tx
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.date, date), eq(appointmentsTable.deleteColumn, 0)));
  const sessionName = (await deps.isMorningSessionEnded(tx, date)) ? "evening" : "morning";
  let queueCount = rows.filter((row: any) => row.status === "in_queue" && resolveSessionKey(row) === sessionName).length;
  let queuePosition = rows.reduce((max: number, row: any) => Math.max(max, row.queuePosition || 0), 0);
  if (queueCount >= deps.maxActiveQueuePerSession) return [];

  const candidates = selectInhouseQueueCandidates(
    rows as any[],
    sessionName,
    deps.maxActiveQueuePerSession - queueCount,
    (row: any) => resolveSessionKey(row)
  );

  const promoted = [];
  for (const candidate of candidates) {
    if (queueCount >= deps.maxActiveQueuePerSession) break;
    let notes: Record<string, any> = {};
    try { notes = candidate.notes ? JSON.parse(candidate.notes) : {}; } catch {}
    let tokenNumber = candidate.tokenNumber ?? null;
    if (!tokenNumber) {
      const allocated = await deps.allocateSessionToken(tx, date, sessionName, 999);
      tokenNumber = allocated.tokenNumber;
      notes.token = allocated.tokenStr;
      notes.tokenNumber = allocated.tokenNumber;
    }
    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "in_queue",
        sessionName,
        tokenNumber,
        tokenStatus: "waiting",
        arrivedAt: candidate.arrivedAt ?? new Date(),
        queueEnteredAt: candidate.queueEnteredAt ?? new Date(),
        queuePosition: candidate.queuePosition ?? ++queuePosition,
        notes: JSON.stringify(notes),
      })
      .where(and(eq(appointmentsTable.id, candidate.id), eq(appointmentsTable.status, "arrived")))
      .returning();
    if (updated) {
      promoted.push(updated);
      queueCount += 1;
    }
  }
  return promoted;
}

export async function broadcastInhousePromotions(
  promoted: any[],
  notifyAdminAppointmentUpdated: QueueLifecycleDeps["notifyAdminAppointmentUpdated"]
) {
  for (const row of promoted) {
    if (row.patientId) notifyPatientAppointmentUpdated(row.patientId);
    broadcastInHouseQueueUpdated({ id: row.id, status: row.status });
    notifyAdminAppointmentUpdated({ id: row.id, status: row.status });
    broadcastAppointmentUpdated({ id: row.id, status: row.status, tokenNumber: row.tokenNumber });
  }
}

export async function arriveAppointmentLifecycle(id: number, deps: QueueLifecycleDeps) {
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
    if (appt.status === "in_queue") {
      return { alreadyArrived: true, updated: appt, promoted: [] as any[] };
    }
    if (!["pending", "confirmed", "arrived"].includes(appt.status)) {
      return {
        errorStatus: 400 as const,
        error: "invalid_status",
        message: `Cannot mark appointment as Arrived from status "${appt.status}".`,
      };
    }

    if (appt.date !== todayIST()) {
      return { errorStatus: 400 as const, error: "not_today", message: "Arrival can only be confirmed on the appointment date." };
    }

    if (appt.arrivedAt) {
      let arrivedAppointment = appt;
      if (appt.status !== "arrived") {
        const [normalized] = await tx
          .update(appointmentsTable)
          .set({ status: "arrived" })
          .where(and(eq(appointmentsTable.id, id), inArray(appointmentsTable.status, ["pending", "confirmed"])))
          .returning();
        arrivedAppointment = normalized || appt;
      }
      const promoted = arrivedAppointment.paymentStatus === "paid" ? await promoteInhouseQueue(tx, arrivedAppointment.date, deps) : [];
      return {
        alreadyArrived: true,
        updated: promoted.find((row: any) => row.id === id) || arrivedAppointment,
        promoted,
      };
    }

    const [arrived] = await tx
      .update(appointmentsTable)
      .set({
        arrivedAt: new Date(),
        status: "arrived",
      })
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
      .returning();

    const promoted = appt.paymentStatus === "paid" ? await promoteInhouseQueue(tx, appt.date, deps) : [];
    return { alreadyArrived: false, updated: promoted.find((row: any) => row.id === id) || arrived, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    return result;
  }

  if (!result.alreadyArrived && result.updated) {
    const wasPromoted = (result.promoted || []).some((row: any) => row.id === result.updated.id);
    if (result.updated.patientId) {
      notifyPatientAppointmentUpdated(result.updated.patientId);
    }
    if (!wasPromoted) {
      broadcastInHouseQueueUpdated({ id: result.updated.id, status: result.updated.status });
      deps.notifyAdminAppointmentUpdated({ id: result.updated.id, status: result.updated.status });
    }
  }
  await broadcastInhousePromotions(result.promoted || [], deps.notifyAdminAppointmentUpdated);
  return result;
}

export async function payAppointmentLifecycle(
  id: number,
  mode: "cash" | "upi",
  amount: unknown,
  ipAddress: string | null,
  deps: QueueLifecycleDeps
) {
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
    if (appt.status === "cancelled") {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Cannot record payment for a cancelled appointment." };
    }
    if (appt.status === "completed" && !appt.isCompanion) {
      return { errorStatus: 400 as const, error: "invalid_status", message: "Appointment is already completed." };
    }
    if (!appt.arrivedAt && appt.status !== "arrived" && !appt.isCompanion) {
      return { errorStatus: 409 as const, error: "arrival_required", message: "Confirm the patient's arrival before recording payment." };
    }

    // Idempotent guard: never create duplicate payment records or re-transition
    if (appt.paymentStatus === "paid") {
      let arrivedAppointment = appt;
      if (appt.status === "pending" && appt.arrivedAt) {
        const [normalized] = await tx
          .update(appointmentsTable)
          .set({ status: "arrived" })
          .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.status, "pending")))
          .returning();
        arrivedAppointment = normalized || appt;
      }
      const activeSession = (await deps.isMorningSessionEnded(tx, todayIST())) ? "evening" : "morning";
      const promoted =
        arrivedAppointment.date === todayIST() && resolveSessionKey(arrivedAppointment) === activeSession && arrivedAppointment.arrivedAt
          ? await promoteInhouseQueue(tx, appt.date, deps)
          : [];
      return { alreadyPaid: true, updated: promoted.find((row: any) => row.id === id) || arrivedAppointment, promoted };
    }

    let notesObj: any = {};
    if (appt.notes) {
      try {
        notesObj = JSON.parse(appt.notes);
      } catch {}
    }

    const resolvedAmount = Number(amount) || appt.paymentAmount || Number(notesObj.amount) || 200;
    notesObj.amount = resolvedAmount;
    notesObj.paymentMode = mode;
    notesObj.paymentThrough = mode === "cash" ? "Cash" : "UPI";

    const nowTs = new Date();
    const today = todayIST();
    const sessionKey = resolveSessionKey(appt) as "morning" | "evening";
    const activeSession = (await deps.isMorningSessionEnded(tx, today)) ? "evening" : "morning";
    const canQueueNow =
      !appt.isCompanion &&
      !["in_progress", "completed"].includes(appt.status) &&
      appt.date === today &&
      sessionKey === activeSession &&
      Boolean(appt.arrivedAt);

    const hasValidPreassignedToken =
      appt.rescheduleChosen === "priority" || Boolean(appt.isCompanion);
    let tokenNumber = hasValidPreassignedToken
      ? (appt.tokenNumber ?? (Number(notesObj.tokenNumber) || null))
      : null;
    if (!tokenNumber) {
      const allocated = await deps.allocateSessionToken(tx, appt.date, sessionKey, 999);
      tokenNumber = allocated.tokenNumber;
      notesObj.token = allocated.tokenStr;
      notesObj.tokenNumber = allocated.tokenNumber;
    }

    const preservedStatus =
      appt.isCompanion || ["in_progress", "completed"].includes(appt.status)
        ? appt.status
        : "arrived";

    const [paidRow] = await tx
      .update(appointmentsTable)
      .set({
        paymentStatus: "paid",
        paymentMode: mode,
        paymentThrough: mode === "cash" ? "Cash" : "UPI",
        paymentAmount: resolvedAmount,
        paidAt: nowTs,
        status: preservedStatus,
        arrivedAt: appt.arrivedAt ?? nowTs,
        tokenNumber,
        tokenStatus: appt.tokenStatus || "waiting",
        notes: JSON.stringify(notesObj),
      })
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
      .returning();

    let updated = paidRow;
    let promoted: any[] = [];
    if (canQueueNow && paidRow) {
      promoted = await promoteInhouseQueue(tx, appt.date, deps);
      const match = promoted.find((p) => p.id === paidRow.id);
      if (match) updated = match;
    }

    return { alreadyPaid: false, updated, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    return result;
  }

  if (!result.alreadyPaid && result.updated) {
    if (result.updated.isCompanion) {
      await logAuditEvent({
        action: "COMPANION_PAYMENT_RECORDED",
        targetType: "appointment",
        targetId: result.updated.id,
        status: "success",
        details: {
          paymentMode: mode,
          paymentAmount: result.updated.paymentAmount,
          consultationStatus: result.updated.status,
        },
        ipAddress,
      });
    }
    if (result.updated.patientId) {
      notifyPatientAppointmentUpdated(result.updated.patientId);
    }
    broadcastInHouseQueueUpdated({
      id: result.updated.id,
      status: result.updated.status,
      paymentStatus: result.updated.paymentStatus,
    });
    deps.notifyAdminAppointmentUpdated({
      id: result.updated.id,
      status: result.updated.status,
      paymentStatus: result.updated.paymentStatus,
    });
  }
  await broadcastInhousePromotions(result.promoted || [], deps.notifyAdminAppointmentUpdated);

  return result;
}

export async function sendAppointmentToDoctorLifecycle(id: number, deps: QueueLifecycleDeps) {
  const today = todayIST();
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('inhouse_doctor_slot'))`);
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
    if (appt.date !== today) {
      return { errorStatus: 400 as const, error: "not_today", message: "Only today's appointments can be sent to the doctor." };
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
    if (!appt.arrivedAt) {
      return { errorStatus: 400 as const, error: "arrival_required", message: "Confirm arrival before sending the patient to the doctor." };
    }
    const activeSession = (await deps.isMorningSessionEnded(tx, today)) ? "evening" : "morning";
    if (resolveSessionKey(appt) !== activeSession) {
      return { errorStatus: 409 as const, error: "session_inactive", message: "This appointment's session is not currently active." };
    }

    const activeInProgress = await tx
      .select({ id: appointmentsTable.id })
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.date, today),
          eq(appointmentsTable.status, "in_progress"),
          eq(appointmentsTable.isCompanion, false),
          eq(appointmentsTable.deleteColumn, 0)
        )
      );
    const hasOtherInProgress = activeInProgress.some((row) => row.id !== id);
    if (hasOtherInProgress && !canStartInhouseConsultation(activeInProgress.length)) {
      return {
        errorStatus: 409 as const,
        error: "doctor_busy",
        message: "Another patient is currently In Progress. Complete that consultation before sending the next patient.",
      };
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

    const promoted = await promoteInhouseQueue(tx, appt.date, deps);

    return { updated, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    return result;
  }

  if (result.updated) {
    if (result.updated.patientId) notifyPatientAppointmentUpdated(result.updated.patientId);
    broadcastInHouseQueueUpdated({ id: result.updated.id, status: "in_progress" });
    deps.notifyAdminAppointmentUpdated({ id: result.updated.id, status: "in_progress" });
    broadcastAppointmentUpdated({
      id: result.updated.id,
      status: "in_progress",
      tokenStatus: result.updated.tokenStatus,
      tokenNumber: result.updated.tokenNumber,
      sessionName: result.updated.sessionName,
      schedulingType: result.updated.schedulingType,
    });
    await broadcastInhousePromotions(result.promoted || [], deps.notifyAdminAppointmentUpdated);
  }
  return result;
}
