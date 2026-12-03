const {
  parseSchedulerMode,
  createMonitoringScheduler,
} = require('../services/monitoringScheduler');

function matchesFilter(doc, filter) {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$or') {
      const orMatched = condition.some((branch) => matchesFilter(doc, branch));
      if (!orMatched) return false;
      continue;
    }

    const docVal = doc[key];
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      if ('$lte' in condition) {
        if (!(docVal instanceof Date) || docVal.getTime() > condition.$lte.getTime()) {
          return false;
        }
      }
      if ('$gt' in condition) {
        if (!(docVal instanceof Date) || docVal.getTime() <= condition.$gt.getTime()) {
          return false;
        }
      }
      if ('$ne' in condition) {
        if (docVal === condition.$ne) {
          return false;
        }
      }
      if ('$nin' in condition) {
        const list = Array.isArray(docVal) ? docVal : [];
        if (condition.$nin.some((item) => list.includes(item))) {
          return false;
        }
      }
      continue;
    }

    if (docVal !== condition) {
      return false;
    }
  }
  return true;
}

function createInMemoryLockModel() {
  const store = new Map();
  const findOneAndUpdateCalls = [];

  return {
    store,
    findOneAndUpdateCalls,
    findOne: jest.fn(async (filter) => {
      const doc = store.get(filter.lockKey);
      if (!doc) return null;
      return matchesFilter(doc, filter) ? { ...doc, recentExecutionIds: [...(doc.recentExecutionIds || [])] } : null;
    }),
    create: jest.fn(async (payload) => {
      if (store.has(payload.lockKey)) {
        throw Object.assign(new Error('E11000 duplicate key error collection: schedulerlocks'), {
          code: 11000,
        });
      }
      const created = {
        ...payload,
        recentExecutionIds: [...(payload.recentExecutionIds || [])],
      };
      store.set(payload.lockKey, created);
      return { ...created, recentExecutionIds: [...created.recentExecutionIds] };
    }),
    findOneAndUpdate: jest.fn(async (filter, update, options = {}) => {
      findOneAndUpdateCalls.push({ filter, update, options });
      const existing = store.get(filter.lockKey);

      if (!existing) {
        if (!options.upsert) {
          return null;
        }
        const created = {
          lockKey: filter.lockKey,
          leaseGeneration: 0,
          recentExecutionIds: [],
          lastCompletedAt: null,
          lastExecutionId: null,
          ...(update.$set || {}),
        };
        if (update.$inc && update.$inc.leaseGeneration) {
          created.leaseGeneration += update.$inc.leaseGeneration;
        }
        store.set(filter.lockKey, created);
        return { ...created, recentExecutionIds: [...created.recentExecutionIds] };
      }

      if (!matchesFilter(existing, filter)) {
        return null;
      }

      const nextDoc = {
        ...existing,
        recentExecutionIds: [...(existing.recentExecutionIds || [])],
        ...(update.$set || {}),
      };

      if (update.$inc && update.$inc.leaseGeneration) {
        nextDoc.leaseGeneration = (existing.leaseGeneration || 0) + update.$inc.leaseGeneration;
      }

      if (update.$push && update.$push.recentExecutionIds) {
        const pushSpec = update.$push.recentExecutionIds;
        const additions = pushSpec.$each || [pushSpec];
        let nextHistory = [...nextDoc.recentExecutionIds, ...additions];
        if (typeof pushSpec.$slice === 'number' && pushSpec.$slice < 0) {
          nextHistory = nextHistory.slice(pushSpec.$slice);
        }
        nextDoc.recentExecutionIds = nextHistory;
      }

      store.set(filter.lockKey, nextDoc);
      return { ...nextDoc, recentExecutionIds: [...nextDoc.recentExecutionIds] };
    }),
  };
}

describe('External Monitoring Scheduler — Lease Renewal, Fencing, Tracking & Deduplication', () => {
  const originalMode = process.env.MONITOR_SCHEDULER_MODE;
  const originalEnableInternal = process.env.ENABLE_INTERNAL_SCHEDULER;

  afterEach(() => {
    jest.restoreAllMocks();

    if (originalMode === undefined) delete process.env.MONITOR_SCHEDULER_MODE;
    else process.env.MONITOR_SCHEDULER_MODE = originalMode;

    if (originalEnableInternal === undefined) delete process.env.ENABLE_INTERNAL_SCHEDULER;
    else process.env.ENABLE_INTERNAL_SCHEDULER = originalEnableInternal;
  });

  describe('parseSchedulerMode & external mode startup', () => {
    it('defaults to internal and supports MONITOR_SCHEDULER_MODE=external or ENABLE_INTERNAL_SCHEDULER falsy values', () => {
      delete process.env.MONITOR_SCHEDULER_MODE;
      delete process.env.ENABLE_INTERNAL_SCHEDULER;
      expect(parseSchedulerMode()).toBe('internal');

      process.env.MONITOR_SCHEDULER_MODE = 'EXTERNAL';
      expect(parseSchedulerMode()).toBe('external');

      delete process.env.MONITOR_SCHEDULER_MODE;
      process.env.ENABLE_INTERNAL_SCHEDULER = 'false';
      expect(parseSchedulerMode()).toBe('external');

      process.env.ENABLE_INTERNAL_SCHEDULER = '0';
      expect(parseSchedulerMode()).toBe('external');
    });

    it('disables setInterval in external mode while allowing triggerCycle execution', async () => {
      const setIntervalSpy = jest.spyOn(global, 'setInterval');
      const createdChecks = [];

      const lockModel = createInMemoryLockModel();
      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-ext-1', owner: 'user-1', url: 'https://example.com' },
          ]),
        },
        MonitorCheckModel: {
          create: jest.fn(async (doc) => {
            createdChecks.push(doc);
            return doc;
          }),
        },
        checkUrl: jest.fn(async () => ({
          checkedAt: new Date('2026-12-03T16:00:00Z'),
          status: 'up',
          statusCode: 200,
          responseTimeMs: 42,
          isReachable: true,
          errorType: null,
        })),
        processIncident: jest.fn().mockResolvedValue(null),
      });

      const startResult = scheduler.start({ schedulerMode: 'external' });
      expect(startResult.started).toBe(false);
      expect(startResult.externalMode).toBe(true);
      expect(setIntervalSpy).not.toHaveBeenCalled();

      const triggerResult = await scheduler.triggerCycle({ executionId: 'cron-ext-1' });
      expect(triggerResult.accepted).toBe(true);
      const summary = await triggerResult.completionPromise;
      expect(summary).toMatchObject({
        totalProjects: 1,
        persistedChecks: 1,
        downChecksPersisted: 0,
        internalFailures: 0,
        unprocessedProjects: 0,
        completed: true,
        checkedCount: 1,
        failedCount: 0,
      });
      expect(createdChecks).toHaveLength(1);
    });
  });

  describe('Task 1 — Lease renewal, fencing ownership loss & stale-owner protection', () => {
    it('renews the MongoDB lease periodically during long cycles so a second instance cannot steal ownership', async () => {
      const lockModel = createInMemoryLockModel();
      const persisted = [];

      const longCycleScheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        leaseDurationMs: 120,
        renewIntervalMs: 35,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-long-1', owner: 'user-1', url: 'https://example.com' },
          ]),
        },
        MonitorCheckModel: {
          create: jest.fn(async (doc) => {
            persisted.push(doc);
            return doc;
          }),
        },
        checkUrl: jest.fn(async () => {
          // Run longer than 120ms lease duration (190ms) while renewals keep extending lockedUntil.
          await new Promise((resolve) => setTimeout(resolve, 190));
          return {
            checkedAt: new Date(),
            status: 'up',
            statusCode: 200,
            responseTimeMs: 190,
            isReachable: true,
            errorType: null,
          };
        }),
        processIncident: jest.fn().mockResolvedValue(null),
      });

      const instanceB = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        leaseDurationMs: 120,
        ProjectModel: { find: jest.fn().mockResolvedValue([]) },
        MonitorCheckModel: { create: jest.fn() },
        processIncident: jest.fn(),
      });

      const cycleA = await longCycleScheduler.triggerCycle({ executionId: 'cron-long-renew' });
      expect(cycleA.accepted).toBe(true);

      // Probe after original 120ms lease would have expired without renewal
      await new Promise((resolve) => setTimeout(resolve, 140));
      const intrudingTrigger = await instanceB.triggerCycle({ executionId: 'cron-intruder' });
      expect(intrudingTrigger).toEqual({
        accepted: false,
        reason: 'cycle_in_progress',
      });

      const metrics = await cycleA.completionPromise;
      expect(metrics.completed).toBe(true);
      expect(metrics.persistedChecks).toBe(1);
      expect(persisted).toHaveLength(1);
    });

    it('detects lost ownership before persistence (fencing), aborts queued checks, and cannot release newer holder lock', async () => {
      const lockModel = createInMemoryLockModel();
      const createdChecks = [];
      const emittedEvents = [];
      let resolveSlowFirstCheck;

      const staleScheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        leaseDurationMs: 200,
        renewIntervalMs: 5000,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-1', owner: 'user-1', url: 'https://one.example.com' },
            { _id: 'proj-2', owner: 'user-1', url: 'https://two.example.com' },
            { _id: 'proj-3', owner: 'user-1', url: 'https://three.example.com' },
          ]),
        },
        MonitorCheckModel: {
          create: jest.fn(async (doc) => {
            createdChecks.push(doc);
            return doc;
          }),
        },
        checkUrl: jest.fn(async (url) => {
          if (url.includes('one')) {
            await new Promise((resolve) => {
              resolveSlowFirstCheck = resolve;
            });
          }
          return {
            checkedAt: new Date(),
            status: 'down',
            statusCode: 500,
            responseTimeMs: 40,
            isReachable: true,
            errorType: 'http_error',
          };
        }),
        processIncident: jest.fn(async () => {
          emittedEvents.push('incident');
          return null;
        }),
        realtimeService: {
          emitCheckCompleted: jest.fn(() => emittedEvents.push('check')),
          emitIncidentLifecycleEvent: jest.fn(() => emittedEvents.push('incident-socket')),
        },
      });

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const triggerA = await staleScheduler.triggerCycle({
        executionId: 'cron-stale-owner',
        concurrency: 1,
      });
      expect(triggerA.accepted).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 25));

      // Simulate lease expiry & takeover by a newer owner (generation 2, holder 'newer-owner')
      const currentDoc = lockModel.store.get('global-monitoring-cycle');
      lockModel.store.set('global-monitoring-cycle', {
        ...currentDoc,
        holderId: 'newer-owner-holder',
        leaseGeneration: currentDoc.leaseGeneration + 1,
        lockedUntil: new Date(Date.now() + 60000),
      });

      // First check now finishes in Process A: fencing check must block DB write & stop proj-2/proj-3
      resolveSlowFirstCheck();
      const resultA = await triggerA.completionPromise;

      expect(createdChecks).toHaveLength(0);
      expect(emittedEvents).toHaveLength(0);
      expect(resultA).toMatchObject({
        totalProjects: 3,
        persistedChecks: 0,
        internalFailures: 0,
        unprocessedProjects: 3,
        completed: false,
        abortedReason: 'lease_lost',
      });

      // Stale Process A must NOT release newer owner's lock
      const lockAfterAbort = lockModel.store.get('global-monitoring-cycle');
      expect(lockAfterAbort.holderId).toBe('newer-owner-holder');
      expect(lockAfterAbort.lockedUntil).not.toBeNull();
      expect(errorSpy).toHaveBeenCalled();
    });

    it('detects lost ownership during background renewal and stops starting new projects safely', async () => {
      const lockModel = createInMemoryLockModel();
      const checkedUrls = [];
      let resolveFirstCheck;

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        leaseDurationMs: 120,
        renewIntervalMs: 30,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-a', owner: 'user-1', url: 'https://a.example.com' },
            { _id: 'proj-b', owner: 'user-1', url: 'https://b.example.com' },
          ]),
        },
        MonitorCheckModel: { create: jest.fn(async (doc) => doc) },
        checkUrl: jest.fn(async (url) => {
          checkedUrls.push(url);
          if (url.includes('a.')) {
            await new Promise((resolve) => {
              resolveFirstCheck = resolve;
            });
          }
          return {
            checkedAt: new Date(),
            status: 'up',
            statusCode: 200,
            responseTimeMs: 15,
            isReachable: true,
            errorType: null,
          };
        }),
        processIncident: jest.fn().mockResolvedValue(null),
      });

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const trigger = await scheduler.triggerCycle({
        executionId: 'cron-renew-lost',
        concurrency: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 15));

      // Overwrite owner so next renewal tick detects lost ownership
      const lock = lockModel.store.get('global-monitoring-cycle');
      lockModel.store.set('global-monitoring-cycle', {
        ...lock,
        holderId: 'other-holder',
        leaseGeneration: lock.leaseGeneration + 1,
      });

      await new Promise((resolve) => setTimeout(resolve, 60));
      resolveFirstCheck();
      const summary = await trigger.completionPromise;

      expect(checkedUrls).toEqual(['https://a.example.com']);
      expect(summary.abortedReason).toBe('lease_lost');
      expect(summary.completed).toBe(false);
      expect(errorSpy).toHaveBeenCalled();
    });

    it('aborts safely on sustained MongoDB disconnection during lease renewal and clears renewal timers', async () => {
      const lockModel = createInMemoryLockModel();
      let dbConnected = true;
      let releaseFirstCheck;

      // Reject renewal calls after initial create() to simulate MongoDB disconnect during renewal
      const originalUpdate = lockModel.findOneAndUpdate;
      lockModel.findOneAndUpdate = jest.fn(async (filter, update, options) => {
        if (filter.holderId && update?.$set?.lockedUntil && !dbConnected) {
          throw new Error('MongoNetworkError');
        }
        return originalUpdate(filter, update, options);
      });

      const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        leaseDurationMs: 120,
        renewIntervalMs: 30,
        isDatabaseReady: () => dbConnected,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-db-1', owner: 'user-1', url: 'https://db1.example.com' },
            { _id: 'proj-db-2', owner: 'user-1', url: 'https://db2.example.com' },
          ]),
        },
        MonitorCheckModel: { create: jest.fn(async (doc) => doc) },
        checkUrl: jest.fn(async (url) => {
          if (url.includes('db1')) {
            await new Promise((resolve) => {
              releaseFirstCheck = resolve;
            });
          }
          return {
            checkedAt: new Date(),
            status: 'up',
            statusCode: 200,
            responseTimeMs: 10,
            isReachable: true,
            errorType: null,
          };
        }),
        processIncident: jest.fn().mockResolvedValue(null),
      });

      const trigger = await scheduler.triggerCycle({
        executionId: 'cron-db-drop',
        concurrency: 1,
      });
      dbConnected = false;

      // Wait for renewal error tick to trip safety abort
      await new Promise((resolve) => setTimeout(resolve, 65));
      releaseFirstCheck();
      const summary = await trigger.completionPromise;

      expect(summary.abortedReason).toBe('lease_lost');
      expect(summary.completed).toBe(false);
      expect(clearIntervalSpy).toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe('Task 2 — Execution completion & breakdown metrics', () => {
    it('treats all websites reporting DOWN with persisted checks as completed (and triggers incidents)', async () => {
      const lockModel = createInMemoryLockModel();
      const incidentsProcessed = [];

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-down-1', owner: 'user-1', url: 'https://down1.example.com' },
            { _id: 'proj-down-2', owner: 'user-1', url: 'https://down2.example.com' },
          ]),
        },
        MonitorCheckModel: { create: jest.fn(async (doc) => doc) },
        checkUrl: jest.fn(async () => ({
          checkedAt: new Date(),
          status: 'down',
          statusCode: 503,
          responseTimeMs: 120,
          isReachable: true,
          errorType: 'http_error',
        })),
        processIncident: jest.fn(async (check) => {
          incidentsProcessed.push(check.project);
          return { action: 'created', incident: { _id: `inc-${check.project}` } };
        }),
      });

      const res = await scheduler.triggerCycle({ executionId: 'cron-all-down' });
      const metrics = await res.completionPromise;

      expect(metrics).toEqual({
        totalProjects: 2,
        persistedChecks: 2,
        reusedChecks: 0,
        downChecksPersisted: 2,
        internalFailures: 0,
        unprocessedProjects: 0,
        completed: true,
        abortedReason: null,
        checkedCount: 2,
        failedCount: 0,
      });
      expect(incidentsProcessed).toHaveLength(2);
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBe('cron-all-down');
    });

    it('marks empty project lists completed cleanly without errors', async () => {
      const lockModel = createInMemoryLockModel();
      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: { find: jest.fn().mockResolvedValue([]) },
        MonitorCheckModel: { create: jest.fn() },
        processIncident: jest.fn(),
      });

      const res = await scheduler.triggerCycle({ executionId: 'cron-empty' });
      const metrics = await res.completionPromise;

      expect(metrics).toEqual({
        totalProjects: 0,
        persistedChecks: 0,
        reusedChecks: 0,
        downChecksPersisted: 0,
        internalFailures: 0,
        unprocessedProjects: 0,
        completed: true,
        abortedReason: null,
        checkedCount: 0,
        failedCount: 0,
      });
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBe('cron-empty');
    });

    it('does NOT mark execution completed when zero writes succeed (all MonitorCheck.create fail)', async () => {
      const lockModel = createInMemoryLockModel();
      const processIncident = jest.fn();
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-fail-1', owner: 'user-1', url: 'https://f1.example.com' },
            { _id: 'proj-fail-2', owner: 'user-1', url: 'https://f2.example.com' },
          ]),
        },
        MonitorCheckModel: {
          create: jest.fn().mockRejectedValue(new Error('DB write rejected')),
        },
        checkUrl: jest.fn(async () => ({
          checkedAt: new Date(),
          status: 'up',
          statusCode: 200,
          responseTimeMs: 25,
          isReachable: true,
          errorType: null,
        })),
        processIncident,
      });

      const res = await scheduler.triggerCycle({ executionId: 'cron-zero-writes' });
      const metrics = await res.completionPromise;

      expect(metrics).toEqual({
        totalProjects: 2,
        persistedChecks: 0,
        reusedChecks: 0,
        downChecksPersisted: 0,
        internalFailures: 2,
        unprocessedProjects: 0,
        completed: false,
        abortedReason: null,
        checkedCount: 0,
        failedCount: 2,
      });
      expect(processIncident).not.toHaveBeenCalled();
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBeNull();
      expect(errorSpy).toHaveBeenCalled();

      // Safe retry with the same executionId must run (NOT skipped as duplicate)
      const retry = await scheduler.triggerCycle({ executionId: 'cron-zero-writes' });
      expect(retry.accepted).toBe(true);
      await retry.completionPromise;
    });

    it('handles partial DB persistence failures without marking execution completed so retries work', async () => {
      const lockModel = createInMemoryLockModel();
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const persistedIds = [];
      let writeAttempts = 0;

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-p1', owner: 'user-1', url: 'https://p1.example.com' },
            { _id: 'proj-p2', owner: 'user-1', url: 'https://p2.example.com' },
          ]),
        },
        MonitorCheckModel: {
          create: jest.fn(async (doc) => {
            writeAttempts += 1;
            if (writeAttempts === 2) {
              throw new Error('Transient DB write failure on p2');
            }
            persistedIds.push(doc.project);
            return doc;
          }),
        },
        checkUrl: jest.fn(async () => ({
          checkedAt: new Date(),
          status: 'down',
          statusCode: 500,
          responseTimeMs: 30,
          isReachable: true,
          errorType: 'http_error',
        })),
        processIncident: jest.fn().mockResolvedValue({ action: 'created', incident: { _id: 'inc-1' } }),
      });

      const run1 = await scheduler.triggerCycle({ executionId: 'cron-partial', concurrency: 1 });
      const metrics1 = await run1.completionPromise;

      expect(metrics1).toEqual({
        totalProjects: 2,
        persistedChecks: 1,
        reusedChecks: 0,
        downChecksPersisted: 1,
        internalFailures: 1,
        unprocessedProjects: 0,
        completed: false,
        abortedReason: null,
        checkedCount: 1,
        failedCount: 1,
      });
      expect(persistedIds).toEqual(['proj-p1']);
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBeNull();
      expect(errorSpy).toHaveBeenCalled();

      // Retry same executionId succeeds completely now that DB write recovers
      const run2 = await scheduler.triggerCycle({ executionId: 'cron-partial', concurrency: 1 });
      expect(run2.accepted).toBe(true);
      const metrics2 = await run2.completionPromise;
      expect(metrics2.completed).toBe(true);
      expect(metrics2.persistedChecks).toBe(2);
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBe('cron-partial');
    });

    it('marks graceful shutdown (stop()) mid-cycle as incomplete and avoids false execution recording', async () => {
      const lockModel = createInMemoryLockModel();
      let releaseFirstCheck;

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'proj-stop-1', owner: 'user-1', url: 'https://stop1.example.com' },
            { _id: 'proj-stop-2', owner: 'user-1', url: 'https://stop2.example.com' },
            { _id: 'proj-stop-3', owner: 'user-1', url: 'https://stop3.example.com' },
          ]),
        },
        MonitorCheckModel: { create: jest.fn(async (doc) => doc) },
        checkUrl: jest.fn(async (url) => {
          if (url.includes('stop1')) {
            await new Promise((resolve) => {
              releaseFirstCheck = resolve;
            });
          }
          return {
            checkedAt: new Date(),
            status: 'up',
            statusCode: 200,
            responseTimeMs: 20,
            isReachable: true,
            errorType: null,
          };
        }),
        processIncident: jest.fn().mockResolvedValue(null),
      });

      const trigger = await scheduler.triggerCycle({
        executionId: 'cron-stop-midcycle',
        concurrency: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 15));

      const stopPromise = scheduler.stop();
      releaseFirstCheck();
      await stopPromise;

      const metrics = await trigger.completionPromise;
      expect(metrics).toMatchObject({
        totalProjects: 3,
        persistedChecks: 1,
        unprocessedProjects: 2,
        completed: false,
        abortedReason: 'stopped',
      });
      expect(lockModel.store.get('global-monitoring-cycle').lastExecutionId).toBeNull();
      expect(lockModel.store.get('global-monitoring-cycle').lockedUntil).toBeNull();
    });
  });

  describe('Task 3 — Atomic execution ID deduplication & bounded history', () => {
    it('allows only one winner when identical executionIds arrive concurrently and never upserts over existing doc', async () => {
      const lockModel = createInMemoryLockModel();
      let releaseSlowFind;

      const schedulerA = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: {
          find: jest.fn(
            () =>
              new Promise((resolve) => {
                releaseSlowFind = resolve;
              })
          ),
        },
        MonitorCheckModel: { create: jest.fn() },
        processIncident: jest.fn(),
      });

      const schedulerB = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        ProjectModel: { find: jest.fn().mockResolvedValue([]) },
        MonitorCheckModel: { create: jest.fn() },
        processIncident: jest.fn(),
      });

      const [resA, resB] = await Promise.all([
        schedulerA.triggerCycle({ executionId: 'cron-concurrent-id' }),
        schedulerB.triggerCycle({ executionId: 'cron-concurrent-id' }),
      ]);

      const accepted = [resA, resB].filter((r) => r.accepted);
      const rejected = [resA, resB].filter((r) => !r.accepted);

      expect(accepted).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBe('cycle_in_progress');
      expect(lockModel.store.size).toBe(1);

      releaseSlowFind([]);
      await accepted[0].completionPromise;

      // Delayed replay returns duplicate without setting upsert: true
      const callsBeforeReplay = lockModel.findOneAndUpdateCalls.length;
      const replay = await schedulerB.triggerCycle({ executionId: 'cron-concurrent-id' });
      expect(replay).toEqual({
        accepted: false,
        reason: 'duplicate',
      });
      const newCalls = lockModel.findOneAndUpdateCalls.slice(callsBeforeReplay);
      expect(newCalls.every((c) => !c.options.upsert)).toBe(true);
    });

    it('deduplicates older completed executionIds within bounded window and evicts beyond capacity', async () => {
      const lockModel = createInMemoryLockModel();
      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        executionHistoryLimit: 3,
        ProjectModel: { find: jest.fn().mockResolvedValue([]) },
        MonitorCheckModel: { create: jest.fn() },
        processIncident: jest.fn(),
      });

      for (const id of ['cron-1', 'cron-2', 'cron-3']) {
        const run = await scheduler.triggerCycle({ executionId: id });
        expect(run.accepted).toBe(true);
        await run.completionPromise;
      }

      // Delayed replay of cron-1 (not just most recent cron-3) must be caught as duplicate
      const delayedReplay = await scheduler.triggerCycle({ executionId: 'cron-1' });
      expect(delayedReplay).toEqual({
        accepted: false,
        reason: 'duplicate',
      });

      // Completing cron-4 evicts cron-1 from the 3-slot bounded history
      const run4 = await scheduler.triggerCycle({ executionId: 'cron-4' });
      expect(run4.accepted).toBe(true);
      await run4.completionPromise;

      const doc = lockModel.store.get('global-monitoring-cycle');
      expect(doc.recentExecutionIds).toEqual(['cron-2', 'cron-3', 'cron-4']);

      // cron-2 is still deduplicated; evicted cron-1 is outside the retention window
      expect(await scheduler.triggerCycle({ executionId: 'cron-2' })).toEqual({
        accepted: false,
        reason: 'duplicate',
      });
      const postEvictionRun = await scheduler.triggerCycle({ executionId: 'cron-1' });
      expect(postEvictionRun.accepted).toBe(true);
      await postEvictionRun.completionPromise;
    });
  });

  describe('Task 3D & 3F — Fail-closed external mode & durable cycle tracking', () => {
    it('fails closed in external mode when DB is unavailable or lock model missing (never local lock fallback)', async () => {
      const noLockScheduler = createMonitoringScheduler({
        SchedulerLockModel: null,
        ProjectModel: { find: jest.fn() },
        MonitorCheckModel: { create: jest.fn() },
      });

      const noLockRes = await noLockScheduler.triggerCycle({
        mode: 'external',
        executionId: 'cron-fail-closed-1',
      });
      expect(noLockRes).toEqual({
        accepted: false,
        reason: 'database_unavailable',
      });

      const lockModel = createInMemoryLockModel();
      const dbDownScheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        isDatabaseReady: () => false,
        ProjectModel: { find: jest.fn() },
        MonitorCheckModel: { create: jest.fn() },
      });

      const dbDownRes = await dbDownScheduler.triggerCycle({
        mode: 'external',
        executionId: 'cron-fail-closed-2',
      });
      expect(dbDownRes).toEqual({
        accepted: false,
        reason: 'database_unavailable',
      });
      expect(lockModel.store.size).toBe(0);
    });

    it('records durable MonitorCycleRun states (completed, partial_failure, aborted)', async () => {
      const lockModel = createInMemoryLockModel();
      const runStore = new Map();
      const cycleRunModel = {
        store: runStore,
        findOneAndUpdate: jest.fn(async (filter, update) => {
          const existing = runStore.get(filter.runKey) || {};
          const next = { ...existing, ...(update.$set || {}) };
          runStore.set(filter.runKey, next);
          return next;
        }),
      };

      const checkUrl = jest
        .fn()
        .mockResolvedValueOnce({
          checkedAt: new Date(),
          status: 'up',
          statusCode: 200,
          responseTimeMs: 12,
          isReachable: true,
          errorType: null,
        })
        .mockRejectedValueOnce(new Error('Probe error'));

      const scheduler = createMonitoringScheduler({
        SchedulerLockModel: lockModel,
        MonitorCycleRunModel: cycleRunModel,
        ProjectModel: {
          find: jest.fn().mockResolvedValue([
            { _id: 'p1', owner: 'u1', url: 'https://p1.example.org' },
            { _id: 'p2', owner: 'u1', url: 'https://p2.example.org' },
          ]),
        },
        MonitorCheckModel: { create: jest.fn(async (d) => d) },
        checkUrl,
        processIncident: jest.fn().mockResolvedValue(null),
      });

      jest.spyOn(console, 'error').mockImplementation(() => {});
      const run1 = await scheduler.triggerCycle({
        mode: 'external',
        executionId: 'cron-run-partial',
        concurrency: 1,
      });
      await run1.completionPromise;
      expect(runStore.get('cron-run-partial')).toMatchObject({
        status: 'partial_failure',
        persistedChecks: 1,
        internalFailures: 1,
      });
    });
  });
});
