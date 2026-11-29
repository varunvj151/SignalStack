// src/middleware/authMiddleware.js
// Express middleware that verifies a JWT Bearer token on protected routes.
//
// How Express middleware works:
//   Middleware functions sit between the incoming HTTP request and the final
//   route handler. They can inspect or modify req/res, reject bad requests
//   early (by returning 401/500), or call next() to pass control forward.
//
// Design & security choices:
//   - Stateless: verifies the cryptographic signature with jwt.verify() only;
//     never connects to MongoDB or queries the database.
//   - Strict header format: requires exactly "Authorization: Bearer <token>".
//   - Algorithm pinning: explicitly allows only HS256 to prevent algorithm
//     confusion or "alg: none" attacks.
//   - Safe error handling: never exposes internal JWT errors, stack traces,
//     secrets, or tokens in responses or logs.

const jwt = require('jsonwebtoken');

/**
 * Verifies the Bearer JWT in the Authorization header and attaches `{ id }`
 * from the verified `sub` claim onto `req.user`.
 *
 * Calls `next()` only after successful verification.
 */
function authMiddleware(req, res, next) {
  // ── 1. Read and validate the Authorization header format ──────────────────
  const authHeader = req.get('Authorization');

  if (typeof authHeader !== 'string') {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  // Require exact format: "Bearer <token>" with a single space and no
  // whitespace inside the token.
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1] || /\s/.test(parts[1])) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const token = parts[1];

  // ── 2. Load JWT_SECRET from environment (never hardcode a fallback) ───────
  const jwtSecret = process.env.JWT_SECRET;
  if (typeof jwtSecret !== 'string' || jwtSecret.trim().length === 0) {
    console.error('Auth middleware configuration error: JWT_SECRET is not set.');
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }

  // ── 3. Verify the token signature, expiration, and algorithm ──────────────
  let payload;
  try {
    // Do NOT trust decoded payload data before jwt.verify() succeeds.
    // Explicitly pin algorithms to ['HS256'] to block alg:'none' and others.
    payload = jwt.verify(token, jwtSecret, {
      algorithms: ['HS256'],
    });
  } catch (error) {
    // Do not expose internal JWT error details (e.g. "jwt expired",
    // "invalid signature", "invalid algorithm") to the client.
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.',
    });
  }

  // ── 4. Validate the verified subject claim (sub) ──────────────────────────
  if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.',
    });
  }

  // ── 5. Attach verified user identity and pass control to next handler ─────
  // Never read user identity from req.body or req.query.
  req.user = { id: payload.sub };

  return next();
}

module.exports = authMiddleware;
