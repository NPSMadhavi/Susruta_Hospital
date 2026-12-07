import { boolean, index, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sql } from "drizzle-orm";
import { patientsTable } from "./patients";

export const appointmentsTable = pgTable("appointments", {
  id: serial("id").primaryKey(),
  patientName: varchar("patient_name", { length: 255 }).notNull(),
  patientPhone: varchar("patient_phone", { length: 20 }).notNull(),
  patientEmail: varchar("patient_email", { length: 255 }),
  patientId: integer("patient_id").references(() => patientsTable.id, { onDelete: "set null" }),
  date: varchar("date", { length: 10 }).notNull(),
  timeSlot: varchar("time_slot", { length: 100 }).notNull(),
  reason: text("reason"),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  notes: text("notes"),
  // Arrival + payment
  arrivedAt: timestamp("arrived_at"),
  paymentStatus: varchar("payment_status", { length: 20 }).notNull().default("unpaid"),
  paymentMode: varchar("payment_mode", { length: 10 }),
  paymentThrough: varchar("payment_through", { length: 20 }),
  paymentAmount: integer("payment_amount"),
  paidAt: timestamp("paid_at"),
  // Queue & Consultation Lifecycle
  queueEnteredAt: timestamp("queue_entered_at"),
  queuePosition: integer("queue_position"),
  sentToDoctorAt: timestamp("sent_to_doctor_at"),
  completedAt: timestamp("completed_at"),
  cancelledAt: timestamp("cancelled_at"),
  // Reschedule flow
  rescheduleDates: text("reschedule_dates"),
  rescheduleChosen: varchar("reschedule_chosen", { length: 10 }),
  // Token-Based Consultation Fields
  schedulingType: varchar("scheduling_type", { length: 20 }).notNull().default("TIME_BASED"),
  sessionName: varchar("session_name", { length: 20 }),
  tokenNumber: integer("token_number"),
  tokenStatus: varchar("token_status", { length: 20 }).notNull().default("waiting"),
  // Follow-up
  followUpDate: varchar("follow_up_date", { length: 10 }),
  followUpConfirmed: boolean("follow_up_confirmed").notNull().default(false),
  // Companion / Additional Patient Consultation linkage
  isCompanion: boolean("is_companion").notNull().default(false),
  parentAppointmentId: integer("parent_appointment_id"),
  parentOnlineAppointmentId: integer("parent_online_appointment_id"),
  deleteColumn: integer("delete_column").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  activeDateQueueIdx: index("idx_appointments_active_date_queue")
    .on(table.date, table.queuePosition, table.queueEnteredAt, table.tokenNumber)
    .where(sql`${table.deleteColumn} = 0`),
  activeCreatedIdx: index("idx_appointments_active_created")
    .on(table.createdAt)
    .where(sql`${table.deleteColumn} = 0`),
  activeStatusIdx: index("idx_appointments_active_status")
    .on(table.status)
    .where(sql`${table.deleteColumn} = 0`),
}));

export const insertAppointmentSchema = createInsertSchema(appointmentsTable).omit({ id: true, createdAt: true, deleteColumn: true });
export type InsertAppointment = z.infer<typeof insertAppointmentSchema>;
export type Appointment = typeof appointmentsTable.$inferSelect;
