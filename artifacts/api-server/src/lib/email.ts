/**
 * Central Email Facade
 *
 * Re-exports the modular email system from `../emails/*` so existing
 * routes and services keep working cleanly while templates, config,
 * types, and sending logic remain separated and organized.
 */

export {
  getSmtpConfig,
  resolveSmtpConfig,
  encryptSmtpPassword,
  decryptSmtpPassword,
  getBaseUrl,
  getLogoUrl,
  getEmblemUrl,
  makeUnsubscribeToken,
  verifyUnsubscribeToken,
  type SmtpConfig,
} from "../emails/email-config";

export {
  sendMailSafely,
  sendMailStrict,
  testSmtpConnection,
  emailWrapper,
} from "../emails/email-service";

export { EMAIL_REGISTRY } from "../emails/email-registry";
export type * from "../emails/email-types";

import { sendOfflineBookingConfirmationEmail } from "../emails/templates/appointment/offline-booking-confirmation";
import { sendOnlineBookingConfirmationEmail } from "../emails/templates/appointment/online-booking-confirmation";

export { sendOfflineBookingConfirmationEmail, buildOfflineBookingConfirmationEmail } from "../emails/templates/appointment/offline-booking-confirmation";
export { sendOnlineBookingConfirmationEmail, buildOnlineBookingConfirmationEmail } from "../emails/templates/appointment/online-booking-confirmation";
export { sendAppointmentRescheduleEmail } from "../emails/templates/appointment/offline-rescheduling";
export { sendOnlineRescheduleConfirmedEmail } from "../emails/templates/appointment/online-rescheduling";
export { sendAppointmentEventEmail } from "../emails/templates/appointment/appointment-event";
export { sendDocumentOrPrescriptionEmail } from "../emails/templates/appointment/document-prescription";

export { sendAppointmentReminderEmail } from "../emails/templates/consultation/online-consultation-reminder";
export { sendOnlineNextNotifyEmail, sendOnlineCustomNotifyEmail } from "../emails/templates/consultation/online-next-notify";
export {
  sendSlotAvailabilityUpdateBroadcastEmail,
  sendGeneralBlockedDatesEmail,
  sendAffectedBlockedDateEmail,
  sendGeneralTimingUpdatedEmail,
  sendAffectedTimingUpdatedEmail,
  sendGeneralSessionBlockedEmail,
} from "../emails/templates/consultation/schedule-updates";

export { sendPaymentEventEmail, sendDonationThankYou } from "../emails/templates/payment/payment-confirmation";

export {
  sendMagicLink,
  sendPasswordResetEmail,
  sendProfileEmailOtp,
  sendProfilePhoneOtp,
  sendEmailChangeNotification,
  sendAccountDeletionConfirmationEmail,
} from "../emails/templates/auth/patient-auth-emails";

export { sendSubscriptionConfirmation, sendBroadcastEmail } from "../emails/templates/newsletter/subscriber-emails";

/**
 * Dispatches the appropriate booking confirmation email (Offline or Online)
 * based on `opts.type`.
 */
export async function sendAppointmentAckEmail(opts: {
  to: string;
  patientName: string;
  type: "offline" | "online";
  date: string;
  timeSlot?: string;
  slotStartTime?: string;
  slotEndTime?: string;
  reason?: string;
}) {
  if (opts.type === "online") {
    return sendOnlineBookingConfirmationEmail({
      to: opts.to,
      patientName: opts.patientName,
      date: opts.date,
      slotStartTime: opts.slotStartTime,
      slotEndTime: opts.slotEndTime,
      timeSlot: opts.timeSlot,
      reason: opts.reason,
    });
  }
  return sendOfflineBookingConfirmationEmail({
    to: opts.to,
    patientName: opts.patientName,
    date: opts.date,
    timeSlot: opts.timeSlot,
    reason: opts.reason,
  });
}
