import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { setUnauthorizedHandler } from '../services/apiClient';
import { loginUser, registerUser } from '../services/authService';
import {
  clearStoredAuthSession,
  decodeJwtPayload,
  getStoredToken,
  getStoredUser,
  isTokenExpired,
  setStoredToken,
  setStoredUser,
  TOKEN_STORAGE_KEY,
} from '../utils/tokenStorage';

export const AuthContext = createContext(null);

export function resolveInitialAuthState() {
  const token = getStoredToken();
  if (!token || isTokenExpired(token)) {
    clearStoredAuthSession();
    return { token: null, user: null };
  }

  const storedUser = getStoredUser();
  if (storedUser) {
    return { token, user: storedUser };
  }

  const payload = decodeJwtPayload(token);
  const fallbackUser = payload?.sub ? { _id: payload.sub } : null;
  return { token, user: fallbackUser };
}

export function AuthProvider({ children }) {
  const [authState, setAuthState] = useState(resolveInitialAuthState);

  const logout = useCallback(() => {
    clearStoredAuthSession();
    setAuthState({ token: null, user: null });
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  // Keep auth state synchronized if the token changes in another browser tab.
  useEffect(() => {
    function handleStorageChange(event) {
      if (event.key === null || event.key === TOKEN_STORAGE_KEY) {
        setAuthState(resolveInitialAuthState());
      }
    }

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  const register = useCallback(async ({ name, email, password }) => {
    return registerUser({ name, email, password });
  }, []);

  const login = useCallback(async ({ email, password }) => {
    const result = await loginUser({ email, password });
    setStoredToken(result.token);
    if (result.user) {
      setStoredUser(result.user);
    }
    setAuthState({
      token: result.token,
      user: result.user,
    });
    return result;
  }, []);

  const isAuthenticated = Boolean(authState.token && !isTokenExpired(authState.token));

  const value = useMemo(
    () => ({
      user: isAuthenticated ? authState.user : null,
      token: isAuthenticated ? authState.token : null,
      isAuthenticated,
      register,
      login,
      logout,
    }),
    [authState.token, authState.user, isAuthenticated, login, logout, register]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return context;
}
