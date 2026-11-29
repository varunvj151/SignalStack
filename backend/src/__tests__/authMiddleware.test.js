// src/__tests__/authMiddleware.test.js
// Tests for JWT authentication middleware using a small test-only protected route.
//
// Strategy:
//   - Create an isolated Express test app inside this test file so we do not
//     pollute production app.js/routes with temporary test routes.
//   - Verify real HTTP requests through Supertest completely offline (no MongoDB).

const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const authMiddleware = require('../middleware/authMiddleware');
const app = require('../app');

jest.mock('../models/User');
const User = require('../models/User');

const TEST_JWT_SECRET = 'test-only-middleware-secret-at-least-32-chars-12345';
const OTHER_JWT_SECRET = 'different-secret-key-also-at-least-32-chars-67890';

describe('authMiddleware', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalJwtExpiresIn = process.env.JWT_EXPIRES_IN;
  let protectedHandlerSpy;
  let testApp;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.JWT_EXPIRES_IN = '1h';

    protectedHandlerSpy = jest.fn((req, res) => {
      return res.status(200).json({
        success: true,
        user: req.user,
      });
    });

    // Small test-only protected routes to verify middleware behavior
    testApp = express();
    testApp.use(express.json());
    testApp.get('/api/test-protected', authMiddleware, protectedHandlerSpy);
    testApp.post('/api/test-protected', authMiddleware, protectedHandlerSpy);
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

    if (originalJwtExpiresIn === undefined) {
      delete process.env.JWT_EXPIRES_IN;
    } else {
      process.env.JWT_EXPIRES_IN = originalJwtExpiresIn;
    }
  });

  const createToken = (payload = { sub: '507f1f77bcf86cd799439011' }, options = {}, secret = TEST_JWT_SECRET) =>
    jwt.sign(payload, secret, {
      algorithm: 'HS256',
      expiresIn: '1h',
      ...options,
    });

  // ── Missing / malformed Authorization header ───────────────────────────────

  it('should return HTTP 401 when Authorization header is missing', async () => {
    const response = await request(testApp).get('/api/test-protected');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Authentication required.',
    });
    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 for incorrect Bearer format (Basic, lowercase, raw token, extra parts)', async () => {
    const validToken = createToken();

    const badHeaders = [
      `Basic ${validToken}`,
      `bearer ${validToken}`,
      validToken,
      `Bearer ${validToken} extra`,
    ];

    for (const headerValue of badHeaders) {
      const response = await request(testApp)
        .get('/api/test-protected')
        .set('Authorization', headerValue);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        success: false,
        message: 'Authentication required.',
      });
    }

    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 when Bearer token is empty or whitespace', async () => {
    for (const headerValue of ['Bearer', 'Bearer ', 'Bearer   ']) {
      const response = await request(testApp)
        .get('/api/test-protected')
        .set('Authorization', headerValue);

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    }

    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  // ── Invalid, tampered, expired, wrong secret, unsupported algorithm ────────

  it('should return HTTP 401 for a malformed token without exposing internal JWT errors', async () => {
    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', 'Bearer not.a.valid.jwt');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Invalid or expired authentication token.',
    });
    expect(JSON.stringify(response.body)).not.toMatch(/jwt malformed|invalid token/i);
    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should reject a token whose payload was tampered with (do not trust decoded data before verify)', async () => {
    const validToken = createToken({ sub: 'legit-user-id' });
    const [headerB64, , signatureB64] = validToken.split('.');
    const tamperedPayloadB64 = Buffer.from(
      JSON.stringify({ sub: 'attacker-user-id', iat: Math.floor(Date.now() / 1000) })
    ).toString('base64url');
    const tamperedToken = `${headerB64}.${tamperedPayloadB64}.${signatureB64}`;

    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${tamperedToken}`);

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid or expired authentication token.');
    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 for an expired token without exposing "jwt expired"', async () => {
    const expiredToken = createToken({ sub: '507f1f77bcf86cd799439011' }, { expiresIn: -10 });

    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${expiredToken}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Invalid or expired authentication token.',
    });
    expect(JSON.stringify(response.body)).not.toContain('jwt expired');
    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 for a token signed with a different secret', async () => {
    const wrongSecretToken = createToken(
      { sub: '507f1f77bcf86cd799439011' },
      {},
      OTHER_JWT_SECRET
    );

    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${wrongSecretToken}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Invalid or expired authentication token.',
    });
    expect(JSON.stringify(response.body)).not.toMatch(/invalid signature/i);
    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 for unsupported algorithms (HS512 and alg: none)', async () => {
    const hs512Token = createToken({ sub: '507f1f77bcf86cd799439011' }, { algorithm: 'HS512' });
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const algNonePayload = Buffer.from(JSON.stringify({ sub: '507f1f77bcf86cd799439011' })).toString('base64url');
    const algNoneToken = `${algNoneHeader}.${algNonePayload}.`;

    for (const token of [hs512Token, algNoneToken]) {
      const response = await request(testApp)
        .get('/api/test-protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body).toEqual({
        success: false,
        message: 'Invalid or expired authentication token.',
      });
      expect(JSON.stringify(response.body)).not.toMatch(/invalid algorithm|signature is required/i);
    }

    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 when verified token is missing a valid sub claim', async () => {
    const missingSubToken = createToken({ userId: '507f1f77bcf86cd799439011' });
    const emptySubToken = createToken({ sub: '   ' });

    for (const token of [missingSubToken, emptySubToken]) {
      const response = await request(testApp)
        .get('/api/test-protected')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    }

    expect(protectedHandlerSpy).not.toHaveBeenCalled();
  });

  // ── Valid token & identity extraction ──────────────────────────────────────

  it('should attach verified req.user.id from sub claim and call next() for a valid token', async () => {
    const validToken = createToken({ sub: '507f1f77bcf86cd799439011' });

    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${validToken}`);

    expect(response.status).toBe(200);
    expect(protectedHandlerSpy).toHaveBeenCalledTimes(1);
    expect(response.body).toEqual({
      success: true,
      user: { id: '507f1f77bcf86cd799439011' },
    });
  });

  it('should ignore user identity supplied in req.body or req.query', async () => {
    const validToken = createToken({ sub: 'verified-user-123' });

    const response = await request(testApp)
      .post('/api/test-protected?userId=attacker-query&id=attacker-query')
      .set('Authorization', `Bearer ${validToken}`)
      .send({
        userId: 'attacker-body',
        sub: 'attacker-body',
        user: { id: 'attacker-body' },
      });

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({ id: 'verified-user-123' });
  });

  it('should accept a token generated by POST /api/auth/login', async () => {
    const passwordHash = await bcrypt.hash('securepassword123', 4);
    const selectMock = jest.fn().mockResolvedValueOnce({
      _id: '507f1f77bcf86cd799439099',
      name: 'Alice Johnson',
      email: 'alice@example.com',
      passwordHash,
      createdAt: new Date('2026-11-29T00:00:00.000Z'),
      updatedAt: new Date('2026-11-29T00:00:00.000Z'),
    });
    User.findOne.mockReturnValueOnce({ select: selectMock });

    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 'securepassword123' });

    expect(loginResponse.status).toBe(200);
    const { token } = loginResponse.body.data;

    const protectedResponse = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${token}`);

    expect(protectedResponse.status).toBe(200);
    expect(protectedResponse.body.user).toEqual({ id: '507f1f77bcf86cd799439099' });
  });

  // ── Configuration & logging safety ─────────────────────────────────────────

  it('should fail safely with HTTP 500 when JWT_SECRET is missing without exposing config details', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const validToken = createToken({ sub: '507f1f77bcf86cd799439011' });

    delete process.env.JWT_SECRET;

    const response = await request(testApp)
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${validToken}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(response.body)).not.toContain('JWT_SECRET');
    expect(protectedHandlerSpy).not.toHaveBeenCalled();

    const allLogs = [
      ...logSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
    ].join(' ');
    expect(allLogs).not.toContain(validToken);
    expect(allLogs).not.toContain(TEST_JWT_SECRET);
  });
});
