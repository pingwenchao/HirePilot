"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, Database, Loader2, Lock, Plus, Trash2 } from "lucide-react";
import { AuthGate } from "@/components/AuthGate";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CardGridSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/ToastProvider";
import {
  BenchmarkItem,
  MemoryRuleItem,
  deleteBenchmark,
  deleteMemoryRule,
  importBenchmarks,
  listBenchmarksPage,
  listMemoryRules,
  seedDemoBenchmarks,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const ROLE_OPTIONS = ["agent", "backend", "rag", "frontend"];

export default function KnowledgePage() {
  return (
    <AuthGate>
      <KnowledgeWorkspace />
    </AuthGate>
  );
}

function KnowledgeWorkspace() {
  const { locale, t } = useI18n();
  const { canWrite, workspaceVersion } = useWorkspace();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<"benchmarks" | "memory">("benchmarks");
  const [roleFilter, setRoleFilter] = useState("");
  const [loading, setLoading] = useState(true);

  const [benchmarks, setBenchmarks] = useState<BenchmarkItem[]>([]);
  const [hasMoreBenchmarks, setHasMoreBenchmarks] = useState(false);
  const [loadingMoreBenchmarks, setLoadingMoreBenchmarks] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [memoryRules, setMemoryRules] = useState<MemoryRuleItem[]>([]);

  const [roleCategory, setRoleCategory] = useState("agent");
  const [sectionType, setSectionType] = useState("project");
  const [tierLabel, setTierLabel] = useState<"S" | "A" | "B" | "C">("S");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    kind: "benchmark" | "memory";
    id: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    const role = roleFilter || undefined;
    const [bRes, mRes] = await Promise.allSettled([
      listBenchmarksPage({ roleCategory: role, limit: 50, offset: 0 }),
      listMemoryRules(role),
    ]);
    if (bRes.status === "fulfilled") {
      setBenchmarks(bRes.value.items);
      setHasMoreBenchmarks(bRes.value.has_more);
    } else {
      setLoadError(true);
    }
    if (mRes.status === "fulfilled") {
      setMemoryRules(mRes.value);
    } else {
      setLoadError(true);
    }
    setLoading(false);
  }, [roleFilter]);

  const handleLoadMoreBenchmarks = async () => {
    if (loadingMoreBenchmarks || !hasMoreBenchmarks) return;
    setLoadingMoreBenchmarks(true);
    try {
      const next = await listBenchmarksPage({
        roleCategory: roleFilter || undefined,
        limit: 50,
        offset: benchmarks.length,
      });
      setBenchmarks((prev) => [...prev, ...next.items]);
      setHasMoreBenchmarks(next.has_more);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      setLoadingMoreBenchmarks(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData, workspaceVersion]);

  const handleSeed = async () => {
    setSeeding(true);
    try {
      const res = await seedDemoBenchmarks();
      toast.success(t.seedSuccessMsg(res.imported_count, res.skipped_duplicates ?? 0));
      loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to seed benchmarks.");
    } finally {
      setSeeding(false);
    }
  };

  const handleAddBenchmark = async (e: React.FormEvent) => {
    e.preventDefault();
    if (content.trim().length < 10) return;
    setSubmitting(true);
    try {
      await importBenchmarks([
        {
          role_category: roleCategory,
          section_type: sectionType,
          tier_label: tierLabel,
          content: content.trim(),
        },
      ]);
      toast.success(t.benchmarkAddedMsg);
      setContent("");
      loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to import benchmark.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteBenchmark = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteBenchmark(id);
      toast.success(t.benchmarkDeletedMsg);
      setBenchmarks((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteMemoryRule(id);
      toast.success(t.memoryDeletedMsg);
      setMemoryRules((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.knowledgeTitle}
          </h1>
          <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.knowledgeSubtitle}
          </p>
        </div>

        {canWrite && (
          <button
            type="button"
            onClick={handleSeed}
            disabled={seeding}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/[0.03] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
          >
            {seeding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Database className="h-4 w-4 text-[#6E6E73]" />
            )}
            <span>{t.seedBenchmarksBtn}</span>
          </button>
        )}
      </div>

      {/* Tabs & Role Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border border-black/[0.07] bg-white p-1 dark:border-white/[0.1] dark:bg-[#161617]">
          <button
            type="button"
            onClick={() => setActiveTab("benchmarks")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[14px] leading-[1.4] font-medium transition ${
              activeTab === "benchmarks"
                ? "bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                : "text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#A1A1A6]"
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>
              {t.tabBenchmarks} ({benchmarks.length})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("memory")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[14px] leading-[1.4] font-medium transition ${
              activeTab === "memory"
                ? "bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                : "text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#A1A1A6]"
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            <span>
              {t.tabMemory} ({memoryRules.length})
            </span>
          </button>
        </div>

        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="h-9 rounded-full border border-black/[0.08] bg-white px-4 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
        >
          <option value="">{t.allRolesFilter}</option>
          {ROLE_OPTIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </div>

      {activeTab === "benchmarks" ? (
        <div className="space-y-6">
          {canWrite && (
            <form
              onSubmit={handleAddBenchmark}
              className="space-y-4 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617]"
            >
            <div className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.addBenchmarkTitle}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.roleCategoryLabel}
                </label>
                <select
                  value={roleCategory}
                  onChange={(e) => setRoleCategory(e.target.value)}
                  className="h-9 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                >
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.sectionTypeLabel}
                </label>
                <select
                  value={sectionType}
                  onChange={(e) => setSectionType(e.target.value)}
                  className="h-9 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                >
                  <option value="project">{t.benchSectionProject}</option>
                  <option value="experience">{t.benchSectionExperience}</option>
                  <option value="skills">{t.benchSectionSkills}</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.tierLabelText}
                </label>
                <select
                  value={tierLabel}
                  onChange={(e) => setTierLabel(e.target.value as "S" | "A" | "B" | "C")}
                  className="h-9 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                >
                  <option value="S">{t.benchTierS}</option>
                  <option value="A">{t.benchTierA}</option>
                  <option value="B">{t.benchTierB}</option>
                  <option value="C">{t.benchTierC}</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                {t.contentLabelText}
              </label>
              <textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t.contentPlaceholder}
                className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || content.trim().length < 10}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
              <span>{t.addBenchmarkBtn}</span>
              </button>
            </div>
            </form>
          )}

          {loading ? (
            <CardGridSkeleton count={4} />
          ) : loadError && benchmarks.length === 0 ? (
            <div className="space-y-3 rounded-2xl border border-rose-200 bg-rose-50/60 p-10 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
              <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
                {t.loadErrorRetryTitle}
              </p>
              <button
                type="button"
                onClick={loadData}
                className="inline-flex h-9 items-center rounded-full bg-[#1D1D1F] px-5 text-[14px] font-medium text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
              >
                {t.retryLoadBtn}
              </button>
            </div>
          ) : benchmarks.length === 0 ? (
            <div className="rounded-2xl border border-black/[0.07] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#161617]">
              {t.emptyBenchmarks}
            </div>
          ) : (
            <div className="space-y-3">
              {benchmarks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] leading-[1.4]">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-md font-bold ${
                          item.tier_label === "S"
                            ? "bg-emerald-600 text-white"
                            : item.tier_label === "A"
                              ? "bg-[#0071E3] text-white"
                              : item.tier_label === "B"
                                ? "bg-[#6E6E73] text-white"
                                : "bg-rose-600 text-white"
                        }`}
                      >
                        {item.tier_label}
                      </span>
                      <span className="rounded-full bg-[#F5F5F7] px-2.5 py-0.5 font-mono text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#F5F5F7]">
                        {item.role_category}
                      </span>
                      <span className="text-[#6E6E73]">{item.section_type}</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-medium ${
                          item.is_system
                            ? "bg-black/[0.05] text-[#6E6E73] dark:bg-white/[0.08] dark:text-[#A1A1A6]"
                            : item.is_workspace
                              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-[#0071E3]/10 text-[#0071E3] dark:text-[#2997FF]"
                        }`}
                      >
                        {item.is_system
                          ? t.systemBenchmarkTag
                          : item.is_workspace
                            ? t.wsTeamBadge
                            : t.privateBenchmarkTag}
                      </span>
                    </div>
                    <p className="text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {item.content}
                    </p>
                  </div>

                  {item.is_system || !canWrite ? (
                    <span
                      title={item.is_system ? t.systemDeleteTooltip : t.wsViewerReadOnlyBadge}
                      className="shrink-0 rounded-full p-2 text-[#6E6E73]/50"
                    >
                      <Lock className="h-4 w-4" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmTarget({ kind: "benchmark", id: item.id })}
                      disabled={deletingId === item.id}
                      aria-label={t.deleteBtn}
                      className="shrink-0 rounded-full p-2 text-[#6E6E73] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  )}
                </div>
              ))}
              {hasMoreBenchmarks && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={handleLoadMoreBenchmarks}
                    disabled={loadingMoreBenchmarks}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/[0.08] px-4 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] disabled:opacity-50 dark:border-white/[0.12] dark:text-[#F5F5F7] dark:hover:bg-white/[0.08]"
                  >
                    {loadingMoreBenchmarks && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{t.loadMoreBtn}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : loading ? (
        <CardGridSkeleton count={4} />
      ) : memoryRules.length === 0 ? (
        <div className="rounded-2xl border border-black/[0.07] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#161617]">
          {t.emptyMemory}
        </div>
      ) : (
        <div className="space-y-3">
          {memoryRules.map((rule) => (
            <div
              key={rule.id}
              className="flex items-start justify-between gap-4 rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2.5 text-[12px] leading-[1.4]">
                  <span className="tabular-nums rounded-full bg-[#0071E3]/10 px-2.5 py-0.5 font-semibold text-[#0071E3] dark:text-[#2997FF]">
                    {rule.original_score.toFixed(1)} → {rule.adjusted_score.toFixed(1)}
                  </span>
                  <span className="rounded-full bg-[#F5F5F7] px-2.5 py-0.5 font-mono text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#F5F5F7]">
                    {rule.role_category}
                  </span>
                  <span className="text-[#6E6E73]">
                    {new Date(rule.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}
                  </span>
                </div>
                <p className="text-[14px] leading-[1.5] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {rule.reason}
                </p>
              </div>

              {canWrite && (
                <button
                  type="button"
                  onClick={() => setConfirmTarget({ kind: "memory", id: rule.id })}
                  disabled={deletingId === rule.id}
                  aria-label={t.deleteBtn}
                  className="shrink-0 rounded-full p-2 text-[#6E6E73] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                >
                  {deletingId === rule.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Trash2 className="h-4 w-4" />
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={confirmTarget !== null}
        title={
          confirmTarget?.kind === "benchmark"
            ? t.confirmDeleteBenchmarkTitle
            : t.confirmDeleteMemoryTitle
        }
        description={
          confirmTarget?.kind === "benchmark"
            ? t.confirmDeleteBenchmarkDesc
            : t.confirmDeleteMemoryDesc
        }
        confirmLabel={t.deleteBtn}
        cancelLabel={t.confirmCancelBtn}
        busy={deletingId !== null}
        onConfirm={async () => {
          if (!confirmTarget) return;
          if (confirmTarget.kind === "benchmark") {
            await handleDeleteBenchmark(confirmTarget.id);
          } else {
            await handleDeleteMemory(confirmTarget.id);
          }
          setConfirmTarget(null);
        }}
        onCancel={() => setConfirmTarget(null)}
      />
    </div>
  );
}
