import axios from 'axios';
import { getStoredToken } from '../utils/tokenStorage';

let unauthorizedHandler = null;

export function resolveApiBaseUrl(rawUrl = import.meta.env?.VITE_API_BASE_URL) {
  if (typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
    return rawUrl.trim().replace(/\/+$/, '');
  }
  return 'http://localhost:5000';
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

export function extractApiErrorMessage(
  error,
  fallbackMessage = 'An unexpected error occurred. Please try again.'
) {
  const status = error?.response?.status;
  const apiMessage = error?.response?.data?.message;
  if (typeof apiMessage === 'string' && apiMessage.trim().length > 0) {
    return apiMessage;
  }

  if (status === 401) {
    return 'Your session is invalid or has expired. Please sign in again.';
  }

  if (status === 403) {
    return 'You do not have permission to perform this action.';
  }

  if (status === 404) {
    return 'Requested resource was not found.';
  }

  if (error && !error.response && error.request) {
    return 'Unable to connect to the server. Please verify the backend is running.';
  }

  if (error instanceof Error && typeof error.message === 'string' && error.message.trim().length > 0 && error.response) {
    return error.message;
  }

  return fallbackMessage;
}

export function createApiClient({
  baseURL = resolveApiBaseUrl(),
  getToken = getStoredToken,
  onUnauthorized = () => unauthorizedHandler?.(),
} = {}) {
  const client = axios.create({
    baseURL,
    timeout: 15000,
    headers: {
      'Content-Type': 'application/json',
    },
  });

  client.interceptors.request.use((config) => {
    const token = getToken();
    if (typeof token === 'string' && token.trim().length > 0) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  client.interceptors.response.use(
    (response) => response,
    (error) => {
      const status = error?.response?.status;
      const requestUrl = error?.config?.url || '';
      const isAuthCredentialEndpoint =
        requestUrl.includes('/api/auth/login') || requestUrl.includes('/api/auth/register');

      if (status === 401 && !isAuthCredentialEndpoint) {
        onUnauthorized();
      }

      return Promise.reject(error);
    }
  );

  return client;
}

export const apiClient = createApiClient();
