// health.test.js
// Automated tests for the SignalStack health endpoint and 404 handler.
//
// How this file works:
//   - 'request' (Supertest) wraps our Express app and lets us make real
//     HTTP requests without starting a server on any port.
//   - 'describe' groups related tests into a named suite.
//   - 'it' (or 'test') defines a single test case.
//   - 'expect' makes an assertion — it checks that a value matches
//     what we expect. If it does not match, the test fails.

const request = require('supertest');
const app = require('../app');

// ─── Test Suite 1: Health Endpoint ───────────────────────────────────────────
describe('GET /api/health', () => {

  // Test 1: The response status code must be 200 (OK).
  it('should return HTTP status 200', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
  });

  // Test 2: The 'success' field must be the boolean true.
  it('should return success: true', async () => {
    const response = await request(app).get('/api/health');
    expect(response.body.success).toBe(true);
  });

  // Test 3: The 'message' field must match our exact string.
  it('should return the correct message', async () => {
    const response = await request(app).get('/api/health');
    expect(response.body.message).toBe('SignalStack backend is running');
  });

  // Test 4: The 'timestamp' field must exist and be a valid ISO 8601 string.
  // ISO 8601 looks like: "2026-11-26T13:44:08.589Z"
  // new Date(value) parses it; .getTime() returns NaN for invalid dates.
  it('should return a valid ISO timestamp', async () => {
    const response = await request(app).get('/api/health');
    const timestamp = response.body.timestamp;

    // Check the field exists at all
    expect(timestamp).toBeDefined();

    // Check it parses to a valid date (NaN would mean it is not valid)
    const parsed = new Date(timestamp).getTime();
    expect(isNaN(parsed)).toBe(false);
  });

  // Test 5: The Content-Type header must indicate JSON.
  // This is implicit from res.json() but good to confirm explicitly.
  it('should respond with JSON content type', async () => {
    const response = await request(app).get('/api/health');
    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

});

// ─── Test Suite 2: Unknown Route (404 handler) ───────────────────────────────
describe('Unknown routes', () => {

  // Test 6: An unrecognised path must return HTTP 404.
  it('should return HTTP status 404 for an unknown route', async () => {
    const response = await request(app).get('/api/unknown');
    expect(response.status).toBe(404);
  });

  // Test 7: The 'success' field on a 404 response must be false.
  it('should return success: false for an unknown route', async () => {
    const response = await request(app).get('/api/unknown');
    expect(response.body.success).toBe(false);
  });

  // Test 8: Confirm the 404 message includes the path that was not found.
  it('should include the unmatched path in the error message', async () => {
    const response = await request(app).get('/api/unknown');
    expect(response.body.message).toContain('/api/unknown');
  });

});
