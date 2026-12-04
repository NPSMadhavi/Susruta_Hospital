import { Request, Response, NextFunction } from "express";
import { randomBytes } from "crypto";
import { db, inhouseAdminSessionsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

export const INHOUSE_ADMIN_COOKIE = "inhouse_admin_session";
export const INHOUSE_ADMIN_SESSION_DAYS = 7;

interface LoginRateBucket {
  count: number;
  resetAt: number;
}

const loginAttemptsByIp = new Map<string, LoginRateBucket>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 10;

export function getInHouseClientIp(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket.remoteAddress || "127.0.0.1";
}

export function checkInHouseLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (loginAttemptsByIp.size > 1000) {
    for (const [k, v] of loginAttemptsByIp) {
      if (now > v.resetAt) loginAttemptsByIp.delete(k);
    }
  }
  const bucket = loginAttemptsByIp.get(ip);
  if (!bucket || now > bucket.resetAt) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (bucket.count >= MAX_LOGIN_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordInHouseLoginAttempt(ip: string): void {
  const now = Date.now();
  const bucket = loginAttemptsByIp.get(ip);
  if (!bucket || now > bucket.resetAt) {
    loginAttemptsByIp.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    bucket.count += 1;
  }
}

export function clearInHouseLoginAttempts(ip: string): void {
  loginAttemptsByIp.delete(ip);
}

export async function createInHouseAdminSession(): Promise<string> {
  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + INHOUSE_ADMIN_SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db.insert(inhouseAdminSessionsTable).values({ sessionToken: token, expiresAt });
  return token;
}

export async function verifyInHouseAdminSession(token: string): Promise<boolean> {
  if (!token) return false;
  const [session] = await db
    .select()
    .from(inhouseAdminSessionsTable)
    .where(eq(inhouseAdminSessionsTable.sessionToken, token));
  if (!session) return false;
  return session.expiresAt > new Date();
}

export async function deleteInHouseAdminSession(token: string): Promise<void> {
  if (!token) return;
  await db
    .delete(inhouseAdminSessionsTable)
    .where(eq(inhouseAdminSessionsTable.sessionToken, token));
}

export async function deleteAllInHouseAdminSessions(): Promise<void> {
  await db.delete(inhouseAdminSessionsTable);
}

export async function requireInHouseAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = (req as any).cookies?.[INHOUSE_ADMIN_COOKIE];
  if (!token) {
    res.status(401).json({ error: "unauthorized", message: "In-House Admin authentication required." });
    return;
  }
  const valid = await verifyInHouseAdminSession(token);
  if (!valid) {
    res.clearCookie(INHOUSE_ADMIN_COOKIE);
    res.status(401).json({ error: "unauthorized", message: "Session expired or invalid." });
    return;
  }
  next();
}
