"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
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
  const reqIdRef = useRef(0);
  const prevWsVersionRef = useRef(workspaceVersion);
  const itemsLengthRef = useRef(0);
  itemsLengthRef.current = items.length;

  const loadPool = useCallback(
    async (silent = false, limitOverride?: number) => {
      const reqId = ++reqIdRef.current;
      if (!silent) {
        setLoading(true);
        setLoadError(false);
      }
      try {
        const data = await listTalentPoolPage({
          q,
          minScore,
          pipelineStage: stageFilter || undefined,
          flaggedOnly,
          limit: Math.max(50, limitOverride ?? 50),
          offset: 0,
        });
        if (reqId !== reqIdRef.current) return;
        setItems(data.items);
        setHasMore(data.has_more);
        setLoadError(false);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent) setLoadError(true);
        toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
      } finally {
        if (reqId === reqIdRef.current && !silent) {
          setLoading(false);
        }
      }
    },
    [q, minScore, stageFilter, flaggedOnly, toast, t.loadErrorRetryTitle]
  );

  const handleLoadMore = async () => {
    if (loadingMore || !hasMore) return;
    const reqId = reqIdRef.current;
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
      if (reqId !== reqIdRef.current) return;
      setItems((prev) => [...prev, ...next.items]);
      setHasMore(next.has_more);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      if (reqId === reqIdRef.current) {
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    if (prevWsVersionRef.current !== workspaceVersion) {
      prevWsVersionRef.current = workspaceVersion;
      setItems([]);
      setHasMore(false);
      setDrawerTaskId(null);
      setLoading(true);
    }
    const timer = setTimeout(() => {
      loadPool(false);
    }, 220);
    return () => clearTimeout(timer);
  }, [loadPool, workspaceVersion]);

  const handleFeedbackSaved = useCallback(() => {
    loadPool(true, Math.max(50, itemsLengthRef.current));
  }, [loadPool]);

  const handleStageChange = async (taskId: string, nextStage: PipelineStage) => {
    setItems((prev) =>
      prev.map((item) => (item.id === taskId ? { ...item, pipeline_stage: nextStage } : item))
    );
    try {
      await updateTaskStage(taskId, { pipeline_stage: nextStage });
      toast.success(t.stageUpdatedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update stage.");
      loadPool(true, Math.max(50, itemsLengthRef.current));
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
          {t.talentTitle}
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#71717A] dark:text-[#A1A1AA]">
          {t.talentSubtitle}
        </p>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#71717A] dark:text-[#A1A1AA]" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t.talentSearchPlaceholder}
              className="h-9 w-full rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 pl-9 pr-4 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
            />
          </div>

          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-[#F4F4F5] p-1 dark:bg-[#18181B]">
            <button
              type="button"
              onClick={() => setStageFilter("")}
              className={`rounded-md px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                stageFilter === ""
                  ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
              }`}
            >
              {t.filterAll}
            </button>
            {PIPELINE_STAGES.map((stg) => (
              <button
                key={stg}
                type="button"
                onClick={() => setStageFilter(stg)}
                className={`rounded-md px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                  stageFilter === stg
                    ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                    : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                }`}
              >
                {formatPipelineStage(stg)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span>{t.talentMinScoreLabel}</span>
            <select
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
              className="h-8 rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-3 text-[12px] leading-[1.4] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
            >
              <option value={0} className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">0+</option>
              <option value={60} className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">60+</option>
              <option value={75} className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">75+</option>
              <option value={85} className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">85+</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => setFlaggedOnly((prev) => !prev)}
            className={`h-8 rounded-lg border px-3 text-[12px] leading-[1.4] font-medium transition ${
              flaggedOnly
                ? "border-rose-400 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                : "border-black/[0.08] bg-white text-[#71717A] hover:text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
            }`}
          >
            {t.filterFlagged}
          </button>
        </div>
      </div>

      {/* Results Table + Mobile Cards */}
      {loading ? (
        <TableSkeleton rows={6} />
      ) : loadError && items.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/60 p-8 sm:p-10 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
          <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
            {t.loadErrorRetryTitle}
          </p>
          <button
            type="button"
            onClick={() => loadPool(false)}
            className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            {t.retryLoadBtn}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-black/[0.08] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#111113] dark:text-[#A1A1AA]">
          {t.talentEmpty}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Mobile Cards */}
          <div className="space-y-2.5 sm:hidden">
            {items.map((cand) => {
              const flags = Array.isArray(cand.inflation_flags) ? cand.inflation_flags : [];
              return (
                <div
                  key={cand.id}
                  tabIndex={0}
                  role="button"
                  aria-label={cand.filename}
                  onClick={() => setDrawerTaskId(cand.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDrawerTaskId(cand.id);
                    }
                  }}
                  className="space-y-2.5 rounded-xl border border-black/[0.08] bg-white p-4 transition hover:border-black/20 dark:border-white/[0.1] dark:bg-[#111113]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                        {cand.filename}
                      </div>
                      <Link
                        href={`/batches/${cand.batch_id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-[12px] text-[#71717A] hover:underline dark:text-[#A1A1AA]"
                      >
                        {cand.job_title}
                      </Link>
                    </div>
                    <span
                      className={`tabular-nums shrink-0 rounded-md px-2.5 py-0.5 text-[14px] font-semibold ${
                        (cand.final_score ?? 0) >= 85
                          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : (cand.final_score ?? 0) >= 72
                            ? "bg-[#F4F4F5] text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]"
                            : "bg-[#F4F4F5] text-[#71717A] dark:bg-white/[0.06] dark:text-[#A1A1AA]"
                      }`}
                    >
                      {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                    </span>
                  </div>

                  {cand.skills && cand.skills.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {cand.skills.slice(0, 4).map((skill) => (
                        <span
                          key={skill}
                          className="rounded-md bg-[#F4F4F5] px-2 py-0.5 font-mono text-[12px] leading-[1.3] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  )}

                  <div
                    className="flex items-center justify-between gap-2 pt-1"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <select
                      aria-label={t.colPipelineStage}
                      value={cand.pipeline_stage || "NEW"}
                      disabled={!canWrite}
                      onChange={(e) =>
                        handleStageChange(cand.id, e.target.value as PipelineStage)
                      }
                      className="h-8 rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-2.5 text-[12px] font-medium text-[#09090B] outline-none disabled:opacity-60 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                    >
                      {PIPELINE_STAGES.map((stg) => (
                        <option
                          key={stg}
                          value={stg}
                          className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]"
                        >
                          {formatPipelineStage(stg)}
                        </option>
                      ))}
                    </select>
                    {flags.length > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-[12px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>{t.flagsCount(flags.length)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[12px] text-emerald-700 dark:text-emerald-400">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>{t.cleanLabel}</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-x-auto rounded-xl border border-black/[0.08] bg-white sm:block dark:border-white/[0.1] dark:bg-[#111113]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[12px] leading-[1.4] font-medium text-[#71717A] dark:border-white/[0.08] dark:text-[#A1A1AA]">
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
                      tabIndex={0}
                      aria-label={cand.filename}
                      onClick={() => setDrawerTaskId(cand.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDrawerTaskId(cand.id);
                        }
                      }}
                      className="cursor-pointer transition hover:bg-[#F4F4F5]/70 focus:bg-[#F4F4F5]/70 focus:outline-none dark:hover:bg-white/[0.04] dark:focus:bg-white/[0.04]"
                    >
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          {cand.filename}
                        </div>
                        {cand.reviewer_notes && (
                          <div className="line-clamp-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                            {cand.reviewer_notes}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5" onClick={(e) => e.stopPropagation()}>
                        <Link
                          href={`/batches/${cand.batch_id}`}
                          className="text-[14px] leading-[1.4] text-[#71717A] hover:text-[#09090B] hover:underline dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                        >
                          {cand.job_title}
                        </Link>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`tabular-nums inline-flex min-w-[3.2rem] justify-center rounded-md px-2.5 py-0.5 text-[14px] leading-[1.4] font-semibold ${
                            (cand.final_score ?? 0) >= 85
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : (cand.final_score ?? 0) >= 72
                                ? "bg-[#F4F4F5] text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]"
                                : "bg-[#F4F4F5] text-[#71717A] dark:bg-white/[0.06] dark:text-[#A1A1AA]"
                          }`}
                        >
                          {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5" onClick={(e) => e.stopPropagation()}>
                        <select
                          aria-label={t.colPipelineStage}
                          value={cand.pipeline_stage || "NEW"}
                          disabled={!canWrite}
                          onChange={(e) =>
                            handleStageChange(cand.id, e.target.value as PipelineStage)
                          }
                          className="h-8 rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-2.5 text-[12px] leading-[1.4] font-medium text-[#09090B] outline-none disabled:opacity-60 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        >
                          {PIPELINE_STAGES.map((stg) => (
                            <option
                              key={stg}
                              value={stg}
                              className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]"
                            >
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
                              className="rounded-md bg-[#F4F4F5] px-2 py-0.5 font-mono text-[12px] leading-[1.3] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                            >
                              {skill}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        {flags.length > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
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
          </div>

          {hasMore && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-4 text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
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
            onFeedbackSaved={handleFeedbackSaved}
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
