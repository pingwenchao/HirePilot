"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  const joinInvalidMsgRef = useRef(t.joinInvalidMsg);
  joinInvalidMsgRef.current = t.joinInvalidMsg;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    previewPublicInvite(code)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : joinInvalidMsgRef.current);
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
      toast.error(err instanceof Error ? err.message : t.joinInvalidMsg);
      setJoining(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[#71717A] dark:text-[#A1A1AA]" />
      </div>
    );
  }

  if (error || !preview) {
    return (
      <div className="mx-auto max-w-md space-y-4 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-8 text-center dark:border-white/[0.1] dark:bg-[#111113]">
        <h1 className="text-[17px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
          {error || t.joinInvalidMsg}
        </h1>
        <Link
          href="/"
          className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
    <div className="mx-auto max-w-lg py-6 sm:py-10">
      <div className="space-y-6 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-8 shadow-sm dark:border-white/[0.1] dark:bg-[#111113]">
        <div className="inline-flex items-center gap-1.5 rounded-md bg-[#F4F4F5] px-3 py-1 text-[12px] font-medium text-[#09090B] dark:bg-[#18181B] dark:text-[#FAFAFA]">
          <Users className="h-3.5 w-3.5" />
          <span>{t.joinPageBadge}</span>
        </div>

        <div className="space-y-2">
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {preview.workspace_name}
          </h1>
          {preview.description && (
            <p className="text-[14px] leading-[1.55] text-[#71717A] dark:text-[#A1A1AA]">
              {preview.description}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2 text-[12px] leading-[1.4]">
          <span className="rounded-md bg-[#F4F4F5] px-3 py-1 font-medium text-[#09090B] dark:bg-[#18181B] dark:text-[#FAFAFA]">
            {t.joinPageRoleHint(roleLabel)}
          </span>
          <span className="rounded-md bg-[#F4F4F5] px-3 py-1 font-medium text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
            {t.wsMembersCount(preview.member_count)}
          </span>
        </div>

        {authLoading ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-[#71717A] dark:text-[#A1A1AA]" />
          </div>
        ) : !isAuthenticated ? (
          <div className="space-y-3 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 dark:border-white/[0.1] dark:bg-[#18181B]">
            <p className="text-[14px] leading-[1.5] text-[#09090B] dark:text-[#FAFAFA]">
              {t.joinSignInPrompt}
            </p>
            <button
              type="button"
              onClick={() => setShowAuthPrompt(true)}
              className="inline-flex h-10 items-center rounded-lg bg-[#09090B] px-6 text-[14px] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
            >
              {t.joinSignInBtn}
            </button>
          </div>
        ) : isGuest ? (
          <div className="space-y-3 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 dark:border-white/[0.1] dark:bg-[#18181B]">
            <div className="text-[14px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
              {t.wsGuestBlockedTitle}
            </div>
            <p className="text-[12px] leading-[1.5] text-[#71717A] dark:text-[#A1A1AA]">
              {t.wsGuestBlockedDesc}
            </p>
            <button
              type="button"
              onClick={() => openAccountSettingsModal("profile")}
              className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-4 text-[14px] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#09090B] px-6 text-[14px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
              className="inline-flex h-10 items-center rounded-lg border border-black/[0.08] px-4 text-[14px] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            >
              {t.confirmCancelBtn}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
