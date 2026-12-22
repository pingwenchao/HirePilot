"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ACTIVE_WORKSPACE_STORAGE_KEY,
  WorkspaceSummary,
  getActiveWorkspaceId,
  listWorkspaces,
  setActiveWorkspaceId,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";

interface WorkspaceContextValue {
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string | null;
  activeWorkspace: WorkspaceSummary | null;
  activeRole: "owner" | "member" | "viewer" | string;
  canWrite: boolean;
  loading: boolean;
  workspaceVersion: number;
  selectWorkspace: (id: string | null) => void;
  refreshWorkspaces: () => Promise<WorkspaceSummary[]>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user, loading: authLoading } = useAuth();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [workspaceVersion, setWorkspaceVersion] = useState(0);
  const prevUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const refreshWorkspaces = useCallback(async (): Promise<WorkspaceSummary[]> => {
    if (!isAuthenticated) {
      setWorkspaces([]);
      setActiveIdState(null);
      setActiveWorkspaceId(null);
      setReady(true);
      return [];
    }
    setLoading(true);
    try {
      const list = await listWorkspaces();
      setWorkspaces(list);
      const stored = getActiveWorkspaceId();
      if (stored && list.some((w) => w.id === stored)) {
        setActiveIdState(stored);
      } else if (stored) {
        // Stale or revoked workspace ID in localStorage: clear and trigger active pages to re-fetch
        setActiveIdState(null);
        setActiveWorkspaceId(null);
        setWorkspaceVersion((v) => v + 1);
      } else {
        setActiveIdState(null);
      }
      return list;
    } catch {
      return [];
    } finally {
      setLoading(false);
      setReady(true);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    // Wait until initial /auth/me check completes so refresh/new-tab never wipes localStorage!
    if (authLoading) return;
    const nextUserId = isAuthenticated && user?.id ? user.id : null;
    if (prevUserIdRef.current !== null && prevUserIdRef.current !== nextUserId) {
      setWorkspaceVersion((v) => v + 1);
    }
    prevUserIdRef.current = nextUserId;
    if (nextUserId) {
      setReady(false);
      refreshWorkspaces();
    } else {
      setWorkspaces([]);
      setActiveIdState(null);
      setActiveWorkspaceId(null);
      setReady(true);
    }
  }, [authLoading, isAuthenticated, user?.id, refreshWorkspaces]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVE_WORKSPACE_STORAGE_KEY) {
        const next = getActiveWorkspaceId();
        setActiveIdState(next);
        setWorkspaceVersion((v) => v + 1);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const selectWorkspace = useCallback((id: string | null) => {
    if (id === activeWorkspaceId && getActiveWorkspaceId() === id) {
      return;
    }
    setActiveWorkspaceId(id);
    setActiveIdState(id);
    setWorkspaceVersion((v) => v + 1);
  }, [activeWorkspaceId]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || null,
    [workspaces, activeWorkspaceId]
  );

  const activeRole = activeWorkspace ? activeWorkspace.role : "owner";
  const pendingWorkspaceResolution =
    mounted && (authLoading || (!ready && Boolean(getActiveWorkspaceId())));
  const canWrite =
    !pendingWorkspaceResolution &&
    (!activeWorkspace || activeRole === "owner" || activeRole === "member");

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      activeWorkspaceId: activeWorkspace ? activeWorkspace.id : null,
      activeWorkspace,
      activeRole,
      canWrite,
      loading,
      workspaceVersion,
      selectWorkspace,
      refreshWorkspaces,
    }),
    [
      workspaces,
      activeWorkspace,
      activeRole,
      canWrite,
      loading,
      workspaceVersion,
      selectWorkspace,
      refreshWorkspaces,
    ]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used within WorkspaceProvider");
  }
  return ctx;
}
