/**
 * API Integration Tests
 * Tests the HTTP layer with mocked services.
 */



jest.mock('../src/config/database');
jest.mock('../src/config/redis');
jest.mock('../src/queues/paymentQueue');
jest.mock('../src/services/paymentService');
jest.mock('../src/services/webhookService');

// Mock redis client for idempotency middleware
jest.mock('../src/config/redis', () => ({
  getRedisClient: () => ({
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    on: jest.fn(),
  }),
}));

const request = require('supertest');
const app = require('../src/app');
const paymentService = require('../src/services/paymentService');
const webhookService = require('../src/services/webhookService');

function makeMockPayment(overrides = {}) {
  return {
    id: 'pay-test-001',
    amount: '250.00',
    currency: 'INR',
    status: 'PENDING',
    description: null,
    gateway_ref: null,
    failure_reason: null,
    retry_count: 0,
    max_retries: 3,
    next_retry_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

// ── Payment API ───────────────────────────────────────────────────────────────

describe('POST /api/payments', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns 201 with new payment on valid request', async () => {
    const payment = makeMockPayment();
    paymentService.initiatePayment.mockResolvedValue({ payment, isNew: true });
    paymentService.processPayment.mockResolvedValue({ ...payment, status: 'SUCCESS' });

    const res = await request(app)
      .post('/api/payments')
      .send({ amount: 250, currency: 'INR', description: 'Test payment' });

    expect(res.status).toBe(201);
    expect(res.body.payment.id).toBe(payment.id);
    expect(res.body.payment.amount).toBe(250);
  });

  test('returns 200 with existing payment on idempotent request', async () => {
    const payment = makeMockPayment({ idempotency_key: 'test-key' });
    paymentService.initiatePayment.mockResolvedValue({ payment, isNew: false });

    const res = await request(app)
      .post('/api/payments')
      .set('Idempotency-Key', 'test-key')
      .send({ amount: 250 });

    expect(res.status).toBe(200);
    expect(res.body.message).toContain('idempotent');
  });

  test('returns 400 on missing amount', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ currency: 'INR' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
    expect(res.body.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'amount' })])
    );
  });

  test('returns 400 on negative amount', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ amount: -100 });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  test('returns 400 on invalid currency', async () => {
    const res = await request(app)
      .post('/api/payments')
      .send({ amount: 100, currency: 'TOOLONG' });

    expect(res.status).toBe(400);
  });
});

describe('GET /api/payments/:id', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns payment details', async () => {
    const payment = makeMockPayment({ status: 'SUCCESS', gateway_ref: 'GW-123' });
    paymentService.getPayment.mockResolvedValue(payment);

    const res = await request(app).get(`/api/payments/${payment.id}`);

    expect(res.status).toBe(200);
    expect(res.body.payment.status).toBe('SUCCESS');
    expect(res.body.payment.gatewayRef).toBe('GW-123');
  });

  test('returns 404 for unknown payment', async () => {
    const err = new Error('Payment not found');
    err.code = 'NOT_FOUND';
    paymentService.getPayment.mockRejectedValue(err);

    const res = await request(app).get('/api/payments/non-existent-id');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });
});

// ── Webhook API ───────────────────────────────────────────────────────────────

describe('POST /api/webhooks', () => {
  beforeEach(() => jest.clearAllMocks());

  test('returns 200 on valid webhook', async () => {
    webhookService.handleWebhook.mockResolvedValue({ processed: true, newStatus: 'SUCCESS' });

    const res = await request(app)
      .post('/api/webhooks')
      .set('x-gateway-source', 'test-gateway')
      .send({
        payment_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
        event_type: 'payment.success',
        payload: { gateway_ref: 'GW-999' },
      });

    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
  });

  test('returns 200 even for duplicate webhooks', async () => {
    webhookService.handleWebhook.mockResolvedValue({ ignored: true, reason: 'duplicate' });

    const res = await request(app)
      .post('/api/webhooks')
      .send({
        payment_id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
        event_type: 'payment.success',
        payload: {},
      });

    expect(res.status).toBe(200);
    expect(res.body.ignored).toBe(true);
  });

  test('returns 400 on missing payment_id', async () => {
    const res = await request(app)
      .post('/api/webhooks')
      .send({ event_type: 'payment.success', payload: {} });

    expect(res.status).toBe(400);
  });

  test('returns 400 on invalid UUID for payment_id', async () => {
    const res = await request(app)
      .post('/api/webhooks')
      .send({ payment_id: 'not-a-uuid', event_type: 'payment.success', payload: {} });

    expect(res.status).toBe(400);
  });
});

// ── Health Check ──────────────────────────────────────────────────────────────

describe('GET /api/payments/health', () => {
  test('returns status ok', async () => {
    const res = await request(app).get('/api/payments/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});
