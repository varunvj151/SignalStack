// src/__tests__/projectCheck.api.test.js
// Offline integration tests for POST /api/projects/:id/check.
//
// Strategy:
//   - Exercises the full Express stack: authMiddleware -> projectController ->
//     monitoringService -> ssrfGuard.
//   - Mocks Project & MonitorCheck models plus DNS/HTTP transports so zero
//     live MongoDB or internet calls occur.

const EventEmitter = require('events');
const dns = require('dns');
const http = require('http');
const https = require('https');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');

jest.mock('../models/Project');
jest.mock('../models/MonitorCheck');
jest.mock('../models/Incident');
const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const Incident = require('../models/Incident');

const TEST_JWT_SECRET = 'test-only-check-jwt-secret-at-least-32-chars-12345';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_ID = '607f1f77bcf86cd799439099';
const CHECK_ID = '707f1f77bcf86cd799439088';

describe('POST /api/projects/:id/check', () => {
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    Incident.findOne.mockResolvedValue(null);
    Incident.findOneAndUpdate.mockResolvedValue(null);
    Incident.create.mockResolvedValue({ _id: 'inc-default' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (originalJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalJwtSecret;
    }
  });

  const signTokenFor = (userId = USER_A_ID) =>
    jwt.sign({ sub: userId }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });

  const mockProjectDoc = (overrides = {}) => ({
    _id: PROJECT_ID,
    name: 'Musify',
    description: 'My music application',
    url: 'https://musifyq.netlify.app',
    owner: USER_A_ID,
    ...overrides,
  });

  const stubHttpsResponse = (statusCode) => {
    return jest.spyOn(https, 'request').mockImplementationOnce((_opts, onResponse) => {
      const req = new EventEmitter();
      req.setTimeout = jest.fn();
      req.destroy = jest.fn();
      req.end = jest.fn(() => {
        onResponse({ statusCode, resume: jest.fn(), destroy: jest.fn() });
      });
      return req;
    });
  };

  // ── Auth, ID, and ownership enforcement ────────────────────────────────────

  it('should return HTTP 401 when JWT authentication is missing', async () => {
    const response = await request(app).post(`/api/projects/${PROJECT_ID}/check`);

    expect(response.status).toBe(401);
    expect(Project.findOne).not.toHaveBeenCalled();
    expect(MonitorCheck.create).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when project ID is not a valid ObjectId', async () => {
    const token = signTokenFor(USER_A_ID);

    const response = await request(app)
      .post('/api/projects/not-a-valid-id/check')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(Project.findOne).not.toHaveBeenCalled();
    expect(MonitorCheck.create).not.toHaveBeenCalled();
  });

  it('should return HTTP 404 when project is not found or belongs to another user', async () => {
    const tokenUserB = signTokenFor(USER_B_ID);
    Project.findOne.mockResolvedValueOnce(null);

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${tokenUserB}`);

    expect(Project.findOne).toHaveBeenCalledWith({
      _id: PROJECT_ID,
      owner: USER_B_ID,
    });
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Project not found.');
    expect(MonitorCheck.create).not.toHaveBeenCalled();
  });

  // ── Successful & down health check persistence ─────────────────────────────

  it('should run health check, persist MonitorCheck in MongoDB, and return 200 for HTTP 200', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    const httpsSpy = stubHttpsResponse(200);

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(httpsSpy).toHaveBeenCalledTimes(1);

    // Verify MonitorCheck.create received all expected fields
    expect(MonitorCheck.create).toHaveBeenCalledTimes(1);
    const persisted = MonitorCheck.create.mock.calls[0][0];
    expect(persisted.project).toBe(PROJECT_ID);
    expect(persisted.checkedAt).toBeInstanceOf(Date);
    expect(persisted.status).toBe('up');
    expect(persisted.statusCode).toBe(200);
    expect(typeof persisted.responseTimeMs).toBe('number');
    expect(persisted.isReachable).toBe(true);
    expect(persisted.errorType).toBeNull();

    expect(response.body.data.check).toMatchObject({
      _id: CHECK_ID,
      project: PROJECT_ID,
      status: 'up',
      statusCode: 200,
      isReachable: true,
      errorType: null,
    });
  });

  it('should persist down with isReachable=true when remote server returns HTTP 500', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    stubHttpsResponse(500);

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.data.check).toMatchObject({
      status: 'down',
      statusCode: 500,
      isReachable: true,
      errorType: 'http_error',
    });
  });

  it('should persist down with isReachable=false and safe errorType on connection failure', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    jest.spyOn(https, 'request').mockImplementationOnce(() => {
      const req = new EventEmitter();
      req.setTimeout = jest.fn();
      req.destroy = jest.fn();
      req.end = jest.fn(() => {
        req.emit('error', Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:443'), {
          code: 'ECONNREFUSED',
        }));
      });
      return req;
    });

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.data.check).toMatchObject({
      status: 'down',
      statusCode: null,
      responseTimeMs: null,
      isReachable: false,
      errorType: 'connection_error',
    });
    expect(JSON.stringify(response.body)).not.toContain('93.184.216.34');
    expect(JSON.stringify(response.body)).not.toContain('ECONNREFUSED');
  });

  // ── SSRF rejection through API ─────────────────────────────────────────────

  it('should reject SSRF target URLs with HTTP 400 without connecting or saving', async () => {
    const token = signTokenFor(USER_A_ID);
    const httpSpy = jest.spyOn(http, 'request');
    const httpsSpy = jest.spyOn(https, 'request');

    // Case 1: Literal metadata IP stored in project
    Project.findOne.mockResolvedValueOnce(
      mockProjectDoc({ url: 'http://169.254.169.254/latest/meta-data/' })
    );

    const metadataRes = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(metadataRes.status).toBe(400);
    expect(metadataRes.body.success).toBe(false);

    // Case 2: Domain whose DNS resolves to private IP
    Project.findOne.mockResolvedValueOnce(
      mockProjectDoc({ url: 'https://internal.example.com' })
    );
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '10.0.0.8', family: 4 },
    ]);

    const dnsPrivateRes = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(dnsPrivateRes.status).toBe(400);
    expect(dnsPrivateRes.body.success).toBe(false);
    // Supertest itself uses http.request with POST to 127.0.0.1; confirm zero
    // outbound monitoring GET requests were made.
    const outboundHttpGets = httpSpy.mock.calls.filter(
      ([opts]) => opts && opts.method === 'GET'
    );
    expect(outboundHttpGets).toHaveLength(0);
    expect(httpsSpy).not.toHaveBeenCalled();
    expect(MonitorCheck.create).not.toHaveBeenCalled();
  });

  // ── Safe database error handling ───────────────────────────────────────────

  it('should return generic HTTP 500 if MonitorCheck persistence fails', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    stubHttpsResponse(200);
    MonitorCheck.create.mockRejectedValueOnce(new Error('WriteConcernError: internal node'));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(response.body)).not.toContain('WriteConcernError');
    expect(errorSpy).toHaveBeenCalled();
  });

  // ── Manual check incident lifecycle integration ────────────────────────────

  it('should create an open incident when a manual health check returns down', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    stubHttpsResponse(503);

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(Incident.findOneAndUpdate).toHaveBeenCalledWith(
      { project: PROJECT_ID, status: 'open' },
      expect.objectContaining({
        $inc: { failureCount: 1 },
        $set: expect.objectContaining({ lastErrorType: 'http_error' }),
      }),
      { returnDocument: 'after' }
    );
    expect(Incident.create).toHaveBeenCalledWith(
      expect.objectContaining({
        project: PROJECT_ID,
        status: 'open',
        failureCount: 1,
        resolvedAt: null,
        durationMs: null,
        lastErrorType: 'http_error',
      })
    );
  });

  it('should resolve an existing open incident when a manual health check succeeds', async () => {
    const token = signTokenFor(USER_A_ID);
    const openStartedAt = new Date(Date.now() - 120000);

    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    stubHttpsResponse(200);

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));
    Incident.findOne.mockResolvedValueOnce({
      _id: 'inc-open-1',
      project: PROJECT_ID,
      status: 'open',
      startedAt: openStartedAt,
      failureCount: 2,
    });
    Incident.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'inc-open-1',
      status: 'resolved',
    });

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(Incident.findOne).toHaveBeenCalledWith({
      project: PROJECT_ID,
      status: 'open',
    });
    expect(Incident.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'inc-open-1', status: 'open' },
      {
        $set: expect.objectContaining({
          status: 'resolved',
          resolvedAt: expect.any(Date),
          lastCheckedAt: expect.any(Date),
          durationMs: expect.any(Number),
        }),
      },
      { returnDocument: 'after' }
    );
  });

  it('should still return HTTP 200 and save MonitorCheck if incident tracking throws', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const token = signTokenFor(USER_A_ID);

    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    jest.spyOn(dns.promises, 'lookup').mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    stubHttpsResponse(500);

    MonitorCheck.create.mockImplementationOnce(async (doc) => ({
      _id: CHECK_ID,
      ...doc,
    }));
    Incident.findOneAndUpdate.mockRejectedValueOnce(new Error('Incident DB timeout'));

    const response = await request(app)
      .post(`/api/projects/${PROJECT_ID}/check`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.check.status).toBe('down');
    expect(errorSpy).toHaveBeenCalled();
  });
});
