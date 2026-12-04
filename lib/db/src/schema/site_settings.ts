import { pgTable, serial, text, boolean, timestamp, varchar, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const siteSettingsTable = pgTable("site_settings", {
  id: serial("id").primaryKey(),
  testimonialsEnabled: boolean("testimonials_enabled").notNull().default(true),
  appointmentBookingEnabled: boolean("appointment_booking_enabled").notNull().default(true),
  clinicPhone1: varchar("clinic_phone1", { length: 20 }).notNull().default("9492068180"),
  clinicPhone2: varchar("clinic_phone2", { length: 20 }),
  clinicEmail: varchar("clinic_email", { length: 255 }),
  clinicAddress: text("clinic_address").notNull().default("119, Ramulavari North Mada Street, Tirupati - 517 507"),
  workingHours: varchar("working_hours", { length: 255 }),
  // SMTP Settings
  smtpHost: varchar("smtp_host", { length: 255 }),
  smtpPort: integer("smtp_port").default(587),
  smtpUser: varchar("smtp_user", { length: 255 }),
  smtpPass: varchar("smtp_pass", { length: 255 }),
  smtpSecure: boolean("smtp_secure").notNull().default(false),
  smtpFromName: varchar("smtp_from_name", { length: 255 }).notNull().default("Susruta Hospital"),
  smtpFromEmail: varchar("smtp_from_email", { length: 255 }).notNull().default("noreply@susrutahospital.com"),
  smtpSubscriberFrom: varchar("smtp_subscriber_from", { length: 255 }).notNull().default("updates@susrutahospital.com"),
  // Doctor portal password (hashed with bcrypt)
  doctorPasswordHash: varchar("doctor_password_hash", { length: 255 }),
  // Pharmacy portal password (hashed with bcrypt)
  pharmacyPasswordHash: varchar("pharmacy_password_hash", { length: 255 }),
  // In-House Admin portal password (hashed with bcrypt)
  inhouseAdminPasswordHash: varchar("inhouse_admin_password_hash", { length: 255 }),
  // PhonePe QR code (object storage path)
  phonepeQrObjectPath: varchar("phonepe_qr_object_path", { length: 500 }),
  // Online consultation meeting link (global, all patients share)
  meetingLink: text("meeting_link"),
  // Patient ID counter: prefix letter(s) + counter number (e.g. A001..A999, AA01..AA99)
  patientIdPrefix: varchar("patient_id_prefix", { length: 10 }).notNull().default("A"),
  patientIdCurrentNumber: integer("patient_id_current_number").notNull().default(0),
  // Offline Scheduling Configuration (TIME_BASED vs TOKEN_BASED)
  offlineSchedulingType: varchar("offline_scheduling_type", { length: 30 }).notNull().default("TIME_BASED"),
  timeMorningEnabled: boolean("time_morning_enabled").notNull().default(true),
  timeMorningStart: varchar("time_morning_start", { length: 10 }).notNull().default("10:00 AM"),
  timeMorningEnd: varchar("time_morning_end", { length: 10 }).notNull().default("01:30 PM"),
  timeEveningEnabled: boolean("time_evening_enabled").notNull().default(true),
  timeEveningStart: varchar("time_evening_start", { length: 10 }).notNull().default("06:00 PM"),
  timeEveningEnd: varchar("time_evening_end", { length: 10 }).notNull().default("10:00 PM"),
  timeSlotIntervalMinutes: integer("time_slot_interval_minutes").notNull().default(15),
  tokenMorningEnabled: boolean("token_morning_enabled").notNull().default(true),
  tokenMorningStart: varchar("token_morning_start", { length: 10 }).notNull().default("10:00 AM"),
  tokenMorningEnd: varchar("token_morning_end", { length: 10 }).notNull().default("01:30 PM"),
  tokenMorningMaxTokens: integer("token_morning_max_tokens").notNull().default(30),
  tokenEveningEnabled: boolean("token_evening_enabled").notNull().default(true),
  tokenEveningStart: varchar("token_evening_start", { length: 10 }).notNull().default("06:00 PM"),
  tokenEveningEnd: varchar("token_evening_end", { length: 10 }).notNull().default("10:00 PM"),
  tokenEveningMaxTokens: integer("token_evening_max_tokens").notNull().default(40),
  // Online Scheduling Configuration (TIME_BASED vs TOKEN_BASED)
  onlineSchedulingType: varchar("online_scheduling_type", { length: 20 }).notNull().default("TIME_BASED"),
  onlineTokenMorningEnabled: boolean("online_token_morning_enabled").notNull().default(true),
  onlineTokenMorningStart: varchar("online_token_morning_start", { length: 10 }).notNull().default("10:00 AM"),
  onlineTokenMorningEnd: varchar("online_token_morning_end", { length: 10 }).notNull().default("01:30 PM"),
  onlineTokenMorningMaxTokens: integer("online_token_morning_max_tokens").notNull().default(30),
  onlineTokenEveningEnabled: boolean("online_token_evening_enabled").notNull().default(true),
  onlineTokenEveningStart: varchar("online_token_evening_start", { length: 10 }).notNull().default("06:00 PM"),
  onlineTokenEveningEnd: varchar("online_token_evening_end", { length: 10 }).notNull().default("10:00 PM"),
  onlineTokenEveningMaxTokens: integer("online_token_evening_max_tokens").notNull().default(40),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertSiteSettingsSchema = createInsertSchema(siteSettingsTable).omit({ id: true, updatedAt: true });
export type InsertSiteSettings = z.infer<typeof insertSiteSettingsSchema>;
export type SiteSettings = typeof siteSettingsTable.$inferSelect;
