from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class BatchCreateResponse(BaseModel):
    batch_id: UUID
    job_title: str
    status: str
    total_files: int
    cached_files: int
    task_ids: list[UUID]


class TaskSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    batch_id: UUID
    filename: str
    file_sha256: str
    status: str
    retry_count: int
    final_score: float | None = None
    sub_scores: dict[str, Any] | None = None
    inflation_flags: list[Any] | dict[str, Any] | None = None
    model_tier_used: str | None = None
    pipeline_stage: str = "NEW"
    reviewer_notes: str | None = None
    token_usage: int
    latency_ms: int
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class BatchDetailResponse(BaseModel):
    id: UUID
    job_title: str
    jd_text: str
    rubric_json: dict[str, Any] | None = None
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


class TaskDetailResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    batch_id: UUID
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
    reviewer_notes: str | None = None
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
    status: str
    total_files: int
    completed_files: int
    failed_files: int
    total_tokens: int
    estimated_cost: float
    created_at: str


class BatchListResponse(BaseModel):
    count: int
    items: list[BatchListItem]


class BenchmarkItemOut(BaseModel):
    id: str
    role_category: str
    section_type: str
    tier_label: str
    content: str
    is_system: bool = True
    metadata: dict[str, Any] | None = None


class BenchmarkListResponse(BaseModel):
    count: int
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
    reviewer_notes: str | None = None
    skills: list[str] = []
    token_usage: int = 0
    latency_ms: int = 0
    created_at: datetime


class TalentPoolListResponse(BaseModel):
    count: int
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
    batches_used: int = 0
    max_batches: int
    max_files_per_batch: int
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
    jd_text: str
    rubric_json: dict[str, Any] | None = None
    status: str
    total_files: int
    completed_files: int
    failed_files: int
    created_at: datetime
    tasks: list[PublicShareTaskOut] = []


class PublicShareResponse(BaseModel):
    kind: str  # "batch" | "task"
    created_at: datetime
    expires_at: datetime | None = None
    batch: PublicShareBatchOut
    task: PublicShareTaskOut | None = None
