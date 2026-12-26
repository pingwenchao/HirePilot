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
import { JD_PRESETS, JOB_FAMILIES, JdPresetKey, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const PRESET_KEYS: JdPresetKey[] = [...JOB_FAMILIES];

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
  const { locale, t, formatBatchStatus, formatJobFamily } = useI18n();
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
    <div className="space-y-6">
      {/* Executive Page Header */}
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 font-mono text-[13px] font-medium uppercase tracking-[0.05em] text-[var(--hp-text-tertiary)]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeWorkspace ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-text-tertiary)]"
              }`}
            />
            <span>{activeWorkspace ? activeWorkspace.name : t.wsPersonalContext}</span>
          </div>
          <h1 className="text-[20px] font-semibold leading-[1.25] tracking-[-0.025em] text-[var(--hp-text-primary)] sm:text-[24px]">
            {t.heroTitle}
          </h1>
          <p className="max-w-2xl text-[13px] leading-[1.55] text-[var(--hp-text-secondary)]">
            {t.heroSubtitle}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {!canWrite ? (
            <span className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-secondary)] shadow-card-sm">
              {t.wsViewerReadOnlyBadge}
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={handleRunDemo}
                disabled={runningDemo}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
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
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[13px] font-medium leading-[1.4] text-[var(--hp-action-fg)] shadow-sm transition hover:opacity-90"
              >
                <Plus className="h-4 w-4" />
                <span>{t.newBatchBtn}</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* 4 Separated Elevated KPI Cards */}
      <section className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
              {t.statBatches}
            </span>
            <span className="shrink-0 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-accent)]">
              {metrics ? `${(metrics.insights?.cache_hit_rate ?? 0).toFixed(0)}% HIT` : "L1"}
            </span>
          </div>
          <div className="mt-2.5 font-mono text-[24px] font-semibold leading-[1.15] tracking-[-0.03em] tabular-nums text-[var(--hp-text-primary)] sm:text-[24px]">
            {metrics ? metrics.counts.batches.toLocaleString() : recentBatches.length}
          </div>
          <div className="mt-1 text-[13px] text-[var(--hp-text-tertiary)]">
            {metrics
              ? `${t.analyticsCacheHitRate}: ${(metrics.insights?.cache_hit_rate ?? 0).toFixed(1)}%`
              : "—"}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
              {t.statResumes}
            </span>
            <span className="shrink-0 rounded-full bg-[var(--hp-success-bg)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-success-fg)]">
              {metrics ? `${(metrics.insights?.top_pick_rate ?? 0).toFixed(0)}% TOP` : "S/A"}
            </span>
          </div>
          <div className="mt-2.5 font-mono text-[24px] font-semibold leading-[1.15] tracking-[-0.03em] tabular-nums text-[var(--hp-text-primary)] sm:text-[24px]">
            {metrics ? metrics.counts.tasks.toLocaleString() : "—"}
          </div>
          <div className="mt-1 text-[13px] text-[var(--hp-text-tertiary)]">
            {metrics
              ? `${t.analyticsTopPickRate}: ${(metrics.insights?.top_pick_rate ?? 0).toFixed(1)}%`
              : "—"}
          </div>
        </div>

        <Link
          href="/knowledge"
          className="group rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm transition hover:border-[var(--hp-accent)]/40 sm:p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
              {t.statBenchmarks} / {t.statMemory}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-danger-fg)]">
              {metrics ? `${(metrics.insights?.inflation_rate ?? 0).toFixed(0)}% FLAG` : "RAG"}
            </span>
          </div>
          <div className="mt-2.5 font-mono text-[24px] font-semibold leading-[1.15] tracking-[-0.03em] tabular-nums text-[var(--hp-text-primary)] sm:text-[24px]">
            {metrics
              ? `${metrics.counts.benchmarks} / ${metrics.counts.memory_rules}`
              : "—"}
          </div>
          <div className="mt-1 flex items-center justify-between gap-1 text-[13px] text-[var(--hp-text-tertiary)]">
            <span className="truncate">
              {metrics
                ? `${t.analyticsInflationRate}: ${(metrics.insights?.inflation_rate ?? 0).toFixed(1)}%`
                : "—"}
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)] transition group-hover:text-[var(--hp-accent)]" />
          </div>
        </Link>

        <Link
          href="/analytics"
          className="group flex flex-col justify-between rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm transition hover:border-[var(--hp-accent)]/40 sm:p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
              {t.navAnalytics}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[13px] font-medium ${
                workerAlive
                  ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                  : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-tertiary)]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  workerAlive ? "bg-[var(--hp-success-fg)]" : "bg-[var(--hp-text-tertiary)]"
                }`}
              />
              <span>{workerAlive ? "LIVE" : "IDLE"}</span>
            </span>
          </div>
          <div className="mt-2.5 flex items-baseline gap-2">
            <span className="font-mono text-[24px] font-semibold leading-[1.15] tracking-[-0.03em] tabular-nums text-[var(--hp-text-primary)] sm:text-[24px]">
              {metrics && metrics.insights?.avg_score != null ? metrics.insights.avg_score : "—"}
            </span>
            <span className="text-[13px] text-[var(--hp-text-tertiary)]">{t.analyticsAvgScore}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-1 text-[13px] text-[var(--hp-text-tertiary)]">
            <span className="truncate">{workerAlive ? t.workerOnline : t.workerOffline}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)] transition group-hover:text-[var(--hp-accent)]" />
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
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-warn-fg)]/25 bg-[var(--hp-warn-bg)] px-5 py-3.5">
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold leading-[1.4] text-[var(--hp-text-primary)]">
                  {t.freeQuotaBannerTitle}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  {t.freeQuotaBannerDesc(left, limit)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openAccountSettingsModal(quotaActionTab)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90"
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
          <div className="font-mono text-[13px] font-medium uppercase tracking-[0.05em] text-[var(--hp-text-tertiary)]">
            {t.quickStartTitle}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {PRESET_KEYS.map((key) => {
              const preset = JD_PRESETS[locale][key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => openDrawerWithPreset(key)}
                  className="group flex flex-col justify-between rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 text-left shadow-card-sm transition hover:border-[var(--hp-accent)]/45"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-text-secondary)]">
                      {preset.label}
                    </span>
                    <Plus className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)] transition group-hover:text-[var(--hp-accent)]" />
                  </div>
                  <div className="mt-2 truncate text-[13px] font-semibold text-[var(--hp-text-primary)]">
                    {preset.title}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Unified Screening Batches Panel */}
      <section className="overflow-hidden rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                {t.recentBatchesTitle}
              </h2>
              <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[13px] font-medium tabular-nums text-[var(--hp-text-secondary)]">
                {metrics ? metrics.counts.batches : recentBatches.length}
              </span>
            </div>
            <div className="inline-flex rounded-lg bg-[var(--hp-bg-subtle)] p-0.5">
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
                  className={`rounded-md px-2.5 py-1 text-[13px] font-medium leading-[1.4] transition ${
                    statusFilter === tab.id
                      ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
              >
                {seeding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Database className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                )}
                <span>{t.seedBenchmarksBtn}</span>
              </button>
            )}
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-2 h-4 w-4 text-[var(--hp-text-tertiary)]" />
              <input
                type="text"
                value={batchSearch}
                onChange={(e) => setBatchSearch(e.target.value)}
                placeholder={t.searchBatchesPlaceholder}
                className="h-8 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] pl-9 pr-3 text-[13px] leading-[1.4] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="border-t border-[var(--hp-border-subtle)] p-4 sm:p-5">
            <TableSkeleton rows={5} />
          </div>
        ) : loadError && recentBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 border-t border-[var(--hp-border-subtle)] px-6 py-14 text-center">
            <p className="text-[14px] leading-[1.5] text-[var(--hp-danger-fg)]">
              {t.loadErrorRetryTitle}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                refreshDashboard();
              }}
              className="inline-flex h-9 items-center rounded-lg bg-[var(--hp-action-bg)] px-4 text-[13px] font-medium leading-[1.4] text-[var(--hp-action-fg)]"
            >
              {t.retryLoadBtn}
            </button>
          </div>
        ) : recentBatches.length === 0 && hasActiveFilter ? (
          <div className="flex flex-col items-center justify-center gap-3 border-t border-[var(--hp-border-subtle)] px-6 py-14 text-center">
            <p className="max-w-md text-[14px] leading-[1.5] text-[var(--hp-text-secondary)]">
              {t.noMatchingBatchesMsg}
            </p>
            <button
              type="button"
              onClick={() => {
                setBatchSearch("");
                setStatusFilter("ALL");
              }}
              className="inline-flex h-8 items-center rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)]"
            >
              {t.clearFiltersBtn}
            </button>
          </div>
        ) : recentBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-4 border-t border-[var(--hp-border-subtle)] px-6 py-16 text-center">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[var(--hp-text-tertiary)]">
              <FileStack className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-[16px] font-semibold text-[var(--hp-text-primary)]">
                {t.emptyBatchesTitle}
              </div>
              <p className="max-w-md text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                {t.emptyBatches}
              </p>
            </div>
            {canWrite && (
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => openDrawerWithPreset(null)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[13px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90"
                >
                  <Plus className="h-4 w-4" />
                  <span>{t.newBatchBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunDemo}
                  disabled={runningDemo}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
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
            <div className="divide-y divide-[var(--hp-border-subtle)] border-t border-[var(--hp-border-subtle)] sm:hidden">
              {recentBatches.map((batch) => {
                const isActive = batch.status === "RUNNING" || batch.status === "PENDING";
                const modeLabel = billingBadgeLabel(batch.billing_mode);
                return (
                  <div
                    key={batch.id}
                    onClick={() => router.push(`/batches/${batch.id}`)}
                    className="flex items-center justify-between gap-3 px-4 py-3.5 active:bg-[var(--hp-bg-canvas)]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14px] font-medium text-[var(--hp-text-primary)]">
                          {batch.job_title}
                        </span>
                        <span className="shrink-0 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                          {formatJobFamily(batch.job_family)}
                        </span>
                        {modeLabel && (
                          <span className="shrink-0 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 font-mono text-[13px] font-medium text-[var(--hp-accent)]">
                            {modeLabel}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--hp-text-secondary)]">
                        <span className="inline-flex items-center gap-1">
                          {isActive ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--hp-accent)]" />
                          ) : (
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                batch.status === "COMPLETED"
                                  ? "bg-[var(--hp-success-fg)]"
                                  : batch.status === "PARTIAL_FAILED"
                                    ? "bg-[var(--hp-warn-fg)]"
                                    : "bg-[var(--hp-danger-fg)]"
                              }`}
                            />
                          )}
                          <span>{formatBatchStatus(batch.status)}</span>
                        </span>
                        <span>·</span>
                        <span className="font-mono tabular-nums">
                          {batch.completed_files}/{batch.total_files}
                        </span>
                        <span>·</span>
                        <span className="font-mono tabular-nums">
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
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] hover:text-[var(--hp-danger-fg)]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                      <Link
                        href={`/batches/${batch.id}`}
                        aria-label={t.viewRankingBtn}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)]"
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
                <thead className="border-y border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] font-mono text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
                  <tr>
                    <th className="px-5 py-2.5">{t.colJobTitle}</th>
                    <th className="px-5 py-2.5">{t.colStatus}</th>
                    <th className="px-5 py-2.5">{t.colProgress}</th>
                    <th className="px-5 py-2.5">{t.colTokensCost}</th>
                    <th className="px-5 py-2.5 text-right">{t.colAction}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hp-border-subtle)] text-[13px] leading-[1.5]">
                  {recentBatches.map((batch) => {
                    const pct =
                      batch.total_files > 0
                        ? Math.round(
                            ((batch.completed_files + batch.failed_files) / batch.total_files) * 100
                          )
                        : 0;
                    const isActive = batch.status === "RUNNING" || batch.status === "PENDING";
                    const modeLabel = billingBadgeLabel(batch.billing_mode);
                    const statusStyle =
                      batch.status === "COMPLETED"
                        ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                        : isActive
                          ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                          : batch.status === "PARTIAL_FAILED"
                            ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                            : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]";
                    const barColor =
                      batch.status === "COMPLETED"
                        ? "bg-[var(--hp-success-fg)]"
                        : isActive
                          ? "bg-[var(--hp-accent)]"
                          : batch.status === "PARTIAL_FAILED"
                            ? "bg-[var(--hp-warn-fg)]"
                            : "bg-[var(--hp-danger-fg)]";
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
                        className="group cursor-pointer transition hover:bg-[var(--hp-bg-canvas)]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--hp-accent)]"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[var(--hp-text-primary)]">
                              {batch.job_title}
                            </span>
                            <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium leading-[1.2] text-[var(--hp-text-secondary)]">
                              {formatJobFamily(batch.job_family)}
                            </span>
                            {modeLabel ? (
                              <span className="rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 font-mono text-[13px] font-medium leading-[1.2] text-[var(--hp-accent)]">
                                {modeLabel}
                              </span>
                            ) : (
                              <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[13px] font-medium leading-[1.2] text-[var(--hp-text-tertiary)]">
                                Free
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
                            {batch.id.slice(0, 8)} ·{" "}
                            {new Date(batch.created_at).toLocaleString(
                              locale === "zh" ? "zh-CN" : "en-US"
                            )}
                          </div>
                        </td>

                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-[1.4] ${statusStyle}`}
                          >
                            {isActive ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  batch.status === "COMPLETED"
                                    ? "bg-[var(--hp-success-fg)]"
                                    : batch.status === "PARTIAL_FAILED"
                                      ? "bg-[var(--hp-warn-fg)]"
                                      : "bg-[var(--hp-danger-fg)]"
                                }`}
                              />
                            )}
                            <span>{formatBatchStatus(batch.status)}</span>
                          </span>
                        </td>

                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2.5">
                            <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
                              <div
                                className={`h-full rounded-full transition-all ${barColor}`}
                                style={{ width: `${Math.min(100, pct)}%` }}
                              />
                            </div>
                            <span className="font-mono text-[13px] tabular-nums leading-[1.4] text-[var(--hp-text-secondary)]">
                              {batch.completed_files}/{batch.total_files}
                              {batch.failed_files > 0 && (
                                <span className="ml-1.5 text-[var(--hp-danger-fg)]">
                                  ({t.failedCount(batch.failed_files)})
                                </span>
                              )}
                            </span>
                          </div>
                        </td>

                        <td className="px-5 py-3.5 font-mono text-[13px] tabular-nums leading-[1.4] text-[var(--hp-text-secondary)]">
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
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] opacity-80 transition hover:bg-[var(--hp-danger-bg)] hover:text-[var(--hp-danger-fg)] group-hover:opacity-100"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                            <Link
                              href={`/batches/${batch.id}`}
                              aria-label={t.viewRankingBtn}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] transition hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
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
              <div className="border-t border-[var(--hp-border-subtle)] px-5 py-3 text-center">
                <button
                  type="button"
                  onClick={handleLoadMoreBatches}
                  disabled={loadingMore}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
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
