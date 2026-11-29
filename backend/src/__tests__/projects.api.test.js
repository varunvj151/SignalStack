// src/__tests__/projects.api.test.js
// Offline integration tests for protected /api/projects CRUD endpoints.
//
// Strategy:
//   - Uses real Express routing + real authMiddleware JWT verification.
//   - Mocks only the Project Mongoose model so zero database connection is needed.

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');

jest.mock('../models/Project');
const Project = require('../models/Project');

const TEST_JWT_SECRET = 'test-only-projects-jwt-secret-at-least-32-chars-12345';
const USER_A_ID = '507f1f77bcf86cd799439011';
const USER_B_ID = '507f1f77bcf86cd799439022';
const PROJECT_ID = '607f1f77bcf86cd799439099';

describe('/api/projects protected CRUD API', () => {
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

  const signTokenFor = (userId = USER_A_ID, options = {}, secret = TEST_JWT_SECRET) =>
    jwt.sign({ sub: userId }, secret, {
      algorithm: 'HS256',
      expiresIn: '1h',
      ...options,
    });

  const mockProjectDoc = (overrides = {}) => ({
    _id: PROJECT_ID,
    name: 'Musify',
    description: 'My music application',
    url: 'https://musifyq.netlify.app',
    owner: USER_A_ID,
    createdAt: new Date('2026-11-29T10:00:00.000Z'),
    updatedAt: new Date('2026-11-29T10:00:00.000Z'),
    ...overrides,
  });

  // ── Authentication protection on every route ───────────────────────────────

  describe('Authentication enforcement', () => {
    it('should return HTTP 401 on all /api/projects routes when JWT is missing', async () => {
      const responses = await Promise.all([
        request(app).post('/api/projects').send({
          name: 'Musify',
          description: 'My music application',
          url: 'https://musifyq.netlify.app',
        }),
        request(app).get('/api/projects'),
        request(app).get(`/api/projects/${PROJECT_ID}`),
        request(app).put(`/api/projects/${PROJECT_ID}`).send({ name: 'Updated' }),
        request(app).delete(`/api/projects/${PROJECT_ID}`),
      ]);

      responses.forEach((res) => {
        expect(res.status).toBe(401);
        expect(res.body.success).toBe(false);
      });

      expect(Project.create).not.toHaveBeenCalled();
      expect(Project.find).not.toHaveBeenCalled();
      expect(Project.findOne).not.toHaveBeenCalled();
      expect(Project.findOneAndUpdate).not.toHaveBeenCalled();
      expect(Project.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('should return HTTP 401 when JWT is invalid or signed with wrong secret', async () => {
      const badToken = signTokenFor(USER_A_ID, {}, 'wrong-secret-key');

      const invalidRes = await request(app)
        .get('/api/projects')
        .set('Authorization', 'Bearer malformed.token.here');
      const wrongSecretRes = await request(app)
        .get('/api/projects')
        .set('Authorization', `Bearer ${badToken}`);

      expect(invalidRes.status).toBe(401);
      expect(wrongSecretRes.status).toBe(401);
      expect(Project.find).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/projects ─────────────────────────────────────────────────────

  describe('POST /api/projects', () => {
    it('should create a project for the authenticated user and return HTTP 201', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.create.mockResolvedValueOnce(mockProjectDoc());

      const response = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '  Musify  ',
          description: '  My music application  ',
          url: '  https://musifyq.netlify.app  ',
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(Project.create).toHaveBeenCalledWith({
        name: 'Musify',
        description: 'My music application',
        url: 'https://musifyq.netlify.app',
        owner: USER_A_ID,
      });
      expect(response.body.data.project).toMatchObject({
        _id: PROJECT_ID,
        name: 'Musify',
        description: 'My music application',
        url: 'https://musifyq.netlify.app',
        owner: USER_A_ID,
      });
    });

    it('should default description to empty string when omitted', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.create.mockResolvedValueOnce(
        mockProjectDoc({
          name: 'Minimal Project',
          description: '',
          url: 'http://localhost:3000',
        })
      );

      const response = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Minimal Project',
          url: 'http://localhost:3000',
        });

      expect(response.status).toBe(201);
      expect(Project.create).toHaveBeenCalledWith({
        name: 'Minimal Project',
        description: '',
        url: 'http://localhost:3000',
        owner: USER_A_ID,
      });
    });

    it('should ignore client-supplied owner and always set owner from req.user.id', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.create.mockResolvedValueOnce(
        mockProjectDoc({ name: 'Spoof Attempt', description: '', owner: USER_A_ID })
      );

      const response = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Spoof Attempt',
          url: 'https://musifyq.netlify.app',
          owner: USER_B_ID,
        });

      expect(response.status).toBe(201);
      expect(Project.create).toHaveBeenCalledWith({
        name: 'Spoof Attempt',
        description: '',
        url: 'https://musifyq.netlify.app',
        owner: USER_A_ID,
      });
      expect(response.body.data.project.owner).toBe(USER_A_ID);
    });

    it('should return HTTP 400 when name is missing or invalid', async () => {
      const token = signTokenFor(USER_A_ID);
      const invalidBodies = [
        { url: 'https://musifyq.netlify.app' },
        { name: '   ', url: 'https://musifyq.netlify.app' },
        { name: 12345, url: 'https://musifyq.netlify.app' },
        { name: 'A', url: 'https://musifyq.netlify.app' },
        { name: 'a'.repeat(101), url: 'https://musifyq.netlify.app' },
      ];

      for (const body of invalidBodies) {
        const res = await request(app)
          .post('/api/projects')
          .set('Authorization', `Bearer ${token}`)
          .send(body);

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }

      expect(Project.create).not.toHaveBeenCalled();
    });

    it('should return HTTP 400 when url is missing, empty, or invalid', async () => {
      const token = signTokenFor(USER_A_ID);
      const invalidBodies = [
        { name: 'Musify' },
        { name: 'Musify', url: '' },
        { name: 'Musify', url: '   ' },
        { name: 'Musify', url: 12345 },
        { name: 'Musify', url: 'musifyq.netlify.app' },
        { name: 'Musify', url: 'ftp://musifyq.netlify.app' },
        { name: 'Musify', url: 'javascript:alert(1)' },
        { name: 'Musify', url: 'https://invalid url.com' },
      ];

      for (const body of invalidBodies) {
        const res = await request(app)
          .post('/api/projects')
          .set('Authorization', `Bearer ${token}`)
          .send(body);

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }

      expect(Project.create).not.toHaveBeenCalled();
    });

    it('should return HTTP 400 when description is invalid (non-string or >500 chars)', async () => {
      const token = signTokenFor(USER_A_ID);

      const nonStringRes = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Valid Name',
          url: 'https://musifyq.netlify.app',
          description: { text: 'invalid' },
        });

      const tooLongRes = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Valid Name',
          url: 'https://musifyq.netlify.app',
          description: 'x'.repeat(501),
        });

      expect(nonStringRes.status).toBe(400);
      expect(tooLongRes.status).toBe(400);
      expect(Project.create).not.toHaveBeenCalled();
    });
  });

  // ── GET /api/projects ──────────────────────────────────────────────────────

  describe('GET /api/projects', () => {
    it('should return only projects owned by the authenticated user', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.find.mockResolvedValueOnce([
        mockProjectDoc({ name: 'Project One' }),
        mockProjectDoc({ _id: '607f1f77bcf86cd799439100', name: 'Project Two' }),
      ]);

      const response = await request(app)
        .get('/api/projects')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Project.find).toHaveBeenCalledWith({ owner: USER_A_ID });
      expect(response.body.data.projects).toHaveLength(2);
    });
  });

  // ── GET /api/projects/:id ──────────────────────────────────────────────────

  describe('GET /api/projects/:id', () => {
    it('should return the project when owned by the authenticated user', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.findOne.mockResolvedValueOnce(mockProjectDoc());

      const response = await request(app)
        .get(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Project.findOne).toHaveBeenCalledWith({
        _id: PROJECT_ID,
        owner: USER_A_ID,
      });
      expect(response.body.data.project._id).toBe(PROJECT_ID);
    });

    it('should return HTTP 404 when project is missing or owned by another user', async () => {
      const tokenUserB = signTokenFor(USER_B_ID);
      Project.findOne.mockResolvedValueOnce(null);

      const response = await request(app)
        .get(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${tokenUserB}`);

      expect(Project.findOne).toHaveBeenCalledWith({
        _id: PROJECT_ID,
        owner: USER_B_ID,
      });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        success: false,
        message: 'Project not found.',
      });
    });

    it('should return HTTP 400 for an invalid ObjectId without querying MongoDB', async () => {
      const token = signTokenFor(USER_A_ID);

      for (const badId of ['not-an-id', 'invalid-id12']) {
        const response = await request(app)
          .get(`/api/projects/${badId}`)
          .set('Authorization', `Bearer ${token}`);

        expect(response.status).toBe(400);
        expect(response.body.success).toBe(false);
      }

      expect(Project.findOne).not.toHaveBeenCalled();
    });
  });

  // ── PUT /api/projects/:id ──────────────────────────────────────────────────

  describe('PUT /api/projects/:id', () => {
    it('should update only allowed fields (name, description, and url) for the owner', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.findOneAndUpdate.mockResolvedValueOnce(
        mockProjectDoc({
          name: 'Renamed API',
          description: 'Updated desc',
          url: 'https://updated.musify.app',
        })
      );

      const response = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: '  Renamed API  ',
          description: '  Updated desc  ',
          url: '  https://updated.musify.app  ',
          owner: USER_B_ID,
          _id: '000000000000000000000000',
          createdAt: '1999-01-01T00:00:00.000Z',
          updatedAt: '1999-01-01T00:00:00.000Z',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(Project.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: PROJECT_ID, owner: USER_A_ID },
        {
          $set: {
            name: 'Renamed API',
            description: 'Updated desc',
            url: 'https://updated.musify.app',
          },
        },
        { returnDocument: 'after', runValidators: true }
      );
      expect(response.body.data.project.url).toBe('https://updated.musify.app');
      expect(response.body.data.project.owner).toBe(USER_A_ID);
    });

    it('should allow updating only url while ignoring client-supplied owner', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.findOneAndUpdate.mockResolvedValueOnce(
        mockProjectDoc({ url: 'http://localhost:4000/status' })
      );

      const response = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          url: '  http://localhost:4000/status  ',
          owner: USER_B_ID,
        });

      expect(response.status).toBe(200);
      expect(Project.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: PROJECT_ID, owner: USER_A_ID },
        { $set: { url: 'http://localhost:4000/status' } },
        { returnDocument: 'after', runValidators: true }
      );
      expect(response.body.data.project.owner).toBe(USER_A_ID);
    });

    it('should return HTTP 400 when body only contains disallowed or no updatable fields', async () => {
      const token = signTokenFor(USER_A_ID);

      const response = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          owner: USER_B_ID,
          _id: '000000000000000000000000',
          createdAt: '2020-01-01T00:00:00.000Z',
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(Project.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should return HTTP 400 for invalid ObjectId or invalid update values (including bad url)', async () => {
      const token = signTokenFor(USER_A_ID);

      const badIdRes = await request(app)
        .put('/api/projects/not-valid-objectid')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Valid Name' });

      const shortNameRes = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'X' });

      const longDescRes = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ description: 'x'.repeat(501) });

      const emptyUrlRes = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ url: '   ' });

      const badUrlRes = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ url: 'ftp://bad.example.com' });

      expect(badIdRes.status).toBe(400);
      expect(shortNameRes.status).toBe(400);
      expect(longDescRes.status).toBe(400);
      expect(emptyUrlRes.status).toBe(400);
      expect(badUrlRes.status).toBe(400);
      expect(Project.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should return HTTP 404 when project is missing or owned by another user', async () => {
      const tokenUserB = signTokenFor(USER_B_ID);
      Project.findOneAndUpdate.mockResolvedValueOnce(null);

      const response = await request(app)
        .put(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${tokenUserB}`)
        .send({ name: 'Hijacked' });

      expect(Project.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: PROJECT_ID, owner: USER_B_ID },
        { $set: { name: 'Hijacked' } },
        { returnDocument: 'after', runValidators: true }
      );
      expect(response.status).toBe(404);
      expect(response.body.message).toBe('Project not found.');
    });
  });

  // ── DELETE /api/projects/:id ───────────────────────────────────────────────

  describe('DELETE /api/projects/:id', () => {
    it('should delete the project when owned by the authenticated user', async () => {
      const token = signTokenFor(USER_A_ID);
      Project.findOneAndDelete.mockResolvedValueOnce(mockProjectDoc());

      const response = await request(app)
        .delete(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        message: 'Project deleted successfully.',
      });
      expect(Project.findOneAndDelete).toHaveBeenCalledWith({
        _id: PROJECT_ID,
        owner: USER_A_ID,
      });
    });

    it('should return HTTP 404 when project is missing or owned by another user', async () => {
      const tokenUserB = signTokenFor(USER_B_ID);
      Project.findOneAndDelete.mockResolvedValueOnce(null);

      const response = await request(app)
        .delete(`/api/projects/${PROJECT_ID}`)
        .set('Authorization', `Bearer ${tokenUserB}`);

      expect(Project.findOneAndDelete).toHaveBeenCalledWith({
        _id: PROJECT_ID,
        owner: USER_B_ID,
      });
      expect(response.status).toBe(404);
      expect(response.body.message).toBe('Project not found.');
    });

    it('should return HTTP 400 for an invalid ObjectId without querying MongoDB', async () => {
      const token = signTokenFor(USER_A_ID);

      const response = await request(app)
        .delete('/api/projects/invalid-object-id')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(400);
      expect(Project.findOneAndDelete).not.toHaveBeenCalled();
    });
  });

  // ── Safe database error handling ───────────────────────────────────────────

  describe('Safe database error handling', () => {
    it('should return generic HTTP 500 without leaking DB details across all CRUD endpoints', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const token = signTokenFor(USER_A_ID);
      const dbError = new Error('MongoServerSelectionError: secret internal host leaked');

      Project.create.mockRejectedValueOnce(dbError);
      Project.find.mockRejectedValueOnce(dbError);
      Project.findOne.mockRejectedValueOnce(dbError);
      Project.findOneAndUpdate.mockRejectedValueOnce(dbError);
      Project.findOneAndDelete.mockRejectedValueOnce(dbError);

      const responses = await Promise.all([
        request(app)
          .post('/api/projects')
          .set('Authorization', `Bearer ${token}`)
          .send({
            name: 'Musify',
            url: 'https://musifyq.netlify.app',
          }),
        request(app)
          .get('/api/projects')
          .set('Authorization', `Bearer ${token}`),
        request(app)
          .get(`/api/projects/${PROJECT_ID}`)
          .set('Authorization', `Bearer ${token}`),
        request(app)
          .put(`/api/projects/${PROJECT_ID}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ name: 'Updated Name' }),
        request(app)
          .delete(`/api/projects/${PROJECT_ID}`)
          .set('Authorization', `Bearer ${token}`),
      ]);

      responses.forEach((res) => {
        expect(res.status).toBe(500);
        expect(res.body).toEqual({
          success: false,
          message: 'An unexpected error occurred. Please try again later.',
        });
        expect(JSON.stringify(res.body)).not.toContain('MongoServerSelectionError');
        expect(res.body.stack).toBeUndefined();
      });

      expect(errorSpy).toHaveBeenCalledTimes(5);
    });
  });
});
