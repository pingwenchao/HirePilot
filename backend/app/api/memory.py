from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ActiveScope, get_active_scope, get_current_user
from app.db.models import CalibrationMemory, User, WorkspaceMember
from app.db.session import get_db
from app.schemas import MemoryRuleItem, MemoryRuleListResponse

router = APIRouter(prefix="/api/v1/memory", tags=["memory"])


@router.get("", response_model=MemoryRuleListResponse)
async def list_calibration_memory(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    role_category: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> MemoryRuleListResponse:
    stmt = select(CalibrationMemory)
    if scope.workspace_id is not None:
        stmt = stmt.where(CalibrationMemory.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            CalibrationMemory.workspace_id.is_(None),
            CalibrationMemory.owner_id == scope.user.id,
        )
    stmt = stmt.order_by(desc(CalibrationMemory.created_at)).limit(limit)
    if role_category:
        stmt = stmt.where(CalibrationMemory.role_category == role_category)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return MemoryRuleListResponse(
        count=len(rows),
        items=[
            MemoryRuleItem(
                id=str(m.id),
                resume_task_id=str(m.resume_task_id) if m.resume_task_id else None,
                role_category=m.role_category,
                original_score=float(m.original_score),
                adjusted_score=float(m.adjusted_score),
                reason=m.reason,
                created_at=m.created_at.isoformat(),
            )
            for m in rows
        ],
    )


@router.delete("/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_calibration_memory(
    memory_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    row = await db.get(CalibrationMemory, memory_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Calibration memory rule not found.",
        )
    row_ws_id = getattr(row, "workspace_id", None)
    if row_ws_id is not None:
        member = (
            await db.execute(
                select(WorkspaceMember).where(
                    WorkspaceMember.workspace_id == row_ws_id,
                    WorkspaceMember.user_id == current_user.id,
                )
            )
        ).scalar_one_or_none()
        if member is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Calibration memory rule not found.",
            )
        if member.role == "viewer":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Viewers have read-only access in this workspace.",
            )
    elif row.owner_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Calibration memory rule not found.",
        )
    await db.delete(row)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
