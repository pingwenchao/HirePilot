"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { CandidateDrawer } from "@/components/CandidateDrawer";
import { RadarComparePanel } from "@/components/RadarComparePanel";
import { useToast } from "@/components/ToastProvider";
import {
  BatchDetail,
  TaskSummary,
  batchEventsUrl,
  getBatch,
  retryFailedBatch,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

type TierBand = "S" | "A" | "B" | "C";

function getCandidateTier(task: TaskSummary): TierBand {
  const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
  const score = task.final_score ?? 0;
  if (flags.length > 0 || score < 55) return "C";
  if (score >= 85) return "S";
  if (score >= 72) return "A";
  return "B";
}

function sanitizeCsvCell(raw: string | number | null | undefined): string {
  const str = String(raw ?? "");
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function BatchDetailPage() {
  const { t, formatBatchStatus, formatStage, formatTier, formatDimension } = useI18n();
  const { toast } = useToast();
  const params = useParams<{ id: string }>();
  const batchId = params.id;

  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "top" | "flagged">("all");
  const [sortBy, setSortBy] = useState<"score" | "latency" | "flags">("score");
  const [showRubric, setShowRubric] = useState(false);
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

  const handleExportCsv = () => {
    if (!batch) return;
    const headers = [
      "Rank",
      "Filename",
      "Tier",
      "Score",
      "Status",
      "Flags",
      "ModelRoute",
      "LatencyMs",
      "Tokens",
    ];
    const rows = batch.tasks.map((taskItem, idx) => {
      const flagCount = Array.isArray(taskItem.inflation_flags)
        ? taskItem.inflation_flags.length
        : 0;
      return [
        idx + 1,
        taskItem.filename,
        getCandidateTier(taskItem),
        taskItem.final_score !== null ? taskItem.final_score.toFixed(1) : "",
        taskItem.status,
        flagCount,
        taskItem.model_tier_used || "",
        taskItem.latency_ms,
        taskItem.token_usage,
      ]
        .map(sanitizeCsvCell)
        .join(",");
    });
    const csv = "\uFEFF" + [headers.map(sanitizeCsvCell).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `hirepilot-${batch.id.slice(0, 8)}-leaderboard.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success(t.exportCsvSuccess);
  };

  const visibleTasks = useMemo(() => {
    if (!batch) return [];
    const q = searchQuery.trim().toLowerCase();
    const filtered = batch.tasks.filter((item) => {
      if (q && !item.filename.toLowerCase().includes(q)) return false;
      const flags = Array.isArray(item.inflation_flags) ? item.inflation_flags : [];
      if (filterMode === "flagged") return flags.length > 0;
      if (filterMode === "top") {
        const tier = getCandidateTier(item);
        return tier === "S" || tier === "A";
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "latency") return a.latency_ms - b.latency_ms;
      if (sortBy === "flags") {
        const fa = Array.isArray(a.inflation_flags) ? a.inflation_flags.length : 0;
        const fb = Array.isArray(b.inflation_flags) ? b.inflation_flags.length : 0;
        return fb - fa;
      }
      return (b.final_score ?? -1) - (a.final_score ?? -1);
    });
  }, [batch, searchQuery, filterMode, sortBy]);

  const distribution = useMemo(() => {
    const tiers: Record<TierBand, number> = { S: 0, A: 0, B: 0, C: 0 };
    const routes = { light: 0, frontier: 0, fallback: 0 };
    for (const item of batch?.tasks || []) {
      tiers[getCandidateTier(item)] += 1;
      if (item.model_tier_used === "light_only") routes.light += 1;
      else if (item.model_tier_used === "light_plus_frontier") routes.frontier += 1;
      else if (item.model_tier_used) routes.fallback += 1;
    }
    return { tiers, routes };
  }, [batch]);

  if (loading && !batch) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-zinc-500" />
      </div>
    );
  }

  if (error && !batch) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-rose-200 bg-white p-6 text-center shadow-sm dark:border-rose-900/50 dark:bg-zinc-900">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-500" />
        <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          {t.loadFailedTitle}
        </h2>
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadBatch();
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t.retryBtn}</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t.backToConsole}</span>
          </Link>
        </div>
      </div>
    );
  }

  if (!batch) return null;

  const selectedCandidates = batch.tasks.filter((item) => selectedIds.includes(item.id));
  const rubric = batch.rubric_json as
    | {
        weights?: Record<string, number>;
        must_have_skills?: string[];
        red_flags?: string[];
      }
    | null;
  const rawWeights = rubric?.weights;
  const rubricWeights =
    rawWeights && typeof rawWeights === "object" && !Array.isArray(rawWeights) ? rawWeights : null;

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadBatch()}
            className="font-semibold underline"
          >
            {t.retryBtn}
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div>
          <Link
            href="/"
            className="mb-1.5 inline-flex items-center gap-1 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t.backToConsole}</span>
          </Link>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-2xl">
            {batch.job_title}
          </h1>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-400">
            {t.batchIdPrefix} {batch.id}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t.exportCsvBtn}</span>
          </button>

          {batch.failed_files > 0 && (
            <button
              type="button"
              onClick={handleRetryFailed}
              disabled={retrying}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
              <span>{t.retryFailedBtn(batch.failed_files)}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowRadar((prev) => !prev)}
            disabled={selectedCandidates.length < 2}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            <Radar className="h-3.5 w-3.5" />
            <span>{t.compareRadarBtn(selectedCandidates.length)}</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.kpiBatchStatus}
          </div>
          <div className="mt-1 flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            <span>{formatBatchStatus(batch.status)}</span>
            {(batch.status === "PENDING" || batch.status === "RUNNING") && (
              <Loader2 className="h-4 w-4 animate-spin text-teal-600" />
            )}
          </div>
          <div className="tabular-nums mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            {t.kpiStatusCaption(batch.completed_files, batch.total_files, batch.failed_files)}
          </div>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.kpiCacheHitRate}
          </div>
          <div className="tabular-nums mt-1 text-lg font-semibold text-teal-700 dark:text-teal-400">
            {(batch.cache_hit_rate * 100).toFixed(1)}%
          </div>
          <div className="tabular-nums mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            {t.kpiCacheCaption(batch.cache_hit_count, batch.total_files)}
          </div>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.kpiTokenUsage}
          </div>
          <div className="tabular-nums mt-1 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            {batch.total_tokens.toLocaleString()}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            {t.kpiTokenCaption}
          </div>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.kpiEstCost}
          </div>
          <div className="tabular-nums mt-1 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            ${batch.estimated_cost.toFixed(4)}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            {t.kpiCostCaption}
          </div>
        </div>
      </div>

      {/* Tier Distribution & Planner Rubric */}
      <div className="grid gap-3 lg:grid-cols-12">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-7">
          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t.tierDistTitle}
          </span>
          <div className="tabular-nums flex flex-wrap items-center gap-2 text-[11px]">
            <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              S: {distribution.tiers.S}
            </span>
            <span className="rounded bg-blue-100 px-2 py-0.5 font-semibold text-blue-800 dark:bg-blue-950/60 dark:text-blue-300">
              A: {distribution.tiers.A}
            </span>
            <span className="rounded bg-zinc-100 px-2 py-0.5 font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              B: {distribution.tiers.B}
            </span>
            <span className="rounded bg-rose-100 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
              C: {distribution.tiers.C}
            </span>
            <span className="mx-1 text-zinc-300 dark:text-zinc-700">|</span>
            <span className="text-zinc-500 dark:text-zinc-400">
              Tier-1: {distribution.routes.light} · Tier-2: {distribution.routes.frontier}
              {distribution.routes.fallback > 0 ? ` · Fallback: ${distribution.routes.fallback}` : ""}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-5">
          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
            {t.rubricToggleTitle}
          </span>
          <button
            type="button"
            onClick={() => setShowRubric((prev) => !prev)}
            disabled={!rubric}
            className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800 disabled:opacity-40 dark:text-teal-400"
          >
            <span>{showRubric ? t.rubricHide : t.rubricShow}</span>
            {showRubric ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {showRubric && rubric && (
        <div className="grid gap-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900 md:grid-cols-3">
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {t.rubricToggleTitle}
            </div>
            {rubricWeights &&
              Object.entries(rubricWeights).map(([k, val]) => (
                <div key={k} className="space-y-1">
                  <div className="flex justify-between text-[11px] text-zinc-600 dark:text-zinc-400">
                    <span>{formatDimension(k)}</span>
                    <span className="tabular-nums font-medium">{val}%</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-zinc-800 dark:bg-zinc-200"
                      style={{ width: `${Math.min(100, Number(val))}%` }}
                    />
                  </div>
                </div>
              ))}
          </div>

          <div>
            <div className="mb-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {t.rubricMustHave}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(rubric.must_have_skills || []).map((skill, idx) => (
                <span
                  key={idx}
                  className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                >
                  {skill}
                </span>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {t.rubricRedFlags}
            </div>
            <ul className="space-y-1 text-xs text-rose-700 dark:text-rose-300">
              {(rubric.red_flags || []).map((flag, idx) => (
                <li key={idx}>• {flag}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Recharts Radar Panel */}
      {showRadar && selectedCandidates.length >= 2 && (
        <RadarComparePanel
          candidates={selectedCandidates}
          weights={rubricWeights}
          onClose={() => setShowRadar(false)}
        />
      )}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchCandidatesPlaceholder}
              className="h-8 w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-3 text-xs text-zinc-800 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:focus:border-zinc-400"
            />
          </div>

          <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
            {(["all", "top", "flagged"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  filterMode === mode
                    ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
                }`}
              >
                {mode === "all"
                  ? t.filterAll
                  : mode === "top"
                    ? t.filterTopPicks
                    : t.filterFlagged}
              </button>
            ))}
          </div>
        </div>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as "score" | "latency" | "flags")}
          className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-700 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
        >
          <option value="score">{t.sortScoreDesc}</option>
          <option value="latency">{t.sortLatencyAsc}</option>
          <option value="flags">{t.sortFlagsDesc}</option>
        </select>
      </div>

      {/* Candidate Ranking Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-zinc-200 bg-zinc-50/80 text-[11px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-400">
            <tr>
              <th className="w-10 px-4 py-2.5">{t.colCmp}</th>
              <th className="px-4 py-2.5">{t.colRankResume}</th>
              <th className="px-4 py-2.5">{t.colScore}</th>
              <th className="px-4 py-2.5">{t.colVerdict}</th>
              <th className="px-4 py-2.5">{t.colInflation}</th>
              <th className="px-4 py-2.5">{t.colModelTier}</th>
              <th className="px-4 py-2.5">{t.colLatencyTokens}</th>
              <th className="px-4 py-2.5 text-right">{t.colDeepReport}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
            {visibleTasks.map((taskItem, index) => {
              const flags = Array.isArray(taskItem.inflation_flags) ? taskItem.inflation_flags : [];
              const flagCount = flags.length;
              const highFlag = flags.some((f) => (f?.severity ?? "").toLowerCase() === "high");
              const tier = getCandidateTier(taskItem);
              const verdictText =
                tier === "S"
                  ? t.verdictStrongHire
                  : tier === "A"
                    ? t.verdictInterview
                    : tier === "B"
                      ? t.verdictReview
                      : t.verdictRisk;

              return (
                <tr
                  key={taskItem.id}
                  className="transition hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40"
                >
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(taskItem.id)}
                      onChange={() => toggleSelect(taskItem.id)}
                      disabled={taskItem.status !== "SUCCEEDED"}
                      className="rounded border-zinc-300 dark:border-zinc-700"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => setDrawerTaskId(taskItem.id)}
                      className="text-left font-medium text-zinc-900 hover:underline dark:text-zinc-100"
                    >
                      <span className="tabular-nums mr-1.5 text-zinc-400">#{index + 1}</span>
                      {taskItem.filename}
                    </button>
                    <div className="text-[10px] text-zinc-400">{formatStage(taskItem.status)}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`tabular-nums inline-flex min-w-[3rem] justify-center rounded-md px-2 py-0.5 text-xs font-semibold ${
                        (taskItem.final_score ?? 0) >= 85
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : (taskItem.final_score ?? 0) >= 70
                            ? "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                            : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                      }`}
                    >
                      {taskItem.final_score !== null ? taskItem.final_score.toFixed(1) : "-"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="inline-flex items-center gap-1.5">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold ${
                          tier === "S"
                            ? "bg-emerald-600 text-white"
                            : tier === "A"
                              ? "bg-blue-600 text-white"
                              : tier === "B"
                                ? "bg-zinc-600 text-white"
                                : "bg-rose-600 text-white"
                        }`}
                      >
                        {tier}
                      </span>
                      <span className="font-medium text-zinc-700 dark:text-zinc-300">
                        {verdictText}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {flagCount > 0 ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          highFlag
                            ? "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                            : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        <span>{t.flagsCount(flagCount)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{t.cleanLabel}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-zinc-600 dark:text-zinc-300">
                    {formatTier(taskItem.model_tier_used)}
                  </td>
                  <td className="tabular-nums px-4 py-3 text-zinc-500 dark:text-zinc-400">
                    {taskItem.latency_ms}ms · {taskItem.token_usage.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setDrawerTaskId(taskItem.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      <Eye className="h-3 w-3" />
                      <span>{t.inspectBtn}</span>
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
