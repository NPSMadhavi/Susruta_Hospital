import type { Request, Response, NextFunction } from "express";

const DEFAULT_DEV_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:5000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5000",
];

export function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  if (process.env.NODE_ENV !== "production") {
    for (const o of DEFAULT_DEV_ORIGINS) origins.add(o);
  }
  if (process.env.FRONTEND_URL) {
    try {
      origins.add(new URL(process.env.FRONTEND_URL).origin);
    } catch {}
  }
  if (process.env.ALLOWED_ORIGINS) {
    for (const raw of process.env.ALLOWED_ORIGINS.split(",")) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      try {
        origins.add(new URL(trimmed).origin);
      } catch {}
    }
  }
  return origins;
}

export function isOriginAllowed(origin: string | undefined, hostHeader?: string): boolean {
  if (!origin) return true;
  const allowed = getAllowedOrigins();
  if (allowed.has(origin)) return true;
  if (hostHeader) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === hostHeader) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-XSS-Protection", "0");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

export function httpsEnforcementMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (
    process.env.NODE_ENV === "production" &&
    req.headers["x-forwarded-proto"] === "http" &&
    req.path !== "/api/healthz"
  ) {
    const host = req.headers.host;
    if (host) {
      res.redirect(301, `https://${host}${req.originalUrl}`);
      return;
    }
  }
  next();
}

const SESSION_COOKIE_NAMES = [
  "admin_session",
  "doctor_session",
  "inhouse_admin_session",
  "patient_session",
  "pharmacy_session",
];

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  if (req.path === "/livekit/webhook") {
    next();
    return;
  }

  const hasSessionCookie = SESSION_COOKIE_NAMES.some((name) => Boolean(req.cookies?.[name]));
  if (!hasSessionCookie) {
    next();
    return;
  }

  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const host = req.headers.host;

  if (origin && !isOriginAllowed(origin, host)) {
    res.status(403).json({ error: "csrf_forbidden", message: "Cross-origin state-changing request rejected." });
    return;
  }

  if (!origin && referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (!isOriginAllowed(refOrigin, host)) {
        res.status(403).json({ error: "csrf_forbidden", message: "Cross-origin referer rejected." });
        return;
      }
    } catch {
      res.status(403).json({ error: "csrf_forbidden", message: "Invalid referer header." });
      return;
    }
  }

  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const generalBuckets = new Map<string, RateBucket>();
const authBuckets = new Map<string, RateBucket>();

function checkBucket(map: Map<string, RateBucket>, key: string, max: number, windowMs: number): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  if (map.size > 5000) {
    for (const [k, v] of map) {
      if (v.resetAt <= now) map.delete(k);
    }
  }
  const existing = map.get(key);
  if (!existing || existing.resetAt <= now) {
    map.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfter: 0 };
  }
  existing.count += 1;
  if (existing.count > max) {
    return { allowed: false, retryAfter: Math.ceil((existing.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfter: 0 };
}

export function apiRateLimiter(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const path = req.path || "";

  const isAuthEndpoint =
    path.endsWith("/login") ||
    path.startsWith("/patient/auth/") ||
    path.includes("/request-email-otp") ||
    path.includes("/request-phone-otp");

  if (isAuthEndpoint) {
    const authRes = checkBucket(authBuckets, `${ip}:auth`, 25, 15 * 60 * 1000);
    if (!authRes.allowed) {
      res.setHeader("Retry-After", String(authRes.retryAfter));
      res.status(429).json({ error: "rate_limited", message: "Too many authentication attempts. Please try again later." });
      return;
    }
  }

  const genRes = checkBucket(generalBuckets, ip, 300, 60 * 1000);
  if (!genRes.allowed) {
    res.setHeader("Retry-After", String(genRes.retryAfter));
    res.status(429).json({ error: "rate_limited", message: "Too many requests. Please slow down." });
    return;
  }

  next();
}

const BROWSER_NAVIGABLE_API_PATHS = new Set([
  "/patient/auth/verify",
  "/subscribers/unsubscribe",
]);

/**
 * Blocks direct browser address-bar / document navigation to API endpoints
 * using Fetch Metadata headers (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`),
 * while allowing normal fetch/XHR/EventSource and embedded media requests.
 */
export function blockDirectApiNavigationMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const cleanPath = (req.path || "").replace(/\/+$/, "") || "/";
  if (BROWSER_NAVIGABLE_API_PATHS.has(cleanPath)) {
    next();
    return;
  }

  const fetchMode = String(req.headers["sec-fetch-mode"] || "").toLowerCase().trim();
  const fetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase().trim();

  if (fetchMode === "navigate" || fetchDest === "document") {
    res
      .status(403)
      .type("text/plain")
      .send("Direct browser access to API endpoints is not allowed.");
    return;
  }

  next();
}
