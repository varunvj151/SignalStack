// src/config/socket.js
// Configures and manages the Socket.IO server attached to the existing Node
// HTTP server, enforcing HS256 JWT handshake authentication and private rooms.

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const {
  getUserRoom,
  setSocketServer,
  clearSocketServer,
} = require('../services/realtimeService');

const DEFAULT_DEV_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:3000',
];

let activeIo = null;

/**
 * Parses allowed CORS origins from environment configuration.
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

    console.warn('Socket.IO CORS configuration ignored wildcard or empty origin.');
  }

  return env.NODE_ENV === 'production' ? false : DEFAULT_DEV_CORS_ORIGINS;
}

/**
 * Checks whether an incoming request Origin header is permitted by the configured
 * Socket.IO CORS policy. Non-browser requests without an Origin header pass this
 * transport-level check and remain protected by HS256 JWT handshake authentication.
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
 * Socket.IO handshake middleware that verifies an HS256 JWT from
 * `socket.handshake.auth.token`, validates its `sub` claim, and stores
 * `{ id }` in `socket.data.user`.
 */
function socketAuthMiddleware(socket, next) {
  const authPayload = socket.handshake && socket.handshake.auth;
  const token = authPayload && authPayload.token;

  if (typeof token !== 'string' || token.trim().length === 0 || /\s/.test(token)) {
    return next(new Error('Authentication required.'));
  }

  const jwtSecret = process.env.JWT_SECRET;
  if (typeof jwtSecret !== 'string' || jwtSecret.trim().length === 0) {
    console.error('Socket auth configuration error: JWT_SECRET is not set.');
    return next(new Error('Authentication unavailable.'));
  }

  let payload;
  try {
    // Pin algorithm strictly to HS256 to block alg:none and algorithm confusion.
    payload = jwt.verify(token, jwtSecret, {
      algorithms: ['HS256'],
    });
  } catch {
    return next(new Error('Invalid or expired authentication token.'));
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof payload.sub !== 'string' ||
    payload.sub.trim().length === 0 ||
    payload.sub !== payload.sub.trim() ||
    /[\s:]/.test(payload.sub)
  ) {
    return next(new Error('Invalid or expired authentication token.'));
  }

  // Only trust the verified JWT sub claim; ignore client-supplied userId/room values.
  socket.data.user = { id: payload.sub };

  return next();
}

/**
 * Attaches Socket.IO to the existing HTTP server and registers it with
 * realtimeService.
 *
 * @param {import('http').Server} httpServer
 * @param {{corsOrigin?: string|string[]|boolean}} [options]
 * @returns {Server}
 */
function initializeSocketServer(httpServer, options = {}) {
  if (!httpServer) {
    throw new Error('HTTP server is required to initialize Socket.IO');
  }

  const corsOrigin =
    options.corsOrigin !== undefined ? options.corsOrigin : parseCorsOrigins();

  const io = new Server(httpServer, {
    cors: {
      origin: corsOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowRequest: (req, callback) => {
      const origin = req && req.headers ? req.headers.origin : undefined;
      if (!isOriginAllowed(origin, corsOrigin)) {
        return callback('Origin not allowed', false);
      }
      return callback(null, true);
    },
  });

  io.use(socketAuthMiddleware);

  io.on('connection', (socket) => {
    const authenticatedUserId = socket.data && socket.data.user && socket.data.user.id;
    const room = getUserRoom(authenticatedUserId);

    if (!room) {
      socket.disconnect(true);
      return;
    }

    // Automatically place the socket exclusively into its private user room.
    // No client-initiated room join handlers are registered.
    socket.join(room);

    socket.on('error', (error) => {
      console.error(`Socket client error: ${error.name || 'Error'}`);
    });
  });

  activeIo = io;
  setSocketServer(io);

  return io;
}

/**
 * Disconnects active Socket.IO clients and closes the Socket.IO server cleanly.
 */
async function closeSocketServer() {
  const ioToClose = activeIo;
  activeIo = null;
  clearSocketServer();

  if (!ioToClose) {
    return;
  }

  if (typeof ioToClose.disconnectSockets === 'function') {
    ioToClose.disconnectSockets(true);
  }

  await new Promise((resolve) => {
    ioToClose.close(() => {
      resolve();
    });
  });
}

function getSocketIoInstance() {
  return activeIo;
}

module.exports = {
  DEFAULT_DEV_CORS_ORIGINS,
  parseCorsOrigins,
  socketAuthMiddleware,
  initializeSocketServer,
  closeSocketServer,
  getSocketIoInstance,
};
