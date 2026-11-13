import { pgTable, serial, varchar, timestamp, integer, jsonb } from "drizzle-orm/pg-core";

export const auditLogsTable = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  action: varchar("action", { length: 100 }).notNull(),
  adminId: integer("admin_id"),
  targetType: varchar("target_type", { length: 50 }).notNull().default("patient"),
  targetId: integer("target_id"),
  status: varchar("status", { length: 50 }).notNull().default("success"),
  details: jsonb("details").$type<Record<string, any>>().default({}),
  ipAddress: varchar("ip_address", { length: 45 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AuditLog = typeof auditLogsTable.$inferSelect;
export type InsertAuditLog = typeof auditLogsTable.$inferInsert;
