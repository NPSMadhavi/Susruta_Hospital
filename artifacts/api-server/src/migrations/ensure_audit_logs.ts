import { pool } from "@workspace/db";

/**
 * Ensures the `audit_logs` table exists in PostgreSQL with appropriate indexes.
 * Runs automatically on server startup. Non-destructive and idempotent.
 */
export async function ensureAuditLogsTable(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS "audit_logs" (
        "id" SERIAL PRIMARY KEY,
        "action" VARCHAR(100) NOT NULL,
        "admin_id" INTEGER,
        "target_type" VARCHAR(50) NOT NULL DEFAULT 'patient',
        "target_id" INTEGER,
        "status" VARCHAR(50) NOT NULL DEFAULT 'success',
        "details" JSONB DEFAULT '{}'::jsonb,
        "ip_address" VARCHAR(45),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );

      ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "status" VARCHAR(50) NOT NULL DEFAULT 'success';

      CREATE INDEX IF NOT EXISTS "idx_audit_logs_action" ON "audit_logs"("action");
      CREATE INDEX IF NOT EXISTS "idx_audit_logs_status" ON "audit_logs"("status");
      CREATE INDEX IF NOT EXISTS "idx_audit_logs_target" ON "audit_logs"("target_type", "target_id");
      CREATE INDEX IF NOT EXISTS "idx_audit_logs_created_at" ON "audit_logs"("created_at" DESC);
    `);
  } catch (err: any) {
    console.error("⚠️ Failed to ensure audit_logs table:", err?.message || err);
  } finally {
    client.release();
  }
}
