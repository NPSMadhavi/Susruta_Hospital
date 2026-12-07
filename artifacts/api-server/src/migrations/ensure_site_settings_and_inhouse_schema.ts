import { pool } from "@workspace/db";

let ensurePromise: Promise<void> | null = null;

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS public.site_settings (
    id SERIAL PRIMARY KEY,
    testimonials_enabled BOOLEAN NOT NULL DEFAULT true,
    appointment_booking_enabled BOOLEAN NOT NULL DEFAULT true,
    clinic_phone1 VARCHAR(20) NOT NULL DEFAULT '9492068180',
    clinic_phone2 VARCHAR(20),
    clinic_email VARCHAR(255),
    clinic_address TEXT NOT NULL DEFAULT '119, Ramulavari North Mada Street, Tirupati - 517 507',
    working_hours VARCHAR(255),
    smtp_host VARCHAR(255),
    smtp_port INTEGER DEFAULT 587,
    smtp_user VARCHAR(255),
    smtp_pass VARCHAR(255),
    smtp_secure BOOLEAN NOT NULL DEFAULT false,
    smtp_from_name VARCHAR(255) NOT NULL DEFAULT 'Susruta Hospital',
    smtp_from_email VARCHAR(255) NOT NULL DEFAULT 'noreply@susrutahospital.com',
    smtp_subscriber_from VARCHAR(255) NOT NULL DEFAULT 'updates@susrutahospital.com',
    doctor_password_hash VARCHAR(255),
    pharmacy_password_hash VARCHAR(255),
    inhouse_admin_password_hash VARCHAR(255),
    phonepe_qr_object_path VARCHAR(500),
    meeting_link TEXT,
    patient_id_prefix VARCHAR(10) NOT NULL DEFAULT 'A',
    patient_id_current_number INTEGER NOT NULL DEFAULT 0,
    offline_scheduling_type VARCHAR(30) NOT NULL DEFAULT 'TIME_BASED',
    time_morning_enabled BOOLEAN NOT NULL DEFAULT true,
    time_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
    time_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
    time_evening_enabled BOOLEAN NOT NULL DEFAULT true,
    time_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
    time_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
    time_slot_interval_minutes INTEGER NOT NULL DEFAULT 15,
    token_morning_enabled BOOLEAN NOT NULL DEFAULT true,
    token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
    token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
    token_morning_max_tokens INTEGER NOT NULL DEFAULT 30,
    token_evening_enabled BOOLEAN NOT NULL DEFAULT true,
    token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
    token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
    token_evening_max_tokens INTEGER NOT NULL DEFAULT 40,
    online_scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED',
    online_token_morning_enabled BOOLEAN NOT NULL DEFAULT true,
    online_token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
    online_token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
    online_token_morning_max_tokens INTEGER NOT NULL DEFAULT 30,
    online_token_evening_enabled BOOLEAN NOT NULL DEFAULT true,
    online_token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
    online_token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
    online_token_evening_max_tokens INTEGER NOT NULL DEFAULT 40,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS testimonials_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS appointment_booking_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS clinic_phone1 VARCHAR(20) NOT NULL DEFAULT '9492068180'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS clinic_phone2 VARCHAR(20)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS clinic_email VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS clinic_address TEXT NOT NULL DEFAULT '119, Ramulavari North Mada Street, Tirupati - 517 507'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS working_hours VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_host VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_port INTEGER DEFAULT 587`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_user VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_pass VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_secure BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_from_name VARCHAR(255) NOT NULL DEFAULT 'Susruta Hospital'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_from_email VARCHAR(255) NOT NULL DEFAULT 'noreply@susrutahospital.com'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS smtp_subscriber_from VARCHAR(255) NOT NULL DEFAULT 'updates@susrutahospital.com'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS doctor_password_hash VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS pharmacy_password_hash VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS inhouse_admin_password_hash VARCHAR(255)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS phonepe_qr_object_path VARCHAR(500)`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS meeting_link TEXT`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS patient_id_prefix VARCHAR(10) NOT NULL DEFAULT 'A'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS patient_id_current_number INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS offline_scheduling_type VARCHAR(30) NOT NULL DEFAULT 'TIME_BASED'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_slot_interval_minutes INTEGER NOT NULL DEFAULT 15`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_max_tokens INTEGER NOT NULL DEFAULT 30`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_max_tokens INTEGER NOT NULL DEFAULT 40`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_max_tokens INTEGER NOT NULL DEFAULT 30`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_enabled BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM'`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_max_tokens INTEGER NOT NULL DEFAULT 40`,
  `ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NOT NULL DEFAULT NOW()`,
  `DO $$
  BEGIN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'site_settings'
        AND column_name = 'patient_id_prefix'
        AND character_maximum_length IS NOT NULL
        AND character_maximum_length < 10
    ) THEN
      ALTER TABLE public.site_settings ALTER COLUMN patient_id_prefix TYPE VARCHAR(10);
    END IF;
  END $$`,
  `CREATE TABLE IF NOT EXISTS public.inhouse_admin_sessions (
    id SERIAL PRIMARY KEY,
    session_token VARCHAR(128) NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL
  )`,
];

/**
 * Ensures all `site_settings` columns expected by Drizzle (`siteSettingsTable`)
 * and the `inhouse_admin_sessions` table exist in PostgreSQL.
 * Each statement runs independently so one failure cannot block other columns.
 * Non-destructive, idempotent, and safe to run on production databases.
 */
export async function ensureSiteSettingsAndInhouseSchema(): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = runEnsure().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  return ensurePromise;
}

async function runEnsure(): Promise<void> {
  const client = await pool.connect();
  let lastError: any = null;
  try {
    for (const stmt of SCHEMA_STATEMENTS) {
      try {
        await client.query(stmt);
      } catch (err: any) {
        lastError = err;
        console.error("[migration] ensureSiteSettingsAndInhouseSchema statement error:", err?.message ?? err);
      }
    }
    if (lastError) {
      throw lastError;
    }
  } finally {
    client.release();
  }
}
