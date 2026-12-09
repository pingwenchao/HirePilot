"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Database,
  FileText,
  Loader2,
  Sparkles,
  UploadCloud,
  XCircle,
} from "lucide-react";
import {
  BatchListItem,
  SSEProgressEvent,
  batchEventsUrl,
  createBatch,
  listBatches,
  seedDemoBenchmarks,
} from "@/lib/api";

const SAMPLE_JOB_TITLE = "AI Application & Backend Engineering Intern";
const SAMPLE_JD = `Requirements:
- Strong foundation in Python (FastAPI) or Java (Spring Boot) and SQL (PostgreSQL / MySQL).
- Hands-on experience building LLM Agents (LangGraph / MCP / Reflection / Memory) or Hybrid RAG (BM25 + pgvector / reranking).
- Solid grasp of Redis (Streams / Lua), Kafka, async concurrency, idempotency, Docker, and automated testing (PyTest / Testcontainers / k6).
- Quantifiable engineering impact (latency, throughput, retrieval accuracy, cost reduction) strongly preferred.
Red Flags:
- Pure CRUD / tutorial clones without concurrency, eval, or architectural depth.
- Unverified buzzwords without concrete engineering metrics.`;

interface LiveTaskState {
  task_id: string;
  filename: string;
  stage: string;
  score: number | null;
  cached: boolean;
  error?: string;
}

const STAGE_ORDER = ["PARSING", "ANALYZING", "VERIFYING", "REFLECTING", "SUCCEEDED"];

export default function HomePage() {
  const [jobTitle, setJobTitle] = useState(SAMPLE_JOB_TITLE);
  const [jdText, setJdText] = useState(SAMPLE_JD);
  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seedMessage, setSeedMessage] = useState<string | null>(null);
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

  const eventSourceRef = useRef<EventSource | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshBatches = useCallback(async () => {
    try {
      const items = await listBatches();
      setRecentBatches(items);
    } catch {
      // Backend might still be booting
    }
  }, []);

  useEffect(() => {
    refreshBatches();
    return () => {
      eventSourceRef.current?.close();
    };
  }, [refreshBatches]);

  const subscribeToSSE = (batchId: string, cachedFiles: number, totalFiles: number) => {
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

    es.onopen = () => {
      setSseConnection("live");
    };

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
      refreshBatches();
    });

    es.onerror = () => {
      // Do NOT call es.close() on transient errors; allow browser EventSource auto-reconnect.
      setSseConnection("reconnecting");
      refreshBatches();
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!jobTitle.trim() || !jdText.trim()) {
      setError("Please fill in both Job Title and JD.");
      return;
    }
    if (files.length === 0) {
      setError("Please drop or select at least one PDF resume.");
      return;
    }

    setSubmitting(true);
    try {
      const created = await createBatch(jobTitle, jdText, files);
      setActiveBatchId(created.batch_id);
      subscribeToSSE(created.batch_id, created.cached_files, created.total_files);
      setFiles([]);
      refreshBatches();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create screening batch.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSeedBenchmarks = async () => {
    setSeeding(true);
    setSeedMessage(null);
    try {
      const res = await seedDemoBenchmarks();
      setSeedMessage(`Imported ${res.imported_count} benchmark chunks into pgvector!`);
    } catch (err) {
      setSeedMessage(err instanceof Error ? err.message : "Failed to seed benchmarks.");
    } finally {
      setSeeding(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const dropped = Array.from(e.dataTransfer.files).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf")
    );
    if (dropped.length > 0) {
      setFiles((prev) => [...prev, ...dropped]);
    }
  };

  const pct =
    batchProgress && batchProgress.total > 0
      ? Math.round(((batchProgress.completed + batchProgress.failed) / batchProgress.total) * 100)
      : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Batch Resume Screening Console
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload technical resumes in bulk for LangGraph multi-agent evaluation, Hybrid RAG
            benchmarking, GitHub MCP verification, and real-time SSE tracking.
          </p>
        </div>
        <button
          type="button"
          onClick={handleSeedBenchmarks}
          disabled={seeding}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-indigo-500 hover:text-white disabled:opacity-50"
        >
          {seeding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Database className="h-3.5 w-3.5 text-indigo-400" />}
          Seed Demo RAG Benchmarks
        </button>
      </div>

      {seedMessage && (
        <div className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-200">
          {seedMessage}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid gap-6 lg:grid-cols-12">
        {/* Left: JD Input */}
        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-6">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">1. Target Role &amp; JD</h2>
            <button
              type="button"
              onClick={() => {
                setJobTitle(SAMPLE_JOB_TITLE);
                setJdText(SAMPLE_JD);
              }}
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              Reset Sample JD
            </button>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Job Title</label>
            <input
              type="text"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-indigo-500"
              placeholder="e.g. AI Backend & Agent Engineer"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Job Description &amp; Red Flags
            </label>
            <textarea
              rows={9}
              value={jdText}
              onChange={(e) => setJdText(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-xs leading-relaxed text-slate-200 outline-none focus:border-indigo-500"
            />
          </div>
        </div>

        {/* Right: Multi-PDF Uploader */}
        <div className="flex flex-col justify-between space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-6">
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-white">2. Batch Resume PDFs</h2>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 px-6 py-10 text-center transition hover:border-indigo-500 hover:bg-slate-950"
            >
              <UploadCloud className="mb-3 h-10 w-10 text-indigo-400" />
              <p className="text-sm font-medium text-slate-200">
                Drop multiple PDF resumes here, or click to browse
              </p>
              <p className="mt-1 text-xs text-slate-400">
                SHA-256 content-hash L1 cache automatically skips redundant parsing
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf"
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
              <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-3">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{files.length} file(s) staged</span>
                  <button
                    type="button"
                    onClick={() => setFiles([])}
                    className="text-rose-400 hover:text-rose-300"
                  >
                    Clear
                  </button>
                </div>
                {files.map((f, idx) => (
                  <div
                    key={`${f.name}-${idx}`}
                    className="flex items-center justify-between rounded bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <span className="flex items-center gap-2 truncate">
                      <FileText className="h-3.5 w-3.5 text-indigo-400" />
                      {f.name}
                    </span>
                    <span className="text-slate-500">{(f.size / 1024).toFixed(1)} KB</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Enqueuing to Redis Streams...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                Start Multi-Agent Screening Batch
              </>
            )}
          </button>
        </div>
      </form>

      {/* Live SSE Progress Section */}
      {activeBatchId && batchProgress && (
        <section className="space-y-4 rounded-xl border border-indigo-500/30 bg-slate-900/90 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Activity className="h-5 w-5 text-indigo-400" />
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <span>Live SSE Execution Stream · {batchProgress.status}</span>
                  {sseConnection === "reconnecting" && (
                    <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      Reconnecting...
                    </span>
                  )}
                  {sseConnection === "live" && (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      Live
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-400">
                  Completed {batchProgress.completed}/{batchProgress.total} · Failed{" "}
                  {batchProgress.failed} · L1 Cache Hits {batchProgress.cachedFiles}
                </p>
              </div>
            </div>
            <Link
              href={`/batches/${activeBatchId}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              Open Leaderboard &amp; Radar
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-indigo-500 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {Object.values(liveTasks).map((t) => {
              const stageIdx = STAGE_ORDER.indexOf(t.stage);
              return (
                <div
                  key={t.task_id}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-slate-100">{t.filename}</span>
                    {t.stage === "SUCCEEDED" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {t.score?.toFixed(1)}
                      </span>
                    ) : t.stage === "FAILED" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-2 py-0.5 text-rose-300">
                        <XCircle className="h-3 w-3" />
                        FAILED
                      </span>
                    ) : (
                      <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-indigo-300">
                        {t.stage}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1">
                    {STAGE_ORDER.map((s, idx) => (
                      <div
                        key={s}
                        className={`h-1.5 flex-1 rounded-full ${
                          t.stage === "FAILED"
                            ? "bg-rose-500/50"
                            : idx <= stageIdx
                              ? "bg-indigo-500"
                              : "bg-slate-800"
                        }`}
                        title={s}
                      />
                    ))}
                  </div>
                  {t.cached && (
                    <div className="mt-1.5 text-[10px] text-amber-300">L1 SHA-256 Cache Hit</div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Screening Batches */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200">Recent Screening Batches</h2>
        {recentBatches.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
            No screening batches yet. Upload resumes above (try the 50 synthetic PDFs in{" "}
            <code className="text-slate-300">eval/dataset/resumes/</code>) to see live SSE &amp;
            ranking!
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">Job Title</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Progress</th>
                  <th className="px-4 py-3 font-medium">Tokens / Est. Cost</th>
                  <th className="px-4 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {recentBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3 font-medium text-white">{b.job_title}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          b.status === "COMPLETED"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : b.status === "PARTIAL_FAILED"
                              ? "bg-amber-500/15 text-amber-300"
                              : "bg-indigo-500/15 text-indigo-300"
                        }`}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {b.completed_files}/{b.total_files}
                      {b.failed_files > 0 && (
                        <span className="ml-1.5 text-rose-400">({b.failed_files} failed)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {b.total_tokens.toLocaleString()} tok · ${b.estimated_cost.toFixed(4)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/batches/${b.id}`}
                        className="inline-flex items-center gap-1 font-medium text-indigo-400 hover:text-indigo-300"
                      >
                        View Ranking <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
