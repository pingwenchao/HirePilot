const RAW_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "";
const IS_DYNAMIC_DNS_UPSTREAM = /\.(sslip\.io|nip\.io|trycloudflare\.com)(:\d+)?$/i.test(
  RAW_PUBLIC_API_URL
);
const USE_SAME_ORIGIN_PROXY =
  process.env.NEXT_PUBLIC_API_PROXY === "true" ||
  (process.env.NEXT_PUBLIC_API_PROXY !== "false" && IS_DYNAMIC_DNS_UPSTREAM);

export const API_BASE = USE_SAME_ORIGIN_PROXY
  ? "/api/backend"
  : RAW_PUBLIC_API_URL || "http://localhost:8000";

export type PipelineStage = "NEW" | "SHORTLISTED" | "INTERVIEWING" | "OFFER" | "REJECTED";

export type JobFamily =
  | "engineering"
  | "product"
  | "design"
  | "sales_bd"
  | "marketing_ops"
  | "general";

export interface BatchListItem {
  id: string;
  job_title: string;
  job_family?: JobFamily | string;
  billing_mode?: string;
  apply_slug?: string | null;
  apply_enabled?: boolean;
  apply_expires_at?: string | null;
  apply_max_submissions?: number;
  blind_mode?: boolean;
  blind_feedback_mode?: boolean;
  blind_revealed?: boolean;
  status: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  total_tokens: number;
  estimated_cost: number;
  created_at: string;
}

export interface BatchCreateResponse {
  batch_id: string;
  job_title: string;
  job_family?: JobFamily | string;
  status: string;
  total_files: number;
  cached_files: number;
  task_ids: string[];
}

export interface InflationFlag {
  type?: string;
  matched?: string;
  severity?: string;
  reason?: string;
}

export interface TaskFeedbackItem {
  id: string;
  role_category: string;
  original_score: number;
  adjusted_score: number;
  reason: string;
  created_at: string;
}

export interface EvidenceQuote {
  dimension?: string;
  quote: string;
  note?: string;
  verified_in_resume?: boolean;
}

export interface TaskSummary {
  id: string;
  batch_id: string;
  filename: string;
  file_sha256: string;
  status: string;
  retry_count: number;
  final_score: number | null;
  sub_scores: Record<string, number> | null;
  inflation_flags: InflationFlag[] | null;
  model_tier_used: string | null;
  pipeline_stage: PipelineStage | string;
  source_channel?: string;
  reviewer_notes: string | null;
  candidate_profile_id?: string | null;
  profile_flag?: ProfileStatusFlag | string | null;
  cooldown_until?: string | null;
  cooldown_active?: boolean;
  prior_applications_count?: number;
  cooldown_alert?: string | null;
  token_usage: number;
  latency_ms: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface TalentPoolItem {
  id: string;
  batch_id: string;
  job_title: string;
  filename: string;
  status: string;
  final_score: number | null;
  sub_scores: Record<string, number> | null;
  inflation_flags: InflationFlag[] | null;
  model_tier_used: string | null;
  pipeline_stage: PipelineStage | string;
  source_channel?: string;
  reviewer_notes: string | null;
  candidate_profile_id?: string | null;
  profile_flag?: ProfileStatusFlag | string | null;
  cooldown_until?: string | null;
  cooldown_active?: boolean;
  prior_applications_count?: number;
  cooldown_alert?: string | null;
  skills: string[];
  token_usage: number;
  latency_ms: number;
  created_at: string;
}

export interface BatchDetail {
  id: string;
  workspace_id?: string | null;
  effective_role?: string;
  job_title: string;
  job_family?: JobFamily | string;
  jd_text: string;
  rubric_json: Record<string, unknown> | null;
  billing_mode?: string;
  apply_slug?: string | null;
  apply_enabled?: boolean;
  apply_expires_at?: string | null;
  apply_max_submissions?: number;
  blind_mode?: boolean;
  blind_feedback_mode?: boolean;
  blind_revealed?: boolean;
  allow_csv_export?: boolean;
  dlp_pii_masked?: boolean;
  status: string;
  total_files: number;
  completed_files: number;
  failed_files: number;
  total_tokens: number;
  estimated_cost: number;
  cache_hit_count: number;
  cache_hit_rate: number;
  created_at: string;
  updated_at: string;
  tasks: TaskSummary[];
}

export interface TaskDetail extends TaskSummary {
  workspace_id?: string | null;
  effective_role?: string;
  job_family?: JobFamily | string;
  blind_masked?: boolean;
  raw_text: string | null;
  parsed_sections: Record<string, unknown> | null;
  checkpoint_state: Record<string, unknown> | null;
  github_verification: Record<string, unknown> | null;
  evidence_quotes: EvidenceQuote[] | null;
  interview_questions: string[] | null;
}

export interface SSEProgressEvent {
  task_id?: string;
  batch_id: string;
  filename?: string;
  stage?: string;
  status: string;
  score?: number | null;
  completed: number;
  failed: number;
  total: number;
  batch_status?: string;
  cached?: boolean;
  error?: string;
}

export interface BenchmarkItem {
  id: string;
  role_category: string;
  section_type: string;
  tier_label: "S" | "A" | "B" | "C" | string;
  content: string;
  is_system?: boolean;
  is_workspace?: boolean;
  metadata?: Record<string, unknown> | null;
}

export interface BenchmarkCreateItem {
  role_category: string;
  section_type: string;
  tier_label: "S" | "A" | "B" | "C";
  content: string;
}

export interface MemoryRuleItem {
  id: string;
  resume_task_id: string | null;
  role_category: string;
  original_score: number;
  adjusted_score: number;
  reason: string;
  created_at: string;
}

export interface CopilotQuestion {
  question: string;
  rationale: string;
  strong_signal: string;
  red_flag: string;
}

export interface CopilotResponse {
  task_id: string;
  focus: string;
  questions: CopilotQuestion[];
  model_used: string;
  degraded: boolean;
}

export interface SystemHealthResponse {
  status: "ok" | "degraded" | string;
  llm_mock_mode?: boolean;
  services: {
    postgres: { status: string; extensions?: string[] };
    redis: { status: string };
  };
}

export interface UserQuota {
  role: string;
  plan?: string;
  byok_unlocked?: boolean;
  byok_source?: string;
  batches_used: number;
  max_batches: number;
  max_files_per_batch: number;
  max_workspaces?: number;
  free_resumes_used?: number;
  free_resumes_limit?: number | null;
  free_ai_calls_used?: number;
  free_ai_calls_limit?: number | null;
}

export interface WorkspaceByokInfo {
  byok_enabled: boolean;
  byok_base_url: string;
  byok_model: string;
  byok_has_key: boolean;
  byok_key_hint: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  description: string | null;
  role: "owner" | "member" | "viewer" | string;
  member_count: number;
  byok_enabled: boolean;
  created_by: string;
  created_at: string;
}

export interface WorkspaceMember {
  user_id: string;
  name: string;
  email: string | null;
  role: "owner" | "member" | "viewer" | string;
  joined_at: string;
}

export interface WorkspaceEmailInfo {
  enabled: boolean;
  provider: "resend" | "smtp" | string;
  from_email: string;
  from_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  smtp_use_tls: boolean;
  has_secret: boolean;
  secret_hint: string;
}

export interface WorkspaceGovernancePolicy {
  retention_days_rejected: 30 | 90 | 180 | null;
  allow_member_csv_export: boolean;
  mask_pii_for_members: boolean;
}

export type WorkspaceApiTokenScope = "batches:read" | "batches:write" | "candidates:read";

export interface WorkspaceApiTokenItem {
  id: string;
  name: string;
  token_prefix: string;
  scopes: WorkspaceApiTokenScope[] | string[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface WorkspaceApiTokenCreateResult extends WorkspaceApiTokenItem {
  plaintext_token: string;
}

export interface WorkspaceDetail {
  id: string;
  name: string;
  description: string | null;
  role: "owner" | "member" | "viewer" | string;
  created_by: string;
  byok: WorkspaceByokInfo;
  webhook?: WorkspaceWebhookInfo;
  email?: WorkspaceEmailInfo;
  governance?: WorkspaceGovernancePolicy;
  members: WorkspaceMember[];
  created_at: string;
  updated_at: string;
}

export async function listWorkspaceTokens(workspaceId: string): Promise<WorkspaceApiTokenItem[]> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/tokens`);
  if (!res.ok) throw await buildApiError(res, "Failed to load API tokens");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createWorkspaceToken(
  workspaceId: string,
  payload: {
    name: string;
    scopes: WorkspaceApiTokenScope[];
    expires_in_days?: number | null;
  }
): Promise<WorkspaceApiTokenCreateResult> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/tokens`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to create API token");
  return res.json();
}

export async function revokeWorkspaceToken(workspaceId: string, tokenId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/tokens/${tokenId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to revoke API token");
}

export async function updateWorkspaceGovernance(
  workspaceId: string,
  payload: {
    retention_days_rejected?: 30 | 90 | 180 | null;
    clear_retention?: boolean;
    allow_member_csv_export?: boolean;
    mask_pii_for_members?: boolean;
  }
): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/governance`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update governance policy");
  return res.json();
}

export interface WorkspaceInviteItem {
  id: string;
  code: string;
  role: "member" | "viewer" | string;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  revoked: boolean;
  created_at: string;
}

export interface PublicInvitePreview {
  code: string;
  workspace_name: string;
  description: string | null;
  role: string;
  member_count: number;
  valid: boolean;
}

export interface TaskCommentItem {
  id: string;
  task_id: string;
  author_id: string | null;
  author_name: string;
  content: string;
  created_at: string;
}

export interface ByokTestResult {
  ok: boolean;
  latency_ms: number;
  model: string;
  detail: string;
}

export interface UserPreferences {
  default_weights: CustomWeights | null;
  byok_enabled: boolean;
  byok_base_url: string;
  byok_model: string;
  byok_has_key: boolean;
  byok_key_hint: string;
}

export interface AuthUser {
  id: string;
  email: string | null;
  name: string;
  role: "user" | "guest" | "admin" | string;
  preferences: UserPreferences;
  quota: UserQuota;
  access_token?: string | null;
  created_at: string;
}

export interface AuthTokenResponse {
  access_token: string;
  token_type: string;
  user: AuthUser;
}

export interface JobTemplateItem {
  id: string;
  name: string;
  job_title: string;
  job_family?: JobFamily;
  jd_text: string;
  weights_json: CustomWeights | null;
  created_at: string;
  updated_at: string;
}

export interface ShareLinkItem {
  id: string;
  token: string;
  batch_id: string;
  task_id: string | null;
  batch_job_title: string;
  task_filename: string | null;
  expires_at: string | null;
  revoked: boolean;
  created_at: string;
}

export interface PublicShareTask {
  id: string;
  filename: string;
  status: string;
  final_score: number | null;
  sub_scores: Record<string, number> | null;
  evidence_quotes: EvidenceQuote[] | null;
  inflation_flags: InflationFlag[] | null;
  interview_questions: string[] | null;
  github_verification: Record<string, unknown> | null;
  parsed_sections: Record<string, unknown> | null;
  checkpoint_state: Record<string, unknown> | null;
  model_tier_used: string | null;
  pipeline_stage: PipelineStage | string;
  token_usage: number;
  latency_ms: number;
}

export interface PublicShareResponse {
  kind: "batch" | "task" | string;
  created_at: string;
  expires_at: string | null;
  batch: {
    id: string;
    job_title: string;
    jd_text: string;
    rubric_json: Record<string, unknown> | null;
    status: string;
    total_files: number;
    completed_files: number;
    failed_files: number;
    created_at: string;
    tasks: PublicShareTask[];
  };
  task: PublicShareTask | null;
  one_pager?: RecommendationReportResponse | null;
}

export interface AgentTraceRagHit {
  tier_label: string;
  role_category: string;
  section_type: string;
  rrf_score: number;
  rerank_score: number | null;
  snippet: string;
}

export interface AgentTrace {
  cache_hit: boolean;
  planner_cached: boolean;
  role_category: string;
  rag_hits: AgentTraceRagHit[];
  memory_hints: string[];
  github_status: string;
  reflection_loops: number;
  model_tier_used: string;
  execution_mode?: string;
  degraded: boolean;
  timings_ms: {
    parse?: number;
    rag?: number;
    planner?: number;
    agent_graph?: number;
    total?: number;
  };
}

export interface CandidateCompareHighlight {
  task_id: string;
  filename: string;
  strength: string;
  risk: string;
  interview_focus: string;
}

export interface BatchCompareResponse {
  batch_id: string;
  winner_filename: string;
  executive_summary: string;
  candidate_highlights: CandidateCompareHighlight[];
  model_used: string;
  degraded: boolean;
}

export interface BatchAnalyticsPoint {
  id: string;
  job_title: string;
  total_files: number;
  completed_files: number;
  avg_score: number | null;
  flagged_count: number;
  shortlisted_count: number;
  created_at: string;
}

export interface SystemMetricsResponse {
  runtime: {
    llm_mock_mode: boolean;
    worker_concurrency: number;
    tier1_model: string;
    tier2_model: string;
    fallback_model: string;
    embedding_model: string;
    rerank_enabled: boolean;
  };
  counts: {
    batches: number;
    tasks: number;
    succeeded_tasks: number;
    failed_tasks: number;
    benchmarks: number;
    memory_rules: number;
    total_tokens: number;
    estimated_cost: number;
  };
  tier_distribution: {
    light_only: number;
    light_plus_frontier: number;
    fallback: number;
    other: number;
  };
  score_buckets: Record<string, number>;
  pipeline_counts: Record<string, number>;
  insights?: {
    avg_score: number | null;
    top_pick_rate: number;
    inflation_rate: number;
    cache_hit_rate: number;
    submitted_scorecards?: number;
    hire_verdicts?: number;
    ai_top_pick_interviewed?: number;
    ai_hit_rate?: number | null;
    calibrated_count?: number;
  };
  recent_batches?: BatchAnalyticsPoint[];
  quota?: UserQuota;
  queue: {
    stream_length: number;
    dlq_length: number;
    worker_alive: boolean;
    worker_heartbeat_age_sec: number | null;
  };
}

export interface CustomWeights {
  experience: number;
  project_depth: number;
  impact: number;
  originality: number;
}

export const AUTH_TOKEN_STORAGE_KEY = "hirepilot_auth_token";
export const ACTIVE_WORKSPACE_STORAGE_KEY = "hirepilot_active_workspace_id";

export function getActiveWorkspaceId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function setActiveWorkspaceId(workspaceId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (workspaceId) {
      window.localStorage.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, workspaceId);
    } else {
      window.localStorage.removeItem(ACTIVE_WORKSPACE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function openWorkspaceModal(
  mode: "create" | "join" | "settings",
  tab: "members" | "byok" | "general" = "members"
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("hirepilot:open-workspace", { detail: { mode, tab } }));
}

export function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
}

async function apiFetch(
  path: string,
  init: RequestInit = {},
  options?: { skipAuth?: boolean; emitUnauthorized?: boolean }
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!options?.skipAuth) {
    const token = getStoredAuthToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    const wsId = getActiveWorkspaceId();
    if (wsId && !headers.has("X-Workspace-ID")) {
      headers.set("X-Workspace-ID", wsId);
    }
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      cache: init.cache ?? "no-store",
    });
  } catch {
    throw new ApiError("Unable to reach server. Please check your connection.", 0, {
      code: "NETWORK_ERROR",
    });
  }
  if (res.status === 401 && options?.emitUnauthorized !== false && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("hirepilot:unauthorized"));
  }
  return res;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  action?: string;
  quotaType?: string;

  constructor(
    message: string,
    status: number,
    meta?: { code?: string; action?: string; quotaType?: string }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = meta?.code;
    this.action = meta?.action;
    this.quotaType = meta?.quotaType;
  }
}

export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.code === "QUOTA_EXCEEDED" || err.status === 402;
  }
  return false;
}

export function openAccountSettingsModal(tab: "profile" | "byok" | "quota" = "byok"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("hirepilot:open-settings", { detail: { tab } }));
}

async function buildApiError(res: Response, fallback: string): Promise<ApiError> {
  try {
    const text = await res.text();
    if (!text) return new ApiError(`${fallback} (${res.status})`, res.status);
    const parsed = JSON.parse(text) as {
      detail?:
        | string
        | Array<{ loc?: Array<string | number>; msg?: string }>
        | {
            code?: string;
            message?: string;
            action?: string;
            quota_type?: string;
          };
    };
    const detail = parsed?.detail;
    if (Array.isArray(detail)) {
      const messages = detail
        .map((entry) => {
          const field = Array.isArray(entry?.loc)
            ? entry.loc
                .filter((p) => p !== "body" && p !== "query" && p !== "path")
                .join(".")
            : "";
          const msg = entry?.msg || "";
          return field && msg ? `${field}: ${msg}` : msg;
        })
        .filter(Boolean);
      return new ApiError(
        messages.join("; ") || `${fallback} (${res.status})`,
        res.status
      );
    }
    if (detail && typeof detail === "object") {
      return new ApiError(detail.message || `${fallback} (${res.status})`, res.status, {
        code: detail.code,
        action: detail.action,
        quotaType: detail.quota_type,
      });
    }
    return new ApiError((typeof detail === "string" && detail) || text, res.status);
  } catch {
    return new ApiError(`${fallback} (${res.status})`, res.status);
  }
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  const err = await buildApiError(res, fallback);
  return err.message;
}

export async function authRegister(
  email: string,
  password: string,
  name: string
): Promise<AuthTokenResponse> {
  const res = await apiFetch(
    "/api/v1/auth/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, name }),
    },
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Registration failed"));
  return res.json();
}

export async function authLogin(email: string, password: string): Promise<AuthTokenResponse> {
  const res = await apiFetch(
    "/api/v1/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Sign in failed"));
  return res.json();
}

export async function authStartGuest(locale: "en" | "zh"): Promise<AuthTokenResponse> {
  const res = await apiFetch(
    "/api/v1/auth/guest",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locale }),
    },
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to start guest sandbox"));
  return res.json();
}

export async function authUpgradeGuest(
  email: string,
  password: string,
  name?: string
): Promise<AuthTokenResponse> {
  const res = await apiFetch("/api/v1/auth/upgrade", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name: name?.trim() || undefined }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Account upgrade failed"));
  return res.json();
}

export async function authGetMe(): Promise<AuthUser> {
  const res = await apiFetch("/api/v1/auth/me", {}, { emitUnauthorized: false });
  if (!res.ok) throw await buildApiError(res, "Session invalid");
  return res.json();
}

export async function authUpdateMe(payload: {
  name?: string;
  current_password?: string;
  new_password?: string;
  preferences?: {
    default_weights?: CustomWeights | null;
    clear_default_weights?: boolean;
    byok_enabled?: boolean;
    byok_base_url?: string;
    byok_model?: string;
    byok_api_key?: string;
    clear_byok_key?: boolean;
  };
}): Promise<AuthUser> {
  const res = await apiFetch("/api/v1/auth/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update account");
  const data: AuthUser = await res.json();
  if (data.access_token) {
    setStoredAuthToken(data.access_token);
  }
  return data;
}

export async function authLogoutAll(): Promise<void> {
  const res = await apiFetch("/api/v1/auth/logout-all", { method: "POST" });
  if (!res.ok) throw await buildApiError(res, "Failed to invalidate sessions");
}

export async function authTestByok(payload: {
  base_url?: string;
  model?: string;
  api_key?: string;
}): Promise<ByokTestResult> {
  const res = await apiFetch("/api/v1/auth/byok/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "API connection test failed");
  return res.json();
}

export async function getResourceToken(
  resourceType: "batch" | "task",
  resourceId: string
): Promise<string> {
  const res = await apiFetch("/api/v1/auth/resource-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resource_type: resourceType, resource_id: resourceId }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to authorize resource"));
  const data = (await res.json()) as { token: string };
  return data.token;
}

export async function listJobTemplates(): Promise<JobTemplateItem[]> {
  const res = await apiFetch("/api/v1/templates");
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load templates"));
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createJobTemplate(payload: {
  name: string;
  job_title: string;
  job_family?: JobFamily;
  jd_text: string;
  weights_json?: CustomWeights | null;
}): Promise<JobTemplateItem> {
  const res = await apiFetch("/api/v1/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to save template"));
  return res.json();
}

export async function deleteJobTemplate(templateId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/templates/${templateId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to delete template"));
}

export async function createShareLink(payload: {
  batch_id: string;
  task_id?: string | null;
  expires_in_hours?: number | null;
}): Promise<ShareLinkItem> {
  const res = await apiFetch("/api/v1/shares", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to create share link"));
  return res.json();
}

export async function listShareLinks(batchId?: string): Promise<ShareLinkItem[]> {
  const q = batchId ? `?batch_id=${encodeURIComponent(batchId)}` : "";
  const res = await apiFetch(`/api/v1/shares${q}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load share links"));
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function deleteShareLink(shareId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/shares/${shareId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to revoke share link"));
}

export async function getPublicShare(
  token: string,
  locale?: "en" | "zh"
): Promise<PublicShareResponse> {
  const qs = locale ? `?locale=${encodeURIComponent(locale)}` : "";
  const res = await apiFetch(
    `/api/v1/public/shares/${encodeURIComponent(token)}${qs}`,
    {},
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Share link unavailable or expired"));
  return res.json();
}

export async function listBatchesPage(params?: {
  limit?: number;
  offset?: number;
  q?: string;
  status?: string;
}): Promise<{ items: BatchListItem[]; has_more: boolean }> {
  const qs = new URLSearchParams();
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  if (params?.q && params.q.trim()) qs.set("q", params.q.trim());
  if (params?.status && params.status !== "ALL") qs.set("status", params.status);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await apiFetch(`/api/v1/batches${suffix}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to list batches"));
  const data = await res.json();
  return { items: data.items || [], has_more: Boolean(data.has_more) };
}

export async function listBatches(): Promise<BatchListItem[]> {
  const page = await listBatchesPage({ limit: 50, offset: 0 });
  return page.items;
}

export async function createBatch(
  jobTitle: string,
  jdText: string,
  files: File[],
  weights?: CustomWeights | null,
  blindMode?: boolean,
  jobFamily?: JobFamily | string,
  sourceChannel?: SourceChannel | string,
  blindFeedbackMode?: boolean
): Promise<BatchCreateResponse> {
  const form = new FormData();
  form.append("job_title", jobTitle);
  form.append("jd_text", jdText);
  if (jobFamily) {
    form.append("job_family", jobFamily);
  }
  if (sourceChannel) {
    form.append("source_channel", sourceChannel);
  }
  if (weights) {
    form.append("weights_json", JSON.stringify(weights));
  }
  if (blindMode) {
    form.append("blind_mode", "true");
  }
  if (blindFeedbackMode) {
    form.append("blind_feedback_mode", "true");
  }
  for (const file of files) {
    form.append("files", file);
  }
  const res = await apiFetch("/api/v1/batches", {
    method: "POST",
    body: form,
  });
  if (!res.ok) throw await buildApiError(res, "Upload failed");
  return res.json();
}

export async function createDemoBatch(lang: "en" | "zh"): Promise<BatchCreateResponse> {
  const res = await apiFetch(`/api/v1/batches/demo?lang=${lang}`, {
    method: "POST",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to start demo batch");
  return res.json();
}

export async function getBatch(batchId: string): Promise<BatchDetail> {
  const res = await apiFetch(`/api/v1/batches/${batchId}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to fetch batch"));
  return res.json();
}

export async function deleteBatch(batchId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/batches/${batchId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to delete batch"));
}

export async function retryFailedBatch(batchId: string): Promise<{ requeued_count: number }> {
  const res = await apiFetch(`/api/v1/batches/${batchId}/retry-failed`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Retry failed"));
  return res.json();
}

export async function bulkUpdateBatchStage(
  batchId: string,
  taskIds: string[],
  pipelineStage: PipelineStage
): Promise<{ updated_count: number }> {
  const res = await apiFetch(`/api/v1/batches/${batchId}/bulk-stage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task_ids: taskIds, pipeline_stage: pipelineStage }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Bulk stage update failed"));
  return res.json();
}

export async function listTalentPoolPage(params?: {
  q?: string;
  minScore?: number;
  pipelineStage?: string;
  flaggedOnly?: boolean;
  profileFlag?: ProfileStatusFlag | "";
  cooldownOnly?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{ items: TalentPoolItem[]; has_more: boolean }> {
  const qs = new URLSearchParams();
  if (params?.q?.trim()) qs.set("q", params.q.trim());
  if (params?.minScore !== undefined && params.minScore > 0) {
    qs.set("min_score", String(params.minScore));
  }
  if (params?.pipelineStage) qs.set("pipeline_stage", params.pipelineStage);
  if (params?.flaggedOnly) qs.set("flagged_only", "true");
  if (params?.profileFlag) qs.set("profile_flag", params.profileFlag);
  if (params?.cooldownOnly) qs.set("cooldown_only", "true");
  qs.set("limit", String(params?.limit ?? 50));
  if (params?.offset) qs.set("offset", String(params.offset));

  const res = await apiFetch(`/api/v1/tasks?${qs.toString()}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load talent pool"));
  const data = await res.json();
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    has_more: Boolean(data?.has_more),
  };
}

export async function listTalentPool(params?: {
  q?: string;
  minScore?: number;
  pipelineStage?: string;
  flaggedOnly?: boolean;
}): Promise<TalentPoolItem[]> {
  const page = await listTalentPoolPage(params);
  return page.items;
}

export async function updateTaskStage(
  taskId: string,
  payload: { pipeline_stage?: PipelineStage; reviewer_notes?: string }
): Promise<{ task_id: string; pipeline_stage: string; reviewer_notes: string | null }> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/stage`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to update stage"));
  return res.json();
}

export async function getTaskDetail(taskId: string): Promise<TaskDetail> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to fetch task"));
  return res.json();
}

export async function submitTaskFeedback(
  taskId: string,
  adjustedScore: number,
  reason: string
): Promise<{ id: string; adjusted_score: number; reason: string }> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ adjusted_score: adjustedScore, reason }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Feedback submission failed"));
  return res.json();
}

export async function getTaskFeedback(taskId: string): Promise<TaskFeedbackItem[]> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/feedback`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to fetch feedback"));
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function askTaskCopilot(
  taskId: string,
  focus: string,
  locale: "en" | "zh"
): Promise<CopilotResponse> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/copilot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ focus, locale }),
  });
  if (!res.ok) throw await buildApiError(res, "Copilot request failed");
  return res.json();
}

export async function listBenchmarksPage(params?: {
  roleCategory?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: BenchmarkItem[]; has_more: boolean }> {
  const qs = new URLSearchParams();
  if (params?.roleCategory) qs.set("role_category", params.roleCategory);
  qs.set("limit", String(params?.limit ?? 50));
  if (params?.offset) qs.set("offset", String(params.offset));
  const res = await apiFetch(`/api/v1/benchmarks?${qs.toString()}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load benchmarks"));
  const data = await res.json();
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    has_more: Boolean(data?.has_more),
  };
}

export async function listBenchmarks(roleCategory?: string): Promise<BenchmarkItem[]> {
  const page = await listBenchmarksPage({ roleCategory, limit: 100 });
  return page.items;
}

export async function importBenchmarks(
  items: BenchmarkCreateItem[]
): Promise<{ imported_count: number; skipped_duplicates: number }> {
  const res = await apiFetch("/api/v1/benchmarks/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Import benchmarks failed"));
  return res.json();
}

export async function deleteBenchmark(chunkId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/benchmarks/${chunkId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to delete benchmark"));
}

export async function seedDemoBenchmarks(): Promise<{
  imported_count: number;
  skipped_duplicates?: number;
}> {
  return importBenchmarks([
    {
      role_category: "agent",
      section_type: "project",
      tier_label: "S",
      content:
        "Built LangGraph multi-agent state machine with PostgreSQL pgvector HNSW + BM25 RRF hybrid search, Redis Streams XAUTOCLAIM zero task loss, and IP-pinned SSRF-hardened MCP tool verification.",
    },
    {
      role_category: "agent",
      section_type: "experience",
      tier_label: "A",
      content:
        "Optimized RAGFlow semantic chunking across 50+ tabular documents, improving Top-5 retrieval accuracy from 68% to 84% and reducing token spend by 25%.",
    },
    {
      role_category: "agent",
      section_type: "project",
      tier_label: "C",
      content:
        "Built a basic Library CRUD and Todo App website following a tutorial without concurrency testing or benchmarks.",
    },
  ]);
}

export async function listMemoryRules(roleCategory?: string): Promise<MemoryRuleItem[]> {
  const q = roleCategory ? `?role_category=${encodeURIComponent(roleCategory)}&limit=100` : "?limit=100";
  const res = await apiFetch(`/api/v1/memory${q}`);
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to load calibration memory"));
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function deleteMemoryRule(memoryId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/memory/${memoryId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to delete memory rule"));
}

export async function getSystemHealth(): Promise<SystemHealthResponse> {
  const res = await apiFetch("/health", {}, { skipAuth: true, emitUnauthorized: false });
  return res.json();
}

export async function getSystemMetrics(): Promise<SystemMetricsResponse> {
  const res = await apiFetch("/api/v1/system/metrics");
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to fetch system metrics"));
  return res.json();
}

export function taskFileUrl(taskId: string, resourceToken?: string | null): string {
  const base = `${API_BASE}/api/v1/tasks/${taskId}/file`;
  return resourceToken ? `${base}?token=${encodeURIComponent(resourceToken)}` : base;
}

export async function rerunTask(
  taskId: string
): Promise<{ task_id: string; batch_id: string; status: string }> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/rerun`, {
    method: "POST",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to re-evaluate candidate");
  return res.json();
}

export async function compareBatchCandidates(
  batchId: string,
  taskIds: string[],
  locale: "en" | "zh"
): Promise<BatchCompareResponse> {
  const res = await apiFetch(`/api/v1/batches/${batchId}/compare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task_ids: taskIds, locale }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to generate comparison");
  return res.json();
}

export function batchEventsUrl(batchId: string, resourceToken?: string | null): string {
  const base = `${API_BASE}/api/v1/batches/${batchId}/events`;
  return resourceToken ? `${base}?token=${encodeURIComponent(resourceToken)}` : base;
}

export async function listWorkspaces(): Promise<WorkspaceSummary[]> {
  const res = await apiFetch("/api/v1/workspaces");
  if (!res.ok) throw await buildApiError(res, "Failed to load workspaces");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createWorkspace(payload: {
  name: string;
  description?: string;
}): Promise<WorkspaceDetail> {
  const res = await apiFetch("/api/v1/workspaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to create workspace");
  return res.json();
}

export async function getWorkspaceDetail(workspaceId: string): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}`);
  if (!res.ok) throw await buildApiError(res, "Failed to load workspace details");
  return res.json();
}

export async function updateWorkspace(
  workspaceId: string,
  payload: {
    name?: string;
    description?: string;
    byok?: {
      byok_enabled?: boolean;
      byok_base_url?: string;
      byok_model?: string;
      byok_api_key?: string;
      clear_byok_key?: boolean;
    };
  }
): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update workspace");
  return res.json();
}

export async function testWorkspaceByok(
  workspaceId: string,
  payload: { base_url?: string; model?: string; api_key?: string }
): Promise<ByokTestResult> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/byok/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Team API connection test failed");
  return res.json();
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}`, { method: "DELETE" });
  if (!res.ok) throw await buildApiError(res, "Failed to delete workspace");
}

export async function updateWorkspaceMemberRole(
  workspaceId: string,
  memberUserId: string,
  role: "owner" | "member" | "viewer"
): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/members/${memberUserId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update member role");
  return res.json();
}

export async function removeWorkspaceMember(
  workspaceId: string,
  memberUserId: string
): Promise<void> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/members/${memberUserId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to remove member");
}

export async function createWorkspaceInvite(
  workspaceId: string,
  payload: { role: "member" | "viewer"; max_uses?: number; expires_in_hours?: number | null }
): Promise<WorkspaceInviteItem> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/invites`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to create invite link");
  return res.json();
}

export async function listWorkspaceInvites(workspaceId: string): Promise<WorkspaceInviteItem[]> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/invites`);
  if (!res.ok) throw await buildApiError(res, "Failed to load invite links");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function revokeWorkspaceInvite(
  workspaceId: string,
  inviteId: string
): Promise<void> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/invites/${inviteId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to revoke invite");
}

export async function previewPublicInvite(code: string): Promise<PublicInvitePreview> {
  const res = await apiFetch(
    `/api/v1/public/invites/${encodeURIComponent(code)}`,
    {},
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw await buildApiError(res, "Invite link unavailable or expired");
  return res.json();
}

export async function joinWorkspaceByCode(code: string): Promise<WorkspaceSummary> {
  const res = await apiFetch("/api/v1/workspaces/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to join workspace");
  return res.json();
}

export async function listTaskComments(taskId: string): Promise<TaskCommentItem[]> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/comments`);
  if (!res.ok) throw await buildApiError(res, "Failed to load comments");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createTaskComment(
  taskId: string,
  content: string
): Promise<TaskCommentItem> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to post comment");
  return res.json();
}

export async function deleteTaskComment(taskId: string, commentId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/comments/${commentId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to delete comment");
}

export type ScorecardVerdict = "STRONG_HIRE" | "HIRE" | "LEAN_NO" | "NO_HIRE";

export interface ScorecardQuestionItem {
  id: string;
  question: string;
  rationale?: string | null;
  strong_signal?: string | null;
  red_flag?: string | null;
}

export interface ScorecardAnswerItem {
  question_id: string;
  rating: number;
  signal_hit?: "strong" | "red_flag" | "neutral" | string | null;
  notes?: string | null;
}

export interface CalibrationDraft {
  divergent: boolean;
  direction: "false_positive" | "false_negative" | "aligned" | string;
  ai_score: number;
  verdict: ScorecardVerdict | string;
  suggested_score: number;
  reason: string;
}

export interface InterviewScorecardItem {
  id: string;
  task_id: string;
  token: string;
  round_name: string;
  interviewer_name: string | null;
  questions: ScorecardQuestionItem[];
  responses: ScorecardAnswerItem[] | null;
  overall_verdict: ScorecardVerdict | null;
  overall_score: number | null;
  summary_notes: string | null;
  status: "OPEN" | "SUBMITTED" | "REVOKED" | string;
  calibration_applied: boolean;
  calibration_memory_id: string | null;
  calibration_draft: CalibrationDraft | null;
  expires_at: string | null;
  sla_due_at?: string | null;
  reminder_sent_at?: string | null;
  sla_overdue?: boolean;
  redacted_until_submit?: boolean;
  submitted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicScorecardResponse {
  id: string;
  round_name: string;
  interviewer_name: string | null;
  status: "OPEN" | "SUBMITTED" | "REVOKED" | string;
  job_title: string;
  candidate_label: string;
  ai_score: number | null;
  skills: string[];
  inflation_flags: InflationFlag[] | null;
  evidence_quotes: EvidenceQuote[] | null;
  questions: ScorecardQuestionItem[];
  responses: ScorecardAnswerItem[] | null;
  overall_verdict: ScorecardVerdict | null;
  overall_score: number | null;
  summary_notes: string | null;
  expires_at: string | null;
  submitted_at: string | null;
}

export async function listTaskScorecards(taskId: string): Promise<InterviewScorecardItem[]> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/scorecards`);
  if (!res.ok) throw await buildApiError(res, "Failed to load interview scorecards");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createTaskScorecard(
  taskId: string,
  payload: {
    round_name: string;
    interviewer_name?: string;
    questions?: ScorecardQuestionItem[];
    expires_in_hours?: number | null;
    sla_hours?: number | null;
  }
): Promise<InterviewScorecardItem> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/scorecards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to create interview scorecard");
  return res.json();
}

export interface ScorecardRemindResponse {
  scorecard_id: string;
  reminder_sent_at: string;
  webhook_dispatched: boolean;
  message: string;
}

export async function remindTaskScorecard(scorecardId: string): Promise<ScorecardRemindResponse> {
  const res = await apiFetch(`/api/v1/scorecards/${scorecardId}/remind`, {
    method: "POST",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to send scorecard reminder");
  return res.json();
}

export async function applyScorecardCalibration(
  scorecardId: string,
  payload: { adjusted_score?: number; reason?: string }
): Promise<InterviewScorecardItem> {
  const res = await apiFetch(`/api/v1/scorecards/${scorecardId}/apply-calibration`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to apply calibration rule");
  return res.json();
}

export async function deleteTaskScorecard(scorecardId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/scorecards/${scorecardId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to delete scorecard");
}

export async function getPublicInterviewScorecard(
  token: string
): Promise<PublicScorecardResponse> {
  const res = await apiFetch(
    `/api/v1/public/interviews/${encodeURIComponent(token)}`,
    {},
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw await buildApiError(res, "Interview scorecard link unavailable or expired");
  return res.json();
}

export async function submitPublicInterviewScorecard(
  token: string,
  payload: {
    interviewer_name: string;
    overall_verdict: ScorecardVerdict;
    responses: ScorecardAnswerItem[];
    summary_notes?: string;
  }
): Promise<PublicScorecardResponse> {
  const res = await apiFetch(
    `/api/v1/public/interviews/${encodeURIComponent(token)}/submit`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw await buildApiError(res, "Failed to submit interview scorecard");
  return res.json();
}

export interface SemanticCandidateHit {
  id: string;
  batch_id: string;
  job_title: string;
  job_family?: string;
  filename: string;
  file_sha256: string;
  status: string;
  final_score: number | null;
  pipeline_stage: PipelineStage | string;
  skills: string[];
  inflation_flags: InflationFlag[] | null;
  match_score: number;
  matched_snippet: string;
  cross_role_count: number;
  blind_masked?: boolean;
  created_at: string;
}

export interface SemanticSearchResponse {
  query: string;
  mode: "hybrid" | "lexical" | string;
  count: number;
  items: SemanticCandidateHit[];
}

export interface CandidateCrossRoleItem {
  task_id: string;
  batch_id: string;
  job_title: string;
  final_score: number | null;
  pipeline_stage: PipelineStage | string;
  status: string;
  created_at: string;
}

export interface CandidateHistoryResponse {
  file_sha256: string;
  count: number;
  items: CandidateCrossRoleItem[];
}

export async function semanticSearchCandidates(payload: {
  query: string;
  min_score?: number;
  pipeline_stage?: string;
  exclude_rejected?: boolean;
  flagged_only?: boolean;
  limit?: number;
}): Promise<SemanticSearchResponse> {
  const res = await apiFetch("/api/v1/candidates/semantic-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Semantic search failed");
  return res.json();
}

export async function getCandidateHistory(
  fileSha256: string
): Promise<CandidateHistoryResponse> {
  const res = await apiFetch(`/api/v1/candidates/${encodeURIComponent(fileSha256)}/history`);
  if (!res.ok) throw await buildApiError(res, "Failed to load cross-role history");
  return res.json();
}

export async function createBatchFromTalentPool(payload: {
  job_title: string;
  jd_text: string;
  source_task_ids: string[];
  weights_json?: string;
  blind_mode?: boolean;
  job_family?: JobFamily | string;
}): Promise<BatchCreateResponse> {
  const res = await apiFetch("/api/v1/batches/from-talent-pool", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to create re-match batch");
  return res.json();
}

export async function revealBatchIdentities(batchId: string): Promise<{
  batch_id: string;
  blind_mode: boolean;
  blind_revealed: boolean;
  blind_revealed_at: string | null;
}> {
  const res = await apiFetch(`/api/v1/batches/${batchId}/reveal-identities`, {
    method: "POST",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to reveal candidate identities");
  return res.json();
}

export type DraftMessageIntent = "invite" | "reject" | "follow_up";
export type DraftMessageChannel = "email" | "recruiter_chat" | "wechat";

export interface DraftMessageResponse {
  task_id: string;
  intent: DraftMessageIntent | string;
  channel: DraftMessageChannel | string;
  locale: "en" | "zh" | string;
  subject: string | null;
  body: string;
  grounded_quotes: string[];
  model_used: string;
  degraded: boolean;
}

export interface ExecutiveBriefResponse {
  batch_id: string;
  locale: "en" | "zh" | string;
  markdown: string;
  top_candidates_count: number;
  model_used: string;
  degraded: boolean;
}

export async function draftTaskMessage(
  taskId: string,
  payload: {
    intent: DraftMessageIntent;
    channel: DraftMessageChannel;
    locale: "en" | "zh";
    custom_context?: string;
  }
): Promise<DraftMessageResponse> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/draft-message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to draft candidate message");
  return res.json();
}

export async function generateBatchExecutiveBrief(
  batchId: string,
  payload: { locale: "en" | "zh"; top_n?: number }
): Promise<ExecutiveBriefResponse> {
  const res = await apiFetch(`/api/v1/batches/${batchId}/executive-brief`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to generate executive brief");
  return res.json();
}

export type EvalRunPreset = "tiered_vs_frontier" | "memory_ablation" | "rubric_ab";
export type EvalExecutionMode = "mock" | "live";

export interface EvalDataset {
  id: string;
  name: string;
  name_zh: string;
  description: string;
  description_zh: string;
  job_title: string;
  resume_count: number;
  tier_counts: Record<string, number>;
  inflated_count: number;
}

export interface EvalPreset {
  id: EvalRunPreset;
  name: string;
  name_zh: string;
  description: string;
  description_zh: string;
  variant_a_label: string;
  variant_b_label: string;
}

export interface EvalCatalogResponse {
  datasets: EvalDataset[];
  presets: EvalPreset[];
}

export interface EvalVariantMetrics {
  label: string;
  spearman_rho: number;
  anti_inflation_recall: number;
  grounding_pass_rate: number;
  top_k_precision: number;
  avg_score: number;
  total_tokens: number;
  estimated_cost: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  tier1_ratio: number;
}

export interface EvalDeltaMetrics {
  spearman_delta: number;
  anti_inflation_recall_delta: number;
  grounding_delta: number;
  cost_savings_pct: number;
  p95_latency_delta_ms: number;
  regression_count: number;
}

export interface EvalMetricsPayload {
  variant_a: EvalVariantMetrics;
  variant_b: EvalVariantMetrics;
  delta: EvalDeltaMetrics;
}

export interface EvalPerResumeDiff {
  candidate_id: string;
  label: string;
  expected_tier: string;
  is_inflated_negative: boolean;
  score_a: number;
  score_b: number;
  score_delta: number;
  predicted_tier_a: string;
  predicted_tier_b: string;
  flagged_a: boolean;
  flagged_b: boolean;
  grounded_a: number;
  grounded_b: number;
  tokens_a: number;
  tokens_b: number;
  latency_ms_a: number;
  latency_ms_b: number;
  regression: boolean;
  regression_reason: string | null;
}

export interface EvalRunSummary {
  id: string;
  name: string;
  dataset_id: string;
  preset: EvalRunPreset | string;
  execution_mode: EvalExecutionMode | string;
  status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | string;
  metrics_json: EvalMetricsPayload | null;
  total_tokens: number;
  estimated_cost: number;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface EvalRunDetail extends EvalRunSummary {
  config_json: Record<string, unknown>;
  per_resume_json: EvalPerResumeDiff[] | null;
}

export async function getEvalCatalog(): Promise<EvalCatalogResponse> {
  const res = await apiFetch("/api/v1/evals/datasets");
  if (!res.ok) throw await buildApiError(res, "Failed to load eval catalog");
  return res.json();
}

export async function listEvalRuns(): Promise<EvalRunSummary[]> {
  const res = await apiFetch("/api/v1/evals/runs");
  if (!res.ok) throw await buildApiError(res, "Failed to load eval runs");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export async function getEvalRunDetail(runId: string): Promise<EvalRunDetail> {
  const res = await apiFetch(`/api/v1/evals/runs/${runId}`);
  if (!res.ok) throw await buildApiError(res, "Failed to load eval run detail");
  return res.json();
}

export async function createEvalRun(payload: {
  name?: string;
  dataset_id: string;
  preset: EvalRunPreset;
  execution_mode: EvalExecutionMode;
  variant_b_weights?: Record<string, number>;
}): Promise<EvalRunDetail> {
  const res = await apiFetch("/api/v1/evals/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to launch eval run");
  return res.json();
}

export async function deleteEvalRun(runId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/evals/runs/${runId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await buildApiError(res, "Failed to delete eval run");
}

export type WebhookProvider = "feishu" | "dingtalk" | "wecom" | "slack" | "generic";
export type WebhookEventType =
  | "batch_completed"
  | "s_tier_candidate_found"
  | "scorecard_overdue";

export interface WorkspaceEmailTestResult {
  ok: boolean;
  provider: string;
  provider_message_id: string | null;
  message: string;
}

export interface OutreachLogItem {
  id: string;
  task_id: string;
  channel: "email" | "ics_download" | string;
  intent: "invite" | "follow_up" | "reject" | string;
  recipient_masked: string;
  subject: string;
  status: "SENT" | "FAILED" | "GENERATED" | string;
  provider_message_id: string | null;
  ics_attached: boolean;
  sent_at: string;
}

export async function updateWorkspaceEmail(
  workspaceId: string,
  payload: {
    enabled?: boolean;
    provider?: "resend" | "smtp";
    from_email?: string;
    from_name?: string;
    smtp_host?: string;
    smtp_port?: number;
    smtp_username?: string;
    smtp_use_tls?: boolean;
    secret?: string;
    clear_secret?: boolean;
  }
): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/email`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update email settings");
  return res.json();
}

export async function testWorkspaceEmail(
  workspaceId: string,
  toEmail?: string
): Promise<WorkspaceEmailTestResult> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/email/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to_email: toEmail || undefined }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to send test email");
  return res.json();
}

export async function downloadTaskCalendarInvite(
  taskId: string,
  payload: {
    start_time: string;
    duration_minutes: number;
    meeting_url?: string;
    summary?: string;
    notes?: string;
    attendee_email?: string;
  }
): Promise<void> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/calendar-invite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to generate calendar invite");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "interview-invite.ics";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function sendTaskEmail(
  taskId: string,
  payload: {
    intent: DraftMessageIntent;
    recipient_email: string;
    subject: string;
    body: string;
    attach_ics?: boolean;
    start_time?: string;
    duration_minutes?: number;
    meeting_url?: string;
  }
): Promise<OutreachLogItem> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/send-message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to send email");
  return res.json();
}

export async function listTaskOutreachLogs(taskId: string): Promise<OutreachLogItem[]> {
  const res = await apiFetch(`/api/v1/tasks/${taskId}/outreach-logs`);
  if (!res.ok) throw await buildApiError(res, "Failed to load outreach history");
  const data = await res.json();
  return Array.isArray(data?.items) ? data.items : [];
}

export interface WorkspaceWebhookInfo {
  enabled: boolean;
  provider: WebhookProvider | string;
  has_url: boolean;
  url_hint: string;
  events: WebhookEventType[] | string[];
}

export interface WorkspaceWebhookTestResult {
  ok: boolean;
  status_code: number;
  provider: string;
  latency_ms: number;
  message: string;
}

export interface AuditLogItem {
  id: string;
  workspace_id: string;
  actor_id: string | null;
  actor_name: string;
  actor_email: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  metadata_json: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditLogListResponse {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
  items: AuditLogItem[];
}

export interface JdLintDimension {
  key: string;
  label: string;
  score: number;
  max_score: number;
  status: "strong" | "partial" | "missing";
  suggestion: string;
}

export interface JdLintResponse {
  overall_score: number;
  dimensions: JdLintDimension[];
  missing_items: string[];
  improved_jd: string;
  model_used: string;
  degraded: boolean;
}

export async function updateWorkspaceWebhook(
  workspaceId: string,
  payload: {
    enabled?: boolean;
    provider?: WebhookProvider;
    webhook_url?: string;
    clear_webhook_url?: boolean;
    events?: WebhookEventType[];
  }
): Promise<WorkspaceDetail> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/webhook`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update webhook settings");
  return res.json();
}

export async function testWorkspaceWebhook(
  workspaceId: string,
  payload: { provider?: WebhookProvider; webhook_url?: string }
): Promise<WorkspaceWebhookTestResult> {
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/webhook/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Webhook test failed");
  return res.json();
}

export async function listWorkspaceAuditLogs(
  workspaceId: string,
  params?: { action?: string; limit?: number; offset?: number }
): Promise<AuditLogListResponse> {
  const qs = new URLSearchParams();
  if (params?.action) qs.set("action", params.action);
  qs.set("limit", String(params?.limit ?? 20));
  qs.set("offset", String(params?.offset ?? 0));
  const res = await apiFetch(`/api/v1/workspaces/${workspaceId}/audit-logs?${qs.toString()}`);
  if (!res.ok) throw await buildApiError(res, "Failed to load audit logs");
  return res.json();
}

export async function lintBatchJd(payload: {
  job_title: string;
  jd_text: string;
  locale: "en" | "zh";
  job_family?: JobFamily | string;
}): Promise<JdLintResponse> {
  const res = await apiFetch("/api/v1/batches/lint-jd", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to analyze JD");
  return res.json();
}

export interface RoleMatchItem {
  target_type: "batch" | "template";
  target_id: string;
  title: string;
  job_family: string;
  match_score: number;
  matched_skills: string[];
  gap_skills: string[];
  already_in_batch: boolean;
}

export interface MatchRolesResponse {
  mode: "hybrid" | "lexical";
  task_id: string;
  items: RoleMatchItem[];
}

export interface DormantCandidateItem {
  task_id: string;
  batch_id: string;
  source_job_title: string;
  source_job_family: string;
  filename: string;
  file_sha256: string;
  final_score: number | null;
  match_score: number;
  pipeline_stage: string;
  blind_masked: boolean;
  matched_snippet: string;
  matched_skills: string[];
}

export interface SuggestDormantResponse {
  mode: "hybrid" | "lexical";
  count: number;
  items: DormantCandidateItem[];
}

export interface ImportCandidatesResponse {
  batch_id: string;
  imported_count: number;
  skipped_count: number;
  created_task_ids: string[];
}

export async function matchCandidateRoles(
  taskId: string,
  payload: { include_batches?: boolean; include_templates?: boolean; limit?: number } = {}
): Promise<MatchRolesResponse> {
  const res = await apiFetch(`/api/v1/candidates/${encodeURIComponent(taskId)}/match-roles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to match roles"));
  return res.json();
}

export async function suggestDormantCandidates(payload: {
  job_title: string;
  jd_text: string;
  job_family?: string | null;
  exclude_rejected?: boolean;
  exclude_batch_id?: string | null;
  limit?: number;
}): Promise<SuggestDormantResponse> {
  const res = await apiFetch("/api/v1/batches/suggest-dormant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to suggest dormant candidates"));
  return res.json();
}

export async function importCandidatesToBatch(
  batchId: string,
  sourceTaskIds: string[]
): Promise<ImportCandidatesResponse> {
  const res = await apiFetch(`/api/v1/batches/${encodeURIComponent(batchId)}/import-candidates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source_task_ids: sourceTaskIds }),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to import candidates"));
  return res.json();
}

export interface StructuredTalentFilter {
  semantic_query: string;
  job_family: string | null;
  min_score: number | null;
  max_score: number | null;
  pipeline_stage: string | null;
  exclude_rejected: boolean;
  exclude_flagged: boolean;
  flagged_only: boolean;
  days_ago: number | null;
  sort_by: "relevance" | "score_desc" | "recent";
  limit: number;
}

export interface SuggestedActionItem {
  type: "navigate" | "new_batch";
  label_zh: string;
  label_en: string;
  href: string;
}

export interface NLQueryResponse {
  interpreted_filters: StructuredTalentFilter;
  parser_mode: "rule" | "llm_refined" | "override";
  search_mode: "hybrid" | "lexical" | "filter_only";
  total: number;
  items: SemanticCandidateHit[];
  suggested_actions: SuggestedActionItem[];
}

export async function nlQueryCandidates(payload: {
  query: string;
  override_filters?: StructuredTalentFilter | null;
  limit?: number;
}): Promise<NLQueryResponse> {
  const res = await apiFetch("/api/v1/candidates/nl-query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, "Failed to query candidates"));
  return res.json();
}

export type RecommendationAudience = "hiring_manager" | "executive" | "client";

export interface RecommendationHighlight {
  point: string;
  evidence_quote: string;
  verified: boolean;
  dimension: string;
}

export interface RecommendationRisk {
  point: string;
  severity: "medium" | "high";
  verification_question: string;
}

export interface RecommendationReportResponse {
  task_id: string;
  candidate_label: string;
  job_title: string;
  job_family: string;
  overall_score: number | null;
  tier: "S" | "A" | "B" | "C";
  audience: RecommendationAudience;
  locale: "en" | "zh";
  headline: string;
  fit_verdict: "STRONG_RECOMMEND" | "RECOMMEND" | "CONDITIONAL" | "HOLD";
  highlights: RecommendationHighlight[];
  risks_and_checks: RecommendationRisk[];
  interview_focus: string[];
  markdown_report: string;
  blind_masked: boolean;
  model_used: string;
  degraded: boolean;
}

export async function generateTaskRecommendationReport(
  taskId: string,
  payload: {
    locale: "en" | "zh";
    audience: RecommendationAudience;
    include_interview_guide: boolean;
  }
): Promise<RecommendationReportResponse> {
  const res = await apiFetch(`/api/v1/tasks/${encodeURIComponent(taskId)}/recommendation-report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to generate recommendation one-pager");
  return res.json();
}

export interface IntakeQuestionItem {
  question: string;
  dimension: "experience" | "project_depth" | "impact" | "originality";
  why_it_matters: string;
}

export interface IntakeCopilotResponse {
  job_family: string;
  lint_summary: {
    score: number;
    dimensions: JdLintDimension[];
    issues: string[];
    strengths: string[];
  };
  rewritten_jd: string;
  intake_questions: IntakeQuestionItem[];
  recommended_weights: CustomWeights;
  weight_rationale: string;
  model_used: string;
  degraded: boolean;
}

export async function runIntakeCopilot(payload: {
  job_title: string;
  jd_text: string;
  job_family?: string | null;
  locale: "en" | "zh";
}): Promise<IntakeCopilotResponse> {
  const res = await apiFetch("/api/v1/batches/intake-copilot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to run Hiring Intake Copilot");
  return res.json();
}

export interface DebriefMetrics {
  round_count: number;
  ai_score: number | null;
  avg_interviewer_score: number;
  score_spread: number;
  ai_vs_human_delta: number | null;
  verdict_counts: Record<string, number>;
  has_disagreement: boolean;
}

export interface DebriefCalibrationSuggestion {
  should_calibrate: boolean;
  original_score: number | null;
  adjusted_score: number | null;
  reason: string;
}

export interface DebriefResponse {
  task_id: string;
  candidate_label: string;
  metrics: DebriefMetrics;
  consensus_points: string[];
  divergence_points: string[];
  unresolved_risks: string[];
  recommended_decision: "OFFER" | "EXTRA_ROUND" | "HOLD" | "REJECT";
  decision_rationale: string;
  suggested_calibration_rule: DebriefCalibrationSuggestion;
  markdown_debrief: string;
  blind_masked: boolean;
  model_used: string;
  degraded: boolean;
}

export async function generateTaskDebrief(
  taskId: string,
  locale: "en" | "zh"
): Promise<DebriefResponse> {
  const res = await apiFetch(`/api/v1/tasks/${encodeURIComponent(taskId)}/debrief`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ locale }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to generate hiring debrief");
  return res.json();
}

export type ProfileStatusFlag = "NORMAL" | "STARRED" | "DO_NOT_HIRE";

export interface CandidateProfileTimelineItem {
  task_id: string;
  batch_id: string;
  job_title: string;
  job_family: string;
  filename: string;
  final_score: number | null;
  pipeline_stage: string;
  status: string;
  scorecard_count: number;
  latest_verdict: string | null;
  created_at: string;
}

export interface CandidateProfileDetail {
  id: string;
  canonical_name: string;
  status_flag: ProfileStatusFlag;
  cooldown_until: string | null;
  cooldown_active: boolean;
  last_rejected_at: string | null;
  tags: string[];
  notes: string | null;
  blind_masked: boolean;
  total_applications: number;
  timeline: CandidateProfileTimelineItem[];
  created_at: string;
  updated_at: string;
}

export async function getCandidateProfile(profileId: string): Promise<CandidateProfileDetail> {
  const res = await apiFetch(`/api/v1/candidates/profiles/${encodeURIComponent(profileId)}`);
  if (!res.ok) throw await buildApiError(res, "Failed to load candidate profile");
  return res.json();
}

export async function updateCandidateProfile(
  profileId: string,
  payload: {
    status_flag?: ProfileStatusFlag;
    tags?: string[];
    notes?: string;
    cooldown_until?: string | null;
    clear_cooldown?: boolean;
  }
): Promise<CandidateProfileDetail> {
  const res = await apiFetch(`/api/v1/candidates/profiles/${encodeURIComponent(profileId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update candidate profile");
  return res.json();
}

export async function mergeCandidateProfiles(
  sourceProfileId: string,
  targetProfileId: string
): Promise<{
  target_profile_id: string;
  merged_task_count: number;
  status_flag: string;
  total_applications: number;
}> {
  const res = await apiFetch("/api/v1/candidates/profiles/merge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source_profile_id: sourceProfileId,
      target_profile_id: targetProfileId,
    }),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to merge candidate profiles");
  return res.json();
}

export type SourceChannel =
  | "manual_upload"
  | "boss"
  | "liepin"
  | "referral"
  | "direct_apply"
  | "agency"
  | "linkedin";

export interface ApplyPortalConfig {
  batch_id: string;
  apply_slug: string;
  apply_path: string;
  apply_enabled: boolean;
  apply_expires_at: string | null;
  apply_max_submissions: number;
  current_submissions: number;
}

export interface PublicApplyMeta {
  slug: string;
  job_title: string;
  job_family: string;
  jd_summary: string;
  is_open: boolean;
  closed_reason: string | null;
  remaining_slots: number;
  expires_at: string | null;
}

export interface PublicApplySubmitResponse {
  accepted: boolean;
  submission_ref: string;
  job_title: string;
  source_channel: string;
  message: string;
}

export async function updateBatchApplyPortal(
  batchId: string,
  payload: {
    apply_enabled?: boolean;
    expires_in_days?: number | null;
    clear_expiry?: boolean;
    max_submissions?: number;
    regenerate_slug?: boolean;
  }
): Promise<ApplyPortalConfig> {
  const res = await apiFetch(`/api/v1/batches/${encodeURIComponent(batchId)}/apply-portal`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await buildApiError(res, "Failed to update apply portal");
  return res.json();
}

export async function getPublicApplyMeta(slug: string): Promise<PublicApplyMeta> {
  const res = await apiFetch(
    `/api/v1/public/apply/${encodeURIComponent(slug)}`,
    {},
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw await buildApiError(res, "Apply portal unavailable");
  return res.json();
}

export async function submitPublicApplication(
  slug: string,
  form: FormData
): Promise<PublicApplySubmitResponse> {
  const res = await apiFetch(
    `/api/v1/public/apply/${encodeURIComponent(slug)}`,
    { method: "POST", body: form },
    { skipAuth: true, emitUnauthorized: false }
  );
  if (!res.ok) throw await buildApiError(res, "Failed to submit application");
  return res.json();
}

export interface RecruitingOpsResponse {
  window_days: number | null;
  job_family: string;
  total_candidates: number;
  funnel: Array<{ stage: string; count: number; conversion_from_prev_pct: number }>;
  time_to_stage_days: {
    new_to_shortlisted_median: number | null;
    shortlisted_to_interviewing_median: number | null;
    interviewing_to_offer_median: number | null;
  };
  channel_roi: Array<{
    channel: string;
    total: number;
    s_a_count: number;
    s_a_rate: number;
    interview_count: number;
    offer_count: number;
  }>;
  batch_health: Array<{
    batch_id: string;
    job_title: string;
    job_family: string;
    total_files: number;
    shortlisted_count: number;
    offer_count: number;
    days_open: number;
  }>;
}

export async function getRecruitingOps(params?: {
  days?: string;
  jobFamily?: string;
}): Promise<RecruitingOpsResponse> {
  const qs = new URLSearchParams();
  if (params?.days) qs.set("days", params.days);
  if (params?.jobFamily && params.jobFamily !== "all") {
    qs.set("job_family", params.jobFamily);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await apiFetch(`/api/v1/system/recruiting-ops${suffix}`);
  if (!res.ok) throw await buildApiError(res, "Failed to load recruiting analytics");
  return res.json();
}
