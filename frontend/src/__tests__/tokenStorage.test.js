import { describe, expect, it } from 'vitest';
import {
  clearStoredAuthSession,
  decodeJwtPayload,
  getStoredToken,
  getStoredUser,
  isTokenExpired,
  setStoredToken,
  setStoredUser,
  TOKEN_STORAGE_KEY,
  USER_STORAGE_KEY,
} from '../utils/tokenStorage';

function makeFakeJwt(payloadObj) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const json = JSON.stringify(payloadObj);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  const payload = btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.fakesig`;
}

describe('tokenStorage', () => {
  it('stores, reads, and clears auth token and user session in localStorage', () => {
    const token = makeFakeJwt({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 });
    const user = { _id: 'user-1', name: 'Jane Doe', email: 'jane@example.com' };

    setStoredToken(token);
    setStoredUser(user);

    expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBe(token);
    expect(getStoredToken()).toBe(token);
    expect(getStoredUser()).toMatchObject(user);
    expect(JSON.parse(window.localStorage.getItem(USER_STORAGE_KEY))).toMatchObject(user);

    clearStoredAuthSession();
    expect(getStoredToken()).toBeNull();
    expect(getStoredUser()).toBeNull();
  });

  it('decodes JWT payload safely and rejects malformed tokens', () => {
    const validJwt = makeFakeJwt({ sub: 'abc-123', name: 'José' });

    expect(decodeJwtPayload(validJwt)).toEqual({ sub: 'abc-123', name: 'José' });
    expect(decodeJwtPayload('not-a-jwt')).toBeNull();
    expect(decodeJwtPayload(null)).toBeNull();
    expect(decodeJwtPayload('a.invalid_base64!!.c')).toBeNull();
  });

  it('detects expired and missing-subject tokens accurately', () => {
    const nowMs = 1_800_000_000_000;
    const futureToken = makeFakeJwt({ sub: 'user-1', exp: Math.floor(nowMs / 1000) + 600 });
    const expiredToken = makeFakeJwt({ sub: 'user-1', exp: Math.floor(nowMs / 1000) - 10 });
    const noSubToken = makeFakeJwt({ exp: Math.floor(nowMs / 1000) + 600 });

    expect(isTokenExpired(futureToken, nowMs)).toBe(false);
    expect(isTokenExpired(expiredToken, nowMs)).toBe(true);
    expect(isTokenExpired(noSubToken, nowMs)).toBe(true);
    expect(isTokenExpired('bad.token', nowMs)).toBe(true);
  });
});
