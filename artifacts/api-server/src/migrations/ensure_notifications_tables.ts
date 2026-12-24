import { pool } from "@workspace/db";

let readyPromise: Promise<void> | null = null;

export function ensureNotificationsTables(): Promise<void> {
  if (!readyPromise) {
    readyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS patient_notifications (
          id SERIAL PRIMARY KEY,
          patient_id INTEGER NOT NULL,
          appointment_id INTEGER,
          appointment_type VARCHAR(20),
          notification_type VARCHAR(60) NOT NULL,
          title VARCHAR(255) NOT NULL,
          message TEXT NOT NULL,
          related_entity VARCHAR(60),
          nav_target VARCHAR(255),
          is_read BOOLEAN NOT NULL DEFAULT false,
          read_at TIMESTAMPTZ,
          dedupe_key VARCHAR(160) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_patient_notifications_patient_created
          ON patient_notifications (patient_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_patient_notifications_patient_unread
          ON patient_notifications (patient_id, is_read);

        CREATE TABLE IF NOT EXISTS appointment_reminders (
          id SERIAL PRIMARY KEY,
          patient_id INTEGER NOT NULL,
          appointment_id INTEGER NOT NULL,
          appointment_type VARCHAR(20) NOT NULL,
          scheduling_type VARCHAR(20) NOT NULL DEFAULT 'SLOT_BASED',
          interval_type VARCHAR(10) NOT NULL,
          scheduled_at TIMESTAMPTZ NOT NULL,
          appointment_start_at TIMESTAMPTZ NOT NULL,
          status VARCHAR(30) NOT NULL DEFAULT 'pending',
          email_status VARCHAR(30) NOT NULL DEFAULT 'pending',
          in_app_status VARCHAR(30) NOT NULL DEFAULT 'pending',
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          sent_at TIMESTAMPTZ,
          idempotency_key VARCHAR(160) NOT NULL UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_appointment_reminders_due
          ON appointment_reminders (status, scheduled_at);
        CREATE INDEX IF NOT EXISTS idx_appointment_reminders_appt
          ON appointment_reminders (appointment_type, appointment_id, status);

        CREATE TABLE IF NOT EXISTS notification_deliveries (
          id SERIAL PRIMARY KEY,
          patient_id INTEGER,
          recipient_email VARCHAR(255) NOT NULL,
          event_type VARCHAR(60) NOT NULL,
          subject VARCHAR(255) NOT NULL,
          payload_json TEXT,
          status VARCHAR(30) NOT NULL DEFAULT 'pending',
          retry_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          dedupe_key VARCHAR(200) UNIQUE,
          sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_notification_deliveries_retry
          ON notification_deliveries (status, retry_count, updated_at);
      `)
      .then(() => undefined)
      .catch((err) => {
        readyPromise = null;
        throw err;
      });
  }
  return readyPromise;
}
