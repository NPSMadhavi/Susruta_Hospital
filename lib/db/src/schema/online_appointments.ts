import { pgTable, serial, integer, text, timestamp, json, varchar, boolean } from "drizzle-orm/pg-core";
import { onlineSlotsTable } from "./online_slots";
import { patientsTable } from "./patients";

export type DocumentFile = { name: string; objectPath: string; contentType: string; size: number };

export const onlineAppointmentsTable = pgTable("online_appointments", {
  id: serial("id").primaryKey(),
  slotId: integer("slot_id").notNull().references(() => onlineSlotsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  reason: text("reason"),
  // Array of { name, objectPath, contentType, size }
  documents: json("documents").$type<DocumentFile[]>().notNull().default([]),
  meetingLink: text("meeting_link"),
  // pending | confirmed | completed | cancelled | reschedule_proposed
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  // Dual scheduling support (TIME_BASED vs TOKEN_BASED)
  schedulingType: varchar("scheduling_type", { length: 20 }).notNull().default("TIME_BASED"),
  sessionName: varchar("session_name", { length: 10 }), // "morning" | "evening"
  tokenNumber: integer("token_number"),
  tokenStatus: varchar("token_status", { length: 20 }).notNull().default("waiting"), // "waiting" | "called" | "skipped" | "completed"
  // Join meeting control — admin enables when doctor is ready
  joinEnabled: boolean("join_enabled").notNull().default(false),
  joinEnabledAt: timestamp("join_enabled_at"),
  // Set when patient clicks "Join" — confirms they entered the call
  patientJoinedAt: timestamp("patient_joined_at"),
  // LiveKit room name (created when admin enables join)
  livekitRoomName: varchar("livekit_room_name", { length: 255 }),
  // Pre-generated guest token for caregiver sharing
  guestToken: text("guest_token"),
  // Reschedule flow
  rescheduleDates: text("reschedule_dates"),
  rescheduleChosen: varchar("reschedule_chosen", { length: 10 }),
  // Next Notify tracking
  nextNotifiedAt: timestamp("next_notified_at"),
  nextNotifyAckAt: timestamp("next_notify_ack_at"),
  deleteColumn: integer("delete_column").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type OnlineAppointment = typeof onlineAppointmentsTable.$inferSelect;
