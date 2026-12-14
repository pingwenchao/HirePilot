"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileText,
  Loader2,
  Play,
  Search,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  BatchListItem,
  CustomWeights,
  SSEProgressEvent,
  SystemMetricsResponse,
  batchEventsUrl,
  createBatch,
  createDemoBatch,
  deleteBatch,
  getSystemMetrics,
  listBatches,
  seedDemoBenchmarks,
} from "@/lib/api";
import { JD_PRESETS, JdPresetKey, Locale, useI18n } from "@/lib/i18n";

interface LiveTaskState {
  task_id: string;
  filename: string;
  stage: string;
  score: number | null;
  cached: boolean;
  error?: string;
}

const STAGE_ORDER = ["PARSING", "ANALYZING", "VERIFYING", "REFLECTING", "SUCCEEDED"];
const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"];
const PRESET_KEYS: JdPresetKey[] = [
  "ai_fullstack",
  "backend_distributed",
  "rag_llm",
  "frontend_ts",
];
const DEFAULT_WEIGHTS: CustomWeights = {
  experience: 30,
  project_depth: 30,
  impact: 25,
  originality: 15,
};

function getFileBadge(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "PDF";
  if (lower.endsWith(".docx")) return "DOCX";
  if (lower.endsWith(".md")) return "MD";
  return "TXT";
}

function normalizeWeightsTo100(raw: CustomWeights): CustomWeights {
  const total = raw.experience + raw.project_depth + raw.impact + raw.originality;
  if (total <= 0) return DEFAULT_WEIGHTS;
  const scaled: CustomWeights = {
    experience: Math.round((raw.experience / total) * 100),
    project_depth: Math.round((raw.project_depth / total) * 100),
    impact: Math.round((raw.impact / total) * 100),
    originality: Math.round((raw.originality / total) * 100),
  };
  const diff = 100 - (scaled.experience + scaled.project_depth + scaled.impact + scaled.originality);
  scaled.project_depth += diff;
  return scaled;
}

export default function HomePage() {
  const { locale, t, formatStage, formatBatchStatus, formatDimension } = useI18n();
  const { toast } = useToast();

  const [selectedPreset, setSelectedPreset] = useState<JdPresetKey>("ai_fullstack");
  const [jobTitle, setJobTitle] = useState<string>(JD_PRESETS.en.ai_fullstack.title);
  const [jdText, setJdText] = useState<string>(JD_PRESETS.en.ai_fullstack.jd);

  const [showCustomWeights, setShowCustomWeights] = useState(false);
  const [weightsModified, setWeightsModified] = useState(false);
  const [weights, setWeights] = useState<CustomWeights>(DEFAULT_WEIGHTS);

  const [inputMode, setInputMode] = useState<"files" | "paste">("files");
  const [files, setFiles] = useState<File[]>([]);
  const [pasteFilename, setPasteFilename] = useState("candidate_resume.txt");
  const [pasteContent, setPasteContent] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [runningDemo, setRunningDemo] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    completed: number;
    failed: number;
    total: number;
    status: string;
    cachedFiles: number;
  } | null>(null);
  const [liveTasks, setLiveTasks] = useState<Record<string, LiveTaskState>>({});
  const [sseConnection, setSseConnection] = useState<
    "connecting" | "live" | "reconnecting" | "done" | null
  >(null);

  const [recentBatches, setRecentBatches] = useState<BatchListItem[]>([]);
  const [batchSearch, setBatchSearch] = useState("");
  const [metrics, setMetrics] = useState<SystemMetricsResponse | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const other: Locale = locale === "en" ? "zh" : "en";
    const otherPreset = JD_PRESETS[other][selectedPreset];
    const nextPreset = JD_PRESETS[locale][selectedPreset];
    setJobTitle((prev) => (prev === otherPreset.title ? nextPreset.title : prev));
    setJdText((prev) => (prev === otherPreset.jd ? nextPreset.jd : prev));
  }, [locale, selectedPreset]);

  const refreshDashboard = useCallback(async () => {
    const [batchesRes, metricsRes] = await Promise.allSettled([
      listBatches(),
      getSystemMetrics(),
    ]);
    if (batchesRes.status === "fulfilled") {
      setRecentBatches(batchesRes.value);
    }
    if (metricsRes.status === "fulfilled") {
      setMetrics(metricsRes.value);
    }
  }, []);

  useEffect(() => {
    refreshDashboard();
    return () => {
      eventSourceRef.current?.close();
    };
  }, [refreshDashboard]);

  const subscribeToSSE = useCallback(
    (batchId: string, cachedFiles: number, totalFiles: number) => {
      eventSourceRef.current?.close();
      setBatchProgress({
        completed: 0,
        failed: 0,
        total: totalFiles,
        status: "RUNNING",
        cachedFiles,
      });
      setLiveTasks({});
      setSseConnection("connecting");

      const es = new EventSource(batchEventsUrl(batchId));
      eventSourceRef.current = es;

      const parseSSEPayload = (ev: Event): SSEProgressEvent | null => {
        try {
          return JSON.parse((ev as MessageEvent).data) as SSEProgressEvent;
        } catch {
          return null;
        }
      };

      es.onopen = () => setSseConnection("live");

      es.addEventListener("snapshot", (ev) => {
        const data = parseSSEPayload(ev);
        if (!data) return;
        setSseConnection("live");
        setBatchProgress((prev) => ({
          completed: data.completed,
          failed: data.failed,
          total: data.total,
          status: data.status,
          cachedFiles: prev?.cachedFiles ?? cachedFiles,
        }));
      });

      es.addEventListener("progress", (ev) => {
        const data = parseSSEPayload(ev);
        if (!data) return;
        setSseConnection("live");
        setBatchProgress((prev) => ({
          completed: data.completed,
          failed: data.failed,
          total: data.total,
          status: data.batch_status || "RUNNING",
          cachedFiles: prev?.cachedFiles ?? cachedFiles,
        }));
        if (data.task_id) {
          setLiveTasks((prev) => ({
            ...prev,
            [data.task_id!]: {
              task_id: data.task_id!,
              filename: data.filename || data.task_id!,
              stage: data.stage || data.status,
              score: data.score ?? prev[data.task_id!]?.score ?? null,
              cached: Boolean(data.cached || prev[data.task_id!]?.cached),
              error: data.error,
            },
          }));
        }
      });

      es.addEventListener("done", (ev) => {
        const data = parseSSEPayload(ev);
        if (data) {
          setBatchProgress((prev) => ({
            completed: data.completed,
            failed: data.failed,
            total: data.total,
            status: data.batch_status || data.status || "COMPLETED",
            cachedFiles: prev?.cachedFiles ?? cachedFiles,
          }));
        }
        setSseConnection("done");
        es.close();
        if (eventSourceRef.current === es) {
          eventSourceRef.current = null;
        }
        refreshDashboard();
      });

      es.onerror = () => {
        setSseConnection("reconnecting");
        refreshDashboard();
      };
    },
    [refreshDashboard]
  );

  const handleSelectPreset = (key: JdPresetKey) => {
    setSelectedPreset(key);
    setJobTitle(JD_PRESETS[locale][key].title);
    setJdText(JD_PRESETS[locale][key].jd);
  };

  const handleWeightChange = (key: keyof CustomWeights, value: number) => {
    setWeightsModified(true);
    setWeights((prev) => ({ ...prev, [key]: value }));
  };

  const handleRunDemo = async () => {
    setError(null);
    setRunningDemo(true);
    try {
      const created = await createDemoBatch(locale);
      setActiveBatchId(created.batch_id);
      subscribeToSSE(created.batch_id, created.cached_files, created.total_files);
      refreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start demo batch.";
      setError(msg);
      toast.error(msg);
    } finally {
      setRunningDemo(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!jobTitle.trim() || !jdText.trim()) {
      setError(t.submitMissingFields);
      return;
    }

    let uploadFiles: File[] = files;
    if (inputMode === "paste") {
      const cleanText = pasteContent.trim();
      if (!cleanText) {
        setError(t.submitMissingPasteText);
        return;
      }
      const rawName = (pasteFilename || "candidate_resume.txt").trim();
      const safeName =
        rawName.endsWith(".txt") || rawName.endsWith(".md") ? rawName : `${rawName}.txt`;
      uploadFiles = [new File([cleanText], safeName, { type: "text/plain" })];
    } else if (uploadFiles.length === 0) {
      setError(t.submitMissingFiles);
      return;
    }

    setSubmitting(true);
    try {
      const customPayload = weightsModified ? weights : null;
      const created = await createBatch(jobTitle, jdText, uploadFiles, customPayload);
      setActiveBatchId(created.batch_id);
      subscribeToSSE(created.batch_id, created.cached_files, created.total_files);
      if (inputMode === "files") {
        setFiles([]);
      } else {
        setPasteContent("");
      }
      refreshDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create screening batch.";
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSeedBenchmarks = async () => {
    setSeeding(true);
    try {
      const res = await seedDemoBenchmarks();
      toast.success(t.seedSuccessMsg(res.imported_count, res.skipped_duplicates ?? 0));
      refreshDashboard();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to seed benchmarks.");
    } finally {
      setSeeding(false);
    }
  };

  const handleDeleteBatch = async (batchId: string) => {
    if (!window.confirm(t.confirmDeleteBatch)) return;
    setDeletingId(batchId);
    try {
      await deleteBatch(batchId);
      if (activeBatchId === batchId) {
        eventSourceRef.current?.close();
        setActiveBatchId(null);
        setBatchProgress(null);
      }
      toast.success(t.batchDeletedMsg);
      refreshDashboard();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete batch.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const dropped = Array.from(e.dataTransfer.files).filter((f) => {
      const lower = f.name.toLowerCase();
      return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    });
    if (dropped.length > 0) {
      setInputMode("files");
      setFiles((prev) => [...prev, ...dropped]);
    }
  };

  const filteredBatches = useMemo(() => {
    const q = batchSearch.trim().toLowerCase();
    if (!q) return recentBatches;
    return recentBatches.filter((b) => b.job_title.toLowerCase().includes(q));
  }, [recentBatches, batchSearch]);

  const pct =
    batchProgress && batchProgress.total > 0
      ? Math.round(((batchProgress.completed + batchProgress.failed) / batchProgress.total) * 100)
      : 0;

  const normalizedWeights = useMemo(() => normalizeWeightsTo100(weights), [weights]);

  return (
    <div className="space-y-8">
      {/* Page Hero Header */}
      <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.heroTitle}
          </h1>
          <p className="mt-2 max-w-2xl text-[14px] leading-[1.5] text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.heroSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleSeedBenchmarks}
            disabled={seeding}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-black/[0.08] bg-white px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] transition hover:bg-black/[0.03] disabled:opacity-50 dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7] dark:hover:bg-white/[0.06]"
          >
            {seeding ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Database className="h-4 w-4 text-[#6E6E73] dark:text-[#A1A1A6]" />
            )}
            <span>{t.seedBenchmarksBtn}</span>
          </button>

          <button
            type="button"
            onClick={handleRunDemo}
            disabled={runningDemo}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F] dark:hover:bg-white/90"
          >
            {runningDemo ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            <span>{runningDemo ? t.tryDemoRunning : t.tryDemoBtn}</span>
          </button>
        </div>
      </div>

      {/* Telemetry KPI Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statResumes}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.tasks.toLocaleString() : "—"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statBatches}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.batches.toLocaleString() : "—"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            {t.statBenchmarks}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.benchmarks.toLocaleString() : "—"}
          </div>
        </div>

        <div className="rounded-2xl border border-black/[0.07] bg-white p-5 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="flex items-center justify-between gap-2 text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
            <span>{t.statMemory}</span>
            {metrics && (
              <span
                className={`inline-flex items-center gap-1 ${
                  metrics.queue.worker_alive
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-amber-600 dark:text-amber-400"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    metrics.queue.worker_alive ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
                {metrics.queue.worker_alive ? t.workerOnline : t.workerOffline}
              </span>
            )}
          </div>
          <div className="tabular-nums mt-1.5 text-[28px] font-semibold leading-[1.2] tracking-[-0.025em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {metrics ? metrics.counts.memory_rules.toLocaleString() : "—"}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-3.5 text-[14px] leading-[1.5] text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Workspace Composer */}
      <form onSubmit={handleSubmit} className="grid gap-6 lg:grid-cols-12">
        {/* Left: Role & Criteria */}
        <div className="space-y-5 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[17px] font-semibold leading-[1.35] tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.sectionRoleJd}
            </h2>
            <div className="flex flex-wrap items-center gap-1">
              {PRESET_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleSelectPreset(key)}
                  className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    selectedPreset === key
                      ? "bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                      : "bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F] dark:bg-white/[0.06] dark:text-[#A1A1A6] dark:hover:text-white"
                  }`}
                >
                  {JD_PRESETS[locale][key].label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.labelJobTitle}
            </label>
            <input
              type="text"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              placeholder={t.placeholderJobTitle}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#1D1D1F] outline-none transition focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7] dark:focus:border-[#2997FF]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.labelJdAndRedFlags}
            </label>
            <textarea
              rows={8}
              value={jdText}
              onChange={(e) => setJdText(e.target.value)}
              className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-3 text-[14px] leading-[1.5] text-[#1D1D1F] outline-none transition focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7] dark:focus:border-[#2997FF]"
            />
          </div>

          {/* Collapsible Custom Weights */}
          <div className="rounded-xl border border-black/[0.06] bg-[#F5F5F7]/60 px-4 py-3 dark:border-white/[0.08] dark:bg-black/30">
            <button
              type="button"
              onClick={() => setShowCustomWeights((prev) => !prev)}
              className="flex w-full items-center justify-between text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]"
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-[#6E6E73] dark:text-[#A1A1A6]" />
                <span>{t.customWeightsToggle}</span>
              </span>
              {showCustomWeights ? (
                <ChevronUp className="h-4 w-4 text-[#6E6E73]" />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#6E6E73]" />
              )}
            </button>

            {showCustomWeights && (
              <div className="mt-4 space-y-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                <div className="flex items-center justify-between text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                  <span>{t.customWeightsHint}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setWeights(DEFAULT_WEIGHTS);
                      setWeightsModified(false);
                    }}
                    className="font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
                  >
                    {t.customWeightsReset}
                  </button>
                </div>

                {(
                  ["experience", "project_depth", "impact", "originality"] as Array<
                    keyof CustomWeights
                  >
                ).map((k) => (
                  <div key={k} className="space-y-1">
                    <div className="flex justify-between text-[12px] leading-[1.4] text-[#1D1D1F] dark:text-[#F5F5F7]">
                      <span>{formatDimension(k)}</span>
                      <span className="tabular-nums font-medium">{normalizedWeights[k]}%</span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={60}
                      step={5}
                      value={weights[k]}
                      onChange={(e) => handleWeightChange(k, Number(e.target.value))}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-black/10 accent-[#1D1D1F] dark:bg-white/15 dark:accent-white"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Candidate Input */}
        <div className="flex flex-col justify-between space-y-5 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617] lg:col-span-6">
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[17px] font-semibold leading-[1.35] tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t.sectionCandidateInput}
              </h2>
              <div className="inline-flex rounded-full bg-[#F5F5F7] p-1 dark:bg-black/50">
                <button
                  type="button"
                  onClick={() => setInputMode("files")}
                  className={`rounded-full px-3.5 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    inputMode === "files"
                      ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                      : "text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#A1A1A6]"
                  }`}
                >
                  {t.tabUploadFiles}
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode("paste")}
                  className={`rounded-full px-3.5 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    inputMode === "paste"
                      ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                      : "text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#A1A1A6]"
                  }`}
                >
                  {t.tabPasteText}
                </button>
              </div>
            </div>

            {inputMode === "files" ? (
              <>
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-black/[0.15] bg-[#F5F5F7]/60 px-6 py-12 text-center transition hover:border-black/30 hover:bg-[#F5F5F7] dark:border-white/[0.15] dark:bg-black/30 dark:hover:border-white/30"
                >
                  <UploadCloud className="mb-3 h-8 w-8 text-[#6E6E73] dark:text-[#A1A1A6]" />
                  <p className="text-[14px] leading-[1.5] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {t.dropzonePrimary}
                  </p>
                  <p className="mt-1 text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                    {t.dropzoneSecondary}
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,.docx,.txt,.md"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files || []);
                      if (picked.length > 0) setFiles((prev) => [...prev, ...picked]);
                      e.target.value = "";
                    }}
                  />
                </div>

                {files.length > 0 && (
                  <div className="max-h-44 space-y-2 overflow-y-auto rounded-xl border border-black/[0.07] bg-[#F5F5F7]/60 p-3 dark:border-white/[0.08] dark:bg-black/30">
                    <div className="flex items-center justify-between px-1 text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                      <span>{t.filesStaged(files.length)}</span>
                      <button
                        type="button"
                        onClick={() => setFiles([])}
                        className="font-medium text-rose-600 hover:underline dark:text-rose-400"
                      >
                        {t.clearBtn}
                      </button>
                    </div>
                    {files.map((f, idx) => (
                      <div
                        key={`${f.name}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-white px-3 py-2 dark:border-white/[0.08] dark:bg-[#161617]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-[#6E6E73]" />
                          <span className="truncate text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                            {f.name}
                          </span>
                          <span className="rounded-md bg-[#F5F5F7] px-1.5 py-0.5 font-mono text-[12px] leading-[1.2] text-[#6E6E73] dark:bg-white/[0.08] dark:text-[#A1A1A6]">
                            {getFileBadge(f.name)}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="tabular-nums text-[12px] leading-[1.4] text-[#6E6E73]">
                            {(f.size / 1024).toFixed(1)} KB
                          </span>
                          <button
                            type="button"
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label="Remove file"
                            className="rounded-full p-1 text-[#6E6E73] hover:bg-black/5 hover:text-[#1D1D1F] dark:hover:bg-white/10 dark:hover:text-white"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                    {t.pasteNameLabel}
                  </label>
                  <input
                    type="text"
                    value={pasteFilename}
                    onChange={(e) => setPasteFilename(e.target.value)}
                    placeholder={t.pasteNamePlaceholder}
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-2 font-mono text-[14px] leading-[1.5] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                    {t.pasteTextLabel}
                  </label>
                  <textarea
                    rows={8}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    placeholder={t.pasteTextPlaceholder}
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-3 font-mono text-[14px] leading-[1.5] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-black/40 dark:text-[#F5F5F7]"
                  />
                </div>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F] dark:hover:bg-white/90"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{t.submittingBtn}</span>
              </>
            ) : (
              <>
                <ArrowRight className="h-4 w-4" />
                <span>{t.startBatchBtn}</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Live Pipeline Stream */}
      {activeBatchId && batchProgress && (
        <section className="space-y-4 rounded-2xl border border-black/[0.07] bg-white p-6 dark:border-white/[0.1] dark:bg-[#161617]">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Activity className="h-5 w-5 text-[#0071E3] dark:text-[#2997FF]" />
              <div>
                <div className="flex items-center gap-2.5 text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  <span>{t.liveStreamTitle(formatBatchStatus(batchProgress.status))}</span>
                  {sseConnection === "reconnecting" && (
                    <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      {t.sseReconnecting}
                    </span>
                  )}
                  {sseConnection === "live" && (
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {t.sseLive}
                    </span>
                  )}
                </div>
                <p className="tabular-nums text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.liveStats(
                    batchProgress.completed,
                    batchProgress.total,
                    batchProgress.failed,
                    batchProgress.cachedFiles
                  )}
                </p>
              </div>
            </div>
            <Link
              href={`/batches/${activeBatchId}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-4 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
            >
              <span>{t.openLeaderboardBtn}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
            <div
              className="h-full rounded-full bg-[#0071E3] transition-all duration-300 dark:bg-[#2997FF]"
              style={{ width: `${pct}%` }}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.values(liveTasks).map((item) => {
              const stageIdx = STAGE_ORDER.indexOf(item.stage);
              return (
                <div
                  key={item.task_id}
                  className="rounded-xl border border-black/[0.06] bg-[#F5F5F7]/60 p-3.5 dark:border-white/[0.08] dark:bg-black/30"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {item.filename}
                    </span>
                    {item.stage === "SUCCEEDED" ? (
                      <span className="tabular-nums inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {item.score?.toFixed(1)}
                      </span>
                    ) : item.stage === "FAILED" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                        <XCircle className="h-3.5 w-3.5" />
                        {formatStage("FAILED")}
                      </span>
                    ) : (
                      <span className="rounded-full bg-black/[0.06] px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium text-[#1D1D1F] dark:bg-white/[0.1] dark:text-[#F5F5F7]">
                        {formatStage(item.stage)}
                      </span>
                    )}
                  </div>
                  <div className="mt-3 flex items-center gap-1">
                    {STAGE_ORDER.map((s, idx) => (
                      <div
                        key={s}
                        className={`h-1 flex-1 rounded-full ${
                          item.stage === "FAILED"
                            ? "bg-rose-500/60"
                            : idx <= stageIdx
                              ? "bg-[#0071E3] dark:bg-[#2997FF]"
                              : "bg-black/[0.08] dark:bg-white/[0.12]"
                        }`}
                        title={formatStage(s)}
                      />
                    ))}
                  </div>
                  {item.cached && (
                    <div className="mt-2 text-[12px] leading-[1.4] font-medium text-amber-700 dark:text-amber-400">
                      {t.l1CacheHitBadge}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Screening History */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[17px] font-semibold leading-[1.35] tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            {t.recentBatchesTitle}
          </h2>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#6E6E73]" />
            <input
              type="text"
              value={batchSearch}
              onChange={(e) => setBatchSearch(e.target.value)}
              placeholder={t.searchBatchesPlaceholder}
              className="h-9 w-full rounded-full border border-black/[0.08] bg-white pl-9 pr-4 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none focus:border-[#0071E3] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
            />
          </div>
        </div>

        {filteredBatches.length === 0 ? (
          <div className="rounded-2xl border border-black/[0.07] bg-white p-10 text-center text-[14px] leading-[1.5] text-[#6E6E73] dark:border-white/[0.1] dark:bg-[#161617] dark:text-[#A1A1A6]">
            {t.emptyBatches}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-black/[0.07] bg-white dark:border-white/[0.1] dark:bg-[#161617]">
            <table className="w-full text-left">
              <thead className="border-b border-black/[0.06] text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:border-white/[0.08] dark:text-[#A1A1A6]">
                <tr>
                  <th className="px-5 py-3">{t.colJobTitle}</th>
                  <th className="px-5 py-3">{t.colStatus}</th>
                  <th className="px-5 py-3">{t.colProgress}</th>
                  <th className="px-5 py-3">{t.colTokensCost}</th>
                  <th className="px-5 py-3 text-right">{t.colAction}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] text-[14px] leading-[1.5] dark:divide-white/[0.06]">
                {filteredBatches.map((b) => {
                  const doneRatio =
                    b.total_files > 0
                      ? Math.round(((b.completed_files + b.failed_files) / b.total_files) * 100)
                      : 0;
                  return (
                    <tr
                      key={b.id}
                      className="transition hover:bg-[#F5F5F7]/60 dark:hover:bg-white/[0.03]"
                    >
                      <td className="px-5 py-3.5">
                        <Link
                          href={`/batches/${b.id}`}
                          className="font-medium text-[#1D1D1F] hover:text-[#0071E3] dark:text-[#F5F5F7] dark:hover:text-[#2997FF]"
                        >
                          {b.job_title}
                        </Link>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-[12px] leading-[1.4] font-medium ${
                            b.status === "COMPLETED"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : b.status === "PARTIAL_FAILED"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "bg-black/[0.06] text-[#1D1D1F] dark:bg-white/[0.1] dark:text-[#F5F5F7]"
                          }`}
                        >
                          {formatBatchStatus(b.status)}
                        </span>
                      </td>
                      <td className="tabular-nums px-5 py-3.5 text-[#1D1D1F] dark:text-[#F5F5F7]">
                        <div className="flex items-center gap-3">
                          <span>
                            {b.completed_files}/{b.total_files}
                          </span>
                          <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.12] sm:block">
                            <div
                              className="h-full rounded-full bg-[#1D1D1F] dark:bg-[#F5F5F7]"
                              style={{ width: `${doneRatio}%` }}
                            />
                          </div>
                          {b.failed_files > 0 && (
                            <span className="text-[12px] leading-[1.4] text-rose-600 dark:text-rose-400">
                              {t.failedCount(b.failed_files)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="tabular-nums px-5 py-3.5 text-[#6E6E73] dark:text-[#A1A1A6]">
                        {b.total_tokens.toLocaleString()} · ${b.estimated_cost.toFixed(4)}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-3">
                          <Link
                            href={`/batches/${b.id}`}
                            className="inline-flex items-center gap-1 font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
                          >
                            <span>{t.viewRankingBtn}</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleDeleteBatch(b.id)}
                            disabled={deletingId === b.id}
                            aria-label={t.deleteBtn}
                            title={t.deleteBtn}
                            className="rounded-full p-1.5 text-[#6E6E73] transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                          >
                            {deletingId === b.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
