"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Loader2,
  Quote,
  Send,
} from "lucide-react";
import {
  PublicScorecardResponse,
  ScorecardAnswerItem,
  ScorecardVerdict,
  getPublicInterviewScorecard,
  submitPublicInterviewScorecard,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

const VERDICTS: Array<{
  value: ScorecardVerdict;
  en: string;
  zh: string;
  activeClass: string;
}> = [
  {
    value: "STRONG_HIRE",
    en: "Strong Hire",
    zh: "强烈推荐",
    activeClass: "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]",
  },
  {
    value: "HIRE",
    en: "Hire",
    zh: "建议录用",
    activeClass: "border-[var(--hp-success-fg)] bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]",
  },
  {
    value: "LEAN_NO",
    en: "Lean No",
    zh: "倾向不录",
    activeClass: "border-[var(--hp-warn-fg)] bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]",
  },
  {
    value: "NO_HIRE",
    en: "No Hire",
    zh: "不予录用",
    activeClass: "border-[var(--hp-danger-fg)] bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]",
  },
];

export default function PublicInterviewScorecardPage() {
  const params = useParams<{ token: string }>();
  const token = params.token;
  const { locale } = useI18n();
  const isZh = locale === "zh";

  const [data, setData] = useState<PublicScorecardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [interviewerName, setInterviewerName] = useState("");
  const [verdict, setVerdict] = useState<ScorecardVerdict | null>(null);
  const [summaryNotes, setSummaryNotes] = useState("");
  const [answers, setAnswers] = useState<Record<string, ScorecardAnswerItem>>({});
  const [showQuotes, setShowQuotes] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getPublicInterviewScorecard(token)
      .then((res) => {
        if (!active) return;
        setData(res);
        setInterviewerName(res.interviewer_name || "");
        setVerdict(res.overall_verdict);
        setSummaryNotes(res.summary_notes || "");
        const seeded: Record<string, ScorecardAnswerItem> = {};
        for (const q of res.questions) {
          const existing = res.responses?.find((r) => r.question_id === q.id);
          seeded[q.id] = existing || {
            question_id: q.id,
            rating: 3,
            signal_hit: "neutral",
            notes: "",
          };
        }
        setAnswers(seeded);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : isZh
              ? "评分卡链接无效或已过期"
              : "Scorecard link unavailable or expired"
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, isZh]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || !verdict || !interviewerName.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await submitPublicInterviewScorecard(token, {
        interviewer_name: interviewerName.trim(),
        overall_verdict: verdict,
        responses: data.questions.map((q) => answers[q.id]).filter(Boolean),
        summary_notes: summaryNotes.trim() || undefined,
      });
      setData(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isZh
            ? "提交评分卡失败"
            : "Failed to submit interview scorecard"
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--hp-text-tertiary)]" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <div className="space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-8 text-center shadow-card-sm">
          <AlertTriangle className="mx-auto h-8 w-8 text-[var(--hp-danger-fg)]" />
          <h1 className="text-[16px] font-semibold text-[var(--hp-text-primary)]">
            {isZh ? "无法打开面试评分卡" : "Scorecard Unavailable"}
          </h1>
          <p className="text-[13px] text-[var(--hp-text-secondary)]">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) return null;

  const isSubmitted = data.status === "SUBMITTED";
  const flags = Array.isArray(data.inflation_flags) ? data.inflation_flags : [];
  const quotes = Array.isArray(data.evidence_quotes) ? data.evidence_quotes : [];

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-12">
      {/* Header Summary Card */}
      <div className="space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-0.5 font-mono text-[13px] font-semibold uppercase tracking-[0.04em] text-[var(--hp-accent)]">
              <ClipboardCheck className="h-3 w-3" />
              <span>{data.round_name}</span>
            </div>
            <h1 className="text-[20px] font-semibold tracking-[-0.025em] text-[var(--hp-text-primary)]">
              {data.candidate_label}
            </h1>
            <p className="text-[13px] text-[var(--hp-text-secondary)]">{data.job_title}</p>
          </div>
          {data.ai_score !== null && (
            <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 py-2 text-right">
              <div className="font-mono text-[13px] uppercase tracking-[0.04em] text-[var(--hp-text-tertiary)]">
                AI Score
              </div>
              <div className="font-mono text-[20px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                {data.ai_score.toFixed(1)}
              </div>
            </div>
          )}
        </div>

        {data.skills.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {data.skills.map((skill) => (
              <span
                key={skill}
                className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[13px] text-[var(--hp-text-secondary)]"
              >
                {skill}
              </span>
            ))}
          </div>
        )}

        {flags.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-[var(--hp-warn-fg)]/25 bg-[var(--hp-warn-bg)] p-3">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--hp-warn-fg)]">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>{isZh ? "AI 初筛提示重点核验" : "Screening Flags to Verify"}</span>
            </div>
            <ul className="space-y-1 text-[13px] text-[var(--hp-text-primary)]">
              {flags.map((f, idx) => (
                <li key={idx}>• {f.reason || f.matched}</li>
              ))}
            </ul>
          </div>
        )}

        {quotes.length > 0 && (
          <div>
            <button
              type="button"
              onClick={() => setShowQuotes((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--hp-accent)] hover:underline"
            >
              <Quote className="h-3.5 w-3.5" />
              <span>
                {isZh
                  ? `查看原文证据引用（${quotes.length}）`
                  : `View verified evidence quotes (${quotes.length})`}
              </span>
              {showQuotes ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            {showQuotes && (
              <div className="mt-2.5 space-y-2">
                {quotes.map((q, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border-l-2 border-l-[var(--hp-accent)] bg-[var(--hp-bg-canvas)] px-3 py-2 text-[13px] text-[var(--hp-text-primary)]"
                  >
                    “{q.quote}”
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {isSubmitted ? (
        <div className="space-y-3 rounded-2xl border border-[var(--hp-success-fg)]/25 bg-[var(--hp-success-bg)] p-6 text-center shadow-card-sm">
          <CheckCircle2 className="mx-auto h-9 w-9 text-[var(--hp-success-fg)]" />
          <h2 className="text-[16px] font-semibold text-[var(--hp-text-primary)]">
            {isZh ? "面试评分卡已提交" : "Interview Scorecard Submitted"}
          </h2>
          <p className="text-[13px] text-[var(--hp-text-secondary)]">
            {isZh
              ? `面试官：${data.interviewer_name || "-"} · 结论：${data.overall_verdict} · 综合分：${data.overall_score?.toFixed(1) ?? "-"}`
              : `Interviewer: ${data.interviewer_name || "-"} · Verdict: ${data.overall_verdict} · Score: ${data.overall_score?.toFixed(1) ?? "-"}`}
          </p>
          {data.summary_notes && (
            <p className="mx-auto max-w-xl rounded-xl bg-[var(--hp-bg-surface)] p-3.5 text-left text-[13px] text-[var(--hp-text-primary)]">
              {data.summary_notes}
            </p>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <div className="rounded-xl border border-[var(--hp-danger-fg)]/25 bg-[var(--hp-danger-bg)] px-4 py-3 text-[13px] text-[var(--hp-danger-fg)]">
              {error}
            </div>
          )}

          {/* Question Cards */}
          <div className="space-y-4">
            {data.questions.map((q, idx) => {
              const ans = answers[q.id] || {
                question_id: q.id,
                rating: 3,
                signal_hit: "neutral",
                notes: "",
              };
              const updateAns = (patch: Partial<ScorecardAnswerItem>) =>
                setAnswers((prev) => ({
                  ...prev,
                  [q.id]: { ...ans, ...patch },
                }));
              return (
                <div
                  key={q.id}
                  className="space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5"
                >
                  <div className="text-[14px] font-semibold leading-[1.5] text-[var(--hp-text-primary)]">
                    <span className="mr-1.5 font-mono text-[var(--hp-accent)]">Q{idx + 1}.</span>
                    {q.question}
                  </div>
                  {(q.strong_signal || q.red_flag) && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {q.strong_signal && (
                        <div className="rounded-lg bg-[var(--hp-success-bg)] px-3 py-2 text-[13px] leading-[1.45] text-[var(--hp-success-fg)]">
                          <strong>{isZh ? "高分信号：" : "Strong Signal: "}</strong>
                          {q.strong_signal}
                        </div>
                      )}
                      {q.red_flag && (
                        <div className="rounded-lg bg-[var(--hp-danger-bg)] px-3 py-2 text-[13px] leading-[1.45] text-[var(--hp-danger-fg)]">
                          <strong>{isZh ? "风险红旗：" : "Red Flag: "}</strong>
                          {q.red_flag}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-1.5">
                      <span className="mr-1 text-[13px] text-[var(--hp-text-secondary)]">
                        {isZh ? "评分" : "Rating"}
                      </span>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => updateAns({ rating: n })}
                          className={`h-8 w-8 rounded-lg border font-mono text-[13px] font-semibold transition ${
                            ans.rating === n
                              ? "border-[var(--hp-accent)] bg-[var(--hp-accent)] text-white"
                              : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>

                    <div className="inline-flex rounded-lg bg-[var(--hp-bg-subtle)] p-0.5 text-[13px] font-medium">
                      {(
                        [
                          { id: "strong", label: isZh ? "高分信号" : "Strong" },
                          { id: "neutral", label: isZh ? "一般" : "Neutral" },
                          { id: "red_flag", label: isZh ? "命中红旗" : "Red Flag" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateAns({ signal_hit: opt.id })}
                          className={`rounded-md px-2.5 py-1 transition ${
                            ans.signal_hit === opt.id
                              ? opt.id === "strong"
                                ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)] shadow-sm"
                                : opt.id === "red_flag"
                                  ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)] shadow-sm"
                                  : "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                              : "text-[var(--hp-text-secondary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <textarea
                    rows={2}
                    value={ans.notes || ""}
                    onChange={(e) => updateAns({ notes: e.target.value })}
                    placeholder={isZh ? "记录候选人回答要点（选填）" : "Record answer highlights or concerns (optional)"}
                    className="w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
                  />
                </div>
              );
            })}
          </div>

          {/* Verdict & Submit */}
          <div className="space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "面试官姓名 *" : "Interviewer Name *"}
              </label>
              <input
                type="text"
                required
                maxLength={100}
                value={interviewerName}
                onChange={(e) => setInterviewerName(e.target.value)}
                placeholder={isZh ? "请输入你的姓名或花名" : "Your name"}
                className="h-10 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
              />
            </div>

            <div>
              <div className="mb-2 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "最终面试结论 *" : "Overall Verdict *"}
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {VERDICTS.map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    onClick={() => setVerdict(v.value)}
                    className={`rounded-xl border px-3 py-2.5 text-[13px] font-semibold transition ${
                      verdict === v.value
                        ? v.activeClass
                        : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                    }`}
                  >
                    {isZh ? v.zh : v.en}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                {isZh ? "综合评语" : "Summary Notes"}
              </label>
              <textarea
                rows={4}
                maxLength={4000}
                value={summaryNotes}
                onChange={(e) => setSummaryNotes(e.target.value)}
                placeholder={
                  isZh
                    ? "总结候选人的核心优势、短板及是否与 AI 预判一致..."
                    : "Summarize strengths, risks, and alignment with the AI screening..."
                }
                className="w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || !verdict || !interviewerName.trim()}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--hp-action-bg)] px-5 text-[14px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              <span>{isZh ? "提交面试评分卡" : "Submit Interview Scorecard"}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
