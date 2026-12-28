import { pgTable, serial, integer, varchar, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const whatsappNotificationsTable = pgTable("whatsapp_notifications", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id"),
  appointmentId: integer("appointment_id"),
  appointmentType: varchar("appointment_type", { length: 20 }),
  eventType: varchar("event_type", { length: 64 }).notNull(),
  recipientPhone: varchar("recipient_phone", { length: 32 }).notNull(),
  chatId: varchar("chat_id", { length: 64 }),
  messagePreview: text("message_preview").notNull(),
  messageBody: text("message_body"),
  status: varchar("status", { length: 24 }).notNull().default("PENDING"), // PENDING | PROCESSING | SENT | FAILED | SKIPPED
  httpStatus: integer("http_status"),
  messageId: varchar("message_id", { length: 255 }),
  errorMessage: text("error_message"),
  retryCount: integer("retry_count").notNull().default(0),
  maxRetries: integer("max_retries").notNull().default(3),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
  dedupeKey: varchar("dedupe_key", { length: 220 }).unique(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const whatsappSettingsTable = pgTable("whatsapp_settings", {
  id: serial("id").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  otpEnabled: boolean("otp_enabled").notNull().default(true),
  appointmentsEnabled: boolean("appointments_enabled").notNull().default(true),
  remindersEnabled: boolean("reminders_enabled").notNull().default(true),
  paymentsEnabled: boolean("payments_enabled").notNull().default(true),
  consultationsEnabled: boolean("consultations_enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type WhatsappNotification = typeof whatsappNotificationsTable.$inferSelect;
export type InsertWhatsappNotification = typeof whatsappNotificationsTable.$inferInsert;
export type WhatsappSettings = typeof whatsappSettingsTable.$inferSelect;
