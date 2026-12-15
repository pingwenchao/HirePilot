"use client";

import { useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { KpiRowSkeleton, TableSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading, isAuthenticated, login, register, startGuest } = useAuth();
  const { locale, t } = useI18n();
  const { toast } = useToast();

  const [mode, setMode] = useState<"login" | "register">("login");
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

  if (!isAuthenticated || !user) {
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setSubmitting(true);
      try {
        if (mode === "login") {
          await login(email.trim(), password);
        } else {
          await register(email.trim(), password, name.trim());
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Authentication failed.");
      } finally {
        setSubmitting(false);
      }
    };

    const handleGuest = async () => {
      setGuestSubmitting(true);
      try {
        await startGuest(locale);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to enter guest sandbox.");
      } finally {
        setGuestSubmitting(false);
      }
    };

    return (
      <div className="mx-auto grid max-w-6xl items-start gap-10 py-2 lg:grid-cols-12 lg:gap-12 lg:py-8">
        {/* Left: Editorial Headline + Evaluation Specimen */}
        <div className="space-y-7 lg:col-span-7">
          <div className="space-y-3">
            <div className="text-[12px] font-medium uppercase tracking-[0.06em] text-[#71717A] dark:text-[#A1A1AA]">
              {t.authBadge}
            </div>
            <h1 className="max-w-2xl text-[28px] font-semibold leading-[1.2] tracking-[-0.03em] text-[#09090B] dark:text-[#FAFAFA]">
              {t.authHeroTitle}
            </h1>
            <p className="max-w-xl text-[14px] leading-[1.6] text-[#52525B] dark:text-[#A1A1AA]">
              {t.authHeroSubtitle}
            </p>
          </div>

          {/* Architectural Specimen Preview */}
          <div className="bg-subtle-grid rounded-2xl border border-black/[0.07] p-3 dark:border-white/[0.08]">
            <div className="rounded-xl border border-black/[0.07] bg-white p-5 shadow-[0_2px_8px_rgba(9,9,11,0.04)] dark:border-white/[0.08] dark:bg-[#111113]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3.5 dark:border-white/[0.06]">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                    #01
                  </span>
                  <span className="text-[14px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                    {t.specimenRoleTitle}
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-black/[0.08] px-2 py-0.5 text-[12px] font-medium text-[#09090B] dark:border-white/[0.12] dark:text-[#FAFAFA]">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    <span>{t.specimenVerifiedTag}</span>
                  </span>
                  <span className="tabular-nums text-[17px] font-semibold tracking-[-0.02em] text-[#09090B] dark:text-[#FAFAFA]">
                    92.4
                  </span>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {t.specimenDims.map((dim) => (
                  <div key={dim.label} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-1 text-[12px] leading-[1.4]">
                      <span className="truncate text-[#71717A] dark:text-[#A1A1AA]">{dim.label}</span>
                      <span className="tabular-nums font-medium text-[#09090B] dark:text-[#FAFAFA]">
                        {dim.val}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                      <div
                        className="h-full rounded-full bg-[#09090B] dark:bg-[#FAFAFA]"
                        style={{ width: `${dim.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-4 border-l-2 border-[#09090B] pl-3.5 dark:border-[#FAFAFA]">
                <p className="text-[14px] leading-[1.55] text-[#09090B] dark:text-[#FAFAFA]">
                  “{t.specimenQuote}”
                </p>
                <div className="mt-1 text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                  {t.specimenQuoteSource}
                </div>
              </div>
            </div>
          </div>

          {/* 3-Column Hairline Spec Strip */}
          <div className="grid gap-5 border-t border-black/[0.07] pt-5 sm:grid-cols-3 dark:border-white/[0.08]">
            {t.landingPillars.map((pillar) => (
              <div key={pillar.code} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                    {pillar.code}
                  </span>
                  <span className="text-[14px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                    {pillar.title}
                  </span>
                </div>
                <p className="text-[12px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
                  {pillar.desc}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Sign In / Register + Guest Sandbox Panel */}
        <div className="rounded-2xl border border-black/[0.08] bg-white p-6 shadow-[0_8px_30px_rgba(9,9,11,0.06)] sm:p-7 dark:border-white/[0.1] dark:bg-[#111113] lg:col-span-5">
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-[#F4F4F5] p-1 dark:bg-black/50">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`rounded-md py-1.5 text-[14px] leading-[1.4] font-medium transition ${
                mode === "login"
                  ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                  : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
              }`}
            >
              {t.authTabLogin}
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`rounded-md py-1.5 text-[14px] leading-[1.4] font-medium transition ${
                mode === "register"
                  ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                  : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
              }`}
            >
              {t.authTabRegister}
            </button>
          </div>

          <p className="mb-5 text-[12px] leading-[1.5] text-[#71717A] dark:text-[#A1A1AA]">
            {mode === "login" ? t.authCardSubtitleLogin : t.authCardSubtitleRegister}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                  {t.authNameLabel}
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t.authNamePlaceholder}
                  className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none transition focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                {t.authEmailLabel}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none transition focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                {t.authPasswordLabel}
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none transition focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || guestSubmitting}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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

          <div className="my-5 flex items-center gap-3 text-[12px] leading-[1.4] text-[#71717A]">
            <div className="h-px flex-1 bg-black/[0.07] dark:bg-white/[0.08]" />
            <span>{t.authOrDivider}</span>
            <div className="h-px flex-1 bg-black/[0.07] dark:bg-white/[0.08]" />
          </div>

          <div className="space-y-2.5 text-center">
            <button
              type="button"
              disabled={submitting || guestSubmitting}
              onClick={handleGuest}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-black/[0.1] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
            >
              {guestSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowRight className="h-4 w-4" />
              )}
              <span>{t.authGuestBtn}</span>
            </button>
            <p className="text-[12px] leading-[1.45] text-[#71717A] dark:text-[#A1A1AA]">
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
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.08] bg-white px-4 py-2.5 dark:border-white/[0.1] dark:bg-[#111113]">
          <div className="inline-flex items-center gap-2 text-[12px] leading-[1.4] text-[#52525B] dark:text-[#A1A1AA]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#09090B] dark:bg-[#FAFAFA]" />
            <span>{t.guestBannerText(user.quota.batches_used, user.quota.max_batches)}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowUpgradeModal(true)}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-3 text-[12px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
