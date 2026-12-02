import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { SocketProvider, useSocket } from '../context/SocketContext';
import * as authService from '../services/authService';
import { socketManager } from '../services/socketClient';
import { TOKEN_STORAGE_KEY } from '../utils/tokenStorage';

vi.mock('../services/authService');
vi.mock('../services/socketClient', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    socketManager: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      subscribe: vi.fn(() => () => {}),
      subscribeStatus: vi.fn((cb) => {
        cb({ status: 'disconnected', error: null });
        return () => {};
      }),
      subscribeReconnect: vi.fn(() => () => {}),
      getState: vi.fn(() => ({ status: 'disconnected', error: null, isConnected: false })),
    },
  };
});

function makeValidJwt(sub = 'user-1', expOffsetSec = 3600) {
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

function Harness() {
  const { isAuthenticated, login, logout } = useAuth();
  const { connectionStatus } = useSocket();

  return (
    <div>
      <span data-testid="auth-state">{isAuthenticated ? 'auth' : 'anon'}</span>
      <span data-testid="socket-state">{connectionStatus}</span>
      <button
        type="button"
        onClick={() => login({ email: 'jane@example.com', password: 'Password123!' })}
      >
        Login
      </button>
      <button type="button" onClick={logout}>
        Logout
      </button>
    </div>
  );
}

describe('SocketProvider + AuthContext lifecycle integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('connects Socket.IO only when authenticated and disconnects immediately on logout', async () => {
    const user = userEvent.setup();
    const jwt = makeValidJwt();
    authService.loginUser.mockResolvedValueOnce({
      token: jwt,
      user: { _id: 'user-1', name: 'Jane', email: 'jane@example.com' },
    });

    render(
      <MemoryRouter>
        <AuthProvider>
          <SocketProvider>
            <Harness />
          </SocketProvider>
        </AuthProvider>
      </MemoryRouter>
    );

    // Starts unauthenticated -> must NOT connect Socket.IO
    expect(screen.getByTestId('auth-state')).toHaveTextContent('anon');
    expect(socketManager.connect).not.toHaveBeenCalled();

    // Login -> connects with JWT
    await user.click(screen.getByRole('button', { name: 'Login' }));
    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('auth');
    });
    expect(socketManager.connect).toHaveBeenCalledWith(jwt);

    // Logout -> disconnects Socket.IO
    await user.click(screen.getByRole('button', { name: 'Logout' }));
    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('anon');
    });
    expect(socketManager.disconnect).toHaveBeenCalled();
  });

  it('does not connect with an expired stored token on mount', () => {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, makeValidJwt('user-1', -60));

    render(
      <MemoryRouter>
        <AuthProvider>
          <SocketProvider>
            <Harness />
          </SocketProvider>
        </AuthProvider>
      </MemoryRouter>
    );

    expect(screen.getByTestId('auth-state')).toHaveTextContent('anon');
    expect(socketManager.connect).not.toHaveBeenCalled();
  });
});
