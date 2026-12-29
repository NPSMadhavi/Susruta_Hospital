import { pgTable, serial, integer, varchar, boolean, timestamp, text, uniqueIndex } from "drizzle-orm/pg-core";
import { patientsTable } from "./patients";
import { onlineAppointmentsTable } from "./online_appointments";

export const donationsTable = pgTable("donations", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id, { onDelete: "cascade" }),
  appointmentId: integer("appointment_id").references(() => onlineAppointmentsTable.id, { onDelete: "set null" }),
  patientCode: varchar("patient_code", { length: 10 }),
  patientName: varchar("patient_name", { length: 255 }),
  patientEmail: varchar("patient_email", { length: 255 }),
  amount: varchar("amount", { length: 20 }).notNull(),
  lastSixDigits: varchar("last_six_digits", { length: 6 }).notNull(),
  message: text("message"),
  submissionKey: varchar("submission_key", { length: 64 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  thankYouSent: boolean("thank_you_sent").notNull().default(false),
  isSeen: boolean("is_seen").notNull().default(false),
  seenAt: timestamp("seen_at", { withTimezone: true }),
  deleteColumn: integer("delete_column").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("donations_patient_submission_key_unique").on(table.patientId, table.submissionKey),
]);

export type Donation = typeof donationsTable.$inferSelect;
export type InsertDonation = typeof donationsTable.$inferInsert;
