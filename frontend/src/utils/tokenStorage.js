// Security Note:
// This learning implementation persists the JWT in browser localStorage so
// sessions survive page reloads. Because any JavaScript executing in the
// origin can read localStorage, it carries XSS risk if untrusted scripts ever
// run in the app. In production deployments, setting the JWT in an HttpOnly,
// Secure, SameSite cookie (paired with CSRF protection) is stronger because
// client-side scripts cannot access the raw token.

export const TOKEN_STORAGE_KEY = 'signalstack_auth_token';
export const USER_STORAGE_KEY = 'signalstack_auth_user';

export function getStoredToken() {
  try {
    const token = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    return typeof token === 'string' && token.trim().length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return;
  }
  try {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or private-mode errors safely.
  }
}

export function clearStoredToken() {
  try {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors safely.
  }
}

export function getStoredUser() {
  try {
    const raw = window.localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function setStoredUser(user) {
  if (!user || typeof user !== 'object') {
    return;
  }
  try {
    const safeUser = {
      _id: user._id ?? null,
      name: user.name ?? '',
      email: user.email ?? '',
      createdAt: user.createdAt ?? null,
      updatedAt: user.updatedAt ?? null,
    };
    window.localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(safeUser));
  } catch {
    // Ignore storage access errors safely.
  }
}

export function clearStoredUser() {
  try {
    window.localStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // Ignore storage access errors safely.
  }
}

export function clearStoredAuthSession() {
  clearStoredToken();
  clearStoredUser();
}

/**
 * Decodes the JWT payload segment strictly for client-side UX inspection
 * (e.g., reading `exp` or `sub` across browser reloads).
 * Never treat decoded claims as verified identity — the Express server verifies
 * the cryptographic HS256 signature on every protected request.
 *
 * @param {string} token
 * @returns {object|null}
 */
export function decodeJwtPayload(token) {
  if (typeof token !== 'string') {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return null;
  }

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const binary = window.atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a token is malformed or past its JWT `exp` timestamp.
 *
 * @param {string|null} token
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isTokenExpired(token, nowMs = Date.now()) {
  const payload = decodeJwtPayload(token);
  if (!payload || typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    return true;
  }

  if (typeof payload.exp === 'number') {
    return payload.exp * 1000 <= nowMs;
  }

  return false;
}
