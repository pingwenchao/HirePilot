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

const COLORS = ["#6366f1", "#10b981", "#f59e0b"];

interface Props {
  candidates: TaskSummary[];
  weights?: Record<string, number> | null;
  onClose: () => void;
}

function resolveWeight(weights: Record<string, number> | null | undefined, key: string, fallback: number): number {
  const val = Number(weights?.[key]);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

export function RadarComparePanel({ candidates, weights, onClose }: Props) {
  const expMax = resolveWeight(weights, "experience", 30);
  const projMax = resolveWeight(weights, "project_depth", 30);
  const impactMax = resolveWeight(weights, "impact", 25);
  const origMax = resolveWeight(weights, "originality", 15);

  const dimensions = [
    { key: "experience", label: `Experience (${expMax})`, max: expMax },
    { key: "project_depth", label: `Project Depth (${projMax})`, max: projMax },
    { key: "impact", label: `Impact (${impactMax})`, max: impactMax },
    { key: "originality", label: `Originality (${origMax})`, max: origMax },
  ];

  // Normalize each dimension to 0–100% for fair visual comparison across different weights.
  // Use dot-free keys (c0, c1, c2) because Recharts treats '.' in dataKey as nested property paths.
  const chartData = dimensions.map((dim) => {
    const row: Record<string, string | number> = { metric: dim.label };
    candidates.forEach((cand, idx) => {
      const raw = Number(cand.sub_scores?.[dim.key] ?? 0);
      row[`c${idx}`] = Math.min(100, Math.max(0, Math.round((raw / dim.max) * 100)));
    });
    return row;
  });

  return (
    <div className="rounded-xl border border-indigo-500/40 bg-slate-900 p-5">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-white">
            Side-by-Side Multi-Dimensional Radar Comparison (% of Dimension Max)
          </h3>
          <p className="text-xs text-slate-400">
            Comparing {candidates.length} selected candidates across Experience, Project Depth,
            Quantified Impact, and Originality
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
        >
          Close
        </button>
      </div>
      <div className="h-80 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart cx="50%" cy="50%" outerRadius="72%" data={chartData}>
            <PolarGrid stroke="#334155" />
            <PolarAngleAxis dataKey="metric" tick={{ fill: "#cbd5e1", fontSize: 12 }} />
            <PolarRadiusAxis angle={30} domain={[0, 100]} tick={{ fill: "#64748b", fontSize: 10 }} />
            {candidates.map((cand, idx) => (
              <Radar
                key={cand.id}
                name={`${cand.filename} (${cand.final_score?.toFixed(1) ?? "-"})`}
                dataKey={`c${idx}`}
                stroke={COLORS[idx % COLORS.length]}
                strokeWidth={2}
                fill={COLORS[idx % COLORS.length]}
                fillOpacity={0.28}
                isAnimationActive={false}
              />
            ))}
            <Tooltip
              contentStyle={{
                backgroundColor: "#0f172a",
                borderColor: "#334155",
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
