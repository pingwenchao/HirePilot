"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  CheckCircle2,
  Copy,
  History,
  KeyRound,
  Link2,
  Loader2,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  AuditLogItem,
  ByokTestResult,
  WebhookEventType,
  WebhookProvider,
  WorkspaceDetail,
  WorkspaceInviteItem,
  WorkspaceWebhookTestResult,
  createWorkspace,
  createWorkspaceInvite,
  deleteWorkspace,
  getWorkspaceDetail,
  isQuotaExceededError,
  joinWorkspaceByCode,
  listWorkspaceAuditLogs,
  listWorkspaceInvites,
  openAccountSettingsModal,
  removeWorkspaceMember,
  revokeWorkspaceInvite,
  testWorkspaceByok,
  testWorkspaceWebhook,
  updateWorkspace,
  updateWorkspaceMemberRole,
  updateWorkspaceWebhook,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const TEAM_BYOK_PRESETS = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    model: "gemini-2.5-flash",
  },
  {
    label: "SiliconFlow",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
] as const;

interface Props {
  open: boolean;
  mode: "create" | "join" | "settings";
  initialTab?: "members" | "byok" | "webhooks" | "audit" | "general";
  onClose: () => void;
}

export function WorkspaceModal({
  open,
  mode,
  initialTab = "members",
  onClose,
}: Props) {
  const { user } = useAuth();
  const { activeWorkspaceId, refreshWorkspaces, selectWorkspace } = useWorkspace();
  const { t } = useI18n();
  const { toast } = useToast();

  // Create & Join form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createQuotaBlocked, setCreateQuotaBlocked] = useState(false);

  // Settings mode state
  const [tab, setTab] = useState<"members" | "byok" | "webhooks" | "audit" | "general">(initialTab);
  const [detail, setDetail] = useState<WorkspaceDetail | null>(null);
  const [invites, setInvites] = useState<WorkspaceInviteItem[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Invite creation
  const [inviteRole, setInviteRole] = useState<"member" | "viewer">("member");
  const [inviteExpiry, setInviteExpiry] = useState<number | null>(168);
  const [creatingInvite, setCreatingInvite] = useState(false);

  // Team BYOK
  const [byokEnabled, setByokEnabled] = useState(false);
  const [byokBaseUrl, setByokBaseUrl] = useState("https://api.openai.com/v1");
  const [byokModel, setByokModel] = useState("gpt-4o-mini");
  const [byokApiKey, setByokApiKey] = useState("");
  const [testingByok, setTestingByok] = useState(false);
  const [testResult, setTestResult] = useState<ByokTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  // General & dissolve
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [confirmRemoveUserId, setConfirmRemoveUserId] = useState<string | null>(null);
  const [confirmClearByok, setConfirmClearByok] = useState(false);

  // Webhooks
  const [whEnabled, setWhEnabled] = useState(false);
  const [whProvider, setWhProvider] = useState<WebhookProvider>("feishu");
  const [whUrl, setWhUrl] = useState("");
  const [whEvents, setWhEvents] = useState<WebhookEventType[]>([
    "batch_completed",
    "s_tier_candidate_found",
  ]);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [whTestResult, setWhTestResult] = useState<WorkspaceWebhookTestResult | null>(null);
  const [whTestError, setWhTestError] = useState<string | null>(null);

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditActionFilter, setAuditActionFilter] = useState("");
  const [loadingAudit, setLoadingAudit] = useState(false);

  const loadSettingsData = useCallback(async () => {
    if (!activeWorkspaceId) return;
    setDetail(null);
    setDetailError(null);
    setLoadingDetail(true);
    try {
      const ws = await getWorkspaceDetail(activeWorkspaceId);
      setDetail(ws);
      setEditName(ws.name);
      setEditDesc(ws.description || "");
      setByokEnabled(ws.byok.byok_enabled);
      setByokBaseUrl(ws.byok.byok_base_url || "https://api.openai.com/v1");
      setByokModel(ws.byok.byok_model || "gpt-4o-mini");
      setByokApiKey("");
      if (ws.webhook) {
        setWhEnabled(ws.webhook.enabled);
        setWhProvider((ws.webhook.provider as WebhookProvider) || "feishu");
        setWhEvents(
          (ws.webhook.events?.length
            ? ws.webhook.events
            : ["batch_completed", "s_tier_candidate_found"]) as WebhookEventType[]
        );
        setWhUrl("");
      }
      if (ws.role === "owner") {
        const inv = await listWorkspaceInvites(activeWorkspaceId);
        setInvites(inv);
      } else {
        setInvites([]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load workspace.";
      setDetailError(msg);
      toast.error(msg);
    } finally {
      setLoadingDetail(false);
    }
  }, [activeWorkspaceId, toast]);

  useEffect(() => {
    if (!open) return;
    setCreateQuotaBlocked(false);
    setConfirmDissolve(false);
    setConfirmRemoveUserId(null);
    setConfirmClearByok(false);
    setTestResult(null);
    setTestError(null);
    setWhTestResult(null);
    setWhTestError(null);
    setAuditOffset(0);
    if (mode === "settings") {
      setTab(initialTab);
      loadSettingsData();
    } else if (mode === "create") {
      setName("");
      setDescription("");
    } else {
      setJoinCode("");
    }
  }, [open, mode, initialTab, loadSettingsData]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  const loadAuditLogs = useCallback(
    async (offsetVal: number, actionFilter: string) => {
      if (!activeWorkspaceId || detail?.role !== "owner") return;
      setLoadingAudit(true);
      try {
        const res = await listWorkspaceAuditLogs(activeWorkspaceId, {
          action: actionFilter || undefined,
          limit: 15,
          offset: offsetVal,
        });
        setAuditLogs(res.items);
        setAuditTotal(res.total);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to load audit logs.");
      } finally {
        setLoadingAudit(false);
      }
    },
    [activeWorkspaceId, detail?.role, toast]
  );

  useEffect(() => {
    if (open && mode === "settings" && tab === "audit" && detail?.role === "owner") {
      loadAuditLogs(auditOffset, auditActionFilter);
    }
  }, [open, mode, tab, detail?.role, auditOffset, auditActionFilter, loadAuditLogs]);

  if (!open || !user) return null;

  const isGuest = user.role === "guest";
  const isOwner = detail?.role === "owner";

  const formatRole = (role: string) => {
    if (role === "owner") return t.wsRoleOwner;
    if (role === "viewer") return t.wsRoleViewer;
    return t.wsRoleMember;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setCreateQuotaBlocked(false);
    try {
      const created = await createWorkspace({
        name: name.trim(),
        description: description.trim() || undefined,
      });
      await refreshWorkspaces();
      selectWorkspace(created.id);
      toast.success(t.wsCreatedMsg(created.name));
      onClose();
    } catch (err) {
      if (isQuotaExceededError(err)) {
        setCreateQuotaBlocked(true);
      }
      toast.error(err instanceof Error ? err.message : "Failed to create workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setSubmitting(true);
    try {
      const joined = await joinWorkspaceByCode(joinCode.trim());
      await refreshWorkspaces();
      selectWorkspace(joined.id);
      toast.success(t.wsJoinedMsg(joined.name));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to join workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateInvite = async () => {
    if (!detail) return;
    setCreatingInvite(true);
    try {
      const created = await createWorkspaceInvite(detail.id, {
        role: inviteRole,
        max_uses: 20,
        expires_in_hours: inviteExpiry,
      });
      setInvites((prev) => [created, ...prev]);
      toast.success(t.wsInviteLinkCreated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to generate invite.");
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInvite = async (code: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/join/${code}`);
      toast.success(t.wsInviteCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!detail) return;
    try {
      await revokeWorkspaceInvite(detail.id, inviteId);
      setInvites((prev) => prev.filter((item) => item.id !== inviteId));
      toast.success(t.shareRevokedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke invite.");
    }
  };

  const handleRoleChange = async (memberUserId: string, nextRole: "owner" | "member" | "viewer") => {
    if (!detail) return;
    try {
      const updated = await updateWorkspaceMemberRole(detail.id, memberUserId, nextRole);
      setDetail(updated);
      refreshWorkspaces().catch(() => {});
      toast.success(t.wsSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update role.");
    }
  };

  const handleRemoveMember = async (memberUserId: string) => {
    if (!detail) return;
    try {
      await removeWorkspaceMember(detail.id, memberUserId);
      if (memberUserId === user.id) {
        selectWorkspace(null);
        await refreshWorkspaces();
        onClose();
        return;
      }
      await loadSettingsData();
      refreshWorkspaces().catch(() => {});
      toast.success(t.wsSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove member.");
    }
  };

  const handleTestByok = async () => {
    if (!detail) return;
    setTestingByok(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await testWorkspaceByok(detail.id, {
        base_url: byokBaseUrl.trim() || undefined,
        model: byokModel.trim() || undefined,
        api_key: byokApiKey.trim() || undefined,
      });
      setTestResult(res);
      toast.success(t.byokTestSuccess(res.model, res.latency_ms));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Team connection test failed.";
      setTestError(msg);
      toast.error(msg);
    } finally {
      setTestingByok(false);
    }
  };

  const handleSaveByok = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSubmitting(true);
    try {
      const updated = await updateWorkspace(detail.id, {
        byok: {
          byok_enabled: byokEnabled,
          byok_base_url: byokBaseUrl.trim(),
          byok_model: byokModel.trim(),
          ...(byokApiKey.trim() ? { byok_api_key: byokApiKey.trim() } : {}),
        },
      });
      setDetail(updated);
      setByokApiKey("");
      await refreshWorkspaces();
      toast.success(t.wsSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save Team BYOK.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleClearByok = async () => {
    if (!detail) return;
    setSubmitting(true);
    try {
      const updated = await updateWorkspace(detail.id, {
        byok: { clear_byok_key: true, byok_enabled: false },
      });
      setDetail(updated);
      setByokEnabled(false);
      setTestResult(null);
      setTestError(null);
      await refreshWorkspaces();
      toast.success(t.wsSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to clear Team API key.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !editName.trim()) return;
    setSubmitting(true);
    try {
      const updated = await updateWorkspace(detail.id, {
        name: editName.trim(),
        description: editDesc.trim(),
      });
      setDetail(updated);
      await refreshWorkspaces();
      toast.success(t.wsSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDissolve = async () => {
    if (!detail) return;
    if (!confirmDissolve) {
      setConfirmDissolve(true);
      return;
    }
    setSubmitting(true);
    try {
      await deleteWorkspace(detail.id);
      selectWorkspace(null);
      await refreshWorkspaces();
      toast.success(t.wsDissolvedMsg);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete workspace.");
    } finally {
      setSubmitting(false);
    }
  };

  const modalTitle =
    mode === "create"
      ? t.wsCreateTitle
      : mode === "join"
        ? t.wsJoinTitle
        : detail?.name || t.wsSettingsBtn;

  return (
    <div
      onClick={() => !submitting && onClose()}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#111113]"
      >
        <div className="flex items-center justify-between gap-3 border-b border-black/[0.08] px-4 py-3.5 sm:px-6 sm:py-4 dark:border-white/[0.1]">
          <div className="min-w-0">
            <h2 className="truncate text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {modalTitle}
            </h2>
            {(mode === "create" || mode === "join") && (
              <p className="mt-0.5 text-[12px] leading-[1.45] text-[#71717A] dark:text-[#A1A1AA]">
                {mode === "create" ? t.wsCreateSubtitle : t.wsJoinSubtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B] dark:border-white/[0.12] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06] dark:hover:text-[#FAFAFA]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {(mode === "create" || mode === "join") && isGuest ? (
          <div className="space-y-4 p-4 sm:p-6">
            <div className="space-y-2 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#18181B]/70">
              <div className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
                {t.wsGuestBlockedTitle}
              </div>
              <p className="text-[14px] leading-[1.55] text-[#71717A] dark:text-[#A1A1AA]">
                {t.wsGuestBlockedDesc}
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    openAccountSettingsModal("profile");
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                >
                  <span>{t.guestUpgradeBtn}</span>
                </button>
              </div>
            </div>
          </div>
        ) : mode === "create" ? (
          <form onSubmit={handleCreate} className="space-y-5 p-4 sm:p-6">
            {createQuotaBlocked && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/80 px-4 py-3 text-[12px] leading-[1.45] dark:border-amber-700/40 dark:bg-amber-950/30">
                <span className="text-[#09090B] dark:text-[#FAFAFA]">
                  {t.quotaUnlockCtaDesc}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    openAccountSettingsModal("byok");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[12px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t.connectByokBtn}</span>
                </button>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                {t.wsNameLabel}
              </label>
              <input
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.wsNamePlaceholder}
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                {t.wsDescLabel}
              </label>
              <input
                type="text"
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t.wsDescPlaceholder}
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
              >
                {t.confirmCancelBtn}
              </button>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t.wsCreateSubmit}</span>
              </button>
            </div>
          </form>
        ) : mode === "join" ? (
          <form onSubmit={handleJoin} className="space-y-5 p-4 sm:p-6">
            <div>
              <input
                type="text"
                required
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                placeholder={t.wsJoinCodePlaceholder}
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 font-mono text-[14px] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
              >
                {t.confirmCancelBtn}
              </button>
              <button
                type="submit"
                disabled={submitting || !joinCode.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t.wsJoinSubmit}</span>
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5 border-b border-black/[0.08] px-4 py-2.5 sm:px-6 dark:border-white/[0.1]">
              {(
                [
                  { key: "members", label: t.wsTabMembers, icon: Users, ownerOnly: false },
                  { key: "byok", label: t.wsTabByok, icon: KeyRound, ownerOnly: false },
                  { key: "webhooks", label: "Webhooks", icon: Bell, ownerOnly: true },
                  { key: "audit", label: "Audit Log", icon: History, ownerOnly: true },
                  { key: "general", label: t.wsTabGeneral, icon: Settings2, ownerOnly: false },
                ] as const
              )
                .filter((item) => !item.ownerOnly || isOwner)
                .map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] leading-[1.4] font-medium transition ${
                    tab === key
                      ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                      : "bg-[#F4F4F5] text-[#71717A] hover:text-[#09090B] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-4 sm:p-6">
              {loadingDetail ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-[#71717A] dark:text-[#A1A1AA]" />
                </div>
              ) : detailError || !detail ? (
                <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/70 p-5 text-center dark:border-rose-900/50 dark:bg-rose-950/25">
                  <p className="text-[14px] text-rose-700 dark:text-rose-200">
                    {detailError || t.loadErrorRetryTitle}
                  </p>
                  <button
                    type="button"
                    onClick={loadSettingsData}
                    className="inline-flex h-8 items-center rounded-lg bg-[#09090B] px-4 text-[12px] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  >
                    {t.retryBtn}
                  </button>
                </div>
              ) : (
                <>
                  {tab === "members" && (
                    <div className="space-y-6">
                      {/* Member list */}
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                          <span>{t.wsMembersCount(detail.members.length)}</span>
                        </div>
                        <div className="space-y-2">
                          {detail.members.map((m) => (
                            <div
                              key={m.user_id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 px-3.5 py-2.5 dark:border-white/[0.1] dark:bg-[#18181B]/60"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-[14px] leading-[1.4] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                                  {m.name}
                                  {m.user_id === user.id && (
                                    <span className="ml-1.5 text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                                      {t.youBadge}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                                  {m.email || formatRole(m.role)}
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                {isOwner ? (
                                  <select
                                    value={m.role}
                                    onChange={(e) =>
                                      handleRoleChange(
                                        m.user_id,
                                        e.target.value as "owner" | "member" | "viewer"
                                      )
                                    }
                                    className="h-8 rounded-lg border border-black/[0.08] bg-white px-2.5 text-[12px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                                  >
                                    <option value="owner" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleOwner}</option>
                                    <option value="member" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleMember}</option>
                                    <option value="viewer" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleViewer}</option>
                                  </select>
                                ) : (
                                  <span className="rounded-md bg-white px-2.5 py-0.5 text-[12px] font-medium text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                                    {formatRole(m.role)}
                                  </span>
                                )}

                                {(isOwner || m.user_id === user.id) && (
                                  confirmRemoveUserId === m.user_id ? (
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setConfirmRemoveUserId(null);
                                          handleRemoveMember(m.user_id);
                                        }}
                                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-rose-700"
                                      >
                                        {m.user_id === user.id ? t.wsConfirmLeaveBtn : t.wsConfirmRemoveBtn}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRemoveUserId(null)}
                                        className="rounded-lg border border-black/[0.08] px-2 py-1 text-[12px] text-[#71717A] dark:border-white/[0.12] dark:text-[#A1A1AA]"
                                      >
                                        {t.confirmCancelBtn}
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveUserId(m.user_id)}
                                      className="rounded-lg border border-black/[0.08] px-2.5 py-1 text-[12px] font-medium text-rose-600 hover:bg-rose-50 dark:border-white/[0.12] dark:text-rose-400 dark:hover:bg-rose-950/30"
                                    >
                                      {m.user_id === user.id ? t.wsLeaveTeamBtn : t.wsRemoveMemberBtn}
                                    </button>
                                  )
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Owner Invite Generator */}
                      {isOwner && (
                        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-white p-4 dark:border-white/[0.1] dark:bg-[#18181B]/50">
                          <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                            <UserPlus className="h-4 w-4 text-[#09090B] dark:text-[#FAFAFA]" />
                            <span>{t.wsInviteCreateTitle}</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <select
                              value={inviteRole}
                              onChange={(e) =>
                                setInviteRole(e.target.value as "member" | "viewer")
                              }
                              className="h-9 rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 px-3 text-[12px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                            >
                              <option value="member" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleMember}</option>
                              <option value="viewer" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleViewer}</option>
                            </select>
                            <select
                              value={inviteExpiry === null ? "never" : String(inviteExpiry)}
                              onChange={(e) =>
                                setInviteExpiry(
                                  e.target.value === "never" ? null : Number(e.target.value)
                                )
                              }
                              className="h-9 rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 px-3 text-[12px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                            >
                              <option value="24" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiry24h}</option>
                              <option value="168" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiry7d}</option>
                              <option value="never" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiryNever}</option>
                            </select>
                            <button
                              type="button"
                              disabled={creatingInvite}
                              onClick={handleCreateInvite}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[12px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                            >
                              {creatingInvite ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Link2 className="h-3.5 w-3.5" />
                              )}
                              <span>{t.wsInviteCreateTitle}</span>
                            </button>
                          </div>

                          {invites.length > 0 && (
                            <div className="space-y-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                              <div className="text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                {t.wsInviteActiveTitle}
                              </div>
                              {invites.map((inv) => (
                                <div
                                  key={inv.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-[#F4F4F5]/60 px-3 py-2 dark:border-white/[0.08] dark:bg-[#111113]"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-mono text-[12px] text-[#09090B] dark:text-[#FAFAFA]">
                                      /join/{inv.code}
                                    </div>
                                    <div className="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                                      {formatRole(inv.role)} ·{" "}
                                      {t.wsInviteUsesLabel(inv.used_count, inv.max_uses)}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleCopyInvite(inv.code)}
                                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2.5 text-[12px] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                                    >
                                      <Copy className="h-3 w-3" />
                                      <span>{t.wsInviteCopyBtn}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRevokeInvite(inv.id)}
                                      aria-label={t.shareRevokeBtn}
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#71717A] hover:bg-rose-50 hover:text-rose-600 dark:text-[#A1A1AA] dark:hover:bg-rose-950/30"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {tab === "byok" && (
                    <form onSubmit={handleSaveByok} className="space-y-4">
                      <div className="flex items-center gap-2.5 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 px-4 py-3 text-[12px] leading-[1.45] font-medium text-[#09090B] dark:border-white/[0.1] dark:bg-[#18181B]/70 dark:text-[#FAFAFA]">
                        <Sparkles className="h-4 w-4 shrink-0 text-[#09090B] dark:text-[#FAFAFA]" />
                        <span>{t.wsTeamByokDesc}</span>
                      </div>

                      {!isOwner ? (
                        <div className="rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#18181B]/60 dark:text-[#A1A1AA]">
                          <div className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            {detail.byok.byok_enabled
                              ? t.wsTeamByokActiveTag
                              : t.wsTeamByokTitle}
                          </div>
                          <p className="mt-1 text-[12px]">{t.wsTeamByokOwnerOnly}</p>
                        </div>
                      ) : (
                        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 p-4 dark:border-white/[0.1] dark:bg-[#18181B]/60">
                          <div className="space-y-1.5">
                            <div className="text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                              {t.byokPresetsLabel}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {TEAM_BYOK_PRESETS.map((preset) => (
                                <button
                                  key={preset.label}
                                  type="button"
                                  onClick={() => {
                                    setByokBaseUrl(preset.baseUrl);
                                    setByokModel(preset.model);
                                    setTestResult(null);
                                    setTestError(null);
                                  }}
                                  className={`rounded-lg border px-3 py-1 text-[12px] font-medium transition ${
                                    byokBaseUrl.trim() === preset.baseUrl
                                      ? "border-[#09090B] bg-[#09090B] text-white dark:border-[#FAFAFA] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                                      : "border-black/[0.08] bg-white text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                                  }`}
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <label className="flex cursor-pointer items-center gap-2.5 text-[14px] text-[#09090B] dark:text-[#FAFAFA]">
                            <input
                              type="checkbox"
                              checked={byokEnabled}
                              onChange={(e) => setByokEnabled(e.target.checked)}
                              className="rounded border-black/20"
                            />
                            <span>{t.wsTeamByokTitle}</span>
                          </label>

                          <div className="grid gap-3 sm:grid-cols-2">
                            <div>
                              <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                {t.settingsByokBaseUrl}
                              </label>
                              <input
                                type="url"
                                value={byokBaseUrl}
                                onChange={(e) => setByokBaseUrl(e.target.value)}
                                className="h-9 w-full rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.14] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                {t.settingsByokModel}
                              </label>
                              <input
                                type="text"
                                value={byokModel}
                                onChange={(e) => setByokModel(e.target.value)}
                                className="h-9 w-full rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.14] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                              />
                            </div>
                          </div>

                          <div>
                            <div className="mb-1 flex items-center justify-between text-[12px]">
                              <span className="font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                {t.settingsByokKeyLabel}
                              </span>
                              {detail.byok.byok_has_key && (
                                confirmClearByok ? (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmClearByok(false);
                                        handleClearByok();
                                      }}
                                      className="rounded-lg bg-rose-600 px-2.5 py-0.5 text-[12px] font-medium text-white hover:bg-rose-700"
                                    >
                                      {t.byokConfirmClearBtn}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmClearByok(false)}
                                      className="text-[12px] text-[#71717A] hover:underline dark:text-[#A1A1AA]"
                                    >
                                      {t.confirmCancelBtn}
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmClearByok(true)}
                                    className="font-medium text-rose-600 hover:underline dark:text-rose-400"
                                  >
                                    {t.settingsByokClearBtn}
                                  </button>
                                )
                              )}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <input
                                type="password"
                                value={byokApiKey}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setByokApiKey(v);
                                  if (v.trim()) setByokEnabled(true);
                                }}
                                placeholder={
                                  detail.byok.byok_has_key
                                    ? t.settingsByokStoredHint(detail.byok.byok_key_hint)
                                    : "sk-..."
                                }
                                className="h-9 min-w-0 w-full rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] sm:flex-1 dark:border-white/[0.14] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                              />
                              <button
                                type="button"
                                disabled={
                                  testingByok || (!byokApiKey.trim() && !detail.byok.byok_has_key)
                                }
                                onClick={handleTestByok}
                                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-3.5 text-[12px] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-45 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                              >
                                {testingByok && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                <span>{testingByok ? t.byokTestingBtn : t.byokTestBtn}</span>
                              </button>
                            </div>
                            {testResult && (
                              <div className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  {t.byokTestSuccess(testResult.model, testResult.latency_ms)}
                                </span>
                              </div>
                            )}
                            {testError && (
                              <div className="mt-2 text-[12px] text-rose-600 dark:text-rose-400">
                                {testError}
                              </div>
                            )}
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={submitting}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                            >
                              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>{t.settingsSaveBtn}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </form>
                  )}

                  {tab === "webhooks" && isOwner && (
                    <div className="space-y-5">
                      <div className="rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 p-4 text-[12px] leading-[1.5] text-[#52525B] dark:border-white/[0.1] dark:bg-[#18181B]/70 dark:text-[#A1A1AA]">
                        Connect a public HTTPS webhook for Feishu, DingTalk, WeCom, or Slack to receive proactive screening alerts. All URLs enforce DNS-pinned SSRF protection.
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-black/[0.08] px-4 py-3 dark:border-white/[0.1]">
                        <div>
                          <div className="text-[14px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            Enable Webhook Notifications
                          </div>
                          <div className="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                            {detail.webhook?.has_url
                              ? `Saved: ${detail.webhook.url_hint}`
                              : "No webhook URL configured yet"}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setWhEnabled((p) => !p)}
                          className={`relative h-6 w-11 rounded-full transition ${
                            whEnabled
                              ? "bg-[#09090B] dark:bg-[#FAFAFA]"
                              : "bg-black/[0.15] dark:bg-white/[0.2]"
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition dark:bg-[#09090B] ${
                              whEnabled ? "left-[22px]" : "left-0.5"
                            }`}
                          />
                        </button>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                            Provider
                          </label>
                          <select
                            value={whProvider}
                            onChange={(e) => setWhProvider(e.target.value as WebhookProvider)}
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          >
                            <option value="feishu">Feishu / Lark</option>
                            <option value="dingtalk">DingTalk</option>
                            <option value="wecom">WeCom</option>
                            <option value="slack">Slack</option>
                            <option value="generic">Generic JSON</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                            HTTPS Webhook URL
                          </label>
                          <input
                            type="url"
                            value={whUrl}
                            onChange={(e) => setWhUrl(e.target.value)}
                            placeholder={
                              detail.webhook?.has_url
                                ? "Leave blank to keep saved URL"
                                : "https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            }
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                          Trigger Events
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {(
                            [
                              ["batch_completed", "Batch Completed"],
                              ["s_tier_candidate_found", "S-Tier Candidate Found (≥ 85)"],
                            ] as const
                          ).map(([evKey, evLabel]) => {
                            const checked = whEvents.includes(evKey);
                            return (
                              <label
                                key={evKey}
                                className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-black/[0.08] px-3 py-2 text-[13px] text-[#09090B] dark:border-white/[0.12] dark:text-[#FAFAFA]"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setWhEvents((prev) =>
                                      checked
                                        ? prev.filter((x) => x !== evKey)
                                        : [...prev, evKey]
                                    )
                                  }
                                />
                                <span>{evLabel}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>

                      {whTestResult && (
                        <div
                          className={`rounded-xl px-3.5 py-2.5 text-[12px] ${
                            whTestResult.ok
                              ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
                              : "bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
                          }`}
                        >
                          {whTestResult.message} (HTTP {whTestResult.status_code} ·{" "}
                          {whTestResult.latency_ms}ms)
                        </div>
                      )}
                      {whTestError && (
                        <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-[12px] text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                          {whTestError}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={testingWebhook}
                            onClick={async () => {
                              if (!activeWorkspaceId) return;
                              setTestingWebhook(true);
                              setWhTestResult(null);
                              setWhTestError(null);
                              try {
                                const res = await testWorkspaceWebhook(activeWorkspaceId, {
                                  provider: whProvider,
                                  webhook_url: whUrl.trim() || undefined,
                                });
                                setWhTestResult(res);
                              } catch (err) {
                                setWhTestError(
                                  err instanceof Error ? err.message : "Test ping failed."
                                );
                              } finally {
                                setTestingWebhook(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.1] px-3.5 text-[13px] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.14] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                          >
                            {testingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>Send Test Ping</span>
                          </button>

                          {detail.webhook?.has_url && (
                            <button
                              type="button"
                              disabled={savingWebhook}
                              onClick={async () => {
                                if (!activeWorkspaceId) return;
                                setSavingWebhook(true);
                                try {
                                  const updated = await updateWorkspaceWebhook(
                                    activeWorkspaceId,
                                    { clear_webhook_url: true }
                                  );
                                  setDetail(updated);
                                  setWhEnabled(false);
                                  setWhUrl("");
                                  toast.success("Webhook URL cleared.");
                                } catch (err) {
                                  toast.error(
                                    err instanceof Error ? err.message : "Failed to clear."
                                  );
                                } finally {
                                  setSavingWebhook(false);
                                }
                              }}
                              className="inline-flex h-9 items-center rounded-lg px-3 text-[12px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                            >
                              Clear URL
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={savingWebhook}
                          onClick={async () => {
                            if (!activeWorkspaceId) return;
                            setSavingWebhook(true);
                            try {
                              const updated = await updateWorkspaceWebhook(activeWorkspaceId, {
                                enabled: whEnabled,
                                provider: whProvider,
                                webhook_url: whUrl.trim() || undefined,
                                events: whEvents,
                              });
                              setDetail(updated);
                              setWhUrl("");
                              toast.success("Webhook settings saved.");
                            } catch (err) {
                              toast.error(
                                err instanceof Error ? err.message : "Failed to save webhook."
                              );
                            } finally {
                              setSavingWebhook(false);
                            }
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[13px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        >
                          {savingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Save Webhook</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {tab === "audit" && isOwner && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                          Immutable Audit Trail ({auditTotal})
                        </div>
                        <select
                          value={auditActionFilter}
                          onChange={(e) => {
                            setAuditOffset(0);
                            setAuditActionFilter(e.target.value);
                          }}
                          className="h-8 rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-2.5 text-[12px] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        >
                          <option value="">All Actions</option>
                          <option value="score.overridden">Score Overrides</option>
                          <option value="batch.deleted">Batch Deletions</option>
                          <option value="batch.blind_revealed">Blind Reveals</option>
                          <option value="workspace.byok_updated">BYOK Updates</option>
                          <option value="workspace.webhook_updated">Webhook Updates</option>
                          <option value="member.role_updated">Role Changes</option>
                          <option value="member.removed">Member Removals</option>
                        </select>
                      </div>

                      {loadingAudit ? (
                        <div className="flex justify-center py-8">
                          <Loader2 className="h-5 w-5 animate-spin text-[#71717A]" />
                        </div>
                      ) : auditLogs.length === 0 ? (
                        <div className="rounded-xl border border-black/[0.08] py-8 text-center text-[13px] text-[#71717A] dark:border-white/[0.1] dark:text-[#A1A1AA]">
                          No audit events recorded yet.
                        </div>
                      ) : (
                        <div className="divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] dark:divide-white/[0.08] dark:border-white/[0.1]">
                          {auditLogs.map((log) => (
                            <div
                              key={log.id}
                              className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                                    {log.actor_name}
                                  </span>
                                  <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 font-mono text-[10px] text-[#52525B] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                                    {log.action}
                                  </span>
                                </div>
                                <div className="text-[#52525B] dark:text-[#A1A1AA]">
                                  {log.summary}
                                </div>
                              </div>
                              <div className="shrink-0 font-mono text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                                {new Date(log.created_at).toLocaleString()}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {auditTotal > 15 && (
                        <div className="flex items-center justify-between text-[12px] text-[#71717A]">
                          <span>
                            {auditOffset + 1}–{Math.min(auditTotal, auditOffset + auditLogs.length)} /{" "}
                            {auditTotal}
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={auditOffset === 0}
                              onClick={() => setAuditOffset((p) => Math.max(0, p - 15))}
                              className="h-8 rounded-lg border border-black/[0.1] px-3 disabled:opacity-40 dark:border-white/[0.14]"
                            >
                              Prev
                            </button>
                            <button
                              type="button"
                              disabled={auditOffset + 15 >= auditTotal}
                              onClick={() => setAuditOffset((p) => p + 15)}
                              className="h-8 rounded-lg border border-black/[0.1] px-3 disabled:opacity-40 dark:border-white/[0.14]"
                            >
                              Next
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {tab === "general" && (
                    <div className="space-y-6">
                      <form onSubmit={handleSaveGeneral} className="space-y-4">
                        <div>
                          <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                            {t.wsNameLabel}
                          </label>
                          <input
                            type="text"
                            required
                            disabled={!isOwner}
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] disabled:opacity-60 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[12px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                            {t.wsDescLabel}
                          </label>
                          <input
                            type="text"
                            disabled={!isOwner}
                            value={editDesc}
                            onChange={(e) => setEditDesc(e.target.value)}
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] disabled:opacity-60 dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
                          />
                        </div>
                        {isOwner && (
                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={submitting || !editName.trim()}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
                            >
                              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              <span>{t.wsSaveGeneralBtn}</span>
                            </button>
                          </div>
                        )}
                      </form>

                      {isOwner && (
                        <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-900/40 dark:bg-rose-950/20">
                          <div className="flex items-center gap-2 text-[14px] font-semibold text-rose-700 dark:text-rose-300">
                            <Shield className="h-4 w-4" />
                            <span>{t.wsDissolveTitle}</span>
                          </div>
                          <p className="text-[12px] leading-[1.5] text-rose-600/90 dark:text-rose-300/80">
                            {t.wsDissolveDesc}
                          </p>
                          <div className="pt-1">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={handleDissolve}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-[12px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>
                                {confirmDissolve ? t.wsDissolveConfirmBtn : t.wsDissolveTitle}
                              </span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
