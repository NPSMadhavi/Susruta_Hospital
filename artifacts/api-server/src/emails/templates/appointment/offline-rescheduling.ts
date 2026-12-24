/**
 * EMAIL TEMPLATE: Appointment Reschedule Proposal
 *
 * PURPOSE:
 * Notifies the patient when an admin proposes new schedule options
 * for an existing offline or online appointment.
 *
 * TRIGGER:
 * Triggered when Admin or In-House Admin proposes reschedule options for an appointment.
 *
 * WORKFLOW:
 * Admin Reschedule Proposal Workflow (`routes/appointments.ts`, `routes/inhouse-admin.ts`, `routes/online-appointments.ts`).
 *
 * CONSULTATION TYPE:
 * Offline or Online Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * type
 * originalDate
 * originalTimeSlot
 * newDate
 * newTimeSlot
 * additionalDates
 * options
 */

import { getBaseUrl } from "../../email-config";
import { emailWrapper, formatWeekdayLongDateIN, sendMailSafely } from "../../email-service";

export interface AppointmentRescheduleProposalData {
  to: string;
  patientName: string;
  type?: "offline" | "online";
  originalDate?: string;
  originalTimeSlot?: string;
  newDate?: string;
  newTimeSlot?: string;
  additionalDates?: Array<{ date: string; time?: string }>;
  options?: Array<{ date: string; time: string }>;
}

export async function sendAppointmentRescheduleEmail(
  opts: AppointmentRescheduleProposalData
) {
  const {
    to,
    patientName,
    type = "offline",
    originalDate,
    originalTimeSlot,
    newDate,
    newTimeSlot,
    additionalDates,
    options: directOptions,
  } = opts;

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

  const optionsHtml =
    allOptions.length > 0
      ? allOptions
          .map(
            (opt, i) => `
        <div style="background:#ffffff;border:1px solid #fed7aa;border-radius:10px;padding:14px 18px;margin-bottom:12px;">
          <p style="color:#c2410c;font-size:12px;font-family:Arial,sans-serif;margin:0 0 4px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;">Option ${i + 1}</p>
          <p style="color:#1a3d2b;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;margin:0 0 4px;">${formatWeekdayLongDateIN(opt.date)}</p>
          <p style="color:#555;font-size:13px;font-family:Arial,sans-serif;margin:0;">${opt.time}</p>
        </div>
      `
          )
          .join("")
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
            <p style="color:#777;font-size:13px;font-family:Arial,sans-serif;margin:2px 0 0;">${formatWeekdayLongDateIN(originalDate)}${originalTimeSlot ? ` · ${originalTimeSlot}` : ""}</p>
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
    ...allOptions.map((opt, i) => `Option ${i + 1}:\n${formatWeekdayLongDateIN(opt.date)}\n${opt.time}\n`),
    originalDate ? `Current Schedule: ${formatWeekdayLongDateIN(originalDate)}${originalTimeSlot ? ` (${originalTimeSlot})` : ""}\n` : "",
    "Please log in to your Patient Portal and select one of the available schedules.",
    portalLoginUrl,
    "",
    "You can review your appointment in your patient portal or call us at +91 9492068180 for any queries.",
    "",
    "─────────────────────────────────────────",
    "Dr. P. Murali Krishna — Susruta Hospital · Tirupati · +91 9492068180",
  ]
    .filter(Boolean)
    .join("\n");

  await sendMailSafely({ to, subject, html, text });
}
