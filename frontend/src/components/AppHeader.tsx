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
  const wsMenuRef = useRef<HTMLDivElement | null>(null);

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
      if (wsMenuRef.current && !wsMenuRef.current.contains(e.target as Node)) {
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

  return (
    <>
      <header className="sticky top-0 z-30 min-h-14 border-b border-black/[0.07] bg-white/80 backdrop-blur-xl dark:border-white/[0.08] dark:bg-black/80">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:gap-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-4">
            <Link href="/" className="flex shrink-0 items-center gap-2.5">
              <BrandLogo className="h-7 w-7" />
              <span className="text-[17px] font-semibold leading-[1.35] tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t.brandName}
              </span>
            </Link>

            {showNav && (
              <div ref={wsMenuRef} className="relative min-w-0">
                <button
                  type="button"
                  aria-label={t.wsSwitchLabel}
                  aria-expanded={wsMenuOpen}
                  onClick={() => setWsMenuOpen((prev) => !prev)}
                  className="inline-flex h-8 max-w-[160px] items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#F5F5F7] px-2.5 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/[0.06] sm:max-w-[190px] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                >
                  {activeWorkspace ? (
                    <Users className="h-3.5 w-3.5 shrink-0 text-[#0071E3] dark:text-[#2997FF]" />
                  ) : (
                    <UserIcon className="h-3.5 w-3.5 shrink-0 text-[#6E6E73]" />
                  )}
                  <span className="truncate">
                    {activeWorkspace ? activeWorkspace.name : t.wsPersonal}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-[#6E6E73]" />
                </button>

                {wsMenuOpen && (
                  <div className="absolute left-0 z-50 mt-2 w-64 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-xl dark:border-white/[0.12] dark:bg-[#161617]">
                    <button
                      type="button"
                      onClick={() => {
                        selectWorkspace(null);
                        setWsMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <UserIcon className="h-3.5 w-3.5 text-[#6E6E73]" />
                        <span>{t.wsPersonal}</span>
                      </span>
                      {!activeWorkspaceId && (
                        <Check className="h-3.5 w-3.5 text-[#0071E3] dark:text-[#2997FF]" />
                      )}
                    </button>

                    {workspaces.length > 0 && (
                      <div className="mt-1 border-t border-black/[0.06] pt-1 dark:border-white/[0.08]">
                        <div className="px-3 py-1 text-[12px] text-[#6E6E73] dark:text-[#A1A1A6]">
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
                            className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                          >
                            <span className="inline-flex min-w-0 items-center gap-2">
                              <Users className="h-3.5 w-3.5 shrink-0 text-[#0071E3] dark:text-[#2997FF]" />
                              <span className="truncate">{ws.name}</span>
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1.5">
                              <span className="rounded-full bg-[#F5F5F7] px-1.5 text-[12px] text-[#6E6E73] dark:bg-black/40 dark:text-[#A1A1A6]">
                                {ws.role === "owner"
                                  ? t.wsRoleOwner
                                  : ws.role === "viewer"
                                    ? t.wsRoleViewer
                                    : t.wsRoleMember}
                              </span>
                              {activeWorkspaceId === ws.id && (
                                <Check className="h-3.5 w-3.5 text-[#0071E3] dark:text-[#2997FF]" />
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
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                        >
                          <Settings className="h-3.5 w-3.5 text-[#6E6E73]" />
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
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#0071E3] hover:bg-[#0071E3]/[0.06] dark:text-[#2997FF]"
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
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                      >
                        <UserPlus className="h-3.5 w-3.5 text-[#6E6E73]" />
                        <span>{t.wsJoinBtn}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {showNav && (
              <nav className="hidden items-center gap-1 md:flex">
                {navItems.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`rounded-full px-3.5 py-1.5 text-[14px] leading-[1.4] transition ${
                      item.active
                        ? "bg-black/[0.06] font-medium text-[#1D1D1F] dark:bg-white/[0.12] dark:text-white"
                        : "text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#A1A1A6] dark:hover:text-white"
                    }`}
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {sysState !== "checking" && (
              <div className="hidden items-center gap-1.5 rounded-full border border-black/[0.07] bg-[#F5F5F7] px-3 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#161617] dark:text-[#F5F5F7] lg:inline-flex">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sysState === "offline"
                      ? "bg-rose-500"
                      : sysState === "ok-live"
                        ? "bg-emerald-500"
                        : "bg-[#0071E3] dark:bg-[#2997FF]"
                  }`}
                />
                <span>
                  {sysState === "offline"
                    ? t.statusOffline
                    : sysState === "ok-live"
                      ? t.statusLive
                      : t.statusMock}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              title={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-black/[0.08] bg-white text-[#6E6E73] transition hover:text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#A1A1A6] dark:hover:text-white"
            >
              {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={toggleLocale}
              aria-label={t.switchLangTitle}
              title={t.switchLangTitle}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] bg-white px-3 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7] dark:hover:bg-white/10"
            >
              <Languages className="h-3.5 w-3.5 text-[#6E6E73] dark:text-[#A1A1A6]" />
              <span>{t.switchLangBtn}</span>
            </button>

            <a
              href={`${API_BASE}/docs`}
              target="_blank"
              rel="noreferrer"
              className="hidden h-8 items-center gap-1 rounded-full border border-black/[0.08] bg-white px-3 text-[12px] leading-[1.4] font-medium text-[#6E6E73] transition hover:text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#A1A1A6] dark:hover:text-white lg:inline-flex"
            >
              <span>{t.navApiDocs}</span>
              <ArrowUpRight className="h-3 w-3" />
            </a>

            {isAuthenticated && user && (
              <>
                {(() => {
                  const q = user.quota;
                  const teamByok = Boolean(activeWorkspace?.byok_enabled);
                  const byokUnlocked = teamByok || Boolean(q?.byok_unlocked);
                  const limit = q?.free_resumes_limit ?? 20;
                  const used = q?.free_resumes_used ?? 0;
                  const left = Math.max(0, limit - used);
                  const low = !byokUnlocked && left <= 2;
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        if (teamByok && activeWorkspace) {
                          setWsModalMode("settings");
                          setWsModalTab("byok");
                          setWsModalOpen(true);
                        } else {
                          setSettingsTab("byok");
                          setSettingsOpen(true);
                        }
                      }}
                      className={`hidden h-8 items-center gap-1.5 rounded-full border px-3 text-[12px] leading-[1.4] font-medium transition sm:inline-flex ${
                        byokUnlocked
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/50 dark:bg-emerald-950/50 dark:text-emerald-300"
                          : low
                            ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-300"
                            : "border-black/[0.08] bg-[#F5F5F7] text-[#1D1D1F] hover:bg-black/[0.06] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                      }`}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>
                        {teamByok
                          ? t.wsHeaderTeamByok
                          : byokUnlocked
                            ? t.headerQuotaByok
                            : t.headerQuotaFree(left, limit)}
                      </span>
                    </button>
                  );
                })()}

                <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] bg-white pl-1.5 pr-2.5 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                >
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1D1D1F] text-[12px] font-semibold text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]">
                    {initials}
                  </span>
                  <span className="hidden max-w-[96px] truncate sm:inline">{user.name}</span>
                  {user.role === "guest" && (
                    <span className="rounded-full bg-[#0071E3]/10 px-1.5 text-[12px] text-[#0071E3] dark:text-[#2997FF]">
                      {t.guestTag}
                    </span>
                  )}
                  {user.preferences.byok_enabled && (
                    <span className="rounded-full bg-emerald-100 px-1.5 text-[12px] text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {t.byokActiveTag}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3 text-[#6E6E73]" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-60 rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-xl dark:border-white/[0.12] dark:bg-[#161617]">
                    <div className="border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.08]">
                      <div className="truncate text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {user.name}
                      </div>
                      <div className="truncate text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                        {user.email || t.guestTag}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setSettingsTab("profile");
                        setSettingsOpen(true);
                      }}
                      className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[14px] leading-[1.4] text-[#1D1D1F] hover:bg-[#F5F5F7] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                    >
                      <Settings className="h-4 w-4 text-[#6E6E73]" />
                      <span>{t.navAccountSettings}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        logout();
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[14px] leading-[1.4] text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>{t.navSignOut}</span>
                    </button>
                  </div>
                )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Compact mobile nav bar */}
        {showNav && (
          <div className="flex items-center gap-1 overflow-x-auto border-t border-black/[0.05] bg-white/95 px-4 py-1.5 dark:border-white/[0.06] dark:bg-black/95 md:hidden">
            {navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`shrink-0 rounded-full px-3 py-1 text-[12px] leading-[1.4] ${
                  item.active
                    ? "bg-black/[0.06] font-medium text-[#1D1D1F] dark:bg-white/[0.12] dark:text-white"
                    : "text-[#6E6E73] dark:text-[#A1A1A6]"
                }`}
              >
                {item.label}
              </Link>
            ))}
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
