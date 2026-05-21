/**
 * Payment Service Tests
 * Tests core payment lifecycle, idempotency, and error cases.
 */

jest.mock('../src/config/database');
jest.mock('../src/config/redis');
jest.mock('../src/services/gatewayService');
jest.mock('../src/queues/paymentQueue');

const { v4: uuidv4 } = require('uuid');
const paymentService = require('../src/services/paymentService');
const Payment = require('../src/models/payment');
const gatewayService = require('../src/services/gatewayService');
const { addToRetryQueue } = require('../src/queues/paymentQueue');
const { withLock } = require('../src/utils/lock');

// ── Mock Setup ────────────────────────────────────────────────────────────────

// Mock the lock to just run the function directly (no Redis needed)
jest.mock('../src/utils/lock', () => ({
  withLock: jest.fn(async (_id, _ttl, fn) => fn()),
  acquireLock: jest.fn().mockResolvedValue('mock-token'),
  releaseLock: jest.fn().mockResolvedValue(true),
}));

// Mock Payment model
jest.mock('../src/models/payment', () => ({
  PAYMENT_STATUS: { PENDING: 'PENDING', PROCESSING: 'PROCESSING', SUCCESS: 'SUCCESS', FAILED: 'FAILED' },
  canTransition: jest.fn().mockReturnValue(true),
  create: jest.fn(),
  findById: jest.fn(),
  findByIdempotencyKey: jest.fn(),
  updateStatus: jest.fn(),
  findPendingRetries: jest.fn(),
}));

addToRetryQueue.mockResolvedValue(undefined);

// ── Helpers ───────────────────────────────────────────────────────────────────

function makePayment(overrides = {}) {
  return {
    id: uuidv4(),
    amount: '500.00',
    currency: 'INR',
    status: 'PENDING',
    retry_count: 0,
    max_retries: 3,
    next_retry_at: null,
    gateway_ref: null,
    failure_reason: null,
    idempotency_key: null,
    created_at: new Date(),
    updated_at: new Date(),
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('paymentService.initiatePayment', () => {
  beforeEach(() => jest.clearAllMocks());

  test('creates a new payment when no idempotency key conflict', async () => {
    const payment = makePayment();
    Payment.create.mockResolvedValue(payment);
    Payment.findByIdempotencyKey.mockResolvedValue(null);

    const result = await paymentService.initiatePayment({
      amount: 500,
      currency: 'INR',
    });

    expect(result.isNew).toBe(true);
    expect(Payment.create).toHaveBeenCalledTimes(1);
  });

  test('returns existing payment when idempotency key already used', async () => {
    const existing = makePayment({ idempotency_key: 'key-abc' });
    Payment.findByIdempotencyKey.mockResolvedValue(existing);

    const result = await paymentService.initiatePayment({
      amount: 500,
      idempotencyKey: 'key-abc',
    });

    expect(result.isNew).toBe(false);
    expect(result.payment.idempotency_key).toBe('key-abc');
    expect(Payment.create).not.toHaveBeenCalled();
  });

  test('proceeds to create when idempotency key is new', async () => {
    Payment.findByIdempotencyKey.mockResolvedValue(null);
    const payment = makePayment({ idempotency_key: 'key-new' });
    Payment.create.mockResolvedValue(payment);

    const result = await paymentService.initiatePayment({
      amount: 200,
      idempotencyKey: 'key-new',
    });

    expect(result.isNew).toBe(true);
    expect(Payment.create).toHaveBeenCalledTimes(1);
  });
});

describe('paymentService.processPayment', () => {
  beforeEach(() => jest.clearAllMocks());

  test('successfully processes a payment through the gateway', async () => {
    const payment = makePayment();
    const successPayment = { ...payment, status: 'SUCCESS', gateway_ref: 'GW-123' };

    Payment.findById.mockResolvedValueOnce(payment);
    Payment.updateStatus.mockResolvedValueOnce({ ...payment, status: 'PROCESSING' });
    gatewayService.chargeWithTimeout.mockResolvedValue({ success: true, gatewayRef: 'GW-123' });
    Payment.updateStatus.mockResolvedValueOnce(successPayment);

    const result = await paymentService.processPayment(payment.id);

    expect(gatewayService.chargeWithTimeout).toHaveBeenCalledWith(payment);
    expect(Payment.updateStatus).toHaveBeenCalledWith(payment.id, 'PROCESSING');
    expect(Payment.updateStatus).toHaveBeenCalledWith(payment.id, 'SUCCESS', expect.objectContaining({ gatewayRef: 'GW-123' }));
  });

  test('throws NOT_FOUND when payment does not exist', async () => {
    Payment.findById.mockResolvedValue(null);

    await expect(paymentService.processPayment('non-existent-id'))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('skips processing if payment is not PENDING', async () => {
    const payment = makePayment({ status: 'SUCCESS' });
    Payment.findById.mockResolvedValue(payment);

    const result = await paymentService.processPayment(payment.id);

    expect(gatewayService.chargeWithTimeout).not.toHaveBeenCalled();
    expect(result.status).toBe('SUCCESS');
  });

  test('schedules retry on transient gateway failure', async () => {
    const payment = makePayment({ retry_count: 0, max_retries: 3 });
    Payment.findById.mockResolvedValue(payment);
    Payment.updateStatus
      .mockResolvedValueOnce({ ...payment, status: 'PROCESSING' }) // PROCESSING
      .mockResolvedValueOnce({ ...payment, status: 'PENDING', retry_count: 1 }); // back to PENDING

    const error = new Error('Gateway internal error');
    error.code = 'GATEWAY_ERROR';
    gatewayService.chargeWithTimeout.mockRejectedValue(error);

    Payment.findById.mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({ ...payment, status: 'PENDING', retry_count: 1 });

    await paymentService.processPayment(payment.id);

    expect(Payment.updateStatus).toHaveBeenCalledWith(
      payment.id,
      'PENDING',
      expect.objectContaining({ retryCount: 1 })
    );
    expect(addToRetryQueue).toHaveBeenCalled();
  });

  test('marks payment as FAILED when retries exhausted', async () => {
    const payment = makePayment({ retry_count: 3, max_retries: 3 });
    Payment.findById
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({ ...payment, status: 'FAILED' });

    Payment.updateStatus
      .mockResolvedValueOnce({ ...payment, status: 'PROCESSING' })
      .mockResolvedValueOnce({ ...payment, status: 'FAILED' });

    const error = new Error('Gateway error');
    error.code = 'GATEWAY_ERROR';
    gatewayService.chargeWithTimeout.mockRejectedValue(error);

    await paymentService.processPayment(payment.id);

    expect(Payment.updateStatus).toHaveBeenCalledWith(
      payment.id,
      'FAILED',
      expect.objectContaining({ failureReason: expect.stringContaining('exhausted') })
    );
    expect(addToRetryQueue).not.toHaveBeenCalled();
  });

  test('marks payment as FAILED immediately on permanent decline (no retry)', async () => {
    const payment = makePayment({ retry_count: 0, max_retries: 3 });
    Payment.findById
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({ ...payment, status: 'FAILED' });
    Payment.updateStatus
      .mockResolvedValueOnce({ ...payment, status: 'PROCESSING' })
      .mockResolvedValueOnce({ ...payment, status: 'FAILED' });

    const error = new Error('Payment declined by issuer');
    error.code = 'PAYMENT_DECLINED';
    error.permanent = true;
    gatewayService.chargeWithTimeout.mockRejectedValue(error);

    await paymentService.processPayment(payment.id);

    expect(Payment.updateStatus).toHaveBeenCalledWith(payment.id, 'FAILED', expect.any(Object));
    expect(addToRetryQueue).not.toHaveBeenCalled();
  });
});

describe('paymentService.calculateNextRetryAt', () => {
  test('uses exponential backoff', () => {
    const base = 1000;
    const t1 = paymentService.calculateNextRetryAt(1, base);
    const t2 = paymentService.calculateNextRetryAt(2, base);
    const t3 = paymentService.calculateNextRetryAt(3, base);

    // Retry 1: ~1000ms, Retry 2: ~2000ms, Retry 3: ~4000ms
    // Allow ±20% for jitter
    expect(t1.getTime()).toBeGreaterThan(Date.now() + 800);
    expect(t2.getTime()).toBeGreaterThan(t1.getTime());
    expect(t3.getTime()).toBeGreaterThan(t2.getTime());
  });
});
