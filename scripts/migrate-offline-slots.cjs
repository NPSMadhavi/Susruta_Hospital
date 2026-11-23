const { Pool } = require('pg');
require('dotenv').config({ path: './.env' });

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://postgres:Chandra@123@localhost:5432/Susruta_db',
});

async function migrate() {
  console.log('Connecting to database...');
  await pool.query(`
    -- site_settings
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS offline_scheduling_type VARCHAR(30) NOT NULL DEFAULT 'TIME_BASED';
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_enabled BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM';
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM';
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_max_tokens INTEGER NOT NULL DEFAULT 30;
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_enabled BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM';
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM';
    ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_max_tokens INTEGER NOT NULL DEFAULT 40;

    -- custom_day_timings
    CREATE TABLE IF NOT EXISTS public.custom_day_timings (
      id SERIAL PRIMARY KEY,
      date VARCHAR(10) NOT NULL UNIQUE,
      morning_enabled BOOLEAN NOT NULL DEFAULT true,
      morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
      morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
      evening_enabled BOOLEAN NOT NULL DEFAULT true,
      evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
      evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
      slot_interval_minutes INTEGER NOT NULL DEFAULT 30,
      note TEXT,
      delete_column INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS delete_column INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS morning_max_tokens INTEGER NOT NULL DEFAULT 30;
    ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS evening_max_tokens INTEGER NOT NULL DEFAULT 40;

    -- appointments
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS delete_column INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS payment_through VARCHAR(20);
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED';
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS session_name VARCHAR(20);
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS token_number INTEGER;
    ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS token_status VARCHAR(20) NOT NULL DEFAULT 'waiting';

    -- index for efficient session queries
    CREATE INDEX IF NOT EXISTS idx_appointments_date_session_token ON public.appointments(date, session_name, token_number) WHERE delete_column = 0;
  `);

  console.log('✅ Non-destructive schema migration applied successfully!');
  await pool.end();
  process.exit(0);
}

migrate().catch(err => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});
