// src/controllers/authController.js
// Contains the handler functions (controllers) for authentication endpoints.
//
// What is a controller?
//   A controller is a function that receives an HTTP request, performs the
//   required business logic (validate input, interact with the database,
//   hash passwords, etc.), and sends a response back to the client.
//
//   Keeping controllers in a separate file from routes means the routes file
//   stays short and readable — it only maps URLs to handler functions.

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Validate that a value is a non-empty string.
// We use this instead of just checking truthiness so that numbers, arrays,
// and objects are also rejected — the client must send actual strings.
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// Basic email format check using a simple, widely accepted regex.
// This is a surface-level guard; real email validation happens by sending
// a verification email (which we will add in a future lesson).
function isValidEmailFormat(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ─── POST /api/auth/register ─────────────────────────────────────────────────

/**
 * Registers a new user.
 *
 * Request body:
 *   { name: string, email: string, password: string }
 *
 * Success response (HTTP 201):
 *   { success: true, message: string, data: { user: { _id, name, email, createdAt, updatedAt } } }
 *
 * Error responses:
 *   400 — Missing fields, invalid email format, name too short, password too short
 *   409 — Email already registered (MongoDB duplicate key error)
 *   500 — Unexpected server error (details hidden from client)
 */
async function register(req, res) {
  // ── 1. Extract fields from the request body ────────────────────────────────
  // Default to {} if req.body is undefined (e.g., missing Content-Type header).
  const { name, email, password } = req.body || {};

  // ── 2. Validate that all three fields are present and are strings ──────────
  if (!isNonEmptyString(name)) {
    return res.status(400).json({
      success: false,
      message: 'Name is required and must be a non-empty string.',
    });
  }
  if (!isNonEmptyString(email)) {
    return res.status(400).json({
      success: false,
      message: 'Email is required and must be a non-empty string.',
    });
  }
  if (!isNonEmptyString(password)) {
    return res.status(400).json({
      success: false,
      message: 'Password is required and must be a non-empty string.',
    });
  }

  // ── 3. Normalize before further validation ─────────────────────────────────
  // Trimming and lowercasing here matches the User schema's own setters,
  // so the values we validate are exactly what will be stored.
  const trimmedName = name.trim();
  const normalizedEmail = email.trim().toLowerCase();

  // ── 4. Validate name length (minimum 2 characters after trimming) ──────────
  if (trimmedName.length < 2) {
    return res.status(400).json({
      success: false,
      message: 'Name must be at least 2 characters long.',
    });
  }

  // ── 5. Validate email format ───────────────────────────────────────────────
  if (!isValidEmailFormat(normalizedEmail)) {
    return res.status(400).json({
      success: false,
      message: 'Please provide a valid email address.',
    });
  }

  // ── 6. Validate password length (minimum 8 characters) ────────────────────
  // We check the raw password before hashing. After hashing, length is
  // meaningless — the hash is always the same length regardless of input.
  if (password.length < 8) {
    return res.status(400).json({
      success: false,
      message: 'Password must be at least 8 characters long.',
    });
  }

  // ── 6b. Reject passwords that exceed bcrypt's 72-byte UTF-8 limit ──────────
  // bcrypt silently truncates input to 72 UTF-8 bytes before hashing.
  // This means 'a'.repeat(72) and 'a'.repeat(10000) would produce the
  // same hash — a serious vulnerability where users believe they have a
  // long, strong password but its effective length is only 72 bytes.
  //
  // Note: this limit is UTF-8 *bytes*, not JS characters. Multi-byte
  // characters like 'é' (2 bytes) or '€' (3 bytes) hit the limit faster
  // than ASCII characters. 'é'.repeat(37) = 74 bytes and would truncate.
  //
  // bcrypt.truncates(password) returns true when the password would be
  // truncated, so we can catch and reject it before hashing ever runs.
  if (bcrypt.truncates(password)) {
    return res.status(400).json({
      success: false,
      message: 'Password must not exceed 72 bytes.',
    });
  }

  // ── 7. Hash the password & save the user document ──────────────────────────
  // Both bcrypt.hash and User.create live inside try/catch so any unexpected
  // runtime or database error returns a generic 500 without leaking details.
  try {
    // bcrypt.hash(plaintext, costFactor):
    //   - costFactor 12 means 2^12 = 4096 internal iterations.
    //   - Each hash takes roughly 300-400ms, making brute-force attacks slow.
    //   - bcrypt automatically generates and embeds a random salt, so the same
    //     password produces a different hash every time it is called.
    //   - We NEVER store or return the original password.
    const passwordHash = await bcrypt.hash(password, 12);

    const user = await User.create({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash,
    });

    // ── 9. Build the response — never include passwordHash ─────────────────
    // Even though passwordHash has select:false in the schema (so it is
    // excluded from queries), User.create() returns the full document.
    // We build the response object manually so we have explicit control
    // over exactly what is sent — now and in future refactors.
    return res.status(201).json({
      success: true,
      message: 'Registration successful.',
      data: {
        user: {
          _id: user._id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
      },
    });
  } catch (error) {
    // ── 10. Handle duplicate email (MongoDB error code 11000) ──────────────
    // When a user tries to register with an already-registered email,
    // MongoDB raises a duplicate key error. We translate that into a
    // meaningful HTTP 409 Conflict — without leaking MongoDB internals.
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email address already exists.',
      });
    }

    // ── 11. Unexpected server errors ───────────────────────────────────────
    // Log the full error on the server for debugging, but send a generic
    // message to the client — never expose stack traces or database details.
    console.error('Registration error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }
}

// ─── POST /api/auth/login ────────────────────────────────────────────────────

/**
 * Authenticates an existing user and issues a signed JWT.
 *
 * Request body:
 *   { email: string, password: string }
 *
 * Success response (HTTP 200):
 *   {
 *     success: true,
 *     message: string,
 *     data: {
 *       token: string,
 *       user: { _id, name, email, createdAt, updatedAt }
 *     }
 *   }
 *
 * Error responses:
 *   400 — Missing fields or invalid email format
 *   401 — Email not found or incorrect password (same generic message)
 *   500 — Unexpected server or configuration error (details hidden)
 */
async function login(req, res) {
  // ── 1. Extract fields safely ───────────────────────────────────────────────
  const { email, password } = req.body || {};

  // ── 2. Validate that email and password are present and non-empty strings ──
  if (!isNonEmptyString(email)) {
    return res.status(400).json({
      success: false,
      message: 'Email is required and must be a non-empty string.',
    });
  }
  if (!isNonEmptyString(password)) {
    return res.status(400).json({
      success: false,
      message: 'Password is required and must be a non-empty string.',
    });
  }

  // ── 3. Normalize and validate email format (matches registration) ──────────
  const normalizedEmail = email.trim().toLowerCase();
  if (!isValidEmailFormat(normalizedEmail)) {
    return res.status(400).json({
      success: false,
      message: 'Please provide a valid email address.',
    });
  }

  try {
    // ── 4. Look up user and explicitly include passwordHash ──────────────────
    // User.passwordHash has select: false in the schema, so we must opt in
    // with .select('+passwordHash') to compare the password.
    const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');

    // Return the exact same generic error whether the email doesn't exist
    // or the password doesn't match, so attackers cannot enumerate accounts.
    if (!user || !user.passwordHash) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    // ── 5. Guard against bcrypt 72-byte truncation bypass ────────────────────
    // Registration rejects >72-byte passwords; rejecting them here prevents
    // e.g. 'a'.repeat(72) + 'wrong' from matching a 72-byte password hash.
    if (bcrypt.truncates(password)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    // ── 6. Compare plaintext password against stored bcrypt hash ─────────────
    const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password',
      });
    }

    // ── 7. Load JWT configuration from environment (never hardcode secret) ───
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret || typeof jwtSecret !== 'string' || jwtSecret.trim().length === 0) {
      console.error('Login configuration error: JWT_SECRET is not set.');
      return res.status(500).json({
        success: false,
        message: 'An unexpected error occurred. Please try again later.',
      });
    }
    const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '1h';

    // ── 8. Sign JWT with only standard subject claim (sub = user ID) ─────────
    const token = jwt.sign(
      { sub: user._id.toString() },
      jwtSecret,
      {
        expiresIn: jwtExpiresIn,
        algorithm: 'HS256',
      }
    );

    // ── 9. Return token and safe user object (never passwordHash) ────────────
    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      data: {
        token,
        user: {
          _id: user._id,
          name: user.name,
          email: user.email,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
      },
    });
  } catch (error) {
    // ── 10. Unexpected server/database errors ────────────────────────────────
    // Never log credentials or secrets, and never leak internal errors.
    console.error('Login error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }
}

module.exports = { register, login };
