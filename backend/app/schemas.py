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
