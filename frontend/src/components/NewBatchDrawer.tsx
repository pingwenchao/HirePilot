"use client";

import { useEffect, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  KeyRound,
  Loader2,
  Search,
  SlidersHorizontal,
  UploadCloud,
  Users,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  CustomWeights,
  DormantCandidateItem,
  IntakeCopilotResponse,
  JobFamily,
  JobTemplateItem,
  SourceChannel,
  createBatch,
  createBatchFromTalentPool,
  createJobTemplate,
  deleteJobTemplate,
  importCandidatesToBatch,
  isQuotaExceededError,
  listJobTemplates,
  openAccountSettingsModal,
  runIntakeCopilot,
  semanticSearchCandidates,
  suggestDormantCandidates,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { JD_PRESETS, JOB_FAMILIES, JdPresetKey, Locale, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md", ".zip"];
const PRESET_KEYS: JdPresetKey[] = [...JOB_FAMILIES];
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

export interface PoolCandidateOption {
  id: string;
  filename: string;
  job_title: string;
  final_score: number | null;
  match_score?: number;
}

interface Props {
  open: boolean;
  initialPreset?: JdPresetKey | null;
  initialPoolCandidates?: PoolCandidateOption[];
  onClose: () => void;
  onBatchCreated: (batchId: string) => void;
}

export function NewBatchDrawer({
  open,
  initialPreset = null,
  initialPoolCandidates,
  onClose,
  onBatchCreated,
}: Props) {
  const { user, refreshUser } = useAuth();
  const { activeWorkspace, canWrite } = useWorkspace();
  const { locale, t, formatDimensionForFamily } = useI18n();
  const { toast } = useToast();

  const [selectedPreset, setSelectedPreset] = useState<JdPresetKey>("engineering");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [jobTitle, setJobTitle] = useState<string>(JD_PRESETS.en.engineering.title);
  const [jdText, setJdText] = useState<string>(JD_PRESETS.en.engineering.jd);

  const [savedTemplates, setSavedTemplates] = useState<JobTemplateItem[]>([]);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);

  const [lintingJd, setLintingJd] = useState(false);
  const [intakeResult, setIntakeResult] = useState<IntakeCopilotResponse | null>(null);
  const [intakeTab, setIntakeTab] = useState<"diag" | "rewrite" | "checklist">("diag");
  const [jdImprovedDraft, setJdImprovedDraft] = useState("");
  const [jdLintQuotaBlocked, setJdLintQuotaBlocked] = useState(false);
  const [savingIntakeTemplate, setSavingIntakeTemplate] = useState(false);

  const [showCustomWeights, setShowCustomWeights] = useState(false);
  const [weightsModified, setWeightsModified] = useState(false);
  const [weights, setWeights] = useState<CustomWeights>(DEFAULT_WEIGHTS);
  const [blindMode, setBlindMode] = useState(false);
  const [blindFeedbackMode, setBlindFeedbackMode] = useState(false);
  const [sourceChannel, setSourceChannel] = useState<SourceChannel>("manual_upload");

  const [inputMode, setInputMode] = useState<"files" | "paste" | "pool">("files");
  const [poolQuery, setPoolQuery] = useState("");
  const [poolSearching, setPoolSearching] = useState(false);
  const [poolResults, setPoolResults] = useState<PoolCandidateOption[]>([]);
  const [selectedPoolIds, setSelectedPoolIds] = useState<string[]>([]);
  const [dormantLoading, setDormantLoading] = useState(false);
  const [dormantSuggestions, setDormantSuggestions] = useState<DormantCandidateItem[]>([]);
  const [dormantMode, setDormantMode] = useState<"hybrid" | "lexical" | null>(null);
  const [selectedDormantIds, setSelectedDormantIds] = useState<string[]>([]);
  const dormantSeqRef = useRef(0);
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [pasteFilename, setPasteFilename] = useState("candidate_resume.txt");
  const [pasteContent, setPasteContent] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quotaBlocked, setQuotaBlocked] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(submitting);
  const onCloseRef = useRef(onClose);
  submittingRef.current = submitting;
  onCloseRef.current = onClose;

  useEffect(() => {
    const other: Locale = locale === "en" ? "zh" : "en";
    const otherPreset = JD_PRESETS[other][selectedPreset];
    const nextPreset = JD_PRESETS[locale][selectedPreset];
    setJobTitle((prev) => (prev === otherPreset.title ? nextPreset.title : prev));
    setJdText((prev) => (prev === otherPreset.jd ? nextPreset.jd : prev));
  }, [locale, selectedPreset]);

  useEffect(() => {
    if (!open) return;
    if (initialPreset) {
      setSelectedPreset(initialPreset);
      setSelectedTemplateId(null);
      setJobTitle(JD_PRESETS[locale][initialPreset].title);
      setJdText(JD_PRESETS[locale][initialPreset].jd);
    }
    if (initialPoolCandidates && initialPoolCandidates.length > 0) {
      setInputMode("pool");
      setPoolResults(initialPoolCandidates);
      setSelectedPoolIds(initialPoolCandidates.map((c) => c.id));
    }
    listJobTemplates().then(setSavedTemplates).catch(() => {});
    if (user?.preferences.default_weights) {
      setWeights(user.preferences.default_weights);
      setWeightsModified(true);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submittingRef.current) onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, initialPreset, initialPoolCandidates, locale, user?.preferences.default_weights]);

  useEffect(() => {
    if (!open || inputMode === "pool") return;
    const cleanJd = jdText.trim();
    if (cleanJd.length < 25) {
      setDormantSuggestions([]);
      setDormantMode(null);
      return;
    }
    const reqId = ++dormantSeqRef.current;
    const timer = window.setTimeout(async () => {
      setDormantLoading(true);
      try {
        const res = await suggestDormantCandidates({
          job_title: jobTitle.trim(),
          jd_text: cleanJd,
          job_family: selectedPreset,
          exclude_rejected: true,
          limit: 5,
        });
        if (reqId !== dormantSeqRef.current) return;
        setDormantSuggestions(res.items);
        setDormantMode(res.mode);
      } catch {
        if (reqId === dormantSeqRef.current) {
          setDormantSuggestions([]);
          setDormantMode(null);
        }
      } finally {
        if (reqId === dormantSeqRef.current) setDormantLoading(false);
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [open, inputMode, jobTitle, jdText, selectedPreset]);

  if (!open || !canWrite) return null;

  const handleSelectPreset = (key: JdPresetKey) => {
    setSelectedPreset(key);
    setSelectedTemplateId(null);
    setJobTitle(JD_PRESETS[locale][key].title);
    setJdText(JD_PRESETS[locale][key].jd);
  };

  const handleSelectSavedTemplate = (tpl: JobTemplateItem) => {
    setSelectedTemplateId(tpl.id);
    setJobTitle(tpl.job_title);
    setJdText(tpl.jd_text);
    if (tpl.weights_json) {
      setWeights(tpl.weights_json);
      setWeightsModified(true);
    }
  };

  const toggleDormantId = (id: string) => {
    setSelectedDormantIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSaveTemplate = async () => {
    if (!templateName.trim() || !jobTitle.trim() || jdText.trim().length < 5) return;
    setSavingTemplate(true);
    try {
      const created = await createJobTemplate({
        name: templateName.trim(),
        job_title: jobTitle.trim(),
        job_family: selectedPreset as JobFamily,
        jd_text: jdText.trim(),
        weights_json: weightsModified ? normalizeWeightsTo100(weights) : null,
      });
      setSavedTemplates((prev) => [created, ...prev]);
      setSelectedTemplateId(created.id);
      setTemplateName("");
      setShowSaveTemplate(false);
      toast.success(t.templateSavedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save template.");
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    try {
      await deleteJobTemplate(templateId);
      setSavedTemplates((prev) => prev.filter((item) => item.id !== templateId));
      if (selectedTemplateId === templateId) setSelectedTemplateId(null);
      toast.success(t.templateDeletedMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete template.");
    }
  };

  const handleWeightChange = (key: keyof CustomWeights, value: number) => {
    setWeightsModified(true);
    setWeights((prev) => ({ ...prev, [key]: value }));
  };

  const mergeSelectedFiles = (incoming: FileList | null) => {
    if (!incoming || incoming.length === 0) return;
    const maxBytes = 10 * 1024 * 1024;
    const validFiles: File[] = [];
    for (const file of Array.from(incoming)) {
      const lower = file.name.toLowerCase();
      if (!ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        toast.info(t.fileUnsupportedSkipped(file.name));
        continue;
      }
      if (file.size <= 0) {
        toast.info(t.fileEmptySkipped(file.name));
        continue;
      }
      if (file.size > maxBytes) {
        toast.info(t.fileTooLargeSkipped(file.name));
        continue;
      }
      validFiles.push(file);
    }
    const maxBatchFiles = activeWorkspace?.byok_enabled
      ? 50
      : (user?.quota?.max_files_per_batch ?? 50);

    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const combined = [...prev];
      for (const f of validFiles) {
        const key = `${f.name}:${f.size}`;
        if (seen.has(key)) {
          toast.info(t.fileDuplicateSkipped(f.name));
          continue;
        }
        seen.add(key);
        combined.push(f);
      }
      if (combined.length > maxBatchFiles) {
        toast.info(t.filesTruncatedWarning(maxBatchFiles));
      }
      return combined.slice(0, maxBatchFiles);
    });
  };

  const handlePoolSearch = async (queryOverride?: string) => {
    const q = (queryOverride ?? poolQuery).trim();
    if (q.length < 2) return;
    setPoolSearching(true);
    try {
      const res = await semanticSearchCandidates({
        query: q,
        exclude_rejected: true,
        limit: queryOverride ? 5 : 15,
      });
      const mapped: PoolCandidateOption[] = res.items.map((item) => ({
        id: item.id,
        filename: item.filename,
        job_title: item.job_title,
        final_score: item.final_score,
        match_score: item.match_score,
      }));
      setPoolResults((prev) => {
        const map = new Map<string, PoolCandidateOption>();
        for (const p of prev) {
          if (selectedPoolIds.includes(p.id)) map.set(p.id, p);
        }
        for (const m of mapped) map.set(m.id, m);
        return Array.from(map.values());
      });
      if (queryOverride) {
        setSelectedPoolIds(mapped.map((m) => m.id));
      }
      if (mapped.length === 0) {
        toast.info(locale === "zh" ? "人才库中暂未匹配到相关候选人" : "No matching candidates found in Talent Pool.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Semantic recall failed.");
    } finally {
      setPoolSearching(false);
    }
  };

  const togglePoolId = (id: string) => {
    setSelectedPoolIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!jobTitle.trim() || !jdText.trim()) {
      setError(t.submitMissingFields);
      return;
    }

    if (inputMode === "pool") {
      if (selectedPoolIds.length === 0) {
        setError(
          locale === "zh"
            ? "请至少选择一位人才库候选人进行复筛。"
            : "Select at least one Talent Pool candidate to re-match."
        );
        return;
      }
      setSubmitting(true);
      setQuotaBlocked(false);
      try {
        const normalized = weightsModified ? normalizeWeightsTo100(weights) : null;
        const res = await createBatchFromTalentPool({
          job_title: jobTitle.trim(),
          jd_text: jdText.trim(),
          source_task_ids: selectedPoolIds,
          weights_json: normalized ? JSON.stringify(normalized) : undefined,
          blind_mode: blindMode,
          job_family: selectedPreset as JobFamily,
        });
        setSelectedPoolIds([]);
        refreshUser().catch(() => {});
        onBatchCreated(res.batch_id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to re-match candidates.";
        setError(msg);
        if (isQuotaExceededError(err)) setQuotaBlocked(true);
        toast.error(msg);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    let uploadFiles: File[] = files;
    const hasDormantSelected = selectedDormantIds.length > 0;
    if (inputMode === "paste") {
      const cleanText = pasteContent.trim();
      if (!cleanText && !hasDormantSelected) {
        setError(t.submitMissingPasteText);
        return;
      }
      if (cleanText) {
        const rawName = (pasteFilename || "candidate_resume.txt").trim();
        const safeName =
          rawName.endsWith(".txt") || rawName.endsWith(".md") ? rawName : `${rawName}.txt`;
        uploadFiles = [new File([cleanText], safeName, { type: "text/plain" })];
      } else {
        uploadFiles = [];
      }
    } else if (uploadFiles.length === 0 && !hasDormantSelected) {
      setError(t.submitMissingFiles);
      return;
    }

    const totalRequested = uploadFiles.length + selectedDormantIds.length;
    // Pre-flight quota check before sending multi-MB multipart body
    const hasUnlimitedByok = Boolean(activeWorkspace?.byok_enabled) || Boolean(user?.quota?.byok_unlocked);
    const freeLimit = user?.quota?.free_resumes_limit;
    if (!hasUnlimitedByok && freeLimit !== null && freeLimit !== undefined) {
      const left = Math.max(0, freeLimit - (user?.quota?.free_resumes_used ?? 0));
      if (totalRequested > left) {
        setError(t.quotaExceedsUpload(left, totalRequested));
        setQuotaBlocked(true);
        return;
      }
    }

    setSubmitting(true);
    setQuotaBlocked(false);
    try {
      const normalized = weightsModified ? normalizeWeightsTo100(weights) : null;
      if (uploadFiles.length === 0 && hasDormantSelected) {
        const res = await createBatchFromTalentPool({
          job_title: jobTitle.trim(),
          jd_text: jdText.trim(),
          source_task_ids: selectedDormantIds,
          weights_json: normalized ? JSON.stringify(normalized) : undefined,
          blind_mode: blindMode,
          job_family: selectedPreset as JobFamily,
        });
        setSelectedDormantIds([]);
        refreshUser().catch(() => {});
        onBatchCreated(res.batch_id);
        return;
      }
      const res = await createBatch(
        jobTitle.trim(),
        jdText.trim(),
        uploadFiles,
        normalized,
        blindMode,
        selectedPreset as JobFamily,
        sourceChannel,
        blindFeedbackMode
      );
      if (hasDormantSelected) {
        try {
          await importCandidatesToBatch(res.batch_id, selectedDormantIds);
        } catch (impErr) {
          toast.error(
            impErr instanceof Error
              ? impErr.message
              : locale === "zh"
                ? "部分历史候选人导入失败"
                : "Some dormant candidates failed to import."
          );
        }
      }
      setFiles([]);
      setPasteContent("");
      setSelectedDormantIds([]);
      refreshUser().catch(() => {});
      onBatchCreated(res.batch_id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create batch.";
      setError(msg);
      if (isQuotaExceededError(err)) {
        setQuotaBlocked(true);
      }
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const normalizedWeights = normalizeWeightsTo100(weights);
  const quotaTabTarget = user?.role === "guest" ? "profile" : "byok";
  const quotaActionLabel = user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn;

  return (
    <div
      onClick={() => !submitting && onClose()}
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-2xl flex-col border-l border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#09090B]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-black/[0.07] px-5 py-4 sm:px-6 dark:border-white/[0.1]">
          <div className="min-w-0">
            <h2 className="text-[18px] font-semibold leading-[1.35] text-[var(--hp-text-primary)]">
              {t.newBatchDrawerTitle}
            </h2>
            <p className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
              {t.newBatchDrawerSubtitle}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={t.closeBtn}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/[0.08] text-[#71717A] hover:bg-[#F4F4F5] hover:text-[#09090B] disabled:opacity-40 dark:border-white/[0.12] dark:text-[#A1A1AA] dark:hover:bg-white/[0.06]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-6 overflow-y-auto p-5 sm:p-6">
          {error && (
            <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] leading-[1.5] text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
              <div>{error}</div>
              {quotaBlocked && (
                <button
                  type="button"
                  onClick={() => openAccountSettingsModal(quotaTabTarget)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#09090B] px-3.5 text-[13px] leading-[1.4] font-medium text-white hover:bg-[#18181B] dark:bg-[#FAFAFA] dark:text-[#09090B]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{quotaActionLabel}</span>
                </button>
              )}
            </div>
          )}

          {/* Role & JD */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                {t.sectionRoleJd}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectPreset(key)}
                    className={`rounded-lg px-2.5 py-1 text-[13px] leading-[1.4] font-medium transition ${
                      selectedPreset === key && !selectedTemplateId
                        ? "bg-[#09090B] text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        : "bg-[#F4F4F5] text-[#52525B] hover:text-[#09090B] dark:bg-white/[0.08] dark:text-[#A1A1AA] dark:hover:text-[#FAFAFA]"
                    }`}
                  >
                    {JD_PRESETS[locale][key].label}
                  </button>
                ))}
              </div>
            </div>

            {savedTemplates.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                  {t.myTemplatesLabel}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {savedTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[13px] leading-[1.4] font-medium transition ${
                        selectedTemplateId === tpl.id
                          ? "border-[#09090B] bg-[#09090B]/[0.06] text-[#09090B] dark:border-[#FAFAFA] dark:bg-white/[0.1] dark:text-[#FAFAFA]"
                          : "border-black/[0.08] bg-white text-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectSavedTemplate(tpl)}
                        className="hover:underline"
                      >
                        {tpl.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTemplate(tpl.id)}
                        aria-label={t.deleteBtn}
                        className="text-[#71717A] hover:text-rose-600 dark:text-[#A1A1AA]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                {t.labelJobTitle}
              </label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder={t.placeholderJobTitle}
                maxLength={128}
                className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label className="text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                  {t.labelJdAndRedFlags}
                </label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={!canWrite || lintingJd || jdText.trim().length < 15}
                    onClick={async () => {
                      setLintingJd(true);
                      setJdLintQuotaBlocked(false);
                      try {
                        const res = await runIntakeCopilot({
                          job_title: jobTitle.trim() || "Role",
                          jd_text: jdText.trim(),
                          locale,
                          job_family: selectedPreset as JobFamily,
                        });
                        setIntakeResult(res);
                        setIntakeTab("diag");
                        setJdImprovedDraft(res.rewritten_jd);
                        refreshUser().catch(() => {});
                      } catch (err) {
                        toast.error(
                          err instanceof Error ? err.message : "JD intake analysis failed."
                        );
                        if (isQuotaExceededError(err)) {
                          setJdLintQuotaBlocked(true);
                        }
                      } finally {
                        setLintingJd(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[13px] leading-[1.4] font-medium text-[var(--hp-accent)] hover:underline disabled:opacity-45"
                  >
                    {lintingJd ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {locale === "zh" ? "JD 体检与需求对齐" : "JD Intake Copilot"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSaveTemplate((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[13px] leading-[1.4] font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    <span>{t.saveTemplateToggle}</span>
                  </button>
                </div>
              </div>
              {showSaveTemplate && (
                <div className="mb-2.5 flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder={t.templateNamePlaceholder}
                    className="h-9 min-w-0 flex-1 rounded-lg border border-black/[0.1] bg-white px-3 text-[14px] text-[#09090B] outline-none focus:border-[#09090B] dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                  />
                  <button
                    type="button"
                    disabled={savingTemplate || !templateName.trim()}
                    onClick={handleSaveTemplate}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-[#09090B] px-3.5 text-[13px] font-medium text-white disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  >
                    {savingTemplate && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{t.templateSaveBtn}</span>
                  </button>
                </div>
              )}
              <textarea
                rows={5}
                value={jdText}
                onChange={(e) => setJdText(e.target.value)}
                className="w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA] dark:focus:border-[#FAFAFA]"
              />

              {jdLintQuotaBlocked && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <span>{t.quotaUnlockCtaDesc}</span>
                  <button
                    type="button"
                    onClick={() =>
                      openAccountSettingsModal(user?.role === "guest" ? "profile" : "byok")
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#09090B] px-2.5 text-[13px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{user?.role === "guest" ? t.guestUpgradeBtn : t.connectByokBtn}</span>
                  </button>
                </div>
              )}

              {intakeResult && (
                <div className="mt-3 space-y-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-subtle)]/55 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                        {locale === "zh" ? "JD 体检与需求对齐" : "Hiring Intake Copilot"}
                      </span>
                      <span
                        className={`tabular-nums rounded-full px-2 py-0.5 text-[13px] font-semibold ${
                          intakeResult.lint_summary.score >= 75
                            ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                            : intakeResult.lint_summary.score >= 45
                              ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                              : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                        }`}
                      >
                        {intakeResult.lint_summary.score}/100
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIntakeResult(null)}
                      className="text-[13px] text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                    >
                      {locale === "zh" ? "收起" : "Dismiss"}
                    </button>
                  </div>

                  {/* 3-tab Switcher */}
                  <div className="inline-flex flex-wrap rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-0.5">
                    {(
                      [
                        { id: "diag", zh: "诊断", en: "Diagnostics" },
                        { id: "rewrite", zh: "润色重写", en: "Rewritten JD" },
                        { id: "checklist", zh: "对齐清单 5 问", en: "5 Alignment Qs" },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setIntakeTab(tab.id)}
                        className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition ${
                          intakeTab === tab.id
                            ? "bg-[var(--hp-action-bg)] text-[var(--hp-action-fg)]"
                            : "text-[var(--hp-text-secondary)] hover:text-[var(--hp-text-primary)]"
                        }`}
                      >
                        {locale === "zh" ? tab.zh : tab.en}
                      </button>
                    ))}
                  </div>

                  {/* Recommended Weights Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 py-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className="font-semibold text-[var(--hp-text-primary)]">
                          {locale === "zh" ? "推荐 4 维权重" : "Recommended Weights"}
                        </span>
                        <span className="tabular-nums text-[var(--hp-text-secondary)]">
                          {intakeResult.recommended_weights.experience}/
                          {intakeResult.recommended_weights.project_depth}/
                          {intakeResult.recommended_weights.impact}/
                          {intakeResult.recommended_weights.originality}
                        </span>
                      </div>
                      <p className="text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                        {intakeResult.weight_rationale}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setWeights(intakeResult.recommended_weights);
                        setWeightsModified(true);
                        setShowCustomWeights(true);
                        toast.success(
                          locale === "zh"
                            ? "已将推荐权重同步至滑块"
                            : "Applied recommended weights"
                        );
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--hp-accent)] px-3 text-[13px] font-medium text-white hover:opacity-95"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>
                        {locale === "zh" ? "一键应用推荐权重" : "Apply Weights"}
                      </span>
                    </button>
                  </div>

                  {intakeTab === "diag" && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {intakeResult.lint_summary.dimensions.map((dim) => (
                        <div
                          key={dim.key}
                          className="rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[13px]">
                            <span className="font-medium text-[var(--hp-text-primary)]">
                              {dim.label}
                            </span>
                            <span
                              className={`tabular-nums rounded px-1.5 py-0.5 text-[13px] font-semibold ${
                                dim.status === "strong"
                                  ? "bg-[var(--hp-success-bg)] text-[var(--hp-success-fg)]"
                                  : dim.status === "partial"
                                    ? "bg-[var(--hp-warn-bg)] text-[var(--hp-warn-fg)]"
                                    : "bg-[var(--hp-danger-bg)] text-[var(--hp-danger-fg)]"
                              }`}
                            >
                              {dim.score}/{dim.max_score}
                            </span>
                          </div>
                          <p className="mt-1 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                            {dim.suggestion}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {intakeTab === "rewrite" && (
                    <div className="space-y-2">
                      <div className="text-[13px] font-medium text-[var(--hp-text-secondary)]">
                        {locale === "zh"
                          ? "结构化重写 JD（可直接微调后替换）"
                          : "Structured Rewritten JD (editable before applying)"}
                      </div>
                      <textarea
                        rows={7}
                        value={jdImprovedDraft}
                        onChange={(e) => setJdImprovedDraft(e.target.value)}
                        className="w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-2.5 text-[13px] leading-[1.55] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                      />
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setJdText(jdImprovedDraft);
                            toast.success(
                              locale === "zh" ? "已替换当前 JD" : "Replaced JD text"
                            );
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)] hover:opacity-90"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>{locale === "zh" ? "一键替换 JD" : "Replace JD"}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {intakeTab === "checklist" && (
                    <div className="space-y-2.5">
                      <div className="space-y-2">
                        {intakeResult.intake_questions.map((q, idx) => (
                          <div
                            key={idx}
                            className="space-y-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] p-3"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <span className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                                {idx + 1}. {q.question}
                              </span>
                              <span className="shrink-0 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] text-[var(--hp-text-secondary)]">
                                {formatDimensionForFamily(q.dimension, intakeResult.job_family)}
                              </span>
                            </div>
                            <p className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                              {q.why_it_matters}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const lines = intakeResult.intake_questions.map(
                              (q, idx) =>
                                `${idx + 1}. ${q.question}\n   - ${
                                  locale === "zh" ? "关联维度" : "Dimension"
                                }: ${formatDimensionForFamily(q.dimension, intakeResult.job_family)}\n   - ${
                                  locale === "zh" ? "为什么重要" : "Why it matters"
                                }: ${q.why_it_matters}`
                            );
                            try {
                              await navigator.clipboard.writeText(lines.join("\n"));
                              toast.success(
                                locale === "zh"
                                  ? "已复制 5 问对齐清单"
                                  : "Checklist copied"
                              );
                            } catch {
                              toast.error(
                                locale === "zh"
                                  ? "无法访问剪贴板"
                                  : "Clipboard access denied."
                              );
                            }
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>
                            {locale === "zh" ? "一键复制清单" : "Copy Checklist"}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={savingIntakeTemplate}
                          onClick={async () => {
                            setSavingIntakeTemplate(true);
                            try {
                              const tpl = await createJobTemplate({
                                name: `${jobTitle.trim() || "Role"}`.slice(0, 64),
                                job_title: jobTitle.trim() || "Role",
                                job_family: intakeResult.job_family as JobFamily,
                                jd_text: jdImprovedDraft.trim() || jdText.trim(),
                                weights_json: intakeResult.recommended_weights,
                              });
                              setSavedTemplates((prev) => [tpl, ...prev]);
                              setSelectedTemplateId(tpl.id);
                              toast.success(
                                locale === "zh"
                                  ? "已保存为岗位模板"
                                  : "Saved as job template"
                              );
                            } catch (err) {
                              toast.error(
                                err instanceof Error
                                  ? err.message
                                  : locale === "zh"
                                    ? "保存模板失败"
                                    : "Failed to save template"
                              );
                            } finally {
                              setSavingIntakeTemplate(false);
                            }
                          }}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--hp-action-bg)] px-3 text-[13px] font-medium text-[var(--hp-action-fg)] hover:opacity-90 disabled:opacity-50"
                        >
                          {savingIntakeTemplate ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <BookmarkPlus className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {locale === "zh" ? "保存为岗位模板" : "Save as Template"}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Collapsible Custom Weights */}
            <div className="rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-3.5 dark:border-white/[0.08] dark:bg-[#111113]">
              <button
                type="button"
                onClick={() => setShowCustomWeights((prev) => !prev)}
                className="flex w-full items-center justify-between gap-2 text-[14px] leading-[1.4] font-medium text-[var(--hp-text-primary)]"
              >
                <span className="flex min-w-0 flex-wrap items-center gap-2 text-left">
                  <SlidersHorizontal className="h-4 w-4 shrink-0 text-[var(--hp-text-primary)]" />
                  <span>{t.customWeightsToggle}</span>
                  <span className="tabular-nums text-[13px] text-[var(--hp-text-secondary)]">
                    ({normalizedWeights.experience}/{normalizedWeights.project_depth}/
                    {normalizedWeights.impact}/{normalizedWeights.originality})
                  </span>
                </span>
                {showCustomWeights ? (
                  <ChevronUp className="h-4 w-4 shrink-0 text-[#71717A]" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-[#71717A]" />
                )}
              </button>

              {showCustomWeights && (
                <div className="mt-3.5 space-y-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                    <span>{t.customWeightsHint}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setWeights(DEFAULT_WEIGHTS);
                        setWeightsModified(false);
                      }}
                      className="font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                    >
                      {t.customWeightsReset}
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      ["experience", "project_depth", "impact", "originality"] as Array<
                        keyof CustomWeights
                      >
                    ).map((key) => (
                      <div key={key} className="space-y-1">
                        <div className="flex justify-between text-[13px] leading-[1.4]">
                          <span className="text-[var(--hp-text-primary)]">
                            {formatDimensionForFamily(key, selectedPreset)}
                          </span>
                          <span className="tabular-nums font-semibold text-[var(--hp-text-primary)]">
                            {normalizedWeights[key]}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={60}
                          step={5}
                          value={weights[key]}
                          onChange={(e) => handleWeightChange(key, Number(e.target.value))}
                          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-black/10 accent-[#09090B] dark:bg-white/15 dark:accent-[#FAFAFA]"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Candidate Input */}
          <div className="space-y-4 border-t border-black/[0.07] pt-5 dark:border-white/[0.1]">
            <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 py-2.5 transition hover:border-[var(--hp-accent)]/40">
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                  {locale === "zh" ? "匿名盲审模式（Blind Mode）" : "Anonymous Blind Screening"}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  {locale === "zh"
                    ? "评估前自动脱敏姓名、邮箱、电话、院校、性别与年龄；榜单展示 Candidate #01，决策后可由 Owner 一键揭盲。"
                    : "Redacts name, email, phone, school, gender & age before scoring; shows Candidate #01 until Owner reveals."}
                </div>
              </div>
              <input
                type="checkbox"
                checked={blindMode}
                onChange={(e) => setBlindMode(e.target.checked)}
                className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-3.5 py-2.5 transition hover:border-[var(--hp-accent)]/40">
              <div className="space-y-0.5">
                <div className="text-[13px] font-semibold text-[var(--hp-text-primary)]">
                  {locale === "zh"
                    ? "盲态面评（提交前隐藏他人打分）"
                    : "Anti-Anchoring Blind Feedback"}
                </div>
                <div className="text-[13px] leading-[1.45] text-[var(--hp-text-secondary)]">
                  {locale === "zh"
                    ? "面试官提交本人评分卡前，系统自动屏蔽同候选人其他轮次的分数与评语，避免锚定偏见。"
                    : "Hides peer interview scores and notes until an interviewer submits their own scorecard."}
                </div>
              </div>
              <input
                type="checkbox"
                checked={blindFeedbackMode}
                onChange={(e) => setBlindFeedbackMode(e.target.checked)}
                className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
              />
            </label>
            {user?.quota && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.07] bg-[#FAFAFA] px-3.5 py-2 text-[13px] leading-[1.4] dark:border-white/[0.08] dark:bg-[#111113]">
                <span className="text-[var(--hp-text-secondary)]">
                  {activeWorkspace?.byok_enabled
                    ? `${t.wsHeaderTeamByok} · ${t.drawerByokUnlimited(50)}`
                    : user.quota.byok_unlocked
                      ? t.drawerByokUnlimited(user.quota.max_files_per_batch)
                      : t.drawerFreeRemaining(
                          Math.max(
                            0,
                            (user.quota.free_resumes_limit ?? 20) -
                              (user.quota.free_resumes_used ?? 0)
                          ),
                          user.quota.free_resumes_limit ?? 20,
                          user.quota.max_files_per_batch
                        )}
                </span>
                {!activeWorkspace?.byok_enabled && !user.quota.byok_unlocked && (
                  <button
                    type="button"
                    onClick={() => openAccountSettingsModal(quotaTabTarget)}
                    className="inline-flex items-center gap-1 font-medium text-[#09090B] hover:underline dark:text-[#FAFAFA]"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{quotaActionLabel}</span>
                  </button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] leading-[1.4] font-semibold text-[var(--hp-text-primary)]">
                {t.sectionCandidateInput}
              </span>
              <select
                aria-label={locale === "zh" ? "来源渠道" : "Source Channel"}
                value={sourceChannel}
                onChange={(e) => setSourceChannel(e.target.value as SourceChannel)}
                className="h-8 rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] px-2.5 text-[13px] font-medium text-[var(--hp-text-primary)] outline-none"
              >
                <option value="manual_upload">{locale === "zh" ? "手动上传" : "Manual Upload"}</option>
                <option value="boss">{locale === "zh" ? "BOSS 直聘" : "BOSS"}</option>
                <option value="liepin">{locale === "zh" ? "猎聘" : "Liepin"}</option>
                <option value="referral">{locale === "zh" ? "内部推荐" : "Referral"}</option>
                <option value="direct_apply">{locale === "zh" ? "官网直投" : "Direct Apply"}</option>
                <option value="agency">{locale === "zh" ? "猎头推荐" : "Agency"}</option>
                <option value="linkedin">LinkedIn</option>
              </select>
              <div className="inline-flex rounded-lg bg-[#F4F4F5] p-0.5 dark:bg-[#111113]">
                <button
                  type="button"
                  onClick={() => setInputMode("files")}
                  className={`rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                    inputMode === "files"
                      ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                      : "text-[var(--hp-text-secondary)]"
                  }`}
                >
                  {t.tabUploadFiles}
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode("paste")}
                  className={`rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                    inputMode === "paste"
                      ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                      : "text-[var(--hp-text-secondary)]"
                  }`}
                >
                  {t.tabPasteText}
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode("pool")}
                  className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-[13px] leading-[1.4] font-medium transition ${
                    inputMode === "pool"
                      ? "bg-white text-[#09090B] shadow-sm dark:bg-[#27272A] dark:text-[#FAFAFA]"
                      : "text-[var(--hp-text-secondary)]"
                  }`}
                >
                  <Users className="h-3 w-3" />
                  <span>{locale === "zh" ? "人才库复筛" : "Talent Pool"}</span>
                </button>
              </div>
            </div>

            {inputMode !== "pool" && (dormantLoading || dormantSuggestions.length > 0) && (
              <div className="space-y-2.5 rounded-xl border border-[var(--hp-accent)]/25 bg-[var(--hp-accent-soft)]/50 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--hp-text-primary)]">
                    <Users className="h-4 w-4 text-[var(--hp-accent)]" />
                    <span>
                      {locale === "zh"
                        ? `历史人才库智能召回（${dormantSuggestions.length} 位高匹配）`
                        : `Dormant Talent Recall (${dormantSuggestions.length} matched)`}
                    </span>
                    {dormantMode && (
                      <span className="rounded-full bg-[var(--hp-bg-surface)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                        {dormantMode === "hybrid"
                          ? locale === "zh"
                            ? "语义+词法"
                            : "Hybrid"
                          : locale === "zh"
                            ? "词法"
                            : "Lexical"}
                      </span>
                    )}
                  </div>
                  {dormantLoading && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--hp-accent)]" />
                  )}
                </div>

                {dormantSuggestions.length > 0 && (
                  <div className="space-y-1.5">
                    {dormantSuggestions.map((cand) => {
                      const checked = selectedDormantIds.includes(cand.task_id);
                      return (
                        <label
                          key={cand.task_id}
                          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition ${
                            checked
                              ? "border-[var(--hp-accent)] bg-[var(--hp-bg-surface)]"
                              : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-surface)]/80 hover:border-[var(--hp-accent)]/40"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDormantId(cand.task_id)}
                            className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--hp-border-strong)] accent-[var(--hp-accent)]"
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-[13px] font-semibold text-[var(--hp-text-primary)]">
                                  {cand.filename}
                                </span>
                                {cand.blind_masked && (
                                  <span className="shrink-0 rounded-full bg-[var(--hp-bg-subtle)] px-2 py-0.5 text-[13px] font-medium text-[var(--hp-text-secondary)]">
                                    {locale === "zh" ? "盲评脱敏" : "Blind"}
                                  </span>
                                )}
                              </div>
                              <span className="shrink-0 rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[13px] font-semibold tabular-nums text-[var(--hp-accent)]">
                                {cand.match_score.toFixed(0)}%
                              </span>
                            </div>
                            <div className="truncate text-[13px] text-[var(--hp-text-tertiary)]">
                              {cand.source_job_title}
                              {cand.final_score !== null ? ` · ${cand.final_score.toFixed(1)}` : ""}
                            </div>
                            {cand.matched_snippet && (
                              <div className="line-clamp-1 text-[13px] text-[var(--hp-text-secondary)]">
                                {cand.matched_snippet}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {inputMode === "files" ? (
              <div className="space-y-3">
                <div
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    mergeSelectedFiles(e.dataTransfer.files);
                  }}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-7 text-center transition ${
                    dragOver
                      ? "border-[#09090B] bg-black/[0.04] dark:border-[#FAFAFA] dark:bg-white/[0.06]"
                      : "border-black/15 bg-[#FAFAFA] hover:border-[#09090B] dark:border-white/15 dark:bg-[#111113] dark:hover:border-[#FAFAFA]"
                  }`}
                >
                  <UploadCloud className="mb-2 h-7 w-7 text-[var(--hp-text-primary)]" />
                  <p className="text-[14px] leading-[1.4] font-medium text-[var(--hp-text-primary)]">
                    {t.dropzonePrimary}
                  </p>
                  <p className="mt-1 text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                    {locale === "zh"
                      ? "支持 PDF / DOCX / TXT / MD 或包含多份简历的 .ZIP 压缩包（安全解压上限 50 份）"
                      : "Supports PDF, DOCX, TXT, MD or batch .ZIP archives (safe limit: 50 files)"}
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.docx,.txt,.md,.zip"
                    className="hidden"
                    onChange={(e) => {
                      mergeSelectedFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </div>

                {files.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[13px] leading-[1.4] text-[var(--hp-text-secondary)]">
                      <span>{t.filesStaged(files.length)}</span>
                      <button
                        type="button"
                        onClick={() => setFiles([])}
                        className="font-medium text-rose-600 hover:underline dark:text-rose-400"
                      >
                        {t.clearBtn}
                      </button>
                    </div>
                    <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto">
                      {files.map((f, idx) => (
                        <div
                          key={`${f.name}-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.08] bg-[#FAFAFA] px-2.5 py-1 text-[13px] leading-[1.4] text-[#09090B] dark:border-white/[0.1] dark:bg-[#111113] dark:text-[#FAFAFA]"
                        >
                          <FileText className="h-3 w-3 shrink-0 text-[var(--hp-text-secondary)]" />
                          <span className="max-w-[160px] truncate">{f.name}</span>
                          <span className="rounded bg-black/[0.06] px-1 text-[13px] font-medium text-[#71717A] dark:bg-white/[0.1] dark:text-[#A1A1AA]">
                            {getFileBadge(f.name)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={t.deleteBtn}
                            className="text-[#71717A] hover:text-rose-600 dark:text-[#A1A1AA]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : inputMode === "paste" ? (
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                    {t.pasteNameLabel}
                  </label>
                  <input
                    type="text"
                    value={pasteFilename}
                    onChange={(e) => setPasteFilename(e.target.value)}
                    placeholder={t.pasteNamePlaceholder}
                    className="h-9 w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3 text-[14px] leading-[1.4] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[13px] leading-[1.4] font-medium text-[var(--hp-text-secondary)]">
                    {t.pasteTextLabel}
                  </label>
                  <textarea
                    rows={6}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    placeholder={t.pasteTextPlaceholder}
                    className="w-full rounded-lg border border-black/[0.1] bg-[#FAFAFA] px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#09090B] outline-none focus:border-[#09090B] focus:bg-white dark:border-white/[0.12] dark:bg-[#111113] dark:text-[#FAFAFA]"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--hp-text-tertiary)]" />
                    <input
                      type="text"
                      value={poolQuery}
                      onChange={(e) => setPoolQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handlePoolSearch();
                        }
                      }}
                      placeholder={
                        locale === "zh"
                          ? "语义搜索历史简历，如：做过 LangGraph、有压测指标"
                          : "Semantic search past resumes (e.g. LangGraph, pgvector)"
                      }
                      className="h-9 w-full rounded-lg border border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] pl-9 pr-3 text-[13px] text-[var(--hp-text-primary)] outline-none focus:border-[var(--hp-accent)]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={poolSearching || poolQuery.trim().length < 2}
                    onClick={() => handlePoolSearch()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)] px-3 text-[13px] font-medium text-[var(--hp-text-primary)] hover:bg-[var(--hp-bg-subtle)] disabled:opacity-50"
                  >
                    {poolSearching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                    <span>{locale === "zh" ? "检索" : "Search"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={poolSearching || !jobTitle.trim()}
                    onClick={() => handlePoolSearch(`${jobTitle} ${jdText.slice(0, 260)}`)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[var(--hp-accent-soft)] px-3 text-[13px] font-medium text-[var(--hp-accent)] hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{locale === "zh" ? "自动召回 Top 5" : "Auto-Recall Top 5"}</span>
                  </button>
                </div>

                <div className="flex items-center justify-between text-[13px] text-[var(--hp-text-secondary)]">
                  <span>
                    {locale === "zh"
                      ? `已选 ${selectedPoolIds.length} 人（跳过重复 PDF 解析，直接按新 JD 复筛）`
                      : `${selectedPoolIds.length} selected (skips PDF re-parsing)`}
                  </span>
                  {selectedPoolIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedPoolIds([])}
                      className="font-medium text-[var(--hp-danger-fg)] hover:underline"
                    >
                      {t.clearBtn}
                    </button>
                  )}
                </div>

                {poolResults.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--hp-border-strong)] bg-[var(--hp-bg-canvas)] px-4 py-8 text-center text-[13px] text-[var(--hp-text-secondary)]">
                    {locale === "zh"
                      ? "点击「自动召回 Top 5」或输入自然语言描述，从历史人才库筛选老简历复筛。"
                      : "Click Auto-Recall Top 5 or run a semantic query to pick past candidates."}
                  </div>
                ) : (
                  <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                    {poolResults.map((cand) => {
                      const active = selectedPoolIds.includes(cand.id);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => togglePoolId(cand.id)}
                          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                            active
                              ? "border-[var(--hp-accent)] bg-[var(--hp-accent-soft)]/70"
                              : "border-[var(--hp-border-subtle)] bg-[var(--hp-bg-canvas)] hover:bg-[var(--hp-bg-subtle)]"
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                active
                                  ? "border-[var(--hp-accent)] bg-[var(--hp-accent)] text-white"
                                  : "border-[var(--hp-border-strong)] bg-[var(--hp-bg-surface)]"
                              }`}
                            >
                              {active && <Check className="h-3 w-3" />}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-[var(--hp-text-primary)]">
                                {cand.filename}
                              </div>
                              <div className="truncate text-[13px] text-[var(--hp-text-tertiary)]">
                                {cand.job_title}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5 text-[13px]">
                            {cand.match_score !== undefined && (
                              <span className="rounded-full bg-[var(--hp-accent-soft)] px-2 py-0.5 text-[var(--hp-accent)]">
                                {cand.match_score.toFixed(0)}% match
                              </span>
                            )}
                            <span className="rounded-md bg-[var(--hp-bg-subtle)] px-2 py-0.5 font-semibold text-[var(--hp-text-primary)]">
                              {cand.final_score !== null ? cand.final_score.toFixed(1) : "-"}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-black/[0.07] bg-white/95 px-5 py-3.5 backdrop-blur-md sm:px-6 dark:border-white/[0.1] dark:bg-[#09090B]/95">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="inline-flex h-9 items-center rounded-lg border border-black/[0.08] px-4 text-[14px] leading-[1.4] font-medium text-[#09090B] hover:bg-[#F4F4F5] dark:border-white/[0.12] dark:text-[#FAFAFA] dark:hover:bg-white/[0.06]"
            >
              {t.closeBtn}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#09090B] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-[#18181B] disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-[#E4E4E7]"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{submitting ? t.submittingBtn : t.startBatchBtn}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
