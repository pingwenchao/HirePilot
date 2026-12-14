from decimal import Decimal
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import infer_role_category
from app.agent.memory import list_task_feedback, store_calibration_feedback
from app.db.models import ResumeTask, ScreeningBatch
from app.db.session import get_db
from app.rag.embeddings import EmbeddingServiceError
from app.schemas import TaskDetailResponse, TaskFeedbackItem, TaskFeedbackListResponse

router = APIRouter(prefix="/api/v1/tasks", tags=["tasks"])


class FeedbackRequest(BaseModel):
    adjusted_score: float = Field(..., ge=0.0, le=100.0)
    reason: str = Field(..., min_length=3, max_length=1000)
    role_category: str | None = Field(default=None, max_length=64)


class FeedbackResponse(BaseModel):
    id: UUID
    resume_task_id: UUID
    role_category: str
    original_score: float
    adjusted_score: float
    reason: str


@router.get("/{task_id}", response_model=TaskDetailResponse)
async def get_task_detail(
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskDetailResponse:
    task = await db.get(ResumeTask, task_id)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    return TaskDetailResponse.model_validate(task)


@router.post(
    "/{task_id}/feedback",
    response_model=FeedbackResponse,
    status_code=status.HTTP_201_CREATED,
)
async def submit_task_feedback(
    task_id: UUID,
    payload: FeedbackRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> FeedbackResponse:
    task = await db.get(ResumeTask, task_id)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    batch = await db.get(ScreeningBatch, task.batch_id)
    role_category = payload.role_category
    if not role_category:
        if batch and isinstance(batch.rubric_json, dict) and batch.rubric_json.get("role_category"):
            role_category = str(batch.rubric_json["role_category"])
        elif batch:
            role_category = infer_role_category(batch.job_title, batch.jd_text)
        else:
            role_category = "backend"

    try:
        memory = await store_calibration_feedback(
            db,
            task=task,
            role_category=role_category,
            adjusted_score=Decimal(f"{payload.adjusted_score:.2f}"),
            reason=payload.reason,
        )
    except EmbeddingServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    return FeedbackResponse(
        id=memory.id,
        resume_task_id=task.id,
        role_category=memory.role_category,
        original_score=float(memory.original_score),
        adjusted_score=float(memory.adjusted_score),
        reason=memory.reason,
    )


@router.get("/{task_id}/feedback", response_model=TaskFeedbackListResponse)
async def get_task_feedback(
    task_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TaskFeedbackListResponse:
    items = await list_task_feedback(db, task_id)
    return TaskFeedbackListResponse(
        count=len(items),
        items=[
            TaskFeedbackItem(
                id=str(m.id),
                role_category=m.role_category,
                original_score=float(m.original_score),
                adjusted_score=float(m.adjusted_score),
                reason=m.reason,
                created_at=m.created_at.isoformat(),
            )
            for m in items
        ],
    )
