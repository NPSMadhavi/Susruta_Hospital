/**
 * EMAIL TEMPLATES: Consultation Schedule & Availability Updates
 *
 * PURPOSE:
 * Notifies patients about doctor slot availability updates, blocked dates,
 * blocked sessions, and consultation timing changes.
 *
 * TRIGGER:
 * Triggered when Admin creates/updates consultation slots, blocks dates/sessions,
 * or updates consultation timings.
 *
 * WORKFLOW:
 * Schedule & Availability Management (`routes/online-slots.ts`, `lib/notification-service.ts`).
 *
 * CONSULTATION TYPE:
 * Offline or Online Consultation
 *
 * RECIPIENT:
 * Registered patients (broadcast or affected patients).
 *
 * DYNAMIC VARIABLES:
 * date / dates
 * type / consultationType
 * morningSession / eveningSession / startTime / endTime
 * previousTiming / newTiming / updatedTiming
 * reason
 */

import { db, patientsTable } from "@workspace/db";
import { getBaseUrl, getSmtpConfig, buildTransport, logoAttachments, senderStr } from "../../email-config";
import { emailWrapper, formatLongDateIN, formatWeekdayLongDateIN, sendMailSafely } from "../../email-service";
import type { EmailSendResult } from "../../email-types";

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

    const formattedDate = formatWeekdayLongDateIN(details.date);
    const isOffline = details.type === "offline";
    const subject = `📅 Doctor Availability Update: ${isOffline ? "Offline Consultation" : "Online Video Call"} Slots (${formattedDate})`;

    const sessionText = isOffline
      ? `
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0 0 8px 0; font-size: 14px; font-weight: bold; color: #1e293b;">Consultation Timings for ${formattedDate}:</p>
          <ul style="margin: 0; padding-left: 20px; color: #334155; font-size: 14px;">
            <li><strong>Morning Session:</strong> ${details.morningSession || "Closed"}</li>
            <li><strong>Evening Session:</strong> ${details.eveningSession || "Closed"}</li>
            ${details.intervalMinutes ? `<li><strong>Slot Interval:</strong> ${details.intervalMinutes} mins</li>` : ""}
            ${details.note ? `<li><strong>Note:</strong> ${details.note}</li>` : ""}
          </ul>
        </div>
      `
      : `
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; margin: 16px 0;">
          <p style="margin: 0 0 8px 0; font-size: 14px; font-weight: bold; color: #1e293b;">Online Consultation Session for ${formattedDate}:</p>
          <ul style="margin: 0; padding-left: 20px; color: #334155; font-size: 14px;">
            <li><strong>Session Hours:</strong> ${details.startTime || ""} – ${details.endTime || ""} IST</li>
            ${details.intervalMinutes ? `<li><strong>Slot Duration:</strong> ${details.intervalMinutes} mins</li>` : ""}
          </ul>
        </div>
      `;

    const bodyHtml = `
      <tr><td style="padding: 36px;">
        <h2 style="color: #1a3d2b; font-size: 20px; margin: 0 0 12px; font-family: Arial, sans-serif;">Doctor Consultation Schedule Update</h2>
        <p style="color: #444; font-size: 14px; line-height: 1.6; margin: 0 0 16px; font-family: Arial, sans-serif;">Dear Patient,</p>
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

export async function sendGeneralBlockedDatesEmail(opts: {
  to: string;
  patientName?: string;
  dates: string[];
  reason?: string;
}): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const formattedDates = opts.dates.map(formatLongDateIN);
  const datesLabel = formattedDates.join(", ");
  const subject = `Important Update – Appointment Date${opts.dates.length > 1 ? "s" : ""} Blocked (${datesLabel})`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">
        Please be informed that Susruta Hospital has blocked the appointment date${opts.dates.length > 1 ? "s" : ""} <strong>${datesLabel}</strong> due to changes in the hospital consultation schedule.
      </p>
      ${opts.reason ? `<p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;"><strong>Reason:</strong> ${opts.reason}</p>` : ""}
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">Appointments cannot be booked for ${opts.dates.length > 1 ? "these dates" : "this date"}.</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">Please check the Patient Portal for currently available appointment dates and consultation sessions.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            Open Patient Portal
          </a>
        </td></tr>
      </table>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">Thank you for your understanding.</p>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    "Dear Patient,",
    "",
    `Please be informed that Susruta Hospital has blocked the appointment date${opts.dates.length > 1 ? "s" : ""} ${datesLabel} due to changes in the hospital consultation schedule.`,
    opts.reason ? `Reason: ${opts.reason}` : "",
    "",
    `Appointments cannot be booked for ${opts.dates.length > 1 ? "these dates" : "this date"}.`,
    `Please check the Patient Portal for currently available appointment dates and consultation sessions: ${portalUrl}`,
    "",
    "Thank you for your understanding.",
    "",
    "Regards,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}

export async function sendAffectedBlockedDateEmail(opts: {
  to: string;
  patientName?: string;
  date: string;
  timeSlot: string;
  consultationType: "online" | "offline";
}): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const subject = "Action Required – Please Reschedule Your Appointment";
  const formattedDate = formatLongDateIN(opts.date);
  const typeLabel = opts.consultationType === "online" ? "Online" : "Offline";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 18px;font-family:Arial,sans-serif;">
        Your existing appointment at Susruta Hospital is affected by a change in the hospital consultation schedule.
      </p>
      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:18px 22px;margin:0 0 20px;">
        <p style="color:#9a3412;font-size:12px;font-weight:bold;text-transform:uppercase;margin:0 0 8px;font-family:Arial,sans-serif;">Your Original Appointment</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;">&bull; Date: <strong>${formattedDate}</strong></p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;">&bull; Time: <strong>${opts.timeSlot}</strong></p>
        <p style="color:#1e293b;font-size:14px;margin:0;font-family:Arial,sans-serif;">&bull; Consultation: <strong>${typeLabel}</strong></p>
      </div>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">
        <strong>Reason:</strong> The hospital has blocked this appointment date.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">
        Please log in to your Patient Portal and select another available appointment date and consultation session.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            Reschedule My Appointment
          </a>
        </td></tr>
      </table>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">We apologize for the inconvenience.</p>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    "Dear Patient,",
    "",
    "Your existing appointment at Susruta Hospital is affected by a change in the hospital consultation schedule.",
    "",
    "Your Original Appointment:",
    `- Date: ${formattedDate}`,
    `- Time: ${opts.timeSlot}`,
    `- Consultation: ${typeLabel}`,
    "",
    "Reason: The hospital has blocked this appointment date.",
    "",
    "Please log in to your Patient Portal and select another available appointment date and consultation session.",
    `Reschedule My Appointment: ${portalUrl}`,
    "",
    "We apologize for the inconvenience.",
    "",
    "Regards,",
    "Susruta Hospital",
  ].join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}

export async function sendGeneralTimingUpdatedEmail(opts: {
  to: string;
  date: string;
  previousTiming: string;
  newTiming: string;
  affectedSessions?: string;
}): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const subject = "Susruta Hospital – Consultation Timing Updated";
  const formattedDate = formatLongDateIN(opts.date);

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 18px;font-family:Arial,sans-serif;">
        Susruta Hospital has updated its consultation timings for <strong>${formattedDate}</strong>. Please check the latest available consultation schedule before booking your appointment.
      </p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px 22px;margin:0 0 20px;">
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Date:</strong> ${formattedDate}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>Previous Timing:</strong> ${opts.previousTiming}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 6px;font-family:Arial,sans-serif;"><strong>New Timing:</strong> ${opts.newTiming}</p>
        ${opts.affectedSessions ? `<p style="color:#1e293b;font-size:14px;margin:0;font-family:Arial,sans-serif;"><strong>Updated Session(s):</strong> ${opts.affectedSessions}</p>` : ""}
      </div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            Check Patient Portal
          </a>
        </td></tr>
      </table>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    "Dear Patient,",
    "",
    `Susruta Hospital has updated its consultation timings for ${formattedDate}. Please check the latest available consultation schedule before booking your appointment.`,
    "",
    `Date: ${formattedDate}`,
    `Previous Timing: ${opts.previousTiming}`,
    `New Timing: ${opts.newTiming}`,
    opts.affectedSessions ? `Updated Session(s): ${opts.affectedSessions}` : "",
    "",
    `Patient Portal: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}

export async function sendAffectedTimingUpdatedEmail(opts: {
  to: string;
  date: string;
  originalSession: string;
  originalTimeSlot: string;
  updatedTiming: string;
  reason: string;
}): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const subject = "Action Required – Your Appointment Timing Is Affected";
  const formattedDate = formatLongDateIN(opts.date);

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 18px;font-family:Arial,sans-serif;">
        Your existing appointment at Susruta Hospital conflicts with an updated consultation schedule.
      </p>
      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:18px 22px;margin:0 0 20px;">
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;"><strong>Original Date:</strong> ${formattedDate}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;"><strong>Original Session:</strong> ${opts.originalSession}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;"><strong>Original Time:</strong> ${opts.originalTimeSlot}</p>
        <p style="color:#1e293b;font-size:14px;margin:0 0 4px;font-family:Arial,sans-serif;"><strong>Updated Timing:</strong> ${opts.updatedTiming}</p>
        <p style="color:#1e293b;font-size:14px;margin:0;font-family:Arial,sans-serif;"><strong>Reason:</strong> ${opts.reason}</p>
      </div>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">
        Please log in to your Patient Portal and reschedule your appointment to another available date or consultation session.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            Reschedule My Appointment
          </a>
        </td></tr>
      </table>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    "Dear Patient,",
    "",
    "Your existing appointment at Susruta Hospital conflicts with an updated consultation schedule.",
    `Original Date: ${formattedDate}`,
    `Original Session: ${opts.originalSession}`,
    `Original Time: ${opts.originalTimeSlot}`,
    `Updated Timing: ${opts.updatedTiming}`,
    `Reason: ${opts.reason}`,
    "",
    `Please reschedule your appointment in the Patient Portal: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ].join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}

export async function sendGeneralSessionBlockedEmail(opts: {
  to: string;
  date: string;
  sessionName: string;
  blockedTiming: string;
}): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const formattedDate = formatLongDateIN(opts.date);
  const subject = `Important Update – ${opts.sessionName} Session Blocked (${formattedDate})`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 18px;font-family:Arial,sans-serif;">
        Please be informed that Susruta Hospital has blocked the <strong>${opts.sessionName}</strong> consultation session (<strong>${opts.blockedTiming}</strong>) on <strong>${formattedDate}</strong>.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">
        Please check the Patient Portal for other available consultation sessions and dates.
      </p>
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
    "Dear Patient,",
    "",
    `Please be informed that Susruta Hospital has blocked the ${opts.sessionName} consultation session (${opts.blockedTiming}) on ${formattedDate}.`,
    `Please check the Patient Portal for other available consultation sessions and dates: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ].join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}
