const config = require('../config');
const logger = require('../utils/logger');
const { gatewayCircuitBreaker } = require('../utils/circuitBreaker');

/**
 * Simulates an external payment gateway with realistic behavior:
 * - Random success / failure / delay / timeout
 * - Occasionally takes longer than expected (slow response)
 */

const GATEWAY_OUTCOMES = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  TIMEOUT: 'timeout',
  DECLINE: 'decline',
};

function pickOutcome() {
  const rand = Math.random();
  if (rand < 0.65) return GATEWAY_OUTCOMES.SUCCESS;
  if (rand < 0.80) return GATEWAY_OUTCOMES.FAILURE;
  if (rand < 0.90) return GATEWAY_OUTCOMES.TIMEOUT;
  return GATEWAY_OUTCOMES.DECLINE;
}

function randomDelay(minMs, maxMs) {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulate an API call to the external gateway.
 * @param {Object} payment - payment record
 * @returns {Object} { success, gatewayRef, reason }
 */
async function charge(payment) {
  return gatewayCircuitBreaker.call(async () => {
    const outcome = pickOutcome();
    const delay = randomDelay(200, 800);

    logger.info('Calling external gateway', {
      paymentId: payment.id,
      amount: payment.amount,
      currency: payment.currency,
      simulatedOutcome: outcome,
    });

    // Simulate network delay
    await sleep(delay);

    if (outcome === GATEWAY_OUTCOMES.TIMEOUT) {
      // Simulate a request that takes longer than allowed
      await sleep(config.payment.gatewayTimeoutMs + 100);
      // If we reach here, timeout wasn't caught — throw anyway
      throw Object.assign(new Error('Gateway request timed out'), { code: 'GATEWAY_TIMEOUT' });
    }

    if (outcome === GATEWAY_OUTCOMES.FAILURE) {
      throw Object.assign(new Error('Gateway internal error'), { code: 'GATEWAY_ERROR' });
    }

    if (outcome === GATEWAY_OUTCOMES.DECLINE) {
      // Declined payments should NOT be retried — it's a card/business decision
      const err = new Error('Payment declined by issuer');
      err.code = 'PAYMENT_DECLINED';
      err.permanent = true; // signal: don't retry
      throw err;
    }

    // SUCCESS
    const gatewayRef = `GW-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    logger.info('Gateway charge successful', { paymentId: payment.id, gatewayRef });

    return {
      success: true,
      gatewayRef,
    };
  });
}

/**
 * Wrap charge() with a timeout so we don't wait forever.
 */
async function chargeWithTimeout(payment) {
  const timeoutMs = config.payment.gatewayTimeoutMs;

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      const err = new Error(`Gateway did not respond within ${timeoutMs}ms`);
      err.code = 'GATEWAY_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([charge(payment), timeoutPromise]);
}

module.exports = { chargeWithTimeout };
