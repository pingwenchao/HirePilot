"use client";

import Link from "next/link";
import { Languages } from "lucide-react";
import { API_BASE } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

export function AppHeader() {
  const { t, toggleLocale } = useI18n();

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950/85 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-3.5">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 font-bold text-white shadow-sm">
            HP
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-white">HirePilot</div>
            <div className="text-[11px] text-slate-400">{t.brandSubtitle}</div>
          </div>
        </Link>
        <nav className="flex items-center gap-3 text-xs font-medium text-slate-300">
          <Link
            href="/"
            className="rounded-md px-3 py-1.5 transition hover:bg-slate-800 hover:text-white"
          >
            {t.navConsole}
          </Link>
          <a
            href={`${API_BASE}/docs`}
            target="_blank"
            rel="noreferrer"
            className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-300 transition hover:border-indigo-500 hover:text-white"
          >
            {t.navApiDocs}
          </a>
          <button
            type="button"
            onClick={toggleLocale}
            aria-label={t.switchLangTitle}
            title={t.switchLangTitle}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 transition hover:border-indigo-500 hover:text-white"
          >
            <Languages className="h-3.5 w-3.5 text-indigo-400" />
            <span>{t.switchLangBtn}</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
