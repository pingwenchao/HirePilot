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
        className="max-h-[88vh] w-full max-w-lg space-y-5 overflow-y-auto rounded-2xl border border-black/[0.08] bg-white p-5 shadow-2xl sm:p-6 dark:border-white/[0.12] dark:bg-[#111113]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.shareModalTitle}
            </h3>
            <p className="mt-1 text-[12px] leading-[1.5] text-[#52525B] dark:text-[#A1A1AA]">
              {t.shareModalSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.closeBtn}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#71717A] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#A1A1AA]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-[#FAFAFA] p-3.5 dark:border-white/[0.08] dark:bg-black/40">
          <label className="flex items-center gap-2 text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
            <span>{t.shareExpiryLabel}</span>
            <select
              value={expiryHours === null ? "never" : String(expiryHours)}
              onChange={(e) =>
                setExpiryHours(e.target.value === "never" ? null : Number(e.target.value))
              }
              className="h-8 rounded-lg border border-black/[0.1] bg-white px-2.5 text-[12px] text-[#09090B] outline-none dark:border-white/[0.12] dark:bg-[#18181B] dark:text-[#FAFAFA]"
            >
              <option value="24" className="dark:bg-[#111113]">{t.shareExpiry24h}</option>
              <option value="168" className="dark:bg-[#111113]">{t.shareExpiry7d}</option>
              <option value="never" className="dark:bg-[#111113]">{t.shareExpiryNever}</option>
            </select>
          </label>

          <button
            type="button"
            disabled={creating}
            onClick={handleCreate}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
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
              className="shrink-0 font-semibold text-[#09090B] hover:underline dark:text-[#FAFAFA]"
            >
              {t.copyBtn}
            </button>
          </div>
        )}

        <div className="max-h-56 space-y-2 overflow-y-auto">
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-[#71717A]" />
            </div>
          ) : (
            links.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-white px-3.5 py-2.5 text-[12px] dark:border-white/[0.08] dark:bg-black/40"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono text-[#09090B] dark:text-[#FAFAFA]">
                    /share/{item.token.slice(0, 14)}…
                  </div>
                  <div className="truncate text-[#71717A] dark:text-[#A1A1AA]">
                    {item.task_filename || item.batch_job_title}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleCopy(item.token)}
                    aria-label={t.copyBtn}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-black/[0.08] px-2.5 text-[12px] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA]"
                  >
                    <Copy className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRevoke(item.id)}
                    aria-label={t.shareRevokeBtn}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#71717A] hover:bg-rose-50 hover:text-rose-600 dark:text-[#A1A1AA] dark:hover:bg-rose-950/40"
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
