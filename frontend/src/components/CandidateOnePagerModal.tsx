"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileText,
  KeyRound,
  Loader2,
  Printer,
  RefreshCw,
  Share2,
  ShieldCheck,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  RecommendationAudience,
  RecommendationReportResponse,
  generateTaskRecommendationReport,
  isQuotaExceededError,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

interface OnePagerSheetProps {
  report: RecommendationReportResponse;
  onCopy?: () => void;
  onPrint?: () => void;
}

const VERDICT_STYLES: Record<
  RecommendationReportResponse["fit_verdict"],
  { zh: string; en: string; cls: string }
> = {
  STRONG_RECOMMEND: {
    zh: "强烈推荐推进",
    en: "Strong Recommend",
    cls: "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]",
  },
  RECOMMEND: {
    zh: "建议推进面试",
    en: "Recommend",
    cls: "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]",
  },
  CONDITIONAL: {
    zh: "有条件推进（需核验）",
    en: "Conditional (Verify)",
    cls: "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]",
  },
  HOLD: {
    zh: "暂缓推荐",
    en: "Hold",
    cls: "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]",
  },
};

export function OnePagerSheet({ report }: OnePagerSheetProps) {
  const { locale, formatDimensionForFamily } = useI18n();
  const isZh = locale === "zh" || report.locale === "zh";
  const verdictMeta = VERDICT_STYLES[report.fit_verdict] || VERDICT_STYLES.CONDITIONAL;

  const audienceLabels: Record<RecommendationAudience, { zh: string; en: string }> = {
    hiring_manager: { zh: "用人经理视角", en: "Hiring Manager View" },
    executive: { zh: "高管决策视角", en: "Executive View" },
    client: { zh: "客户推荐视角", en: "Client Submittal" },
  };

  return (
    <article className="hp-one-pager-sheet space-y-6 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-card-sm sm:p-8">
      {/* Top editorial header */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--hp-border-subtle)] pb-5">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
              {isZh ? audienceLabels[report.audience].zh : audienceLabels[report.audience].en}
            </span>
            {report.blind_masked && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{isZh ? "匿名盲审已脱敏" : "Blind-Mode Redacted"}</span>
              </span>
            )}
          </div>
          <h3 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--hp-text-primary)]">
            {report.candidate_label}
          </h3>
          <p className="print-muted text-[14px] text-[var(--hp-text-secondary)]">
            {report.job_title}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          <div className="flex items-baseline gap-2">
            <span className="tabular-nums text-[28px] font-semibold leading-[1.1] text-[var(--hp-text-primary)]">
              {report.overall_score !== null ? report.overall_score.toFixed(1) : "-"}
            </span>
            <span className="rounded-lg bg-[var(--hp-action-bg)] px-2 py-0.5 text-[13px] font-semibold text-[var(--hp-action-fg)]">
              {isZh ? `${report.tier} 档` : `Tier ${report.tier}`}
            </span>
          </div>
          <span className={`rounded-full px-3 py-0.5 text-[13px] font-medium ${verdictMeta.cls}`}>
            {isZh ? verdictMeta.zh : verdictMeta.en}
          </span>
        </div>
      </header>

      {/* One-line Executive Conclusion */}
      <section className="space-y-1.5">
        <div className="print-muted text-[13px] font-medium text-[var(--hp-text-tertiary)]">
          {isZh ? "一句话匹配结论" : "Executive Summary"}
        </div>
        <p className="text-[18px] font-medium leading-[1.45] text-[var(--hp-text-primary)]">
          {report.headline}
        </p>
      </section>

      {/* Evidence-backed Highlights */}
      <section className="space-y-3 border-t border-[var(--hp-border-subtle)] pt-5">
        <h4 className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
          {isZh ? "核心亮点与原文证据" : "Core Highlights & Verbatim Evidence"}
        </h4>
        <div className="space-y-3">
          {report.highlights.map((h, idx) => (
            <div
              key={`${h.dimension}-${idx}`}
              className="print-card space-y-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                  {idx + 1}. {h.point}
                </span>
                <div className="flex items-center gap-2 text-[13px]">
                  <span className="print-muted text-[var(--hp-text-tertiary)]">
                    {formatDimensionForFamily(h.dimension, report.job_family)}
                  </span>
                  {h.verified ? (
                    <span className="inline-flex items-center gap-1 text-[var(--hp-success-fg)]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{isZh ? "已原文核验" : "Verified"}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[var(--hp-warn-fg)]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>{isZh ? "待核验" : "Unverified"}</span>
                    </span>
                  )}
                </div>
              </div>
              {h.evidence_quote && (
                <blockquote className="border-l-2 border-[var(--hp-accent)] pl-3 text-[13px] leading-[1.55] text-[var(--hp-text-secondary)]">
                  &ldquo;{h.evidence_quote}&rdquo;
                </blockquote>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Risks & Verification Prompts */}
      <section className="space-y-3 border-t border-[var(--hp-border-subtle)] pt-5">
        <h4 className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
          {isZh ? "风险点与待核验问题" : "Risks & Verification Checks"}
        </h4>
        <div className="grid gap-3 sm:grid-cols-2">
          {report.risks_and_checks.map((r, idx) => (
            <div
              key={idx}
              className="print-card space-y-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[13px] font-medium ${
                    r.severity === "high"
                      ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                      : "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                  }`}
                >
                  {r.severity === "high"
                    ? isZh
                      ? "高风险"
                      : "High"
                    : isZh
                      ? "中风险"
                      : "Medium"}
                </span>
              </div>
              <p className="text-[14px] font-medium leading-[1.45] text-[var(--hp-text-primary)]">
                {r.point}
              </p>
              <p className="print-muted text-[13px] leading-[1.5] text-[var(--hp-text-secondary)]">
                <span className="font-medium text-[var(--hp-text-primary)]">
                  {isZh ? "建议追问：" : "Probe: "}
                </span>
                {r.verification_question}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Interview Focus */}
      {report.interview_focus.length > 0 && (
        <section className="space-y-2.5 border-t border-[var(--hp-border-subtle)] pt-5">
          <h4 className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
            {isZh ? "建议面试重点" : "Recommended Interview Focus"}
          </h4>
          <ol className="list-decimal space-y-1.5 pl-5 text-[14px] leading-[1.55] text-[var(--hp-text-primary)]">
            {report.interview_focus.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ol>
        </section>
      )}
    </article>
  );
}

interface Props {
  open: boolean;
  taskId: string;
  canWrite: boolean;
  onClose: () => void;
  onOpenShare?: () => void;
}

export function CandidateOnePagerModal({
  open,
  taskId,
  canWrite,
  onClose,
  onOpenShare,
}: Props) {
  const { locale, t } = useI18n();
  const { user, refreshUser } = useAuth();
  const { toast } = useToast();
  const isZh = locale === "zh";

  const [audience, setAudience] = useState<RecommendationAudience>("hiring_manager");
  const [includeGuide, setIncludeGuide] = useState(true);
  const [report, setReport] = useState<RecommendationReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const loadReport = useCallback(
    async (aud: RecommendationAudience, withGuide: boolean) => {
      setLoading(true);
      setError(null);
      setQuotaError(null);
      try {
        const res = await generateTaskRecommendationReport(taskId, {
          locale,
          audience: aud,
          include_interview_guide: withGuide,
        });
        setReport(res);
        refreshUser().catch(() => {});
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : isZh
              ? "生成推荐一页纸失败。"
              : "Failed to generate one-pager.";
        setError(msg);
        if (isQuotaExceededError(err)) setQuotaError(msg);
      } finally {
        setLoading(false);
      }
    },
    [taskId, locale, isZh, refreshUser]
  );

  useEffect(() => {
    if (!open) return;
    loadReport(audience, includeGuide);
  }, [open, audience, includeGuide, loadReport]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopyMarkdown = async () => {
    if (!report?.markdown_report) return;
    try {
      await navigator.clipboard.writeText(report.markdown_report);
      toast.success(isZh ? "已复制 Markdown 推荐报告" : "One-pager Markdown copied");
    } catch {
      toast.error(isZh ? "无法访问剪贴板" : "Clipboard access denied.");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hp-border-subtle)] px-5 py-4 print:hidden">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-[18px] font-semibold leading-[1.3] text-[var(--hp-text-primary)]">
                {isZh ? "候选人推荐一页纸" : "Executive Recommendation One-Pager"}
              </h2>
              <p className="truncate text-[13px] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "仅引用已核验简历原文与评分事实，支持打印导出 PDF 或脱敏分享"
                  : "Strictly grounded in verified evidence — print to PDF or share externally"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] transition hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-5 py-2.5 print:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-0.5">
              {(
                [
                  { id: "hiring_manager", zh: "用人经理", en: "Hiring Manager" },
                  { id: "executive", zh: "高管决策", en: "Executive" },
                  { id: "client", zh: "客户推荐", en: "Client" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={loading}
                  onClick={() => setAudience(item.id)}
                  className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition ${
                    audience === item.id
                      ? "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {isZh ? item.zh : item.en}
                </button>
              ))}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-[var(--hp-text-secondary)]">
              <input
                type="checkbox"
                checked={includeGuide}
                onChange={(e) => setIncludeGuide(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
              />
              <span>{isZh ? "含面试重点" : "Interview focus"}</span>
            </label>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => loadReport(audience, includeGuide)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{isZh ? "重新生成" : "Regenerate"}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto bg-[var(--hp-bg-canvas)] p-4 sm:p-6">
          {quotaError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[13px] text-amber-900 print:hidden dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <span>{quotaError}</span>
              <button
                type="button"
                onClick={() =>
                  openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)]"
              >
                <KeyRound className="h-3 w-3" />
                <span>{user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}</span>
              </button>
            </div>
          )}

          {error && !quotaError && (
            <div className="rounded-xl border border-[var(--hp-danger-fg)]/25 bg-[var(--hp-danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--hp-danger-fg)] print:hidden">
              {error}
            </div>
          )}

          {report?.degraded && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[13px] text-amber-900 print:hidden dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {t.degradedBannerTitle}: {t.degradedBannerDesc}
              </span>
            </div>
          )}

          {loading ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-2 text-[13px] text-[var(--hp-text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-accent)]" />
              <span>{isZh ? "正在汇编核验过的推荐一页纸..." : "Assembling verified one-pager..."}</span>
            </div>
          ) : (
            report && <OnePagerSheet report={report} />
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--hp-border-subtle)] px-5 py-3.5 print:hidden">
          {canWrite && onOpenShare && (
            <button
              type="button"
              disabled={!report || loading}
              onClick={onOpenShare}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-45"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>{isZh ? "生成脱敏分享链接" : "Share Redacted Link"}</span>
            </button>
          )}
          <button
            type="button"
            disabled={!report || loading}
            onClick={() => window.print()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-45"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>{isZh ? "打印 / 导出 PDF" : "Print / Save PDF"}</span>
          </button>
          <button
            type="button"
            disabled={!report || loading}
            onClick={handleCopyMarkdown}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[13px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-45"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>{isZh ? "复制 Markdown" : "Copy Markdown"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
