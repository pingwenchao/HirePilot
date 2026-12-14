"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowUpRight, Languages, Moon, Sun } from "lucide-react";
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

  const isScreening = pathname === "/" || pathname.startsWith("/batches");
  const isKnowledge = pathname.startsWith("/knowledge");

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-zinc-200 bg-white/90 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
      <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-zinc-900 text-xs font-bold tracking-tight text-white dark:bg-zinc-100 dark:text-zinc-950">
              HP
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                {t.brandName}
              </span>
              <span className="hidden text-xs text-zinc-400 dark:text-zinc-500 lg:inline">
                {t.brandTagline}
              </span>
            </div>
          </Link>

          <nav className="flex items-center gap-1 text-xs font-medium">
            <Link
              href="/"
              className={`rounded-md px-2.5 py-1.5 transition ${
                isScreening
                  ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              }`}
            >
              {t.navScreening}
            </Link>
            <Link
              href="/knowledge"
              className={`rounded-md px-2.5 py-1.5 transition ${
                isKnowledge
                  ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              }`}
            >
              {t.navKnowledge}
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {sysState !== "checking" && (
            <div className="hidden items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 sm:inline-flex">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  sysState === "offline"
                    ? "bg-rose-500"
                    : sysState === "ok-live"
                      ? "bg-emerald-500"
                      : "bg-teal-600 dark:bg-teal-400"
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
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={toggleLocale}
            aria-label={t.switchLangTitle}
            title={t.switchLangTitle}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 font-medium text-zinc-700 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <Languages className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
            <span>{t.switchLangBtn}</span>
          </button>

          <a
            href={`${API_BASE}/docs`}
            target="_blank"
            rel="noreferrer"
            className="hidden h-8 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 sm:inline-flex"
          >
            <span>{t.navApiDocs}</span>
            <ArrowUpRight className="h-3 w-3 text-zinc-400" />
          </a>
        </div>
      </div>
    </header>
  );
}
