"use client";

export function KpiRowSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse rounded-2xl border border-black/[0.06] bg-white p-5 dark:border-white/[0.08] dark:bg-[#161617]"
        >
          <div className="h-3 w-24 rounded-full bg-black/[0.07] dark:bg-white/[0.1]" />
          <div className="mt-3 h-7 w-20 rounded-lg bg-black/[0.08] dark:bg-white/[0.12]" />
          <div className="mt-2.5 h-3 w-32 rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="animate-pulse overflow-hidden rounded-2xl border border-black/[0.06] bg-white dark:border-white/[0.08] dark:bg-[#161617]">
      <div className="border-b border-black/[0.05] px-5 py-3.5 dark:border-white/[0.06]">
        <div className="h-3.5 w-48 rounded-full bg-black/[0.07] dark:bg-white/[0.1]" />
      </div>
      <div className="divide-y divide-black/[0.04] dark:divide-white/[0.05]">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="flex items-center justify-between gap-4 px-5 py-4">
            <div className="flex items-center gap-3">
              <div className="h-4 w-4 rounded bg-black/[0.06] dark:bg-white/[0.08]" />
              <div className="space-y-1.5">
                <div className="h-3.5 w-44 rounded-full bg-black/[0.08] dark:bg-white/[0.12]" />
                <div className="h-3 w-24 rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="h-6 w-14 rounded-full bg-black/[0.07] dark:bg-white/[0.1]" />
              <div className="h-6 w-20 rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CardGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="animate-pulse space-y-3 rounded-2xl border border-black/[0.06] bg-white p-5 dark:border-white/[0.08] dark:bg-[#161617]"
        >
          <div className="flex items-center gap-2">
            <div className="h-5 w-5 rounded-md bg-black/[0.08] dark:bg-white/[0.12]" />
            <div className="h-4 w-20 rounded-full bg-black/[0.07] dark:bg-white/[0.1]" />
          </div>
          <div className="h-4 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08]" />
          <div className="h-4 w-3/4 rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
        </div>
      ))}
    </div>
  );
}

export function AnalyticsSkeleton() {
  return (
    <div className="space-y-8">
      <div className="animate-pulse space-y-2">
        <div className="h-7 w-56 rounded-lg bg-black/[0.08] dark:bg-white/[0.12]" />
        <div className="h-4 w-96 max-w-full rounded-full bg-black/[0.05] dark:bg-white/[0.07]" />
      </div>
      <KpiRowSkeleton count={4} />
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="h-80 animate-pulse rounded-2xl border border-black/[0.06] bg-white p-6 dark:border-white/[0.08] dark:bg-[#161617] lg:col-span-6" />
        <div className="h-80 animate-pulse rounded-2xl border border-black/[0.06] bg-white p-6 dark:border-white/[0.08] dark:bg-[#161617] lg:col-span-6" />
      </div>
    </div>
  );
}
