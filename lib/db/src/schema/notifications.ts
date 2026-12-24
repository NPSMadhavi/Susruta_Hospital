import { pgTable, serial, integer, varchar, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const patientNotificationsTable = pgTable("patient_notifications", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull(),
  appointmentId: integer("appointment_id"),
  appointmentType: varchar("appointment_type", { length: 20 }),
  notificationType: varchar("notification_type", { length: 60 }).notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  message: text("message").notNull(),
  relatedEntity: varchar("related_entity", { length: 60 }),
  navTarget: varchar("nav_target", { length: 255 }),
  isRead: boolean("is_read").notNull().default(false),
  readAt: timestamp("read_at", { withTimezone: true }),
  dedupeKey: varchar("dedupe_key", { length: 160 }).unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appointmentRemindersTable = pgTable("appointment_reminders", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull(),
  appointmentId: integer("appointment_id").notNull(),
  appointmentType: varchar("appointment_type", { length: 20 }).notNull(),
  schedulingType: varchar("scheduling_type", { length: 20 }).notNull().default("SLOT_BASED"),
  intervalType: varchar("interval_type", { length: 10 }).notNull(),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  appointmentStartAt: timestamp("appointment_start_at", { withTimezone: true }).notNull(),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  emailStatus: varchar("email_status", { length: 30 }).notNull().default("pending"),
  inAppStatus: varchar("in_app_status", { length: 30 }).notNull().default("pending"),
  retryCount: integer("retry_count").notNull().default(0),
  lastError: text("last_error"),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationDeliveriesTable = pgTable("notification_deliveries", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id"),
  recipientEmail: varchar("recipient_email", { length: 255 }).notNull(),
  eventType: varchar("event_type", { length: 60 }).notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  payloadJson: text("payload_json"),
  status: varchar("status", { length: 30 }).notNull().default("pending"), // pending | sent | failed | skipped
  retryCount: integer("retry_count").notNull().default(0),
  lastError: text("last_error"),
  dedupeKey: varchar("dedupe_key", { length: 200 }).unique(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type PatientNotification = typeof patientNotificationsTable.$inferSelect;
export type InsertPatientNotification = typeof patientNotificationsTable.$inferInsert;
export type AppointmentReminder = typeof appointmentRemindersTable.$inferSelect;
export type InsertAppointmentReminder = typeof appointmentRemindersTable.$inferInsert;
export type NotificationDelivery = typeof notificationDeliveriesTable.$inferSelect;
export type InsertNotificationDelivery = typeof notificationDeliveriesTable.$inferInsert;
