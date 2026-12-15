"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  Database,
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

  const filteredBatches = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    if (!q) return recentBatches;
    return recentBatches.filter(
      (b) => b.job_title.toLowerCase().includes(q) || b.id.toLowerCase().includes(q)
    );
  }, [recentBatches, batchSearch]);

  const workerAlive = metrics?.queue?.worker_alive ?? false;

  return (
    <div className="space-y-8">
      {/* Calm Apple-HIG Hero Header */}
      <section className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl space-y-2">
          {user && (
            <div className="text-[12px] leading-[1.4] font-medium text-[#0071E3] dark:text-[#2997FF]">
              {t.welcomeGreeting(user.name)}
            </div>
          )}
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {activeWorkspace ? `${activeWorkspace.name} · ${t.heroTitle}` : t.heroTitle}
          </h1>
          <p className="text-[14px] leading-[1.55] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.heroSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!canWrite ? (
            <span className="inline-flex h-9 items-center rounded-full border border-black/[0.08] bg-[#F5F5F7] px-4 text-[12px] font-medium text-[#6E6E73] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#A1A1A6]">
              {t.wsViewerReadOnlyBadge}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setShowNewDrawer(true)}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F] dark:hover:bg-white/90"
              >
                <Plus className="h-4 w-4" />
                <span>{t.newBatchBtn}</span>
              </button>

              <button
                type="button"
                onClick={handleRunDemo}
                disabled={runningDemo}
                className="inline-flex h-10 items-center gap-2 rounded-full border border-black/[0.1] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/[0.03] disabled:opacity-50 dark:border-white/[0.14] dark:bg-[#161617] dark:text-[#F5F5F7] dark:hover:bg-white/[0.06]"
              >
                {runningDemo ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
                <span>{runningDemo ? t.tryDemoRunning : t.tryDemoBtn}</span>
              </button>
            </>
          )}

          {canWrite && (
            <button
              type="button"
              onClick={handleSeedBenchmarks}
              disabled={seeding}
              className="inline-flex h-10 items-center gap-2 rounded-full border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/[0.03] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7] dark:hover:bg-white/[0.06]"
            >
              {seeding ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Database className="h-4 w-4 text-[#6E6E73]" />
              )}
              <span>{t.seedBenchmarksBtn}</span>
            </button>
          )}
        </div>
      </section>

      {/* Lightweight Workspace Status Strip */}
      <section className="grid gap-3 rounded-2xl border border-black/[0.07] bg-white px-5 py-3.5 sm:grid-cols-2 lg:grid-cols-4 dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="flex items-center justify-between sm:border-r sm:border-black/[0.06] sm:pr-4 dark:sm:border-white/[0.08]">
          <span className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statBatches}
          </span>
          <span className="tabular-nums text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.batches.toLocaleString() : recentBatches.length}
          </span>
        </div>

        <div className="flex items-center justify-between lg:border-r lg:border-black/[0.06] lg:pr-4 dark:lg:border-white/[0.08]">
          <span className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statResumes}
          </span>
          <span className="tabular-nums text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.tasks.toLocaleString() : "-"}
          </span>
        </div>

        <div className="flex items-center justify-between sm:border-r sm:border-black/[0.06] sm:pr-4 dark:sm:border-white/[0.08]">
          <span className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statBenchmarks} / {t.statMemory}
          </span>
          <Link
            href="/knowledge"
            className="tabular-nums text-[14px] font-semibold text-[#0071E3] hover:underline dark:text-[#2997FF]"
          >
            {metrics
              ? `${metrics.counts.benchmarks} / ${metrics.counts.memory_rules}`
              : "-"}
          </Link>
        </div>

        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            <Activity
              className={`h-3.5 w-3.5 ${
                workerAlive ? "text-emerald-500" : "text-[#6E6E73]"
              }`}
            />
            <span>{workerAlive ? t.workerOnline : t.workerOffline}</span>
          </span>
          <Link
            href="/analytics"
            className="inline-flex items-center gap-1 text-[12px] leading-[1.4] font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
          >
            <span>{t.navAnalytics}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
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
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300/60 bg-amber-50/70 px-5 py-3.5 dark:border-amber-700/40 dark:bg-amber-950/30">
              <div className="space-y-0.5">
                <div className="text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {t.freeQuotaBannerTitle}
                </div>
                <div className="text-[12px] leading-[1.45] text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.freeQuotaBannerDesc(left, limit)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openAccountSettingsModal("byok")}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[12px] leading-[1.4] font-medium text-white hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{t.connectByokBtn}</span>
              </button>
            </section>
          );
        })()}

      {/* Screening History Workspace */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.recentBatchesTitle}
          </h2>
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#6E6E73]" />
            <input
              type="text"
              value={batchSearch}
              onChange={(e) => setBatchSearch(e.target.value)}
              placeholder={t.searchBatchesPlaceholder}
              className="h-9 w-full rounded-full border border-black/[0.08] bg-white pl-9 pr-4 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none focus:border-[#0071E3] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
            />
          </div>
        </div>

        {loading ? (
          <TableSkeleton rows={5} />
        ) : loadError && recentBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-rose-200 bg-rose-50/60 px-6 py-12 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
            <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
              {t.loadErrorRetryTitle}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                refreshDashboard();
              }}
              className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-4 text-[14px] leading-[1.4] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
            >
              {t.retryLoadBtn}
            </button>
          </div>
        ) : filteredBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-black/[0.07] bg-white px-6 py-14 text-center dark:border-white/[0.1] dark:bg-[#161617]">
            <p className="max-w-md text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.emptyBatches}
            </p>
            {canWrite && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowNewDrawer(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[14px] leading-[1.4] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t.newBatchBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunDemo}
                  disabled={runningDemo}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#F5F5F7] px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-[#F5F5F7]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{t.tryDemoBtn}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-black/[0.07] bg-white dark:border-white/[0.1] dark:bg-[#161617]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:border-white/[0.08] dark:text-[#A1A1A6]">
                <tr>
                  <th className="px-5 py-3">{t.colJobTitle}</th>
                  <th className="px-5 py-3">{t.colStatus}</th>
                  <th className="px-5 py-3">{t.colProgress}</th>
                  <th className="px-5 py-3">{t.colTokensCost}</th>
                  <th className="px-5 py-3 text-right">{t.colAction}</th>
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
                  return (
                    <tr
                      key={batch.id}
                      onClick={() => router.push(`/batches/${batch.id}`)}
                      className="cursor-pointer transition hover:bg-[#F5F5F7]/70 dark:hover:bg-white/[0.04]"
                    >
                      <td className="px-5 py-4">
                        <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {batch.job_title}
                        </div>
                        <div className="font-mono text-[12px] leading-[1.4] text-[#6E6E73]">
                          {batch.id.slice(0, 8)} ·{" "}
                          {new Date(batch.created_at).toLocaleString(
                            locale === "zh" ? "zh-CN" : "en-US"
                          )}
                        </div>
                      </td>

                      <td className="px-5 py-4">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium ${
                            batch.status === "COMPLETED"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : batch.status === "PARTIAL_FAILED"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                          }`}
                        >
                          {(batch.status === "RUNNING" || batch.status === "PENDING") && (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>{formatBatchStatus(batch.status)}</span>
                        </span>
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex items-center gap-2.5">
                          <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#F5F5F7] dark:bg-white/[0.1]">
                            <div
                              className="h-full rounded-full bg-[#0071E3] dark:bg-[#2997FF]"
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className="tabular-nums text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                            {batch.completed_files}/{batch.total_files}
                            {batch.failed_files > 0 && (
                              <span className="ml-1.5 text-rose-600 dark:text-rose-400">
                                ({t.failedCount(batch.failed_files)})
                              </span>
                            )}
                          </span>
                        </div>
                      </td>

                      <td className="tabular-nums px-5 py-4 text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                        {batch.total_tokens.toLocaleString()} · ${batch.estimated_cost.toFixed(4)}
                      </td>

                      <td
                        className="px-5 py-4 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/batches/${batch.id}`}
                            className="inline-flex h-8 items-center gap-1 rounded-full bg-[#F5F5F7] px-3 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/10 dark:bg-white/[0.08] dark:text-[#F5F5F7]"
                          >
                            <span>{t.viewRankingBtn}</span>
                            <ArrowRight className="h-3 w-3" />
                          </Link>
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(batch)}
                              aria-label={t.deleteBtn}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#6E6E73] transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {hasMoreBatches && !batchSearch.trim() && (
              <div className="border-t border-black/[0.06] px-5 py-3 text-center dark:border-white/[0.08]">
                <button
                  type="button"
                  onClick={handleLoadMoreBatches}
                  disabled={loadingMore}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] px-4 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-50 dark:border-white/[0.12] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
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
