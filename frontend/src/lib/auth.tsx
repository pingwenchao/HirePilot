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
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (email: string, password: string, name: string) => Promise<AuthUser>;
  startGuest: (locale: "en" | "zh") => Promise<AuthUser>;
  upgradeGuest: (email: string, password: string, name?: string) => Promise<AuthUser>;
  refreshUser: () => Promise<AuthUser | null>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { toast } = useToast();
  const { t } = useI18n();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const lastUnauthToastRef = useRef<number>(0);

  const refreshUser = useCallback(async (): Promise<AuthUser | null> => {
    const token = getStoredAuthToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return null;
    }
    try {
      const profile = await authGetMe();
      setUser(profile);
      return profile;
    } catch (err) {
      // Only clear credentials on confirmed 401; preserve session across transient network/5xx errors
      if (err instanceof ApiError && err.status === 401) {
        setStoredAuthToken(null);
        setUser(null);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    const onUnauthorized = () => {
      const hadToken = Boolean(getStoredAuthToken());
      setStoredAuthToken(null);
      setUser(null);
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
    setUser(res.user);
    return res.user;
  }, []);

  const register = useCallback(async (email: string, password: string, name: string) => {
    const res = await authRegister(email, password, name);
    setStoredAuthToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const startGuest = useCallback(async (locale: "en" | "zh") => {
    const res = await authStartGuest(locale);
    setStoredAuthToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const upgradeGuest = useCallback(async (email: string, password: string, name?: string) => {
    const res = await authUpgradeGuest(email, password, name);
    setStoredAuthToken(res.access_token);
    setUser(res.user);
    return res.user;
  }, []);

  const logout = useCallback(() => {
    setStoredAuthToken(null);
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isAuthenticated: Boolean(user),
      login,
      register,
      startGuest,
      upgradeGuest,
      refreshUser,
      logout,
    }),
    [user, loading, login, register, startGuest, upgradeGuest, refreshUser, logout]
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
