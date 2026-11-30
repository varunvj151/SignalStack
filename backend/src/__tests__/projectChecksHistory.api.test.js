// src/__tests__/projectChecksHistory.api.test.js
// Offline integration tests for GET /api/projects/:id/checks.

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');

jest.mock('../models/Project');
jest.mock('../models/MonitorCheck');
const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');

const TEST_JWT_SECRET = 'test-only-history-jwt-secret-at-least-32-chars-12345';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_ID = '607f1f77bcf86cd799439099';
const OTHER_PROJECT_ID = '607f1f77bcf86cd799439055';

describe('GET /api/projects/:id/checks', () => {
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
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

  const signTokenFor = (userId = USER_A_ID, secret = TEST_JWT_SECRET) =>
    jwt.sign({ sub: userId }, secret, {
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

  const setupMonitorCheckStore = (records) => {
    let lastQueryChain = null;

    MonitorCheck.find.mockImplementation((filter) => {
      let filtered = records.filter((record) => record.project === filter.project);

      const chain = {
        sort: jest.fn((sortSpec) => {
          if (sortSpec && sortSpec.checkedAt === -1) {
            filtered = [...filtered].sort(
              (a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime()
            );
          }
          return chain;
        }),
        skip: jest.fn((offset) => {
          filtered = filtered.slice(offset);
          return chain;
        }),
        limit: jest.fn(async (max) => filtered.slice(0, max)),
      };

      lastQueryChain = chain;
      return chain;
    });

    MonitorCheck.countDocuments.mockImplementation(async (filter) => {
      return records.filter((record) => record.project === filter.project).length;
    });

    return () => lastQueryChain;
  };

  // ── Authentication & authorization ─────────────────────────────────────────

  it('should return HTTP 401 when JWT is missing or invalid', async () => {
    const missingRes = await request(app).get(`/api/projects/${PROJECT_ID}/checks`);
    const invalidRes = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', 'Bearer invalid.jwt.token');

    expect(missingRes.status).toBe(401);
    expect(invalidRes.status).toBe(401);
    expect(Project.findOne).not.toHaveBeenCalled();
    expect(MonitorCheck.find).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when project ID is invalid', async () => {
    const token = signTokenFor(USER_A_ID);

    for (const badId of ['not-an-id', 'invalid-id12']) {
      const response = await request(app)
        .get(`/api/projects/${badId}/checks`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
    }

    expect(Project.findOne).not.toHaveBeenCalled();
    expect(MonitorCheck.find).not.toHaveBeenCalled();
  });

  it('should return HTTP 404 when project is not found', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(null);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      success: false,
      message: 'Project not found.',
    });
    expect(MonitorCheck.find).not.toHaveBeenCalled();
  });

  it('should return HTTP 404 when a user requests another user’s project history', async () => {
    const tokenUserB = signTokenFor(USER_B_ID);
    Project.findOne.mockResolvedValueOnce(null);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', `Bearer ${tokenUserB}`);

    expect(Project.findOne).toHaveBeenCalledWith({
      _id: PROJECT_ID,
      owner: USER_B_ID,
    });
    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Project not found.');
    expect(MonitorCheck.find).not.toHaveBeenCalled();
  });

  // ── Empty history, ordering, isolation & latestCheck ───────────────────────

  it('should return empty checks, latestCheck: null, and zeroed pagination for empty history', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    setupMonitorCheckStore([]);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: {
        checks: [],
        latestCheck: null,
        pagination: {
          page: 1,
          limit: 20,
          totalRecords: 0,
          totalPages: 0,
        },
      },
    });
  });

  it('should sort checks newest-first, isolate by project, and include latestCheck without duplicate queries', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());

    const records = [
      {
        _id: 'check-old',
        project: PROJECT_ID,
        checkedAt: new Date('2026-11-29T08:00:00.000Z'),
        status: 'down',
        statusCode: 500,
        responseTimeMs: 95,
        isReachable: true,
        errorType: 'http_error',
      },
      {
        _id: 'check-other-project',
        project: OTHER_PROJECT_ID,
        checkedAt: new Date('2026-11-29T12:00:00.000Z'),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 10,
        isReachable: true,
        errorType: null,
      },
      {
        _id: 'check-newest',
        project: PROJECT_ID,
        checkedAt: new Date('2026-11-29T11:30:00.000Z'),
        status: 'up',
        statusCode: 200,
        responseTimeMs: 32,
        isReachable: true,
        errorType: null,
      },
      {
        _id: 'check-middle',
        project: PROJECT_ID,
        checkedAt: new Date('2026-11-29T10:00:00.000Z'),
        status: 'down',
        statusCode: null,
        responseTimeMs: null,
        isReachable: false,
        errorType: 'timeout',
      },
    ];

    const getChain = setupMonitorCheckStore(records);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);

    // Filter strictly scoped to this project; no records leaked from OTHER_PROJECT_ID
    expect(MonitorCheck.find).toHaveBeenCalledTimes(1);
    expect(MonitorCheck.find).toHaveBeenCalledWith({ project: PROJECT_ID });
    expect(MonitorCheck.countDocuments).toHaveBeenCalledTimes(1);
    expect(MonitorCheck.countDocuments).toHaveBeenCalledWith({ project: PROJECT_ID });
    expect(MonitorCheck.findOne).not.toHaveBeenCalled();

    const chain = getChain();
    expect(chain.sort).toHaveBeenCalledWith({ checkedAt: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(0);
    expect(chain.limit).toHaveBeenCalledWith(20);

    const returnedIds = response.body.data.checks.map((c) => c._id);
    expect(returnedIds).toEqual(['check-newest', 'check-middle', 'check-old']);
    expect(returnedIds).not.toContain('check-other-project');

    expect(response.body.data.latestCheck._id).toBe('check-newest');
    expect(response.body.data.pagination).toEqual({
      page: 1,
      limit: 20,
      totalRecords: 3,
      totalPages: 1,
    });
  });

  // ── Pagination & validation ────────────────────────────────────────────────

  it('should paginate records accurately and omit latestCheck on page > 1', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());

    const records = Array.from({ length: 12 }, (_, idx) => ({
      _id: `check-${String(idx + 1).padStart(2, '0')}`,
      project: PROJECT_ID,
      checkedAt: new Date(Date.UTC(2026, 10, 29, idx, 0, 0)),
      status: 'up',
      statusCode: 200,
      responseTimeMs: 20 + idx,
      isReachable: true,
      errorType: null,
    }));

    const getChain = setupMonitorCheckStore(records);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks?page=2&limit=5`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    const chain = getChain();
    expect(chain.skip).toHaveBeenCalledWith(5);
    expect(chain.limit).toHaveBeenCalledWith(5);

    expect(response.body.data.checks.map((c) => c._id)).toEqual([
      'check-07',
      'check-06',
      'check-05',
      'check-04',
      'check-03',
    ]);
    expect(response.body.data.latestCheck).toBeUndefined();
    expect(response.body.data.pagination).toEqual({
      page: 2,
      limit: 5,
      totalRecords: 12,
      totalPages: 3,
    });
  });

  it('should accept the maximum allowed limit of 100', async () => {
    const token = signTokenFor(USER_A_ID);
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    const getChain = setupMonitorCheckStore([]);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks?page=1&limit=100`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(getChain().limit).toHaveBeenCalledWith(100);
    expect(response.body.data.pagination.limit).toBe(100);
  });

  it.each([
    'page=0',
    'page=-1',
    'page=1.5',
    'page=abc',
    'page=',
    'page=1&page=2',
    'limit=0',
    'limit=-5',
    'limit=2.5',
    'limit=abc',
    'limit=',
    'limit=101',
    'limit=1&limit=2',
  ])('should reject invalid pagination query "%s" with HTTP 400', async (queryString) => {
    const token = signTokenFor(USER_A_ID);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks?${queryString}`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(Project.findOne).not.toHaveBeenCalled();
    expect(MonitorCheck.find).not.toHaveBeenCalled();
  });

  // ── Database error handling ────────────────────────────────────────────────

  it('should return generic HTTP 500 on unexpected database errors without leaking details', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const token = signTokenFor(USER_A_ID);

    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    MonitorCheck.find.mockReturnValueOnce({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockRejectedValueOnce(new Error('MongoCursorError: internal replica failure')),
    });
    MonitorCheck.countDocuments.mockResolvedValueOnce(0);

    const response = await request(app)
      .get(`/api/projects/${PROJECT_ID}/checks`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(response.body)).not.toContain('MongoCursorError');
    expect(response.body.stack).toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });
});
