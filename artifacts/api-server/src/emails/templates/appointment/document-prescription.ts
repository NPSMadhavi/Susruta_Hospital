/**
 * EMAIL TEMPLATE: Prescription & Consultation Documents Available
 *
 * PURPOSE:
 * Notifies the patient when a new prescription or consultation document
 * has been uploaded and is ready to view in their Patient Portal.
 *
 * TRIGGER:
 * Triggered when Admin or Doctor uploads a prescription or document.
 *
 * WORKFLOW:
 * Prescription & Document Upload Workflow (`routes/appointments.ts`, `routes/doctor.ts`, `routes/online-appointments.ts`).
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
 * date
 * consultationType
 */

import { getBaseUrl } from "../../email-config";
import { emailWrapper, formatLongDateIN, sendMailSafely } from "../../email-service";
import type { EmailSendResult } from "../../email-types";

export interface DocumentOrPrescriptionData {
  to: string;
  patientName: string;
  eventType: "PRESCRIPTION_UPLOADED" | "CONSULTATION_DOCUMENTS_AVAILABLE";
  date?: string;
  consultationType: "online" | "offline";
}

export async function sendDocumentOrPrescriptionEmail(
  opts: DocumentOrPrescriptionData
): Promise<EmailSendResult> {
  const portalUrl = `${getBaseUrl()}/portal/dashboard`;
  const isRx = opts.eventType === "PRESCRIPTION_UPLOADED";
  const subject = isRx
    ? "New Prescription Available — Susruta Hospital"
    : "Consultation Documents Available — Susruta Hospital";

  const intro = isRx
    ? "Your prescription from Dr. P. Murali Krishna is now available in your Patient Portal."
    : "New consultation documents have been uploaded to your Patient Portal.";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${opts.patientName}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">${intro}</p>
      ${opts.date ? `<p style="color:#1e293b;font-size:14px;margin:0 0 20px;font-family:Arial,sans-serif;"><strong>Consultation:</strong> ${opts.consultationType === "online" ? "Online" : "Offline"} &middot; ${formatLongDateIN(opts.date)}</p>` : ""}
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">
        <tr><td align="center" bgcolor="#D95B2F" style="border-radius:10px;">
          <a href="${portalUrl}" target="_blank" style="display:inline-block;padding:12px 24px;color:#ffffff;font-family:Arial,sans-serif;font-size:14px;font-weight:bold;text-decoration:none;border-radius:10px;">
            ${isRx ? "View Prescription" : "View Documents"}
          </a>
        </td></tr>
      </table>
      <p style="color:#444;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">Regards,<br/><strong>Susruta Hospital</strong></p>
    </td></tr>`;

  const text = [
    `Dear ${opts.patientName},`,
    "",
    intro,
    opts.date ? `Consultation: ${opts.consultationType === "online" ? "Online" : "Offline"} (${formatLongDateIN(opts.date)})` : "",
    `Patient Portal: ${portalUrl}`,
    "",
    "Regards,",
    "Susruta Hospital",
  ]
    .filter(Boolean)
    .join("\n");

  return sendMailSafely({ to: opts.to, subject, html: emailWrapper(bodyHtml), text });
}
