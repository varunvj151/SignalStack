const express = require('express');
const { webhookRateLimiter } = require('../middleware/rateLimitMiddleware');
const { handleDeploymentWebhook } = require('../controllers/webhookController');

const router = express.Router();

// Capture the exact raw JSON request bytes (up to 64 KiB) BEFORE any JSON parsing
// so HMAC-SHA256 verification runs directly over unmodified wire bytes.
const rawWebhookBodyParser = express.raw({
  type: 'application/json',
  limit: '64kb',
});

router.post('/deployments', webhookRateLimiter, rawWebhookBodyParser, handleDeploymentWebhook);
router.post('/deployments/:provider', webhookRateLimiter, rawWebhookBodyParser, handleDeploymentWebhook);

module.exports = router;
