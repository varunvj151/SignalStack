// src/config/database.js
// Responsible for establishing and managing the MongoDB connection.
//
// Design decisions:
//   - This module only exports a function. It does NOT auto-connect on import.
//     The caller (server.js) decides when to connect. This keeps the module
//     testable and avoids surprise side effects on require().
//   - The URI is read from process.env.MONGODB_URI — never hardcoded.
//   - If the URI is missing entirely, we fail fast with a clear message
//     rather than letting Mongoose emit a confusing connection error.

const mongoose = require('mongoose');

/**
 * Connects to MongoDB using the URI stored in process.env.MONGODB_URI.
 *
 * Call this once at application startup, before starting the HTTP server.
 * Throws an error if the URI is missing or if the connection fails, so the
 * caller can decide how to handle startup failures.
 *
 * @returns {Promise<typeof mongoose>}
 */
async function connectDatabase() {
  const uri = process.env.MONGODB_URI;

  // Guard: fail fast if the environment variable is not set.
  // This catches a common mistake — forgetting to create a .env file —
  // before Mongoose has a chance to produce a confusing error.
  if (!uri) {
    throw new Error(
      'MONGODB_URI environment variable is not set. ' +
      'Create a backend/.env file based on backend/.env.example.'
    );
  }

  // mongoose.connect() returns a Promise.
  // We await it inside try/catch so connection errors are logged clearly
  // and rethrown for server.js to abort startup instead of silently continuing.
  try {
    const connection = await mongoose.connect(uri);
    console.log(`MongoDB connected successfully (host: ${connection.connection.host})`);
    return connection;
  } catch (error) {
    console.error(`MongoDB connection error: ${error.message}`);
    throw error;
  }
}

/**
 * Closes the active Mongoose/MongoDB connection cleanly during shutdown.
 *
 * @returns {Promise<void>}
 */
async function disconnectDatabase() {
  if (mongoose.connection && mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('MongoDB disconnected cleanly.');
  }
}

module.exports = { connectDatabase, disconnectDatabase };
