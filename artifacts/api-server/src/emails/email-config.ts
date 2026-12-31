import nodemailer from "nodemailer";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto";
import { asc } from "drizzle-orm";
import { db, siteSettingsTable } from "@workspace/db";
import { getEmblemBuffer, getLogoBuffer } from "../lib/assets/embedded-images";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  secure: boolean;
  fromName: string;
  fromEmail: string;
  subscriberFrom: string;
}

export function getBaseUrl(): string {
  if (process.env.APP_URL && process.env.APP_URL.trim() && process.env.APP_URL !== "null") {
    return process.env.APP_URL.trim().replace(/\/+$/, "");
  }
  if (process.env.REPLIT_DEPLOYMENT === "1") {
    return "https://demo.susrutahospital.com";
  }
  const domain = process.env.REPLIT_DEV_DOMAIN;
  if (domain && domain !== "null") return `https://${domain}`;
  return "https://demo.susrutahospital.com";
}

export function getLogoUrl(): string {
  let base = getBaseUrl();
  if (base.includes("localhost") || base.includes("127.0.0.1")) {
    base = "https://demo.susrutahospital.com";
  }
  return `${base}/logo.png`;
}

export function getEmblemUrl(): string {
  let base = getBaseUrl();
  if (base.includes("localhost") || base.includes("127.0.0.1")) {
    base = "https://demo.susrutahospital.com";
  }
  return `${base}/emblem.png`;
}

export function logoAttachments(): import("nodemailer/lib/mailer").Attachment[] {
  try {
    return [
      {
        filename: "susruta-logo.png",
        content: getLogoBuffer(),
        cid: "susruta-logo",
        contentType: "image/png",
        contentDisposition: "inline",
      },
    ];
  } catch (err) {
    console.error("[email] Failed to assemble logo attachments:", err);
    return [];
  }
}

export function broadcastAttachments(): import("nodemailer/lib/mailer").Attachment[] {
  try {
    return [
      {
        filename: "susruta-emblem.png",
        content: getEmblemBuffer(),
        cid: "susruta-emblem",
        contentType: "image/png",
        contentDisposition: "inline",
      },
    ];
  } catch (err) {
    console.error("[email] Failed to assemble broadcast attachment:", err);
    return [];
  }
}

const SMTP_ENC_PREFIX = "enc:v1:";

function getSmtpEncryptionKey(): Buffer {
  const secret =
    process.env.SMTP_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.UNSUBSCRIBE_SECRET ||
    "susruta-smtp-key-fallback";
  return createHash("sha256").update(secret).digest();
}

export function encryptSmtpPassword(plain: string): string {
  const trimmed = plain.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith(SMTP_ENC_PREFIX)) return trimmed;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getSmtpEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${SMTP_ENC_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptSmtpPassword(stored: string): string {
  if (!stored) return "";
  if (!stored.startsWith(SMTP_ENC_PREFIX)) {
    return stored;
  }
  const payload = stored.slice(SMTP_ENC_PREFIX.length);
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new Error("Stored SMTP password is corrupted. Please re-enter and save your SMTP password.");
  }
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      getSmtpEncryptionKey(),
      Buffer.from(ivB64, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new Error("Failed to decrypt stored SMTP password. Please re-enter and save your SMTP password.");
  }
}

export interface DbSmtpSettingsRow {
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpUser?: string | null;
  smtpPass?: string | null;
  smtpSecure?: boolean | null;
  smtpFromName?: string | null;
  smtpFromEmail?: string | null;
  smtpSubscriberFrom?: string | null;
}

/**
 * Resolves SMTP configuration with strict priority:
 * 1. Admin Settings in database when all required credentials (host, user, pass) are configured.
 * 2. Environment variables (.env) fallback when database SMTP is missing, empty, or not configured.
 */
export function resolveSmtpConfig(
  row: DbSmtpSettingsRow | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): SmtpConfig | null {
  const dbHost = row?.smtpHost?.trim() || "";
  const dbUser = row?.smtpUser?.trim() || "";
  const rawDbPass = row?.smtpPass ? decryptSmtpPassword(row.smtpPass) : "";
  const dbPass = rawDbPass.replace(/\s+/g, "");

  if (dbHost && dbUser && dbPass) {
    const fromEmail = row?.smtpFromEmail?.trim() || dbUser;
    return {
      host: dbHost,
      port: row?.smtpPort ?? 587,
      user: dbUser,
      pass: dbPass,
      secure: row?.smtpSecure ?? false,
      fromName: row?.smtpFromName?.trim() || "Susruta Hospital",
      fromEmail,
      subscriberFrom: row?.smtpSubscriberFrom?.trim() || fromEmail,
    };
  }

  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS ? env.SMTP_PASS.replace(/\s+/g, "") : "";
  if (host && user && pass) {
    const port = parseInt(env.SMTP_PORT || "587", 10) || 587;
    const secure = env.SMTP_SECURE === "true" || port === 465;
    const fromName = env.SMTP_FROM_NAME?.trim() || "Susruta Hospital";
    const fromEmail = env.SMTP_FROM_EMAIL?.trim() || user;
    return {
      host,
      port,
      user,
      pass,
      secure,
      fromName,
      fromEmail,
      subscriberFrom: env.SMTP_SUBSCRIBER_FROM?.trim() || fromEmail,
    };
  }

  return null;
}

export async function getSmtpConfig(): Promise<SmtpConfig | null> {
  let row: typeof siteSettingsTable.$inferSelect | undefined;
  try {
    [row] = await db
      .select()
      .from(siteSettingsTable)
      .orderBy(asc(siteSettingsTable.id))
      .limit(1);
  } catch (err: any) {
    console.error("[email] Failed to load SMTP settings from database:", err?.message || err);
    throw new Error(`Failed to load SMTP settings from database: ${err?.message || "database error"}`);
  }

  return resolveSmtpConfig(row, process.env);
}

export function buildTransport(cfg: SmtpConfig) {
  const isSTARTTLS = !cfg.secure && (cfg.port === 587 || cfg.port === 25);
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    requireTLS: isSTARTTLS,
    auth: { user: cfg.user, pass: cfg.pass },
    tls: { rejectUnauthorized: false, minVersion: "TLSv1" as any },
    socketTimeout: 15000,
    connectionTimeout: 15000,
  });
}

export function senderStr(name: string, email: string) {
  return `${name} <${email}>`;
}

// ── Unsubscribe token (HMAC-SHA256, no DB needed) ─────────────
const UNSUB_SECRET = process.env.UNSUBSCRIBE_SECRET || "susruta-unsub-hmac-2024";

export function makeUnsubscribeToken(email: string): string {
  return createHmac("sha256", UNSUB_SECRET)
    .update(email.toLowerCase().trim())
    .digest("hex")
    .slice(0, 32);
}

export function verifyUnsubscribeToken(email: string, token: string): boolean {
  const expected = makeUnsubscribeToken(email);
  if (expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  }
  return diff === 0;
}

export function makeUnsubscribeUrl(email: string): string {
  const token = makeUnsubscribeToken(email);
  return `${getBaseUrl()}/api/subscribers/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;
}
