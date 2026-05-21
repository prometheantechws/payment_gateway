require('dotenv').config();

const config = {
  port: process.env.PORT || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',

  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME || 'payment_gateway',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'admin',
    max: 10, // max connections in pool
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
  },

  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    lazyConnect: true,
  },

  payment: {
    maxRetries: parseInt(process.env.MAX_RETRIES) || 3,
    baseRetryDelayMs: parseInt(process.env.BASE_RETRY_DELAY_MS) || 1000,
    idempotencyTtlSeconds: 86400, // 24 hours
    lockTtlMs: 30000,             // 30 seconds
    gatewayTimeoutMs: parseInt(process.env.GATEWAY_TIMEOUT_MS) || 5000,
  },

  circuitBreaker: {
    failureThreshold: parseInt(process.env.CB_FAILURE_THRESHOLD) || 5,
    recoveryTimeMs: parseInt(process.env.CB_RECOVERY_TIME_MS) || 30000,
  },

  rateLimit: {
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100,
  },
};

module.exports = config;
