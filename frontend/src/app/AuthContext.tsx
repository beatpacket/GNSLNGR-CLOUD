import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  AuthUser,
  BootstrapAdminInput,
  LoginInput,
  PermissionCode,
} from '../../../shared/index.ts';
import { apiClient, setInMemoryAccessToken } from '../services/api.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  requiresSetup: boolean;
  bootstrapError: string | null;
  refreshAuth: () => Promise<void>;
  bootstrapAdmin: (input: BootstrapAdminInput) => Promise<void>;
  login: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (permission: PermissionCode) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [requiresSetup, setRequiresSetup] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    setBootstrapError(null);
    try {
      const status = await apiClient.getBootstrapStatus();
      setRequiresSetup(status.requiresSetup);

      if (status.requiresSetup) {
        setUser(null);
        setInMemoryAccessToken(null);
        return;
      }

      try {
        const me = await apiClient.getMe();
        setUser(me.user);
      } catch {
        setUser(null);
      }
    } catch (error) {
      setBootstrapError(
        error instanceof Error ? error.message : 'Не удалось подключиться к серверу ERP',
      );
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const bootstrapAdmin = useCallback(async (input: BootstrapAdminInput) => {
    const res = await apiClient.bootstrapAdmin(input);
    setInMemoryAccessToken(res.accessToken);
    setUser(res.user);
    setRequiresSetup(false);
  }, []);

  const login = useCallback(async (input: LoginInput) => {
    const res = await apiClient.login(input);
    setInMemoryAccessToken(res.accessToken);
    setUser(res.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiClient.logout();
    } catch {
      // Clear local state even if session already expired
    }
    setInMemoryAccessToken(null);
    setUser(null);
  }, []);

  const hasPermission = useCallback(
    (permission: PermissionCode) => {
      if (!user) return false;
      return user.permissions.includes(permission);
    },
    [user],
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        requiresSetup,
        bootstrapError,
        refreshAuth,
        bootstrapAdmin,
        login,
        logout,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
