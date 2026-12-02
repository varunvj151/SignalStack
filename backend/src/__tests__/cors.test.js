// src/__tests__/cors.test.js
// Verifies Express HTTP CORS middleware behavior using shared CORS_ORIGIN config.

const request = require('supertest');
const app = require('../app');

describe('Express HTTP CORS middleware', () => {
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;

    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  it('should allow preflight OPTIONS and API requests from configured frontend origin', async () => {
    process.env.CORS_ORIGIN = 'http://localhost:5173';

    const preflightRes = await request(app)
      .options('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');

    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(preflightRes.headers['access-control-allow-headers']).toContain('Authorization');
    expect(preflightRes.headers['access-control-allow-headers']).toContain('Content-Type');

    const healthRes = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');

    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('should reject disallowed origins on preflight OPTIONS and omit CORS headers', async () => {
    process.env.CORS_ORIGIN = 'http://localhost:5173';

    const preflightRes = await request(app)
      .options('/api/auth/login')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST');

    expect(preflightRes.status).toBe(403);
    expect(preflightRes.headers['access-control-allow-origin']).toBeUndefined();

    const healthRes = await request(app)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');

    expect(healthRes.headers['access-control-allow-origin']).toBeUndefined();
  });
});
