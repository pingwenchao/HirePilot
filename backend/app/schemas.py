from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class BatchCreateResponse(BaseModel):
    batch_id: UUID
    job_title: str
    job_family: str = "engineering"
    billing_mode: str = "free"
    status: str
    total_files: int
    cached_files: int
    task_ids: list[UUID]


class TaskSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    batch_id: UUID
    workspace_id: UUID | None = None
    effective_role: str = "owner"
    filename: str
    file_sha256: str
    status: str
    retry_count: int
    final_score: float | None = None
    sub_scores: dict[str, Any] | None = None
    inflation_flags: list[Any] | dict[str, Any] | None = None
    model_tier_used: str | None = None
    pipeline_stage: str = "NEW"
    source_channel: str = "manual_upload"
    reviewer_notes: str | None = None
    candidate_profile_id: UUID | None = None
    profile_flag: str | None = None
    cooldown_until: datetime | None = None
    cooldown_active: bool = False
    prior_applications_count: int = 0
    cooldown_alert: str | None = None
    token_usage: int
    latency_ms: int
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class BatchDetailResponse(BaseModel):
    id: UUID
    workspace_id: UUID | None = None
    effective_role: str = "owner"
    job_title: str
    job_family: str = "engineering"
    jd_text: str
    rubric_json: dict[str, Any] | None = None
    billing_mode: str = "free"
    apply_slug: str | None = None
    apply_enabled: bool = False
    apply_expires_at: datetime | None = None
    apply_max_submissions: int = 100
    blind_mode: bool = False
    blind_feedback_mode: bool = False
    blind_revealed: bool = False
    allow_csv_export: bool = True
    dlp_pii_masked: bool = False
    status: str
    total_files: int
    completed_files: int
    failed_files: int
    total_tokens: int
    estimated_cost: float
    cache_hit_count: int
    cache_hit_rate: float
    created_at: datetime
    updated_at: datetime
    tasks: list[TaskSummary]


class BatchRevealResponse(BaseModel):
    batch_id: UUID
    blind_mode: bool
    blind_revealed: bool
    blind_revealed_at: datetime | None = None


class TaskDetailResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    batch_id: UUID
    workspace_id: UUID | None = None
    effective_role: str = "owner"
    job_family: str = "engineering"
    blind_masked: bool = False
    filename: str
    file_sha256: str
    raw_text: str | None = None
    parsed_sections: dict[str, Any] | None = None
    status: str
    retry_count: int
    checkpoint_state: dict[str, Any] | None = None
    github_verification: dict[str, Any] | None = None
    final_score: float | None = None
    sub_scores: dict[str, Any] | None = None
    evidence_quotes: list[Any] | dict[str, Any] | None = None
    inflation_flags: list[Any] | dict[str, Any] | None = None
    interview_questions: list[Any] | dict[str, Any] | None = None
    model_tier_used: str | None = None
    pipeline_stage: str = "NEW"
    source_channel: str = "manual_upload"
    reviewer_notes: str | None = None
    candidate_profile_id: UUID | None = None
    profile_flag: str | None = None
    cooldown_until: datetime | None = None
    cooldown_active: bool = False
    prior_applications_count: int = 0
    cooldown_alert: str | None = None
    token_usage: int
    latency_ms: int
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class RetryFailedResponse(BaseModel):
    batch_id: UUID
    requeued_count: int
    task_ids: list[UUID]


class BatchListItem(BaseModel):
    id: str
    job_title: str
    job_family: str = "engineering"
    billing_mode: str = "free"
    apply_slug: str | None = None
    apply_enabled: bool = False
    apply_expires_at: datetime | None = None
    apply_max_submissions: int = 100
    blind_mode: bool = False
    blind_feedback_mode: bool = False
    blind_revealed: bool = False
    status: str
    total_files: int
    completed_files: int
    failed_files: int
    total_tokens: int
    estimated_cost: float
    created_at: str


class BatchListResponse(BaseModel):
    count: int
    has_more: bool = False
    items: list[BatchListItem]


class BenchmarkItemOut(BaseModel):
    id: str
    role_category: str
    section_type: str
    tier_label: str
    content: str
    is_system: bool = True
    is_workspace: bool = False
    metadata: dict[str, Any] | None = None


class BenchmarkListResponse(BaseModel):
    count: int
    has_more: bool = False
    items: list[BenchmarkItemOut]


class TaskFeedbackItem(BaseModel):
    id: str
    role_category: str
    original_score: float
    adjusted_score: float
    reason: str
    created_at: str


class TaskFeedbackListResponse(BaseModel):
    count: int
    items: list[TaskFeedbackItem]


class MemoryRuleItem(BaseModel):
    id: str
    resume_task_id: str | None = None
    role_category: str
    original_score: float
    adjusted_score: float
    reason: str
    created_at: str


class MemoryRuleListResponse(BaseModel):
    count: int
    items: list[MemoryRuleItem]


class CopilotQuestion(BaseModel):
    question: str
    rationale: str
    strong_signal: str
    red_flag: str


class CopilotResponse(BaseModel):
    task_id: UUID
    focus: str
    questions: list[CopilotQuestion]
    model_used: str
    degraded: bool = False


class BatchAnalyticsPoint(BaseModel):
    id: str
    job_title: str
    total_files: int
    completed_files: int
    avg_score: float | None = None
    flagged_count: int = 0
    shortlisted_count: int = 0
    created_at: str


class SystemMetricsResponse(BaseModel):
    runtime: dict[str, Any]
    counts: dict[str, Any]
    tier_distribution: dict[str, int]
    score_buckets: dict[str, int] = {}
    pipeline_counts: dict[str, int] = {}
    insights: dict[str, Any] = {}
    recent_batches: list[BatchAnalyticsPoint] = []
    quota: dict[str, Any] = {}
    queue: dict[str, Any]


class TaskRerunResponse(BaseModel):
    task_id: UUID
    batch_id: UUID
    status: str


class CandidateCompareHighlight(BaseModel):
    task_id: UUID
    filename: str
    strength: str
    risk: str
    interview_focus: str


class BatchCompareResponse(BaseModel):
    batch_id: UUID
    winner_filename: str
    executive_summary: str
    candidate_highlights: list[CandidateCompareHighlight]
    model_used: str
    degraded: bool = False


class TalentPoolItem(BaseModel):
    id: UUID
    batch_id: UUID
    job_title: str
    filename: str
    status: str
    final_score: float | None = None
    sub_scores: dict[str, Any] | None = None
    inflation_flags: list[Any] | dict[str, Any] | None = None
    model_tier_used: str | None = None
    pipeline_stage: str = "NEW"
    source_channel: str = "manual_upload"
    reviewer_notes: str | None = None
    candidate_profile_id: UUID | None = None
    profile_flag: str | None = None
    cooldown_until: datetime | None = None
    cooldown_active: bool = False
    prior_applications_count: int = 0
    cooldown_alert: str | None = None
    skills: list[str] = []
    token_usage: int = 0
    latency_ms: int = 0
    created_at: datetime


class TalentPoolListResponse(BaseModel):
    count: int
    has_more: bool = False
    items: list[TalentPoolItem]


class StageUpdateResponse(BaseModel):
    task_id: UUID
    pipeline_stage: str
    reviewer_notes: str | None = None


class BulkStageResponse(BaseModel):
    batch_id: UUID
    pipeline_stage: str
    updated_count: int


class UserQuotaOut(BaseModel):
    role: str
    plan: str = "free"  # "guest_free" | "free" | "byok"
    byok_unlocked: bool = False
    byok_source: str = "none"  # "none" | "user" | "workspace"
    batches_used: int = 0
    max_batches: int
    max_files_per_batch: int
    max_workspaces: int = 3
    free_resumes_used: int = 0
    free_resumes_limit: int | None = None
    free_ai_calls_used: int = 0
    free_ai_calls_limit: int | None = None


class ByokTestResponse(BaseModel):
    ok: bool
    latency_ms: int
    model: str
    detail: str


class UserPreferencesOut(BaseModel):
    default_weights: dict[str, int] | None = None
    byok_enabled: bool = False
    byok_base_url: str = ""
    byok_model: str = ""
    byok_has_key: bool = False
    byok_key_hint: str = ""


class UserProfileOut(BaseModel):
    id: UUID
    email: str | None = None
    name: str
    role: str
    preferences: UserPreferencesOut
    quota: UserQuotaOut
    access_token: str | None = None
    created_at: datetime


class AuthTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserProfileOut


class ResourceTokenResponse(BaseModel):
    token: str
    expires_in_seconds: int


class JobTemplateOut(BaseModel):
    id: UUID
    name: str
    job_title: str
    job_family: str = "engineering"
    jd_text: str
    weights_json: dict[str, Any] | None = None
    created_at: datetime
    updated_at: datetime


class JobTemplateListResponse(BaseModel):
    count: int
    items: list[JobTemplateOut]


class ShareLinkOut(BaseModel):
    id: UUID
    token: str
    batch_id: UUID
    task_id: UUID | None = None
    batch_job_title: str = ""
    task_filename: str | None = None
    expires_at: datetime | None = None
    revoked: bool = False
    created_at: datetime


class ShareLinkListResponse(BaseModel):
    count: int
    items: list[ShareLinkOut]


class PublicShareTaskOut(BaseModel):
    id: UUID
    filename: str
    status: str
    final_score: float | None = None
    sub_scores: dict[str, Any] | None = None
    evidence_quotes: list[Any] | dict[str, Any] | None = None
    inflation_flags: list[Any] | dict[str, Any] | None = None
    interview_questions: list[Any] | dict[str, Any] | None = None
    github_verification: dict[str, Any] | None = None
    parsed_sections: dict[str, Any] | None = None
    checkpoint_state: dict[str, Any] | None = None
    model_tier_used: str | None = None
    pipeline_stage: str = "NEW"
    token_usage: int = 0
    latency_ms: int = 0


class PublicShareBatchOut(BaseModel):
    id: UUID
    job_title: str
    job_family: str = "engineering"
    jd_text: str
    rubric_json: dict[str, Any] | None = None
    billing_mode: str = "free"
    apply_slug: str | None = None
    apply_enabled: bool = False
    apply_expires_at: datetime | None = None
    apply_max_submissions: int = 100
    blind_mode: bool = False
    blind_revealed: bool = False
    status: str
    total_files: int
    completed_files: int
    failed_files: int
    created_at: datetime
    tasks: list[PublicShareTaskOut] = []


class RecommendationReportRequest(BaseModel):
    locale: Literal["en", "zh"] = "en"
    audience: Literal["hiring_manager", "executive", "client"] = "hiring_manager"
    include_interview_guide: bool = True


class RecommendationHighlightItem(BaseModel):
    point: str
    evidence_quote: str
    verified: bool = True
    dimension: str = "project_depth"


class RecommendationRiskItem(BaseModel):
    point: str
    severity: Literal["medium", "high"] = "medium"
    verification_question: str


class RecommendationReportResponse(BaseModel):
    task_id: UUID
    candidate_label: str
    job_title: str
    job_family: str = "engineering"
    overall_score: float | None = None
    tier: Literal["S", "A", "B", "C"]
    audience: Literal["hiring_manager", "executive", "client"] = "hiring_manager"
    locale: Literal["en", "zh"] = "en"
    headline: str
    fit_verdict: Literal["STRONG_RECOMMEND", "RECOMMEND", "CONDITIONAL", "HOLD"]
    highlights: list[RecommendationHighlightItem]
    risks_and_checks: list[RecommendationRiskItem]
    interview_focus: list[str]
    markdown_report: str
    blind_masked: bool = False
    model_used: str = "deterministic-grounded"
    degraded: bool = False


class PublicShareResponse(BaseModel):
    kind: str  # "batch" | "task"
    created_at: datetime
    expires_at: datetime | None = None
    batch: PublicShareBatchOut
    task: PublicShareTaskOut | None = None
    one_pager: RecommendationReportResponse | None = None


class WorkspaceByokOut(BaseModel):
    byok_enabled: bool = False
    byok_base_url: str = ""
    byok_model: str = ""
    byok_has_key: bool = False
    byok_key_hint: str = ""


class WorkspaceWebhookOut(BaseModel):
    enabled: bool = False
    provider: str = "feishu"
    has_url: bool = False
    url_hint: str = ""
    events: list[str] = Field(
        default_factory=lambda: ["batch_completed", "s_tier_candidate_found"]
    )


class WorkspaceWebhookUpdateRequest(BaseModel):
    enabled: bool | None = None
    provider: Literal["feishu", "dingtalk", "wecom", "slack", "generic"] | None = None
    webhook_url: str | None = Field(default=None, max_length=512)
    clear_webhook_url: bool = False
    events: (
        list[Literal["batch_completed", "s_tier_candidate_found", "scorecard_overdue"]] | None
    ) = None


class WorkspaceEmailOut(BaseModel):
    enabled: bool = False
    provider: str = "resend"
    from_email: str = ""
    from_name: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_use_tls: bool = True
    has_secret: bool = False
    secret_hint: str = ""


class WorkspaceEmailUpdateRequest(BaseModel):
    enabled: bool | None = None
    provider: Literal["resend", "smtp"] | None = None
    from_email: str | None = Field(default=None, max_length=254)
    from_name: str | None = Field(default=None, max_length=120)
    smtp_host: str | None = Field(default=None, max_length=255)
    smtp_port: int | None = Field(default=None, ge=1, le=65535)
    smtp_username: str | None = Field(default=None, max_length=255)
    smtp_use_tls: bool | None = None
    secret: str | None = Field(default=None, max_length=500)
    clear_secret: bool = False


class WorkspaceEmailTestRequest(BaseModel):
    to_email: str | None = Field(default=None, max_length=254)


class WorkspaceEmailTestResponse(BaseModel):
    ok: bool
    provider: str
    provider_message_id: str | None = None
    message: str


class CalendarInviteRequest(BaseModel):
    start_time: datetime
    duration_minutes: int = Field(default=45, ge=15, le=240)
    meeting_url: str = Field(default="", max_length=512)
    summary: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=2000)
    attendee_email: str | None = Field(default=None, max_length=254)


class SendMessageRequest(BaseModel):
    intent: Literal["invite", "follow_up", "reject"] = "invite"
    recipient_email: str = Field(..., min_length=3, max_length=254)
    subject: str = Field(..., min_length=1, max_length=255)
    body: str = Field(..., min_length=1, max_length=8000)
    attach_ics: bool = False
    start_time: datetime | None = None
    duration_minutes: int = Field(default=45, ge=15, le=240)
    meeting_url: str = Field(default="", max_length=512)


class OutreachLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    task_id: UUID
    channel: str
    intent: str
    recipient_masked: str
    subject: str
    status: str
    provider_message_id: str | None = None
    ics_attached: bool = False
    sent_at: datetime


class OutreachLogListResponse(BaseModel):
    count: int
    items: list[OutreachLogOut]


class WorkspaceWebhookTestRequest(BaseModel):
    provider: Literal["feishu", "dingtalk", "wecom", "slack", "generic"] | None = None
    webhook_url: str | None = Field(default=None, max_length=512)


class WorkspaceWebhookTestResponse(BaseModel):
    ok: bool
    status_code: int
    provider: str
    latency_ms: int
    message: str


class AuditLogItemOut(BaseModel):
    id: UUID
    workspace_id: UUID
    actor_id: UUID | None = None
    actor_name: str
    actor_email: str | None = None
    action: str
    target_type: str
    target_id: str | None = None
    summary: str
    metadata_json: dict[str, Any] | None = None
    created_at: datetime


class AuditLogListResponse(BaseModel):
    total: int
    limit: int
    offset: int
    has_more: bool
    items: list[AuditLogItemOut]


class JdLintDimensionOut(BaseModel):
    key: str
    label: str
    score: int
    max_score: int = 25
    status: Literal["strong", "partial", "missing"]
    suggestion: str


class JdLintRequest(BaseModel):
    job_title: str = Field(..., min_length=2, max_length=128)
    jd_text: str = Field(..., min_length=15, max_length=12000)
    locale: Literal["en", "zh"] = "en"
    job_family: str | None = Field(default=None, max_length=32)


class JdLintResponse(BaseModel):
    overall_score: int
    dimensions: list[JdLintDimensionOut]
    missing_items: list[str]
    improved_jd: str
    model_used: str
    degraded: bool = False


class WorkspaceSummaryOut(BaseModel):
    id: UUID
    name: str
    description: str | None = None
    role: str
    member_count: int = 1
    byok_enabled: bool = False
    created_by: UUID | None = None
    created_at: datetime


class WorkspaceListResponse(BaseModel):
    count: int
    items: list[WorkspaceSummaryOut]


class WorkspaceMemberOut(BaseModel):
    user_id: UUID
    name: str
    email: str | None = None
    role: str
    joined_at: datetime


class WorkspaceGovernancePolicyOut(BaseModel):
    retention_days_rejected: int | None = None
    allow_member_csv_export: bool = True
    mask_pii_for_members: bool = False


class WorkspaceGovernanceUpdateRequest(BaseModel):
    retention_days_rejected: Literal[30, 90, 180] | None = None
    clear_retention: bool = False
    allow_member_csv_export: bool | None = None
    mask_pii_for_members: bool | None = None


class WorkspaceApiTokenOut(BaseModel):
    id: UUID
    name: str
    token_prefix: str
    scopes: list[str]
    expires_at: datetime | None = None
    last_used_at: datetime | None = None
    revoked_at: datetime | None = None
    created_at: datetime


class WorkspaceApiTokenCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    scopes: list[Literal["batches:read", "batches:write", "candidates:read"]] = Field(
        ..., min_length=1, max_length=3
    )
    expires_in_days: int | None = Field(default=90, ge=1, le=365)


class WorkspaceApiTokenCreateResponse(WorkspaceApiTokenOut):
    plaintext_token: str


class WorkspaceApiTokenListResponse(BaseModel):
    count: int
    items: list[WorkspaceApiTokenOut]


class WorkspaceDetailOut(BaseModel):
    id: UUID
    name: str
    description: str | None = None
    role: str
    created_by: UUID | None = None
    byok: WorkspaceByokOut
    webhook: WorkspaceWebhookOut = Field(default_factory=WorkspaceWebhookOut)
    email: WorkspaceEmailOut = Field(default_factory=WorkspaceEmailOut)
    governance: WorkspaceGovernancePolicyOut = Field(default_factory=WorkspaceGovernancePolicyOut)
    members: list[WorkspaceMemberOut]
    created_at: datetime
    updated_at: datetime


class WorkspaceInviteOut(BaseModel):
    id: UUID
    code: str
    role: str
    max_uses: int
    used_count: int
    expires_at: datetime | None = None
    revoked: bool = False
    created_at: datetime


class WorkspaceInviteListResponse(BaseModel):
    count: int
    items: list[WorkspaceInviteOut]


class PublicInvitePreviewOut(BaseModel):
    code: str
    workspace_name: str
    description: str | None = None
    role: str
    member_count: int
    valid: bool = True


class TaskCommentOut(BaseModel):
    id: UUID
    task_id: UUID
    author_id: UUID | None = None
    author_name: str
    content: str
    created_at: datetime


class TaskCommentListResponse(BaseModel):
    count: int
    items: list[TaskCommentOut]


class ScorecardQuestionItem(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    question: str = Field(min_length=1, max_length=1000)
    rationale: str | None = Field(default=None, max_length=600)
    strong_signal: str | None = Field(default=None, max_length=500)
    red_flag: str | None = Field(default=None, max_length=500)


class ScorecardAnswerItem(BaseModel):
    question_id: str = Field(min_length=1, max_length=64)
    rating: int = Field(ge=1, le=5)
    signal_hit: str | None = Field(default=None, max_length=24)  # "strong" | "red_flag" | "neutral"
    notes: str | None = Field(default=None, max_length=2000)


class CalibrationDraftOut(BaseModel):
    divergent: bool
    direction: str  # "false_positive" | "false_negative" | "aligned"
    ai_score: float
    verdict: str
    suggested_score: float
    reason: str


class ScorecardOut(BaseModel):
    id: UUID
    task_id: UUID
    token: str
    round_name: str
    interviewer_name: str | None = None
    questions: list[ScorecardQuestionItem]
    responses: list[ScorecardAnswerItem] | None = None
    overall_verdict: str | None = None
    overall_score: float | None = None
    summary_notes: str | None = None
    status: str
    calibration_applied: bool = False
    calibration_memory_id: UUID | None = None
    calibration_draft: CalibrationDraftOut | None = None
    expires_at: datetime | None = None
    sla_due_at: datetime | None = None
    reminder_sent_at: datetime | None = None
    sla_overdue: bool = False
    redacted_until_submit: bool = False
    submitted_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class ScorecardRemindResponse(BaseModel):
    scorecard_id: UUID
    reminder_sent_at: datetime
    webhook_dispatched: bool = False
    message: str


class ScorecardListResponse(BaseModel):
    count: int
    items: list[ScorecardOut]


class PublicScorecardResponse(BaseModel):
    id: UUID
    round_name: str
    interviewer_name: str | None = None
    status: str
    job_title: str
    candidate_label: str
    ai_score: float | None = None
    skills: list[str] = []
    inflation_flags: list[Any] | dict[str, Any] | None = None
    evidence_quotes: list[Any] | dict[str, Any] | None = None
    questions: list[ScorecardQuestionItem]
    responses: list[ScorecardAnswerItem] | None = None
    overall_verdict: str | None = None
    overall_score: float | None = None
    summary_notes: str | None = None
    expires_at: datetime | None = None
    submitted_at: datetime | None = None


class CandidateCrossRoleItem(BaseModel):
    task_id: UUID
    batch_id: UUID
    job_title: str
    final_score: float | None = None
    pipeline_stage: str = "NEW"
    status: str
    created_at: datetime


class SemanticCandidateHit(BaseModel):
    id: UUID
    batch_id: UUID
    job_title: str
    job_family: str = "engineering"
    filename: str
    file_sha256: str
    status: str
    final_score: float | None = None
    pipeline_stage: str = "NEW"
    skills: list[str] = []
    inflation_flags: list[Any] | dict[str, Any] | None = None
    match_score: float = 0.0
    matched_snippet: str = ""
    cross_role_count: int = 1
    blind_masked: bool = False
    created_at: datetime


class SemanticSearchResponse(BaseModel):
    query: str
    mode: str  # "hybrid" | "lexical"
    count: int
    items: list[SemanticCandidateHit]


class CandidateHistoryResponse(BaseModel):
    file_sha256: str
    count: int
    items: list[CandidateCrossRoleItem]


class DraftMessageRequest(BaseModel):
    intent: Literal["invite", "reject", "follow_up"] = "invite"
    channel: Literal["email", "recruiter_chat", "wechat"] = "email"
    locale: Literal["en", "zh"] = "en"
    custom_context: str | None = Field(default=None, max_length=400)


class DraftMessageResponse(BaseModel):
    task_id: UUID
    intent: str
    channel: str
    locale: str
    subject: str | None = None
    body: str
    grounded_quotes: list[str] = Field(default_factory=list)
    model_used: str
    degraded: bool = False


class ExecutiveBriefRequest(BaseModel):
    locale: Literal["en", "zh"] = "en"
    top_n: int = Field(default=3, ge=1, le=5)


class ExecutiveBriefResponse(BaseModel):
    batch_id: UUID
    locale: str
    markdown: str
    top_candidates_count: int
    model_used: str
    degraded: bool = False


class EvalDatasetOut(BaseModel):
    id: str
    name: str
    name_zh: str
    description: str
    description_zh: str
    job_title: str
    resume_count: int
    tier_counts: dict[str, int]
    inflated_count: int


class EvalPresetOut(BaseModel):
    id: str
    name: str
    name_zh: str
    description: str
    description_zh: str
    variant_a_label: str
    variant_b_label: str


class EvalCatalogResponse(BaseModel):
    datasets: list[EvalDatasetOut]
    presets: list[EvalPresetOut]


class EvalCustomItemIn(BaseModel):
    candidate_id: str = Field(..., min_length=1, max_length=64)
    raw_text: str = Field(..., min_length=20, max_length=12000)
    expected_tier: Literal["S", "A", "B", "C"]
    is_inflated_negative: bool = False


class EvalRunCreateRequest(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    dataset_id: str = Field(default="golden_backend_v1", max_length=64)
    preset: Literal["tiered_vs_frontier", "memory_ablation", "rubric_ab"] = "tiered_vs_frontier"
    execution_mode: Literal["mock", "live"] = "mock"
    variant_b_weights: dict[str, int] | None = None
    custom_items: list[EvalCustomItemIn] | None = Field(default=None, min_length=3, max_length=12)


class EvalRunSummaryOut(BaseModel):
    id: UUID
    name: str
    dataset_id: str
    preset: str
    execution_mode: str
    status: str
    metrics_json: dict[str, Any] | None = None
    total_tokens: int = 0
    estimated_cost: float = 0.0
    error_message: str | None = None
    created_at: datetime
    completed_at: datetime | None = None


class EvalRunDetailOut(EvalRunSummaryOut):
    config_json: dict[str, Any]
    per_resume_json: list[dict[str, Any]] | None = None


class EvalRunListResponse(BaseModel):
    count: int
    items: list[EvalRunSummaryOut]


class MatchRolesRequest(BaseModel):
    include_templates: bool = True
    include_batches: bool = True
    limit: int = Field(default=5, ge=1, le=20)


class RoleMatchItem(BaseModel):
    target_type: Literal["batch", "template"]
    target_id: UUID
    title: str
    job_family: str = "engineering"
    match_score: float = 0.0
    matched_skills: list[str] = []
    gap_skills: list[str] = []
    already_in_batch: bool = False


class MatchRolesResponse(BaseModel):
    mode: Literal["hybrid", "lexical"]
    task_id: UUID
    items: list[RoleMatchItem]


class SuggestDormantRequest(BaseModel):
    job_title: str = Field(default="", max_length=128)
    jd_text: str = Field(..., min_length=10, max_length=20000)
    job_family: str | None = None
    exclude_rejected: bool = True
    exclude_batch_id: UUID | None = None
    limit: int = Field(default=5, ge=1, le=20)


class DormantCandidateItem(BaseModel):
    task_id: UUID
    batch_id: UUID
    source_job_title: str
    source_job_family: str = "engineering"
    filename: str
    file_sha256: str
    final_score: float | None = None
    match_score: float = 0.0
    pipeline_stage: str = "NEW"
    blind_masked: bool = False
    matched_snippet: str = ""
    matched_skills: list[str] = []


class SuggestDormantResponse(BaseModel):
    mode: Literal["hybrid", "lexical"]
    count: int
    items: list[DormantCandidateItem]


class ImportCandidatesRequest(BaseModel):
    source_task_ids: list[UUID] = Field(..., min_length=1, max_length=20)


class ImportCandidatesResponse(BaseModel):
    batch_id: UUID
    imported_count: int
    skipped_count: int
    created_task_ids: list[UUID]


class StructuredTalentFilter(BaseModel):
    semantic_query: str = Field(default="", max_length=300)
    job_family: (
        Literal["engineering", "product", "sales", "design", "marketing", "operations"] | None
    ) = None
    min_score: float | None = Field(default=None, ge=0.0, le=100.0)
    max_score: float | None = Field(default=None, ge=0.0, le=100.0)
    pipeline_stage: (
        Literal["NEW", "SHORTLISTED", "INTERVIEWING", "OFFER", "REJECTED"] | None
    ) = None
    exclude_rejected: bool = False
    exclude_flagged: bool = False
    flagged_only: bool = False
    days_ago: int | None = Field(default=None, ge=1, le=3650)
    sort_by: Literal["relevance", "score_desc", "recent"] = "relevance"
    limit: int = Field(default=15, ge=1, le=50)


class NLQueryRequest(BaseModel):
    query: str = Field(default="", max_length=500)
    override_filters: StructuredTalentFilter | None = None
    limit: int = Field(default=15, ge=1, le=50)


class SuggestedActionItem(BaseModel):
    type: Literal["navigate", "new_batch"] = "navigate"
    label_zh: str
    label_en: str
    href: str


class NLQueryResponse(BaseModel):
    interpreted_filters: StructuredTalentFilter
    parser_mode: Literal["rule", "llm_refined", "override"]
    search_mode: Literal["hybrid", "lexical", "filter_only"]
    total: int
    items: list[SemanticCandidateHit]
    suggested_actions: list[SuggestedActionItem] = []


class IntakeCopilotRequest(BaseModel):
    job_title: str = Field(..., min_length=2, max_length=128)
    jd_text: str = Field(..., min_length=10, max_length=12000)
    job_family: str | None = Field(default=None, max_length=32)
    locale: Literal["en", "zh"] = "en"


class IntakeLintSummaryOut(BaseModel):
    score: int
    dimensions: list[JdLintDimensionOut]
    issues: list[str]
    strengths: list[str]


class IntakeQuestionItem(BaseModel):
    question: str
    dimension: Literal["experience", "project_depth", "impact", "originality"]
    why_it_matters: str


class IntakeCopilotResponse(BaseModel):
    job_family: str
    lint_summary: IntakeLintSummaryOut
    rewritten_jd: str
    intake_questions: list[IntakeQuestionItem]
    recommended_weights: dict[str, int]
    weight_rationale: str
    model_used: str = "deterministic-intake"
    degraded: bool = False


class DebriefRequest(BaseModel):
    locale: Literal["en", "zh"] = "en"


class DebriefMetricsOut(BaseModel):
    round_count: int
    ai_score: float | None = None
    avg_interviewer_score: float
    score_spread: float
    ai_vs_human_delta: float | None = None
    verdict_counts: dict[str, int]
    has_disagreement: bool


class DebriefCalibrationSuggestion(BaseModel):
    should_calibrate: bool
    original_score: float | None = None
    adjusted_score: float | None = None
    reason: str = ""


class DebriefResponse(BaseModel):
    task_id: UUID
    candidate_label: str
    metrics: DebriefMetricsOut
    consensus_points: list[str]
    divergence_points: list[str]
    unresolved_risks: list[str]
    recommended_decision: Literal["OFFER", "EXTRA_ROUND", "HOLD", "REJECT"]
    decision_rationale: str
    suggested_calibration_rule: DebriefCalibrationSuggestion
    markdown_debrief: str
    blind_masked: bool = False
    model_used: str = "deterministic-debrief"
    degraded: bool = False


class CandidateProfileTimelineItem(BaseModel):
    task_id: UUID
    batch_id: UUID
    job_title: str
    job_family: str = "engineering"
    filename: str
    final_score: float | None = None
    pipeline_stage: str = "NEW"
    status: str
    scorecard_count: int = 0
    latest_verdict: str | None = None
    created_at: datetime


class CandidateProfileResponse(BaseModel):
    id: UUID
    canonical_name: str
    status_flag: Literal["NORMAL", "STARRED", "DO_NOT_HIRE"] = "NORMAL"
    cooldown_until: datetime | None = None
    cooldown_active: bool = False
    last_rejected_at: datetime | None = None
    tags: list[str] = []
    notes: str | None = None
    blind_masked: bool = False
    total_applications: int = 0
    timeline: list[CandidateProfileTimelineItem] = []
    created_at: datetime
    updated_at: datetime


class CandidateProfileUpdateRequest(BaseModel):
    status_flag: Literal["NORMAL", "STARRED", "DO_NOT_HIRE"] | None = None
    tags: list[str] | None = Field(default=None, max_length=15)
    notes: str | None = Field(default=None, max_length=4000)
    cooldown_until: datetime | None = None
    clear_cooldown: bool = False


class CandidateProfileMergeRequest(BaseModel):
    source_profile_id: UUID
    target_profile_id: UUID


class CandidateProfileMergeResponse(BaseModel):
    target_profile_id: UUID
    merged_task_count: int
    status_flag: str
    total_applications: int


class ApplyPortalUpdateRequest(BaseModel):
    apply_enabled: bool | None = None
    expires_in_days: int | None = Field(default=None, ge=1, le=365)
    clear_expiry: bool = False
    max_submissions: int | None = Field(default=None, ge=1, le=500)
    regenerate_slug: bool = False


class ApplyPortalConfigResponse(BaseModel):
    batch_id: UUID
    apply_slug: str
    apply_path: str
    apply_enabled: bool
    apply_expires_at: datetime | None = None
    apply_max_submissions: int
    current_submissions: int


class PublicApplyMetaResponse(BaseModel):
    slug: str
    job_title: str
    job_family: str = "engineering"
    jd_summary: str
    is_open: bool
    closed_reason: str | None = None
    remaining_slots: int
    expires_at: datetime | None = None


class PublicApplySubmitResponse(BaseModel):
    accepted: bool = True
    submission_ref: str
    job_title: str
    source_channel: str
    message: str


class FunnelStagePoint(BaseModel):
    stage: str
    count: int
    conversion_from_prev_pct: float


class TimeToStageMetrics(BaseModel):
    new_to_shortlisted_median: float | None = None
    shortlisted_to_interviewing_median: float | None = None
    interviewing_to_offer_median: float | None = None


class ChannelRoiItem(BaseModel):
    channel: str
    total: int
    s_a_count: int
    s_a_rate: float
    interview_count: int
    offer_count: int


class BatchHealthItem(BaseModel):
    batch_id: UUID
    job_title: str
    job_family: str = "engineering"
    total_files: int
    shortlisted_count: int
    offer_count: int
    days_open: int


class RecruitingOpsResponse(BaseModel):
    window_days: int | None = None
    job_family: str = "all"
    total_candidates: int = 0
    funnel: list[FunnelStagePoint] = []
    time_to_stage_days: TimeToStageMetrics = Field(default_factory=TimeToStageMetrics)
    channel_roi: list[ChannelRoiItem] = []
    batch_health: list[BatchHealthItem] = []
