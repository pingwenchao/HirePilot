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
  Printer,
  Quote,
  ShieldCheck,
  X,
} from "lucide-react";
import { OnePagerSheet } from "@/components/CandidateOnePagerModal";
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
  const isDegraded = cp["degraded"] === true;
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
    <div className="space-y-6 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-black/[0.06] pb-4 dark:border-white/[0.08]">
        <div className="min-w-0">
          <h2 className="truncate text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {task.filename}
          </h2>
          <p className="tabular-nums mt-1 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
            {formatPipelineStage(task.pipeline_stage)} · {formatTier(task.model_tier_used)} ·{" "}
            {task.token_usage.toLocaleString()} tok · {task.latency_ms}ms
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="tabular-nums rounded-lg bg-[#09090B] px-3.5 py-1 text-[18px] font-semibold text-white dark:bg-[#FAFAFA] dark:text-[#09090B]">
            {task.final_score !== null ? task.final_score.toFixed(1) : "-"}
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t.closeBtn}
              className="shrink-0 rounded-lg border border-black/[0.08] p-1.5 text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B] dark:border-white/[0.12] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06] dark:hover:text-[#FAFAFA]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {isDegraded && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300/70 bg-amber-50/80 p-3.5 text-[13px] leading-[1.45] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <div className="font-semibold">{t.degradedBannerTitle}</div>
            <div className="mt-0.5 opacity-90">{t.degradedBannerDesc}</div>
          </div>
        </div>
      )}

      {task.sub_scores && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.entries(task.sub_scores).map(([k, v]) => (
            <div
              key={k}
              className="rounded-xl border border-black/[0.06] bg-[#F4F4F5]/70 p-3.5 dark:border-white/[0.08] dark:bg-[#18181B]"
            >
              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {formatDimension(k)}
              </div>
              <div className="tabular-nums mt-1 text-[28px] font-semibold leading-[1.2] text-[var(--hp-text-primary)]">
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
          <div className="flex items-center gap-2 text-[18px] font-semibold text-[var(--hp-text-primary)]">
            <Quote className="h-4 w-4 text-[var(--hp-text-primary)]" />
            <span>{t.evidenceChainTitle}</span>
          </div>
          <div className="space-y-2">
            {quotes.map((eq, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-black/[0.06] bg-[#F4F4F5]/60 p-3.5 dark:border-white/[0.08] dark:bg-[#18181B]"
              >
                <div className="flex items-center justify-between text-[13px] text-[var(--hp-text-secondary)]">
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
                <p className="mt-1.5 text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
                  &ldquo;{eq?.quote || ""}&rdquo;
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {questions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[18px] font-semibold text-[var(--hp-text-primary)]">
            <HelpCircle className="h-4 w-4 text-[var(--hp-text-secondary)]" />
            <span>{t.interviewQuestionsTitle}</span>
          </div>
          <ol className="list-decimal space-y-1.5 pl-5 text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
            {questions.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ol>
        </div>
      )}

      {(Boolean(github.status) || Boolean(trace)) && (
        <div className="grid gap-3 border-t border-black/[0.06] pt-4 text-[13px] leading-[1.45] sm:grid-cols-2 dark:border-white/[0.08]">
          <div className="rounded-xl bg-[#F4F4F5]/70 p-3 dark:bg-[#18181B]">
            <div className="font-semibold text-[var(--hp-text-primary)]">
              {t.githubMcpTitle}
            </div>
            <div className="mt-1 text-[var(--hp-text-secondary)]">
              {github.status === "live_verified"
                ? t.githubVerifiedLive
                : github.status === "mock_verified"
                  ? t.githubMockMode
                  : github.status === "unverified" ||
                      (Array.isArray(github.urls_detected) && github.urls_detected.length > 0)
                    ? t.githubUnverified
                    : t.githubNotProvided}
            </div>
          </div>
          {trace && (
            <div className="rounded-xl bg-[#F4F4F5]/70 p-3 dark:bg-[#18181B]">
              <div className="font-semibold text-[var(--hp-text-primary)]">
                {t.drawerTabTrace}
              </div>
              <div className="mt-1 tabular-nums text-[var(--hp-text-secondary)]">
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
  const { locale, t, formatPipelineStage, formatTier } = useI18n();
  const isZh = locale === "zh";

  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<PublicShareTask | null>(null);
  const [taskViewMode, setTaskViewMode] = useState<"one_pager" | "full">("one_pager");

  useEffect(() => {
    setLoading(true);
    getPublicShare(token, locale)
      .then((res) => {
        setData(res);
        setSelectedTask(res.task);
        setTaskViewMode(res.one_pager ? "one_pager" : "full");
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Share link unavailable.");
      })
      .finally(() => setLoading(false));
  }, [token, locale]);

  if (loading) {
    return <TableSkeleton rows={5} />;
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-lg space-y-4 rounded-xl border border-rose-200 bg-white p-6 sm:p-8 text-center dark:border-rose-900/50 dark:bg-[#111113]">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-500" />
        <h1 className="text-[18px] font-semibold text-[var(--hp-text-primary)]">
          {t.shareErrorTitle}
        </h1>
        <p className="text-[14px] text-[var(--hp-text-secondary)]">{error}</p>
        <Link
          href="/"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
        >
          <span>{t.shareBackBtn}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.08] bg-white px-4 py-3 sm:px-5 dark:border-white/[0.1] dark:bg-[#111113]">
        <div className="inline-flex items-center gap-2 text-[13px] font-medium text-[var(--hp-text-primary)]">
          <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-primary)]" />
          <span>{t.shareReadOnlyBanner}</span>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-1 text-[13px] font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
        >
          <span>{t.shareBackBtn}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
          {data.batch.job_title}
        </h1>
        <p className="mt-1 tabular-nums text-[13px] text-[var(--hp-text-secondary)]">
          {data.batch.completed_files}/{data.batch.total_files}
        </p>
      </div>

      {data.kind === "task" && data.task ? (
        <div className="space-y-4">
          {data.one_pager && (
            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-0.5">
                <button
                  type="button"
                  onClick={() => setTaskViewMode("one_pager")}
                  className={`rounded-md px-3 py-1 text-[13px] font-medium transition ${
                    taskViewMode === "one_pager"
                      ? "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {isZh ? "推荐一页纸" : "One-Pager"}
                </button>
                <button
                  type="button"
                  onClick={() => setTaskViewMode("full")}
                  className={`rounded-md px-3 py-1 text-[13px] font-medium transition ${
                    taskViewMode === "full"
                      ? "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {isZh ? "详细评估报告" : "Full Breakdown"}
                </button>
              </div>

              {taskViewMode === "one_pager" && (
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>{isZh ? "打印 / 导出 PDF" : "Print / Save PDF"}</span>
                </button>
              )}
            </div>
          )}

          {taskViewMode === "one_pager" && data.one_pager ? (
            <OnePagerSheet report={data.one_pager} />
          ) : (
            <PublicTaskReport task={data.task} />
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Mobile Cards */}
          <div className="space-y-2.5 sm:hidden">
            {data.batch.tasks.map((item, idx) => {
              const flags = Array.isArray(item.inflation_flags) ? item.inflation_flags : [];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedTask(item)}
                  className="w-full space-y-2 rounded-xl border border-black/[0.08] bg-white p-4 text-left transition hover:border-black/20 dark:border-white/[0.1] dark:bg-[#111113]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 text-[14px] font-medium text-[var(--hp-text-primary)]">
                      <span className="tabular-nums mr-1.5 text-[var(--hp-text-secondary)]">
                        #{idx + 1}
                      </span>
                      <span className="truncate">{item.filename}</span>
                    </div>
                    <span className="tabular-nums shrink-0 rounded-md bg-[#F4F4F5] px-2 py-0.5 text-[14px] font-semibold text-[#09090B] dark:bg-[#18181B] dark:text-[#FAFAFA]">
                      {item.final_score !== null ? item.final_score.toFixed(1) : "-"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-[var(--hp-text-secondary)]">
                    <span>
                      {formatPipelineStage(item.pipeline_stage)} · {formatTier(item.model_tier_used)}
                    </span>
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
                  </div>
                </button>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-x-auto rounded-xl border border-black/[0.08] bg-white sm:block dark:border-white/[0.1] dark:bg-[#111113]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[13px] font-medium text-[#71717A] dark:border-white/[0.08] dark:text-[#A1A1AA]">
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
                      tabIndex={0}
                      aria-label={item.filename}
                      onClick={() => setSelectedTask(item)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedTask(item);
                        }
                      }}
                      className="cursor-pointer transition hover:bg-[#F4F4F5]/70 focus:bg-[#F4F4F5]/70 focus:outline-none dark:hover:bg-white/[0.04] dark:focus:bg-white/[0.04]"
                    >
                      <td className="px-5 py-3.5 font-medium text-[var(--hp-text-primary)]">
                        <span className="tabular-nums mr-1.5 text-[var(--hp-text-secondary)]">
                          #{idx + 1}
                        </span>
                        {item.filename}
                      </td>
                      <td className="tabular-nums px-5 py-3.5 font-semibold text-[var(--hp-text-primary)]">
                        {item.final_score !== null ? item.final_score.toFixed(1) : "-"}
                      </td>
                      <td className="px-5 py-3.5 text-[13px] text-[var(--hp-text-secondary)]">
                        {formatPipelineStage(item.pipeline_stage)}
                      </td>
                      <td className="px-5 py-3.5 text-[13px]">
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
                      <td className="px-5 py-3.5 text-right text-[13px] text-[var(--hp-text-secondary)]">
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
