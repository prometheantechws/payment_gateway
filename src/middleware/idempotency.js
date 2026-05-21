const { getRedisClient } = require('../config/redis');
const config = require('../config');
const logger = require('../utils/logger');

/**
 * Idempotency middleware for POST endpoints.
 *
 * If a request comes in with an Idempotency-Key header:
 * 1. Check Redis for a cached response.
 * 2. If found, return cached response immediately.
 * 3. If not found, process request and cache the response.
 *
 * This prevents duplicate operations if a client retries a request.
 */
function idempotencyMiddleware(req, res, next) {
  const idempotencyKey = req.headers['idempotency-key'];

  if (!idempotencyKey) {
    return next(); // no key — proceed normally
  }

  // Attach key to req so controllers can use it
  req.idempotencyKey = idempotencyKey;

  const cacheKey = `idempotency:${idempotencyKey}`;
  const redis = getRedisClient();

  // Check if we already processed this request
  redis.get(cacheKey).then((cached) => {
    if (cached) {
      logger.info('Idempotency cache hit — returning cached response', { idempotencyKey });
      const { statusCode, body } = JSON.parse(cached);
      return res.status(statusCode).json(body);
    }

    // Intercept response to cache it
    const originalJson = res.json.bind(res);
    res.json = async (body) => {
      // Only cache successful responses
      if (res.statusCode < 400) {
        await redis
          .set(
            cacheKey,
            JSON.stringify({ statusCode: res.statusCode, body }),
            'EX',
            config.payment.idempotencyTtlSeconds
          )
          .catch((err) => logger.warn('Failed to cache idempotency response', { error: err.message }));
      }
      return originalJson(body);
    };

    next();
  }).catch((err) => {
    // Redis down — proceed without idempotency caching
    logger.warn('Idempotency check failed — Redis unavailable', { error: err.message });
    next();
  });
}

module.exports = idempotencyMiddleware;
