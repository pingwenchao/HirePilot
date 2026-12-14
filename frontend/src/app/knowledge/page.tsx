"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, Database, Loader2, Plus, Trash2 } from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  BenchmarkItem,
  MemoryRuleItem,
  deleteBenchmark,
  deleteMemoryRule,
  importBenchmarks,
  listBenchmarks,
  listMemoryRules,
  seedDemoBenchmarks,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

const ROLE_OPTIONS = ["agent", "backend", "rag", "frontend"];

export default function KnowledgePage() {
  const { locale, t } = useI18n();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<"benchmarks" | "memory">("benchmarks");
  const [roleFilter, setRoleFilter] = useState("");
  const [loading, setLoading] = useState(true);

  const [benchmarks, setBenchmarks] = useState<BenchmarkItem[]>([]);
  const [memoryRules, setMemoryRules] = useState<MemoryRuleItem[]>([]);

  const [roleCategory, setRoleCategory] = useState("agent");
  const [sectionType, setSectionType] = useState("project");
  const [tierLabel, setTierLabel] = useState<"S" | "A" | "B" | "C">("S");
  const [content, setContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    const role = roleFilter || undefined;
    const [bRes, mRes] = await Promise.allSettled([listBenchmarks(role), listMemoryRules(role)]);
    if (bRes.status === "fulfilled") setBenchmarks(bRes.value);
    if (mRes.status === "fulfilled") setMemoryRules(mRes.value);
    setLoading(false);
  }, [roleFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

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
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-2xl">
            {t.knowledgeTitle}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400">
            {t.knowledgeSubtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={handleSeed}
          disabled={seeding}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          {seeding ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Database className="h-3.5 w-3.5 text-zinc-500" />
          )}
          <span>{t.seedBenchmarksBtn}</span>
        </button>
      </div>

      {/* Tabs & Role Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => setActiveTab("benchmarks")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${
              activeTab === "benchmarks"
                ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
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
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${
              activeTab === "memory"
                ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400"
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
          className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-700 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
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
        <div className="space-y-5">
          {/* Add Benchmark Form */}
          <form
            onSubmit={handleAddBenchmark}
            className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {t.addBenchmarkTitle}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.roleCategoryLabel}
                </label>
                <select
                  value={roleCategory}
                  onChange={(e) => setRoleCategory(e.target.value)}
                  className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-2.5 text-xs text-zinc-900 outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.sectionTypeLabel}
                </label>
                <select
                  value={sectionType}
                  onChange={(e) => setSectionType(e.target.value)}
                  className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-2.5 text-xs text-zinc-900 outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="project">project</option>
                  <option value="experience">experience</option>
                  <option value="skills">skills</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.tierLabelText}
                </label>
                <select
                  value={tierLabel}
                  onChange={(e) => setTierLabel(e.target.value as "S" | "A" | "B" | "C")}
                  className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-2.5 text-xs text-zinc-900 outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="S">S (Exemplary)</option>
                  <option value="A">A (Strong)</option>
                  <option value="B">B (Average)</option>
                  <option value="C">C (Inflated / Negative)</option>
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.contentLabelText}
              </label>
              <textarea
                rows={3}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder={t.contentPlaceholder}
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-xs text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || content.trim().length < 10}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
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

          {/* Benchmarks List */}
          {loading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />
            </div>
          ) : benchmarks.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
              {t.emptyBenchmarks}
            </div>
          ) : (
            <div className="space-y-2.5">
              {benchmarks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)] dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold ${
                          item.tier_label === "S"
                            ? "bg-emerald-600 text-white"
                            : item.tier_label === "A"
                              ? "bg-blue-600 text-white"
                              : item.tier_label === "B"
                                ? "bg-zinc-600 text-white"
                                : "bg-rose-600 text-white"
                        }`}
                      >
                        {item.tier_label}
                      </span>
                      <span className="rounded bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {item.role_category}
                      </span>
                      <span className="text-[11px] text-zinc-400">{item.section_type}</span>
                    </div>
                    <p className="leading-relaxed text-zinc-800 dark:text-zinc-200">
                      {item.content}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleDeleteBenchmark(item.id)}
                    disabled={deletingId === item.id}
                    aria-label={t.deleteBtn}
                    className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                  >
                    {deletingId === item.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />
        </div>
      ) : memoryRules.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
          {t.emptyMemory}
        </div>
      ) : (
        <div className="space-y-2.5">
          {memoryRules.map((rule) => (
            <div
              key={rule.id}
              className="flex items-start justify-between gap-4 rounded-xl border border-zinc-200 bg-white p-4 text-xs shadow-[0_1px_2px_rgba(0,0,0,0.02)] dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
                  <span className="tabular-nums rounded bg-teal-50 px-2 py-0.5 font-semibold text-teal-800 dark:bg-teal-950/50 dark:text-teal-300">
                    {rule.original_score.toFixed(1)} → {rule.adjusted_score.toFixed(1)}
                  </span>
                  <span className="rounded bg-zinc-100 px-2 py-0.5 font-mono text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    {rule.role_category}
                  </span>
                  <span className="text-zinc-400">
                    {new Date(rule.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}
                  </span>
                </div>
                <p className="leading-relaxed text-zinc-800 dark:text-zinc-200">{rule.reason}</p>
              </div>

              <button
                type="button"
                onClick={() => handleDeleteMemory(rule.id)}
                disabled={deletingId === rule.id}
                aria-label={t.deleteBtn}
                className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
              >
                {deletingId === rule.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
