import { pool } from "@workspace/db";

let readyPromise: Promise<void> | null = null;

export function ensureAdminNotificationsTable(): Promise<void> {
  if (!readyPromise) {
    readyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS admin_notifications (
          id SERIAL PRIMARY KEY,
          target_role VARCHAR(32) NOT NULL DEFAULT 'admin',
          title VARCHAR(255) NOT NULL,
          description TEXT NOT NULL,
          category VARCHAR(48) NOT NULL DEFAULT 'system',
          reference_label VARCHAR(80),
          nav_target VARCHAR(255) NOT NULL DEFAULT '/admin/appointments',
          is_read BOOLEAN NOT NULL DEFAULT false,
          read_at TIMESTAMPTZ,
          dedupe_key VARCHAR(180) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS target_role VARCHAR(32) NOT NULL DEFAULT 'admin';
        ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS reference_label VARCHAR(80);
        ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(180) UNIQUE;
        CREATE INDEX IF NOT EXISTS idx_admin_notifications_role_created
          ON admin_notifications (target_role, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_admin_notifications_role_unread
          ON admin_notifications (target_role, is_read);
      `)
      .then(() => undefined)
      .catch((err) => {
        readyPromise = null;
        throw err;
      });
  }
  return readyPromise;
}
