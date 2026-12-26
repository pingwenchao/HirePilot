import logging
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import (
    ActiveScope,
    consume_free_ai_call_quota,
    get_active_scope,
    get_current_user,
    require_scope_write,
)
from app.auth.rate_limit import enforce_rate_limit
from app.config import get_settings
from app.db.models import EvalRun, User
from app.db.redis_client import get_redis
from app.db.session import get_db
from app.queue.streams import enqueue_eval_run, ensure_consumer_group
from app.schemas import (
    EvalCatalogResponse,
    EvalDatasetOut,
    EvalPresetOut,
    EvalRunCreateRequest,
    EvalRunDetailOut,
    EvalRunListResponse,
    EvalRunSummaryOut,
)
from app.services.eval_harness import (
    GOLDEN_DATASETS,
    build_eval_config,
    list_eval_datasets,
    list_eval_presets,
)

logger = logging.getLogger("hirepilot.api.evals")

router = APIRouter(prefix="/api/v1/evals", tags=["evals"])


def _run_to_summary(run: EvalRun) -> EvalRunSummaryOut:
    return EvalRunSummaryOut(
        id=run.id,
        name=run.name,
        dataset_id=run.dataset_id,
        preset=run.preset,
        execution_mode=run.execution_mode,
        status=run.status,
        metrics_json=run.metrics_json,
        total_tokens=int(run.total_tokens or 0),
        estimated_cost=float(run.estimated_cost or 0),
        error_message=run.error_message,
        created_at=run.created_at,
        completed_at=run.completed_at,
    )


def _run_to_detail(run: EvalRun) -> EvalRunDetailOut:
    base = _run_to_summary(run)
    return EvalRunDetailOut(
        **base.model_dump(),
        config_json=run.config_json or {},
        per_resume_json=run.per_resume_json,
    )


def _assert_eval_run_in_scope(run: EvalRun | None, scope: ActiveScope) -> EvalRun:
    if run is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eval run not found.")
    if scope.workspace_id is not None:
        if run.workspace_id != scope.workspace_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eval run not found.")
    else:
        if run.workspace_id is not None or run.owner_id != scope.user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eval run not found.")
    return run


@router.get("/datasets", response_model=EvalCatalogResponse)
async def get_eval_catalog(
    _current_user: Annotated[User, Depends(get_current_user)],
) -> EvalCatalogResponse:
    return EvalCatalogResponse(
        datasets=[EvalDatasetOut(**d) for d in list_eval_datasets()],
        presets=[EvalPresetOut(**p) for p in list_eval_presets()],
    )


@router.post("/runs", response_model=EvalRunDetailOut, status_code=status.HTTP_201_CREATED)
async def create_eval_run(
    payload: EvalRunCreateRequest,
    request: Request,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> EvalRunDetailOut:
    await enforce_rate_limit(request, bucket="eval_runs", max_requests=15, window_seconds=600)
    require_scope_write(scope)

    dataset_id = payload.dataset_id.strip()
    custom_items_dicts = None
    if dataset_id == "custom_inline":
        if not payload.custom_items or len(payload.custom_items) < 3:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="custom_inline requires at least 3 annotated custom_items.",
            )
        custom_items_dicts = [item.model_dump() for item in payload.custom_items]
        ds_label = "Custom Set"
    elif dataset_id in GOLDEN_DATASETS:
        ds_label = str(GOLDEN_DATASETS[dataset_id]["name"])
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown dataset_id '{dataset_id}'.",
        )

    if payload.execution_mode == "live":
        await consume_free_ai_call_quota(db, scope.user, 1, workspace=scope.workspace)

    config_json = build_eval_config(
        dataset_id=dataset_id,
        preset=payload.preset,
        execution_mode=payload.execution_mode,
        variant_b_weights=payload.variant_b_weights,
        custom_items=custom_items_dicts,
    )
    preset_labels = {
        "tiered_vs_frontier": "Tiered vs Frontier",
        "memory_ablation": "Memory ON vs OFF",
        "rubric_ab": "Rubric Weight A/B",
    }
    clean_name = (payload.name or "").strip() or f"{ds_label} · {preset_labels.get(payload.preset, payload.preset)}"

    run = EvalRun(
        id=uuid4(),
        owner_id=scope.user.id,
        workspace_id=scope.workspace_id,
        name=clean_name[:128],
        dataset_id=dataset_id,
        preset=payload.preset,
        execution_mode=payload.execution_mode,
        config_json=config_json,
        status="PENDING",
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)

    settings = get_settings()
    redis = get_redis()
    try:
        await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
        await enqueue_eval_run(
            redis,
            stream_key=settings.redis_stream_key,
            eval_run_id=str(run.id),
            owner_id=str(scope.user.id),
            workspace_id=str(scope.workspace_id) if scope.workspace_id else None,
        )
    except Exception:
        logger.exception("Failed to enqueue eval_run %s to Redis Streams", run.id)
        run.status = "FAILED"
        run.error_message = "Unable to enqueue evaluation job to worker stream."
        await db.commit()
        await db.refresh(run)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Evaluation queue is temporarily unavailable. Please retry.",
        ) from None

    return _run_to_detail(run)


@router.get("/runs", response_model=EvalRunListResponse)
async def list_eval_runs(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> EvalRunListResponse:
    stmt = select(EvalRun).order_by(desc(EvalRun.created_at)).limit(20)
    if scope.workspace_id is not None:
        stmt = stmt.where(EvalRun.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            EvalRun.workspace_id.is_(None),
            EvalRun.owner_id == scope.user.id,
        )
    rows = list((await db.execute(stmt)).scalars().all())
    return EvalRunListResponse(
        count=len(rows),
        items=[_run_to_summary(r) for r in rows],
    )


@router.get("/runs/{run_id}", response_model=EvalRunDetailOut)
async def get_eval_run(
    run_id: UUID,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> EvalRunDetailOut:
    run = _assert_eval_run_in_scope(await db.get(EvalRun, run_id), scope)
    return _run_to_detail(run)


@router.delete("/runs/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_eval_run(
    run_id: UUID,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    require_scope_write(scope)
    run = _assert_eval_run_in_scope(await db.get(EvalRun, run_id), scope)
    await db.delete(run)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
