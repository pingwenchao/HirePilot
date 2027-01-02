"""Recruiting Ops funnel, Time-to-Stage, Channel ROI, and Batch Health analytics (#23)."""

from __future__ import annotations

import statistics
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import and_, desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ActiveScope
from app.db.models import ResumeTask, ScreeningBatch
from app.schemas import (
    BatchHealthItem,
    ChannelRoiItem,
    FunnelStagePoint,
    RecruitingOpsResponse,
    TimeToStageMetrics,
)

FUNNEL_STAGES: tuple[str, ...] = ("NEW", "SHORTLISTED", "INTERVIEWING", "OFFER")
STAGE_RANK: dict[str, int] = {
    "NEW": 0,
    "SHORTLISTED": 1,
    "INTERVIEWING": 2,
    "OFFER": 3,
    "REJECTED": -1,
}


def append_stage_transition(
    task: ResumeTask,
    *,
    from_stage: str,
    to_stage: str,
    actor_id: UUID | None,
    now: datetime | None = None,
) -> None:
    if from_stage == to_stage:
        return
    ts = now or datetime.now(UTC)
    raw_history = getattr(task, "stage_history_json", None)
    existing = list(raw_history) if isinstance(raw_history, list) else []
    existing.append(
        {
            "from": from_stage,
            "to": to_stage,
            "at": ts.isoformat(),
            "actor_id": str(actor_id) if actor_id is not None else None,
        }
    )
    task.stage_history_json = existing[-20:]
    task.stage_changed_at = ts


def _parse_iso(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.strip())
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def _safe_median_days(samples: list[float]) -> float | None:
    if not samples:
        return None
    return round(float(statistics.median(samples)), 1)


def aggregate_recruiting_ops(
    *,
    task_rows: list[tuple[Any, Any]],
    batch_rows: list[Any],
    window_days: int | None,
    job_family: str,
    now: datetime | None = None,
) -> RecruitingOpsResponse:
    """Pure Python deterministic aggregation (safe on empty data, zero NaN)."""
    ref_now = now or datetime.now(UTC)
    stage_reached = {stg: 0 for stg in FUNNEL_STAGES}

    dur_new_to_short: list[float] = []
    dur_short_to_int: list[float] = []
    dur_int_to_offer: list[float] = []

    channel_buckets: dict[str, dict[str, int]] = {}
    batch_counts: dict[UUID, tuple[int, int]] = {}

    for task, batch in task_rows:
        cur_stage = str(getattr(task, "pipeline_stage", "NEW") or "NEW").upper()
        history = (
            getattr(task, "stage_history_json", None)
            if isinstance(getattr(task, "stage_history_json", None), list)
            else []
        )

        # Determine highest funnel stage reached by current state or history
        max_rank = STAGE_RANK.get(cur_stage, 0)
        first_seen_at: dict[str, datetime] = {}
        created_at = getattr(task, "created_at", None)
        if isinstance(created_at, datetime):
            created_dt = created_at if created_at.tzinfo is not None else created_at.replace(tzinfo=UTC)
            first_seen_at["NEW"] = created_dt

        for ev in history:
            if not isinstance(ev, dict):
                continue
            to_stg = str(ev.get("to") or "").upper()
            ev_dt = _parse_iso(ev.get("at"))
            if to_stg in STAGE_RANK and STAGE_RANK[to_stg] > max_rank:
                max_rank = STAGE_RANK[to_stg]
            if to_stg in FUNNEL_STAGES and ev_dt is not None and to_stg not in first_seen_at:
                first_seen_at[to_stg] = ev_dt

        # Every candidate entered NEW
        stage_reached["NEW"] += 1
        if max_rank >= 1:
            stage_reached["SHORTLISTED"] += 1
        if max_rank >= 2:
            stage_reached["INTERVIEWING"] += 1
        if max_rank >= 3:
            stage_reached["OFFER"] += 1

        if "NEW" in first_seen_at and "SHORTLISTED" in first_seen_at:
            diff = (first_seen_at["SHORTLISTED"] - first_seen_at["NEW"]).total_seconds() / 86400.0
            if diff >= 0:
                dur_new_to_short.append(diff)
        if "SHORTLISTED" in first_seen_at and "INTERVIEWING" in first_seen_at:
            diff = (first_seen_at["INTERVIEWING"] - first_seen_at["SHORTLISTED"]).total_seconds() / 86400.0
            if diff >= 0:
                dur_short_to_int.append(diff)
        if "INTERVIEWING" in first_seen_at and "OFFER" in first_seen_at:
            diff = (first_seen_at["OFFER"] - first_seen_at["INTERVIEWING"]).total_seconds() / 86400.0
            if diff >= 0:
                dur_int_to_offer.append(diff)

        ch = str(getattr(task, "source_channel", "manual_upload") or "manual_upload").strip().lower()
        bucket = channel_buckets.setdefault(
            ch, {"total": 0, "s_a_count": 0, "interview_count": 0, "offer_count": 0}
        )
        bucket["total"] += 1
        score_raw = getattr(task, "final_score", None)
        if score_raw is not None and float(score_raw) >= 72.0:
            bucket["s_a_count"] += 1
        if max_rank >= 2:
            bucket["interview_count"] += 1
        if max_rank >= 3:
            bucket["offer_count"] += 1

        bid = getattr(batch, "id", None) or getattr(task, "batch_id", None)
        if bid is not None:
            sc_cnt, off_cnt = batch_counts.get(bid, (0, 0))
            if max_rank >= 1:
                sc_cnt += 1
            if max_rank >= 3:
                off_cnt += 1
            batch_counts[bid] = (sc_cnt, off_cnt)

    funnel: list[FunnelStagePoint] = []
    prev_count = 0
    for idx, stg in enumerate(FUNNEL_STAGES):
        cnt = stage_reached[stg]
        if idx == 0:
            pct = 100.0 if cnt > 0 else 0.0
        else:
            pct = round((cnt / prev_count) * 100.0, 1) if prev_count > 0 else 0.0
        funnel.append(FunnelStagePoint(stage=stg, count=cnt, conversion_from_prev_pct=pct))
        prev_count = cnt

    channel_roi: list[ChannelRoiItem] = []
    for ch, stats in channel_buckets.items():
        tot = stats["total"]
        sa_rate = round((stats["s_a_count"] / tot) * 100.0, 1) if tot > 0 else 0.0
        channel_roi.append(
            ChannelRoiItem(
                channel=ch,
                total=tot,
                s_a_count=stats["s_a_count"],
                s_a_rate=sa_rate,
                interview_count=stats["interview_count"],
                offer_count=stats["offer_count"],
            )
        )
    channel_roi.sort(key=lambda x: (x.offer_count, x.s_a_rate, x.total), reverse=True)

    batch_health: list[BatchHealthItem] = []
    for b in batch_rows[:10]:
        sc_cnt, off_cnt = batch_counts.get(b.id, (0, 0))
        b_created = getattr(b, "created_at", None)
        if isinstance(b_created, datetime):
            c_dt = b_created if b_created.tzinfo is not None else b_created.replace(tzinfo=UTC)
            days_open = max(0, (ref_now - c_dt).days)
        else:
            days_open = 0
        batch_health.append(
            BatchHealthItem(
                batch_id=b.id,
                job_title=b.job_title,
                job_family=getattr(b, "job_family", "engineering") or "engineering",
                total_files=int(getattr(b, "total_files", 0) or 0),
                shortlisted_count=sc_cnt,
                offer_count=off_cnt,
                days_open=days_open,
            )
        )

    return RecruitingOpsResponse(
        window_days=window_days,
        job_family=job_family,
        total_candidates=len(task_rows),
        funnel=funnel,
        time_to_stage_days=TimeToStageMetrics(
            new_to_shortlisted_median=_safe_median_days(dur_new_to_short),
            shortlisted_to_interviewing_median=_safe_median_days(dur_short_to_int),
            interviewing_to_offer_median=_safe_median_days(dur_int_to_offer),
        ),
        channel_roi=channel_roi,
        batch_health=batch_health,
    )


async def compute_recruiting_ops(
    db: AsyncSession,
    scope: ActiveScope,
    *,
    days: str = "30",
    job_family: str = "all",
) -> RecruitingOpsResponse:
    window_days: int | None = None
    if days in {"7", "30", "90"}:
        window_days = int(days)
    norm_family = (job_family or "all").strip().lower()

    scope_cond = (
        ScreeningBatch.workspace_id == scope.workspace_id
        if scope.workspace_id is not None
        else and_(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    )

    task_stmt = (
        select(ResumeTask, ScreeningBatch)
        .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
        .where(scope_cond)
    )
    batch_stmt = select(ScreeningBatch).where(scope_cond)

    if norm_family != "all":
        task_stmt = task_stmt.where(ScreeningBatch.job_family == norm_family)
        batch_stmt = batch_stmt.where(ScreeningBatch.job_family == norm_family)
    if window_days is not None:
        cutoff = datetime.now(UTC) - timedelta(days=window_days)
        task_stmt = task_stmt.where(ResumeTask.created_at >= cutoff)

    batch_stmt = batch_stmt.order_by(desc(ScreeningBatch.created_at)).limit(10)

    task_rows = list((await db.execute(task_stmt)).all())
    batch_rows = list((await db.execute(batch_stmt)).scalars().all())
    return aggregate_recruiting_ops(
        task_rows=task_rows,
        batch_rows=batch_rows,
        window_days=window_days,
        job_family=norm_family,
    )
