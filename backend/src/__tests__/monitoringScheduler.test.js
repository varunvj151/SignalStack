// src/__tests__/monitoringScheduler.test.js
// Offline unit tests for the automatic monitoring background scheduler.

const EventEmitter = require('events');
jest.mock('../models/Incident');
const Incident = require('../models/Incident');
const { SsrfBlockedError } = require('../services/monitoringService');
const {
  DEFAULT_INTERVAL_MS,
  DEFAULT_CONCURRENCY,
  parseSchedulerConfig,
  createMonitoringScheduler,
} = require('../services/monitoringScheduler');

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('monitoringScheduler', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Incident.findOne.mockResolvedValue(null);
    Incident.findOneAndUpdate.mockResolvedValue(null);
    Incident.create.mockResolvedValue({ _id: 'inc-default' });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // ── 1 & 2. Startup, timer behavior, duplicate prevention & stop ────────────

  it('should start cleanly without triggering an immediate cycle, and stop cleanly', async () => {
    jest.useFakeTimers();

    const ProjectModel = {
      find: jest.fn().mockResolvedValue([]),
    };
    const MonitorCheckModel = {
      create: jest.fn(),
    };
    const checkUrl = jest.fn();

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const startRes = scheduler.start({ intervalMs: 60000, concurrency: 3 });

    expect(startRes).toEqual({
      started: true,
      alreadyRunning: false,
      config: {
        intervalMs: 60000,
        concurrency: 3,
        timeoutMs: 10000,
      },
    });
    expect(scheduler.getStatus().isRunning).toBe(true);

    // Must NOT trigger an immediate monitoring cycle at startup
    expect(ProjectModel.find).not.toHaveBeenCalled();

    // Advance one interval -> runs one cycle
    await jest.advanceTimersByTimeAsync(60000);
    expect(ProjectModel.find).toHaveBeenCalledTimes(1);

    await scheduler.stop();
    expect(scheduler.getStatus().isRunning).toBe(false);
    expect(scheduler.getStatus().hasStopped).toBe(true);

    // Advancing timers after stop must NOT trigger any further cycles
    await jest.advanceTimersByTimeAsync(120000);
    expect(ProjectModel.find).toHaveBeenCalledTimes(1);
  });

  it('should prevent duplicate scheduler instances when start() is called repeatedly', async () => {
    jest.useFakeTimers();
    const setIntervalSpy = jest.spyOn(global, 'setInterval');

    const ProjectModel = { find: jest.fn().mockResolvedValue([]) };
    const MonitorCheckModel = { create: jest.fn() };
    const checkUrl = jest.fn();

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const firstStart = scheduler.start({ intervalMs: 60000 });
    const secondStart = scheduler.start({ intervalMs: 60000 });

    expect(firstStart.started).toBe(true);
    expect(secondStart.started).toBe(false);
    expect(secondStart.alreadyRunning).toBe(true);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    await scheduler.stop();
  });

  // ── 3 & 4. Checking registered projects & saving via MonitorCheck ──────────

  it('should check all registered projects and persist results in MonitorCheck', async () => {
    const projects = [
      { _id: 'proj-1', url: 'https://musifyq.netlify.app' },
      { _id: 'proj-2', url: 'https://api.example.com/health' },
    ];
    const ProjectModel = {
      find: jest.fn().mockResolvedValueOnce(projects),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockImplementation(async (doc) => ({ _id: 'chk', ...doc })),
    };

    const checkedAt = new Date('2026-11-29T12:00:00.000Z');
    const checkUrl = jest
      .fn()
      .mockResolvedValueOnce({
        checkedAt,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 41,
        isReachable: true,
        errorType: null,
      })
      .mockResolvedValueOnce({
        checkedAt,
        status: 'down',
        statusCode: 503,
        responseTimeMs: 120,
        isReachable: true,
        errorType: 'http_error',
      });

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const summary = await scheduler.runCycle();

    expect(summary).toEqual({ checkedCount: 2, failedCount: 0 });
    expect(ProjectModel.find).toHaveBeenCalledWith({}, '_id owner url');
    expect(checkUrl).toHaveBeenCalledWith('https://musifyq.netlify.app', { timeoutMs: 10000 });
    expect(checkUrl).toHaveBeenCalledWith('https://api.example.com/health', { timeoutMs: 10000 });
    expect(MonitorCheckModel.create).toHaveBeenCalledTimes(2);
    expect(MonitorCheckModel.create).toHaveBeenNthCalledWith(1, {
      project: 'proj-1',
      checkedAt,
      status: 'up',
      statusCode: 200,
      responseTimeMs: 41,
      isReachable: true,
      errorType: null,
    });
    expect(MonitorCheckModel.create).toHaveBeenNthCalledWith(2, {
      project: 'proj-2',
      checkedAt,
      status: 'down',
      statusCode: 503,
      responseTimeMs: 120,
      isReachable: true,
      errorType: 'http_error',
    });
  });

  it('should integrate with real monitoringService & SSRF guard without bypassing SSRF checks', async () => {
    const dns = require('dns');
    const https = require('https');
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const ProjectModel = {
      find: jest.fn().mockResolvedValueOnce([
        { _id: 'proj-ssrf', url: 'http://169.254.169.254/latest/meta-data/' },
        { _id: 'proj-public', url: 'https://musifyq.netlify.app' },
      ]),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockImplementation(async (doc) => doc),
    };

    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    jest.spyOn(https, 'request').mockImplementationOnce((_opts, onResponse) => {
      const req = new EventEmitter();
      req.setTimeout = jest.fn();
      req.destroy = jest.fn();
      req.end = jest.fn(() => {
        onResponse({ statusCode: 200, resume: jest.fn(), destroy: jest.fn() });
      });
      return req;
    });

    // Omit checkUrl so the scheduler uses the real checkWebsiteHealth service
    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
    });

    const summary = await scheduler.runCycle();

    expect(summary).toEqual({ checkedCount: 1, failedCount: 1 });
    expect(MonitorCheckModel.create).toHaveBeenCalledTimes(1);
    expect(MonitorCheckModel.create.mock.calls[0][0].project).toBe('proj-public');
    expect(errorSpy).toHaveBeenCalled();
  });

  // ── 5. Failure isolation ───────────────────────────────────────────────────

  it('should isolate individual project failures (SSRF or DB error) so other projects still finish', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const ProjectModel = {
      find: jest.fn().mockResolvedValueOnce([
        { _id: 'proj-1', url: 'http://127.0.0.1:8080' },
        { _id: 'proj-2', url: 'https://db-fail.example.com' },
        { _id: 'proj-3', url: 'https://healthy.example.com' },
      ]),
    };

    const checkedAt = new Date();
    const checkUrl = jest
      .fn()
      .mockRejectedValueOnce(new SsrfBlockedError())
      .mockResolvedValueOnce({
        checkedAt,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 25,
        isReachable: true,
        errorType: null,
      })
      .mockResolvedValueOnce({
        checkedAt,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 30,
        isReachable: true,
        errorType: null,
      });

    const MonitorCheckModel = {
      create: jest
        .fn()
        .mockRejectedValueOnce(new Error('Transient DB write failure'))
        .mockResolvedValueOnce({ _id: 'saved-3' }),
    };

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const summary = await scheduler.runCycle();

    expect(summary).toEqual({ checkedCount: 1, failedCount: 2 });
    expect(checkUrl).toHaveBeenCalledTimes(3);
    expect(MonitorCheckModel.create).toHaveBeenCalledTimes(2);
    expect(MonitorCheckModel.create.mock.calls[1][0].project).toBe('proj-3');
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  // ── 6. Concurrency limit & slow-target isolation ───────────────────────────

  it('should enforce concurrency limit and not let one slow check block other workers', async () => {
    const projects = Array.from({ length: 6 }, (_, idx) => ({
      _id: `proj-${idx + 1}`,
      url: `https://site${idx + 1}.example.com`,
    }));

    const ProjectModel = {
      find: jest.fn().mockResolvedValueOnce(projects),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockResolvedValue({}),
    };

    let currentInFlight = 0;
    let maxInFlight = 0;
    const completionOrder = [];
    const slowGate = createDeferred();

    const checkUrl = jest.fn(async (url) => {
      currentInFlight += 1;
      maxInFlight = Math.max(maxInFlight, currentInFlight);

      if (url.includes('site1')) {
        // Hold project 1 open while fast projects complete on the other worker slot
        await slowGate.promise;
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      currentInFlight -= 1;
      completionOrder.push(url);

      return {
        checkedAt: new Date(),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 10,
        isReachable: true,
        errorType: null,
      };
    });

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const cyclePromise = scheduler.runCycle({ concurrency: 2 });

    // Wait briefly so worker 2 finishes sites 2..6 even while site 1 is blocked
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(completionOrder).toHaveLength(5);
    expect(completionOrder).not.toContain('https://site1.example.com');
    expect(maxInFlight).toBe(2);

    slowGate.resolve();
    const summary = await cyclePromise;

    expect(summary).toEqual({ checkedCount: 6, failedCount: 0 });
    expect(maxInFlight).toBe(2);
  });

  // ── 7. Overlapping cycle prevention ────────────────────────────────────────

  it('should prevent overlapping monitoring cycles within the same process', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const gate = createDeferred();

    const ProjectModel = {
      find: jest.fn().mockResolvedValueOnce([{ _id: 'proj-1', url: 'https://a.example.com' }]),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockResolvedValue({}),
    };
    const checkUrl = jest.fn(async () => {
      await gate.promise;
      return {
        checkedAt: new Date(),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 10,
        isReachable: true,
        errorType: null,
      };
    });

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    const firstCycle = scheduler.runCycle();
    expect(scheduler.getStatus().isCycleActive).toBe(true);

    // Triggering a second cycle while the first is in progress must skip immediately
    const secondResult = await scheduler.runCycle();
    expect(secondResult).toEqual({ skipped: true, reason: 'cycle_in_progress' });
    expect(ProjectModel.find).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();

    gate.resolve();
    const firstResult = await firstCycle;
    expect(firstResult).toEqual({ checkedCount: 1, failedCount: 0 });
    expect(scheduler.getStatus().isCycleActive).toBe(false);
  });

  // ── 8. Configuration validation ────────────────────────────────────────────

  describe('configuration validation', () => {
    it('should provide safe defaults when env vars are unset', () => {
      const config = parseSchedulerConfig({}, {});

      expect(config).toEqual({
        intervalMs: DEFAULT_INTERVAL_MS,
        concurrency: DEFAULT_CONCURRENCY,
        timeoutMs: 10000,
      });
    });

    it('should warn and fall back to safe defaults for invalid env or override values', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const badConfig = parseSchedulerConfig(
        {},
        {
          MONITOR_INTERVAL_MS: '-500',
          MONITOR_CONCURRENCY: 'abc',
          MONITOR_TIMEOUT_MS: '50',
        }
      );

      expect(badConfig).toEqual({
        intervalMs: DEFAULT_INTERVAL_MS,
        concurrency: DEFAULT_CONCURRENCY,
        timeoutMs: 10000,
      });
      expect(warnSpy).toHaveBeenCalledTimes(3);

      const outOfBoundsConfig = parseSchedulerConfig({
        intervalMs: 9999999999,
        concurrency: 0,
        timeoutMs: 1.5,
      });

      expect(outOfBoundsConfig).toEqual({
        intervalMs: DEFAULT_INTERVAL_MS,
        concurrency: DEFAULT_CONCURRENCY,
        timeoutMs: 10000,
      });
    });
  });

  // ── 9. Graceful shutdown stops new work & waits for active checks ──────────

  it('should stop queuing new work, wait for in-flight checks on stop(), and reject later cycles', async () => {
    const projects = [
      { _id: 'proj-1', url: 'https://one.example.com' },
      { _id: 'proj-2', url: 'https://two.example.com' },
      { _id: 'proj-3', url: 'https://three.example.com' },
    ];
    const ProjectModel = {
      find: jest.fn().mockResolvedValue(projects),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockResolvedValue({}),
    };

    const inFlightGate = createDeferred();
    let startedCheck = false;
    let finishedCheck = false;

    const checkUrl = jest.fn(async () => {
      startedCheck = true;
      await inFlightGate.promise;
      finishedCheck = true;
      return {
        checkedAt: new Date(),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 15,
        isReachable: true,
        errorType: null,
      };
    });

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
    });

    scheduler.start({ intervalMs: 60000, concurrency: 1 });
    const cyclePromise = scheduler.runCycle();

    // Yield to allow proj-1 to start
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(startedCheck).toBe(true);

    let stopResolved = false;
    const stopPromise = scheduler.stop().then(() => {
      stopResolved = true;
    });

    // stop() must wait for the active check (proj-1) to finish
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stopResolved).toBe(false);

    inFlightGate.resolve();
    await stopPromise;
    await cyclePromise;

    expect(stopResolved).toBe(true);
    expect(finishedCheck).toBe(true);
    // proj-2 and proj-3 must NOT be started after stop() was requested
    expect(checkUrl).toHaveBeenCalledTimes(1);

    // Attempting another cycle after shutdown must skip cleanly
    const postStopResult = await scheduler.runCycle();
    expect(postStopResult).toEqual({ skipped: true, reason: 'stopped' });
  });

  // ── 10. Incident detection, recovery & failure isolation ───────────────────

  it('should create, increment, and resolve incidents across scheduled cycles', async () => {
    const t0 = new Date('2026-11-30T10:00:00.000Z');
    const t1 = new Date('2026-11-30T10:05:00.000Z');
    const t2 = new Date('2026-11-30T10:12:30.000Z');

    const ProjectModel = {
      find: jest.fn().mockResolvedValue([{ _id: 'proj-inc', url: 'https://app.example.com' }]),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockImplementation(async (doc) => ({ _id: 'chk-1', ...doc })),
    };

    const checkUrl = jest
      .fn()
      .mockResolvedValueOnce({
        checkedAt: t0,
        status: 'down',
        statusCode: 502,
        responseTimeMs: 80,
        isReachable: true,
        errorType: 'http_error',
      })
      .mockResolvedValueOnce({
        checkedAt: t1,
        status: 'down',
        statusCode: null,
        responseTimeMs: 10000,
        isReachable: false,
        errorType: 'timeout',
      })
      .mockResolvedValueOnce({
        checkedAt: t2,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 35,
        isReachable: true,
        errorType: null,
      });

    // Stateful in-memory IncidentModel backing real incidentService behavior.
    const storedIncidents = [];
    const IncidentModel = {
      findOneAndUpdate: jest.fn(async (filter, update) => {
        const match = storedIncidents.find((inc) => {
          if (filter._id && inc._id !== filter._id) return false;
          if (filter.project && inc.project !== filter.project) return false;
          if (filter.status && inc.status !== filter.status) return false;
          return true;
        });
        if (!match) return null;
        if (update.$inc && update.$inc.failureCount) {
          match.failureCount += update.$inc.failureCount;
        }
        if (update.$set) {
          Object.assign(match, update.$set);
        }
        return { ...match };
      }),
      create: jest.fn(async (doc) => {
        const created = { _id: `inc-${storedIncidents.length + 1}`, ...doc };
        storedIncidents.push(created);
        return { ...created };
      }),
      findOne: jest.fn(async (filter) => {
        const match = storedIncidents.find(
          (inc) => inc.project === filter.project && inc.status === filter.status
        );
        return match ? { ...match } : null;
      }),
    };

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
      IncidentModel,
    });

    // Cycle 1: Down -> opens incident with failureCount 1
    await scheduler.runCycle();
    expect(storedIncidents).toHaveLength(1);
    expect(storedIncidents[0]).toMatchObject({
      project: 'proj-inc',
      status: 'open',
      startedAt: t0,
      lastCheckedAt: t0,
      failureCount: 1,
      resolvedAt: null,
      durationMs: null,
      lastErrorType: 'http_error',
    });

    // Cycle 2: Still down -> updates same open incident (failureCount = 2)
    await scheduler.runCycle();
    expect(storedIncidents).toHaveLength(1);
    expect(storedIncidents[0]).toMatchObject({
      status: 'open',
      startedAt: t0,
      lastCheckedAt: t1,
      failureCount: 2,
      resolvedAt: null,
      lastErrorType: 'timeout',
    });

    // Cycle 3: Recovers -> resolves incident and computes durationMs (12.5 minutes)
    await scheduler.runCycle();
    expect(storedIncidents).toHaveLength(1);
    expect(storedIncidents[0]).toMatchObject({
      status: 'resolved',
      startedAt: t0,
      resolvedAt: t2,
      lastCheckedAt: t2,
      failureCount: 2,
      durationMs: 750000,
    });
  });

  it('should not fail checks or crash the scheduler if incident persistence throws', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const checkedAt = new Date('2026-11-30T11:00:00.000Z');

    const ProjectModel = {
      find: jest.fn().mockResolvedValue([
        { _id: 'proj-1', url: 'https://down.example.com' },
        { _id: 'proj-2', url: 'https://up.example.com' },
      ]),
    };
    const MonitorCheckModel = {
      create: jest.fn().mockImplementation(async (doc) => ({ _id: 'chk', ...doc })),
    };
    const checkUrl = jest
      .fn()
      .mockResolvedValueOnce({
        checkedAt,
        status: 'down',
        statusCode: 500,
        responseTimeMs: 40,
        isReachable: true,
        errorType: 'http_error',
      })
      .mockResolvedValueOnce({
        checkedAt,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 20,
        isReachable: true,
        errorType: null,
      });

    const failingIncidentModel = {
      findOneAndUpdate: jest.fn().mockRejectedValue(new Error('Incident collection unavailable')),
      create: jest.fn().mockRejectedValue(new Error('Incident collection unavailable')),
      findOne: jest.fn().mockRejectedValue(new Error('Incident collection unavailable')),
    };

    const scheduler = createMonitoringScheduler({
      ProjectModel,
      MonitorCheckModel,
      checkUrl,
      IncidentModel: failingIncidentModel,
    });

    const summary = await scheduler.runCycle();

    expect(summary).toEqual({ checkedCount: 2, failedCount: 0 });
    expect(MonitorCheckModel.create).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});
