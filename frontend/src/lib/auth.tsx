"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/ToastProvider";
import {
  AUTH_TOKEN_STORAGE_KEY,
  ApiError,
  AuthUser,
  authGetMe,
  authLogin,
  authRegister,
  authStartGuest,
  authUpgradeGuest,
  getStoredAuthToken,
  setStoredAuthToken,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  networkError: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (email: string, password: string, name: string) => Promise<AuthUser>;
  startGuest: (locale: "en" | "zh") => Promise<AuthUser>;
  upgradeGuest: (email: string, password: string, name?: string) => Promise<AuthUser>;
  refreshUser: () => Promise<AuthUser | null>;
  retryAuth: () => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  const { t } = useI18n();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [networkError, setNetworkError] = useState(false);
  const lastUnauthToastRef = useRef<number>(0);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    const token = getStoredAuthToken();
    if (!token) {
      setUser(null);
      setNetworkError(false);
      setLoading(false);
      return null;
    }
    try {
      const profile = await authGetMe();
      setUser(profile);
      setNetworkError(false);
      return profile;
    } catch (err) {
      // Only clear credentials on confirmed 401; preserve session across transient network/5xx errors
      if (err instanceof ApiError && err.status === 401) {
        setStoredAuthToken(null);
        setUser(null);
        setNetworkError(false);
      } else {
        setNetworkError(true);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const retryAuth = useCallback(async () => {
    setLoading(true);
    await refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    const onUnauthorized = () => {
      const hadToken = Boolean(getStoredAuthToken());
      setStoredAuthToken(null);
      setUser(null);
      setNetworkError(false);
      const now = Date.now();
      if (hadToken && now - lastUnauthToastRef.current > 4000) {
        lastUnauthToastRef.current = now;
        toast.info(t.sessionExpiredMsg);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_TOKEN_STORAGE_KEY) {
        refreshUser();
      }
    };
    window.addEventListener("hirepilot:unauthorized", onUnauthorized);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("hirepilot:unauthorized", onUnauthorized);
      window.removeEventListener("storage", onStorage);
    };
  }, [refreshUser, t.sessionExpiredMsg, toast]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await authLogin(email, password);
    setStoredAuthToken(res.access_token);
    setNetworkError(false);
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(async (email: string, password: string, name: string) => {
    const res = await authRegister(email, password, name);
    setStoredAuthToken(res.access_token);
    setNetworkError(false);
    setUser(res.user);
    return res.user;
  }, []);

  const startGuest = useCallback(async (locale: "en" | "zh") => {
    const res = await authStartGuest(locale);
    setStoredAuthToken(res.access_token);
    setNetworkError(false);
    setUser(res.user);
    return res.user;
  }, []);

  const upgradeGuest = useCallback(async (email: string, password: string, name?: string) => {
    const res = await authUpgradeGuest(email, password, name);
    setStoredAuthToken(res.access_token);
    setNetworkError(false);
    setUser(res.user);
    return res.user;
  }, []);

  const logout = useCallback(() => {
    setStoredAuthToken(null);
    setNetworkError(false);
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      networkError,
      isAuthenticated: Boolean(user),
      login,
      register,
      startGuest,
      upgradeGuest,
      refreshUser,
      retryAuth,
      logout,
    }),
    [user, loading, networkError, login, register, startGuest, upgradeGuest, refreshUser, retryAuth, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
