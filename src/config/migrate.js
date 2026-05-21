/**
 * Simple migration runner.
 * Run with: node src/config/migrate.js
 */

require('dotenv').config();
const { pool } = require('./database');
const logger = require('../utils/logger');

const migrations = [
  `
  CREATE TABLE IF NOT EXISTS payments (
    id             UUID PRIMARY KEY,
    amount         NUMERIC(12, 2)   NOT NULL,
    currency       VARCHAR(3)       NOT NULL DEFAULT 'INR',
    status         VARCHAR(20)      NOT NULL DEFAULT 'PENDING',
    description    TEXT,
    metadata       JSONB,
    retry_count    INT              NOT NULL DEFAULT 0,
    max_retries    INT              NOT NULL DEFAULT 3,
    next_retry_at  TIMESTAMPTZ,
    gateway_ref    VARCHAR(255),
    failure_reason TEXT,
    idempotency_key VARCHAR(255)    UNIQUE,
    created_at     TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ      NOT NULL DEFAULT NOW()
  );
  `,

  `
  CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
  CREATE INDEX IF NOT EXISTS idx_payments_idempotency_key ON payments(idempotency_key);
  CREATE INDEX IF NOT EXISTS idx_payments_next_retry_at ON payments(next_retry_at);
  `,

  `
  CREATE TABLE IF NOT EXISTS webhook_events (
    id           UUID PRIMARY KEY,
    payment_id   UUID         NOT NULL REFERENCES payments(id),
    event_type   VARCHAR(50)  NOT NULL,
    payload      JSONB        NOT NULL,
    processed    BOOLEAN      NOT NULL DEFAULT FALSE,
    processed_at TIMESTAMPTZ,
    source       VARCHAR(100),
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
  );
  `,

  `
  CREATE INDEX IF NOT EXISTS idx_webhook_payment_id ON webhook_events(payment_id);
  CREATE INDEX IF NOT EXISTS idx_webhook_event_type ON webhook_events(event_type);
  `,

  // Auto-update updated_at on payments
  `
  CREATE OR REPLACE FUNCTION update_updated_at()
  RETURNS TRIGGER AS $$
  BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;
  `,

  `
  DROP TRIGGER IF EXISTS payments_updated_at ON payments;
  CREATE TRIGGER payments_updated_at
    BEFORE UPDATE ON payments
    FOR EACH ROW EXECUTE FUNCTION update_updated_at();
  `,
];

async function runMigrations() {
  logger.info('Running database migrations...');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    for (let i = 0; i < migrations.length; i++) {
      logger.info(`Running migration step ${i + 1}/${migrations.length}`);
      await client.query(migrations[i]);
    }

    await client.query('COMMIT');
    logger.info('All migrations completed successfully');
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Migration failed, rolled back', { error: err.message });
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

runMigrations().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
