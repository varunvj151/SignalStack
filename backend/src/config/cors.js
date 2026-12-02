// src/config/cors.js
// Shared CORS origin parsing and validation for both Express REST routes and
// Socket.IO connections, preventing wildcard '*' with credentials enabled.

const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
];

/**
 * Parses allowed CORS origins from environment configuration (`CORS_ORIGIN` or `CLIENT_URL`).
 * Avoids wildcard '*' when credentials are enabled.
 *
 * @param {object} [env]
 * @returns {string[]|boolean}
 */
function parseCorsOrigins(env = process.env) {
  const configured = env.CORS_ORIGIN ?? env.CLIENT_URL;

  if (typeof configured === 'string' && configured.trim().length > 0) {
    const origins = configured
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0 && origin !== '*');

    if (origins.length > 0) {
      return origins;
    }

    console.warn('CORS configuration ignored wildcard or empty origin.');
  }

  return env.NODE_ENV === 'production' ? false : DEFAULT_DEV_CORS_ORIGINS;
}

/**
 * Checks whether an incoming request Origin header is permitted by the configured
 * CORS policy. Non-browser requests without an Origin header pass this transport
 * check and remain protected by JWT authentication on protected endpoints.
 *
 * @param {string|undefined} origin
 * @param {string[]|string|boolean} corsOrigin
 * @returns {boolean}
 */
function isOriginAllowed(origin, corsOrigin) {
  if (!origin) {
    return true;
  }

  if (corsOrigin === true) {
    return true;
  }

  if (Array.isArray(corsOrigin)) {
    return corsOrigin.includes(origin);
  }

  if (typeof corsOrigin === 'string') {
    return corsOrigin === origin;
  }

  return false;
}

/**
 * Express middleware handling cross-origin HTTP requests and preflight OPTIONS
 * requests using the same CORS_ORIGIN / CLIENT_URL policy as Socket.IO.
 */
function corsMiddleware(req, res, next) {
  const origin = req.get('Origin');
  if (!origin) {
    return next();
  }

  res.setHeader('Vary', 'Origin');
  const corsOrigin = parseCorsOrigins();

  if (!isOriginAllowed(origin, corsOrigin)) {
    if (req.method === 'OPTIONS') {
      return res.status(403).end();
    }
    return next();
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader(
    'Access-Control-Allow-Methods',
    'GET,POST,PUT,PATCH,DELETE,OPTIONS'
  );
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type,Authorization'
  );

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  return next();
}

module.exports = {
  DEFAULT_DEV_CORS_ORIGINS,
  parseCorsOrigins,
  isOriginAllowed,
  corsMiddleware,
};
