/**
 * EMAIL TEMPLATE: Online Consultation "You're Next!" Notification
 *
 * PURPOSE:
 * Alerts the patient that their online video consultation is coming up next
 * so they can get ready and stay available in the Patient Portal.
 *
 * TRIGGER:
 * Triggered when Admin clicks "Next Notify" or "Re-Notify" on an eligible
 * pending online consultation scheduled for today.
 *
 * WORKFLOW:
 * Admin Online Queue Next-Notify Workflow (`routes/online-appointments.ts`).
 *
 * CONSULTATION TYPE:
 * Online Consultation
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * patientName
 * doctorName
 * date
 * startTime
 * endTime
 */

import {
  emailWrapper,
  escapeHtml,
  formatTime12Hour,
  formatWeekdayLongDateIN,
  sendMailSafely,
} from "../../email-service";
import type { EmailSendResult } from "../../email-types";

export interface OnlineNextNotifyData {
  to: string;
  patientName: string;
  doctorName: string;
  date: string;
  startTime: string;
  endTime: string;
}

export async function sendOnlineNextNotifyEmail(
  opts: OnlineNextNotifyData
): Promise<EmailSendResult> {
  const safePatient = escapeHtml(opts.patientName || "Patient");
  const safeDoctor = escapeHtml(opts.doctorName || "Dr. P. Murali Krishna");
  const formattedDate = formatWeekdayLongDateIN(opts.date);
  const formattedTime =
    opts.startTime && opts.endTime
      ? `${formatTime12Hour(opts.startTime)} – ${formatTime12Hour(opts.endTime)} IST`
      : "";
  const subject = "You're Next! – Get Ready for Your Online Consultation";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 28px;">
      <h2 style="color:#111827;font-size:20px;font-weight:bold;margin:0 0 16px;font-family:Arial,sans-serif;">You're Next!</h2>
      <p style="color:#444;font-size:15px;margin:0 0 14px;font-family:Arial,sans-serif;">Dear <strong>${safePatient}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 14px;font-family:Arial,sans-serif;">
        Your online consultation with <strong>${safeDoctor}</strong> is coming up next.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 18px;font-family:Arial,sans-serif;">
        Please get ready and stay available in the patient portal.
      </p>
      <p style="color:#444;font-size:15px;line-height:1.6;margin:0 0 10px;font-family:Arial,sans-serif;">
        <strong>Date:</strong> ${escapeHtml(formattedDate)}
      </p>
      ${formattedTime ? `<p style="color:#444;font-size:15px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">
        <strong>Time:</strong> ${escapeHtml(formattedTime)}
      </p>` : ""}
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        Thank you,<br/>
        <strong>Susruta Hospital</strong>
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    "You're Next!",
    "",
    `Dear ${opts.patientName || "Patient"},`,
    "",
    `Your online consultation with ${opts.doctorName || "Dr. P. Murali Krishna"} is coming up next.`,
    "",
    "Please get ready and stay available in the patient portal.",
    "",
    `Date: ${formattedDate}`,
    formattedTime ? `Time: ${formattedTime}` : "",
    "",
    "Thank you,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({
    to: opts.to,
    subject,
    html,
    text,
  });
}

export interface OnlineCustomNotifyData {
  to: string;
  patientName: string;
  doctorName: string;
  date: string;
  startTime: string;
  endTime: string;
  customMessage: string;
}

export async function sendOnlineCustomNotifyEmail(
  opts: OnlineCustomNotifyData
): Promise<EmailSendResult> {
  const safePatient = escapeHtml(opts.patientName || "Patient");
  const safeDoctor = escapeHtml(opts.doctorName || "Dr. P. Murali Krishna");
  const safeMessage = escapeHtml(opts.customMessage.trim()).replace(/\n/g, "<br/>");
  const formattedDate = formatWeekdayLongDateIN(opts.date);
  const formattedTime =
    opts.startTime && opts.endTime
      ? `${formatTime12Hour(opts.startTime)} – ${formatTime12Hour(opts.endTime)} IST`
      : "";
  const subject = "Susruta Hospital – Online Consultation Update";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 28px;">
      <h2 style="color:#111827;font-size:20px;font-weight:bold;margin:0 0 16px;font-family:Arial,sans-serif;">Online Consultation Update</h2>
      <p style="color:#444;font-size:15px;margin:0 0 14px;font-family:Arial,sans-serif;">Dear <strong>${safePatient}</strong>,</p>
      <div style="margin:0 0 18px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;">
        <p style="color:#374151;font-size:15px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">${safeMessage}</p>
      </div>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0 0 6px;font-family:Arial,sans-serif;">
        <strong>Doctor:</strong> ${safeDoctor}
      </p>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0 0 6px;font-family:Arial,sans-serif;">
        <strong>Date:</strong> ${escapeHtml(formattedDate)}
      </p>
      ${formattedTime ? `<p style="color:#444;font-size:14px;line-height:1.6;margin:0 0 22px;font-family:Arial,sans-serif;">
        <strong>Time:</strong> ${escapeHtml(formattedTime)}
      </p>` : ""}
      <p style="color:#444;font-size:14px;line-height:1.6;margin:16px 0 0;font-family:Arial,sans-serif;">
        Thank you,<br/>
        <strong>Susruta Hospital</strong>
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    "Online Consultation Update",
    "",
    `Dear ${opts.patientName || "Patient"},`,
    "",
    opts.customMessage.trim(),
    "",
    `Doctor: ${opts.doctorName || "Dr. P. Murali Krishna"}`,
    `Date: ${formattedDate}`,
    formattedTime ? `Time: ${formattedTime}` : "",
    "",
    "Thank you,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({
    to: opts.to,
    subject,
    html,
    text,
  });
}
