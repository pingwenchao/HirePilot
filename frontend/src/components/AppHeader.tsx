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
  User as UserIcon,
  UserPlus,
  Users,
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

  const isShareRoute = pathname.startsWith("/share");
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
        } z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-black/[0.08] bg-white p-1.5 shadow-xl dark:border-white/[0.12] dark:bg-[#111113]`}
      >
        <button
          type="button"
          onClick={() => {
            selectWorkspace(null);
            setWsMenuOpen(false);
          }}
          className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
        >
          <span className="inline-flex items-center gap-2">
            <UserIcon className="h-3.5 w-3.5 text-[#71717A]" />
            <span>{t.wsPersonal}</span>
          </span>
          {!activeWorkspaceId && (
            <Check className="h-3.5 w-3.5 text-[#09090B] dark:text-[#FAFAFA]" />
          )}
        </button>

        {workspaces.length > 0 && (
          <div className="mt-1 border-t border-black/[0.06] pt-1 dark:border-white/[0.08]">
            <div className="px-3 py-1 text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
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
                className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
              >
                <span className="inline-flex min-w-0 items-center gap-2">
                  <Users className="h-3.5 w-3.5 shrink-0 text-[#09090B] dark:text-[#FAFAFA]" />
                  <span className="truncate">{ws.name}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <span className="rounded-md bg-[#F4F4F5] px-1.5 py-0.5 text-[12px] text-[#71717A] dark:bg-white/[0.08] dark:text-[#A1A1AA]">
                    {ws.role === "owner"
                      ? t.wsRoleOwner
                      : ws.role === "viewer"
                        ? t.wsRoleViewer
                        : t.wsRoleMember}
                  </span>
                  {activeWorkspaceId === ws.id && (
                    <Check className="h-3.5 w-3.5 text-[#09090B] dark:text-[#FAFAFA]" />
                  )}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="mt-1 space-y-0.5 border-t border-black/[0.06] pt-1 dark:border-white/[0.08]">
          {activeWorkspace && (
            <button
              type="button"
              onClick={() => {
                setWsMenuOpen(false);
                setWsModalMode("settings");
                setWsModalTab("members");
                setWsModalOpen(true);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
            >
              <Settings className="h-3.5 w-3.5 text-[#71717A]" />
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
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t.wsCreateBtn}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setWsMenuOpen(false);
              setWsModalMode("join");
              setWsModalOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
          >
            <UserPlus className="h-3.5 w-3.5 text-[#71717A]" />
            <span>{t.wsJoinBtn}</span>
          </button>
        </div>
      </div>
    ) : null;

  return (
    <>
      <header className="sticky top-0 z-30 min-h-14 border-b border-black/[0.07] bg-white/85 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#09090B]/85">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Link href="/" className="flex shrink-0 items-center gap-2 sm:gap-2.5">
              <BrandLogo className="h-7 w-7" />
              <span className="whitespace-nowrap text-[17px] font-semibold leading-none tracking-[-0.02em] text-[#09090B] dark:text-[#FAFAFA]">
                {t.brandName}
              </span>
            </Link>

            {showNav && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden select-none text-[14px] text-black/20 sm:inline dark:text-white/20"
                >
                  /
                </span>
                <div ref={wsDesktopRef} className="relative hidden min-w-0 sm:block">
                  <button
                    type="button"
                    aria-label={t.wsSwitchLabel}
                    aria-expanded={wsMenuOpen}
                    onClick={() => setWsMenuOpen((prev) => !prev)}
                    className="inline-flex h-8 max-w-[160px] items-center gap-1.5 rounded-lg px-2 text-[12px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-black/[0.04] md:max-w-[180px] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                  >
                    {activeWorkspace ? (
                      <Users className="h-3.5 w-3.5 shrink-0 text-[#09090B] dark:text-[#FAFAFA]" />
                    ) : (
                      <UserIcon className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />
                    )}
                    <span className="truncate">
                      {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-[#71717A]" />
                  </button>
                  {renderWorkspaceDropdown(false)}
                </div>

                <nav className="ml-2 hidden h-14 items-center gap-1 md:flex">
                  {navItems.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`inline-flex h-14 items-center whitespace-nowrap border-b-2 px-3 text-[14px] leading-[1.4] transition ${
                        item.active
                          ? "border-[#09090B] font-medium text-[#09090B] dark:border-[#FAFAFA] dark:text-[#FAFAFA]"
                          : "border-transparent text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-300/70 bg-rose-50 px-2 text-[12px] leading-[1.4] font-medium text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/40 dark:text-rose-300"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                <span className="hidden sm:inline">{t.statusOffline}</span>
              </span>
            )}

            {isAuthenticated && user && quotaSummary && (
              <button
                type="button"
                onClick={openQuotaTarget}
                className={`hidden h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] leading-[1.4] font-medium transition sm:inline-flex ${
                  quotaSummary.byokUnlocked
                    ? "border-emerald-200 bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100/70 dark:border-emerald-800/50 dark:bg-emerald-950/40 dark:text-emerald-300"
                    : quotaSummary.low
                      ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-300"
                      : "border-black/[0.08] bg-white text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span className="tabular-nums whitespace-nowrap">{quotaSummary.label}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleLocale}
              aria-label={t.switchLangTitle}
              title={t.switchLangTitle}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2 text-[12px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] sm:min-w-[60px] sm:px-2.5 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            >
              <Languages className="h-3.5 w-3.5 shrink-0 text-[#71717A] dark:text-[#A1A1AA]" />
              <span className="whitespace-nowrap">{t.switchLangBtn}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              title={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-black/[0.08] bg-white text-[#71717A] transition hover:bg-[#F4F4F5] hover:text-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06] dark:hover:text-[#FAFAFA]"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            {isAuthenticated && user && (
              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white pl-1.5 pr-2 text-[12px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                >
                  <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#09090B] text-[12px] font-semibold text-white dark:bg-[#FAFAFA] dark:text-[#09090B]">
                    {initials}
                  </span>
                  <span className="hidden max-w-[96px] truncate sm:inline">{user.name}</span>
                  {user.role === "guest" && (
                    <span className="hidden rounded-md bg-[#F4F4F5] px-1.5 py-0.5 text-[12px] text-[#52525B] sm:inline dark:bg-white/[0.08] dark:text-[#A1A1AA]">
                      {t.guestTag}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 shrink-0 text-[#71717A]" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-black/[0.08] bg-white p-1.5 shadow-xl dark:border-white/[0.12] dark:bg-[#111113]">
                    <div className="border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                          {user.name}
                        </span>
                        {user.preferences.byok_enabled ? (
                          <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[12px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {t.byokActiveTag}
                          </span>
                        ) : user.role === "guest" ? (
                          <span className="shrink-0 rounded-md bg-[#F4F4F5] px-1.5 py-0.5 text-[12px] text-[#52525B] dark:bg-white/[0.08] dark:text-[#A1A1AA]">
                            {t.guestTag}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                        {user.email || t.guestTag}
                      </div>
                      {sysState !== "checking" && (
                        <div className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              sysState === "offline"
                                ? "bg-rose-500"
                                : quotaSummary?.byokUnlocked || sysState === "ok-live"
                                  ? "bg-emerald-500"
                                  : "bg-[#09090B] dark:bg-[#FAFAFA]"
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
                        className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                      >
                        <span className="inline-flex items-center gap-2">
                          <KeyRound className="h-3.5 w-3.5 text-[#71717A]" />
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
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] leading-[1.4] text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                    >
                      <Settings className="h-4 w-4 text-[#71717A]" />
                      <span>{t.navAccountSettings}</span>
                    </button>

                    <a
                      href={`${API_BASE}/docs`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-[14px] leading-[1.4] text-[#09090B] hover:bg-[#F4F4F5] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ArrowUpRight className="h-4 w-4 text-[#71717A]" />
                        <span>{t.navApiDocs}</span>
                      </span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        logout();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] leading-[1.4] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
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
          <div className="flex items-center gap-2 border-t border-black/[0.05] bg-white/95 px-4 py-1.5 dark:border-white/[0.06] dark:bg-[#09090B]/95 md:hidden">
            <div ref={wsMobileRef} className="relative shrink-0 sm:hidden">
              <button
                type="button"
                aria-label={t.wsSwitchLabel}
                aria-expanded={wsMenuOpen}
                onClick={() => setWsMenuOpen((prev) => !prev)}
                className="inline-flex h-7 max-w-[132px] items-center gap-1 rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-2 text-[12px] leading-[1.4] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
              >
                {activeWorkspace ? (
                  <Users className="h-3 w-3 shrink-0" />
                ) : (
                  <UserIcon className="h-3 w-3 shrink-0 text-[#71717A]" />
                )}
                <span className="truncate">
                  {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[#71717A]" />
              </button>
              {renderWorkspaceDropdown(false)}
            </div>
            <span
              aria-hidden="true"
              className="h-4 w-px shrink-0 bg-black/[0.08] sm:hidden dark:bg-white/[0.1]"
            />
            <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] leading-[1.4] ${
                    item.active
                      ? "bg-[#09090B] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                      : "text-[#71717A] dark:text-[#A1A1AA]"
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
