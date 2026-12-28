import { pool } from "@workspace/db";

let readyPromise: Promise<void> | null = null;

export function ensureWhatsAppTables(): Promise<void> {
  if (!readyPromise) {
    readyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS whatsapp_notifications (
          id SERIAL PRIMARY KEY,
          patient_id INTEGER,
          appointment_id INTEGER,
          appointment_type VARCHAR(20),
          event_type VARCHAR(64) NOT NULL,
          recipient_phone VARCHAR(32) NOT NULL,
          chat_id VARCHAR(64),
          message_preview TEXT NOT NULL,
          message_body TEXT,
          status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
          http_status INTEGER,
          message_id VARCHAR(255),
          error_message TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 3,
          next_retry_at TIMESTAMPTZ,
          dedupe_key VARCHAR(220) UNIQUE,
          sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_whatsapp_notifications_status_retry
          ON whatsapp_notifications (status, retry_count, next_retry_at);
        CREATE INDEX IF NOT EXISTS idx_whatsapp_notifications_patient_created
          ON whatsapp_notifications (patient_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_whatsapp_notifications_event_created
          ON whatsapp_notifications (event_type, created_at DESC);

        CREATE TABLE IF NOT EXISTS whatsapp_settings (
          id SERIAL PRIMARY KEY,
          enabled BOOLEAN NOT NULL DEFAULT true,
          otp_enabled BOOLEAN NOT NULL DEFAULT true,
          appointments_enabled BOOLEAN NOT NULL DEFAULT true,
          reminders_enabled BOOLEAN NOT NULL DEFAULT true,
          payments_enabled BOOLEAN NOT NULL DEFAULT true,
          consultations_enabled BOOLEAN NOT NULL DEFAULT true,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        INSERT INTO whatsapp_settings (enabled, otp_enabled, appointments_enabled, reminders_enabled, payments_enabled, consultations_enabled)
        SELECT true, true, true, true, true, true
        WHERE NOT EXISTS (SELECT 1 FROM whatsapp_settings);

        ALTER TABLE patients ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT true;
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS whatsapp_consent_updated_at TIMESTAMPTZ;
      `)
      .then(() => undefined)
      .catch((err) => {
        readyPromise = null;
        throw err;
      });
  }
  return readyPromise;
}
