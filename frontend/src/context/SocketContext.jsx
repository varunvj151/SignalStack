import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { socketManager } from '../services/socketClient';

export const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { isAuthenticated, token } = useAuth();
  const [socketState, setSocketState] = useState(() => socketManager.getState());
  const [reconnectCount, setReconnectCount] = useState(0);

  useEffect(() => {
    const unsubscribeStatus = socketManager.subscribeStatus(setSocketState);
    const unsubscribeReconnect = socketManager.subscribeReconnect(() => {
      setReconnectCount((count) => count + 1);
    });

    return () => {
      unsubscribeStatus();
      unsubscribeReconnect();
    };
  }, []);

  useEffect(() => {
    if (isAuthenticated && token) {
      socketManager.connect(token);
      return;
    }

    socketManager.disconnect();
  }, [isAuthenticated, token]);

  useEffect(() => {
    return () => {
      socketManager.disconnect();
    };
  }, []);

  const subscribe = useCallback((eventName, handler) => {
    return socketManager.subscribe(eventName, handler);
  }, []);

  const value = useMemo(
    () => ({
      connectionStatus: socketState.status,
      socketError: socketState.error,
      isConnected: socketState.status === 'connected',
      reconnectCount,
      subscribe,
    }),
    [reconnectCount, socketState.error, socketState.status, subscribe]
  );

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within a SocketProvider.');
  }
  return context;
}
