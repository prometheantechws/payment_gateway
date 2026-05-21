const logger = require('../utils/logger');

const ERROR_MAP = {
  NOT_FOUND: 404,
  LOCK_NOT_ACQUIRED: 409,
  CIRCUIT_OPEN: 503,
  PAYMENT_DECLINED: 402,
  VALIDATION_ERROR: 400,
};

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const statusCode = ERROR_MAP[err.code] || 500;

  logger.error('Request error', {
    method: req.method,
    path: req.path,
    statusCode,
    error: err.message,
    code: err.code,
    stack: statusCode === 500 ? err.stack : undefined,
  });

  res.status(statusCode).json({
    error: err.code || 'INTERNAL_ERROR',
    message:
      statusCode === 500
        ? 'Something went wrong, please try again'
        : err.message,
  });
}

// Handle 404 — no route matched
function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'ROUTE_NOT_FOUND',
    message: `Cannot ${req.method} ${req.path}`,
  });
}

module.exports = { errorHandler, notFoundHandler };
