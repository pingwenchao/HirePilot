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
import { SystemMetricsResponse, getSystemMetrics, openAccountSettingsModal } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { PIPELINE_STAGES, useI18n } from "@/lib/i18n";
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
  const { locale, t, formatPipelineStage, formatTier } = useI18n();
  const { user } = useAuth();
  const { workspaceVersion } = useWorkspace();
  const { theme } = useTheme();
  const isDark = theme === "dark";

  const [activeTab, setActiveTab] = useState<"overview" | "eval_lab">("overview");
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
    }
    loadMetrics();
    return () => {
      reqIdRef.current += 1;
    };
  }, [loadMetrics, workspaceVersion, user?.role, user?.quota?.plan]);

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

        <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/80 p-1">
          <button
            type="button"
            onClick={() => setActiveTab("overview")}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition ${
              activeTab === "overview"
                ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
            }`}
          >
            {locale === "zh" ? "总览洞察" : "Overview"}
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
            {locale === "zh" ? "模型评测实验室" : "Eval Lab (A/B Arena)"}
          </button>
        </div>
      </div>

      {activeTab === "eval_lab" ? (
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
