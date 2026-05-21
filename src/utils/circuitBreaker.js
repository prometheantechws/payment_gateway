const logger = require('./logger');
const config = require('../config');

const STATES = {
  CLOSED: 'CLOSED',   // normal — requests flow through
  OPEN: 'OPEN',       // tripped — requests blocked immediately
  HALF_OPEN: 'HALF_OPEN', // recovery probe — one request allowed
};

/**
 * Circuit Breaker for the external payment gateway.
 *
 * CLOSED  → failures accumulate → OPEN (after threshold)
 * OPEN    → recovery timer expires → HALF_OPEN
 * HALF_OPEN → success → CLOSED | failure → OPEN again
 */
class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || config.circuitBreaker.failureThreshold;
    this.recoveryTimeMs = options.recoveryTimeMs || config.circuitBreaker.recoveryTimeMs;

    this.state = STATES.CLOSED;
    this.failureCount = 0;
    this.lastFailureTime = null;
  }

  get isOpen() {
    return this.state === STATES.OPEN;
  }

  /**
   * Call the provided function through the circuit breaker.
   * @param {Function} fn - async function to wrap
   */
  async call(fn) {
    if (this.state === STATES.OPEN) {
      const elapsed = Date.now() - this.lastFailureTime;
      if (elapsed >= this.recoveryTimeMs) {
        logger.info('Circuit breaker entering HALF_OPEN state');
        this.state = STATES.HALF_OPEN;
      } else {
        const err = new Error('Circuit breaker is OPEN — gateway temporarily unavailable');
        err.code = 'CIRCUIT_OPEN';
        throw err;
      }
    }

    try {
      const result = await fn();
      this._onSuccess();
      return result;
    } catch (err) {
      this._onFailure();
      throw err;
    }
  }

  _onSuccess() {
    if (this.state === STATES.HALF_OPEN) {
      logger.info('Circuit breaker recovered — back to CLOSED');
    }
    this.failureCount = 0;
    this.state = STATES.CLOSED;
  }

  _onFailure() {
    this.failureCount++;
    this.lastFailureTime = Date.now();

    if (this.failureCount >= this.failureThreshold || this.state === STATES.HALF_OPEN) {
      logger.error('Circuit breaker OPEN — too many gateway failures', {
        failureCount: this.failureCount,
        threshold: this.failureThreshold,
      });
      this.state = STATES.OPEN;
    }
  }

  getStatus() {
    return {
      state: this.state,
      failureCount: this.failureCount,
      lastFailureTime: this.lastFailureTime,
    };
  }

  // For testing — reset state
  reset() {
    this.state = STATES.CLOSED;
    this.failureCount = 0;
    this.lastFailureTime = null;
  }
}

// Export a shared singleton instance
const gatewayCircuitBreaker = new CircuitBreaker();

module.exports = { CircuitBreaker, gatewayCircuitBreaker };
