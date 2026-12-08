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
import { BatchDetail, getBatch, retryFailedBatch } from "@/lib/api";

export default function BatchDetailPage() {
  const params = useParams<{ id: string }>();
  const batchId = params.id;

  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showRadar, setShowRadar] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);

  const loadBatch = useCallback(async () => {
    try {
      const data = await getBatch(batchId);
      setBatch(data);
    } finally {
      setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    loadBatch();
  }, [loadBatch]);

  const handleRetryFailed = async () => {
    setRetrying(true);
    try {
      await retryFailedBatch(batchId);
      await loadBatch();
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

  if (loading || !batch) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
      </div>
    );
  }

  const visibleTasks = onlyFlagged
    ? batch.tasks.filter((t) => (t.inflation_flags?.length ?? 0) > 0)
    : batch.tasks;

  const selectedCandidates = batch.tasks.filter((t) => selectedIds.includes(t.id));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/"
            className="mb-1 inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Console
          </Link>
          <h1 className="text-2xl font-bold text-white">{batch.job_title}</h1>
          <p className="text-xs text-slate-400">Batch ID: {batch.id}</p>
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
              Retry Failed ({batch.failed_files})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRadar((prev) => !prev)}
            disabled={selectedCandidates.length < 2}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
          >
            <Radar className="h-3.5 w-3.5" />
            Compare Radar ({selectedCandidates.length}/3)
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Batch Status</div>
          <div className="mt-1 text-lg font-bold text-white">{batch.status}</div>
          <div className="text-[11px] text-slate-400">
            {batch.completed_files}/{batch.total_files} succeeded · {batch.failed_files} failed
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">L1 SHA-256 Cache Hit Rate</div>
          <div className="mt-1 text-lg font-bold text-emerald-300">
            {(batch.cache_hit_rate * 100).toFixed(1)}%
          </div>
          <div className="text-[11px] text-slate-400">
            {batch.cache_hit_count} / {batch.total_files} skipped redundant parse
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Total Token Usage</div>
          <div className="mt-1 text-lg font-bold text-white">
            {batch.total_tokens.toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-400">Tiered Light + Frontier Routing</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Estimated Cost</div>
          <div className="mt-1 text-lg font-bold text-indigo-300">
            ${batch.estimated_cost.toFixed(4)}
          </div>
          <div className="text-[11px] text-slate-400">Batch Planner rubric cached once</div>
        </div>
      </div>

      {/* Recharts Radar Panel */}
      {showRadar && selectedCandidates.length >= 2 && (
        <RadarComparePanel
          candidates={selectedCandidates}
          onClose={() => setShowRadar(false)}
        />
      )}

      {/* Filter Bar */}
      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-400">
          Select 2–3 candidates using checkboxes to launch Recharts multi-dimensional comparison.
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={onlyFlagged}
            onChange={(e) => setOnlyFlagged(e.target.checked)}
            className="rounded border-slate-700 bg-slate-900 text-rose-500"
          />
          Show Inflation-Flagged Only
        </label>
      </div>

      {/* Candidate Ranking Table */}
      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
            <tr>
              <th className="w-10 px-4 py-3">Cmp</th>
              <th className="px-4 py-3">Rank &amp; Resume</th>
              <th className="px-4 py-3">Score</th>
              <th className="px-4 py-3">Inflation / Risk</th>
              <th className="px-4 py-3">Model Tier</th>
              <th className="px-4 py-3">Latency / Tokens</th>
              <th className="px-4 py-3 text-right">Deep Report</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {visibleTasks.map((t, index) => {
              const flagCount = t.inflation_flags?.length ?? 0;
              const highFlag = t.inflation_flags?.some(
                (f) => f.severity?.toLowerCase() === "high"
              );
              return (
                <tr key={t.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(t.id)}
                      onChange={() => toggleSelect(t.id)}
                      disabled={t.status !== "SUCCEEDED"}
                      className="rounded border-slate-600 bg-slate-950"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">
                      #{index + 1} · {t.filename}
                    </div>
                    <div className="text-[10px] text-slate-500">{t.status}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-md px-2.5 py-1 text-sm font-bold ${
                        (t.final_score ?? 0) >= 80
                          ? "bg-emerald-500/15 text-emerald-300"
                          : (t.final_score ?? 0) >= 60
                            ? "bg-indigo-500/15 text-indigo-300"
                            : "bg-slate-800 text-slate-300"
                      }`}
                    >
                      {t.final_score !== null ? t.final_score.toFixed(1) : "-"}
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
                        {flagCount} flag(s)
                      </span>
                    ) : (
                      <span className="text-emerald-400">Clean</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-300">{t.model_tier_used || "-"}</td>
                  <td className="px-4 py-3 text-slate-400">
                    {t.latency_ms}ms · {t.token_usage.toLocaleString()} tok
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setDrawerTaskId(t.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-indigo-500 hover:text-white"
                    >
                      <Eye className="h-3.5 w-3.5" /> Inspect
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
