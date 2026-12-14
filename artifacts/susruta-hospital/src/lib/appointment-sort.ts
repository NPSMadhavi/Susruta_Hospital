/**
 * Shared appointment status priority order across Admin and In-House Admin portals:
 * 1. In Progress
 * 2. In Queue
 * 3. Arrived
 * 4. Pending (including legacy "confirmed")
 * 5. Rescheduled (rescheduled, reschedule_proposed, reschedule_accepted)
 * 6. Cancelled
 * 7. Completed
 */
export function getAppointmentStatusRank(status?: string | null): number {
  switch (status) {
    case "in_progress":
      return 0;
    case "in_queue":
      return 1;
    case "arrived":
      return 2;
    case "pending":
    case "confirmed":
      return 3;
    case "rescheduled":
    case "reschedule_proposed":
    case "reschedule_accepted":
      return 4;
    case "cancelled":
      return 5;
    case "completed":
      return 6;
    default:
      return 4;
  }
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
