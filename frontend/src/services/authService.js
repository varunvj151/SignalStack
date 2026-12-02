import { apiClient } from './apiClient';

/**
 * Registers a new user via `POST /api/auth/register`.
 * Backend returns `{ success, message, data: { user } }` (without a JWT).
 */
export async function registerUser({ name, email, password }, client = apiClient) {
  const response = await client.post('/api/auth/register', {
    name: name.trim(),
    email: email.trim(),
    password,
  });

  return response.data;
}

/**
 * Authenticates an existing user via `POST /api/auth/login`.
 * Backend returns `{ success, message, data: { token, user } }`.
 */
export async function loginUser({ email, password }, client = apiClient) {
  const response = await client.post('/api/auth/login', {
    email: email.trim(),
    password,
  });

  const payload = response.data?.data;
  if (!payload || typeof payload.token !== 'string' || payload.token.trim().length === 0) {
    throw new Error('Authentication response did not include a valid token.');
  }

  return {
    token: payload.token,
    user: payload.user || null,
    message: response.data?.message || 'Login successful.',
  };
}
