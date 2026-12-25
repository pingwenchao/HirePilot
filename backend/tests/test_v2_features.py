"""Unit tests for v2 product upgrades: DOCX parsing, demo batch, delete APIs, memory, copilot & metrics."""

import io
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.auth.deps import get_current_user
from app.config import Settings
from app.db.session import get_db
from app.main import create_app
from app.rag.parser import (
    DOCX_MAX_UNCOMPRESSED_BYTES,
    extract_text_from_docx_bytes,
    extract_text_from_file,
)


def _build_minimal_docx_bytes(paragraphs: list[str], table_rows: list[list[str]] | None = None) -> bytes:
    ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    p_xml = "".join(
        f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>" for text in paragraphs
    )
    tbl_xml = ""
    if table_rows:
        rows_xml = "".join(
            "<w:tr>"
            + "".join(f"<w:tc><w:p><w:r><w:t>{cell}</w:t></w:r></w:p></w:tc>" for cell in row)
            + "</w:tr>"
            for row in table_rows
        )
        tbl_xml = f"<w:tbl>{rows_xml}</w:tbl>"

    doc_xml = (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:document xmlns:w="{ns}"><w:body>{p_xml}{tbl_xml}</w:body></w:document>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", "<Types/>")
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))
    return buf.getvalue()


def test_docx_parser_extracts_paragraphs_and_tables_and_rejects_bad_inputs(tmp_path: Path) -> None:
    docx_bytes = _build_minimal_docx_bytes(
        ["Alice Zhang", "Experience"],
        table_rows=[["Skill", "FastAPI"], ["Latency", "12ms P99"]],
    )
    file_path = tmp_path / "candidate.docx"
    file_path.write_bytes(docx_bytes)

    extracted = extract_text_from_file(file_path)
    assert "Alice Zhang" in extracted
    assert "Skill | FastAPI" in extracted
    assert "Latency | 12ms P99" in extracted
    # Table rows should not be duplicated
    assert extracted.count("FastAPI") == 1

    # Corrupt zip / missing word/document.xml returns empty safely
    assert extract_text_from_docx_bytes(b"not a docx") == ""
    bad_zip = io.BytesIO()
    with zipfile.ZipFile(bad_zip, "w") as zf:
        zf.writestr("hello.txt", "world")
    assert extract_text_from_docx_bytes(bad_zip.getvalue()) == ""


def test_docx_parser_rejects_oversized_uncompressed_xml() -> None:
    giant_text = "A" * (DOCX_MAX_UNCOMPRESSED_BYTES + 1024)
    giant_docx = _build_minimal_docx_bytes([giant_text])
    with pytest.raises(ValueError, match="uncompressed limit"):
        extract_text_from_docx_bytes(giant_docx)


@pytest.mark.asyncio
async def test_upload_accepts_valid_docx_and_rejects_bad_docx(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    fake_redis = AsyncMock()
    fake_redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.enqueue_task", AsyncMock())

    app = create_app()
    fake_user = SimpleNamespace(id=uuid4(), role="user", preferences_json=None)
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=cnt_res)
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    valid_docx = _build_minimal_docx_bytes(["Python FastAPI LangGraph"])
    invalid_docx_zip = io.BytesIO()
    with zipfile.ZipFile(invalid_docx_zip, "w") as zf:
        zf.writestr("dummy.txt", "no document.xml")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        bad_resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI Engineer", "jd_text": "Python FastAPI"},
            files=[
                (
                    "files",
                    (
                        "bad.docx",
                        invalid_docx_zip.getvalue(),
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    ),
                )
            ],
        )
        assert bad_resp.status_code == 400
        assert "word/document.xml" in bad_resp.text

        ok_resp = await client.post(
            "/api/v1/batches",
            data={"job_title": "AI Engineer", "jd_text": "Python FastAPI"},
            files=[
                (
                    "files",
                    (
                        "resume.docx",
                        valid_docx,
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    ),
                )
            ],
        )
        assert ok_resp.status_code == 202
        body = ok_resp.json()
        assert body["total_files"] == 1
        assert len(body["task_ids"]) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("lang", ["en", "zh"])
async def test_create_demo_batch_en_and_zh(
    lang: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    fake_redis = AsyncMock()
    fake_redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    enqueue_mock = AsyncMock()
    monkeypatch.setattr("app.api.batches.enqueue_task", enqueue_mock)

    app = create_app()
    fake_user = SimpleNamespace(id=uuid4(), role="user", preferences_json=None)
    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=cnt_res)
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(f"/api/v1/batches/demo?lang={lang}")
        assert resp.status_code == 202
        data = resp.json()
        assert data["total_files"] == 4
        assert len(data["task_ids"]) == 4
        assert enqueue_mock.await_count == 4


@pytest.mark.asyncio
async def test_delete_batch_removes_db_row_and_upload_dir(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    upload_root = tmp_path / "uploads"
    batch_id = uuid4()
    batch_dir = upload_root / str(batch_id)
    batch_dir.mkdir(parents=True)
    (batch_dir / "resume.pdf").write_bytes(b"%PDF-1.4\n")

    test_settings = Settings(upload_dir=str(upload_root))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    app = create_app()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id)
    fake_db = MagicMock()
    fake_db.get = AsyncMock(side_effect=[fake_batch, None])
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.delete(f"/api/v1/batches/{batch_id}")
        assert resp.status_code == 204
        assert not batch_dir.exists()
        fake_db.delete.assert_awaited_once_with(fake_batch)

        not_found = await client.delete(f"/api/v1/batches/{uuid4()}")
        assert not_found.status_code == 404


@pytest.mark.asyncio
async def test_delete_benchmark_and_memory_endpoints() -> None:
    app = create_app()
    chunk_id = uuid4()
    mem_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    now = datetime.now(UTC)

    fake_mem_row = SimpleNamespace(
        id=mem_id,
        owner_id=owner_id,
        resume_task_id=uuid4(),
        role_category="agent",
        original_score=78.0,
        adjusted_score=65.0,
        reason="Tutorial project cap",
        created_at=now,
    )
    fake_scalars = MagicMock()
    fake_scalars.all.return_value = [fake_mem_row]
    fake_exec_res = MagicMock()
    fake_exec_res.scalars.return_value = fake_scalars

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=fake_exec_res)
    fake_db.get = AsyncMock(
        side_effect=[SimpleNamespace(id=chunk_id, owner_id=owner_id), None, fake_mem_row, None]
    )
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        del_chunk = await client.delete(f"/api/v1/benchmarks/{chunk_id}")
        assert del_chunk.status_code == 204
        miss_chunk = await client.delete(f"/api/v1/benchmarks/{uuid4()}")
        assert miss_chunk.status_code == 404

        mem_list = await client.get("/api/v1/memory")
        assert mem_list.status_code == 200
        assert mem_list.json()["count"] == 1
        assert mem_list.json()["items"][0]["reason"] == "Tutorial project cap"

        del_mem = await client.delete(f"/api/v1/memory/{mem_id}")
        assert del_mem.status_code == 204
        miss_mem = await client.delete(f"/api/v1/memory/{uuid4()}")
        assert miss_mem.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("locale", ["en", "zh"])
async def test_task_copilot_endpoint_mock_mode(
    locale: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_MOCK_MODE", "true")
    from app.config import get_settings

    get_settings.cache_clear()

    task_id = uuid4()
    batch_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        raw_text="Built FastAPI + Redis Streams worker with LangGraph.",
        parsed_sections={"skills": ["Python", "FastAPI", "Redis", "LangGraph"]},
        final_score=84.5,
        inflation_flags=[],
    )
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id, job_title="AI Full-Stack Engineer")

    pair_res = MagicMock()
    pair_res.one_or_none.return_value = (fake_task, fake_batch)
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=pair_res)
    fake_db.commit = AsyncMock()

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post(
                f"/api/v1/tasks/{task_id}/copilot",
                json={"focus": "Redis Streams concurrency", "locale": locale},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["task_id"] == str(task_id)
            assert data["focus"] == "Redis Streams concurrency"
            assert len(data["questions"]) == 3
            assert all(q["question"] and q["strong_signal"] and q["red_flag"] for q in data["questions"])
    finally:
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_system_metrics_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_redis = AsyncMock()
    fake_redis.xlen = AsyncMock(side_effect=[2, 0])
    fake_redis.get = AsyncMock(return_value="9999999999.0")
    monkeypatch.setattr("app.main.get_redis", lambda: fake_redis)

    batch_a = uuid4()
    batch_b = uuid4()
    now = datetime.now(UTC)

    # Scalar query mocks in exact call order of /api/v1/system/metrics
    scalar_values = [3, 12, 10, 1, 15, 4]
    one_sequences = [
        (42000, 0.0321),
        (72.3, 5, 3, 2, 1, 1, 1, 1, 2),  # avg_score, scored_cnt, top_pick, 85+, 72+, 55+, 0+, flagged, cache_hit
        (0, 0, 0, 0, 0),  # sc_agg_row: submitted, hire, top_int, top_pass, calibrated
    ]
    all_sequences = [
        [("light_only", 6), ("light_plus_frontier", 4), ("fallback", 1)],
        [("NEW", 5), ("SHORTLISTED", 4), ("INTERVIEWING", 2), ("REJECTED", 1)],
        [
            (batch_a, "AI Full-Stack Engineer", 2, 2, now),
            (batch_b, "Backend Engineer", 1, 1, now),
        ],
        [
            (batch_a, 88.8, 0, 2),
            (batch_b, 64.0, 1, 0),
        ],
    ]
    call_idx = 0
    one_idx = 0
    all_idx = 0

    class _MockResult:
        def __init__(self, mode: str, val=None) -> None:
            self._mode = mode
            self._val = val

        def scalar_one(self):
            return self._val

        def one(self):
            return self._val

        def all(self):
            return self._val

    async def fake_execute(stmt):
        nonlocal call_idx, one_idx, all_idx
        if call_idx < len(scalar_values):
            val = scalar_values[call_idx]
            call_idx += 1
            return _MockResult("scalar", val)
        sql_txt = str(stmt).upper()
        if "GROUP BY" not in sql_txt and "ORDER BY" not in sql_txt and one_idx < len(one_sequences):
            val = one_sequences[one_idx]
            one_idx += 1
            return _MockResult("one", val)
        rows = all_sequences[all_idx]
        all_idx += 1
        return _MockResult("all", rows)

    fake_db = MagicMock()
    fake_db.execute = fake_execute

    app = create_app()
    fake_user = SimpleNamespace(id=uuid4(), role="user", preferences_json=None)

    async def override_metrics_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_metrics_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/system/metrics")
        assert resp.status_code == 200
        body = resp.json()
        assert body["counts"]["batches"] == 3
        assert body["counts"]["tasks"] == 12
        assert body["counts"]["total_tokens"] == 42000
        assert body["tier_distribution"]["light_only"] == 6
        assert body["tier_distribution"]["light_plus_frontier"] == 4
        assert body["tier_distribution"]["fallback"] == 1
        assert body["pipeline_counts"]["SHORTLISTED"] == 4
        assert body["pipeline_counts"]["INTERVIEWING"] == 2
        assert body["score_buckets"]["85-100"] == 2
        assert body["score_buckets"]["72-84"] == 1
        assert body["score_buckets"]["55-71"] == 1
        assert body["score_buckets"]["0-54"] == 1
        assert body["insights"]["avg_score"] == 72.3
        assert body["insights"]["top_pick_rate"] == 60.0
        assert body["insights"]["inflation_rate"] == 10.0
        assert body["insights"]["cache_hit_rate"] == 16.7
        assert len(body["recent_batches"]) == 2
        assert body["recent_batches"][0]["avg_score"] == 88.8
        assert body["recent_batches"][0]["shortlisted_count"] == 2
        assert body["recent_batches"][1]["flagged_count"] == 1
        assert body["queue"]["stream_length"] == 2
        assert body["queue"]["worker_alive"] is True


@pytest.mark.asyncio
async def test_talent_pool_and_stage_update_endpoints() -> None:
    app = create_app()
    task_id = uuid4()
    batch_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    now = datetime.now(UTC)

    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="alice_ai.pdf",
        status="SUCCEEDED",
        final_score=88.5,
        sub_scores={"experience": 26, "project_depth": 27, "impact": 22, "originality": 13.5},
        inflation_flags=[],
        model_tier_used="light_plus_frontier",
        pipeline_stage="NEW",
        reviewer_notes=None,
        parsed_sections={"skills": ["Python", "LangGraph", "pgvector"]},
        token_usage=1400,
        latency_ms=820,
        created_at=now,
    )
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id)

    pool_res = MagicMock()
    pool_res.all.return_value = [(fake_task, "AI Full-Stack Engineer")]
    pair_res = MagicMock()
    pair_res.one_or_none.return_value = (fake_task, fake_batch)

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(side_effect=[pool_res, pair_res, pair_res])
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        pool_resp = await client.get("/api/v1/tasks?q=alice&min_score=80")
        assert pool_resp.status_code == 200
        pool_data = pool_resp.json()
        assert pool_data["count"] == 1
        assert pool_data["items"][0]["job_title"] == "AI Full-Stack Engineer"
        assert pool_data["items"][0]["skills"] == ["Python", "LangGraph", "pgvector"]

        bad_stage = await client.patch(
            f"/api/v1/tasks/{task_id}/stage",
            json={"pipeline_stage": "INVALID"},
        )
        assert bad_stage.status_code == 400

        ok_stage = await client.patch(
            f"/api/v1/tasks/{task_id}/stage",
            json={"pipeline_stage": "SHORTLISTED", "reviewer_notes": "Strong Redis mastery"},
        )
        assert ok_stage.status_code == 200
        assert ok_stage.json()["pipeline_stage"] == "SHORTLISTED"
        assert ok_stage.json()["reviewer_notes"] == "Strong Redis mastery"


@pytest.mark.asyncio
async def test_bulk_stage_and_custom_weights_normalization(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.batches.get_settings", lambda: test_settings)

    fake_redis = AsyncMock()
    fake_redis.get = AsyncMock(return_value=None)
    monkeypatch.setattr("app.api.batches.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.batches.ensure_consumer_group", AsyncMock())
    monkeypatch.setattr("app.api.batches.enqueue_task", AsyncMock())

    app = create_app()
    added_objects: list[object] = []

    def track_add(obj: object) -> None:
        added_objects.append(obj)

    batch_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    t1 = SimpleNamespace(id=uuid4(), batch_id=batch_id, pipeline_stage="NEW")
    t2 = SimpleNamespace(id=uuid4(), batch_id=batch_id, pipeline_stage="NEW")

    cnt_res = MagicMock()
    cnt_res.scalar_one.return_value = 0
    scalars_res = MagicMock()
    scalars_res.all.return_value = [t1, t2]
    exec_res = MagicMock()
    exec_res.scalars.return_value = scalars_res

    fake_db = MagicMock()
    fake_db.add = track_add
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()
    fake_db.get = AsyncMock(return_value=SimpleNamespace(id=batch_id, owner_id=owner_id))
    fake_db.execute = AsyncMock(side_effect=[cnt_res, cnt_res, cnt_res, exec_res])

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        create_resp = await client.post(
            "/api/v1/batches",
            data={
                "job_title": "AI Engineer",
                "jd_text": "Python LangGraph",
                "weights_json": '{"experience": 2, "project_depth": 4, "impact": 3, "originality": 1}',
            },
            files=[("files", ("r.txt", b"Python FastAPI LangGraph", "text/plain"))],
        )
        assert create_resp.status_code == 202
        batch_obj = added_objects[0]
        weights = batch_obj.rubric_json["weights"]
        assert sum(weights.values()) == 100
        assert weights == {"experience": 20, "project_depth": 40, "impact": 30, "originality": 10}

        bulk_resp = await client.post(
            f"/api/v1/batches/{batch_id}/bulk-stage",
            json={"task_ids": [str(t1.id), str(t2.id)], "pipeline_stage": "INTERVIEWING"},
        )
        assert bulk_resp.status_code == 200
        assert bulk_resp.json()["updated_count"] == 2
        assert t1.pipeline_stage == "INTERVIEWING"
        assert t2.pipeline_stage == "INTERVIEWING"


@pytest.mark.asyncio
async def test_task_file_preview_inline_and_404(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    upload_root = tmp_path / "uploads"
    batch_id = uuid4()
    task_id = uuid4()
    missing_task_id = uuid4()
    batch_dir = upload_root / str(batch_id)
    batch_dir.mkdir(parents=True)
    pdf_path = batch_dir / f"{task_id}_alice_resume.pdf"
    pdf_path.write_bytes(b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")

    test_settings = Settings(upload_dir=str(upload_root))
    monkeypatch.setattr("app.api.tasks.get_settings", lambda: test_settings)

    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="alice_resume.pdf",
    )
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id)
    found_res = MagicMock()
    found_res.one_or_none.return_value = (fake_task, fake_batch)
    missing_res = MagicMock()
    missing_res.one_or_none.return_value = None

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=fake_user)
    fake_db.execute = AsyncMock(side_effect=[found_res, missing_res])

    app = create_app()

    async def override_file_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_file_db

    from app.auth.security import create_access_token

    token = create_access_token(owner_id, "user")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get(
            f"/api/v1/tasks/{task_id}/file",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("application/pdf")
        assert "inline" in resp.headers.get("content-disposition", "")
        assert resp.content.startswith(b"%PDF-1.4")

        missing_resp = await client.get(
            f"/api/v1/tasks/{missing_task_id}/file",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert missing_resp.status_code == 404


@pytest.mark.asyncio
async def test_task_rerun_resets_checkpoint_and_enqueues(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    test_settings = Settings(upload_dir=str(tmp_path / "uploads"))
    monkeypatch.setattr("app.api.tasks.get_settings", lambda: test_settings)

    fake_redis = AsyncMock()
    monkeypatch.setattr("app.api.tasks.get_redis", lambda: fake_redis)
    monkeypatch.setattr("app.api.tasks.ensure_consumer_group", AsyncMock())
    enqueue_mock = AsyncMock()
    monkeypatch.setattr("app.api.tasks.enqueue_task", enqueue_mock)

    batch_id = uuid4()
    task_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        filename="alice.pdf",
        raw_text="Python FastAPI LangGraph",
        parsed_sections={"skills": ["Python", "FastAPI"]},
        checkpoint_state={
            "cache_hit": False,
            "completed_stages": ["PARSING", "ANALYZING", "VERIFYING", "REFLECTING"],
            "draft_eval": {"score": 80},
            "github_report": {"status": "ok"},
        },
        status="SUCCEEDED",
        retry_count=1,
        error_message="old err",
    )
    fake_batch = SimpleNamespace(
        id=batch_id,
        owner_id=owner_id,
        completed_files=1,
        failed_files=0,
        status="COMPLETED",
    )

    class _ExecResult:
        def __init__(self, scalar_val=None) -> None:
            self._scalar_val = scalar_val

        def scalar_one_or_none(self):
            return self._scalar_val

        def scalar_one(self):
            return self._scalar_val

    exec_results = [
        _ExecResult(batch_id),
        _ExecResult(fake_batch),
        _ExecResult(fake_task),
        _ExecResult(0),
        _ExecResult(0),
        _ExecResult(1),
    ]
    fake_db = MagicMock()
    fake_db.execute = AsyncMock(side_effect=exec_results)
    fake_db.flush = AsyncMock()
    fake_db.commit = AsyncMock()

    app = create_app()

    async def override_rerun_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_rerun_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(f"/api/v1/tasks/{task_id}/rerun")
        assert resp.status_code == 202
        body = resp.json()
        assert body["task_id"] == str(task_id)
        assert body["batch_id"] == str(batch_id)
        assert body["status"] == "PENDING"

    assert fake_task.status == "PENDING"
    assert fake_task.retry_count == 0
    assert fake_task.error_message is None
    assert fake_task.checkpoint_state["completed_stages"] == ["PARSING"]
    assert "draft_eval" not in fake_task.checkpoint_state
    assert fake_batch.status == "RUNNING"
    enqueue_mock.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("locale", ["en", "zh"])
async def test_batch_compare_candidates_en_and_zh(
    locale: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_MOCK_MODE", "true")
    from app.config import get_settings

    get_settings.cache_clear()

    batch_id = uuid4()
    t1_id = uuid4()
    t2_id = uuid4()
    owner_id = uuid4()
    fake_user = SimpleNamespace(id=owner_id, role="user", preferences_json=None)
    fake_batch = SimpleNamespace(id=batch_id, owner_id=owner_id, job_title="AI Full-Stack Engineer")
    t1 = SimpleNamespace(
        id=t1_id,
        batch_id=batch_id,
        filename="alice_s.pdf",
        final_score=91.5,
        sub_scores={"experience": 27, "project_depth": 28, "impact": 23, "originality": 13.5},
        inflation_flags=[],
        evidence_quotes=[{"quote": "Built LangGraph 4-node pipeline"}],
        parsed_sections={"skills": ["Python", "LangGraph", "pgvector"]},
        interview_questions=["How did you verify RRF recall?"],
    )
    t2 = SimpleNamespace(
        id=t2_id,
        batch_id=batch_id,
        filename="bob_b.pdf",
        final_score=74.0,
        sub_scores={"experience": 21, "project_depth": 22, "impact": 18, "originality": 13.0},
        inflation_flags=[{"type": "vague_scale"}],
        evidence_quotes=[{"quote": "Implemented REST API"}],
        parsed_sections={"skills": ["Python", "Docker"]},
        interview_questions=["Walk through your bottleneck benchmarks."],
    )

    scalars_res = MagicMock()
    scalars_res.all.return_value = [t2, t1]
    exec_res = MagicMock()
    exec_res.scalars.return_value = scalars_res

    fake_db = MagicMock()
    fake_db.get = AsyncMock(return_value=fake_batch)
    fake_db.execute = AsyncMock(return_value=exec_res)
    fake_db.commit = AsyncMock()

    app = create_app()

    async def override_compare_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_compare_db
    app.dependency_overrides[get_current_user] = lambda: fake_user

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post(
                f"/api/v1/batches/{batch_id}/compare",
                json={"task_ids": [str(t1_id), str(t2_id)], "locale": locale},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["batch_id"] == str(batch_id)
            assert data["winner_filename"] == "alice_s.pdf"
            assert data["executive_summary"]
            assert len(data["candidate_highlights"]) == 2
            assert data["candidate_highlights"][0]["filename"] == "alice_s.pdf"
    finally:
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_langgraph_processor_persists_trace_metadata(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LLM_MOCK_MODE", "true")
    from app.config import get_settings
    from app.services.langgraph_processor import LangGraphResumeProcessor

    get_settings.cache_clear()

    resume_file = tmp_path / "cand.txt"
    resume_file.write_text(
        "Chen Lin\nExperience\nBuilt LangGraph + FastAPI + Redis Streams.\nSkills\nPython, FastAPI, Redis",
        encoding="utf-8",
    )

    class _DummySessionCtx:
        async def __aenter__(self):
            return MagicMock()

        async def __aexit__(self, exc_type, exc, tb):
            return False

    monkeypatch.setattr("app.services.langgraph_processor.get_parse_cache", AsyncMock(return_value=None))
    monkeypatch.setattr("app.services.langgraph_processor.set_parse_cache", AsyncMock())
    monkeypatch.setattr(
        "app.services.langgraph_processor.hybrid_search_benchmarks",
        AsyncMock(
            return_value=[
                {
                    "tier_label": "S",
                    "role_category": "agent",
                    "section_type": "project",
                    "rrf_score": 0.0328,
                    "rerank_score": 0.91,
                    "content": "Architected LangGraph 4-node agent with hybrid RAG and SSRF-hardened MCP.",
                }
            ]
        ),
    )
    monkeypatch.setattr(
        "app.services.langgraph_processor.retrieve_calibration_hints",
        AsyncMock(return_value=[{"prompt_hint": "Calibration rule: reward real eval benchmarks."}]),
    )

    fake_redis = AsyncMock()
    task = SimpleNamespace(
        id=uuid4(),
        file_sha256="abc123",
        raw_text=None,
        parsed_sections=None,
        checkpoint_state=None,
    )
    batch = SimpleNamespace(
        id=uuid4(),
        job_title="AI Agent Engineer",
        jd_text="Python LangGraph RAG",
        rubric_json={"role_category": "agent", "weights": {"experience": 30, "project_depth": 30, "impact": 25, "originality": 15}},
    )

    processor = LangGraphResumeProcessor(session_factory=lambda: _DummySessionCtx())
    try:
        result = await processor.process(
            task=task,
            batch=batch,
            file_path=str(resume_file),
            redis=fake_redis,
            on_stage=AsyncMock(),
        )
        trace = result.checkpoint_state.get("trace")
        assert isinstance(trace, dict)
        assert trace["planner_cached"] is True
        assert len(trace["rag_hits"]) == 1
        assert trace["rag_hits"][0]["tier_label"] == "S"
        assert trace["rag_hits"][0]["rerank_score"] == 0.91
        assert trace["memory_hints"] == ["Calibration rule: reward real eval benchmarks."]
        assert isinstance(trace["timings_ms"], dict)
        assert trace["timings_ms"]["total"] >= 1
    finally:
        await processor.router.aclose()
        get_settings.cache_clear()
