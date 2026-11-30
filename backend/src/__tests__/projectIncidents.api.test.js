// src/__tests__/projectIncidents.api.test.js
// Offline integration tests for GET /api/projects/:id/incidents.

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');

jest.mock('../models/Project');
jest.mock('../models/Incident');
const Project = require('../models/Project');
const Incident = require('../models/Incident');

const TEST_JWT_SECRET = 'test-only-incidents-jwt-secret-at-least-32-chars-12345';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_ID = '607f1f77bcf86cd799439099';
const OTHER_PROJECT_ID = '607f1f77bcf86cd799439055';

describe('GET /api/projects/:id/incidents', () => {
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

  const setupIncidentStore = (records) => {
    let lastQueryChain = null;

    Incident.find.mockImplementation((filter) => {
      let filtered = records.filter((record) => record.project === filter.project);

      const chain = {
        sort: jest.fn((sortSpec) => {
          if (sortSpec && sortSpec.startedAt === -1) {
            filtered = [...filtered].sort(
              (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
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

    Incident.countDocuments.mockImplementation(async (filter) => {
      return records.filter((record) => record.project === filter.project).length;
    });

    return () => lastQueryChain;
  };

  // ── Authentication & ownership ─────────────────────────────────────────────

  it('should return HTTP 401 when JWT is missing or invalid', async () => {
    const missingRes = await request(app).get(`/api/projects/${PROJECT_ID}/incidents`);
    const invalidRes = await request(app)
      .get(`/api/projects/${PROJECT_ID}/incidents`)
      .set('Authorization', 'Bearer invalid.jwt.token');

    expect(missingRes.status).toBe(401);
    expect(invalidRes.status).toBe(401);
    expect(Project.findOne).not.toHaveBeenCalled();
    expect(Incident.find).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 for an invalid project ObjectId', async () => {
    const res = await request(app)
      .get('/api/projects/not-a-valid-objectid/incidents')
      .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      message: 'Invalid project ID.',
    });
    expect(Project.findOne).not.toHaveBeenCalled();
  });

  it('should return HTTP 404 when project does not exist or is owned by another user', async () => {
    Project.findOne.mockResolvedValueOnce(null);

    const res = await request(app)
      .get(`/api/projects/${OTHER_PROJECT_ID}/incidents`)
      .set('Authorization', `Bearer ${signTokenFor(USER_B_ID)}`);

    expect(Project.findOne).toHaveBeenCalledWith({
      _id: OTHER_PROJECT_ID,
      owner: USER_B_ID,
    });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      message: 'Project not found.',
    });
    expect(Incident.find).not.toHaveBeenCalled();
  });

  // ── Incident listing, sorting & pagination ─────────────────────────────────

  it('should return open and resolved incidents sorted newest first with pagination metadata', async () => {
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());

    const storedIncidents = [
      {
        _id: 'inc-old',
        project: PROJECT_ID,
        status: 'resolved',
        startedAt: '2026-11-28T08:00:00.000Z',
        resolvedAt: '2026-11-28T08:10:00.000Z',
        lastCheckedAt: '2026-11-28T08:10:00.000Z',
        failureCount: 2,
        durationMs: 600000,
        lastErrorType: 'timeout',
      },
      {
        _id: 'inc-open',
        project: PROJECT_ID,
        status: 'open',
        startedAt: '2026-11-30T10:00:00.000Z',
        resolvedAt: null,
        lastCheckedAt: '2026-11-30T10:05:00.000Z',
        failureCount: 2,
        durationMs: null,
        lastErrorType: 'http_error',
      },
      {
        _id: 'inc-other-proj',
        project: OTHER_PROJECT_ID,
        status: 'open',
        startedAt: '2026-11-30T12:00:00.000Z',
        resolvedAt: null,
        lastCheckedAt: '2026-11-30T12:00:00.000Z',
        failureCount: 1,
        durationMs: null,
        lastErrorType: 'dns_error',
      },
    ];

    const getChain = setupIncidentStore(storedIncidents);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/incidents`)
      .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.pagination).toEqual({
      page: 1,
      limit: 20,
      totalRecords: 2,
      totalPages: 1,
    });
    expect(res.body.data.incidents).toHaveLength(2);
    expect(res.body.data.incidents[0]).toEqual({
      id: 'inc-open',
      project: PROJECT_ID,
      status: 'open',
      startedAt: '2026-11-30T10:00:00.000Z',
      resolvedAt: null,
      lastCheckedAt: '2026-11-30T10:05:00.000Z',
      failureCount: 2,
      durationMs: null,
      lastErrorType: 'http_error',
    });
    expect(res.body.data.incidents[1].id).toBe('inc-old');
    expect(res.body.data.incidents[1].status).toBe('resolved');
    expect(res.body.data.incidents[1].durationMs).toBe(600000);

    const chain = getChain();
    expect(chain.sort).toHaveBeenCalledWith({ startedAt: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(0);
    expect(chain.limit).toHaveBeenCalledWith(20);
  });

  it('should paginate incident records using page and limit query parameters', async () => {
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());

    const storedIncidents = Array.from({ length: 5 }, (_, idx) => ({
      _id: `inc-${idx + 1}`,
      project: PROJECT_ID,
      status: 'resolved',
      startedAt: new Date(Date.UTC(2026, 10, 20 + idx, 10, 0, 0)).toISOString(),
      resolvedAt: new Date(Date.UTC(2026, 10, 20 + idx, 10, 5, 0)).toISOString(),
      lastCheckedAt: new Date(Date.UTC(2026, 10, 20 + idx, 10, 5, 0)).toISOString(),
      failureCount: 1,
      durationMs: 300000,
      lastErrorType: 'http_error',
    }));

    const getChain = setupIncidentStore(storedIncidents);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/incidents?page=2&limit=2`)
      .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body.data.pagination).toEqual({
      page: 2,
      limit: 2,
      totalRecords: 5,
      totalPages: 3,
    });
    expect(res.body.data.incidents.map((item) => item.id)).toEqual(['inc-3', 'inc-2']);

    const chain = getChain();
    expect(chain.skip).toHaveBeenCalledWith(2);
    expect(chain.limit).toHaveBeenCalledWith(2);
  });

  it('should reject invalid pagination query parameters with HTTP 400', async () => {
    const cases = [
      'page=0',
      'page=-2',
      'page=abc',
      'limit=0',
      'limit=101',
      'limit=1.5',
    ];

    for (const qs of cases) {
      const res = await request(app)
        .get(`/api/projects/${PROJECT_ID}/incidents?${qs}`)
        .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }

    expect(Project.findOne).not.toHaveBeenCalled();
  });

  it('should return empty list and zero totals when project has no incidents', async () => {
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());
    setupIncidentStore([]);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/incidents`)
      .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        incidents: [],
        pagination: {
          page: 1,
          limit: 20,
          totalRecords: 0,
          totalPages: 0,
        },
      },
    });
  });

  it('should return generic HTTP 500 if querying incidents throws a DB error', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    Project.findOne.mockResolvedValueOnce(mockProjectDoc());

    const failingChain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockRejectedValueOnce(new Error('Mongo read timeout on 10.0.0.5')),
    };
    Incident.find.mockReturnValueOnce(failingChain);
    Incident.countDocuments.mockResolvedValueOnce(1);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/incidents`)
      .set('Authorization', `Bearer ${signTokenFor(USER_A_ID)}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.5');
    expect(errorSpy).toHaveBeenCalled();
  });
});
