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
    fake_db = MagicMock()
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
    fake_db = MagicMock()
    fake_db.add = MagicMock()
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
    fake_batch = SimpleNamespace(id=batch_id)
    fake_db = MagicMock()
    fake_db.get = AsyncMock(side_effect=[fake_batch, None])
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
    now = datetime.now(UTC)

    fake_mem_row = SimpleNamespace(
        id=mem_id,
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
        side_effect=[SimpleNamespace(id=chunk_id), None, fake_mem_row, None]
    )
    fake_db.delete = AsyncMock()
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
    fake_task = SimpleNamespace(
        id=task_id,
        batch_id=batch_id,
        raw_text="Built FastAPI + Redis Streams worker with LangGraph.",
        parsed_sections={"skills": ["Python", "FastAPI", "Redis", "LangGraph"]},
        final_score=84.5,
        inflation_flags=[],
    )
    fake_batch = SimpleNamespace(id=batch_id, job_title="AI Full-Stack Engineer")

    fake_db = MagicMock()
    fake_db.get = AsyncMock(side_effect=[fake_task, fake_batch])

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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

    # Scalar query mocks in exact call order of /api/v1/system/metrics
    scalar_values = [3, 12, 10, 1, 15, 4]
    all_sequences = [
        [("light_only", 6), ("light_plus_frontier", 4), ("fallback", 1)],
        [("NEW", 5), ("SHORTLISTED", 4), ("INTERVIEWING", 2), ("REJECTED", 1)],
        [(91.5,), (86.0,), (78.0,), (64.0,), (42.0,)],
    ]
    call_idx = 0
    all_idx = 0

    class _MockResult:
        def __init__(self, mode: str, val=None) -> None:
            self._mode = mode
            self._val = val

        def scalar_one(self):
            return self._val

        def one(self):
            return (42000, 0.0321)

        def all(self):
            return self._val

    async def fake_execute(_stmt):
        nonlocal call_idx, all_idx
        if call_idx < len(scalar_values):
            val = scalar_values[call_idx]
            call_idx += 1
            return _MockResult("scalar", val)
        if call_idx == len(scalar_values):
            call_idx += 1
            return _MockResult("one")
        rows = all_sequences[all_idx]
        all_idx += 1
        return _MockResult("all", rows)

    fake_db = MagicMock()
    fake_db.execute = fake_execute

    app = create_app()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
        assert body["queue"]["stream_length"] == 2
        assert body["queue"]["worker_alive"] is True


@pytest.mark.asyncio
async def test_talent_pool_and_stage_update_endpoints() -> None:
    app = create_app()
    task_id = uuid4()
    batch_id = uuid4()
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

    fake_res = MagicMock()
    fake_res.all.return_value = [(fake_task, "AI Full-Stack Engineer")]

    fake_db = MagicMock()
    fake_db.execute = AsyncMock(return_value=fake_res)
    fake_db.get = AsyncMock(return_value=fake_task)
    fake_db.commit = AsyncMock()

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
    t1 = SimpleNamespace(id=uuid4(), batch_id=batch_id, pipeline_stage="NEW")
    t2 = SimpleNamespace(id=uuid4(), batch_id=batch_id, pipeline_stage="NEW")

    scalars_res = MagicMock()
    scalars_res.all.return_value = [t1, t2]
    exec_res = MagicMock()
    exec_res.scalars.return_value = scalars_res

    fake_db = MagicMock()
    fake_db.add = track_add
    fake_db.commit = AsyncMock()
    fake_db.rollback = AsyncMock()
    fake_db.get = AsyncMock(return_value=SimpleNamespace(id=batch_id))
    fake_db.execute = AsyncMock(return_value=exec_res)

    async def override_db():
        yield fake_db

    app.dependency_overrides[get_db] = override_db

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
