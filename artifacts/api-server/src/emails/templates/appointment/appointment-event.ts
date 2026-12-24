/**
 * EMAIL TEMPLATE: Appointment Lifecycle Event Notification
 *
 * PURPOSE:
 * Notifies the patient about appointment status changes:
 * Booked, Confirmed, Cancelled, Rejected, or Rescheduled.
 *
 * TRIGGER:
 * Triggered when an appointment is confirmed, cancelled, rejected, or rescheduled
 * across Admin, In-House Admin, and Patient Portal workflows.
 *
 * WORKFLOW:
 * Appointment Lifecycle Workflow (`routes/appointments.ts`, `routes/inhouse-admin.ts`, `routes/online-appointments.ts`, `routes/patient.ts`).
 *
 * CONSULTATION TYPE:
 * Offline or Online Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * eventType
 * consultationType
 * date
 * timeSlot
 * statusLabel
 * previousDate
 * previousTimeSlot
 * instructions
 */

import { getBaseUrl } from "../../email-config";
import { emailWrapper, formatLongDateIN, sendMailSafely } from "../../email-service";
import type { EmailSendResult } from "../../email-types";

export interface AppointmentEventData {
  to: string;
  patientName: string;
  eventType:
    | "APPOINTMENT_BOOKED"
    | "APPOINTMENT_CONFIRMED"
    | "APPOINTMENT_CANCELLED"
    | "APPOINTMENT_REJECTED"
    | "APPOINTMENT_RESCHEDULED";
  consultationType: "online" | "offline";
  date: string;
  timeSlot: string;
  statusLabel: string;
  previousDate?: string | null;
  previousTimeSlot?: string | null;
  instructions?: string;
}

export async function sendAppointmentEventEmail(
  opts: AppointmentEventData
): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const typeLabel = opts.consultationType === "online" ? "Online Consultation" : "Offline Consultation";
  const isReschedule = opts.eventType === "APPOINTMENT_RESCHEDULED";

  const subjectMap: Record<AppointmentEventData["eventType"], string> = {
    APPOINTMENT_BOOKED: `Appointment Booked (${formatLongDateIN(opts.date)}) — Susruta Hospital`,
    APPOINTMENT_CONFIRMED: `Appointment Confirmed (${formatLongDateIN(opts.date)}) — Susruta Hospital`,
    APPOINTMENT_CANCELLED: `Appointment Cancelled (${formatLongDateIN(opts.date)}) — Susruta Hospital`,
    APPOINTMENT_REJECTED: `Appointment Update (${formatLongDateIN(opts.date)}) — Susruta Hospital`,
    APPOINTMENT_RESCHEDULED: `Appointment Rescheduled (${formatLongDateIN(opts.date)}) — Susruta Hospital`,
  };
  const subject = subjectMap[opts.eventType];

  const introMap: Record<AppointmentEventData["eventType"], string> = {
    APPOINTMENT_BOOKED: "Your appointment has been booked with Dr. P. Murali Krishna.",
    APPOINTMENT_CONFIRMED: "Your appointment with Dr. P. Murali Krishna has been confirmed.",
    APPOINTMENT_CANCELLED: "Your appointment with Dr. P. Murali Krishna has been cancelled.",
    APPOINTMENT_REJECTED: "Your appointment request could not be accommodated as scheduled.",
    APPOINTMENT_RESCHEDULED: "Your appointment with Dr. P. Murali Krishna has been rescheduled.",
  };

  const defaultInstructions =
    opts.eventType === "APPOINTMENT_CANCELLED" || opts.eventType === "APPOINTMENT_REJECTED"
      ? "You can book a new appointment anytime from the Patient Portal."
      : opts.consultationType === "online"
      ? "Please log in to the Patient Portal 10 minutes before your consultation to join the video call."
      : "Please arrive at the hospital 15 minutes before your scheduled session.";

  const instructions = opts.instructions || defaultInstructions;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${opts.patientName}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">${introMap[opts.eventType]}</p>

      ${isReschedule && opts.previousDate ? `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 18px;margin:0 0 16px;">
        <p style="color:#64748b;font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;margin:0 0 4px;font-family:Arial,sans-serif;">Previous Appointment</p>
        <p style="color:#334155;font-size:13.5px;margin:0;font-family:Arial,sans-serif;">${formatLongDateIN(opts.previousDate)}${opts.previousTimeSlot ? ` &middot; ${opts.previousTimeSlot}` : ""}</p>
      </div>` : ""}

      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:18px 22px;margin:0 0 20px;">
        <p style="color:#9a3412;font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.5px;margin:0 0 8px;font-family:Arial,sans-serif;">${isReschedule ? "New Appointment Details" : "Appointment Details"}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Date:</strong> ${formatLongDateIN(opts.date)}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Time / Session:</strong> ${opts.timeSlot}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Consultation Type:</strong> ${typeLabel}</p>
        <p style="color:#1e293b;font-size:14px;margin:0;font-family:Arial,sans-serif;"><strong>Status:</strong> ${opts.statusLabel}</p>
      </div>

      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">${instructions}</p>

      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            Open Patient Portal
          </a>
        </td></tr>
      </table>

      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    `Dear ${opts.patientName},`,
    "",
    introMap[opts.eventType],
    isReschedule && opts.previousDate ? `Previous Appointment: ${formatLongDateIN(opts.previousDate)} ${opts.previousTimeSlot || ""}` : "",
    `${isReschedule ? "New " : ""}Date: ${formatLongDateIN(opts.date)}`,
    `Time / Session: ${opts.timeSlot}`,
    `Consultation Type: ${typeLabel}`,
    `Status: ${opts.statusLabel}`,
    "",
    instructions,
    `Patient Portal: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}
