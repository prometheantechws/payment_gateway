const { getRedisClient } = require('../config/redis');
const logger = require('./logger');

const LOCK_PREFIX = 'lock:payment:';

/**
 * Acquire a distributed lock for a payment.
 * Uses SET NX EX (atomic set-if-not-exists with expiry).
 *
 * @param {string} paymentId
 * @param {number} ttlMs - how long to hold the lock
 * @returns {string|null} lockToken if acquired, null if not
 */
async function acquireLock(paymentId, ttlMs = 30000) {
  const redis = getRedisClient();
  const key = `${LOCK_PREFIX}${paymentId}`;
  const token = `${Date.now()}-${Math.random()}`; // unique token per lock holder

  // SET key token NX PX ttlMs  — atomic, only sets if key doesn't exist
  const result = await redis.set(key, token, 'NX', 'PX', ttlMs);

  if (result === 'OK') {
    logger.debug('Lock acquired', { paymentId, ttlMs });
    return token;
  }

  logger.warn('Could not acquire lock — payment already being processed', { paymentId });
  return null;
}

/**
 * Release a lock. Only the original holder (matching token) can release it.
 * Uses a Lua script for atomic check-and-delete.
 *
 * @param {string} paymentId
 * @param {string} token - the token returned from acquireLock
 */
async function releaseLock(paymentId, token) {
  const redis = getRedisClient();
  const key = `${LOCK_PREFIX}${paymentId}`;

  // Lua: only delete if value matches our token
  const script = `
    if redis.call("GET", KEYS[1]) == ARGV[1] then
      return redis.call("DEL", KEYS[1])
    else
      return 0
    end
  `;

  const released = await redis.eval(script, 1, key, token);
  if (released === 1) {
    logger.debug('Lock released', { paymentId });
  } else {
    logger.warn('Lock release skipped — token mismatch or already expired', { paymentId });
  }
}

/**
 * Helper: run a function while holding a lock.
 * Automatically releases the lock after fn completes or throws.
 */
async function withLock(paymentId, ttlMs, fn) {
  const token = await acquireLock(paymentId, ttlMs);

  if (!token) {
    const err = new Error('Payment is already being processed');
    err.code = 'LOCK_NOT_ACQUIRED';
    throw err;
  }

  try {
    return await fn();
  } finally {
    await releaseLock(paymentId, token);
  }
}

module.exports = { acquireLock, releaseLock, withLock };
