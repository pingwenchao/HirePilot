"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type Locale = "en" | "zh";

const STORAGE_KEY = "hirepilot_locale";

export const MESSAGES = {
  en: {
    brandSubtitle: "LangGraph · Hybrid RAG · Redis Streams · MCP",
    navConsole: "Batch Console",
    navApiDocs: "API Docs",
    switchLangBtn: "中文",
    switchLangTitle: "切换至简体中文",
    sampleJobTitle: "AI Application & Backend Engineering Intern",
    sampleJd: `Requirements:
- Strong foundation in Python (FastAPI) or Java (Spring Boot) and SQL (PostgreSQL / MySQL).
- Hands-on experience building LLM Agents (LangGraph / MCP / Reflection / Memory) or Hybrid RAG (BM25 + pgvector / reranking).
- Solid grasp of Redis (Streams / Lua), Kafka, async concurrency, idempotency, Docker, and automated testing (PyTest / Testcontainers / k6).
- Quantifiable engineering impact (latency, throughput, retrieval accuracy, cost reduction) strongly preferred.
Red Flags:
- Pure CRUD / tutorial clones without concurrency, eval, or architectural depth.
- Unverified buzzwords without concrete engineering metrics.`,
    consoleTitle: "Batch Resume Screening Console",
    consoleSubtitle:
      "Upload technical resumes in bulk for LangGraph multi-agent evaluation, Hybrid RAG benchmarking, GitHub MCP verification, and real-time SSE tracking.",
    seedBenchmarksBtn: "Seed Demo RAG Benchmarks",
    seedSuccessMsg: (count: number) => `Imported ${count} benchmark chunks into pgvector!`,
    seedFailedDefault: "Failed to seed benchmarks.",
    sectionRoleJd: "1. Target Role & JD",
    resetSampleJd: "Reset Sample JD",
    labelJobTitle: "Job Title",
    placeholderJobTitle: "e.g. AI Backend & Agent Engineer",
    labelJdAndRedFlags: "Job Description & Red Flags",
    sectionBatchPdfs: "2. Batch Resume PDFs",
    dropzonePrimary: "Drop multiple PDF resumes here, or click to browse",
    dropzoneSecondary: "SHA-256 content-hash L1 cache automatically skips redundant parsing",
    filesStaged: (count: number) => `${count} file(s) staged`,
    clearBtn: "Clear",
    submitMissingFields: "Please fill in both Job Title and JD.",
    submitMissingFiles: "Please drop or select at least one PDF resume.",
    submitDefaultError: "Failed to create screening batch.",
    submittingBtn: "Enqueuing to Redis Streams...",
    startBatchBtn: "Start Multi-Agent Screening Batch",
    liveStreamTitle: (statusLabel: string) => `Live SSE Execution Stream · ${statusLabel}`,
    sseReconnecting: "Reconnecting...",
    sseLive: "Live",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `Completed ${completed}/${total} · Failed ${failed} · L1 Cache Hits ${cached}`,
    openLeaderboardBtn: "Open Leaderboard & Radar",
    l1CacheHitBadge: "L1 SHA-256 Cache Hit",
    recentBatchesTitle: "Recent Screening Batches",
    emptyBatchesBefore: "No screening batches yet. Upload resumes above (try the 50 synthetic PDFs in ",
    emptyBatchesAfter: ") to see live SSE & ranking!",
    colJobTitle: "Job Title",
    colStatus: "Status",
    colProgress: "Progress",
    colTokensCost: "Tokens / Est. Cost",
    colAction: "Action",
    failedCount: (count: number) => `(${count} failed)`,
    tokUnit: "tok",
    viewRankingBtn: "View Ranking",
    loadBatchDefaultError: "Failed to load batch details.",
    requeueDefaultError: "Failed to requeue failed tasks.",
    loadFailedTitle: "Failed to load screening batch",
    retryBtn: "Retry",
    backToConsole: "Back to Console",
    batchIdPrefix: "Batch ID:",
    retryFailedBtn: (count: number) => `Retry Failed (${count})`,
    compareRadarBtn: (count: number) => `Compare Radar (${count}/3)`,
    kpiBatchStatus: "Batch Status",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} succeeded · ${failed} failed`,
    kpiCacheHitRate: "L1 SHA-256 Cache Hit Rate",
    kpiCacheCaption: (hits: number, total: number) => `${hits} / ${total} skipped redundant parse`,
    kpiTokenUsage: "Total Token Usage",
    kpiTokenCaption: "Tiered Light + Frontier Routing",
    kpiEstCost: "Estimated Cost",
    kpiCostCaption: "Batch Planner rubric cached once",
    radarSelectHint:
      "Select 2–3 candidates using checkboxes to launch Recharts multi-dimensional comparison.",
    onlyFlaggedLabel: "Show Inflation-Flagged Only",
    colCmp: "Cmp",
    colRankResume: "Rank & Resume",
    colScore: "Score",
    colInflation: "Inflation / Risk",
    colModelTier: "Model Tier",
    colLatencyTokens: "Latency / Tokens",
    colDeepReport: "Deep Report",
    flagsCount: (count: number) => `${count} flag(s)`,
    cleanLabel: "Clean",
    inspectBtn: "Inspect",
    radarTitle: "Side-by-Side Multi-Dimensional Radar Comparison (% of Dimension Max)",
    radarSubtitle: (count: number) =>
      `Comparing ${count} selected candidates across Experience, Project Depth, Quantified Impact, and Originality`,
    closeBtn: "Close",
    loadTaskDefaultError: "Failed to load candidate report.",
    drawerLoadFailed: "Failed to Load Report",
    drawerLoading: "Loading Deep-Dive Report...",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `Score: ${score} · Tier: ${tier} · ${tokens} tokens · ${latency}ms`,
    closeDrawerAria: "Close drawer",
    unableToLoadReport: "Unable to load candidate report",
    taskNotFound: "Candidate task not found.",
    extractedResumeTitle: "Extracted Resume Text",
    noRawText: "No raw text extracted.",
    degradedBannerTitle: "Degraded Evaluation Mode (Deterministic Fallback)",
    degradedBannerDesc:
      "Primary and fallback LLM providers were unavailable during screening. Scores and quotes were produced by deterministic local rules and should be reviewed manually.",
    inflationWarningsTitle: (count: number) => `Anti-Inflation & Depth Warnings (${count})`,
    defaultFlagReason: "Flagged inflation signal",
    evidenceChainTitle: "Grounded Evidence Chain",
    verbatimVerified: "Verbatim Verified",
    unverifiedDegraded: "Unverified / Degraded",
    githubMcpTitle: "GitHub MCP Verification (SSRF-Hardened)",
    interviewQuestionsTitle: "Suggested Technical Deep-Dive Questions",
    calibrationHistoryTitle: (count: number) => `Calibration History (${count})`,
    calibrationFormTitle: "Human Calibration Feedback (Persist to pgvector Memory)",
    labelCalibratedScore: "Calibrated Score",
    labelCalibrationReason: "Calibration Rule / Reason (injected into future screenings)",
    placeholderCalibrationReason:
      "e.g. Pure CRUD tutorial apps should not exceed 15/30 project depth",
    validationFeedbackError: "Enter a valid score (0–100) and a short calibration reason.",
    feedbackSavedMsg: "Saved to Calibration Memory (1024-dim pgvector) & updated score!",
    feedbackSaveErrorDefault: "Failed to save calibration feedback.",
    saveToMemoryBtn: "Save to Memory",
  },
  zh: {
    brandSubtitle: "LangGraph · 混合 RAG · Redis Streams · MCP",
    navConsole: "批量评估台",
    navApiDocs: "接口文档",
    switchLangBtn: "EN",
    switchLangTitle: "Switch to English",
    sampleJobTitle: "AI 应用与后端研发实习生",
    sampleJd: `岗位要求：
- 扎实的 Python (FastAPI) 或 Java (Spring Boot) 及 SQL (PostgreSQL / MySQL) 工程基础。
- 具备大模型 Agent（LangGraph / MCP / Reflection / Memory）或混合检索 RAG（BM25 + pgvector / 重排）实战经验。
- 熟悉 Redis (Streams / Lua)、Kafka、异步并发控制、幂等性、Docker 及自动化测试（PyTest / Testcontainers / k6）。
- 有可量化的工程性能收益（耗时、吞吐、召回率、成本下降）优先。
扣分红线 (Red Flags)：
- 无并发、评测或架构深度的纯 CRUD / 教程套壳项目。
- 堆砌技术名词但缺少真实业务指标或数据支撑的简历。`,
    consoleTitle: "批量技术简历智能评估台",
    consoleSubtitle:
      "批量上传技术简历，触发 LangGraph 多 Agent 联合评审、混合 RAG 基准检索、GitHub MCP 核验与 SSE 实时进度追踪。",
    seedBenchmarksBtn: "一键导入示例 RAG 基准库",
    seedSuccessMsg: (count: number) => `成功向 pgvector 导入 ${count} 条基准切片！`,
    seedFailedDefault: "导入示例基准库失败。",
    sectionRoleJd: "1. 目标岗位与职位描述 (JD)",
    resetSampleJd: "重置示例 JD",
    labelJobTitle: "岗位名称",
    placeholderJobTitle: "例如：AI 应用与后端研发实习生",
    labelJdAndRedFlags: "岗位要求与扣分红线 (Red Flags)",
    sectionBatchPdfs: "2. 批量上传简历 (PDF)",
    dropzonePrimary: "将多份 PDF 简历拖拽至此，或点击选择文件",
    dropzoneSecondary: "SHA-256 内容哈希 L1 缓存将自动跳过重复简历的冗余解析",
    filesStaged: (count: number) => `已选择 ${count} 份简历`,
    clearBtn: "清空",
    submitMissingFields: "请同时填写岗位名称与 JD 描述。",
    submitMissingFiles: "请至少拖入或选择一份 PDF 简历。",
    submitDefaultError: "创建评估批次失败。",
    submittingBtn: "正在写入 Redis Streams 队列...",
    startBatchBtn: "启动多 Agent 批量评估",
    liveStreamTitle: (statusLabel: string) => `SSE 实时执行流 · ${statusLabel}`,
    sseReconnecting: "重连中...",
    sseLive: "实时连接",
    liveStats: (completed: number, total: number, failed: number, cached: number) =>
      `已完成 ${completed}/${total} · 失败 ${failed} · L1 缓存命中 ${cached}`,
    openLeaderboardBtn: "进入排行榜与雷达对比",
    l1CacheHitBadge: "命中 L1 SHA-256 缓存",
    recentBatchesTitle: "历史评估批次",
    emptyBatchesBefore: "暂无评估批次。请在上方上传简历（可直接使用 ",
    emptyBatchesAfter: " 中的 50 份合成测试简历）体验实时 SSE 与排行榜！",
    colJobTitle: "岗位名称",
    colStatus: "状态",
    colProgress: "处理进度",
    colTokensCost: "Token / 预估成本",
    colAction: "操作",
    failedCount: (count: number) => `(${count} 失败)`,
    tokUnit: "tok",
    viewRankingBtn: "查看排行",
    loadBatchDefaultError: "加载批次详情失败。",
    requeueDefaultError: "重新入队失败任务时出错。",
    loadFailedTitle: "加载评估批次失败",
    retryBtn: "重试",
    backToConsole: "返回评估控制台",
    batchIdPrefix: "批次 ID：",
    retryFailedBtn: (count: number) => `重试失败任务 (${count})`,
    compareRadarBtn: (count: number) => `多维雷达对比 (${count}/3)`,
    kpiBatchStatus: "批次状态",
    kpiStatusCaption: (completed: number, total: number, failed: number) =>
      `${completed}/${total} 成功 · ${failed} 失败`,
    kpiCacheHitRate: "L1 SHA-256 缓存命中率",
    kpiCacheCaption: (hits: number, total: number) => `${hits} / ${total} 跳过冗余解析`,
    kpiTokenUsage: "总 Token 消耗",
    kpiTokenCaption: "轻量 + 旗舰分层路由",
    kpiEstCost: "预估成本",
    kpiCostCaption: "批次 Planner 评分准则单次缓存",
    radarSelectHint: "勾选 2–3 名候选人即可展开 Recharts 多维能力雷达图对比。",
    onlyFlaggedLabel: "仅看灌水风险候选人",
    colCmp: "对比",
    colRankResume: "排名与简历",
    colScore: "综合分",
    colInflation: "灌水 / 风险",
    colModelTier: "路由层级",
    colLatencyTokens: "耗时 / Token",
    colDeepReport: "深度报告",
    flagsCount: (count: number) => `${count} 项风险`,
    cleanLabel: "正常",
    inspectBtn: "详情",
    radarTitle: "多维度能力并排雷达对比（各维度得分占比 %）",
    radarSubtitle: (count: number) =>
      `正在对比所选 ${count} 位候选人在工作经验、项目深度、量化产出与技术原创性 4 个维度的表现`,
    closeBtn: "关闭",
    loadTaskDefaultError: "加载候选人报告失败。",
    drawerLoadFailed: "报告加载失败",
    drawerLoading: "正在加载深度评审报告...",
    drawerSummary: (score: string, tier: string, tokens: string, latency: number) =>
      `综合分：${score} · 层级：${tier} · ${tokens} tokens · ${latency}ms`,
    closeDrawerAria: "关闭抽屉",
    unableToLoadReport: "无法加载候选人报告",
    taskNotFound: "未找到该候选人任务。",
    extractedResumeTitle: "解析简历原文",
    noRawText: "未提取到简历文本。",
    degradedBannerTitle: "降级评估模式（本地确定性规则兜底）",
    degradedBannerDesc:
      "本次评估期间主备云端大模型均不可用，当前分数与引用由本地确定性规则生成，建议人工复核。",
    inflationWarningsTitle: (count: number) => `反灌水与深度风险告警 (${count})`,
    defaultFlagReason: "触发灌水或套壳风险信号",
    evidenceChainTitle: "原文证据链核验",
    verbatimVerified: "原文逐字核验",
    unverifiedDegraded: "未核验 / 降级引用",
    githubMcpTitle: "GitHub MCP 核验报告（SSRF 防护）",
    interviewQuestionsTitle: "建议技术深挖面试题",
    calibrationHistoryTitle: (count: number) => `人工校准历史 (${count})`,
    calibrationFormTitle: "人工校准反馈（写入 pgvector 校准记忆）",
    labelCalibratedScore: "校准后分数",
    labelCalibrationReason: "校准规则 / 原因（将检索注入后续同岗位评估）",
    placeholderCalibrationReason:
      "例如：纯 CRUD 脚手架或教程套壳项目，项目深度评分不应超过 15/30",
    validationFeedbackError: "请输入有效分数（0–100）及至少 3 个字符的校准理由。",
    feedbackSavedMsg: "已存入 1024 维 pgvector 校准记忆并更新候选人分数！",
    feedbackSaveErrorDefault: "保存校准反馈失败。",
    saveToMemoryBtn: "保存到校准记忆",
  },
} as const;

export type Messages = (typeof MESSAGES)[Locale];

const STAGE_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    PENDING: "PENDING",
    PARSING: "PARSING",
    ANALYZING: "ANALYZING",
    VERIFYING: "VERIFYING",
    REFLECTING: "REFLECTING",
    SUCCEEDED: "SUCCEEDED",
    FAILED: "FAILED",
  },
  zh: {
    PENDING: "排队中",
    PARSING: "解析简历",
    ANALYZING: "RAG 评估",
    VERIFYING: "MCP 核验",
    REFLECTING: "反思校验",
    SUCCEEDED: "已完成",
    FAILED: "失败",
  },
};

const BATCH_STATUS_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    PENDING: "PENDING",
    RUNNING: "RUNNING",
    COMPLETED: "COMPLETED",
    PARTIAL_FAILED: "PARTIAL_FAILED",
    FAILED: "FAILED",
  },
  zh: {
    PENDING: "排队中",
    RUNNING: "运行中",
    COMPLETED: "已完成",
    PARTIAL_FAILED: "部分失败",
    FAILED: "失败",
  },
};

const DIMENSION_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    experience: "Experience",
    project_depth: "Project Depth",
    impact: "Impact",
    originality: "Originality",
    evidence: "Evidence",
  },
  zh: {
    experience: "工作经验",
    project_depth: "项目深度",
    impact: "量化产出",
    originality: "技术原创性",
    evidence: "证据支撑",
  },
};

const TIER_LABELS: Record<Locale, Record<string, string>> = {
  en: {
    light_only: "light_only",
    light_plus_frontier: "light_plus_frontier",
    fallback_provider: "fallback_provider",
    fallback_local: "fallback_local",
  },
  zh: {
    light_only: "轻量路由 (Tier-1)",
    light_plus_frontier: "旗舰升级 (Tier-2)",
    fallback_provider: "备用模型路由",
    fallback_local: "本地规则降级",
  },
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: Messages;
  formatStage: (stage?: string | null) => string;
  formatBatchStatus: (status?: string | null) => string;
  formatDimension: (key?: string | null) => string;
  formatTier: (tier?: string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("en");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "zh" || saved === "en") {
        setLocaleState(saved);
        return;
      }
      if (window.navigator.language?.toLowerCase().startsWith("zh")) {
        setLocaleState("zh");
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === "en" ? "zh" : "en";
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage access errors
      }
      return next;
    });
  }, []);

  const formatStage = useCallback(
    (stage?: string | null) => {
      if (!stage) return "-";
      return STAGE_LABELS[locale][stage] ?? stage;
    },
    [locale]
  );

  const formatBatchStatus = useCallback(
    (status?: string | null) => {
      if (!status) return "-";
      return BATCH_STATUS_LABELS[locale][status] ?? status;
    },
    [locale]
  );

  const formatDimension = useCallback(
    (key?: string | null) => {
      if (!key) return locale === "zh" ? "证据" : "evidence";
      return DIMENSION_LABELS[locale][key] ?? key.replace(/_/g, " ");
    },
    [locale]
  );

  const formatTier = useCallback(
    (tier?: string | null) => {
      if (!tier) return "-";
      return TIER_LABELS[locale][tier] ?? tier;
    },
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t: MESSAGES[locale],
      formatStage,
      formatBatchStatus,
      formatDimension,
      formatTier,
    }),
    [locale, setLocale, toggleLocale, formatStage, formatBatchStatus, formatDimension, formatTier]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within LanguageProvider");
  }
  return ctx;
}
