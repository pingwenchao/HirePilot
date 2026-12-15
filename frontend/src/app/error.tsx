"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("HirePilot unhandled UI error:", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="space-y-5 rounded-2xl border border-black/[0.08] bg-white p-8 text-center shadow-sm dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            Something went wrong
          </h1>
          <p className="text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
            {error?.message || "An unexpected client error occurred. Your screening data is safe."}
          </p>
        </div>
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Try Again</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-9 items-center rounded-full border border-black/[0.08] px-5 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:text-[#F5F5F7]"
          >
            Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
