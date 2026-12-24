/**
 * EMAIL TEMPLATE: Appointment Reminder (48h / 24h / 2h)
 *
 * PURPOSE:
 * Sends a scheduled reminder to the patient 48 hours, 24 hours, or 2 hours
 * before their upcoming offline or online consultation.
 *
 * TRIGGER:
 * Triggered automatically by the appointment reminder scheduler.
 *
 * WORKFLOW:
 * Appointment Reminder Scheduler (`lib/appointment-reminders.ts`).
 *
 * CONSULTATION TYPE:
 * Offline or Online Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * appointmentId
 * doctorName
 * consultationType
 * schedulingType
 * intervalType
 * appointmentDate
 * appointmentTime
 * portalUrl
 */

import { getBaseUrl } from "../../email-config";
import { emailWrapper, sendMailSafely } from "../../email-service";

export interface AppointmentReminderData {
  to: string;
  patientName: string;
  appointmentId: number | string;
  doctorName?: string;
  consultationType: "offline" | "online";
  schedulingType: "TOKEN_BASED" | "SLOT_BASED";
  intervalType: "48H" | "24H" | "2H";
  appointmentDate: string;
  appointmentTime: string;
  portalUrl?: string;
}

export async function sendAppointmentReminderEmail(
  opts: AppointmentReminderData
): Promise<{ ok: boolean; error?: string }> {
  const {
    to,
    patientName,
    appointmentId,
    doctorName = "Dr. P. Murali Krishna",
    consultationType,
    schedulingType,
    intervalType,
    appointmentDate,
    appointmentTime,
    portalUrl,
  } = opts;

  const subjectMap: Record<"48H" | "24H" | "2H", string> = {
    "48H": "Appointment Reminder – In 2 Days | Susruta Hospital",
    "24H": "Appointment Reminder – Tomorrow | Susruta Hospital",
    "2H": "Appointment Reminder – In 2 Hours | Susruta Hospital",
  };
  const reminderTextMap: Record<"48H" | "24H" | "2H", string> = {
    "48H": "in 2 days",
    "24H": "tomorrow",
    "2H": "in 2 hours",
  };

  const subject = subjectMap[intervalType];
  const reminderText = reminderTextMap[intervalType];
  const isOnline = consultationType === "online";
  const typeLabel = isOnline ? "Online Consultation" : "Offline Consultation";
  const baseUrl = getBaseUrl();
  const viewUrl = portalUrl || `${baseUrl}/portal/dashboard?tab=appointments&appointmentId=${appointmentId}`;

  const introLine = isOnline
    ? "This is a friendly reminder about your upcoming online consultation with Susruta Hospital."
    : "This is a friendly reminder about your upcoming appointment at Susruta Hospital.";

  const timingLine = `Your scheduled consultation session begins <strong>${reminderText}</strong>.`;

  const instructionsHtml = isOnline
    ? `
      <li style="margin-bottom:6px;">Ensure you have a stable internet connection.</li>
      <li style="margin-bottom:6px;">Keep your previous medical records and prescriptions ready.</li>
      <li style="margin-bottom:6px;">Log in to your Patient Portal before the scheduled consultation.</li>
      <li>Follow the consultation joining instructions available in your portal.</li>
    `
    : `
      <li style="margin-bottom:6px;">Please arrive at the hospital within your scheduled session or appointment timings.</li>
      <li style="margin-bottom:6px;">Bring your previous medical records and prescriptions, if applicable.</li>
      <li>For token-based appointments, consultation will be conducted according to the queue order.</li>
    `;

  const closingLine = isOnline
    ? "We look forward to assisting you."
    : "We look forward to seeing you.";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${patientName}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">${introLine}</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">${timingLine}</p>

      <div style="background:#f9faf8;border:1px solid #e5e0d5;border-radius:12px;padding:18px 22px;margin:0 0 22px;">
        <p style="color:#1a3d2b;font-size:13px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;margin:0 0 12px;font-family:Arial,sans-serif;">Appointment Details</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:Arial,sans-serif;font-size:14px;color:#333;">
          <tr><td style="padding:4px 0;color:#666;width:150px;">Appointment ID:</td><td style="padding:4px 0;font-weight:bold;color:#1a3d2b;">#${appointmentId}</td></tr>
          <tr><td style="padding:4px 0;color:#666;">Doctor:</td><td style="padding:4px 0;font-weight:bold;color:#1a3d2b;">${doctorName}</td></tr>
          <tr><td style="padding:4px 0;color:#666;">Consultation Type:</td><td style="padding:4px 0;font-weight:bold;color:#1a3d2b;">${typeLabel}</td></tr>
          <tr><td style="padding:4px 0;color:#666;">Date:</td><td style="padding:4px 0;font-weight:bold;color:#1a3d2b;">${appointmentDate}</td></tr>
          <tr><td style="padding:4px 0;color:#666;">Timings:</td><td style="padding:4px 0;font-weight:bold;color:#D95B2F;">${appointmentTime}</td></tr>
        </table>
      </div>

      <div style="background:#fff7f3;border:1px solid #f7d6c8;border-radius:12px;padding:16px 20px;margin:0 0 24px;">
        <p style="color:#9a3412;font-size:13px;font-weight:bold;margin:0 0 8px;font-family:Arial,sans-serif;">Important Instructions:</p>
        <ul style="margin:0;padding-left:18px;color:#555;font-size:13px;line-height:1.6;font-family:Arial,sans-serif;">
          ${instructionsHtml}
        </ul>
      </div>

      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
        <tr>
          <td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
            <a href="${viewUrl}" target="_blank" style="display:inline-block;padding:13px 28px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
              View Appointment
            </a>
          </td>
        </tr>
      </table>

      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">${closingLine}</p>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">Warm regards,<br/><strong>Susruta Hospital</strong></p>
      <p style="color:#999;font-size:12px;font-family:Arial,sans-serif;margin:0;">
        Susruta Hospital &middot; 119, Ramulavari North Mada Street, Tirupati &middot; +91 9492068180
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Dear ${patientName},`,
    "",
    introLine,
    `Your scheduled consultation ${schedulingType === "TOKEN_BASED" ? "session " : ""}begins ${reminderText}.`,
    "",
    `Appointment ID: #${appointmentId}`,
    `Doctor: ${doctorName}`,
    `Consultation Type: ${typeLabel}`,
    `Date: ${appointmentDate}`,
    `Timings: ${appointmentTime}`,
    "",
    `View Appointment: ${viewUrl}`,
    "",
    closingLine,
    "Warm regards,",
    "Susruta Hospital",
  ].join("\n");

  const res = await sendMailSafely({ to, subject, html, text });
  return { ok: res.ok, error: res.error };
}
