"use client";

import { useEffect, useState } from "react";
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
import { AnalyticsSkeleton } from "@/components/Skeletons";
import { SystemMetricsResponse, getSystemMetrics, openAccountSettingsModal } from "@/lib/api";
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
  const { t, formatPipelineStage, formatTier } = useI18n();
  const { workspaceVersion } = useWorkspace();
  const { theme } = useTheme();
  const isDark = theme === "dark";

  const [metrics, setMetrics] = useState<SystemMetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const loadMetrics = () => {
    setLoading(true);
    setLoadError(false);
    getSystemMetrics()
      .then((res) => {
        setMetrics(res);
      })
      .catch(() => {
        setLoadError(true);
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(false);
    getSystemMetrics()
      .then((res) => {
        if (active) setMetrics(res);
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workspaceVersion]);

  if (loading) {
    return <AnalyticsSkeleton />;
  }

  if (loadError && !metrics) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-2xl border border-rose-200 bg-rose-50/60 p-8 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
        <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
          {t.loadErrorRetryTitle}
        </p>
        <button
          type="button"
          onClick={loadMetrics}
          className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-5 text-[14px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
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

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
          {t.analyticsTitle}
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
          {t.analyticsSubtitle}
        </p>
      </div>

      {/* Top Recruiting & AI ROI KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.analyticsAvgScore}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {insights?.avg_score !== null && insights?.avg_score !== undefined
              ? insights.avg_score.toFixed(1)
              : "-"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.analyticsTopPickRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-emerald-600 dark:text-emerald-400">
            {insights ? `${insights.top_pick_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.analyticsInflationRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-amber-600 dark:text-amber-400">
            {insights ? `${insights.inflation_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.analyticsCacheHitRate}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#0071E3] dark:text-[#2997FF]">
            {insights ? `${insights.cache_hit_rate.toFixed(1)}%` : "0.0%"}
          </div>
        </div>
      </div>

      {/* Charts Row: Score Distribution & Batch Quality Comparison */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-6">
          <h2 className="mb-4 text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.analyticsScoreDistTitle}
          </h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={scoreData}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke={isDark ? "#27272a" : "#e5e5ea"}
                  vertical={false}
                />
                <XAxis
                  dataKey="range"
                  tick={{ fill: isDark ? "#a1a1a6" : "#6e6e73", fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: isDark ? "#a1a1a6" : "#6e6e73", fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: isDark ? "#161617" : "#ffffff",
                    borderColor: isDark ? "#2c2c2e" : "#e5e5ea",
                    color: isDark ? "#f5f5f7" : "#1d1d1f",
                    borderRadius: "12px",
                    fontSize: "12px",
                  }}
                />
                <Bar
                  dataKey="count"
                  fill={isDark ? "#f5f5f7" : "#1d1d1f"}
                  radius={[8, 8, 0, 0]}
                  barSize={44}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-6">
          <h2 className="mb-4 text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.analyticsBatchTrendTitle}
          </h2>
          {batchTrendData.length === 0 ? (
            <div className="flex h-64 items-center justify-center text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.analyticsNoBatchTrend}
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={batchTrendData}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke={isDark ? "#27272a" : "#e5e5ea"}
                    vertical={false}
                  />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: isDark ? "#a1a1a6" : "#6e6e73", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tick={{ fill: isDark ? "#a1a1a6" : "#6e6e73", fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? "#161617" : "#ffffff",
                      borderColor: isDark ? "#2c2c2e" : "#e5e5ea",
                      color: isDark ? "#f5f5f7" : "#1d1d1f",
                      borderRadius: "12px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar
                    dataKey="avgScore"
                    name={t.analyticsBatchAvgLabel}
                    fill={isDark ? "#2997ff" : "#0071e3"}
                    radius={[8, 8, 0, 0]}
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
        <div className="space-y-4 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-5">
          <h2 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.analyticsFunnelTitle}
          </h2>
          <div className="space-y-3.5 pt-1">
            {PIPELINE_STAGES.map((stg) => {
              const count = Number(pipelineCounts[stg] || 0);
              const pct = Math.round((count / maxStageCount) * 100);
              return (
                <div key={stg} className="space-y-1.5">
                  <div className="flex justify-between text-[14px] leading-[1.4]">
                    <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {formatPipelineStage(stg)}
                    </span>
                    <span className="tabular-nums text-[#6E6E73] dark:text-[#A1A1A6]">
                      {count}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#F5F5F7] dark:bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-[#0071E3] dark:bg-[#2997FF]"
                      style={{ width: `${count > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-5 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.analyticsRoutingTitle}
            </h2>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F5F5F7] px-3 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#F5F5F7]">
              <Activity
                className={`h-3.5 w-3.5 ${workerAlive ? "text-emerald-500" : "text-[#6E6E73]"}`}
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
                    <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {formatTier(tierKey)}
                    </span>
                    <span className="tabular-nums text-[#6E6E73] dark:text-[#A1A1A6]">
                      {cnt} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#F5F5F7] dark:bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-[#1D1D1F] dark:bg-[#F5F5F7]"
                      style={{ width: `${cnt > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4">
            <div className="rounded-xl bg-[#F5F5F7]/80 p-3 dark:bg-black/40">
              <div className="text-[12px] leading-[1.4] text-[#6E6E73]">
                {t.analyticsStreamDepth}
              </div>
              <div className="tabular-nums mt-1 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {metrics?.queue.stream_length ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[#F5F5F7]/80 p-3 dark:bg-black/40">
              <div className="text-[12px] leading-[1.4] text-[#6E6E73]">
                {t.analyticsDlqCount}
              </div>
              <div className="tabular-nums mt-1 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {metrics?.queue.dlq_length ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[#F5F5F7]/80 p-3 dark:bg-black/40">
              <div className="text-[12px] leading-[1.4] text-[#6E6E73]">
                {t.analyticsTotalTokens}
              </div>
              <div className="tabular-nums mt-1 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {metrics ? metrics.counts.total_tokens.toLocaleString() : "0"}
              </div>
            </div>
            <div className="rounded-xl bg-[#F5F5F7]/80 p-3 dark:bg-black/40">
              <div className="text-[12px] leading-[1.4] text-[#6E6E73]">
                {t.analyticsTotalCost}
              </div>
              <div className="tabular-nums mt-1 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                ${metrics ? metrics.counts.estimated_cost.toFixed(4) : "0.0000"}
              </div>
            </div>
          </div>

          <div className="rounded-xl bg-[#F5F5F7]/80 p-3.5 font-mono text-[12px] leading-[1.5] text-[#6E6E73] dark:bg-black/40 dark:text-[#A1A1A6]">
            {metrics?.quota && (
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[#1D1D1F] dark:text-[#F5F5F7]">
                <span>
                  {metrics.quota.byok_unlocked
                    ? t.byokPlanStatusUnlocked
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
                    onClick={() => openAccountSettingsModal("byok")}
                    className="inline-flex items-center gap-1 font-sans text-[12px] font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{t.connectByokBtn}</span>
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
    </div>
  );
}
