const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://postgres:Chandra@123@localhost:5432/Susruta_db',
});

async function migrateOnlineSlots() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    console.log('Migrating site_settings for Online Dual Scheduling...');
    await client.query(`
      ALTER TABLE site_settings
      ADD COLUMN IF NOT EXISTS online_scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED',
      ADD COLUMN IF NOT EXISTS online_token_morning_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS online_token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
      ADD COLUMN IF NOT EXISTS online_token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
      ADD COLUMN IF NOT EXISTS online_token_morning_max_tokens INTEGER NOT NULL DEFAULT 30,
      ADD COLUMN IF NOT EXISTS online_token_evening_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS online_token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
      ADD COLUMN IF NOT EXISTS online_token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
      ADD COLUMN IF NOT EXISTS online_token_evening_max_tokens INTEGER NOT NULL DEFAULT 40;
    `);

    console.log('Migrating online_slot_sessions for Dual Scheduling...');
    await client.query(`
      ALTER TABLE online_slot_sessions
      ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED',
      ADD COLUMN IF NOT EXISTS session_name VARCHAR(10),
      ADD COLUMN IF NOT EXISTS max_tokens INTEGER;
    `);

    console.log('Migrating online_appointments for Dual Scheduling...');
    await client.query(`
      ALTER TABLE online_appointments
      ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED',
      ADD COLUMN IF NOT EXISTS session_name VARCHAR(10),
      ADD COLUMN IF NOT EXISTS token_number INTEGER,
      ADD COLUMN IF NOT EXISTS token_status VARCHAR(20) NOT NULL DEFAULT 'waiting';

      ALTER TABLE online_appointments
      ALTER COLUMN slot_id DROP NOT NULL;
    `);

    await client.query('COMMIT');
    console.log('Online dual scheduling migration completed successfully!');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Migration failed:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

migrateOnlineSlots();
