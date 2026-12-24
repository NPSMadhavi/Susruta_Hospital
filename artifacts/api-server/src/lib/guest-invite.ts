import { createHmac, timingSafeEqual } from "crypto";

const GUEST_INVITE_SECRET =
  process.env.GUEST_INVITE_SECRET ||
  process.env.SESSION_SECRET ||
  process.env.UNSUBSCRIBE_SECRET ||
  "susruta-guest-invite-secret-2026";

const DEFAULT_GUEST_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export function createGuestInviteToken(apptId: number, ttlMs: number = DEFAULT_GUEST_TTL_MS): string {
  const payload = Buffer.from(
    JSON.stringify({ apptId, exp: Date.now() + ttlMs }),
    "utf8"
  ).toString("base64url");
  const sig = createHmac("sha256", GUEST_INVITE_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyGuestInviteToken(token: string | undefined | null, expectedApptId: number): boolean {
  if (!token || typeof token !== "string") return false;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expectedSig = createHmac("sha256", GUEST_INVITE_SECRET).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof parsed?.apptId !== "number" || parsed.apptId !== expectedApptId) return false;
    if (typeof parsed?.exp !== "number" || parsed.exp <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}
