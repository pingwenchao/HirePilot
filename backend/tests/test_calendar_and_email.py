"""Unit tests for Issue #25: RFC-5545 .ics calendar invites & BYOK email delivery."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from app.api.tasks import send_task_email_message
from app.auth.security import encrypt_secret
from app.schemas import SendMessageRequest
from app.services.calendar_ics import build_interview_ics, escape_ics_text, fold_ics_line
from app.services.email_delivery import (
    EmailDeliveryError,
    mask_email_address,
    sanitize_ws_email_config,
    send_workspace_email,
    validate_no_crlf,
)


def test_ics_rfc5545_structure_escaping_and_folding():
    assert escape_ics_text("a;b,c\\d\ne") == "a\\;b\\,c\\\\d\\ne"

    long_line = "DESCRIPTION:" + "Very long description segment with details; " * 6
    folded = fold_ics_line(long_line, max_octets=75)
    assert "\r\n " in folded
    for chunk in folded.split("\r\n"):
        assert len(chunk.encode("utf-8")) <= 75

    ics = build_interview_ics(
        uid_seed="task-123",
        summary="Backend Interview; Round 1, Team A\\B",
        start_time=datetime(2027, 1, 15, 10, 0, tzinfo=UTC),
        duration_minutes=45,
        description="Line 1\nMeeting link: https://meet.example.com/abc",
        location="https://meet.example.com/abc",
        organizer_name="HR Team",
        organizer_email="hr@company.com",
        attendee_name="Candidate",
        attendee_email="cand@example.com",
    )
    assert ics.endswith("\r\n")
    assert "BEGIN:VCALENDAR\r\n" in ics
    assert "METHOD:REQUEST\r\n" in ics
    assert "BEGIN:VEVENT\r\n" in ics
    assert "END:VEVENT\r\n" in ics
    assert "END:VCALENDAR\r\n" in ics
    assert "DTSTART:20270115T100000Z\r\n" in ics
    assert "DTEND:20270115T104500Z\r\n" in ics
    assert "Backend Interview\\; Round 1\\, Team A\\\\B" in ics


def test_email_header_injection_and_secret_sanitization():
    with pytest.raises(EmailDeliveryError):
        validate_no_crlf("Interview\r\nBcc: evil@attacker.com", "subject")
    with pytest.raises(EmailDeliveryError):
        validate_no_crlf("cand@example.com\n", "recipient_email")

    assert mask_email_address("alice.smith@example.com") == "a***h@example.com"
    assert mask_email_address("ab@x.com") == "a*@x.com"

    enc = encrypt_secret("re_live_super_secret_123456")
    sanitized = sanitize_ws_email_config(
        {
            "enabled": True,
            "provider": "resend",
            "from_email": "hr@acme.com",
            "from_name": "Acme HR",
            "secret_enc": enc,
            "secret_hint": "re_...3456",
        }
    )
    assert sanitized.has_secret is True
    assert sanitized.secret_hint == "re_...3456"
    assert "super_secret" not in sanitized.model_dump_json()


@pytest.mark.asyncio
async def test_resend_email_delivery_sends_ics_attachment():
    captured: dict = {}

    async def _handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["body"] = request.content.decode("utf-8")
        return httpx.Response(200, json={"id": "msg_resend_001"})

    enc = encrypt_secret("re_test_key_9999")
    res = await send_workspace_email(
        {
            "enabled": True,
            "provider": "resend",
            "from_email": "hr@acme.com",
            "from_name": "Acme Recruiting",
            "secret_enc": enc,
        },
        to_email="candidate@example.com",
        subject="Technical Interview Invite",
        body_text="Looking forward to speaking with you.",
        ics_content="BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
        transport=httpx.MockTransport(_handler),
    )
    assert res == {"provider": "resend", "provider_message_id": "msg_resend_001"}
    assert captured["url"] == "https://api.resend.com/emails"
    assert captured["auth"] == "Bearer re_test_key_9999"
    assert "interview-invite.ics" in captured["body"]


@pytest.mark.asyncio
async def test_send_message_blocks_blind_mode_crlf_and_viewer():
    req_obj = MagicMock()
    user = SimpleNamespace(id=uuid4(), name="Recruiter", email="hr@acme.com")
    blind_batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=uuid4(),
        job_title="Engineer",
        blind_mode=True,
        blind_revealed_at=None,
    )
    task = SimpleNamespace(id=uuid4(), filename="candidate.pdf")
    ws = SimpleNamespace(id=blind_batch.workspace_id, email_config_json={})

    # Blind mode blocked -> 400
    with patch(
        "app.api.tasks.enforce_rate_limit", new=AsyncMock()
    ), patch(
        "app.api.tasks._get_accessible_task_and_batch",
        new=AsyncMock(return_value=(task, blind_batch, ws)),
    ), pytest.raises(HTTPException) as exc_blind:
        await send_task_email_message(
            task.id,
            SendMessageRequest(
                intent="invite",
                recipient_email="cand@example.com",
                subject="Interview",
                body="Hi",
            ),
            req_obj,
            user,
            AsyncMock(),
        )
    assert exc_blind.value.status_code == 400

    # Header injection rejected -> 400
    normal_batch = SimpleNamespace(
        id=uuid4(),
        workspace_id=ws.id,
        job_title="Engineer",
        blind_mode=False,
        blind_revealed_at=None,
    )
    with patch(
        "app.api.tasks.enforce_rate_limit", new=AsyncMock()
    ), patch(
        "app.api.tasks._get_accessible_task_and_batch",
        new=AsyncMock(return_value=(task, normal_batch, ws)),
    ), pytest.raises(HTTPException) as exc_crlf:
        await send_task_email_message(
            task.id,
            SendMessageRequest(
                intent="invite",
                recipient_email="cand@example.com",
                subject="Hello\r\nBcc: spy@evil.com",
                body="Hi",
            ),
            req_obj,
            user,
            AsyncMock(),
        )
    assert exc_crlf.value.status_code == 400

    # Viewer forbidden -> 403
    with patch(
        "app.api.tasks.enforce_rate_limit", new=AsyncMock()
    ), patch(
        "app.api.tasks._get_accessible_task_and_batch",
        new=AsyncMock(side_effect=HTTPException(status_code=403, detail="Read only")),
    ), pytest.raises(HTTPException) as exc_viewer:
        await send_task_email_message(
            task.id,
            SendMessageRequest(
                intent="invite",
                recipient_email="cand@example.com",
                subject="Interview",
                body="Hi",
            ),
            req_obj,
            user,
            AsyncMock(),
        )
    assert exc_viewer.value.status_code == 403
