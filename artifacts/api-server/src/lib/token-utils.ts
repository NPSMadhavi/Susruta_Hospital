/**
 * Token formatting and normalization utilities for Susruta Hospital.
 * Ensures all consultation tokens are strictly numeric-only and 3-digit zero-padded (e.g., "001", "002", "025", "100").
 * Legacy tokens with "T" prefix are stripped and normalized.
 * Patient IDs (e.g. "A001") must NEVER be passed to this function.
 */
export function formatToken(token?: string | number | null): string {
  if (token === null || token === undefined || token === "") return "";
  const s = String(token).trim();
  const m = s.match(/^T?(\d+)$/i);
  if (m) {
    return m[1].padStart(3, "0");
  }
  return s.replace(/^T/i, "");
}

/**
 * Calculates the next sequential numeric token given existing appointment records for a date.
 * Handles both legacy tokens (e.g. "T001") and numeric tokens (e.g. "001").
 * Limit is 500 daily tokens.
 */
export function computeNextDailyToken(existingAppointments: Array<{ notes?: string | null }>): string {
  let maxSeq = 0;
  for (const a of existingAppointments) {
    if (a.notes) {
      try {
        const parsed = JSON.parse(a.notes);
        if (parsed.token) {
          const m = String(parsed.token).match(/^T?(\d+)/i);
          if (m) {
            const num = parseInt(m[1], 10);
            if (num > maxSeq) maxSeq = num;
          }
        }
      } catch {}
    }
  }

  const nextSeq = maxSeq + 1;
  if (nextSeq > 500) {
    throw new Error("Daily token limit of 500 reached for this date.");
  }
  return String(nextSeq).padStart(3, "0");
}
