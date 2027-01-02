"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  Plus,
  Trash2,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  CopilotQuestion,
  DebriefResponse,
  InterviewScorecardItem,
  ScorecardQuestionItem,
  TaskDetail,
  applyScorecardCalibration,
  createTaskScorecard,
  deleteTaskScorecard,
  generateTaskDebrief,
  listTaskScorecards,
  remindTaskScorecard,
  submitTaskFeedback,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface Props {
  task: TaskDetail;
  copilotQuestions: CopilotQuestion[];
  canWrite: boolean;
  onCalibrationApplied: () => void;
}

const VERDICT_META: Record<
  string,
  { en: string; zh: string; className: string }
> = {
  STRONG_HIRE: {
    en: "Strong Hire",
    zh: "强烈推荐录用",
    className: "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]",
  },
  HIRE: {
    en: "Hire",
    zh: "建议录用",
    className: "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]",
  },
  LEAN_NO: {
    en: "Lean No",
    zh: "倾向不录用",
    className: "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]",
  },
  NO_HIRE: {
    en: "No Hire",
    zh: "不予录用",
    className: "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]",
  },
};

export function InterviewScorecardPanel({
  task,
  copilotQuestions,
  canWrite,
  onCalibrationApplied,
}: Props) {
  const { locale } = useI18n();
  const isZh = locale === "zh";
  const { toast } = useToast();

  const [cards, setCards] = useState<InterviewScorecardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [roundName, setRoundName] = useState(isZh ? "一面 · 技术深挖" : "Technical Round 1");
  const [interviewerName, setInterviewerName] = useState("");
  const [slaHours, setSlaHours] = useState<string>("24");
  const [remindingId, setRemindingId] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftReasons, setDraftReasons] = useState<Record<string, string>>({});
  const [debrief, setDebrief] = useState<DebriefResponse | null>(null);
  const [debriefLoading, setDebriefLoading] = useState(false);
  const [debriefCalSaving, setDebriefCalSaving] = useState(false);
  const [debriefCalSaved, setDebriefCalSaved] = useState(false);

  const loadScorecards = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listTaskScorecards(task.id);
      setCards(items);
      const nextScores: Record<string, string> = {};
      const nextReasons: Record<string, string> = {};
      for (const c of items) {
        if (c.calibration_draft) {
          nextScores[c.id] = String(c.calibration_draft.suggested_score);
          nextReasons[c.id] = c.calibration_draft.reason;
        }
      }
      setDraftScores(nextScores);
      setDraftReasons(nextReasons);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isZh ? "加载评分卡失败" : "Failed to load scorecards");
    } finally {
      setLoading(false);
    }
  }, [task.id, toast, isZh]);

  useEffect(() => {
    loadScorecards();
  }, [loadScorecards]);

  const handleCreate = async () => {
    const cleanRound = roundName.trim();
    if (!cleanRound) return;
    setCreating(true);
    try {
      const bundled: ScorecardQuestionItem[] = [];
      const baseQs = Array.isArray(task.interview_questions) ? task.interview_questions : [];
      baseQs.slice(0, 6).forEach((q, idx) => {
        const text = String(q || "").trim();
        if (!text) return;
        bundled.push({
          id: `base_${idx + 1}`,
          question: text,
          rationale: isZh ? "基于简历评估生成的推荐面试题" : "Generated from HirePilot screening evidence.",
          strong_signal: isZh ? "能给出具体指标、权衡与故障排查细节" : "Concrete metrics, trade-offs, and debugging specifics.",
          red_flag: isZh ? "停留在概念层，无法解释本人实现细节" : "High-level buzzwords without personal implementation depth.",
        });
      });
      copilotQuestions.slice(0, 4).forEach((cq, idx) => {
        bundled.push({
          id: `cp_${idx + 1}`,
          question: cq.question,
          rationale: cq.rationale,
          strong_signal: cq.strong_signal,
          red_flag: cq.red_flag,
        });
      });

      const created = await createTaskScorecard(task.id, {
        round_name: cleanRound,
        interviewer_name: interviewerName.trim() || undefined,
        questions: bundled.length > 0 ? bundled : undefined,
        expires_in_hours: 168,
        sla_hours: slaHours === "none" ? null : Number(slaHours),
      });
      setCards((prev) => [created, ...prev]);
      setInterviewerName("");
      toast.success(isZh ? "已生成面试评分卡链接" : "Interview scorecard link created");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isZh ? "创建失败" : "Failed to create scorecard");
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async (token: string) => {
    const url = `${window.location.origin}/interview/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success(isZh ? "评分卡链接已复制" : "Scorecard link copied");
    } catch {
      toast.info(url);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteTaskScorecard(id);
      setCards((prev) => prev.filter((c) => c.id !== id));
      toast.success(isZh ? "评分卡已删除" : "Scorecard deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isZh ? "删除失败" : "Failed to delete");
    }
  };

  const handleSendReminder = async (id: string) => {
    setRemindingId(id);
    try {
      const res = await remindTaskScorecard(id);
      setCards((prev) =>
        prev.map((c) =>
          c.id === id ? { ...c, reminder_sent_at: res.reminder_sent_at } : c
        )
      );
      toast.success(
        res.webhook_dispatched
          ? isZh
            ? "已通过工作组 Webhook 发送催办提醒"
            : "Reminder sent via workspace webhook"
          : isZh
            ? "已记录催办状态（当前未启用工作组 Webhook）"
            : "Reminder recorded (no active workspace webhook)"
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : isZh
            ? "发送催办失败"
            : "Failed to send reminder"
      );
    } finally {
      setRemindingId(null);
    }
  };

  const handleApplyCalibration = async (card: InterviewScorecardItem) => {
    const rawScore = Number(draftScores[card.id] ?? card.calibration_draft?.suggested_score ?? "");
    const reasonText = (draftReasons[card.id] ?? card.calibration_draft?.reason ?? "").trim();
    if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > 100 || !reasonText) {
      toast.error(isZh ? "请填写有效的校准分值（0–100）与原因" : "Enter a valid score (0–100) and reason");
      return;
    }
    setApplyingId(card.id);
    try {
      const updated = await applyScorecardCalibration(card.id, {
        adjusted_score: rawScore,
        reason: reasonText,
      });
      setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      toast.success(isZh ? "已沉淀为工作区校准记忆规则" : "Saved to Calibration Memory");
      onCalibrationApplied();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isZh ? "应用校准失败" : "Failed to apply calibration");
    } finally {
      setApplyingId(null);
    }
  };

  const submittedCards = cards.filter((c) => c.status === "SUBMITTED");

  const handleGenerateDebrief = async () => {
    setDebriefLoading(true);
    setDebriefCalSaved(false);
    try {
      const res = await generateTaskDebrief(task.id, locale);
      setDebrief(res);
      toast.success(isZh ? "已生成面试合议总结" : "Hiring debrief generated");
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : isZh
            ? "生成合议总结失败"
            : "Failed to generate debrief"
      );
    } finally {
      setDebriefLoading(false);
    }
  };

  const handleCopyDebrief = async () => {
    if (!debrief?.markdown_debrief) return;
    try {
      await navigator.clipboard.writeText(debrief.markdown_debrief);
      toast.success(isZh ? "已复制 Markdown 纪要" : "Debrief Markdown copied");
    } catch {
      toast.error(isZh ? "无法访问剪贴板" : "Clipboard access denied.");
    }
  };

  const handleSaveDebriefCalibration = async () => {
    const sug = debrief?.suggested_calibration_rule;
    if (!sug || !sug.should_calibrate || sug.adjusted_score === null || !sug.reason) return;
    setDebriefCalSaving(true);
    try {
      await submitTaskFeedback(task.id, sug.adjusted_score, sug.reason);
      setDebriefCalSaved(true);
      toast.success(isZh ? "已沉淀校准规则到记忆库" : "Saved to Calibration Memory");
      onCalibrationApplied();
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : isZh
            ? "沉淀校准规则失败"
            : "Failed to save calibration rule"
      );
    } finally {
      setDebriefCalSaving(false);
    }
  };

  const decisionMeta: Record<
    DebriefResponse["recommended_decision"],
    { zh: string; en: string; cls: string }
  > = {
    OFFER: {
      zh: "建议发 Offer",
      en: "Extend Offer",
      cls: "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]",
    },
    EXTRA_ROUND: {
      zh: "建议加面消歧",
      en: "Add Calibration Round",
      cls: "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]",
    },
    HOLD: {
      zh: "暂缓观察",
      en: "Hold",
      cls: "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]",
    },
    REJECT: {
      zh: "建议淘汰",
      en: "Pass / Reject",
      cls: "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]",
    },
  };

  return (
    <div className="space-y-4">
      {/* Create Scorecard Card */}
      <div className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--hp-text-primary)]">
              <ClipboardCheck className="h-4 w-4 text-[var(--hp-accent)]" />
              <span>{isZh ? "结构化面试评分卡" : "Structured Interview Scorecards"}</span>
            </div>
            <p className="mt-0.5 text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
              {isZh
                ? "自动打包本候选人的风险点、推荐深挖题与 Copilot 追问，生成免登录外部面试官评分链接；提交后自动检测与 AI 预判的偏差并生成校准记忆草稿。"
                : "Bundle AI flags, screening prompts, and Copilot questions into a tokenized interviewer link. Divergent outcomes automatically draft a Calibration Memory rule."}
            </p>
          </div>
          {copilotQuestions.length > 0 && (
            <span className="shrink-0 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]">
              +{copilotQuestions.length} Copilot
            </span>
          )}
        </div>

        {canWrite && (
          <div className="grid gap-2.5 sm:grid-cols-12">
            <input
              type="text"
              value={roundName}
              onChange={(e) => setRoundName(e.target.value)}
              maxLength={80}
              placeholder={isZh ? "面试轮次，例如：一面 · 系统设计" : "Round name (e.g., Technical Round 1)"}
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] sm:col-span-4"
            />
            <input
              type="text"
              value={interviewerName}
              onChange={(e) => setInterviewerName(e.target.value)}
              maxLength={100}
              placeholder={isZh ? "面试官姓名（选填）" : "Interviewer (optional)"}
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] sm:col-span-3"
            />
            <select
              value={slaHours}
              onChange={(e) => setSlaHours(e.target.value)}
              aria-label={isZh ? "SLA 截止时长" : "SLA deadline"}
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] sm:col-span-2"
            >
              <option value="4">{isZh ? "SLA 4h" : "SLA 4h"}</option>
              <option value="12">{isZh ? "SLA 12h" : "SLA 12h"}</option>
              <option value="24">{isZh ? "SLA 24h" : "SLA 24h"}</option>
              <option value="48">{isZh ? "SLA 48h" : "SLA 48h"}</option>
              <option value="72">{isZh ? "SLA 72h" : "SLA 72h"}</option>
              <option value="none">{isZh ? "不限 SLA" : "No SLA"}</option>
            </select>
            <button
              type="button"
              disabled={creating || !roundName.trim()}
              onClick={handleCreate}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-3.5 text-[13px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50 sm:col-span-3"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              <span>{isZh ? "发起评分卡" : "Create Link"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Multi-Round Hiring Debrief Synthesizer (#20) */}
      {submittedCards.length >= 1 && (
        <div className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Brain className="h-4 w-4 text-[var(--hp-accent)]" />
                <span className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                  {isZh ? "面试合议总结" : "Hiring Debrief"}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[13px] font-medium ${
                    submittedCards.length >= 2
                      ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                      : "bg-[var(--hp-bg-subtle)] text-[var(--hp-text-secondary)]"
                  }`}
                >
                  {submittedCards.length >= 2
                    ? isZh
                      ? `${submittedCards.length} 轮可合议`
                      : `${submittedCards.length} rounds ready`
                    : isZh
                      ? "已提交 1 轮"
                      : "1 round submitted"}
                </span>
              </div>
              <p className="text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "所有均分、极差与 AI-人类偏差均由后端精确计算，自动提炼共识点、分歧点与未解决风险。"
                  : "Averages, spread, and AI-vs-human deltas are deterministically computed to highlight consensus, divergence, and risks."}
              </p>
            </div>

            <button
              type="button"
              disabled={debriefLoading}
              onClick={handleGenerateDebrief}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-3.5 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
            >
              {debriefLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Brain className="h-3.5 w-3.5" />
              )}
              <span>
                {debrief
                  ? isZh
                    ? "重新合议"
                    : "Re-synthesize"
                  : isZh
                    ? "生成合议总结"
                    : "Generate Debrief"}
              </span>
            </button>
          </div>

          {debrief && (
            <div className="space-y-3 border-t border-[var(--hp-border-subtle)] pt-3">
              {/* Deterministic Metrics Strip */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg bg-[var(--hp-bg-canvas)] p-2.5">
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "AI 初筛分" : "AI Score"}
                  </div>
                  <div className="tabular-nums text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {debrief.metrics.ai_score !== null ? debrief.metrics.ai_score.toFixed(1) : "-"}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--hp-bg-canvas)] p-2.5">
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "面试官均分" : "Human Avg"}
                  </div>
                  <div className="tabular-nums text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {debrief.metrics.avg_interviewer_score.toFixed(1)}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--hp-bg-canvas)] p-2.5">
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "评分极差" : "Spread"}
                  </div>
                  <div className="tabular-nums text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {debrief.metrics.score_spread.toFixed(1)}
                  </div>
                </div>
                <div className="rounded-lg bg-[var(--hp-bg-canvas)] p-2.5">
                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                    {isZh ? "偏差 (人-AI)" : "Delta (H-AI)"}
                  </div>
                  <div className="tabular-nums text-[18px] font-semibold text-[var(--hp-text-primary)]">
                    {debrief.metrics.ai_vs_human_delta !== null
                      ? `${debrief.metrics.ai_vs_human_delta >= 0 ? "+" : ""}${debrief.metrics.ai_vs_human_delta.toFixed(1)}`
                      : "-"}
                  </div>
                </div>
              </div>

              {/* Disagreement Alert & Decision Pill */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--hp-bg-canvas)] px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${decisionMeta[debrief.recommended_decision].cls}`}
                  >
                    {isZh
                      ? decisionMeta[debrief.recommended_decision].zh
                      : decisionMeta[debrief.recommended_decision].en}
                  </span>
                  {debrief.metrics.has_disagreement && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>{isZh ? "检测到显著分歧" : "Disagreement Alert"}</span>
                    </span>
                  )}
                </div>
                <span className="text-[13px] text-[var(--hp-text-secondary)]">
                  {debrief.decision_rationale}
                </span>
              </div>

              {/* 3-column Consensus / Divergence / Risks */}
              <div className="grid gap-2.5 sm:grid-cols-3">
                <div className="space-y-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--hp-success-fg)]">
                    {isZh ? "共识点" : "Consensus"}
                  </div>
                  <ul className="space-y-1 text-[13px] leading-[1.45] text-[var(--hp-text-primary)]">
                    {debrief.consensus_points.map((pt, i) => (
                      <li key={i}>• {pt}</li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--hp-warn-fg)]">
                    {isZh ? "分歧点" : "Divergence"}
                  </div>
                  <ul className="space-y-1 text-[13px] leading-[1.45] text-[var(--hp-text-primary)]">
                    {debrief.divergence_points.map((pt, i) => (
                      <li key={i}>• {pt}</li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3">
                  <div className="text-[13px] font-semibold text-[var(--hp-danger-fg)]">
                    {isZh ? "未解决风险" : "Unresolved Risks"}
                  </div>
                  <ul className="space-y-1 text-[13px] leading-[1.45] text-[var(--hp-text-primary)]">
                    {debrief.unresolved_risks.map((pt, i) => (
                      <li key={i}>• {pt}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {debrief.suggested_calibration_rule.should_calibrate &&
                  canWrite &&
                  !debriefCalSaved && (
                    <button
                      type="button"
                      disabled={debriefCalSaving}
                      onClick={handleSaveDebriefCalibration}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
                    >
                      {debriefCalSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Brain className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isZh ? "一键沉淀校准规则" : "Save Calibration Rule"}
                      </span>
                    </button>
                  )}
                {debriefCalSaved && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-1 text-[13px] font-medium text-[var(--hp-success-fg)]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{isZh ? "已写入校准记忆" : "Calibration saved"}</span>
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleCopyDebrief}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{isZh ? "复制 Markdown 纪要" : "Copy Debrief Markdown"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Scorecard List */}
      {loading ? (
        <div className="flex h-28 items-center justify-center rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-text-tertiary)]" />
        </div>
      ) : cards.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--hp-border-strong)] bg-[var(--hp-bg-canvas)] px-4 py-8 text-center text-[13px] text-[var(--hp-text-secondary)]">
          {isZh ? "暂无面试评分卡，点击上方按钮生成专属面试链接。" : "No scorecards yet. Create a link above to collect structured interview feedback."}
        </div>
      ) : (
        <div className="space-y-3">
          {cards.map((card) => {
            const verdict = card.overall_verdict ? VERDICT_META[card.overall_verdict] : null;
            const draft = card.calibration_draft;
            const showCalCard = Boolean(
              draft && draft.divergent && !card.calibration_applied && canWrite
            );
            return (
              <div
                key={card.id}
                className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                        {card.round_name}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[13px] font-medium ${
                          card.status === "SUBMITTED"
                            ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                            : "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                        }`}
                      >
                        {card.status === "SUBMITTED"
                          ? isZh ? "已提交" : "SUBMITTED"
                          : isZh ? "待填写" : "OPEN"}
                      </span>
                      {verdict && (
                        <span className={`rounded-full px-2 py-0.5 text-[13px] font-medium ${verdict.className}`}>
                          {isZh ? verdict.zh : verdict.en}
                        </span>
                      )}
                      {card.overall_score !== null && (
                        <span className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                          {card.overall_score.toFixed(1)}
                        </span>
                      )}
                      {card.status === "OPEN" && card.sla_overdue && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                          <Clock className="h-3 w-3" />
                          <span>{isZh ? "SLA 已超期" : "SLA Overdue"}</span>
                        </span>
                      )}
                      {card.status === "OPEN" && !card.sla_overdue && card.sla_due_at && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-warn-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-warn-fg)]">
                          <Clock className="h-3 w-3" />
                          <span>
                            {isZh ? "截止 " : "Due "}
                            {new Date(card.sla_due_at).toLocaleString(isZh ? "zh-CN" : "en-US", {
                              month: "numeric",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </span>
                      )}
                      {card.reminder_sent_at && card.status === "OPEN" && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                          <Bell className="h-3 w-3" />
                          <span>{isZh ? "已催办" : "Reminded"}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                      {card.interviewer_name || (isZh ? "未指定面试官" : "Any interviewer")} ·{" "}
                      {card.questions.length} {isZh ? "题" : "questions"} ·{" "}
                      {new Date(card.created_at).toLocaleDateString(isZh ? "zh-CN" : "en-US")}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {canWrite && card.status === "OPEN" && (
                      <button
                        type="button"
                        disabled={remindingId === card.id}
                        onClick={() => handleSendReminder(card.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-warn-fg)]/35 bg-[var(--hp-warn-bg)] px-2.5 text-[13px] font-medium text-[var(--hp-warn-fg)] transition hover:opacity-90 disabled:opacity-50"
                      >
                        {remindingId === card.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Bell className="h-3.5 w-3.5" />
                        )}
                        <span>{isZh ? "发送催办" : "Remind"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyLink(card.token)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>{isZh ? "复制链接" : "Copy"}</span>
                    </button>
                    <a
                      href={`/interview/${card.token}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] text-[var(--hp-text-secondary)] transition hover:text-[var(--hp-text-primary)]"
                      aria-label={isZh ? "新标签页打开" : "Open scorecard"}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => handleDelete(card.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] transition hover:bg-[var(--hp-danger-bg)] hover:text-[var(--hp-danger-fg)]"
                        aria-label={isZh ? "删除评分卡" : "Delete scorecard"}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {card.redacted_until_submit ? (
                  <div className="flex items-center gap-2 rounded-lg border border-dashed border-[var(--hp-border-strong)] bg-[var(--hp-bg-canvas)] px-3.5 py-3 text-[13px] text-[var(--hp-text-secondary)]">
                    <Lock className="h-4 w-4 shrink-0 text-[var(--hp-accent)]" />
                    <span>
                      {isZh
                        ? "盲态面评保护中：提交本轮评分后可见其他面试官的评分与评语。"
                        : "Blind feedback active: scores and notes are hidden until you submit your own scorecard."}
                    </span>
                  </div>
                ) : (
                  card.summary_notes && (
                    <p className="rounded-lg bg-[var(--hp-bg-canvas)] p-3 text-[13px] leading-[1.5] text-[var(--hp-text-primary)]">
                      {card.summary_notes}
                    </p>
                  )
                )}

                {card.calibration_applied && (
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-1 text-[13px] font-medium text-[var(--hp-success-fg)]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{isZh ? "已回流沉淀为 Calibration Memory 规则" : "Applied to Calibration Memory"}</span>
                  </div>
                )}

                {showCalCard && draft && (
                  <div className="space-y-3 rounded-xl border border-[var(--hp-warn-fg)]/30 bg-[var(--hp-warn-bg)] p-3.5">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hp-warn-fg)]" />
                      <div className="space-y-0.5">
                        <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                          {draft.direction === "false_positive"
                            ? isZh
                              ? "检测到 AI 误判高分（建议下调校准）"
                              : "AI False Positive Detected — Draft Calibration Rule"
                            : isZh
                              ? "检测到 AI 漏判潜力（建议上调校准）"
                              : "AI False Negative Detected — Draft Calibration Rule"}
                        </div>
                        <p className="text-[13px] text-[var(--hp-text-secondary)]">
                          {isZh
                            ? `AI 原分 ${draft.ai_score.toFixed(1)} · 面试结论 ${card.overall_verdict}`
                            : `AI Score ${draft.ai_score.toFixed(1)} · Interview Verdict ${card.overall_verdict}`}
                        </p>
                      </div>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-12">
                      <div className="sm:col-span-3">
                        <label className="mb-1 block text-[13px] font-medium uppercase text-[var(--hp-text-tertiary)]">
                          {isZh ? "校准后分数" : "Adjusted Score"}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={0.5}
                          value={draftScores[card.id] ?? String(draft.suggested_score)}
                          onChange={(e) =>
                            setDraftScores((prev) => ({ ...prev, [card.id]: e.target.value }))
                          }
                          className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                        />
                      </div>
                      <div className="sm:col-span-9">
                        <label className="mb-1 block text-[13px] font-medium uppercase text-[var(--hp-text-tertiary)]">
                          {isZh ? "记忆规则原因" : "Calibration Reason"}
                        </label>
                        <input
                          type="text"
                          value={draftReasons[card.id] ?? draft.reason}
                          onChange={(e) =>
                            setDraftReasons((prev) => ({ ...prev, [card.id]: e.target.value }))
                          }
                          className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={applyingId === card.id}
                        onClick={() => handleApplyCalibration(card)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-3.5 text-[13px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
                      >
                        {applyingId === card.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Brain className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {isZh ? "一键确认并写入校准记忆" : "Approve & Save to Calibration Memory"}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
