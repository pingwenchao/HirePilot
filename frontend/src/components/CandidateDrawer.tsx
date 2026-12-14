"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Github,
  HelpCircle,
  History,
  Loader2,
  MessageSquarePlus,
  Quote,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  CopilotQuestion,
  TaskDetail,
  TaskFeedbackItem,
  askTaskCopilot,
  getTaskDetail,
  getTaskFeedback,
  submitTaskFeedback,
} from "@/lib/api";
import { Locale, useI18n } from "@/lib/i18n";

interface Props {
  taskId: string;
  onClose: () => void;
  onFeedbackSaved: () => void;
}

function buildMarkdownBrief(
  task: TaskDetail,
  copilotQuestions: CopilotQuestion[],
  locale: Locale
): string {
  const isZh = locale === "zh";
  const lines: string[] = [];
  lines.push(`# ${task.filename} — HirePilot Evaluation Brief`);
  lines.push(
    `- **${isZh ? "综合评分" : "Score"}**: ${task.final_score !== null ? task.final_score.toFixed(1) : "-"}/100`
  );
  lines.push(`- **${isZh ? "模型路由" : "Model Route"}**: ${task.model_tier_used || "-"}`);
  lines.push(`- **Latency / Tokens**: ${task.latency_ms}ms / ${task.token_usage} tokens`);
  lines.push("");

  if (task.sub_scores && typeof task.sub_scores === "object") {
    lines.push(`## ${isZh ? "维度得分" : "Dimension Sub-Scores"}`);
    for (const [k, v] of Object.entries(task.sub_scores)) {
      lines.push(`- ${k}: ${v}`);
    }
    lines.push("");
  }

  const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
  if (flags.length > 0) {
    lines.push(`## ${isZh ? "反灌水与深度警告" : "Anti-Inflation Warnings"}`);
    for (const f of flags) {
      lines.push(`- **[${(f?.severity ?? "medium").toUpperCase()}]** ${f?.reason || f?.matched}`);
    }
    lines.push("");
  }

  const quotes = Array.isArray(task.evidence_quotes) ? task.evidence_quotes : [];
  if (quotes.length > 0) {
    lines.push(`## ${isZh ? "原文证据链" : "Grounded Evidence Chain"}`);
    for (const q of quotes) {
      const badge = q.verified_in_resume ? "Verified" : "Unverified";
      lines.push(`- (${q.dimension || "general"}, ${badge}): "${q.quote}"`);
    }
    lines.push("");
  }

  const questions = Array.isArray(task.interview_questions) ? task.interview_questions : [];
  if (questions.length > 0) {
    lines.push(`## ${isZh ? "推荐深挖面试题" : "Suggested Interview Questions"}`);
    questions.forEach((q, idx) => lines.push(`${idx + 1}. ${q}`));
    lines.push("");
  }

  if (copilotQuestions.length > 0) {
    lines.push(`## ${isZh ? "Copilot 专项追问" : "Copilot Follow-Up Questions"}`);
    copilotQuestions.forEach((cq, idx) => {
      lines.push(`${idx + 1}. **${cq.question}**`);
      lines.push(`   - Rationale: ${cq.rationale}`);
      lines.push(`   - Strong Signal: ${cq.strong_signal}`);
      lines.push(`   - Red Flag: ${cq.red_flag}`);
    });
    lines.push("");
  }

  return lines.join("\n");
}

function findQuoteRange(text: string, quote: string | null): { start: number; end: number } | null {
  if (!text || !quote) return null;
  const cleanQuote = quote.trim();
  if (!cleanQuote) return null;

  const idx = text.toLowerCase().indexOf(cleanQuote.toLowerCase());
  if (idx !== -1) {
    return { start: idx, end: idx + cleanQuote.length };
  }

  // Fallback: try first meaningful 28-char prefix when minor line wrapping occurs
  if (cleanQuote.length > 28) {
    const snippet = cleanQuote.slice(0, 28).toLowerCase();
    const partialIdx = text.toLowerCase().indexOf(snippet);
    if (partialIdx !== -1) {
      return {
        start: partialIdx,
        end: Math.min(text.length, partialIdx + cleanQuote.length),
      };
    }
  }
  return null;
}

export function CandidateDrawer({ taskId, onClose, onFeedbackSaved }: Props) {
  const { locale, t, formatDimension, formatTier } = useI18n();
  const { toast } = useToast();

  const [task, setTask] = useState<TaskDetail | null>(null);
  const [feedbackHistory, setFeedbackHistory] = useState<TaskFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [resumeTab, setResumeTab] = useState<"full" | "sections">("full");
  const [activeQuote, setActiveQuote] = useState<string | null>(null);
  const [showRawGithub, setShowRawGithub] = useState(false);

  const [copilotFocus, setCopilotFocus] = useState("");
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotQuestions, setCopilotQuestions] = useState<CopilotQuestion[]>([]);

  const [adjustedScore, setAdjustedScore] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const highlightRef = useRef<HTMLElement | null>(null);

  const loadTaskAndFeedback = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detail, history] = await Promise.all([
        getTaskDetail(taskId),
        getTaskFeedback(taskId).catch(() => [] as TaskFeedbackItem[]),
      ]);
      setTask(detail);
      setFeedbackHistory(history);
      setAdjustedScore(detail.final_score !== null ? String(detail.final_score) : "");
    } catch (err) {
      setError(err instanceof Error ? err.message : t.loadBatchDefaultError);
    } finally {
      setLoading(false);
    }
  }, [taskId, t.loadBatchDefaultError]);

  useEffect(() => {
    loadTaskAndFeedback();
  }, [loadTaskAndFeedback]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (activeQuote && resumeTab === "full") {
      highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeQuote, resumeTab]);

  const handleLocateQuote = (quote: string) => {
    setResumeTab("full");
    setActiveQuote(quote);
  };

  const handleCopyBrief = async () => {
    if (!task) return;
    const md = buildMarkdownBrief(task, copilotQuestions, locale);
    try {
      await navigator.clipboard.writeText(md);
      toast.success(t.briefCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  const handleDownloadBrief = () => {
    if (!task) return;
    const md = buildMarkdownBrief(task, copilotQuestions, locale);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${task.filename.replace(/\.[^.]+$/, "")}-brief.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAskCopilot = async (topicOverride?: string) => {
    if (!task) return;
    const focus = (topicOverride ?? copilotFocus).trim();
    if (focus.length < 2) return;
    if (topicOverride) setCopilotFocus(topicOverride);
    setCopilotLoading(true);
    try {
      const res = await askTaskCopilot(task.id, focus, locale);
      setCopilotQuestions(res.questions || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Copilot request failed.");
    } finally {
      setCopilotLoading(false);
    }
  };

  const handleSaveFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    const scoreNum = Number(adjustedScore);
    if (Number.isNaN(scoreNum) || scoreNum < 0 || scoreNum > 100 || reason.trim().length < 3) {
      toast.error(t.validationFeedbackError);
      return;
    }
    setSaving(true);
    try {
      await submitTaskFeedback(task.id, scoreNum, reason.trim());
      toast.success(t.feedbackSavedMsg);
      setReason("");
      onFeedbackSaved();
      const [updated, history] = await Promise.all([
        getTaskDetail(task.id),
        getTaskFeedback(task.id).catch(() => [] as TaskFeedbackItem[]),
      ]);
      setTask(updated);
      setFeedbackHistory(history);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save calibration.");
    } finally {
      setSaving(false);
    }
  };

  const inflationFlags = Array.isArray(task?.inflation_flags) ? task.inflation_flags : [];
  const evidenceQuotes = Array.isArray(task?.evidence_quotes) ? task.evidence_quotes : [];
  const interviewQuestions = Array.isArray(task?.interview_questions)
    ? task.interview_questions
    : [];
  const finalReport = (
    task as (TaskDetail & { final_report_json?: { degraded?: boolean } | null }) | null
  )?.final_report_json;
  const isDegraded =
    Boolean(task?.checkpoint_state && task.checkpoint_state["degraded"] === true) ||
    Boolean(finalReport?.degraded === true);

  const rawText = task?.raw_text || "";
  const matchRange = findQuoteRange(rawText, activeQuote);

  const githubReport = (task?.github_verification || {}) as {
    verified?: boolean;
    status?: string;
    urls_detected?: string[];
    profiles?: Array<{
      username?: string;
      public_repos?: number;
      original_repos?: number;
      total_original_stars?: number;
      primary_languages?: string[];
    }>;
  };

  const parsedSections = (task?.parsed_sections || {}) as Record<string, unknown>;
  const sectionEntries = ["education", "experience", "projects", "skills", "awards"]
    .map((key) => ({ key, val: parsedSections[key] }))
    .filter((item) => {
      if (Array.isArray(item.val)) return item.val.length > 0;
      return typeof item.val === "string" && item.val.trim().length > 0;
    });

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-zinc-950/50 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-6xl flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {task ? task.filename : error ? t.drawerLoadFailed : t.drawerLoading}
            </h2>
            {task && (
              <p className="tabular-nums text-xs text-zinc-500 dark:text-zinc-400">
                {t.drawerSummary(
                  task.final_score !== null ? task.final_score.toFixed(1) : "-",
                  formatTier(task.model_tier_used),
                  task.token_usage.toLocaleString(),
                  task.latency_ms
                )}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {task && (
              <>
                <button
                  type="button"
                  onClick={handleCopyBrief}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.copyBriefBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadBrief}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.downloadBriefBtn}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t.closeBtn}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-zinc-500" />
          </div>
        ) : error || !task ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <AlertTriangle className="h-8 w-8 text-rose-500" />
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {t.drawerLoadFailed}
            </p>
            <p className="max-w-md text-xs text-rose-600 dark:text-rose-400">{error}</p>
            <button
              type="button"
              onClick={loadTaskAndFeedback}
              className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t.retryBtn}</span>
            </button>
          </div>
        ) : (
          <div className="grid flex-1 overflow-hidden lg:grid-cols-12">
            {/* Left Pane: Interactive Resume Viewer */}
            <div className="flex flex-col overflow-hidden border-r border-zinc-200 bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-900/30 lg:col-span-5">
              <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
                <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
                  <button
                    type="button"
                    onClick={() => setResumeTab("full")}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                      resumeTab === "full"
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                        : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400"
                    }`}
                  >
                    {t.tabFullResume}
                  </button>
                  <button
                    type="button"
                    onClick={() => setResumeTab("sections")}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                      resumeTab === "sections"
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                        : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400"
                    }`}
                  >
                    {t.tabParsedSections}
                  </button>
                </div>

                {activeQuote && (
                  <button
                    type="button"
                    onClick={() => setActiveQuote(null)}
                    className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300"
                  >
                    <span>{t.clearHighlightBtn}</span>
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-4">
                {resumeTab === "full" ? (
                  <pre className="whitespace-pre-wrap rounded-lg border border-zinc-200 bg-white p-4 font-mono text-[11.5px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                    {!rawText ? (
                      t.noRawText
                    ) : matchRange ? (
                      <>
                        {rawText.slice(0, matchRange.start)}
                        <mark ref={highlightRef} className="evidence-highlight">
                          {rawText.slice(matchRange.start, matchRange.end)}
                        </mark>
                        {rawText.slice(matchRange.end)}
                      </>
                    ) : (
                      rawText
                    )}
                  </pre>
                ) : sectionEntries.length === 0 ? (
                  <div className="rounded-lg border border-zinc-200 bg-white p-6 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    {t.noParsedSections}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {sectionEntries.map(({ key, val }) => (
                      <div
                        key={key}
                        className="rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-900"
                      >
                        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          {key}
                        </div>
                        {Array.isArray(val) ? (
                          <div className="flex flex-wrap gap-1.5">
                            {val.map((s, idx) => (
                              <span
                                key={idx}
                                className="rounded border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                              >
                                {String(s)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                            {String(val)}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right Pane: Evidence Chain, GitHub MCP, Interview Copilot, Calibration */}
            <div className="space-y-5 overflow-y-auto p-5 lg:col-span-7">
              {isDegraded && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div>
                    <div className="font-semibold">{t.degradedBannerTitle}</div>
                    <p className="mt-0.5 opacity-90">{t.degradedBannerDesc}</p>
                  </div>
                </div>
              )}

              {/* Dimension Sub-scores */}
              {task.sub_scores && typeof task.sub_scores === "object" && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Object.entries(task.sub_scores).map(([k, v]) => {
                    const num = Number(v);
                    return (
                      <div
                        key={k}
                        className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900"
                      >
                        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                          {formatDimension(k)}
                        </div>
                        <div className="tabular-nums mt-1 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                          {Number.isFinite(num) ? num.toFixed(1) : "-"}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Anti-Inflation Warnings */}
              {inflationFlags.length > 0 && (
                <div className="space-y-1.5 rounded-lg border border-rose-200 bg-rose-50/80 p-4 dark:border-rose-900/50 dark:bg-rose-950/25">
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-800 dark:text-rose-300">
                    <AlertTriangle className="h-4 w-4" />
                    <span>{t.inflationWarningsTitle(inflationFlags.length)}</span>
                  </div>
                  {inflationFlags.map((flag, i) => (
                    <div key={i} className="text-xs text-rose-700 dark:text-rose-200">
                      • <strong>[{(flag?.severity ?? "medium").toUpperCase()}]</strong>{" "}
                      {flag?.reason || flag?.matched || t.defaultFlagReason}
                    </div>
                  ))}
                </div>
              )}

              {/* Clickable Verbatim Evidence Chain */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <Quote className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                    <span>{t.evidenceChainTitle}</span>
                  </div>
                  <span className="text-[11px] text-zinc-400">{t.evidenceClickHint}</span>
                </div>

                <div className="space-y-2">
                  {evidenceQuotes.map((eq, idx) => {
                    const isSelected = activeQuote === eq?.quote;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => eq?.quote && handleLocateQuote(eq.quote)}
                        className={`w-full rounded-lg border p-3 text-left text-xs transition ${
                          isSelected
                            ? "border-amber-400 bg-amber-50/70 dark:border-amber-600 dark:bg-amber-950/30"
                            : "border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-zinc-700"
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1.5">
                            <Search className="h-2.5 w-2.5" />
                            {formatDimension(eq?.dimension)}
                          </span>
                          {eq?.verified_in_resume === true ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="h-3 w-3" /> {t.verbatimVerified}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                              <AlertTriangle className="h-3 w-3" /> {t.unverifiedDegraded}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 text-zinc-800 dark:text-zinc-200">
                          &ldquo;{eq?.quote || ""}&rdquo;
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Structured GitHub MCP Verification */}
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <Github className="h-4 w-4 text-zinc-700 dark:text-zinc-300" />
                    <span>{t.githubMcpTitle}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowRawGithub((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
                  >
                    <span>{t.githubRawJson}</span>
                    {showRawGithub ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                </div>

                <div className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">
                  {githubReport.status === "no_github_url" || !githubReport.verified ? (
                    <span className="text-zinc-500 dark:text-zinc-400">{t.githubNotProvided}</span>
                  ) : githubReport.status === "mock_verified" ? (
                    <div className="space-y-1">
                      <div className="text-teal-700 dark:text-teal-400">{t.githubMockMode}</div>
                      {Array.isArray(githubReport.urls_detected) && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {githubReport.urls_detected.map((u) => (
                            <span
                              key={u}
                              className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
                            >
                              {u}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="text-emerald-700 dark:text-emerald-400">
                        {t.githubVerifiedLive}
                      </div>
                      {Array.isArray(githubReport.profiles) &&
                        githubReport.profiles.map((prof, idx) => (
                          <div
                            key={idx}
                            className="flex flex-wrap items-center gap-4 rounded border border-zinc-200 bg-white px-3 py-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
                          >
                            <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                              @{prof.username}
                            </span>
                            <span className="tabular-nums">
                              {t.githubOriginalRepos}: {prof.original_repos ?? 0}
                            </span>
                            <span className="tabular-nums">
                              {t.githubStars}: {prof.total_original_stars ?? 0}
                            </span>
                            {Array.isArray(prof.primary_languages) &&
                              prof.primary_languages.length > 0 && (
                                <span className="text-zinc-500">
                                  {prof.primary_languages.join(" · ")}
                                </span>
                              )}
                          </div>
                        ))}
                    </div>
                  )}
                </div>

                {showRawGithub && (
                  <pre className="mt-3 overflow-x-auto rounded border border-zinc-200 bg-white p-2.5 font-mono text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                    {JSON.stringify(task.github_verification || { verified: false }, null, 2)}
                  </pre>
                )}
              </div>

              {/* Baseline Interview Questions */}
              {interviewQuestions.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <HelpCircle className="h-4 w-4 text-zinc-600 dark:text-zinc-400" />
                    <span>{t.interviewQuestionsTitle}</span>
                  </div>
                  <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                    {interviewQuestions.map((q, idx) => (
                      <li key={idx}>{q}</li>
                    ))}
                  </ol>
                </div>
              )}

              {/* Interactive Interview Copilot */}
              <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <MessageSquarePlus className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                    <span>{t.copilotTitle}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {t.copilotSubtitle}
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {t.copilotChips.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => handleAskCopilot(chip)}
                      disabled={copilotLoading}
                      className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                    >
                      {chip}
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={copilotFocus}
                    onChange={(e) => setCopilotFocus(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAskCopilot();
                      }
                    }}
                    placeholder={t.copilotFocusPlaceholder}
                    className="h-8 flex-1 rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-zinc-400"
                  />
                  <button
                    type="button"
                    onClick={() => handleAskCopilot()}
                    disabled={copilotLoading || copilotFocus.trim().length < 2}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    {copilotLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{copilotLoading ? t.copilotGenerating : t.copilotAskBtn}</span>
                  </button>
                </div>

                {copilotQuestions.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    {copilotQuestions.map((cq, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <div className="font-medium text-zinc-900 dark:text-zinc-100">
                          {idx + 1}. {cq.question}
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                          {cq.rationale}
                        </p>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div className="rounded bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                            <span className="font-semibold">{t.copilotStrongSignal}: </span>
                            {cq.strong_signal}
                          </div>
                          <div className="rounded bg-rose-50/70 px-2.5 py-1.5 text-[11px] text-rose-800 dark:bg-rose-950/30 dark:text-rose-300">
                            <span className="font-semibold">{t.copilotRedFlag}: </span>
                            {cq.red_flag}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Calibration History */}
              {feedbackHistory.length > 0 && (
                <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <History className="h-4 w-4 text-zinc-500" />
                    <span>{t.calibrationHistoryTitle(feedbackHistory.length)}</span>
                  </div>
                  <div className="space-y-2">
                    {feedbackHistory.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="tabular-nums font-semibold text-teal-700 dark:text-teal-400">
                            {item.original_score.toFixed(1)} → {item.adjusted_score.toFixed(1)}
                          </span>
                          <span className="text-zinc-400">
                            {item.role_category} ·{" "}
                            {new Date(item.created_at).toLocaleString(
                              locale === "zh" ? "zh-CN" : "en-US"
                            )}
                          </span>
                        </div>
                        <p className="mt-1 text-zinc-700 dark:text-zinc-300">{item.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Calibration Form */}
              <form
                onSubmit={handleSaveFeedback}
                className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  <Brain className="h-4 w-4 text-teal-600 dark:text-teal-400" />
                  <span>{t.calibrationFormTitle}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                      {t.labelCalibratedScore}
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={adjustedScore}
                      onChange={(e) => setAdjustedScore(e.target.value)}
                      className="tabular-nums h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 text-xs text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                      {t.labelCalibrationReason}
                    </label>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={t.placeholderCalibrationReason}
                      className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 text-xs text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    {saving && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{t.saveToMemoryBtn}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
