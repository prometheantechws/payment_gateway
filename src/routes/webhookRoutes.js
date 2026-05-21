const { Router } = require('express');
const controller = require('../controllers/webhookController');

const router = Router();

router.post('/', ...controller.handleWebhook);

module.exports = router;
