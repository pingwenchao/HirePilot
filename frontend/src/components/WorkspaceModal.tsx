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
  Mail,
  Settings2,
  Shield,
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
  WorkspaceApiTokenItem,
  WorkspaceApiTokenScope,
  WorkspaceDetail,
  WorkspaceInviteItem,
  WorkspaceWebhookTestResult,
  createWorkspace,
  createWorkspaceInvite,
  createWorkspaceToken,
  deleteWorkspace,
  getWorkspaceDetail,
  isQuotaExceededError,
  joinWorkspaceByCode,
  listWorkspaceAuditLogs,
  listWorkspaceInvites,
  listWorkspaceTokens,
  openAccountSettingsModal,
  removeWorkspaceMember,
  revokeWorkspaceInvite,
  revokeWorkspaceToken,
  testWorkspaceByok,
  testWorkspaceEmail,
  testWorkspaceWebhook,
  updateWorkspace,
  updateWorkspaceEmail,
  updateWorkspaceGovernance,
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
  initialTab?: "members" | "byok" | "webhooks" | "email" | "governance" | "audit" | "general";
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
  const { locale, t } = useI18n();
  const isZh = locale === "zh";
  const { toast } = useToast();

  // Create & Join form state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createQuotaBlocked, setCreateQuotaBlocked] = useState(false);

  // Settings mode state
  const [tab, setTab] = useState<"members" | "byok" | "webhooks" | "email" | "governance" | "audit" | "general">(initialTab);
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

  // Email BYOK
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailProvider, setEmailProvider] = useState<"resend" | "smtp">("resend");
  const [emailFromAddr, setEmailFromAddr] = useState("");
  const [emailFromName, setEmailFromName] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpUseTls, setSmtpUseTls] = useState(true);
  const [emailSecret, setEmailSecret] = useState("");
  const [emailTestTo, setEmailTestTo] = useState("");
  const [savingEmail, setSavingEmail] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditActionFilter, setAuditActionFilter] = useState("");
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Governance, Retention TTL, DLP & PAT (#26)
  const [tokens, setTokens] = useState<WorkspaceApiTokenItem[]>([]);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenScopes, setNewTokenScopes] = useState<WorkspaceApiTokenScope[]>(["batches:read"]);
  const [newTokenExpiryDays, setNewTokenExpiryDays] = useState<number>(90);
  const [creatingToken, setCreatingToken] = useState(false);
  const [revealedPlaintextToken, setRevealedPlaintextToken] = useState<string | null>(null);
  const [retentionDays, setRetentionDays] = useState<string>("none");
  const [allowMemberCsvExport, setAllowMemberCsvExport] = useState(true);
  const [maskPiiForMembers, setMaskPiiForMembers] = useState(false);
  const [savingGov, setSavingGov] = useState(false);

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
      if (ws.email) {
        setEmailEnabled(ws.email.enabled);
        setEmailProvider(ws.email.provider === "smtp" ? "smtp" : "resend");
        setEmailFromAddr(ws.email.from_email || "");
        setEmailFromName(ws.email.from_name || "");
        setSmtpHost(ws.email.smtp_host || "");
        setSmtpPort(ws.email.smtp_port || 587);
        setSmtpUser(ws.email.smtp_username || "");
        setSmtpUseTls(ws.email.smtp_use_tls ?? true);
        setEmailSecret("");
      }
      if (ws.governance) {
        setRetentionDays(
          ws.governance.retention_days_rejected ? String(ws.governance.retention_days_rejected) : "none"
        );
        setAllowMemberCsvExport(ws.governance.allow_member_csv_export ?? true);
        setMaskPiiForMembers(ws.governance.mask_pii_for_members ?? false);
      }
      if (ws.role === "owner") {
        const [inv, tokList] = await Promise.all([
          listWorkspaceInvites(activeWorkspaceId),
          listWorkspaceTokens(activeWorkspaceId).catch(() => [] as WorkspaceApiTokenItem[]),
        ]);
        setInvites(inv);
        setTokens(tokList);
      } else {
        setInvites([]);
        setTokens([]);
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
    setRevealedPlaintextToken(null);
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
            <h2 className="truncate text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {modalTitle}
            </h2>
            {(mode === "create" || mode === "join") && (
              <p className="mt-0.5 text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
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
              <div className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
                {t.wsGuestBlockedTitle}
              </div>
              <p className="text-[14px] leading-[1.55] text-[var(--hp-text-secondary)]">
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
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/80 px-4 py-3 text-[13px] leading-[1.45] dark:border-amber-700/40 dark:bg-amber-950/30">
                <span className="text-[var(--hp-text-primary)]">
                  {t.quotaUnlockCtaDesc}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    openAccountSettingsModal("byok");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t.connectByokBtn}</span>
                </button>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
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
              <label className="mb-1.5 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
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
                className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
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
                  { key: "webhooks", label: isZh ? "消息推送 (Webhook)" : "Webhooks", icon: Bell, ownerOnly: true },
                  { key: "email", label: isZh ? "邮件发信" : "Email", icon: Mail, ownerOnly: true },
                  { key: "governance", label: isZh ? "合规与 API" : "Compliance & API", icon: Shield, ownerOnly: true },
                  { key: "audit", label: isZh ? "操作审计日志" : "Audit Log", icon: History, ownerOnly: true },
                  { key: "general", label: t.wsTabGeneral, icon: Settings2, ownerOnly: false },
                ] as const
              )
                .filter((item) => !item.ownerOnly || isOwner)
                .map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px] leading-[1.4] font-medium transition ${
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
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--hp-text-secondary)]" />
                </div>
              ) : detailError || !detail ? (
                <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/70 p-5 text-center dark:border-rose-900/50 dark:bg-rose-950/25">
                  <p className="text-[14px] text-rose-700 dark:text-rose-200">
                    {detailError || t.loadErrorRetryTitle}
                  </p>
                  <button
                    type="button"
                    onClick={loadSettingsData}
                    className="inline-flex h-8 items-center rounded-lg bg-[#09090B] px-4 text-[13px] font-medium text-white hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B]"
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
                        <div className="flex items-center justify-between text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                          <span>{t.wsMembersCount(detail.members.length)}</span>
                        </div>
                        <div className="space-y-2">
                          {detail.members.map((m) => (
                            <div
                              key={m.user_id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 px-3.5 py-2.5 dark:border-white/[0.1] dark:bg-[#18181B]/60"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-[14px] leading-[1.4] font-medium text-[var(--hp-text-primary)]">
                                  {m.name}
                                  {m.user_id === user.id && (
                                    <span className="ml-1.5 text-[13px] text-[var(--hp-text-secondary)]">
                                      {t.youBadge}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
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
                                    className="h-8 rounded-lg border border-black/[0.08] bg-white px-2.5 text-[13px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                                  >
                                    <option value="owner" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleOwner}</option>
                                    <option value="member" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleMember}</option>
                                    <option value="viewer" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.wsRoleViewer}</option>
                                  </select>
                                ) : (
                                  <span className="rounded-md bg-white px-2.5 py-0.5 text-[13px] font-medium text-[#71717A] dark:bg-[#18181B] dark:text-[#A1A1AA]">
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
                                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[13px] font-medium text-white hover:bg-rose-700"
                                      >
                                        {m.user_id === user.id ? t.wsConfirmLeaveBtn : t.wsConfirmRemoveBtn}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRemoveUserId(null)}
                                        className="rounded-lg border border-black/[0.08] px-2 py-1 text-[13px] text-[#71717A] dark:border-white/[0.12] dark:text-[#A1A1AA]"
                                      >
                                        {t.confirmCancelBtn}
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveUserId(m.user_id)}
                                      className="rounded-lg border border-black/[0.08] px-2.5 py-1 text-[13px] font-medium text-rose-600 hover:bg-rose-50 dark:border-white/[0.12] dark:text-rose-400 dark:hover:bg-rose-950/30"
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
                          <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                            <UserPlus className="h-4 w-4 text-[var(--hp-text-primary)]" />
                            <span>{t.wsInviteCreateTitle}</span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <select
                              value={inviteRole}
                              onChange={(e) =>
                                setInviteRole(e.target.value as "member" | "viewer")
                              }
                              className="h-9 rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 px-3 text-[13px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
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
                              className="h-9 rounded-lg border border-black/[0.08] bg-[#F4F4F5]/70 px-3 text-[13px] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                            >
                              <option value="24" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiry24h}</option>
                              <option value="168" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiry7d}</option>
                              <option value="never" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.shareExpiryNever}</option>
                            </select>
                            <button
                              type="button"
                              disabled={creatingInvite}
                              onClick={handleCreateInvite}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[13px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
                              <div className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                                {t.wsInviteActiveTitle}
                              </div>
                              {invites.map((inv) => (
                                <div
                                  key={inv.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-[#F4F4F5]/60 px-3 py-2 dark:border-white/[0.08] dark:bg-[#111113]"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate text-[13px] text-[var(--hp-text-primary)]">
                                      /join/{inv.code}
                                    </div>
                                    <div className="text-[13px] text-[var(--hp-text-secondary)]">
                                      {formatRole(inv.role)} ·{" "}
                                      {t.wsInviteUsesLabel(inv.used_count, inv.max_uses)}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleCopyInvite(inv.code)}
                                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-black/[0.08] bg-white px-2.5 text-[13px] font-medium text-[#09090B] dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]"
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
                      <div className="flex items-center gap-2.5 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 px-4 py-3 text-[13px] leading-[1.45] font-medium text-[#09090B] dark:border-white/[0.1] dark:bg-[#18181B]/70 dark:text-[#FAFAFA]">
                        <KeyRound className="h-4 w-4 shrink-0 text-[var(--hp-text-primary)]" />
                        <span>{t.wsTeamByokDesc}</span>
                      </div>

                      {!isOwner ? (
                        <div className="rounded-xl border border-black/[0.08] bg-[#F4F4F5]/70 p-4 text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#18181B]/60 dark:text-[#A1A1AA]">
                          <div className="font-medium text-[var(--hp-text-primary)]">
                            {detail.byok.byok_enabled
                              ? t.wsTeamByokActiveTag
                              : t.wsTeamByokTitle}
                          </div>
                          <p className="mt-1 text-[13px]">{t.wsTeamByokOwnerOnly}</p>
                        </div>
                      ) : (
                        <div className="space-y-4 rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 p-4 dark:border-white/[0.1] dark:bg-[#18181B]/60">
                          <div className="space-y-1.5">
                            <div className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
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
                                  className={`rounded-lg border px-3 py-1 text-[13px] font-medium transition ${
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

                          <label className="flex cursor-pointer items-center gap-2.5 text-[14px] text-[var(--hp-text-primary)]">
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
                              <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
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
                              <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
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
                            <div className="mb-1 flex items-center justify-between text-[13px]">
                              <span className="font-medium text-[var(--hp-text-secondary)]">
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
                                      className="rounded-lg bg-rose-600 px-2.5 py-0.5 text-[13px] font-medium text-white hover:bg-rose-700"
                                    >
                                      {t.byokConfirmClearBtn}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmClearByok(false)}
                                      className="text-[13px] text-[#71717A] hover:underline dark:text-[#A1A1AA]"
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
                                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-3.5 text-[13px] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-45 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                              >
                                {testingByok && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                <span>{testingByok ? t.byokTestingBtn : t.byokTestBtn}</span>
                              </button>
                            </div>
                            {testResult && (
                              <div className="mt-2 inline-flex items-center gap-1.5 text-[13px] font-medium text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  {t.byokTestSuccess(testResult.model, testResult.latency_ms)}
                                </span>
                              </div>
                            )}
                            {testError && (
                              <div className="mt-2 text-[13px] text-rose-600 dark:text-rose-400">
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
                      <div className="rounded-xl border border-black/[0.08] bg-[#F4F4F5]/60 p-4 text-[13px] leading-[1.5] text-[#52525B] dark:border-white/[0.1] dark:bg-[#18181B]/70 dark:text-[#A1A1AA]">
                        {isZh
                          ? "接入飞书、钉钉、企业微信或 Slack 的公网 HTTPS Webhook 地址，自动接收评估进度与高分候选人提醒。所有地址均强制启用 DNS 绑定 SSRF 防护。"
                          : "Connect a public HTTPS webhook for Feishu, DingTalk, WeCom, or Slack to receive proactive screening alerts. All URLs enforce DNS-pinned SSRF protection."}
                      </div>

                      <div className="flex items-center justify-between rounded-xl border border-black/[0.08] px-4 py-3 dark:border-white/[0.1]">
                        <div>
                          <div className="text-[14px] font-medium text-[var(--hp-text-primary)]">
                            {isZh ? "启用 Webhook 消息推送" : "Enable Webhook Notifications"}
                          </div>
                          <div className="text-[13px] text-[var(--hp-text-secondary)]">
                            {detail.webhook?.has_url
                              ? isZh
                                ? `已保存：${detail.webhook.url_hint}`
                                : `Saved: ${detail.webhook.url_hint}`
                              : isZh
                                ? "尚未配置 Webhook 地址"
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
                          <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {isZh ? "推送平台" : "Provider"}
                          </label>
                          <select
                            value={whProvider}
                            onChange={(e) => setWhProvider(e.target.value as WebhookProvider)}
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          >
                            <option value="feishu">{isZh ? "飞书 / Lark" : "Feishu / Lark"}</option>
                            <option value="dingtalk">{isZh ? "钉钉" : "DingTalk"}</option>
                            <option value="wecom">{isZh ? "企业微信" : "WeCom"}</option>
                            <option value="slack">Slack</option>
                            <option value="generic">{isZh ? "通用 JSON" : "Generic JSON"}</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {isZh ? "HTTPS Webhook 地址" : "HTTPS Webhook URL"}
                          </label>
                          <input
                            type="url"
                            value={whUrl}
                            onChange={(e) => setWhUrl(e.target.value)}
                            placeholder={
                              detail.webhook?.has_url
                                ? isZh
                                  ? "留空则保持已保存的地址"
                                  : "Leave blank to keep saved URL"
                                : "https://open.feishu.cn/open-apis/bot/v2/hook/..."
                            }
                            className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[13px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                          {isZh ? "触发事件" : "Trigger Events"}
                        </div>
                        <div className="flex flex-wrap gap-3">
                          {(
                            [
                              ["batch_completed", isZh ? "批次评估完成" : "Batch Completed"],
                              [
                                "s_tier_candidate_found",
                                isZh ? "发现 S 档候选人 (≥ 85)" : "S-Tier Candidate Found (≥ 85)",
                              ],
                              [
                                "scorecard_overdue",
                                isZh ? "评分卡 SLA 超期催办" : "Scorecard SLA Overdue",
                              ],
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
                          className={`rounded-xl px-3.5 py-2.5 text-[13px] ${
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
                        <div className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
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
                                  err instanceof Error
                                    ? err.message
                                    : isZh
                                      ? "测试推送失败"
                                      : "Test ping failed."
                                );
                              } finally {
                                setTestingWebhook(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-black/[0.1] px-3.5 text-[13px] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.14] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
                          >
                            {testingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{isZh ? "发送测试推送" : "Send Test Ping"}</span>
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
                                  toast.success(
                                    isZh ? "已清除 Webhook 地址" : "Webhook URL cleared."
                                  );
                                } catch (err) {
                                  toast.error(
                                    err instanceof Error
                                      ? err.message
                                      : isZh
                                        ? "清除失败"
                                        : "Failed to clear."
                                  );
                                } finally {
                                  setSavingWebhook(false);
                                }
                              }}
                              className="inline-flex h-9 items-center rounded-lg px-3 text-[13px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                            >
                              {isZh ? "清除地址" : "Clear URL"}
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
                              toast.success(
                                isZh ? "Webhook 推送配置已保存" : "Webhook settings saved."
                              );
                            } catch (err) {
                              toast.error(
                                err instanceof Error
                                  ? err.message
                                  : isZh
                                    ? "保存推送配置失败"
                                    : "Failed to save webhook."
                              );
                            } finally {
                              setSavingWebhook(false);
                            }
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[13px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        >
                          {savingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>{isZh ? "保存推送配置" : "Save Webhook"}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {tab === "email" && isOwner && (
                    <div className="space-y-4">
                      <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3.5">
                        <div className="space-y-0.5">
                          <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                            {isZh ? "启用工作组 BYOK 邮件直发" : "Enable Workspace BYOK Email"}
                          </div>
                          <div className="text-[13px] text-[var(--hp-text-secondary)]">
                            {isZh
                              ? "凭据经 Fernet/AES 加密落库，支持 Resend API 或 TLS SMTP，用于面试邀约与日历附件发送。"
                              : "Credentials are encrypted at rest. Supports Resend API or TLS SMTP for interview invites."}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={emailEnabled}
                          onChange={(e) => setEmailEnabled(e.target.checked)}
                          className="mt-1 h-4 w-4 rounded accent-[var(--hp-accent)]"
                        />
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1">
                          <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {isZh ? "发信通道" : "Provider"}
                          </span>
                          <select
                            value={emailProvider}
                            onChange={(e) =>
                              setEmailProvider(e.target.value === "smtp" ? "smtp" : "resend")
                            }
                            className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                          >
                            <option value="resend">Resend (HTTPS API)</option>
                            <option value="smtp">SMTP (TLS / STARTTLS)</option>
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {isZh ? "发件人显示名" : "From Name"}
                          </span>
                          <input
                            type="text"
                            value={emailFromName}
                            onChange={(e) => setEmailFromName(e.target.value)}
                            placeholder="Acme Recruiting"
                            className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                          />
                        </label>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1">
                          <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {isZh ? "发件人邮箱" : "From Email"}
                          </span>
                          <input
                            type="email"
                            value={emailFromAddr}
                            onChange={(e) => setEmailFromAddr(e.target.value)}
                            placeholder="recruiting@company.com"
                            className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                            {emailProvider === "resend"
                              ? isZh
                                ? "Resend API Key"
                                : "Resend API Key"
                              : isZh
                                ? "SMTP 密码 / 授权码"
                                : "SMTP Password"}
                            {detail?.email?.has_secret && (
                              <span className="ml-1.5 text-[var(--hp-success-fg)]">
                                ({detail.email.secret_hint})
                              </span>
                            )}
                          </span>
                          <input
                            type="password"
                            value={emailSecret}
                            onChange={(e) => setEmailSecret(e.target.value)}
                            placeholder={
                              detail?.email?.has_secret
                                ? isZh
                                  ? "留空保持现有密钥不变"
                                  : "Leave blank to keep existing"
                                : emailProvider === "resend"
                                  ? "re_..."
                                  : "••••••••"
                            }
                            className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                          />
                        </label>
                      </div>

                      {emailProvider === "smtp" && (
                        <div className="grid gap-3 sm:grid-cols-12">
                          <label className="space-y-1 sm:col-span-5">
                            <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                              {isZh ? "SMTP 服务器" : "SMTP Host"}
                            </span>
                            <input
                              type="text"
                              value={smtpHost}
                              onChange={(e) => setSmtpHost(e.target.value)}
                              placeholder="smtp.company.com"
                              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                            />
                          </label>
                          <label className="space-y-1 sm:col-span-2">
                            <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                              {isZh ? "端口" : "Port"}
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={65535}
                              value={smtpPort}
                              onChange={(e) => setSmtpPort(Number(e.target.value) || 587)}
                              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                            />
                          </label>
                          <label className="space-y-1 sm:col-span-5">
                            <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                              {isZh ? "SMTP 用户名" : "SMTP Username"}
                            </span>
                            <input
                              type="text"
                              value={smtpUser}
                              onChange={(e) => setSmtpUser(e.target.value)}
                              placeholder="recruiting@company.com"
                              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                            />
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[var(--hp-text-secondary)] sm:col-span-12">
                            <input
                              type="checkbox"
                              checked={smtpUseTls}
                              onChange={(e) => setSmtpUseTls(e.target.checked)}
                              className="h-4 w-4 rounded accent-[var(--hp-accent)]"
                            />
                            <span>
                              {isZh ? "强制启用 TLS / STARTTLS 加密传输" : "Require TLS / STARTTLS"}
                            </span>
                          </label>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--hp-border-subtle)] pt-3">
                        <div className="flex flex-1 flex-wrap items-center gap-2">
                          <input
                            type="email"
                            value={emailTestTo}
                            onChange={(e) => setEmailTestTo(e.target.value)}
                            placeholder={
                              user?.email || (isZh ? "测试收件邮箱" : "Test recipient email")
                            }
                            className="h-9 min-w-[200px] flex-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                          />
                          <button
                            type="button"
                            disabled={testingEmail || !detail?.email?.has_secret}
                            onClick={async () => {
                              if (!activeWorkspaceId) return;
                              setTestingEmail(true);
                              try {
                                const res = await testWorkspaceEmail(
                                  activeWorkspaceId,
                                  emailTestTo.trim() || undefined
                                );
                                toast.success(
                                  isZh
                                    ? `测试邮件已发出（${res.provider}）`
                                    : `Test email sent (${res.provider})`
                                );
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : isZh
                                      ? "测试发信失败"
                                      : "Test email failed"
                                );
                              } finally {
                                setTestingEmail(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3.5 text-[13px] font-medium text-[var(--hp-text-primary)] transition hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
                          >
                            {testingEmail && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{isZh ? "发送测试邮件" : "Send Test Email"}</span>
                          </button>
                        </div>

                        <div className="flex items-center gap-2">
                          {detail?.email?.has_secret && (
                            <button
                              type="button"
                              disabled={savingEmail}
                              onClick={async () => {
                                if (!activeWorkspaceId) return;
                                setSavingEmail(true);
                                try {
                                  const updated = await updateWorkspaceEmail(activeWorkspaceId, {
                                    clear_secret: true,
                                  });
                                  setDetail(updated);
                                  setEmailEnabled(false);
                                  setEmailSecret("");
                                  toast.success(
                                    isZh ? "已清除发信凭据" : "Email credentials cleared"
                                  );
                                } catch (err) {
                                  toast.error(
                                    err instanceof Error ? err.message : "Failed to clear email key"
                                  );
                                } finally {
                                  setSavingEmail(false);
                                }
                              }}
                              className="inline-flex h-9 items-center rounded-lg border border-[var(--hp-danger-fg)]/35 px-3 text-[13px] font-medium text-[var(--hp-danger-fg)] transition hover:bg-[var(--hp-danger-bg)] disabled:opacity-50"
                            >
                              {isZh ? "清除凭据" : "Clear Key"}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={savingEmail}
                            onClick={async () => {
                              if (!activeWorkspaceId) return;
                              setSavingEmail(true);
                              try {
                                const updated = await updateWorkspaceEmail(activeWorkspaceId, {
                                  enabled: emailEnabled,
                                  provider: emailProvider,
                                  from_email: emailFromAddr.trim(),
                                  from_name: emailFromName.trim(),
                                  smtp_host: smtpHost.trim(),
                                  smtp_port: smtpPort,
                                  smtp_username: smtpUser.trim(),
                                  smtp_use_tls: smtpUseTls,
                                  secret: emailSecret.trim() || undefined,
                                });
                                setDetail(updated);
                                setEmailSecret("");
                                toast.success(
                                  isZh ? "邮件发信配置已保存" : "Email settings saved"
                                );
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : isZh
                                      ? "保存发信配置失败"
                                      : "Failed to save email settings"
                                );
                              } finally {
                                setSavingEmail(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[13px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            {savingEmail && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{isZh ? "保存发信配置" : "Save Email"}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {tab === "governance" && isOwner && (
                    <div className="space-y-5">
                      {/* Data Retention TTL & DLP Policy */}
                      <div className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4">
                        <div className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                          {isZh ? "数据留存策略与防泄露 (DLP)" : "Data Retention TTL & DLP"}
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="space-y-1">
                            <span className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                              {isZh ? "淘汰简历自动匿名化期限" : "Rejected Resume Retention TTL"}
                            </span>
                            <select
                              value={retentionDays}
                              onChange={(e) => setRetentionDays(e.target.value)}
                              className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                            >
                              <option value="none">{isZh ? "不自动清理" : "Do not auto-purge"}</option>
                              <option value="30">{isZh ? "30 天后清理" : "Purge after 30 days"}</option>
                              <option value="90">{isZh ? "90 天后清理" : "Purge after 90 days"}</option>
                              <option value="180">{isZh ? "180 天后清理" : "Purge after 180 days"}</option>
                            </select>
                          </label>
                          <div className="flex flex-col justify-end text-[13px] text-[var(--hp-text-secondary)]">
                            {isZh
                              ? "到期后自动删除 PDF 并脱敏原文，保留分数与来源渠道用于看板统计。"
                              : "Deletes uploaded files and anonymizes raw text while preserving scores & analytics."}
                          </div>
                        </div>
                        <div className="space-y-2 pt-1">
                          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2 text-[13px]">
                            <span className="text-[var(--hp-text-primary)]">
                              {isZh ? "允许普通成员导出 CSV 榜单" : "Allow members to export CSV leaderboard"}
                            </span>
                            <input
                              type="checkbox"
                              checked={allowMemberCsvExport}
                              onChange={(e) => setAllowMemberCsvExport(e.target.checked)}
                              className="h-4 w-4 rounded accent-[var(--hp-accent)]"
                            />
                          </label>
                          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2 text-[13px]">
                            <span className="text-[var(--hp-text-primary)]">
                              {isZh
                                ? "对普通成员掩码候选人电话与邮箱"
                                : "Mask candidate phone & email for non-owner members"}
                            </span>
                            <input
                              type="checkbox"
                              checked={maskPiiForMembers}
                              onChange={(e) => setMaskPiiForMembers(e.target.checked)}
                              className="h-4 w-4 rounded accent-[var(--hp-accent)]"
                            />
                          </label>
                        </div>
                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            disabled={savingGov}
                            onClick={async () => {
                              if (!activeWorkspaceId) return;
                              setSavingGov(true);
                              try {
                                const updated = await updateWorkspaceGovernance(activeWorkspaceId, {
                                  retention_days_rejected:
                                    retentionDays === "none"
                                      ? null
                                      : (Number(retentionDays) as 30 | 90 | 180),
                                  clear_retention: retentionDays === "none",
                                  allow_member_csv_export: allowMemberCsvExport,
                                  mask_pii_for_members: maskPiiForMembers,
                                });
                                setDetail(updated);
                                toast.success(
                                  isZh ? "合规与 DLP 策略已保存" : "Governance policy saved"
                                );
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : isZh
                                      ? "保存策略失败"
                                      : "Failed to save policy"
                                );
                              } finally {
                                setSavingGov(false);
                              }
                            }}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[13px] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            {savingGov && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{isZh ? "保存治理策略" : "Save Policy"}</span>
                          </button>
                        </div>
                      </div>

                      {/* Workspace API Tokens (PAT) */}
                      <div className="space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-4">
                        <div className="text-[14px] font-semibold text-[var(--hp-text-primary)]">
                          {isZh ? "工作组 API 令牌 (PAT)" : "Workspace API Tokens (PAT)"}
                        </div>
                        <p className="text-[13px] text-[var(--hp-text-secondary)]">
                          {isZh
                            ? "供飞书机器人、Dify、n8n 或内部脚本通过 Authorization: Bearer hp_pat_... 安全调用授权接口；仅在创建时展示一次明文。"
                            : "Scoped bearer tokens (hp_pat_...) for n8n, Dify, bots, or internal scripts. Plaintext is shown only once."}
                        </p>

                        {revealedPlaintextToken && (
                          <div className="space-y-2 rounded-xl border border-[var(--hp-warn-fg)]/40 bg-[var(--hp-warn-bg)] p-3 text-[13px]">
                            <div className="font-semibold text-[var(--hp-warn-fg)]">
                              {isZh
                                ? "请立即复制保存！关闭后将无法再次查看完整令牌："
                                : "Copy this token now — it will never be shown again:"}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="break-all rounded-md bg-[var(--hp-bg-surface)] px-2.5 py-1.5 font-mono text-[13px] text-[var(--hp-text-primary)]">
                                {revealedPlaintextToken}
                              </code>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(revealedPlaintextToken);
                                    toast.success(isZh ? "已复制令牌" : "Token copied");
                                  } catch {
                                    toast.info(revealedPlaintextToken);
                                  }
                                }}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)]"
                              >
                                <Copy className="h-3.5 w-3.5" />
                                <span>{isZh ? "复制" : "Copy"}</span>
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="grid gap-2.5 sm:grid-cols-12">
                          <input
                            type="text"
                            value={newTokenName}
                            onChange={(e) => setNewTokenName(e.target.value)}
                            maxLength={80}
                            placeholder={isZh ? "令牌名称，如：n8n 自动化" : "Token name (e.g., n8n sync)"}
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-5"
                          />
                          <select
                            value={newTokenExpiryDays}
                            onChange={(e) => setNewTokenExpiryDays(Number(e.target.value))}
                            className="h-9 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2.5 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)] sm:col-span-3"
                          >
                            <option value={30}>{isZh ? "30 天有效" : "30 days"}</option>
                            <option value={90}>{isZh ? "90 天有效" : "90 days"}</option>
                            <option value={180}>{isZh ? "180 天有效" : "180 days"}</option>
                            <option value={365}>{isZh ? "365 天有效" : "365 days"}</option>
                          </select>
                          <button
                            type="button"
                            disabled={creatingToken || !newTokenName.trim() || newTokenScopes.length === 0}
                            onClick={async () => {
                              if (!activeWorkspaceId) return;
                              setCreatingToken(true);
                              try {
                                const created = await createWorkspaceToken(activeWorkspaceId, {
                                  name: newTokenName.trim(),
                                  scopes: newTokenScopes,
                                  expires_in_days: newTokenExpiryDays,
                                });
                                setRevealedPlaintextToken(created.plaintext_token);
                                setTokens((prev) => [created, ...prev]);
                                setNewTokenName("");
                                toast.success(isZh ? "已签发 API 令牌" : "API token created");
                              } catch (err) {
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : isZh
                                      ? "签发令牌失败"
                                      : "Failed to create token"
                                );
                              } finally {
                                setCreatingToken(false);
                              }
                            }}
                            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[var(--hp-accent)] px-3.5 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50 sm:col-span-4"
                          >
                            {creatingToken && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            <span>{isZh ? "签发新令牌" : "Create Token"}</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {(
                            [
                              ["batches:read", isZh ? "读取批次 (batches:read)" : "batches:read"],
                              ["batches:write", isZh ? "创建/写入批次 (batches:write)" : "batches:write"],
                              ["candidates:read", isZh ? "读取候选人 (candidates:read)" : "candidates:read"],
                            ] as const
                          ).map(([scKey, scLabel]) => {
                            const checked = newTokenScopes.includes(scKey);
                            return (
                              <label
                                key={scKey}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-2.5 py-1.5 text-[13px] text-[var(--hp-text-primary)]"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setNewTokenScopes((prev) =>
                                      checked ? prev.filter((x) => x !== scKey) : [...prev, scKey]
                                    )
                                  }
                                  className="h-3.5 w-3.5 rounded accent-[var(--hp-accent)]"
                                />
                                <span>{scLabel}</span>
                              </label>
                            );
                          })}
                        </div>

                        {tokens.length > 0 && (
                          <div className="space-y-2 pt-2">
                            {tokens.map((tok) => (
                              <div
                                key={tok.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2.5 text-[13px]"
                              >
                                <div className="space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-semibold text-[var(--hp-text-primary)]">
                                      {tok.name}
                                    </span>
                                    <span className="rounded bg-[var(--hp-bg-subtle)] px-1.5 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                                      {tok.token_prefix}
                                    </span>
                                    {tok.revoked_at && (
                                      <span className="rounded-full bg-[var(--hp-danger-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-danger-fg)]">
                                        {isZh ? "已吊销" : "Revoked"}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[13px] text-[var(--hp-text-tertiary)]">
                                    {tok.scopes.join(", ")}
                                    {tok.expires_at
                                      ? ` · ${isZh ? "到期 " : "Exp "}${new Date(tok.expires_at).toLocaleDateString(isZh ? "zh-CN" : "en-US")}`
                                      : ""}
                                  </div>
                                </div>
                                {!tok.revoked_at && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!activeWorkspaceId) return;
                                      try {
                                        await revokeWorkspaceToken(activeWorkspaceId, tok.id);
                                        setTokens((prev) =>
                                          prev.map((x) =>
                                            x.id === tok.id
                                              ? { ...x, revoked_at: new Date().toISOString() }
                                              : x
                                          )
                                        );
                                        toast.success(isZh ? "令牌已吊销" : "Token revoked");
                                      } catch (err) {
                                        toast.error(
                                          err instanceof Error ? err.message : "Failed to revoke token"
                                        );
                                      }
                                    }}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-danger-fg)]/35 px-2.5 text-[13px] font-medium text-[var(--hp-danger-fg)] transition hover:bg-[var(--hp-danger-bg)]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    <span>{isZh ? "吊销" : "Revoke"}</span>
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {tab === "audit" && isOwner && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                          {isZh
                            ? `不可篡改审计日志 (${auditTotal})`
                            : `Immutable Audit Trail (${auditTotal})`}
                        </div>
                        <select
                          value={auditActionFilter}
                          onChange={(e) => {
                            setAuditOffset(0);
    setRevealedPlaintextToken(null);
                            setAuditActionFilter(e.target.value);
                          }}
                          className="h-8 rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-2.5 text-[13px] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        >
                          <option value="">{isZh ? "全部操作" : "All Actions"}</option>
                          <option value="score.overridden">
                            {isZh ? "分数覆盖校准" : "Score Overrides"}
                          </option>
                          <option value="batch.deleted">
                            {isZh ? "删除批次" : "Batch Deletions"}
                          </option>
                          <option value="batch.blind_revealed">
                            {isZh ? "盲评揭盲" : "Blind Reveals"}
                          </option>
                          <option value="workspace.byok_updated">
                            {isZh ? "BYOK 配置变更" : "BYOK Updates"}
                          </option>
                          <option value="workspace.webhook_updated">
                            {isZh ? "Webhook 配置变更" : "Webhook Updates"}
                          </option>
                          <option value="member.role_updated">
                            {isZh ? "成员权限变更" : "Role Changes"}
                          </option>
                          <option value="member.removed">
                            {isZh ? "移除成员" : "Member Removals"}
                          </option>
                        </select>
                      </div>

                      {loadingAudit ? (
                        <div className="flex justify-center py-8">
                          <Loader2 className="h-5 w-5 animate-spin text-[#71717A]" />
                        </div>
                      ) : auditLogs.length === 0 ? (
                        <div className="rounded-xl border border-black/[0.08] py-8 text-center text-[13px] text-[#71717A] dark:border-white/[0.1] dark:text-[#A1A1AA]">
                          {isZh ? "暂无操作审计记录" : "No audit events recorded yet."}
                        </div>
                      ) : (
                        <div className="divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] dark:divide-white/[0.08] dark:border-white/[0.1]">
                          {auditLogs.map((log) => (
                            <div
                              key={log.id}
                              className="flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-[13px]"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-[var(--hp-text-primary)]">
                                    {log.actor_name}
                                  </span>
                                  <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[13px] text-[#52525B] dark:bg-[#18181B] dark:text-[#A1A1AA]">
                                    {log.action}
                                  </span>
                                </div>
                                <div className="text-[var(--hp-text-secondary)]">
                                  {log.summary}
                                </div>
                              </div>
                              <div className="shrink-0 text-[13px] text-[var(--hp-text-secondary)]">
                                {new Date(log.created_at).toLocaleString()}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {auditTotal > 15 && (
                        <div className="flex items-center justify-between text-[13px] text-[#71717A]">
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
                              {isZh ? "上一页" : "Prev"}
                            </button>
                            <button
                              type="button"
                              disabled={auditOffset + 15 >= auditTotal}
                              onClick={() => setAuditOffset((p) => p + 15)}
                              className="h-8 rounded-lg border border-black/[0.1] px-3 disabled:opacity-40 dark:border-white/[0.14]"
                            >
                              {isZh ? "下一页" : "Next"}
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
                          <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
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
                          <label className="mb-1 block text-[13px] font-medium text-[var(--hp-text-secondary)]">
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
                          <p className="text-[13px] leading-[1.5] text-rose-600/90 dark:text-rose-300/80">
                            {t.wsDissolveDesc}
                          </p>
                          <div className="pt-1">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={handleDissolve}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-4 text-[13px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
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
