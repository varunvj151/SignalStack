const crypto = require('crypto');
const mongoose = require('mongoose');
const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const Incident = require('../models/Incident');
const SchedulerLock = require('../models/SchedulerLock');
const MonitorCycleRun = require('../models/MonitorCycleRun');
const databaseConfig = require('../config/database');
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

const DEFAULT_LOCK_KEY = 'global-monitoring-cycle';
const DEFAULT_LEASE_MS = 4 * 60 * 1000;
const DEFAULT_EXECUTION_HISTORY_LIMIT = 24;
const MAX_TRANSACTION_RETRIES = 3;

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
 * Resolves scheduler execution mode ('internal' or 'external').
 * Defaults cleanly to 'internal' unless MONITOR_SCHEDULER_MODE=external
 * or ENABLE_INTERNAL_SCHEDULER is explicitly falsy.
 */
function parseSchedulerMode(overrides = {}, env = process.env) {
  const modeOverride = overrides.mode !== undefined ? overrides.mode : overrides.schedulerMode;
  if (modeOverride !== undefined) {
    const normalized = String(modeOverride).trim().toLowerCase();
    if (normalized === 'internal' || normalized === 'external') {
      return normalized;
    }
  }

  if (
    typeof env.MONITOR_SCHEDULER_MODE === 'string' &&
    env.MONITOR_SCHEDULER_MODE.trim().length > 0
  ) {
    const mode = env.MONITOR_SCHEDULER_MODE.trim().toLowerCase();
    if (mode === 'internal' || mode === 'external') {
      return mode;
    }
    console.warn(
      `Invalid MONITOR_SCHEDULER_MODE configuration ("${mode}"); falling back to "internal".`
    );
  }

  if (typeof env.ENABLE_INTERNAL_SCHEDULER === 'string') {
    const flag = env.ENABLE_INTERNAL_SCHEDULER.trim().toLowerCase();
    if (flag === 'false' || flag === '0' || flag === 'no' || flag === 'off') {
      return 'external';
    }
  }

  return 'internal';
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

function isTransientTransactionError(error) {
  if (!error) {
    return false;
  }
  if (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError')) {
    return true;
  }
  if (Array.isArray(error.errorLabels) && error.errorLabels.includes('TransientTransactionError')) {
    return true;
  }
  return error.code === 112 || error.codeName === 'WriteConflict';
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Factory creating a self-contained monitoring scheduler instance.
 * Supports both in-process setInterval execution (default local/K8s) and
 * externally triggered transactional execution (Cloudflare Worker + MongoDB Atlas replica set).
 */
function createMonitoringScheduler(deps = {}) {
  const ProjectModel = deps.ProjectModel || Project;
  const MonitorCheckModel = deps.MonitorCheckModel || MonitorCheck;
  const checkUrl = deps.checkUrl || checkWebsiteHealth;
  const IncidentModel = deps.IncidentModel || Incident;
  const realtime = deps.realtimeService || realtimeService;
  const useCustomMocks = Boolean(deps.ProjectModel || deps.MonitorCheckModel);
  const SchedulerLockModel =
    deps.SchedulerLockModel !== undefined
      ? deps.SchedulerLockModel
      : useCustomMocks
        ? null
        : SchedulerLock;
  const MonitorCycleRunModel =
    deps.MonitorCycleRunModel !== undefined
      ? deps.MonitorCycleRunModel
      : useCustomMocks
        ? null
        : MonitorCycleRun;
  const lockKey = deps.lockKey || DEFAULT_LOCK_KEY;
  const leaseDurationMs = deps.leaseDurationMs || DEFAULT_LEASE_MS;
  const renewIntervalMs = deps.renewIntervalMs || Math.max(25, Math.floor(leaseDurationMs / 3));
  const executionHistoryLimit = deps.executionHistoryLimit || DEFAULT_EXECUTION_HISTORY_LIMIT;
  const allowLocalLockFallback = deps.allowLocalLockFallback === true;

  const isDatabaseReady =
    deps.isDatabaseReady ||
    (() => Boolean(mongoose.connection && mongoose.connection.readyState === 1));

  const startSessionFn =
    deps.startSession ||
    (typeof mongoose.startSession === 'function' ? () => mongoose.startSession() : null);

  const processIncident =
    deps.processIncident ||
    ((check, options = {}) =>
      safeProcessCheckForIncident(check, {
        IncidentModel,
        ...(options.session ? { session: options.session, propagateErrors: true } : {}),
        ...(options.executionId ? { executionId: options.executionId } : {}),
        ...(options.propagateErrors ? { propagateErrors: true } : {}),
      }));

  let intervalHandle = null;
  let isRunning = false;
  let hasStopped = false;
  let mode = parseSchedulerMode();
  let activeCyclePromise = null;
  let isAcquiringLock = false;
  const recentLocalExecutionIds = [];
  let lastCycleMetrics = null;
  let activeConfig = parseSchedulerConfig();

  function hasLocalExecution(executionId) {
    return Boolean(executionId && recentLocalExecutionIds.includes(executionId));
  }

  function recordLocalExecution(executionId) {
    if (!executionId) {
      return;
    }
    if (!recentLocalExecutionIds.includes(executionId)) {
      recentLocalExecutionIds.push(executionId);
      while (recentLocalExecutionIds.length > executionHistoryLimit) {
        recentLocalExecutionIds.shift();
      }
    }
  }

  function isExecutionRecorded(doc, executionId) {
    if (!doc || !executionId) {
      return false;
    }
    if (doc.lastExecutionId === executionId) {
      return true;
    }
    return Array.isArray(doc.recentExecutionIds) && doc.recentExecutionIds.includes(executionId);
  }

  function checkDbReady() {
    if (deps.isDatabaseReady) {
      return Boolean(deps.isDatabaseReady());
    }
    if (deps.SchedulerLockModel) {
      return true;
    }
    return Boolean(isDatabaseReady());
  }

  function isRealMongooseRuntime() {
    return (
      !useCustomMocks &&
      !deps.SchedulerLockModel &&
      Boolean(mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db)
    );
  }

  function canQueryCycleRunModel() {
    if (!MonitorCycleRunModel || !checkDbReady()) {
      return false;
    }
    if (deps.MonitorCycleRunModel) {
      return true;
    }
    if (MonitorCycleRunModel.findOneAndUpdate && MonitorCycleRunModel.findOneAndUpdate._isMockFunction) {
      return true;
    }
    return Boolean(mongoose.connection && mongoose.connection.db);
  }

  async function isTransactionSupportAvailable() {
    if (typeof deps.supportsTransactions === 'function') {
      return Boolean(await deps.supportsTransactions());
    }
    if (!checkDbReady()) {
      return false;
    }
    if (isRealMongooseRuntime()) {
      if (databaseConfig.getCachedReplicaSetSupport()) {
        return true;
      }
      const detected = await databaseConfig.isReplicaSetTopology(mongoose.connection);
      databaseConfig.setCachedReplicaSetSupport(detected);
      return detected;
    }
    return false;
  }

  function isFailClosedExternalOrProd(effectiveMode = mode) {
    if (allowLocalLockFallback) {
      return false;
    }
    if (effectiveMode === 'external') {
      return true;
    }
    return process.env.NODE_ENV === 'production' && !useCustomMocks;
  }

  function canUseDistributedLock() {
    if (!SchedulerLockModel) {
      return false;
    }
    return checkDbReady();
  }

  async function acquireLock({ executionId = null, effectiveMode = mode } = {}) {
    const failClosed = isFailClosedExternalOrProd(effectiveMode);

    if (!SchedulerLockModel || !checkDbReady()) {
      if (failClosed) {
        return {
          acquired: false,
          reason: 'database_unavailable',
          holderId: null,
        };
      }
      if (hasLocalExecution(executionId)) {
        return { acquired: false, reason: 'duplicate', holderId: null };
      }
      return {
        acquired: true,
        holderId: `local-${crypto.randomUUID()}`,
        leaseGeneration: 0,
        leaseExpiresAt: Date.now() + leaseDurationMs,
        lockUsed: false,
        useTransactions: false,
      };
    }

    const txSupported = await isTransactionSupportAvailable();
    if (effectiveMode === 'external' && isRealMongooseRuntime() && !txSupported) {
      return {
        acquired: false,
        reason: 'transactions_unsupported',
        holderId: null,
      };
    }

    const holderId = crypto.randomUUID();
    const maxAttempts = 2;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const now = new Date();
      const lockedUntil = new Date(now.getTime() + leaseDurationMs);

      const claimFilter = {
        lockKey,
        $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
      };
      if (executionId) {
        claimFilter.lastExecutionId = { $ne: executionId };
        claimFilter.recentExecutionIds = { $nin: [executionId] };
      }

      const claimUpdate = {
        $set: {
          lockKey,
          lockedUntil,
          holderId,
          startedAt: now,
        },
        $inc: {
          leaseGeneration: 1,
        },
      };

      // Atomically claim existing unlocked/expired lock without upsert so existing documents
      // failing the execution-ID predicate never trigger duplicate-key upserts.
      const updated = await SchedulerLockModel.findOneAndUpdate(claimFilter, claimUpdate, {
        returnDocument: 'after',
      });

      if (updated && updated.holderId === holderId) {
        return {
          acquired: true,
          holderId,
          leaseGeneration: typeof updated.leaseGeneration === 'number' ? updated.leaseGeneration : 1,
          leaseExpiresAt: lockedUntil.getTime(),
          lockUsed: true,
          useTransactions: txSupported,
        };
      }

      const existing =
        typeof SchedulerLockModel.findOne === 'function'
          ? await SchedulerLockModel.findOne({ lockKey })
          : null;

      if (existing) {
        if (isExecutionRecorded(existing, executionId)) {
          return { acquired: false, reason: 'duplicate', holderId: null };
        }

        const lockStillActive =
          existing.lockedUntil instanceof Date
            ? existing.lockedUntil.getTime() > Date.now()
            : Boolean(existing.lockedUntil && new Date(existing.lockedUntil).getTime() > Date.now());

        if (lockStillActive) {
          return { acquired: false, reason: 'cycle_in_progress', holderId: null };
        }

        // Brief transition race: previous holder unlocked right before claimFilter evaluated; retry once.
        continue;
      }

      if (typeof SchedulerLockModel.create === 'function') {
        try {
          const created = await SchedulerLockModel.create({
            lockKey,
            lockedUntil,
            holderId,
            startedAt: now,
            leaseGeneration: 1,
            writeSequence: 0,
            lastCompletedAt: null,
            lastExecutionId: null,
            recentExecutionIds: [],
          });

          if (created && created.holderId === holderId) {
            return {
              acquired: true,
              holderId,
              leaseGeneration: typeof created.leaseGeneration === 'number' ? created.leaseGeneration : 1,
              leaseExpiresAt: lockedUntil.getTime(),
              lockUsed: true,
              useTransactions: txSupported,
            };
          }
        } catch (error) {
          if (error && error.code === 11000) {
            const racerDoc =
              typeof SchedulerLockModel.findOne === 'function'
                ? await SchedulerLockModel.findOne({ lockKey })
                : null;
            if (isExecutionRecorded(racerDoc, executionId)) {
              return { acquired: false, reason: 'duplicate', holderId: null };
            }
            return { acquired: false, reason: 'cycle_in_progress', holderId: null };
          }
          throw error;
        }
      } else {
        try {
          const bootstrapped = await SchedulerLockModel.findOneAndUpdate(claimFilter, claimUpdate, {
            upsert: true,
            returnDocument: 'after',
          });
          if (bootstrapped && bootstrapped.holderId === holderId) {
            return {
              acquired: true,
              holderId,
              leaseGeneration:
                typeof bootstrapped.leaseGeneration === 'number' ? bootstrapped.leaseGeneration : 1,
              leaseExpiresAt: lockedUntil.getTime(),
              lockUsed: true,
              useTransactions: txSupported,
            };
          }
        } catch (error) {
          if (error && error.code === 11000) {
            const racerDoc =
              typeof SchedulerLockModel.findOne === 'function'
                ? await SchedulerLockModel.findOne({ lockKey })
                : null;
            if (isExecutionRecorded(racerDoc, executionId)) {
              return { acquired: false, reason: 'duplicate', holderId: null };
            }
            return { acquired: false, reason: 'cycle_in_progress', holderId: null };
          }
          throw error;
        }
      }
    }

    return { acquired: false, reason: 'cycle_in_progress', holderId: null };
  }

  async function renewLock(lockInfo, cycleState) {
    if (
      !lockInfo ||
      !lockInfo.lockUsed ||
      !SchedulerLockModel ||
      cycleState.leaseLost ||
      hasStopped
    ) {
      return false;
    }

    const now = new Date();
    const nextLockedUntil = new Date(now.getTime() + leaseDurationMs);
    const ownerFilter = {
      lockKey,
      holderId: lockInfo.holderId,
      lockedUntil: { $gt: now },
    };
    if (typeof lockInfo.leaseGeneration === 'number') {
      ownerFilter.leaseGeneration = lockInfo.leaseGeneration;
    }

    try {
      const renewed = await SchedulerLockModel.findOneAndUpdate(
        ownerFilter,
        { $set: { lockedUntil: nextLockedUntil } },
        { returnDocument: 'after' }
      );

      if (!renewed || renewed.holderId !== lockInfo.holderId) {
        cycleState.leaseLost = true;
        console.error(
          `Monitoring scheduler lost lock ownership (holder ${lockInfo.holderId}, generation ${lockInfo.leaseGeneration}).`
        );
        return false;
      }

      lockInfo.leaseExpiresAt = nextLockedUntil.getTime();
      cycleState.consecutiveRenewalFailures = 0;
      return true;
    } catch (error) {
      // Transient WriteConflict against our own transaction commit must NOT revoke ownership if lock is still ours.
      if (isTransientTransactionError(error)) {
        return false;
      }

      cycleState.consecutiveRenewalFailures += 1;
      console.error(
        `Scheduler lock renewal error: ${error ? error.name || 'Error' : 'Unknown'}`
      );

      const safetyMarginMs = Math.max(50, Math.floor(leaseDurationMs / 4));
      const nearOrPastExpiry = Date.now() + safetyMarginMs >= lockInfo.leaseExpiresAt;

      if (!checkDbReady() || cycleState.consecutiveRenewalFailures >= 2 || nearOrPastExpiry) {
        cycleState.leaseLost = true;
        console.error(
          'Monitoring scheduler aborted remaining checks after sustained renewal or database error.'
        );
      }

      return false;
    }
  }

  async function verifyLockOwnershipFallback(lockInfo, cycleState) {
    if (cycleState.leaseLost) {
      return false;
    }
    if (
      !lockInfo ||
      !lockInfo.lockUsed ||
      !SchedulerLockModel ||
      typeof SchedulerLockModel.findOne !== 'function'
    ) {
      return true;
    }

    const currentLock = await SchedulerLockModel.findOne({ lockKey });
    const nowMs = Date.now();
    const lockExpiryMs =
      currentLock && currentLock.lockedUntil instanceof Date
        ? currentLock.lockedUntil.getTime()
        : currentLock && currentLock.lockedUntil
          ? new Date(currentLock.lockedUntil).getTime()
          : 0;

    const generationMatches =
      typeof lockInfo.leaseGeneration !== 'number' ||
      typeof currentLock?.leaseGeneration !== 'number' ||
      currentLock.leaseGeneration === lockInfo.leaseGeneration;

    if (
      !currentLock ||
      currentLock.holderId !== lockInfo.holderId ||
      !generationMatches ||
      lockExpiryMs <= nowMs
    ) {
      cycleState.leaseLost = true;
      console.error(
        `Fencing verification detected lost lock ownership before persistence (holder ${lockInfo.holderId}, generation ${lockInfo.leaseGeneration}).`
      );
      return false;
    }

    return true;
  }

  async function releaseLock(lockInfo, { executionId = null, recordExecution = false, cycleState = null } = {}) {
    if (cycleState && cycleState.leaseLost) {
      return;
    }

    if (recordExecution && executionId) {
      recordLocalExecution(executionId);
    }

    if (!SchedulerLockModel || !lockInfo || !lockInfo.lockUsed || !lockInfo.holderId || !checkDbReady()) {
      return;
    }

    const releaseFilter = {
      lockKey,
      holderId: lockInfo.holderId,
    };
    if (typeof lockInfo.leaseGeneration === 'number') {
      releaseFilter.leaseGeneration = lockInfo.leaseGeneration;
    }

    const setFields = {
      lockedUntil: null,
      holderId: null,
      lastCompletedAt: new Date(),
    };
    if (recordExecution && executionId) {
      setFields.lastExecutionId = executionId;
    }

    const updateDoc = { $set: setFields };
    if (recordExecution && executionId) {
      updateDoc.$push = {
        recentExecutionIds: {
          $each: [executionId],
          $slice: -executionHistoryLimit,
        },
      };
    }

    try {
      await SchedulerLockModel.findOneAndUpdate(releaseFilter, updateDoc, {
        returnDocument: 'after',
      });
    } catch (error) {
      console.error(`Scheduler lock release error: ${error ? error.name || 'Error' : 'Unknown'}`);
    }
  }

  async function recordCycleStart(cycleRunKey, executionId, effectiveMode, lockInfo) {
    if (!canQueryCycleRunModel() || !cycleRunKey) {
      return;
    }
    try {
      await MonitorCycleRunModel.findOneAndUpdate(
        { runKey: cycleRunKey },
        {
          $set: {
            runKey: cycleRunKey,
            executionId: executionId || null,
            mode: effectiveMode,
            holderId: lockInfo ? lockInfo.holderId : null,
            leaseGeneration: lockInfo ? lockInfo.leaseGeneration : 0,
            status: 'running',
            totalProjects: 0,
            persistedChecks: 0,
            reusedChecks: 0,
            downChecksPersisted: 0,
            internalFailures: 0,
            unprocessedProjects: 0,
            abortedReason: null,
            startedAt: new Date(),
            completedAt: null,
          },
        },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (error) {
      console.error(
        `MonitorCycleRun start persistence error: ${error ? error.name || 'Error' : 'Unknown'}`
      );
    }
  }

  async function recordCycleFinish(cycleRunKey, lockInfo, metrics) {
    if (!canQueryCycleRunModel() || !cycleRunKey || !metrics) {
      return;
    }

    let status = 'failed';
    if (metrics.completed) {
      status = 'completed';
    } else if (metrics.abortedReason === 'lease_lost' || metrics.abortedReason === 'stopped') {
      status = 'aborted';
    } else if (
      (metrics.persistedChecks > 0 || metrics.reusedChecks > 0) &&
      metrics.internalFailures > 0
    ) {
      status = 'partial_failure';
    }

    const filter = {
      runKey: cycleRunKey,
      ...(lockInfo && lockInfo.holderId ? { holderId: lockInfo.holderId } : {}),
    };

    try {
      await MonitorCycleRunModel.findOneAndUpdate(
        filter,
        {
          $set: {
            status,
            totalProjects: metrics.totalProjects,
            persistedChecks: metrics.persistedChecks,
            reusedChecks: metrics.reusedChecks,
            downChecksPersisted: metrics.downChecksPersisted,
            internalFailures: metrics.internalFailures,
            unprocessedProjects: metrics.unprocessedProjects,
            abortedReason: metrics.abortedReason || null,
            completedAt: new Date(),
          },
        },
        { returnDocument: 'after' }
      );
    } catch (error) {
      console.error(
        `MonitorCycleRun final persistence error: ${error ? error.name || 'Error' : 'Unknown'}`
      );
    }
  }

  function emitRealtimeOutcomes(ownerId, persistedCheck, incidentResult, projectId) {
    if (realtime && typeof realtime.emitCheckCompleted === 'function') {
      try {
        realtime.emitCheckCompleted(ownerId, persistedCheck);
      } catch (emitError) {
        console.error(
          `Realtime check emit failed for project ${projectId}: ${emitError.name || 'Error'}`
        );
      }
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
          `Realtime incident emit failed for project ${projectId}: ${emitError.name || 'Error'}`
        );
      }
    }
  }

  async function findExistingCheck(projectId, executionId) {
    if (!executionId || typeof MonitorCheckModel.findOne !== 'function') {
      return null;
    }
    return MonitorCheckModel.findOne({
      project: projectId,
      executionId: { $eq: executionId, $type: 'string' },
    });
  }

  async function persistInsideTransaction(project, checkPayload, lockInfo, cycleState, executionId) {
    if (typeof deps.runInTransaction === 'function') {
      return deps.runInTransaction(async (session) =>
        executeTransactionBody(project, checkPayload, lockInfo, cycleState, executionId, session)
      );
    }

    if (!startSessionFn) {
      throw new Error('MongoDB transaction sessions are unavailable.');
    }

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_TRANSACTION_RETRIES; attempt += 1) {
      const session = await startSessionFn();
      let txResult = null;
      try {
        await session.withTransaction(async () => {
          txResult = await executeTransactionBody(
            project,
            checkPayload,
            lockInfo,
            cycleState,
            executionId,
            session
          );
        });
        return txResult;
      } catch (error) {
        lastError = error;
        if (error && error.code === 'LEASE_LOST') {
          cycleState.leaseLost = true;
          return { outcome: 'lease_lost' };
        }
        if (error && error.code === 11000) {
          const existing = await findExistingCheck(project._id, executionId);
          if (existing) {
            return {
              outcome: 'reused',
              isDown: existing.status === 'down',
            };
          }
          // Possible concurrent Incident unique open-incident race with manual check: retry tx.
          if (attempt < MAX_TRANSACTION_RETRIES) {
            await sleepMs(15 * attempt);
            continue;
          }
          throw error;
        }
        if (isTransientTransactionError(error) && attempt < MAX_TRANSACTION_RETRIES) {
          await sleepMs(20 * attempt);
          continue;
        }
        throw error;
      } finally {
        await session.endSession();
      }
    }

    throw lastError || new Error('Transaction persistence failed after retries.');
  }

  async function executeTransactionBody(
    project,
    checkPayload,
    lockInfo,
    cycleState,
    executionId,
    session
  ) {
    const lockFilter = {
      lockKey,
      holderId: lockInfo.holderId,
      lockedUntil: { $gt: new Date() },
    };
    if (typeof lockInfo.leaseGeneration === 'number') {
      lockFilter.leaseGeneration = lockInfo.leaseGeneration;
    }

    // Conditional write on SchedulerLock guarantees WiredTiger write-write serialization
    // against concurrent lease takeover or expiry, eliminating snapshot write skew and TOCTOU gaps.
    const lockDoc = await SchedulerLockModel.findOneAndUpdate(
      lockFilter,
      { $inc: { writeSequence: 1 } },
      { session, returnDocument: 'after' }
    );

    if (!lockDoc || lockDoc.holderId !== lockInfo.holderId) {
      const err = new Error('Scheduler lease ownership lost before transaction commit.');
      err.code = 'LEASE_LOST';
      throw err;
    }

    const createdRes = await MonitorCheckModel.create([checkPayload], { session });
    const savedCheck = Array.isArray(createdRes) ? createdRes[0] : createdRes;
    const persistedCheck =
      savedCheck && savedCheck.project && savedCheck.status ? savedCheck : checkPayload;

    const incidentResult = await processIncident(persistedCheck, {
      session,
      executionId,
      propagateErrors: true,
    });

    return {
      outcome: 'persisted',
      persistedCheck,
      incidentResult,
    };
  }

  async function checkSingleProject(project, timeoutMs, lockInfo, cycleState, executionId) {
    if (hasStopped || cycleState.leaseLost) {
      return { outcome: 'skipped' };
    }

    try {
      // Idempotency fast path: reuse check already persisted in an earlier partial attempt.
      const preExisting = await findExistingCheck(project._id, executionId);
      if (preExisting) {
        return {
          outcome: 'reused',
          isDown: preExisting.status === 'down',
        };
      }

      const result = await checkUrl(project.url, { timeoutMs });

      if (cycleState.leaseLost) {
        return { outcome: 'lease_lost' };
      }

      const checkPayload = {
        project: project._id,
        checkedAt: result.checkedAt,
        status: result.status,
        statusCode: result.statusCode,
        responseTimeMs: result.responseTimeMs,
        isReachable: result.isReachable,
        errorType: result.errorType,
        ...(executionId ? { executionId } : {}),
      };

      const ownerId = project && project.owner;

      if (lockInfo && lockInfo.useTransactions) {
        const commitOutcome = await cycleState.enqueuePersist(async () => {
          if (cycleState.leaseLost) {
            return { outcome: 'lease_lost' };
          }
          return persistInsideTransaction(
            project,
            checkPayload,
            lockInfo,
            cycleState,
            executionId
          );
        });

        if (commitOutcome.outcome === 'lease_lost' || commitOutcome.outcome === 'reused') {
          return commitOutcome;
        }

        // Emit Socket.IO strictly after the MongoDB transaction commits.
        emitRealtimeOutcomes(
          ownerId,
          commitOutcome.persistedCheck,
          commitOutcome.incidentResult,
          project && project._id
        );

        return {
          outcome: 'persisted',
          isDown: commitOutcome.persistedCheck.status === 'down',
        };
      }

      // Non-transactional fallback (standalone local internal mode or mocked unit tests)
      const ownsLock = await verifyLockOwnershipFallback(lockInfo, cycleState);
      if (!ownsLock) {
        return { outcome: 'lease_lost' };
      }

      let savedCheck;
      try {
        savedCheck = await MonitorCheckModel.create(checkPayload);
      } catch (createErr) {
        if (createErr && createErr.code === 11000 && executionId) {
          const raced = await findExistingCheck(project._id, executionId);
          return {
            outcome: 'reused',
            isDown: raced ? raced.status === 'down' : false,
          };
        }
        throw createErr;
      }

      const persistedCheck =
        savedCheck && savedCheck.project && savedCheck.status ? savedCheck : checkPayload;

      let incidentResult = null;
      try {
        incidentResult = await processIncident(persistedCheck, { executionId });
      } catch (incidentError) {
        console.error(
          `Incident processing failed for project ${project && project._id}: ${
            incidentError.name || 'Error'
          }`
        );
      }

      emitRealtimeOutcomes(ownerId, persistedCheck, incidentResult, project && project._id);

      return {
        outcome: 'persisted',
        isDown: persistedCheck.status === 'down',
      };
    } catch (error) {
      console.error(
        `Scheduled check failed for project ${project && project._id}: ${error.name || 'Error'}`
      );
      return { outcome: 'failed' };
    }
  }

  async function executeCycleBody(cycleConfig, lockInfo, executionId, effectiveMode = mode) {
    let persistQueue = Promise.resolve();
    const cycleState = {
      leaseLost: false,
      consecutiveRenewalFailures: 0,
      enqueuePersist: (taskFn) => {
        const next = persistQueue.then(taskFn);
        persistQueue = next.catch(() => {});
        return next;
      },
    };
    const cycleRunKey = executionId || `internal-${lockInfo?.holderId || crypto.randomUUID()}`;
    let renewTimer = null;
    let isRenewing = false;
    let recordExecution = false;
    let finalMetrics = null;

    const startRenewalTimer = () => {
      if (!lockInfo || !lockInfo.lockUsed || !SchedulerLockModel) {
        return;
      }
      renewTimer = setInterval(() => {
        if (isRenewing || cycleState.leaseLost || hasStopped) {
          return;
        }
        isRenewing = true;
        void renewLock(lockInfo, cycleState).finally(() => {
          isRenewing = false;
        });
      }, renewIntervalMs);

      if (renewTimer && typeof renewTimer.unref === 'function') {
        renewTimer.unref();
      }
    };

    try {
      startRenewalTimer();
      await recordCycleStart(cycleRunKey, executionId, effectiveMode, lockInfo);

      const projects = await ProjectModel.find({}, '_id owner url');
      if (!Array.isArray(projects) || projects.length === 0) {
        const stoppedEarly = hasStopped || cycleState.leaseLost;
        const emptyMetrics = {
          totalProjects: 0,
          persistedChecks: 0,
          reusedChecks: 0,
          downChecksPersisted: 0,
          internalFailures: 0,
          unprocessedProjects: 0,
          completed: !stoppedEarly,
          abortedReason: cycleState.leaseLost ? 'lease_lost' : hasStopped ? 'stopped' : null,
          checkedCount: 0,
          failedCount: 0,
        };
        recordExecution = emptyMetrics.completed;
        finalMetrics = emptyMetrics;
        lastCycleMetrics = emptyMetrics;
        return emptyMetrics;
      }

      if (hasStopped || cycleState.leaseLost) {
        const interruptedMetrics = {
          totalProjects: projects.length,
          persistedChecks: 0,
          reusedChecks: 0,
          downChecksPersisted: 0,
          internalFailures: 0,
          unprocessedProjects: projects.length,
          completed: false,
          abortedReason: cycleState.leaseLost ? 'lease_lost' : 'stopped',
          checkedCount: 0,
          failedCount: 0,
        };
        recordExecution = false;
        finalMetrics = interruptedMetrics;
        lastCycleMetrics = interruptedMetrics;
        return interruptedMetrics;
      }

      let persistedChecks = 0;
      let reusedChecks = 0;
      let downChecksPersisted = 0;
      let internalFailures = 0;

      await runWithConcurrency(
        projects,
        cycleConfig.concurrency,
        () => hasStopped || cycleState.leaseLost,
        async (project) => {
          const result = await checkSingleProject(
            project,
            cycleConfig.timeoutMs,
            lockInfo,
            cycleState,
            executionId
          );
          if (result.outcome === 'persisted') {
            persistedChecks += 1;
            if (result.isDown) {
              downChecksPersisted += 1;
            }
          } else if (result.outcome === 'reused') {
            reusedChecks += 1;
          } else if (result.outcome === 'failed') {
            internalFailures += 1;
          }
        }
      );

      const totalProjects = projects.length;
      const unprocessedProjects = Math.max(
        0,
        totalProjects - persistedChecks - reusedChecks - internalFailures
      );
      const completed =
        !hasStopped &&
        !cycleState.leaseLost &&
        internalFailures === 0 &&
        unprocessedProjects === 0 &&
        persistedChecks + reusedChecks === totalProjects;

      const metrics = {
        totalProjects,
        persistedChecks,
        reusedChecks,
        downChecksPersisted,
        internalFailures,
        unprocessedProjects,
        completed,
        abortedReason: cycleState.leaseLost ? 'lease_lost' : hasStopped ? 'stopped' : null,
        checkedCount: persistedChecks,
        failedCount: internalFailures,
      };

      recordExecution = completed;
      finalMetrics = metrics;
      lastCycleMetrics = metrics;
      return metrics;
    } catch (error) {
      console.error(`Monitoring cycle error: ${error.message}`);
      const errorMetrics = {
        totalProjects: 0,
        persistedChecks: 0,
        reusedChecks: 0,
        downChecksPersisted: 0,
        internalFailures: 1,
        unprocessedProjects: 0,
        completed: false,
        abortedReason: 'query_error',
        checkedCount: 0,
        failedCount: 1,
      };
      recordExecution = false;
      finalMetrics = errorMetrics;
      lastCycleMetrics = errorMetrics;
      return errorMetrics;
    } finally {
      if (renewTimer !== null) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
      await recordCycleFinish(cycleRunKey, lockInfo, finalMetrics);
      if (lockInfo && lockInfo.holderId) {
        await releaseLock(lockInfo, { executionId, recordExecution, cycleState });
      }
      activeCyclePromise = null;
    }
  }

  /**
   * Acquires in-memory and distributed locks up-front (fail-closed when database guarantees
   * are absent in external/production mode), then starts execution asynchronously.
   */
  async function triggerCycle(cycleOptions = {}) {
    if (hasStopped) {
      return { accepted: false, reason: 'stopped' };
    }

    const effectiveMode = parseSchedulerMode(cycleOptions);
    if (cycleOptions.mode !== undefined || cycleOptions.schedulerMode !== undefined) {
      mode = effectiveMode;
    }

    if (isAcquiringLock || activeCyclePromise !== null) {
      console.warn('Monitoring cycle skipped: previous cycle is still in progress.');
      return { accepted: false, reason: 'cycle_in_progress' };
    }

    isAcquiringLock = true;
    const executionId = cycleOptions.executionId ? String(cycleOptions.executionId).trim() : null;
    const cycleConfig = isRunning ? activeConfig : parseSchedulerConfig(cycleOptions);

    let lockInfo;
    try {
      lockInfo = await acquireLock({ executionId, effectiveMode });
    } catch (error) {
      isAcquiringLock = false;
      throw error;
    }

    if (!lockInfo.acquired) {
      isAcquiringLock = false;
      return {
        accepted: false,
        reason: lockInfo.reason || 'cycle_in_progress',
      };
    }

    const cycle = executeCycleBody(cycleConfig, lockInfo, executionId, effectiveMode);
    activeCyclePromise = cycle;
    isAcquiringLock = false;

    return {
      accepted: true,
      executionId,
      leaseGeneration: lockInfo.leaseGeneration,
      completionPromise: cycle,
    };
  }

  function toLegacySummary(metrics) {
    if (!metrics || typeof metrics !== 'object') {
      return metrics;
    }
    const summary = {
      checkedCount: metrics.checkedCount,
      failedCount: metrics.failedCount,
    };
    if (metrics.abortedReason === 'query_error') {
      summary.error = true;
    }
    return summary;
  }

  function runCycle(cycleOptions = {}) {
    if (hasStopped) {
      return Promise.resolve({ skipped: true, reason: 'stopped' });
    }

    if (isAcquiringLock || activeCyclePromise !== null) {
      console.warn('Monitoring cycle skipped: previous cycle is still in progress.');
      return Promise.resolve({ skipped: true, reason: 'cycle_in_progress' });
    }

    const effectiveMode = parseSchedulerMode(cycleOptions);
    if (!canUseDistributedLock() && !isFailClosedExternalOrProd(effectiveMode)) {
      const cycleConfig = isRunning ? activeConfig : parseSchedulerConfig(cycleOptions);
      const executionId = cycleOptions.executionId ? String(cycleOptions.executionId).trim() : null;
      if (hasLocalExecution(executionId)) {
        return Promise.resolve({ skipped: true, reason: 'duplicate' });
      }
      const cycle = executeCycleBody(cycleConfig, null, executionId, effectiveMode);
      activeCyclePromise = cycle;
      return cycle.then(toLegacySummary);
    }

    return triggerCycle(cycleOptions).then((triggerResult) => {
      if (!triggerResult.accepted) {
        return { skipped: true, reason: triggerResult.reason };
      }
      return triggerResult.completionPromise.then(toLegacySummary);
    });
  }

  function start(options = {}) {
    mode = parseSchedulerMode(options);
    activeConfig = parseSchedulerConfig(options);

    if (mode === 'external') {
      hasStopped = false;
      if (intervalHandle !== null) {
        clearInterval(intervalHandle);
        intervalHandle = null;
      }
      isRunning = false;
      console.log(
        'Monitoring scheduler configured in external trigger mode (internal setInterval disabled).'
      );
      return {
        started: false,
        externalMode: true,
        alreadyRunning: false,
        config: activeConfig,
      };
    }

    if (isRunning || intervalHandle !== null) {
      return {
        started: false,
        alreadyRunning: true,
        config: activeConfig,
      };
    }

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
      mode,
      isRunning,
      hasStopped,
      isCycleActive: isAcquiringLock || activeCyclePromise !== null,
      lastCycleMetrics,
      config: activeConfig,
    };
  }

  return {
    start,
    stop,
    runCycle,
    triggerCycle,
    getStatus,
  };
}

// Default application-wide singleton scheduler used by server.js and internalRoutes
const defaultScheduler = createMonitoringScheduler();

module.exports = {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
  DEFAULT_CONCURRENCY,
  MIN_CONCURRENCY,
  MAX_CONCURRENCY,
  DEFAULT_LOCK_KEY,
  DEFAULT_LEASE_MS,
  DEFAULT_EXECUTION_HISTORY_LIMIT,
  parseBoundedInt,
  parseSchedulerMode,
  parseSchedulerConfig,
  createMonitoringScheduler,
  startMonitoringScheduler: (options) => defaultScheduler.start(options),
  stopMonitoringScheduler: () => defaultScheduler.stop(),
  runMonitoringCycle: (options) => defaultScheduler.runCycle(options),
  triggerMonitoringCycle: (options) => defaultScheduler.triggerCycle(options),
  getSchedulerStatus: () => defaultScheduler.getStatus(),
};
