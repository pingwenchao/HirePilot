"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  GripVertical,
  Kanban,
  Link2,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Table2,
} from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { CandidateDrawer } from "@/components/CandidateDrawer";
import { ExecutiveBriefModal } from "@/components/ExecutiveBriefModal";
import { RadarComparePanel } from "@/components/RadarComparePanel";
import { ShareModal } from "@/components/ShareModal";
import { KpiRowSkeleton, TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import {
  ApiError,
  BatchDetail,
  CustomWeights,
  PipelineStage,
  SSEProgressEvent,
  TaskSummary,
  batchEventsUrl,
  bulkUpdateBatchStage,
  getBatch,
  getResourceToken,
  retryFailedBatch,
  revealBatchIdentities,
  updateBatchApplyPortal,
  updateTaskStage,
} from "@/lib/api";
import { PIPELINE_STAGES, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

type TierBand = "S" | "A" | "B" | "C";

function getCandidateTier(task: TaskSummary, scoreOverride?: number | null): TierBand {
  const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
  const score = scoreOverride !== undefined ? (scoreOverride ?? 0) : (task.final_score ?? 0);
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

function resolveBaseWeights(raw: Record<string, number> | null | undefined): CustomWeights {
  const pick = (k: keyof CustomWeights, fb: number) => {
    const val = Number(raw?.[k]);
    return Number.isFinite(val) && val > 0 ? val : fb;
  };
  return {
    experience: pick("experience", 30),
    project_depth: pick("project_depth", 30),
    impact: pick("impact", 25),
    originality: pick("originality", 15),
  };
}

function computeWhatIfScore(
  task: TaskSummary,
  orig: CustomWeights,
  sim: CustomWeights
): number | null {
  if (task.final_score === null || !task.sub_scores) return task.final_score;
  const totalSim = sim.experience + sim.project_depth + sim.impact + sim.originality;
  if (totalSim <= 0) return task.final_score;
  const keys: Array<keyof CustomWeights> = [
    "experience",
    "project_depth",
    "impact",
    "originality",
  ];
  let weighted = 0;
  for (const k of keys) {
    const subVal = Number(task.sub_scores[k] ?? 0);
    const ratio = Math.min(1, Math.max(0, subVal / orig[k]));
    weighted += ratio * (sim[k] / totalSim) * 100;
  }
  return Math.round(weighted * 10) / 10;
}

export default function BatchDetailPage() {
  return (
    <AuthGate>
      <BatchDetailWorkspace />
    </AuthGate>
  );
}

function BatchDetailWorkspace() {
  const {
    locale,
    t,
    formatBatchStatus,
    formatStage,
    formatPipelineStage,
    formatTier,
    formatDimensionForFamily,
    formatJobFamily,
  } = useI18n();
  const { canWrite: workspaceCanWrite, workspaceVersion } = useWorkspace();
  const { toast } = useToast();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const batchId = params.id;

  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const formatDimension = (k?: string | null) =>
    formatDimensionForFamily(k, batch?.job_family);
  const canWrite = batch?.effective_role ? batch.effective_role !== "viewer" : workspaceCanWrite;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [terminalLoadError, setTerminalLoadError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [revealing, setRevealing] = useState(false);

  const [liveEventText, setLiveEventText] = useState<string | null>(null);
  const [sseReconnecting, setSseReconnecting] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "board">("table");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<"all" | "top" | "flagged">("all");
  const [sortBy, setSortBy] = useState<"score" | "latency" | "flags">("score");

  const [showRubric, setShowRubric] = useState(false);
  const [showSimulator, setShowSimulator] = useState(false);
  const [simActive, setSimActive] = useState(false);
  const [simWeights, setSimWeights] = useState<CustomWeights>({
    experience: 30,
    project_depth: 30,
    impact: 25,
    originality: 15,
  });

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showRadar, setShowRadar] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showBriefModal, setShowBriefModal] = useState(false);
  const [showApplyModal, setShowApplyModal] = useState(false);
  const [applySaving, setApplySaving] = useState(false);
  const [applyMaxInput, setApplyMaxInput] = useState(100);
  const [applyDaysInput, setApplyDaysInput] = useState(14);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);

  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<PipelineStage | null>(null);

  const loadDefaultErrorRef = useRef(t.loadBatchDefaultError);
  const formatStageRef = useRef(formatStage);
  const initialWsVersionRef = useRef<number | null>(null);
  loadDefaultErrorRef.current = t.loadBatchDefaultError;
  formatStageRef.current = formatStage;

  useEffect(() => {
    if (initialWsVersionRef.current === null) {
      initialWsVersionRef.current = workspaceVersion;
      return;
    }
    if (workspaceVersion !== initialWsVersionRef.current) {
      toast.info(t.wsSwitchedNotice);
      router.push("/");
    }
  }, [workspaceVersion, router, toast, t.wsSwitchedNotice]);

  const loadBatch = useCallback(async () => {
    try {
      setError(null);
      const data = await getBatch(batchId);
      setTerminalLoadError(false);
      setBatch(data);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        setTerminalLoadError(true);
      }
      setError(err instanceof Error ? err.message : loadDefaultErrorRef.current);
    } finally {
      setLoading(false);
    }
  }, [batchId]);

  useEffect(() => {
    setTerminalLoadError(false);
    setLoading(true);
    loadBatch();
  }, [loadBatch]);

  const rubric = batch?.rubric_json as
    | {
        weights?: Record<string, number>;
        must_haves?: string[];
        must_have_skills?: string[];
        red_flags?: string[];
      }
    | null;

  const baseWeights = useMemo(
    () =>
      resolveBaseWeights(
        rubric?.weights && typeof rubric.weights === "object" ? rubric.weights : null
      ),
    [rubric]
  );

  useEffect(() => {
    if (!simActive) {
      setSimWeights(baseWeights);
    }
  }, [baseWeights, simActive]);

  const isActiveBatch =
    (batch?.status === "PENDING" || batch?.status === "RUNNING") && !terminalLoadError;
  useEffect(() => {
    if (!isActiveBatch) {
      setLiveEventText(null);
      setSseReconnecting(false);
      return;
    }

    let cancelled = false;
    let es: EventSource | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryCount = 0;

    const scheduleRefresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        loadBatch();
      }, 250);
    };

    const connectSse = () => {
      if (cancelled) return;
      getResourceToken("batch", batchId)
        .then((resToken) => {
          if (cancelled) return;
          setSseReconnecting(false);
          es = new EventSource(batchEventsUrl(batchId, resToken));
          es.addEventListener("progress", (ev) => {
            retryCount = 0;
            setSseReconnecting(false);
            try {
              const data = JSON.parse((ev as MessageEvent).data) as SSEProgressEvent;
              if (data.filename || data.stage) {
                const stg = formatStageRef.current(data.stage || data.status);
                setLiveEventText(data.filename ? `${data.filename} · ${stg}` : stg);
              }
            } catch {
              // Ignore parse error on keepalive frames
            }
            scheduleRefresh();
          });
          es.addEventListener("done", () => {
            es?.close();
            setLiveEventText(null);
            setSseReconnecting(false);
            loadBatch();
          });
          es.onerror = () => {
            es?.close();
            es = null;
            if (cancelled) return;
            setSseReconnecting(true);
            const delayMs = Math.min(16000, 2000 * 2 ** retryCount);
            retryCount = Math.min(4, retryCount + 1);
            reconnectTimer = setTimeout(connectSse, delayMs);
          };
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
            setTerminalLoadError(true);
            setSseReconnecting(false);
            return;
          }
          setSseReconnecting(true);
          const delayMs = Math.min(16000, 2000 * 2 ** retryCount);
          retryCount = Math.min(4, retryCount + 1);
          reconnectTimer = setTimeout(connectSse, delayMs);
        });
    };

    connectSse();

    const pollInterval = setInterval(() => loadBatch(), 5000);
    return () => {
      cancelled = true;
      es?.close();
      clearInterval(pollInterval);
      if (refreshTimer) clearTimeout(refreshTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, [batchId, isActiveBatch, loadBatch]);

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

  const handleRevealIdentities = async () => {
    setRevealing(true);
    try {
      await revealBatchIdentities(batchId);
      toast.success(
        locale === "zh" ? "已揭盲，候选人身份信息已恢复显示" : "Blind screening identities revealed."
      );
      await loadBatch();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : locale === "zh"
            ? "揭盲失败"
            : "Failed to reveal identities."
      );
    } finally {
      setRevealing(false);
    }
  };

  const handleStageChange = async (taskId: string, nextStage: PipelineStage) => {
    setBatch((prev) =>
      prev
        ? {
            ...prev,
            tasks: prev.tasks.map((item) =>
              item.id === taskId ? { ...item, pipeline_stage: nextStage } : item
            ),
          }
        : prev
    );
    try {
      await updateTaskStage(taskId, { pipeline_stage: nextStage });
      toast.success(t.stageUpdatedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update stage.");
      loadBatch();
    }
  };

  const handleBulkStage = async (nextStage: PipelineStage) => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await bulkUpdateBatchStage(batchId, selectedIds, nextStage);
      toast.success(t.bulkUpdatedMsg(res.updated_count, formatPipelineStage(nextStage)));
      setSelectedIds([]);
      await loadBatch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk update failed.");
    } finally {
      setBulkBusy(false);
    }
  };

  const toggleSelect = (taskId: string) => {
    setSelectedIds((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId]
    );
  };

  const handleExportCsv = () => {
    if (!batch) return;
    if (batch.allow_csv_export === false) {
      toast.error(
        locale === "zh"
          ? "当前工作组 DLP 策略已禁止普通成员导出 CSV"
          : "CSV export is disabled for non-owner members by workspace DLP policy."
      );
      return;
    }
    const headers = [
      "Rank",
      "Filename",
      "Tier",
      "Score",
      "PipelineStage",
      "Status",
      "Flags",
      "ModelRoute",
      "LatencyMs",
      "Tokens",
    ];
    const exportSource = visibleTasks.length > 0 ? visibleTasks : scoredTasks;
    const rows = exportSource.map(({ task: taskItem, displayScore }, idx) => {
      const flagCount = Array.isArray(taskItem.inflation_flags)
        ? taskItem.inflation_flags.length
        : 0;
      const effectiveScore = displayScore ?? taskItem.final_score;
      return [
        idx + 1,
        taskItem.filename,
        getCandidateTier(taskItem, displayScore),
        effectiveScore !== null ? effectiveScore.toFixed(1) : "",
        taskItem.pipeline_stage || "NEW",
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(t.exportCsvSuccess);
  };

  const scoredTasks = useMemo(() => {
    if (!batch) return [];
    return batch.tasks.map((item) => {
      const displayScore = simActive
        ? computeWhatIfScore(item, baseWeights, simWeights)
        : item.final_score;
      return { task: item, displayScore };
    });
  }, [batch, simActive, baseWeights, simWeights]);

  const visibleTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = scoredTasks.filter(({ task, displayScore }) => {
      if (q && !task.filename.toLowerCase().includes(q)) return false;
      const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
      if (filterMode === "flagged") return flags.length > 0;
      if (filterMode === "top") {
        const tier = getCandidateTier(task, displayScore);
        return tier === "S" || tier === "A";
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "latency") return a.task.latency_ms - b.task.latency_ms;
      if (sortBy === "flags") {
        const fa = Array.isArray(a.task.inflation_flags) ? a.task.inflation_flags.length : 0;
        const fb = Array.isArray(b.task.inflation_flags) ? b.task.inflation_flags.length : 0;
        return fb - fa;
      }
      return (b.displayScore ?? -1) - (a.displayScore ?? -1);
    });
  }, [scoredTasks, searchQuery, filterMode, sortBy]);

  useEffect(() => {
    if (!batch) return;
    const visibleSet = new Set(visibleTasks.map(({ task }) => task.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [batch, visibleTasks]);

  if (loading && !batch) {
    return (
      <div className="space-y-7">
        <KpiRowSkeleton count={4} />
        <TableSkeleton rows={6} />
      </div>
    );
  }

  if (error && !batch) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-rose-200 bg-white p-6 sm:p-8 text-center dark:border-rose-900/50 dark:bg-[#111113]">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-500" />
        <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
          {t.loadFailedTitle}
        </h2>
        <p className="text-[14px] leading-[1.5] text-rose-600 dark:text-rose-400">{error}</p>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadBatch();
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t.retryBtn}</span>
          </button>
          <Link
            href="/"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.08] px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] dark:border-white/[0.12] dark:text-[#FAFAFA]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t.backToConsole}</span>
          </Link>
        </div>
      </div>
    );
  }

  if (!batch) return null;

  const isRunning = batch.status === "PENDING" || batch.status === "RUNNING";
  const progressPct =
    batch.total_files > 0
      ? Math.round(((batch.completed_files + batch.failed_files) / batch.total_files) * 100)
      : 0;
  const billingLabel =
    batch.billing_mode === "workspace_byok"
      ? t.modeWorkspaceByok
      : batch.billing_mode === "personal_byok"
        ? t.modePersonalByok
        : batch.billing_mode === "mock"
          ? t.modeMock
          : t.modeCloud;

  const selectedCandidates = visibleTasks
    .map(({ task }) => task)
    .filter((item) => selectedIds.includes(item.id))
    .slice(0, 3);
  const simTotal =
    simWeights.experience + simWeights.project_depth + simWeights.impact + simWeights.originality;

  const tier1Count = batch.tasks.filter((item) => item.model_tier_used === "light_only").length;
  const tier2Count = batch.tasks.filter(
    (item) => item.model_tier_used === "light_plus_frontier"
  ).length;
  const routedTotal = tier1Count + tier2Count;
  const tier1Pct = routedTotal > 0 ? Math.round((tier1Count / routedTotal) * 100) : 0;
  const mustHaveSkills = rubric
    ? Array.isArray(rubric.must_haves)
      ? rubric.must_haves
      : Array.isArray(rubric.must_have_skills)
        ? rubric.must_have_skills
        : []
    : [];

  const drawerIdx = drawerTaskId
    ? visibleTasks.findIndex(({ task }) => task.id === drawerTaskId)
    : -1;
  const hasPrev = drawerIdx > 0;
  const hasNext = drawerIdx >= 0 && drawerIdx < visibleTasks.length - 1;

  return (
    <div className="space-y-6">
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--hp-danger-fg)]/20 bg-[var(--hp-danger-bg)] px-4 py-3 text-[13px] text-[var(--hp-danger-fg)]">
          <span>{error}</span>
          <button type="button" onClick={() => loadBatch()} className="shrink-0 font-medium underline">
            {t.retryBtn}
          </button>
        </div>
      )}

      {/* Live SSE Stream Banner */}
      {isRunning && (
        <div className="space-y-2.5 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold leading-[1.4] text-[var(--hp-text-primary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--hp-accent)]" />
              <span>{t.sseBannerRunning}</span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[13px] font-medium ${
                  sseReconnecting
                    ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                    : "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                }`}
              >
                {sseReconnecting ? t.sseReconnecting : t.sseLive}
              </span>
              {liveEventText && (
                <span className="font-normal text-[var(--hp-text-secondary)]">
                  · {liveEventText}
                </span>
              )}
            </div>
            <span className="text-[13px] font-medium tabular-nums leading-[1.4] text-[var(--hp-text-primary)]">
              {batch.completed_files}/{batch.total_files} ({progressPct}%)
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
            <div
              className="h-full rounded-full bg-[var(--hp-accent)] transition-all duration-300"
              style={{ width: `${Math.max(5, progressPct)}%` }}
            />
          </div>
        </div>
      )}

      {/* Breadcrumb & Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
            <Link
              href="/"
              className="inline-flex items-center gap-1 font-medium text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t.backToConsole}</span>
            </Link>
            <span>/</span>
            <span className="truncate">
              {locale === "zh" ? "批次 · " : "batch · "}
              {batch.id.slice(0, 8)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {batch.job_title}
            </h1>
            <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2.5 py-0.5 text-[13px] font-medium leading-[1.3] text-[var(--hp-text-secondary)]">
              {formatJobFamily(batch.job_family)}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-[1.3] ${
                batch.status === "COMPLETED"
                  ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                  : isRunning
                    ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                    : batch.status === "PARTIAL_FAILED"
                      ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                      : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  batch.status === "COMPLETED"
                    ? "bg-[var(--hp-success-fg)]"
                    : isRunning
                      ? "bg-[var(--hp-accent)]"
                      : batch.status === "PARTIAL_FAILED"
                        ? "bg-[var(--hp-warn-fg)]"
                        : "bg-[var(--hp-danger-fg)]"
                }`}
              />
              <span>{formatBatchStatus(batch.status)}</span>
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-[1.3] ${
                batch.billing_mode === "workspace_byok" || batch.billing_mode === "personal_byok"
                  ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                  : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
              }`}
            >
              {billingLabel}
            </span>
            {batch.blind_mode && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-[1.3] ${
                  batch.blind_revealed
                    ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                    : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-primary)]"
                }`}
              >
                {batch.blind_revealed
                  ? locale === "zh"
                    ? "匿名盲评 · 已揭盲"
                    : "Blind · Revealed"
                  : locale === "zh"
                    ? "匿名盲评中"
                    : "Blind Mode Active"}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {batch.blind_mode && !batch.blind_revealed && batch.effective_role === "owner" && (
            <button
              type="button"
              disabled={revealing}
              onClick={handleRevealIdentities}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-accent)]/35 bg-[var(--hp-accent-soft)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-accent)] transition hover:opacity-90 disabled:opacity-50"
            >
              {revealing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{locale === "zh" ? "揭盲查看候选人信息" : "Reveal Identities"}</span>
            </button>
          )}
          {!canWrite ? (
            <span className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-secondary)] shadow-card-sm">
              {t.wsViewerReadOnlyBadge}
            </span>
          ) : (
            <>
              <button
                type="button"
                disabled={batch.completed_files === 0}
                onClick={() => setShowBriefModal(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-45"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                <span>{locale === "zh" ? "高管简报" : "Executive Brief"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setApplyMaxInput(batch.apply_max_submissions || 100);
                  setShowApplyModal(true);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <Link2 className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                <span>{locale === "zh" ? "投递链接" : "Apply Portal"}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)]"
              >
                <Share2 className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                <span>{t.shareBtn}</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={batch.allow_csv_export === false}
            title={
              batch.allow_csv_export === false
                ? locale === "zh"
                  ? "工作组 DLP 策略已禁止普通成员导出 CSV"
                  : "Disabled by workspace DLP policy"
                : undefined
            }
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] shadow-card-sm transition hover:bg-[var(--hp-bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
            <span>{t.exportCsvBtn}</span>
          </button>

          {canWrite && batch.failed_files > 0 && (
            <button
              type="button"
              onClick={handleRetryFailed}
              disabled={retrying}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-warn-fg)]/25 bg-[var(--hp-warn-bg)] px-3.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-warn-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
              <span>{t.retryFailedBtn(batch.failed_files)}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowRadar((prev) => !prev)}
            disabled={selectedCandidates.length < 2}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-4 text-[13px] font-medium leading-[1.4] text-white shadow-sm transition hover:opacity-95 disabled:opacity-45"
          >
            <Radar className="h-3.5 w-3.5" />
            <span>{t.compareRadarBtn(selectedCandidates.length)}</span>
          </button>
        </div>
      </div>

      {/* Unified Hairline-Divided Metric Strip */}
      <div className="grid grid-cols-2 divide-y divide-[var(--hp-border-subtle)] overflow-hidden rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-5">
          <div className="text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
            {t.kpiBatchStatus}
          </div>
          <div className="mt-2 flex items-center gap-2 text-[28px] font-semibold leading-[1.15] tracking-[-0.03em] text-[var(--hp-text-primary)]">
            <span className="truncate">{formatBatchStatus(batch.status)}</span>
            {isRunning ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--hp-accent)]" />
            ) : batch.status === "COMPLETED" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--hp-success-fg)]" />
            ) : null}
          </div>
          <div className="mt-1.5 text-[13px] tabular-nums leading-[1.4] text-[var(--hp-text-tertiary)]">
            {t.kpiStatusCaption(batch.completed_files, batch.total_files, batch.failed_files)}
          </div>
        </div>

        <div className="border-l border-[var(--hp-border-subtle)] p-5 lg:border-l-0">
          <div className="text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
            {t.kpiCacheHitRate}
          </div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums leading-[1.15] tracking-[-0.03em] text-[var(--hp-text-primary)]">
            {(batch.cache_hit_rate * 100).toFixed(1)}%
          </div>
          <div className="mt-1.5 text-[13px] tabular-nums leading-[1.4] text-[var(--hp-text-tertiary)]">
            {t.kpiCacheCaption(batch.cache_hit_count, batch.total_files)}
          </div>
        </div>

        <div className="p-5">
          <div className="text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
            {t.kpiTokenUsage}
          </div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums leading-[1.15] tracking-[-0.03em] text-[var(--hp-text-primary)]">
            {batch.total_tokens.toLocaleString()}
          </div>
          <div className="mt-1.5 text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
            {t.kpiTokenCaption}
          </div>
        </div>

        <div className="border-l border-[var(--hp-border-subtle)] p-5 lg:border-l-0">
          <div className="flex items-center justify-between gap-2 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
            <span className="truncate">{t.kpiEstCost}</span>
            {routedTotal > 0 && (
              <span className="shrink-0 text-[13px] tabular-nums text-[var(--hp-accent)]">
                T1 {tier1Pct}%
              </span>
            )}
          </div>
          <div className="mt-2 text-[28px] font-semibold tabular-nums leading-[1.15] tracking-[-0.03em] text-[var(--hp-text-primary)]">
            ${batch.estimated_cost.toFixed(4)}
          </div>
          {routedTotal > 0 ? (
            <div className="mt-2 space-y-1">
              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
                <div
                  className="h-full bg-[var(--hp-success-fg)]"
                  style={{ width: `${tier1Pct}%` }}
                />
                <div
                  className="h-full bg-[var(--hp-accent)]"
                  style={{ width: `${100 - tier1Pct}%` }}
                />
              </div>
              <div className="flex justify-between text-[13px] tabular-nums text-[var(--hp-text-tertiary)]">
                <span>T1: {tier1Count}</span>
                <span>T2: {tier2Count}</span>
              </div>
            </div>
          ) : (
            <div className="mt-1.5 text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
              {t.kpiCostCaption}
            </div>
          )}
        </div>
      </div>

      {/* Compact Horizontal Planner Rubric Strip */}
      {rubric && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-4 py-2.5 shadow-card-sm">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="text-[13px] font-semibold uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
              RUBRIC
            </span>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] tabular-nums text-[var(--hp-text-secondary)]">
              {(
                ["experience", "project_depth", "impact", "originality"] as Array<keyof CustomWeights>
              ).map((k) => (
                <span key={k}>
                  {formatDimension(k)}{" "}
                  <strong className="font-semibold text-[var(--hp-text-primary)]">
                    {baseWeights[k]}%
                  </strong>
                </span>
              ))}
            </div>
          </div>
          {mustHaveSkills.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {mustHaveSkills.slice(0, 5).map((skill, idx) => (
                <span
                  key={idx}
                  className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]"
                >
                  {skill}
                </span>
              ))}
              {mustHaveSkills.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowRubric((prev) => !prev)}
                  className="rounded-md bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]"
                >
                  +{mustHaveSkills.length - 5}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* What-If Simulator & Rubric Panels */}
      {showSimulator && (
        <div className="space-y-4 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.whatIfTitle}
            </h2>
            <button
              type="button"
              onClick={() => {
                setSimActive(false);
                setSimWeights(baseWeights);
              }}
              className="text-[13px] font-medium leading-[1.4] text-[var(--hp-accent)] hover:underline"
            >
              {t.whatIfResetBtn}
            </button>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {(
              ["experience", "project_depth", "impact", "originality"] as Array<keyof CustomWeights>
            ).map((k) => {
              const pctShare = simTotal > 0 ? Math.round((simWeights[k] / simTotal) * 100) : 25;
              return (
                <div key={k} className="space-y-1.5">
                  <div className="flex justify-between text-[13px] leading-[1.4] text-[var(--hp-text-primary)]">
                    <span>{formatDimension(k)}</span>
                    <span className="font-semibold tabular-nums">{pctShare}%</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={60}
                    step={5}
                    value={simWeights[k]}
                    onChange={(e) => {
                      setSimActive(true);
                      setSimWeights((prev) => ({ ...prev, [k]: Number(e.target.value) }));
                    }}
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--hp-bg-subtle)] accent-[var(--hp-accent)]"
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showRubric && rubric && (
        <div className="grid gap-6 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm sm:p-6 md:grid-cols-3">
          <div className="space-y-3">
            <h3 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.rubricToggleBtn}
            </h3>
            {Object.entries(baseWeights).map(([k, val]) => (
              <div key={k} className="space-y-1">
                <div className="flex justify-between text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                  <span>{formatDimension(k)}</span>
                  <span className="font-medium tabular-nums">{val}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
                  <div
                    className="h-full rounded-full bg-[var(--hp-accent)]"
                    style={{ width: `${Math.min(100, Number(val))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div>
            <h3 className="mb-2.5 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.rubricMustHave}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {mustHaveSkills.map((skill, idx) => (
                <span
                  key={idx}
                  className="rounded-md bg-[var(--hp-bg-subtle)] px-2.5 py-1 text-[13px] leading-[1.4] text-[var(--hp-text-primary)]"
                >
                  {skill}
                </span>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2.5 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.rubricRedFlags}
            </h3>
            <ul className="space-y-1.5 text-[13px] leading-[1.5] text-[var(--hp-danger-fg)]">
              {(Array.isArray(rubric.red_flags) ? rubric.red_flags : []).map((flag, idx) => (
                <li key={idx}>• {flag}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Dual Matrix, Radar & Executive Verdict */}
      {showRadar && selectedCandidates.length >= 2 && (
        <RadarComparePanel
          batchId={batch.id}
          jobFamily={batch.job_family}
          candidates={selectedCandidates}
          weights={rubric?.weights ?? null}
          canWrite={canWrite}
          onClose={() => setShowRadar(false)}
        />
      )}

      {/* Toolbar: Search, Filter, Sort, Simulator, Rubric, Table/Board */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--hp-text-tertiary)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchCandidatesPlaceholder}
              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] pl-9 pr-4 text-[13px] leading-[1.4] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
            />
          </div>

          <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] p-0.5">
            {(["all", "top", "flagged"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`rounded-md px-3 py-1 text-[13px] font-medium leading-[1.4] transition ${
                  filterMode === mode
                    ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                    : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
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

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as "score" | "latency" | "flags")}
            aria-label={t.sortScoreDesc}
            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
          >
            <option value="score" className="bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]">{t.sortScoreDesc}</option>
            <option value="latency" className="bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]">{t.sortLatencyAsc}</option>
            <option value="flags" className="bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]">{t.sortFlagsDesc}</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSimulator((prev) => !prev)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium leading-[1.4] transition ${
              showSimulator || simActive
                ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-card-sm hover:bg-[var(--hp-bg-subtle)]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{t.whatIfToggleBtn}</span>
          </button>

          {rubric && (
            <button
              type="button"
              onClick={() => setShowRubric((prev) => !prev)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-medium leading-[1.4] transition ${
                showRubric
                  ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                  : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-card-sm hover:bg-[var(--hp-bg-subtle)]"
              }`}
            >
              <span>{t.rubricToggleBtn}</span>
            </button>
          )}

          <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[13px] font-medium leading-[1.4] transition ${
                viewMode === "table"
                  ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                  : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              <span>{t.viewTableBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("board")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[13px] font-medium leading-[1.4] transition ${
                viewMode === "board"
                  ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                  : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
              }`}
            >
              <Kanban className="h-3.5 w-3.5" />
              <span>{t.viewBoardBtn}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {canWrite && selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-accent)]/25 bg-[var(--hp-accent-soft)] px-4 py-3 shadow-card-sm sm:px-5">
          <span className="text-[13px] font-semibold leading-[1.4] text-[var(--hp-text-primary)]">
            {t.bulkSelectedCount(selectedIds.length)}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {PIPELINE_STAGES.map((stg) => (
              <button
                key={stg}
                type="button"
                disabled={bulkBusy}
                onClick={() => handleBulkStage(stg)}
                className="inline-flex h-8 items-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
              >
                {formatPipelineStage(stg)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[13px] font-medium leading-[1.4] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            >
              {t.clearBtn}
            </button>
          </div>
        </div>
      )}

      {/* Main Content: High-Density Ranked Candidate Table OR Drag-and-Drop Kanban */}
      {viewMode === "table" ? (
        <div className="space-y-2">
          <div className="flex justify-end text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
            {t.rowClickHint}
          </div>
          <div className="overflow-hidden rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
                  <tr>
                    <th className="w-10 px-4 py-3">{t.colCmp}</th>
                    <th className="px-4 py-3">{t.colRankResume}</th>
                    <th className="px-4 py-3">{t.colVerdict}</th>
                    <th className="px-4 py-3">{t.colPipelineStage}</th>
                    <th className="px-4 py-3">{t.colInflation}</th>
                    <th className="px-4 py-3 text-right">{t.colLatencyTokens}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hp-border-subtle)] text-[13px] leading-[1.5]">
                  {visibleTasks.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-12 text-center text-[13px] text-[var(--hp-text-secondary)]"
                      >
                        {t.noMatchingRowsMsg}
                      </td>
                    </tr>
                  ) : (
                    visibleTasks.map(({ task: taskItem, displayScore }, index) => {
                      const flags = Array.isArray(taskItem.inflation_flags)
                        ? taskItem.inflation_flags
                        : [];
                      const flagCount = flags.length;
                      const highFlag = flags.some((f) => (f?.severity ?? "").toLowerCase() === "high");
                      const tier = getCandidateTier(taskItem, displayScore);
                      const isSelected = selectedIds.includes(taskItem.id);
                      const scorePct = Math.min(100, Math.max(0, displayScore ?? 0));
                      const verdictText =
                        tier === "S"
                          ? t.verdictStrongHire
                          : tier === "A"
                            ? t.verdictInterview
                            : tier === "B"
                              ? t.verdictReview
                              : t.verdictRisk;

                      const tierBadgeClass =
                        tier === "S"
                          ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                          : tier === "A"
                            ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                            : tier === "B"
                              ? "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
                              : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]";

                      const scoreBarColor =
                        tier === "S"
                          ? "bg-[var(--hp-accent)]"
                          : tier === "A"
                            ? "bg-[var(--hp-success-fg)]"
                            : tier === "B"
                              ? "bg-[var(--hp-text-tertiary)]"
                              : "bg-[var(--hp-danger-fg)]";

                      const isTier2 = taskItem.model_tier_used === "light_plus_frontier";

                      return (
                        <tr
                          key={taskItem.id}
                          tabIndex={0}
                          aria-label={taskItem.filename}
                          onClick={() => setDrawerTaskId(taskItem.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setDrawerTaskId(taskItem.id);
                            }
                          }}
                          className={`group cursor-pointer transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--hp-accent)] ${
                            isSelected
                              ? "bg-[var(--hp-accent-soft)]/70 hover:bg-[var(--hp-accent-soft)]"
                              : "hover:bg-[var(--hp-bg-canvas)]/75"
                          }`}
                        >
                          <td
                            className="px-4 py-3.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              aria-label={taskItem.filename}
                              checked={isSelected}
                              onChange={() => toggleSelect(taskItem.id)}
                              disabled={taskItem.status !== "SUCCEEDED"}
                              className="h-4 w-4 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
                            />
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-1.5 font-semibold text-[var(--hp-text-primary)]">
                              <span className="text-[13px] font-medium tabular-nums text-[var(--hp-text-tertiary)]">
                                #{index + 1}
                              </span>
                              <span className="truncate">{taskItem.filename}</span>
                              {taskItem.profile_flag === "STARRED" && (
                                <span
                                  title={locale === "zh" ? "星标高潜" : "Starred"}
                                  className="inline-flex shrink-0 items-center text-[var(--hp-accent)]"
                                >
                                  <Star className="h-3.5 w-3.5" />
                                </span>
                              )}
                              {taskItem.profile_flag === "DO_NOT_HIRE" && (
                                <span
                                  title={locale === "zh" ? "勿再联系" : "Do Not Hire"}
                                  className="inline-flex shrink-0 items-center text-[var(--hp-danger-fg)]"
                                >
                                  <Ban className="h-3.5 w-3.5" />
                                </span>
                              )}
                              {taskItem.cooldown_active && (
                                <span
                                  title={taskItem.cooldown_alert || (locale === "zh" ? "冷却期预警" : "Cooldown active")}
                                  className="inline-flex shrink-0 items-center text-[var(--hp-warn-fg)]"
                                >
                                  <Clock className="h-3.5 w-3.5" />
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
                              <span>{formatStage(taskItem.status)}</span>
                              {taskItem.reviewer_notes && (
                                <span className="line-clamp-1 max-w-[220px] text-[var(--hp-text-secondary)]">
                                  · {taskItem.reviewer_notes}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="inline-flex items-center gap-2.5">
                              <span
                                className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[13px] font-bold leading-none ${tierBadgeClass}`}
                              >
                                {tier}
                              </span>
                              <div className="flex items-center gap-2">
                                <span className="min-w-[2.4rem] text-[13px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                                  {displayScore !== null ? displayScore.toFixed(1) : "-"}
                                </span>
                                <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-[var(--hp-bg-subtle)] sm:block">
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${scoreBarColor}`}
                                    style={{ width: `${scorePct}%` }}
                                  />
                                </div>
                              </div>
                              <span className="hidden text-[13px] font-medium leading-[1.4] text-[var(--hp-text-tertiary)] lg:inline">
                                {simActive ? t.whatIfActiveBadge : verdictText}
                              </span>
                            </div>
                          </td>

                          <td
                            className="px-4 py-3.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <select
                              aria-label={t.colPipelineStage}
                              value={taskItem.pipeline_stage || "NEW"}
                              disabled={!canWrite}
                              onChange={(e) =>
                                handleStageChange(taskItem.id, e.target.value as PipelineStage)
                              }
                              className="h-8 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] disabled:opacity-60"
                            >
                              {PIPELINE_STAGES.map((stg) => (
                                <option
                                  key={stg}
                                  value={stg}
                                  className="bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]"
                                >
                                  {formatPipelineStage(stg)}
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="px-4 py-3.5">
                            {flagCount > 0 ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[13px] font-medium leading-[1.4] ${
                                  highFlag
                                    ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                                    : "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                                }`}
                              >
                                <AlertTriangle className="h-3 w-3" />
                                <span>{t.flagsCount(flagCount)}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-0.5 text-[13px] font-medium leading-[1.4] text-[var(--hp-success-fg)]">
                                <ShieldCheck className="h-3 w-3" />
                                <span>{t.cleanLabel}</span>
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-right">
                            <div className="inline-flex flex-col items-end gap-0.5">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[13px] font-medium leading-[1.3] ${
                                    isTier2
                                      ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                                      : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
                                  }`}
                                >
                                  {formatTier(taskItem.model_tier_used)}
                                </span>
                                <span className="hidden text-[13px] font-medium text-[var(--hp-accent)] opacity-0 transition group-hover:opacity-100 xl:inline">
                                  {t.inspectBtn} →
                                </span>
                              </div>
                              <div className="text-[13px] tabular-nums leading-[1.4] text-[var(--hp-text-tertiary)]">
                                {taskItem.latency_ms}ms · {taskItem.token_usage.toLocaleString()} tok
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Native HTML5 Drag-and-Drop Kanban Board + Touch Select */
        <div className="space-y-3">
          {canWrite && (
            <div className="hidden text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)] md:block">
              {t.kanbanDragHint}
            </div>
          )}
          <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 md:grid md:grid-cols-5 md:gap-4 md:overflow-visible md:pb-0">
            {PIPELINE_STAGES.map((stage, stageIdx) => {
              const colItems = visibleTasks.filter(
                ({ task: item }) => (item.pipeline_stage || "NEW") === stage
              );
              const nextStage =
                stageIdx < PIPELINE_STAGES.length - 2 ? PIPELINE_STAGES[stageIdx + 1] : null;
              const isDropTarget = dragOverStage === stage;

              return (
                <div
                  key={stage}
                  onDragOver={(e) => {
                    if (!canWrite) return;
                    e.preventDefault();
                    if (dragOverStage !== stage) setDragOverStage(stage);
                  }}
                  onDragLeave={() => {
                    if (dragOverStage === stage) setDragOverStage(null);
                  }}
                  onDrop={(e) => {
                    if (!canWrite) return;
                    e.preventDefault();
                    const droppedId =
                      e.dataTransfer.getData("text/plain") || draggingTaskId;
                    setDragOverStage(null);
                    setDraggingTaskId(null);
                    if (droppedId) {
                      const existing = batch.tasks.find((tItem) => tItem.id === droppedId);
                      if (existing && (existing.pipeline_stage || "NEW") !== stage) {
                        handleStageChange(droppedId, stage);
                      }
                    }
                  }}
                  className={`flex min-h-[260px] min-w-[260px] shrink-0 snap-start flex-col rounded-2xl border p-3.5 shadow-card-sm transition md:min-w-0 ${
                    isDropTarget
                      ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)]/60 ring-2 ring-[var(--hp-accent)]/20"
                      : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]"
                  }`}
                >
                  <div className="mb-3 flex items-center justify-between px-1">
                    <span className="text-[13px] font-semibold leading-[1.4] text-[var(--hp-text-primary)]">
                      {formatPipelineStage(stage)}
                    </span>
                    <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium tabular-nums leading-[1.4] text-[var(--hp-text-secondary)]">
                      {colItems.length}
                    </span>
                  </div>

                  <div className="flex-1 space-y-2.5">
                    {colItems.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-[var(--hp-border-strong)] py-8 text-center text-[13px] leading-[1.4] text-[var(--hp-text-tertiary)]">
                        {t.emptyBoardColumn}
                      </div>
                    ) : (
                      colItems.map(({ task: item, displayScore }) => {
                        const tier = getCandidateTier(item, displayScore);
                        const isDragging = draggingTaskId === item.id;
                        return (
                          <div
                            key={item.id}
                            tabIndex={0}
                            role="button"
                            aria-label={item.filename}
                            draggable={canWrite}
                            onDragStart={(e) => {
                              if (!canWrite) return;
                              e.dataTransfer.setData("text/plain", item.id);
                              e.dataTransfer.effectAllowed = "move";
                              setDraggingTaskId(item.id);
                            }}
                            onDragEnd={() => {
                              setDraggingTaskId(null);
                              setDragOverStage(null);
                            }}
                            onClick={() => setDrawerTaskId(item.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setDrawerTaskId(item.id);
                              }
                            }}
                            className={`space-y-2.5 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3 transition hover:border-[var(--hp-accent)]/40 focus:border-[var(--hp-accent)] focus:outline-none ${
                              canWrite ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                            } ${
                              isDragging ? "opacity-50" : ""
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-start gap-1.5">
                                {canWrite && (
                                  <GripVertical className="mt-0.5 hidden h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)] md:block" />
                                )}
                                <span className="line-clamp-2 text-[13px] font-medium leading-[1.4] text-[var(--hp-text-primary)]">
                                  {item.filename}
                                </span>
                              </div>
                              <span
                                className={`shrink-0 rounded-md px-2 py-0.5 text-[13px] font-semibold tabular-nums leading-[1.4] ${
                                  tier === "S"
                                    ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                                    : tier === "A"
                                      ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                                      : tier === "C"
                                        ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                                        : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
                                }`}
                              >
                                {displayScore !== null ? displayScore.toFixed(1) : "-"}
                              </span>
                            </div>

                            <div
                              className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-[1.4]"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => setDrawerTaskId(item.id)}
                                className="font-medium text-[var(--hp-accent)] hover:underline"
                              >
                                {t.inspectBtn}
                              </button>
                              {canWrite && (
                                <>
                                  {nextStage && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageChange(item.id, nextStage)}
                                      className="hidden items-center gap-0.5 rounded-md border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 py-0.5 font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] md:inline-flex"
                                    >
                                      <span>{formatPipelineStage(nextStage)}</span>
                                      <ChevronRight className="h-3 w-3" />
                                    </button>
                                  )}
                                  <select
                                    aria-label={t.colPipelineStage}
                                    value={item.pipeline_stage || "NEW"}
                                    onChange={(e) =>
                                      handleStageChange(item.id, e.target.value as PipelineStage)
                                    }
                                    className="h-7 rounded-md border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2 text-[13px] font-medium text-[var(--hp-text-primary)] outline-none md:hidden"
                                  >
                                    {PIPELINE_STAGES.map((stg) => (
                                      <option
                                        key={stg}
                                        value={stg}
                                        className="bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)]"
                                      >
                                        {formatPipelineStage(stg)}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {drawerTaskId && (
        <CandidateDrawer
          taskId={drawerTaskId}
          onClose={() => setDrawerTaskId(null)}
          onFeedbackSaved={loadBatch}
          onPrev={
            hasPrev
              ? () => setDrawerTaskId(visibleTasks[drawerIdx - 1].task.id)
              : undefined
          }
          onNext={
            hasNext
              ? () => setDrawerTaskId(visibleTasks[drawerIdx + 1].task.id)
              : undefined
          }
          currentIndex={drawerIdx >= 0 ? drawerIdx : undefined}
          totalCount={visibleTasks.length}
        />
      )}

      <ShareModal
        open={showShareModal}
        batchId={batch.id}
        onClose={() => setShowShareModal(false)}
      />

      <ExecutiveBriefModal
        open={showBriefModal}
        batchId={batch.id}
        jobTitle={batch.job_title}
        onClose={() => setShowBriefModal(false)}
      />

      {showApplyModal && (
        <div
          onClick={() => setShowApplyModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-2xl"
          >
            <div className="space-y-1">
              <h3 className="text-[18px] font-semibold text-[var(--hp-text-primary)]">
                {locale === "zh" ? "对外投递链接" : "Public Apply Portal"}
              </h3>
              <p className="text-[13px] text-[var(--hp-text-secondary)]">
                {locale === "zh"
                  ? "候选人或猎头可直接免登录上传简历，自动进入当前批次评估。"
                  : "Let candidates or agencies submit resumes directly into this batch."}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                  {locale === "zh" ? "有效期（天）" : "Expiry (days)"}
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={applyDaysInput}
                  onChange={(e) => setApplyDaysInput(Number(e.target.value) || 14)}
                  className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                  {locale === "zh" ? "最大投递上限" : "Max submissions"}
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={applyMaxInput}
                  onChange={(e) => setApplyMaxInput(Number(e.target.value) || 100)}
                  className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none"
                />
              </div>
            </div>

            {batch.apply_slug && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 py-2 text-[13px]">
                <span className="truncate text-[var(--hp-text-primary)]">
                  {`/apply/${batch.apply_slug}`}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const url = `${window.location.origin}/apply/${batch.apply_slug}`;
                      try {
                        await navigator.clipboard.writeText(url);
                        toast.success(locale === "zh" ? "投递链接已复制" : "Apply link copied");
                      } catch {
                        toast.info(url);
                      }
                    }}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--hp-bg-subtle)]"
                    aria-label={locale === "zh" ? "复制链接" : "Copy link"}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <a
                    href={`/apply/${batch.apply_slug}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-[var(--hp-bg-subtle)]"
                    aria-label={locale === "zh" ? "打开页面" : "Open portal"}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={applySaving}
                onClick={async () => {
                  setApplySaving(true);
                  try {
                    const nextState = !batch.apply_enabled;
                    const cfg = await updateBatchApplyPortal(batch.id, {
                      apply_enabled: nextState,
                      expires_in_days: applyDaysInput,
                      max_submissions: applyMaxInput,
                    });
                    setBatch((prev) =>
                      prev
                        ? {
                            ...prev,
                            apply_slug: cfg.apply_slug,
                            apply_enabled: cfg.apply_enabled,
                            apply_expires_at: cfg.apply_expires_at,
                            apply_max_submissions: cfg.apply_max_submissions,
                          }
                        : prev
                    );
                    toast.success(
                      nextState
                        ? locale === "zh"
                          ? "已开启对外投递页"
                          : "Apply portal enabled"
                        : locale === "zh"
                          ? "已关闭对外投递页"
                          : "Apply portal disabled"
                    );
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Failed to update portal");
                  } finally {
                    setApplySaving(false);
                  }
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[13px] font-medium text-[var(--hp-action-fg)] disabled:opacity-50"
              >
                {applySaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {batch.apply_enabled
                    ? locale === "zh"
                      ? "暂停投递"
                      : "Disable Portal"
                    : locale === "zh"
                      ? "生成并开启"
                      : "Enable Portal"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowApplyModal(false)}
                className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-border-subtle)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)]"
              >
                {t.closeBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
