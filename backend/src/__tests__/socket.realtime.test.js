// src/__tests__/socket.realtime.test.js
// Real local Socket.IO integration tests covering JWT handshake auth,
// private room isolation, event delivery, scheduler & manual check flows,
// failure isolation, and clean server shutdown.

const http = require('http');
const dns = require('dns');
const https = require('https');
const EventEmitter = require('events');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');

const app = require('../app');
const {
  parseCorsOrigins,
  initializeSocketServer,
  closeSocketServer,
  getSocketIoInstance,
} = require('../config/socket');
const realtimeService = require('../services/realtimeService');
const { createMonitoringScheduler } = require('../services/monitoringScheduler');

jest.mock('../models/Project');
jest.mock('../models/MonitorCheck');
jest.mock('../models/Incident');
const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const Incident = require('../models/Incident');

const TEST_JWT_SECRET = 'test-only-socket-jwt-secret-at-least-32-chars-12345';
const OTHER_JWT_SECRET = 'wrong-socket-secret-also-at-least-32-chars-67890';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_A_ID = '607f1f77bcf86cd799439099';
const PROJECT_B_ID = '607f1f77bcf86cd799439055';

function waitForSocketEvent(socket, eventName, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);

    function onEvent(payload) {
      clearTimeout(timer);
      resolve(payload);
    }

    socket.once(eventName, onEvent);
  });
}

function connectClient(baseUrl, options = {}) {
  return new Promise((resolve, reject) => {
    const client = ioClient(baseUrl, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 3000,
      ...options,
    });

    const onConnect = () => {
      cleanup();
      resolve(client);
    };

    const onConnectError = (err) => {
      cleanup();
      client.close();
      reject(err);
    };

    function cleanup() {
      client.off('connect', onConnect);
      client.off('connect_error', onConnectError);
    }

    client.on('connect', onConnect);
    client.on('connect_error', onConnectError);
  });
}

function signToken(payload = { sub: USER_A_ID }, options = {}, secret = TEST_JWT_SECRET) {
  return jwt.sign(payload, secret, {
    algorithm: 'HS256',
    expiresIn: '1h',
    ...options,
  });
}

function createInMemoryIncidentStore() {
  const docs = [];
  const matches = (doc, filter) =>
    Object.entries(filter).every(([k, v]) => doc[k] === v);

  return {
    docs,
    findOne: jest.fn(async (filter) => {
      const found = docs.find((d) => matches(d, filter));
      return found ? { ...found } : null;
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
      return { ...target };
    }),
    create: jest.fn(async (payload) => {
      const created = { _id: `inc-${docs.length + 1}`, ...payload };
      docs.push(created);
      return { ...created };
    }),
  };
}

describe('Socket.IO Real-Time Backend Integration', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalNodeEnv = process.env.NODE_ENV;

  let httpServer;
  let ioServer;
  let baseUrl;
  const activeClients = [];

  const trackClient = async (options) => {
    const client = await connectClient(baseUrl, options);
    activeClients.push(client);
    return client;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.CORS_ORIGIN = 'http://localhost:5173';

    httpServer = http.createServer(app);
    ioServer = initializeSocketServer(httpServer);

    await new Promise((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => {
        const address = httpServer.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    while (activeClients.length > 0) {
      const client = activeClients.pop();
      if (client) {
        client.close();
      }
    }

    await closeSocketServer();
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }

    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;

    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;

    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  // ── CORS configuration parsing ─────────────────────────────────────────────

  describe('CORS configuration', () => {
    it('should parse comma-separated CORS origins and ignore wildcards', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      expect(parseCorsOrigins({ CORS_ORIGIN: 'https://app.signalstack.io, http://localhost:5173' })).toEqual([
        'https://app.signalstack.io',
        'http://localhost:5173',
      ]);
      expect(parseCorsOrigins({ CORS_ORIGIN: '*', NODE_ENV: 'production' })).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
    });

    it('should reject disallowed browser Origin headers when CORS_ORIGIN is configured', async () => {
      await expect(
        connectClient(baseUrl, {
          auth: { token: signToken({ sub: USER_A_ID }) },
          extraHeaders: { origin: 'https://evil-site.example.com' },
        })
      ).rejects.toThrow();
    });
  });

  // ── Authentication & private room security ─────────────────────────────────

  describe('Socket.IO JWT Authentication & Rooms', () => {
    it('should accept a valid HS256 JWT and auto-join user:<authenticatedUserId>', async () => {
      const clientA = await trackClient({
        auth: { token: signToken({ sub: USER_A_ID }) },
      });

      expect(clientA.connected).toBe(true);

      const serverSocket = ioServer.sockets.sockets.get(clientA.id);
      expect(serverSocket).toBeDefined();
      expect(serverSocket.data.user).toEqual({ id: USER_A_ID });
      expect(Array.from(serverSocket.rooms)).toContain(`user:${USER_A_ID}`);
      expect(serverSocket.rooms.size).toBe(2); // socket.id + private user room
    });

    it('should reject connections with missing tokens', async () => {
      await expect(connectClient(baseUrl)).rejects.toThrow(/Authentication required/);
      await expect(connectClient(baseUrl, { auth: { token: '   ' } })).rejects.toThrow(
        /Authentication required/
      );
      expect(ioServer.sockets.sockets.size).toBe(0);
    });

    it('should reject invalid, wrong-secret, or non-HS256 tokens without leaking details', async () => {
      await expect(
        connectClient(baseUrl, { auth: { token: 'not.a.jwt' } })
      ).rejects.toThrow(/Invalid or expired authentication token/);

      await expect(
        connectClient(baseUrl, {
          auth: { token: signToken({ sub: USER_A_ID }, {}, OTHER_JWT_SECRET) },
        })
      ).rejects.toThrow(/Invalid or expired authentication token/);

      await expect(
        connectClient(baseUrl, {
          auth: { token: signToken({ sub: USER_A_ID }, { algorithm: 'HS512' }) },
        })
      ).rejects.toThrow(/Invalid or expired authentication token/);
    });

    it('should reject expired tokens without leaking internal JWT error text', async () => {
      const expiredToken = signToken({ sub: USER_A_ID }, { expiresIn: -10 });

      let caughtError;
      try {
        await connectClient(baseUrl, { auth: { token: expiredToken } });
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeDefined();
      expect(caughtError.message).toBe('Invalid or expired authentication token.');
      expect(caughtError.message).not.toMatch(/jwt expired/i);
    });

    it('should reject tokens with missing or malformed sub claims', async () => {
      const badSubjectTokens = [
        signToken({ userId: USER_A_ID }),
        signToken({ sub: 12345 }),
        signToken({ sub: '' }),
        signToken({ sub: '   ' }),
        signToken({ sub: 'user:attacker' }),
        signToken({ sub: 'bad subject' }),
      ];

      for (const token of badSubjectTokens) {
        await expect(
          connectClient(baseUrl, { auth: { token } })
        ).rejects.toThrow(/Invalid or expired authentication token/);
      }
    });

    it('should prevent clients from choosing or joining another user room', async () => {
      const clientA = await trackClient({
        auth: {
          token: signToken({ sub: USER_A_ID }),
          userId: USER_B_ID,
          room: `user:${USER_B_ID}`,
        },
        query: {
          userId: USER_B_ID,
          room: `user:${USER_B_ID}`,
        },
      });

      // Attempt client-side room join spoofing events.
      clientA.emit('join', `user:${USER_B_ID}`);
      clientA.emit('room:join', { room: `user:${USER_B_ID}` });
      clientA.emit('subscribe', `user:${USER_B_ID}`);
      await new Promise((resolve) => setTimeout(resolve, 40));

      const serverSocket = ioServer.sockets.sockets.get(clientA.id);
      expect(Array.from(serverSocket.rooms)).toEqual([clientA.id, `user:${USER_A_ID}`]);
      expect(serverSocket.data.user).toEqual({ id: USER_A_ID });

      const userBClient = await trackClient({
        auth: { token: signToken({ sub: USER_B_ID }) },
      });

      const receivedByA = [];
      clientA.on('monitor:check-completed', (data) => receivedByA.push(data));
      const userBPromise = waitForSocketEvent(userBClient, 'monitor:check-completed');

      realtimeService.emitCheckCompleted(USER_B_ID, {
        project: PROJECT_B_ID,
        status: 'up',
        statusCode: 200,
        responseTimeMs: 30,
        isReachable: true,
        errorType: null,
        checkedAt: new Date('2026-11-30T13:00:00.000Z'),
      });

      const userBPayload = await userBPromise;
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(userBPayload.projectId).toBe(PROJECT_B_ID);
      expect(receivedByA).toHaveLength(0);
    });
  });

  // ── Room-scoped event delivery & sanitization ──────────────────────────────

  describe('Event Delivery & Payload Safety', () => {
    it('should deliver check, incident-opened, and incident-resolved only to owner and strip sensitive fields', async () => {
      const clientA = await trackClient({ auth: { token: signToken({ sub: USER_A_ID }) } });
      const clientB = await trackClient({ auth: { token: signToken({ sub: USER_B_ID }) } });

      const receivedByB = [];
      clientB.on('monitor:check-completed', (d) => receivedByB.push(d));
      clientB.on('incident:opened', (d) => receivedByB.push(d));
      clientB.on('incident:resolved', (d) => receivedByB.push(d));

      const openedEvents = [];
      clientA.on('incident:opened', (p) => openedEvents.push(p));

      const checkPromise = waitForSocketEvent(clientA, 'monitor:check-completed');
      const openedPromise = waitForSocketEvent(clientA, 'incident:opened');
      const resolvedPromise = waitForSocketEvent(clientA, 'incident:resolved');

      const startedAt = new Date('2026-11-30T14:00:00.000Z');
      const resolvedAt = new Date('2026-11-30T14:05:00.000Z');

      realtimeService.emitCheckCompleted(USER_A_ID, {
        project: PROJECT_A_ID,
        status: 'down',
        statusCode: 503,
        responseTimeMs: 112,
        isReachable: true,
        errorType: 'http_error',
        checkedAt: startedAt,
        passwordHash: 'secret-hash',
        jwt: 'secret-jwt',
        stack: 'internal trace',
      });

      realtimeService.emitIncidentLifecycleEvent(USER_A_ID, {
        action: 'created',
        incident: {
          _id: 'inc-a-1',
          project: PROJECT_A_ID,
          startedAt,
          status: 'open',
          failureCount: 1,
          lastErrorType: 'http_error',
          rawError: 'secret error',
        },
      });

      // Repeated failure updates incident -> MUST NOT emit incident:opened a second time
      realtimeService.emitIncidentLifecycleEvent(USER_A_ID, {
        action: 'updated',
        incident: {
          _id: 'inc-a-1',
          project: PROJECT_A_ID,
          startedAt,
          status: 'open',
          failureCount: 2,
          lastErrorType: 'timeout',
        },
      });

      realtimeService.emitIncidentLifecycleEvent(USER_A_ID, {
        action: 'resolved',
        incident: {
          _id: 'inc-a-1',
          project: PROJECT_A_ID,
          startedAt,
          resolvedAt,
          durationMs: 300000,
          status: 'resolved',
          failureCount: 2,
          dbHost: 'cluster0.internal',
        },
      });

      const [checkEvt, openedEvt, resolvedEvt] = await Promise.all([
        checkPromise,
        openedPromise,
        resolvedPromise,
      ]);
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(checkEvt).toEqual({
        projectId: PROJECT_A_ID,
        status: 'down',
        statusCode: 503,
        responseTimeMs: 112,
        isReachable: true,
        errorType: 'http_error',
        checkedAt: startedAt.toISOString(),
      });
      expect(openedEvt).toEqual({
        incidentId: 'inc-a-1',
        projectId: PROJECT_A_ID,
        startedAt: startedAt.toISOString(),
        status: 'open',
        failureCount: 1,
        lastErrorType: 'http_error',
      });
      expect(resolvedEvt).toEqual({
        incidentId: 'inc-a-1',
        projectId: PROJECT_A_ID,
        startedAt: startedAt.toISOString(),
        resolvedAt: resolvedAt.toISOString(),
        durationMs: 300000,
        status: 'resolved',
        failureCount: 2,
      });

      expect(openedEvents).toHaveLength(1);
      expect(receivedByB).toHaveLength(0);
    });
  });

  // ── Manual Check & Scheduler Real-Time Integration ─────────────────────────

  describe('Manual Checks & Scheduler Integration', () => {
    it('should emit real-time check and incident events for manual health checks', async () => {
      const clientA = await trackClient({ auth: { token: signToken({ sub: USER_A_ID }) } });
      const clientB = await trackClient({ auth: { token: signToken({ sub: USER_B_ID }) } });

      const userAEvents = { checks: [], opened: [], resolved: [] };
      const userBEvents = [];

      clientA.on('monitor:check-completed', (p) => userAEvents.checks.push(p));
      clientA.on('incident:opened', (p) => userAEvents.opened.push(p));
      clientA.on('incident:resolved', (p) => userAEvents.resolved.push(p));

      clientB.on('monitor:check-completed', (p) => userBEvents.push(p));
      clientB.on('incident:opened', (p) => userBEvents.push(p));
      clientB.on('incident:resolved', (p) => userBEvents.push(p));

      // Back Incident with an in-memory stateful store so created -> updated -> resolved runs end to end.
      const incStore = createInMemoryIncidentStore();
      Incident.findOne.mockImplementation(incStore.findOne);
      Incident.findOneAndUpdate.mockImplementation(incStore.findOneAndUpdate);
      Incident.create.mockImplementation(incStore.create);

      const stubRemoteHttp = (statusCode) => {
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

      const projectDoc = {
        _id: PROJECT_A_ID,
        name: 'Musify',
        url: 'https://musifyq.netlify.app',
        owner: USER_A_ID,
      };
      const userAToken = signToken({ sub: USER_A_ID });

      MonitorCheck.create.mockImplementation(async (doc) => ({
        _id: 'chk-manual',
        ...doc,
      }));

      // 1. First down check -> monitor:check-completed + incident:opened
      Project.findOne.mockResolvedValueOnce(projectDoc);
      stubRemoteHttp(500);
      const res1 = await request(app)
        .post(`/api/projects/${PROJECT_A_ID}/check`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(res1.status).toBe(200);

      // 2. Second down check -> monitor:check-completed only (no duplicate incident:opened)
      Project.findOne.mockResolvedValueOnce(projectDoc);
      stubRemoteHttp(503);
      const res2 = await request(app)
        .post(`/api/projects/${PROJECT_A_ID}/check`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(res2.status).toBe(200);

      // 3. Recovery up check -> monitor:check-completed + incident:resolved
      Project.findOne.mockResolvedValueOnce(projectDoc);
      stubRemoteHttp(200);
      const res3 = await request(app)
        .post(`/api/projects/${PROJECT_A_ID}/check`)
        .set('Authorization', `Bearer ${userAToken}`);
      expect(res3.status).toBe(200);

      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(userAEvents.checks).toHaveLength(3);
      expect(userAEvents.checks.map((c) => c.status)).toEqual(['down', 'down', 'up']);
      expect(userAEvents.opened).toHaveLength(1);
      expect(userAEvents.resolved).toHaveLength(1);
      expect(userAEvents.resolved[0]).toMatchObject({
        projectId: PROJECT_A_ID,
        status: 'resolved',
        failureCount: 2,
      });
      expect(userBEvents).toHaveLength(0);
    });

    it('should emit real-time events across scheduled monitoring cycles to project owner only', async () => {
      const clientA = await trackClient({ auth: { token: signToken({ sub: USER_A_ID }) } });
      const clientB = await trackClient({ auth: { token: signToken({ sub: USER_B_ID }) } });

      const userAChecks = [];
      const userAOpened = [];
      const userAResolved = [];
      const userBEvents = [];

      clientA.on('monitor:check-completed', (p) => userAChecks.push(p));
      clientA.on('incident:opened', (p) => userAOpened.push(p));
      clientA.on('incident:resolved', (p) => userAResolved.push(p));
      clientB.on('monitor:check-completed', (p) => userBEvents.push(p));

      const incStore = createInMemoryIncidentStore();
      const ProjectModel = {
        find: jest.fn().mockResolvedValue([
          {
            _id: PROJECT_A_ID,
            owner: USER_A_ID,
            url: 'https://musifyq.netlify.app',
          },
        ]),
      };
      const MonitorCheckModel = {
        create: jest.fn().mockImplementation(async (doc) => ({ _id: 'chk-sched', ...doc })),
      };

      const t0 = new Date('2026-11-30T15:00:00.000Z');
      const t1 = new Date('2026-11-30T15:05:00.000Z');
      const t2 = new Date('2026-11-30T15:10:00.000Z');

      const checkUrl = jest
        .fn()
        .mockResolvedValueOnce({
          checkedAt: t0,
          status: 'down',
          statusCode: 502,
          responseTimeMs: 70,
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
          responseTimeMs: 40,
          isReachable: true,
          errorType: null,
        });

      const scheduler = createMonitoringScheduler({
        ProjectModel,
        MonitorCheckModel,
        checkUrl,
        IncidentModel: incStore,
      });

      await scheduler.runCycle();
      await scheduler.runCycle();
      await scheduler.runCycle();
      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(ProjectModel.find).toHaveBeenCalledWith({}, '_id owner url');
      expect(userAChecks).toHaveLength(3);
      expect(userAOpened).toHaveLength(1);
      expect(userAResolved).toHaveLength(1);
      expect(userAResolved[0].durationMs).toBe(600000);
      expect(userBEvents).toHaveLength(0);
    });

    it('should continue saving checks and incidents even when Socket.IO is unavailable or fails', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      // Replace socket server with a throwing mock while scheduler runs
      realtimeService.setSocketServer({
        to: jest.fn(() => {
          throw new Error('Socket server crashed');
        }),
      });

      const incStore = createInMemoryIncidentStore();
      const ProjectModel = {
        find: jest.fn().mockResolvedValueOnce([
          { _id: PROJECT_A_ID, owner: USER_A_ID, url: 'https://musifyq.netlify.app' },
        ]),
      };
      const MonitorCheckModel = {
        create: jest.fn().mockImplementation(async (doc) => ({ _id: 'chk-safe', ...doc })),
      };
      const checkUrl = jest.fn().mockResolvedValueOnce({
        checkedAt: new Date('2026-11-30T16:00:00.000Z'),
        status: 'down',
        statusCode: 500,
        responseTimeMs: 50,
        isReachable: true,
        errorType: 'http_error',
      });

      const scheduler = createMonitoringScheduler({
        ProjectModel,
        MonitorCheckModel,
        checkUrl,
        IncidentModel: incStore,
      });

      const summary = await scheduler.runCycle();

      expect(summary).toEqual({ checkedCount: 1, failedCount: 0 });
      expect(MonitorCheckModel.create).toHaveBeenCalledTimes(1);
      expect(incStore.docs).toHaveLength(1);
      expect(errorSpy).toHaveBeenCalled();

      // Also verify clearSocketServer() keeps manual checks functioning cleanly
      realtimeService.clearSocketServer();
      Project.findOne.mockResolvedValueOnce({
        _id: PROJECT_A_ID,
        name: 'Musify',
        url: 'https://musifyq.netlify.app',
        owner: USER_A_ID,
      });
      MonitorCheck.create.mockImplementationOnce(async (doc) => ({ _id: 'chk-nosock', ...doc }));
      Incident.findOne.mockResolvedValueOnce(null);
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

      const manualRes = await request(app)
        .post(`/api/projects/${PROJECT_A_ID}/check`)
        .set('Authorization', `Bearer ${signToken({ sub: USER_A_ID })}`);

      expect(manualRes.status).toBe(200);
      expect(manualRes.body.data.check.status).toBe('up');
    });

    it('should disconnect connected sockets and close cleanly on closeSocketServer()', async () => {
      const clientA = await trackClient({ auth: { token: signToken({ sub: USER_A_ID }) } });
      expect(clientA.connected).toBe(true);
      expect(getSocketIoInstance()).toBe(ioServer);

      const disconnectedPromise = waitForSocketEvent(clientA, 'disconnect');

      await closeSocketServer();
      await disconnectedPromise;

      expect(getSocketIoInstance()).toBeNull();
      expect(realtimeService.getSocketServer()).toBeNull();
      expect(clientA.connected).toBe(false);
      expect(httpServer.listening).toBe(false);
    });
  });
});
