"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  ByokTestResult,
  CustomWeights,
  ShareLinkItem,
  authLogoutAll,
  authTestByok,
  authUpdateMe,
  deleteShareLink,
  listShareLinks,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const DEFAULT_WEIGHTS: CustomWeights = {
  experience: 30,
  project_depth: 30,
  impact: 25,
  originality: 15,
};

const BYOK_PRESETS = [
  {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  },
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
  {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
  },
] as const;

interface Props {
  open: boolean;
  initialTab?: "profile" | "byok" | "quota";
  onClose: () => void;
}

export function AccountSettingsModal({ open, initialTab = "profile", onClose }: Props) {
  const { user, upgradeGuest, refreshUser, logout } = useAuth();
  const { canWrite, workspaceVersion } = useWorkspace();
  const { t, formatDimension } = useI18n();
  const { toast } = useToast();
  const [confirmClearByok, setConfirmClearByok] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);

  const [tab, setTab] = useState<"profile" | "byok" | "quota">(initialTab);

  // Profile / Upgrade / Password
  const [name, setName] = useState("");
  const [upgradeEmail, setUpgradeEmail] = useState("");
  const [upgradePassword, setUpgradePassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  // BYOK & Weights
  const [byokEnabled, setByokEnabled] = useState(false);
  const [byokBaseUrl, setByokBaseUrl] = useState("https://api.openai.com/v1");
  const [byokModel, setByokModel] = useState("gpt-4o-mini");
  const [byokApiKey, setByokApiKey] = useState("");
  const [weights, setWeights] = useState<CustomWeights>(DEFAULT_WEIGHTS);

  // Shares
  const [shares, setShares] = useState<ShareLinkItem[]>([]);
  const [loadingShares, setLoadingShares] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingByok, setTestingByok] = useState(false);
  const [testResult, setTestResult] = useState<ByokTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || !user) return;
    setName(user.name);
    setByokEnabled(user.preferences.byok_enabled);
    setByokBaseUrl(user.preferences.byok_base_url || "https://api.openai.com/v1");
    setByokModel(user.preferences.byok_model || "gpt-4o-mini");
    setByokApiKey("");
    setWeights(user.preferences.default_weights || DEFAULT_WEIGHTS);
    setCurrentPassword("");
    setNewPassword("");
    setTestResult(null);
    setTestError(null);
  }, [open, user]);

  useEffect(() => {
    if (!open || tab !== "quota") return;
    setLoadingShares(true);
    listShareLinks()
      .then(setShares)
      .catch(() => {})
      .finally(() => setLoadingShares(false));
  }, [open, tab, workspaceVersion]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  if (!open || !user) return null;

  const isGuest = user.role === "guest";
  const wTotal = weights.experience + weights.project_depth + weights.impact + weights.originality;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await authUpdateMe({
        name: name.trim(),
        ...(newPassword
          ? { current_password: currentPassword, new_password: newPassword }
          : {}),
      });
      await refreshUser();
      setCurrentPassword("");
      setNewPassword("");
      toast.success(t.settingsProfileUpdated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update profile.");
    } finally {
      setSaving(false);
    }
  };

  const handleUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await upgradeGuest(upgradeEmail.trim(), upgradePassword, name.trim() || undefined);
      setUpgradeEmail("");
      setUpgradePassword("");
      toast.success(t.settingsUpgradedMsg);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upgrade failed.");
    } finally {
      setSaving(false);
    }
  };

  const handleSaveByok = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const savedUrl = user?.preferences.byok_base_url || "";
      const hasExistingKey = Boolean(user?.preferences.byok_has_key);
      const wantsByokFields =
        byokEnabled ||
        Boolean(byokApiKey.trim()) ||
        hasExistingKey ||
        (Boolean(savedUrl) && byokBaseUrl.trim() !== savedUrl);

      await authUpdateMe({
        preferences: isGuest
          ? { default_weights: weights }
          : wantsByokFields
            ? {
                byok_enabled: byokEnabled,
                byok_base_url: byokBaseUrl.trim(),
                byok_model: byokModel.trim(),
                ...(byokApiKey.trim() ? { byok_api_key: byokApiKey.trim() } : {}),
                default_weights: weights,
              }
            : {
                byok_enabled: false,
                default_weights: weights,
              },
      });
      await refreshUser();
      setByokApiKey("");
      toast.success(t.settingsProfileUpdated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setSaving(false);
    }
  };

  const handleClearByokKey = async () => {
    setSaving(true);
    try {
      await authUpdateMe({ preferences: { clear_byok_key: true, byok_enabled: false } });
      await refreshUser();
      setByokEnabled(false);
      setTestResult(null);
      setTestError(null);
      toast.success(t.settingsProfileUpdated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove key.");
    } finally {
      setSaving(false);
    }
  };

  const handleLogoutAllDevices = async () => {
    setLoggingOutAll(true);
    try {
      await authLogoutAll();
      toast.success(t.logoutAllSuccessMsg);
      onClose();
      logout();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to sign out all devices.");
    } finally {
      setLoggingOutAll(false);
    }
  };

  const handleTestByok = async () => {
    setTestingByok(true);
    setTestResult(null);
    setTestError(null);
    try {
      const res = await authTestByok({
        base_url: byokBaseUrl.trim() || undefined,
        model: byokModel.trim() || undefined,
        api_key: byokApiKey.trim() || undefined,
      });
      setTestResult(res);
      toast.success(t.byokTestSuccess(res.model, res.latency_ms));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Connection test failed.";
      setTestError(msg);
      toast.error(msg);
    } finally {
      setTestingByok(false);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    try {
      await deleteShareLink(shareId);
      setShares((prev) => prev.filter((s) => s.id !== shareId));
      toast.success(t.shareRevokedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke share link.");
    }
  };

  const handleCopyShare = async (token: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/share/${token}`);
      toast.success(t.shareCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  return (
    <div
      onClick={() => !saving && onClose()}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#111113]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-black/[0.07] px-5 py-4 sm:px-6 dark:border-white/[0.1]">
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.settingsTitle}
            </h2>
            <p className="truncate text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
              {user.email || `${user.name} (${t.guestTag})`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B] dark:border-white/[0.12] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-1.5 border-b border-black/[0.06] px-5 py-2.5 sm:px-6 dark:border-white/[0.08]">
          {(
            [
              { key: "profile", label: t.settingsTabProfile, icon: User },
              { key: "byok", label: t.settingsTabByok, icon: KeyRound },
              { key: "quota", label: t.settingsTabQuotaShares, icon: Shield },
            ] as const
          ).map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] leading-[1.4] font-medium transition ${
                tab === key
                  ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  : "bg-[#F4F4F5] text-[#52525B] hover:text-[#09090B] dark:bg-black/40 dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5 sm:p-6">
          {tab === "profile" && (
            <div className="space-y-6">
              {isGuest && (
                <form
                  onSubmit={handleUpgrade}
                  className="space-y-4 rounded-xl border border-black/[0.1] bg-[#FAFAFA] p-4 sm:p-5 dark:border-white/[0.12] dark:bg-black/40"
                >
                  <div>
                    <h3 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
                      {t.settingsUpgradeTitle}
                    </h3>
                    <p className="mt-1 text-[12px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
                      {t.settingsUpgradeDesc}
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <input
                      type="email"
                      required
                      value={upgradeEmail}
                      onChange={(e) => setUpgradeEmail(e.target.value)}
                      placeholder={t.authEmailLabel}
                      className="h-10 min-w-0 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    />
                    <input
                      type="password"
                      required
                      minLength={6}
                      maxLength={128}
                      value={upgradePassword}
                      onChange={(e) => setUpgradePassword(e.target.value)}
                      placeholder={t.settingsNewPwd}
                      className="h-10 min-w-0 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                    >
                      {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{t.settingsUpgradeSubmit}</span>
                    </button>
                  </div>
                </form>
              )}

              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                    {t.authNameLabel}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="h-10 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA]"
                  />
                </div>

                {!isGuest && (
                  <div className="space-y-3 border-t border-black/[0.06] pt-4 dark:border-white/[0.08]">
                    <div className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                      {t.settingsPasswordTitle}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <input
                        type="password"
                        maxLength={128}
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        placeholder={t.settingsCurrentPwd}
                        className="h-10 min-w-0 rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA]"
                      />
                      <input
                        type="password"
                        minLength={6}
                        maxLength={128}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder={t.settingsNewPwd}
                        className="h-10 min-w-0 rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-black/40 dark:text-[#FAFAFA]"
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  {user.role !== "guest" ? (
                    <button
                      type="button"
                      disabled={loggingOutAll}
                      onClick={handleLogoutAllDevices}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 px-3.5 text-[12px] leading-[1.4] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/50 dark:text-rose-400 dark:hover:bg-rose-950/30"
                    >
                      {loggingOutAll && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{t.logoutAllBtn}</span>
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  >
                    {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{t.settingsSaveBtn}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {tab === "byok" && (
            <form onSubmit={handleSaveByok} className="space-y-6">
              {(() => {
                const q = user.quota;
                const unlocked = Boolean(q.byok_unlocked);
                const rLimit = q.free_resumes_limit ?? 20;
                const rLeft = Math.max(0, rLimit - (q.free_resumes_used ?? 0));
                const aLimit = q.free_ai_calls_limit ?? 15;
                const aLeft = Math.max(0, aLimit - (q.free_ai_calls_used ?? 0));
                return (
                  <div
                    className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-[12px] leading-[1.45] font-medium ${
                      unlocked
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/50 dark:bg-emerald-950/40 dark:text-emerald-300"
                        : "border-black/[0.08] bg-[#FAFAFA] text-[#09090B] dark:border-white/[0.1] dark:bg-black/40 dark:text-[#FAFAFA]"
                    }`}
                  >
                    <Sparkles className="h-4 w-4 shrink-0" />
                    <span>
                      {unlocked
                        ? t.byokPlanStatusUnlocked
                        : t.byokPlanStatusFree(rLeft, rLimit, aLeft, aLimit)}
                    </span>
                  </div>
                );
              })()}

              {isGuest ? (
                <div className="space-y-3 rounded-xl border border-black/[0.08] bg-[#FAFAFA] p-4 dark:border-white/[0.1] dark:bg-black/30">
                  <div className="text-[14px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                    {t.guestByokUpgradeTitle}
                  </div>
                  <p className="text-[12px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
                    {t.guestByokUpgradeDesc}
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab("profile")}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[12px] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  >
                    <User className="h-3.5 w-3.5" />
                    <span>{t.guestByokUpgradeBtn}</span>
                  </button>
                </div>
              ) : (
              <div className="space-y-4 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.08] dark:bg-black/30">
                <div>
                  <h3 className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                    {t.settingsByokTitle}
                  </h3>
                  <p className="mt-1 text-[12px] leading-[1.45] text-[#52525B] dark:text-[#A1A1AA]">
                    {t.settingsByokDesc}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                    {t.byokPresetsLabel}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {BYOK_PRESETS.map((preset) => {
                      const active = byokBaseUrl.trim() === preset.baseUrl;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setByokBaseUrl(preset.baseUrl);
                            setByokModel(preset.model);
                            setTestResult(null);
                            setTestError(null);
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-[12px] leading-[1.4] font-medium transition ${
                            active
                              ? "border-[#09090B] bg-[#09090B] text-white dark:border-[#FAFAFA] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                              : "border-black/[0.08] bg-white text-[#09090B] hover:bg-black/[0.04] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2.5 text-[14px] leading-[1.4] text-[#09090B] dark:text-[#FAFAFA]">
                  <input
                    type="checkbox"
                    checked={byokEnabled}
                    onChange={(e) => setByokEnabled(e.target.checked)}
                    className="rounded border-black/20"
                  />
                  <span>{t.settingsByokEnable}</span>
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                      {t.settingsByokBaseUrl}
                    </label>
                    <input
                      type="url"
                      value={byokBaseUrl}
                      onChange={(e) => setByokBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      className="h-9 w-full min-w-0 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                      {t.settingsByokModel}
                    </label>
                    <input
                      type="text"
                      value={byokModel}
                      onChange={(e) => setByokModel(e.target.value)}
                      placeholder="gpt-4o-mini / Qwen/Qwen2.5-7B-Instruct"
                      className="h-9 w-full min-w-0 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[12px] leading-[1.4]">
                    <span className="font-medium text-[#71717A] dark:text-[#A1A1AA]">{t.settingsByokKeyLabel}</span>
                    {user.preferences.byok_has_key && (
                      confirmClearByok ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmClearByok(false);
                              handleClearByokKey();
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
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="password"
                      value={byokApiKey}
                      onChange={(e) => {
                        const v = e.target.value;
                        setByokApiKey(v);
                        if (v.trim()) setByokEnabled(true);
                      }}
                      placeholder={
                        user.preferences.byok_has_key
                          ? t.settingsByokStoredHint(user.preferences.byok_key_hint)
                          : "sk-..."
                      }
                      className="h-9 w-full min-w-0 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] sm:flex-1 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    />
                    <button
                      type="button"
                      disabled={testingByok || (!byokApiKey.trim() && !user.preferences.byok_has_key)}
                      onClick={handleTestByok}
                      className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-3.5 text-[12px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-black/[0.04] disabled:opacity-45 dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                    >
                      {testingByok && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{testingByok ? t.byokTestingBtn : t.byokTestBtn}</span>
                    </button>
                  </div>
                  {testResult && (
                    <div className="mt-2 inline-flex items-center gap-1.5 text-[12px] leading-[1.4] font-medium text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{t.byokTestSuccess(testResult.model, testResult.latency_ms)}</span>
                    </div>
                  )}
                  {testError && (
                    <div className="mt-2 text-[12px] leading-[1.4] text-rose-600 dark:text-rose-400">
                      {testError}
                    </div>
                  )}
                </div>
              </div>
              )}

              <div className="space-y-3 rounded-xl border border-black/[0.07] bg-white p-4 dark:border-white/[0.08] dark:bg-black/30">
                <div className="flex items-center gap-2 text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                  <SlidersHorizontal className="h-4 w-4 text-[#09090B] dark:text-[#FAFAFA]" />
                  <span>{t.settingsDefaultWeightsTitle}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    ["experience", "project_depth", "impact", "originality"] as Array<
                      keyof CustomWeights
                    >
                  ).map((key) => {
                    const pct = wTotal > 0 ? Math.round((weights[key] / wTotal) * 100) : 25;
                    return (
                      <div key={key} className="space-y-1">
                        <div className="flex justify-between text-[12px] leading-[1.4]">
                          <span className="text-[#09090B] dark:text-[#FAFAFA]">
                            {formatDimension(key)}
                          </span>
                          <span className="tabular-nums font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                            {pct}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={60}
                          step={5}
                          value={weights[key]}
                          onChange={(e) =>
                            setWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))
                          }
                          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-black/10 accent-[#09090B] dark:bg-white/15 dark:accent-[#FAFAFA]"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{t.settingsSaveBtn}</span>
                </button>
              </div>
            </form>
          )}

          {tab === "quota" && (
            <div className="space-y-6">
              <div className="space-y-4 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.08] dark:bg-black/30">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[14px] leading-[1.4]">
                  <span className="font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                    {t.quotaSectionTitle}
                  </span>
                  <span className="tabular-nums text-[12px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                    {t.quotaBatchesLabel(user.quota.batches_used, user.quota.max_batches)}
                  </span>
                </div>

                {(() => {
                  const unlocked = Boolean(user.quota.byok_unlocked);
                  const rUsed = user.quota.free_resumes_used ?? 0;
                  const rLimit = user.quota.free_resumes_limit ?? null;
                  const aUsed = user.quota.free_ai_calls_used ?? 0;
                  const aLimit = user.quota.free_ai_calls_limit ?? null;
                  return (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          <span>
                            {unlocked || rLimit === null
                              ? t.quotaUnlimitedLabel
                              : t.quotaResumesLabel(rUsed, rLimit)}
                          </span>
                          <span className="tabular-nums font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            {unlocked || rLimit === null ? "∞" : `${rUsed}/${rLimit}`}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.1]">
                          <div
                            className={`h-full rounded-full ${
                              unlocked ? "bg-emerald-500" : "bg-[#09090B] dark:bg-[#FAFAFA]"
                            }`}
                            style={{
                              width: `${
                                unlocked || rLimit === null
                                  ? 100
                                  : Math.min(100, Math.round((rUsed / Math.max(1, rLimit)) * 100))
                              }%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                          <span>
                            {unlocked || aLimit === null
                              ? t.quotaUnlimitedLabel
                              : t.quotaAiCallsLabel(aUsed, aLimit)}
                          </span>
                          <span className="tabular-nums font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            {unlocked || aLimit === null ? "∞" : `${aUsed}/${aLimit}`}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.1]">
                          <div
                            className={`h-full rounded-full ${
                              unlocked ? "bg-emerald-500" : "bg-[#09090B] dark:bg-[#FAFAFA]"
                            }`}
                            style={{
                              width: `${
                                unlocked || aLimit === null
                                  ? 100
                                  : Math.min(100, Math.round((aUsed / Math.max(1, aLimit)) * 100))
                              }%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                        {t.quotaFilesLabel(user.quota.max_files_per_batch)}
                      </div>

                      {!unlocked && (
                        <div className="mt-2 space-y-2 rounded-xl border border-black/[0.08] bg-white p-3.5 dark:border-white/[0.12] dark:bg-[#111113]">
                          <div className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                            {isGuest ? t.guestByokUpgradeTitle : t.quotaUnlockCtaTitle}
                          </div>
                          <p className="text-[12px] leading-[1.45] text-[#52525B] dark:text-[#A1A1AA]">
                            {isGuest ? t.guestByokUpgradeDesc : t.quotaUnlockCtaDesc}
                          </p>
                          <button
                            type="button"
                            onClick={() => setTab(isGuest ? "profile" : "byok")}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[12px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                            <span>{isGuest ? t.guestUpgradeBtn : t.connectByokBtn}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-3">
                <div className="text-[14px] leading-[1.4] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                  {t.sharesListTitle}
                </div>
                {loadingShares ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-[#71717A]" />
                  </div>
                ) : shares.length === 0 ? (
                  <p className="rounded-xl border border-black/[0.06] p-4 text-[12px] leading-[1.5] text-[#71717A] dark:border-white/[0.08] dark:text-[#A1A1AA]">
                    {t.sharesEmpty}
                  </p>
                ) : (
                  <div className="space-y-2">
                    {shares.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-white p-3.5 dark:border-white/[0.08] dark:bg-black/40"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[14px] leading-[1.4] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            {s.task_filename || s.batch_job_title}
                          </div>
                          <div className="font-mono text-[12px] leading-[1.4] text-[#71717A] dark:text-[#A1A1AA]">
                            /share/{s.token.slice(0, 12)}…
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopyShare(s.token)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-black/[0.08] px-3 text-[12px] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA]"
                          >
                            <Copy className="h-3 w-3" />
                            <span>{t.copyBtn}</span>
                          </button>
                          {canWrite && (
                            <button
                              type="button"
                              onClick={() => handleRevokeShare(s.id)}
                              aria-label={t.shareRevokeBtn}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A] hover:bg-rose-50 hover:text-rose-600 dark:text-[#A1A1AA] dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
