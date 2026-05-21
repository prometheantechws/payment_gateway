const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const logger = require('../utils/logger');
const Payment = require('../models/payment');
const { chargeWithTimeout } = require('./gatewayService');
const { withLock } = require('../utils/lock');
const { addToRetryQueue } = require('../queues/paymentQueue');

/**
 * Calculate next retry time using exponential backoff.
 * Attempt 1: 1s, Attempt 2: 2s, Attempt 3: 4s, ...
 *
 * @param {number} retryCount - how many retries have happened
 * @param {number} baseDelayMs
 * @returns {Date}
 */
function calculateNextRetryAt(retryCount, baseDelayMs = config.payment.baseRetryDelayMs) {
  const delayMs = baseDelayMs * Math.pow(2, retryCount - 1);
  // Add a small random jitter (±10%) to spread out retries
  const jitter = delayMs * 0.1 * (Math.random() * 2 - 1);
  return new Date(Date.now() + delayMs + jitter);
}

/**
 * Initiate a new payment.
 * Idempotency is enforced: same idempotency key returns existing payment.
 */
async function initiatePayment({ amount, currency, description, metadata, idempotencyKey }) {
  // 1. Check idempotency — return existing payment if key already used
  if (idempotencyKey) {
    const existing = await Payment.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      logger.info('Returning existing payment for idempotency key', {
        idempotencyKey,
        paymentId: existing.id,
      });
      return { payment: existing, isNew: false };
    }
  }

  // 2. Create payment record
  const payment = await Payment.create({
    id: uuidv4(),
    amount,
    currency: currency || 'INR',
    description,
    metadata,
    maxRetries: config.payment.maxRetries,
    idempotencyKey,
  });

  logger.info('Payment initiated', { paymentId: payment.id, amount, currency });

  return { payment, isNew: true };
}

/**
 * Process a payment through the gateway.
 * Uses a distributed lock to prevent concurrent processing of the same payment.
 */
async function processPayment(paymentId) {
  return withLock(paymentId, config.payment.lockTtlMs, async () => {
    const payment = await Payment.findById(paymentId);

    if (!payment) {
      throw Object.assign(new Error('Payment not found'), { code: 'NOT_FOUND' });
    }

    // Guard: only process PENDING payments
    if (payment.status !== Payment.PAYMENT_STATUS.PENDING) {
      logger.warn('Attempted to process non-pending payment', {
        paymentId,
        status: payment.status,
      });
      return payment;
    }

    // Move to PROCESSING
    await Payment.updateStatus(paymentId, Payment.PAYMENT_STATUS.PROCESSING);

    try {
      const result = await chargeWithTimeout(payment);

      // Gateway success
      const updated = await Payment.updateStatus(paymentId, Payment.PAYMENT_STATUS.SUCCESS, {
        gatewayRef: result.gatewayRef,
      });

      logger.info('Payment completed successfully', {
        paymentId,
        gatewayRef: result.gatewayRef,
      });

      return updated;
    } catch (err) {
      logger.warn('Gateway call failed', {
        paymentId,
        error: err.message,
        code: err.code,
        isPermanent: err.permanent,
      });

      // Permanent failures (declined) should not retry
      if (err.permanent) {
        await Payment.updateStatus(paymentId, Payment.PAYMENT_STATUS.FAILED, {
          failureReason: err.message,
        });
        return Payment.findById(paymentId);
      }

      // Check if we can retry
      const retriesUsed = payment.retry_count;
      const maxRetries = payment.max_retries;

      if (retriesUsed < maxRetries) {
        const newRetryCount = retriesUsed + 1;
        const nextRetryAt = calculateNextRetryAt(newRetryCount);

        await Payment.updateStatus(paymentId, Payment.PAYMENT_STATUS.PENDING, {
          retryCount: newRetryCount,
          nextRetryAt,
          failureReason: err.message,
        });

        logger.info('Payment scheduled for retry', {
          paymentId,
          attempt: newRetryCount,
          nextRetryAt,
        });

        // Enqueue for async retry
        await addToRetryQueue(paymentId, newRetryCount, nextRetryAt);

        return Payment.findById(paymentId);
      }

      // Exhausted all retries — mark as FAILED
      await Payment.updateStatus(paymentId, Payment.PAYMENT_STATUS.FAILED, {
        failureReason: `Max retries (${maxRetries}) exhausted. Last error: ${err.message}`,
        retryCount: retriesUsed,
      });

      logger.error('Payment permanently failed — retries exhausted', {
        paymentId,
        retries: retriesUsed,
      });

      return Payment.findById(paymentId);
    }
  });
}

/**
 * Get payment details by ID.
 */
async function getPayment(paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) {
    const err = new Error('Payment not found');
    err.code = 'NOT_FOUND';
    throw err;
  }
  return payment;
}

module.exports = { initiatePayment, processPayment, getPayment, calculateNextRetryAt };
