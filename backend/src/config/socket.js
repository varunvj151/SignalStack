// src/config/socket.js
// Configures and manages the Socket.IO server attached to the existing Node
// HTTP server, enforcing HS256 JWT handshake authentication and private rooms.

const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const {
  DEFAULT_DEV_CORS_ORIGINS,
  parseCorsOrigins,
  isOriginAllowed,
} = require('./cors');
const {
  getUserRoom,
  setSocketServer,
  clearSocketServer,
} = require('../services/realtimeService');

let activeIo = null;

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
