"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Download,
  FileText,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  generateBatchExecutiveBrief,
  isQuotaExceededError,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

interface Props {
  open: boolean;
  batchId: string;
  jobTitle: string;
  onClose: () => void;
}

export function ExecutiveBriefModal({ open, batchId, jobTitle, onClose }: Props) {
  const { locale, t } = useI18n();
  const { user, refreshUser } = useAuth();
  const { toast } = useToast();
  const isZh = locale === "zh";

  const [topN, setTopN] = useState<3 | 5>(3);
  const [markdown, setMarkdown] = useState("");
  const [modelUsed, setModelUsed] = useState<string | null>(null);
  const [degraded, setDegraded] = useState(false);
  const [topCount, setTopCount] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const generate = useCallback(
    async (count: 3 | 5) => {
      setLoading(true);
      setError(null);
      setQuotaError(null);
      setDegraded(false);
      try {
        const res = await generateBatchExecutiveBrief(batchId, {
          locale,
          top_n: count,
        });
        setMarkdown(res.markdown);
        setModelUsed(res.model_used);
        setDegraded(Boolean(res.degraded));
        setTopCount(res.top_candidates_count);
        refreshUser().catch(() => {});
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : isZh
              ? "生成高管简报失败。"
              : "Failed to generate executive brief.";
        setError(msg);
        if (isQuotaExceededError(err)) {
          setQuotaError(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [batchId, locale, isZh, refreshUser]
  );

  useEffect(() => {
    if (!open) return;
    generate(topN);
  }, [open, topN, generate]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!markdown.trim()) return;
    try {
      await navigator.clipboard.writeText(markdown);
      toast.success(isZh ? "已复制 Markdown 简报" : "Markdown brief copied");
    } catch {
      toast.error(isZh ? "无法访问剪贴板" : "Clipboard access denied.");
    }
  };

  const handleDownload = () => {
    if (!markdown.trim()) return;
    const safeTitle =
      jobTitle
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "hirepilot";
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeTitle}-executive-brief.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--hp-border-subtle)] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-[16px] font-semibold leading-[1.3] text-[var(--hp-text-primary)]">
                {isZh ? "高管招聘简报" : "Executive Hiring Brief"}
              </h2>
              <p className="truncate text-[12px] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "可一键复制粘贴至飞书、钉钉、Slack 或邮件汇报"
                  : "Ready to paste into Slack, Feishu, DingTalk, or email"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] transition hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/50 px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-0.5">
              {([3, 5] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={loading}
                  onClick={() => setTopN(n)}
                  className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition ${
                    topN === n
                      ? "bg-[var(--hp-accent)] text-white"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  Top {n}
                </button>
              ))}
            </div>

            {modelUsed && (
              <span className="rounded-full bg-[var(--hp-bg-surface)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--hp-text-secondary)] ring-1 ring-[var(--hp-border-subtle)]">
                {modelUsed}
                {topCount > 0 ? ` · ${topCount} ${isZh ? "位" : "ranked"}` : ""}
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => generate(topN)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2.5 text-[12px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            <span>{isZh ? "重新生成" : "Regenerate"}</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          {quotaError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <span>{quotaError}</span>
              <button
                type="button"
                onClick={() =>
                  openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
                }
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-3 text-[12px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
              >
                <KeyRound className="h-3 w-3" />
                <span>{user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}</span>
              </button>
            </div>
          )}

          {error && !quotaError && (
            <div className="rounded-xl border border-[var(--hp-danger-fg)]/25 bg-[var(--hp-danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--hp-danger-fg)]">
              {error}
            </div>
          )}

          {degraded && markdown && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-2.5 text-[12px] leading-[1.45] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div>
                <span className="font-semibold">{t.degradedBannerTitle}: </span>
                <span>{t.degradedBannerDesc}</span>
              </div>
            </div>
          )}

          {loading ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 text-[13px] text-[var(--hp-text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--hp-accent)]" />
              <span>
                {isZh ? "正在汇总批次数据并生成简报..." : "Synthesizing batch stats and brief..."}
              </span>
            </div>
          ) : (
            <textarea
              rows={16}
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              placeholder={isZh ? "简报内容将在此显示..." : "Executive brief markdown..."}
              className="w-full rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/60 p-4 font-mono text-[13px] leading-[1.6] text-[var(--hp-text-primary)] outline-none transition focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
            />
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--hp-border-subtle)] px-5 py-3.5">
          <button
            type="button"
            disabled={!markdown.trim() || loading}
            onClick={handleDownload}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
            <span>{isZh ? "下载 .md" : "Download .md"}</span>
          </button>
          <button
            type="button"
            disabled={!markdown.trim() || loading}
            onClick={handleCopy}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-4 text-[13px] font-medium text-white shadow-sm transition hover:opacity-95 disabled:opacity-45"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>{isZh ? "复制 Markdown" : "Copy Markdown"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
