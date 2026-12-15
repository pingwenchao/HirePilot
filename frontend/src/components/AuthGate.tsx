"use client";

import { useState } from "react";
import { ArrowRight, CheckCircle2, Loader2, Lock, Sparkles } from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { BrandLogo } from "@/components/BrandLogo";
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
      <div className="mx-auto grid max-w-5xl items-center gap-10 py-6 lg:grid-cols-12 lg:py-12">
        {/* Left: Calm Apple Editorial Value Proposition */}
        <div className="space-y-6 lg:col-span-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-black/[0.08] bg-white px-3.5 py-1 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]">
            <Lock className="h-3.5 w-3.5 text-[#0071E3] dark:text-[#2997FF]" />
            <span>{t.authBadge}</span>
          </div>

          <div className="flex items-center gap-3">
            <BrandLogo className="h-10 w-10" />
            <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.authHeroTitle}
            </h1>
          </div>

          <p className="text-[14px] leading-[1.6] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.authHeroSubtitle}
          </p>

          <ul className="space-y-3 pt-1">
            {t.authHighlights.map((item, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2.5 text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0071E3] dark:text-[#2997FF]" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Right: Sign In / Register + Guest Sandbox Card */}
        <div className="rounded-2xl border border-black/[0.08] bg-white p-7 shadow-sm dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-6">
          <div className="mb-6 inline-flex w-full rounded-full bg-[#F5F5F7] p-1 dark:bg-black/50">
            <button
              type="button"
              onClick={() => setMode("login")}
              className={`flex-1 rounded-full py-2 text-[14px] leading-[1.4] font-medium transition ${
                mode === "login"
                  ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                  : "text-[#6E6E73] dark:text-[#A1A1A6]"
              }`}
            >
              {t.authTabLogin}
            </button>
            <button
              type="button"
              onClick={() => setMode("register")}
              className={`flex-1 rounded-full py-2 text-[14px] leading-[1.4] font-medium transition ${
                mode === "register"
                  ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                  : "text-[#6E6E73] dark:text-[#A1A1A6]"
              }`}
            >
              {t.authTabRegister}
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.authNameLabel}
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t.authNamePlaceholder}
                  className="h-10 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 text-[14px] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                {t.authEmailLabel}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="h-10 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 text-[14px] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                {t.authPasswordLabel}
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="h-10 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 text-[14px] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting || guestSubmitting}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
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

          <div className="my-5 flex items-center gap-3 text-[12px] leading-[1.4] text-[#6E6E73]">
            <div className="h-px flex-1 bg-black/[0.07] dark:bg-white/[0.08]" />
            <span>{t.authOrDivider}</span>
            <div className="h-px flex-1 bg-black/[0.07] dark:bg-white/[0.08]" />
          </div>

          <div className="space-y-2 text-center">
            <button
              type="button"
              disabled={submitting || guestSubmitting}
              onClick={handleGuest}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[#0071E3]/30 bg-[#0071E3]/[0.06] px-4 text-[14px] leading-[1.4] font-medium text-[#0071E3] transition hover:bg-[#0071E3]/10 disabled:opacity-50 dark:border-[#2997FF]/35 dark:bg-[#2997FF]/10 dark:text-[#2997FF]"
            >
              {guestSubmitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>{t.authGuestBtn}</span>
            </button>
            <p className="text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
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
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0071E3]/25 bg-white px-5 py-3 dark:border-[#2997FF]/30 dark:bg-[#161617]">
          <span className="text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.guestBannerText(user.quota.batches_used, user.quota.max_batches)}
          </span>
          <button
            type="button"
            onClick={() => setShowUpgradeModal(true)}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-[#0071E3] px-3 text-[12px] leading-[1.4] font-medium text-white hover:bg-[#0071E3]/90 dark:bg-[#2997FF] dark:text-[#1D1D1F]"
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
