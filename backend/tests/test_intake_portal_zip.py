import io
import zipfile
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.api.apply import get_public_apply_meta, submit_public_application
from app.services.zip_intake import (
    ZipIntakeError,
    extract_resumes_from_zip_bytes,
    normalize_source_channel,
)


def _build_zip(entries: list[tuple[str, bytes]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            zf.writestr(name, data)
    return buf.getvalue()


def test_extract_resumes_filters_macosx_and_duplicates() -> None:
    raw_zip = _build_zip(
        [
            ("__MACOSX/._alice.pdf", b"%PDF-1.4 junk"),
            ("folder/.hidden.txt", b"hidden"),
            ("folder/alice.pdf", b"%PDF-1.4 valid alice"),
            ("other/alice.pdf", b"%PDF-1.4 valid alice copy"),
            ("folder/bob.txt", b"Bob backend engineer Python FastAPI"),
            ("folder/notes.png", b"\x89PNG"),
        ]
    )
    items = extract_resumes_from_zip_bytes(raw_zip)
    names = [name for name, _ in items]
    assert len(items) == 3
    assert "alice.pdf" in names
    assert "alice_2.pdf" in names
    assert "bob.txt" in names


def test_extract_resumes_rejects_zip_slip() -> None:
    evil_zip = _build_zip([("../../etc/passwd.txt", b"root:x:0:0")])
    with pytest.raises(ZipIntakeError, match="Zip-Slip"):
        extract_resumes_from_zip_bytes(evil_zip)

    abs_zip = _build_zip([("/etc/shadow.txt", b"secret")])
    with pytest.raises(ZipIntakeError, match="Zip-Slip"):
        extract_resumes_from_zip_bytes(abs_zip)


def test_extract_resumes_rejects_zip_bomb_and_count_limit() -> None:
    # Highly compressible repeated zeros exceeding 100x compression ratio
    bomb_bytes = _build_zip([("bomb.txt", b"0" * (2 * 1024 * 1024))])
    with pytest.raises(ZipIntakeError, match="Zip-Bomb"):
        extract_resumes_from_zip_bytes(bomb_bytes, max_ratio=50.0)

    many_zip = _build_zip([(f"r{i}.txt", b"valid resume content") for i in range(5)])
    with pytest.raises(ZipIntakeError, match="more than 3"):
        extract_resumes_from_zip_bytes(many_zip, max_files=3)


def test_normalize_source_channel() -> None:
    assert normalize_source_channel("BOSS") == "boss"
    assert normalize_source_channel("referral") == "referral"
    assert normalize_source_channel("unknown_xyz", default="direct_apply") == "direct_apply"


@pytest.mark.asyncio
async def test_public_apply_meta_and_guards(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.api.apply.enforce_rate_limit", AsyncMock())
    now = datetime.now(UTC)
    batch = SimpleNamespace(
        id=uuid4(),
        owner_id=uuid4(),
        workspace_id=uuid4(),
        job_title="Staff Product Manager",
        job_family="product",
        jd_text="Own B2B SaaS growth and retention.",
        apply_slug="pm-role-2027",
        apply_enabled=True,
        apply_expires_at=now + timedelta(days=7),
        apply_max_submissions=20,
        total_files=5,
        status="RUNNING",
    )

    res_mock = MagicMock()
    res_mock.scalar_one_or_none.return_value = batch
    db = AsyncMock()
    db.execute = AsyncMock(return_value=res_mock)
    req = Request({"type": "http", "method": "GET", "path": "/api/v1/public/apply/pm-role-2027", "headers": []})

    meta = await get_public_apply_meta("pm-role-2027", req, db)
    assert meta.is_open is True
    assert meta.remaining_slots == 15
    assert "workspace_id" not in meta.model_dump()

    # Expired portal reports closed
    batch.apply_expires_at = now - timedelta(hours=1)
    expired_meta = await get_public_apply_meta("pm-role-2027", req, db)
    assert expired_meta.is_open is False
    assert expired_meta.closed_reason == "expired"

    # Honeypot field rejects bot submissions with 400
    fake_upload = MagicMock()
    with pytest.raises(HTTPException) as exc:
        await submit_public_application(
            "pm-role-2027",
            req,
            fake_upload,
            db,
            website="http://spam-bot.invalid",
        )
    assert exc.value.status_code == 400
