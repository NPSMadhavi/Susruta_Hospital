/**
 * EMAIL TEMPLATE: Offline Consultation Booking Confirmation
 *
 * PURPOSE:
 * Confirms to the patient that their offline consultation appointment
 * has been successfully booked at Susruta Hospital.
 *
 * TRIGGER:
 * Triggered immediately after a patient or admin books an offline appointment.
 *
 * WORKFLOW:
 * Appointment Booking Workflow (`routes/appointments.ts`, `routes/patient.ts`).
 *
 * CONSULTATION TYPE:
 * Offline Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * date
 * timeSlot
 */

import {
  emailWrapper,
  escapeHtml,
  formatWeekdayLongDateIN,
  sendMailSafely,
} from "../../email-service";
import type { EmailSendResult, EmailTemplateContent } from "../../email-types";

export interface OfflineBookingConfirmationData {
  to: string;
  patientName: string;
  date: string;
  timeSlot?: string;
  reason?: string;
}

export function buildOfflineBookingConfirmationEmail(
  data: Omit<OfflineBookingConfirmationData, "to">
): EmailTemplateContent {
  const safePatient = escapeHtml(data.patientName || "Patient");
  const formattedDate = formatWeekdayLongDateIN(data.date);
  const timeStr = (data.timeSlot ?? "").replace(/\s*-\s*/g, " – ");
  const subject = "Offline Consultation – Appointment Booking Details | Susruta Hospital";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 28px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${safePatient}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Your <strong>Offline Consultation</strong> appointment has been successfully booked at Susruta Hospital.
      </p>
      <p style="color:#1a3d2b;font-size:14px;font-weight:bold;margin:0 0 10px;font-family:Arial,sans-serif;">Appointment Details</p>
      <div style="background:#f0f7f4;border-radius:12px;padding:20px 24px;margin:0 0 22px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">APPOINTMENT TYPE</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">Offline Consultation</p>
          </td></tr>
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">DATE</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 12px;">${escapeHtml(formattedDate)}</p>
          </td></tr>
          ${timeStr ? `<tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">TIME</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${escapeHtml(timeStr)}</p>
          </td></tr>` : ""}
        </table>
      </div>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 14px;font-family:Arial,sans-serif;">
        Please visit Susruta Hospital at your scheduled appointment time.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        For any queries, please contact us at <strong>+91 9492068180</strong>.
      </p>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        Thank you,<br/>
        <strong>Dr. P. Murali Krishna</strong><br/>
        <strong>Susruta Hospital, Tirupati</strong>
      </p>
    </td></tr>`;

  const text = [
    `Namaste, ${data.patientName || "Patient"},`,
    "",
    "Your Offline Consultation appointment has been successfully booked at Susruta Hospital.",
    "",
    "Appointment Details",
    "",
    "APPOINTMENT TYPE",
    "Offline Consultation",
    "",
    "DATE",
    formattedDate,
    "",
    timeStr ? "TIME" : "",
    timeStr ? timeStr : "",
    "",
    "Please visit Susruta Hospital at your scheduled appointment time.",
    "",
    "For any queries, please contact us at +91 9492068180.",
    "",
    "Thank you,",
    "Dr. P. Murali Krishna",
    "Susruta Hospital, Tirupati",
  ]
    .filter((line, i, arr) => !(line === "" && arr[i - 1] === ""))
    .join("\n");

  return { subject, html: emailWrapper(bodyHtml), text };
}

export async function sendOfflineBookingConfirmationEmail(
  data: OfflineBookingConfirmationData
): Promise<EmailSendResult> {
  const { subject, html, text } = buildOfflineBookingConfirmationEmail(data);
  return sendMailSafely({ to: data.to, subject, html, text });
}
