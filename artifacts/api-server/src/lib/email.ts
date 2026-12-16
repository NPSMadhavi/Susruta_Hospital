import nodemailer from "nodemailer";
import { createHmac } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import { db, siteSettingsTable, patientsTable } from "@workspace/db";
import { getEmblemBuffer, getLogoBuffer } from "./assets/embedded-images";

// ── Public Logo URL for emails ──────────────────────────────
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


function broadcastAttachments(): import("nodemailer/lib/mailer").Attachment[] {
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

function logoAttachments(): import("nodemailer/lib/mailer").Attachment[] {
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

// ── Load SMTP config from DB (env vars as fallback) ───────────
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

function buildTransport(cfg: SmtpConfig) {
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

function senderStr(name: string, email: string) {
  return `${name} <${email}>`;
}

// ── Base URL (for email links and logo asset) ────────────────
function getBaseUrl(): string {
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
  // Constant-time comparison to prevent timing attacks
  if (expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  }
  return diff === 0;
}

function makeUnsubscribeUrl(email: string): string {
  const token = makeUnsubscribeToken(email);
  return `${getBaseUrl()}/api/subscribers/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;
}

// ── HTML → plain text (for multipart/alternative) ─────────────
function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/h[1-6]>/gi, "\n\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/blockquote>/gi, "\n")
    .replace(/<hr[^>]*>/gi, "\n" + "─".repeat(40) + "\n")
    .replace(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/gi, "$2 ( $1 )")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ── Inline CSS for HTML email clients ─────────────────────────
function inlineEmailStyles(html: string): string {
  return html
    .replace(/<h1(?=[> ])/g, '<h1 style="color:#1a3d2b;font-size:22px;font-weight:bold;margin:0 0 14px;line-height:1.3;"')
    .replace(/<h2(?=[> ])/g, '<h2 style="color:#1a3d2b;font-size:18px;font-weight:bold;margin:0 0 12px;line-height:1.3;"')
    .replace(/<h3(?=[> ])/g, '<h3 style="color:#2d6a4f;font-size:15px;font-weight:bold;margin:0 0 10px;"')
    .replace(/<p(?=[> ])/g, '<p style="color:#555;font-size:15px;line-height:1.7;margin:0 0 14px;"')
    .replace(/<ul(?=[> ])/g, '<ul style="color:#555;font-size:15px;line-height:1.7;margin:0 0 14px;padding-left:24px;list-style-type:disc;"')
    .replace(/<ol(?=[> ])/g, '<ol style="color:#555;font-size:15px;line-height:1.7;margin:0 0 14px;padding-left:24px;list-style-type:decimal;"')
    .replace(/<li(?=[> ])/g, '<li style="display:list-item;margin-bottom:6px;"')
    .replace(/<blockquote(?=[> ])/g, '<blockquote style="border-left:4px solid #2d6a4f;margin:0 0 16px 0;padding:14px 18px;background:#f0f7f4;border-radius:0 8px 8px 0;font-style:italic;"')
    .replace(/<hr(?=[> /])/g, '<hr style="border:none;border-top:1px solid #e8e8e8;margin:22px 0;"')
    .replace(/<strong(?=[> ])/g, '<strong style="color:#333;"')
    .replace(/<a href=/g, '<a style="color:#2d6a4f;text-decoration:underline;" href=');
}

// ── Shared HTML email wrapper ─────────────────────────────────
const EMAIL_FOOTER_HTML = `
  <tr>
    <td style="padding:16px 36px 28px;border-top:1px solid #f0f0f0;">
      <p style="color:#bbb;font-size:11px;margin:0;text-align:center;line-height:1.7;">
        Susruta Hospital · 119, Ramulavari North Mada Street, Tirupati - 517 507<br>
        Phone: +91 9492068180 · <a href="https://susrutahospital.com" style="color:#bbb;">susrutahospital.com</a>
      </p>
    </td>
  </tr>`;

function emailWrapper(content: string, customHeader?: string) {
  const logoUrl = getLogoUrl();
  const logoHeader = `<tr>
          <td class="header-cell" style="background:#ffffff;padding:24px 20px 18px;text-align:center;border-bottom:4px solid #1a3d2b;">
            <img src="cid:susruta-logo" alt="Susruta Hospital" width="240" height="27"
              style="display:block;margin:0 auto;max-width:240px;height:auto;border:0;" />
            <p class="no-wrap" style="color:#6b7280;margin:8px 0 0;font-size:11px;font-family:Arial,sans-serif;letter-spacing:0.5px;white-space:nowrap !important;">Authentic Ayurvedic Healthcare &middot; Tirupati</p>
          </td>
        </tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
  <title>Susruta Hospital</title>
  <style type="text/css">
    .no-wrap {
      white-space: nowrap !important;
    }
    @media only screen and (max-width: 480px) {
      .email-container-td {
        padding: 20px 8px !important;
      }
      .email-card-table {
        border-radius: 12px !important;
      }
      .header-cell {
        padding: 18px 12px !important;
      }
      .header-title {
        font-size: 16px !important;
      }
      .header-subtitle {
        font-size: 10.5px !important;
      }
      .body-content-td {
        padding: 24px 18px 20px !important;
      }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;padding:32px 12px;">
    <tr><td align="center" class="email-container-td">
      <table role="presentation" width="100%" class="email-card-table" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.07);">
        ${customHeader || logoHeader}
        ${content}
        ${EMAIL_FOOTER_HTML}
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ── Magic link / email verify ─────────────────────────────────
export async function sendMagicLink(opts: {
  to: string;
  name: string;
  verifyUrl: string;
  isNewAccount: boolean;
  isVerificationReminder?: boolean;
}) {
  const { to, name, verifyUrl, isNewAccount, isVerificationReminder = false } = opts;
  const isVerificationEmail = isNewAccount || isVerificationReminder;
  const subject = isVerificationReminder
    ? "Reminder: Verify your Susruta Hospital Patient Account"
    : isNewAccount
      ? "Verify your Susruta Hospital Patient Account"
      : "Your Susruta Hospital Login Link";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        ${isVerificationEmail
          ? isVerificationReminder
            ? "This is a friendly reminder to verify your email so you can access your Susruta Hospital patient portal."
            : "Welcome! Please click the button below to verify your email and activate your patient account."
          : "Click the button below to securely log in to your patient portal. This link is valid for <strong>15 minutes</strong>."}
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${verifyUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          ${isVerificationEmail ? "Verify Email &amp; Continue" : "Log In to Portal"}
        </a>
      </div>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        If you did not request this, you can safely ignore this email.<br>
        This link expires in ${isVerificationEmail ? "24 hours" : "15 minutes"} and can only be used once.
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    isVerificationEmail
      ? isVerificationReminder
        ? "This is a friendly reminder to verify your email so you can access your Susruta Hospital patient portal."
        : "Welcome! Please visit the link below to verify your email and activate your patient account."
      : "Visit the link below to securely log in to your patient portal. This link is valid for 15 minutes.",
    "",
    verifyUrl,
    "",
    "If you did not request this, please ignore this email.",
    `This link expires in ${isVerificationEmail ? "24 hours" : "15 minutes"} and can only be used once.`,
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const cfg = await getSmtpConfig();

  if (!cfg) {
    console.warn("[email] Verification email skipped because SMTP is not configured.");
    return false;
  }

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
  return true;
}

// ── Password reset email ──────────────────────────────────────
export async function sendPasswordResetEmail(opts: {
  to: string;
  name: string;
  resetUrl: string;
  isAdminInitiated?: boolean;
}): Promise<boolean> {
  const { to, name, resetUrl, isAdminInitiated } = opts;

  const subject = isAdminInitiated
    ? "Susruta Hospital – Reset Your Password"
    : "Reset your Susruta Hospital password";

  const bodyHtml = isAdminInitiated
    ? `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${name}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        An administrator from Susruta Hospital has initiated a password reset request for your account.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        Click the button below to securely create a new password.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${resetUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Reset My Password
        </a>
      </div>
      <p style="color:#777;font-size:13px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">
        This link is valid for <strong>1 hour</strong> and can only be used once.
      </p>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        If you did not expect this request, please contact Susruta Hospital.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        Regards,<br><strong>Susruta Hospital Team</strong>
      </p>
    </td></tr>`
    : `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        We received a request to reset your patient portal password. Click the button below to set a new password. This link is valid for <strong>1 hour</strong> and can only be used once.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${resetUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Reset Password
        </a>
      </div>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        If you did not request a password reset, you can safely ignore this email — your password will not change.<br>
        This link expires in 1 hour.
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = isAdminInitiated
    ? [
        `Dear ${name},`,
        "",
        "An administrator from Susruta Hospital has initiated a password reset request for your account.",
        "Click the link below to securely create a new password. This link is valid for 1 hour and can only be used once.",
        "",
        resetUrl,
        "",
        "If you did not expect this request, please contact Susruta Hospital.",
        "",
        "Regards,",
        "Susruta Hospital Team",
        "",
        "─────────────────────────────────────────",
        "Susruta Hospital · Tirupati · +91 9492068180",
      ].join("\n")
    : [
        `Namaste, ${name}`,
        "",
        "We received a request to reset your patient portal password.",
        "Visit the link below to set a new password. Valid for 1 hour.",
        "",
        resetUrl,
        "",
        "If you did not request this, please ignore this email.",
        "",
        "─────────────────────────────────────────",
        "Susruta Hospital · Tirupati · +91 9492068180",
      ].join("\n");

  const cfg = await getSmtpConfig();

  if (!cfg) {
    console.warn("[email] Password reset email skipped because SMTP is not configured.");
    return false;
  }

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
  return true;
}

// ── Profile Email Change OTP ──────────────────────────────────
export async function sendProfileEmailOtp(opts: {
  to: string;
  name: string;
  otp: string;
  newEmail: string;
}) {
  const { to, name, otp, newEmail } = opts;
  const subject = `${otp} is your Susruta Hospital email verification code`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        You recently requested to update your email address on the <strong>Susruta Hospital Patient Portal</strong> to <strong>${newEmail}</strong>. Use the 6-digit verification code below to confirm this change:
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <div style="display:inline-block;background:#f0fdf4;border:2px dashed #16a34a;color:#15803d;padding:16px 36px;border-radius:12px;font-size:32px;font-weight:900;letter-spacing:8px;font-family:monospace;">
          ${otp}
        </div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;text-align:center;">
        This code is valid for <strong>10 minutes</strong>. Do not share this code with anyone.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Security Notice:</strong> If you did not initiate this request, someone may be attempting to access your account. Please ignore this email or contact the hospital immediately.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Your Susruta Hospital verification code is: ${otp}`,
    "",
    `This code was requested to change your email address to: ${newEmail}`,
    "This code will expire in 10 minutes.",
    "",
    "If you did not request this, please ignore this email.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.warn("[email] Email OTP skipped because SMTP is not configured.");
    return;
  }

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Profile Phone Change OTP ──────────────────────────────────
export async function sendProfilePhoneOtp(opts: {
  to: string;
  name: string;
  otp: string;
  newPhone: string;
}) {
  const { to, name, otp, newPhone } = opts;
  const subject = `${otp} is your verification code to update your phone number`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        You requested to update your registered contact phone number to <strong>${newPhone}</strong> on your Susruta Hospital profile. Enter the 6-digit code below to complete this update:
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <div style="display:inline-block;background:#fff7ed;border:2px dashed #ea580c;color:#c2410c;padding:16px 36px;border-radius:12px;font-size:32px;font-weight:900;letter-spacing:8px;font-family:monospace;">
          ${otp}
        </div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;text-align:center;">
        This code is valid for <strong>10 minutes</strong>.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Security Notice:</strong> If you did not make this request, please contact the hospital immediately.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Your Susruta Hospital phone update verification code is: ${otp}`,
    "",
    `This code was requested to change your phone number to: ${newPhone}`,
    "This code will expire in 10 minutes.",
    "",
    "If you did not request this, please ignore this email.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.warn("[email] Phone OTP skipped because SMTP is not configured.");
    return;
  }

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Email Change Security Notification ────────────────────────
export async function sendEmailChangeNotification(opts: {
  to: string;
  name: string;
  newEmail: string;
}) {
  const { to, name, newEmail } = opts;
  const subject = "Security Alert: Your Susruta Hospital account email was changed";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        This is a security alert to confirm that your registered email address for your Susruta Hospital account has been changed to <strong>${newEmail}</strong>.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Future notifications, appointments, and medical records will be sent to the new address.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Didn't make this change?</strong> Please contact Susruta Hospital support immediately at +91 9492068180 or visit our clinic.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Security Alert: Your Susruta Hospital account email has been updated to: ${newEmail}`,
    "",
    "If you did not authorize this change, please contact Susruta Hospital support immediately at +91 9492068180.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const cfg = await getSmtpConfig();
  if (!cfg) return;

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  }).catch(err => console.error("[email] Email change notification error:", err));
}

// ── Subscriber acknowledgement ────────────────────────────────
export async function sendSubscriptionConfirmation(opts: { to: string; name: string }) {
  const { to, name } = opts;
  const subject = "You're on the list — Susruta Hospital";
  const unsubUrl = makeUnsubscribeUrl(to);

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">
        Thank you for subscribing. You are now on our early-access list.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        As soon as our <strong>online appointment booking, patient portal, and digital services</strong> go live, you will be among the very first to know.
      </p>
      <div style="background:#f0f7f4;border-left:4px solid #2d6a4f;border-radius:0 8px 8px 0;padding:16px 20px;margin:0 0 24px;">
        <p style="color:#2d6a4f;font-size:14px;margin:0;font-style:italic;font-family:Arial,sans-serif;">
          "Healing through nature, guided by science — your Ayurvedic journey begins here."
        </p>
      </div>
      <p style="color:#777;font-size:13px;line-height:1.6;margin:0 0 0;font-family:Arial,sans-serif;">
        In the meantime, reach us directly:<br>
        Phone: <strong>+91 9492068180</strong><br>
        Address: 119, Ramulavari North Mada Street, Tirupati
      </p>
      <hr style="border:none;border-top:1px solid #f0f0f0;margin:24px 0 16px;">
      <p style="color:#ccc;font-size:11px;margin:0 0 8px;line-height:1.6;font-family:Arial,sans-serif;">
        You subscribed to updates from Susruta Hospital.
      </p>
      <p style="margin:0;font-family:Arial,sans-serif;">
        <a href="${unsubUrl}" style="color:#aaa;font-size:11px;text-decoration:underline;font-family:Arial,sans-serif;">Unsubscribe</a>
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    "Thank you for subscribing. You are now on our early-access list.",
    "",
    "As soon as our online appointment booking, patient portal, and digital services go live, you will be among the very first to know.",
    "",
    '"Healing through nature, guided by science — your Ayurvedic journey begins here."',
    "",
    "In the meantime, reach us directly:",
    "Phone: +91 9492068180",
    "Address: 119, Ramulavari North Mada Street, Tirupati",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · susrutahospital.com",
    `To unsubscribe: ${unsubUrl}`,
  ].join("\n");

  const cfg = await getSmtpConfig();

  if (!cfg) {
    console.log("[email] Subscription confirmation skipped; SMTP is not configured.");
    return;
  }

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.subscriberFrom),
    replyTo: cfg.subscriberFrom,
    to,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>, <mailto:${cfg.subscriberFrom}?subject=Unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    attachments: logoAttachments(),
  });
}

// ── Broadcast to subscriber ───────────────────────────────────
export async function sendBroadcastEmail(opts: {
  to: string;
  name: string;
  subject: string;
  bodyHtml: string;
}) {
  const { to, name, subject, bodyHtml } = opts;
  const cfg = await getSmtpConfig();
  if (!cfg) throw new Error("SMTP not configured. Please set up email settings first.");

  const unsubUrl = makeUnsubscribeUrl(to);
  const styledBody = inlineEmailStyles(bodyHtml);

  const wrappedBodyHtml = `
    <tr><td class="body-content-td" style="padding:36px 36px 28px;">
      <p style="color:#444;font-size:15px;margin:0 0 22px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong> 🙏</p>
      <div style="font-family:Arial,sans-serif;">${styledBody}</div>
      <hr style="border:none;border-top:1px solid #f0f0f0;margin:28px 0 18px;">
      <p style="color:#ccc;font-size:11px;margin:0 0 8px;line-height:1.7;font-family:Arial,sans-serif;">
        You are receiving this because you subscribed to updates from Susruta Hospital.
      </p>
      <p style="margin:0;font-family:Arial,sans-serif;">
        <a href="${unsubUrl}" style="color:#aaa;font-size:11px;text-decoration:underline;font-family:Arial,sans-serif;">Unsubscribe</a>
      </p>
    </td></tr>`;

  const broadcastHeader = `<tr>
    <td class="header-cell" style="background:#1a3d2b;padding:20px 14px;text-align:center;">
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto;display:inline-table;">
        <tr>
          <td style="vertical-align:middle;padding-right:8px;line-height:0;">
            <img src="cid:susruta-emblem" alt="Susruta Hospital" width="28" height="28"
              style="display:block;width:28px;height:28px;max-width:28px;max-height:28px;border:0;outline:none;text-decoration:none;" />
          </td>
          <td style="vertical-align:middle;white-space:nowrap !important;text-align:left;">
            <span class="header-title no-wrap" style="color:#ffffff;font-weight:bold;font-size:17px;letter-spacing:0.5px;font-family:Arial,sans-serif;white-space:nowrap !important;display:inline-block;line-height:1.2;">SUSRUTA HOSPITAL</span>
          </td>
        </tr>
      </table>
      <p class="header-subtitle no-wrap" style="color:rgba(255,255,255,0.85);font-size:11px;margin:6px 0 0;font-family:Arial,sans-serif;letter-spacing:0.3px;white-space:nowrap !important;line-height:1.3;">Authentic Ayurvedic Healthcare &middot; Tirupati</p>
    </td>
  </tr>`;

  const html = emailWrapper(wrappedBodyHtml, broadcastHeader);

  // Generate plain-text alternative from the raw body HTML
  const text = [
    `Namaste, ${name} 🙏`,
    "",
    htmlToText(bodyHtml),
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · susrutahospital.com",
    `To unsubscribe: ${unsubUrl}`,
  ].join("\n");

  const msgId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@susrutahospital.com>`;

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.subscriberFrom),
    replyTo: cfg.subscriberFrom,
    to,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>, <mailto:${cfg.subscriberFrom}?subject=Unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      "Precedence": "bulk",
      "X-Mailer": "Susruta Hospital Newsletter",
      "Message-ID": msgId,
    },
    attachments: broadcastAttachments(),
  });
}

// ── Appointment booking acknowledgement ──────────────────────
export async function sendAppointmentAckEmail(opts: {
  to: string;
  patientName: string;
  type: "offline" | "online";
  date: string;
  timeSlot?: string;
  slotStartTime?: string;
  slotEndTime?: string;
  reason?: string;
}) {
  const { to, patientName, type, date, timeSlot, slotStartTime, slotEndTime, reason } = opts;

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.log("[email] Appointment acknowledgement skipped; SMTP is not configured.");
    return;
  }

  const fmtDate = (d: string) =>
    new Date(d + "T00:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  function fmtTime(t: string) {
    const [h, m] = t.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
  }

  const typeLabel = type === "online" ? "Online Consultation" : "Offline Consultation";
  const timeStr = type === "online" && slotStartTime && slotEndTime
    ? `${fmtTime(slotStartTime)} – ${fmtTime(slotEndTime)}`
    : timeSlot ?? "";
  const subject = `Appointment Request Received — Susruta Hospital`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${patientName}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        We have received your <strong>${typeLabel}</strong> appointment request. Our team will review and confirm it shortly.
      </p>
      <div style="background:#f0f7f4;border-radius:12px;padding:20px 24px;margin:0 0 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Appointment Type</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">${typeLabel}</p>
          </td></tr>
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Date</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">${fmtDate(date)}</p>
          </td></tr>
          ${timeStr ? `<tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Time</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">${timeStr}</p>
          </td></tr>` : ""}
          ${reason ? `<tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Reason</p>
            <p style="color:#444;font-size:14px;font-family:Arial,sans-serif;margin:2px 0 0;">${reason}</p>
          </td></tr>` : ""}
        </table>
      </div>
      ${type === "online"
        ? `<div style="background:#fffbea;border:1px solid #f0d080;border-radius:10px;padding:14px 18px;margin:0 0 20px;">
            <p style="color:#7a5800;font-size:13px;font-family:Arial,sans-serif;margin:0;line-height:1.6;">
              <strong>Next step:</strong> Once our admin approves your request, you will receive a separate email with the meeting link for your video consultation.
            </p>
          </div>`
        : `<p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
            You will receive a confirmation once your appointment is approved. For queries, call <strong>+91 9492068180</strong>.
          </p>`}
      <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
        Dr. P. Murali Krishna — Susruta Hospital, Tirupati
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${patientName}`,
    "",
    `We have received your ${typeLabel} appointment request.`,
    "",
    `Date: ${fmtDate(date)}`,
    timeStr ? `Time: ${timeStr}` : "",
    reason ? `Reason: ${reason}` : "",
    "",
    type === "online"
      ? "Once our admin approves your request, you will receive a separate email with the meeting link."
      : "You will receive a confirmation once your appointment is approved. For queries, call +91 9492068180.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].filter(Boolean).join("\n");

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Online consultation approval with meeting link ────────────
export async function sendOnlineMeetingLinkEmail(opts: {
  to: string;
  patientName: string;
  slotDate: string;
  startTime: string;
  endTime: string;
  meetingLink: string;
}) {
  const { to, patientName, slotDate, startTime, endTime, meetingLink } = opts;

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.log("[email] Meeting link skipped; SMTP is not configured.");
    return;
  }

  const fmtDate = (d: string) =>
    new Date(d + "T00:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  function fmtTime(t: string) {
    const [h, m] = t.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
  }

  const subject = `Your Online Consultation is Confirmed — Susruta Hospital`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${patientName}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Your online consultation with <strong>Dr. P. Murali Krishna</strong> has been <strong style="color:#1a7a4a;">confirmed</strong>. Please join using the link below at the scheduled time.
      </p>
      <div style="background:#f0f7f4;border-radius:12px;padding:20px 24px;margin:0 0 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Date</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">${fmtDate(slotDate)}</p>
          </td></tr>
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Time</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${fmtTime(startTime)} – ${fmtTime(endTime)}</p>
          </td></tr>
        </table>
      </div>
      <div style="text-align:center;margin:0 0 20px;">
        <a href="${meetingLink}" target="_blank" style="display:inline-block;background:#1a7a4a;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Join Video Consultation
        </a>
      </div>
      <p style="color:#777;font-size:13px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">
        If the button above does not work, copy and paste this link into your browser:
      </p>
      <p style="margin:0 0 20px;">
        <a href="${meetingLink}" style="color:#1a7a4a;font-size:13px;word-break:break-all;font-family:Arial,sans-serif;">${meetingLink}</a>
      </p>
      <div style="background:#fff8f0;border:1px solid #f0c080;border-radius:10px;padding:14px 18px;margin:0 0 20px;">
        <p style="color:#7a4800;font-size:13px;font-family:Arial,sans-serif;margin:0;line-height:1.6;">
          <strong>Tips:</strong> Please join 2–3 minutes early. Keep your uploaded reports or documents handy. Ensure a stable internet connection and a quiet space.
        </p>
      </div>
      <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
        Dr. P. Murali Krishna — Susruta Hospital, Tirupati · +91 9492068180
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${patientName}`,
    "",
    "Your online consultation with Dr. P. Murali Krishna has been CONFIRMED.",
    "",
    `Date: ${fmtDate(slotDate)}`,
    `Time: ${fmtTime(startTime)} – ${fmtTime(endTime)}`,
    "",
    "Join your video consultation using this link:",
    meetingLink,
    "",
    "Tips: Join 2–3 minutes early. Keep your documents handy. Ensure stable internet.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Appointment Reschedule Proposal Notification ─────────────
export async function sendAppointmentRescheduleEmail(opts: {
  to: string;
  patientName: string;
  type?: "offline" | "online";
  originalDate?: string;
  originalTimeSlot?: string;
  newDate?: string;
  newTimeSlot?: string;
  additionalDates?: Array<{ date: string; time?: string }>;
  options?: Array<{ date: string; time: string }>;
}) {
  const { to, patientName, type = "offline", originalDate, originalTimeSlot, newDate, newTimeSlot, additionalDates, options: directOptions } = opts;

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.log("[email] Reschedule notification skipped; SMTP is not configured.");
    return;
  }

  const fmtDate = (d: string) => {
    try {
      return new Date(d + "T00:00:00").toLocaleDateString("en-IN", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return d;
    }
  };

  const typeLabel = type === "online" ? "Online Consultation" : "Offline Consultation";
  const subject = `Appointment Rescheduled — Susruta Hospital`;
  const portalLoginUrl = `${getBaseUrl()}/portal/login`;

  const allOptions: Array<{ date: string; time: string }> = [];
  if (Array.isArray(directOptions) && directOptions.length > 0) {
    for (const opt of directOptions) {
      if (opt && opt.date) {
        allOptions.push({ date: opt.date, time: opt.time || "" });
      }
    }
  } else if (newDate) {
    allOptions.push({ date: newDate, time: newTimeSlot || "" });
    if (Array.isArray(additionalDates)) {
      for (const opt of additionalDates) {
        if (opt && opt.date) {
          allOptions.push({ date: opt.date, time: opt.time || "" });
        }
      }
    }
  }

  const optionsHtml = allOptions.length > 0
    ? allOptions.map((opt, i) => `
        <div style="background:#ffffff;border:1px solid #fed7aa;border-radius:10px;padding:14px 18px;margin-bottom:12px;">
          <p style="color:#c2410c;font-size:12px;font-family:Arial,sans-serif;margin:0 0 4px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;">Option ${i + 1}</p>
          <p style="color:#1a3d2b;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;margin:0 0 4px;">${fmtDate(opt.date)}</p>
          <p style="color:#555;font-size:13px;font-family:Arial,sans-serif;margin:0;">${opt.time}</p>
        </div>
      `).join("")
    : "";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${patientName}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Your <strong>${typeLabel}</strong> appointment at Susruta Hospital has been proposed for rescheduling.
      </p>
      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:20px 24px;margin:0 0 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0 12px;">
            <p style="color:#c2410c;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;font-weight:bold;">Status</p>
            <p style="color:#9a3412;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">Rescheduled</p>
          </td></tr>
          ${originalDate ? `<tr><td style="padding:4px 0 12px;">
            <p style="color:#888;font-size:11px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Current Appointment</p>
            <p style="color:#777;font-size:13px;font-family:Arial,sans-serif;margin:2px 0 0;">${fmtDate(originalDate)}${originalTimeSlot ? ` · ${originalTimeSlot}` : ""}</p>
          </td></tr>` : ""}
        </table>
        <p style="color:#c2410c;font-size:12px;font-family:Arial,sans-serif;margin:12px 0 8px;text-transform:uppercase;letter-spacing:0.5px;font-weight:bold;">Proposed Schedules (Please Choose One)</p>
        ${optionsHtml}
      </div>
      <p style="color:#1a3d2b;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;font-weight:bold;">
        Please log in to your Patient Portal and select one of the available schedules to confirm your appointment.
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <a href="${portalLoginUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 32px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Login to Patient Portal &amp; Choose a Slot
        </a>
      </div>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        If you need any assistance or prefer a different slot, please contact our team at <strong>+91 9492068180</strong>.
      </p>
      <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
        Dr. P. Murali Krishna — Susruta Hospital, Tirupati
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${patientName}`,
    "",
    `Your ${typeLabel} appointment at Susruta Hospital has been proposed for rescheduling.`,
    "",
    "Proposed Schedules:",
    ...allOptions.map((opt, i) => `Option ${i + 1}:\n${fmtDate(opt.date)}\n${opt.time}\n`),
    originalDate ? `Current Schedule: ${fmtDate(originalDate)}${originalTimeSlot ? ` (${originalTimeSlot})` : ""}\n` : "",
    "Please log in to your Patient Portal and select one of the available schedules.",
    portalLoginUrl,
    "",
    "You can review your appointment in your patient portal or call us at +91 9492068180 for any queries.",
    "",
    "─────────────────────────────────────────",
    "Dr. P. Murali Krishna — Susruta Hospital · Tirupati · +91 9492068180",
  ].filter(Boolean).join("\n");

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Online Consultation Reschedule Confirmation Email ─────────
export async function sendOnlineRescheduleConfirmedEmail(opts: {
  to: string;
  patientName: string;
  slotDate: string;
  startTime: string;
  endTime: string;
}) {
  const { to, patientName, slotDate, startTime, endTime } = opts;

  const cfg = await getSmtpConfig();
  if (!cfg) {
    console.log("[email] Reschedule confirmation skipped; SMTP is not configured.");
    return;
  }

  const fmtDate = (d: string) => {
    try {
      return new Date(d + "T00:00:00").toLocaleDateString("en-IN", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return d;
    }
  };

  function fmtTime(t: string) {
    const [h, m] = t.split(":").map(Number);
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
  }

  const subject = `Your Online Consultation is Confirmed — Susruta Hospital`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${patientName}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Your online consultation with <strong>Dr. P. Murali Krishna</strong> has been successfully rescheduled and <strong style="color:#1a7a4a;">confirmed</strong>.
      </p>
      <div style="background:#f0f7f4;border-radius:12px;padding:20px 24px;margin:0 0 24px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0 12px;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Status</p>
            <p style="color:#1a7a4a;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">Confirmed</p>
          </td></tr>
          <tr><td style="padding:4px 0 12px;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">New Date</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${fmtDate(slotDate)}</p>
          </td></tr>
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Time Slot</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${fmtTime(startTime)} – ${fmtTime(endTime)}</p>
          </td></tr>
        </table>
      </div>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        You can access your consultation details and join the call directly from your <strong>Patient Portal</strong> at the scheduled time.
      </p>
      <div style="background:#fff8f0;border:1px solid #f0c080;border-radius:10px;padding:14px 18px;margin:0 0 20px;">
        <p style="color:#7a4800;font-size:13px;font-family:Arial,sans-serif;margin:0;line-height:1.6;">
          <strong>Tips:</strong> Please log in 2–3 minutes early. Keep your medical reports or documents uploaded. Ensure a stable internet connection.
        </p>
      </div>
      <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
        Dr. P. Murali Krishna — Susruta Hospital, Tirupati · +91 9492068180
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${patientName}`,
    "",
    "Your online consultation with Dr. P. Murali Krishna has been successfully rescheduled and CONFIRMED.",
    "",
    `Date: ${fmtDate(slotDate)}`,
    `Time: ${fmtTime(startTime)} – ${fmtTime(endTime)}`,
    "Status: Confirmed",
    "",
    "You can access your consultation details and join the video consultation from your Patient Portal at the scheduled time.",
    "",
    "Tips: Please log in 2–3 minutes early. Ensure stable internet connection.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Donation Thank-You Email ──────────────────────────────────
export async function sendDonationThankYou({ to, name, patientCode, amount, lastSixDigits, donationDate }: {
  to: string; name: string; patientCode?: string | null; amount: string; lastSixDigits: string; donationDate: string;
}): Promise<void> {
  const cfg = await getSmtpConfig();
  if (!cfg) throw new Error("SMTP not configured");

  const subject = "Susruta Hospital — Thank You for Your Generous Donation 🙏";

  const bodyHtml = `
    <tr><td style="padding:32px 36px 24px;">
      <h2 style="color:#1a3d2b;font-size:20px;font-weight:bold;margin:0 0 16px;font-family:Arial,sans-serif;">Thank You, ${name}! 🙏</h2>
      <p style="color:#555;font-size:15px;line-height:1.7;margin:0 0 14px;font-family:Arial,sans-serif;">
        We are deeply touched by your generous donation to Susruta Hospital. Your kindness means more than words can express.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.7;margin:0 0 20px;font-family:Arial,sans-serif;">
        Every contribution helps Dr. P. Murali Krishna continue providing Ayurvedic care to those who cannot afford treatment, sustaining a mission rooted in compassion and healing.
      </p>
      <table role="presentation" width="100%" style="background:#f0f7f4;border-radius:12px;padding:20px;margin-bottom:20px;">
        <tr><td style="padding:4px 0;">
          <p style="margin:0;font-family:Arial,sans-serif;font-size:13px;color:#888;">Donation Receipt</p>
        </td></tr>
        <tr><td style="padding:4px 0;">
          <p style="margin:0;font-family:Arial,sans-serif;font-size:14px;color:#333;"><strong>Name:</strong> ${name}</p>
        </td></tr>
        ${patientCode ? `<tr><td style="padding:4px 0;"><p style="margin:0;font-family:Arial,sans-serif;font-size:14px;color:#333;"><strong>Patient ID:</strong> ${patientCode}</p></td></tr>` : ""}
        <tr><td style="padding:4px 0;">
          <p style="margin:0;font-family:Arial,sans-serif;font-size:14px;color:#333;"><strong>Amount:</strong> ₹${amount}</p>
        </td></tr>
        <tr><td style="padding:4px 0;">
          <p style="margin:0;font-family:Arial,sans-serif;font-size:14px;color:#333;"><strong>Transaction (last 6):</strong> xxxxxx${lastSixDigits}</p>
        </td></tr>
        <tr><td style="padding:4px 0;">
          <p style="margin:0;font-family:Arial,sans-serif;font-size:14px;color:#333;"><strong>Date:</strong> ${donationDate}</p>
        </td></tr>
      </table>
      <p style="color:#555;font-size:15px;line-height:1.7;margin:0 0 14px;font-family:Arial,sans-serif;">
        May your good deed return to you and your loved ones in the form of health, prosperity, and happiness. 🌿
      </p>
      <p style="color:#555;font-size:14px;line-height:1.7;margin:0;font-family:Arial,sans-serif;font-style:italic;">
        With gratitude,<br>Dr. P. Murali Krishna &amp; Team Susruta Hospital
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Thank You, ${name}!`,
    "",
    "We are deeply touched by your generous donation to Susruta Hospital.",
    "",
    "Donation Receipt:",
    `  Name: ${name}`,
    patientCode ? `  Patient ID: ${patientCode}` : "",
    `  Amount: Rs. ${amount}`,
    `  Transaction (last 6): xxxxxx${lastSixDigits}`,
    `  Date: ${donationDate}`,
    "",
    "With gratitude,",
    "Dr. P. Murali Krishna & Team Susruta Hospital",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].filter(Boolean).join("\n");

  await buildTransport(cfg).sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to,
    subject,
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── SMTP connection test ──────────────────────────────────────
export async function testSmtpConnection(cfg: SmtpConfig, testTo: string): Promise<void> {
  const transport = buildTransport(cfg);
  await transport.verify();

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 16px;font-family:Arial,sans-serif;"><strong>SMTP Test Successful</strong></p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">
        Your email settings are working correctly.<br>
        System emails will be sent from: <strong style="color:#1a3d2b;">${senderStr(cfg.fromName, cfg.fromEmail)}</strong>
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        Subscriber newsletters will be sent from: <strong style="color:#1a3d2b;">${senderStr(cfg.fromName, cfg.subscriberFrom)}</strong>
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = `SMTP Test Successful\n\nYour email settings are working correctly.\nSystem emails: ${senderStr(cfg.fromName, cfg.fromEmail)}\nNewsletter emails: ${senderStr(cfg.fromName, cfg.subscriberFrom)}`;

  await transport.sendMail({
    from: senderStr(cfg.fromName, cfg.fromEmail),
    to: testTo,
    subject: "Susruta Hospital — SMTP Test Successful",
    html,
    text,
    attachments: logoAttachments(),
  });
}

// ── Broadcast Doctor Availability & Slot Updates to Patients ──
export async function sendSlotAvailabilityUpdateBroadcastEmail(details: {
  date: string;
  type: "offline" | "online";
  morningSession?: string;
  eveningSession?: string;
  intervalMinutes?: number;
  note?: string;
  startTime?: string;
  endTime?: string;
}): Promise<void> {
  try {
    const smtp = await getSmtpConfig();
    if (!smtp) return;

    const patients = await db
      .select({ email: patientsTable.email, name: patientsTable.name })
      .from(patientsTable);

    const emails = Array.from(
      new Set(
        patients
          .map((p) => p.email?.trim().toLowerCase())
          .filter((e): e is string => Boolean(e && e.includes("@")))
      )
    );

    if (emails.length === 0) return;

    const dateObj = new Date(details.date + "T12:00:00+05:30");
    const formattedDate = dateObj.toLocaleDateString("en-IN", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    const isOffline = details.type === "offline";
    const subject = `📅 Doctor Availability Update: ${isOffline ? "Offline Consultation" : "Online Video Call"} Slots (${formattedDate})`;

    let sessionText = "";
    if (isOffline) {
      sessionText = `
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0 0 8px 0; font-size: 14px; font-weight: bold; color: #1e293b;">Consultation Timings for ${formattedDate}:</p>
          <ul style="margin: 0; padding-left: 20px; color: #334155; font-size: 14px;">
            <li><strong>Morning Session:</strong> ${details.morningSession || "Closed"}</li>
            <li><strong>Evening Session:</strong> ${details.eveningSession || "Closed"}</li>
            ${details.intervalMinutes ? `<li><strong>Slot Interval:</strong> ${details.intervalMinutes} mins</li>` : ""}
            ${details.note ? `<li><strong>Note:</strong> ${details.note}</li>` : ""}
          </ul>
        </div>
      `;
    } else {
      sessionText = `
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0 0 8px 0; font-size: 14px; font-weight: bold; color: #1e293b;">Online Consultation Session for ${formattedDate}:</p>
          <ul style="margin: 0; padding-left: 20px; color: #334155; font-size: 14px;">
            <li><strong>Session Hours:</strong> ${details.startTime || ""} – ${details.endTime || ""} IST</li>
            ${details.intervalMinutes ? `<li><strong>Slot Duration:</strong> ${details.intervalMinutes} mins</li>` : ""}
          </ul>
        </div>
      `;
    }

    const bodyHtml = `
      <tr><td style="padding: 36px;">
        <h2 style="color: #1a3d2b; font-size: 20px; margin: 0 0 12px; font-family: Arial, sans-serif;">Doctor Consultation Schedule Update</h2>
        <p style="color: #444; font-size: 14px; line-height: 1.6; margin: 0 0 16px; font-family: Arial, sans-serif;">
          Dear Patient,
        </p>
        <p style="color: #444; font-size: 14px; line-height: 1.6; margin: 0 0 16px; font-family: Arial, sans-serif;">
          Dr. P. Murali Krishna's consultation time slots have been updated for <strong>${formattedDate}</strong>.
        </p>

        ${sessionText}

        <p style="color: #444; font-size: 14px; line-height: 1.6; margin: 16px 0; font-family: Arial, sans-serif;">
          Please visit your patient portal to select and book your preferred consultation slot.
        </p>
      </td></tr>
    `;

    const html = emailWrapper(bodyHtml);
    const transport = buildTransport(smtp);

    for (const email of emails) {
      transport
        .sendMail({
          from: senderStr(smtp.fromName, smtp.fromEmail),
          to: email,
          subject,
          html,
          attachments: logoAttachments(),
        })
        .catch((err) => {
          console.warn("[email] Could not send availability notification.", { code: (err as any)?.code });
        });
    }
  } catch (err: any) {
    console.error("⚠️ Failed to broadcast availability update email:", err.message);
  }
}


export async function sendAccountDeletionConfirmationEmail(opts: {
  to: string;
  name?: string;
}): Promise<boolean> {
  const { to, name = "Patient" } = opts;
  const subject = "Your Susruta Hospital Account Has Been Deleted";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 16px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">
        Your account deletion request has been successfully processed.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 24px;font-family:Arial,sans-serif;">
        Your Susruta Hospital patient account has been deleted, and associated information eligible for deletion has been removed in accordance with applicable data-retention requirements.
      </p>
      <p style="color:#444;font-size:15px;margin:0 0 4px;font-family:Arial,sans-serif;">Thank you,</p>
      <p style="color:#2d6a4f;font-size:15px;font-weight:bold;margin:0;font-family:Arial,sans-serif;">Susruta Hospital Team</p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    "Dear Patient,",
    "",
    "Your account deletion request has been successfully processed.",
    "",
    "Your Susruta Hospital patient account has been deleted, and associated information eligible for deletion has been removed in accordance with applicable data-retention requirements.",
    "",
    "Thank you,",
    "Susruta Hospital Team",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  try {
    const cfg = await getSmtpConfig();
    if (!cfg) {
      console.warn("[email] Account deletion email skipped because SMTP is not configured.");
      return false;
    }

    await buildTransport(cfg).sendMail({
      from: senderStr(cfg.fromName, cfg.fromEmail),
      to,
      subject,
      html,
      text,
      attachments: logoAttachments(),
    });
    return true;
  } catch (err: any) {
    console.error("[email] Failed to send account deletion confirmation email.", { code: err?.code });
    return false;
  }
}

// ── Blocked Date / Clinic Closure Notification to All Patients ─────────────
export async function sendBlockedDateNotificationEmail(opts: {
  to: string;
  patientName: string;
  date: string;
  reason?: string;
  hasAppointment?: boolean;
  type?: "offline" | "online";
  timeSlot?: string;
  tokenNumber?: number | string | null;
}): Promise<boolean> {
  const { to, patientName, date, reason, hasAppointment = false, type, timeSlot, tokenNumber } = opts;

  try {
    const cfg = await getSmtpConfig();
    if (!cfg) {
      console.log("[email] Blocked date notice skipped; SMTP is not configured.");
      return false;
    }

    const fmtDate = (d: string) => {
      try {
        return new Date(d + "T00:00:00").toLocaleDateString("en-IN", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        });
      } catch {
        return d;
      }
    };

    const typeLabel = type === "online" ? "Online Video Consultation" : type === "offline" ? "In-Person (Offline) Consultation" : undefined;
    const displayReason = reason?.trim() || "Hospital Holiday / Doctor Leave";
    const subject = hasAppointment
      ? `Notice: Consultation Cancelled for ${fmtDate(date)} — Susruta Hospital`
      : `Notice: Hospital Closed on ${fmtDate(date)} — Susruta Hospital`;

    const bodyHtml = `
      <tr><td style="padding:36px 36px 24px;">
        <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${patientName}</strong></p>
        <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
          Please be informed that <strong>Susruta Hospital will be closed and no patient consultations will be held on ${fmtDate(date)}</strong>.
        </p>

        <div style="background:#fff1f2;border:1px solid #fecdd3;border-radius:12px;padding:20px 24px;margin:0 0 24px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr><td style="padding:4px 0 8px;">
              <p style="color:#9f1239;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;font-weight:bold;">Status</p>
              <p style="color:#be123c;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${hasAppointment ? "Appointment Cancelled — Date Blocked" : "Hospital Closed — No Consultations"}</p>
            </td></tr>
            <tr><td style="padding:8px 0 4px;border-top:1px dashed #fecdd3;">
              <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Date</p>
              <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${fmtDate(date)}</p>
            </td></tr>
            <tr><td style="padding:8px 0 4px;border-top:1px dashed #fecdd3;">
              <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Reason</p>
              <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${displayReason}</p>
            </td></tr>
            ${hasAppointment && typeLabel ? `<tr><td style="padding:8px 0 4px;border-top:1px dashed #fecdd3;">
              <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Your Booked Appointment</p>
              <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">
                ${typeLabel}${timeSlot ? ` &middot; ${timeSlot}` : ""}${tokenNumber ? ` &middot; Token #${String(tokenNumber).padStart(3, "0")}` : ""}
              </p>
            </td></tr>` : ""}
          </table>
        </div>

        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:16px 20px;margin:0 0 24px;">
          <p style="color:#334155;font-size:13.5px;font-weight:bold;font-family:Arial,sans-serif;margin:0 0 6px;">Important Information:</p>
          ${hasAppointment ? `
            <p style="color:#e11d48;font-size:13px;line-height:1.6;margin:0 0 8px;font-family:Arial,sans-serif;font-weight:600;">
              &bull; Your scheduled appointment for this date cannot take place due to clinic closure.
            </p>
            <p style="color:#64748b;font-size:13px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
              &bull; Please visit our website or patient portal to reschedule or choose another available date for your consultation with <strong>Dr. P. Murali Krishna</strong>.
            </p>
          ` : `
            <p style="color:#64748b;font-size:13px;line-height:1.6;margin:0 0 8px;font-family:Arial,sans-serif;">
              &bull; Outpatient consultations and appointments will not be available on this date.
            </p>
            <p style="color:#64748b;font-size:13px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
              &bull; If you need to consult <strong>Dr. P. Murali Krishna</strong>, please book an appointment on any other available working day via our website.
            </p>
          `}
        </div>

        <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
          We sincerely apologize for any inconvenience caused. For immediate assistance or emergency queries, please call our reception at <strong>+91 9492068180</strong>.
        </p>

        <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
          Susruta Hospital &middot; 119, Ramulavari North Mada Street, Tirupati &middot; +91 9492068180
        </p>
      </td></tr>`;

    const html = emailWrapper(bodyHtml);
    const text = [
      `Namaste, ${patientName}`,
      "",
      `Please be informed that Susruta Hospital will be closed and no patient consultations will be held on ${fmtDate(date)}.`,
      "",
      `Status: ${hasAppointment ? "Appointment Cancelled — Date Blocked" : "Hospital Closed — No Consultations"}`,
      `Date: ${fmtDate(date)}`,
      `Reason: ${displayReason}`,
      hasAppointment && typeLabel ? `Your Booked Appointment: ${typeLabel}${timeSlot ? ` - ${timeSlot}` : ""}${tokenNumber ? ` (Token #${tokenNumber})` : ""}` : "",
      "",
      "Important Information:",
      hasAppointment
        ? "- Your scheduled appointment for this date cannot take place due to clinic closure.\n- Please visit our website or patient portal to reschedule or choose another available date."
        : "- Outpatient consultations will not be available on this date.\n- Please visit our website to book an appointment on any other available working day.",
      "",
      "We sincerely apologize for any inconvenience. For any queries, please call +91 9492068180.",
      "",
      "─────────────────────────────────────────",
      "Susruta Hospital · Tirupati · +91 9492068180",
    ].filter(Boolean).join("\n");

    await buildTransport(cfg).sendMail({
      from: senderStr(cfg.fromName, cfg.fromEmail),
      to,
      subject,
      html,
      text,
      attachments: logoAttachments(),
    });
    return true;
  } catch (err: any) {
    console.error("[email] Failed to send blocked date notification.", { code: err?.code });
    return false;
  }
}
