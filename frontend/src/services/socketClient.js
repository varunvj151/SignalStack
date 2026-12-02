import { io } from 'socket.io-client';
import { getStoredToken, isTokenExpired } from '../utils/tokenStorage';
import { resolveApiBaseUrl } from './apiClient';

export const SOCKET_EVENTS = {
  CHECK_COMPLETED: 'monitor:check-completed',
  INCIDENT_OPENED: 'incident:opened',
  INCIDENT_RESOLVED: 'incident:resolved',
  DEPLOYMENT_UPDATED: 'deployment:updated',
};

function getCurrentOrigin() {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return undefined;
}

export function resolveSocketUrl(rawSocketUrl = import.meta.env?.VITE_SOCKET_URL) {
  if (typeof rawSocketUrl === 'string') {
    const trimmed = rawSocketUrl.trim();
    if (trimmed === '/' || trimmed.toLowerCase() === 'same-origin') {
      return getCurrentOrigin();
    }
    if (trimmed.length > 0) {
      return trimmed.replace(/\/+$/, '');
    }
  }

  const apiBase = resolveApiBaseUrl();
  return apiBase === '' ? getCurrentOrigin() : apiBase;
}

/**
 * Creates a reusable Socket.IO connection manager that:
 * - Authenticates via `{ auth: { token } }` matching backend `socketAuthMiddleware`
 * - Prevents duplicate concurrent connections for the same token
 * - Refreshes / stops reconnection cleanly if token is removed or expired
 * - Isolates connection failures from REST dashboard usability
 */
export function createSocketManager(ioFactory = io) {
  let socket = null;
  let activeToken = null;
  let hasConnectedOnce = false;
  let connectionStatus = 'disconnected';
  let socketError = null;

  const eventSubscriptions = new Set();
  const statusListeners = new Set();
  const reconnectListeners = new Set();

  function notifyStatus() {
    const snapshot = { status: connectionStatus, error: socketError };
    statusListeners.forEach((listener) => {
      listener(snapshot);
    });
  }

  function setStatus(nextStatus, nextError = null) {
    connectionStatus = nextStatus;
    socketError = nextError;
    notifyStatus();
  }

  function disconnect() {
    activeToken = null;
    hasConnectedOnce = false;

    if (socket) {
      if (typeof socket.removeAllListeners === 'function') {
        socket.removeAllListeners();
      }
      if (typeof socket.disconnect === 'function') {
        socket.disconnect();
      }
      socket = null;
    }

    setStatus('disconnected', null);
  }

  function connect(token) {
    if (typeof token !== 'string' || token.trim().length === 0 || isTokenExpired(token)) {
      disconnect();
      return null;
    }

    if (socket && activeToken === token) {
      return socket;
    }

    if (socket) {
      disconnect();
    }

    activeToken = token;
    hasConnectedOnce = false;
    setStatus('connecting', null);

    const nextSocket = ioFactory(resolveSocketUrl(), {
      auth: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });

    socket = nextSocket;

    nextSocket.on('connect', () => {
      if (socket !== nextSocket) {
        return;
      }
      const isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      setStatus('connected', null);

      if (isReconnect) {
        reconnectListeners.forEach((listener) => {
          listener();
        });
      }
    });

    nextSocket.on('disconnect', (reason) => {
      if (socket !== nextSocket) {
        return;
      }
      if (reason === 'io client disconnect' || reason === 'io server disconnect') {
        setStatus('disconnected', null);
      } else {
        setStatus('reconnecting', null);
      }
    });

    nextSocket.on('connect_error', () => {
      if (socket !== nextSocket) {
        return;
      }
      setStatus('error', 'Real-time updates temporarily unavailable. REST data remains active.');
    });

    // Ensure automatic reconnects either carry the latest valid JWT or abort after logout.
    if (nextSocket.io && typeof nextSocket.io.on === 'function') {
      nextSocket.io.on('reconnect_attempt', () => {
        const latestToken = getStoredToken();
        if (!latestToken || isTokenExpired(latestToken)) {
          disconnect();
          return;
        }
        activeToken = latestToken;
        nextSocket.auth = { token: latestToken };
        setStatus('reconnecting', null);
      });
    }

    // Re-attach any active component subscriptions onto the newly created socket.
    eventSubscriptions.forEach(({ eventName, handler }) => {
      nextSocket.on(eventName, handler);
    });

    return nextSocket;
  }

  function subscribe(eventName, handler) {
    if (!eventName || typeof handler !== 'function') {
      return () => {};
    }

    const entry = { eventName, handler };
    eventSubscriptions.add(entry);

    if (socket) {
      socket.on(eventName, handler);
    }

    return () => {
      eventSubscriptions.delete(entry);
      if (socket && typeof socket.off === 'function') {
        socket.off(eventName, handler);
      }
    };
  }

  function subscribeStatus(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    statusListeners.add(listener);
    listener({ status: connectionStatus, error: socketError });
    return () => {
      statusListeners.delete(listener);
    };
  }

  function subscribeReconnect(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    reconnectListeners.add(listener);
    return () => {
      reconnectListeners.delete(listener);
    };
  }

  function getState() {
    return {
      status: connectionStatus,
      error: socketError,
      isConnected: Boolean(socket?.connected),
    };
  }

  return {
    connect,
    disconnect,
    subscribe,
    subscribeStatus,
    subscribeReconnect,
    getState,
  };
}

export const socketManager = createSocketManager();
