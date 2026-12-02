import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSocketManager, resolveSocketUrl } from '../services/socketClient';
import { TOKEN_STORAGE_KEY } from '../utils/tokenStorage';

function makeJwt(sub = 'user-1', expOffsetSec = 3600) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const payload = btoa(
    JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + expOffsetSec })
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.sig`;
}

function createMockSocket() {
  const listeners = new Map();
  const managerListeners = new Map();

  const emitToMap = (map, event, ...args) => {
    const handlers = map.get(event) || new Set();
    handlers.forEach((fn) => fn(...args));
  };

  return {
    connected: false,
    auth: {},
    on: vi.fn((event, fn) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    }),
    off: vi.fn((event, fn) => {
      listeners.get(event)?.delete(fn);
    }),
    removeAllListeners: vi.fn(() => {
      listeners.clear();
    }),
    disconnect: vi.fn(function () {
      this.connected = false;
    }),
    io: {
      on: vi.fn((event, fn) => {
        if (!managerListeners.has(event)) managerListeners.set(event, new Set());
        managerListeners.get(event).add(fn);
      }),
      __trigger: (event, ...args) => emitToMap(managerListeners, event, ...args),
    },
    __trigger: (event, ...args) => emitToMap(listeners, event, ...args),
  };
}

describe('socketClient', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves socket URL cleanly from env configuration', () => {
    expect(resolveSocketUrl('http://localhost:5000///')).toBe('http://localhost:5000');
    expect(resolveSocketUrl('/')).toBe(window.location.origin);
    expect(resolveSocketUrl('same-origin')).toBe(window.location.origin);
  });

  it('connects only with a valid non-expired token using exact { auth: { token } } contract and prevents duplicate connections', () => {
    const mockSocket = createMockSocket();
    const ioFactory = vi.fn(() => mockSocket);
    const manager = createSocketManager(ioFactory);

    // Rejects missing / expired tokens
    expect(manager.connect(null)).toBeNull();
    expect(manager.connect(makeJwt('user-1', -60))).toBeNull();
    expect(ioFactory).not.toHaveBeenCalled();

    const validToken = makeJwt('user-1', 3600);
    const s1 = manager.connect(validToken);
    const s2 = manager.connect(validToken);

    expect(s1).toBe(mockSocket);
    expect(s2).toBe(mockSocket);
    expect(ioFactory).toHaveBeenCalledTimes(1);
    expect(ioFactory).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        auth: { token: validToken },
        reconnection: true,
      })
    );
  });

  it('handles reconnects, status changes, subscription cleanup, and disconnect on logout cleanly', () => {
    const mockSocket = createMockSocket();
    const manager = createSocketManager(vi.fn(() => mockSocket));

    const statuses = [];
    manager.subscribeStatus((snap) => statuses.push(snap.status));

    const onReconnect = vi.fn();
    manager.subscribeReconnect(onReconnect);

    const onCheck = vi.fn();
    const unsubCheck = manager.subscribe('monitor:check-completed', onCheck);

    const token = makeJwt('user-1', 3600);
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    manager.connect(token);

    // Initial connection
    mockSocket.connected = true;
    mockSocket.__trigger('connect');
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onReconnect).not.toHaveBeenCalled();

    // Connection error leaves non-fatal error state
    mockSocket.__trigger('connect_error', new Error('xhr poll error'));
    expect(manager.getState().status).toBe('error');
    expect(manager.getState().error).toMatch(/REST data remains active/i);

    // Unexpected transport disconnect -> reconnecting -> reconnect invokes reconnect callback
    mockSocket.connected = false;
    mockSocket.__trigger('disconnect', 'transport close');
    expect(manager.getState().status).toBe('reconnecting');

    mockSocket.io.__trigger('reconnect_attempt');
    mockSocket.connected = true;
    mockSocket.__trigger('connect');
    expect(onReconnect).toHaveBeenCalledTimes(1);

    // Event subscription receives events until unsubscribed
    mockSocket.__trigger('monitor:check-completed', { projectId: 'p-1', status: 'up' });
    expect(onCheck).toHaveBeenCalledTimes(1);
    unsubCheck();
    mockSocket.__trigger('monitor:check-completed', { projectId: 'p-1', status: 'down' });
    expect(onCheck).toHaveBeenCalledTimes(1);

    // Logout disconnect removes listeners and aborts future reconnect attempts when token cleared
    manager.disconnect();
    expect(mockSocket.removeAllListeners).toHaveBeenCalled();
    expect(mockSocket.disconnect).toHaveBeenCalled();
    expect(manager.getState().status).toBe('disconnected');
  });

  it('aborts reconnection if stored token expired or was removed', () => {
    const mockSocket = createMockSocket();
    const manager = createSocketManager(vi.fn(() => mockSocket));

    const token = makeJwt('user-1', 3600);
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    manager.connect(token);

    // Simulate logout clearing storage before reconnect fires
    window.localStorage.clear();
    mockSocket.io.__trigger('reconnect_attempt');

    expect(mockSocket.disconnect).toHaveBeenCalled();
    expect(manager.getState().status).toBe('disconnected');
  });
});
