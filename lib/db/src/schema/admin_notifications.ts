import { pgTable, serial, varchar, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const adminNotificationsTable = pgTable("admin_notifications", {
  id: serial("id").primaryKey(),
  targetRole: varchar("target_role", { length: 32 }).notNull().default("admin"),
  title: varchar("title", { length: 255 }).notNull(),
  description: text("description").notNull(),
  category: varchar("category", { length: 48 }).notNull().default("system"), // appointment | payment | system
  referenceLabel: varchar("reference_label", { length: 80 }),
  navTarget: varchar("nav_target", { length: 255 }).notNull().default("/admin/appointments"),
  isRead: boolean("is_read").notNull().default(false),
  readAt: timestamp("read_at", { withTimezone: true }),
  dedupeKey: varchar("dedupe_key", { length: 180 }).unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AdminNotification = typeof adminNotificationsTable.$inferSelect;
export type InsertAdminNotification = typeof adminNotificationsTable.$inferInsert;
