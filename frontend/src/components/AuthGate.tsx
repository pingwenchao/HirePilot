"use client";

import { useState } from "react";
import { AlertTriangle, ArrowRight, RefreshCw } from "lucide-react";
import { AccountSettingsModal } from "@/components/AccountSettingsModal";
import { LandingPage } from "@/components/LandingPage";
import { KpiRowSkeleton, TableSkeleton } from "@/components/Skeletons";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading, networkError, isAuthenticated, login, register, startGuest, retryAuth, logout } = useAuth();
  const { t } = useI18n();
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  if (loading) {
    return (
      <div className="mx-auto max-w-[1160px] space-y-6 px-4 py-8 sm:px-8">
        <KpiRowSkeleton count={4} />
        <TableSkeleton rows={5} />
      </div>
    );
  }

  if (networkError && !user) {
    return (
      <div className="mx-auto max-w-md px-4 py-20">
        <div className="space-y-4 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-7 text-center shadow-card-sm">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
            {t.networkErrorRetryTitle}
          </h2>
          <p className="text-[14px] leading-[1.6] text-[var(--hp-text-secondary)]">
            {t.networkErrorRetryDesc}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={retryAuth}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--hp-accent)] px-4 text-[14px] font-medium text-white transition hover:opacity-90"
            >
              <RefreshCw className="h-4 w-4" />
              <span>{t.retryLoadBtn}</span>
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex h-10 items-center rounded-xl border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-4 text-[14px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)]"
            >
              {t.navSignOut}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <LandingPage onLogin={login} onRegister={register} onStartGuest={startGuest} />;
  }

  return (
    <div className="space-y-6">
      {user.role === "guest" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-4 py-2.5 shadow-card-sm">
          <div className="inline-flex min-w-0 items-center gap-2 text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--hp-accent)]" />
            <span>{t.guestBannerText(user.quota.batches_used, user.quota.max_batches)}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowUpgradeModal(true)}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)] transition hover:opacity-90"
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
