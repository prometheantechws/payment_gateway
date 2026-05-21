const { body } = require('express-validator');
const { validate } = require('../middleware/validate');
const webhookService = require('../services/webhookService');
const logger = require('../utils/logger');

const webhookValidation = [
  body('payment_id').isUUID().withMessage('payment_id must be a valid UUID'),
  body('event_type').isString().notEmpty().withMessage('event_type is required'),
  body('payload').isObject().withMessage('payload must be an object'),
];

async function handleWebhook(req, res, next) {
  try {
    const { payment_id, event_type, payload } = req.body;
    const source = req.headers['x-gateway-source'] || 'unknown';

    logger.info('Incoming webhook', { payment_id, event_type, source });

    const result = await webhookService.handleWebhook({
      paymentId: payment_id,
      eventType: event_type,
      payload,
      source,
    });

    // Always return 200 to the gateway — even if we ignored it.
    // Returning non-200 would cause most gateways to retry indefinitely.
    res.status(200).json({ received: true, ...result });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  handleWebhook: [...webhookValidation, validate, handleWebhook],
};
