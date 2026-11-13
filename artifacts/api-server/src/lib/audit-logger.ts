import { db, auditLogsTable, type AuditLog } from "@workspace/db";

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

export interface AuditLogEntry {
  action:
    | "PASSWORD_RESET_INITIATED"
    | "PASSWORD_RESET_EMAIL_SENT"
    | "PASSWORD_RESET_EMAIL_FAILED"
    | "PATIENT_PASSWORD_RESET_COMPLETED"
    | string;
  adminId?: number | null;
  targetType?: string;
  targetId?: number | null;
  status?: "initiated" | "success" | "failure" | string;
  details?: Record<string, any>;
  ipAddress?: string | null;
}

/**
 * Centralized audit logger service for Susruta Hospital.
 * Enforces security rules:
 * - Never records passwords, OTPs, secret tokens, or reset URLs.
 * - Does not silently swallow persistence failures. Throws if the audit record cannot be written.
 */
export async function logAuditEvent(entry: AuditLogEntry): Promise<AuditLog> {
  // Sanitize details to guarantee no secrets, tokens or credentials are ever persisted
  const sanitizedDetails: Record<string, any> = {};
  if (entry.details && typeof entry.details === "object") {
    for (const [key, value] of Object.entries(entry.details)) {
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.includes("password") ||
        lowerKey.includes("token") ||
        lowerKey.includes("otp") ||
        lowerKey.includes("secret") ||
        lowerKey.includes("url")
      ) {
        continue; // Strictly strip sensitive fields
      }
      sanitizedDetails[key] = value;
    }
  }

  try {
    const [inserted] = await db
      .insert(auditLogsTable)
      .values({
        action: entry.action,
        adminId: entry.adminId ?? null,
        targetType: entry.targetType ?? "patient",
        targetId: entry.targetId ?? null,
        status: entry.status ?? "success",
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
    // Never silently ignore audit logging failures as required by CEO rules
    throw new Error(`Audit logging failed: ${err?.message || "Database write error"}`);
  }
}
