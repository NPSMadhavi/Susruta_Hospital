import { db, onlineSlotSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { formatTime12Hour } from "../emails/email-service";

export interface OnlineSlotTimingInput {
  sessionId?: number | null;
  startTime: string;
  endTime: string;
}

export interface OnlineSessionTimingRecord {
  startTime: string;
  endTime: string;
  schedulingType?: string | null;
}

export interface ResolvedPatientOnlineTimings {
  startTime: string;
  endTime: string;
  formattedRange: string;
  isTimeBasedSession: boolean;
}

/**
 * Resolves the patient-facing time range for an online consultation.
 * For TIME_BASED sessions, returns the Admin-configured session start/end range
 * instead of the internally allocated individual slot time.
 * For TOKEN_BASED or SLOT_BASED sessions, preserves the slot timing.
 */
export function selectPatientOnlineTimings(
  slot: OnlineSlotTimingInput,
  session: OnlineSessionTimingRecord | null | undefined,
  apptSchedulingType?: string | null,
): ResolvedPatientOnlineTimings {
  const isTimeBasedSession =
    Boolean(session?.startTime && session?.endTime) &&
    session?.schedulingType === "TIME_BASED" &&
    apptSchedulingType !== "TOKEN_BASED";

  const startTime = isTimeBasedSession ? session!.startTime : slot.startTime;
  const endTime = isTimeBasedSession ? session!.endTime : slot.endTime;

  return {
    startTime,
    endTime,
    formattedRange: `${formatTime12Hour(startTime)} – ${formatTime12Hour(endTime)}`,
    isTimeBasedSession,
  };
}

export async function resolvePatientOnlineTimings(
  slot: OnlineSlotTimingInput,
  apptSchedulingType?: string | null,
): Promise<ResolvedPatientOnlineTimings> {
  if (!slot.sessionId || apptSchedulingType === "TOKEN_BASED") {
    return selectPatientOnlineTimings(slot, null, apptSchedulingType);
  }

  const [session] = await db
    .select({
      startTime: onlineSlotSessionsTable.startTime,
      endTime: onlineSlotSessionsTable.endTime,
      schedulingType: onlineSlotSessionsTable.schedulingType,
    })
    .from(onlineSlotSessionsTable)
    .where(eq(onlineSlotSessionsTable.id, slot.sessionId))
    .limit(1);

  return selectPatientOnlineTimings(slot, session, apptSchedulingType);
}
