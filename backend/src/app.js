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
const { corsMiddleware } = require('./config/cors');
const authRoutes = require('./routes/authRoutes');
const projectRoutes = require('./routes/projectRoutes');

const app = express();

// ─── Middleware ───────────────────────────────────────────────────────────────
// Enforce explicit CORS policy (CORS_ORIGIN / CLIENT_URL) for browser clients.
app.use(corsMiddleware);

// Parse incoming requests with JSON payloads.
// Without this, req.body would be undefined when clients send JSON.
app.use(express.json());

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

// Authentication routes: POST /api/auth/register (and future /login, etc.)
// app.use() mounts the router so every route defined in authRoutes.js
// is automatically prefixed with /api/auth.
app.use('/api/auth', authRoutes);

// Protected Project CRUD routes: /api/projects
app.use('/api/projects', projectRoutes);

// Catch-all: any route not matched above returns a 404.
// app.all() covers every HTTP method (GET, POST, PUT, DELETE, etc.)
// so unmatched requests of any type get a JSON error, not an empty response.
// '/*path' is the Express v5 named wildcard syntax.
app.all('/*path', (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Export the app so server.js and tests can both use it.
module.exports = app;
