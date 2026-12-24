import type Mail from "nodemailer/lib/mailer";

export interface EmailSendResult {
  ok: boolean;
  error?: string;
  subject: string;
}

export interface EmailTemplateContent {
  subject: string;
  html: string;
  text: string;
}

export interface EmailSendOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  fromName?: string;
  fromEmail?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: Mail.Attachment[];
}

export type EmailRegistryKey =
  | "OFFLINE_BOOKING_CONFIRMATION"
  | "ONLINE_BOOKING_CONFIRMATION"
  | "OFFLINE_RESCHEDULING"
  | "ONLINE_RESCHEDULING"
  | "APPOINTMENT_EVENT"
  | "DOCUMENT_OR_PRESCRIPTION"
  | "ONLINE_CONSULTATION_REMINDER"
  | "ONLINE_NEXT_NOTIFY"
  | "SLOT_AVAILABILITY_BROADCAST"
  | "SCHEDULE_UPDATES"
  | "PAYMENT_CONFIRMATION"
  | "DONATION_THANK_YOU"
  | "PATIENT_MAGIC_LINK"
  | "PATIENT_PASSWORD_RESET"
  | "PATIENT_PROFILE_OTP"
  | "PATIENT_EMAIL_CHANGE"
  | "PATIENT_ACCOUNT_DELETION"
  | "SUBSCRIBER_CONFIRMATION"
  | "SUBSCRIBER_BROADCAST";

export interface EmailRegistryEntry {
  key: EmailRegistryKey;
  name: string;
  purpose: string;
  trigger: string;
  recipient: string;
  consultationType: "Offline" | "Online" | "Both" | "N/A";
  category: "appointment" | "consultation" | "payment" | "auth" | "newsletter";
  templateFile: string;
}
