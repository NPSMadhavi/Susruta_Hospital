import {
  buildTransport,
  getSmtpConfig,
  logoAttachments,
  senderStr,
  type SmtpConfig,
} from "./email-config";
import type { EmailSendOptions, EmailSendResult } from "./email-types";

export function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatLongDateIN(dateStr: string): string {
  try {
    return new Date(dateStr + "T00:00:00+05:30").toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export function formatWeekdayLongDateIN(dateStr: string): string {
  try {
    return new Date(dateStr + "T00:00:00+05:30").toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export function formatTime12Hour(t: string): string {
  if (!t) return "";
  if (/[ap]m/i.test(t)) return t;
  const [h, m] = t.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

export function htmlToText(html: string): string {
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

export function inlineEmailStyles(html: string): string {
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

const EMAIL_FOOTER_HTML = `
  <tr>
    <td style="padding:16px 36px 28px;border-top:1px solid #f0f0f0;">
      <p style="color:#bbb;font-size:11px;margin:0;text-align:center;line-height:1.7;">
        Susruta Hospital · 119, Ramulavari North Mada Street, Tirupati - 517 507<br>
        Phone: +91 9492068180 · <a href="https://susrutahospital.com" style="color:#bbb;">susrutahospital.com</a>
      </p>
    </td>
  </tr>`;

export function emailWrapper(content: string, customHeader?: string): string {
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

/**
 * Common centralized email-sending helper that resolves SMTP config,
 * applies default logo attachments, and returns a structured result without throwing.
 */
export async function sendMailSafely(opts: EmailSendOptions): Promise<EmailSendResult> {
  try {
    const cfg = await getSmtpConfig();
    if (!cfg) {
      return { ok: false, error: "SMTP is not configured", subject: opts.subject };
    }
    await buildTransport(cfg).sendMail({
      from: senderStr(opts.fromName || cfg.fromName, opts.fromEmail || cfg.fromEmail),
      replyTo: opts.replyTo,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      headers: opts.headers,
      attachments: opts.attachments ?? logoAttachments(),
    });
    return { ok: true, subject: opts.subject };
  } catch (err: any) {
    const message = err?.message || "Email delivery failed";
    console.error("[email] Failed to send email:", { subject: opts.subject, error: message });
    return { ok: false, error: message, subject: opts.subject };
  }
}

/**
 * Strict email-sending helper that throws when SMTP is not configured or delivery fails.
 */
export async function sendMailStrict(opts: EmailSendOptions): Promise<void> {
  const cfg = await getSmtpConfig();
  if (!cfg) throw new Error("SMTP not configured");
  await buildTransport(cfg).sendMail({
    from: senderStr(opts.fromName || cfg.fromName, opts.fromEmail || cfg.fromEmail),
    replyTo: opts.replyTo,
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
    text: opts.text,
    headers: opts.headers,
    attachments: opts.attachments ?? logoAttachments(),
  });
}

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
