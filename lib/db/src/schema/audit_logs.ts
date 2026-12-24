import { pgTable, serial, varchar, timestamp, integer, jsonb } from "drizzle-orm/pg-core";

export const auditLogsTable = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  action: varchar("action", { length: 100 }).notNull(),
  module: varchar("module", { length: 80 }).notNull().default("general"),
  portal: varchar("portal", { length: 60 }).notNull().default("System"),
  actorId: integer("actor_id"),
  actorName: varchar("actor_name", { length: 255 }),
  actorRole: varchar("actor_role", { length: 60 }),
  adminId: integer("admin_id"),
  targetType: varchar("target_type", { length: 50 }).notNull().default("patient"),
  targetId: integer("target_id"),
  entityLabel: varchar("entity_label", { length: 255 }),
  status: varchar("status", { length: 50 }).notNull().default("success"),
  changes: jsonb("changes").$type<Record<string, { old: any; new: any }>>().default({}),
  details: jsonb("details").$type<Record<string, any>>().default({}),
  ipAddress: varchar("ip_address", { length: 45 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AuditLog = typeof auditLogsTable.$inferSelect;
export type InsertAuditLog = typeof auditLogsTable.$inferInsert;
