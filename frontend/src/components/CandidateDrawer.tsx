"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  Github,
  HelpCircle,
  History,
  Loader2,
  Quote,
  RefreshCw,
  X,
} from "lucide-react";
import {
  TaskDetail,
  TaskFeedbackItem,
  getTaskDetail,
  getTaskFeedback,
  submitTaskFeedback,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface Props {
  taskId: string;
  onClose: () => void;
  onFeedbackSaved: () => void;
}

export function CandidateDrawer({ taskId, onClose, onFeedbackSaved }: Props) {
  const { locale, t, formatDimension, formatTier } = useI18n();
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [feedbackHistory, setFeedbackHistory] = useState<TaskFeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adjustedScore, setAdjustedScore] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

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
      setError(err instanceof Error ? err.message : t.loadTaskDefaultError);
    } finally {
      setLoading(false);
    }
  }, [taskId, t.loadTaskDefaultError]);

  useEffect(() => {
    loadTaskAndFeedback();
  }, [loadTaskAndFeedback]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleSaveFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    const scoreNum = Number(adjustedScore);
    if (Number.isNaN(scoreNum) || scoreNum < 0 || scoreNum > 100 || reason.trim().length < 3) {
      setFeedbackMsg(t.validationFeedbackError);
      return;
    }
    setSaving(true);
    setFeedbackMsg(null);
    try {
      await submitTaskFeedback(task.id, scoreNum, reason.trim());
      setFeedbackMsg(t.feedbackSavedMsg);
      setReason("");
      onFeedbackSaved();
      const [updated, history] = await Promise.all([
        getTaskDetail(task.id),
        getTaskFeedback(task.id).catch(() => [] as TaskFeedbackItem[]),
      ]);
      setTask(updated);
      setFeedbackHistory(history);
    } catch (err) {
      setFeedbackMsg(err instanceof Error ? err.message : t.feedbackSaveErrorDefault);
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

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-5xl flex-col border-l border-slate-800 bg-slate-950 shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              {task ? task.filename : error ? t.drawerLoadFailed : t.drawerLoading}
            </h2>
            {task && (
              <p className="text-xs text-slate-400">
                {t.drawerSummary(
                  task.final_score !== null ? task.final_score.toFixed(1) : "-",
                  formatTier(task.model_tier_used),
                  task.token_usage.toLocaleString(),
                  task.latency_ms
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeDrawerAria}
            className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
          </div>
        ) : error || !task ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <AlertTriangle className="h-8 w-8 text-rose-400" />
            <p className="text-sm font-medium text-white">{t.unableToLoadReport}</p>
            <p className="max-w-md text-xs text-rose-200">{error || t.taskNotFound}</p>
            <button
              type="button"
              onClick={loadTaskAndFeedback}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t.retryBtn}
            </button>
          </div>
        ) : (
          <div className="grid flex-1 overflow-hidden lg:grid-cols-12">
            {/* Left: Resume Text */}
            <div className="overflow-y-auto border-r border-slate-800 p-5 lg:col-span-5">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                {t.extractedResumeTitle}
              </h3>
              <pre className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-900/70 p-4 font-mono text-[11px] leading-relaxed text-slate-200">
                {task.raw_text || t.noRawText}
              </pre>
            </div>

            {/* Right: Evidence Chain, GitHub MCP, Interview Questions, Calibration Memory */}
            <div className="space-y-5 overflow-y-auto p-5 lg:col-span-7">
              {/* Degraded Mode Warning Banner */}
              {isDegraded && (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    <div className="font-semibold text-amber-300">{t.degradedBannerTitle}</div>
                    <p className="mt-0.5 text-amber-200/90">{t.degradedBannerDesc}</p>
                  </div>
                </div>
              )}

              {/* Sub-scores */}
              {task.sub_scores && typeof task.sub_scores === "object" && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {Object.entries(task.sub_scores).map(([k, v]) => (
                    <div
                      key={k}
                      className="rounded-lg border border-slate-800 bg-slate-900 p-3 text-center"
                    >
                      <div className="text-[10px] uppercase text-slate-400">
                        {formatDimension(k)}
                      </div>
                      <div className="mt-1 text-lg font-bold text-white">
                        {Number.isFinite(Number(v)) ? Number(v).toFixed(1) : "-"}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Inflation Flags */}
              {inflationFlags.length > 0 && (
                <div className="space-y-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                    <AlertTriangle className="h-4 w-4" />
                    {t.inflationWarningsTitle(inflationFlags.length)}
                  </div>
                  {inflationFlags.map((flag, i) => (
                    <div key={i} className="text-xs text-rose-200">
                      • <strong>[{(flag?.severity ?? "medium").toUpperCase()}]</strong>{" "}
                      {flag?.reason || flag?.matched || t.defaultFlagReason}
                    </div>
                  ))}
                </div>
              )}

              {/* Verbatim Evidence Quotes */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                  <Quote className="h-4 w-4" />
                  {t.evidenceChainTitle}
                </div>
                <div className="space-y-2">
                  {evidenceQuotes.map((eq, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-800 bg-slate-900/80 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between text-[10px] uppercase text-slate-400">
                        <span>{formatDimension(eq?.dimension)}</span>
                        {eq?.verified_in_resume === true ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> {t.verbatimVerified}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-400">
                            <AlertTriangle className="h-3 w-3" /> {t.unverifiedDegraded}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 italic text-slate-200">&ldquo;{eq?.quote || ""}&rdquo;</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* GitHub MCP Verification */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <Github className="h-4 w-4 text-indigo-400" />
                  {t.githubMcpTitle}
                </div>
                <pre className="mt-2 overflow-x-auto text-[11px] text-slate-400">
                  {JSON.stringify(task.github_verification || { verified: false }, null, 2)}
                </pre>
              </div>

              {/* Tailored Deep-Dive Interview Questions */}
              {interviewQuestions.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                    <HelpCircle className="h-4 w-4" />
                    {t.interviewQuestionsTitle}
                  </div>
                  <ol className="list-decimal space-y-1.5 pl-5 text-xs text-slate-200">
                    {interviewQuestions.map((q, idx) => (
                      <li key={idx}>{q}</li>
                    ))}
                  </ol>
                </div>
              )}

              {/* Calibration History */}
              {feedbackHistory.length > 0 && (
                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <History className="h-4 w-4 text-indigo-400" />
                    {t.calibrationHistoryTitle(feedbackHistory.length)}
                  </div>
                  <div className="space-y-2">
                    {feedbackHistory.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-md border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-semibold text-indigo-300">
                            {item.original_score.toFixed(1)} → {item.adjusted_score.toFixed(1)}
                          </span>
                          <span className="text-slate-500">
                            {item.role_category} ·{" "}
                            {new Date(item.created_at).toLocaleString(
                              locale === "zh" ? "zh-CN" : "en-US"
                            )}
                          </span>
                        </div>
                        <p className="mt-1 text-slate-300">{item.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Human Calibration Feedback -> Memory */}
              <form
                onSubmit={handleSaveFeedback}
                className="space-y-3 rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                  <Brain className="h-4 w-4" />
                  {t.calibrationFormTitle}
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      {t.labelCalibratedScore}
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={adjustedScore}
                      onChange={(e) => setAdjustedScore(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="mb-1 block text-[11px] text-slate-400">
                      {t.labelCalibrationReason}
                    </label>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder={t.placeholderCalibrationReason}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-indigo-200">{feedbackMsg || ""}</span>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t.saveToMemoryBtn}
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
