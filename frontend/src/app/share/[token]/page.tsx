"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Eye,
  HelpCircle,
  Lock,
  Quote,
  ShieldCheck,
  X,
} from "lucide-react";
import { TableSkeleton } from "@/components/Skeletons";
import { PublicShareResponse, PublicShareTask, getPublicShare } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

function PublicTaskReport({
  task,
  onClose,
}: {
  task: PublicShareTask;
  onClose?: () => void;
}) {
  const { t, formatDimension, formatTier, formatPipelineStage } = useI18n();
  const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
  const quotes = Array.isArray(task.evidence_quotes) ? task.evidence_quotes : [];
  const questions = Array.isArray(task.interview_questions) ? task.interview_questions : [];
  const github = (task.github_verification || {}) as Record<string, unknown>;
  const cp = (task.checkpoint_state || {}) as Record<string, unknown>;
  const trace = cp.trace as
    | {
        role_category?: string;
        cache_hit?: boolean;
        github_status?: string;
        reflection_loops?: number;
        rag_hits?: Array<{ tier_label?: string; section_type?: string; rrf_score?: number }>;
        timings_ms?: { total?: number };
      }
    | undefined;

  return (
    <div className="space-y-6 rounded-2xl border border-black/[0.08] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
        <div>
          <h2 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {task.filename}
          </h2>
          <p className="tabular-nums mt-1 text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
            {formatPipelineStage(task.pipeline_stage)} · {formatTier(task.model_tier_used)} ·{" "}
            {task.token_usage.toLocaleString()} tok · {task.latency_ms}ms
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="tabular-nums rounded-full bg-[#1D1D1F] px-3.5 py-1 text-[17px] font-semibold text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]">
            {task.final_score !== null ? task.final_score.toFixed(1) : "-"}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t.closeBtn}
              className="rounded-full border border-black/[0.08] p-1.5 text-[#6E6E73] hover:text-[#1D1D1F] dark:border-white/[0.12]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {task.sub_scores && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.entries(task.sub_scores).map(([k, v]) => (
            <div
              key={k}
              className="rounded-xl border border-black/[0.06] bg-[#F5F5F7]/70 p-3.5 dark:border-white/[0.08] dark:bg-black/40"
            >
              <div className="text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                {formatDimension(k)}
              </div>
              <div className="tabular-nums mt-1 text-[28px] font-semibold leading-[1.2] text-[#1D1D1F] dark:text-[#F5F5F7]">
                {Number(v).toFixed(1)}
              </div>
            </div>
          ))}
        </div>
      )}

      {flags.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50/80 p-4 dark:border-rose-900/50 dark:bg-rose-950/25">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-rose-800 dark:text-rose-300">
            <AlertTriangle className="h-4 w-4" />
            <span>{t.inflationWarningsTitle(flags.length)}</span>
          </div>
          {flags.map((f, idx) => (
            <p key={idx} className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-200">
              • {f?.reason || f?.matched || t.defaultFlagReason}
            </p>
          ))}
        </div>
      )}

      {quotes.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            <Quote className="h-4 w-4 text-[#0071E3] dark:text-[#2997FF]" />
            <span>{t.evidenceChainTitle}</span>
          </div>
          <div className="space-y-2">
            {quotes.map((eq, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-black/[0.06] bg-[#F5F5F7]/60 p-3.5 dark:border-white/[0.08] dark:bg-black/40"
              >
                <div className="flex items-center justify-between text-[12px] text-[#6E6E73]">
                  <span>{formatDimension(eq?.dimension)}</span>
                  {eq?.verified_in_resume ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" /> {t.verbatimVerified}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="h-3.5 w-3.5" /> {t.unverifiedDegraded}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  &ldquo;{eq?.quote || ""}&rdquo;
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {questions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            <HelpCircle className="h-4 w-4 text-[#6E6E73]" />
            <span>{t.interviewQuestionsTitle}</span>
          </div>
          <ol className="list-decimal space-y-1.5 pl-5 text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {questions.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ol>
        </div>
      )}

      {(Boolean(github.status) || Boolean(trace)) && (
        <div className="grid gap-3 border-t border-black/[0.06] pt-4 text-[12px] leading-[1.45] sm:grid-cols-2 dark:border-white/[0.08]">
          <div className="rounded-xl bg-[#F5F5F7]/70 p-3 dark:bg-black/40">
            <div className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.githubMcpTitle}
            </div>
            <div className="mt-1 text-[#6E6E73] dark:text-[#A1A1A6]">
              {github.verified
                ? t.githubMockMode
                : String(github.status || t.githubNotProvided)}
            </div>
          </div>
          {trace && (
            <div className="rounded-xl bg-[#F5F5F7]/70 p-3 dark:bg-black/40">
              <div className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t.drawerTabTrace}
              </div>
              <div className="mt-1 tabular-nums text-[#6E6E73] dark:text-[#A1A1A6]">
                {trace.role_category || "backend"} ·{" "}
                {trace.cache_hit ? t.traceCacheHit : t.traceCacheMiss} ·{" "}
                {trace.rag_hits?.length ?? 0} {t.traceHitsSuffix} · {t.traceLoopsLabel}:{" "}
                {trace.reflection_loops ?? 0} · {trace.timings_ms?.total ?? task.latency_ms}{" "}
                {t.traceMsTotalSuffix}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function PublicSharePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const { t, formatPipelineStage, formatTier } = useI18n();

  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<PublicShareTask | null>(null);

  useEffect(() => {
    setLoading(true);
    getPublicShare(token)
      .then((res) => {
        setData(res);
        setSelectedTask(res.task);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Share link unavailable.");
      })
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return <TableSkeleton rows={5} />;
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-2xl border border-rose-200 bg-white p-8 text-center dark:border-rose-900/50 dark:bg-[#161617]">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-500" />
        <h1 className="text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          {t.shareErrorTitle}
        </h1>
        <p className="text-[14px] text-[#6E6E73] dark:text-[#A1A1A6]">{error}</p>
        <Link
          href="/"
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[14px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
        >
          <span>{t.shareBackBtn}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-black/[0.08] bg-white px-5 py-3 dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="inline-flex items-center gap-2 text-[12px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
          <Lock className="h-3.5 w-3.5 text-[#0071E3] dark:text-[#2997FF]" />
          <span>{t.shareReadOnlyBanner}</span>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
        >
          <span>{t.shareBackBtn}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
          {data.batch.job_title}
        </h1>
        <p className="mt-1 text-[12px] text-[#6E6E73] dark:text-[#A1A1A6]">
          {data.batch.completed_files}/{data.batch.total_files}
        </p>
      </div>

      {data.kind === "task" && data.task ? (
        <PublicTaskReport task={data.task} />
      ) : (
        <div className="space-y-6">
          <div className="overflow-x-auto rounded-2xl border border-black/[0.07] bg-white dark:border-white/[0.1] dark:bg-[#161617]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[12px] font-medium text-[#6E6E73] dark:border-white/[0.08] dark:text-[#A1A1A6]">
                <tr>
                  <th className="px-5 py-3">{t.colRankResume}</th>
                  <th className="px-5 py-3">{t.colScore}</th>
                  <th className="px-5 py-3">{t.colPipelineStage}</th>
                  <th className="px-5 py-3">{t.colInflation}</th>
                  <th className="px-5 py-3 text-right">{t.colModelTier}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] text-[14px] dark:divide-white/[0.06]">
                {data.batch.tasks.map((item, idx) => {
                  const flags = Array.isArray(item.inflation_flags) ? item.inflation_flags : [];
                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelectedTask(item)}
                      className="cursor-pointer transition hover:bg-[#F5F5F7]/70 dark:hover:bg-white/[0.04]"
                    >
                      <td className="px-5 py-3.5 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                        <span className="tabular-nums mr-1.5 text-[#6E6E73]">#{idx + 1}</span>
                        {item.filename}
                      </td>
                      <td className="tabular-nums px-5 py-3.5 font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {item.final_score !== null ? item.final_score.toFixed(1) : "-"}
                      </td>
                      <td className="px-5 py-3.5 text-[12px]">
                        {formatPipelineStage(item.pipeline_stage)}
                      </td>
                      <td className="px-5 py-3.5 text-[12px]">
                        {flags.length > 0 ? (
                          <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            <span>{t.flagsCount(flags.length)}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            <span>{t.cleanLabel}</span>
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right text-[12px] text-[#6E6E73]">
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5" />
                          <span>{formatTier(item.model_tier_used)}</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedTask && (
            <PublicTaskReport task={selectedTask} onClose={() => setSelectedTask(null)} />
          )}
        </div>
      )}
    </div>
  );
}
