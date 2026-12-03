const DEFAULT_REQUEST_TIMEOUT_MS = 55000;
const MIN_REQUEST_TIMEOUT_MS = 1000;
const MAX_REQUEST_TIMEOUT_MS = 120000;

const DEFAULT_MAX_RETRY_ATTEMPTS = 2;
const MAX_ALLOWED_RETRY_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 2000;
const MAX_RETRY_DELAY_MS = 10000;

const RETRYABLE_STATUS_CODES = new Set([502, 503, 504]);
const EXECUTION_ID_SAFE_PATTERN = /[^a-zA-Z0-9._:-]/g;

/**
 * Parses and clamps an integer configuration parameter safely.
 */
function parseClampedInt(rawValue, fallback, min, max) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return fallback;
  }

  const parsed = Number.parseInt(String(rawValue).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    return fallback;
  }

  return Math.min(parsed, max);
}

/**
 * Parses and clamps the outbound HTTP timeout in milliseconds.
 */
export function parseRequestTimeoutMs(rawValue) {
  return parseClampedInt(
    rawValue,
    DEFAULT_REQUEST_TIMEOUT_MS,
    MIN_REQUEST_TIMEOUT_MS,
    MAX_REQUEST_TIMEOUT_MS
  );
}

/**
 * Parses and clamps the bounded retry attempt count (retries beyond the initial attempt).
 */
export function parseMaxRetryAttempts(rawValue) {
  return parseClampedInt(
    rawValue,
    DEFAULT_MAX_RETRY_ATTEMPTS,
    0,
    MAX_ALLOWED_RETRY_ATTEMPTS
  );
}

/**
 * Parses and clamps the base retry backoff delay in milliseconds.
 */
export function parseRetryDelayMs(rawValue) {
  return parseClampedInt(rawValue, DEFAULT_RETRY_DELAY_MS, 0, MAX_RETRY_DELAY_MS);
}

/**
 * Validates and normalizes the target backend base URL without leaking credentials.
 */
export function normalizeBackendBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('BACKEND_URL is not configured.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('BACKEND_URL must be a valid http or https URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('BACKEND_URL must use http or https protocol.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('BACKEND_URL must not contain embedded credentials.');
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Derives an idempotent execution identifier for the scheduled cron tick.
 */
export function buildMonitorExecutionId(controller = {}) {
  const timestamp =
    typeof controller?.scheduledTime === 'number' && Number.isFinite(controller.scheduledTime)
      ? Math.trunc(controller.scheduledTime)
      : Date.now();

  const rawId = `cron-${timestamp}`;
  const sanitized = rawId.replace(EXECUTION_ID_SAFE_PATTERN, '-').slice(0, 128);
  return sanitized || `cron-${Date.now()}`;
}

/**
 * Builds the authenticated internal trigger request for POST /api/internal/monitor-cycle.
 */
export function buildMonitorTriggerRequest({ backendUrl, monitorSecret, executionId }) {
  const baseUrl = normalizeBackendBaseUrl(backendUrl);

  if (typeof monitorSecret !== 'string' || !monitorSecret.trim()) {
    throw new Error('MONITOR_TRIGGER_SECRET is not configured.');
  }

  const safeExecutionId =
    typeof executionId === 'string' && executionId.trim()
      ? executionId.trim().slice(0, 128)
      : buildMonitorExecutionId();

  return {
    endpoint: `${baseUrl}/api/internal/monitor-cycle`,
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Monitor-Secret': monitorSecret.trim(),
      'X-Monitor-Execution-Id': safeExecutionId,
    },
    body: JSON.stringify({ executionId: safeExecutionId }),
    executionId: safeExecutionId,
  };
}

/**
 * Reads a bounded, secret-free summary from the backend response body.
 */
async function safeReadResponseSummary(response) {
  try {
    const contentType = response.headers?.get?.('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await response.text();
      return {
        message: text ? text.slice(0, 160) : null,
        outcome: null,
      };
    }

    const payload = await response.json();
    return {
      message: typeof payload?.message === 'string' ? payload.message.slice(0, 160) : null,
      outcome: typeof payload?.data?.status === 'string' ? payload.data.status : null,
    };
  } catch {
    return {
      message: null,
      outcome: null,
    };
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function performSingleTriggerAttempt({ requestConfig, timeoutMs, fetchImpl }) {
  const abortController = new AbortController();
  const timeoutHandle = setTimeout(() => {
    abortController.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(requestConfig.endpoint, {
      method: requestConfig.method,
      headers: requestConfig.headers,
      body: requestConfig.body,
      signal: abortController.signal,
    });

    const summary = await safeReadResponseSummary(response);
    return {
      kind: 'response',
      status: response.status,
      summary,
    };
  } catch (error) {
    const isTimeout = error?.name === 'AbortError';
    return {
      kind: isTimeout ? 'timeout' : 'network_error',
      status: null,
      errorMessage: isTimeout
        ? `Request timed out after ${timeoutMs}ms`
        : error?.message || 'Network request failed',
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * Executes a scheduled monitoring cycle trigger against the SignalStack backend
 * with bounded retries on transient errors (502/503/504, timeouts, network errors),
 * reusing the exact same executionId across retries.
 */
export async function triggerMonitoringCycle({
  controller = {},
  env = {},
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  logger = console,
} = {}) {
  const executionId = buildMonitorExecutionId(controller);

  let requestConfig;
  try {
    requestConfig = buildMonitorTriggerRequest({
      backendUrl: env.BACKEND_URL,
      monitorSecret: env.MONITOR_TRIGGER_SECRET,
      executionId,
    });
  } catch (configError) {
    logger.error(
      `[signalstack-cron] Configuration error for execution ${executionId}: ${configError.message}`
    );
    return {
      ok: false,
      accepted: false,
      completed: false,
      status: null,
      executionId,
      outcome: 'configuration_error',
      attempts: 0,
      error: configError.message,
    };
  }

  const timeoutMs = parseRequestTimeoutMs(env.REQUEST_TIMEOUT_MS);
  const maxRetries = parseMaxRetryAttempts(env.MAX_RETRY_ATTEMPTS);
  const baseDelayMs = parseRetryDelayMs(env.RETRY_DELAY_MS);
  const maxAttempts = 1 + maxRetries;

  let lastResult = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const attemptOutcome = await performSingleTriggerAttempt({
      requestConfig,
      timeoutMs,
      fetchImpl,
    });

    if (attemptOutcome.kind === 'response') {
      const { status, summary } = attemptOutcome;

      if (status === 202) {
        logger.log(
          `[signalstack-cron] Trigger accepted (status=202, executionId=${executionId}, attempt=${attempt}/${maxAttempts}; cycle runs asynchronously)`
        );
        return {
          ok: true,
          accepted: true,
          completed: false,
          duplicate: false,
          status: 202,
          executionId,
          outcome: summary.outcome || 'accepted',
          attempts: attempt,
        };
      }

      if (status === 200) {
        logger.log(
          `[signalstack-cron] Execution already completed previously (status=200, executionId=${executionId}, outcome=duplicate, attempt=${attempt}/${maxAttempts})`
        );
        return {
          ok: true,
          accepted: false,
          completed: true,
          duplicate: true,
          status: 200,
          executionId,
          outcome: summary.outcome || 'duplicate',
          attempts: attempt,
        };
      }

      if (status === 409) {
        const conflictDetail =
          summary.message || 'Monitoring cycle already running or lock lease held.';
        logger.warn(
          `[signalstack-cron] Trigger skipped because backend lock is active (status=409, executionId=${executionId}, attempt=${attempt}/${maxAttempts}): completion unconfirmed`
        );
        return {
          ok: false,
          skipped: true,
          accepted: false,
          completed: false,
          status: 409,
          executionId,
          outcome: summary.outcome || 'cycle_in_progress',
          attempts: attempt,
          error: conflictDetail,
        };
      }

      const detail = summary.message || `Unexpected HTTP ${status}`;
      const isTransientHttp = RETRYABLE_STATUS_CODES.has(status);
      lastResult = {
        ok: false,
        accepted: false,
        completed: false,
        status,
        executionId,
        outcome: summary.outcome || 'http_error',
        attempts: attempt,
        error: detail,
      };

      if (!isTransientHttp || attempt >= maxAttempts) {
        logger.error(
          `[signalstack-cron] Trigger failed (status=${status}, executionId=${executionId}, attempt=${attempt}/${maxAttempts}): ${detail}`
        );
        return lastResult;
      }

      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      logger.warn(
        `[signalstack-cron] Transient HTTP ${status} for executionId=${executionId} (attempt=${attempt}/${maxAttempts}); retrying in ${delayMs}ms`
      );
      if (delayMs > 0) {
        await sleepImpl(delayMs);
      }
      continue;
    }

    // Timeout (AbortError) or network error: retry cleanly with the same idempotent executionId.
    const isTimeout = attemptOutcome.kind === 'timeout';
    lastResult = {
      ok: false,
      accepted: false,
      completed: false,
      status: null,
      executionId,
      outcome: attemptOutcome.kind,
      attempts: attempt,
      error: attemptOutcome.errorMessage,
    };

    if (attempt >= maxAttempts) {
      logger.error(
        `[signalstack-cron] Trigger failed after ${attempt} attempts (executionId=${executionId}, timeout=${isTimeout}): ${attemptOutcome.errorMessage}`
      );
      return lastResult;
    }

    const delayMs = baseDelayMs * 2 ** (attempt - 1);
    logger.warn(
      `[signalstack-cron] Transient ${attemptOutcome.kind} for executionId=${executionId} (attempt=${attempt}/${maxAttempts}); retrying in ${delayMs}ms`
    );
    if (delayMs > 0) {
      await sleepImpl(delayMs);
    }
  }

  return lastResult;
}

/**
 * Executes a scheduled cron run and rejects on unresolved failure or skipped 409 state
 * so Cloudflare Cron telemetry accurately reflects non-completed trigger invocations.
 */
async function executeScheduledInvocation(controller, env, options = {}) {
  const result = await triggerMonitoringCycle({ controller, env, ...options });
  if (!result.ok) {
    throw new Error(
      `[signalstack-cron] Trigger unsuccessful (outcome=${result.outcome}, status=${
        result.status ?? 'none'
      }, executionId=${result.executionId}, attempts=${result.attempts})`
    );
  }
  return result;
}

export default {
  /**
   * Cloudflare Cron Trigger handler. Wraps async network I/O in ctx.waitUntil().
   */
  async scheduled(controller, env, ctx) {
    const work = executeScheduledInvocation(controller, env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(work);
      return;
    }
    await work;
  },

  /**
   * Disables unauthenticated public HTTP invocations of the cron Worker.
   */
  async fetch() {
    return new Response(
      JSON.stringify({
        error: 'Not found',
      }),
      {
        status: 404,
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );
  },
};
