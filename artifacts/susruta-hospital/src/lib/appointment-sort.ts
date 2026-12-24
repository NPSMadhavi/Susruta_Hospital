import { normalizeAppointmentStatus } from "./appointment-status";

/**
 * Shared appointment status priority order across Admin and In-House Admin portals:
 * 1. In Progress
 * 2. In Queue
 * 3. Pending (including confirmed/booked)
 * 4. Rescheduled (rescheduled, reschedule_proposed, reschedule_accepted)
 * 5. Cancelled
 * 6. Completed
 */
export function getAppointmentStatusRank(status?: string | null): number {
  switch (normalizeAppointmentStatus(status)) {
    case "in_progress":
      return 0;
    case "in_queue":
      return 1;
    case "pending":
    case "confirmed":
    case "booked":
    case "rescheduled":
    case "reschedule_proposed":
    case "reschedule_accepted":
      return 2;
    case "cancelled":
      return 3;
    case "completed":
      return 4;
    default:
      return 2;
  }
}

export function isRescheduledAppointment(appt: {
  status?: string | null;
  rescheduleChosen?: string | null;
}): boolean {
  const norm = normalizeAppointmentStatus(appt.status);
  return (
    appt.rescheduleChosen === "priority" ||
    Boolean(appt.rescheduleChosen) ||
    norm === "rescheduled" ||
    norm === "reschedule_proposed" ||
    norm === "reschedule_accepted"
  );
}

/**
 * Places active (non-completed, non-cancelled) rescheduled appointments at the top
 * of the appointment table while keeping completed/cancelled records in their normal section.
 */
export function compareRescheduledPriority(
  a: { status?: string | null; rescheduleChosen?: string | null },
  b: { status?: string | null; rescheduleChosen?: string | null }
): number {
  const aNorm = normalizeAppointmentStatus(a.status);
  const bNorm = normalizeAppointmentStatus(b.status);
  const aInProgress = aNorm === "in_progress" ? 1 : 0;
  const bInProgress = bNorm === "in_progress" ? 1 : 0;
  if (aInProgress !== bInProgress) return bInProgress - aInProgress;

  const aTerminal = ["completed", "cancelled"].includes(aNorm);
  const bTerminal = ["completed", "cancelled"].includes(bNorm);
  const aTop = !aTerminal && isRescheduledAppointment(a) ? 1 : 0;
  const bTop = !bTerminal && isRescheduledAppointment(b) ? 1 : 0;
  return bTop - aTop;
}

/**
 * Compares two appointments by shared status priority, then by date descending.
 * Returns 0 when status rank and date match so callers can apply secondary tie-breakers
 * or rely on stable sorting.
 */
export function compareAppointmentsByStatusAndDate(
  statusA?: string | null,
  dateA?: string | null,
  statusB?: string | null,
  dateB?: string | null
): number {
  const rankDiff = getAppointmentStatusRank(statusA) - getAppointmentStatusRank(statusB);
  if (rankDiff !== 0) return rankDiff;
  const dA = dateA || "";
  const dB = dateB || "";
  if (dA !== dB) return dB.localeCompare(dA);
  return 0;
}
