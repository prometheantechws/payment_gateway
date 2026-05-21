const { query } = require('../config/database');
const logger = require('../utils/logger');

async function create(eventData) {
  const { id, paymentId, eventType, payload, source } = eventData;

  const result = await query(
    `INSERT INTO webhook_events (id, payment_id, event_type, payload, source)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [id, paymentId, eventType, JSON.stringify(payload), source]
  );

  logger.info('Webhook event recorded', { eventId: id, paymentId, eventType });
  return result.rows[0];
}

async function markProcessed(id) {
  const result = await query(
    `UPDATE webhook_events
     SET processed = TRUE, processed_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  return result.rows[0];
}

async function findByPaymentId(paymentId) {
  const result = await query(
    `SELECT * FROM webhook_events
     WHERE payment_id = $1
     ORDER BY created_at DESC`,
    [paymentId]
  );
  return result.rows;
}

/**
 * Check if an identical webhook event was already received.
 * Deduplication: same payment + same event type + same payload hash.
 */
async function isDuplicate(paymentId, eventType, payload) {
  const result = await query(
    `SELECT id FROM webhook_events
     WHERE payment_id = $1
       AND event_type = $2
       AND payload = $3::jsonb
     LIMIT 1`,
    [paymentId, eventType, JSON.stringify(payload)]
  );
  return result.rows.length > 0;
}

module.exports = { create, markProcessed, findByPaymentId, isDuplicate };
