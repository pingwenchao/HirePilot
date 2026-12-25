"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  CopilotQuestion,
  InterviewScorecardItem,
  ScorecardQuestionItem,
  TaskDetail,
  applyScorecardCalibration,
  createTaskScorecard,
  deleteTaskScorecard,
  listTaskScorecards,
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
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftReasons, setDraftReasons] = useState<Record<string, string>>({});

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

  return (
    <div className="space-y-4">
      {/* Create Scorecard Card */}
      <div className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--hp-text-primary)]">
              <ClipboardCheck className="h-4 w-4 text-[var(--hp-accent)]" />
              <span>{isZh ? "结构化面试评分卡" : "Structured Interview Scorecards"}</span>
            </div>
            <p className="mt-0.5 text-[12px] leading-[1.5] text-[var(--hp-text-secondary)]">
              {isZh
                ? "自动打包本候选人的风险点、推荐深挖题与 Copilot 追问，生成免登录外部面试官评分链接；提交后自动检测与 AI 预判的偏差并生成校准记忆草稿。"
                : "Bundle AI flags, screening prompts, and Copilot questions into a tokenized interviewer link. Divergent outcomes automatically draft a Calibration Memory rule."}
            </p>
          </div>
          {copilotQuestions.length > 0 && (
            <span className="shrink-0 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--hp-accent)]">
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
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] sm:col-span-5"
            />
            <input
              type="text"
              value={interviewerName}
              onChange={(e) => setInterviewerName(e.target.value)}
              maxLength={100}
              placeholder={isZh ? "面试官姓名（选填）" : "Interviewer (optional)"}
              className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] sm:col-span-4"
            />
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
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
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
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${verdict.className}`}>
                          {isZh ? verdict.zh : verdict.en}
                        </span>
                      )}
                      {card.overall_score !== null && (
                        <span className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-mono text-[12px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                          {card.overall_score.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-[var(--hp-text-tertiary)]">
                      {card.interviewer_name || (isZh ? "未指定面试官" : "Any interviewer")} ·{" "}
                      {card.questions.length} {isZh ? "题" : "questions"} ·{" "}
                      {new Date(card.created_at).toLocaleDateString(isZh ? "zh-CN" : "en-US")}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyLink(card.token)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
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

                {card.summary_notes && (
                  <p className="rounded-lg bg-[var(--hp-bg-canvas)] p-3 text-[13px] leading-[1.5] text-[var(--hp-text-primary)]">
                    {card.summary_notes}
                  </p>
                )}

                {card.calibration_applied && (
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--hp-success-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--hp-success-fg)]">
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
                        <p className="text-[11px] text-[var(--hp-text-secondary)]">
                          {isZh
                            ? `AI 原分 ${draft.ai_score.toFixed(1)} · 面试结论 ${card.overall_verdict}`
                            : `AI Score ${draft.ai_score.toFixed(1)} · Interview Verdict ${card.overall_verdict}`}
                        </p>
                      </div>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-12">
                      <div className="sm:col-span-3">
                        <label className="mb-1 block font-mono text-[10px] font-medium uppercase text-[var(--hp-text-tertiary)]">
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
                          className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 font-mono text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                        />
                      </div>
                      <div className="sm:col-span-9">
                        <label className="mb-1 block font-mono text-[10px] font-medium uppercase text-[var(--hp-text-tertiary)]">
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
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-3.5 text-[12px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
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
