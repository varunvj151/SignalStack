// src/__tests__/auth.register.test.js
// Tests for POST /api/auth/register.
//
// Strategy: mock the User model so no database connection is needed.
//   - jest.mock('../models/User') replaces the real User module with a
//     Jest mock object whose methods (create, etc.) can be controlled
//     per-test using mockResolvedValueOnce / mockRejectedValueOnce.
//   - bcryptjs is NOT mocked — we let it run so we can verify the hash is
//     a real bcrypt hash and not equal to the original password.

const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../app');

// ─── Mock the User model ───────────────────────────────────────────────────────
// Jest replaces './models/User' with an auto-mock. We then give User.create
// a manual implementation because auto-mock only stubs to undefined.
jest.mock('../models/User');

// After jest.mock(), require gives us the mocked version.
const User = require('../models/User');

// ─── Helper ───────────────────────────────────────────────────────────────────
// A factory for a valid registration payload so each test stays focused.
const validPayload = () => ({
  name: 'Alice Johnson',
  email: 'alice@example.com',
  password: 'securepassword123',
});

// ─── Helper: build a fake saved user document that User.create returns ────────
// Includes passwordHash (as Mongoose User.create does in reality) so tests
// prove the controller explicitly omits it from HTTP responses.
const mockSavedUser = (overrides = {}) => ({
  _id: '507f1f77bcf86cd799439011',
  name: 'Alice Johnson',
  email: 'alice@example.com',
  passwordHash: '$2b$12$mockedhashvalue000000000000000000000000000000000000000',
  createdAt: new Date('2026-11-29T00:00:00.000Z'),
  updatedAt: new Date('2026-11-29T00:00:00.000Z'),
  ...overrides,
});

// ─── Test Suite ───────────────────────────────────────────────────────────────
describe('POST /api/auth/register', () => {

  // Reset all mocks and spies between tests so they never leak state.
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── Successful registration ────────────────────────────────────────────────

  it('should return HTTP 201 on successful registration', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    expect(response.status).toBe(201);
  });

  it('should return success: true on successful registration', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    expect(response.body.success).toBe(true);
  });

  it('should return user _id, name, email, createdAt, updatedAt in data.user', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    const { user } = response.body.data;
    expect(user._id).toBeDefined();
    expect(user.name).toBe('Alice Johnson');
    expect(user.email).toBe('alice@example.com');
    expect(user.createdAt).toBeDefined();
    expect(user.updatedAt).toBeDefined();
  });

  it('should never return passwordHash or password in the response', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    const body = JSON.stringify(response.body);
    expect(body).not.toContain('passwordHash');
    expect(body).not.toContain('securepassword123');
  });

  it('should hash the password — the hash should not equal the original', async () => {
    // Capture what User.create was actually called with.
    User.create.mockImplementationOnce(async (data) => mockSavedUser({ _passwordData: data.passwordHash }));

    await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    // The first argument to User.create should have a passwordHash field.
    const calledWith = User.create.mock.calls[0][0];
    expect(calledWith.passwordHash).toBeDefined();
    expect(calledWith.passwordHash).not.toBe('securepassword123');
    // A bcrypt hash always starts with $2b$ (or $2a$) and is 60 characters long.
    expect(calledWith.passwordHash).toMatch(/^\$2[ab]\$/);
    expect(calledWith.passwordHash).toHaveLength(60);
  });

  it('should normalize email to lowercase before saving', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), email: '  ALICE@EXAMPLE.COM  ' });

    const calledWith = User.create.mock.calls[0][0];
    expect(calledWith.email).toBe('alice@example.com');
  });

  it('should trim name before saving', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), name: '   Alice Johnson   ' });

    const calledWith = User.create.mock.calls[0][0];
    expect(calledWith.name).toBe('Alice Johnson');
  });

  // ── Missing fields ─────────────────────────────────────────────────────────

  it('should return HTTP 400 when name is missing', async () => {
    const payload = validPayload();
    delete payload.name;

    const response = await request(app)
      .post('/api/auth/register')
      .send(payload);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('should return HTTP 400 when email is missing', async () => {
    const payload = validPayload();
    delete payload.email;

    const response = await request(app)
      .post('/api/auth/register')
      .send(payload);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('should return HTTP 400 when password is missing', async () => {
    const payload = validPayload();
    delete payload.password;

    const response = await request(app)
      .post('/api/auth/register')
      .send(payload);

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  it('should return HTTP 400 when body is completely empty', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({});

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  // ── Field type validation ──────────────────────────────────────────────────

  it('should return HTTP 400 when name is not a string', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), name: 12345 });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  // ── Name length validation ─────────────────────────────────────────────────

  it('should return HTTP 400 when name is shorter than 2 characters', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), name: 'A' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/2 characters/i);
  });

  it('should return HTTP 400 when name is only whitespace', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), name: '    ' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  // ── Email format validation ────────────────────────────────────────────────

  it('should return HTTP 400 for an invalid email format', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), email: 'not-an-email' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/valid email/i);
  });

  it('should return HTTP 400 for an email without a domain', async () => {
    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), email: 'alice@' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });

  // ── Password length validation ─────────────────────────────────────────────

  it('should return HTTP 400 when password is shorter than 8 characters', async () => {
    const hashSpy = jest.spyOn(bcrypt, 'hash');

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: 'short' });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/8 characters/i);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(User.create).not.toHaveBeenCalled();
  });

  it('should return HTTP 201 for a password with exactly 8 characters', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: 'exactly8' });

    expect(response.status).toBe(201);
  });

  // ── bcrypt 72-byte truncation guard ───────────────────────────────────────
  // bcrypt silently truncates passwords longer than 72 UTF-8 bytes, making
  // 'a'.repeat(72) and 'a'.repeat(73) produce the same hash. We reject
  // passwords that would be truncated before they ever reach bcrypt.hash().

  it('should accept a password of exactly 72 ASCII bytes (201)', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());
    // 72 ASCII characters = 72 UTF-8 bytes — the boundary that must pass.
    const password72 = 'a'.repeat(72);

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: password72 });

    expect(response.status).toBe(201);
  });

  it('should reject a password of 73 ASCII bytes with HTTP 400 before hashing or saving', async () => {
    const hashSpy = jest.spyOn(bcrypt, 'hash');
    // 73 ASCII characters = 73 UTF-8 bytes — one byte over the limit.
    const password73 = 'a'.repeat(73);

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: password73 });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/72 bytes/i);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(User.create).not.toHaveBeenCalled();
  });

  it('should reject é.repeat(37) — 74 UTF-8 bytes — with HTTP 400 before hashing or saving', async () => {
    const hashSpy = jest.spyOn(bcrypt, 'hash');
    // 'é' is 1 JS character but 2 UTF-8 bytes.
    // 37 × 2 = 74 UTF-8 bytes → exceeds the 72-byte limit.
    const password37e = '\u00e9'.repeat(37);

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: password37e });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/72 bytes/i);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(User.create).not.toHaveBeenCalled();
  });

  it('should accept é.repeat(36) — exactly 72 UTF-8 bytes (201)', async () => {
    User.create.mockResolvedValueOnce(mockSavedUser());
    // 36 × 2 = 72 UTF-8 bytes — the boundary, must pass.
    const password36e = '\u00e9'.repeat(36);

    const response = await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: password36e });

    expect(response.status).toBe(201);
  });

  it('should not call bcrypt.hash or User.create when a >72-byte password is rejected', async () => {
    const hashSpy = jest.spyOn(bcrypt, 'hash');
    const tooLong = 'a'.repeat(100);

    await request(app)
      .post('/api/auth/register')
      .send({ ...validPayload(), password: tooLong });

    // The request should have been rejected before reaching bcrypt.hash or User.create.
    expect(hashSpy).not.toHaveBeenCalled();
    expect(User.create).not.toHaveBeenCalled();
  });

  // ── Missing req.body & logging audit ───────────────────────────────────────

  it('should return HTTP 400 when request has no JSON body or Content-Type', async () => {
    const hashSpy = jest.spyOn(bcrypt, 'hash');

    const response = await request(app)
      .post('/api/auth/register');

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
    expect(hashSpy).not.toHaveBeenCalled();
    expect(User.create).not.toHaveBeenCalled();
  });

  it('should never log passwords or hashes during registration or errors', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    // 1. Successful registration
    User.create.mockResolvedValueOnce(mockSavedUser());
    await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    // 2. Unexpected database error
    User.create.mockRejectedValueOnce(new Error('DB connection lost'));
    await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    const allLogs = [
      ...logSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
      ...warnSpy.mock.calls.flat(),
    ].join(' ');

    expect(allLogs).not.toContain('securepassword123');
    expect(allLogs).not.toContain('$2b$');
    expect(allLogs).not.toContain('$2a$');
  });

  // ── Duplicate email ────────────────────────────────────────────────────────

  it('should return HTTP 409 when the email is already registered', async () => {
    // MongoDB duplicate key error has code 11000.
    const duplicateError = new Error('E11000 duplicate key error');
    duplicateError.code = 11000;
    User.create.mockRejectedValueOnce(duplicateError);

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    expect(response.status).toBe(409);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/already exists/i);
  });

  it('should return HTTP 500 on an unexpected database error', async () => {
    User.create.mockRejectedValueOnce(new Error('Unexpected DB failure'));

    const response = await request(app)
      .post('/api/auth/register')
      .send(validPayload());

    expect(response.status).toBe(500);
    expect(response.body.success).toBe(false);
    // Should NOT expose internal error details to the client
    expect(response.body.message).not.toContain('Unexpected DB failure');
  });
});
