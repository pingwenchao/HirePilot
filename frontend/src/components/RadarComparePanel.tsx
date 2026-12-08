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
  onClose: () => void;
}

export function RadarComparePanel({ candidates, onClose }: Props) {
  const dimensions = [
    { key: "experience", label: "Experience (30)", max: 30 },
    { key: "project_depth", label: "Project Depth (30)", max: 30 },
    { key: "impact", label: "Impact (25)", max: 25 },
    { key: "originality", label: "Originality (15)", max: 15 },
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
