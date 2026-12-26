"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  KeyRound,
  Languages,
  LogOut,
  Moon,
  Plus,
  Settings,
  Sun,
  UserPlus,
} from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { BrandLogo } from "@/components/BrandLogo";
import { WorkspaceModal } from "@/components/WorkspaceModal";
import { API_BASE, getSystemHealth } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

export function AppHeader() {
  const pathname = usePathname();
  const { t, toggleLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { user, isAuthenticated, logout } = useAuth();
  const {
    workspaces,
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    selectWorkspace,
  } = useWorkspace();

  const [sysState, setSysState] = useState<"ok-mock" | "ok-live" | "offline" | "checking">("checking");
  const [menuOpen, setMenuOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"profile" | "byok" | "quota">("profile");
  const [wsModalOpen, setWsModalOpen] = useState(false);
  const [wsModalMode, setWsModalMode] = useState<"create" | "join" | "settings">("create");
  const [wsModalTab, setWsModalTab] = useState<"members" | "byok" | "general">("members");
  const menuRef = useRef<HTMLDivElement | null>(null);
  const wsDesktopRef = useRef<HTMLDivElement | null>(null);
  const wsMobileRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    async function probe() {
      try {
        const health = await getSystemHealth();
        if (!active) return;
        if (health?.status === "ok") {
          setSysState(health?.llm_mock_mode === false ? "ok-live" : "ok-mock");
        } else {
          setSysState("offline");
        }
      } catch {
        if (active) setSysState("offline");
      }
    }
    probe();
    const timer = window.setInterval(probe, 30000);
    const onVisible = () => {
      if (document.visibilityState === "visible") probe();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      const clickedInsideDesktopWs =
        wsDesktopRef.current && wsDesktopRef.current.contains(e.target as Node);
      const clickedInsideMobileWs =
        wsMobileRef.current && wsMobileRef.current.contains(e.target as Node);
      if (!clickedInsideDesktopWs && !clickedInsideMobileWs) {
        setWsMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setWsMenuOpen(false);
      }
    };
    const onOpenSettings = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: "profile" | "byok" | "quota" }>).detail;
      setSettingsTab(detail?.tab || "byok");
      setSettingsOpen(true);
      setMenuOpen(false);
    };
    const onOpenWorkspace = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          mode?: "create" | "join" | "settings";
          tab?: "members" | "byok" | "general";
        }>
      ).detail;
      setWsModalMode(detail?.mode || "create");
      setWsModalTab(detail?.tab || "members");
      setWsModalOpen(true);
      setWsMenuOpen(false);
    };
    window.addEventListener("mousedown", onClickOutside);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("hirepilot:open-settings", onOpenSettings);
    window.addEventListener("hirepilot:open-workspace", onOpenWorkspace);
    return () => {
      window.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("hirepilot:open-settings", onOpenSettings);
      window.removeEventListener("hirepilot:open-workspace", onOpenWorkspace);
    };
  }, []);

  const navItems = [
    {
      href: "/",
      label: t.navScreening,
      active: pathname === "/" || pathname.startsWith("/batches"),
    },
    {
      href: "/candidates",
      label: t.navTalentPool,
      active: pathname.startsWith("/candidates"),
    },
    {
      href: "/knowledge",
      label: t.navKnowledge,
      active: pathname.startsWith("/knowledge"),
    },
    {
      href: "/analytics",
      label: t.navAnalytics,
      active: pathname.startsWith("/analytics"),
    },
  ];

  const isShareRoute = pathname.startsWith("/share") || pathname.startsWith("/interview");
  const showNav = isAuthenticated && !isShareRoute;
  const initials = (user?.name || "U").slice(0, 1).toUpperCase();

  const openQuotaTarget = () => {
    if (activeWorkspace?.byok_enabled && activeWorkspace) {
      setWsModalMode("settings");
      setWsModalTab("byok");
      setWsModalOpen(true);
    } else if (user?.role === "guest") {
      setSettingsTab("profile");
      setSettingsOpen(true);
    } else {
      setSettingsTab("byok");
      setSettingsOpen(true);
    }
  };

  const quotaSummary = (() => {
    if (!user) return null;
    const q = user.quota;
    const teamByok = Boolean(activeWorkspace?.byok_enabled);
    const byokUnlocked = teamByok || Boolean(q?.byok_unlocked);
    const limit = q?.free_resumes_limit ?? 20;
    const used = q?.free_resumes_used ?? 0;
    const left = Math.max(0, limit - used);
    const low = !byokUnlocked && left <= 2;
    const label = teamByok
      ? t.wsHeaderTeamByok
      : byokUnlocked
        ? t.headerQuotaByok
        : t.headerQuotaFree(left, limit);
    return { teamByok, byokUnlocked, low, label };
  })();

  const renderWorkspaceDropdown = (alignRight = false) =>
    wsMenuOpen ? (
      <div
        className={`absolute ${
          alignRight ? "right-0" : "left-0"
        } z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-1.5 shadow-popover`}
      >
        <button
          type="button"
          onClick={() => {
            selectWorkspace(null);
            setWsMenuOpen(false);
          }}
          className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
        >
          <span className="inline-flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-[var(--hp-text-tertiary)]" />
            <span>{t.wsPersonal}</span>
          </span>
          {!activeWorkspaceId && (
            <Check className="h-3.5 w-3.5 text-[var(--hp-accent)]" />
          )}
        </button>

        {workspaces.length > 0 && (
          <div className="mt-1 border-t border-[var(--hp-border-subtle)] pt-1">
            <div className="px-3 py-1 font-mono text-[13px] font-medium uppercase tracking-[0.06em] text-[var(--hp-text-tertiary)]">
              {t.wsMenuHeader}
            </div>
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                type="button"
                onClick={() => {
                  selectWorkspace(ws.id);
                  setWsMenuOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--hp-accent)]" />
                  <span className="truncate">{ws.name}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <span className="rounded-md bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-text-secondary)]">
                    {ws.role === "owner"
                      ? t.wsRoleOwner
                      : ws.role === "viewer"
                        ? t.wsRoleViewer
                        : t.wsRoleMember}
                  </span>
                  {activeWorkspaceId === ws.id && (
                    <Check className="h-3.5 w-3.5 text-[var(--hp-accent)]" />
                  )}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="mt-1 space-y-0.5 border-t border-[var(--hp-border-subtle)] pt-1">
          {activeWorkspace && (
            <button
              type="button"
              onClick={() => {
                setWsMenuOpen(false);
                setWsModalMode("settings");
                setWsModalTab("members");
                setWsModalOpen(true);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
            >
              <Settings className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
              <span>
                {t.wsSettingsBtn} (
                {activeRole === "owner"
                  ? t.wsRoleOwner
                  : activeRole === "viewer"
                    ? t.wsRoleViewer
                    : t.wsRoleMember}
                )
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setWsMenuOpen(false);
              setWsModalMode("create");
              setWsModalOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--hp-accent)]" />
            <span>{t.wsCreateBtn}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setWsMenuOpen(false);
              setWsModalMode("join");
              setWsModalOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
          >
            <UserPlus className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
            <span>{t.wsJoinBtn}</span>
          </button>
        </div>
      </div>
    ) : null;

  return (
    <>
      <header className="sticky top-0 z-40 min-h-14 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/90 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-[1232px] items-center justify-between gap-2 px-4 sm:gap-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Link href="/" className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <BrandLogo className="h-[26px] w-[26px]" />
              <span className="whitespace-nowrap text-[14px] font-semibold leading-none tracking-[-0.02em] text-[var(--hp-text-primary)]">
                {t.brandName}
              </span>
              {!isAuthenticated && (
                <span className="hidden rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 font-mono text-[13px] font-medium tracking-[0.06em] text-[var(--hp-text-tertiary)] sm:inline-flex">
                  WORKBENCH
                </span>
              )}
            </Link>

            {showNav && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden select-none text-[13px] text-[var(--hp-border-strong)] sm:inline"
                >
                  /
                </span>
                <div ref={wsDesktopRef} className="relative hidden min-w-0 sm:block">
                  <button
                    type="button"
                    aria-label={t.wsSwitchLabel}
                    aria-expanded={wsMenuOpen}
                    onClick={() => setWsMenuOpen((prev) => !prev)}
                    className="inline-flex h-8 max-w-[168px] items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:border-[var(--hp-border-strong)]"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        activeWorkspace ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-text-tertiary)]"
                      }`}
                    />
                    <span className="truncate">
                      {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hp-text-tertiary)]" />
                  </button>
                  {renderWorkspaceDropdown(false)}
                </div>

                <nav className="ml-1.5 hidden items-center gap-1 md:flex">
                  {navItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`inline-flex h-8 items-center whitespace-nowrap rounded-lg px-2.5 text-[13px] leading-[1.4] transition ${
                        item.active
                          ? "bg-[var(--hp-bg-subtle)] font-semibold text-[var(--hp-text-primary)]"
                          : "font-medium text-[var(--hp-text-secondary)] hover:bg-[var(--hp-bg-subtle)]/60 hover:text-[var(--hp-text-primary)]"
                      }`}
                    >
                      {item.label}
                    </Link>
                  ))}
                </nav>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {!isAuthenticated && sysState === "offline" && (
              <span
                title={t.statusOffline}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--hp-danger-fg)]/20 bg-[var(--hp-danger-bg)] px-2.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-danger-fg)]"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--hp-danger-fg)]" />
                <span className="hidden sm:inline">{t.statusOffline}</span>
              </span>
            )}

            {isAuthenticated && user && quotaSummary && (
              <button
                type="button"
                onClick={openQuotaTarget}
                className={`hidden h-8 items-center gap-1.5 rounded-full border px-2.5 font-mono text-[13px] font-medium leading-[1.4] transition sm:inline-flex ${
                  quotaSummary.teamByok
                    ? "border-[var(--hp-accent)]/25 bg-[var(--hp-accent-soft)] text-[var(--hp-accent)] hover:opacity-90"
                    : quotaSummary.byokUnlocked
                      ? "border-[var(--hp-success-fg)]/20 bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)] hover:opacity-90"
                      : quotaSummary.low
                        ? "border-[var(--hp-warn-fg)]/25 bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)] hover:opacity-90"
                        : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)] hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    quotaSummary.teamByok
                      ? "bg-[var(--hp-accent)]"
                      : quotaSummary.byokUnlocked
                        ? "bg-[var(--hp-success-fg)]"
                        : quotaSummary.low
                          ? "bg-[var(--hp-warn-fg)]"
                          : "bg-[var(--hp-text-tertiary)]"
                  }`}
                />
                <span className="tabular-nums whitespace-nowrap">{quotaSummary.label}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleLocale}
              aria-label={t.switchLangTitle}
              title={t.switchLangTitle}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)] sm:min-w-[58px] sm:px-2.5"
            >
              <Languages className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)]" />
              <span className="whitespace-nowrap">{t.switchLangBtn}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              title={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            {isAuthenticated && user && (
              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] pl-1 pr-2 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:border-[var(--hp-border-strong)] hover:bg-[var(--hp-bg-subtle)]"
                >
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--hp-action-bg)] font-mono text-[13px] font-semibold text-[var(--hp-action-fg)]">
                    {initials}
                  </span>
                  <span className="hidden max-w-[96px] truncate sm:inline">{user.name}</span>
                  {user.role === "guest" && (
                    <span className="hidden rounded-md bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 text-[13px] text-[var(--hp-text-secondary)] sm:inline">
                      {t.guestTag}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hp-text-tertiary)]" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-1.5 shadow-popover">
                    <div className="border-b border-[var(--hp-border-subtle)] px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold leading-[1.4] text-[var(--hp-text-primary)]">
                          {user.name}
                        </span>
                        {user.preferences.byok_enabled ? (
                          <span className="shrink-0 rounded-full bg-[var(--hp-success-bg)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-success-fg)]">
                            {t.byokActiveTag}
                          </span>
                        ) : user.role === "guest" ? (
                          <span className="shrink-0 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                            {t.guestTag}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
                        {user.email || t.guestTag}
                      </div>
                      {sysState !== "checking" && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              sysState === "offline"
                                ? "bg-[var(--hp-danger-fg)]"
                                : quotaSummary?.byokUnlocked || sysState === "ok-live"
                                  ? "bg-[var(--hp-success-fg)]"
                                  : "bg-[var(--hp-accent)]"
                            }`}
                          />
                          <span>
                            {sysState === "offline"
                              ? t.statusOffline
                              : quotaSummary?.teamByok
                                ? t.modeWorkspaceByok
                                : quotaSummary?.byokUnlocked
                                  ? t.modePersonalByok
                                  : sysState === "ok-live"
                                    ? t.statusLive
                                    : t.statusMock}
                          </span>
                        </div>
                      )}
                    </div>

                    {quotaSummary && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          openQuotaTarget();
                        }}
                        className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left font-mono text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                      >
                        <span className="inline-flex items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                          <span className="tabular-nums">{quotaSummary.label}</span>
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setSettingsTab("profile");
                        setSettingsOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                    >
                      <Settings className="h-4 w-4 text-[var(--hp-text-tertiary)]" />
                      <span>{t.navAccountSettings}</span>
                    </button>

                    <a
                      href={`${API_BASE}/docs`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[13px] leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ArrowUpRight className="h-4 w-4 text-[var(--hp-text-tertiary)]" />
                        <span>{t.navApiDocs}</span>
                      </span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        logout();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] leading-[1.4] text-[var(--hp-danger-fg)] transition hover:bg-[var(--hp-danger-bg)]"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>{t.navSignOut}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Compact mobile sub-bar: Workspace Switcher (left, < sm) + scrollable Nav Tabs */}
        {showNav && (
          <div className="flex items-center gap-2 border-t border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/95 px-4 py-1.5 md:hidden">
            <div ref={wsMobileRef} className="relative shrink-0 sm:hidden">
              <button
                type="button"
                aria-label={t.wsSwitchLabel}
                aria-expanded={wsMenuOpen}
                onClick={() => setWsMenuOpen((prev) => !prev)}
                className="inline-flex h-7 max-w-[116px] items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)]"
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    activeWorkspace ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-text-tertiary)]"
                  }`}
                />
                <span className="truncate">
                  {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--hp-text-tertiary)]" />
              </button>
              {renderWorkspaceDropdown(false)}
            </div>
            <span
              aria-hidden="true"
              className="h-4 w-px shrink-0 bg-[var(--hp-border-subtle)] sm:hidden"
            />
            <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[13px] leading-[1.4] transition ${
                    item.active
                      ? "bg-[var(--hp-bg-subtle)] font-semibold text-[var(--hp-text-primary)]"
                      : "text-[var(--hp-text-secondary)]"
                  }`}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
        )}
      </header>

      <AccountSettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
      />

      <WorkspaceModal
        open={wsModalOpen}
        mode={wsModalMode}
        initialTab={wsModalTab}
        onClose={() => setWsModalOpen(false)}
      />
    </>
  );
}
