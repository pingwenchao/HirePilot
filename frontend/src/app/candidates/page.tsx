"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Search, ShieldCheck } from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { CandidateDrawer } from "@/components/CandidateDrawer";
import { TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import {
  PipelineStage,
  TalentPoolItem,
  listTalentPoolPage,
  updateTaskStage,
} from "@/lib/api";
import { PIPELINE_STAGES, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

export default function TalentPoolPage() {
  return (
    <AuthGate>
      <TalentPoolWorkspace />
    </AuthGate>
  );
}

function TalentPoolWorkspace() {
  const { t, formatPipelineStage } = useI18n();
  const { canWrite, workspaceVersion } = useWorkspace();
  const { toast } = useToast();

  const [items, setItems] = useState<TalentPoolItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [minScore, setMinScore] = useState<number>(0);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);

  const loadPool = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await listTalentPoolPage({
        q,
        minScore,
        pipelineStage: stageFilter || undefined,
        flaggedOnly,
        limit: 50,
        offset: 0,
      });
      setItems(data.items);
      setHasMore(data.has_more);
    } catch (err) {
      setLoadError(true);
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setLoading(false);
    }
  }, [q, minScore, stageFilter, flaggedOnly, toast, t.loadErrorRetryTitle]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const next = await listTalentPoolPage({
        q,
        minScore,
        pipelineStage: stageFilter || undefined,
        flaggedOnly,
        limit: 50,
        offset: items.length,
      });
      setItems((prev) => [...prev, ...next.items]);
      setHasMore(next.has_more);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPool();
    }, 220);
    return () => clearTimeout(timer);
  }, [loadPool, workspaceVersion]);

  const handleStageChange = async (taskId: string, nextStage: PipelineStage) => {
    setItems((prev) =>
      prev.map((item) => (item.id === taskId ? { ...item, pipeline_stage: nextStage } : item))
    );
    try {
      await updateTaskStage(taskId, { pipeline_stage: nextStage });
      toast.success(t.stageUpdatedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update stage.");
      loadPool();
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
          {t.talentTitle}
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
          {t.talentSubtitle}
        </p>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-black/[0.07] bg-white p-4 dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#6E6E73]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t.talentSearchPlaceholder}
              className="h-9 w-full rounded-full border border-black/[0.08] bg-[#F5F5F7]/70 pl-9 pr-4 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
            />
          </div>

          <div className="inline-flex flex-wrap rounded-full bg-[#F5F5F7] p-1 dark:bg-black/50">
            <button
              type="button"
              onClick={() => setStageFilter("")}
              className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                stageFilter === ""
                  ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                  : "text-[#6E6E73] dark:text-[#A1A1A6]"
              }`}
            >
              {t.filterAll}
            </button>
            {PIPELINE_STAGES.map((stg) => (
              <button
                key={stg}
                type="button"
                onClick={() => setStageFilter(stg)}
                className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                  stageFilter === stg
                    ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                    : "text-[#6E6E73] dark:text-[#A1A1A6]"
                }`}
              >
                {formatPipelineStage(stg)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            <span>{t.talentMinScoreLabel}</span>
            <select
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
              className="h-8 rounded-full border border-black/[0.08] bg-[#F5F5F7] px-3 text-[12px] leading-[1.4] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
            >
              <option value={0}>0+</option>
              <option value={60}>60+</option>
              <option value={75}>75+</option>
              <option value={85}>85+</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => setFlaggedOnly((prev) => !prev)}
            className={`h-8 rounded-full border px-3 text-[12px] leading-[1.4] font-medium transition ${
              flaggedOnly
                ? "border-rose-400 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                : "border-black/[0.08] bg-white text-[#6E6E73] dark:border-white/[0.12] dark:bg-black/40 dark:text-[#A1A1A6]"
            }`}
          >
            {t.filterFlagged}
          </button>
        </div>
      </div>

      {/* Results Table */}
      {loading ? (
        <TableSkeleton rows={6} />
      ) : loadError && items.length === 0 ? (
        <div className="space-y-3 rounded-2xl border border-rose-200 bg-rose-50/60 p-10 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
          <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
            {t.loadErrorRetryTitle}
          </p>
          <button
            type="button"
            onClick={loadPool}
            className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-5 text-[14px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
          >
            {t.retryLoadBtn}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-black/[0.07] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#161617]">
          {t.talentEmpty}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-black/[0.07] bg-white dark:border-white/[0.1] dark:bg-[#161617]">
          <table className="w-full text-left">
            <thead className="border-b border-black/[0.06] text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:border-white/[0.08] dark:text-[#A1A1A6]">
              <tr>
                <th className="px-5 py-3">{t.colRankResume}</th>
                <th className="px-5 py-3">{t.talentColRole}</th>
                <th className="px-5 py-3">{t.colScore}</th>
                <th className="px-5 py-3">{t.colPipelineStage}</th>
                <th className="px-5 py-3">{t.talentColSkills}</th>
                <th className="px-5 py-3">{t.colInflation}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] text-[14px] leading-[1.5] dark:divide-white/[0.06]">
              {items.map((cand) => {
                const flags = Array.isArray(cand.inflation_flags) ? cand.inflation_flags : [];
                return (
                  <tr
                    key={cand.id}
                    onClick={() => setDrawerTaskId(cand.id)}
                    className="cursor-pointer transition hover:bg-[#F5F5F7]/70 dark:hover:bg-white/[0.04]"
                  >
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {cand.filename}
                      </div>
                      {cand.reviewer_notes && (
                        <div className="line-clamp-1 text-[12px] leading-[1.4] text-[#6E6E73]">
                          {cand.reviewer_notes}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3.5" onClick={(e) => e.stopPropagation()}>
                      <Link
                        href={`/batches/${cand.batch_id}`}
                        className="text-[14px] leading-[1.4] text-[#6E6E73] hover:text-[#0071E3] dark:text-[#A1A1A6]"
                      >
                        {cand.job_title}
                      </Link>
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`tabular-nums inline-flex min-w-[3.2rem] justify-center rounded-full px-2.5 py-0.5 text-[14px] leading-[1.4] font-semibold ${
                          (cand.final_score ?? 0) >= 85
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : (cand.final_score ?? 0) >= 72
                              ? "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                              : "bg-[#F5F5F7] text-[#1D1D1F] dark:bg-white/[0.1] dark:text-[#F5F5F7]"
                        }`}
                      >
                        {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                      </span>
                    </td>
                    <td className="px-5 py-3.5" onClick={(e) => e.stopPropagation()}>
                      <select
                        value={cand.pipeline_stage || "NEW"}
                        disabled={!canWrite}
                        onChange={(e) =>
                          handleStageChange(cand.id, e.target.value as PipelineStage)
                        }
                        className="h-8 rounded-full border border-black/[0.08] bg-[#F5F5F7] px-2.5 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] outline-none disabled:opacity-60 dark:border-white/[0.12] dark:bg-white/[0.08] dark:text-[#F5F5F7]"
                      >
                        {PIPELINE_STAGES.map((stg) => (
                          <option key={stg} value={stg}>
                            {formatPipelineStage(stg)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex max-w-[220px] flex-wrap gap-1">
                        {(cand.skills || []).slice(0, 4).map((skill) => (
                          <span
                            key={skill}
                            className="rounded-full bg-[#F5F5F7] px-2 py-0.5 font-mono text-[12px] leading-[1.3] text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#F5F5F7]"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      {flags.length > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>{t.flagsCount(flags.length)}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[12px] leading-[1.4] text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>{t.cleanLabel}</span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {hasMore && (
            <div className="border-t border-black/[0.06] px-5 py-3 text-center dark:border-white/[0.08]">
              <button
                type="button"
                onClick={handleLoadMore}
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

      {drawerTaskId && (() => {
        const idx = items.findIndex((c) => c.id === drawerTaskId);
        return (
          <CandidateDrawer
            taskId={drawerTaskId}
            onClose={() => setDrawerTaskId(null)}
            onFeedbackSaved={loadPool}
            onPrev={idx > 0 ? () => setDrawerTaskId(items[idx - 1].id) : undefined}
            onNext={idx >= 0 && idx < items.length - 1 ? () => setDrawerTaskId(items[idx + 1].id) : undefined}
            currentIndex={idx >= 0 ? idx : undefined}
            totalCount={items.length}
          />
        );
      })()}
    </div>
  );
}
