/**
 * Computes the full session time range label from a time-based online session's
 * ordered slots (e.g. "10:00 AM – 04:00 PM") without exposing individual slot
 * allocations or duration.
 */
export function formatOnlineSessionRange(
  slots: ReadonlyArray<{ startTime: string; endTime: string }>,
  formatTime: (t: string) => string,
): string {
  if (slots.length === 0) return "Online Session";
  return `${formatTime(slots[0].startTime)} – ${formatTime(slots[slots.length - 1].endTime)}`;
}
