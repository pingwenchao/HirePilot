"use client";

import { useEffect, useRef, useState } from "react";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  FileText,
  KeyRound,
  Loader2,
  SlidersHorizontal,
  UploadCloud,
  X,
} from "lucide-react";
import { useToast } from "@/components/ToastProvider";
import {
  CustomWeights,
  JobTemplateItem,
  createBatch,
  createJobTemplate,
  deleteJobTemplate,
  isQuotaExceededError,
  listJobTemplates,
  openAccountSettingsModal,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { JD_PRESETS, JdPresetKey, Locale, useI18n } from "@/lib/i18n";
import { useWorkspace } from "@/lib/workspace";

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

interface Props {
  open: boolean;
  onClose: () => void;
  onBatchCreated: (batchId: string) => void;
}

export function NewBatchDrawer({ open, onClose, onBatchCreated }: Props) {
  const { user, refreshUser } = useAuth();
  const { activeWorkspace, canWrite } = useWorkspace();
  const { locale, t, formatDimension } = useI18n();
  const { toast } = useToast();

  const [selectedPreset, setSelectedPreset] = useState<JdPresetKey>("ai_fullstack");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [jobTitle, setJobTitle] = useState<string>(JD_PRESETS.en.ai_fullstack.title);
  const [jdText, setJdText] = useState<string>(JD_PRESETS.en.ai_fullstack.jd);

  const [savedTemplates, setSavedTemplates] = useState<JobTemplateItem[]>([]);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [savingTemplate, setSavingTemplate] = useState(false);

  const [showCustomWeights, setShowCustomWeights] = useState(false);
  const [weightsModified, setWeightsModified] = useState(false);
  const [weights, setWeights] = useState<CustomWeights>(DEFAULT_WEIGHTS);

  const [inputMode, setInputMode] = useState<"files" | "paste">("files");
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
  }, [open, user?.preferences.default_weights]);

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

  const handleSaveTemplate = async () => {
    if (!templateName.trim() || !jobTitle.trim() || jdText.trim().length < 5) return;
    setSavingTemplate(true);
    try {
      const created = await createJobTemplate({
        name: templateName.trim(),
        job_title: jobTitle.trim(),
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

    // Pre-flight quota check before sending multi-MB multipart body
    const hasUnlimitedByok = Boolean(activeWorkspace?.byok_enabled) || Boolean(user?.quota?.byok_unlocked);
    const freeLimit = user?.quota?.free_resumes_limit;
    if (!hasUnlimitedByok && freeLimit !== null && freeLimit !== undefined) {
      const left = Math.max(0, freeLimit - (user?.quota?.free_resumes_used ?? 0));
      if (uploadFiles.length > left) {
        setError(t.quotaExceedsUpload(left, uploadFiles.length));
        setQuotaBlocked(true);
        return;
      }
    }

    setSubmitting(true);
    setQuotaBlocked(false);
    try {
      const normalized = weightsModified ? normalizeWeightsTo100(weights) : null;
      const res = await createBatch(jobTitle.trim(), jdText.trim(), uploadFiles, normalized);
      setFiles([]);
      setPasteContent("");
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

  return (
    <div
      onClick={() => !submitting && onClose()}
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-2xl flex-col border-l border-black/[0.08] bg-white shadow-2xl dark:border-white/[0.1] dark:bg-[#0B0B0C]"
      >
        <div className="flex items-center justify-between border-b border-black/[0.07] px-6 py-4 dark:border-white/[0.1]">
          <div>
            <h2 className="text-[17px] font-semibold leading-[1.35] text-[#1D1D1F] dark:text-[#F5F5F7]">
              {t.newBatchDrawerTitle}
            </h2>
            <p className="text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
              {t.newBatchDrawerSubtitle}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={t.closeBtn}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-black/[0.08] text-[#6E6E73] hover:bg-[#F5F5F7] hover:text-[#1D1D1F] disabled:opacity-40 dark:border-white/[0.12] dark:text-[#A1A1A6]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-6 overflow-y-auto p-6">
          {error && (
            <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[14px] leading-[1.5] text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
              <div>{error}</div>
              {quotaBlocked && (
                <button
                  type="button"
                  onClick={() => openAccountSettingsModal("byok")}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#1D1D1F] px-3.5 text-[12px] leading-[1.4] font-medium text-white hover:bg-black/85 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t.connectByokBtn}</span>
                </button>
              )}
            </div>
          )}

          {/* Role & JD */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t.sectionRoleJd}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectPreset(key)}
                    className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                      selectedPreset === key && !selectedTemplateId
                        ? "bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
                        : "bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F] dark:bg-white/[0.08] dark:text-[#A1A1A6]"
                    }`}
                  >
                    {JD_PRESETS[locale][key].label}
                  </button>
                ))}
              </div>
            </div>

            {savedTemplates.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.myTemplatesLabel}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {savedTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                        selectedTemplateId === tpl.id
                          ? "border-[#0071E3] bg-[#0071E3]/10 text-[#0071E3] dark:border-[#2997FF] dark:text-[#2997FF]"
                          : "border-black/[0.08] bg-white text-[#1D1D1F] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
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
                        className="text-[#6E6E73] hover:text-rose-600"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                {t.labelJobTitle}
              </label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder={t.placeholderJobTitle}
                maxLength={128}
                className="h-9 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/60 px-3.5 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7] dark:focus:bg-[#1C1C1E]"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[12px] leading-[1.4] font-medium text-[#6E6E73] dark:text-[#A1A1A6]">
                  {t.labelJdAndRedFlags}
                </label>
                <button
                  type="button"
                  onClick={() => setShowSaveTemplate((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[12px] leading-[1.4] font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  <span>{t.saveTemplateToggle}</span>
                </button>
              </div>
              {showSaveTemplate && (
                <div className="mb-2.5 flex gap-2">
                  <input
                    type="text"
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder={t.templateNamePlaceholder}
                    className="h-9 flex-1 rounded-xl border border-black/[0.08] bg-white px-3 text-[14px] text-[#1D1D1F] outline-none focus:border-[#0071E3] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                  />
                  <button
                    type="button"
                    disabled={savingTemplate || !templateName.trim()}
                    onClick={handleSaveTemplate}
                    className="inline-flex h-9 items-center gap-1 rounded-full bg-[#0071E3] px-3.5 text-[12px] font-medium text-white disabled:opacity-50 dark:bg-[#2997FF] dark:text-[#1D1D1F]"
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
                className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:bg-white dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
              />
            </div>

            {/* Collapsible Custom Weights */}
            <div className="rounded-xl border border-black/[0.06] bg-[#F5F5F7]/60 p-3.5 dark:border-white/[0.08] dark:bg-[#161617]">
              <button
                type="button"
                onClick={() => setShowCustomWeights((prev) => !prev)}
                className="flex w-full items-center justify-between text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]"
              >
                <span className="inline-flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-[#0071E3] dark:text-[#2997FF]" />
                  <span>{t.customWeightsToggle}</span>
                  <span className="text-[12px] text-[#6E6E73] dark:text-[#A1A1A6]">
                    ({normalizedWeights.experience}/{normalizedWeights.project_depth}/
                    {normalizedWeights.impact}/{normalizedWeights.originality})
                  </span>
                </span>
                {showCustomWeights ? (
                  <ChevronUp className="h-4 w-4 text-[#6E6E73]" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#6E6E73]" />
                )}
              </button>

              {showCustomWeights && (
                <div className="mt-3.5 space-y-3 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                  <div className="flex items-center justify-between text-[12px] leading-[1.4] text-[#6E6E73]">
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
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      ["experience", "project_depth", "impact", "originality"] as Array<
                        keyof CustomWeights
                      >
                    ).map((key) => (
                      <div key={key} className="space-y-1">
                        <div className="flex justify-between text-[12px] leading-[1.4]">
                          <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">
                            {formatDimension(key)}
                          </span>
                          <span className="tabular-nums font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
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
                          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-black/10 accent-[#0071E3] dark:bg-white/15 dark:accent-[#2997FF]"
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
            {user?.quota && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.06] bg-[#F5F5F7]/70 px-3.5 py-2 text-[12px] leading-[1.4] dark:border-white/[0.08] dark:bg-[#161617]">
                <span className="text-[#6E6E73] dark:text-[#A1A1A6]">
                  {activeWorkspace?.byok_enabled
                    ? t.drawerByokUnlimited(50)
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
                    onClick={() => openAccountSettingsModal("byok")}
                    className="inline-flex items-center gap-1 font-medium text-[#0071E3] hover:underline dark:text-[#2997FF]"
                  >
                    <KeyRound className="h-3 w-3" />
                    <span>{t.connectByokBtn}</span>
                  </button>
                )}
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] leading-[1.4] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                {t.sectionCandidateInput}
              </span>
              <div className="inline-flex rounded-full bg-[#F5F5F7] p-0.5 dark:bg-[#161617]">
                <button
                  type="button"
                  onClick={() => setInputMode("files")}
                  className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    inputMode === "files"
                      ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                      : "text-[#6E6E73] dark:text-[#A1A1A6]"
                  }`}
                >
                  {t.tabUploadFiles}
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode("paste")}
                  className={`rounded-full px-3 py-1 text-[12px] leading-[1.4] font-medium transition ${
                    inputMode === "paste"
                      ? "bg-white text-[#1D1D1F] shadow-sm dark:bg-[#2C2C2E] dark:text-white"
                      : "text-[#6E6E73] dark:text-[#A1A1A6]"
                  }`}
                >
                  {t.tabPasteText}
                </button>
              </div>
            </div>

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
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-7 text-center transition ${
                    dragOver
                      ? "border-[#0071E3] bg-[#0071E3]/[0.06] dark:border-[#2997FF] dark:bg-[#2997FF]/10"
                      : "border-black/15 bg-[#F5F5F7]/60 hover:border-[#0071E3] dark:border-white/15 dark:bg-[#161617]"
                  }`}
                >
                  <UploadCloud className="mb-2 h-7 w-7 text-[#0071E3] dark:text-[#2997FF]" />
                  <p className="text-[14px] leading-[1.4] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {t.dropzonePrimary}
                  </p>
                  <p className="mt-1 text-[12px] leading-[1.4] text-[#6E6E73] dark:text-[#A1A1A6]">
                    {t.dropzoneSecondary}
                  </p>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.docx,.txt,.md"
                    className="hidden"
                    onChange={(e) => {
                      mergeSelectedFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </div>

                {files.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[12px] leading-[1.4] text-[#6E6E73]">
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
                          className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#F5F5F7] px-3 py-1 text-[12px] leading-[1.4] text-[#1D1D1F] dark:border-white/[0.1] dark:bg-[#161617] dark:text-[#F5F5F7]"
                        >
                          <FileText className="h-3 w-3 text-[#6E6E73]" />
                          <span className="max-w-[160px] truncate">{f.name}</span>
                          <span className="rounded bg-black/[0.06] px-1 text-[12px] font-medium text-[#6E6E73] dark:bg-white/[0.1] dark:text-[#A1A1A6]">
                            {getFileBadge(f.name)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-[#6E6E73] hover:text-rose-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-[12px] leading-[1.4] font-medium text-[#6E6E73]">
                    {t.pasteNameLabel}
                  </label>
                  <input
                    type="text"
                    value={pasteFilename}
                    onChange={(e) => setPasteFilename(e.target.value)}
                    placeholder={t.pasteNamePlaceholder}
                    className="h-9 w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3 text-[14px] leading-[1.4] text-[#1D1D1F] outline-none focus:border-[#0071E3] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] leading-[1.4] font-medium text-[#6E6E73]">
                    {t.pasteTextLabel}
                  </label>
                  <textarea
                    rows={6}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    placeholder={t.pasteTextPlaceholder}
                    className="w-full rounded-xl border border-black/[0.08] bg-[#F5F5F7]/70 px-3.5 py-2.5 text-[14px] leading-[1.5] text-[#1D1D1F] outline-none focus:border-[#0071E3] dark:border-white/[0.12] dark:bg-[#161617] dark:text-[#F5F5F7]"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-black/[0.07] pt-4 dark:border-white/[0.1]">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="inline-flex h-10 items-center rounded-full border border-black/[0.08] px-4 text-[14px] leading-[1.4] font-medium text-[#1D1D1F] hover:bg-[#F5F5F7] dark:border-white/[0.12] dark:text-[#F5F5F7]"
            >
              {t.closeBtn}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-[#1D1D1F] px-5 text-[14px] leading-[1.4] font-medium text-white transition hover:bg-black/85 disabled:opacity-50 dark:bg-[#F5F5F7] dark:text-[#1D1D1F]"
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
