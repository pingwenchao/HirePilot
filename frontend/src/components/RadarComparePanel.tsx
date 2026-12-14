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

const COLORS = ["#0f766e", "#2563eb", "#d97706"];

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
  const { t, formatDimension } = useI18n();
  const { theme } = useTheme();
  const isDark = theme === "dark";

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

  // Normalize each dimension to 0–100% and use dot-free keys (c0, c1, c2) for Recharts
  const chartData = dimensions.map((dim) => {
    const row: Record<string, string | number> = { metric: dim.label };
    candidates.forEach((cand, idx) => {
      const raw = Number(cand.sub_scores?.[dim.key] ?? 0);
      row[`c${idx}`] = Math.min(100, Math.max(0, Math.round((raw / dim.max) * 100)));
    });
    return row;
  });

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {t.radarTitle}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {t.radarSubtitle(candidates.length)}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {t.closeBtn}
        </button>
      </div>
      <div className="h-80 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart cx="50%" cy="50%" outerRadius="72%" data={chartData}>
            <PolarGrid stroke={isDark ? "#27272a" : "#e4e4e7"} />
            <PolarAngleAxis
              dataKey="metric"
              tick={{ fill: isDark ? "#d4d4d8" : "#3f3f46", fontSize: 12 }}
            />
            <PolarRadiusAxis
              angle={30}
              domain={[0, 100]}
              tick={{ fill: isDark ? "#71717a" : "#a1a1aa", fontSize: 10 }}
            />
            {candidates.map((cand, idx) => (
              <Radar
                key={cand.id}
                name={`${cand.filename} (${cand.final_score?.toFixed(1) ?? "-"})`}
                dataKey={`c${idx}`}
                stroke={COLORS[idx % COLORS.length]}
                strokeWidth={2}
                fill={COLORS[idx % COLORS.length]}
                fillOpacity={0.22}
                isAnimationActive={false}
              />
            ))}
            <Tooltip
              contentStyle={{
                backgroundColor: isDark ? "#18181b" : "#ffffff",
                borderColor: isDark ? "#27272a" : "#e4e4e7",
                color: isDark ? "#f4f4f5" : "#18181b",
                borderRadius: "8px",
                fontSize: "12px",
              }}
            />
            <Legend wrapperStyle={{ fontSize: "12px" }} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
