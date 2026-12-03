const http = require('http');
const dns = require('dns');
const https = require('https');
const EventEmitter = require('events');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');

jest.mock('../models/Project');
jest.mock('../models/MonitorCheck');
jest.mock('../models/Incident');
jest.mock('../models/SchedulerLock');

const app = require('../app');
const { initializeSocketServer, closeSocketServer } = require('../config/socket');
const {
  startMonitoringScheduler,
  stopMonitoringScheduler,
  getSchedulerStatus,
} = require('../services/monitoringScheduler');

const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const Incident = require('../models/Incident');
const SchedulerLock = require('../models/SchedulerLock');

const TEST_MONITOR_SECRET = 'test-only-external-cron-trigger-secret-at-least-32-chars';
const TEST_JWT_SECRET = 'test-only-jwt-secret-at-least-32-chars-for-internal-api';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_A_ID = '607f1f77bcf86cd799439099';
const PROJECT_B_ID = '607f1f77bcf86cd799439088';

function createInMemoryIncidentStore() {
  const docs = [];
  const matches = (doc, filter) =>
    matchesLockFilter(doc, filter);

  return {
    docs,
    findOne: jest.fn(async (filter) => {
      const found = docs.find((d) => matches(d, filter));
      return found ? { ...found, recentExecutionIds: [...(found.recentExecutionIds || [])] } : null;
    }),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const target = docs.find((d) => matches(d, filter));
      if (!target) return null;
      if (update.$inc && update.$inc.failureCount) {
        target.failureCount += update.$inc.failureCount;
      }
      if (update.$set) {
        Object.assign(target, update.$set);
      }
      if (update.$push && update.$push.recentExecutionIds) {
        const pushSpec = update.$push.recentExecutionIds;
        const additions = pushSpec.$each || [pushSpec];
        let nextHistory = [...(target.recentExecutionIds || []), ...additions];
        if (typeof pushSpec.$slice === 'number' && pushSpec.$slice < 0) {
          nextHistory = nextHistory.slice(pushSpec.$slice);
        }
        target.recentExecutionIds = nextHistory;
      }
      return { ...target, recentExecutionIds: [...(target.recentExecutionIds || [])] };
    }),
    create: jest.fn(async (payload) => {
      const docPayload = Array.isArray(payload) ? payload[0] : payload;
      const created = {
        _id: `inc-${docs.length + 1}`,
        recentExecutionIds: [],
        ...docPayload,
      };
      docs.push(created);
      return Array.isArray(payload) ? [{ ...created }] : { ...created };
    }),
  };
}

function matchesLockFilter(doc, filter) {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$or') {
      if (!condition.some((branch) => matchesLockFilter(doc, branch))) return false;
      continue;
    }
    const docVal = doc[key];
    if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
      if ('$lte' in condition) {
        if (!(docVal instanceof Date) || docVal.getTime() > condition.$lte.getTime()) return false;
      }
      if ('$gt' in condition) {
        if (!(docVal instanceof Date) || docVal.getTime() <= condition.$gt.getTime()) return false;
      }
      if ('$ne' in condition && docVal === condition.$ne) return false;
      if ('$nin' in condition) {
        const arr = Array.isArray(docVal) ? docVal : [];
        if (condition.$nin.some((v) => arr.includes(v))) return false;
      }
      continue;
    }
    if (docVal !== condition) return false;
  }
  return true;
}

function installInMemoryLockMock() {
  const store = new Map();

  SchedulerLock.findOne.mockImplementation(async (filter) => {
    const doc = store.get(filter.lockKey);
    if (!doc) return null;
    return matchesLockFilter(doc, filter)
      ? { ...doc, recentExecutionIds: [...(doc.recentExecutionIds || [])] }
      : null;
  });

  SchedulerLock.create.mockImplementation(async (payload) => {
    if (store.has(payload.lockKey)) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    const created = {
      ...payload,
      recentExecutionIds: [...(payload.recentExecutionIds || [])],
    };
    store.set(payload.lockKey, created);
    return { ...created, recentExecutionIds: [...created.recentExecutionIds] };
  });

  SchedulerLock.findOneAndUpdate.mockImplementation(async (filter, update, options = {}) => {
    const existing = store.get(filter.lockKey);

    if (!existing) {
      if (!options.upsert) return null;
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

    if (!matchesLockFilter(existing, filter)) return null;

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
  });

  return store;
}

function connectSocketClient(baseUrl, token) {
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
    const onError = (err) => {
      cleanup();
      client.close();
      reject(err);
    };
    function cleanup() {
      client.off('connect', onConnect);
      client.off('connect_error', onError);
    }

    client.on('connect', onConnect);
    client.on('connect_error', onError);
  });
}

describe('POST /api/internal/monitor-cycle — Security, Locking & End-to-End Monitoring', () => {
  const originalMonitorSecret = process.env.MONITOR_TRIGGER_SECRET;
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalSchedulerMode = process.env.MONITOR_SCHEDULER_MODE;
  const originalReadyStateDescriptor = Object.getOwnPropertyDescriptor(
    mongoose.connection,
    'readyState'
  );

  let mockReadyState = 1;
  let httpServer;
  let baseUrl;
  const activeClients = [];

  beforeAll(async () => {
    process.env.MONITOR_TRIGGER_SECRET = TEST_MONITOR_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.CORS_ORIGIN = 'http://localhost:5173';
    process.env.MONITOR_SCHEDULER_MODE = 'external';

    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => mockReadyState,
    });

    httpServer = http.createServer(app);
    initializeSocketServer(httpServer, { corsOrigin: ['http://localhost:5173'] });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockReadyState = 1;
    process.env.MONITOR_TRIGGER_SECRET = TEST_MONITOR_SECRET;
    process.env.MONITOR_SCHEDULER_MODE = 'external';
    await stopMonitoringScheduler();
    startMonitoringScheduler({ schedulerMode: 'external' });
  });

  afterEach(async () => {
    while (activeClients.length > 0) {
      const client = activeClients.pop();
      if (client) {
        client.close();
      }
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

    if (originalReadyStateDescriptor) {
      Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDescriptor);
    } else {
      delete mongoose.connection.readyState;
    }

    if (originalMonitorSecret === undefined) delete process.env.MONITOR_TRIGGER_SECRET;
    else process.env.MONITOR_TRIGGER_SECRET = originalMonitorSecret;

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;

    if (originalSchedulerMode === undefined) delete process.env.MONITOR_SCHEDULER_MODE;
    else process.env.MONITOR_SCHEDULER_MODE = originalSchedulerMode;
  });

  it('rejects unauthenticated requests and ordinary user JWTs', async () => {
    const missingRes = await request(app).post('/api/internal/monitor-cycle');
    expect(missingRes.status).toBe(401);

    const wrongSecretRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', 'wrong-secret-value');
    expect(wrongSecretRes.status).toBe(401);

    const userJwt = jwt.sign({ sub: USER_A_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    const userJwtRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('Authorization', `Bearer ${userJwt}`);
    expect(userJwtRes.status).toBe(401);
  });

  it('returns 503 when MONITOR_TRIGGER_SECRET is not configured or DB is disconnected', async () => {
    delete process.env.MONITOR_TRIGGER_SECRET;
    const unconfiguredRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET);
    expect(unconfiguredRes.status).toBe(503);

    process.env.MONITOR_TRIGGER_SECRET = TEST_MONITOR_SECRET;
    mockReadyState = 0;
    const dbDownRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET);
    expect(dbDownRes.status).toBe(503);
  });

  it('rejects malformed execution identifiers with HTTP 400', async () => {
    const invalidRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'bad id with spaces / $');
    expect(invalidRes.status).toBe(400);
  });

  it('prevents overlapping runs across concurrent identical executionId triggers and deduplicates replay afterwards', async () => {
    installInMemoryLockMock();

    let releaseFirstFind;
    const slowFindPromise = new Promise((resolve) => {
      releaseFirstFind = resolve;
    });
    Project.find.mockImplementationOnce(() => slowFindPromise);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/internal/monitor-cycle')
        .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
        .set('X-Monitor-Execution-Id', 'cron-concurrent-http'),
      request(app)
        .post('/api/internal/monitor-cycle')
        .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
        .set('X-Monitor-Execution-Id', 'cron-concurrent-http'),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);
    expect(getSchedulerStatus().isRunning).toBe(false);

    releaseFirstFind([]);
    await new Promise((resolve) => setTimeout(resolve, 45));

    const replayRes = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-concurrent-http');

    expect(replayRes.status).toBe(200);
    expect(replayRes.body).toMatchObject({
      success: true,
      data: {
        accepted: false,
        duplicate: true,
        status: 'duplicate',
      },
    });
  });

  it('does not falsely record duplicate completion on partial DB failure, allowing safe retry recovery', async () => {
    installInMemoryLockMock();
    jest.spyOn(console, 'error').mockImplementation(() => {});

    Project.find.mockResolvedValue([
      { _id: PROJECT_A_ID, owner: USER_A_ID, url: 'https://a.example.org/health' },
      { _id: PROJECT_B_ID, owner: USER_A_ID, url: 'https://b.example.org/health' },
    ]);

    const stubTwoUp = () => {
      for (let i = 0; i < 2; i += 1) {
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
      }
    };

    const persisted = [];
    let writes = 0;
    MonitorCheck.create.mockImplementation(async (doc) => {
      writes += 1;
      if (writes === 2) {
        throw new Error('Transient DB write failure on project B');
      }
      persisted.push(doc);
      return { _id: `chk-rec-${writes}`, ...doc };
    });

    stubTwoUp();
    const firstTry = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-partial-http');
    expect(firstTry.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 75));

    expect(getSchedulerStatus().lastCycleMetrics).toMatchObject({
      totalProjects: 2,
      persistedChecks: 1,
      internalFailures: 1,
      completed: false,
    });

    // Retry with exact same executionId recovers instead of returning 200 duplicate
    stubTwoUp();
    const secondTry = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-partial-http');
    expect(secondTry.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 75));

    expect(getSchedulerStatus().lastCycleMetrics).toMatchObject({
      totalProjects: 2,
      persistedChecks: 2,
      internalFailures: 0,
      completed: true,
    });

    const thirdTry = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-partial-http');
    expect(thirdTry.status).toBe(200);
  });

  it('logs monitoring cycle failures safely without exposing MONITOR_TRIGGER_SECRET', async () => {
    installInMemoryLockMock();
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    Project.find.mockRejectedValueOnce(new Error('Simulated DB outage'));

    const res = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-fail-safe');

    expect(res.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 40));

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('Simulated DB outage');
    expect(logged).not.toContain(TEST_MONITOR_SECRET);
  });

  it('executes full monitoring -> check persistence -> incident open/resolve -> Socket.IO pipeline on external triggers', async () => {
    installInMemoryLockMock();
    const incStore = createInMemoryIncidentStore();
    Incident.findOne.mockImplementation(incStore.findOne);
    Incident.findOneAndUpdate.mockImplementation(incStore.findOneAndUpdate);
    Incident.create.mockImplementation(incStore.create);

    const checkHistory = [];
    MonitorCheck.create.mockImplementation(async (doc) => {
      const saved = { _id: `chk-${checkHistory.length + 1}`, ...doc };
      checkHistory.push(saved);
      return saved;
    });

    const projectDoc = {
      _id: PROJECT_A_ID,
      name: 'Externally Monitored API',
      url: 'https://api.example.org/health',
      owner: USER_A_ID,
    };
    Project.find.mockResolvedValue([projectDoc]);

    const userAToken = jwt.sign({ sub: USER_A_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    const userBToken = jwt.sign({ sub: USER_B_ID }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });

    const clientA = await connectSocketClient(baseUrl, userAToken);
    const clientB = await connectSocketClient(baseUrl, userBToken);
    activeClients.push(clientA, clientB);

    const userAChecks = [];
    const userAOpened = [];
    const userAResolved = [];
    const userBEvents = [];

    clientA.on('monitor:check-completed', (payload) => userAChecks.push(payload));
    clientA.on('incident:opened', (payload) => userAOpened.push(payload));
    clientA.on('incident:resolved', (payload) => userAResolved.push(payload));

    clientB.on('monitor:check-completed', (payload) => userBEvents.push(payload));
    clientB.on('incident:opened', (payload) => userBEvents.push(payload));
    clientB.on('incident:resolved', (payload) => userBEvents.push(payload));

    const stubTargetResponse = (statusCode) => {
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
    };

    // Cycle 1: target down (HTTP 500) -> persists down check & opens incident
    stubTargetResponse(500);
    const cycle1 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-1');
    expect(cycle1.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 75));

    // Cycle 2: target still down (HTTP 503) -> persists down check & increments incident failureCount
    stubTargetResponse(503);
    const cycle2 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-2');
    expect(cycle2.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 75));

    // Cycle 3: target recovers (HTTP 200) -> persists up check & resolves incident
    stubTargetResponse(200);
    const cycle3 = await request(app)
      .post('/api/internal/monitor-cycle')
      .set('X-Monitor-Secret', TEST_MONITOR_SECRET)
      .set('X-Monitor-Execution-Id', 'cron-e2e-3');
    expect(cycle3.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 75));

    expect(checkHistory.map((c) => c.status)).toEqual(['down', 'down', 'up']);
    expect(incStore.docs).toHaveLength(1);
    expect(incStore.docs[0]).toMatchObject({
      project: PROJECT_A_ID,
      status: 'resolved',
      failureCount: 2,
    });

    expect(userAChecks.map((c) => c.status)).toEqual(['down', 'down', 'up']);
    expect(userAOpened).toHaveLength(1);
    expect(userAResolved).toHaveLength(1);
    expect(userAResolved[0]).toMatchObject({
      projectId: PROJECT_A_ID,
      status: 'resolved',
      failureCount: 2,
    });
    expect(userBEvents).toHaveLength(0);
  });
});
