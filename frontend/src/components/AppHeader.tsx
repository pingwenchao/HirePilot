"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowUpRight, Languages, Moon, Sun } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { API_BASE, getSystemHealth, getSystemMetrics } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";

export function AppHeader() {
  const pathname = usePathname();
  const { t, toggleLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [sysState, setSysState] = useState<"ok-mock" | "ok-live" | "offline" | "checking">("checking");

  useEffect(() => {
    let active = true;
    async function probe() {
      try {
        const [health, metrics] = await Promise.all([
          getSystemHealth(),
          getSystemMetrics().catch(() => null),
        ]);
        if (!active) return;
        if (health?.status === "ok") {
          setSysState(metrics?.runtime?.llm_mock_mode === false ? "ok-live" : "ok-mock");
        } else {
          setSysState("offline");
        }
      } catch {
        if (active) setSysState("offline");
      }
    }
    probe();
    return () => {
      active = false;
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

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-black/[0.07] bg-white/80 backdrop-blur-xl dark:border-white/[0.08] dark:bg-black/80">
      <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <div className="flex items-center gap-7">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandLogo className="h-7 w-7" />
            <span className="text-[17px] font-semibold leading-[1.35] tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.brandName}
            </span>
          </Link>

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
        </div>

        <div className="flex items-center gap-2">
          {sysState !== "checking" && (
            <div className="hidden items-center gap-1.5 rounded-full border border-black/[0.07] bg-[#F5F5F7] px-3 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#161617] dark:text-[#F5F5F7] sm:inline-flex">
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
            className="hidden h-8 items-center gap-1 rounded-full border border-black/[0.08] bg-white px-3 text-[12px] leading-[1.4] font-medium text-[#6E6E73] transition hover:text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#A1A1A6] dark:hover:text-white sm:inline-flex"
          >
            <span>{t.navApiDocs}</span>
            <ArrowUpRight className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Compact mobile nav bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-t border-black/[0.05] bg-white/95 px-4 py-1.5 dark:border-white/[0.06] dark:bg-black/95 md:hidden">
        {navItems.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`shrink-0 rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium ${
              item.active
                ? "bg-[#1D1D1F] text-white dark:bg-white dark:text-[#1D1D1F]"
                : "text-[#6E6E73] dark:text-[#A1A1A6]"
            }`}
          >
            {item.label}
          </Link>
        ))}
      </div>
    </header>
  );
}
