/**
 * EMAIL TEMPLATES: Payment & Donation Confirmations
 *
 * PURPOSE:
 * Sends payment confirmation, failure, or refund emails for consultations,
 * and thank-you receipt emails for donations.
 *
 * TRIGGER:
 * Triggered when consultation payment status updates or a donation is verified.
 *
 * WORKFLOW:
 * Payment & Donation Workflows (`routes/appointments.ts`, `routes/inhouse-admin.ts`, `routes/admin.ts`, `routes/doctor.ts`).
 *
 * CONSULTATION TYPE:
 * Offline or Online Consultation (and Donations)
 *
 * RECIPIENT:
 * Patient's or Donor's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName / name
 * eventType
 * date / donationDate
 * timeSlot
 * amount
 * paymentMode / lastSixDigits / patientCode
 */

import { getBaseUrl } from "../../email-config";
import { emailWrapper, formatLongDateIN, sendMailSafely, sendMailStrict } from "../../email-service";
import type { EmailSendResult } from "../../email-types";

export interface PaymentEventData {
  to: string;
  patientName: string;
  eventType: "PAYMENT_SUCCESS" | "PAYMENT_FAILED" | "PAYMENT_REFUNDED";
  date: string;
  timeSlot: string;
  paymentMode?: string | null;
  amount?: number | null;
}

export async function sendPaymentEventEmail(
  opts: PaymentEventData
): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const subject =
    opts.eventType === "PAYMENT_SUCCESS"
      ? "Payment Confirmed — Susruta Hospital"
      : opts.eventType === "PAYMENT_REFUNDED"
      ? "Payment Refund Processed — Susruta Hospital"
      : "Payment Failed — Susruta Hospital";

  const statusText =
    opts.eventType === "PAYMENT_SUCCESS"
      ? "Your consultation payment has been confirmed."
      : opts.eventType === "PAYMENT_REFUNDED"
      ? "Your consultation payment refund has been processed."
      : "Your consultation payment could not be completed. Please retry or pay at reception.";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${opts.patientName}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">${statusText}</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px 22px;margin:0 0 22px;">
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Appointment Date:</strong> ${formatLongDateIN(opts.date)}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Session / Time:</strong> ${opts.timeSlot}</p>
        ${opts.amount != null ? `<p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Amount:</strong> ₹${opts.amount}</p>` : ""}
        ${opts.paymentMode ? `<p style="color:#1e293b;font-size:14px;margin:0;font-family:Arial,sans-serif;"><strong>Payment Mode:</strong> ${opts.paymentMode}</p>` : ""}
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            View in Patient Portal
          </a>
        </td></tr>
      </table>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    `Dear ${opts.patientName},`,
    "",
    statusText,
    `Appointment Date: ${formatLongDateIN(opts.date)}`,
    `Session / Time: ${opts.timeSlot}`,
    opts.amount != null ? `Amount: Rs. ${opts.amount}` : "",
    opts.paymentMode ? `Payment Mode: ${opts.paymentMode}` : "",
    "",
    `View in Patient Portal: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}

export async function sendDonationThankYou({
  to,
  name,
  patientCode,
  amount,
  lastSixDigits,
  donationDate,
}: {
  to: string;
  name: string;
  patientCode?: string | null;
  amount: string;
  lastSixDigits: string;
  donationDate: string;
}): Promise<void> {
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
  ]
    .filter(Boolean)
    .join("\n");

  await sendMailStrict({ to, subject, html, text });
}
