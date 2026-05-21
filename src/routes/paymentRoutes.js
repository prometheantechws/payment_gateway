const { Router } = require('express');
const controller = require('../controllers/paymentController');
const idempotency = require('../middleware/idempotency');

const router = Router();

router.get('/health', controller.healthCheck);

router.post('/', idempotency, ...controller.createPayment);
router.get('/:id', controller.getPayment);
router.post('/:id/retry', controller.retryPayment);

module.exports = router;
