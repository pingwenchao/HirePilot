"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useToast } from "@/components/ToastProvider";
import {
  EvalDataset,
  EvalExecutionMode,
  EvalPreset,
  EvalRunDetail,
  EvalRunPreset,
  EvalRunSummary,
  createEvalRun,
  deleteEvalRun,
  getEvalCatalog,
  getEvalRunDetail,
  isQuotaExceededError,
  listEvalRuns,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

const WEIGHT_FIELDS = [
  { key: "experience", en: "Experience", zh: "工程经验" },
  { key: "project_depth", en: "Project Depth", zh: "系统深度" },
  { key: "impact", en: "Impact", zh: "量化产出" },
  { key: "originality", en: "Originality", zh: "真实原创" },
] as const;

function formatSigned(val: number, suffix = ""): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}${val}${suffix}`;
}

export function EvalLabPanel() {
  const { locale, t } = useI18n();
  const { user, refreshUser } = useAuth();
  const { canWrite, workspaceVersion } = useWorkspace();
  const { theme } = useTheme();
  const { toast } = useToast();
  const isZh = locale === "zh";
  const isDark = theme === "dark";

  const [datasets, setDatasets] = useState<EvalDataset[]>([]);
  const [presets, setPresets] = useState<EvalPreset[]>([]);
  const [runs, setRuns] = useState<EvalRunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<EvalRunDetail | null>(null);

  const [datasetId, setDatasetId] = useState("golden_backend_v1");
  const [preset, setPreset] = useState<EvalRunPreset>("tiered_vs_frontier");
  const [execMode, setExecMode] = useState<EvalExecutionMode>("mock");
  const [runName, setRunName] = useState("");
  const [weightsB, setWeightsB] = useState<Record<string, number>>({
    experience: 15,
    project_depth: 40,
    impact: 30,
    originality: 15,
  });

  const [loadingInit, setLoadingInit] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [diffFilter, setDiffFilter] = useState<"all" | "regressions" | "inflated">("all");
  const mountedRef = useRef(true);

  const loadAll = useCallback(async () => {
    try {
      const [cat, runItems] = await Promise.all([getEvalCatalog(), listEvalRuns()]);
      if (!mountedRef.current) return;
      setDatasets(cat.datasets);
      setPresets(cat.presets);
      setRuns(runItems);
      if (cat.datasets.length > 0 && !cat.datasets.some((d) => d.id === datasetId)) {
        setDatasetId(cat.datasets[0].id);
      }
      setSelectedRunId((prev) => {
        if (prev && runItems.some((r) => r.id === prev)) return prev;
        return runItems[0]?.id ?? null;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      toast.error(err instanceof Error ? err.message : "Failed to load Eval Lab.");
    } finally {
      if (mountedRef.current) setLoadingInit(false);
    }
  }, [datasetId, toast]);

  useEffect(() => {
    mountedRef.current = true;
    loadAll();
    return () => {
      mountedRef.current = false;
    };
  }, [loadAll, workspaceVersion]);

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRun(null);
      return;
    }
    let cancelled = false;
    getEvalRunDetail(selectedRunId)
      .then((detail) => {
        if (!cancelled) setSelectedRun(detail);
      })
      .catch(() => {
        if (!cancelled) setSelectedRun(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRunId]);

  const hasActiveRun = useMemo(
    () =>
      runs.some((r) => r.status === "PENDING" || r.status === "RUNNING") ||
      selectedRun?.status === "PENDING" ||
      selectedRun?.status === "RUNNING",
    [runs, selectedRun]
  );

  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(async () => {
      try {
        const updatedRuns = await listEvalRuns();
        if (!mountedRef.current) return;
        setRuns(updatedRuns);
        if (selectedRunId) {
          const detail = await getEvalRunDetail(selectedRunId);
          if (mountedRef.current) setSelectedRun(detail);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, selectedRunId]);

  const handleLaunch = async () => {
    setLaunching(true);
    setQuotaError(null);
    try {
      const created = await createEvalRun({
        name: runName.trim() || undefined,
        dataset_id: datasetId,
        preset,
        execution_mode: execMode,
        variant_b_weights: preset === "rubric_ab" ? weightsB : undefined,
      });
      setRuns((prev) => [created, ...prev]);
      setSelectedRunId(created.id);
      setSelectedRun(created);
      setRunName("");
      toast.success(
        isZh ? "A/B 评测任务已加入后台队列" : "A/B eval run queued on worker stream"
      );
      if (execMode === "live") {
        refreshUser().catch(() => {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to launch eval run.";
      toast.error(msg);
      if (isQuotaExceededError(err)) {
        setQuotaError(msg);
      }
    } finally {
      setLaunching(false);
    }
  };

  const handleDelete = async (runId: string) => {
    try {
      await deleteEvalRun(runId);
      setRuns((prev) => {
        const next = prev.filter((r) => r.id !== runId);
        if (selectedRunId === runId) {
          setSelectedRunId(next[0]?.id ?? null);
        }
        return next;
      });
      toast.success(isZh ? "已删除评测记录" : "Eval run deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    }
  };

  const weightSum = Object.values(weightsB).reduce((acc, v) => acc + v, 0);

  const metrics = selectedRun?.metrics_json ?? null;
  const qualityChartData = useMemo(() => {
    if (!metrics) return [];
    const va = metrics.variant_a;
    const vb = metrics.variant_b;
    return [
      {
        metric: isZh ? "排序相关性 ρ" : "Spearman ρ",
        A: Math.round(va.spearman_rho * 1000) / 10,
        B: Math.round(vb.spearman_rho * 1000) / 10,
      },
      {
        metric: isZh ? "反灌水召回" : "Anti-Inflation",
        A: Math.round(va.anti_inflation_recall * 1000) / 10,
        B: Math.round(vb.anti_inflation_recall * 1000) / 10,
      },
      {
        metric: isZh ? "证据核验率" : "Grounding",
        A: Math.round(va.grounding_pass_rate * 1000) / 10,
        B: Math.round(vb.grounding_pass_rate * 1000) / 10,
      },
      {
        metric: isZh ? "Top-K 精准率" : "Top-K Prec.",
        A: Math.round(va.top_k_precision * 1000) / 10,
        B: Math.round(vb.top_k_precision * 1000) / 10,
      },
    ];
  }, [metrics, isZh]);

  const efficiencyChartData = useMemo(() => {
    if (!metrics) return [];
    const va = metrics.variant_a;
    const vb = metrics.variant_b;
    return [
      {
        metric: isZh ? "平均耗时 (ms)" : "Avg Latency (ms)",
        A: Math.round(va.avg_latency_ms),
        B: Math.round(vb.avg_latency_ms),
      },
      {
        metric: isZh ? "P95 耗时 (ms)" : "P95 Latency (ms)",
        A: Math.round(va.p95_latency_ms),
        B: Math.round(vb.p95_latency_ms),
      },
    ];
  }, [metrics, isZh]);

  const filteredDiffRows = useMemo(() => {
    const rows = selectedRun?.per_resume_json ?? [];
    if (diffFilter === "regressions") return rows.filter((r) => r.regression);
    if (diffFilter === "inflated") return rows.filter((r) => r.is_inflated_negative);
    return rows;
  }, [selectedRun, diffFilter]);

  if (loadingInit) {
    return (
      <div className="flex min-h-[260px] items-center justify-center gap-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] text-[13px] text-[var(--hp-text-secondary)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--hp-accent)]" />
        <span>{isZh ? "正在加载模型评测实验室..." : "Loading Eval Lab..."}</span>
      </div>
    );
  }

  const barA = isDark ? "#FAFAFA" : "#09090B";
  const barB = isDark ? "#52525B" : "#A1A1AA";
  const axisTick = isDark ? "#A1A1AA" : "#71717A";
  const gridStroke = isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";

  return (
    <div className="space-y-6">
      {/* Experiment Launcher */}
      <div className="space-y-5 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]">
              <FlaskConical className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold text-[var(--hp-text-primary)]">
                {isZh ? "在线评测实验台（A/B Arena）" : "Online Eval Experiment Launcher"}
              </h2>
              <p className="text-[12px] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "通过 Redis Streams 异步运行黄金集回归，量化排序相关性、反灌水召回与成本权衡"
                  : "Runs asynchronously via Redis Streams to quantify Spearman rho, anti-inflation recall, and cost trade-offs"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[12px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{isZh ? "刷新" : "Refresh"}</span>
          </button>
        </div>

        {/* Golden Dataset Picker */}
        <div className="grid gap-3 md:grid-cols-2">
          {datasets.map((ds) => {
            const active = datasetId === ds.id;
            return (
              <button
                key={ds.id}
                type="button"
                onClick={() => setDatasetId(ds.id)}
                className={`rounded-xl border p-4 text-left transition ${
                  active
                    ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)]/50"
                    : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] hover:bg-[var(--hp-bg-subtle)]/60"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                    {isZh ? ds.name_zh : ds.name}
                  </span>
                  <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--hp-text-secondary)]">
                    {ds.resume_count} {isZh ? "份" : "resumes"}
                  </span>
                </div>
                <p className="mt-1 text-[12px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  {isZh ? ds.description_zh : ds.description}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
                  {(["S", "A", "B", "C"] as const).map((tier) => (
                    <span
                      key={tier}
                      className="rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 text-[var(--hp-text-secondary)]"
                    >
                      {tier}: {ds.tier_counts[tier] ?? 0}
                    </span>
                  ))}
                  <span className="rounded bg-[var(--hp-warn-bg)] px-1.5 py-0.5 text-[var(--hp-warn-fg)]">
                    {isZh ? "灌水陷阱" : "Traps"}: {ds.inflated_count}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Preset + Mode + Launch Controls */}
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
              {isZh ? "A/B 对比预设" : "A/B Experiment Preset"}
            </label>
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as EvalRunPreset)}
              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {isZh ? p.name_zh : p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
              {isZh ? "执行模式" : "Execution Mode"}
            </label>
            <div className="inline-flex h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/70 p-0.5">
              <button
                type="button"
                onClick={() => setExecMode("mock")}
                className={`flex-1 rounded-md text-[12px] font-medium transition ${
                  execMode === "mock"
                    ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                    : "text-[var(--hp-text-secondary)]"
                }`}
              >
                {isZh ? "确定性离线仿真" : "Deterministic Mock"}
              </button>
              <button
                type="button"
                onClick={() => setExecMode("live")}
                className={`flex-1 rounded-md text-[12px] font-medium transition ${
                  execMode === "live"
                    ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                    : "text-[var(--hp-text-secondary)]"
                }`}
              >
                {isZh ? "真实 LLM / BYOK" : "Live LLM / BYOK"}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
              {isZh ? "实验名称（可选）" : "Run Label (optional)"}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                maxLength={128}
                value={runName}
                onChange={(e) => setRunName(e.target.value)}
                placeholder={isZh ? "例如：DeepSeek 路由压测" : "e.g. DeepSeek routing check"}
                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
              />
              <button
                type="button"
                disabled={!canWrite || launching}
                onClick={handleLaunch}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-4 text-[13px] font-medium text-white shadow-sm transition hover:opacity-95 disabled:opacity-45"
              >
                {launching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>{isZh ? "启动评测" : "Run Eval"}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Optional Rubric B Weight Sliders */}
        {preset === "rubric_ab" && (
          <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/50 p-4">
            <div className="mb-3 flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[var(--hp-text-primary)]">
                {isZh ? "B 组自定义权重（A 组固定默认 30/30/25/15）" : "Variant B Custom Weights (A = 30/30/25/15)"}
              </span>
              <span className="font-mono text-[var(--hp-text-secondary)]">
                {isZh ? "原始总和" : "Raw sum"}: {weightSum}
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {WEIGHT_FIELDS.map((wf) => (
                <div key={wf.key} className="space-y-1">
                  <div className="flex justify-between text-[12px]">
                    <span className="text-[var(--hp-text-secondary)]">
                      {isZh ? wf.zh : wf.en}
                    </span>
                    <span className="font-mono font-medium text-[var(--hp-text-primary)]">
                      {weightsB[wf.key] ?? 25}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={60}
                    step={5}
                    value={weightsB[wf.key] ?? 25}
                    onChange={(e) =>
                      setWeightsB((prev) => ({ ...prev, [wf.key]: Number(e.target.value) }))
                    }
                    className="w-full accent-[var(--hp-accent)]"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {quotaError && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
            <span>{quotaError}</span>
            <button
              type="button"
              onClick={() =>
                openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
              }
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-3 text-[12px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
            >
              <KeyRound className="h-3 w-3" />
              <span>{user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}</span>
            </button>
          </div>
        )}
      </div>

      {/* Run History Strip */}
      <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
        <div className="mb-3 text-[13px] font-semibold text-[var(--hp-text-primary)]">
          {isZh ? "历史评测运行" : "Recent Eval Runs"}
        </div>
        {runs.length === 0 ? (
          <p className="py-4 text-center text-[13px] text-[var(--hp-text-secondary)]">
            {isZh
              ? "暂无评测记录，点击上方「启动评测」创建第一组 A/B 实验。"
              : "No eval runs yet. Launch your first A/B comparison above."}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {runs.map((r) => {
              const active = r.id === selectedRunId;
              const isRunning = r.status === "PENDING" || r.status === "RUNNING";
              return (
                <div
                  key={r.id}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] transition ${
                    active
                      ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)]/50"
                      : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] hover:bg-[var(--hp-bg-subtle)]/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedRunId(r.id)}
                    className="flex items-center gap-2 text-left"
                  >
                    {isRunning ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hp-accent)]" />
                    ) : r.status === "COMPLETED" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[var(--hp-success-fg)]" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-[var(--hp-danger-fg)]" />
                    )}
                    <span className="max-w-[200px] truncate font-medium text-[var(--hp-text-primary)]">
                      {r.name}
                    </span>
                    <span className="rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--hp-text-secondary)]">
                      {r.execution_mode}
                    </span>
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => handleDelete(r.id)}
                      aria-label="Delete eval run"
                      className="text-[var(--hp-text-tertiary)] hover:text-[var(--hp-danger-fg)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Run Arena */}
      {selectedRun && (selectedRun.status === "PENDING" || selectedRun.status === "RUNNING") && (
        <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 text-[13px] text-[var(--hp-text-secondary)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-accent)]" />
          <span>
            {isZh
              ? `正在后台 Worker 执行 ${selectedRun.name}（自动每 2.5 秒刷新）...`
              : `Running "${selectedRun.name}" on background worker (auto-refreshing)...`}
          </span>
        </div>
      )}

      {selectedRun && selectedRun.status === "FAILED" && (
        <div className="rounded-xl border border-[var(--hp-danger-fg)]/25 bg-[var(--hp-danger-bg)] p-4 text-[13px] text-[var(--hp-danger-fg)]">
          <strong>{isZh ? "评测失败：" : "Eval failed: "}</strong>
          {selectedRun.error_message || "Unknown worker error"}
        </div>
      )}

      {selectedRun && selectedRun.status === "COMPLETED" && metrics && (
        <div className="space-y-6">
          {/* 4-Column Delta KPI Cards */}
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
              <div className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "排序相关性 Spearman ρ" : "Spearman ρ (A vs B)"}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                <span className="text-[22px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                  {metrics.variant_a.spearman_rho.toFixed(2)}
                </span>
                <span className="text-[12px] text-[var(--hp-text-tertiary)]">
                  vs {metrics.variant_b.spearman_rho.toFixed(2)}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-[var(--hp-text-secondary)]">
                Δ {formatSigned(Number(metrics.delta.spearman_delta.toFixed(3)))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
              <div className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "反灌水召回率" : "Anti-Inflation Recall"}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                <span className="text-[22px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                  {(metrics.variant_a.anti_inflation_recall * 100).toFixed(0)}%
                </span>
                <span className="text-[12px] text-[var(--hp-text-tertiary)]">
                  vs {(metrics.variant_b.anti_inflation_recall * 100).toFixed(0)}%
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-[var(--hp-text-secondary)]">
                Δ {formatSigned(Math.round(metrics.delta.anti_inflation_recall_delta * 100), "%")}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
              <div className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "原文证据核验率" : "Grounding Pass Rate"}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2 font-mono">
                <span className="text-[22px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                  {(metrics.variant_a.grounding_pass_rate * 100).toFixed(0)}%
                </span>
                <span className="text-[12px] text-[var(--hp-text-tertiary)]">
                  vs {(metrics.variant_b.grounding_pass_rate * 100).toFixed(0)}%
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-[var(--hp-text-secondary)]">
                Δ {formatSigned(Math.round(metrics.delta.grounding_delta * 100), "%")}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
              <div className="text-[12px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "成本节省与 P95 延迟" : "Cost Savings & P95 Delta"}
              </div>
              <div className="mt-1.5 font-mono text-[22px] font-semibold tabular-nums text-[var(--hp-success-fg)]">
                {formatSigned(metrics.delta.cost_savings_pct, "%")}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[var(--hp-text-secondary)]">
                P95 Δ {formatSigned(metrics.delta.p95_latency_delta_ms, "ms")} · $
                {metrics.variant_a.estimated_cost.toFixed(4)} vs $
                {metrics.variant_b.estimated_cost.toFixed(4)}
              </div>
            </div>
          </div>

          {/* Recharts Side-by-Side Comparison */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
              <h3 className="mb-4 text-[14px] font-semibold text-[var(--hp-text-primary)]">
                {isZh ? "质量指标 A/B 对比 (%)" : "Quality Benchmarks A vs B (%)"}
              </h3>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={qualityChartData}>
                    <CartesianGrid stroke={gridStroke} vertical={false} />
                    <XAxis dataKey="metric" tick={{ fill: axisTick, fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fill: axisTick, fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: isDark ? "#18181B" : "#FFFFFF",
                        borderColor: isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)",
                        borderRadius: "10px",
                        fontSize: "12px",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "12px" }} />
                    <Bar dataKey="A" name={metrics.variant_a.label} fill={barA} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="B" name={metrics.variant_b.label} fill={barB} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
              <h3 className="mb-4 text-[14px] font-semibold text-[var(--hp-text-primary)]">
                {isZh ? "延迟与吞吐表现 (ms)" : "Latency Profile A vs B (ms)"}
              </h3>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={efficiencyChartData}>
                    <CartesianGrid stroke={gridStroke} vertical={false} />
                    <XAxis dataKey="metric" tick={{ fill: axisTick, fontSize: 11 }} />
                    <YAxis tick={{ fill: axisTick, fontSize: 11 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: isDark ? "#18181B" : "#FFFFFF",
                        borderColor: isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)",
                        borderRadius: "10px",
                        fontSize: "12px",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "12px" }} />
                    <Bar dataKey="A" name={metrics.variant_a.label} fill={barA} radius={[4, 4, 0, 0]} />
                    <Bar dataKey="B" name={metrics.variant_b.label} fill={barB} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Per-Resume Diff Table */}
          <div className="overflow-hidden rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hp-border-subtle)] px-5 py-3.5">
              <div className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                {isZh ? "逐份简历分数对比与回归检测" : "Per-Resume Score Diff & Regressions"}
                {metrics.delta.regression_count > 0 && (
                  <span className="ml-2 rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--hp-danger-fg)]">
                    {metrics.delta.regression_count} {isZh ? "回归" : "regressed"}
                  </span>
                )}
              </div>
              <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/70 p-0.5">
                {(
                  [
                    ["all", isZh ? "全部" : "All"],
                    ["regressions", isZh ? "仅回归" : "Regressions"],
                    ["inflated", isZh ? "灌水陷阱" : "Inflated Traps"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setDiffFilter(k)}
                    className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                      diffFilter === k
                        ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                        : "text-[var(--hp-text-secondary)]"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/50 text-[11px] font-medium uppercase tracking-wide text-[var(--hp-text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5">{isZh ? "样本" : "Candidate"}</th>
                    <th className="px-3 py-2.5">{isZh ? "标注档位" : "Expected"}</th>
                    <th className="px-3 py-2.5 text-right">{metrics.variant_a.label}</th>
                    <th className="px-3 py-2.5 text-right">{metrics.variant_b.label}</th>
                    <th className="px-3 py-2.5 text-right">Δ</th>
                    <th className="px-3 py-2.5 text-right">{isZh ? "核验 A/B" : "Grounding A/B"}</th>
                    <th className="px-4 py-2.5 text-right">{isZh ? "状态" : "Status"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--hp-border-subtle)]">
                  {filteredDiffRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-4 py-6 text-center text-[13px] text-[var(--hp-text-secondary)]"
                      >
                        {isZh ? "当前筛选条件下无记录" : "No resumes match this filter."}
                      </td>
                    </tr>
                  ) : (
                    filteredDiffRows.map((row) => (
                      <tr
                        key={row.candidate_id}
                        className={row.regression ? "bg-[var(--hp-danger-bg)]/30" : ""}
                      >
                        <td className="px-4 py-2.5 font-medium text-[var(--hp-text-primary)]">
                          {row.label}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--hp-text-primary)]">
                            {row.expected_tier}
                          </span>
                          {row.is_inflated_negative && (
                            <span className="ml-1.5 rounded bg-[var(--hp-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--hp-warn-fg)]">
                              {isZh ? "陷阱" : "Trap"}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--hp-text-primary)]">
                          {row.score_a.toFixed(1)}
                          {row.flagged_a && (
                            <span className="ml-1 rounded bg-[var(--hp-warn-bg)] px-1 text-[10px] text-[var(--hp-warn-fg)]">
                              !
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[var(--hp-text-secondary)]">
                          {row.score_b.toFixed(1)}
                          {row.flagged_b && (
                            <span className="ml-1 rounded bg-[var(--hp-warn-bg)] px-1 text-[10px] text-[var(--hp-warn-fg)]">
                              !
                            </span>
                          )}
                        </td>
                        <td
                          className={`px-3 py-2.5 text-right font-mono tabular-nums font-medium ${
                            row.score_delta > 0
                              ? "text-[var(--hp-success-fg)]"
                              : row.score_delta < 0
                                ? "text-[var(--hp-danger-fg)]"
                                : "text-[var(--hp-text-tertiary)]"
                          }`}
                        >
                          {formatSigned(row.score_delta)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[11px] text-[var(--hp-text-secondary)]">
                          {Math.round(row.grounded_a * 100)}% / {Math.round(row.grounded_b * 100)}%
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {row.regression ? (
                            <span
                              title={row.regression_reason ?? ""}
                              className="inline-flex items-center rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--hp-danger-fg)]"
                            >
                              {isZh ? "回归" : "Regression"}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-[var(--hp-success-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--hp-success-fg)]">
                              {isZh ? "稳定" : "Stable"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
