import nodemailer from "nodemailer";
import { createHmac } from "crypto";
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

export async function getSmtpConfig(): Promise<SmtpConfig | null> {
  try {
    const [row] = await db.select().from(siteSettingsTable);
    if (row?.smtpHost?.trim() && row?.smtpUser?.trim() && row?.smtpPass?.trim()) {
      return {
        host: row.smtpHost.trim(),
        port: row.smtpPort ?? 587,
        user: row.smtpUser.trim(),
        pass: row.smtpPass.replace(/\s+/g, ""),
        secure: row.smtpSecure ?? false,
        fromName: row.smtpFromName || "Susruta Hospital",
        fromEmail: row.smtpFromEmail || row.smtpUser.trim(),
        subscriberFrom: row.smtpSubscriberFrom || row.smtpFromEmail || row.smtpUser.trim(),
      };
    }
  } catch {}

  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS ? process.env.SMTP_PASS.replace(/\s+/g, "") : "";
  if (host && user && pass) {
    const port = parseInt(process.env.SMTP_PORT || "587");
    const secure = process.env.SMTP_SECURE === "true" || port === 465;
    const fromName = process.env.SMTP_FROM_NAME || "Susruta Hospital";
    const fromEmail = process.env.SMTP_FROM_EMAIL || user;
    return {
      host,
      port,
      user,
      pass,
      secure,
      fromName,
      fromEmail,
      subscriberFrom: fromEmail,
    };
  }

  return null;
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
