/**
 * EMAIL TEMPLATE: Online Consultation Rescheduling Confirmation
 *
 * PURPOSE:
 * Confirms to the patient that their online consultation has been
 * successfully rescheduled and confirmed for the new date and time slot.
 *
 * TRIGGER:
 * Triggered when an online appointment is rescheduled by Admin or Patient.
 *
 * WORKFLOW:
 * Online Rescheduling Workflow (`routes/online-appointments.ts`, `routes/appointments.ts`, `routes/patient.ts`).
 *
 * CONSULTATION TYPE:
 * Online Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * slotDate
 * startTime
 * endTime
 */

import {
  emailWrapper,
  formatTime12Hour,
  formatWeekdayLongDateIN,
  sendMailSafely,
} from "../../email-service";

export interface OnlineReschedulingData {
  to: string;
  patientName: string;
  slotDate: string;
  startTime: string;
  endTime: string;
}

export async function sendOnlineRescheduleConfirmedEmail(opts: OnlineReschedulingData) {
  const { to, patientName, slotDate, startTime, endTime } = opts;

  const subject = `Your Online Consultation is Confirmed — Susruta Hospital`;
  const formattedDate = formatWeekdayLongDateIN(slotDate);
  const start12 = formatTime12Hour(startTime);
  const end12 = formatTime12Hour(endTime);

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
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${formattedDate}</p>
          </td></tr>
          <tr><td style="padding:4px 0;">
            <p style="color:#666;font-size:12px;font-family:Arial,sans-serif;margin:0;text-transform:uppercase;letter-spacing:0.5px;">Time Slot</p>
            <p style="color:#1a3d2b;font-size:14px;font-weight:bold;font-family:Arial,sans-serif;margin:2px 0 0;">${start12} – ${end12}</p>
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
    `Date: ${formattedDate}`,
    `Time: ${start12} – ${end12}`,
    "Status: Confirmed",
    "",
    "You can access your consultation details and join the video consultation from your Patient Portal at the scheduled time.",
    "",
    "Tips: Please log in 2–3 minutes early. Ensure stable internet connection.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await sendMailSafely({ to, subject, html, text });
}
