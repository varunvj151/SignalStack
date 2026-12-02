import { describe, expect, it, vi } from 'vitest';
import {
  createApiClient,
  extractApiErrorMessage,
  resolveApiBaseUrl,
} from '../services/apiClient';
import { loginUser, registerUser } from '../services/authService';

describe('apiClient & authService', () => {
  it('normalizes VITE_API_BASE_URL without trailing slashes', () => {
    expect(resolveApiBaseUrl('http://localhost:5000/')).toBe('http://localhost:5000');
    expect(resolveApiBaseUrl('  https://api.signalstack.io///  ')).toBe(
      'https://api.signalstack.io'
    );
    expect(resolveApiBaseUrl('')).toBe('http://localhost:5000');
    expect(resolveApiBaseUrl('/')).toBe('');
  });

  it('attaches Bearer token on outgoing requests and invokes onUnauthorized for protected 401s', async () => {
    const onUnauthorized = vi.fn();
    let currentToken = 'jwt-token-123';

    const client = createApiClient({
      baseURL: 'http://localhost:5000',
      getToken: () => currentToken,
      onUnauthorized,
    });

    const requestHandler = client.interceptors.request.handlers[0].fulfilled;
    const withTokenConfig = requestHandler({ headers: {} });
    expect(withTokenConfig.headers.Authorization).toBe('Bearer jwt-token-123');

    currentToken = null;
    const withoutTokenConfig = requestHandler({ headers: {} });
    expect(withoutTokenConfig.headers.Authorization).toBeUndefined();

    const responseRejected = client.interceptors.response.handlers[0].rejected;

    // 401 on login endpoint must NOT clear session or trigger onUnauthorized.
    await expect(
      responseRejected({
        response: { status: 401 },
        config: { url: '/api/auth/login' },
      })
    ).rejects.toBeDefined();
    expect(onUnauthorized).not.toHaveBeenCalled();

    // 401 on protected endpoint triggers onUnauthorized.
    await expect(
      responseRejected({
        response: { status: 401 },
        config: { url: '/api/projects' },
      })
    ).rejects.toBeDefined();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('calls backend auth endpoints with exact expected payload shapes', async () => {
    const mockClient = {
      post: vi
        .fn()
        .mockResolvedValueOnce({
          data: {
            success: true,
            message: 'Registration successful.',
            data: { user: { _id: 'u-1', name: 'Jane Doe', email: 'jane@example.com' } },
          },
        })
        .mockResolvedValueOnce({
          data: {
            success: true,
            message: 'Login successful.',
            data: {
              token: 'signed.jwt.token',
              user: { _id: 'u-1', name: 'Jane Doe', email: 'jane@example.com' },
            },
          },
        }),
    };

    const regResult = await registerUser(
      { name: ' Jane Doe ', email: ' jane@example.com ', password: 'Password123!' },
      mockClient
    );
    expect(mockClient.post).toHaveBeenNthCalledWith(1, '/api/auth/register', {
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'Password123!',
    });
    expect(regResult.data.user.email).toBe('jane@example.com');

    const loginResult = await loginUser(
      { email: ' jane@example.com ', password: 'Password123!' },
      mockClient
    );
    expect(mockClient.post).toHaveBeenNthCalledWith(2, '/api/auth/login', {
      email: 'jane@example.com',
      password: 'Password123!',
    });
    expect(loginResult).toEqual({
      token: 'signed.jwt.token',
      user: { _id: 'u-1', name: 'Jane Doe', email: 'jane@example.com' },
      message: 'Login successful.',
    });
  });

  it('extracts backend error messages and friendly network errors safely', () => {
    expect(
      extractApiErrorMessage({
        response: { data: { message: 'Invalid email or password' } },
      })
    ).toBe('Invalid email or password');

    expect(extractApiErrorMessage({ request: {} })).toMatch(/Unable to connect to the server/i);
  });
});
