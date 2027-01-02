"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Brain,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  GitBranch,
  Github,
  HelpCircle,
  History,
  KeyRound,
  Loader2,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Share2,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { CandidateOnePagerModal } from "@/components/CandidateOnePagerModal";
import { InterviewScorecardPanel } from "@/components/InterviewScorecardPanel";
import { RoleMatchPanel } from "@/components/RoleMatchPanel";
import { ShareModal } from "@/components/ShareModal";
import { useToast } from "@/components/ToastProvider";
import {
  AgentTrace,
  CandidateProfileDetail,
  CopilotQuestion,
  DraftMessageChannel,
  DraftMessageIntent,
  OutreachLogItem,
  PipelineStage,
  ProfileStatusFlag,
  TaskCommentItem,
  TaskDetail,
  TaskFeedbackItem,
  askTaskCopilot,
  createTaskComment,
  deleteTaskComment,
  downloadTaskCalendarInvite,
  draftTaskMessage,
  getCandidateProfile,
  getResourceToken,
  getTaskDetail,
  getTaskFeedback,
  isQuotaExceededError,
  listTaskComments,
  listTaskOutreachLogs,
  openAccountSettingsModal,
  rerunTask,
  sendTaskEmail,
  submitTaskFeedback,
  taskFileUrl,
  updateCandidateProfile,
  updateTaskStage,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Locale, PIPELINE_STAGES, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

interface Props {
  taskId: string;
  onClose: () => void;
  onFeedbackSaved: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  currentIndex?: number;
  totalCount?: number;
}

function buildMarkdownBrief(
  task: TaskDetail,
  copilotQuestions: CopilotQuestion[],
  locale: Locale,
  formatDimension: (dim: string) => string,
  severityLabels: { high: string; medium: string }
): string {
  const isZh = locale === "zh";
  const lines: string[] = [];
  lines.push(
    isZh
      ? `# ${task.filename} — HirePilot 评估简报`
      : `# ${task.filename} — HirePilot Evaluation Brief`
  );
  lines.push(
    `- **${isZh ? "综合评分" : "Score"}**: ${task.final_score !== null ? task.final_score.toFixed(1) : "-"}/100`
  );
  lines.push(`- **${isZh ? "ATS 阶段" : "Pipeline Stage"}**: ${task.pipeline_stage || "NEW"}`);
  lines.push(`- **${isZh ? "模型路由" : "Model Route"}**: ${task.model_tier_used || "-"}`);
  lines.push(
    `- **${isZh ? "耗时 / Token" : "Latency / Tokens"}**: ${task.latency_ms}ms / ${task.token_usage} tokens`
  );
  if (task.reviewer_notes) {
    lines.push(`- **${isZh ? "面试官备注" : "Reviewer Notes"}**: ${task.reviewer_notes}`);
  }
  lines.push("");

  if (task.sub_scores && typeof task.sub_scores === "object") {
    lines.push(`## ${isZh ? "维度得分" : "Dimension Sub-Scores"}`);
    for (const [k, v] of Object.entries(task.sub_scores)) {
      lines.push(`- ${formatDimension(k)}: ${v}`);
    }
    lines.push("");
  }

  const flags = Array.isArray(task.inflation_flags) ? task.inflation_flags : [];
  if (flags.length > 0) {
    lines.push(`## ${isZh ? "反灌水与深度警告" : "Anti-Inflation Warnings"}`);
    for (const f of flags) {
      const sev = (f?.severity ?? "medium").toLowerCase();
      const sevLabel = sev === "high" ? severityLabels.high : severityLabels.medium;
      lines.push(`- **[${sevLabel}]** ${f?.reason || f?.matched}`);
    }
    lines.push("");
  }

  const quotes = Array.isArray(task.evidence_quotes) ? task.evidence_quotes : [];
  if (quotes.length > 0) {
    lines.push(`## ${isZh ? "原文证据链" : "Grounded Evidence Chain"}`);
    for (const q of quotes) {
      const badge = q.verified_in_resume
        ? isZh
          ? "已原文核验"
          : "Verified"
        : isZh
          ? "未核验"
          : "Unverified";
      lines.push(`- (${formatDimension(q.dimension || "general")}, ${badge}): "${q.quote}"`);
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
      lines.push(`   - ${isZh ? "追问依据" : "Rationale"}: ${cq.rationale}`);
      lines.push(`   - ${isZh ? "高分信号" : "Strong Signal"}: ${cq.strong_signal}`);
      lines.push(`   - ${isZh ? "风险红旗" : "Red Flag"}: ${cq.red_flag}`);
    });
    lines.push("");
  }

  return lines.join("\n");
}

function buildOutreachEmailDraft(
  task: TaskDetail,
  mode: DraftMessageIntent,
  locale: Locale,
  channel: DraftMessageChannel = "email"
): { subject: string; body: string } {
  const cleanName = task.blind_masked
    ? locale === "zh"
      ? "候选人"
      : "Candidate"
    : task.filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
  const skillsRaw =
    task.parsed_sections && Array.isArray(task.parsed_sections.skills)
      ? (task.parsed_sections.skills as unknown[])
      : [];
  const topSkills = skillsRaw.slice(0, 3).map(String).join(", ");
  const quotes = Array.isArray(task.evidence_quotes) ? task.evidence_quotes : [];
  const highlightQuote = quotes.find((q) => q?.verified_in_resume)?.quote || quotes[0]?.quote || "";

  if (locale === "zh") {
    const highlightLine = highlightQuote
      ? `尤其是你在简历中提到的「${highlightQuote.slice(0, 90)}${highlightQuote.length > 90 ? "..." : ""}」`
      : topSkills
        ? `你在 ${topSkills} 方向的工程实践`
        : "你的工程背景";

    if (mode === "invite") {
      if (channel === "email") {
        return {
          subject: `技术面试邀约 — ${cleanName}`,
          body: `你好，感谢投递并分享你的技术简历。我们非常认可你的工程背景，${highlightLine}与我们团队当前的技术架构方向非常契合。\n\n我们诚挚邀请你参加第一轮 45 分钟线上技术沟通（包含项目深挖与系统设计/编码交流）。\n请回复你本周二至周五方便的时间段，我们将尽快为你发送腾讯会议链接。\n\n期待交流！`,
        };
      }
      return {
        subject: "",
        body: `${cleanName} 你好，看了你的简历，${highlightLine}非常匹配我们团队！方便约个 45 分钟线上技术交流吗？发我你近期的空闲时间即可。`,
      };
    }

    if (mode === "follow_up") {
      if (channel === "email") {
        return {
          subject: `简历细节进一步沟通 — ${cleanName}`,
          body: `你好，感谢投递我们的研发岗位。团队对你的背景很有兴趣，特别是${highlightLine}。\n\n在安排面试前，方便简单补充一下你的核心职责边界、线上规模以及关键技术验证指标吗？\n\n感谢回复，期待进一步交流！`,
        };
      }
      return {
        subject: "",
        body: `${cleanName} 你好，关于简历中的${highlightLine}，方便简单补充下你的个人核心分工和验证指标吗？收到后我们尽快推进面试！`,
      };
    }

    if (channel === "email") {
      return {
        subject: `关于你的职位申请进展反馈 — ${cleanName}`,
        body: `你好，非常感谢你投入时间申请我们的研发岗位并分享简历。${
          topSkills ? `你在 ${topSkills} 等方向的积累给我们留下了印象，` : ""
        }但经团队结合当前岗位重点综合评估，现阶段暂未能进入下一轮面试。\n\n我们已将你的资料保留在人才库中，后续若有更契合的团队空缺将第一时间联系。祝工作与求职一切顺利！`,
      };
    }
    return {
      subject: "",
      body: `${cleanName} 你好，感谢投递！${
        topSkills ? `非常认可你在 ${topSkills} 方向的积累，` : ""
      }但结合当前岗位重点综合评估，本次暂未能进入下一轮。后续有更合适的机会会第一时间联系你，祝顺利！`,
    };
  }

  const highlightEn = highlightQuote
    ? `your work on "${highlightQuote.slice(0, 95)}${highlightQuote.length > 95 ? "..." : ""}"`
    : topSkills
      ? `your hands-on background in ${topSkills}`
      : "your engineering background";

  if (mode === "invite") {
    if (channel === "email") {
      return {
        subject: `Technical Interview Invitation — ${cleanName}`,
        body: `Hi,\n\nThank you for sharing your resume with us. Our engineering team reviewed your background and would love to invite you to a 45-minute first-round technical interview. In particular, ${highlightEn} stood out to our team.\n\nCould you share two or three time slots over the next few days that work well for a video call? We'll send over a calendar invite promptly.\n\nBest regards,\nEngineering Hiring Team`,
      };
    }
    return {
      subject: "",
      body: `Hi ${cleanName}, we loved ${highlightEn} on your resume and would like to invite you to a 45-min technical chat. What time slots work best for you this week?`,
    };
  }

  if (mode === "follow_up") {
    if (channel === "email") {
      return {
        subject: `Quick Follow-Up on Your Engineering Application — ${cleanName}`,
        body: `Hi,\n\nThank you for sharing your engineering background. Our team is interested in learning more about ${highlightEn}.\n\nBefore scheduling the next step, could you briefly share your specific ownership scope and how you verified the outcome?\n\nBest regards,\nEngineering Hiring Team`,
      };
    }
    return {
      subject: "",
      body: `Hi ${cleanName}, quick follow-up regarding ${highlightEn}—could you briefly share your personal scope and production impact? Happy to move fast once we hear back!`,
    };
  }

  if (channel === "email") {
    return {
      subject: `Update on your Engineering Application — ${cleanName}`,
      body: `Hi,\n\nThank you for taking the time to apply and share your engineering background with us. ${
        topSkills ? `While we appreciate your experience with ${topSkills}, ` : ""
      }after careful review against our current role requirements, we won't be moving forward to the interview stage at this time.\n\nWe'll keep your profile in our talent pool for future openings that better match your strengths. Wishing you the very best in your next steps.\n\nBest regards,\nEngineering Hiring Team`,
    };
  }
  return {
    subject: "",
    body: `Hi ${cleanName}, thank you for applying! ${
      topSkills ? `We appreciate your experience in ${topSkills}, ` : ""
    }though we won't be moving forward for this role right now. We'll keep your profile on file for future openings!`,
  };
}

function findQuoteRange(text: string, quote: string | null): { start: number; end: number } | null {
  if (!text || !quote) return null;
  const cleanQuote = quote.trim();
  if (!cleanQuote) return null;

  const idx = text.toLowerCase().indexOf(cleanQuote.toLowerCase());
  if (idx !== -1) {
    return { start: idx, end: idx + cleanQuote.length };
  }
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

export function CandidateDrawer({
  taskId,
  onClose,
  onFeedbackSaved,
  onPrev,
  onNext,
  currentIndex,
  totalCount,
}: Props) {
  const { locale, t, formatDimensionForFamily, formatTier, formatPipelineStage, formatStage } = useI18n();
  const { user, refreshUser } = useAuth();
  const { canWrite: workspaceCanWrite, activeRole: workspaceActiveRole } = useWorkspace();
  const { toast } = useToast();

  const [task, setTask] = useState<TaskDetail | null>(null);
  const formatDimension = (k?: string | null) =>
    formatDimensionForFamily(k, task?.job_family);
  const activeRole = task?.effective_role ?? workspaceActiveRole;
  const canWrite = task?.effective_role ? task.effective_role !== "viewer" : workspaceCanWrite;
  const [feedbackHistory, setFeedbackHistory] = useState<TaskFeedbackItem[]>([]);
  const [comments, setComments] = useState<TaskCommentItem[]>([]);
  const [commentInput, setCommentInput] = useState("");
  const [postingComment, setPostingComment] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [pipelineStage, setPipelineStage] = useState<PipelineStage>("NEW");
  const [reviewerNotes, setReviewerNotes] = useState("");
  const [savingStage, setSavingStage] = useState(false);

  const [resumeTab, setResumeTab] = useState<"pdf" | "full" | "sections">("full");
  const [rightTab, setRightTab] = useState<"assessment" | "trace" | "copilot" | "scorecard">(
    "assessment"
  );
  const [mobilePane, setMobilePane] = useState<
    "assessment" | "resume" | "trace" | "copilot" | "scorecard"
  >("assessment");
  const [activeQuote, setActiveQuote] = useState<string | null>(null);
  const [showRawGithub, setShowRawGithub] = useState(false);

  const [rerunning, setRerunning] = useState(false);
  const [pdfResourceToken, setPdfResourceToken] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showOnePagerModal, setShowOnePagerModal] = useState(false);
  const [profileDetail, setProfileDetail] = useState<CandidateProfileDetail | null>(null);
  const [showProfileTimeline, setShowProfileTimeline] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [updatingProfileFlag, setUpdatingProfileFlag] = useState(false);

  const [copilotFocus, setCopilotFocus] = useState("");
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [copilotQuestions, setCopilotQuestions] = useState<CopilotQuestion[]>([]);
  const [copilotDegraded, setCopilotDegraded] = useState(false);
  const [copilotQuotaError, setCopilotQuotaError] = useState<string | null>(null);

  const [outreachMode, setOutreachMode] = useState<DraftMessageIntent>("invite");
  const [outreachChannel, setOutreachChannel] = useState<DraftMessageChannel>("email");
  const [outreachNote, setOutreachNote] = useState("");
  const [outreachSubject, setOutreachSubject] = useState("");
  const [outreachDraft, setOutreachDraft] = useState("");
  const [outreachQuotes, setOutreachQuotes] = useState<string[]>([]);
  const [outreachLoading, setOutreachLoading] = useState(false);
  const [outreachDegraded, setOutreachDegraded] = useState(false);
  const [outreachQuotaError, setOutreachQuotaError] = useState<string | null>(null);
  const [outreachModelUsed, setOutreachModelUsed] = useState<string | null>(null);
  const outreachSeedKeyRef = useRef<string>("");

  const [scheduleStart, setScheduleStart] = useState("");
  const [scheduleDuration, setScheduleDuration] = useState<number>(45);
  const [meetingUrl, setMeetingUrl] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [attachIcsOnSend, setAttachIcsOnSend] = useState(true);
  const [downloadingIcs, setDownloadingIcs] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [outreachLogs, setOutreachLogs] = useState<OutreachLogItem[]>([]);

  const [adjustedScore, setAdjustedScore] = useState("");
  const [reason, setReason] = useState("");
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [pdfTokenError, setPdfTokenError] = useState(false);

  const highlightRef = useRef<HTMLElement | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const loadSeqRef = useRef(0);
  const activeTaskIdRef = useRef(taskId);
  activeTaskIdRef.current = taskId;
  const localeRef = useRef(locale);
  const defaultLoadErrRef = useRef(t.loadBatchDefaultError);
  localeRef.current = locale;
  defaultLoadErrRef.current = t.loadBatchDefaultError;

  const loadTaskAndFeedback = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    setLoading(true);
    setError(null);
    setPdfTokenError(false);
    setPdfResourceToken(null);
    setRerunning(false);
    setActiveQuote(null);
    setShowRawGithub(false);
    setCopilotFocus("");
    setCopilotQuestions([]);
    setCopilotDegraded(false);
    setCopilotQuotaError(null);
    setReason("");
    setCommentInput("");
    setRightTab("assessment");
    setMobilePane("assessment");
    try {
      const [detail, history, commentList, logList] = await Promise.all([
        getTaskDetail(taskId),
        getTaskFeedback(taskId).catch(() => [] as TaskFeedbackItem[]),
        listTaskComments(taskId).catch(() => [] as TaskCommentItem[]),
        listTaskOutreachLogs(taskId).catch(() => [] as OutreachLogItem[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      setTask(detail);
      setFeedbackHistory(history);
      setComments(commentList);
      setOutreachLogs(logList);
      setAdjustedScore(detail.final_score !== null ? String(detail.final_score) : "");
      const stage = (detail.pipeline_stage as PipelineStage) || "NEW";
      setPipelineStage(stage);
      setReviewerNotes(detail.reviewer_notes || "");
      const defaultMode: DraftMessageIntent = stage === "REJECTED" ? "reject" : "invite";
      setOutreachMode(defaultMode);
      setOutreachChannel("email");
      setOutreachNote("");
      setOutreachQuotes([]);
      setOutreachDegraded(false);
      setOutreachQuotaError(null);
      setOutreachModelUsed(null);
      outreachSeedKeyRef.current = `${detail.id}:${defaultMode}:email:${localeRef.current}`;
      const seeded = buildOutreachEmailDraft(detail, defaultMode, localeRef.current, "email");
      setOutreachSubject(seeded.subject);
      setOutreachDraft(seeded.body);
      const isPdf = detail.filename.toLowerCase().endsWith(".pdf") && !detail.blind_masked;
      setResumeTab(isPdf ? "pdf" : "full");
      if (isPdf) {
        getResourceToken("task", detail.id)
          .then((tok) => {
            if (seq !== loadSeqRef.current) return;
            setPdfResourceToken(tok);
            setPdfTokenError(false);
          })
          .catch(() => {
            if (seq !== loadSeqRef.current) return;
            setPdfResourceToken(null);
            setPdfTokenError(true);
          });
      } else {
        setPdfResourceToken(null);
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : defaultLoadErrRef.current);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [taskId]);

  useEffect(() => {
    loadTaskAndFeedback();
    return () => {
      loadSeqRef.current += 1;
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [loadTaskAndFeedback]);

  useEffect(() => {
    if (!task) return;
    const seedKey = `${task.id}:${outreachMode}:${outreachChannel}:${locale}`;
    if (outreachSeedKeyRef.current !== seedKey) {
      outreachSeedKeyRef.current = seedKey;
      const seeded = buildOutreachEmailDraft(task, outreachMode, locale, outreachChannel);
      setOutreachSubject(seeded.subject);
      setOutreachDraft(seeded.body);
      setOutreachQuotes([]);
      setOutreachModelUsed(null);
      setOutreachDegraded(false);
      setOutreachQuotaError(null);
    }
  }, [task, outreachMode, outreachChannel, locale]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showShareModal || showOnePagerModal) return;
      if (e.key === "Escape") {
        onClose();
        return;
      }
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }
      if (e.key === "ArrowLeft" && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === "ArrowRight" && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, onPrev, onNext, showShareModal, showOnePagerModal]);

  useEffect(() => {
    if (activeQuote && resumeTab === "full") {
      highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeQuote, resumeTab, mobilePane]);

  const handleRerun = async () => {
    if (!task || rerunning) return;
    const targetId = task.id;
    setRerunning(true);
    try {
      await rerunTask(targetId);
      refreshUser().catch(() => {});
      onFeedbackSaved();
      toast.success(t.rerunQueuedMsg);
      if (pollRef.current) clearInterval(pollRef.current);
      let attempts = 0;
      pollRef.current = setInterval(async () => {
        if (activeTaskIdRef.current !== targetId) {
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
          return;
        }
        attempts += 1;
        try {
          const latest = await getTaskDetail(targetId);
          if (activeTaskIdRef.current !== targetId) return;
          setTask(latest);
          if (latest.status === "SUCCEEDED" || latest.status === "FAILED" || attempts >= 40) {
            if (pollRef.current) {
              clearInterval(pollRef.current);
              pollRef.current = null;
            }
            setRerunning(false);
            setAdjustedScore(latest.final_score !== null ? String(latest.final_score) : "");
            if (latest.status === "SUCCEEDED") {
              toast.success(t.rerunDoneMsg);
              onFeedbackSaved();
            } else if (latest.status === "FAILED") {
              toast.error(latest.error_message || t.rerunFailedMsg);
              onFeedbackSaved();
            } else if (attempts >= 40) {
              toast.info(t.rerunTimeoutMsg);
            } else {
              onFeedbackSaved();
            }
          }
        } catch {
          if (attempts >= 40 && pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
            setRerunning(false);
          }
        }
      }, 2500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to re-evaluate candidate.");
      if (isQuotaExceededError(err)) {
        openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok");
      }
      setRerunning(false);
    }
  };

  const handleStageSelect = async (nextStage: PipelineStage) => {
    if (!task) return;
    const targetId = task.id;
    const prevStage = pipelineStage;
    setPipelineStage(nextStage);
    setSavingStage(true);
    try {
      await updateTaskStage(targetId, { pipeline_stage: nextStage, reviewer_notes: reviewerNotes });
      if (activeTaskIdRef.current !== targetId) return;
      setTask((prev) => (prev ? { ...prev, pipeline_stage: nextStage } : prev));
      toast.success(t.stageUpdatedMsg);
      onFeedbackSaved();
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      setPipelineStage(prevStage);
      toast.error(err instanceof Error ? err.message : "Failed to update stage.");
    } finally {
      if (activeTaskIdRef.current === targetId) setSavingStage(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!task) return;
    const targetId = task.id;
    setSavingStage(true);
    try {
      await updateTaskStage(targetId, { pipeline_stage: pipelineStage, reviewer_notes: reviewerNotes });
      if (activeTaskIdRef.current !== targetId) return;
      setTask((prev) => (prev ? { ...prev, reviewer_notes: reviewerNotes } : prev));
      toast.success(t.stageUpdatedMsg);
      onFeedbackSaved();
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      toast.error(err instanceof Error ? err.message : "Failed to save notes.");
    } finally {
      if (activeTaskIdRef.current === targetId) setSavingStage(false);
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !commentInput.trim() || postingComment) return;
    const targetId = task.id;
    setPostingComment(true);
    try {
      const created = await createTaskComment(targetId, commentInput.trim());
      if (activeTaskIdRef.current !== targetId) return;
      setComments((prev) => [...prev, created]);
      setCommentInput("");
      toast.success(t.commentsPostedMsg);
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      toast.error(err instanceof Error ? err.message : "Failed to post comment.");
    } finally {
      if (activeTaskIdRef.current === targetId) setPostingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!task) return;
    const targetId = task.id;
    try {
      await deleteTaskComment(targetId, commentId);
      if (activeTaskIdRef.current !== targetId) return;
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      toast.success(t.commentsDeletedMsg);
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      toast.error(err instanceof Error ? err.message : "Failed to delete comment.");
    }
  };

  const handleLocateQuote = (quote: string) => {
    setResumeTab("full");
    setMobilePane("resume");
    setActiveQuote(quote);
  };

  const handleCopyBrief = async () => {
    if (!task) return;
    const md = buildMarkdownBrief(task, copilotQuestions, locale, formatDimension, {
      high: t.severityHigh,
      medium: t.severityMedium,
    });
    try {
      await navigator.clipboard.writeText(md);
      toast.success(t.briefCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  const handleDownloadBrief = () => {
    if (!task) return;
    const md = buildMarkdownBrief(task, copilotQuestions, locale, formatDimension, {
      high: t.severityHigh,
      medium: t.severityMedium,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${task.filename.replace(/\.[^.]+$/, "")}-brief.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopyOutreach = async () => {
    const textToCopy =
      outreachChannel === "email" && outreachSubject.trim()
        ? `${locale === "zh" ? "主题" : "Subject"}: ${outreachSubject.trim()}\n\n${outreachDraft}`
        : outreachDraft;
    try {
      await navigator.clipboard.writeText(textToCopy);
      toast.success(t.outreachCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  const handleGenerateAiDraft = async () => {
    if (!task) return;
    const targetId = task.id;
    setOutreachLoading(true);
    setOutreachQuotaError(null);
    setOutreachDegraded(false);
    try {
      const res = await draftTaskMessage(targetId, {
        intent: outreachMode,
        channel: outreachChannel,
        locale,
        custom_context: outreachNote.trim() || undefined,
      });
      if (activeTaskIdRef.current !== targetId) return;
      setOutreachSubject(res.subject || "");
      setOutreachDraft(res.body);
      setOutreachQuotes(Array.isArray(res.grounded_quotes) ? res.grounded_quotes : []);
      setOutreachModelUsed(res.model_used || null);
      setOutreachDegraded(Boolean(res.degraded));
      toast.success(
        locale === "zh" ? "已生成基于证据的 AI 沟通话术" : "AI message draft generated"
      );
      refreshUser().catch(() => {});
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      const msg = err instanceof Error ? err.message : "Failed to draft message.";
      toast.error(msg);
      if (isQuotaExceededError(err)) {
        setOutreachQuotaError(msg);
      }
    } finally {
      if (activeTaskIdRef.current === targetId) setOutreachLoading(false);
    }
  };

  const handleAskCopilot = async (topicOverride?: string) => {
    if (!task) return;
    const targetId = task.id;
    const focus = (topicOverride ?? copilotFocus).trim();
    if (focus.length < 2) return;
    if (topicOverride) setCopilotFocus(topicOverride);
    setCopilotLoading(true);
    setCopilotQuotaError(null);
    setCopilotDegraded(false);
    try {
      const res = await askTaskCopilot(targetId, focus, locale);
      if (activeTaskIdRef.current !== targetId) return;
      setCopilotQuestions(res.questions || []);
      setCopilotDegraded(Boolean(res.degraded));
      refreshUser().catch(() => {});
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      const msg = err instanceof Error ? err.message : "Copilot request failed.";
      toast.error(msg);
      if (isQuotaExceededError(err)) {
        setCopilotQuotaError(msg);
      }
    } finally {
      if (activeTaskIdRef.current === targetId) setCopilotLoading(false);
    }
  };

  const handleSaveFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task) return;
    const targetId = task.id;
    const trimmedScore = adjustedScore.trim();
    const scoreNum = Number(trimmedScore);
    if (
      trimmedScore === "" ||
      Number.isNaN(scoreNum) ||
      scoreNum < 0 ||
      scoreNum > 100 ||
      reason.trim().length < 3
    ) {
      toast.error(t.validationFeedbackError);
      return;
    }
    setSavingFeedback(true);
    try {
      await submitTaskFeedback(targetId, scoreNum, reason.trim());
      if (activeTaskIdRef.current !== targetId) return;
      toast.success(t.feedbackSavedMsg);
      setReason("");
      onFeedbackSaved();
      const [updated, history] = await Promise.all([
        getTaskDetail(targetId),
        getTaskFeedback(targetId).catch(() => [] as TaskFeedbackItem[]),
      ]);
      if (activeTaskIdRef.current !== targetId) return;
      setTask(updated);
      setFeedbackHistory(history);
    } catch (err) {
      if (activeTaskIdRef.current !== targetId) return;
      toast.error(err instanceof Error ? err.message : "Failed to save calibration.");
    } finally {
      if (activeTaskIdRef.current === targetId) setSavingFeedback(false);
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

  const trace = (task?.checkpoint_state?.trace as AgentTrace | undefined) || null;
  const executionMode =
    trace?.execution_mode ||
    (typeof task?.checkpoint_state?.execution_mode === "string"
      ? task.checkpoint_state.execution_mode
      : undefined);
  const executionModeLabel =
    executionMode === "mock"
      ? t.modeMock
      : executionMode === "personal_byok"
        ? t.modePersonalByok
        : executionMode === "workspace_byok"
          ? t.modeWorkspaceByok
          : executionMode === "free"
            ? t.modeCloud
            : null;
  const isPdfFile = Boolean(task?.filename.toLowerCase().endsWith(".pdf"));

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
      repos?: Array<{ name?: string; stars?: number; language?: string; url?: string }>;
    }>;
    repos?: Array<{
      name?: string;
      full_name?: string;
      stars?: number;
      stargazers_count?: number;
      language?: string;
      html_url?: string;
      is_fork?: boolean;
      owner_commit_ratio?: number | null;
      authorship_risk?: string;
      hygiene?: {
        has_tests?: boolean;
        has_ci?: boolean;
        has_docker?: boolean;
        has_readme?: boolean;
      };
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
      role="dialog"
      aria-modal="true"
      aria-label={task?.filename || t.drawerTabAssessment}
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-6xl flex-col border-l border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#09090B]"
      >
        {/* Header with Prev/Next + Re-evaluate + Export */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-black/[0.08] px-4 py-3 sm:px-6 sm:py-4 dark:border-white/[0.1]">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            {(onPrev || onNext) && (
              <div className="inline-flex shrink-0 items-center rounded-lg border border-black/[0.08] bg-[#F4F4F5] p-0.5 dark:border-white/[0.12] dark:bg-[#18181B]">
                <button
                  type="button"
                  disabled={!onPrev}
                  onClick={onPrev}
                  title={`${t.prevCandidateBtn} (←)`}
                  aria-label={t.prevCandidateBtn}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#09090B] transition hover:bg-white disabled:opacity-35 dark:text-[#FAFAFA] dark:hover:bg-white/[0.1]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                {currentIndex !== undefined && totalCount !== undefined && (
                  <span className="tabular-nums px-1.5 text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                    {currentIndex + 1}/{totalCount}
                  </span>
                )}
                <button
                  type="button"
                  disabled={!onNext}
                  onClick={onNext}
                  title={`${t.nextCandidateBtn} (→)`}
                  aria-label={t.nextCandidateBtn}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#09090B] transition hover:bg-white disabled:opacity-35 dark:text-[#FAFAFA] dark:hover:bg-white/[0.1]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}

            <div className="min-w-0">
              <h2 className="truncate text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                {task ? task.filename : error ? t.drawerLoadFailed : t.drawerLoading}
              </h2>
              {task && (
                <p className="truncate tabular-nums text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                  {t.drawerSummary(
                    task.final_score !== null ? task.final_score.toFixed(1) : "-",
                    formatTier(task.model_tier_used),
                    task.token_usage.toLocaleString(),
                    task.latency_ms
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {task && (
              <>
                <button
                  type="button"
                  onClick={() => setShowOnePagerModal(true)}
                  aria-label={locale === "zh" ? "推荐一页纸" : "One-Pager"}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-accent)]/35 bg-[var(--hp-accent-soft)] px-2.5 sm:px-3 text-[13px] leading-[1.4] font-medium text-[var(--hp-accent)] transition hover:opacity-90"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {locale === "zh" ? "推荐一页纸" : "One-Pager"}
                  </span>
                </button>
                {canWrite && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowShareModal(true)}
                      aria-label={t.shareBtn}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 sm:px-3 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{t.shareBtn}</span>
                    </button>
                    <button
                      type="button"
                      disabled={rerunning}
                      onClick={handleRerun}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-2.5 sm:px-3 text-[13px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                    >
                      <RotateCcw className={`h-3.5 w-3.5 ${rerunning ? "animate-spin" : ""}`} />
                      <span>{rerunning ? t.rerunningBtn : t.rerunBtn}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleCopyBrief}
                  aria-label={t.copyBriefBtn}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 sm:px-3 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t.copyBriefBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadBrief}
                  aria-label={t.downloadBriefBtn}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 sm:px-3 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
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
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B] dark:border-white/[0.12] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06] dark:hover:text-[#FAFAFA]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--hp-text-secondary)]" />
          </div>
        ) : error || !task ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 sm:p-8 text-center">
            <AlertTriangle className="h-8 w-8 text-rose-500" />
            <p className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.drawerLoadFailed}
            </p>
            <p className="max-w-md text-[14px] leading-[1.5] text-rose-600 dark:text-rose-400">
              {error}
            </p>
            <button
              type="button"
              onClick={loadTaskAndFeedback}
              className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t.retryBtn}</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-12">
            {/* Mobile (< lg) Single-Pane 4-Tab Switcher */}
            <div className="flex items-center justify-between gap-2 border-b border-black/[0.08] px-4 py-2 lg:hidden dark:border-white/[0.1]">
              <div className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg bg-[#F4F4F5] p-1 dark:bg-[#18181B]">
                {(
                  [
                    { key: "assessment", label: t.drawerTabAssessment, icon: FileText },
                    { key: "resume", label: t.drawerTabResume, icon: Search },
                    { key: "trace", label: t.drawerTabTrace, icon: GitBranch },
                    { key: "copilot", label: t.drawerTabCopilot, icon: MessageSquare },
                    {
                      key: "scorecard",
                      label: locale === "zh" ? "评分卡" : "Scorecard",
                      icon: ClipboardCheck,
                    },
                  ] as const
                ).map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setMobilePane(key);
                      if (key !== "resume") setRightTab(key);
                    }}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                      mobilePane === key
                        ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <span className="shrink-0 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                {formatStage(task.status)}
              </span>
            </div>

            {/* Left Pane: PDF / Full Resume / Parsed Sections */}
            <div
              className={
                mobilePane === "resume"
                  ? "flex flex-1 flex-col overflow-hidden bg-[#F4F4F5]/70 dark:bg-[#111113] lg:col-span-5 lg:border-r lg:border-black/[0.08] dark:lg:border-white/[0.1]"
                  : "hidden lg:col-span-5 lg:flex lg:flex-col lg:overflow-hidden lg:border-r lg:border-black/[0.08] lg:bg-[#F4F4F5]/70 dark:lg:border-white/[0.1] dark:lg:bg-[#111113]"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-4 py-2.5 dark:border-white/[0.08]">
                <div className="inline-flex rounded-lg bg-black/[0.05] p-0.5 dark:bg-white/[0.08]">
                  {isPdfFile && !task.blind_masked && (
                    <button
                      type="button"
                      onClick={() => setResumeTab("pdf")}
                      className={`rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                        resumeTab === "pdf"
                          ? "bg-white text-[#09090B] shadow-sm dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          : "text-[var(--hp-text-secondary)]"
                      }`}
                    >
                      {t.tabPdfPreview}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setResumeTab("full")}
                    className={`rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                      resumeTab === "full"
                        ? "bg-white text-[#09090B] shadow-sm dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        : "text-[var(--hp-text-secondary)]"
                    }`}
                  >
                    {t.tabFullResume}
                  </button>
                  <button
                    type="button"
                    onClick={() => setResumeTab("sections")}
                    className={`rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                      resumeTab === "sections"
                        ? "bg-white text-[#09090B] shadow-sm dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        : "text-[var(--hp-text-secondary)]"
                    }`}
                  >
                    {t.tabParsedSections}
                  </button>
                </div>

                {activeQuote && (
                  <button
                    type="button"
                    onClick={() => setActiveQuote(null)}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2.5 py-0.5 text-[13px] leading-[1.4] font-medium text-amber-800 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-300"
                  >
                    <span>{t.clearHighlightBtn}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}

                {resumeTab === "pdf" && isPdfFile && pdfResourceToken && (
                  <a
                    href={taskFileUrl(task.id, pdfResourceToken)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                  >
                    <span>{t.openPdfNewTab}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-4">
                {resumeTab === "pdf" && isPdfFile ? (
                  <div className="space-y-2.5">
                    {pdfResourceToken ? (
                      <iframe
                        title={task.filename}
                        src={taskFileUrl(task.id, pdfResourceToken)}
                        className="h-[68vh] w-full rounded-xl border border-black/[0.08] bg-white dark:border-white/[0.1]"
                      />
                    ) : pdfTokenError ? (
                      <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-xl border border-black/[0.08] bg-white px-4 text-center dark:border-white/[0.1] dark:bg-[#18181B]">
                        <p className="text-[13px] text-[var(--hp-text-secondary)]">
                          {t.pdfLoadErrorMsg}
                        </p>
                        <button
                          type="button"
                          onClick={() => setResumeTab("full")}
                          className="rounded-lg bg-[#09090B] px-3 py-1 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        >
                          {t.tabFullResume}
                        </button>
                      </div>
                    ) : (
                      <div className="flex h-40 items-center justify-center rounded-xl border border-black/[0.08] bg-white dark:border-white/[0.1] dark:bg-[#18181B]">
                        <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-text-secondary)]" />
                      </div>
                    )}
                    <p className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                      {t.pdfFallbackHint}
                    </p>
                  </div>
                ) : resumeTab === "full" ? (
                  <pre className="whitespace-pre-wrap rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 font-sans text-[14px] leading-[1.75] text-[var(--hp-text-primary)]">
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
                  <div className="rounded-xl border border-black/[0.06] bg-white p-6 text-center text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.08] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                    {t.noParsedSections}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {sectionEntries.map(({ key, val }) => (
                      <div
                        key={key}
                        className="rounded-xl border border-black/[0.06] bg-white p-4 dark:border-white/[0.08] dark:bg-[#18181B]"
                      >
                        <div className="mb-2 text-[13px] leading-[1.4] font-semibold uppercase tracking-wider text-[var(--hp-text-secondary)]">
                          {t.sectionLabels[key] || key}
                        </div>
                        {Array.isArray(val) ? (
                          <div className="flex flex-wrap gap-1.5">
                            {val.map((s, idx) => (
                              <span
                                key={idx}
                                className="rounded-md bg-[#F4F4F5] px-2.5 py-0.5 text-[13px] leading-[1.4] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                              >
                                {String(s)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="whitespace-pre-wrap text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
                            {String(val)}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right Pane: 3-Tab Scannable Report */}
            <div
              className={
                mobilePane === "resume"
                  ? "hidden lg:col-span-7 lg:flex lg:flex-col lg:overflow-hidden"
                  : "flex flex-1 flex-col overflow-hidden lg:col-span-7"
              }
            >
              <div className="hidden items-center justify-between gap-2 border-b border-[var(--hp-border-subtle)] px-6 lg:flex">
                <div className="flex items-center gap-6">
                  {(
                    [
                      { key: "assessment", label: t.drawerTabAssessment, icon: FileText },
                      { key: "trace", label: t.drawerTabTrace, icon: GitBranch },
                      { key: "copilot", label: t.drawerTabCopilot, icon: MessageSquare },
                      {
                        key: "scorecard",
                        label: locale === "zh" ? "评分卡" : "Scorecard",
                        icon: ClipboardCheck,
                      },
                    ] as const
                  ).map(({ key, label, icon: Icon }) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setRightTab(key);
                        setMobilePane(key);
                      }}
                      className={`inline-flex items-center gap-1.5 border-b-2 py-3 text-[13px] leading-[1.4] transition ${
                        rightTab === key
                          ? "border-[var(--hp-accent)] font-semibold text-[var(--hp-text-primary)]"
                          : "border-transparent font-medium text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                <span className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                  {formatStage(task.status)}
                </span>
              </div>

              <div className="flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
                {rightTab === "assessment" && (
                  <>
                    {isDegraded && (
                      <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-[14px] leading-[1.5] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <div>
                          <div className="font-semibold">{t.degradedBannerTitle}</div>
                          <p className="mt-0.5 text-[13px] leading-[1.4] opacity-90">
                            {t.degradedBannerDesc}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Unified Candidate Profile & Cooldown Alert (#21) */}
                    {task.candidate_profile_id && (
                      <div
                        className={`space-y-3 rounded-xl border p-4 ${
                          task.profile_flag === "DO_NOT_HIRE"
                            ? "border-[var(--hp-danger-fg)]/35 bg-[var(--hp-danger-bg)]"
                            : task.cooldown_active
                              ? "border-[var(--hp-warn-fg)]/35 bg-[var(--hp-warn-bg)]"
                              : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)]"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-[13px]">
                            {task.profile_flag === "DO_NOT_HIRE" ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 font-semibold text-[var(--hp-danger-fg)]">
                                <Ban className="h-3.5 w-3.5" />
                                <span>{locale === "zh" ? "勿再联系（DO NOT HIRE）" : "Do Not Hire"}</span>
                              </span>
                            ) : task.profile_flag === "STARRED" ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 font-semibold text-[var(--hp-accent)]">
                                <Star className="h-3.5 w-3.5" />
                                <span>{locale === "zh" ? "星标高潜储备" : "Starred Talent"}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 font-semibold text-[var(--hp-text-primary)]">
                                <History className="h-3.5 w-3.5 text-[var(--hp-accent)]" />
                                <span>{locale === "zh" ? "统一候选人档案" : "Unified Profile"}</span>
                              </span>
                            )}
                            {task.cooldown_active && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-warn-bg)] px-2 py-0.5 font-medium text-[var(--hp-warn-fg)]">
                                <Clock className="h-3.5 w-3.5" />
                                <span>
                                  {locale === "zh" ? "冷却期预警" : "Cooldown Active"}
                                </span>
                              </span>
                            )}
                            {(task.prior_applications_count ?? 0) > 0 && (
                              <span className="tabular-nums text-[var(--hp-text-secondary)]">
                                {locale === "zh"
                                  ? `历史投递 ${task.prior_applications_count} 次`
                                  : `${task.prior_applications_count} prior application(s)`}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {canWrite && (
                              <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-0.5">
                                {(
                                  [
                                    { id: "NORMAL", zh: "常规", en: "Normal" },
                                    { id: "STARRED", zh: "星标", en: "Star" },
                                    { id: "DO_NOT_HIRE", zh: "勿录用", en: "DNH" },
                                  ] as Array<{ id: ProfileStatusFlag; zh: string; en: string }>
                                ).map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={updatingProfileFlag}
                                    onClick={async () => {
                                      if (!task.candidate_profile_id) return;
                                      setUpdatingProfileFlag(true);
                                      try {
                                        const updated = await updateCandidateProfile(
                                          task.candidate_profile_id,
                                          { status_flag: opt.id }
                                        );
                                        setTask((prev) =>
                                          prev ? { ...prev, profile_flag: updated.status_flag } : prev
                                        );
                                        setProfileDetail(updated);
                                        toast.success(
                                          locale === "zh"
                                            ? "已更新候选人档案标记"
                                            : "Updated profile status"
                                        );
                                        onFeedbackSaved();
                                      } catch (err) {
                                        toast.error(
                                          err instanceof Error
                                            ? err.message
                                            : locale === "zh"
                                              ? "更新失败"
                                              : "Update failed"
                                        );
                                      } finally {
                                        setUpdatingProfileFlag(false);
                                      }
                                    }}
                                    className={`rounded-md px-2 py-0.5 text-[13px] font-medium transition ${
                                      (task.profile_flag || "NORMAL") === opt.id
                                        ? opt.id === "DO_NOT_HIRE"
                                          ? "bg-[var(--hp-danger-fg)] text-white"
                                          : opt.id === "STARRED"
                                            ? "bg-[var(--hp-accent)] text-white"
                                            : "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                                        : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                                    }`}
                                  >
                                    {locale === "zh" ? opt.zh : opt.en}
                                  </button>
                                ))}
                              </div>
                            )}

                            <button
                              type="button"
                              onClick={async () => {
                                const next = !showProfileTimeline;
                                setShowProfileTimeline(next);
                                if (next && !profileDetail && task.candidate_profile_id) {
                                  setLoadingProfile(true);
                                  try {
                                    const res = await getCandidateProfile(task.candidate_profile_id);
                                    setProfileDetail(res);
                                  } catch (err) {
                                    toast.error(
                                      err instanceof Error
                                        ? err.message
                                        : locale === "zh"
                                          ? "加载档案失败"
                                          : "Failed to load profile"
                                    );
                                  } finally {
                                    setLoadingProfile(false);
                                  }
                                }
                              }}
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2.5 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)]"
                            >
                              <History className="h-3.5 w-3.5" />
                              <span>
                                {locale === "zh" ? "历史投递档案" : "Timeline"}
                              </span>
                            </button>
                          </div>
                        </div>

                        {showProfileTimeline && (
                          <div className="space-y-2 border-t border-[var(--hp-border-subtle)] pt-2.5">
                            {loadingProfile ? (
                              <div className="flex items-center gap-2 text-[13px] text-[var(--hp-text-secondary)]">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>{locale === "zh" ? "正在加载档案时间线..." : "Loading timeline..."}</span>
                              </div>
                            ) : profileDetail ? (
                              <div className="space-y-1.5">
                                {profileDetail.timeline.map((row) => (
                                  <div
                                    key={row.task_id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2 text-[13px]"
                                  >
                                    <div className="min-w-0">
                                      <span className="font-medium text-[var(--hp-text-primary)]">
                                        {row.job_title}
                                      </span>
                                      <span className="ml-2 text-[var(--hp-text-tertiary)]">
                                        {formatPipelineStage(row.pipeline_stage)}
                                        {row.scorecard_count > 0
                                          ? ` · ${row.scorecard_count} ${locale === "zh" ? "轮面评" : "sc"}${row.latest_verdict ? ` (${row.latest_verdict})` : ""}`
                                          : ""}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2 tabular-nums">
                                      <span className="font-semibold text-[var(--hp-text-primary)]">
                                        {row.final_score !== null ? row.final_score.toFixed(1) : "-"}
                                      </span>
                                      <span className="text-[var(--hp-text-tertiary)]">
                                        {new Date(row.created_at).toLocaleDateString(
                                          locale === "zh" ? "zh-CN" : "en-US"
                                        )}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        )}
                      </div>
                    )}

                    {/* ATS Stage + Interviewer Notes */}
                    <div className="space-y-3 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                        {t.atsStageNotesTitle}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {PIPELINE_STAGES.map((stg) => (
                          <button
                            key={stg}
                            type="button"
                            disabled={savingStage || !canWrite}
                            onClick={() => handleStageSelect(stg)}
                            className={`rounded-lg px-3 py-1 text-[13px] leading-[1.4] font-medium transition disabled:opacity-60 ${
                              pipelineStage === stg
                                ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                                : "border border-black/[0.08] bg-white text-[#71717A] hover:text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                            }`}
                          >
                            {formatPipelineStage(stg)}
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          disabled={!canWrite}
                          value={reviewerNotes}
                          onChange={(e) => setReviewerNotes(e.target.value)}
                          placeholder={t.reviewerNotesPlaceholder}
                          className="h-9 min-w-0 flex-1 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] disabled:opacity-60 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                        />
                        {canWrite && (
                          <button
                            type="button"
                            disabled={savingStage}
                            onClick={handleSaveNotes}
                            className="inline-flex h-9 shrink-0 items-center rounded-lg bg-[#09090B] px-4 text-[13px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                          >
                            {t.saveNotesBtn}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Sub-scores */}
                    {task.sub_scores && typeof task.sub_scores === "object" && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {Object.entries(task.sub_scores).map(([k, v]) => {
                          const num = Number(v);
                          return (
                            <div
                              key={k}
                              className="rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]"
                            >
                              <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                                {formatDimension(k)}
                              </div>
                              <div className="tabular-nums mt-1 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--hp-text-primary)]">
                                {Number.isFinite(num) ? num.toFixed(1) : "-"}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Anti-Inflation Warnings */}
                    {inflationFlags.length > 0 && (
                      <div className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50/80 p-4 dark:border-rose-900/50 dark:bg-rose-950/25">
                        <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-rose-800 dark:text-rose-300">
                          <AlertTriangle className="h-4 w-4" />
                          <span>{t.inflationWarningsTitle(inflationFlags.length)}</span>
                        </div>
                        {inflationFlags.map((flag, i) => {
                          const sev = (flag?.severity ?? "medium").toLowerCase();
                          const sevLabel = sev === "high" ? t.severityHigh : t.severityMedium;
                          return (
                            <div
                              key={i}
                              className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-200"
                            >
                              • <strong>[{sevLabel}]</strong>{" "}
                              {flag?.reason || flag?.matched || t.defaultFlagReason}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Clickable Evidence Quotes */}
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <Quote className="h-4 w-4 text-[var(--hp-text-primary)]" />
                          <span>{t.evidenceChainTitle}</span>
                        </div>
                        <span className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          {t.evidenceClickHint}
                        </span>
                      </div>

                      <div className="space-y-2.5">
                        {evidenceQuotes.map((eq, idx) => {
                          const isSelected = activeQuote === eq?.quote;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => eq?.quote && handleLocateQuote(eq.quote)}
                              className={`w-full rounded-xl border p-4 text-left transition ${
                                isSelected
                                  ? "border-amber-400 bg-amber-50/70 dark:border-amber-600 dark:bg-amber-950/30"
                                  : "border-black/[0.08] bg-white hover:border-black/20 dark:border-white/[0.1] dark:bg-[#111113] dark:hover:border-white/25"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                                <span className="inline-flex items-center gap-1.5">
                                  <Search className="h-3 w-3" />
                                  {formatDimension(eq?.dimension)}
                                </span>
                                {eq?.verified_in_resume === true ? (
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
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Reverse Candidate-to-Job Matching (Issue #16) */}
                    <RoleMatchPanel taskId={task.id} canWrite={canWrite} autoLoad={false} />

                    {/* Structured GitHub Verification (Engineering roles or when GitHub URLs present) */}
                    {(
                      !task.job_family ||
                      task.job_family === "engineering" ||
                      (Array.isArray(githubReport.repos) && githubReport.repos.length > 0) ||
                      (Array.isArray(githubReport.profiles) && githubReport.profiles.length > 0)
                    ) && (
                    <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <Github className="h-4 w-4" />
                          <span>{t.githubMcpTitle}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowRawGithub((prev) => !prev)}
                          className="inline-flex items-center gap-1 text-[13px] leading-[1.4] font-medium text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                        >
                          <span>{t.githubRawJson}</span>
                          {showRawGithub ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      <div className="mt-2 text-[14px] leading-[1.5] text-[var(--hp-text-secondary)]">
                        {githubReport.status === "live_verified" ? (
                          <div className="space-y-2">
                            <div className="text-emerald-700 dark:text-emerald-400">
                              {t.githubVerifiedLive}
                            </div>
                            {Array.isArray(githubReport.profiles) &&
                              githubReport.profiles.map((prof, idx) => (
                                <div
                                  key={idx}
                                  className="flex flex-wrap items-center gap-4 rounded-lg bg-[#F4F4F5] px-3.5 py-2 text-[13px] leading-[1.4] dark:bg-[#18181B]"
                                >
                                  <span className="font-semibold text-[var(--hp-text-primary)]">
                                    @{prof.username}
                                  </span>
                                  <span className="tabular-nums">
                                    {t.githubOriginalRepos}: {prof.original_repos ?? 0}
                                  </span>
                                  <span className="tabular-nums">
                                    {t.githubStars}: {prof.total_original_stars ?? 0}
                                  </span>
                                </div>
                              ))}
                            {Array.isArray(githubReport.repos) && githubReport.repos.length > 0 && (
                              <div className="space-y-2">
                                {githubReport.repos.map((r, idx) => {
                                  const risk = String(r.authorship_risk || "").toLowerCase();
                                  const ratioPct =
                                    typeof r.owner_commit_ratio === "number"
                                      ? Math.round(r.owner_commit_ratio * 100)
                                      : null;
                                  return (
                                    <div
                                      key={idx}
                                      className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 py-2 text-[13px]"
                                    >
                                      <span className="font-semibold text-[var(--hp-text-primary)]">
                                        {r.full_name || r.name || "repo"}
                                      </span>
                                      <span className="text-[var(--hp-text-secondary)]">
                                        ★ {r.stargazers_count ?? r.stars ?? 0}
                                      </span>
                                      {r.is_fork && (
                                        <span className="rounded-full bg-[var(--hp-warn-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-warn-fg)]">
                                          Fork
                                        </span>
                                      )}
                                      {ratioPct !== null && (
                                        <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                                          Owner {ratioPct}%
                                        </span>
                                      )}
                                      {risk && (
                                        <span
                                          className={`rounded-full px-2 py-0.5 text-[13px] font-medium uppercase ${
                                            risk === "high"
                                              ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                                              : risk === "medium"
                                                ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                                                : "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                                          }`}
                                        >
                                          {risk} risk
                                        </span>
                                      )}
                                      {r.hygiene?.has_tests && (
                                        <span className="rounded bg-[var(--hp-accent-soft)] px-1.5 py-0.5 text-[13px] text-[var(--hp-accent)]">
                                          Tests
                                        </span>
                                      )}
                                      {r.hygiene?.has_ci && (
                                        <span className="rounded bg-[var(--hp-accent-soft)] px-1.5 py-0.5 text-[13px] text-[var(--hp-accent)]">
                                          CI
                                        </span>
                                      )}
                                      {r.hygiene?.has_docker && (
                                        <span className="rounded bg-[var(--hp-accent-soft)] px-1.5 py-0.5 text-[13px] text-[var(--hp-accent)]">
                                          Docker
                                        </span>
                                      )}
                                      {r.hygiene?.has_readme && (
                                        <span className="rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                                          README
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        ) : githubReport.status === "mock_verified" ? (
                          <div className="space-y-2">
                            <div className="font-medium text-[var(--hp-text-primary)]">
                              {t.githubMockMode}
                            </div>
                            {Array.isArray(githubReport.urls_detected) && (
                              <div className="flex flex-wrap gap-1.5">
                                {githubReport.urls_detected.map((u) => (
                                  <span
                                    key={u}
                                    className="rounded-md bg-[#F4F4F5] px-3 py-0.5 text-[13px] leading-[1.4] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                                  >
                                    {u}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : githubReport.status === "unverified" ||
                          (Array.isArray(githubReport.urls_detected) &&
                            githubReport.urls_detected.length > 0) ? (
                          <div className="space-y-2">
                            <div className="text-amber-700 dark:text-amber-400">
                              {t.githubUnverified}
                            </div>
                            {Array.isArray(githubReport.urls_detected) && (
                              <div className="flex flex-wrap gap-1.5">
                                {githubReport.urls_detected.map((u) => (
                                  <span
                                    key={u}
                                    className="rounded-md bg-[#F4F4F5] px-3 py-0.5 text-[13px] leading-[1.4] text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]"
                                  >
                                    {u}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span>{t.githubNotProvided}</span>
                        )}
                      </div>

                      {showRawGithub && (
                        <pre className="mt-3 overflow-x-auto rounded-lg bg-[var(--hp-bg-subtle)] p-3 font-mono text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                          {JSON.stringify(task.github_verification || { verified: false }, null, 2)}
                        </pre>
                      )}
                    </div>
                    )}

                    {/* Calibration History & Form */}
                    {feedbackHistory.length > 0 && (
                      <div className="space-y-2.5 rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                        <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          <History className="h-4 w-4 text-[var(--hp-text-secondary)]" />
                          <span>{t.calibrationHistoryTitle(feedbackHistory.length)}</span>
                        </div>
                        <div className="space-y-2">
                          {feedbackHistory.map((item) => (
                            <div
                              key={item.id}
                              className="rounded-lg bg-[#F4F4F5]/70 px-3.5 py-2.5 dark:bg-[#18181B]"
                            >
                              <div className="flex items-center justify-between gap-2 text-[13px] leading-[1.4]">
                                <span className="tabular-nums font-semibold text-[var(--hp-text-primary)]">
                                  {item.original_score.toFixed(1)} → {item.adjusted_score.toFixed(1)}
                                </span>
                                <span className="text-[var(--hp-text-secondary)]">
                                  {t.roleLabels[item.role_category] || item.role_category} ·{" "}
                                  {new Date(item.created_at).toLocaleString(
                                    locale === "zh" ? "zh-CN" : "en-US"
                                  )}
                                </span>
                              </div>
                              <p className="mt-1 text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
                                {item.reason}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Team Collaborative Review Comments */}
                    <div className="space-y-3 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <MessageSquare className="h-4 w-4 text-[var(--hp-text-primary)]" />
                          <span>{t.commentsTitle}</span>
                        </div>
                        <span className="tabular-nums text-[13px] text-[var(--hp-text-secondary)]">
                          {comments.length}
                        </span>
                      </div>

                      {comments.length === 0 ? (
                        <p className="text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                          {t.commentsEmpty}
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {comments.map((c) => {
                            const canDeleteComment =
                              canWrite && (c.author_id === user?.id || activeRole === "owner");
                            return (
                              <div
                                key={c.id}
                                className="flex items-start justify-between gap-2 rounded-lg bg-[#F4F4F5]/75 px-3.5 py-2.5 dark:bg-[#18181B]"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-2 text-[13px] leading-[1.4]">
                                    <span className="font-semibold text-[var(--hp-text-primary)]">
                                      {c.author_name}
                                    </span>
                                    <span className="text-[var(--hp-text-secondary)]">
                                      {new Date(c.created_at).toLocaleString(
                                        locale === "zh" ? "zh-CN" : "en-US"
                                      )}
                                    </span>
                                  </div>
                                  <p className="whitespace-pre-wrap text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
                                    {c.content}
                                  </p>
                                </div>
                                {canDeleteComment && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteComment(c.id)}
                                    aria-label={t.deleteBtn}
                                    className="shrink-0 rounded-lg p-1 text-[#71717A] hover:bg-rose-50 hover:text-rose-600 dark:text-[#A1A1AA] dark:hover:bg-rose-950/30"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {canWrite && (
                        <form onSubmit={handlePostComment} className="flex flex-wrap gap-2 pt-1">
                          <input
                            type="text"
                            maxLength={2000}
                            value={commentInput}
                            onChange={(e) => setCommentInput(e.target.value)}
                            placeholder={t.commentsPlaceholder}
                            className="h-9 min-w-0 flex-1 rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                          />
                          <button
                            type="submit"
                            disabled={postingComment || !commentInput.trim()}
                            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[13px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                          >
                            {postingComment && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{t.commentsPostBtn}</span>
                          </button>
                        </form>
                      )}
                    </div>

                    {canWrite && (
                    <form
                      onSubmit={handleSaveFeedback}
                      className="space-y-3 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]"
                    >
                      <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                        <Brain className="h-4 w-4 text-[var(--hp-text-primary)]" />
                        <span>{t.calibrationFormTitle}</span>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-4">
                        <div>
                          <label className="mb-1 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                            {t.labelCalibratedScore}
                          </label>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            max="100"
                            value={adjustedScore}
                            onChange={(e) => setAdjustedScore(e.target.value)}
                            className="tabular-nums h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <label className="mb-1 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                            {t.labelCalibrationReason}
                          </label>
                          <input
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder={t.placeholderCalibrationReason}
                            className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingFeedback}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                        >
                          {savingFeedback && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>{t.saveToMemoryBtn}</span>
                        </button>
                      </div>
                    </form>
                    )}
                  </>
                )}

                {rightTab === "trace" && (
                  <div className="space-y-4">
                    {!trace && (
                      <div className="rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#111113] dark:text-[#A1A1AA]">
                        {t.traceLegacyHint}
                      </div>
                    )}

                    {/* Node 1: Planner */}
                    <div className="rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          {t.traceStepPlanner}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {executionModeLabel && (
                            <span className="rounded-md border border-black/[0.08] bg-[#F4F4F5] px-2 py-0.5 text-[13px] leading-[1.4] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]">
                              {executionModeLabel}
                            </span>
                          )}
                          <span className="rounded-md bg-[#F4F4F5] px-2.5 py-0.5 text-[13px] leading-[1.4] font-medium text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]">
                            {trace?.planner_cached ? t.traceCachedTag : t.traceGeneratedTag}
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-3 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                        <span>
                          {t.roleCategoryLabel}:{" "}
                          <strong className="text-[var(--hp-text-primary)]">
                            {trace?.role_category
                              ? t.roleLabels[trace.role_category] || trace.role_category
                              : "-"}
                          </strong>
                        </span>
                        <span>
                          {t.kpiCacheHitRate}:{" "}
                          <strong className="text-[var(--hp-text-primary)]">
                            {task.checkpoint_state?.cache_hit ? t.traceCacheHit : t.traceCacheMiss}
                          </strong>
                        </span>
                      </div>
                    </div>

                    {/* Node 2: Hybrid RAG + Memory */}
                    <div className="space-y-3 rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div className="flex items-center justify-between">
                        <span className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          {t.traceStepRag}
                        </span>
                        <span className="tabular-nums text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          {trace?.rag_hits?.length ??
                            Number(task.checkpoint_state?.rag_benchmarks_used ?? 0)}{" "}
                          {t.traceHitsSuffix}
                        </span>
                      </div>

                      {trace && trace.rag_hits && trace.rag_hits.length > 0 ? (
                        <div className="space-y-2">
                          {trace.rag_hits.map((hit, idx) => (
                            <div
                              key={idx}
                              className="rounded-lg border border-black/[0.06] bg-[#F4F4F5]/70 p-3 dark:border-white/[0.08] dark:bg-[#18181B]"
                            >
                              <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[13px] leading-[1.4]">
                                <div className="flex items-center gap-2">
                                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-[#09090B] font-bold text-white dark:bg-[#FAFAFA] dark:text-[#09090B]">
                                    {hit.tier_label}
                                  </span>
                                  <span className="text-[var(--hp-text-secondary)]">
                                    {t.roleLabels[hit.role_category] || hit.role_category} ·{" "}
                                    {t.sectionLabels[hit.section_type] || hit.section_type}
                                  </span>
                                </div>
                                <span className="tabular-nums text-[var(--hp-text-primary)]">
                                  RRF {hit.rrf_score.toFixed(4)}
                                  {hit.rerank_score !== null
                                    ? ` · Rerank ${hit.rerank_score.toFixed(2)}`
                                    : ""}
                                </span>
                              </div>
                              <p className="text-[13px] leading-[1.5] text-[var(--hp-text-primary)]">
                                {hit.snippet}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                          {t.traceNoHits}
                        </p>
                      )}

                      <div className="border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                        <div className="mb-1.5 text-[13px] leading-[1.4] font-semibold text-[var(--hp-text-secondary)]">
                          {t.traceMemoryInjected}
                        </div>
                        {trace?.memory_hints && trace.memory_hints.length > 0 ? (
                          <ul className="space-y-1 text-[13px] leading-[1.5] text-[var(--hp-text-primary)]">
                            {trace.memory_hints.map((hint, idx) => (
                              <li key={idx}>• {hint}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                            {t.traceNoMemory}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Node 3 & 4: Verifier + Reflector */}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                        <div className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          {t.traceStepVerifier}
                        </div>
                        <p className="mt-1.5 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          status: {trace?.github_status || githubReport.status || "-"}
                        </p>
                      </div>
                      <div className="rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                        <div className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          {t.traceStepReflector}
                        </div>
                        <p className="mt-1.5 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          {formatTier(trace?.model_tier_used || task.model_tier_used)} ·{" "}
                          {t.traceLoopsLabel}:{" "}
                          {trace?.reflection_loops ??
                            Number(task.checkpoint_state?.reflection_loops ?? 0)}
                        </p>
                      </div>
                    </div>

                    {/* Timings Breakdown */}
                    {trace?.timings_ms && (
                      <div className="space-y-3 rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#111113]">
                        <div className="flex items-center justify-between text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          <span>{t.traceTimingsTitle}</span>
                          <span className="tabular-nums text-[13px] text-[var(--hp-text-secondary)]">
                            {trace.timings_ms.total ?? task.latency_ms} {t.traceMsTotalSuffix}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                          {(
                            [
                              [t.traceParseLabel, trace.timings_ms.parse ?? 0],
                              [t.traceRagLabel, trace.timings_ms.rag ?? 0],
                              [t.tracePlannerLabel, trace.timings_ms.planner ?? 0],
                              [t.traceGraphLabel, trace.timings_ms.agent_graph ?? 0],
                            ] as Array<[string, number]>
                          ).map(([label, ms]) => (
                            <div
                              key={label}
                              className="rounded-lg bg-[#F4F4F5]/80 px-3 py-2 dark:bg-[#18181B]"
                            >
                              <div className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                                {label}
                              </div>
                              <div className="tabular-nums text-[14px] font-semibold text-[var(--hp-text-primary)]">
                                {ms}ms
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {rightTab === "copilot" && (
                  <>
                    {/* Baseline Interview Questions */}
                    {interviewQuestions.length > 0 && (
                      <div className="space-y-2.5 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <HelpCircle className="h-4 w-4 text-[var(--hp-text-secondary)]" />
                          <span>{t.interviewQuestionsTitle}</span>
                        </div>
                        <ol className="list-decimal space-y-2 pl-5 text-[14px] leading-[1.5] text-[var(--hp-text-primary)]">
                          {interviewQuestions.map((q, idx) => (
                            <li key={idx}>{q}</li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {/* Interactive Interview Copilot */}
                    <div className="space-y-3.5 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div>
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <MessageSquarePlus className="h-4 w-4 text-[var(--hp-text-primary)]" />
                          <span>{t.copilotTitle}</span>
                        </div>
                        <p className="mt-1 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                          {t.copilotSubtitle}
                        </p>
                      </div>

                      {!canWrite && copilotQuestions.length === 0 && (
                        <p className="rounded-lg bg-[#F4F4F5]/70 px-3.5 py-2.5 text-[13px] leading-[1.45] text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                          {t.viewerReadOnlyHint}
                        </p>
                      )}

                      {canWrite && (
                      <div className="flex flex-wrap gap-1.5">
                        {t.copilotChips.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => handleAskCopilot(chip)}
                            disabled={copilotLoading}
                            className="rounded-lg bg-[#F4F4F5] px-3 py-1 text-[13px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-black/10 disabled:opacity-50 dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.12]"
                          >
                            {chip}
                          </button>
                        ))}
                      </div>
                      )}

                      {canWrite && (
                      <div className="flex flex-wrap gap-2">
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
                          className="h-9 min-w-0 flex-1 rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                        />
                        <button
                          type="button"
                          onClick={() => handleAskCopilot()}
                          disabled={copilotLoading || copilotFocus.trim().length < 2}
                          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                        >
                          {copilotLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>{copilotLoading ? t.copilotGenerating : t.copilotAskBtn}</span>
                        </button>
                      </div>
                      )}

                      {copilotQuotaError && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/70 px-3.5 py-2.5 text-[13px] leading-[1.45] dark:border-amber-700/40 dark:bg-amber-950/30">
                          <span className="text-[var(--hp-text-primary)]">
                            {copilotQuotaError}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-3 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>
                              {user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}
                            </span>
                          </button>
                        </div>
                      )}

                      {copilotDegraded && copilotQuestions.length > 0 && (
                        <div className="flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[13px] leading-[1.45] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                          <div>
                            <span className="font-semibold">{t.degradedBannerTitle}: </span>
                            <span>{t.degradedBannerDesc}</span>
                          </div>
                        </div>
                      )}

                      {copilotQuestions.length > 0 && (
                        <div className="space-y-3 pt-1">
                          {copilotQuestions.map((cq, idx) => (
                            <div
                              key={idx}
                              className="rounded-xl border border-black/[0.06] bg-[#F4F4F5]/60 p-3.5 dark:border-white/[0.08] dark:bg-[#18181B]"
                            >
                              <div className="text-[14px] leading-[1.5] font-medium text-[var(--hp-text-primary)]">
                                {idx + 1}. {cq.question}
                              </div>
                              <p className="mt-1 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                                {cq.rationale}
                              </p>
                              <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                                <div className="rounded-lg bg-emerald-50/80 px-3 py-2 text-[13px] leading-[1.4] text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                                  <span className="font-semibold">{t.copilotStrongSignal}: </span>
                                  {cq.strong_signal}
                                </div>
                                <div className="rounded-lg bg-rose-50/80 px-3 py-2 text-[13px] leading-[1.4] text-rose-800 dark:bg-rose-950/30 dark:text-rose-300">
                                  <span className="font-semibold">{t.copilotRedFlag}: </span>
                                  {cq.red_flag}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* AI Candidate Comms Assistant */}
                    <div className="space-y-3 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                          <Mail className="h-4 w-4 text-[var(--hp-text-primary)]" />
                          <span>
                            {locale === "zh" ? "AI 候选人沟通助手" : "AI Candidate Comms Assistant"}
                          </span>
                          {outreachModelUsed && (
                            <span className="rounded-full bg-[#F4F4F5] px-2 py-0.5 text-[13px] font-medium text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                              {outreachModelUsed}
                            </span>
                          )}
                        </div>
                        <div className="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-[#18181B]">
                          {(
                            [
                              ["invite", locale === "zh" ? "邀约" : "Invite"],
                              ["follow_up", locale === "zh" ? "补问" : "Follow-up"],
                              ["reject", locale === "zh" ? "婉拒" : "Reject"],
                            ] as const
                          ).map(([intentKey, label]) => (
                            <button
                              key={intentKey}
                              type="button"
                              onClick={() => setOutreachMode(intentKey)}
                              className={`rounded-md px-2.5 py-1 text-[13px] leading-[1.4] font-medium transition ${
                                outreachMode === intentKey
                                  ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                                  : "text-[var(--hp-text-secondary)]"
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="inline-flex rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 p-0.5 dark:border-white/[0.08] dark:bg-[#18181B]">
                          {(
                            [
                              ["email", locale === "zh" ? "邮件" : "Email"],
                              ["recruiter_chat", locale === "zh" ? "Boss/领英直聊" : "Recruiter DM"],
                              ["wechat", locale === "zh" ? "微信" : "WeChat"],
                            ] as const
                          ).map(([chKey, chLabel]) => (
                            <button
                              key={chKey}
                              type="button"
                              onClick={() => setOutreachChannel(chKey)}
                              className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition ${
                                outreachChannel === chKey
                                  ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                                  : "text-[var(--hp-text-secondary)]"
                              }`}
                            >
                              {chLabel}
                            </button>
                          ))}
                        </div>

                        <input
                          type="text"
                          value={outreachNote}
                          maxLength={400}
                          onChange={(e) => setOutreachNote(e.target.value)}
                          placeholder={
                            locale === "zh"
                              ? "可选备注：如可约时间段或想确认的细节"
                              : "Optional note (e.g., time slots or focus point)"
                          }
                          className="h-8 min-w-[180px] flex-1 rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                        />

                        <button
                          type="button"
                          disabled={!canWrite || outreachLoading}
                          onClick={handleGenerateAiDraft}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-accent)]/35 bg-[var(--hp-accent-soft)] px-3 text-[13px] font-medium text-[var(--hp-accent)] transition hover:opacity-90 disabled:opacity-45"
                        >
                          {outreachLoading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MessageSquare className="h-3.5 w-3.5" />
                          )}
                          <span>{locale === "zh" ? "AI 生成话术" : "AI Draft"}</span>
                        </button>
                      </div>

                      {outreachQuotaError && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[13px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                          <span>{outreachQuotaError}</span>
                          <button
                            type="button"
                            onClick={() =>
                              openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-3 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>
                              {user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}
                            </span>
                          </button>
                        </div>
                      )}

                      {outreachDegraded && (
                        <div className="flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2 text-[13px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                          <span>
                            <span className="font-semibold">{t.degradedBannerTitle}: </span>
                            {t.degradedBannerDesc}
                          </span>
                        </div>
                      )}

                      {outreachQuotes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {outreachQuotes.map((q, i) => (
                            <span
                              key={i}
                              className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#F4F4F5] px-2.5 py-1 text-[13px] text-[#52525B] dark:bg-[#18181B] dark:text-[#A1A1AA]"
                            >
                              <Quote className="h-3 w-3 shrink-0" />
                              <span className="truncate">{q}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      {outreachChannel === "email" && (
                        <input
                          type="text"
                          value={outreachSubject}
                          onChange={(e) => setOutreachSubject(e.target.value)}
                          placeholder={locale === "zh" ? "邮件主题" : "Email subject"}
                          className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] font-medium text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                        />
                      )}

                      <textarea
                        rows={outreachChannel === "email" ? 8 : 5}
                        value={outreachDraft}
                        onChange={(e) => setOutreachDraft(e.target.value)}
                        className="w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 p-3.5 text-[14px] leading-[1.55] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                      />

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleCopyOutreach}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>{t.outreachCopyBtn}</span>
                        </button>
                      </div>

                      {/* Interview Scheduling (.ics) & Direct BYOK Email (#25) */}
                      <div className="space-y-3 border-t border-[var(--hp-border-subtle)] pt-3.5">
                        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--hp-text-primary)]">
                          <Calendar className="h-4 w-4 text-[var(--hp-accent)]" />
                          <span>
                            {locale === "zh"
                              ? "面试排期与直发邮件"
                              : "Interview Scheduling & Direct Email"}
                          </span>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-12">
                          <input
                            type="datetime-local"
                            value={scheduleStart}
                            onChange={(e) => setScheduleStart(e.target.value)}
                            aria-label={locale === "zh" ? "面试开始时间" : "Interview start time"}
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-5"
                          />
                          <select
                            value={scheduleDuration}
                            onChange={(e) => setScheduleDuration(Number(e.target.value))}
                            aria-label={locale === "zh" ? "面试时长" : "Duration"}
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-3"
                          >
                            <option value={30}>{locale === "zh" ? "30 分钟" : "30 min"}</option>
                            <option value={45}>{locale === "zh" ? "45 分钟" : "45 min"}</option>
                            <option value={60}>{locale === "zh" ? "60 分钟" : "60 min"}</option>
                            <option value={90}>{locale === "zh" ? "90 分钟" : "90 min"}</option>
                          </select>
                          <button
                            type="button"
                            disabled={!canWrite || downloadingIcs || !scheduleStart}
                            onClick={async () => {
                              if (!scheduleStart) return;
                              setDownloadingIcs(true);
                              try {
                                await downloadTaskCalendarInvite(task.id, {
                                  start_time: new Date(scheduleStart).toISOString(),
                                  duration_minutes: scheduleDuration,
                                  meeting_url: meetingUrl.trim() || undefined,
                                  summary: outreachSubject.trim() || undefined,
                                  attendee_email: recipientEmail.trim() || undefined,
                                });
                                toast.success(
                                  locale === "zh"
                                    ? "已生成并下载 .ics 会议日历"
                                    : ".ics calendar invite downloaded"
                                );
                                listTaskOutreachLogs(task.id)
                                  .then(setOutreachLogs)
                                  .catch(() => {});
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : locale === "zh"
                                      ? "生成日历失败"
                                      : "Failed to download .ics"
                                );
                              } finally {
                                setDownloadingIcs(false);
                              }
                            }}
                            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-45 sm:col-span-4"
                          >
                            {downloadingIcs ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>{locale === "zh" ? "下载 .ics 日历" : "Download .ics"}</span>
                          </button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-12">
                          <input
                            type="url"
                            value={meetingUrl}
                            onChange={(e) => setMeetingUrl(e.target.value)}
                            placeholder={
                              locale === "zh"
                                ? "会议链接（腾讯会议 / Zoom / 飞书）"
                                : "Meeting URL (Zoom / Meet / Feishu)"
                            }
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-6"
                          />
                          <input
                            type="email"
                            value={recipientEmail}
                            onChange={(e) => setRecipientEmail(e.target.value)}
                            placeholder={
                              locale === "zh" ? "候选人邮箱地址" : "Candidate email address"
                            }
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-6"
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[var(--hp-text-secondary)]">
                            <input
                              type="checkbox"
                              checked={attachIcsOnSend}
                              onChange={(e) => setAttachIcsOnSend(e.target.checked)}
                              className="h-4 w-4 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
                            />
                            <span>
                              {locale === "zh"
                                ? "同时附带 .ics 会议日历附件"
                                : "Attach .ics calendar invite"}
                            </span>
                          </label>
                          <button
                            type="button"
                            disabled={
                              !canWrite ||
                              sendingEmail ||
                              task.blind_masked ||
                              !recipientEmail.trim() ||
                              !outreachSubject.trim() ||
                              !outreachDraft.trim()
                            }
                            title={
                              task.blind_masked
                                ? locale === "zh"
                                  ? "盲审未揭盲前禁止直发邮件"
                                  : "Direct email blocked in Blind Mode"
                                : undefined
                            }
                            onClick={async () => {
                              setSendingEmail(true);
                              try {
                                const log = await sendTaskEmail(task.id, {
                                  intent: outreachMode,
                                  recipient_email: recipientEmail.trim(),
                                  subject: outreachSubject.trim(),
                                  body: outreachDraft,
                                  attach_ics: Boolean(attachIcsOnSend && scheduleStart),
                                  start_time: scheduleStart
                                    ? new Date(scheduleStart).toISOString()
                                    : undefined,
                                  duration_minutes: scheduleDuration,
                                  meeting_url: meetingUrl.trim() || undefined,
                                });
                                setOutreachLogs((prev) => [log, ...prev]);
                                toast.success(
                                  locale === "zh"
                                    ? `已通过工作组邮箱发送至 ${log.recipient_masked}`
                                    : `Email sent to ${log.recipient_masked}`
                                );
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : locale === "zh"
                                      ? "发送邮件失败"
                                      : "Failed to send email"
                                );
                                listTaskOutreachLogs(task.id)
                                  .then(setOutreachLogs)
                                  .catch(() => {});
                              } finally {
                                setSendingEmail(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-4 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-45"
                          >
                            {sendingEmail ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {locale === "zh"
                                ? "通过工作组邮箱发送"
                                : "Send via Workspace Email"}
                            </span>
                          </button>
                        </div>

                        {task.blind_masked && (
                          <p className="text-[13px] text-[var(--hp-warn-fg)]">
                            {locale === "zh"
                              ? "当前批次处于匿名盲审未揭盲状态，已阻断直发邮件。如需发信请先由 Owner 揭盲。"
                              : "Direct email delivery is disabled while Blind Mode is active. Reveal identities first."}
                          </p>
                        )}

                        {outreachLogs.length > 0 && (
                          <div className="space-y-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3">
                            <div className="text-[13px] font-semibold text-[var(--hp-text-secondary)]">
                              {locale === "zh" ? "沟通与发送记录" : "Outreach Timeline"}
                            </div>
                            <div className="space-y-1.5">
                              {outreachLogs.slice(0, 6).map((log) => (
                                <div
                                  key={log.id}
                                  className="flex flex-wrap items-center justify-between gap-2 text-[13px]"
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className={`rounded-full px-2 py-0.5 font-medium ${
                                        log.status === "SENT"
                                          ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                                          : log.status === "FAILED"
                                            ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                                            : "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                                      }`}
                                    >
                                      {log.channel === "ics_download" ? ".ics" : log.status}
                                    </span>
                                    <span className="truncate font-medium text-[var(--hp-text-primary)]">
                                      {log.subject}
                                    </span>
                                    <span className="text-[var(--hp-text-tertiary)]">
                                      → {log.recipient_masked}
                                    </span>
                                    {log.ics_attached && (
                                      <span className="text-[var(--hp-accent)]">+ICS</span>
                                    )}
                                  </div>
                                  <span className="tabular-nums text-[var(--hp-text-tertiary)]">
                                    {new Date(log.sent_at).toLocaleString(
                                      locale === "zh" ? "zh-CN" : "en-US",
                                      {
                                        month: "numeric",
                                        day: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      }
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}

                {rightTab === "scorecard" && (
                  <InterviewScorecardPanel
                    task={task}
                    copilotQuestions={copilotQuestions}
                    canWrite={canWrite}
                    onCalibrationApplied={() => {
                      loadTaskAndFeedback();
                      onFeedbackSaved();
                    }}
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {task && (
        <>
          <CandidateOnePagerModal
            open={showOnePagerModal}
            taskId={task.id}
            canWrite={canWrite}
            onClose={() => setShowOnePagerModal(false)}
            onOpenShare={() => {
              setShowOnePagerModal(false);
              setShowShareModal(true);
            }}
          />
          <ShareModal
            open={showShareModal}
            batchId={task.batch_id}
            taskId={task.id}
            onClose={() => setShowShareModal(false)}
          />
        </>
      )}
    </div>
  );
}
