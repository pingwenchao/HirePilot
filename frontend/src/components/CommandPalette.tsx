"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  CornerDownLeft,
  LayoutGrid,
  Loader2,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react";
import {
  NLQueryResponse,
  SemanticCandidateHit,
  StructuredTalentFilter,
  nlQueryCandidates,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";

interface QuickNavItem {
  id: string;
  label: string;
  hint: string;
  href?: string;
  action?: () => void;
  icon: typeof LayoutGrid;
}

export function CommandPalette() {
  const router = useRouter();
  const { locale, formatJobFamily, formatPipelineStage } = useI18n();
  const isZh = locale === "zh";

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<NLQueryResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  const examples = useMemo(
    () =>
      isZh
        ? [
            "近30天评分>=80且无注水的产品经理",
            "面试中的大客户销售",
            "S档研发工程师",
            "有注水警告的候选人",
          ]
        : [
            "Product manager above 80 no flags last 30 days",
            "Sales interviewing",
            "S-tier backend engineer",
            "Flagged candidates",
          ],
    [isZh]
  );

  const quickItems: QuickNavItem[] = useMemo(
    () => [
      {
        id: "new-batch",
        label: isZh ? "新建评估批次" : "Create Screening Batch",
        hint: isZh ? "操作" : "Action",
        icon: Plus,
        action: () => {
          setOpen(false);
          if (typeof window !== "undefined" && window.location.pathname === "/") {
            window.dispatchEvent(new CustomEvent("hirepilot:open-new-batch"));
          } else {
            router.push("/?new=1");
          }
        },
      },
      {
        id: "nav-home",
        label: isZh ? "评估控制台" : "Screening Console",
        hint: "/",
        href: "/",
        icon: LayoutGrid,
      },
      {
        id: "nav-pool",
        label: isZh ? "私域人才库" : "Talent Pool",
        hint: "/candidates",
        href: "/candidates",
        icon: Users,
      },
      {
        id: "nav-kb",
        label: isZh ? "标杆知识库" : "Knowledge Base",
        hint: "/knowledge",
        href: "/knowledge",
        icon: BookOpen,
      },
      {
        id: "nav-analytics",
        label: isZh ? "数据分析与评测" : "Analytics & Eval Lab",
        hint: "/analytics",
        href: "/analytics",
        icon: BarChart3,
      },
    ],
    [isZh, router]
  );

  const runSearch = useCallback(
    async (qText: string, overrideFilters?: StructuredTalentFilter | null) => {
      const clean = qText.trim();
      if (!clean && !overrideFilters) {
        setResponse(null);
        setError(null);
        setLoading(false);
        return;
      }
      const reqId = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await nlQueryCandidates({
          query: clean,
          override_filters: overrideFilters ?? undefined,
          limit: 12,
        });
        if (reqId !== seqRef.current) return;
        setResponse(res);
        setActiveIndex(0);
      } catch (err) {
        if (reqId !== seqRef.current) return;
        setError(
          err instanceof Error ? err.message : isZh ? "检索失败" : "Search failed"
        );
      } finally {
        if (reqId === seqRef.current) setLoading(false);
      }
    },
    [isZh]
  );

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    const onOpenEvent = () => setOpen(true);
    window.addEventListener("keydown", onGlobalKey);
    window.addEventListener("hirepilot:open-command-palette", onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onGlobalKey);
      window.removeEventListener("hirepilot:open-command-palette", onOpenEvent);
    };
  }, []);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const clean = query.trim();
    if (!clean) {
      setResponse(null);
      setError(null);
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(() => {
      runSearch(clean, null);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [open, query, runSearch]);

  const removeFilterChip = (key: keyof StructuredTalentFilter) => {
    if (!response) return;
    const next: StructuredTalentFilter = { ...response.interpreted_filters };
    if (key === "exclude_rejected" || key === "exclude_flagged" || key === "flagged_only") {
      next[key] = false;
    } else if (key === "semantic_query") {
      next.semantic_query = "";
    } else if (key === "sort_by") {
      next.sort_by = "relevance";
    } else {
      (next[key] as unknown) = null;
    }
    runSearch(query, next);
  };

  const candidateHits: SemanticCandidateHit[] = response?.items ?? [];
  const selectableCount = candidateHits.length + quickItems.length;

  const triggerSelection = (idx: number) => {
    if (idx < candidateHits.length) {
      const hit = candidateHits[idx];
      setOpen(false);
      router.push(`/batches/${hit.batch_id}`);
      return;
    }
    const nav = quickItems[idx - candidateHits.length];
    if (!nav) return;
    if (nav.action) {
      nav.action();
    } else if (nav.href) {
      setOpen(false);
      router.push(nav.href);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (selectableCount > 0) setActiveIndex((p) => (p + 1) % selectableCount);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (selectableCount > 0) setActiveIndex((p) => (p - 1 + selectableCount) % selectableCount);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (selectableCount > 0 && (response || !query.trim())) {
        triggerSelection(activeIndex);
      } else if (query.trim()) {
        runSearch(query, null);
      }
    }
  };

  if (!open) return null;

  const activeChips: Array<{ key: keyof StructuredTalentFilter; label: string }> = [];
  if (response) {
    const f = response.interpreted_filters;
    if (f.job_family) {
      activeChips.push({
        key: "job_family",
        label: `${isZh ? "岗位" : "Role"}: ${formatJobFamily(f.job_family)}`,
      });
    }
    if (f.min_score !== null) {
      activeChips.push({
        key: "min_score",
        label: `${isZh ? "评分 ≥" : "Score ≥"} ${f.min_score}`,
      });
    }
    if (f.max_score !== null) {
      activeChips.push({
        key: "max_score",
        label: `${isZh ? "评分 ≤" : "Score ≤"} ${f.max_score}`,
      });
    }
    if (f.pipeline_stage) {
      activeChips.push({
        key: "pipeline_stage",
        label: `${isZh ? "阶段" : "Stage"}: ${formatPipelineStage(f.pipeline_stage)}`,
      });
    }
    if (f.days_ago !== null) {
      activeChips.push({
        key: "days_ago",
        label: isZh ? `近 ${f.days_ago} 天` : `Last ${f.days_ago}d`,
      });
    }
    if (f.exclude_flagged) {
      activeChips.push({
        key: "exclude_flagged",
        label: isZh ? "无注水风险" : "No flags",
      });
    }
    if (f.flagged_only) {
      activeChips.push({
        key: "flagged_only",
        label: isZh ? "仅有注水警告" : "Flagged only",
      });
    }
    if (f.exclude_rejected) {
      activeChips.push({
        key: "exclude_rejected",
        label: isZh ? "排除淘汰" : "Exclude rejected",
      });
    }
    if (f.semantic_query) {
      activeChips.push({
        key: "semantic_query",
        label: `${isZh ? "关键词" : "Query"}: ${f.semantic_query}`,
      });
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? "全局智能指令栏" : "Global Command Palette"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[10vh] backdrop-blur-sm"
    >
      <div className="flex max-h-[78vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] shadow-popover">
        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-[var(--hp-border-subtle)] px-4 py-3.5">
          {loading ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--hp-accent)]" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-[var(--hp-text-tertiary)]" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={
              isZh
                ? "自然语言搜人或跳转：例如「近30天评分>=80且无注水的产品经理」"
                : "Search talent naturally, e.g. “PM above 80 no flags last 30 days”"
            }
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--hp-text-primary)] outline-none placeholder:text-[var(--hp-text-tertiary)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setResponse(null);
              }}
              aria-label={isZh ? "清空输入" : "Clear search"}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--hp-text-tertiary)] hover:bg-[var(--hp-bg-subtle)] hover:text-[var(--hp-text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-1 text-[13px] font-medium text-[var(--hp-text-secondary)]"
          >
            Esc
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Example Prompts when empty */}
          {!query.trim() && (
            <div className="space-y-2">
              <div className="px-1 text-[13px] font-medium text-[var(--hp-text-tertiary)]">
                {isZh ? "试试这些自然语言检索" : "Try natural-language queries"}
              </div>
              <div className="flex flex-wrap gap-2">
                {examples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setQuery(ex)}
                    className="rounded-full border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3 py-1 text-[13px] text-[var(--hp-text-secondary)] transition hover:border-[var(--hp-accent)]/45 hover:text-[var(--hp-accent)]"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Interpreted Filter Chips */}
          {activeChips.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1 text-[13px] text-[var(--hp-text-tertiary)]">
                <span>
                  {isZh ? "已识别过滤条件（点击 × 可移除）" : "Interpreted filters (click × to remove)"}
                </span>
                {response && (
                  <span>
                    {response.search_mode === "hybrid"
                      ? isZh
                        ? "语义+词法"
                        : "Hybrid"
                      : response.search_mode === "lexical"
                        ? isZh
                          ? "词法"
                          : "Lexical"
                        : isZh
                          ? "条件筛选"
                          : "Filter"}
                    {" · "}
                    {response.total}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activeChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => removeFilterChip(chip.key)}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--hp-accent-soft)] px-2.5 py-1 text-[13px] font-medium text-[var(--hp-accent)] transition hover:opacity-85"
                  >
                    <span>{chip.label}</span>
                    <X className="h-3 w-3" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-[var(--hp-danger-bg)] px-3.5 py-2.5 text-[13px] text-[var(--hp-danger-fg)]">
              {error}
            </div>
          )}

          {/* Candidate Results */}
          {response && (
            <div className="space-y-1.5">
              <div className="px-1 text-[13px] font-medium text-[var(--hp-text-tertiary)]">
                {isZh ? `候选人结果 (${candidateHits.length})` : `Candidates (${candidateHits.length})`}
              </div>
              {candidateHits.length === 0 ? (
                <div className="rounded-xl bg-[var(--hp-bg-canvas)] px-4 py-5 text-center text-[13px] text-[var(--hp-text-secondary)]">
                  {isZh
                    ? "没有符合当前条件的候选人，试试移除部分筛选标签。"
                    : "No candidates match these filters. Try removing a filter chip."}
                </div>
              ) : (
                <div className="space-y-1">
                  {candidateHits.map((hit, idx) => {
                    const selected = activeIndex === idx;
                    return (
                      <button
                        key={hit.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => triggerSelection(idx)}
                        className={`flex w-full items-start justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                          selected
                            ? "bg-[var(--hp-bg-subtle)]"
                            : "hover:bg-[var(--hp-bg-canvas)]"
                        }`}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[14px] font-semibold text-[var(--hp-text-primary)]">
                              {hit.filename}
                            </span>
                            <span className="rounded-full bg-[var(--hp-bg-canvas)] px-2 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                              {formatJobFamily(hit.job_family)}
                            </span>
                            <span className="rounded-full bg-[var(--hp-bg-canvas)] px-2 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                              {formatPipelineStage(hit.pipeline_stage)}
                            </span>
                            {hit.blind_masked && (
                              <span className="rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] text-[var(--hp-text-tertiary)]">
                                {isZh ? "盲评脱敏" : "Blind"}
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[13px] text-[var(--hp-text-tertiary)]">
                            {hit.job_title}
                          </div>
                          {hit.matched_snippet && (
                            <div className="line-clamp-1 text-[13px] text-[var(--hp-text-secondary)]">
                              {hit.matched_snippet}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="rounded-md bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-accent)]">
                            {hit.final_score !== null ? hit.final_score.toFixed(1) : "—"}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-[var(--hp-text-tertiary)]" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quick Navigation */}
          <div className="space-y-1.5 border-t border-[var(--hp-border-subtle)] pt-3">
            <div className="px-1 text-[13px] font-medium text-[var(--hp-text-tertiary)]">
              {isZh ? "快捷跳转与操作" : "Quick Actions"}
            </div>
            <div className="space-y-0.5">
              {quickItems.map((item, offset) => {
                const idx = candidateHits.length + offset;
                const Icon = item.icon;
                const selected = activeIndex === idx;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => triggerSelection(idx)}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition ${
                      selected
                        ? "bg-[var(--hp-bg-subtle)] font-semibold text-[var(--hp-text-primary)]"
                        : "font-medium text-[var(--hp-text-secondary)] hover:bg-[var(--hp-bg-canvas)] hover:text-[var(--hp-text-primary)]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Icon className="h-4 w-4 text-[var(--hp-text-tertiary)]" />
                      <span>{item.label}</span>
                    </span>
                    <span className="text-[13px] text-[var(--hp-text-tertiary)]">{item.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)]/60 px-4 py-2 text-[13px] text-[var(--hp-text-tertiary)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span>↑↓</span>
              <span>{isZh ? "选择" : "Navigate"}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="h-3.5 w-3.5" />
              <span>{isZh ? "打开" : "Open"}</span>
            </span>
          </div>
          <span>⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
