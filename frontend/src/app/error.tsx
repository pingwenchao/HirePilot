"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useI18n();

  useEffect(() => {
    console.error("HirePilot unhandled UI error:", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="space-y-5 rounded-2xl border border-black/[0.08] bg-white p-6 text-center shadow-sm sm:p-8 dark:border-white/[0.1] dark:bg-[#111113]">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {t.errorBoundaryTitle}
          </h1>
          <p className="text-[14px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
            {error?.message || t.errorBoundaryDesc}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            <RefreshCw className="h-4 w-4" />
            <span>{t.errorBoundaryRetry}</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] px-5 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA]"
          >
            {t.notFoundHomeBtn}
          </Link>
        </div>
      </div>
    </div>
  );
}
