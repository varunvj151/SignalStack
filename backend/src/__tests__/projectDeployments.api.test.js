const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../app');

jest.mock('../models/Project');
jest.mock('../models/Deployment');
const Project = require('../models/Project');
const Deployment = require('../models/Deployment');

const TEST_JWT_SECRET = 'test-only-deployments-api-secret-at-least-32-chars';
const OWNER_A_ID = '507f1f77bcf86cd799439011';
const OWNER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_ID = '607f1f77bcf86cd799439099';
const DEPLOYMENT_OBJ_ID = '707f1f77bcf86cd799439088';

function signToken(userId) {
  return jwt.sign({ sub: userId }, TEST_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
}

function mockFindChain(results) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(results),
  };
  return chain;
}

describe('GET /api/projects/:id/deployments & /:deploymentId', () => {
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
  });

  afterEach(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it('requires valid JWT authentication (HTTP 401)', async () => {
    const res = await request(app).get(`/api/projects/${PROJECT_ID}/deployments`);
    expect(res.status).toBe(401);
  });

  it('returns HTTP 404 when project does not exist or belongs to another user', async () => {
    const tokenB = signToken(OWNER_B_ID);
    Project.findOne.mockResolvedValueOnce(null);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments`)
      .set('Authorization', `Bearer ${tokenB}`);

    expect(Project.findOne).toHaveBeenCalledWith({ _id: PROJECT_ID, owner: OWNER_B_ID });
    expect(res.status).toBe(404);
  });

  it('returns paginated deployment history with status and environment filters for owner', async () => {
    const tokenA = signToken(OWNER_A_ID);
    Project.findOne.mockResolvedValueOnce({ _id: PROJECT_ID, owner: OWNER_A_ID });

    const chain = mockFindChain([
      {
        _id: DEPLOYMENT_OBJ_ID,
        project: PROJECT_ID,
        owner: OWNER_A_ID,
        provider: 'generic',
        deploymentId: 'dep_50',
        deploymentUrl: 'https://preview.example.com',
        environment: 'preview',
        status: 'failed',
        commitSha: 'abcdef1',
        startedAt: new Date('2026-12-01T10:00:00.000Z'),
        completedAt: new Date('2026-12-01T10:01:00.000Z'),
        failureMessage: 'Build script exited with code 1',
        eventReceivedAt: new Date('2026-12-01T10:01:01.000Z'),
      },
    ]);
    Deployment.find.mockReturnValueOnce(chain);
    Deployment.countDocuments.mockResolvedValueOnce(11);

    const res = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments?page=2&limit=5&status=failed&environment=preview`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(Deployment.find).toHaveBeenCalledWith({
      project: PROJECT_ID,
      owner: OWNER_A_ID,
      status: 'failed',
      environment: 'preview',
    });
    expect(chain.sort).toHaveBeenCalledWith({ eventReceivedAt: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(5);
    expect(chain.limit).toHaveBeenCalledWith(5);
    expect(res.body.data.pagination).toEqual({
      page: 2,
      limit: 5,
      totalRecords: 11,
      totalPages: 3,
    });
    expect(res.body.data.deployments[0]).toMatchObject({
      id: DEPLOYMENT_OBJ_ID,
      deploymentId: 'dep_50',
      status: 'failed',
      environment: 'preview',
      failureMessage: 'Build script exited with code 1',
    });
    expect(res.body.data.deployments[0].owner).toBeUndefined();
  });

  it('rejects invalid status, environment, or pagination query parameters with HTTP 400', async () => {
    const tokenA = signToken(OWNER_A_ID);

    const badStatus = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments?status=bogus`)
      .set('Authorization', `Bearer ${tokenA}`);
    const badEnv = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments?environment=invalid`)
      .set('Authorization', `Bearer ${tokenA}`);
    const badPage = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments?page=0`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(badStatus.status).toBe(400);
    expect(badEnv.status).toBe(400);
    expect(badPage.status).toBe(400);
    expect(Project.findOne).not.toHaveBeenCalled();
  });

  it('retrieves a single deployment by ObjectId or provider deploymentId with strict ownership check', async () => {
    const tokenA = signToken(OWNER_A_ID);
    Project.findOne.mockResolvedValue({ _id: PROJECT_ID, owner: OWNER_A_ID });

    Deployment.findOne.mockResolvedValueOnce({
      _id: DEPLOYMENT_OBJ_ID,
      project: PROJECT_ID,
      owner: OWNER_A_ID,
      provider: 'generic',
      deploymentId: 'dep_single',
      environment: 'production',
      status: 'succeeded',
      eventReceivedAt: new Date('2026-12-01T12:00:00.000Z'),
    });

    const byIdRes = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments/${DEPLOYMENT_OBJ_ID}`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(byIdRes.status).toBe(200);
    expect(Deployment.findOne).toHaveBeenCalledWith({
      _id: DEPLOYMENT_OBJ_ID,
      project: PROJECT_ID,
      owner: OWNER_A_ID,
    });
    expect(byIdRes.body.data.deployment.deploymentId).toBe('dep_single');

    Deployment.findOne.mockResolvedValueOnce(null);
    const missingRes = await request(app)
      .get(`/api/projects/${PROJECT_ID}/deployments/dep_missing`)
      .set('Authorization', `Bearer ${tokenA}`);

    expect(Deployment.findOne).toHaveBeenLastCalledWith({
      deploymentId: 'dep_missing',
      project: PROJECT_ID,
      owner: OWNER_A_ID,
    });
    expect(missingRes.status).toBe(404);
  });
});
