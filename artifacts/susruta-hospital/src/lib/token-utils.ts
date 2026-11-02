/**
 * Token formatting and normalization utilities for Susruta Hospital.
 * Ensures all consultation tokens are strictly numeric-only and 3-digit zero-padded (e.g., "001", "002", "025", "100").
 * Legacy tokens with "T" prefix are stripped and normalized.
 * Patient IDs (e.g. "A001") must NEVER be modified.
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
