const { Pool } = require('pg');
const config = require('./index');
const logger = require('../utils/logger');

const pool = new Pool(config.db);

pool.on('connect', () => {
  logger.info('New database connection established');
});

pool.on('error', (err) => {
  logger.error('Unexpected database error on idle client', { error: err.message });
});

/**
 * Execute a query against the pool.
 * @param {string} text - SQL query string
 * @param {Array} params - query parameters
 */
async function query(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    logger.debug('Executed query', { text, duration, rows: result.rowCount });
    return result;
  } catch (err) {
    logger.error('Database query failed', { text, error: err.message });
    throw err;
  }
}

/**
 * Get a dedicated client from the pool (for transactions).
 */
async function getClient() {
  const client = await pool.connect();
  const originalQuery = client.query.bind(client);

  // Wrap client.query for logging
  client.query = async (text, params) => {
    const start = Date.now();
    try {
      const result = await originalQuery(text, params);
      logger.debug('Transaction query', { text, duration: Date.now() - start });
      return result;
    } catch (err) {
      logger.error('Transaction query failed', { text, error: err.message });
      throw err;
    }
  };

  return client;
}

module.exports = { query, getClient, pool };
