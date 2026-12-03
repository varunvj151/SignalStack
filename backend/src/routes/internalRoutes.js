const express = require('express');
const { internalTriggerRateLimiter } = require('../middleware/rateLimitMiddleware');
const {
  triggerMonitorCycle,
  getMonitorCycleStatus,
} = require('../controllers/internalController');

const router = express.Router();

// Authenticated strictly via X-Monitor-Secret (never user JWTs).
router.post('/monitor-cycle', internalTriggerRateLimiter, triggerMonitorCycle);
router.get('/monitor-cycles/:executionId', internalTriggerRateLimiter, getMonitorCycleStatus);

module.exports = router;
