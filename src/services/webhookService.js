const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const Payment = require('../models/payment');
const WebhookEvent = require('../models/webhookEvent');

const SUPPORTED_EVENTS = ['payment.success', 'payment.failed', 'payment.pending'];

/**
 * Process an incoming webhook from the external gateway.
 *
 * Handles:
 * - Duplicate callbacks (same payload)
 * - Early callbacks (payment not yet in DB)
 * - Conflicting states (e.g., success after already failed)
 */
async function handleWebhook({ paymentId, eventType, payload, source }) {
  logger.info('Webhook received', { paymentId, eventType, source });

  if (!SUPPORTED_EVENTS.includes(eventType)) {
    logger.warn('Unknown webhook event type, ignoring', { eventType });
    return { ignored: true, reason: 'unsupported_event_type' };
  }

  // Duplicate detection — same event with identical payload already processed
  const isDuplicate = await WebhookEvent.isDuplicate(paymentId, eventType, payload);
  if (isDuplicate) {
    logger.warn('Duplicate webhook received, ignoring', { paymentId, eventType });
    return { ignored: true, reason: 'duplicate' };
  }

  // Record the raw event regardless (for audit trail)
  const event = await WebhookEvent.create({
    id: uuidv4(),
    paymentId,
    eventType,
    payload,
    source,
  });

  const payment = await Payment.findById(paymentId);

  if (!payment) {
    // Early callback — gateway responded before our DB write confirmed
    logger.warn('Webhook received for unknown payment', { paymentId });
    await WebhookEvent.markProcessed(event.id);
    return { ignored: true, reason: 'payment_not_found' };
  }

  // Terminal payments should not be modified
  if (['SUCCESS', 'FAILED'].includes(payment.status)) {
    logger.warn('Webhook conflicts with terminal payment status', {
      paymentId,
      currentStatus: payment.status,
      webhookEvent: eventType,
    });
    await WebhookEvent.markProcessed(event.id);
    return { ignored: true, reason: 'terminal_state_conflict', currentStatus: payment.status };
  }

  // Apply the state change based on event type
  let newStatus;
  if (eventType === 'payment.success') newStatus = Payment.PAYMENT_STATUS.SUCCESS;
  else if (eventType === 'payment.failed') newStatus = Payment.PAYMENT_STATUS.FAILED;
  else {
    await WebhookEvent.markProcessed(event.id);
    return { processed: true, noChange: true };
  }

  // Validate transition is legal
  if (!Payment.canTransition(payment.status, newStatus)) {
    logger.error('Webhook caused illegal state transition', {
      paymentId,
      from: payment.status,
      to: newStatus,
    });
    await WebhookEvent.markProcessed(event.id);
    return { ignored: true, reason: 'invalid_transition' };
  }

  await Payment.updateStatus(paymentId, newStatus, {
    gatewayRef: payload.gateway_ref,
    failureReason: payload.reason,
  });

  await WebhookEvent.markProcessed(event.id);

  logger.info('Webhook processed successfully', { paymentId, newStatus });

  return { processed: true, paymentId, newStatus };
}

module.exports = { handleWebhook };
