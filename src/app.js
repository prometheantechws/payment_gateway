const express = require('express');
const config = require('./config');
const logger = require('./utils/logger');
const rateLimiter = require('./middleware/rateLimiter');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const paymentRoutes = require('./routes/paymentRoutes');
const webhookRoutes = require('./routes/webhookRoutes');

const app = express();

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(rateLimiter);

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/payments', paymentRoutes);
app.use('/api/webhooks', webhookRoutes);

// ── Error Handling ─────────────────────────────────────────────────────────────
app.use(notFoundHandler);
app.use(errorHandler);

// ── Start Server ──────────────────────────────────────────────────────────────
if (require.main === module) {
  const PORT = config.port;
  app.listen(PORT, () => {
    logger.info(`Payment Gateway API running`, { port: PORT, env: config.nodeEnv });
  });

  // Graceful shutdown
  process.on('SIGTERM', async () => {
    logger.info('SIGTERM received — shutting down gracefully');
    const { closeQueue } = require('./queues/paymentQueue');
    const { pool } = require('./config/database');
    const { getRedisClient } = require('./config/redis');

    await closeQueue();
    await pool.end();
    getRedisClient().disconnect();
    process.exit(0);
  });
}

module.exports = app;
