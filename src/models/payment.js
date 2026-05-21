const { query, getClient } = require('../config/database');
const logger = require('../utils/logger');

const PAYMENT_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
};

/**
 * Valid state transitions.
 * Prevents illegal status jumps (e.g. SUCCESS → FAILED).
 */
const VALID_TRANSITIONS = {
  PENDING: ['PROCESSING', 'FAILED'],
  PROCESSING: ['SUCCESS', 'FAILED', 'PENDING'], // back to PENDING for retry
  SUCCESS: [],   // terminal
  FAILED: [],    // terminal
};

function canTransition(from, to) {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

async function create(paymentData) {
  const {
    id, amount, currency = 'INR', description,
    metadata, maxRetries, idempotencyKey,
  } = paymentData;

  const result = await query(
    `INSERT INTO payments
       (id, amount, currency, description, metadata, max_retries, idempotency_key, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING')
     RETURNING *`,
    [id, amount, currency, description, JSON.stringify(metadata || {}), maxRetries, idempotencyKey]
  );

  logger.info('Payment created', { paymentId: id, amount, currency });
  return result.rows[0];
}

async function findById(id) {
  const result = await query('SELECT * FROM payments WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function findByIdempotencyKey(key) {
  const result = await query(
    'SELECT * FROM payments WHERE idempotency_key = $1',
    [key]
  );
  return result.rows[0] || null;
}

/**
 * Update payment status with state-machine validation.
 * Uses optimistic locking (checks current status in WHERE clause).
 */
async function updateStatus(id, newStatus, extras = {}) {
  const payment = await findById(id);

  if (!payment) {
    throw new Error(`Payment not found: ${id}`);
  }

  if (!canTransition(payment.status, newStatus)) {
    logger.warn('Invalid status transition attempted', {
      paymentId: id,
      from: payment.status,
      to: newStatus,
    });
    throw new Error(
      `Invalid status transition: ${payment.status} → ${newStatus}`
    );
  }

  const {
    gatewayRef, failureReason, retryCount, nextRetryAt,
  } = extras;

  const result = await query(
    `UPDATE payments
     SET status         = $1,
         gateway_ref    = COALESCE($2, gateway_ref),
         failure_reason = COALESCE($3, failure_reason),
         retry_count    = COALESCE($4, retry_count),
         next_retry_at  = $5
     WHERE id = $6 AND status = $7
     RETURNING *`,
    [newStatus, gatewayRef, failureReason, retryCount, nextRetryAt, id, payment.status]
  );

  if (result.rowCount === 0) {
    // Another process changed the status — optimistic lock conflict
    throw new Error('Payment status was changed concurrently, please retry');
  }

  logger.info('Payment status updated', {
    paymentId: id,
    from: payment.status,
    to: newStatus,
    ...extras,
  });

  return result.rows[0];
}

/**
 * Find payments that are due for retry.
 */
async function findPendingRetries() {
  const result = await query(
    `SELECT * FROM payments
     WHERE status = 'PENDING'
       AND retry_count > 0
       AND next_retry_at <= NOW()
     ORDER BY next_retry_at ASC
     LIMIT 50`
  );
  return result.rows;
}

module.exports = {
  PAYMENT_STATUS,
  canTransition,
  create,
  findById,
  findByIdempotencyKey,
  updateStatus,
  findPendingRetries,
};
