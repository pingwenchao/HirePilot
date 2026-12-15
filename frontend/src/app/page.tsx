"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Database,
  FileStack,
  KeyRound,
  Loader2,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { NewBatchDrawer } from "@/components/NewBatchDrawer";
import { TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import {
  BatchListItem,
  SystemMetricsResponse,
  createDemoBatch,
  deleteBatch,
  getSystemMetrics,
  isQuotaExceededError,
  listBatchesPage,
  openAccountSettingsModal,
  seedDemoBenchmarks,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

export default function HomePage() {
  return (
    <AuthGate>
      <HomeWorkspace />
    </AuthGate>
  );
}

function HomeWorkspace() {
  const router = useRouter();
  const { user, refreshUser } = useAuth();
  const { activeWorkspace, canWrite, workspaceVersion } = useWorkspace();
  const { locale, t, formatBatchStatus } = useI18n();
  const { toast } = useToast();

  const [recentBatches, setRecentBatches] = useState<BatchListItem[]>([]);
  const [hasMoreBatches, setHasMoreBatches] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [metrics, setMetrics] = useState<SystemMetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [batchSearch, setBatchSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "COMPLETED" | "RUNNING">("ALL");

  const [showNewDrawer, setShowNewDrawer] = useState(false);
  const [runningDemo, setRunningDemo] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<BatchListItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const refreshDashboard = useCallback(async () => {
    setLoadError(false);
    const [batchesRes, metricsRes] = await Promise.allSettled([
      listBatchesPage({ limit: 20, offset: 0 }),
      getSystemMetrics(),
    ]);
    if (batchesRes.status === "fulfilled") {
      setRecentBatches(batchesRes.value.items);
      setHasMoreBatches(batchesRes.value.has_more);
    } else {
      setLoadError(true);
    }
    if (metricsRes.status === "fulfilled") {
      setMetrics(metricsRes.value);
    }
    setLoading(false);
  }, []);

  const handleLoadMoreBatches = async () => {
    if (loadingMore || !hasMoreBatches) return;
    setLoadingMore(true);
    try {
      const next = await listBatchesPage({ limit: 20, offset: recentBatches.length });
      setRecentBatches((prev) => [...prev, ...next.items]);
      setHasMoreBatches(next.has_more);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    refreshDashboard();
  }, [refreshDashboard, workspaceVersion]);

  const handleRunDemo = async () => {
    setRunningDemo(true);
    try {
      const created = await createDemoBatch(locale);
      refreshUser().catch(() => {});
      router.push(`/batches/${created.batch_id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start demo batch.");
      if (isQuotaExceededError(err)) {
        openAccountSettingsModal("byok");
      }
      setRunningDemo(false);
    }
  };

  const handleSeedBenchmarks = async () => {
    setSeeding(true);
    try {
      const res = await seedDemoBenchmarks();
      toast.success(t.seedSuccessMsg(res.imported_count, res.skipped_duplicates ?? 0));
      refreshDashboard();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to seed benchmarks.");
    } finally {
      setSeeding(false);
    }
  };

  const confirmDeleteBatch = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteBatch(deleteTarget.id);
      toast.success(t.batchDeletedMsg);
      setRecentBatches((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
      refreshDashboard();
      refreshUser().catch(() => {});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete batch.");
    } finally {
      setDeleting(false);
    }
  };

  const statusCounts = useMemo(() => {
    let completed = 0;
    let running = 0;
    for (const b of recentBatches) {
      if (b.status === "RUNNING" || b.status === "PENDING") {
        running += 1;
      } else {
        completed += 1;
      }
    }
    return { all: recentBatches.length, completed, running };
  }, [recentBatches]);

  const filteredBatches = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    return recentBatches.filter((b) => {
      const isRunning = b.status === "RUNNING" || b.status === "PENDING";
      if (statusFilter === "RUNNING" && !isRunning) return false;
      if (statusFilter === "COMPLETED" && isRunning) return false;
      if (!q) return true;
      return b.job_title.toLowerCase().includes(q) || b.id.toLowerCase().includes(q);
    });
  }, [recentBatches, batchSearch, statusFilter]);

  const workerAlive = metrics?.queue?.worker_alive ?? false;

  return (
    <div className="space-y-7">
      {/* Executive Page Header */}
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {activeWorkspace ? activeWorkspace.name : t.wsPersonalContext}
          </div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.03em] text-[#09090B] dark:text-[#FAFAFA]">
            {t.heroTitle}
          </h1>
          <p className="max-w-2xl text-[14px] leading-[1.55] text-[#52525B] dark:text-[#A1A1AA]">
            {t.heroSubtitle}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {!canWrite ? (
            <span className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] bg-white px-3.5 text-[12px] font-medium text-[#71717A] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#A1A1AA]">
              {t.wsViewerReadOnlyBadge}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={handleRunDemo}
                disabled={runningDemo}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-black/[0.1] bg-white px-3.5 text-[14px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.14] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
              >
                {runningDemo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>{runningDemo ? t.tryDemoRunning : t.tryDemoBtn}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowNewDrawer(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
              >
                <Plus className="h-4 w-4" />
                <span>{t.newBatchBtn}</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Architectural 4-Cell Metric Bar */}
      <section className="grid grid-cols-2 divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.07] bg-white lg:grid-cols-4 lg:divide-x lg:divide-y-0 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#111113]">
        <div className="space-y-1 px-5 py-4">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.statBatches}
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics ? metrics.counts.batches.toLocaleString() : recentBatches.length}
          </div>
        </div>

        <div className="space-y-1 border-l border-black/[0.06] px-5 py-4 lg:border-l-0 dark:border-white/[0.06]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.statResumes}
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics ? metrics.counts.tasks.toLocaleString() : "—"}
          </div>
        </div>

        <Link
          href="/knowledge"
          className="group space-y-1 px-5 py-4 transition hover:bg-[#FAFAFA] dark:hover:bg-white/[0.02]"
        >
          <div className="flex items-center justify-between text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span>
              {t.statBenchmarks} / {t.statMemory}
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#A1A1AA] transition group-hover:text-[#09090B] dark:group-hover:text-[#FAFAFA]" />
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics
              ? `${metrics.counts.benchmarks} / ${metrics.counts.memory_rules}`
              : "—"}
          </div>
        </Link>

        <Link
          href="/analytics"
          className="group flex flex-col justify-between space-y-1 border-l border-black/[0.06] px-5 py-4 transition hover:bg-[#FAFAFA] lg:border-l-0 dark:border-white/[0.06] dark:hover:bg-white/[0.02]"
        >
          <div className="flex items-center justify-between text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span>{t.navAnalytics}</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#A1A1AA] transition group-hover:text-[#09090B] dark:group-hover:text-[#FAFAFA]" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span
              className={`h-2 w-2 rounded-full ${
                workerAlive ? "bg-emerald-500" : "bg-[#A1A1AA]"
              }`}
            />
            <span className="text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
              {workerAlive ? t.workerOnline : t.workerOffline}
            </span>
          </div>
        </Link>
      </section>

      {user &&
        canWrite &&
        !activeWorkspace?.byok_enabled &&
        !user.quota?.byok_unlocked &&
        (() => {
          const limit = user.quota?.free_resumes_limit ?? 20;
          const left = Math.max(0, limit - (user.quota?.free_resumes_used ?? 0));
          if (left > 2) return null;
          return (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50/70 px-5 py-3.5 dark:border-amber-700/40 dark:bg-amber-950/30">
              <div className="space-y-0.5">
                <div className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                  {t.freeQuotaBannerTitle}
                </div>
                <div className="text-[12px] leading-[1.45] text-[#52525B] dark:text-[#A1A1AA]">
                  {t.freeQuotaBannerDesc(left, limit)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openAccountSettingsModal("byok")}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[12px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{t.connectByokBtn}</span>
              </button>
            </section>
          );
        })()}

      {/* Unified Screening Batches Panel */}
      <section className="overflow-hidden rounded-xl border border-black/[0.07] bg-white dark:border-white/[0.08] dark:bg-[#111113]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-5 py-3.5 dark:border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.recentBatchesTitle}
            </h2>
            <div className="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-black/50">
              {(
                [
                  { id: "ALL", label: t.filterAllBatches, count: statusCounts.all },
                  {
                    id: "COMPLETED",
                    label: t.filterCompletedBatches,
                    count: statusCounts.completed,
                  },
                  {
                    id: "RUNNING",
                    label: t.filterRunningBatches,
                    count: statusCounts.running,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    statusFilter === tab.id
                      ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                      : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="tabular-nums opacity-70">{tab.count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWrite && metrics && metrics.counts.benchmarks === 0 && (
              <button
                type="button"
                onClick={handleSeedBenchmarks}
                disabled={seeding}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-3 text-[12px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
              >
                {seeding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Database className="h-3.5 w-3.5 text-[#71717A]" />
                )}
                <span>{t.seedBenchmarksBtn}</span>
              </button>
            )}
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-2 h-4 w-4 text-[#71717A]" />
              <input
                type="text"
                value={batchSearch}
                onChange={(e) => setBatchSearch(e.target.value)}
                placeholder={t.searchBatchesPlaceholder}
                className="h-8 w-full rounded-lg border border-black/[0.08] bg-[#FAFAFA] pl-9 pr-3 text-[12px] leading-[1.4] text-[#09090B] outline-none transition focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="p-5">
            <TableSkeleton rows={5} />
          </div>
        ) : loadError && recentBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 px-6 py-14 text-center">
            <p className="text-[14px] leading-[1.5] text-rose-600 dark:text-rose-400">
              {t.loadErrorRetryTitle}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                refreshDashboard();
              }}
              className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
            >
              {t.retryLoadBtn}
            </button>
          </div>
        ) : filteredBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-black/[0.08] bg-[#FAFAFA] text-[#71717A] dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-[#A1A1AA]">
              <FileStack className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-[17px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                {t.emptyBatchesTitle}
              </div>
              <p className="max-w-md text-[14px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
                {t.emptyBatches}
              </p>
            </div>
            {canWrite && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowNewDrawer(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t.newBatchBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunDemo}
                  disabled={runningDemo}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{t.tryDemoBtn}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] bg-[#FAFAFA] text-[12px] leading-[1.4] font-medium text-[#71717A] dark:border-white/[0.06] dark:bg-white/[0.02] dark:text-[#A1A1AA]">
                <tr>
                  <th className="px-5 py-2.5">{t.colJobTitle}</th>
                  <th className="px-5 py-2.5">{t.colStatus}</th>
                  <th className="px-5 py-2.5">{t.colProgress}</th>
                  <th className="px-5 py-2.5">{t.colTokensCost}</th>
                  <th className="px-5 py-2.5 text-right">{t.colAction}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] text-[14px] leading-[1.5] dark:divide-white/[0.06]">
                {filteredBatches.map((batch) => {
                  const pct =
                    batch.total_files > 0
                      ? Math.round(
                          ((batch.completed_files + batch.failed_files) / batch.total_files) * 100
                        )
                      : 0;
                  const isActive = batch.status === "RUNNING" || batch.status === "PENDING";
                  return (
                    <tr
                      key={batch.id}
                      onClick={() => router.push(`/batches/${batch.id}`)}
                      className="group cursor-pointer transition hover:bg-[#FAFAFA] dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          {batch.job_title}
                        </div>
                        <div className="font-mono text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          {batch.id.slice(0, 8)} ·{" "}
                          {new Date(batch.created_at).toLocaleString(
                            locale === "zh" ? "zh-CN" : "en-US"
                          )}
                        </div>
                      </td>

                      <td className="px-5 py-3.5">
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[12px] leading-[1.4] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA]">
                          {isActive ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[#09090B] dark:text-[#FAFAFA]" />
                          ) : (
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                batch.status === "COMPLETED"
                                  ? "bg-emerald-500"
                                  : batch.status === "PARTIAL_FAILED"
                                    ? "bg-amber-500"
                                    : "bg-rose-500"
                              }`}
                            />
                          )}
                          <span>{formatBatchStatus(batch.status)}</span>
                        </span>
                      </td>

                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <div className="h-1.5 w-24 overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                            <div
                              className="h-full rounded-full bg-[#09090B] dark:bg-[#FAFAFA]"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className="tabular-nums text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                            {batch.completed_files}/{batch.total_files}
                            {batch.failed_files > 0 && (
                              <span className="ml-1.5 text-rose-600 dark:text-rose-400">
                                ({t.failedCount(batch.failed_files)})
                              </span>
                            )}
                          </span>
                        </div>
                      </td>

                      <td className="tabular-nums px-5 py-3.5 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                        {batch.total_tokens.toLocaleString()} · ${batch.estimated_cost.toFixed(4)}
                      </td>

                      <td
                        className="px-5 py-3.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(batch)}
                              aria-label={t.deleteBtn}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A] opacity-80 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                          <Link
                            href={`/batches/${batch.id}`}
                            aria-label={t.viewRankingBtn}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A] transition hover:bg-[#F4F4F5] hover:text-[#09090B] dark:hover:bg-white/[0.08] dark:hover:text-[#FAFAFA]"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {hasMoreBatches && !batchSearch.trim() && (
              <div className="border-t border-black/[0.06] px-5 py-3 text-center dark:border-white/[0.06]">
                <button
                  type="button"
                  onClick={handleLoadMoreBatches}
                  disabled={loadingMore}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] px-4 text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.12] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                >
                  {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{t.loadMoreBtn}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <NewBatchDrawer
        open={showNewDrawer}
        onClose={() => setShowNewDrawer(false)}
        onBatchCreated={(batchId) => {
          setShowNewDrawer(false);
          router.push(`/batches/${batchId}`);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t.confirmDeleteBatchTitle}
        description={
          deleteTarget
            ? `${deleteTarget.job_title} (${t.batchFilesCount(deleteTarget.total_files)})`
            : t.confirmDeleteBatch
        }
        confirmLabel={t.deleteBtn}
        cancelLabel={t.confirmCancelBtn}
        busy={deleting}
        onConfirm={confirmDeleteBatch}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
