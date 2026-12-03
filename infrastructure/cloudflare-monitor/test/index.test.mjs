import test from 'node:test';
import assert from 'node:assert/strict';

import worker, {
  parseRequestTimeoutMs,
  parseMaxRetryAttempts,
  parseRetryDelayMs,
  normalizeBackendBaseUrl,
  buildMonitorExecutionId,
  buildMonitorTriggerRequest,
  triggerMonitoringCycle,
} from '../src/index.js';

function createCapturingLogger() {
  const entries = [];
  return {
    entries,
    log: (msg) => entries.push({ level: 'log', msg }),
    warn: (msg) => entries.push({ level: 'warn', msg }),
    error: (msg) => entries.push({ level: 'error', msg }),
  };
}

test('parameter parsers parse valid values and clamp bounds safely', () => {
  assert.equal(parseRequestTimeoutMs(undefined), 55000);
  assert.equal(parseRequestTimeoutMs(''), 55000);
  assert.equal(parseRequestTimeoutMs('abc'), 55000);
  assert.equal(parseRequestTimeoutMs('500'), 55000);
  assert.equal(parseRequestTimeoutMs('45000'), 45000);
  assert.equal(parseRequestTimeoutMs('999999'), 120000);

  assert.equal(parseMaxRetryAttempts(undefined), 2);
  assert.equal(parseMaxRetryAttempts('0'), 0);
  assert.equal(parseMaxRetryAttempts('3'), 3);
  assert.equal(parseMaxRetryAttempts('99'), 3);
  assert.equal(parseMaxRetryAttempts('-1'), 2);

  assert.equal(parseRetryDelayMs(undefined), 2000);
  assert.equal(parseRetryDelayMs('0'), 0);
  assert.equal(parseRetryDelayMs('1500'), 1500);
  assert.equal(parseRetryDelayMs('99999'), 10000);
});

test('normalizeBackendBaseUrl trims trailing slashes and rejects unsafe URLs', () => {
  assert.equal(
    normalizeBackendBaseUrl('https://signalstack-api.onrender.com///'),
    'https://signalstack-api.onrender.com'
  );
  assert.equal(normalizeBackendBaseUrl('http://localhost:5000/'), 'http://localhost:5000');

  assert.throws(() => normalizeBackendBaseUrl(''), /BACKEND_URL is not configured/);
  assert.throws(() => normalizeBackendBaseUrl('not-a-url'), /valid http or https/);
  assert.throws(() => normalizeBackendBaseUrl('ftp://example.com'), /http or https/);
  assert.throws(
    () => normalizeBackendBaseUrl('https://user:pass@example.com'),
    /embedded credentials/
  );
});

test('buildMonitorTriggerRequest attaches POST /api/internal/monitor-cycle and auth headers', () => {
  const req = buildMonitorTriggerRequest({
    backendUrl: 'https://signalstack.onrender.com/',
    monitorSecret: 'super-secret-monitor-token-value',
    executionId: 'cron-1796200000000',
  });

  assert.equal(req.endpoint, 'https://signalstack.onrender.com/api/internal/monitor-cycle');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['X-Monitor-Secret'], 'super-secret-monitor-token-value');
  assert.equal(req.headers['X-Monitor-Execution-Id'], 'cron-1796200000000');
  assert.deepEqual(JSON.parse(req.body), { executionId: 'cron-1796200000000' });

  assert.throws(
    () =>
      buildMonitorTriggerRequest({
        backendUrl: 'https://signalstack.onrender.com',
        monitorSecret: '   ',
      }),
    /MONITOR_TRIGGER_SECRET is not configured/
  );
});

test('triggerMonitoringCycle distinguishes 202 accepted vs 200 duplicate completion', async () => {
  const logger = createCapturingLogger();
  const secret = 'cron-worker-top-secret-value-xyz';

  const acceptedRes = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205300000 },
    env: { BACKEND_URL: 'https://api.signalstack.example/', MONITOR_TRIGGER_SECRET: secret },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          success: true,
          message: 'Monitoring cycle accepted.',
          data: { accepted: true, status: 'accepted' },
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } }
      ),
    logger,
  });

  assert.equal(acceptedRes.ok, true);
  assert.equal(acceptedRes.accepted, true);
  assert.equal(acceptedRes.completed, false);
  assert.equal(acceptedRes.duplicate, false);
  assert.equal(acceptedRes.status, 202);
  assert.equal(acceptedRes.outcome, 'accepted');
  assert.equal(acceptedRes.attempts, 1);

  const duplicateRes = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205300000 },
    env: { BACKEND_URL: 'https://api.signalstack.example/', MONITOR_TRIGGER_SECRET: secret },
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          success: true,
          message: 'Scheduled execution already processed.',
          data: { accepted: false, duplicate: true, status: 'duplicate' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      ),
    logger,
  });

  assert.equal(duplicateRes.ok, true);
  assert.equal(duplicateRes.accepted, false);
  assert.equal(duplicateRes.completed, true);
  assert.equal(duplicateRes.duplicate, true);
  assert.equal(duplicateRes.status, 200);
  assert.equal(duplicateRes.outcome, 'duplicate');
});

test('triggerMonitoringCycle retries transient 502/503/504 with identical executionId and backoff', async () => {
  const logger = createCapturingLogger();
  const executionIdsSeen = [];
  const delays = [];
  const secret = 'retry-secret-must-stay-hidden';
  let callCount = 0;

  const mockFetch = async (_url, init) => {
    callCount += 1;
    executionIdsSeen.push(init.headers['X-Monitor-Execution-Id']);

    if (callCount === 1) {
      return new Response(JSON.stringify({ success: false, message: 'DB booting' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (callCount === 2) {
      return new Response(JSON.stringify({ success: false, message: 'Bad Gateway' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ success: true, data: { accepted: true, status: 'accepted' } }),
      { status: 202, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205400000 },
    env: {
      BACKEND_URL: 'https://api.signalstack.example',
      MONITOR_TRIGGER_SECRET: secret,
      MAX_RETRY_ATTEMPTS: '2',
      RETRY_DELAY_MS: '1500',
    },
    fetchImpl: mockFetch,
    sleepImpl: async (ms) => {
      delays.push(ms);
    },
    logger,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 202);
  assert.equal(result.attempts, 3);
  assert.deepEqual(delays, [1500, 3000]);
  assert.deepEqual(executionIdsSeen, [
    'cron-1796205400000',
    'cron-1796205400000',
    'cron-1796205400000',
  ]);
  assert.equal(
    logger.entries.some((entry) => entry.msg.includes(secret)),
    false
  );
});

test('triggerMonitoringCycle retries timeouts and resolves cleanly if backend already completed on retry (200 duplicate)', async () => {
  const logger = createCapturingLogger();
  const executionIdsSeen = [];
  let attempt = 0;

  const mockFetch = (_url, init) => {
    attempt += 1;
    executionIdsSeen.push(init.headers['X-Monitor-Execution-Id']);

    if (attempt === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }

    return Promise.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { accepted: false, duplicate: true, status: 'duplicate' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
  };

  const result = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205500000 },
    env: {
      BACKEND_URL: 'https://api.signalstack.example',
      MONITOR_TRIGGER_SECRET: 'timeout-retry-secret',
      REQUEST_TIMEOUT_MS: '1000',
      MAX_RETRY_ATTEMPTS: '1',
      RETRY_DELAY_MS: '10',
    },
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
    logger,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.duplicate, true);
  assert.equal(result.attempts, 2);
  assert.deepEqual(executionIdsSeen, ['cron-1796205500000', 'cron-1796205500000']);
});

test('triggerMonitoringCycle stops bounded retries cleanly on exhausted network/504 errors', async () => {
  const logger = createCapturingLogger();
  let calls = 0;

  const result = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205550000 },
    env: {
      BACKEND_URL: 'https://api.signalstack.example',
      MONITOR_TRIGGER_SECRET: 'bounded-secret',
      MAX_RETRY_ATTEMPTS: '2',
      RETRY_DELAY_MS: '1',
    },
    fetchImpl: async () => {
      calls += 1;
      return new Response('Gateway Timeout', { status: 504 });
    },
    sleepImpl: async () => {},
    logger,
  });

  assert.equal(calls, 3);
  assert.equal(result.ok, false);
  assert.equal(result.status, 504);
  assert.equal(result.attempts, 3);
});

test('triggerMonitoringCycle does NOT retry 401 auth errors and never exposes secrets', async () => {
  const logger = createCapturingLogger();
  const secret = 'must-never-appear-in-worker-logs-987654';
  let calls = 0;

  const result = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205900000 },
    env: {
      BACKEND_URL: 'https://api.signalstack.example',
      MONITOR_TRIGGER_SECRET: secret,
      MAX_RETRY_ATTEMPTS: '3',
    },
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          success: false,
          message: 'Unauthorized monitor trigger request.',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    },
    logger,
  });

  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.attempts, 1);
  assert.equal(logger.entries[0].level, 'error');
  for (const entry of logger.entries) {
    assert.equal(entry.msg.includes(secret), false);
  }
});

test('triggerMonitoringCycle treats HTTP 409 explicitly as skipped/non-completed (ok: false)', async () => {
  const logger = createCapturingLogger();
  let calls = 0;

  const result = await triggerMonitoringCycle({
    controller: { scheduledTime: 1796205600000 },
    env: {
      BACKEND_URL: 'https://api.signalstack.example',
      MONITOR_TRIGGER_SECRET: 'worker-secret-409',
      MAX_RETRY_ATTEMPTS: '2',
    },
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          success: false,
          message: 'A monitoring cycle is already running.',
          data: { accepted: false, status: 'cycle_in_progress' },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      );
    },
    logger,
  });

  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.skipped, true);
  assert.equal(result.accepted, false);
  assert.equal(result.completed, false);
  assert.equal(result.status, 409);
  assert.equal(result.outcome, 'cycle_in_progress');
  assert.equal(logger.entries[0].level, 'warn');
});

test('Worker scheduled handler rejects ctx.waitUntil on failure or 409 so telemetry records errors', async () => {
  const originalFetch = globalThis.fetch;
  const secret = 'scheduled-error-telemetry-secret';

  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });

    const awaitedAuthFailure = [];
    await worker.scheduled(
      { scheduledTime: 1796206800000 },
      {
        BACKEND_URL: 'https://api.signalstack.example',
        MONITOR_TRIGGER_SECRET: secret,
        MAX_RETRY_ATTEMPTS: '0',
      },
      { waitUntil: (p) => awaitedAuthFailure.push(p) }
    );
    await assert.rejects(awaitedAuthFailure[0], (err) => {
      assert.match(err.message, /status=401/);
      assert.equal(err.message.includes(secret), false);
      return true;
    });

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ success: false, data: { status: 'cycle_in_progress' } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      );

    const awaitedConflict = [];
    await worker.scheduled(
      { scheduledTime: 1796206900000 },
      {
        BACKEND_URL: 'https://api.signalstack.example',
        MONITOR_TRIGGER_SECRET: secret,
      },
      { waitUntil: (p) => awaitedConflict.push(p) }
    );
    await assert.rejects(awaitedConflict[0], /outcome=cycle_in_progress/);

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ success: true, data: { accepted: true, status: 'accepted' } }),
        { status: 202, headers: { 'Content-Type': 'application/json' } }
      );

    const awaitedSuccess = [];
    await worker.scheduled(
      { scheduledTime: 1796207000000 },
      {
        BACKEND_URL: 'https://api.signalstack.example',
        MONITOR_TRIGGER_SECRET: secret,
      },
      { waitUntil: (p) => awaitedSuccess.push(p) }
    );
    const outcome = await awaitedSuccess[0];
    assert.equal(outcome.ok, true);
    assert.equal(outcome.status, 202);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker fetch handler blocks public unauthenticated HTTP triggers with 404', async () => {
  const response = await worker.fetch(new Request('https://worker.example.com/', { method: 'POST' }));
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.deepEqual(body, { error: 'Not found' });
});
