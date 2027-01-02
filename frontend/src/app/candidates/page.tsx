"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Clock,
  Compass,
  History,
  Loader2,
  Search,
  ShieldCheck,
  Star,
  Users,
  X,
} from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { CandidateDrawer } from "@/components/CandidateDrawer";
import { NewBatchDrawer, PoolCandidateOption } from "@/components/NewBatchDrawer";
import { RoleMatchPanel } from "@/components/RoleMatchPanel";
import { TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import {
  CandidateCrossRoleItem,
  PipelineStage,
  ProfileStatusFlag,
  SemanticCandidateHit,
  TalentPoolItem,
  getCandidateHistory,
  listTalentPoolPage,
  semanticSearchCandidates,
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
  const router = useRouter();
  const { locale, t, formatPipelineStage } = useI18n();
  const isZh = locale === "zh";
  const { canWrite, workspaceVersion } = useWorkspace();
  const { toast } = useToast();

  const [items, setItems] = useState<TalentPoolItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [profileFilter, setProfileFilter] = useState<"ALL" | "STARRED" | "COOLDOWN" | "DO_NOT_HIRE">("ALL");
  const [minScore, setMinScore] = useState<number>(0);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [excludeRejected, setExcludeRejected] = useState(false);

  const [searchMode, setSearchMode] = useState<"keyword" | "semantic">("keyword");
  const [semanticHits, setSemanticHits] = useState<SemanticCandidateHit[]>([]);
  const [semanticEngineMode, setSemanticEngineMode] = useState<string | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticActive, setSemanticActive] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showRematchDrawer, setShowRematchDrawer] = useState(false);
  const [historyModal, setHistoryModal] = useState<{
    filename: string;
    sha: string;
    loading: boolean;
    items: CandidateCrossRoleItem[];
  } | null>(null);

  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const prevWsVersionRef = useRef(workspaceVersion);
  const itemsLengthRef = useRef(0);
  itemsLengthRef.current = items.length;
  const [roleMatchModal, setRoleMatchModal] = useState<{ taskId: string; filename: string } | null>(
    null
  );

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
          profileFlag:
            profileFilter === "STARRED" || profileFilter === "DO_NOT_HIRE"
              ? (profileFilter as ProfileStatusFlag)
              : undefined,
          cooldownOnly: profileFilter === "COOLDOWN",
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
    [q, minScore, stageFilter, flaggedOnly, profileFilter, toast, t.loadErrorRetryTitle]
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
        profileFlag:
          profileFilter === "STARRED" || profileFilter === "DO_NOT_HIRE"
            ? (profileFilter as ProfileStatusFlag)
            : undefined,
        cooldownOnly: profileFilter === "COOLDOWN",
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
    setSemanticHits((prev) =>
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

  const runSemanticSearch = async () => {
    const clean = q.trim();
    if (clean.length < 2) {
      toast.info(isZh ? "请输入至少 2 个字符的自然语言描述" : "Enter at least 2 characters for semantic search.");
      return;
    }
    setSemanticLoading(true);
    setSemanticActive(true);
    try {
      const res = await semanticSearchCandidates({
        query: clean,
        min_score: minScore > 0 ? minScore : undefined,
        pipeline_stage: stageFilter || undefined,
        exclude_rejected: excludeRejected,
        flagged_only: flaggedOnly,
        limit: 30,
      });
      setSemanticHits(res.items);
      setSemanticEngineMode(res.mode);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Semantic search failed.");
    } finally {
      setSemanticLoading(false);
    }
  };

  const openHistoryModal = async (filename: string, fileSha256: string) => {
    setHistoryModal({ filename, sha: fileSha256, loading: true, items: [] });
    try {
      const res = await getCandidateHistory(fileSha256);
      setHistoryModal({ filename, sha: fileSha256, loading: false, items: res.items });
    } catch (err) {
      setHistoryModal(null);
      toast.error(err instanceof Error ? err.message : "Failed to load cross-role history.");
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const displayedList =
    searchMode === "semantic" && semanticActive
      ? semanticHits.map((h) => ({
          id: h.id,
          batch_id: h.batch_id,
          job_title: h.job_title,
          filename: h.filename,
          status: h.status,
          final_score: h.final_score,
          pipeline_stage: h.pipeline_stage,
          skills: h.skills,
          inflation_flags: h.inflation_flags,
          reviewer_notes: null as string | null,
          match_score: h.match_score as number | undefined,
          matched_snippet: h.matched_snippet as string | undefined,
          cross_role_count: h.cross_role_count as number | undefined,
          file_sha256: h.file_sha256 as string | undefined,
          profile_flag: undefined as string | null | undefined,
          cooldown_active: false as boolean | undefined,
        }))
      : items.map((c) => ({
          id: c.id,
          batch_id: c.batch_id,
          job_title: c.job_title,
          filename: c.filename,
          status: c.status,
          final_score: c.final_score,
          pipeline_stage: c.pipeline_stage,
          skills: c.skills,
          inflation_flags: c.inflation_flags,
          reviewer_notes: c.reviewer_notes,
          match_score: undefined as number | undefined,
          matched_snippet: undefined as string | undefined,
          cross_role_count: undefined as number | undefined,
          file_sha256: undefined as string | undefined,
          profile_flag: c.profile_flag as string | null | undefined,
          cooldown_active: c.cooldown_active as boolean | undefined,
        }));

  const selectedPoolOptions: PoolCandidateOption[] = displayedList
    .filter((c) => selectedIds.includes(c.id))
    .map((c) => ({
      id: c.id,
      filename: c.filename,
      job_title: c.job_title,
      final_score: c.final_score,
      match_score: c.match_score,
    }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
            {t.talentTitle}
          </h1>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
            {t.talentSubtitle}
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] p-1">
          <button
            type="button"
            onClick={() => {
              setSearchMode("keyword");
              setSemanticActive(false);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition ${
              searchMode === "keyword"
                ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>{isZh ? "关键词过滤" : "Keyword Filter"}</span>
          </button>
          <button
            type="button"
            onClick={() => setSearchMode("semantic")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition ${
              searchMode === "semantic"
                ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            <span>{isZh ? "语义寻人 (pgvector)" : "Semantic Search"}</span>
          </button>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
        <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
          <div className="relative flex w-full items-center gap-2 sm:w-auto">
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--hp-text-tertiary)]" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && searchMode === "semantic") {
                    e.preventDefault();
                    runSemanticSearch();
                  }
                }}
                placeholder={
                  searchMode === "semantic"
                    ? isZh
                      ? "例如：做过 LangGraph 或混合 RAG、有真实延迟优化指标"
                      : "e.g. LangGraph or Hybrid RAG with latency benchmarks"
                    : t.talentSearchPlaceholder
                }
                className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] pl-9 pr-4 text-[13px] leading-[1.4] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
              />
            </div>
            {searchMode === "semantic" && (
              <button
                type="button"
                disabled={semanticLoading || q.trim().length < 2}
                onClick={runSemanticSearch}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-3.5 text-[13px] font-medium text-white shadow-sm transition hover:opacity-95 disabled:opacity-50"
              >
                {semanticLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                <span>{isZh ? "语义检索" : "Search"}</span>
              </button>
            )}
          </div>

          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-[var(--hp-bg-subtle)] p-1">
            <button
              type="button"
              onClick={() => setStageFilter("")}
              className={`rounded-md px-3 py-1 text-[13px] font-medium leading-[1.4] transition ${
                stageFilter === ""
                  ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                  : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
              }`}
            >
              {t.filterAll}
            </button>
            {PIPELINE_STAGES.map((stg) => (
              <button
                key={stg}
                type="button"
                onClick={() => setStageFilter(stg)}
                className={`rounded-md px-3 py-1 text-[13px] font-medium leading-[1.4] transition ${
                  stageFilter === stg
                    ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                    : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                }`}
              >
                {formatPipelineStage(stg)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {searchMode === "semantic" && semanticEngineMode && semanticActive && (
            <span className="rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-0.5 text-[13px] font-medium uppercase text-[var(--hp-accent)]">
              {semanticEngineMode === "hybrid" ? "Hybrid RRF" : "Lexical Fallback"}
            </span>
          )}
          <label className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
            <span>{t.talentMinScoreLabel}</span>
            <select
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
              className="h-8 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none"
            >
              <option value={0}>0+</option>
              <option value={60}>60+</option>
              <option value={75}>75+</option>
              <option value={85}>85+</option>
            </select>
          </label>
          {searchMode === "semantic" && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
              <input
                type="checkbox"
                checked={excludeRejected}
                onChange={(e) => setExcludeRejected(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
              />
              <span>{isZh ? "排除已淘汰" : "Hide Rejected"}</span>
            </label>
          )}
          <div className="inline-flex flex-wrap gap-1 rounded-lg bg-[var(--hp-bg-subtle)] p-1">
            {(
              [
                { id: "ALL", zh: "全部档案", en: "All" },
                { id: "STARRED", zh: "星标高潜", en: "Starred" },
                { id: "COOLDOWN", zh: "冷却期", en: "Cooldown" },
                { id: "DO_NOT_HIRE", zh: "勿再联系", en: "Do Not Hire" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setProfileFilter(opt.id)}
                className={`rounded-md px-2.5 py-1 text-[13px] font-medium leading-[1.4] transition ${
                  profileFilter === opt.id
                    ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                    : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                }`}
              >
                {isZh ? opt.zh : opt.en}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFlaggedOnly((prev) => !prev)}
            className={`h-8 rounded-lg border px-3 text-[13px] font-medium transition ${
              flaggedOnly
                ? "border-[var(--hp-danger-fg)]/30 bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            {t.filterFlagged}
          </button>
        </div>
      </div>

      {/* Floating Re-Match Bar when candidates are selected */}
      {canWrite && selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-accent)]/30 bg-[var(--hp-accent-soft)] px-4 py-3 shadow-card-sm">
          <div className="inline-flex items-center gap-2 text-[13px] font-semibold text-[var(--hp-text-primary)]">
            <Users className="h-4 w-4 text-[var(--hp-accent)]" />
            <span>
              {isZh
                ? `已选 ${selectedIds.length} 位候选人 — 可直接跳过 PDF 解析，跨岗复筛至新 JD`
                : `${selectedIds.length} candidate(s) selected — ready for cross-role re-matching`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[13px] font-medium text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            >
              {t.clearBtn}
            </button>
            <button
              type="button"
              onClick={() => setShowRematchDrawer(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-3.5 text-[13px] font-medium text-white shadow-sm hover:opacity-95"
            >
              <Search className="h-3.5 w-3.5" />
              <span>{isZh ? "一键复筛至新岗位" : "Re-Match to New JD"}</span>
            </button>
          </div>
        </div>
      )}

      {/* Results Table + Mobile Cards */}
      {(loading || semanticLoading) ? (
        <TableSkeleton rows={6} />
      ) : loadError && displayedList.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-[var(--hp-danger-fg)]/20 bg-[var(--hp-danger-bg)] p-8 text-center sm:p-10">
          <p className="text-[14px] leading-[1.5] text-[var(--hp-danger-fg)]">
            {t.loadErrorRetryTitle}
          </p>
          <button
            type="button"
            onClick={() => loadPool(false)}
            className="inline-flex h-9 items-center rounded-lg bg-[var(--hp-action-bg)] px-5 text-[13px] font-medium text-[var(--hp-action-fg)]"
          >
            {t.retryLoadBtn}
          </button>
        </div>
      ) : displayedList.length === 0 ? (
        <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-10 text-center text-[14px] leading-[1.5] text-[var(--hp-text-secondary)] shadow-card-sm">
          {t.talentEmpty}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Mobile Cards */}
          <div className="space-y-2.5 sm:hidden">
            {displayedList.map((cand) => {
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
                  className="space-y-2.5 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-medium text-[var(--hp-text-primary)]">
                        {cand.filename}
                      </div>
                      <Link
                        href={`/batches/${cand.batch_id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-[13px] text-[var(--hp-text-tertiary)] hover:underline"
                      >
                        {cand.job_title}
                      </Link>
                    </div>
                    <span className="shrink-0 rounded-md bg-[var(--hp-bg-subtle)] px-2.5 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                      {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                    </span>
                  </div>
                  {cand.matched_snippet && (
                    <p className="rounded-lg border-l-2 border-l-[var(--hp-accent)] bg-[var(--hp-bg-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--hp-text-secondary)]">
                      {cand.matched_snippet}
                    </p>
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
                      className="h-8 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] font-medium text-[var(--hp-text-primary)] outline-none disabled:opacity-60"
                    >
                      {PIPELINE_STAGES.map((stg) => (
                        <option key={stg} value={stg}>
                          {formatPipelineStage(stg)}
                        </option>
                      ))}
                    </select>
                    {flags.length > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                        <AlertTriangle className="h-3 w-3" />
                        <span>{t.flagsCount(flags.length)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-0.5 text-[13px] text-[var(--hp-success-fg)]">
                        <ShieldCheck className="h-3 w-3" />
                        <span>{t.cleanLabel}</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-hidden rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm sm:block">
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
                  <tr>
                    {canWrite && <th className="w-10 px-4 py-3" />}
                    <th className="px-4 py-3">{t.colRankResume}</th>
                    <th className="px-4 py-3">{t.talentColRole}</th>
                    <th className="px-4 py-3">{t.colScore}</th>
                    <th className="px-4 py-3">{t.colPipelineStage}</th>
                    <th className="px-4 py-3">{t.talentColSkills}</th>
                    <th className="px-4 py-3">{t.colInflation}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hp-border-subtle)] text-[13px] leading-[1.5]">
                  {displayedList.map((cand) => {
                    const flags = Array.isArray(cand.inflation_flags) ? cand.inflation_flags : [];
                    const selected = selectedIds.includes(cand.id);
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
                        className={`cursor-pointer transition ${
                          selected
                            ? "bg-[var(--hp-accent-soft)]/70 hover:bg-[var(--hp-accent-soft)]"
                            : "hover:bg-[var(--hp-bg-canvas)]/75"
                        }`}
                      >
                        {canWrite && (
                          <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={cand.filename}
                              checked={selected}
                              onChange={() => toggleSelect(cand.id)}
                              className="h-4 w-4 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
                            />
                          </td>
                        )}
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--hp-text-primary)]">
                              {cand.filename}
                            </span>
                            {cand.profile_flag === "STARRED" && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]">
                                <Star className="h-3 w-3" />
                                <span>{isZh ? "星标" : "Starred"}</span>
                              </span>
                            )}
                            {cand.profile_flag === "DO_NOT_HIRE" && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                                <Ban className="h-3 w-3" />
                                <span>{isZh ? "勿录用" : "DNH"}</span>
                              </span>
                            )}
                            {cand.cooldown_active && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-warn-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-warn-fg)]">
                                <Clock className="h-3 w-3" />
                                <span>{isZh ? "冷却期" : "Cooldown"}</span>
                              </span>
                            )}
                            {cand.match_score !== undefined && (
                              <span className="rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]">
                                {cand.match_score.toFixed(0)}% match
                              </span>
                            )}
                            {cand.cross_role_count !== undefined &&
                              cand.cross_role_count > 1 &&
                              cand.file_sha256 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openHistoryModal(cand.filename, cand.file_sha256!);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)] hover:text-[var(--hp-accent)]"
                                >
                                  <History className="h-2.5 w-2.5" />
                                  <span>{cand.cross_role_count} roles</span>
                                </button>
                              )}
                          </div>
                          {cand.matched_snippet ? (
                            <div className="mt-1 line-clamp-2 max-w-md border-l-2 border-l-[var(--hp-accent)] pl-2 text-[13px] text-[var(--hp-text-secondary)]">
                              {cand.matched_snippet}
                            </div>
                          ) : (
                            cand.reviewer_notes && (
                              <div className="line-clamp-1 text-[13px] text-[var(--hp-text-tertiary)]">
                                {cand.reviewer_notes}
                              </div>
                            )
                          )}
                        </td>
                        <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                          <Link
                            href={`/batches/${cand.batch_id}`}
                            className="text-[13px] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)] hover:underline"
                          >
                            {cand.job_title}
                          </Link>
                        </td>
                        <td className="px-4 py-3.5">
                          <span
                            className={`inline-flex min-w-[3rem] justify-center rounded-md px-2 py-0.5 text-[13px] font-semibold tabular-nums ${
                              (cand.final_score ?? 0) >= 85
                                ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                                : (cand.final_score ?? 0) >= 72
                                  ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                                  : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
                            }`}
                          >
                            {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                          </span>
                        </td>
                        <td className="px-4 py-3.5" onClick={(e) => e.stopPropagation()}>
                          <select
                            aria-label={t.colPipelineStage}
                            value={cand.pipeline_stage || "NEW"}
                            disabled={!canWrite}
                            onChange={(e) =>
                              handleStageChange(cand.id, e.target.value as PipelineStage)
                            }
                            className="h-8 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] font-medium text-[var(--hp-text-primary)] outline-none disabled:opacity-60"
                          >
                            {PIPELINE_STAGES.map((stg) => (
                              <option key={stg} value={stg}>
                                {formatPipelineStage(stg)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex max-w-[200px] flex-wrap gap-1">
                            {(cand.skills || []).slice(0, 4).map((skill) => (
                              <span
                                key={skill}
                                className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] text-[var(--hp-text-primary)]"
                              >
                                {skill}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {flags.length > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                                <AlertTriangle className="h-3 w-3" />
                                <span>{t.flagsCount(flags.length)}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-success-fg)]">
                                <ShieldCheck className="h-3 w-3" />
                                <span>{t.cleanLabel}</span>
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setRoleMatchModal({ taskId: cand.id, filename: cand.filename });
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-accent)]/45 hover:text-[var(--hp-accent)]"
                            >
                              <Compass className="h-3.5 w-3.5" />
                              <span>{isZh ? "匹配岗位" : "Match"}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {searchMode === "keyword" && hasMore && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={loadingMore}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t.loadMoreBtn}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {drawerTaskId && (() => {
        const idx = displayedList.findIndex((c) => c.id === drawerTaskId);
        return (
          <CandidateDrawer
            taskId={drawerTaskId}
            onClose={() => setDrawerTaskId(null)}
            onFeedbackSaved={handleFeedbackSaved}
            onPrev={idx > 0 ? () => setDrawerTaskId(displayedList[idx - 1].id) : undefined}
            onNext={
              idx >= 0 && idx < displayedList.length - 1
                ? () => setDrawerTaskId(displayedList[idx + 1].id)
                : undefined
            }
            currentIndex={idx >= 0 ? idx : undefined}
            totalCount={displayedList.length}
          />
        );
      })()}

      {historyModal && (
        <div
          onClick={() => setHistoryModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-popover"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-[18px] font-semibold text-[var(--hp-text-primary)]">
                  {isZh ? "跨岗位历史评估记录" : "Cross-Role Evaluation History"}
                </h3>
                <p className="text-[13px] text-[var(--hp-text-tertiary)]">
                  {historyModal.filename} · {historyModal.sha.slice(0, 12)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryModal(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] hover:bg-[var(--hp-bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {historyModal.loading ? (
              <div className="flex h-24 items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-text-tertiary)]" />
              </div>
            ) : (
              <div className="space-y-2">
                {historyModal.items.map((h) => (
                  <Link
                    key={h.task_id}
                    href={`/batches/${h.batch_id}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 py-2.5 transition hover:border-[var(--hp-accent)]/45"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-semibold text-[var(--hp-text-primary)]">
                        {h.job_title}
                      </div>
                      <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                        {formatPipelineStage(h.pipeline_stage)} ·{" "}
                        {new Date(h.created_at).toLocaleDateString(isZh ? "zh-CN" : "en-US")}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-md bg-[var(--hp-accent-soft)] px-2.5 py-0.5 text-[13px] font-semibold text-[var(--hp-accent)]">
                      {h.final_score !== null ? h.final_score.toFixed(1) : "-"}
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {roleMatchModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setRoleMatchModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-5 shadow-popover"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="truncate text-[18px] font-semibold text-[var(--hp-text-primary)]">
                  {roleMatchModal.filename}
                </h3>
                <p className="text-[13px] text-[var(--hp-text-secondary)]">
                  {isZh
                    ? "基于向量与技能重叠度推荐本工作区最匹配的在招批次与岗位模板"
                    : "Matched workspace batches and templates based on semantic and skill overlap"}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setRoleMatchModal(null)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] hover:bg-[var(--hp-bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <RoleMatchPanel
              taskId={roleMatchModal.taskId}
              canWrite={canWrite}
              autoLoad
              onImported={() => {
                setRoleMatchModal(null);
              }}
            />
          </div>
        </div>
      )}

      <NewBatchDrawer
        open={showRematchDrawer}
        initialPoolCandidates={selectedPoolOptions}
        onClose={() => setShowRematchDrawer(false)}
        onBatchCreated={(batchId) => {
          setShowRematchDrawer(false);
          setSelectedIds([]);
          router.push(`/batches/${batchId}`);
        }}
      />
    </div>
  );
}
