import { boolean, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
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
  deleteColumn: integer("delete_column").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertAppointmentSchema = createInsertSchema(appointmentsTable).omit({ id: true, createdAt: true, deleteColumn: true });
export type InsertAppointment = z.infer<typeof insertAppointmentSchema>;
export type Appointment = typeof appointmentsTable.$inferSelect;
