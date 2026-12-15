"use client";

import Link from "next/link";
import { useI18n } from "@/lib/i18n";

export default function NotFoundPage() {
  const { t } = useI18n();

  return (
    <div className="mx-auto max-w-lg py-16">
      <div className="space-y-4 rounded-2xl border border-black/[0.08] bg-white p-6 text-center shadow-sm sm:p-8 dark:border-white/[0.1] dark:bg-[#111113]">
        <div className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[#71717A] dark:text-[#A1A1AA]">
          404
        </div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
          {t.notFoundTitle}
        </h1>
        <p className="text-[14px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
          {t.notFoundDesc}
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            {t.notFoundHomeBtn}
          </Link>
        </div>
      </div>
    </div>
  );
}
