/**
 * Webhook Service Tests
 * Tests duplicate handling, conflicting states, and early callbacks.
 */

jest.mock('../src/config/database');
jest.mock('../src/config/redis');

const webhookService = require('../src/services/webhookService');
const Payment = require('../src/models/payment');
const WebhookEvent = require('../src/models/webhookEvent');

jest.mock('../src/models/payment', () => ({
  PAYMENT_STATUS: { PENDING: 'PENDING', PROCESSING: 'PROCESSING', SUCCESS: 'SUCCESS', FAILED: 'FAILED' },
  canTransition: jest.fn(),
  findById: jest.fn(),
  updateStatus: jest.fn(),
}));

jest.mock('../src/models/webhookEvent', () => ({
  create: jest.fn(),
  markProcessed: jest.fn(),
  isDuplicate: jest.fn(),
}));

function makePayment(overrides = {}) {
  return {
    id: 'pay-001',
    amount: '300.00',
    currency: 'INR',
    status: 'PROCESSING',
    ...overrides,
  };
}

describe('webhookService.handleWebhook', () => {
  beforeEach(() => jest.clearAllMocks());

  test('processes payment.success and transitions to SUCCESS', async () => {
    const payment = makePayment({ status: 'PROCESSING' });
    WebhookEvent.isDuplicate.mockResolvedValue(false);
    WebhookEvent.create.mockResolvedValue({ id: 'evt-001' });
    Payment.findById.mockResolvedValue(payment);
    Payment.canTransition.mockReturnValue(true);
    Payment.updateStatus.mockResolvedValue({ ...payment, status: 'SUCCESS' });

    const result = await webhookService.handleWebhook({
      paymentId: payment.id,
      eventType: 'payment.success',
      payload: { gateway_ref: 'GW-999' },
      source: 'test-gateway',
    });

    expect(result.processed).toBe(true);
    expect(result.newStatus).toBe('SUCCESS');
    expect(Payment.updateStatus).toHaveBeenCalledWith(
      payment.id,
      'SUCCESS',
      expect.objectContaining({ gatewayRef: 'GW-999' })
    );
  });

  test('ignores duplicate webhook', async () => {
    WebhookEvent.isDuplicate.mockResolvedValue(true);

    const result = await webhookService.handleWebhook({
      paymentId: 'pay-001',
      eventType: 'payment.success',
      payload: {},
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('duplicate');
    expect(Payment.updateStatus).not.toHaveBeenCalled();
  });

  test('ignores webhook for unknown payment (early callback)', async () => {
    WebhookEvent.isDuplicate.mockResolvedValue(false);
    WebhookEvent.create.mockResolvedValue({ id: 'evt-002' });
    Payment.findById.mockResolvedValue(null); // not in DB yet

    const result = await webhookService.handleWebhook({
      paymentId: 'unknown-pay',
      eventType: 'payment.success',
      payload: {},
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('payment_not_found');
    expect(Payment.updateStatus).not.toHaveBeenCalled();
  });

  test('ignores webhook that conflicts with terminal SUCCESS status', async () => {
    const payment = makePayment({ status: 'SUCCESS' });
    WebhookEvent.isDuplicate.mockResolvedValue(false);
    WebhookEvent.create.mockResolvedValue({ id: 'evt-003' });
    Payment.findById.mockResolvedValue(payment);

    const result = await webhookService.handleWebhook({
      paymentId: payment.id,
      eventType: 'payment.failed', // conflict!
      payload: { reason: 'some error' },
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('terminal_state_conflict');
    expect(result.currentStatus).toBe('SUCCESS');
    expect(Payment.updateStatus).not.toHaveBeenCalled();
  });

  test('ignores webhook that conflicts with terminal FAILED status', async () => {
    const payment = makePayment({ status: 'FAILED' });
    WebhookEvent.isDuplicate.mockResolvedValue(false);
    WebhookEvent.create.mockResolvedValue({ id: 'evt-004' });
    Payment.findById.mockResolvedValue(payment);

    const result = await webhookService.handleWebhook({
      paymentId: payment.id,
      eventType: 'payment.success',
      payload: {},
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('terminal_state_conflict');
  });

  test('ignores unknown event types', async () => {
    const result = await webhookService.handleWebhook({
      paymentId: 'pay-001',
      eventType: 'payment.some_random_event',
      payload: {},
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('unsupported_event_type');
  });

  test('does not update status on invalid state transition', async () => {
    const payment = makePayment({ status: 'PENDING' });
    WebhookEvent.isDuplicate.mockResolvedValue(false);
    WebhookEvent.create.mockResolvedValue({ id: 'evt-005' });
    Payment.findById.mockResolvedValue(payment);
    Payment.canTransition.mockReturnValue(false); // transition blocked

    const result = await webhookService.handleWebhook({
      paymentId: payment.id,
      eventType: 'payment.success',
      payload: {},
      source: 'test',
    });

    expect(result.ignored).toBe(true);
    expect(result.reason).toBe('invalid_transition');
    expect(Payment.updateStatus).not.toHaveBeenCalled();
  });
});
