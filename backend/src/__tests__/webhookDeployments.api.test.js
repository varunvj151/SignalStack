const http = require('http');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');

const app = require('../app');
const { initializeSocketServer, closeSocketServer } = require('../config/socket');
const { signWebhookPayload } = require('../services/webhookAdapters/genericAdapter');

jest.mock('../models/Project');
jest.mock('../models/Deployment');
const Project = require('../models/Project');
const Deployment = require('../models/Deployment');

const TEST_WEBHOOK_SECRET = 'test-only-webhook-hmac-secret-at-least-32-chars-999';
const TEST_JWT_SECRET = 'test-only-jwt-secret-at-least-32-chars-1234567890';
const OWNER_A_ID = '507f1f77bcf86cd799439011';
const OWNER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_A_ID = '607f1f77bcf86cd799439099';

function createInMemoryDeploymentStore() {
  const docs = [];
  let seq = 1;

  return {
    docs,
    findOne: jest.fn(async (filter) => {
      const found = docs.find((d) =>
        Object.entries(filter).every(([k, v]) => String(d[k]) === String(v))
      );
      return found ? { ...found } : null;
    }),
    create: jest.fn(async (payload) => {
      const created = { _id: `607f1f77bcf86cd79943000${seq++}`, ...payload };
      docs.push(created);
      return { ...created };
    }),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const target = docs.find((d) => String(d._id) === String(filter._id));
      if (!target) return null;
      if (update.$set) {
        Object.assign(target, update.$set);
      }
      if (update.$push && update.$push.processedDeliveryIds) {
        const additions = update.$push.processedDeliveryIds.$each || [];
        target.processedDeliveryIds = [
          ...(target.processedDeliveryIds || []),
          ...additions,
        ].slice(-20);
      }
      return { ...target };
    }),
  };
}

describe('POST /api/webhooks/deployments — Verification, Idempotency & Socket.IO Integration', () => {
  const originalWebhookSecret = process.env.WEBHOOK_SECRET;
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalNodeEnv = process.env.NODE_ENV;

  let httpServer;
  let baseUrl;
  let store;

  beforeAll(async () => {
    process.env.WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.CORS_ORIGIN = 'http://localhost:5173';
    process.env.NODE_ENV = 'test';

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    initializeSocketServer(httpServer, { corsOrigin: ['http://localhost:5173'] });
  });

  afterAll(async () => {
    await closeSocketServer();
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }

    if (originalWebhookSecret === undefined) delete process.env.WEBHOOK_SECRET;
    else process.env.WEBHOOK_SECRET = originalWebhookSecret;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    store = createInMemoryDeploymentStore();
    Deployment.findOne.mockImplementation(store.findOne);
    Deployment.create.mockImplementation(store.create);
    Deployment.findOneAndUpdate.mockImplementation(store.findOneAndUpdate);
    Project.findById.mockResolvedValue({
      _id: PROJECT_A_ID,
      owner: OWNER_A_ID,
      name: 'Verified Project',
      url: 'https://verified.example.com',
    });
  });

  function sendSignedWebhook(payloadObj, overrides = {}) {
    const rawBody =
      typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
    const timestamp = overrides.timestamp ?? Math.floor(Date.now() / 1000);
    const signature =
      overrides.signature ??
      signWebhookPayload({
        secret: overrides.secret || TEST_WEBHOOK_SECRET,
        rawBody,
        timestamp,
      });

    const req = request(app)
      .post(overrides.path || '/api/webhooks/deployments')
      .set('Content-Type', overrides.contentType || 'application/json')
      .set('X-SignalStack-Timestamp', String(timestamp))
      .set('X-SignalStack-Signature', signature);

    if (overrides.deliveryId) {
      req.set('X-SignalStack-Delivery-Id', overrides.deliveryId);
    }

    return req.send(rawBody);
  }

  it('rejects missing/invalid signatures, wrong secret, and stale timestamps with HTTP 401', async () => {
    const payload = {
      projectId: PROJECT_A_ID,
      deploymentId: 'dep_auth_1',
      status: 'succeeded',
    };

    const noSig = await request(app)
      .post('/api/webhooks/deployments')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(payload));
    expect(noSig.status).toBe(401);

    const badSig = await sendSignedWebhook(payload, {
      signature: 'sha256=' + '0'.repeat(64),
    });
    expect(badSig.status).toBe(401);

    const wrongSecret = await sendSignedWebhook(payload, {
      secret: 'completely-different-secret-value-at-least-32-chars',
    });
    expect(wrongSecret.status).toBe(401);

    const expired = await sendSignedWebhook(payload, {
      timestamp: Math.floor(Date.now() / 1000) - 900,
    });
    expect(expired.status).toBe(401);
    expect(Deployment.create).not.toHaveBeenCalled();
  });

  it('rejects unsupported providers, malformed JSON, oversized payloads, invalid fields, and unknown projects', async () => {
    const validPayload = {
      projectId: PROJECT_A_ID,
      deploymentId: 'dep_val_1',
      status: 'succeeded',
    };

    const badProvider = await sendSignedWebhook(validPayload, {
      path: '/api/webhooks/deployments/unknownhost',
    });
    expect(badProvider.status).toBe(400);

    const malformedJson = await sendSignedWebhook('{invalid-json');
    expect(malformedJson.status).toBe(400);

    const oversized = await sendSignedWebhook({
      ...validPayload,
      failureMessage: 'x'.repeat(70 * 1024),
    });
    expect(oversized.status).toBe(413);

    const unsafeUrl = await sendSignedWebhook({
      ...validPayload,
      deploymentUrl: 'javascript:alert(1)',
    });
    expect(unsafeUrl.status).toBe(400);

    Project.findById.mockResolvedValueOnce(null);
    const missingProject = await sendSignedWebhook(validPayload);
    expect(missingProject.status).toBe(404);
  });

  it('handles full webhook -> verification -> DB persistence -> lifecycle update -> duplicate idempotency -> owner-only Socket.IO flow', async () => {
    const ownerAToken = jwt.sign({ sub: OWNER_A_ID }, TEST_JWT_SECRET, { algorithm: 'HS256' });
    const ownerBToken = jwt.sign({ sub: OWNER_B_ID }, TEST_JWT_SECRET, { algorithm: 'HS256' });

    const connectSocket = (token) =>
      new Promise((resolve, reject) => {
        const socket = ioClient(baseUrl, {
          auth: { token },
          transports: ['websocket'],
          extraHeaders: { Origin: 'http://localhost:5173' },
          reconnection: false,
        });
        socket.on('connect', () => resolve(socket));
        socket.on('connect_error', reject);
      });

    const socketA = await connectSocket(ownerAToken);
    const socketB = await connectSocket(ownerBToken);

    const ownerAEvents = [];
    const ownerBEvents = [];
    socketA.on('deployment:updated', (evt) => ownerAEvents.push(evt));
    socketB.on('deployment:updated', (evt) => ownerBEvents.push(evt));

    try {
      // 1. Initial in_progress event creates record (ignores client-supplied owner!)
      const createRes = await sendSignedWebhook(
        {
          event: 'deployment.created',
          projectId: PROJECT_A_ID,
          owner: OWNER_B_ID,
          deploymentId: 'dep_live_100',
          environment: 'production',
          status: 'building',
          commitSha: '1234abcd5678',
        },
        { deliveryId: 'deliv-1' }
      );

      expect(createRes.status).toBe(201);
      expect(createRes.body.data.duplicate).toBe(false);
      expect(createRes.body.data.deployment.status).toBe('in_progress');
      expect(store.docs).toHaveLength(1);
      expect(store.docs[0].owner).toBe(OWNER_A_ID);

      // 2. Exact duplicate retry is idempotent (no new DB row, no new socket emit)
      const dupRes = await sendSignedWebhook(
        {
          event: 'deployment.created',
          projectId: PROJECT_A_ID,
          deploymentId: 'dep_live_100',
          environment: 'production',
          status: 'in_progress',
          commitSha: '1234abcd5678',
        },
        { deliveryId: 'deliv-1' }
      );

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.data.duplicate).toBe(true);
      expect(store.docs).toHaveLength(1);

      // 3. Status progression update to succeeded updates the single document + emits live event
      const updateRes = await sendSignedWebhook(
        {
          event: 'deployment.succeeded',
          projectId: PROJECT_A_ID,
          deploymentId: 'dep_live_100',
          environment: 'production',
          status: 'ready',
          deploymentUrl: 'https://prod-100.example.com',
          commitSha: '1234abcd5678',
        },
        { deliveryId: 'deliv-2' }
      );

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.duplicate).toBe(false);
      expect(updateRes.body.data.deployment.status).toBe('succeeded');
      expect(updateRes.body.data.deployment.deploymentUrl).toBe('https://prod-100.example.com');
      expect(store.docs).toHaveLength(1);

      // 4. Stale out-of-order regression after terminal status is ignored idempotently
      const regressionRes = await sendSignedWebhook(
        {
          projectId: PROJECT_A_ID,
          deploymentId: 'dep_live_100',
          status: 'in_progress',
        },
        { deliveryId: 'deliv-3' }
      );
      expect(regressionRes.status).toBe(200);
      expect(regressionRes.body.data.duplicate).toBe(true);
      expect(store.docs[0].status).toBe('succeeded');

      await new Promise((r) => setTimeout(r, 150));

      // Owner A received exactly 2 real updates (created + updated), NOT duplicates; Owner B received 0.
      expect(ownerAEvents).toHaveLength(2);
      expect(ownerAEvents.map((e) => e.status)).toEqual(['in_progress', 'succeeded']);
      expect(ownerAEvents[1].deploymentUrl).toBe('https://prod-100.example.com');
      expect(JSON.stringify(ownerAEvents)).not.toContain(TEST_WEBHOOK_SECRET);
      expect(ownerBEvents).toHaveLength(0);
    } finally {
      socketA.disconnect();
      socketB.disconnect();
    }
  });
});
