import { pool } from "@workspace/db";

export async function ensureOnlineRescheduleColumns() {
  const client = await pool.connect();
  try {
    await client.query(`
      ALTER TABLE "online_appointments"
      ADD COLUMN IF NOT EXISTS "reschedule_dates" TEXT,
      ADD COLUMN IF NOT EXISTS "reschedule_chosen" VARCHAR(10),
      ADD COLUMN IF NOT EXISTS "next_notified_at" TIMESTAMP,
      ADD COLUMN IF NOT EXISTS "next_notify_ack_at" TIMESTAMP;
    `);
  } catch (err: any) {
    console.error("[migration] ensureOnlineRescheduleColumns error:", err?.message ?? err);
  } finally {
    client.release();
  }
}
