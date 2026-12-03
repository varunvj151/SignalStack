// app.js
// Creates and configures the Express application.
// This file intentionally does NOT call app.listen().
//
// Why? Because tests (Jest + Supertest) need to import the app
// and control the server lifecycle themselves. If listen() were called
// here, every test file would try to bind to port 5000 and crash.
//
// server.js imports this file and calls listen() — that's the only
// place the port binding happens.

const express = require('express');
const helmet = require('helmet');
const { corsMiddleware } = require('./config/cors');
const authRoutes = require('./routes/authRoutes');
const projectRoutes = require('./routes/projectRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const internalRoutes = require('./routes/internalRoutes');

const app = express();

// Trust reverse-proxy forwarding headers only when explicitly configured (e.g. Nginx / Kubernetes / cloud LB).
if (process.env.TRUST_PROXY !== undefined && process.env.TRUST_PROXY !== '' && process.env.TRUST_PROXY !== 'false') {
  const hops = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isInteger(hops) && hops >= 0 ? hops : 1);
}

// Remove server fingerprinting header and set HTTP security headers without breaking CORS cross-origin fetches.
app.disable('x-powered-by');
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// ─── Middleware ───────────────────────────────────────────────────────────────
// Enforce explicit CORS policy (CORS_ORIGIN / CLIENT_URL) for browser clients.
app.use(corsMiddleware);

// Mount webhook routes BEFORE global express.json() so HMAC signature verification
// runs against the exact unmodified raw request bytes up to 64 KiB.
app.use('/api/webhooks', webhookRoutes);

// Parse incoming requests with JSON payloads and explicit body size cap.
app.use(express.json({ limit: '100kb' }));

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check endpoint.
// Used by monitoring tools, load balancers, and Kubernetes probes
// to verify the server is alive and responding correctly.
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'SignalStack backend is running',
    timestamp: new Date().toISOString(),
  });
});

// Authentication routes: POST /api/auth/register, POST /api/auth/login
app.use('/api/auth', authRoutes);

// Protected Project CRUD routes: /api/projects
app.use('/api/projects', projectRoutes);

// Internal scheduler trigger route (authenticated with MONITOR_TRIGGER_SECRET)
app.use('/api/internal', internalRoutes);

// Catch-all: any route not matched above returns a 404.
app.all('/*path', (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Centralized Express error handler (never expose parser stacks or internals).
app.use((err, req, res, _next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      message: 'Request payload is too large.',
    });
  }

  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({
      success: false,
      message: 'Malformed JSON request body.',
    });
  }

  console.error('Unhandled Express error:', err ? err.name || 'Error' : 'Unknown');
  return res.status(500).json({
    success: false,
    message: 'An unexpected error occurred. Please try again later.',
  });
});

// Export the app so server.js and tests can both use it.
module.exports = app;
