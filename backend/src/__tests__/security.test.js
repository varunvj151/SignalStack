const express = require('express');
const request = require('supertest');
const app = require('../app');
const { createRateLimiter } = require('../middleware/rateLimitMiddleware');

describe('Backend Security Hardening', () => {
  it('sets Helmet HTTP security headers and removes X-Powered-By', async () => {
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it('returns clean JSON errors for malformed JSON and oversized JSON bodies without HTML stack traces', async () => {
    const malformed = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');

    expect(malformed.status).toBe(400);
    expect(malformed.headers['content-type']).toMatch(/application\/json/i);
    expect(malformed.body).toEqual({
      success: false,
      message: 'Malformed JSON request body.',
    });

    const tooLarge = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(120 * 1024) }));

    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({
      success: false,
      message: 'Request payload is too large.',
    });
  });

  it('enforces rate limiting with HTTP 429 JSON responses once limit is exceeded', async () => {
    const testApp = express();
    const limiter = createRateLimiter({
      windowMs: 60000,
      limit: 2,
      message: 'Rate limit triggered.',
      skip: () => false,
    });
    testApp.post('/limited', limiter, (_req, res) => {
      res.status(200).json({ success: true });
    });

    const r1 = await request(testApp).post('/limited');
    const r2 = await request(testApp).post('/limited');
    const r3 = await request(testApp).post('/limited');

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body).toEqual({
      success: false,
      message: 'Rate limit triggered.',
    });
  });
});
