/**
 * EMAIL TEMPLATES: Patient Authentication & Account Security
 *
 * PURPOSE:
 * Handles verification magic links, password resets, profile email/phone OTPs,
 * email change security alerts, and account deletion confirmations.
 *
 * TRIGGER:
 * Triggered by patient sign-up, login, verification reminders, password reset,
 * profile updates, or account deletion completion.
 *
 * WORKFLOW:
 * Patient Auth & Profile Workflows (`routes/patient.ts`, `routes/admin.ts`, `lib/verification-reminders.ts`).
 *
 * CONSULTATION TYPE:
 * N/A (Account & Security)
 *
 * RECIPIENT:
 * Patient's registered email address.
 *
 * DYNAMIC VARIABLES:
 * name
 * verifyUrl / resetUrl
 * otp / newEmail / newPhone
 */

import { emailWrapper, sendMailSafely } from "../../email-service";

export async function sendMagicLink(opts: {
  to: string;
  name: string;
  verifyUrl: string;
  isNewAccount: boolean;
  isVerificationReminder?: boolean;
}) {
  const { to, name, verifyUrl, isNewAccount, isVerificationReminder = false } = opts;
  const isVerificationEmail = isNewAccount || isVerificationReminder;
  const subject = isVerificationReminder
    ? "Reminder: Verify your Susruta Hospital Patient Account"
    : isNewAccount
      ? "Verify your Susruta Hospital Patient Account"
      : "Your Susruta Hospital Login Link";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        ${isVerificationEmail
          ? isVerificationReminder
            ? "This is a friendly reminder to verify your email so you can access your Susruta Hospital patient portal."
            : "Welcome! Please click the button below to verify your email and activate your patient account."
          : "Click the button below to securely log in to your patient portal. This link is valid for <strong>15 minutes</strong>."}
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${verifyUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          ${isVerificationEmail ? "Verify Email &amp; Continue" : "Log In to Portal"}
        </a>
      </div>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        If you did not request this, you can safely ignore this email.<br>
        This link expires in ${isVerificationEmail ? "24 hours" : "15 minutes"} and can only be used once.
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    isVerificationEmail
      ? isVerificationReminder
        ? "This is a friendly reminder to verify your email so you can access your Susruta Hospital patient portal."
        : "Welcome! Please visit the link below to verify your email and activate your patient account."
      : "Visit the link below to securely log in to your patient portal. This link is valid for 15 minutes.",
    "",
    verifyUrl,
    "",
    "If you did not request this, please ignore this email.",
    `This link expires in ${isVerificationEmail ? "24 hours" : "15 minutes"} and can only be used once.`,
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const res = await sendMailSafely({ to, subject, html, text });
  return res.ok;
}

export async function sendPasswordResetEmail(opts: {
  to: string;
  name: string;
  resetUrl: string;
  isAdminInitiated?: boolean;
}): Promise<boolean> {
  const { to, name, resetUrl, isAdminInitiated } = opts;

  const subject = isAdminInitiated
    ? "Susruta Hospital – Reset Your Password"
    : "Reset your Susruta Hospital password";

  const bodyHtml = isAdminInitiated
    ? `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Dear <strong>${name}</strong>,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        An administrator from Susruta Hospital has initiated a password reset request for your account.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        Click the button below to securely create a new password.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${resetUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Reset My Password
        </a>
      </div>
      <p style="color:#777;font-size:13px;line-height:1.6;margin:0 0 12px;font-family:Arial,sans-serif;">
        This link is valid for <strong>1 hour</strong> and can only be used once.
      </p>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        If you did not expect this request, please contact Susruta Hospital.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        Regards,<br><strong>Susruta Hospital Team</strong>
      </p>
    </td></tr>`
    : `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 28px;font-family:Arial,sans-serif;">
        We received a request to reset your patient portal password. Click the button below to set a new password. This link is valid for <strong>1 hour</strong> and can only be used once.
      </p>
      <div style="text-align:center;margin:0 0 28px;">
        <a href="${resetUrl}" style="display:inline-block;background:#2d6a4f;color:#ffffff;text-decoration:none;padding:14px 36px;border-radius:10px;font-size:15px;font-weight:bold;font-family:Arial,sans-serif;">
          Reset Password
        </a>
      </div>
      <p style="color:#999;font-size:12px;line-height:1.6;margin:0;font-family:Arial,sans-serif;">
        If you did not request a password reset, you can safely ignore this email — your password will not change.<br>
        This link expires in 1 hour.
      </p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = isAdminInitiated
    ? [
        `Dear ${name},`,
        "",
        "An administrator from Susruta Hospital has initiated a password reset request for your account.",
        "Click the link below to securely create a new password. This link is valid for 1 hour and can only be used once.",
        "",
        resetUrl,
        "",
        "If you did not expect this request, please contact Susruta Hospital.",
        "",
        "Regards,",
        "Susruta Hospital Team",
        "",
        "─────────────────────────────────────────",
        "Susruta Hospital · Tirupati · +91 9492068180",
      ].join("\n")
    : [
        `Namaste, ${name}`,
        "",
        "We received a request to reset your patient portal password.",
        "Visit the link below to set a new password. Valid for 1 hour.",
        "",
        resetUrl,
        "",
        "If you did not request this, please ignore this email.",
        "",
        "─────────────────────────────────────────",
        "Susruta Hospital · Tirupati · +91 9492068180",
      ].join("\n");

  const res = await sendMailSafely({ to, subject, html, text });
  return res.ok;
}

export async function sendProfileEmailOtp(opts: {
  to: string;
  name: string;
  otp: string;
  newEmail: string;
}) {
  const { to, name, otp, newEmail } = opts;
  const subject = `${otp} is your Susruta Hospital email verification code`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        You recently requested to update your email address on the <strong>Susruta Hospital Patient Portal</strong> to <strong>${newEmail}</strong>. Use the 6-digit verification code below to confirm this change:
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <div style="display:inline-block;background:#f0fdf4;border:2px dashed #16a34a;color:#15803d;padding:16px 36px;border-radius:12px;font-size:32px;font-weight:900;letter-spacing:8px;font-family:monospace;">
          ${otp}
        </div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;text-align:center;">
        This code is valid for <strong>10 minutes</strong>. Do not share this code with anyone.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Security Notice:</strong> If you did not initiate this request, someone may be attempting to access your account. Please ignore this email or contact the hospital immediately.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Your Susruta Hospital verification code is: ${otp}`,
    "",
    `This code was requested to change your email address to: ${newEmail}`,
    "This code will expire in 10 minutes.",
    "",
    "If you did not request this, please ignore this email.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await sendMailSafely({ to, subject, html, text });
}

export async function sendProfilePhoneOtp(opts: {
  to: string;
  name: string;
  otp: string;
  newPhone: string;
}) {
  const { to, name, otp, newPhone } = opts;
  const subject = `${otp} is your verification code to update your phone number`;

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        You requested to update your registered contact phone number to <strong>${newPhone}</strong> on your Susruta Hospital profile. Enter the 6-digit code below to complete this update:
      </p>
      <div style="text-align:center;margin:0 0 24px;">
        <div style="display:inline-block;background:#fff7ed;border:2px dashed #ea580c;color:#c2410c;padding:16px 36px;border-radius:12px;font-size:32px;font-weight:900;letter-spacing:8px;font-family:monospace;">
          ${otp}
        </div>
      </div>
      <p style="color:#666;font-size:13px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;text-align:center;">
        This code is valid for <strong>10 minutes</strong>.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Security Notice:</strong> If you did not make this request, please contact the hospital immediately.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Your Susruta Hospital phone update verification code is: ${otp}`,
    "",
    `This code was requested to change your phone number to: ${newPhone}`,
    "This code will expire in 10 minutes.",
    "",
    "If you did not request this, please ignore this email.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await sendMailSafely({ to, subject, html, text });
}

export async function sendEmailChangeNotification(opts: {
  to: string;
  name: string;
  newEmail: string;
}) {
  const { to, name, newEmail } = opts;
  const subject = "Security Alert: Your Susruta Hospital account email was changed";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 12px;font-family:Arial,sans-serif;">Namaste, <strong>${name}</strong></p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        This is a security alert to confirm that your registered email address for your Susruta Hospital account has been changed to <strong>${newEmail}</strong>.
      </p>
      <p style="color:#555;font-size:14px;line-height:1.6;margin:0 0 20px;font-family:Arial,sans-serif;">
        Future notifications, appointments, and medical records will be sent to the new address.
      </p>
      <div style="background:#fef2f2;border-left:4px solid #ef4444;padding:12px 16px;border-radius:4px;margin-bottom:20px;">
        <p style="color:#991b1b;font-size:12px;margin:0;font-family:Arial,sans-serif;">
          <strong>Didn't make this change?</strong> Please contact Susruta Hospital support immediately at +91 9492068180 or visit our clinic.
        </p>
      </div>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    `Namaste, ${name}`,
    "",
    `Security Alert: Your Susruta Hospital account email has been updated to: ${newEmail}`,
    "",
    "If you did not authorize this change, please contact Susruta Hospital support immediately at +91 9492068180.",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  await sendMailSafely({ to, subject, html, text });
}

export async function sendAccountDeletionConfirmationEmail(opts: {
  to: string;
  name?: string;
}): Promise<boolean> {
  const { to } = opts;
  const subject = "Your Susruta Hospital Account Has Been Deleted";

  const bodyHtml = `
    <tr><td style="padding:36px 36px 24px;">
      <p style="color:#444;font-size:15px;margin:0 0 16px;font-family:Arial,sans-serif;">Dear Patient,</p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 16px;font-family:Arial,sans-serif;">
        Your account deletion request has been successfully processed.
      </p>
      <p style="color:#555;font-size:15px;line-height:1.6;margin:0 0 24px;font-family:Arial,sans-serif;">
        Your Susruta Hospital patient account has been deleted, and associated information eligible for deletion has been removed in accordance with applicable data-retention requirements.
      </p>
      <p style="color:#444;font-size:15px;margin:0 0 4px;font-family:Arial,sans-serif;">Thank you,</p>
      <p style="color:#2d6a4f;font-size:15px;font-weight:bold;margin:0;font-family:Arial,sans-serif;">Susruta Hospital Team</p>
    </td></tr>`;

  const html = emailWrapper(bodyHtml);
  const text = [
    "Dear Patient,",
    "",
    "Your account deletion request has been successfully processed.",
    "",
    "Your Susruta Hospital patient account has been deleted, and associated information eligible for deletion has been removed in accordance with applicable data-retention requirements.",
    "",
    "Thank you,",
    "Susruta Hospital Team",
    "",
    "─────────────────────────────────────────",
    "Susruta Hospital · Tirupati · +91 9492068180",
  ].join("\n");

  const res = await sendMailSafely({ to, subject, html, text });
  return res.ok;
}
