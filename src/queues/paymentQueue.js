const Bull = require('bull');
const config = require('../config');
const logger = require('../utils/logger');

let paymentQueue = null;

function getQueue() {
  if (paymentQueue) return paymentQueue;

  paymentQueue = new Bull('payment-retries', {
    redis: {
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
    },
    defaultJobOptions: {
      removeOnComplete: 100, // keep last 100 completed jobs
      removeOnFail: 200,
      attempts: 1, // retry logic is handled by our service, not Bull
    },
  });

  // Process jobs
  paymentQueue.process(async (job) => {
    const { paymentId } = job.data;
    logger.info('Processing queued retry', { paymentId, jobId: job.id });

    // Lazy-require to avoid circular dependency
    const { processPayment } = require('../services/paymentService');
    await processPayment(paymentId);
  });

  paymentQueue.on('completed', (job) => {
    logger.info('Retry job completed', { jobId: job.id, paymentId: job.data.paymentId });
  });

  paymentQueue.on('failed', (job, err) => {
    logger.error('Retry job failed', {
      jobId: job.id,
      paymentId: job.data.paymentId,
      error: err.message,
    });
  });

  return paymentQueue;
}

/**
 * Add a payment to the retry queue with a delay.
 *
 * @param {string} paymentId
 * @param {number} retryCount
 * @param {Date} nextRetryAt
 */
async function addToRetryQueue(paymentId, retryCount, nextRetryAt) {
  const delayMs = Math.max(0, nextRetryAt.getTime() - Date.now());

  try {
    const queue = getQueue();
    const job = await queue.add(
      { paymentId, retryCount },
      { delay: delayMs, jobId: `retry:${paymentId}:${retryCount}` }
    );

    logger.info('Payment queued for retry', {
      paymentId,
      retryCount,
      jobId: job.id,
      delayMs,
    });
  } catch (err) {
    // Queue failure should not break the main flow
    // The payment is already saved as PENDING with next_retry_at set
    // A separate cron or polling job can pick it up
    logger.error('Failed to enqueue retry — will rely on DB polling', {
      paymentId,
      error: err.message,
    });
  }
}

async function closeQueue() {
  if (paymentQueue) {
    await paymentQueue.close();
    paymentQueue = null;
  }
}

module.exports = { getQueue, addToRetryQueue, closeQueue };
