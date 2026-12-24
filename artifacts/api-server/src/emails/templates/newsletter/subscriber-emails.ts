/**
 * EMAIL TEMPLATES: Subscriber Confirmation & Newsletter Broadcast
 *
 * PURPOSE:
 * Sends subscription acknowledgement and admin newsletter broadcasts
 * with List-Unsubscribe headers and HMAC unsubscribe links.
 *
 * TRIGGER:
 * Triggered when a user subscribes or an admin sends a newsletter broadcast.
 *
 * WORKFLOW:
 * Subscriber & Newsletter Workflow (`routes/subscribers.ts`).
 *
 * CONSULTATION TYPE:
 * N/A (Newsletter / Announcements)
 *
 * RECIPIENT:
 * Subscriber's email address.
 *
 * DYNAMIC VARIABLES:
 * name
 * subject
 * bodyHtml
 */

import {
  broadcastAttachments,
  getSmtpConfig,
  makeUnsubscribeUrl,
} from "../../email-config";
import {
  emailWrapper,
  htmlToText,
  inlineEmailStyles,
  sendMailSafely,
  sendMailStrict,
} from "../../email-service";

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
  if (!cfg) return;

  await sendMailSafely({
    fromName: cfg.fromName,
    fromEmail: cfg.subscriberFrom,
    replyTo: cfg.subscriberFrom,
    to,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>, <mailto:${cfg.subscriberFrom}?subject=Unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
}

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

  await sendMailStrict({
    fromName: cfg.fromName,
    fromEmail: cfg.subscriberFrom,
    replyTo: cfg.subscriberFrom,
    to,
    subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>, <mailto:${cfg.subscriberFrom}?subject=Unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      Precedence: "bulk",
      "X-Mailer": "Susruta Hospital Newsletter",
      "Message-ID": msgId,
    },
    attachments: broadcastAttachments(),
  });
}
