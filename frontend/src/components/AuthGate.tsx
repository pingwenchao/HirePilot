"use client";

import { useState } from "react";
import { AlertTriangle, ArrowRight, Loader2, RefreshCw } from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { KpiRowSkeleton, TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading, networkError, isAuthenticated, login, register, startGuest, retryAuth, logout } = useAuth();
  const { locale, t } = useI18n();
  const { toast } = useToast();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [specimenMode, setSpecimenMode] = useState<"verified" | "flagged">("verified");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [guestSubmitting, setGuestSubmitting] = useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  if (loading) {
    return (
      <div className="space-y-7">
        <KpiRowSkeleton count={4} />
        <TableSkeleton rows={5} />
      </div>
    );
  }

  if (networkError && !user) {
    return (
      <div className="mx-auto max-w-md py-16">
        <div className="space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 text-center shadow-card-sm sm:p-8">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="text-[17px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.networkErrorRetryTitle}
          </h2>
          <p className="text-[14px] leading-[1.55] text-[var(--hp-text-secondary)]">
            {t.networkErrorRetryDesc}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={retryAuth}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[14px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90"
            >
              <RefreshCw className="h-4 w-4" />
              <span>{t.retryLoadBtn}</span>
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[14px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
            >
              {t.navSignOut}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmedName = name.trim();
      if (mode === "register" && !trimmedName) {
        toast.error(t.authFailedMsg);
        return;
      }
      setSubmitting(true);
      try {
        if (mode === "login") {
          await login(email.trim(), password);
        } else {
          await register(email.trim(), password, trimmedName);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t.authFailedMsg);
      } finally {
        setSubmitting(false);
      }
    };

    const handleGuest = async () => {
      setGuestSubmitting(true);
      try {
        await startGuest(locale);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t.authFailedMsg);
      } finally {
        setGuestSubmitting(false);
      }
    };

    const isVerified = specimenMode === "verified";
    const activeDims = isVerified ? t.specimenDims : t.specimenFlaggedDims;

    return (
      <div className="mx-auto grid max-w-[1232px] items-start gap-8 py-2 lg:grid-cols-12 lg:gap-12 lg:py-8">
        {/* Left: Editorial Headline + 3-Stat Proof Strip + Specimen Card */}
        <div className="space-y-6 lg:col-span-7">
          <div className="space-y-3.5">
            <div className="inline-flex items-center gap-2 rounded-full bg-[var(--hp-accent-soft)] px-3 py-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--hp-accent)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--hp-accent)]" />
              <span>{t.authBadge}</span>
            </div>
            <h1 className="max-w-2xl text-[30px] font-semibold leading-[1.14] tracking-[-0.03em] text-[var(--hp-text-primary)] sm:text-[38px]">
              {t.authHeroTitle}
            </h1>
            <p className="max-w-xl text-[14px] leading-[1.6] text-[var(--hp-text-secondary)] sm:text-[15px]">
              {t.authHeroSubtitle}
            </p>
          </div>

          {/* 3-Stat Proof Strip */}
          <div className="grid grid-cols-3 gap-4 border-y border-[var(--hp-border-subtle)] py-4">
            <div className="space-y-0.5">
              <div className="font-mono text-[18px] font-semibold tabular-nums tracking-[-0.02em] text-[var(--hp-text-primary)]">
                0.0%
              </div>
              <div className="text-[11px] leading-[1.35] text-[var(--hp-text-tertiary)]">
                {locale === "zh" ? "无依据幻觉率" : "Ungrounded Hallucinations"}
              </div>
            </div>
            <div className="space-y-0.5">
              <div className="font-mono text-[18px] font-semibold tabular-nums tracking-[-0.02em] text-[var(--hp-text-primary)]">
                -81%
              </div>
              <div className="text-[11px] leading-[1.35] text-[var(--hp-text-tertiary)]">
                {locale === "zh" ? "分级路由成本降幅" : "Tiered LLM Cost Savings"}
              </div>
            </div>
            <div className="space-y-0.5">
              <div className="font-mono text-[18px] font-semibold tabular-nums tracking-[-0.02em] text-[var(--hp-text-primary)]">
                4-Node
              </div>
              <div className="text-[11px] leading-[1.35] text-[var(--hp-text-tertiary)]">
                {locale === "zh" ? "多智能体核验流水线" : "LangGraph + MCP Pipeline"}
              </div>
            </div>
          </div>

          {/* Mobile Quick-Access CTA above the fold */}
          <div className="flex flex-wrap items-center gap-2.5 lg:hidden">
            <button
              type="button"
              disabled={submitting || guestSubmitting}
              onClick={handleGuest}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-action-bg)] px-4 text-[14px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              {guestSubmitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowRight className="h-3.5 w-3.5" />
              )}
              <span>{t.authGuestBtn}</span>
            </button>
            <a
              href="#auth-panel"
              className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[14px] font-medium leading-[1.4] text-[var(--hp-text-primary)]"
            >
              {t.authTabLogin}
            </a>
          </div>

          {/* Elevated Evidence Specimen Card */}
          <div className="space-y-3">
            <div className="rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-5 shadow-card-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hp-border-subtle)] pb-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="font-mono text-[12px] font-medium text-[var(--hp-text-tertiary)]">
                    {isVerified ? "#01" : "#04"}
                  </span>
                  <span className="truncate text-[14px] font-semibold text-[var(--hp-text-primary)]">
                    {isVerified ? t.specimenRoleTitle : t.specimenFlaggedRoleTitle}
                  </span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tracking-[0.04em] ${
                      isVerified
                        ? "bg-[var(--hp-accent-soft)] text-[var(--hp-accent)]"
                        : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                    }`}
                  >
                    {isVerified ? "S-TIER" : "C-TIER"}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      isVerified
                        ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                        : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        isVerified ? "bg-[var(--hp-success-fg)]" : "bg-[var(--hp-danger-fg)]"
                      }`}
                    />
                    <span>{isVerified ? t.specimenVerifiedTag : t.specimenFlaggedTag}</span>
                  </span>
                  <span
                    className={`rounded-lg px-2.5 py-0.5 font-mono text-[15px] font-semibold tabular-nums tracking-[-0.02em] ${
                      isVerified
                        ? "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                        : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                    }`}
                  >
                    {isVerified ? "92.0" : "41.0"}
                  </span>
                </div>
              </div>

              {/* 4 Dimension Progress Bars */}
              <div className="mt-4 space-y-2.5">
                {activeDims.map((dim) => (
                  <div key={dim.label} className="flex items-center gap-3">
                    <span className="w-24 shrink-0 truncate text-[12px] text-[var(--hp-text-secondary)] sm:w-28">
                      {dim.label}
                    </span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--hp-bg-subtle)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isVerified ? "bg-[var(--hp-accent)]" : "bg-[var(--hp-danger-fg)]"
                        }`}
                        style={{ width: `${dim.pct}%` }}
                      />
                    </div>
                    <span className="w-10 shrink-0 text-right font-mono text-[12px] font-semibold tabular-nums text-[var(--hp-text-primary)]">
                      {dim.val}
                    </span>
                  </div>
                ))}
              </div>

              {/* Verbatim Grounding Quote Box */}
              <div
                className={`mt-4 rounded-xl border-l-2 bg-[var(--hp-bg-subtle)] p-3.5 ${
                  isVerified ? "border-l-[var(--hp-accent)]" : "border-l-[var(--hp-danger-fg)]"
                }`}
              >
                <p className="text-[13px] leading-[1.55] text-[var(--hp-text-primary)]">
                  {isVerified ? `“${t.specimenQuote}”` : t.specimenFlaggedQuote}
                </p>
                <div
                  className={`mt-1.5 font-mono text-[11px] font-medium ${
                    isVerified ? "text-[var(--hp-success-fg)]" : "text-[var(--hp-danger-fg)]"
                  }`}
                >
                  {isVerified
                    ? locale === "zh"
                      ? `✓ 原文逐字核验通过 · ${t.specimenQuoteSource}`
                      : `✓ VERBATIM GROUNDING CHECK · ${t.specimenQuoteSource}`
                    : locale === "zh"
                      ? `⚠ 疑似套壳/注水 · ${t.specimenFlaggedSource}`
                      : `⚠ ANTI-INFLATION FLAG · ${t.specimenFlaggedSource}`}
                </div>
              </div>
            </div>

            {/* Interactive Contrast Switcher Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2 shadow-card-sm">
              <span className="text-[12px] font-medium text-[var(--hp-text-tertiary)]">
                {t.specimenHeaderLabel}
              </span>
              <div className="inline-flex rounded-lg bg-[var(--hp-bg-subtle)] p-0.5">
                <button
                  type="button"
                  onClick={() => setSpecimenMode("verified")}
                  className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition ${
                    isVerified
                      ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {t.specimenTabVerified} · 92.0
                </button>
                <button
                  type="button"
                  onClick={() => setSpecimenMode("flagged")}
                  className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition ${
                    !isVerified
                      ? "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)] shadow-sm"
                      : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                  }`}
                >
                  {t.specimenTabFlagged} · 41.0
                </button>
              </div>
            </div>
          </div>

          {/* 3-Column Hairline Spec Strip */}
          <div className="grid gap-5 border-t border-[var(--hp-border-subtle)] pt-5 sm:grid-cols-3">
            {t.landingPillars.map((pillar) => (
              <div key={pillar.code} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-medium text-[var(--hp-accent)]">
                    {pillar.code}
                  </span>
                  <span className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                    {pillar.title}
                  </span>
                </div>
                <p className="text-[12px] leading-[1.5] text-[var(--hp-text-secondary)]">
                  {pillar.desc}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Elevated Auth Card */}
        <div
          id="auth-panel"
          className="rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-6 shadow-popover sm:p-7 lg:col-span-5"
        >
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-[var(--hp-bg-subtle)] p-1">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`rounded-lg py-1.5 text-[13px] font-medium leading-[1.4] transition ${
                mode === "login"
                  ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                  : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
              }`}
            >
              {t.authTabLogin}
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`rounded-lg py-1.5 text-[13px] font-medium leading-[1.4] transition ${
                mode === "register"
                  ? "bg-[var(--hp-bg-surface)] text-[var(--hp-text-primary)] shadow-sm"
                  : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
              }`}
            >
              {t.authTabRegister}
            </button>
          </div>

          <p className="mb-5 text-[12px] leading-[1.5] text-[var(--hp-text-secondary)]">
            {mode === "login" ? t.authCardSubtitleLogin : t.authCardSubtitleRegister}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label className="mb-1.5 block text-[12px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
                  {t.authNameLabel}
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t.authNamePlaceholder}
                  className="h-10 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.authEmailLabel}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="h-10 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-medium leading-[1.4] text-[var(--hp-text-secondary)]">
                {t.authPasswordLabel}
              </label>
              <input
                type="password"
                required
                minLength={mode === "register" ? 6 : 1}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="h-10 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[14px] text-[var(--hp-text-primary)] outline-none transition placeholder:text-[var(--hp-text-tertiary)] focus:border-[var(--hp-accent)] focus:bg-[var(--hp-bg-surface)] focus:ring-2 focus:ring-[var(--hp-accent)]/15"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || guestSubmitting}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[var(--hp-action-bg)] px-5 text-[14px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {submitting
                  ? t.authSubmittingBtn
                  : mode === "login"
                    ? t.authSignInBtn
                    : t.authRegisterBtn}
              </span>
              {!submitting && <ArrowRight className="h-4 w-4" />}
            </button>
          </form>

          <div className="my-5 flex items-center gap-3 text-[12px] leading-[1.4] text-[var(--hp-text-tertiary)]">
            <div className="h-px flex-1 bg-[var(--hp-border-subtle)]" />
            <span>{t.authOrDivider}</span>
            <div className="h-px flex-1 bg-[var(--hp-border-subtle)]" />
          </div>

          <div className="space-y-2.5 text-center">
            <button
              type="button"
              disabled={submitting || guestSubmitting}
              onClick={handleGuest}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[14px] font-medium leading-[1.4] text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
            >
              {guestSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              <span>{t.authGuestBtn}</span>
            </button>
            <p className="text-[12px] leading-[1.45] text-[var(--hp-text-tertiary)]">
              {t.authGuestHint}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {user.role === "guest" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-4 py-2.5 shadow-card-sm">
          <div className="inline-flex min-w-0 items-center gap-2 text-[12px] leading-[1.4] text-[var(--hp-text-secondary)]">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--hp-accent)]" />
            <span>{t.guestBannerText(user.quota.batches_used, user.quota.max_batches)}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowUpgradeModal(true)}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[12px] font-medium leading-[1.4] text-[var(--hp-action-fg)] transition hover:opacity-90"
          >
            <span>{t.guestUpgradeBtn}</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      )}

      {children}

      <AccountSettingsModal
        open={showUpgradeModal}
        initialTab="profile"
        onClose={() => setShowUpgradeModal(false)}
      />
    </div>
  );
}
