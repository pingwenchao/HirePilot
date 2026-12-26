"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, KeyRound, Loader2, Trophy } from "lucide-react";
import {
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import { useToast } from "@/components/ToastProvider";
import {
  BatchCompareResponse,
  TaskSummary,
  compareBatchCandidates,
  isQuotaExceededError,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspace";

const COLORS = ["#1D1D1F", "#0071E3", "#0F7B43"];
const DARK_COLORS = ["#F5F5F7", "#2997FF", "#30D158"];

function truncateLabel(name: string, max = 18): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

interface Props {
  batchId: string;
  jobFamily?: string | null;
  candidates: TaskSummary[];
  weights?: Record<string, number> | null;
  canWrite?: boolean;
  onClose: () => void;
}

function resolveWeight(
  weights: Record<string, number> | null | undefined,
  key: string,
  fallback: number
): number {
  const val = Number(weights?.[key]);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

export function RadarComparePanel({ batchId, jobFamily, candidates, weights, canWrite: canWriteProp, onClose }: Props) {
  const { locale, t, formatDimensionForFamily, formatPipelineStage, formatTier } = useI18n();
  const formatDimension = (k?: string | null) => formatDimensionForFamily(k, jobFamily);
  const { user, refreshUser } = useAuth();
  const { canWrite: workspaceCanWrite } = useWorkspace();
  const canWrite = canWriteProp ?? workspaceCanWrite;
  const { theme } = useTheme();
  const { toast } = useToast();
  const isDark = theme === "dark";
  const palette = isDark ? DARK_COLORS : COLORS;

  const [verdict, setVerdict] = useState<BatchCompareResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const idsKey = candidates.map((c) => c.id).join(",");
  useEffect(() => {
    setVerdict(null);
    setQuotaError(null);
  }, [idsKey]);

  const handleGenerateVerdict = async () => {
    setGenerating(true);
    setQuotaError(null);
    try {
      const res = await compareBatchCandidates(
        batchId,
        candidates.map((c) => c.id),
        locale
      );
      setVerdict(res);
      refreshUser().catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Comparison failed.";
      toast.error(msg);
      if (isQuotaExceededError(err)) {
        setQuotaError(msg);
      }
    } finally {
      setGenerating(false);
    }
  };

  const expMax = resolveWeight(weights, "experience", 30);
  const projMax = resolveWeight(weights, "project_depth", 30);
  const impactMax = resolveWeight(weights, "impact", 25);
  const origMax = resolveWeight(weights, "originality", 15);

  const dimensions = [
    {
      key: "experience",
      shortLabel: formatDimension("experience"),
      label: `${formatDimension("experience")} (${expMax})`,
      max: expMax,
    },
    {
      key: "project_depth",
      shortLabel: formatDimension("project_depth"),
      label: `${formatDimension("project_depth")} (${projMax})`,
      max: projMax,
    },
    {
      key: "impact",
      shortLabel: formatDimension("impact"),
      label: `${formatDimension("impact")} (${impactMax})`,
      max: impactMax,
    },
    {
      key: "originality",
      shortLabel: formatDimension("originality"),
      label: `${formatDimension("originality")} (${origMax})`,
      max: origMax,
    },
  ];

  const chartData = dimensions.map((dim) => {
    const row: Record<string, string | number> = { metric: dim.shortLabel };
    candidates.forEach((cand, idx) => {
      const raw = Number(cand.sub_scores?.[dim.key] ?? 0);
      row[`c${idx}`] = Math.min(100, Math.max(0, Math.round((raw / dim.max) * 100)));
    });
    return row;
  });

  const quotaTab = user?.role === "guest" ? "profile" : "byok";
  const quotaBtnLabel = user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn;

  return (
    <div className="space-y-6 rounded-xl border border-black/[0.07] bg-white p-4 sm:p-6 dark:border-white/[0.08] dark:bg-[#111113]">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.radarTitle}
          </h3>
          <p className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
            {t.radarSubtitle(candidates.length)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerateVerdict}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[13px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>{generating ? t.aiVerdictGenerating : t.aiVerdictBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-lg border border-black/[0.08] px-3.5 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA]"
          >
            {t.closeBtn}
          </button>
        </div>
      </div>

      {/* Executive AI Comparison Verdict */}
      {quotaError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/70 px-4 py-3 text-[13px] leading-[1.45] dark:border-amber-700/40 dark:bg-amber-950/30">
          <span className="text-[var(--hp-text-primary)]">{quotaError}</span>
          <button
            type="button"
            onClick={() => openAccountSettingsModal(quotaTab)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>{quotaBtnLabel}</span>
          </button>
        </div>
      )}

      {verdict && (
        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-[#FAFAFA] p-4 sm:p-5 dark:border-white/[0.1] dark:bg-black/40">
          {verdict.degraded && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300/70 bg-amber-50/80 px-3 py-2 text-[13px] leading-[1.45] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div>
                <span className="font-semibold">{t.degradedBannerTitle}: </span>
                <span>{t.degradedBannerDesc}</span>
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
              <Trophy className="h-4 w-4 text-[var(--hp-text-primary)]" />
              <span>{t.aiVerdictTitle}</span>
            </div>
            <span className="max-w-full truncate rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[13px] leading-[1.4] font-semibold text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/60 dark:text-emerald-300">
              {t.aiVerdictWinner}: {verdict.winner_filename}
            </span>
          </div>

          <p className="text-[14px] leading-[1.55] text-[var(--hp-text-primary)]">
            {verdict.executive_summary}
          </p>

          <div className="grid gap-3 md:grid-cols-3">
            {verdict.candidate_highlights.map((item) => (
              <div
                key={item.task_id}
                className="space-y-2 rounded-xl border border-black/[0.06] bg-white p-4 dark:border-white/[0.08] dark:bg-[#111113]"
              >
                <div className="truncate text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                  {item.filename}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-primary)]">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {t.aiVerdictStrength}:{" "}
                  </span>
                  {item.strength}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  <span className="font-semibold text-amber-700 dark:text-amber-400">
                    {t.aiVerdictRisk}:{" "}
                  </span>
                  {item.risk}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  <span className="font-semibold text-[var(--hp-text-primary)]">
                    {t.aiVerdictFocus}:{" "}
                  </span>
                  {item.interview_focus}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid items-center gap-6 lg:grid-cols-12">
        {/* Side-by-Side Comparison Matrix */}
        <div className="overflow-x-auto rounded-xl border border-[var(--hp-border-subtle)] lg:col-span-6">
          <table className="w-full text-left">
            <thead className="border-b border-black/[0.06] bg-[#FAFAFA] text-[13px] leading-[1.4] font-medium text-[#71717A] dark:border-white/[0.08] dark:bg-black/30 dark:text-[#A1A1AA]">
              <tr>
                <th className="px-3.5 py-2.5">{t.colRankResume}</th>
                {candidates.map((c, idx) => (
                  <th key={c.id} className="px-3.5 py-2.5">
                    <span
                      className="mr-1.5 inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: palette[idx % palette.length] }}
                    />
                    <span className="line-clamp-1 max-w-[120px]">{c.filename}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] text-[14px] leading-[1.5] dark:divide-white/[0.06]">
              <tr>
                <td className="px-3.5 py-2.5 font-medium text-[var(--hp-text-secondary)]">
                  {t.colScore}
                </td>
                {candidates.map((c) => (
                  <td
                    key={c.id}
                    className="tabular-nums px-3.5 py-2.5 font-semibold text-[var(--hp-text-primary)]"
                  >
                    {c.final_score !== null ? c.final_score.toFixed(1) : "-"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-medium text-[var(--hp-text-secondary)]">
                  {t.colPipelineStage}
                </td>
                {candidates.map((c) => (
                  <td key={c.id} className="px-3.5 py-2.5 text-[13px] leading-[1.4]">
                    {formatPipelineStage(c.pipeline_stage)}
                  </td>
                ))}
              </tr>
              {dimensions.map((dim) => (
                <tr key={dim.key}>
                  <td className="px-3.5 py-2.5 text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                    {dim.label}
                  </td>
                  {candidates.map((c) => {
                    const raw = Number(c.sub_scores?.[dim.key] ?? 0);
                    return (
                      <td
                        key={c.id}
                        className="tabular-nums px-3.5 py-2.5 text-[14px] leading-[1.4] text-[var(--hp-text-primary)]"
                      >
                        {Number.isFinite(raw) ? raw.toFixed(1) : "-"}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td className="px-3.5 py-2.5 text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                  {t.colModelTier}
                </td>
                {candidates.map((c) => (
                  <td key={c.id} className="px-3.5 py-2.5 text-[13px] leading-[1.4]">
                    {formatTier(c.model_tier_used)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        {/* Recharts Radar */}
        <div className="h-80 w-full lg:col-span-6">
          <ResponsiveContainer width="100%" height="100%">
            <RadarChart cx="50%" cy="48%" outerRadius="58%" data={chartData}>
              <PolarGrid stroke={isDark ? "#27272a" : "#e4e4e7"} />
              <PolarAngleAxis
                dataKey="metric"
                tick={{ fill: isDark ? "#a1a1aa" : "#71717a", fontSize: 12 }}
              />
              <PolarRadiusAxis
                angle={30}
                domain={[0, 100]}
                tick={{ fill: isDark ? "#71717a" : "#a1a1aa", fontSize: 12 }}
              />
              {candidates.map((cand, idx) => (
                <Radar
                  key={cand.id}
                  name={`${truncateLabel(cand.filename)} (${cand.final_score?.toFixed(1) ?? "-"})`}
                  dataKey={`c${idx}`}
                  stroke={palette[idx % palette.length]}
                  strokeWidth={2}
                  fill={palette[idx % palette.length]}
                  fillOpacity={0.16}
                  isAnimationActive={false}
                />
              ))}
              <Tooltip
                contentStyle={{
                  backgroundColor: isDark ? "#111113" : "#ffffff",
                  borderColor: isDark ? "#27272a" : "#e4e4e7",
                  color: isDark ? "#fafafa" : "#09090b",
                  borderRadius: "10px",
                  fontSize: "12px",
                }}
              />
              <Legend wrapperStyle={{ fontSize: "12px" }} />
            </RadarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
