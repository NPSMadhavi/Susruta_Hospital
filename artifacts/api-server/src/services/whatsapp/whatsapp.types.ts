export type WhatsAppEventType =
  | "LOGIN_OTP"
  | "APPOINTMENT_BOOKED"
  | "APPOINTMENT_CONFIRMED"
  | "APPOINTMENT_RESCHEDULED"
  | "APPOINTMENT_CANCELLED"
  | "APPOINTMENT_REMINDER_24H"
  | "APPOINTMENT_REMINDER_2H"
  | "TOKEN_ASSIGNED"
  | "PAYMENT_SUCCESS"
  | "PAYMENT_FAILED"
  | "PAYMENT_PENDING"
  | "REFUND_INITIATED"
  | "REFUND_COMPLETED"
  | "CONSULTATION_COMPLETED"
  | "PRESCRIPTION_GENERATED"
  | "PRESCRIPTION_AVAILABLE"
  | "FOLLOWUP_RECOMMENDED"
  | "FOLLOWUP_REMINDER"
  | "TEST_CONNECTION";

export type WhatsAppDeliveryStatus =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "FAILED"
  | "SKIPPED";

export type WhatsAppEventCategory =
  | "otp"
  | "appointments"
  | "reminders"
  | "payments"
  | "consultations"
  | "test";

export interface SendWhatsAppNotificationInput {
  event: WhatsAppEventType;
  patientId?: number | null;
  recipientPhone?: string | null;
  appointmentId?: number | null;
  appointmentType?: "offline" | "online" | null;
  dedupeKey?: string | null;
  skipConsentCheck?: boolean;
  data?: Record<string, any>;
}

export interface SendWhatsAppNotificationResult {
  id?: number;
  status: WhatsAppDeliveryStatus;
  httpStatus?: number | null;
  messageId?: string | null;
  chatId?: string;
  error?: string;
  deduped?: boolean;
  skippedReason?: string;
}
