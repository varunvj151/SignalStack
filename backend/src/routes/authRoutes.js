// src/routes/authRoutes.js
// Defines the URL routes for authentication and maps them to controller functions.
//
// What is an Express Router?
//   express.Router() creates a mini Express application that only handles
//   routing — no middleware, no listening. It is mounted in app.js with
//   app.use('/api/auth', authRouter), so every route defined here will be
//   prefixed with /api/auth automatically.
//
//   This separation keeps app.js clean: it only knows that all authentication
//   URLs live under /api/auth, without needing to know the details.

const express = require('express');
const { authRateLimiter } = require('../middleware/rateLimitMiddleware');
const { register, login } = require('../controllers/authController');

const router = express.Router();

// POST /api/auth/register
router.post('/register', authRateLimiter, register);

// POST /api/auth/login
router.post('/login', authRateLimiter, login);

module.exports = router;
