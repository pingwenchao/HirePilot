"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Link2, Loader2, Trash2, X } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import { ShareLinkItem, createShareLink, deleteShareLink, listShareLinks } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface Props {
  open: boolean;
  batchId: string;
  taskId?: string | null;
  onClose: () => void;
}

export function ShareModal({ open, batchId, taskId = null, onClose }: Props) {
  const { t } = useI18n();
  const { toast } = useToast();

  const [expiryHours, setExpiryHours] = useState<number | null>(168);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(false);
  const [links, setLinks] = useState<ShareLinkItem[]>([]);
  const [latestUrl, setLatestUrl] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    try {
      const all = await listShareLinks(batchId);
      setLinks(taskId ? all.filter((l) => l.task_id === taskId) : all);
    } catch {
      // Ignore load errors
    } finally {
      setLoading(false);
    }
  }, [batchId, taskId]);

  useEffect(() => {
    if (!open) return;
    setLatestUrl(null);
    loadLinks();
  }, [open, loadLinks]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCreate = async () => {
    setCreating(true);
    try {
      const created = await createShareLink({
        batch_id: batchId,
        task_id: taskId,
        expires_in_hours: expiryHours,
      });
      const url = `${window.location.origin}/share/${created.token}`;
      setLatestUrl(url);
      setLinks((prev) => [created, ...prev]);
      try {
        await navigator.clipboard.writeText(url);
        toast.success(t.shareCopiedMsg);
      } catch {
        // Ignore clipboard failure
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create share link.");
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/share/${token}`);
      toast.success(t.shareCopiedMsg);
    } catch {
      toast.error("Clipboard access denied.");
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await deleteShareLink(id);
      setLinks((prev) => prev.filter((item) => item.id !== id));
      toast.success(t.shareRevokedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke share link.");
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg space-y-5 rounded-2xl border border-black/[0.08] bg-white p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#161617]"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.shareModalTitle}
            </h3>
            <p className="mt-1 text-[12px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.shareModalSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="rounded-full p-1 text-[#6E6E73] hover:bg-black/[0.05] dark:text-[#A1A1A6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-[#F5F5F7]/70 p-3.5 dark:border-white/[0.08] dark:bg-black/40">
          <label className="flex items-center gap-2 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            <span>{t.shareExpiryLabel}</span>
            <select
              value={expiryHours === null ? "never" : String(expiryHours)}
              onChange={(e) =>
                setExpiryHours(e.target.value === "never" ? null : Number(e.target.value))
              }
              className="h-8 rounded-full border border-black/[0.08] bg-white px-3 text-[12px] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
            >
              <option value="24">{t.shareExpiry24h}</option>
              <option value="168">{t.shareExpiry7d}</option>
              <option value="never">{t.shareExpiryNever}</option>
            </select>
          </label>

          <button
            type="button"
            disabled={creating}
            onClick={handleCreate}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
          >
            {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
            <span>{t.shareCreateBtn}</span>
          </button>
        </div>

        {latestUrl && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[12px] dark:border-emerald-900/50 dark:bg-emerald-950/30">
            <span className="truncate font-mono text-emerald-800 dark:text-emerald-300">
              {latestUrl}
            </span>
            <button
              type="button"
              onClick={() =>
                navigator.clipboard
                  .writeText(latestUrl)
                  .then(() => toast.success(t.shareCopiedMsg))
                  .catch(() => {})
              }
              className="shrink-0 font-semibold text-[#0071E3] hover:underline dark:text-[#2997FF]"
            >
              {t.copyBtn}
            </button>
          </div>
        )}

        <div className="max-h-56 space-y-2 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-[#6E6E73]" />
            </div>
          ) : (
            links.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-white px-3.5 py-2.5 text-[12px] dark:border-white/[0.08] dark:bg-black/40"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                    /share/{item.token.slice(0, 14)}…
                  </div>
                  <div className="text-[#6E6E73]">
                    {item.task_filename || item.batch_job_title}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleCopy(item.token)}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-black/[0.08] px-2.5 text-[12px] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:text-[#F5F5F7]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRevoke(item.id)}
                    aria-label={t.shareRevokeBtn}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#6E6E73] hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
