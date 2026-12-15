"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { JD_PRESETS, JdPresetKey, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const PRESET_KEYS: JdPresetKey[] = [
  "ai_fullstack",
  "backend_distributed",
  "rag_llm",
  "frontend_ts",
];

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
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "COMPLETED" | "RUNNING">("ALL");

  const [showNewDrawer, setShowNewDrawer] = useState(false);
  const [drawerPreset, setDrawerPreset] = useState<JdPresetKey | null>(null);
  const [runningDemo, setRunningDemo] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<BatchListItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(batchSearch.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [batchSearch]);

  useEffect(() => {
    setRecentBatches([]);
    setMetrics(null);
    setHasMoreBatches(false);
    setShowNewDrawer(false);
    setDeleteTarget(null);
    setLoading(true);
  }, [workspaceVersion]);

  const refreshDashboard = useCallback(async () => {
    const reqId = ++reqSeqRef.current;
    setLoadError(false);
    const [batchesRes, metricsRes] = await Promise.allSettled([
      listBatchesPage({
        limit: 20,
        offset: 0,
        q: debouncedSearch || undefined,
        status: statusFilter,
      }),
      getSystemMetrics(),
    ]);
    if (reqId !== reqSeqRef.current) return;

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
  }, [debouncedSearch, statusFilter]);

  const handleLoadMoreBatches = async () => {
    if (loadingMore || !hasMoreBatches) return;
    setLoadingMore(true);
    const reqId = reqSeqRef.current;
    try {
      const next = await listBatchesPage({
        limit: 20,
        offset: recentBatches.length,
        q: debouncedSearch || undefined,
        status: statusFilter,
      });
      if (reqId !== reqSeqRef.current) return;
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

  const openDrawerWithPreset = (preset: JdPresetKey | null = null) => {
    setDrawerPreset(preset);
    setShowNewDrawer(true);
  };

  const quotaActionTab = user?.role === "guest" ? "profile" : "byok";
  const quotaActionBtnLabel = user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn;

  const handleRunDemo = async () => {
    setRunningDemo(true);
    try {
      const created = await createDemoBatch(locale);
      refreshUser().catch(() => {});
      router.push(`/batches/${created.batch_id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
      if (isQuotaExceededError(err)) {
        openAccountSettingsModal(quotaActionTab);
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
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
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
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setDeleting(false);
    }
  };

  const workerAlive = metrics?.queue?.worker_alive ?? false;
  const hasActiveFilter = Boolean(debouncedSearch) || statusFilter !== "ALL";

  const billingBadgeLabel = useMemo(() => {
    return (mode?: string) => {
      if (mode === "workspace_byok") return t.modeWorkspaceByok;
      if (mode === "personal_byok") return t.modePersonalByok;
      return null;
    };
  }, [t.modePersonalByok, t.modeWorkspaceByok]);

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
                onClick={() => openDrawerWithPreset(null)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
              >
                <Plus className="h-4 w-4" />
                <span>{t.newBatchBtn}</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Architectural 4-Cell Metric Bar (hairline gap-px avoids border-t artifacts) */}
      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-black/[0.07] bg-black/[0.06] lg:grid-cols-4 dark:border-white/[0.08] dark:bg-white/[0.08]">
        <div className="space-y-1 bg-white px-4 py-4 sm:px-5 dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.statBatches}
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics ? metrics.counts.batches.toLocaleString() : recentBatches.length}
          </div>
          <div className="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
            {metrics
              ? `${t.analyticsCacheHitRate}: ${Math.round((metrics.insights?.cache_hit_rate ?? 0) * 100)}%`
              : "—"}
          </div>
        </div>

        <div className="space-y-1 bg-white px-4 py-4 sm:px-5 dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.statResumes}
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics ? metrics.counts.tasks.toLocaleString() : "—"}
          </div>
          <div className="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
            {metrics
              ? `${t.analyticsTopPickRate}: ${Math.round((metrics.insights?.top_pick_rate ?? 0) * 100)}%`
              : "—"}
          </div>
        </div>

        <Link
          href="/knowledge"
          className="group space-y-1 bg-white px-4 py-4 transition hover:bg-[#FAFAFA] sm:px-5 dark:bg-[#111113] dark:hover:bg-white/[0.03]"
        >
          <div className="flex items-center justify-between text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span className="truncate">
              {t.statBenchmarks} / {t.statMemory}
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA] transition group-hover:text-[#09090B] dark:group-hover:text-[#FAFAFA]" />
          </div>
          <div className="tabular-nums text-[28px] font-semibold leading-[1.15] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {metrics
              ? `${metrics.counts.benchmarks} / ${metrics.counts.memory_rules}`
              : "—"}
          </div>
          <div className="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
            {metrics
              ? `${t.analyticsInflationRate}: ${Math.round((metrics.insights?.inflation_rate ?? 0) * 100)}%`
              : "—"}
          </div>
        </Link>

        <Link
          href="/analytics"
          className="group flex flex-col justify-between space-y-1 bg-white px-4 py-4 transition hover:bg-[#FAFAFA] sm:px-5 dark:bg-[#111113] dark:hover:bg-white/[0.03]"
        >
          <div className="flex items-center justify-between text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span>{t.navAnalytics}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA] transition group-hover:text-[#09090B] dark:group-hover:text-[#FAFAFA]" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                workerAlive ? "bg-emerald-500" : "bg-[#A1A1AA]"
              }`}
            />
            <span className="text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
              {workerAlive ? t.workerOnline : t.workerOffline}
            </span>
          </div>
          <div className="tabular-nums text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
            {metrics ? `${t.analyticsAvgScore}: ${metrics.insights?.avg_score ?? "—"}` : "—"}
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
                onClick={() => openAccountSettingsModal(quotaActionTab)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[12px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>{quotaActionBtnLabel}</span>
              </button>
            </section>
          );
        })()}

      {/* Quick-Start Role Preset Strip */}
      {canWrite && (
        <section className="space-y-2.5">
          <div className="text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.quickStartTitle}
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {PRESET_KEYS.map((key) => {
              const preset = JD_PRESETS[locale][key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => openDrawerWithPreset(key)}
                  className="group flex flex-col justify-between rounded-xl border border-black/[0.07] bg-white px-4 py-3 text-left transition hover:border-[#09090B]/30 hover:bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#111113] dark:hover:border-white/[0.22] dark:hover:bg-white/[0.03]"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                      {preset.label}
                    </span>
                    <Plus className="h-3.5 w-3.5 text-[#A1A1AA] transition group-hover:text-[#09090B] dark:group-hover:text-[#FAFAFA]" />
                  </div>
                  <div className="mt-1 truncate text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                    {preset.title}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Unified Screening Batches Panel */}
      <section className="overflow-hidden rounded-xl border border-black/[0.07] bg-white dark:border-white/[0.08] dark:bg-[#111113]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] px-4 py-3.5 sm:px-5 dark:border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.recentBatchesTitle}
            </h2>
            <div className="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-black/50">
              {(
                [
                  { id: "ALL", label: t.filterAllBatches },
                  { id: "COMPLETED", label: t.filterCompletedBatches },
                  { id: "RUNNING", label: t.filterRunningBatches },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    statusFilter === tab.id
                      ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                      : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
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
            <div className="relative w-full sm:w-64">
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
          <div className="p-4 sm:p-5">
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
        ) : recentBatches.length === 0 && hasActiveFilter ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <p className="max-w-md text-[14px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
              {t.noMatchingBatchesMsg}
            </p>
            <button
              type="button"
              onClick={() => {
                setBatchSearch("");
                setStatusFilter("ALL");
              }}
              className="inline-flex h-8 items-center rounded-lg border border-black/[0.1] px-3.5 text-[12px] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.14] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            >
              {t.clearFiltersBtn}
            </button>
          </div>
        ) : recentBatches.length === 0 ? (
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
                  onClick={() => openDrawerWithPreset(null)}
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
          <>
            {/* Mobile Compact Card List */}
            <div className="divide-y divide-black/[0.05] sm:hidden dark:divide-white/[0.06]">
              {recentBatches.map((batch) => {
                const isActive = batch.status === "RUNNING" || batch.status === "PENDING";
                const modeLabel = billingBadgeLabel(batch.billing_mode);
                return (
                  <div
                    key={batch.id}
                    onClick={() => router.push(`/batches/${batch.id}`)}
                    className="flex items-center justify-between gap-3 px-4 py-3.5 active:bg-[#FAFAFA] dark:active:bg-white/[0.03]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          {batch.job_title}
                        </span>
                        {modeLabel && (
                          <span className="shrink-0 rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[12px] text-[#71717A] dark:bg-white/[0.08] dark:text-[#A1A1AA]">
                            {modeLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                        <span className="inline-flex items-center gap-1">
                          {isActive ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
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
                        <span>·</span>
                        <span className="tabular-nums">
                          {batch.completed_files}/{batch.total_files}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {new Date(batch.created_at).toLocaleDateString(
                            locale === "zh" ? "zh-CN" : "en-US"
                          )}
                        </span>
                      </div>
                    </div>
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(batch)}
                          aria-label={t.deleteBtn}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A] hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                      <Link
                        href={`/batches/${batch.id}`}
                        aria-label={t.viewRankingBtn}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A]"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto sm:block">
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
                  {recentBatches.map((batch) => {
                    const pct =
                      batch.total_files > 0
                        ? Math.round(
                            ((batch.completed_files + batch.failed_files) / batch.total_files) * 100
                          )
                        : 0;
                    const isActive = batch.status === "RUNNING" || batch.status === "PENDING";
                    const modeLabel = billingBadgeLabel(batch.billing_mode);
                    return (
                      <tr
                        key={batch.id}
                        tabIndex={0}
                        onClick={() => router.push(`/batches/${batch.id}`)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            router.push(`/batches/${batch.id}`);
                          }
                        }}
                        className="group cursor-pointer transition hover:bg-[#FAFAFA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#09090B] dark:hover:bg-white/[0.03] dark:focus-visible:ring-[#FAFAFA]"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                              {batch.job_title}
                            </span>
                            {modeLabel && (
                              <span className="rounded-md border border-black/[0.08] px-1.5 py-0.5 text-[12px] leading-[1.2] text-[#71717A] dark:border-white/[0.12] dark:text-[#A1A1AA]">
                                {modeLabel}
                              </span>
                            )}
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
            </div>

            {hasMoreBatches && (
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
          </>
        )}
      </section>

      <NewBatchDrawer
        open={showNewDrawer}
        initialPreset={drawerPreset}
        onClose={() => {
          setShowNewDrawer(false);
          setDrawerPreset(null);
        }}
        onBatchCreated={(batchId) => {
          setShowNewDrawer(false);
          setDrawerPreset(null);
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
