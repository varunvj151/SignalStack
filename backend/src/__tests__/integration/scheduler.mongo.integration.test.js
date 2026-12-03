const http = require('http');
const dns = require('dns');
const https = require('https');
const EventEmitter = require('events');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const app = require('../../app');
const { initializeSocketServer, closeSocketServer } = require('../../config/socket');
const databaseConfig = require('../../config/database');
const Project = require('../../models/Project');
const MonitorCheck = require('../../models/MonitorCheck');
const Incident = require('../../models/Incident');
const SchedulerLock = require('../../models/SchedulerLock');
const MonitorCycleRun = require('../../models/MonitorCycleRun');
const { getProjectMonitoringStats } = require('../../services/statsService');
const {
  DEFAULT_LOCK_KEY,
  createMonitoringScheduler,
  startMonitoringScheduler,
  stopMonitoringScheduler,
} = require('../../services/monitoringScheduler');

jest.setTimeout(120000);

const TEST_JWT_SECRET = 'real-mongo-integration-jwt-secret-at-least-32-chars';
const TEST_MONITOR_SECRET = 'real-mongo-integration-cron-secret-at-least-32-chars';

function stubHttpsProbe(statusCode) {
  jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
    { address: '93.184.216.34', family: 4 },
  ]);
  jest.spyOn(https, 'request').mockImplementationOnce((_opts, onResponse) => {
    const req = new EventEmitter();
    req.setTimeout = jest.fn();
    req.destroy = jest.fn();
    req.end = jest.fn(() => {
      onResponse({ statusCode, resume: jest.fn(), destroy: jest.fn() });
    });
    return req;
  });
}

function connectSocket(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const client = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 3000,
      auth: { token },
    });
    const onConnect = () => {
      cleanup();
      resolve(client);
    };
    const onErr = (err) => {
      cleanup();
      client.close();
      reject(err);
    };
    function cleanup() {
      client.off('connect', onConnect);
      client.off('connect_error', onErr);
    }
    client.on('connect', onConnect);
    client.on('connect_error', onErr);
  });
}

describe('Real MongoDB Replica-Set Integration Tests — External Scheduler & ACID Transactions', () => {
  const originalEnv = {
    MONGODB_URI: process.env.MONGODB_URI,
    JWT_SECRET: process.env.JWT_SECRET,
    MONITOR_TRIGGER_SECRET: process.env.MONITOR_TRIGGER_SECRET,
    MONITOR_SCHEDULER_MODE: process.env.MONITOR_SCHEDULER_MODE,
    CORS_ORIGIN: process.env.CORS_ORIGIN,
  };

  let replSet = null;
  let mongoUri = null;
  let httpServer = null;
  let baseUrl = null;
  const activeSockets = [];

  async function ensureConnected() {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(mongoUri);
      await databaseConfig.ensureAndVerifyRequiredIndexes(mongoose.connection);
      databaseConfig.setCachedReplicaSetSupport(true);
    }
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.MONITOR_TRIGGER_SECRET = TEST_MONITOR_SECRET;
    process.env.MONITOR_SCHEDULER_MODE = 'external';
    process.env.CORS_ORIGIN = 'http://localhost:5173';

    if (process.env.MONGODB_INTEGRATION_URI) {
      mongoUri = process.env.MONGODB_INTEGRATION_URI;
    } else {
      replSet = await MongoMemoryReplSet.create({
        replSet: {
          count: 1,
          storageEngine: 'wiredTiger',
        },
      });
      mongoUri = replSet.getUri();
    }

    process.env.MONGODB_URI = mongoUri;
    await mongoose.connect(mongoUri);
    await databaseConfig.ensureAndVerifyRequiredIndexes(mongoose.connection);
    const isRepl = await databaseConfig.isReplicaSetTopology(mongoose.connection);
    expect(isRepl).toBe(true);
    databaseConfig.setCachedReplicaSetSupport(true);

    httpServer = http.createServer(app);
    initializeSocketServer(httpServer, { corsOrigin: ['http://localhost:5173'] });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await ensureConnected();
    await stopMonitoringScheduler();
    await Promise.all([
      Project.deleteMany({}),
      MonitorCheck.deleteMany({}),
      Incident.deleteMany({}),
      SchedulerLock.deleteMany({}),
      MonitorCycleRun.deleteMany({}),
    ]);
    jest.restoreAllMocks();
  });

  afterEach(async () => {
    while (activeSockets.length > 0) {
      const sock = activeSockets.pop();
      if (sock) sock.close();
    }
    await stopMonitoringScheduler();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await stopMonitoringScheduler();
    await closeSocketServer();
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    databaseConfig.setCachedReplicaSetSupport(null);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (replSet) {
      await replSet.stop();
    }

    for (const [k, v] of Object.entries(originalEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('1. creates and verifies required unique/partial indexes directly against MongoDB listIndexes()', async () => {
    const result = await databaseConfig.ensureAndVerifyRequiredIndexes(mongoose.connection);
    expect(result).toEqual({
      lockUniqueIndex: true,
      checkExecutionUniqueIndex: true,
      openIncidentUniqueIndex: true,
    });

    const lockIndexes = await SchedulerLock.collection.listIndexes().toArray();
    expect(lockIndexes.some((idx) => idx.unique === true && idx.key?.lockKey === 1)).toBe(true);

    const checkIndexes = await MonitorCheck.collection.listIndexes().toArray();
    expect(
      checkIndexes.some(
        (idx) =>
          idx.unique === true &&
          idx.key?.project === 1 &&
          idx.key?.executionId === 1 &&
          idx.partialFilterExpression?.executionId?.$type === 'string'
      )
    ).toBe(true);

    // Dropping SchedulerLock unique index triggers safe recreation & verification on startup check.
    await SchedulerLock.collection.dropIndex('lockKey_1');
    await databaseConfig.ensureAndVerifyRequiredIndexes(mongoose.connection);
    const rebuilt = await SchedulerLock.collection.listIndexes().toArray();
    expect(rebuilt.some((idx) => idx.unique === true && idx.key?.lockKey === 1)).toBe(true);
  });

  it('2. allows legacy documents without executionId and multiple manual checks with executionId: null', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const project = await Project.create({
      name: 'Legacy Compat Project',
      url: 'https://compat.example.org/health',
      owner: ownerId,
    });

    // Legacy document written directly before executionId existed in schema
    await MonitorCheck.collection.insertOne({
      project: project._id,
      checkedAt: new Date('2026-12-01T10:00:00Z'),
      status: 'up',
      statusCode: 200,
      responseTimeMs: 40,
      isReachable: true,
      errorType: null,
    });

    // Manual checks (executionId defaults to null)
    await MonitorCheck.create({
      project: project._id,
      checkedAt: new Date('2026-12-01T10:01:00Z'),
      status: 'down',
      statusCode: 503,
      responseTimeMs: 80,
      isReachable: true,
      errorType: 'http_error',
      executionId: null,
    });
    await MonitorCheck.create({
      project: project._id,
      checkedAt: new Date('2026-12-01T10:02:00Z'),
      status: 'up',
      statusCode: 200,
      responseTimeMs: 30,
      isReachable: true,
      errorType: null,
      executionId: '',
    });

    expect(await MonitorCheck.countDocuments({ project: project._id })).toBe(3);
  });

  it('3. enforces unique (project, executionId) constraint at database level (E11000)', async () => {
    const project = await Project.create({
      name: 'Unique Index Project',
      url: 'https://unique.example.org',
      owner: new mongoose.Types.ObjectId(),
    });

    await MonitorCheck.create({
      project: project._id,
      checkedAt: new Date(),
      status: 'up',
      statusCode: 200,
      responseTimeMs: 22,
      isReachable: true,
      errorType: null,
      executionId: 'cron-unique-db-1',
    });

    await expect(
      MonitorCheck.create({
        project: project._id,
        checkedAt: new Date(),
        status: 'down',
        statusCode: 500,
        responseTimeMs: 55,
        isReachable: true,
        errorType: 'http_error',
        executionId: 'cron-unique-db-1',
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('4. prevents two workers racing on the same executionId from creating duplicate checks', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const project = await Project.create({
      name: 'Concurrent Race API',
      url: 'https://race.example.org/health',
      owner: ownerId,
    });

    const schedulerA = createMonitoringScheduler({
      checkUrl: jest.fn(async () => {
        await new Promise((r) => setTimeout(r, 40));
        return {
          checkedAt: new Date(),
          status: 'down',
          statusCode: 500,
          responseTimeMs: 40,
          isReachable: true,
          errorType: 'http_error',
        };
      }),
    });
    const schedulerB = createMonitoringScheduler({
      checkUrl: jest.fn(async () => ({
        checkedAt: new Date(),
        status: 'down',
        statusCode: 500,
        responseTimeMs: 15,
        isReachable: true,
        errorType: 'http_error',
      })),
    });

    const [resA, resB] = await Promise.all([
      schedulerA.triggerCycle({ mode: 'external', executionId: 'cron-race-real' }),
      schedulerB.triggerCycle({ mode: 'external', executionId: 'cron-race-real' }),
    ]);

    const accepted = [resA, resB].filter((r) => r.accepted);
    const rejected = [resA, resB].filter((r) => !r.accepted);
    expect(accepted).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBe('cycle_in_progress');

    await accepted[0].completionPromise;

    expect(
      await MonitorCheck.countDocuments({
        project: project._id,
        executionId: 'cron-race-real',
      })
    ).toBe(1);
    expect(await SchedulerLock.countDocuments({ lockKey: DEFAULT_LOCK_KEY })).toBe(1);
    const incident = await Incident.findOne({ project: project._id });
    expect(incident.failureCount).toBe(1);
  });

  it('5. blocks an expired worker inside its ACID transaction after a newer worker acquires leaseGeneration + 1', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const project = await Project.create({
      name: 'Stale Fencing Project',
      url: 'https://fencing.example.org',
      owner: ownerId,
    });

    let signalProbeStarted;
    const probeStartedPromise = new Promise((resolve) => {
      signalProbeStarted = resolve;
    });
    let releaseStaleProbe;
    const staleProbeGate = new Promise((resolve) => {
      releaseStaleProbe = resolve;
    });

    const staleWorker = createMonitoringScheduler({
      leaseDurationMs: 200,
      renewIntervalMs: 60000, // Keep lease unrenewed so it legitimately expires mid-probe
      checkUrl: jest.fn(async () => {
        signalProbeStarted();
        await staleProbeGate;
        return {
          checkedAt: new Date(),
          status: 'up',
          statusCode: 200,
          responseTimeMs: 100,
          isReachable: true,
          errorType: null,
        };
      }),
    });

    const freshWorker = createMonitoringScheduler({
      leaseDurationMs: 5000,
      checkUrl: jest.fn(async () => ({
        checkedAt: new Date(),
        status: 'down',
        statusCode: 502,
        responseTimeMs: 25,
        isReachable: true,
        errorType: 'http_error',
      })),
    });

    const staleTrigger = await staleWorker.triggerCycle({
      mode: 'external',
      executionId: 'cron-stale-tx',
    });
    expect(staleTrigger.accepted).toBe(true);
    expect(staleTrigger.leaseGeneration).toBe(1);

    await probeStartedPromise;
    await new Promise((resolve) => setTimeout(resolve, 260)); // Wait past 200ms lease expiry

    // Newer worker reclaims expired lock (generation -> 2) and persists DOWN check + open Incident
    const freshTrigger = await freshWorker.triggerCycle({
      mode: 'external',
      executionId: 'cron-fresh-tx',
    });
    expect(freshTrigger.accepted).toBe(true);
    expect(freshTrigger.leaseGeneration).toBe(2);
    const freshMetrics = await freshTrigger.completionPromise;
    expect(freshMetrics.completed).toBe(true);

    // Release delayed HTTP probe on expired Worker A: transaction write-guard MUST abort persistence!
    releaseStaleProbe();
    const staleMetrics = await staleTrigger.completionPromise;

    expect(staleMetrics).toMatchObject({
      persistedChecks: 0,
      completed: false,
      abortedReason: 'lease_lost',
    });

    expect(await MonitorCheck.countDocuments({ executionId: 'cron-stale-tx' })).toBe(0);
    expect(await MonitorCheck.countDocuments({ executionId: 'cron-fresh-tx' })).toBe(1);

    const openIncident = await Incident.findOne({ project: project._id, status: 'open' });
    expect(openIncident).toBeTruthy();
    expect(openIncident.failureCount).toBe(1);

    const staleRun = await MonitorCycleRun.findOne({ executionId: 'cron-stale-tx' });
    expect(staleRun.status).toBe('aborted');

    const lockDoc = await SchedulerLock.findOne({ lockKey: DEFAULT_LOCK_KEY });
    expect(lockDoc.leaseGeneration).toBe(2);
    expect(lockDoc.lastExecutionId).toBe('cron-fresh-tx');
  });

  it('6. reuses persisted checks on retry of a partial cycle without duplicating checks or incident failureCounts', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const p1 = await Project.create({ name: 'P1', url: 'https://p1.example.org', owner: ownerId });
    const p2 = await Project.create({ name: 'P2', url: 'https://p2.example.org', owner: ownerId });
    const p3 = await Project.create({ name: 'P3', url: 'https://p3.example.org', owner: ownerId });

    let attempt1FailP2 = true;
    const probedUrlsAttempt2 = [];

    const checkUrl = jest.fn(async (url) => {
      if (!attempt1FailP2) {
        probedUrlsAttempt2.push(url);
      }
      if (url.includes('p2.') && attempt1FailP2) {
        throw new Error('Transient probe error on P2');
      }
      if (url.includes('p1.')) {
        return {
          checkedAt: new Date('2026-12-03T18:00:00Z'),
          status: 'down',
          statusCode: 500,
          responseTimeMs: 45,
          isReachable: true,
          errorType: 'http_error',
        };
      }
      return {
        checkedAt: new Date('2026-12-03T18:00:05Z'),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 20,
        isReachable: true,
        errorType: null,
      };
    });

    const scheduler = createMonitoringScheduler({ checkUrl });
    const partialRun = await scheduler.triggerCycle({
      mode: 'external',
      executionId: 'cron-partial-mongo',
      concurrency: 1,
    });
    const partialMetrics = await partialRun.completionPromise;

    expect(partialMetrics).toMatchObject({
      totalProjects: 3,
      persistedChecks: 2,
      reusedChecks: 0,
      internalFailures: 1,
      completed: false,
    });

    const midRun = await MonitorCycleRun.findOne({ executionId: 'cron-partial-mongo' });
    expect(midRun.status).toBe('partial_failure');

    // Retry same executionId once P2 recovers:
    attempt1FailP2 = false;
    const retryRun = await scheduler.triggerCycle({
      mode: 'external',
      executionId: 'cron-partial-mongo',
      concurrency: 1,
    });
    expect(retryRun.accepted).toBe(true);
    const retryMetrics = await retryRun.completionPromise;

    expect(retryMetrics).toMatchObject({
      totalProjects: 3,
      persistedChecks: 1,
      reusedChecks: 2,
      internalFailures: 0,
      completed: true,
    });

    // Only P2 was probed on retry; P1 & P3 reused persisted docs without re-probing!
    expect(probedUrlsAttempt2).toEqual(['https://p2.example.org']);

    expect(await MonitorCheck.countDocuments({ executionId: 'cron-partial-mongo' })).toBe(3);
    expect(await MonitorCheck.countDocuments({ project: p1._id })).toBe(1);

    const p1Incident = await Incident.findOne({ project: p1._id, status: 'open' });
    expect(p1Incident.failureCount).toBe(1);

    const stats = await getProjectMonitoringStats(p1._id, '24h', new Date('2026-12-03T18:01:00Z'));
    expect(stats.totalChecks).toBe(1);
    expect(stats.uptimePercentage).toBe(0);

    const completedRun = await MonitorCycleRun.findOne({ executionId: 'cron-partial-mongo' });
    expect(completedRun.status).toBe('completed');

    // Subsequent replay is now blocked as duplicate
    const replayRes = await scheduler.triggerCycle({
      mode: 'external',
      executionId: 'cron-partial-mongo',
    });
    expect(replayRes).toEqual({ accepted: false, reason: 'duplicate' });
  });

  it('7. fails closed with HTTP 503 when MongoDB disconnects in external production mode (never local fallback)', async () => {
    startMonitoringScheduler({ mode: 'external' });
    const disconnectedScheduler = createMonitoringScheduler({
      isDatabaseReady: () => false,
    });

    const lockRejected = await disconnectedScheduler.triggerCycle({
      mode: 'external',
      executionId: 'cron-disconnected',
    });
    expect(lockRejected).toEqual({
      accepted: false,
      reason: 'database_unavailable',
    });

    await mongoose.disconnect();
    const httpRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-disconnected-http');

    expect(httpRes.status).toBe(503);
    expect(httpRes.body.success).toBe(false);

    await ensureConnected();
  });

  it('8. handles real MongoDB WriteConflict (112) inside transactions cleanly with bounded retries', async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const project = await Project.create({
      name: 'WriteConflict Project',
      url: 'https://conflict.example.org',
      owner: ownerId,
    });

    let injectedConflict = false;
    const baseFindAndUpdate = SchedulerLock.findOneAndUpdate.bind(SchedulerLock);

    // Intercept SchedulerLock lock-touch inside attempt 1 transaction:
    // 1) Read inside the TX session so WiredTiger pins snapshot T0 without holding a write lock yet.
    // 2) Mutate SchedulerLock outside the TX at T1 > T0.
    // 3) Execute TX findOneAndUpdate, causing a genuine MongoDB WriteConflict (112) + TX retry!
    jest.spyOn(SchedulerLock, 'findOneAndUpdate').mockImplementation(async (filter, update, options) => {
      if (options && options.session && update && update.$inc && update.$inc.writeSequence && !injectedConflict) {
        injectedConflict = true;
        await SchedulerLock.collection.findOne({ lockKey: DEFAULT_LOCK_KEY }, { session: options.session });
        await SchedulerLock.collection.updateOne(
          { lockKey: DEFAULT_LOCK_KEY },
          { $inc: { writeSequence: 1 } }
        );
      }
      return baseFindAndUpdate(filter, update, options);
    });

    const scheduler = createMonitoringScheduler({
      checkUrl: jest.fn(async () => ({
        checkedAt: new Date(),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 35,
        isReachable: true,
        errorType: null,
      })),
    });

    const res = await scheduler.triggerCycle({
      mode: 'external',
      executionId: 'cron-write-conflict',
    });
    expect(res.accepted).toBe(true);
    const metrics = await res.completionPromise;

    expect(injectedConflict).toBe(true);
    expect(metrics).toMatchObject({
      totalProjects: 1,
      persistedChecks: 1,
      reusedChecks: 0,
      internalFailures: 0,
      completed: true,
    });
    expect(
      await MonitorCheck.countDocuments({ project: project._id, executionId: 'cron-write-conflict' })
    ).toBe(1);
  });

  it('9. executes end-to-end HTTP trigger -> Socket.IO events -> Incident lifecycle -> durable cycle status endpoint', async () => {
    startMonitoringScheduler({ schedulerMode: 'external' });
    const ownerId = new mongoose.Types.ObjectId();
    const project = await Project.create({
      name: 'Full E2E Site',
      url: 'https://full-e2e.example.org/health',
      owner: ownerId,
    });

    const userToken = jwt.sign({ sub: String(ownerId) }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    const client = await connectSocket(baseUrl, userToken);
    activeSockets.push(client);

    const checkEvents = [];
    const openedEvents = [];
    const resolvedEvents = [];
    client.on('monitor:check-completed', (p) => checkEvents.push(p));
    client.on('incident:opened', (p) => openedEvents.push(p));
    client.on('incident:resolved', (p) => resolvedEvents.push(p));

    // Down cycle 1 -> opens incident
    stubHttpsProbe(500);
    const trig1 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-real-1');
    expect(trig1.status).toBe(202);
    expect(trig1.body.data.completed).toBe(false);
    await new Promise((r) => setTimeout(r, 250));

    // Recovery cycle 2 -> resolves incident
    stubHttpsProbe(200);
    const trig2 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-real-2');
    expect(trig2.status).toBe(202);
    await new Promise((r) => setTimeout(r, 250));

    // Replay cycle 1 returns 200 duplicate without duplicating checks
    const replay1 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-real-1');
    expect(replay1.status).toBe(200);
    expect(replay1.body.data.duplicate).toBe(true);

    // Durable cycle status API reflects true completion counts
    const statusRes = await request(app)
      .get('/api/internal/monitor-cycles/cron-e2e-real-2')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data).toMatchObject({
      executionId: 'cron-e2e-real-2',
      status: 'completed',
      totalProjects: 1,
      persistedChecks: 1,
    });

    expect(checkEvents.map((e) => e.status)).toEqual(['down', 'up']);
    expect(openedEvents).toHaveLength(1);
    expect(resolvedEvents).toHaveLength(1);
    expect(await MonitorCheck.countDocuments({ project: project._id })).toBe(2);
    const stats = await getProjectMonitoringStats(project._id);
    expect(stats.uptimePercentage).toBe(50);
  });
});
