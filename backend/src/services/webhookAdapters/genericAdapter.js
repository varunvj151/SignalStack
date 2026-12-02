const crypto = require('crypto');
const mongoose = require('mongoose');
const { isValidHttpUrl } = require('../../utils/urlValidator');
const {
  ALLOWED_ENVIRONMENTS,
  ALLOWED_STATUSES,
} = require('../../config/deploymentConstants');

const DEFAULT_TIMESTAMP_TOLERANCE_SECONDS = 300;
const ALLOWED_EVENT_TYPES = new Set([
  'deployment',
  'deployment.created',
  'deployment.updated',
  'deployment.succeeded',
  'deployment.failed',
  'deployment.canceled',
]);

const STATUS_ALIASES = {
  queued: 'queued',
  pending: 'queued',
  in_progress: 'in_progress',
  building: 'in_progress',
  deploying: 'in_progress',
  running: 'in_progress',
  succeeded: 'succeeded',
  ready: 'succeeded',
  success: 'succeeded',
  failed: 'failed',
  error: 'failed',
  failure: 'failed',
  canceled: 'canceled',
  cancelled: 'canceled',
};

class WebhookError extends Error {
  constructor(message, statusCode = 400, code = 'WEBHOOK_ERROR') {
    super(message);
    this.name = 'WebhookError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function getToleranceSeconds(env = process.env) {
  const parsed = Number(env.WEBHOOK_TOLERANCE_SECONDS);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 3600) {
    return parsed;
  }
  return DEFAULT_TIMESTAMP_TOLERANCE_SECONDS;
}

/**
 * Generates an `X-SignalStack-Signature` header value (`sha256=<hex>`) over
 * `<timestamp>.<rawBody>` using HMAC-SHA256. Exported for integration tests and scripts.
 */
function signWebhookPayload({ secret, rawBody, timestamp }) {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('Webhook secret is required to sign payload.');
  }
  const tsString = String(timestamp);
  const bodyString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${tsString}.${bodyString}`, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

function sanitizeOptionalText(value, maxLength = 500) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new WebhookError('Failure details must be a string.', 400, 'INVALID_PAYLOAD');
  }
  // Strip ASCII control characters to avoid log/UI injection and enforce strict bounds.
  const cleaned = value.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, maxLength);
}

function parseOptionalDate(value, fieldName) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new WebhookError(`Invalid ${fieldName} timestamp.`, 400, 'INVALID_PAYLOAD');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new WebhookError(`Invalid ${fieldName} timestamp.`, 400, 'INVALID_PAYLOAD');
  }
  return date;
}

function parseOptionalIdString(value, fieldName, maxLength = 128) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new WebhookError(`Invalid ${fieldName}.`, 400, 'INVALID_PAYLOAD');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > maxLength || !/^[a-zA-Z0-9._:-]+$/.test(trimmed)) {
    throw new WebhookError(`Invalid ${fieldName} format.`, 400, 'INVALID_PAYLOAD');
  }
  return trimmed;
}

function verifyRequestSignature({
  headers = {},
  rawBody,
  secret,
  nowMs = Date.now(),
  toleranceSeconds = getToleranceSeconds(),
}) {
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    throw new WebhookError('Webhook receiver is not configured.', 503, 'WEBHOOK_NOT_CONFIGURED');
  }

  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    throw new WebhookError('Webhook payload body is required.', 400, 'INVALID_PAYLOAD');
  }

  const rawTimestamp = headers['x-signalstack-timestamp'];
  const rawSignature = headers['x-signalstack-signature'];

  if (typeof rawTimestamp !== 'string' || !/^\d{10,13}$/.test(rawTimestamp.trim())) {
    throw new WebhookError('Missing or invalid webhook timestamp.', 401, 'INVALID_SIGNATURE');
  }

  // Normalize millisecond timestamps only? Reject non-second formats strictly so signed string matches.
  if (rawTimestamp.trim().length !== 10) {
    throw new WebhookError('Webhook timestamp must be Unix epoch seconds.', 401, 'INVALID_SIGNATURE');
  }

  const timestampSec = Number(rawTimestamp.trim());
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(timestampSec) || Math.abs(nowSec - timestampSec) > toleranceSeconds) {
    throw new WebhookError('Webhook timestamp expired or outside tolerance.', 401, 'EXPIRED_SIGNATURE');
  }

  if (typeof rawSignature !== 'string') {
    throw new WebhookError('Missing webhook signature.', 401, 'INVALID_SIGNATURE');
  }

  const sigMatch = /^sha256=([0-9a-fA-F]{64})$/.exec(rawSignature.trim());
  if (!sigMatch) {
    throw new WebhookError('Invalid webhook signature format.', 401, 'INVALID_SIGNATURE');
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${rawTimestamp.trim()}.${rawBody.toString('utf8')}`, 'utf8')
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedHex, 'hex');
  const providedBuffer = Buffer.from(sigMatch[1].toLowerCase(), 'hex');

  if (
    expectedBuffer.length !== providedBuffer.length ||
    !crypto.timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    throw new WebhookError('Invalid webhook signature.', 401, 'INVALID_SIGNATURE');
  }
}

function normalizeGenericPayload(headers = {}, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new WebhookError('Webhook JSON payload must be an object.', 400, 'INVALID_PAYLOAD');
  }

  if (payload.event !== undefined) {
    if (typeof payload.event !== 'string' || !ALLOWED_EVENT_TYPES.has(payload.event.trim().toLowerCase())) {
      throw new WebhookError('Unsupported webhook event type.', 400, 'UNSUPPORTED_EVENT');
    }
  }

  const rawProjectId = payload.projectId;
  if (
    typeof rawProjectId !== 'string' ||
    !/^[a-fA-F0-9]{24}$/.test(rawProjectId.trim()) ||
    !mongoose.isValidObjectId(rawProjectId.trim())
  ) {
    throw new WebhookError('A valid projectId is required.', 400, 'INVALID_PAYLOAD');
  }

  const deploymentId = parseOptionalIdString(payload.deploymentId, 'deploymentId', 128);
  if (!deploymentId) {
    throw new WebhookError('deploymentId is required.', 400, 'INVALID_PAYLOAD');
  }

  if (typeof payload.status !== 'string' || !payload.status.trim()) {
    throw new WebhookError('Deployment status is required.', 400, 'INVALID_PAYLOAD');
  }
  const normalizedStatus = STATUS_ALIASES[payload.status.trim().toLowerCase()];
  if (!normalizedStatus || !ALLOWED_STATUSES.includes(normalizedStatus)) {
    throw new WebhookError('Unsupported deployment status.', 400, 'INVALID_PAYLOAD');
  }

  let environment = 'production';
  if (payload.environment !== undefined && payload.environment !== null && payload.environment !== '') {
    if (typeof payload.environment !== 'string') {
      throw new WebhookError('Deployment environment must be a string.', 400, 'INVALID_PAYLOAD');
    }
    const candidateEnv = payload.environment.trim().toLowerCase();
    if (!ALLOWED_ENVIRONMENTS.includes(candidateEnv)) {
      throw new WebhookError(
        'Deployment environment must be production, preview, staging, or development.',
        400,
        'INVALID_PAYLOAD'
      );
    }
    environment = candidateEnv;
  }

  let deploymentUrl = null;
  if (payload.deploymentUrl !== undefined && payload.deploymentUrl !== null && payload.deploymentUrl !== '') {
    if (typeof payload.deploymentUrl !== 'string' || !isValidHttpUrl(payload.deploymentUrl.trim())) {
      throw new WebhookError('deploymentUrl must be a valid HTTP or HTTPS URL.', 400, 'INVALID_PAYLOAD');
    }
    deploymentUrl = payload.deploymentUrl.trim();
  }

  let commitSha = null;
  if (payload.commitSha !== undefined && payload.commitSha !== null && payload.commitSha !== '') {
    if (
      typeof payload.commitSha !== 'string' ||
      !/^[a-zA-Z0-9._-]{4,64}$/.test(payload.commitSha.trim())
    ) {
      throw new WebhookError('commitSha format is invalid.', 400, 'INVALID_PAYLOAD');
    }
    commitSha = payload.commitSha.trim();
  }

  const startedAt = parseOptionalDate(payload.startedAt, 'startedAt');
  const completedAt = parseOptionalDate(payload.completedAt, 'completedAt');
  const failureMessage = sanitizeOptionalText(payload.failureMessage, 500);

  const headerDeliveryId = parseOptionalIdString(headers['x-signalstack-delivery-id'], 'delivery header', 128);
  const bodyDeliveryId = parseOptionalIdString(payload.deliveryId, 'deliveryId', 128);
  const deliveryId = headerDeliveryId || bodyDeliveryId || null;

  return {
    provider: 'generic',
    projectId: rawProjectId.trim(),
    deploymentId,
    deliveryId,
    status: normalizedStatus,
    environment,
    deploymentUrl,
    commitSha,
    startedAt,
    completedAt,
    failureMessage,
  };
}

/**
 * Verifies authenticity of an incoming generic SignalStack deployment webhook
 * before parsing JSON and returning a strictly normalized event object.
 */
function parseAndVerify({ headers = {}, rawBody, secret, nowMs = Date.now(), toleranceSeconds }) {
  verifyRequestSignature({
    headers,
    rawBody,
    secret,
    nowMs,
    toleranceSeconds,
  });

  let parsedBody;
  try {
    parsedBody = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new WebhookError('Malformed JSON webhook payload.', 400, 'INVALID_PAYLOAD');
  }

  return normalizeGenericPayload(headers, parsedBody);
}

module.exports = {
  providerName: 'generic',
  DEFAULT_TIMESTAMP_TOLERANCE_SECONDS,
  WebhookError,
  signWebhookPayload,
  verifyRequestSignature,
  normalizeGenericPayload,
  parseAndVerify,
};
