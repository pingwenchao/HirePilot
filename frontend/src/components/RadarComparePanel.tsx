"use client";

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
import { TaskSummary } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";

const COLORS = ["#1d1d1f", "#0071e3", "#10b981"];
const DARK_COLORS = ["#f5f5f7", "#2997ff", "#34d399"];

interface Props {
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

export function RadarComparePanel({ candidates, weights, onClose }: Props) {
  const { t, formatDimension, formatPipelineStage, formatTier } = useI18n();
  const { theme } = useTheme();
  const isDark = theme === "dark";
  const palette = isDark ? DARK_COLORS : COLORS;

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
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.radarTitle}
          </h3>
          <p className="text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.radarSubtitle(candidates.length)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full border border-black/[0.08] px-3.5 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:text-[#F5F5F7]"
        >
          {t.closeBtn}
        </button>
      </div>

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
