import { pool } from "@workspace/db";

let readyPromise: Promise<void> | null = null;

export function ensurePushNotificationsTables(): Promise<void> {
  if (!readyPromise) {
    readyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id SERIAL PRIMARY KEY,
          patient_id INTEGER,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          user_agent TEXT,
          is_active BOOLEAN NOT NULL DEFAULT true,
          last_used_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS patient_id INTEGER;
        ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS user_agent TEXT;
        ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
        ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
        ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'push_subscriptions' AND column_name = 'subscriber_type'
          ) THEN
            ALTER TABLE push_subscriptions ALTER COLUMN subscriber_type DROP NOT NULL;
          END IF;
        END $$;
        UPDATE push_subscriptions SET patient_id = COALESCE(patient_id, 0) WHERE patient_id IS NULL;
        DELETE FROM push_subscriptions a
        USING push_subscriptions b
        WHERE a.id < b.id AND a.endpoint = b.endpoint;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint_unique
          ON push_subscriptions (endpoint);
        CREATE INDEX IF NOT EXISTS idx_push_subscriptions_patient_active
          ON push_subscriptions (patient_id, is_active);

        ALTER TABLE patients ADD COLUMN IF NOT EXISTS country VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS state VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS city VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS postal_code VARCHAR(20);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT true;
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS whatsapp_consent_updated_at TIMESTAMPTZ;

        CREATE TABLE IF NOT EXISTS push_broadcast_campaigns (
          id SERIAL PRIMARY KEY,
          sender_admin VARCHAR(120) NOT NULL,
          title VARCHAR(255) NOT NULL,
          message TEXT NOT NULL,
          action_url VARCHAR(500),
          recipient_type VARCHAR(32) NOT NULL,
          locations_json TEXT,
          location_filter_json TEXT,
          selected_patient_ids_json TEXT,
          channels_json TEXT NOT NULL,
          targeted_patient_count INTEGER NOT NULL DEFAULT 0,
          subscribed_device_count INTEGER NOT NULL DEFAULT 0,
          push_sent INTEGER NOT NULL DEFAULT 0,
          push_failed INTEGER NOT NULL DEFAULT 0,
          whatsapp_sent INTEGER NOT NULL DEFAULT 0,
          whatsapp_failed INTEGER NOT NULL DEFAULT 0,
          email_sent INTEGER NOT NULL DEFAULT 0,
          email_failed INTEGER NOT NULL DEFAULT 0,
          status VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
          idempotency_key VARCHAR(160) UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          completed_at TIMESTAMPTZ
        );
        ALTER TABLE push_broadcast_campaigns ADD COLUMN IF NOT EXISTS location_filter_json TEXT;
        ALTER TABLE push_broadcast_campaigns ADD COLUMN IF NOT EXISTS selected_patient_ids_json TEXT;
        CREATE INDEX IF NOT EXISTS idx_push_broadcast_campaigns_created
          ON push_broadcast_campaigns (created_at DESC);

        CREATE TABLE IF NOT EXISTS push_broadcast_deliveries (
          id SERIAL PRIMARY KEY,
          campaign_id INTEGER NOT NULL,
          patient_id INTEGER NOT NULL,
          patient_name VARCHAR(255),
          patient_email VARCHAR(255),
          patient_phone VARCHAR(32),
          location VARCHAR(120),
          channel VARCHAR(24) NOT NULL,
          subscription_id INTEGER,
          status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
          provider_message_id VARCHAR(255),
          http_status INTEGER,
          error_message TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 3,
          next_retry_at TIMESTAMPTZ,
          idempotency_key VARCHAR(220) UNIQUE,
          sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_push_broadcast_deliveries_campaign
          ON push_broadcast_deliveries (campaign_id, channel, status);
        CREATE INDEX IF NOT EXISTS idx_push_broadcast_deliveries_retry
          ON push_broadcast_deliveries (status, retry_count, next_retry_at);
      `)
      .then(() => undefined)
      .catch((err) => {
        readyPromise = null;
        throw err;
      });
  }
  return readyPromise;
}
