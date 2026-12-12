import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  AuthUser,
  BootstrapAdminInput,
  LoginInput,
  PermissionCode,
} from '../../../shared/index.ts';
import { signInWithGooglePopup, signOutFirebaseClient } from '../lib/firebase.ts';
import { apiClient, setInMemoryAccessToken } from '../services/api.ts';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  requiresSetup: boolean;
  firebaseAuthEnabled: boolean;
  bootstrapError: string | null;
  refreshAuth: () => Promise<void>;
  bootstrapAdmin: (input: BootstrapAdminInput) => Promise<void>;
  login: (input: LoginInput) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (permission: PermissionCode) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [requiresSetup, setRequiresSetup] = useState(false);
  const [firebaseAuthEnabled, setFirebaseAuthEnabled] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    setBootstrapError(null);
    try {
      const status = await apiClient.getBootstrapStatus();
      setRequiresSetup(status.requiresSetup);
      setFirebaseAuthEnabled(status.firebaseAuthEnabled);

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

  const loginWithGoogle = useCallback(async () => {
    const idToken = await signInWithGooglePopup();
    const res = await apiClient.firebaseLogin(idToken);
    setInMemoryAccessToken(res.accessToken);
    setUser(res.user);
    setRequiresSetup(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiClient.logout();
    } catch {
      // Clear local state even if session already expired
    }
    await signOutFirebaseClient();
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
        firebaseAuthEnabled,
        bootstrapError,
        refreshAuth,
        bootstrapAdmin,
        login,
        loginWithGoogle,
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
