import { pgTable, serial, integer, text, varchar, timestamp, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { patientsTable } from "./patients";

export const patientDocumentsTable = pgTable("patient_documents", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  objectPath: text("object_path").notNull(),
  contentType: varchar("content_type", { length: 100 }).notNull(),
  size: integer("size").notNull(),
  deleteColumn: integer("delete_column").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  activePatientIdx: index("idx_patient_documents_active_patient")
    .on(table.patientId, table.createdAt)
    .where(sql`${table.deleteColumn} = 0`),
}));

export type PatientDocument = typeof patientDocumentsTable.$inferSelect;
export type InsertPatientDocument = typeof patientDocumentsTable.$inferInsert;
