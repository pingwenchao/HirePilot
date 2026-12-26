"""Unit tests for Issue #14: Online Eval Harness & Model/Rubric A/B Arena."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

import app.api.evals as evals_api
import app.services.eval_harness as eval_harness_mod
from app.auth.deps import get_active_scope, get_current_user
from app.db.session import get_db
from app.main import create_app
from app.services.eval_harness import (
    build_eval_config,
    compute_spearman_rho,
    run_ab_evaluation,
)
from app.worker import ResumeWorker


@pytest.mark.asyncio
async def test_spearman_and_eval_harness_metrics() -> None:
    assert compute_spearman_rho([4, 3, 2, 1], [90, 80, 70, 60]) == 1.0
    assert compute_spearman_rho([4, 3, 2, 1], [60, 70, 80, 90]) == -1.0
    assert compute_spearman_rho([3, 3, 1], [80, 80, 50]) == 1.0
    assert compute_spearman_rho([1], [50]) == 0.0

    # Tiered Routing vs Frontier-Only on golden_backend_v1
    cfg_tiered = build_eval_config(
        dataset_id="golden_backend_v1",
        preset="tiered_vs_frontier",
        execution_mode="mock",
    )
    metrics, per_resume, total_tokens, total_cost = await run_ab_evaluation(config_json=cfg_tiered)
    assert len(per_resume) == 10
    assert total_tokens > 0
    assert total_cost > Decimal(0)
    assert "variant_a" in metrics and "variant_b" in metrics and "delta" in metrics
    va = metrics["variant_a"]
    vb = metrics["variant_b"]
    delta = metrics["delta"]
    for key in (
        "spearman_rho",
        "anti_inflation_recall",
        "grounding_pass_rate",
        "top_k_precision",
        "p95_latency_ms",
        "estimated_cost",
    ):
        assert key in va and key in vb
    assert delta["cost_savings_pct"] > 0
    assert va["estimated_cost"] < vb["estimated_cost"]
    assert va["grounding_pass_rate"] >= 0.8
    assert delta["p95_latency_delta_ms"] < 0
    sample_row = per_resume[0]
    for k in ("score_a", "score_b", "score_delta", "regression", "flagged_a", "flagged_b"):
        assert k in sample_row

    # Memory ablation preset
    cfg_mem = build_eval_config(
        dataset_id="golden_fullstack_v1",
        preset="memory_ablation",
        execution_mode="mock",
    )
    metrics_m, per_resume_m, _, _ = await run_ab_evaluation(config_json=cfg_mem)
    assert len(per_resume_m) == 8
    assert metrics_m["variant_a"]["label"] == "Memory ON"
    assert metrics_m["variant_b"]["label"] == "Memory OFF"


@pytest.mark.asyncio
async def test_eval_api_create_enqueues_stream_list_detail_and_rbac(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)
    user = SimpleNamespace(id=uuid4(), role="user", name="Owner")
    owner_scope = SimpleNamespace(
        user=user,
        workspace=None,
        workspace_id=None,
        role="owner",
        can_write=True,
    )
    viewer_scope = SimpleNamespace(
        user=SimpleNamespace(id=uuid4(), role="user", name="Viewer"),
        workspace=SimpleNamespace(id=uuid4()),
        workspace_id=uuid4(),
        role="viewer",
        can_write=False,
    )

    enqueued_calls: list[dict] = []

    async def fake_enqueue(redis, *, stream_key, eval_run_id, owner_id=None, workspace_id=None):
        enqueued_calls.append(
            {
                "stream_key": stream_key,
                "eval_run_id": eval_run_id,
                "owner_id": owner_id,
                "workspace_id": workspace_id,
            }
        )
        return "1-0"

    monkeypatch.setattr(evals_api, "enforce_rate_limit", AsyncMock(return_value=None))
    monkeypatch.setattr(evals_api, "get_redis", lambda: MagicMock())
    monkeypatch.setattr(evals_api, "ensure_consumer_group", AsyncMock(return_value=None))
    monkeypatch.setattr(evals_api, "enqueue_eval_run", fake_enqueue)

    stored_runs: dict = {}

    def fake_add(obj):
        if getattr(obj, "created_at", None) is None:
            obj.created_at = now
        if getattr(obj, "updated_at", None) is None:
            obj.updated_at = now
        if getattr(obj, "total_tokens", None) is None:
            obj.total_tokens = 0
        if getattr(obj, "estimated_cost", None) is None:
            obj.estimated_cost = Decimal(0)
        stored_runs[obj.id] = obj

    res_list = MagicMock()
    fake_db = MagicMock()
    fake_db.add = fake_add
    fake_db.commit = AsyncMock()
    fake_db.refresh = AsyncMock()
    fake_db.get = AsyncMock(side_effect=lambda model, pk: stored_runs.get(pk))
    fake_db.execute = AsyncMock(side_effect=lambda _stmt: res_list)

    app = create_app()
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_active_scope] = lambda: owner_scope

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Catalog
        r_cat = await client.get("/api/v1/evals/datasets")
        assert r_cat.status_code == 200
        cat = r_cat.json()
        assert len(cat["datasets"]) >= 2
        assert len(cat["presets"]) == 3

        # 2. Create run enqueues to Redis Streams
        r_create = await client.post(
            "/api/v1/evals/runs",
            json={
                "dataset_id": "golden_backend_v1",
                "preset": "tiered_vs_frontier",
                "execution_mode": "mock",
            },
        )
        assert r_create.status_code == 201
        created = r_create.json()
        assert created["status"] == "PENDING"
        assert len(enqueued_calls) == 1
        assert enqueued_calls[0]["eval_run_id"] == created["id"]

        # 3. List runs
        res_list.scalars.return_value.all.return_value = list(stored_runs.values())
        r_list = await client.get("/api/v1/evals/runs")
        assert r_list.status_code == 200
        assert r_list.json()["count"] == 1

        # 4. Detail
        r_det = await client.get(f"/api/v1/evals/runs/{created['id']}")
        assert r_det.status_code == 200
        assert r_det.json()["id"] == created["id"]

        # 5. Viewer cannot create eval run
        app.dependency_overrides[get_active_scope] = lambda: viewer_scope
        r_viewer = await client.post(
            "/api/v1/evals/runs",
            json={"dataset_id": "golden_backend_v1", "preset": "tiered_vs_frontier"},
        )
        assert r_viewer.status_code == 403


@pytest.mark.asyncio
async def test_worker_dispatches_eval_run_message(monkeypatch: pytest.MonkeyPatch) -> None:
    run_id = uuid4()
    fake_run = SimpleNamespace(
        id=run_id,
        execution_mode="mock",
        owner_id=uuid4(),
        workspace_id=None,
    )

    fake_session = MagicMock()
    fake_session.get = AsyncMock(return_value=fake_run)

    class _FakeSessionCtx:
        async def __aenter__(self):
            return fake_session

        async def __aexit__(self, *_args):
            return None

    fake_redis = MagicMock()
    fake_redis.set = AsyncMock(return_value=True)
    fake_redis.eval = AsyncMock(return_value=1)
    fake_redis.xack = AsyncMock(return_value=1)

    called_ids: list = []

    async def fake_execute(session_factory, eid, *, byok_override=None):
        called_ids.append(eid)

    monkeypatch.setattr(eval_harness_mod, "execute_eval_run", fake_execute)

    worker = ResumeWorker(
        redis=fake_redis,
        session_factory=lambda: _FakeSessionCtx(),  # type: ignore[arg-type]
    )
    await worker.process_message(
        "1700000000000-0",
        {"job_type": "eval_run", "eval_run_id": str(run_id)},
    )
    assert called_ids == [run_id]
    fake_redis.xack.assert_awaited_once()
