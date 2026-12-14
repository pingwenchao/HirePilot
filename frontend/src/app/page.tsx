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
import { Locale, MESSAGES, useI18n } from "@/lib/i18n";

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
  const { locale, t, formatStage, formatBatchStatus } = useI18n();
  const [jobTitle, setJobTitle] = useState<string>(MESSAGES.en.sampleJobTitle);
  const [jdText, setJdText] = useState<string>(MESSAGES.en.sampleJd);

  useEffect(() => {
    const other: Locale = locale === "en" ? "zh" : "en";
    setJobTitle((prev) =>
      prev === MESSAGES[other].sampleJobTitle ? MESSAGES[locale].sampleJobTitle : prev
    );
    setJdText((prev) => (prev === MESSAGES[other].sampleJd ? MESSAGES[locale].sampleJd : prev));
  }, [locale]);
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
      setError(t.submitMissingFields);
      return;
    }
    if (files.length === 0) {
      setError(t.submitMissingFiles);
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
      setError(err instanceof Error ? err.message : t.submitDefaultError);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSeedBenchmarks = async () => {
    setSeeding(true);
    setSeedMessage(null);
    try {
      const res = await seedDemoBenchmarks();
      setSeedMessage(t.seedSuccessMsg(res.imported_count));
    } catch (err) {
      setSeedMessage(err instanceof Error ? err.message : t.seedFailedDefault);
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
          <h1 className="text-2xl font-bold tracking-tight text-white">{t.consoleTitle}</h1>
          <p className="mt-1 text-sm text-slate-400">{t.consoleSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={handleSeedBenchmarks}
          disabled={seeding}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-indigo-500 hover:text-white disabled:opacity-50"
        >
          {seeding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Database className="h-3.5 w-3.5 text-indigo-400" />}
          {t.seedBenchmarksBtn}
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
            <h2 className="text-sm font-semibold text-white">{t.sectionRoleJd}</h2>
            <button
              type="button"
              onClick={() => {
                setJobTitle(t.sampleJobTitle);
                setJdText(t.sampleJd);
              }}
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              {t.resetSampleJd}
            </button>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.labelJobTitle}
            </label>
            <input
              type="text"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white outline-none focus:border-indigo-500"
              placeholder={t.placeholderJobTitle}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.labelJdAndRedFlags}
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
            <h2 className="text-sm font-semibold text-white">{t.sectionBatchPdfs}</h2>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 px-6 py-10 text-center transition hover:border-indigo-500 hover:bg-slate-950"
            >
              <UploadCloud className="mb-3 h-10 w-10 text-indigo-400" />
              <p className="text-sm font-medium text-slate-200">{t.dropzonePrimary}</p>
              <p className="mt-1 text-xs text-slate-400">{t.dropzoneSecondary}</p>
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
                  <span>{t.filesStaged(files.length)}</span>
                  <button
                    type="button"
                    onClick={() => setFiles([])}
                    className="text-rose-400 hover:text-rose-300"
                  >
                    {t.clearBtn}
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
                {t.submittingBtn}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {t.startBatchBtn}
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
                  <span>{t.liveStreamTitle(formatBatchStatus(batchProgress.status))}</span>
                  {sseConnection === "reconnecting" && (
                    <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      {t.sseReconnecting}
                    </span>
                  )}
                  {sseConnection === "live" && (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      {t.sseLive}
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-400">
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
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              {t.openLeaderboardBtn}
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
            {Object.values(liveTasks).map((tItem) => {
              const stageIdx = STAGE_ORDER.indexOf(tItem.stage);
              return (
                <div
                  key={tItem.task_id}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-slate-100">{tItem.filename}</span>
                    {tItem.stage === "SUCCEEDED" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {tItem.score?.toFixed(1)}
                      </span>
                    ) : tItem.stage === "FAILED" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-2 py-0.5 text-rose-300">
                        <XCircle className="h-3 w-3" />
                        {formatStage("FAILED")}
                      </span>
                    ) : (
                      <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-indigo-300">
                        {formatStage(tItem.stage)}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1">
                    {STAGE_ORDER.map((s, idx) => (
                      <div
                        key={s}
                        className={`h-1.5 flex-1 rounded-full ${
                          tItem.stage === "FAILED"
                            ? "bg-rose-500/50"
                            : idx <= stageIdx
                              ? "bg-indigo-500"
                              : "bg-slate-800"
                        }`}
                        title={formatStage(s)}
                      />
                    ))}
                  </div>
                  {tItem.cached && (
                    <div className="mt-1.5 text-[10px] text-amber-300">{t.l1CacheHitBadge}</div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Screening Batches */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200">{t.recentBatchesTitle}</h2>
        {recentBatches.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
            {t.emptyBatchesBefore}
            <code className="text-slate-300">eval/dataset/resumes/</code>
            {t.emptyBatchesAfter}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">{t.colJobTitle}</th>
                  <th className="px-4 py-3 font-medium">{t.colStatus}</th>
                  <th className="px-4 py-3 font-medium">{t.colProgress}</th>
                  <th className="px-4 py-3 font-medium">{t.colTokensCost}</th>
                  <th className="px-4 py-3 text-right font-medium">{t.colAction}</th>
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
                        {formatBatchStatus(b.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {b.completed_files}/{b.total_files}
                      {b.failed_files > 0 && (
                        <span className="ml-1.5 text-rose-400">
                          {t.failedCount(b.failed_files)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {b.total_tokens.toLocaleString()} {t.tokUnit} · ${b.estimated_cost.toFixed(4)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/batches/${b.id}`}
                        className="inline-flex items-center gap-1 font-medium text-indigo-400 hover:text-indigo-300"
                      >
                        {t.viewRankingBtn} <ArrowRight className="h-3.5 w-3.5" />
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
