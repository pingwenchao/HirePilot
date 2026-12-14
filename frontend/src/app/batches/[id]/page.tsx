"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  Loader2,
  Radar,
  RefreshCw,
} from "lucide-react";
import { CandidateDrawer } from "@/components/CandidateDrawer";
import { RadarComparePanel } from "@/components/RadarComparePanel";
import {
  BatchDetail,
  batchEventsUrl,
  getBatch,
  retryFailedBatch,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

export default function BatchDetailPage() {
  const { t, formatBatchStatus, formatStage, formatTier } = useI18n();
  const params = useParams<{ id: string }>();
  const batchId = params.id;

  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showRadar, setShowRadar] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);

  const loadBatch = useCallback(async () => {
    try {
      setError(null);
      const data = await getBatch(batchId);
      setBatch(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.loadBatchDefaultError);
    } finally {
      setLoading(false);
    }
  }, [batchId, t.loadBatchDefaultError]);

  useEffect(() => {
    setLoading(true);
    loadBatch();
  }, [loadBatch]);

  // Subscribe to SSE (plus lightweight fallback polling) whenever batch is active (PENDING/RUNNING),
  // including immediately after Retry Failed re-queues tasks.
  const batchStatus = batch?.status;
  useEffect(() => {
    if (batchStatus !== "PENDING" && batchStatus !== "RUNNING") {
      return;
    }

    const es = new EventSource(batchEventsUrl(batchId));
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        loadBatch();
      }, 250);
    };

    es.addEventListener("progress", scheduleRefresh);
    es.addEventListener("done", () => {
      es.close();
      loadBatch();
    });

    const pollInterval = setInterval(() => {
      loadBatch();
    }, 5000);

    return () => {
      es.close();
      clearInterval(pollInterval);
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [batchId, batchStatus, loadBatch]);

  const handleRetryFailed = async () => {
    setRetrying(true);
    setError(null);
    try {
      await retryFailedBatch(batchId);
      await loadBatch();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.requeueDefaultError);
    } finally {
      setRetrying(false);
    }
  };

  const toggleSelect = (taskId: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(taskId)) return prev.filter((id) => id !== taskId);
      if (prev.length >= 3) return [...prev.slice(1), taskId];
      return [...prev, taskId];
    });
  };

  if (loading && !batch) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
      </div>
    );
  }

  if (error && !batch) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-6 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-400" />
        <h2 className="text-base font-semibold text-white">{t.loadFailedTitle}</h2>
        <p className="text-xs text-rose-200">{error}</p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadBatch();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t.retryBtn}
          </button>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t.backToConsole}
          </Link>
        </div>
      </div>
    );
  }

  if (!batch) {
    return null;
  }

  const visibleTasks = onlyFlagged
    ? batch.tasks.filter((t) => Array.isArray(t.inflation_flags) && t.inflation_flags.length > 0)
    : batch.tasks;

  const selectedCandidates = batch.tasks.filter((t) => selectedIds.includes(t.id));
  const rawWeights = batch.rubric_json?.weights;
  const rubricWeights =
    rawWeights && typeof rawWeights === "object" && !Array.isArray(rawWeights)
      ? (rawWeights as Record<string, number>)
      : null;

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center justify-between rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadBatch()}
            className="font-semibold text-rose-100 underline hover:text-white"
          >
            {t.retryBtn}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/"
            className="mb-1 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> {t.backToConsole}
          </Link>
          <h1 className="text-2xl font-bold text-white">{batch.job_title}</h1>
          <p className="text-xs text-slate-400">
            {t.batchIdPrefix} {batch.id}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {batch.failed_files > 0 && (
            <button
              type="button"
              onClick={handleRetryFailed}
              disabled={retrying}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
              {t.retryFailedBtn(batch.failed_files)}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRadar((prev) => !prev)}
            disabled={selectedCandidates.length < 2}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
          >
            <Radar className="h-3.5 w-3.5" />
            {t.compareRadarBtn(selectedCandidates.length)}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">{t.kpiBatchStatus}</div>
          <div className="mt-1 flex items-center gap-2 text-lg font-bold text-white">
            <span>{formatBatchStatus(batch.status)}</span>
            {(batch.status === "PENDING" || batch.status === "RUNNING") && (
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
            )}
          </div>
          <div className="text-[11px] text-slate-400">
            {t.kpiStatusCaption(batch.completed_files, batch.total_files, batch.failed_files)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">{t.kpiCacheHitRate}</div>
          <div className="mt-1 text-lg font-bold text-emerald-300">
            {(batch.cache_hit_rate * 100).toFixed(1)}%
          </div>
          <div className="text-[11px] text-slate-400">
            {t.kpiCacheCaption(batch.cache_hit_count, batch.total_files)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">{t.kpiTokenUsage}</div>
          <div className="mt-1 text-lg font-bold text-white">
            {batch.total_tokens.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400">{t.kpiTokenCaption}</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">{t.kpiEstCost}</div>
          <div className="mt-1 text-lg font-bold text-indigo-300">
            ${batch.estimated_cost.toFixed(4)}
          </div>
          <div className="text-[11px] text-slate-400">{t.kpiCostCaption}</div>
        </div>
      </div>

      {/* Recharts Radar Panel */}
      {showRadar && selectedCandidates.length >= 2 && (
        <RadarComparePanel
          candidates={selectedCandidates}
          weights={rubricWeights}
          onClose={() => setShowRadar(false)}
        />
      )}

      {/* Filter Bar */}
      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-400">{t.radarSelectHint}</div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={onlyFlagged}
            onChange={(e) => setOnlyFlagged(e.target.checked)}
            className="rounded border-slate-700 bg-slate-900 text-rose-500"
          />
          {t.onlyFlaggedLabel}
        </label>
      </div>

      {/* Candidate Ranking Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
            <tr>
              <th className="w-10 px-4 py-3">{t.colCmp}</th>
              <th className="px-4 py-3">{t.colRankResume}</th>
              <th className="px-4 py-3">{t.colScore}</th>
              <th className="px-4 py-3">{t.colInflation}</th>
              <th className="px-4 py-3">{t.colModelTier}</th>
              <th className="px-4 py-3">{t.colLatencyTokens}</th>
              <th className="px-4 py-3 text-right">{t.colDeepReport}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {visibleTasks.map((taskItem, index) => {
              const flags = Array.isArray(taskItem.inflation_flags) ? taskItem.inflation_flags : [];
              const flagCount = flags.length;
              const highFlag = flags.some((f) => (f?.severity ?? "").toLowerCase() === "high");
              return (
                <tr key={taskItem.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(taskItem.id)}
                      onChange={() => toggleSelect(taskItem.id)}
                      disabled={taskItem.status !== "SUCCEEDED"}
                      className="rounded border-slate-600 bg-slate-950"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">
                      #{index + 1} · {taskItem.filename}
                    </div>
                    <div className="text-[10px] text-slate-500">{formatStage(taskItem.status)}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-md px-2.5 py-1 text-sm font-bold ${
                        (taskItem.final_score ?? 0) >= 80
                          ? "bg-emerald-500/15 text-emerald-300"
                          : (taskItem.final_score ?? 0) >= 60
                            ? "bg-indigo-500/15 text-indigo-300"
                            : "bg-slate-800 text-slate-300"
                      }`}
                    >
                      {taskItem.final_score !== null ? taskItem.final_score.toFixed(1) : "-"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {flagCount > 0 ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          highFlag
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        {t.flagsCount(flagCount)}
                      </span>
                    ) : (
                      <span className="text-emerald-400">{t.cleanLabel}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {formatTier(taskItem.model_tier_used)}
                  </td>
                  <td className="px-4 py-3 text-slate-400">
                    {taskItem.latency_ms}ms · {taskItem.token_usage.toLocaleString()} {t.tokUnit}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setDrawerTaskId(taskItem.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-indigo-500 hover:text-white"
                    >
                      <Eye className="h-3.5 w-3.5" /> {t.inspectBtn}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {drawerTaskId && (
        <CandidateDrawer
          taskId={drawerTaskId}
          onClose={() => setDrawerTaskId(null)}
          onFeedbackSaved={loadBatch}
        />
      )}
    </div>
  );
}
