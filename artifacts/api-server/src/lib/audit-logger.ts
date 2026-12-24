import type { Request, Response, NextFunction } from "express";
import { db, pool, auditLogsTable, type AuditLog } from "@workspace/db";

const SENSITIVE_KEY_PATTERNS = [
  "password",
  "token",
  "otp",
  "secret",
  "url",
  "clinical",
  "medical",
  "diagnosis",
  "symptom",
  "prescription",
  "medicine",
  "notes",
  "authorization",
  "cookie",
];

let auditSchemaReady: Promise<void> | null = null;

export function ensureAuditLogsSchema(): Promise<void> {
  if (!auditSchemaReady) {
    auditSchemaReady = pool
      .query(`
        CREATE TABLE IF NOT EXISTS audit_logs (
          id SERIAL PRIMARY KEY,
          action VARCHAR(100) NOT NULL,
          admin_id INTEGER,
          target_type VARCHAR(50) NOT NULL DEFAULT 'patient',
          target_id INTEGER,
          status VARCHAR(50) NOT NULL DEFAULT 'success',
          details JSONB DEFAULT '{}'::jsonb,
          ip_address VARCHAR(45),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS module VARCHAR(80) NOT NULL DEFAULT 'general';
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS portal VARCHAR(60) NOT NULL DEFAULT 'System';
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_id INTEGER;
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_name VARCHAR(255);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_role VARCHAR(60);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS entity_label VARCHAR(255);
        ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS changes JSONB DEFAULT '{}'::jsonb;
        CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_portal ON audit_logs (portal);
      `)
      .then(() => undefined)
      .catch((err) => {
        auditSchemaReady = null;
        throw err;
      });
  }
  return auditSchemaReady;
}

/**
 * Masks an email address for safe display in UI toasts and audit logs.
 * Example: 'chandra2001ks@gmail.com' -> 'ch****@gmail.com'
 */
export function maskEmail(email: string | null | undefined): string {
  if (!email || typeof email !== "string") return "";
  const trimmed = email.trim();
  const parts = trimmed.split("@");
  if (parts.length !== 2) return trimmed;
  const [local, domain] = parts;
  if (local.length <= 2) {
    return `${local.charAt(0)}*@${domain}`;
  }
  const visible = local.slice(0, 2);
  const stars = "*".repeat(Math.min(4, Math.max(2, local.length - 2)));
  return `${visible}${stars}@${domain}`;
}

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEY_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function sanitizeAuditData(input: any, depth = 0): any {
  if (input === null || input === undefined) return input;
  if (depth > 4) return "[truncated]";
  if (Array.isArray(input)) {
    return input.slice(0, 25).map((item) => sanitizeAuditData(item, depth + 1));
  }
  if (typeof input === "object") {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(input)) {
      if (isSensitiveKey(key)) continue;
      out[key] = sanitizeAuditData(value, depth + 1);
    }
    return out;
  }
  if (typeof input === "string" && input.length > 500) {
    return `${input.slice(0, 500)}...`;
  }
  return input;
}

export function computeFieldChanges(
  oldRecord: Record<string, any> | null | undefined,
  newRecord: Record<string, any> | null | undefined,
  fields?: string[]
): Record<string, { old: any; new: any }> {
  const changes: Record<string, { old: any; new: any }> = {};
  const keys = fields ?? Array.from(new Set([...Object.keys(oldRecord || {}), ...Object.keys(newRecord || {})]));

  for (const key of keys) {
    if (isSensitiveKey(key)) continue;
    const oldVal = oldRecord?.[key] ?? null;
    const newVal = newRecord?.[key] ?? null;
    if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
      changes[key] = {
        old: sanitizeAuditData(oldVal),
        new: sanitizeAuditData(newVal),
      };
    }
  }
  return changes;
}

export type PortalName =
  | "Landing Page"
  | "Patient Portal"
  | "Admin Portal"
  | "In-House Admin Portal"
  | "Doctor Portal"
  | "Queue Display Portal"
  | "System";

export function resolvePortalFromReq(req: Request): PortalName {
  const headerPortal = String(req.headers["x-portal"] || "").toLowerCase();
  if (headerPortal.includes("queue")) return "Queue Display Portal";
  if (headerPortal.includes("inhouse")) return "In-House Admin Portal";
  if (headerPortal.includes("admin")) return "Admin Portal";
  if (headerPortal.includes("doctor")) return "Doctor Portal";
  if (headerPortal.includes("patient")) return "Patient Portal";
  if (headerPortal.includes("landing")) return "Landing Page";

  const path = req.originalUrl || req.path || "";
  if (path.startsWith("/api/inhouse-admin")) return "In-House Admin Portal";
  if (path.startsWith("/api/admin") || path.startsWith("/api/gallery")) return "Admin Portal";
  if (path.startsWith("/api/doctor")) return "Doctor Portal";
  if (path.startsWith("/api/patient")) return "Patient Portal";
  if (path.startsWith("/api/queue")) return "Queue Display Portal";

  const referer = String(req.headers.referer || "").toLowerCase();
  if (referer.includes("/queue-display")) return "Queue Display Portal";
  if (referer.includes("/inhouseadmin")) return "In-House Admin Portal";
  if (referer.includes("/admin")) return "Admin Portal";
  if (referer.includes("/doctor")) return "Doctor Portal";
  if (referer.includes("/portal")) return "Patient Portal";

  return "Landing Page";
}

export interface AuditLogEntry {
  action: string;
  module?: string;
  portal?: PortalName | string;
  actorId?: number | null;
  actorName?: string | null;
  actorRole?: string | null;
  adminId?: number | null;
  targetType?: string;
  targetId?: number | null;
  entityLabel?: string | null;
  status?: "initiated" | "success" | "failure" | string;
  changes?: Record<string, { old: any; new: any }>;
  details?: Record<string, any>;
  ipAddress?: string | null;
}

const recentDedupeMap = new Map<string, number>();

function isDuplicateAudit(entry: AuditLogEntry): boolean {
  const now = Date.now();
  const key = [
    entry.portal || "System",
    entry.action,
    entry.actorId ?? entry.adminId ?? "anon",
    entry.targetType || "general",
    entry.targetId ?? "",
    entry.status || "success",
  ].join("|");

  const prev = recentDedupeMap.get(key);
  if (prev && now - prev < 1500) {
    return true;
  }
  recentDedupeMap.set(key, now);
  if (recentDedupeMap.size > 500) {
    for (const [k, ts] of recentDedupeMap.entries()) {
      if (now - ts > 5000) recentDedupeMap.delete(k);
    }
  }
  return false;
}

/**
 * Centralized audit logger service for Susruta Hospital.
 * Supports optional transaction `tx` so business mutations and audit rows commit atomically.
 */
export async function logAuditEvent(
  entry: AuditLogEntry,
  tx?: Pick<typeof db, "insert">
): Promise<AuditLog | null> {
  if (isDuplicateAudit(entry)) {
    return null;
  }

  await ensureAuditLogsSchema();

  const sanitizedDetails = sanitizeAuditData(entry.details || {});
  const sanitizedChanges: Record<string, { old: any; new: any }> = {};
  if (entry.changes && typeof entry.changes === "object") {
    for (const [field, diff] of Object.entries(entry.changes)) {
      if (isSensitiveKey(field)) continue;
      sanitizedChanges[field] = {
        old: sanitizeAuditData(diff?.old ?? null),
        new: sanitizeAuditData(diff?.new ?? null),
      };
    }
  }

  const executor = tx ?? db;
  try {
    const [inserted] = await executor
      .insert(auditLogsTable)
      .values({
        action: entry.action,
        module: entry.module ?? entry.targetType ?? "general",
        portal: entry.portal ?? (entry.adminId ? "Admin Portal" : "System"),
        actorId: entry.actorId ?? entry.adminId ?? null,
        actorName: entry.actorName ?? null,
        actorRole: entry.actorRole ?? (entry.adminId ? "admin" : null),
        adminId: entry.adminId ?? null,
        targetType: entry.targetType ?? "patient",
        targetId: entry.targetId ?? null,
        entityLabel: entry.entityLabel ?? null,
        status: entry.status ?? "success",
        changes: sanitizedChanges,
        details: sanitizedDetails,
        ipAddress: entry.ipAddress ?? null,
      })
      .returning();

    return inserted;
  } catch (err: any) {
    console.error("[AuditLog] Critical failure writing audit log entry:", {
      action: entry.action,
      targetId: entry.targetId,
      error: err?.message || err,
    });
    throw new Error(`Audit logging failed: ${err?.message || "Database write error"}`);
  }
}

export function extractActorFromReq(req: any): {
  actorId: number | null;
  actorName: string | null;
  actorRole: string | null;
  adminId: number | null;
} {
  if (req.admin) {
    return {
      actorId: req.admin.id ?? null,
      actorName: req.admin.name || req.admin.email || "Admin",
      actorRole: "admin",
      adminId: req.admin.id ?? null,
    };
  }
  if (req.inhouseAdmin) {
    return {
      actorId: req.inhouseAdmin.id ?? null,
      actorName: req.inhouseAdmin.name || req.inhouseAdmin.email || "In-House Admin",
      actorRole: "inhouse_admin",
      adminId: null,
    };
  }
  if (req.doctor) {
    return {
      actorId: req.doctor.id ?? null,
      actorName: req.doctor.name || req.doctor.email || "Doctor",
      actorRole: "doctor",
      adminId: null,
    };
  }
  if (req.patient) {
    return {
      actorId: req.patient.id ?? null,
      actorName: req.patient.name || req.patient.patientCode || maskEmail(req.patient.email) || "Patient",
      actorRole: "patient",
      adminId: null,
    };
  }
  if (req.pharmacy) {
    return {
      actorId: req.pharmacy.id ?? null,
      actorName: req.pharmacy.name || "Pharmacy",
      actorRole: "pharmacy",
      adminId: null,
    };
  }
  return {
    actorId: null,
    actorName: req.body?.name || maskEmail(req.body?.email) || "Public / System",
    actorRole: "guest",
    adminId: null,
  };
}

const IGNORED_AUDIT_PATHS = [
  "/api/health",
  "/api/visitors/track",
  "/api/storage/uploads/request-url",
  "/api/storage/local-upload",
  "/api/admin/audit-logs",
];

/**
 * Automatic fallback audit middleware for mutating API requests across all portals.
 * Skips GET/HEAD/OPTIONS polling, health checks, and routes that already called `logAuditEvent`
 * (indicated by `res.locals.auditLogged = true`).
 */
export function auditHttpMiddleware(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  const fullPath = req.originalUrl || req.path || "";
  if (IGNORED_AUDIT_PATHS.some((p) => fullPath.startsWith(p))) {
    return next();
  }

  res.on("finish", () => {
    if (res.locals.auditLogged) return;

    const cleanPath = fullPath.split("?")[0].replace(/^\/api\//, "");
    const segments = cleanPath.split("/").filter(Boolean);
    const moduleName = segments[0] || "general";
    const subAction = segments.slice(1).filter((s) => !/^\d+$/.test(s)).join("_").toUpperCase();
    const verb =
      method === "POST" ? "CREATED" : method === "DELETE" ? "DELETED" : "UPDATED";
    const action = subAction
      ? `${moduleName.toUpperCase()}_${subAction}_${verb}`
      : `${moduleName.toUpperCase()}_${verb}`;

    const numericId = segments.find((s) => /^\d+$/.test(s));
    const targetId = numericId ? Number(numericId) : null;
    const actor = extractActorFromReq(req);
    const portal = resolvePortalFromReq(req);
    const status = res.statusCode >= 400 ? "failure" : "success";

    logAuditEvent({
      action,
      module: moduleName,
      portal,
      actorId: actor.actorId,
      actorName: actor.actorName,
      actorRole: actor.actorRole,
      adminId: actor.adminId,
      targetType: moduleName,
      targetId,
      entityLabel: targetId ? `${moduleName} #${targetId}` : req.body?.name || req.body?.title || null,
      status,
      details: {
        method,
        endpoint: cleanPath,
        statusCode: res.statusCode,
      },
      ipAddress: req.ip || null,
    }).catch(() => {});
  });

  next();
}
