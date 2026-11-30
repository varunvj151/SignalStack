// src/services/monitoringScheduler.js
// Single-process background scheduler for periodic website health checks.
//
// Important architecture limitation:
//   Overlapping-cycle and duplicate-instance guards apply ONLY within a single
//   Node.js process. When scaling to multiple server instances or Kubernetes
//   replicas, distributed locking or a shared job queue is required.

const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const { DEFAULT_TIMEOUT_MS, checkWebsiteHealth } = require('./monitoringService');
const { safeProcessCheckForIncident } = require('./incidentService');
const realtimeService = require('./realtimeService');

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours (prevents 32-bit timer overflow)

const DEFAULT_CONCURRENCY = 5;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 20;

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 30000;

function parseBoundedInt(rawValue, { name, defaultValue, min, max }) {
  if (rawValue === undefined || rawValue === null) {
    return defaultValue;
  }

  if (typeof rawValue === 'string' && rawValue.trim() === '') {
    return defaultValue;
  }

  let parsed;
  if (typeof rawValue === 'number') {
    parsed = rawValue;
  } else if (typeof rawValue === 'string' && /^\d+$/.test(rawValue.trim())) {
    parsed = Number(rawValue.trim());
  } else {
    console.warn(
      `Invalid ${name} configuration; falling back to safe default (${defaultValue}).`
    );
    return defaultValue;
  }

  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    console.warn(
      `Out-of-bounds ${name} configuration (${parsed}); must be between ${min} and ${max}. ` +
        `Falling back to safe default (${defaultValue}).`
    );
    return defaultValue;
  }

  return parsed;
}

/**
 * Resolves and validates scheduler settings from explicit overrides or env vars.
 * Invalid or out-of-range values fall back safely to defaults with a warning.
 */
function parseSchedulerConfig(overrides = {}, env = process.env) {
  const intervalSource =
    overrides.intervalMs !== undefined ? overrides.intervalMs : env.MONITOR_INTERVAL_MS;
  const concurrencySource =
    overrides.concurrency !== undefined ? overrides.concurrency : env.MONITOR_CONCURRENCY;
  const timeoutSource =
    overrides.timeoutMs !== undefined ? overrides.timeoutMs : env.MONITOR_TIMEOUT_MS;

  return {
    intervalMs: parseBoundedInt(intervalSource, {
      name: 'MONITOR_INTERVAL_MS',
      defaultValue: DEFAULT_INTERVAL_MS,
      min: MIN_INTERVAL_MS,
      max: MAX_INTERVAL_MS,
    }),
    concurrency: parseBoundedInt(concurrencySource, {
      name: 'MONITOR_CONCURRENCY',
      defaultValue: DEFAULT_CONCURRENCY,
      min: MIN_CONCURRENCY,
      max: MAX_CONCURRENCY,
    }),
    timeoutMs: parseBoundedInt(timeoutSource, {
      name: 'MONITOR_TIMEOUT_MS',
      defaultValue: DEFAULT_TIMEOUT_MS,
      min: MIN_TIMEOUT_MS,
      max: MAX_TIMEOUT_MS,
    }),
  };
}

/**
 * Shared-cursor worker pool that limits concurrent checks without letting one
 * slow target stall independent targets on other worker slots.
 */
async function runWithConcurrency(items, concurrency, shouldStop, workerFn) {
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);

  async function worker() {
    while (nextIndex < items.length && !shouldStop()) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      await workerFn(items[currentIndex]);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

/**
 * Factory creating a self-contained monitoring scheduler instance.
 * Useful both as the default app singleton and for isolated unit testing.
 */
function createMonitoringScheduler(deps = {}) {
  const ProjectModel = deps.ProjectModel || Project;
  const MonitorCheckModel = deps.MonitorCheckModel || MonitorCheck;
  const checkUrl = deps.checkUrl || checkWebsiteHealth;
  const IncidentModel = deps.IncidentModel;
  const realtime = deps.realtimeService || realtimeService;
  const processIncident =
    deps.processIncident ||
    ((check) =>
      safeProcessCheckForIncident(
        check,
        IncidentModel ? { IncidentModel } : {}
      ));

  let intervalHandle = null;
  let isRunning = false;
  let hasStopped = false;
  let activeCyclePromise = null;
  let activeConfig = parseSchedulerConfig();

  async function checkSingleProject(project, timeoutMs) {
    if (hasStopped) {
      return { ok: false, skipped: true };
    }

    try {
      const result = await checkUrl(project.url, { timeoutMs });

      const checkPayload = {
        project: project._id,
        checkedAt: result.checkedAt,
        status: result.status,
        statusCode: result.statusCode,
        responseTimeMs: result.responseTimeMs,
        isReachable: result.isReachable,
        errorType: result.errorType,
      };

      const savedCheck = await MonitorCheckModel.create(checkPayload);
      const persistedCheck =
        savedCheck && savedCheck.project && savedCheck.status
          ? savedCheck
          : checkPayload;

      const ownerId = project && project.owner;

      if (realtime && typeof realtime.emitCheckCompleted === 'function') {
        try {
          realtime.emitCheckCompleted(ownerId, persistedCheck);
        } catch (emitError) {
          console.error(
            `Realtime check emit failed for project ${project && project._id}: ${
              emitError.name || 'Error'
            }`
          );
        }
      }

      // Update incident state safely so incident persistence errors never fail a check.
      let incidentResult = null;
      try {
        incidentResult = await processIncident(persistedCheck);
      } catch (incidentError) {
        console.error(
          `Incident processing failed for project ${project && project._id}: ${
            incidentError.name || 'Error'
          }`
        );
      }

      if (
        incidentResult &&
        realtime &&
        typeof realtime.emitIncidentLifecycleEvent === 'function'
      ) {
        try {
          realtime.emitIncidentLifecycleEvent(ownerId, incidentResult);
        } catch (emitError) {
          console.error(
            `Realtime incident emit failed for project ${project && project._id}: ${
              emitError.name || 'Error'
            }`
          );
        }
      }

      return { ok: true };
    } catch (error) {
      // Isolate single-project errors (SSRF blocks, invalid project URL, DB failure)
      // so the rest of the projects in this cycle continue uninterrupted.
      console.error(
        `Scheduled check failed for project ${project && project._id}: ${error.name || 'Error'}`
      );
      return { ok: false };
    }
  }

  function runCycle(cycleOptions = {}) {
    if (hasStopped) {
      return Promise.resolve({ skipped: true, reason: 'stopped' });
    }

    if (activeCyclePromise !== null) {
      console.warn('Monitoring cycle skipped: previous cycle is still in progress.');
      return Promise.resolve({ skipped: true, reason: 'cycle_in_progress' });
    }

    const cycleConfig = isRunning
      ? activeConfig
      : parseSchedulerConfig(cycleOptions);

    const cycle = (async () => {
      try {
        const projects = await ProjectModel.find({}, '_id owner url');
        if (!Array.isArray(projects) || projects.length === 0 || hasStopped) {
          return { checkedCount: 0, failedCount: 0 };
        }

        let checkedCount = 0;
        let failedCount = 0;

        await runWithConcurrency(
          projects,
          cycleConfig.concurrency,
          () => hasStopped,
          async (project) => {
            const outcome = await checkSingleProject(project, cycleConfig.timeoutMs);
            if (outcome.skipped) {
              return;
            }
            if (outcome.ok) {
              checkedCount += 1;
            } else {
              failedCount += 1;
            }
          }
        );

        return { checkedCount, failedCount };
      } catch (error) {
        console.error(`Monitoring cycle error: ${error.message}`);
        return { checkedCount: 0, failedCount: 0, error: true };
      } finally {
        activeCyclePromise = null;
      }
    })();

    // Assign synchronously before any await settles so concurrent callers see it immediately.
    activeCyclePromise = cycle;
    return cycle;
  }

  function start(options = {}) {
    if (isRunning || intervalHandle !== null) {
      return {
        started: false,
        alreadyRunning: true,
        config: activeConfig,
      };
    }

    activeConfig = parseSchedulerConfig(options);
    hasStopped = false;
    isRunning = true;

    intervalHandle = setInterval(() => {
      void runCycle();
    }, activeConfig.intervalMs);

    if (intervalHandle && typeof intervalHandle.unref === 'function') {
      intervalHandle.unref();
    }

    console.log(
      `Monitoring scheduler started (interval: ${activeConfig.intervalMs}ms, ` +
        `concurrency: ${activeConfig.concurrency}).`
    );

    return {
      started: true,
      alreadyRunning: false,
      config: activeConfig,
    };
  }

  async function stop() {
    hasStopped = true;
    isRunning = false;

    if (intervalHandle !== null) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }

    if (activeCyclePromise !== null) {
      await activeCyclePromise;
    }
  }

  function getStatus() {
    return {
      isRunning,
      hasStopped,
      isCycleActive: activeCyclePromise !== null,
      config: activeConfig,
    };
  }

  return {
    start,
    stop,
    runCycle,
    getStatus,
  };
}

// Default application-wide singleton scheduler used by server.js
const defaultScheduler = createMonitoringScheduler();

module.exports = {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  DEFAULT_CONCURRENCY,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
  parseSchedulerConfig,
  createMonitoringScheduler,
  startMonitoringScheduler: (options) => defaultScheduler.start(options),
  stopMonitoringScheduler: () => defaultScheduler.stop(),
  runMonitoringCycle: (options) => defaultScheduler.runCycle(options),
  getSchedulerStatus: () => defaultScheduler.getStatus(),
};
