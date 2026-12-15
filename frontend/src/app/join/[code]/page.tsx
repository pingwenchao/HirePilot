"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Users } from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { useToast } from "@/components/ToastProvider";
import {
  PublicInvitePreview,
  joinWorkspaceByCode,
  openAccountSettingsModal,
  previewPublicInvite,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

export default function JoinWorkspacePage() {
  const params = useParams<{ code: string }>();
  return <JoinWorkspaceView code={params.code} />;
}

function JoinWorkspaceView({ code }: { code: string }) {
  const router = useRouter();
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { refreshWorkspaces, selectWorkspace } = useWorkspace();
  const { t } = useI18n();
  const { toast } = useToast();

  const [preview, setPreview] = useState<PublicInvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [showAuthPrompt, setShowAuthPrompt] = useState(false);

  useEffect(() => {
    let active = true;
    previewPublicInvite(code)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Invite link is invalid or expired.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [code]);

  const handleJoin = async () => {
    setJoining(true);
    try {
      const joined = await joinWorkspaceByCode(code);
      await refreshWorkspaces();
      selectWorkspace(joined.id);
      toast.success(t.wsJoinedMsg(joined.name));
      router.push("/");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to join workspace.");
      setJoining(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[#6E6E73]" />
      </div>
    );
  }

  if (error || !preview) {
    return (
      <div className="mx-auto max-w-md space-y-4 rounded-2xl border border-black/[0.08] bg-white p-8 text-center dark:border-white/[0.1] dark:bg-[#161617]">
        <h1 className="text-[17px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          {error || "Invite link unavailable."}
        </h1>
        <Link
          href="/"
          className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-5 text-[14px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
        >
          {t.backToConsole}
        </Link>
      </div>
    );
  }

  if (showAuthPrompt && !isAuthenticated) {
    return (
      <AuthGate>
        <div />
      </AuthGate>
    );
  }

  const isGuest = user?.role === "guest";
  const roleLabel = preview.role === "viewer" ? t.wsRoleViewer : t.wsRoleMember;

  return (
    <div className="mx-auto max-w-lg py-10">
      <div className="space-y-6 rounded-2xl border border-black/[0.08] bg-white p-8 shadow-sm dark:border-white/[0.1] dark:bg-[#161617]">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#0071E3]/10 px-3 py-1 text-[12px] font-medium text-[#0071E3] dark:text-[#2997FF]">
          <Users className="h-3.5 w-3.5" />
          <span>{t.joinPageBadge}</span>
        </div>

        <div className="space-y-2">
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {preview.workspace_name}
          </h1>
          {preview.description && (
            <p className="text-[14px] leading-[1.55] text-[#6E6E73] dark:text-[#A1A1A6]">
              {preview.description}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2 text-[12px] leading-[1.4]">
          <span className="rounded-full bg-[#F5F5F7] px-3 py-1 font-medium text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#F5F5F7]">
            {t.joinPageRoleHint(roleLabel)}
          </span>
          <span className="rounded-full bg-[#F5F5F7] px-3 py-1 font-medium text-[#6E6E73] dark:bg-white/[0.08] dark:text-[#A1A1A6]">
            {t.wsMembersCount(preview.member_count)}
          </span>
        </div>

        {!authLoading && !isAuthenticated ? (
          <div className="space-y-3 rounded-2xl border border-black/[0.08] bg-[#F5F5F7]/70 p-4 dark:border-white/[0.1] dark:bg-black/40">
            <p className="text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.joinSignInPrompt}
            </p>
            <button
              type="button"
              onClick={() => setShowAuthPrompt(true)}
              className="inline-flex h-10 items-center rounded-full bg-[#1D1D1F] px-6 text-[14px] font-medium text-white hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
            >
              {t.joinSignInBtn}
            </button>
          </div>
        ) : isGuest ? (
          <div className="space-y-3 rounded-2xl border border-[#0071E3]/25 bg-[#0071E3]/[0.05] p-4 dark:border-[#2997FF]/30 dark:bg-[#2997FF]/[0.08]">
            <div className="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.wsGuestBlockedTitle}
            </div>
            <p className="text-[12px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.wsGuestBlockedDesc}
            </p>
            <button
              type="button"
              onClick={() => openAccountSettingsModal("profile")}
              className="inline-flex h-9 items-center rounded-full bg-[#0071E3] px-4 text-[14px] font-medium text-white dark:bg-[#2997FF] dark:text-[#1D1D1F]"
            >
              {t.guestUpgradeBtn}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              disabled={joining}
              onClick={handleJoin}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1D1D1F] px-6 text-[14px] font-medium text-white hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
            >
              {joining ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              <span>{t.joinPageBtn}</span>
            </button>
            <Link
              href="/"
              className="inline-flex h-10 items-center rounded-full border border-black/[0.08] px-4 text-[14px] font-medium text-[#1D1D1F] dark:border-white/[0.12] dark:text-[#F5F5F7]"
            >
              {t.confirmCancelBtn}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
