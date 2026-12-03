const crypto = require('crypto');
const { rateLimit } = require('express-rate-limit');

function parsePositiveEnvInt(rawValue, fallback, min = 1, max = 100000) {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function shouldSkipRateLimit(req) {
  if (process.env.NODE_ENV !== 'test') {
    return false;
  }
  if (process.env.ENABLE_RATE_LIMIT_TEST === 'true') {
    return false;
  }
  return !(req && req.app && req.app.get('enableRateLimit') === true);
}

/**
 * Creates a reusable rate-limiting middleware returning SignalStack's
 * standardized JSON error envelope on HTTP 429.
 */
function createRateLimiter({
  windowMs,
  limit,
  message = 'Too many requests. Please try again later.',
  skip = shouldSkipRateLimit,
} = {}) {
  return rateLimit({
    windowMs: windowMs || 15 * 60 * 1000,
    limit: limit || 100,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip,
    handler: (req, res) => {
      return res.status(429).json({
        success: false,
        message,
      });
    },
  });
}

// Protect login/register against credential stuffing & brute force.
const authRateLimiter = createRateLimiter({
  windowMs: parsePositiveEnvInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000, 1000, 86400000),
  limit: parsePositiveEnvInt(process.env.AUTH_RATE_LIMIT_MAX, 25, 1, 10000),
  message: 'Too many authentication attempts. Please try again later.',
});

// Protect deployment webhook ingestion from high-volume floods.
const webhookRateLimiter = createRateLimiter({
  windowMs: parsePositiveEnvInt(process.env.WEBHOOK_RATE_LIMIT_WINDOW_MS, 60 * 1000, 1000, 3600000),
  limit: parsePositiveEnvInt(process.env.WEBHOOK_RATE_LIMIT_MAX, 120, 1, 10000),
  message: 'Too many webhook requests. Please slow down.',
});

// Protect manual target probing endpoint from excessive outbound request triggers.
const checkRateLimiter = createRateLimiter({
  windowMs: parsePositiveEnvInt(process.env.CHECK_RATE_LIMIT_WINDOW_MS, 60 * 1000, 1000, 3600000),
  limit: parsePositiveEnvInt(process.env.CHECK_RATE_LIMIT_MAX, 60, 1, 10000),
  message: 'Too many manual check requests. Please try again shortly.',
});

// Protect internal scheduled trigger endpoint against unexpected bursts.
const internalTriggerRateLimiter = createRateLimiter({
  windowMs: parsePositiveEnvInt(process.env.INTERNAL_TRIGGER_RATE_LIMIT_WINDOW_MS, 60 * 1000, 1000, 3600000),
  limit: parsePositiveEnvInt(process.env.INTERNAL_TRIGGER_RATE_LIMIT_MAX, 30, 1, 10000),
  message: 'Too many scheduler trigger requests. Please try again shortly.',
});

module.exports = {
  createRateLimiter,
  authRateLimiter,
  webhookRateLimiter,
  checkRateLimiter,
  internalTriggerRateLimiter,
};
