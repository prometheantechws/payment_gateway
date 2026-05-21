const Redis = require('ioredis');
const config = require('./index');
const logger = require('../utils/logger');

let redisClient = null;

function getRedisClient() {
  if (redisClient) return redisClient;

  redisClient = new Redis({
    host: config.redis.host,
    port: config.redis.port,
    password: config.redis.password,
    lazyConnect: true,
    retryStrategy(times) {
      if (times > 5) {
        logger.error('Redis connection failed after 5 retries');
        return null; // stop retrying
      }
      return Math.min(times * 200, 2000); // exponential delay up to 2s
    },
  });

  redisClient.on('connect', () => logger.info('Redis connected'));
  redisClient.on('error', (err) => logger.error('Redis error', { error: err.message }));
  redisClient.on('close', () => logger.warn('Redis connection closed'));

  return redisClient;
}

module.exports = { getRedisClient };
