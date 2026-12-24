/**
 * Normalizes legacy/historical appointment statuses for UI display.
 * Historical "arrived" records are mapped to "pending" so "Arrived" is never displayed.
 */
export function normalizeAppointmentStatus(status?: string | null): string {
  const normalized = (status || "").trim().toLowerCase();
  if (!normalized || normalized === "arrived") return "pending";
  return normalized;
}
