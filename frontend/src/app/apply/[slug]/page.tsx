"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Languages,
  Loader2,
  UploadCloud,
} from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import {
  PublicApplyMeta,
  PublicApplySubmitResponse,
  getPublicApplyMeta,
  submitPublicApplication,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

export default function PublicApplyPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;
  const { locale, toggleLocale, formatJobFamily } = useI18n();
  const isZh = locale === "zh";

  const [meta, setMeta] = useState<PublicApplyMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [candidateName, setCandidateName] = useState("");
  const [sourceChannel, setSourceChannel] = useState("direct_apply");
  const [website, setWebsite] = useState(""); // honeypot
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PublicApplySubmitResponse | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    getPublicApplyMeta(slug)
      .then((res) => setMeta(res))
      .catch((err) =>
        setError(
          err instanceof Error
            ? err.message
            : isZh
              ? "投递链接不存在或已失效。"
              : "Apply portal not found or unavailable."
        )
      )
      .finally(() => setLoading(false));
  }, [slug, isZh]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) {
      setSubmitError(isZh ? "请先选择简历文件。" : "Please upload your resume first.");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      if (candidateName.trim()) form.append("candidate_name", candidateName.trim());
      form.append("source_channel", sourceChannel);
      form.append("website", website);
      const res = await submitPublicApplication(slug, form);
      setReceipt(res);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : isZh
            ? "提交失败，请稍后重试。"
            : "Submission failed. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--hp-bg-canvas)] px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-2xl space-y-6">
        <header className="flex items-center justify-between gap-3">
          <Link href="/" className="inline-flex items-center gap-2 text-[14px] font-semibold text-[var(--hp-text-primary)]">
            <BrandLogo className="h-7 w-7" />
            <span>HirePilot</span>
          </Link>
          <button
            type="button"
            onClick={toggleLocale}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
          >
            <Languages className="h-3.5 w-3.5" />
            <span>{isZh ? "EN" : "中文"}</span>
          </button>
        </header>

        {loading ? (
          <div className="flex min-h-[260px] items-center justify-center rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--hp-accent)]" />
          </div>
        ) : error || !meta ? (
          <div className="space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-8 text-center shadow-card-sm">
            <AlertTriangle className="mx-auto h-8 w-8 text-[var(--hp-danger-fg)]" />
            <h1 className="text-[18px] font-semibold text-[var(--hp-text-primary)]">
              {isZh ? "投递页面不可用" : "Apply Portal Unavailable"}
            </h1>
            <p className="text-[14px] text-[var(--hp-text-secondary)]">{error}</p>
          </div>
        ) : receipt ? (
          <div className="space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-8 text-center shadow-card-sm">
            <CheckCircle2 className="mx-auto h-10 w-10 text-[var(--hp-success-fg)]" />
            <h1 className="text-[28px] font-semibold leading-[1.2] text-[var(--hp-text-primary)]">
              {isZh ? "简历已收到" : "Application Received"}
            </h1>
            <p className="text-[14px] leading-[1.55] text-[var(--hp-text-secondary)]">
              {isZh
                ? `您已成功投递「${receipt.job_title}」，招聘团队将尽快评估并联系您。`
                : `Your application for ${receipt.job_title} has been received and queued for review.`}
            </p>
            <div className="inline-flex items-center gap-2 rounded-full bg-[var(--hp-bg-subtle)] px-3.5 py-1 text-[13px] font-medium tabular-nums text-[var(--hp-text-primary)]">
              <span>{isZh ? "投递回执号" : "Reference"}:</span>
              <span>{receipt.submission_ref}</span>
            </div>
          </div>
        ) : (
          <div className="space-y-6 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-card-sm sm:p-8">
            <div className="space-y-2 border-b border-[var(--hp-border-subtle)] pb-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-accent)]">
                  {formatJobFamily(meta.job_family)}
                </span>
                {meta.is_open ? (
                  <span className="rounded-full bg-[var(--hp-success-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-success-fg)]">
                    {isZh ? `开放投递 · 剩余 ${meta.remaining_slots} 个名额` : `Open · ${meta.remaining_slots} slot(s) left`}
                  </span>
                ) : (
                  <span className="rounded-full bg-[var(--hp-danger-bg)] px-2.5 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                    {meta.closed_reason === "expired"
                      ? isZh
                        ? "已过期"
                        : "Expired"
                      : meta.closed_reason === "full"
                        ? isZh
                          ? "名额已满"
                          : "Full"
                        : isZh
                          ? "已关闭投递"
                          : "Closed"}
                  </span>
                )}
              </div>
              <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--hp-text-primary)]">
                {meta.job_title}
              </h1>
              <p className="whitespace-pre-line text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
                {meta.jd_summary}
              </p>
            </div>

            {!meta.is_open ? (
              <div className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-5 text-center text-[14px] text-[var(--hp-text-secondary)]">
                {isZh
                  ? "该岗位当前暂停接收新简历，请联系招聘负责人获取最新链接。"
                  : "This role is currently not accepting new applications."}
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {submitError && (
                  <div className="rounded-xl border border-[var(--hp-danger-fg)]/25 bg-[var(--hp-danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--hp-danger-fg)]">
                    {submitError}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                      {isZh ? "姓名（选填）" : "Full Name (optional)"}
                    </label>
                    <input
                      type="text"
                      maxLength={60}
                      value={candidateName}
                      onChange={(e) => setCandidateName(e.target.value)}
                      placeholder={isZh ? "例如：林晨" : "e.g., Alex Chen"}
                      className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                      {isZh ? "来源渠道" : "Source Channel"}
                    </label>
                    <select
                      value={sourceChannel}
                      onChange={(e) => setSourceChannel(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                    >
                      <option value="direct_apply">{isZh ? "直接投递" : "Direct Apply"}</option>
                      <option value="referral">{isZh ? "内部推荐" : "Referral"}</option>
                      <option value="agency">{isZh ? "猎头推荐" : "Agency"}</option>
                      <option value="linkedin">LinkedIn</option>
                    </select>
                  </div>
                </div>

                {/* Honeypot anti-spam field */}
                <input
                  type="text"
                  tabIndex={-1}
                  autoComplete="off"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  className="hidden"
                  aria-hidden="true"
                />

                <div
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    const dropped = e.dataTransfer.files?.[0];
                    if (dropped) setFile(dropped);
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-8 text-center transition ${
                    dragOver
                      ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)]/50"
                      : "border-[var(--hp-border-strong)] bg-[var(--hp-bg-canvas)] hover:border-[var(--hp-accent)]"
                  }`}
                >
                  {file ? (
                    <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--hp-text-primary)]">
                      <FileText className="h-5 w-5 text-[var(--hp-accent)]" />
                      <span className="max-w-[260px] truncate">{file.name}</span>
                    </div>
                  ) : (
                    <>
                      <UploadCloud className="mb-2 h-7 w-7 text-[var(--hp-text-primary)]" />
                      <p className="text-[14px] font-medium text-[var(--hp-text-primary)]">
                        {isZh ? "点击或拖拽上传简历文件" : "Click or drag your resume here"}
                      </p>
                      <p className="mt-1 text-[13px] text-[var(--hp-text-tertiary)]">
                        {isZh ? "支持 PDF / DOCX / TXT / MD" : "Supports PDF, DOCX, TXT, MD"}
                      </p>
                    </>
                  )}
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".pdf,.docx,.txt,.md"
                    className="hidden"
                    onChange={(e) => {
                      const picked = e.target.files?.[0];
                      if (picked) setFile(picked);
                    }}
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting || !file}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[14px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-45"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>{isZh ? "提交申请" : "Submit Application"}</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
