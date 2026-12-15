"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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

const ROLE_OPTIONS = ["agent", "ai_app", "fullstack", "backend"];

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
  const reqIdRef = useRef(0);
  const prevWsVersionRef = useRef(workspaceVersion);

  const loadData = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setLoadError(false);
    const role = roleFilter || undefined;
    const [bRes, mRes] = await Promise.allSettled([
      listBenchmarksPage({ roleCategory: role, limit: 50, offset: 0 }),
      listMemoryRules(role),
    ]);
    if (reqId !== reqIdRef.current) return;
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
    const reqId = reqIdRef.current;
    setLoadingMoreBenchmarks(true);
    try {
      const next = await listBenchmarksPage({
        roleCategory: roleFilter || undefined,
        limit: 50,
        offset: benchmarks.length,
      });
      if (reqId !== reqIdRef.current) return;
      setBenchmarks((prev) => [...prev, ...next.items]);
      setHasMoreBenchmarks(next.has_more);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.loadErrorRetryTitle);
    } finally {
      if (reqId === reqIdRef.current) {
        setLoadingMoreBenchmarks(false);
      }
    }
  };

  useEffect(() => {
    if (prevWsVersionRef.current !== workspaceVersion) {
      prevWsVersionRef.current = workspaceVersion;
      setBenchmarks([]);
      setHasMoreBenchmarks(false);
      setMemoryRules([]);
    }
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
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#09090B] dark:text-[#FAFAFA]">
            {t.knowledgeTitle}
          </h1>
          <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#71717A] dark:text-[#A1A1AA]">
            {t.knowledgeSubtitle}
          </p>
        </div>

        {canWrite && (
          <button
            type="button"
            onClick={handleSeed}
            disabled={seeding}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] transition hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
          >
            {seeding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Database className="h-4 w-4 text-[#71717A] dark:text-[#A1A1AA]" />
            )}
            <span>{t.seedBenchmarksBtn}</span>
          </button>
        )}
      </div>

      {/* Tabs & Role Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid w-full grid-cols-2 rounded-lg border border-black/[0.08] bg-white p-1 sm:inline-flex sm:w-auto dark:border-white/[0.1] dark:bg-[#111113]">
          <button
            type="button"
            onClick={() => setActiveTab("benchmarks")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-[14px] leading-[1.4] font-medium transition ${
              activeTab === "benchmarks"
                ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
            }`}
          >
            <Database className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {t.tabBenchmarks} ({benchmarks.length})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("memory")}
            className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-[14px] leading-[1.4] font-medium transition ${
              activeTab === "memory"
                ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                : "text-[#71717A] hover:text-[#09090B] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
            }`}
          >
            <Brain className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {t.tabMemory} ({memoryRules.length})
            </span>
          </button>
        </div>

        <select
          aria-label={t.allRolesFilter}
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="h-9 rounded-lg border border-black/[0.08] bg-white px-4 text-[12px] leading-[1.4] font-medium text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
        >
          <option value="" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">
            {t.allRolesFilter}
          </option>
          {ROLE_OPTIONS.map((r) => (
            <option
              key={r}
              value={r}
              className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]"
            >
              {t.roleLabels[r] || r}
            </option>
          ))}
        </select>
      </div>

      {activeTab === "benchmarks" ? (
        <div className="space-y-6">
          {canWrite && (
            <form
              onSubmit={handleAddBenchmark}
              className="space-y-4 rounded-xl border border-black/[0.08] bg-white p-5 sm:p-6 dark:border-white/[0.1] dark:bg-[#111113]"
            >
            <div className="text-[17px] font-semibold leading-[1.35] text-[#09090B] dark:text-[#FAFAFA]">
              {t.addBenchmarkTitle}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                  {t.roleCategoryLabel}
                </label>
                <select
                  value={roleCategory}
                  onChange={(e) => setRoleCategory(e.target.value)}
                  className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                >
                  {ROLE_OPTIONS.map((r) => (
                    <option
                      key={r}
                      value={r}
                      className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]"
                    >
                      {t.roleLabels[r] || r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                  {t.sectionTypeLabel}
                </label>
                <select
                  value={sectionType}
                  onChange={(e) => setSectionType(e.target.value)}
                  className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                >
                  <option value="project" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchSectionProject}</option>
                  <option value="experience" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchSectionExperience}</option>
                  <option value="skills" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchSectionSkills}</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                  {t.tierLabelText}
                </label>
                <select
                  value={tierLabel}
                  onChange={(e) => setTierLabel(e.target.value as "S" | "A" | "B" | "C")}
                  className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                >
                  <option value="S" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchTierS}</option>
                  <option value="A" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchTierA}</option>
                  <option value="B" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchTierB}</option>
                  <option value="C" className="bg-white text-[#09090B] dark:bg-[#111113] dark:text-[#FAFAFA]">{t.benchTierC}</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                {t.contentLabelText}
              </label>
              <textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t.contentPlaceholder}
                className="w-full rounded-lg border border-black/[0.1] bg-[#F4F4F5]/70 px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.14] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || content.trim().length < 10}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#09090B] px-4 text-[14px] leading-[1.4] font-medium text-white hover:bg-[#27272A] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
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
            <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/60 p-8 sm:p-10 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
              <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
                {t.loadErrorRetryTitle}
              </p>
              <button
                type="button"
                onClick={loadData}
                className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
              >
                {t.retryLoadBtn}
              </button>
            </div>
          ) : benchmarks.length === 0 ? (
            <div className="rounded-xl border border-black/[0.08] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#111113] dark:text-[#A1A1AA]">
              {t.emptyBenchmarks}
            </div>
          ) : (
            <div className="space-y-3">
              {benchmarks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] leading-[1.4]">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-md font-bold ${
                          item.tier_label === "S"
                            ? "bg-emerald-600 text-white"
                            : item.tier_label === "A"
                              ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                              : item.tier_label === "B"
                                ? "bg-[#71717A] text-white"
                                : "bg-rose-600 text-white"
                        }`}
                      >
                        {item.tier_label}
                      </span>
                      <span className="rounded-md bg-[#F4F4F5] px-2.5 py-0.5 font-mono text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]">
                        {t.roleLabels[item.role_category] || item.role_category}
                      </span>
                      <span className="text-[#71717A] dark:text-[#A1A1AA]">
                        {item.section_type === "project"
                          ? t.benchSectionProject
                          : t.sectionLabels[item.section_type] || item.section_type}
                      </span>
                      <span
                        className={`rounded-md px-2.5 py-0.5 font-medium ${
                          item.is_system
                            ? "bg-black/[0.05] text-[#71717A] dark:bg-white/[0.08] dark:text-[#A1A1AA]"
                            : item.is_workspace
                              ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-[#F4F4F5] text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]"
                        }`}
                      >
                        {item.is_system
                          ? t.systemBenchmarkTag
                          : item.is_workspace
                            ? t.wsTeamBadge
                            : t.privateBenchmarkTag}
                      </span>
                    </div>
                    <p className="text-[14px] leading-[1.5] text-[#09090B] dark:text-[#FAFAFA]">
                      {item.content}
                    </p>
                  </div>

                  {item.is_system || !canWrite ? (
                    <span
                      title={item.is_system ? t.systemDeleteTooltip : t.wsViewerReadOnlyBadge}
                      className="shrink-0 rounded-lg p-2 text-[#71717A]/60 dark:text-[#A1A1AA]/60"
                    >
                      <Lock className="h-4 w-4" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmTarget({ kind: "benchmark", id: item.id })}
                      disabled={deletingId === item.id}
                      aria-label={t.deleteBtn}
                      className="shrink-0 rounded-lg p-2 text-[#71717A] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:text-[#A1A1AA] dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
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
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-4 text-[12px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:hover:bg-white/[0.08]"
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
      ) : loadError && memoryRules.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/60 p-8 sm:p-10 text-center dark:border-rose-900/40 dark:bg-rose-950/20">
          <p className="text-[14px] leading-[1.5] text-rose-700 dark:text-rose-300">
            {t.loadErrorRetryTitle}
          </p>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex h-9 items-center rounded-lg bg-[#09090B] px-5 text-[14px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
          >
            {t.retryLoadBtn}
          </button>
        </div>
      ) : memoryRules.length === 0 ? (
        <div className="rounded-xl border border-black/[0.08] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#71717A] dark:border-white/[0.1] dark:bg-[#111113] dark:text-[#A1A1AA]">
          {t.emptyMemory}
        </div>
      ) : (
        <div className="space-y-3">
          {memoryRules.map((rule) => (
            <div
              key={rule.id}
              className="flex items-start justify-between gap-4 rounded-xl border border-black/[0.08] bg-white p-4 sm:p-5 dark:border-white/[0.1] dark:bg-[#111113]"
            >
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2.5 text-[12px] leading-[1.4]">
                  <span className="tabular-nums rounded-md bg-[#F4F4F5] px-2.5 py-0.5 font-semibold text-[#09090B] dark:bg-white/[0.12] dark:text-[#FAFAFA]">
                    {rule.original_score.toFixed(1)} → {rule.adjusted_score.toFixed(1)}
                  </span>
                  <span className="rounded-md bg-[#F4F4F5] px-2.5 py-0.5 font-mono text-[#09090B] dark:bg-white/[0.08] dark:text-[#FAFAFA]">
                    {t.roleLabels[rule.role_category] || rule.role_category}
                  </span>
                  <span className="text-[#71717A] dark:text-[#A1A1AA]">
                    {new Date(rule.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}
                  </span>
                </div>
                <p className="text-[14px] leading-[1.5] text-[#09090B] dark:text-[#FAFAFA]">
                  {rule.reason}
                </p>
              </div>

              {canWrite && (
                <button
                  type="button"
                  onClick={() => setConfirmTarget({ kind: "memory", id: rule.id })}
                  disabled={deletingId === rule.id}
                  aria-label={t.deleteBtn}
                  className="shrink-0 rounded-lg p-2 text-[#71717A] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:text-[#A1A1AA] dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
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
