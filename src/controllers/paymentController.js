const { body, param } = require('express-validator');
const { validate } = require('../middleware/validate');
const paymentService = require('../services/paymentService');
const logger = require('../utils/logger');

/**
 * POST /api/payments
 * Initiate a new payment and immediately begin processing.
 */
const createPaymentValidation = [
  body('amount')
    .isFloat({ gt: 0 })
    .withMessage('Amount must be a positive number'),
  body('currency')
    .optional()
    .isLength({ min: 3, max: 3 })
    .isAlpha()
    .toUpperCase()
    .withMessage('Currency must be a 3-letter ISO code'),
  body('description')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 }),
  body('metadata')
    .optional()
    .isObject()
    .withMessage('Metadata must be a JSON object'),
];

async function createPayment(req, res, next) {
  try {
    const { amount, currency, description, metadata } = req.body;
    const idempotencyKey = req.idempotencyKey; // set by idempotency middleware

    const { payment, isNew } = await paymentService.initiatePayment({
      amount,
      currency,
      description,
      metadata,
      idempotencyKey,
    });

    if (!isNew) {
      // Idempotent response — same key used before
      return res.status(200).json({
        message: 'Existing payment returned (idempotent)',
        payment: formatPayment(payment),
      });
    }

    // Kick off processing asynchronously so we respond quickly
    // In production this would go through a queue, but here we process inline
    paymentService.processPayment(payment.id).catch((err) => {
      logger.error('Background payment processing error', {
        paymentId: payment.id,
        error: err.message,
      });
    });

    res.status(201).json({
      message: 'Payment initiated',
      payment: formatPayment(payment),
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/payments/:id
 * Get payment details and current status.
 */
async function getPayment(req, res, next) {
  try {
    const payment = await paymentService.getPayment(req.params.id);
    res.json({ payment: formatPayment(payment) });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/payments/:id/retry
 * Manually trigger a retry for a failed payment.
 * (Useful for ops teams to unblock stuck payments)
 */
async function retryPayment(req, res, next) {
  try {
    const paymentId = req.params.id;
    const payment = await paymentService.getPayment(paymentId);

    if (payment.status !== 'FAILED' && payment.status !== 'PENDING') {
      return res.status(400).json({
        error: 'INVALID_STATE',
        message: `Cannot retry a payment in ${payment.status} status`,
      });
    }

    // Reset to PENDING and reprocess
    const updated = await paymentService.processPayment(paymentId);
    res.json({ message: 'Payment retry initiated', payment: formatPayment(updated) });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/health
 */
async function healthCheck(req, res) {
  const { gatewayCircuitBreaker } = require('../utils/circuitBreaker');
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    circuitBreaker: gatewayCircuitBreaker.getStatus(),
  });
}

function formatPayment(p) {
  return {
    id: p.id,
    amount: parseFloat(p.amount),
    currency: p.currency,
    status: p.status,
    description: p.description,
    gatewayRef: p.gateway_ref,
    failureReason: p.failure_reason,
    retryCount: p.retry_count,
    maxRetries: p.max_retries,
    nextRetryAt: p.next_retry_at,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

module.exports = {
  createPayment: [...createPaymentValidation, validate, createPayment],
  getPayment,
  retryPayment,
  healthCheck,
};
