// src/server.js
// Application entry point.
//
// Startup sequence:
//   1. Load environment variables from backend/.env (dotenv).
//   2. Connect to MongoDB (database.js).
//   3. Start the HTTP server (Express app).
//   4. Attach Socket.IO to the existing HTTP server (socket.js).
//   5. Start the automatic monitoring scheduler ONLY after DB + HTTP + Socket.IO succeed.
//
// Shutdown sequence (SIGINT / SIGTERM):
//   1. Stop scheduler timer and prevent any new monitoring work.
//   2. Close Socket.IO and HTTP server connections cleanly.
//   3. Wait for active monitoring checks to finish before closing MongoDB.
//   4. Disconnect from MongoDB cleanly.
//
// Tests import app.js directly so neither MongoDB, Socket.IO, nor background jobs start
// during Jest test runs.

const path = require('path');

// Step 1 — Load environment variables before anything reads process.env.
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const app = require('./app');
const { connectDatabase, disconnectDatabase } = require('./config/database');
const { initializeSocketServer, closeSocketServer } = require('./config/socket');
const {
  startMonitoringScheduler,
  stopMonitoringScheduler,
} = require('./services/monitoringScheduler');

const PORT = process.env.PORT || 5000;

let httpServer = null;
let shutdownPromise = null;

function listenAsync(expressApp, port) {
  return new Promise((resolve, reject) => {
    let server;
    server = expressApp.listen(port, () => {
      console.log(`SignalStack backend is running on http://localhost:${port}`);
      console.log(`Health check: http://localhost:${port}/api/health`);
      // Defer resolve by a microtask so `server` is guaranteed assigned even if
      // a mock invokes the listen callback synchronously.
      queueMicrotask(() => resolve(server));
    });

    if (server && typeof server.once === 'function') {
      server.once('error', (error) => {
        reject(error);
      });
    }
  });
}

/**
 * Connects to MongoDB, starts the HTTP server, attaches Socket.IO, and then
 * starts the background monitoring scheduler.
 */
async function startServer() {
  // Step 2 — Connect to MongoDB first.
  await connectDatabase();

  // Step 3 — Bind HTTP port and wait until listening succeeds.
  httpServer = await listenAsync(app, PORT);

  // Step 4 — Attach Socket.IO to the existing HTTP server (no second server).
  initializeSocketServer(httpServer);

  // Step 5 — Start background scheduler only after DB + HTTP + Socket.IO are ready.
  startMonitoringScheduler();

  return httpServer;
}

/**
 * Gracefully shuts down the scheduler, Socket.IO, HTTP server, and database connection.
 * Idempotent: concurrent SIGINT/SIGTERM signals share the same shutdown promise.
 */
async function shutdown(signal = 'SIGTERM', { exitProcess = true } = {}) {
  if (shutdownPromise) {
    return shutdownPromise;
  }

  shutdownPromise = (async () => {
    console.log(`${signal} received. Starting graceful shutdown...`);

    let exitCode = 0;

    try {
      // Stop scheduler timer immediately to prevent new cycles while draining HTTP/Socket.IO.
      const schedulerStopPromise = stopMonitoringScheduler();

      // Close Socket.IO first (which disconnects clients and closes the attached HTTP server).
      await closeSocketServer();

      if (httpServer) {
        if (httpServer.listening !== false) {
          await new Promise((resolve, reject) => {
            httpServer.close((error) => {
              if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') {
                reject(error);
              } else {
                resolve();
              }
            });
          });
        }
        httpServer = null;
      }

      // Wait for any active monitoring checks to complete before closing MongoDB.
      await schedulerStopPromise;

      await disconnectDatabase();
      console.log('Graceful shutdown completed.');
    } catch (error) {
      console.error('Error during graceful shutdown:', error.message);
      exitCode = 1;
    } finally {
      shutdownPromise = null;
    }

    if (exitProcess) {
      process.exit(exitCode);
    }

    return exitCode;
  })();

  return shutdownPromise;
}

if (require.main === module) {
  startServer().catch(async (error) => {
    console.error('Failed to start the server:');
    console.error(`   ${error.message}`);
    try {
      await stopMonitoringScheduler();
      await closeSocketServer();
      await disconnectDatabase();
    } catch {
      // Ignore secondary cleanup errors on failed startup.
    }
    process.exit(1);
  });

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

module.exports = { startServer, shutdown };
