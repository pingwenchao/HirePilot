"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  KeyRound,
  Languages,
  LayoutGrid,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { BrandLogo } from "@/components/BrandLogo";
import { CommandPalette } from "@/components/CommandPalette";
import { WorkspaceModal } from "@/components/WorkspaceModal";
import { API_BASE, getSystemHealth } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { locale, t, toggleLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const { user, isAuthenticated, logout } = useAuth();
  const {
    workspaces,
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    canWrite,
    selectWorkspace,
  } = useWorkspace();

  const [sysState, setSysState] = useState<"ok-mock" | "ok-live" | "offline" | "checking">("checking");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"profile" | "byok" | "quota">("profile");
  const [wsModalOpen, setWsModalOpen] = useState(false);
  const [wsModalMode, setWsModalMode] = useState<"create" | "join" | "settings">("create");
  const [wsModalTab, setWsModalTab] = useState<"members" | "byok" | "general">("members");

  const wsRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);

  const isStandalonePublic =
    pathname.startsWith("/share") ||
    pathname.startsWith("/interview") ||
    pathname.startsWith("/join") ||
    pathname.startsWith("/apply");

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!isAuthenticated) return;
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
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (wsRef.current && !wsRef.current.contains(e.target as Node)) {
        setWsMenuOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setWsMenuOpen(false);
        setProfileMenuOpen(false);
        setDrawerOpen(false);
      }
    };
    const onOpenSettings = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: "profile" | "byok" | "quota" }>).detail;
      setSettingsTab(detail?.tab || "byok");
      setSettingsOpen(true);
      setProfileMenuOpen(false);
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

  // Public standalone share / interview / join routes
  if (isStandalonePublic) {
    return (
      <div className="min-h-screen bg-[var(--hp-bg-canvas)]">
        <header className="sticky top-0 z-40 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/85 backdrop-blur-xl">
          <div className="mx-auto flex h-14 max-w-[1232px] items-center justify-between gap-3 px-4 sm:px-8">
            <Link href="/" className="flex shrink-0 items-center gap-2.5">
              <BrandLogo className="h-[26px] w-[26px]" />
              <span className="text-[14px] font-semibold leading-none tracking-[-0.02em] text-[var(--hp-text-primary)]">
                {t.brandName}
              </span>
            </Link>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleLocale}
                aria-label={t.switchLangTitle}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2.5 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
              >
                <Languages className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                <span>{t.switchLangBtn}</span>
              </button>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1232px] px-4 py-7 sm:px-8 sm:py-9">{children}</main>
      </div>
    );
  }

  // Unauthenticated routes render full-bleed so LandingPage owns the viewport
  if (!isAuthenticated || !user) {
    return <>{children}</>;
  }

  const navItems = [
    {
      href: "/",
      label: t.navScreening,
      icon: LayoutGrid,
      active: pathname === "/" || pathname.startsWith("/batches"),
    },
    {
      href: "/candidates",
      label: t.navTalentPool,
      icon: Users,
      active: pathname.startsWith("/candidates"),
    },
    {
      href: "/knowledge",
      label: t.navKnowledge,
      icon: BookOpen,
      active: pathname.startsWith("/knowledge"),
    },
    {
      href: "/analytics",
      label: t.navAnalytics,
      icon: BarChart3,
      active: pathname.startsWith("/analytics"),
    },
  ];

  const initials = (user.name || "U").slice(0, 1).toUpperCase();

  const quotaSummary = (() => {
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
    const pct = byokUnlocked ? 100 : limit > 0 ? Math.min(100, Math.round((left / limit) * 100)) : 0;
    return { teamByok, byokUnlocked, low, label, left, limit, pct };
  })();

  const openQuotaTarget = () => {
    setDrawerOpen(false);
    if (activeWorkspace?.byok_enabled && activeWorkspace) {
      setWsModalMode("settings");
      setWsModalTab("byok");
      setWsModalOpen(true);
    } else if (user.role === "guest") {
      setSettingsTab("profile");
      setSettingsOpen(true);
    } else {
      setSettingsTab("byok");
      setSettingsOpen(true);
    }
  };

  const handleNewBatchClick = () => {
    setDrawerOpen(false);
    if (pathname === "/") {
      window.dispatchEvent(new CustomEvent("hirepilot:open-new-batch"));
    } else {
      router.push("/?new=1");
    }
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col justify-between p-3.5">
      {/* Top section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between px-1.5 pt-0.5">
          <Link href="/" onClick={() => setDrawerOpen(false)} className="flex items-center gap-2.5">
            <BrandLogo className="h-7 w-7" />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
              {t.brandName}
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-secondary)] hover:bg-[var(--hp-bg-subtle)] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Workspace Switcher */}
        <div ref={wsRef} className="relative">
          <button
            type="button"
            aria-label={t.wsSwitchLabel}
            aria-expanded={wsMenuOpen}
            onClick={() => setWsMenuOpen((prev) => !prev)}
            className="flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:border-[var(--hp-border-strong)]"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  activeWorkspace ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-text-tertiary)]"
                }`}
              />
              <span className="truncate">
                {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
              </span>
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)]" />
          </button>

          {wsMenuOpen && (
            <div className="absolute left-0 right-0 z-50 mt-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-1.5 shadow-popover">
              <button
                type="button"
                onClick={() => {
                  selectWorkspace(null);
                  setWsMenuOpen(false);
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <span className="inline-flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[var(--hp-text-tertiary)]" />
                  <span>{t.wsPersonal}</span>
                </span>
                {!activeWorkspaceId && <Check className="h-3.5 w-3.5 text-[var(--hp-accent)]" />}
              </button>

              {workspaces.length > 0 && (
                <div className="mt-1 border-t border-[var(--hp-border-subtle)] pt-1">
                  <div className="px-2.5 py-1 text-[13px] font-medium text-[var(--hp-text-tertiary)]">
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
                      className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--hp-accent)]" />
                        <span className="truncate">{ws.name}</span>
                      </span>
                      {activeWorkspaceId === ws.id && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--hp-accent)]" />
                      )}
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
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                  >
                    <Settings className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                    <span className="truncate">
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
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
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
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                >
                  <UserPlus className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                  <span>{t.wsJoinBtn}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Global Cmd+K Search Trigger */}
        <button
          type="button"
          onClick={() => {
            setDrawerOpen(false);
            window.dispatchEvent(new CustomEvent("hirepilot:open-command-palette"));
          }}
          className="flex h-9 w-full items-center justify-between gap-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-tertiary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{locale === "zh" ? "智能搜人..." : "Search talent..."}</span>
          </span>
          <span className="shrink-0 rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
            ⌘K
          </span>
        </button>

        {/* Primary Action CTA */}
        {canWrite && (
          <button
            type="button"
            onClick={handleNewBatchClick}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--hp-accent)] px-3 text-[13px] font-semibold text-white shadow-sm transition hover:opacity-90"
          >
            <Plus className="h-4 w-4" />
            <span>{t.newBatchBtn}</span>
          </button>
        )}

        {/* Navigation Links */}
        <nav className="space-y-0.5 pt-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setDrawerOpen(false)}
                className={`flex h-9 items-center gap-2.5 rounded-xl px-3 text-[13px] transition ${
                  item.active
                    ? "bg-[var(--hp-bg-subtle)] font-semibold text-[var(--hp-text-primary)]"
                    : "font-medium text-[var(--hp-text-secondary)] hover:bg-[var(--hp-bg-subtle)]/60 hover:text-[var(--hp-text-primary)]"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    item.active ? "text-[var(--hp-accent)]" : "text-[var(--hp-text-tertiary)]"
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Bottom section */}
      <div className="space-y-3 pt-4">
        {/* Quota / BYOK Card */}
        <button
          type="button"
          onClick={openQuotaTarget}
          className="block w-full rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3 text-left transition hover:border-[var(--hp-border-strong)]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--hp-text-primary)]">
              <KeyRound
                className={`h-3.5 w-3.5 shrink-0 ${
                  quotaSummary.byokUnlocked
                    ? "text-[var(--hp-accent)]"
                    : quotaSummary.low
                      ? "text-[var(--hp-warn-fg)]"
                      : "text-[var(--hp-text-tertiary)]"
                }`}
              />
              <span className="truncate tabular-nums">{quotaSummary.label}</span>
            </span>
            {sysState === "offline" && (
              <span
                title={t.statusOffline}
                className="h-2 w-2 shrink-0 rounded-full bg-[var(--hp-danger-fg)]"
              />
            )}
          </div>
          {!quotaSummary.byokUnlocked && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
              <div
                className={`h-full rounded-full transition-all ${
                  quotaSummary.low ? "bg-[var(--hp-warn-fg)]" : "bg-[var(--hp-accent)]"
                }`}
                style={{ width: `${quotaSummary.pct}%` }}
              />
            </div>
          )}
        </button>

        {/* Utility Row: Lang & Theme */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={toggleLocale}
            aria-label={t.switchLangTitle}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
          >
            <Languages className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
            <span>{t.switchLangBtn}</span>
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)]"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>
              {locale === "zh"
                ? theme === "dark"
                  ? "浅色"
                  : "深色"
                : theme === "dark"
                  ? "Light"
                  : "Dark"}
            </span>
          </button>
        </div>

        {/* Profile Menu */}
        <div ref={profileRef} className="relative border-t border-[var(--hp-border-subtle)] pt-2.5">
          <button
            type="button"
            onClick={() => setProfileMenuOpen((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left transition hover:bg-[var(--hp-bg-subtle)]"
          >
            <span className="inline-flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--hp-action-bg)] text-[13px] font-semibold text-[var(--hp-action-fg)]">
                {initials}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-semibold text-[var(--hp-text-primary)]">
                  {user.name}
                </span>
                <span className="block truncate text-[13px] text-[var(--hp-text-tertiary)]">
                  {user.role === "guest" ? t.guestTag : user.email}
                </span>
              </span>
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)]" />
          </button>

          {profileMenuOpen && (
            <div className="absolute bottom-full left-0 right-0 z-50 mb-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-1.5 shadow-popover">
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setSettingsTab("profile");
                  setSettingsOpen(true);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <Settings className="h-4 w-4 text-[var(--hp-text-tertiary)]" />
                <span>{t.navAccountSettings}</span>
              </button>

              <a
                href={`${API_BASE}/docs`}
                target="_blank"
                rel="noreferrer"
                onClick={() => setProfileMenuOpen(false)}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <span className="inline-flex items-center gap-2">
                  <ArrowUpRight className="h-4 w-4 text-[var(--hp-text-tertiary)]" />
                  <span>{t.navApiDocs}</span>
                </span>
              </a>

              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  logout();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] text-[var(--hp-danger-fg)] transition hover:bg-[var(--hp-danger-bg)]"
              >
                <LogOut className="h-4 w-4" />
                <span>{t.navSignOut}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[var(--hp-bg-canvas)] lg:flex">
      {/* Desktop Fixed Left Sidebar */}
      <aside className="hidden lg:sticky lg:top-0 lg:block lg:h-screen lg:w-[244px] lg:shrink-0 lg:border-r lg:border-[var(--hp-border-subtle)] lg:bg-[var(--hp-bg-surface)]">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Top Header */}
      <div className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/90 px-4 backdrop-blur-xl lg:hidden">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label="Open navigation"
            onClick={() => setDrawerOpen(true)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]"
          >
            <Menu className="h-4 w-4" />
          </button>
          <Link href="/" className="flex items-center gap-2">
            <BrandLogo className="h-6 w-6" />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-[var(--hp-text-primary)]">
              {t.brandName}
            </span>
          </Link>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("hirepilot:open-command-palette"))}
            aria-label={locale === "zh" ? "打开智能指令栏" : "Open command palette"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)]"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={toggleLocale}
            aria-label={t.switchLangTitle}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium text-[var(--hp-text-secondary)]"
          >
            <Languages className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
            <span>{t.switchLangBtn}</span>
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)]"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Mobile Slide-Over Sidebar Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setDrawerOpen(false)} />
          <aside className="relative z-10 h-full w-[264px] max-w-[85vw] border-r border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-popover">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="min-w-0 flex-1">
        <main className="mx-auto w-full max-w-[1160px] px-4 py-6 sm:px-8 sm:py-8">
          {children}
        </main>
      </div>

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

      <CommandPalette />
    </div>
  );
}
