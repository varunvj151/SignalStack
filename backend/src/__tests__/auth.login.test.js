// src/__tests__/auth.login.test.js
// Tests for POST /api/auth/login.
//
// Strategy: mock only the User database model so tests run completely offline.
//   - bcrypt.compare and jsonwebtoken run for real so cryptographic password
//     verification and JWT signing/claims/expiration are genuinely tested.

const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const app = require('../app');

jest.mock('../models/User');
const User = require('../models/User');

const TEST_JWT_SECRET = 'test-only-jwt-secret-key-at-least-32-chars-long-12345';

describe('POST /api/auth/login', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalJwtExpiresIn = process.env.JWT_EXPIRES_IN;
  let validPasswordHash;

  beforeAll(async () => {
    // Generate a real bcrypt hash once so bcrypt.compare runs real cryptography
    // during tests without waiting on cost factor 12 on every single test.
    validPasswordHash = await bcrypt.hash('securepassword123', 4);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.JWT_EXPIRES_IN = '1h';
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

  const validPayload = () => ({
    email: 'alice@example.com',
    password: 'securepassword123',
  });

  const mockStoredUser = (overrides = {}) => ({
    _id: '507f1f77bcf86cd799439011',
    name: 'Alice Johnson',
    email: 'alice@example.com',
    passwordHash: validPasswordHash,
    createdAt: new Date('2026-11-29T00:00:00.000Z'),
    updatedAt: new Date('2026-11-29T00:00:00.000Z'),
    ...overrides,
  });

  const mockUserLookupResult = (result) => {
    const selectMock = jest.fn().mockResolvedValueOnce(result);
    User.findOne.mockReturnValueOnce({ select: selectMock });
    return selectMock;
  };

  const mockUserLookupError = (error) => {
    const selectMock = jest.fn().mockRejectedValueOnce(error);
    User.findOne.mockReturnValueOnce({ select: selectMock });
    return selectMock;
  };

  // ── Successful login & JWT checks ──────────────────────────────────────────

  it('should return HTTP 200, a valid JWT, and safe user data on successful login', async () => {
    const storedUser = mockStoredUser();
    const selectMock = mockUserLookupResult(storedUser);
    const compareSpy = jest.spyOn(bcrypt, 'compare');

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.message).toBe('Login successful.');

    // Verify User lookup normalized email and explicitly selected passwordHash
    expect(User.findOne).toHaveBeenCalledWith({ email: 'alice@example.com' });
    expect(selectMock).toHaveBeenCalledWith('+passwordHash');

    // Verify bcrypt.compare was called with plaintext password and stored hash
    expect(compareSpy).toHaveBeenCalledTimes(1);
    expect(compareSpy).toHaveBeenCalledWith('securepassword123', validPasswordHash);

    // Verify token & safe user fields
    const { token, user } = response.body.data;
    expect(typeof token).toBe('string');
    expect(user).toEqual({
      _id: '507f1f77bcf86cd799439011',
      name: 'Alice Johnson',
      email: 'alice@example.com',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    });

    // Verify passwordHash and raw password never appear in response
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain(validPasswordHash);
    expect(serialized).not.toContain('securepassword123');
  });

  it('should sign a JWT containing only sub (user ID), iat, and exp with configured expiration', async () => {
    mockUserLookupResult(mockStoredUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    const { token } = response.body.data;
    const decoded = jwt.verify(token, TEST_JWT_SECRET, { algorithms: ['HS256'] });

    expect(decoded.sub).toBe('507f1f77bcf86cd799439011');
    expect(typeof decoded.iat).toBe('number');
    expect(typeof decoded.exp).toBe('number');
    // 1h = 3600 seconds
    expect(decoded.exp - decoded.iat).toBe(3600);
    // Ensure no extra PII/credentials are embedded in JWT payload
    expect(Object.keys(decoded).sort()).toEqual(['exp', 'iat', 'sub']);
  });

  it('should honor JWT_EXPIRES_IN environment configuration', async () => {
    process.env.JWT_EXPIRES_IN = '2h';
    mockUserLookupResult(mockStoredUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    const decoded = jwt.verify(response.body.data.token, TEST_JWT_SECRET);
    expect(decoded.exp - decoded.iat).toBe(7200);
  });

  it('should normalize email (trim and lowercase) before querying user', async () => {
    const selectMock = mockUserLookupResult(mockStoredUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: '   ALICE@EXAMPLE.COM   ',
        password: 'securepassword123',
      });

    expect(response.status).toBe(200);
    expect(User.findOne).toHaveBeenCalledWith({ email: 'alice@example.com' });
    expect(selectMock).toHaveBeenCalledWith('+passwordHash');
  });

  // ── Authentication failure (HTTP 401) ──────────────────────────────────────

  it('should return HTTP 401 with generic message when user is not found', async () => {
    mockUserLookupResult(null);
    const compareSpy = jest.spyOn(bcrypt, 'compare');

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Invalid email or password',
    });
    expect(compareSpy).not.toHaveBeenCalled();
  });

  it('should return HTTP 401 with the exact same generic message when password is wrong', async () => {
    mockUserLookupResult(mockStoredUser());
    const compareSpy = jest.spyOn(bcrypt, 'compare');

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'alice@example.com',
        password: 'wrongpassword999',
      });

    expect(compareSpy).toHaveBeenCalledWith('wrongpassword999', validPasswordHash);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Invalid email or password',
    });
  });

  it('should reject >72-byte password on login with HTTP 401 to prevent bcrypt truncation bypass', async () => {
    const hash72 = await bcrypt.hash('a'.repeat(72), 4);
    mockUserLookupResult(mockStoredUser({ passwordHash: hash72 }));
    const compareSpy = jest.spyOn(bcrypt, 'compare');

    const response = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'alice@example.com',
        password: 'a'.repeat(72) + 'extra',
      });

    expect(response.status).toBe(401);
    expect(response.body.message).toBe('Invalid email or password');
    expect(compareSpy).not.toHaveBeenCalled();
  });

  // ── Input validation (HTTP 400) ────────────────────────────────────────────

  it('should return HTTP 400 when email is missing', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ password: 'securepassword123' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when password is missing', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when request body is missing or empty', async () => {
    const emptyResponse = await request(app)
      .post('/api/auth/login')
      .send({});
    const noBodyResponse = await request(app)
      .post('/api/auth/login');

    expect(emptyResponse.status).toBe(400);
    expect(noBodyResponse.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when email or password is not a string', async () => {
    const badEmailResponse = await request(app)
      .post('/api/auth/login')
      .send({ email: { $ne: '' }, password: 'securepassword123' });
    const badPasswordResponse = await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 12345678 });

    expect(badEmailResponse.status).toBe(400);
    expect(badPasswordResponse.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  it('should return HTTP 400 when email format is invalid', async () => {
    const response = await request(app)
      .post('/api/auth/login')
      .send({ email: 'not-an-email', password: 'securepassword123' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/valid email/i);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  // ── Unexpected server errors & logging audit (HTTP 500) ────────────────────

  it('should return generic HTTP 500 on unexpected database errors without leaking details', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockUserLookupError(new Error('MongoNetworkError: topology destroyed'));

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(response.body)).not.toContain('MongoNetworkError');
    expect(response.body.stack).toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('should return generic HTTP 500 when JWT_SECRET is missing without leaking config details', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    delete process.env.JWT_SECRET;
    mockUserLookupResult(mockStoredUser());

    const response = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
    expect(JSON.stringify(response.body)).not.toContain('JWT_SECRET');
    expect(errorSpy).toHaveBeenCalled();
  });

  it('should never log passwords, password hashes, tokens, or JWT_SECRET', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. Success
    mockUserLookupResult(mockStoredUser());
    const successResponse = await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    // 2. Wrong password (401)
    mockUserLookupResult(mockStoredUser());
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'alice@example.com', password: 'wrongpassword999' });

    // 3. Database error (500)
    mockUserLookupError(new Error('Database timeout'));
    await request(app)
      .post('/api/auth/login')
      .send(validPayload());

    const allLogs = [
      ...logSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
      ...warnSpy.mock.calls.flat(),
    ].join(' ');

    expect(allLogs).not.toContain('securepassword123');
    expect(allLogs).not.toContain('wrongpassword999');
    expect(allLogs).not.toContain(validPasswordHash);
    expect(allLogs).not.toContain(TEST_JWT_SECRET);
    expect(allLogs).not.toContain(successResponse.body.data.token);
  });
});
