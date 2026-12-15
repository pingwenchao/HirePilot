"use client";

import { useEffect, useState } from "react";
import { KeyRound, Loader2, Sparkles, Trophy } from "lucide-react";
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

const COLORS = ["#1d1d1f", "#0071e3", "#10b981"];
const DARK_COLORS = ["#f5f5f7", "#2997ff", "#34d399"];

interface Props {
  batchId: string;
  candidates: TaskSummary[];
  weights?: Record<string, number> | null;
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

export function RadarComparePanel({ batchId, candidates, weights, onClose }: Props) {
  const { locale, t, formatDimension, formatPipelineStage, formatTier } = useI18n();
  const { refreshUser } = useAuth();
  const { canWrite } = useWorkspace();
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
    { key: "experience", label: `${formatDimension("experience")} (${expMax})`, max: expMax },
    { key: "project_depth", label: `${formatDimension("project_depth")} (${projMax})`, max: projMax },
    { key: "impact", label: `${formatDimension("impact")} (${impactMax})`, max: impactMax },
    { key: "originality", label: `${formatDimension("originality")} (${origMax})`, max: origMax },
  ];

  const chartData = dimensions.map((dim) => {
    const row: Record<string, string | number> = { metric: dim.label };
    candidates.forEach((cand, idx) => {
      const raw = Number(cand.sub_scores?.[dim.key] ?? 0);
      row[`c${idx}`] = Math.min(100, Math.max(0, Math.round((raw / dim.max) * 100)));
    });
    return row;
  });

  return (
    <div className="space-y-6 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617]">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.radarTitle}
          </h3>
          <p className="text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.radarSubtitle(candidates.length)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {canWrite && (
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerateVerdict}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-3.5 text-[12px] leading-[1.4] font-medium text-white transition hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{generating ? t.aiVerdictGenerating : t.aiVerdictBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-black/[0.08] px-3.5 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:text-[#F5F5F7]"
          >
            {t.closeBtn}
          </button>
        </div>
      </div>

      {/* Executive AI Comparison Verdict */}
      {quotaError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-300/60 bg-amber-50/70 px-4 py-3 text-[12px] leading-[1.45] dark:border-amber-700/40 dark:bg-amber-950/30">
          <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{quotaError}</span>
          <button
            type="button"
            onClick={() => openAccountSettingsModal("byok")}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-3.5 text-[12px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>{t.connectByokBtn}</span>
          </button>
        </div>
      )}

      {verdict && (
        <div className="space-y-4 rounded-2xl border border-[#0071E3]/25 bg-[#F5F5F7]/70 p-5 dark:border-[#2997FF]/30 dark:bg-black/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              <Trophy className="h-4 w-4 text-[#0071E3] dark:text-[#2997FF]" />
              <span>{t.aiVerdictTitle}</span>
            </div>
            <span className="rounded-full bg-emerald-100 px-3 py-0.5 text-[12px] leading-[1.4] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              {t.aiVerdictWinner}: {verdict.winner_filename}
            </span>
          </div>

          <p className="text-[14px] leading-[1.55] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {verdict.executive_summary}
          </p>

          <div className="grid gap-3 md:grid-cols-3">
            {verdict.candidate_highlights.map((item) => (
              <div
                key={item.task_id}
                className="space-y-2 rounded-xl border border-black/[0.06] bg-white p-4 dark:border-white/[0.08] dark:bg-[#161617]"
              >
                <div className="truncate text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {item.filename}
                </div>
                <div className="text-[12px] leading-[1.45] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {t.aiVerdictStrength}:{" "}
                  </span>
                  {item.strength}
                </div>
                <div className="text-[12px] leading-[1.45] text-[#6E6E73] dark:text-[#A1A1A6]">
                  <span className="font-semibold text-amber-700 dark:text-amber-400">
                    {t.aiVerdictRisk}:{" "}
                  </span>
                  {item.risk}
                </div>
                <div className="text-[12px] leading-[1.45] text-[#6E6E73] dark:text-[#A1A1A6]">
                  <span className="font-semibold text-[#0071E3] dark:text-[#2997FF]">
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
        <div className="overflow-x-auto rounded-xl border border-black/[0.06] dark:border-white/[0.08] lg:col-span-6">
          <table className="w-full text-left">
            <thead className="border-b border-black/[0.06] bg-[#F5F5F7]/70 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:border-white/[0.08] dark:bg-black/30 dark:text-[#A1A1A6]">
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
                <td className="px-3.5 py-2.5 font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.colScore}
                </td>
                {candidates.map((c) => (
                  <td
                    key={c.id}
                    className="tabular-nums px-3.5 py-2.5 font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                  >
                    {c.final_score !== null ? c.final_score.toFixed(1) : "-"}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.colPipelineStage}
                </td>
                {candidates.map((c) => (
                  <td key={c.id} className="px-3.5 py-2.5 text-[12px] leading-[1.4]">
                    {formatPipelineStage(c.pipeline_stage)}
                  </td>
                ))}
              </tr>
              {dimensions.map((dim) => (
                <tr key={dim.key}>
                  <td className="px-3.5 py-2.5 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                    {dim.label}
                  </td>
                  {candidates.map((c) => {
                    const raw = Number(c.sub_scores?.[dim.key] ?? 0);
                    return (
                      <td
                        key={c.id}
                        className="tabular-nums px-3.5 py-2.5 text-[14px] leading-[1.4] text-[#1D1D1F] dark:text-[#F5F5F7]"
                      >
                        {Number.isFinite(raw) ? raw.toFixed(1) : "-"}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr>
                <td className="px-3.5 py-2.5 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.colModelTier}
                </td>
                {candidates.map((c) => (
                  <td key={c.id} className="px-3.5 py-2.5 text-[12px] leading-[1.4]">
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
            <RadarChart cx="50%" cy="50%" outerRadius="72%" data={chartData}>
              <PolarGrid stroke={isDark ? "#27272a" : "#e5e5ea"} />
              <PolarAngleAxis
                dataKey="metric"
                tick={{ fill: isDark ? "#a1a1a6" : "#6e6e73", fontSize: 12 }}
              />
              <PolarRadiusAxis
                angle={30}
                domain={[0, 100]}
                tick={{ fill: isDark ? "#6e6e73" : "#a1a1a6", fontSize: 12 }}
              />
              {candidates.map((cand, idx) => (
                <Radar
                  key={cand.id}
                  name={`${cand.filename} (${cand.final_score?.toFixed(1) ?? "-"})`}
                  dataKey={`c${idx}`}
                  stroke={palette[idx % palette.length]}
                  strokeWidth={2}
                  fill={palette[idx % palette.length]}
                  fillOpacity={0.18}
                  isAnimationActive={false}
                />
              ))}
              <Tooltip
                contentStyle={{
                  backgroundColor: isDark ? "#161617" : "#ffffff",
                  borderColor: isDark ? "#2c2c2e" : "#e5e5ea",
                  color: isDark ? "#f5f5f7" : "#1d1d1f",
                  borderRadius: "12px",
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
