"""Unified candidate identity resolution, cross-resume deduplication & cooldown alerts (#21).

All contact indexes are HMAC-SHA256 hashed with a key derived from AUTH_SECRET_KEY so
no plaintext email or phone numbers are indexed in candidate_profiles.
"""

from __future__ import annotations

import hashlib
import hmac
import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.models import CandidateProfile, ResumeTask, ScreeningBatch

VALID_PROFILE_FLAGS = frozenset({"NORMAL", "STARRED", "DO_NOT_HIRE"})
DEFAULT_COOLDOWN_DAYS = 180

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
PHONE_RE = re.compile(r"(?:\+?\d[\d\s\-()]{6,}\d)")
GRAD_YEAR_RE = re.compile(r"\b(19[9]\d|20[0-3]\d)\b")
NAME_CLEAN_NOISE = frozenset(
    {
        "resume", "cv", "pdf", "docx", "txt", "md", "final", "latest", "updated",
        "backend", "frontend", "fullstack", "engineer", "developer", "product",
        "manager", "designer", "sales", "marketing", "ops", "senior", "junior",
        "简历", "个人简历", "中文", "英文", "候选人",
    }
)


def normalize_email(raw: str | None) -> str | None:
    if not raw:
        return None
    cleaned = raw.strip().lower()
    if not EMAIL_RE.fullmatch(cleaned):
        return None
    return cleaned


def normalize_phone(raw: str | None) -> str | None:
    if not raw:
        return None
    digits = re.sub(r"\D", "", raw)
    if len(digits) >= 11:
        return digits[-11:]
    if len(digits) >= 7:
        return digits
    return None


def hmac_identity_hash(namespace: str, normalized_value: str) -> str:
    secret = (get_settings().auth_secret_key or "hirepilot-dev-secret").encode("utf-8")
    derived_key = hashlib.sha256(b"hirepilot-candidate-identity:" + secret).digest()
    payload = f"{namespace}:{normalized_value}".encode()
    return hmac.new(derived_key, payload, hashlib.sha256).hexdigest()


def _infer_canonical_name(
    raw_text: str | None,
    parsed_sections: dict[str, Any] | None,
    filename: str,
) -> str:
    header = ""
    if isinstance(parsed_sections, dict):
        raw_hdr = parsed_sections.get("header")
        if isinstance(raw_hdr, str) and raw_hdr.strip():
            header = raw_hdr.strip()

    candidates: list[str] = []
    if header:
        candidates.extend(line.strip() for line in header.splitlines() if line.strip())
    if raw_text:
        candidates.extend(line.strip() for line in raw_text.splitlines()[:5] if line.strip())

    for line in candidates:
        stripped = re.sub(EMAIL_RE, "", line)
        stripped = re.sub(PHONE_RE, "", stripped)
        stripped = re.sub(r"https?://\S+", "", stripped)
        stripped = re.sub(r"(?:email|邮箱|phone|电话|tel|github)[:：\s]*", "", stripped, flags=re.IGNORECASE)
        stripped = stripped.strip(" |·,-–—\t")
        if 2 <= len(stripped) <= 48 and not re.search(r"^(?:summary|experience|education|skills|实习|教育|项目)", stripped, re.IGNORECASE):
            return stripped[:120]

    stem = re.sub(r"\.[^.]+$", "", (filename or "Candidate").strip())
    parts = [p for p in re.split(r"[_\-\s]+", stem) if p and p.lower() not in NAME_CLEAN_NOISE and not p.isdigit()]
    if parts:
        return " ".join(parts[:3])[:120]
    return (stem or "Candidate")[:120]


def extract_identity_signals(
    raw_text: str | None,
    parsed_sections: dict[str, Any] | None,
    filename: str,
) -> dict[str, str | None]:
    header_text = ""
    if isinstance(parsed_sections, dict) and isinstance(parsed_sections.get("header"), str):
        header_text = str(parsed_sections["header"])
    haystack = "\n".join(part for part in (header_text, (raw_text or "")[:2500]) if part)

    email_match = EMAIL_RE.search(haystack)
    norm_email = normalize_email(email_match.group(0)) if email_match else None

    norm_phone: str | None = None
    for m in PHONE_RE.finditer(haystack):
        cand = normalize_phone(m.group(0))
        if cand and len(cand) >= 10:
            norm_phone = cand
            break

    canonical_name = _infer_canonical_name(raw_text, parsed_sections, filename)
    norm_name = re.sub(r"\s+", "", canonical_name.lower())

    anchor = ""
    edu_text = ""
    if isinstance(parsed_sections, dict):
        edu_val = parsed_sections.get("education")
        if isinstance(edu_val, list):
            edu_text = " ".join(str(x) for x in edu_val)
        elif isinstance(edu_val, str):
            edu_text = edu_val
    year_match = GRAD_YEAR_RE.search(edu_text or "")
    if year_match:
        anchor = year_match.group(1)

    fingerprint: str | None = None
    if norm_name and len(norm_name) >= 2 and anchor:
        fingerprint = hmac_identity_hash("fp", f"{norm_name}|{anchor}")

    return {
        "canonical_name": canonical_name,
        "email_hash": hmac_identity_hash("email", norm_email) if norm_email else None,
        "phone_hash": hmac_identity_hash("phone", norm_phone) if norm_phone else None,
        "identity_fingerprint": fingerprint,
    }


def _scope_condition(owner_id: UUID | None, workspace_id: UUID | None):
    if workspace_id is not None:
        return CandidateProfile.workspace_id == workspace_id
    return and_(
        CandidateProfile.workspace_id.is_(None),
        CandidateProfile.owner_id == owner_id,
    )


async def resolve_or_create_candidate_profile(
    db: AsyncSession,
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
) -> CandidateProfile:
    """Resolve an existing profile strictly within tenant scope, or create a new one."""
    signals = extract_identity_signals(
        getattr(task, "raw_text", None),
        getattr(task, "parsed_sections", None),
        getattr(task, "filename", "Candidate"),
    )
    owner_id = getattr(batch, "owner_id", None)
    workspace_id = getattr(batch, "workspace_id", None)
    scope_cond = _scope_condition(owner_id, workspace_id)

    matched: CandidateProfile | None = None
    # Match priority: email_hash -> phone_hash -> identity_fingerprint
    for col_name in ("email_hash", "phone_hash", "identity_fingerprint"):
        hash_val = signals.get(col_name)
        if not hash_val:
            continue
        col = getattr(CandidateProfile, col_name)
        res = await db.execute(
            select(CandidateProfile)
            .where(scope_cond, col == hash_val)
            .order_by(CandidateProfile.created_at.asc())
            .limit(1)
        )
        matched = res.scalar_one_or_none()
        if matched is not None:
            break

    if matched is not None:
        if not matched.email_hash and signals["email_hash"]:
            matched.email_hash = signals["email_hash"]
        if not matched.phone_hash and signals["phone_hash"]:
            matched.phone_hash = signals["phone_hash"]
        if not matched.identity_fingerprint and signals["identity_fingerprint"]:
            matched.identity_fingerprint = signals["identity_fingerprint"]
        task.candidate_profile_id = matched.id
        return matched

    profile = CandidateProfile(
        owner_id=owner_id,
        workspace_id=workspace_id,
        canonical_name=signals["canonical_name"] or "Candidate",
        email_hash=signals["email_hash"],
        phone_hash=signals["phone_hash"],
        identity_fingerprint=signals["identity_fingerprint"],
        status_flag="NORMAL",
    )
    db.add(profile)
    await db.flush()
    task.candidate_profile_id = profile.id
    return profile


async def mark_profile_rejected_cooldown(
    db: AsyncSession,
    *,
    task: ResumeTask,
    batch: ScreeningBatch,
    cooldown_days: int = DEFAULT_COOLDOWN_DAYS,
) -> CandidateProfile:
    profile: CandidateProfile | None = None
    pid = getattr(task, "candidate_profile_id", None)
    if pid is not None:
        profile = await db.get(CandidateProfile, pid)
    if profile is None:
        profile = await resolve_or_create_candidate_profile(db, task=task, batch=batch)
    now = datetime.now(UTC)
    profile.last_rejected_at = now
    profile.cooldown_until = now + timedelta(days=cooldown_days)
    return profile


def format_cooldown_alert(
    *,
    status_flag: str,
    cooldown_until: datetime | None,
    prior_applications_count: int,
    now: datetime | None = None,
) -> tuple[bool, str | None]:
    ref_now = now or datetime.now(UTC)
    cooldown_active = False
    if cooldown_until is not None:
        exp = cooldown_until if cooldown_until.tzinfo is not None else cooldown_until.replace(tzinfo=UTC)
        cooldown_active = exp > ref_now

    parts: list[str] = []
    if status_flag == "DO_NOT_HIRE":
        parts.append("DO_NOT_HIRE")
    if cooldown_active and cooldown_until is not None:
        exp = cooldown_until if cooldown_until.tzinfo is not None else cooldown_until.replace(tzinfo=UTC)
        days_left = max(1, (exp - ref_now).days)
        parts.append(f"Cooldown active ({days_left}d remaining)")
    if prior_applications_count > 0:
        parts.append(f"{prior_applications_count} prior application(s)")
    return cooldown_active, (" · ".join(parts) if parts else None)


async def build_profile_meta_map(
    db: AsyncSession,
    *,
    tasks: list[ResumeTask],
) -> dict[UUID, dict[str, Any]]:
    profile_ids = list(
        {
            pid
            for t in tasks
            if (pid := getattr(t, "candidate_profile_id", None)) is not None
        }
    )
    if not profile_ids:
        return {}

    profiles_rows = (
        await db.execute(
            select(CandidateProfile).where(CandidateProfile.id.in_(profile_ids))
        )
    ).scalars().all()
    profiles_by_id = {p.id: p for p in profiles_rows}

    count_rows = (
        await db.execute(
            select(ResumeTask.candidate_profile_id, func.count(ResumeTask.id))
            .where(ResumeTask.candidate_profile_id.in_(profile_ids))
            .group_by(ResumeTask.candidate_profile_id)
        )
    ).all()
    counts_by_id = {pid: int(cnt) for pid, cnt in count_rows if pid is not None}

    now = datetime.now(UTC)
    out: dict[UUID, dict[str, Any]] = {}
    for t in tasks:
        pid = getattr(t, "candidate_profile_id", None)
        if pid is None or pid not in profiles_by_id:
            continue
        p = profiles_by_id[pid]
        prior = max(0, counts_by_id.get(pid, 1) - 1)
        cd_active, cd_alert = format_cooldown_alert(
            status_flag=p.status_flag,
            cooldown_until=p.cooldown_until,
            prior_applications_count=prior,
            now=now,
        )
        out[t.id] = {
            "candidate_profile_id": p.id,
            "profile_flag": p.status_flag,
            "cooldown_until": p.cooldown_until,
            "cooldown_active": cd_active,
            "prior_applications_count": prior,
            "cooldown_alert": cd_alert,
        }
    return out
