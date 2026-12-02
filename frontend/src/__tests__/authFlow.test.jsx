import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { AuthProvider } from '../context/AuthContext';
import * as authService from '../services/authService';
import * as projectService from '../services/projectService';
import { TOKEN_STORAGE_KEY, USER_STORAGE_KEY } from '../utils/tokenStorage';

vi.mock('../services/authService');
vi.mock('../services/projectService');
vi.mock('../services/socketClient', () => ({
  SOCKET_EVENTS: {
    CHECK_COMPLETED: 'monitor:check-completed',
    INCIDENT_OPENED: 'incident:opened',
    INCIDENT_RESOLVED: 'incident:resolved',
  },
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
}));

function makeValidJwt(sub = '507f1f77bcf86cd799439011', expOffsetSec = 3600) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const payload = btoa(
    JSON.stringify({
      sub,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
    })
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.testsignature`;
}

function renderApp(initialEntries = ['/login']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>
  );
}

describe('Authentication UI & Protected Routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    projectService.listProjects.mockResolvedValue([]);
    projectService.fetchProjectOverviewSnapshot.mockResolvedValue({
      latestCheck: null,
      openIncident: null,
      partialError: null,
    });
  });

  it('redirects unauthenticated users from /dashboard to /login', () => {
    renderApp(['/dashboard']);

    expect(screen.getByRole('heading', { name: /Sign in to SignalStack/i })).toBeInTheDocument();
  });

  it('registers a user successfully and redirects to /login with a confirmation banner', async () => {
    const user = userEvent.setup();
    authService.registerUser.mockResolvedValueOnce({
      success: true,
      message: 'Registration successful.',
      data: {
        user: { _id: 'u-1', name: 'Jane Doe', email: 'jane@example.com' },
      },
    });

    renderApp(['/register']);

    await user.type(screen.getByLabelText(/^Name$/i), 'Jane Doe');
    await user.type(screen.getByLabelText(/^Email$/i), 'jane@example.com');
    await user.type(screen.getByLabelText(/^Password$/i), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /Create account/i }));

    await waitFor(() => {
      expect(authService.registerUser).toHaveBeenCalledWith({
        name: 'Jane Doe',
        email: 'jane@example.com',
        password: 'StrongPass123!',
      });
    });

    expect(
      await screen.findByText(/Account created successfully\. Please sign in/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Sign in to SignalStack/i })).toBeInTheDocument();
  });

  it('displays server errors on registration or login failure', async () => {
    const user = userEvent.setup();
    authService.loginUser.mockRejectedValueOnce({
      response: { data: { message: 'Invalid email or password' } },
    });

    renderApp(['/login']);

    await user.type(screen.getByLabelText(/^Email$/i), 'jane@example.com');
    await user.type(screen.getByLabelText(/^Password$/i), 'WrongPassword!');
    await user.click(screen.getByRole('button', { name: /Sign in/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('logs in, persists JWT in localStorage, navigates to /dashboard, and logs out cleanly', async () => {
    const user = userEvent.setup();
    const fakeToken = makeValidJwt();
    const fakeUser = {
      _id: '507f1f77bcf86cd799439011',
      name: 'Jane Doe',
      email: 'jane@example.com',
    };

    authService.loginUser.mockResolvedValueOnce({
      token: fakeToken,
      user: fakeUser,
      message: 'Login successful.',
    });

    renderApp(['/login']);

    await user.type(screen.getByLabelText(/^Email$/i), 'jane@example.com');
    await user.type(screen.getByLabelText(/^Password$/i), 'StrongPass123!');
    await user.click(screen.getByRole('button', { name: /Sign in/i }));

    expect(await screen.findByRole('heading', { name: /Monitoring Dashboard/i })).toBeInTheDocument();
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(fakeToken);
    expect(JSON.parse(window.localStorage.getItem(USER_STORAGE_KEY))).toMatchObject(fakeUser);

    await user.click(screen.getAllByRole('button', { name: /Sign out/i })[0]);

    expect(await screen.findByRole('heading', { name: /Sign in to SignalStack/i })).toBeInTheDocument();
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(USER_STORAGE_KEY)).toBeNull();
  });

  it('preserves login session across reloads when a valid non-expired token is in localStorage', async () => {
    const validToken = makeValidJwt();
    window.localStorage.setItem(TOKEN_STORAGE_KEY, validToken);
    window.localStorage.setItem(
      USER_STORAGE_KEY,
      JSON.stringify({ _id: '507f1f77bcf86cd799439011', name: 'Jane Doe', email: 'jane@example.com' })
    );

    renderApp(['/dashboard']);

    expect(await screen.findByRole('heading', { name: /Monitoring Dashboard/i })).toBeInTheDocument();
    expect(screen.getByText('jane@example.com')).toBeInTheDocument();
  });

  it('clears an expired stored token on reload and redirects to /login', () => {
    const expiredToken = makeValidJwt('507f1f77bcf86cd799439011', -60);
    window.localStorage.setItem(TOKEN_STORAGE_KEY, expiredToken);

    renderApp(['/dashboard']);

    expect(screen.getByRole('heading', { name: /Sign in to SignalStack/i })).toBeInTheDocument();
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
  });
});
