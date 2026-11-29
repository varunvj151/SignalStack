// src/server.js
// Application entry point.
//
// Startup sequence:
//   1. Load environment variables from .env into process.env (dotenv).
//   2. Connect to MongoDB (database.js).
//   3. Start the HTTP server only after a successful DB connection.
//
// If any step fails, the process exits with a non-zero code so that
// Docker, Kubernetes, and process managers (PM2) know to restart it.
//
// Tests import app.js directly and never run this file, which is why
// database connection and dotenv loading live here rather than in app.js.

const path = require('path');

// Step 1 — Load environment variables.
// dotenv.config() reads backend/.env and populates process.env.
// Using path.resolve(__dirname, '../.env') ensures it finds backend/.env
// even if the server is started from the project root directory.
// This MUST happen before any other require() that reads process.env.
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const app = require('./app');
const { connectDatabase } = require('./config/database');

const PORT = process.env.PORT || 5000;

/**
 * Starts the application:
 *   - Connects to MongoDB.
 *   - Begins listening for HTTP requests.
 */
async function startServer() {
  // Step 2 — Connect to MongoDB.
  // If this throws (bad URI, network error, auth failure), the catch
  // block below handles it and exits the process.
  await connectDatabase();

  // Step 3 — Start the HTTP server.
  // We only reach this line if the database connected successfully.
  app.listen(PORT, () => {
    console.log(`🚀 SignalStack backend is running on http://localhost:${PORT}`);
    console.log(`   Health check: http://localhost:${PORT}/api/health`);
  });
}

// Call startServer and handle any unrecoverable startup error.
// process.exit(1) signals failure to the OS / container orchestrator.
startServer().catch((error) => {
  console.error('❌ Failed to start the server:');
  console.error(`   ${error.message}`);
  process.exit(1);
});
