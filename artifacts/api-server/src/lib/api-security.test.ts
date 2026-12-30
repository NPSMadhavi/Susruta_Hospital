import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createGuestInviteToken, verifyGuestInviteToken } from "./guest-invite.ts";
import { isOriginAllowed, csrfProtectionMiddleware, apiRateLimiter, blockDirectApiNavigationMiddleware } from "./security.ts";

const ROUTES_DIR = path.resolve(import.meta.dirname, "../routes");
const INDEX_FILE = path.join(ROUTES_DIR, "index.ts");

const ROLE_MIDDLEWARES = new Set([
  "requireAdmin",
  "requireDoctor",
  "requirePatient",
  "requireInHouseAdmin",
  "requirePharmacy",
  "requireAdminOrDoctor",
  "requireAdminOrDoctorOrPharmacy",
]);

// Explicitly documented public, auth-session, signed-token, or inline-auth endpoints
const EXPLICIT_NON_MIDDLEWARE_POLICY = new Set([
  "GET /api/healthz",
  "GET /api/livekit/patient-token/:apptId",
  "GET /api/livekit/doctor-token/:apptId",
  "GET /api/livekit/guest-token/:apptId",
  "GET /api/livekit/direct-patient-token/:callId",
  "GET /api/livekit/direct-doctor-token/:callId",
  "POST /api/livekit/webhook",
  "GET /api/appointments/offline/slots-status",
  "GET /api/appointments/offline/month-status",
  "POST /api/appointments",
  "GET /api/appointments/upload-documents",
  "GET /api/appointments/upload-documents/:token",
  "GET /api/appointments/patient/offline-upload/:token",
  "GET /api/appointments/portal/offline-upload/:token",
  "GET /api/appointments/portal/document-upload",
  "GET /api/appointments/portal/document-upload/:token",
  "POST /api/appointments/upload-documents/documents",
  "POST /api/appointments/upload-documents/:token/documents",
  "POST /api/appointments/patient/offline-upload/:token/documents",
  "POST /api/appointments/portal/offline-upload/:token/documents",
  "POST /api/appointments/portal/document-upload/documents",
  "POST /api/appointments/portal/document-upload/:token/documents",
  "GET /api/appointments/queue-display",
  "GET /api/appointments/queue-display/stream",
  "GET /api/availability",
  "GET /api/availability/weekly-schedule", // Public working-hours dropdown; no patient data.
  "GET /api/availability/slots",
  "GET /api/availability/custom-timings",
  "GET /api/availability/months",
  "GET /api/availability/offline-config",
  "GET /api/availability/online-config",
  "GET /api/testimonials",
  "GET /api/gallery",
  "POST /api/admin/login",
  // Pre-session mobile authentication: reCAPTCHA, OTP validation and API rate limiting.
  "POST /api/patient/auth/mobile/send-otp",
  "POST /api/patient/auth/mobile/verify-otp",
  "POST /api/admin/logout",
  "GET /api/admin/me",
  "GET /api/admin/settings",
  "POST /api/donations/login",
  "POST /api/donations/logout",
  "GET /api/donations/me",
  "GET /api/donations/settings",
  "POST /api/account-deletion-requests/login",
  "POST /api/account-deletion-requests/logout",
  "GET /api/account-deletion-requests/me",
  "GET /api/account-deletion-requests/settings",
  "POST /api/patient/auth/register",
  "POST /api/patient/auth/login",
  "POST /api/patient/auth/reactivate",
  "GET /api/patient/auth/google/status",
  "GET /api/patient/auth/verify",
  "POST /api/patient/logout",
  "POST /api/patient/auth/forgot-password",
  "POST /api/patient/auth/reset-password",
  "GET /api/patient/me",
  "GET /api/subscribers/unsubscribe",
  "POST /api/subscribers/unsubscribe",
  "POST /api/subscribers",
  "POST /api/subscribers/subscribe",
  "POST /api/doctor/login",
  "POST /api/doctor/logout",
  "GET /api/doctor/me",
  "POST /api/inhouse-admin/login",
  "POST /api/inhouse-admin/logout",
  "GET /api/inhouse-admin/me",
  "GET /api/online-slots/slots-status",
  "GET /api/online-slots/token-dates",
  "GET /api/online-slots/available",
  "POST /api/online-appointments/:id/add-document",
  "POST /api/pharmacy/login",
  "POST /api/pharmacy/logout",
  "GET /api/pharmacy/me",
  "POST /api/visitors/track",
  "POST /api/visitors/heartbeat",
  "POST /api/visitors/leave",
  "GET /api/visitors/public-stats",
  "GET /api/guest/invite/:apptId",
  "GET /api/guest/sse/:apptId",
  "GET /api/guest/status/:apptId",
  "POST /api/guest/permissions/:apptId",
  "POST /api/storage/uploads/request-url",
  "PUT /api/storage/local-upload/:id",
  "USE /api/storage/objects",
  "USE /api/storage/public-objects",
]);

function discoverAllRoutes() {
  const indexContent = fs.readFileSync(INDEX_FILE, "utf8");
  const importMap = new Map<string, string>();
  for (const m of indexContent.matchAll(/import\s+(\w+)\s+from\s+"\.\/([^"]+)"/g)) {
    importMap.set(m[1], `${m[2]}.ts`);
  }
  const mounts: { prefix: string; file: string }[] = [];
  for (const m of indexContent.matchAll(/router\.use\(\s*(?:"([^"]+)"\s*,\s*)?(\w+)\s*\)/g)) {
    const file = importMap.get(m[2]);
    if (file) mounts.push({ prefix: `/api${m[1] || ""}`, file });
  }

  const routes: { method: string; path: string; middlewares: string[]; file: string }[] = [];
  for (const { prefix, file } of mounts) {
    const src = fs.readFileSync(path.join(ROUTES_DIR, file), "utf8");
    const regex = /router\.(get|post|put|patch|delete|use)\(\s*(\[[^\]]+\]|"[^"]+"|'[^']+')\s*,([\s\S]{0,250}?)(?:async\s*)?\(/g;
    for (const match of src.matchAll(regex)) {
      const method = match[1].toUpperCase();
      const mwStr = match[3] || "";
      const middlewares = mwStr
        .split(",")
        .map((s) => s.trim().replace(/\(.*/, "").trim())
        .filter((s) => ROLE_MIDDLEWARES.has(s));
      const pathMatches = [...match[2].matchAll(/["']([^"']+)["']/g)].map((p) => p[1]);
      for (const p of pathMatches) {
        const fullPath = p === "/" ? prefix : `${prefix}${p.startsWith("/") ? p : `/${p}`}`;
        routes.push({ method, path: fullPath, middlewares, file });
      }
    }
  }
  return routes;
}

test("All registered API routes have an explicit security policy", () => {
  const routes = discoverAllRoutes();
  assert.ok(routes.length >= 330, `Expected >= 330 routes, found ${routes.length}`);
  const undocumented: string[] = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (r.middlewares.length === 0 && !EXPLICIT_NON_MIDDLEWARE_POLICY.has(key)) {
      undocumented.push(`${key} (${r.file})`);
    }
  }
  assert.deepEqual(undocumented, [], `Undocumented unprotected routes: ${undocumented.join(", ")}`);
});

test("Guest invitation tokens enforce appointment binding, expiry, and signature integrity", () => {
  const token = createGuestInviteToken(101, 60_000);
  assert.equal(verifyGuestInviteToken(token, 101), true);
  assert.equal(verifyGuestInviteToken(token, 202), false);
  assert.equal(verifyGuestInviteToken(createGuestInviteToken(101, -1_000), 101), false);
  const tampered = token.slice(0, -1) + (token.slice(-1) === "A" ? "B" : "A");
  assert.equal(verifyGuestInviteToken(tampered, 101), false);
  assert.equal(verifyGuestInviteToken(null, 101), false);
});

test("CORS and CSRF protections reject untrusted cross-origin requests", () => {
  assert.equal(isOriginAllowed("https://evil.example.com", "demo.susrutahospital.com"), false);
  assert.equal(isOriginAllowed("https://demo.susrutahospital.com", "demo.susrutahospital.com"), true);

  let statusCode = 200;
  let nextCalled = false;
  const fakeReq: any = {
    method: "POST",
    path: "/appointments/1/cancel",
    cookies: { admin_session: "abc" },
    headers: { origin: "https://evil.example.com", host: "demo.susrutahospital.com" },
  };
  const fakeRes: any = {
    status(code: number) { statusCode = code; return this; },
    json() { return this; },
  };
  csrfProtectionMiddleware(fakeReq, fakeRes, () => { nextCalled = true; });
  assert.equal(statusCode, 403);
  assert.equal(nextCalled, false);
});

test("Rate limiter blocks excessive auth attempts with 429", () => {
  let blockedStatus = 0;
  for (let i = 0; i < 27; i++) {
    const req: any = { ip: "203.0.113.99", path: "/admin/login", socket: {} };
    const res: any = {
      setHeader() {},
      status(code: number) { blockedStatus = code; return this; },
      json() { return this; },
    };
    apiRateLimiter(req, res, () => {});
  }
  assert.equal(blockedStatus, 429);
});

test("appointments.ts orders queue-display before /:id and strips uploadToken from serializeAppt", () => {
  const src = fs.readFileSync(path.join(ROUTES_DIR, "appointments.ts"), "utf8");
  const qIdx = src.indexOf('router.get("/queue-display"');
  const idIdx = src.indexOf('router.get("/:id", requireAdmin');
  assert.ok(qIdx > 0 && idIdx > 0 && qIdx < idIdx, "queue-display must be registered before /:id");

  const fnStart = src.indexOf("export function serializeAppt(");
  const fnEnd = src.indexOf("export async function getFullAppointment(");
  const fnBody = src.slice(fnStart, fnEnd);
  assert.equal(fnBody.includes("uploadToken:"), false, "serializeAppt must not expose uploadToken");
  assert.equal(fnBody.includes("uploadUrl:"), false, "serializeAppt must not expose uploadUrl");
});

test("blockDirectApiNavigationMiddleware blocks browser document navigation even when authenticated", () => {
  for (const pathItem of ["/medicines", "/patients", "/appointments", "/admin/patients", "/online-appointments"]) {
    let statusCode = 200;
    let bodyText = "";
    let nextCalled = false;
    const req: any = {
      method: "GET",
      path: pathItem,
      cookies: { admin_session: "valid-token", patient_session: "valid-token" },
      headers: {
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      type() { return this; },
      send(body: string) { bodyText = body; return this; },
    };
    blockDirectApiNavigationMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(statusCode, 403, `Expected 403 for direct navigation to ${pathItem}`);
    assert.equal(nextCalled, false);
    assert.match(bodyText, /not allowed/i);
  }
});

test("blockDirectApiNavigationMiddleware allows fetch/XHR, SSE, media, and email verification links", () => {
  const allowedCases = [
    { path: "/medicines", headers: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
    { path: "/appointments", headers: { "sec-fetch-mode": "same-origin", "sec-fetch-dest": "empty" } },
    { path: "/patient/sse", headers: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
    { path: "/storage/objects/qr.png", headers: { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" } },
    { path: "/patient/auth/verify", headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } },
    { path: "/subscribers/unsubscribe", headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } },
  ];

  for (const c of allowedCases) {
    let statusCode = 200;
    let nextCalled = false;
    const req: any = { method: "GET", path: c.path, headers: c.headers };
    const res: any = {
      status(code: number) { statusCode = code; return this; },
      type() { return this; },
      send() { return this; },
    };
    blockDirectApiNavigationMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(statusCode, 200, `Expected 200/next for ${c.path}`);
    assert.equal(nextCalled, true, `Expected next() for ${c.path}`);
  }
});
