"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Briefcase, Check, Compass, Loader2, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  RoleMatchItem,
  importCandidatesToBatch,
  isQuotaExceededError,
  matchCandidateRoles,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

interface RoleMatchPanelProps {
  taskId: string;
  canWrite: boolean;
  autoLoad?: boolean;
  limit?: number;
  onImported?: (batchId: string) => void;
}

export function RoleMatchPanel({
  taskId,
  canWrite,
  autoLoad = true,
  limit = 5,
  onImported,
}: RoleMatchPanelProps) {
  const { locale, formatJobFamily } = useI18n();
  const { user, refreshUser } = useAuth();
  const { toast } = useToast();
  const isZh = locale === "zh";

  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<"hybrid" | "lexical" | null>(null);
  const [items, setItems] = useState<RoleMatchItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);

  const runMatch = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await matchCandidateRoles(taskId, {
        include_batches: true,
        include_templates: true,
        limit,
      });
      setMode(res.mode);
      setItems(res.items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isZh
            ? "岗位推荐加载失败"
            : "Failed to load matched roles"
      );
    } finally {
      setLoading(false);
    }
  }, [taskId, limit, isZh]);

  useEffect(() => {
    if (autoLoad) runMatch();
  }, [autoLoad, runMatch]);

  const handleImport = async (role: RoleMatchItem) => {
    if (role.target_type !== "batch" || !canWrite) return;
    setImportingId(role.target_id);
    try {
      const res = await importCandidatesToBatch(role.target_id, [taskId]);
      if (res.imported_count > 0) {
        toast.success(
          isZh
            ? `已导入「${role.title}」并加入重评队列`
            : `Imported into "${role.title}" for re-scoring`
        );
      } else {
        toast.info(
          isZh ? "该候选人已存在于目标批次中" : "Candidate already exists in this batch"
        );
      }
      setItems((prev) =>
        prev.map((it) =>
          it.target_type === "batch" && it.target_id === role.target_id
            ? { ...it, already_in_batch: true }
            : it
        )
      );
      refreshUser().catch(() => {});
      onImported?.(role.target_id);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : isZh ? "导入失败" : "Failed to import candidate";
      toast.error(msg);
      if (isQuotaExceededError(err)) {
        openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok");
      }
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-4 shadow-card-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--hp-text-primary)]">
          <Compass className="h-4 w-4 text-[var(--hp-accent)]" />
          <span>{isZh ? "智能推荐合适岗位" : "Matched Open Roles"}</span>
          {mode && (
            <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
              {mode === "hybrid"
                ? isZh
                  ? "语义+词法"
                  : "Hybrid"
                : isZh
                  ? "词法匹配"
                  : "Lexical"}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={runMatch}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] font-medium text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-border-strong)] hover:text-[var(--hp-text-primary)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{isZh ? "刷新推荐" : "Refresh"}</span>
        </button>
      </div>

      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-6 text-[13px] text-[var(--hp-text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--hp-accent)]" />
          <span>{isZh ? "正在匹配工作区内岗位..." : "Matching roles in workspace..."}</span>
        </div>
      ) : error ? (
        <div className="rounded-xl border border-[var(--hp-danger-fg)]/20 bg-[var(--hp-danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--hp-danger-fg)]">
          {error}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl bg-[var(--hp-bg-canvas)] px-4 py-5 text-center text-[13px] text-[var(--hp-text-secondary)]">
          {isZh
            ? "当前工作区暂无其他可匹配的评估批次或岗位模板。"
            : "No other batches or job templates available in this workspace yet."}
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((role) => {
            const isBatch = role.target_type === "batch";
            const busy = importingId === role.target_id;
            return (
              <div
                key={`${role.target_type}-${role.target_id}`}
                className="rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] p-3.5 transition hover:border-[var(--hp-border-strong)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Briefcase className="h-3.5 w-3.5 shrink-0 text-[var(--hp-text-tertiary)]" />
                      <span className="truncate text-[14px] font-semibold text-[var(--hp-text-primary)]">
                        {role.title}
                      </span>
                      <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                        {isBatch
                          ? isZh
                            ? "在招批次"
                            : "Batch"
                          : isZh
                            ? "岗位模板"
                            : "Template"}
                      </span>
                      <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                        {formatJobFamily(role.job_family)}
                      </span>
                    </div>

                    {(role.matched_skills.length > 0 || role.gap_skills.length > 0) && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {role.matched_skills.slice(0, 4).map((kw) => (
                          <span
                            key={`m-${kw}`}
                            className="rounded-md bg-[var(--hp-success-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-success-fg)]"
                          >
                            {kw}
                          </span>
                        ))}
                        {role.gap_skills.slice(0, 3).map((kw) => (
                          <span
                            key={`g-${kw}`}
                            className="rounded-md bg-[var(--hp-warn-bg)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-warn-fg)]"
                          >
                            {isZh ? `待补: ${kw}` : `Gap: ${kw}`}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <span className="rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-accent)]">
                      {role.match_score.toFixed(0)}%
                    </span>

                    {isBatch && (
                      role.already_in_batch ? (
                        <Link
                          href={`/batches/${role.target_id}`}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--hp-bg-subtle)] px-2.5 text-[13px] font-medium text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                        >
                          <Check className="h-3.5 w-3.5 text-[var(--hp-success-fg)]" />
                          <span>{isZh ? "已在该批次" : "In Batch"}</span>
                        </Link>
                      ) : canWrite ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleImport(role)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--hp-accent)] px-2.5 text-[13px] font-medium text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          {busy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <ArrowRight className="h-3 w-3" />
                          )}
                          <span>{isZh ? "导入重评" : "Import"}</span>
                        </button>
                      ) : null
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
