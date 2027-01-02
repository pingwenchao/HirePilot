"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, KeyRound } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AuthGate } from "@/components/AuthGate";
import { EvalLabPanel } from "@/components/EvalLabPanel";
import { AnalyticsSkeleton } from "@/components/Skeletons";
import {
  RecruitingOpsResponse,
  SystemMetricsResponse,
  getRecruitingOps,
  getSystemMetrics,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { JOB_FAMILIES, PIPELINE_STAGES, useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

export default function AnalyticsPage() {
  return (
    <AuthGate>
      <AnalyticsWorkspace />
    </AuthGate>
  );
}

function AnalyticsWorkspace() {
  const { locale, t, formatPipelineStage, formatTier, formatJobFamily } = useI18n();
  const isZh = locale === "zh";
  const { user } = useAuth();
  const { workspaceVersion } = useWorkspace();
  const { theme } = useTheme();
  const isDark = theme === "dark";

  const [activeTab, setActiveTab] = useState<"recruiting_ops" | "ai_ops" | "eval_lab">(
    "recruiting_ops"
  );
  const [opsDays, setOpsDays] = useState<"7" | "30" | "90" | "all">("30");
  const [opsFamily, setOpsFamily] = useState<string>("all");
  const [ops, setOps] = useState<RecruitingOpsResponse | null>(null);
  const [opsLoading, setOpsLoading] = useState(true);
  const [metrics, setMetrics] = useState<SystemMetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const reqIdRef = useRef(0);
  const prevWsVersionRef = useRef(workspaceVersion);

  const loadMetrics = useCallback(() => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setLoadError(false);
    getSystemMetrics()
      .then((res) => {
        if (reqId === reqIdRef.current) setMetrics(res);
      })
      .catch(() => {
        if (reqId === reqIdRef.current) setLoadError(true);
      })
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (prevWsVersionRef.current !== workspaceVersion) {
      prevWsVersionRef.current = workspaceVersion;
      setMetrics(null);
      setOps(null);
    }
    loadMetrics();
    return () => {
      reqIdRef.current += 1;
    };
  }, [loadMetrics, workspaceVersion, user?.role, user?.quota?.plan]);

  useEffect(() => {
    let active = true;
    setOpsLoading(true);
    getRecruitingOps({ days: opsDays, jobFamily: opsFamily })
      .then((res) => {
        if (active) setOps(res);
      })
      .catch(() => {
        if (active) setOps(null);
      })
      .finally(() => {
        if (active) setOpsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [opsDays, opsFamily, workspaceVersion]);

  if (loading) {
    return <AnalyticsSkeleton />;
  }

  if (loadError && !metrics) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-rose-200 bg-rose-50/60 p-6 sm:p-8 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
        <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
          {t.loadErrorRetryTitle}
        </p>
        <button
          type="button"
          onClick={loadMetrics}
          className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
        >
          {t.retryLoadBtn}
        </button>
      </div>
    );
  }

  const buckets = metrics?.score_buckets || { "85-100": 0, "72-84": 0, "55-71": 0, "0-54": 0 };
  const scoreData = [
    { range: "85–100 (S)", count: buckets["85-100"] || 0 },
    { range: "72–84 (A)", count: buckets["72-84"] || 0 },
    { range: "55–71 (B)", count: buckets["55-71"] || 0 },
    { range: "0–54 (C)", count: buckets["0-54"] || 0 },
  ];

  const batchTrendData = [...(metrics?.recent_batches || [])]
    .reverse()
    .map((b) => ({
      name: b.job_title.length > 14 ? `${b.job_title.slice(0, 13)}…` : b.job_title,
      avgScore: b.avg_score ?? 0,
      flagged: b.flagged_count,
    }));

  const pipelineCounts = metrics?.pipeline_counts || {};
  const maxStageCount = Math.max(
    1,
    ...PIPELINE_STAGES.map((stg) => Number(pipelineCounts[stg] || 0))
  );

  const tierDist = metrics?.tier_distribution || {
    light_only: 0,
    light_plus_frontier: 0,
    fallback: 0,
    other: 0,
  };
  const totalRouted = Math.max(
    1,
    tierDist.light_only + tierDist.light_plus_frontier + tierDist.fallback + tierDist.other
  );

  const insights = metrics?.insights;
  const workerAlive = metrics?.queue.worker_alive ?? false;
  const isGuestUser = user?.role === "guest";

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
            {t.analyticsTitle}
          </h1>
          <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[var(--hp-text-secondary)]">
            {t.analyticsSubtitle}
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/80 p-1">
          <button
            type="button"
            onClick={() => setActiveTab("recruiting_ops")}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              activeTab === "recruiting_ops"
                ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            {isZh ? "招聘效能" : "Recruiting Ops"}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("ai_ops")}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              activeTab === "ai_ops"
                ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            {isZh ? "AI 引擎与成本" : "AI Ops & Cost"}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("eval_lab")}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              activeTab === "eval_lab"
                ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            {isZh ? "模型评测实验室" : "Eval Lab"}
          </button>
        </div>
      </div>

      {activeTab === "recruiting_ops" ? (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg bg-[var(--hp-bg-subtle)] p-1">
              {(
                [
                  { id: "7", zh: "近 7 天", en: "7d" },
                  { id: "30", zh: "近 30 天", en: "30d" },
                  { id: "90", zh: "近 90 天", en: "90d" },
                  { id: "all", zh: "全部", en: "All" },
                ] as const
              ).map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setOpsDays(w.id)}
                  className={`rounded-md px-3 py-1 text-[13px] font-medium transition ${
                    opsDays === w.id
                      ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {isZh ? w.zh : w.en}
                </button>
              ))}
            </div>

            <select
              aria-label={isZh ? "岗位族筛选" : "Job Family"}
              value={opsFamily}
              onChange={(e) => setOpsFamily(e.target.value)}
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] outline-none"
            >
              <option value="all">{isZh ? "全部岗位族" : "All Job Families"}</option>
              {JOB_FAMILIES.map((fam) => (
                <option key={fam} value={fam}>
                  {formatJobFamily(fam)}
                </option>
              ))}
            </select>
          </div>

          {opsLoading ? (
            <AnalyticsSkeleton />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
                {(ops?.funnel || []).map((step) => (
                  <div
                    key={step.stage}
                    className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5"
                  >
                    <div className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                      {formatPipelineStage(step.stage)}
                    </div>
                    <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] text-[var(--hp-text-primary)]">
                      {step.count}
                    </div>
                    <div className="tabular-nums mt-1 text-[13px] text-[var(--hp-text-tertiary)]">
                      {step.stage === "NEW"
                        ? isZh
                          ? "漏斗入口候选人"
                          : "Total in funnel"
                        : isZh
                          ? `较上阶段转化 ${step.conversion_from_prev_pct.toFixed(1)}%`
                          : `${step.conversion_from_prev_pct.toFixed(1)}% from prior`}
                    </div>
                  </div>
                ))}
              </div>

              {/* Median Time-to-Stage */}
              <div className="grid gap-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm sm:grid-cols-3">
                <div>
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "新简历 → 初筛通过（中位）" : "New → Shortlisted (median)"}
                  </div>
                  <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {ops?.time_to_stage_days.new_to_shortlisted_median !== null &&
                    ops?.time_to_stage_days.new_to_shortlisted_median !== undefined
                      ? `${ops.time_to_stage_days.new_to_shortlisted_median} ${isZh ? "天" : "d"}`
                      : "-"}
                  </div>
                </div>
                <div>
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "初筛通过 → 进入面试（中位）" : "Shortlisted → Interviewing (median)"}
                  </div>
                  <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {ops?.time_to_stage_days.shortlisted_to_interviewing_median !== null &&
                    ops?.time_to_stage_days.shortlisted_to_interviewing_median !== undefined
                      ? `${ops.time_to_stage_days.shortlisted_to_interviewing_median} ${isZh ? "天" : "d"}`
                      : "-"}
                  </div>
                </div>
                <div>
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "面试 → Offer（中位）" : "Interviewing → Offer (median)"}
                  </div>
                  <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {ops?.time_to_stage_days.interviewing_to_offer_median !== null &&
                    ops?.time_to_stage_days.interviewing_to_offer_median !== undefined
                      ? `${ops.time_to_stage_days.interviewing_to_offer_median} ${isZh ? "天" : "d"}`
                      : "-"}
                  </div>
                </div>
              </div>

              {/* Channel ROI Table */}
              <div className="overflow-x-auto rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-card-sm">
                <div className="border-b border-[var(--hp-border-subtle)] px-5 py-3.5 text-[14px] font-semibold text-[var(--hp-text-primary)]">
                  {isZh ? "渠道 ROI 对比" : "Source Channel ROI"}
                </div>
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-[var(--hp-border-subtle)] text-[var(--hp-text-tertiary)]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">{isZh ? "渠道" : "Channel"}</th>
                      <th className="px-5 py-2.5 font-medium">{isZh ? "投递量" : "Candidates"}</th>
                      <th className="px-5 py-2.5 font-medium">{isZh ? "S/A 占比" : "S/A Rate"}</th>
                      <th className="px-5 py-2.5 font-medium">{isZh ? "进入面试" : "Interviews"}</th>
                      <th className="px-5 py-2.5 font-medium">Offers</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--hp-border-subtle)]">
                    {(ops?.channel_roi || []).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-5 py-6 text-center text-[var(--hp-text-secondary)]">
                          {isZh ? "当前时间窗暂无渠道数据" : "No channel data in this window."}
                        </td>
                      </tr>
                    ) : (
                      (ops?.channel_roi || []).map((row) => (
                        <tr key={row.channel}>
                          <td className="px-5 py-3 font-medium text-[var(--hp-text-primary)]">
                            {row.channel}
                          </td>
                          <td className="tabular-nums px-5 py-3 text-[var(--hp-text-secondary)]">
                            {row.total}
                          </td>
                          <td className="tabular-nums px-5 py-3 font-semibold text-[var(--hp-accent)]">
                            {row.s_a_rate.toFixed(1)}%
                          </td>
                          <td className="tabular-nums px-5 py-3 text-[var(--hp-text-secondary)]">
                            {row.interview_count}
                          </td>
                          <td className="tabular-nums px-5 py-3 text-[var(--hp-success-fg)]">
                            {row.offer_count}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Active Batch Health */}
              <div className="space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
                <div className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                  {isZh ? "在招批次进度健康度" : "Active Batch Health"}
                </div>
                {(ops?.batch_health || []).length === 0 ? (
                  <p className="text-[13px] text-[var(--hp-text-secondary)]">
                    {isZh ? "暂无在招批次" : "No batches found."}
                  </p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(ops?.batch_health || []).map((bh) => (
                      <div
                        key={bh.batch_id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[14px] font-semibold text-[var(--hp-text-primary)]">
                            {bh.job_title}
                          </div>
                          <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                            {formatJobFamily(bh.job_family)} ·{" "}
                            {isZh ? `已开放 ${bh.days_open} 天` : `${bh.days_open}d open`}
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-[13px] tabular-nums text-[var(--hp-text-secondary)]">
                          <div>{bh.total_files} {isZh ? "份" : "resumes"}</div>
                          <div>
                            {bh.shortlisted_count} {isZh ? "初筛" : "short."} · {bh.offer_count} offer
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : activeTab === "eval_lab" ? (
        <EvalLabPanel />
      ) : (
        <>
          {/* Top Recruiting & AI ROI KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
            {t.analyticsAvgScore}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
            {insights?.avg_score !== null && insights?.avg_score !== undefined
              ? insights.avg_score.toFixed(1)
              : "-"}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
            {t.analyticsTopPickRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-emerald-600 dark:text-emerald-400">
            {insights ? `${insights.top_pick_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
            {t.analyticsInflationRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-amber-600 dark:text-amber-400">
            {insights ? `${insights.inflation_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
            {t.analyticsCacheHitRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
            {insights ? `${insights.cache_hit_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>
      </div>

      {/* Post-Interview Calibration & AI Prediction Accuracy Strip */}
      <div className="grid gap-3.5 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:grid-cols-3 sm:p-5">
        <div className="space-y-1">
          <div className="text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
            {locale === "zh" ? "AI 高分命中率 (S/A)" : "AI S/A Hit Rate"}
          </div>
          <div className="text-[28px] font-semibold tabular-nums tracking-[-0.03em] text-[var(--hp-accent)]">
            {insights?.ai_hit_rate !== null && insights?.ai_hit_rate !== undefined
              ? `${insights.ai_hit_rate.toFixed(1)}%`
              : "—"}
          </div>
          <div className="text-[13px] text-[var(--hp-text-tertiary)]">
            {locale === "zh"
              ? `已面试 ${insights?.ai_top_pick_interviewed ?? 0} 位 AI 高分候选人`
              : `${insights?.ai_top_pick_interviewed ?? 0} interviewed top picks passed`}
          </div>
        </div>

        <div className="space-y-1 sm:border-l sm:border-[var(--hp-border-subtle)] sm:pl-5">
          <div className="text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
            {locale === "zh" ? "已提交面试评分卡" : "Submitted Scorecards"}
          </div>
          <div className="text-[28px] font-semibold tabular-nums tracking-[-0.03em] text-[var(--hp-text-primary)]">
            {insights?.submitted_scorecards ?? 0}
          </div>
          <div className="text-[13px] text-[var(--hp-text-tertiary)]">
            {locale === "zh"
              ? `${insights?.hire_verdicts ?? 0} 份建议录用 / 强烈录用`
              : `${insights?.hire_verdicts ?? 0} Hire / Strong Hire verdicts`}
          </div>
        </div>

        <div className="space-y-1 sm:border-l sm:border-[var(--hp-border-subtle)] sm:pl-5">
          <div className="text-[13px] font-medium uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
            {locale === "zh" ? "已沉淀校准规则" : "Calibrated Rules"}
          </div>
          <div className="text-[28px] font-semibold tabular-nums tracking-[-0.03em] text-[var(--hp-success-fg)]">
            {insights?.calibrated_count ?? 0}
          </div>
          <div className="text-[13px] text-[var(--hp-text-tertiary)]">
            {locale === "zh"
              ? "来自面试后反馈闭环自动沉淀"
              : "Saved from post-interview feedback loops"}
          </div>
        </div>
      </div>

      {/* Charts Row: Score Distribution & Batch Quality Comparison */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113] lg:col-span-6">
          <h2 className="mb-4 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.analyticsScoreDistTitle}
          </h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={scoreData}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke={isDark ? "#27272a" : "#e4e4e7"}
                  vertical={false}
                />
                <XAxis
                  dataKey="range"
                  tick={{ fill: isDark ? "#a1a1aa" : "#71717a", fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  width={32}
                  allowDecimals={false}
                  tick={{ fill: isDark ? "#a1a1aa" : "#71717a", fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: isDark ? "#111113" : "#ffffff",
                    borderColor: isDark ? "#27272a" : "#e4e4e7",
                    color: isDark ? "#fafafa" : "#09090b",
                    borderRadius: "10px",
                    fontSize: "12px",
                  }}
                />
                <Bar
                  dataKey="count"
                  name={t.analyticsCountSeriesLabel}
                  fill={isDark ? "#fafafa" : "#09090b"}
                  radius={[6, 6, 0, 0]}
                  barSize={44}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113] lg:col-span-6">
          <h2 className="mb-4 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.analyticsBatchTrendTitle}
          </h2>
          {batchTrendData.length === 0 ? (
            <div className="flex h-64 items-center justify-center text-[14px] leading-[1.5] text-[var(--hp-text-secondary)]">
              {t.analyticsNoBatchTrend}
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={batchTrendData}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke={isDark ? "#27272a" : "#e4e4e7"}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: isDark ? "#a1a1aa" : "#71717a", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    width={32}
                    domain={[0, 100]}
                    tick={{ fill: isDark ? "#a1a1aa" : "#71717a", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? "#111113" : "#ffffff",
                      borderColor: isDark ? "#27272a" : "#e4e4e7",
                      color: isDark ? "#fafafa" : "#09090b",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar
                    dataKey="avgScore"
                    name={t.analyticsBatchAvgLabel}
                    fill={isDark ? "#a1a1aa" : "#27272a"}
                    radius={[6, 6, 0, 0]}
                    barSize={36}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Operations Row: ATS Funnel + Routing + Queue/Runtime */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113] lg:col-span-5">
          <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.analyticsFunnelTitle}
          </h2>
          <div className="space-y-3.5 pt-1">
            {PIPELINE_STAGES.map((stg) => {
              const count = Number(pipelineCounts[stg] || 0);
              const pct = Math.round((count / maxStageCount) * 100);
              return (
                <div key={stg} className="space-y-1.5">
                  <div className="flex justify-between text-[14px] leading-[1.4]">
                    <span className="font-medium text-[var(--hp-text-primary)]">
                      {formatPipelineStage(stg)}
                    </span>
                    <span className="tabular-nums text-[var(--hp-text-secondary)]">
                      {count}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#F4F4F5] dark:bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-[#09090B] dark:bg-[#FAFAFA]"
                      style={{ width: `${count > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-5 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113] lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.analyticsRoutingTitle}
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F4F4F5] px-3 py-1 text-[13px] leading-[1.4] font-medium text-[#09090B] dark:bg-[#18181B] dark:text-[#FAFAFA]">
              <Activity
                className={`h-3.5 w-3.5 ${workerAlive ? "text-emerald-500" : "text-[#71717A]"}`}
              />
              <span>{workerAlive ? t.workerOnline : t.workerOffline}</span>
            </span>
          </div>

          <div className="space-y-3">
            {(
              [
                ["light_only", tierDist.light_only],
                ["light_plus_frontier", tierDist.light_plus_frontier],
                ["fallback", tierDist.fallback],
              ] as Array<[string, number]>
            ).map(([tierKey, cnt]) => {
              const pct = Math.round((cnt / totalRouted) * 100);
              return (
                <div key={tierKey} className="space-y-1.5">
                  <div className="flex justify-between text-[14px] leading-[1.4]">
                    <span className="text-[var(--hp-text-primary)]">
                      {formatTier(tierKey)}
                    </span>
                    <span className="tabular-nums text-[var(--hp-text-secondary)]">
                      {cnt} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#F4F4F5] dark:bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-[#09090B] dark:bg-[#FAFAFA]"
                      style={{ width: `${cnt > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4">
            <div className="rounded-xl bg-[#F4F4F5]/80 p-3 dark:bg-[#18181B]">
              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.analyticsStreamDepth}
              </div>
              <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                {metrics?.queue.stream_length ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[#F4F4F5]/80 p-3 dark:bg-[#18181B]">
              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.analyticsDlqCount}
              </div>
              <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                {metrics?.queue.dlq_length ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[#F4F4F5]/80 p-3 dark:bg-[#18181B]">
              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.analyticsTotalTokens}
              </div>
              <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                {metrics ? metrics.counts.total_tokens.toLocaleString() : "0"}
              </div>
            </div>
            <div className="rounded-xl bg-[#F4F4F5]/80 p-3 dark:bg-[#18181B]">
              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.analyticsTotalCost}
              </div>
              <div className="tabular-nums mt-1 text-[18px] font-semibold text-[var(--hp-text-primary)]">
                ${metrics ? metrics.counts.estimated_cost.toFixed(4) : "0.0000"}
              </div>
            </div>
          </div>

          <div className="break-words rounded-xl bg-[#F4F4F5]/80 p-3.5 text-[13px] leading-[1.5] text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
            {metrics?.quota && (
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[var(--hp-text-primary)]">
                <span>
                  {metrics.quota.byok_unlocked
                    ? metrics.quota.byok_source === "workspace"
                      ? t.wsTeamByokActiveTag
                      : t.byokPlanStatusUnlocked
                    : `${t.quotaResumesLabel(
                        metrics.quota.free_resumes_used ?? 0,
                        metrics.quota.free_resumes_limit ?? 20
                      )} · ${t.quotaAiCallsLabel(
                        metrics.quota.free_ai_calls_used ?? 0,
                        metrics.quota.free_ai_calls_limit ?? 15
                      )}`}
                </span>
                {!metrics.quota.byok_unlocked && (
                  <button
                    type="button"
                    onClick={() =>
                      openAccountSettingsModal(isGuestUser ? "profile" : "byok")
                    }
                    className="inline-flex items-center gap-1 font-sans text-[13px] font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{isGuestUser ? t.guestUpgradeBtn : t.connectByokBtn}</span>
                  </button>
                )}
              </div>
            )}
            {t.analyticsTier1Label} {metrics?.runtime.tier1_model || "-"} ·{" "}
            {t.analyticsTier2Label} {metrics?.runtime.tier2_model || "-"} ·{" "}
            {t.analyticsEmbedLabel} {metrics?.runtime.embedding_model || "-"}
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
