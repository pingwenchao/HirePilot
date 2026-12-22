"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Download,
  GripVertical,
  Kanban,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
} from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { CandidateDrawer } from "@/components/CandidateDrawer";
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
  const { t, formatBatchStatus, formatStage, formatPipelineStage, formatTier, formatDimension } =
    useI18n();
  const { canWrite: workspaceCanWrite, workspaceVersion } = useWorkspace();
  const { toast } = useToast();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const batchId = params.id;

  const [batch, setBatch] = useState<BatchDetail | null>(null);
  const canWrite = batch?.effective_role ? batch.effective_role !== "viewer" : workspaceCanWrite;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [terminalLoadError, setTerminalLoadError] = useState(false);
  const [retrying, setRetrying] = useState(false);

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
        <h2 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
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

  const drawerIdx = drawerTaskId
    ? visibleTasks.findIndex(({ task }) => task.id === drawerTaskId)
    : -1;
  const hasPrev = drawerIdx > 0;
  const hasNext = drawerIdx >= 0 && drawerIdx < visibleTasks.length - 1;

  return (
    <div className="space-y-7">
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
          <span>{error}</span>
          <button type="button" onClick={() => loadBatch()} className="shrink-0 font-medium underline">
            {t.retryBtn}
          </button>
        </div>
      )}

      {/* Live SSE Stream Banner */}
      {isRunning && (
        <div className="space-y-2.5 rounded-xl border border-black/[0.08] bg-white p-4 shadow-sm dark:border-white/[0.12] dark:bg-[#111113]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
              <Loader2 className="h-4 w-4 animate-spin text-[#09090B] dark:text-[#FAFAFA]" />
              <span>{t.sseBannerRunning}</span>
              <span
                className={`rounded-md px-2 py-0.5 text-[12px] font-medium ${
                  sseReconnecting
                    ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                    : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                }`}
              >
                {sseReconnecting ? t.sseReconnecting : t.sseLive}
              </span>
              {liveEventText && (
                <span className="font-normal text-[#71717A] dark:text-[#A1A1AA]">
                  · {liveEventText}
                </span>
              )}
            </div>
            <span className="tabular-nums text-[12px] leading-[1.4] font-medium text-[#09090B] dark:text-[#FAFAFA]">
              {batch.completed_files}/{batch.total_files} ({progressPct}%)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#F4F4F5] dark:bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-[#09090B] transition-all duration-300 dark:bg-[#FAFAFA]"
              style={{ width: `${Math.max(5, progressPct)}%` }}
            />
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/"
            className="mb-2 inline-flex items-center gap-1.5 text-[14px] leading-[1.4] font-medium text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t.backToConsole}</span>
          </Link>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {batch.job_title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="break-all font-mono text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
              {t.batchIdPrefix}: {batch.id}
            </span>
            <span className="rounded-md border border-black/[0.08] bg-[#F4F4F5] px-2 py-0.5 text-[12px] leading-[1.3] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]">
              {billingLabel}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!canWrite ? (
            <span className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-3.5 text-[12px] font-medium text-[#71717A] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#A1A1AA]">
              {t.wsViewerReadOnlyBadge}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>{t.shareBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{t.exportCsvBtn}</span>
          </button>

          {canWrite && batch.failed_files > 0 && (
            <button
              type="button"
              onClick={handleRetryFailed}
              disabled={retrying}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 text-[14px] leading-[1.4] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
              <span>{t.retryFailedBtn(batch.failed_files)}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowRadar((prev) => !prev)}
            disabled={selectedCandidates.length < 2}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#27272A] disabled:opacity-40 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
          >
            <Radar className="h-3.5 w-3.5" />
            <span>{t.compareRadarBtn(selectedCandidates.length)}</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiBatchStatus}
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            <span className="truncate">{formatBatchStatus(batch.status)}</span>
            {isRunning ? (
              <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#09090B] dark:text-[#FAFAFA]" />
            ) : batch.status === "COMPLETED" ? (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
            ) : null}
          </div>
          <div className="tabular-nums mt-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiStatusCaption(batch.completed_files, batch.total_files, batch.failed_files)}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiCacheHitRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {(batch.cache_hit_rate * 100).toFixed(1)}%
          </div>
          <div className="tabular-nums mt-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiCacheCaption(batch.cache_hit_count, batch.total_files)}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiTokenUsage}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {batch.total_tokens.toLocaleString()}
          </div>
          <div className="mt-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiTokenCaption}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiEstCost}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            ${batch.estimated_cost.toFixed(4)}
          </div>
          <div className="mt-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
            {t.kpiCostCaption}
          </div>
        </div>
      </div>

      {/* What-If Simulator & Rubric Panels */}
      {showSimulator && (
        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.whatIfTitle}
            </h2>
            <button
              type="button"
              onClick={() => {
                setSimActive(false);
                setSimWeights(baseWeights);
              }}
              className="text-[14px] leading-[1.4] font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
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
                  <div className="flex justify-between text-[12px] leading-[1.4] text-[#09090B] dark:text-[#FAFAFA]">
                    <span>{formatDimension(k)}</span>
                    <span className="tabular-nums font-semibold">{pctShare}%</span>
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
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-black/10 accent-[#09090B] dark:bg-white/15 dark:accent-[#FAFAFA]"
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showRubric && rubric && (
        <div className="grid gap-6 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113] md:grid-cols-3">
          <div className="space-y-3">
            <h3 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.rubricToggleBtn}
            </h3>
            {Object.entries(baseWeights).map(([k, val]) => (
              <div key={k} className="space-y-1">
                <div className="flex justify-between text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                  <span>{formatDimension(k)}</span>
                  <span className="tabular-nums font-medium">{val}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
                  <div
                    className="h-full rounded-full bg-[#09090B] dark:bg-[#FAFAFA]"
                    style={{ width: `${Math.min(100, Number(val))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div>
            <h3 className="mb-2.5 text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.rubricMustHave}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {(Array.isArray(rubric.must_haves)
                ? rubric.must_haves
                : Array.isArray(rubric.must_have_skills)
                  ? rubric.must_have_skills
                  : []
              ).map((skill, idx) => (
                <span
                  key={idx}
                  className="rounded-md bg-[#F4F4F5] px-3 py-1 text-[12px] leading-[1.4] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                >
                  {skill}
                </span>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2.5 text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.rubricRedFlags}
            </h3>
            <ul className="space-y-1.5 text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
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
          candidates={selectedCandidates}
          weights={rubric?.weights ?? null}
          canWrite={canWrite}
          onClose={() => setShowRadar(false)}
        />
      )}

      {/* Toolbar: Search, Filter, Sort, Simulator, Rubric, Table/Board */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#71717A] dark:text-[#A1A1AA]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchCandidatesPlaceholder}
              className="h-9 w-full rounded-lg border border-black/[0.08] bg-white pl-9 pr-4 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
            />
          </div>

          <div className="inline-flex rounded-lg border border-black/[0.08] bg-white p-1 dark:border-white/[0.1] dark:bg-[#111113]">
            {(["all", "top", "flagged"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`rounded-md px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                  filterMode === mode
                    ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                    : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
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
            className="h-9 rounded-lg border border-black/[0.08] bg-white px-3.5 text-[12px] leading-[1.4] font-medium text-[#09090B] outline-none dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]"
          >
            <option value="score" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.sortScoreDesc}</option>
            <option value="latency" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.sortLatencyAsc}</option>
            <option value="flags" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.sortFlagsDesc}</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowSimulator((prev) => !prev)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-[12px] leading-[1.4] font-medium transition ${
              showSimulator || simActive
                ? "border-[#09090B] bg-[#09090B] text-white dark:border-[#FAFAFA] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                : "border-black/[0.08] bg-white text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>{t.whatIfToggleBtn}</span>
          </button>

          {rubric && (
            <button
              type="button"
              onClick={() => setShowRubric((prev) => !prev)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-[12px] leading-[1.4] font-medium transition ${
                showRubric
                  ? "border-[#09090B] bg-[#09090B] text-white dark:border-[#FAFAFA] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  : "border-black/[0.08] bg-white text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
              }`}
            >
              <span>{t.rubricToggleBtn}</span>
            </button>
          )}

          <div className="inline-flex rounded-lg border border-black/[0.08] bg-white p-1 dark:border-white/[0.1] dark:bg-[#111113]">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                viewMode === "table"
                  ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  : "text-[#71717A] dark:text-[#A1A1AA]"
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
              <span>{t.viewTableBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("board")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                viewMode === "board"
                  ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  : "text-[#71717A] dark:text-[#A1A1AA]"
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
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.12] bg-white px-4 py-3 shadow-sm sm:px-5 dark:border-white/[0.15] dark:bg-[#111113]">
          <span className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
            {t.bulkSelectedCount(selectedIds.length)}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {PIPELINE_STAGES.map((stg) => (
              <button
                key={stg}
                type="button"
                disabled={bulkBusy}
                onClick={() => handleBulkStage(stg)}
                className="inline-flex h-8 items-center rounded-lg border border-black/[0.08] bg-[#F4F4F5] px-3 text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-black/10 disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.1]"
              >
                {formatPipelineStage(stg)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-[12px] leading-[1.4] font-medium text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
            >
              {t.clearBtn}
            </button>
          </div>
        </div>
      )}

      {/* Main Content: 6-Column Clickable Table OR Drag-and-Drop Kanban */}
      {viewMode === "table" ? (
        <div className="space-y-2">
          <div className="flex justify-end text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
            {t.rowClickHint}
          </div>
          <div className="overflow-x-auto rounded-xl border border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#111113]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[12px] leading-[1.4] font-medium text-[#71717A] dark:border-white/[0.08] dark:text-[#A1A1AA]">
                <tr>
                  <th className="w-10 px-4 py-3">{t.colCmp}</th>
                  <th className="px-4 py-3">{t.colRankResume}</th>
                  <th className="px-4 py-3">{t.colVerdict}</th>
                  <th className="px-4 py-3">{t.colPipelineStage}</th>
                  <th className="px-4 py-3">{t.colInflation}</th>
                  <th className="px-4 py-3 text-right">{t.colLatencyTokens}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] text-[14px] leading-[1.5] dark:divide-white/[0.06]">
                {visibleTasks.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-12 text-center text-[14px] text-[#71717A] dark:text-[#A1A1AA]"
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
                      tabIndex={0}
                      aria-label={taskItem.filename}
                      onClick={() => setDrawerTaskId(taskItem.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDrawerTaskId(taskItem.id);
                        }
                      }}
                      className="cursor-pointer transition hover:bg-[#F4F4F5]/70 focus:bg-[#F4F4F5]/70 focus:outline-none dark:hover:bg-white/[0.04] dark:focus:bg-white/[0.04]"
                    >
                      <td
                        className="px-4 py-3.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          aria-label={taskItem.filename}
                          checked={selectedIds.includes(taskItem.id)}
                          onChange={() => toggleSelect(taskItem.id)}
                          disabled={taskItem.status !== "SUCCEEDED"}
                          className="rounded border-black/20 dark:border-white/20"
                        />
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          <span className="tabular-nums mr-1.5 text-[#71717A] dark:text-[#A1A1AA]">
                            #{index + 1}
                          </span>
                          {taskItem.filename}
                        </div>
                        <div className="flex items-center gap-2 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          <span>{formatStage(taskItem.status)}</span>
                          {taskItem.reviewer_notes && (
                            <span className="line-clamp-1 max-w-[220px] text-[#09090B] dark:text-[#FAFAFA]">
                              · {taskItem.reviewer_notes}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="inline-flex items-center gap-2">
                          <span
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-md text-[12px] leading-[1] font-bold ${
                              tier === "S"
                                ? "bg-emerald-600 text-white"
                                : tier === "A"
                                  ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                                  : tier === "B"
                                    ? "bg-[#71717A] text-white"
                                    : "bg-rose-600 text-white"
                            }`}
                          >
                            {tier}
                          </span>
                          <span
                            className={`tabular-nums inline-flex min-w-[3.2rem] justify-center rounded-md px-2.5 py-0.5 text-[14px] leading-[1.4] font-semibold ${
                              (displayScore ?? 0) >= 85
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : (displayScore ?? 0) >= 72
                                  ? "bg-[#F4F4F5] text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]"
                                  : "bg-[#F4F4F5] text-[#71717A] dark:bg-white/[0.06] dark:text-[#A1A1AA]"
                            }`}
                          >
                            {displayScore !== null ? displayScore.toFixed(1) : "-"}
                          </span>
                          <span className="hidden text-[12px] leading-[1.4] font-medium text-[#71717A] sm:inline dark:text-[#A1A1AA]">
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

                      <td className="px-4 py-3.5">
                        {flagCount > 0 ? (
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium ${
                              highFlag
                                ? "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            }`}
                          >
                            <AlertTriangle className="h-3.5 w-3.5" />
                            <span>{t.flagsCount(flagCount)}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[12px] leading-[1.4] font-medium text-emerald-700 dark:text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>{t.cleanLabel}</span>
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-right">
                        <div className="text-[12px] leading-[1.4] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          {formatTier(taskItem.model_tier_used)}
                        </div>
                        <div className="tabular-nums text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          {taskItem.latency_ms}ms · {taskItem.token_usage.toLocaleString()} tok
                        </div>
                      </td>
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Native HTML5 Drag-and-Drop Kanban Board + Touch Select */
        <div className="space-y-3">
          {canWrite && (
            <div className="hidden text-[12px] leading-[1.4] text-[#71717A] md:block dark:text-[#A1A1AA]">
              {t.kanbanDragHint}
            </div>
          )}
          <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-2 md:grid md:grid-cols-5 md:gap-4 md:overflow-visible md:pb-0">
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
                  className={`flex min-h-[260px] min-w-[260px] shrink-0 snap-start flex-col rounded-xl border p-3.5 transition md:min-w-0 ${
                    isDropTarget
                      ? "border-[#09090B] bg-[#F4F4F5] ring-2 ring-[#09090B]/20 dark:border-[#FAFAFA] dark:bg-[#18181B] dark:ring-[#FAFAFA]/20"
                      : "border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#111113]"
                  }`}
                >
                  <div className="mb-3 flex items-center justify-between px-1">
                    <span className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                      {formatPipelineStage(stage)}
                    </span>
                    <span className="tabular-nums rounded-md bg-[#F4F4F5] px-2 py-0.5 text-[12px] leading-[1.4] font-medium text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                      {colItems.length}
                    </span>
                  </div>

                  <div className="flex-1 space-y-2.5">
                    {colItems.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-black/[0.08] py-8 text-center text-[12px] leading-[1.4] text-[#71717A] dark:border-white/[0.1] dark:text-[#A1A1AA]">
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
                            className={`space-y-2.5 rounded-xl border border-black/[0.06] bg-[#F4F4F5]/70 p-3 transition hover:border-black/20 focus:border-[#09090B] focus:outline-none dark:border-white/[0.08] dark:bg-[#18181B] dark:hover:border-white/25 dark:focus:border-[#FAFAFA] ${
                              canWrite ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
                            } ${
                              isDragging ? "opacity-50" : ""
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex min-w-0 items-start gap-1.5">
                                {canWrite && (
                                  <GripVertical className="mt-0.5 hidden h-3.5 w-3.5 shrink-0 text-[#71717A] md:block dark:text-[#A1A1AA]" />
                                )}
                                <span className="line-clamp-2 text-[14px] leading-[1.4] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                                  {item.filename}
                                </span>
                              </div>
                              <span
                                className={`tabular-nums shrink-0 rounded-md px-2 py-0.5 text-[12px] leading-[1.4] font-semibold ${
                                  tier === "S"
                                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : tier === "A"
                                      ? "bg-white text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]"
                                      : "bg-black/[0.06] text-[#71717A] dark:bg-white/[0.06] dark:text-[#A1A1AA]"
                                }`}
                              >
                                {displayScore !== null ? displayScore.toFixed(1) : "-"}
                              </span>
                            </div>

                            <div
                              className="flex flex-wrap items-center justify-between gap-2 text-[12px] leading-[1.4]"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => setDrawerTaskId(item.id)}
                                className="font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                              >
                                {t.inspectBtn}
                              </button>
                              {canWrite && (
                                <>
                                  {nextStage && (
                                    <button
                                      type="button"
                                      onClick={() => handleStageChange(item.id, nextStage)}
                                      className="hidden items-center gap-0.5 rounded-md bg-white px-2 py-0.5 font-medium text-[#09090B] shadow-sm hover:bg-black/[0.04] md:inline-flex dark:bg-[#111113] dark:text-[#FAFAFA]"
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
                                    className="h-7 rounded-md border border-black/[0.08] bg-white px-2 text-[12px] font-medium text-[#09090B] outline-none md:hidden dark:border-white/[0.14] dark:bg-[#111113] dark:text-[#FAFAFA]"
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
    </div>
  );
}
