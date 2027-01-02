"""Deterministic PII redaction utilities for blind technical resume screening."""

import re
from typing import Any

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
PHONE_RE = re.compile(
    r"(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)"
    r"|(?<!\d)\+?\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{4}(?!\d)"
)
LABEL_NAME_RE = re.compile(
    r"((?:姓名|Name|Full\s*Name)\s*[:：]\s*)([^\n,;；|]{1,40})",
    re.IGNORECASE,
)
GENDER_AGE_RE = re.compile(
    r"((?:性别|年龄|出生年月|出生日期|籍贯|婚姻状况|Gender|Sex|Age|DOB|Date\s*of\s*Birth)\s*[:：]\s*)([^\n,;；|]{1,32})",
    re.IGNORECASE,
)
CN_UNIVERSITY_RE = re.compile(
    r"[\u4e00-\u9fff]{2,14}(?:大学|学院|师范|理工|科技大学|医科大学|财经大学|政法大学)"
)
EN_UNIVERSITY_RE = re.compile(
    r"\b(?:University\s+of\s+[A-Z][A-Za-z&.,' -]{2,36}|"
    r"[A-Z][A-Za-z&.'-]{1,24}(?:\s+[A-Z][A-Za-z&.'-]{1,24}){0,3}\s+(?:University|Institute\s+of\s+Technology|College))\b"
)


def redact_pii_text(text: str | None) -> str:
    """Mask personal identifiers, demographic markers, and school names while preserving technical content."""
    if not text:
        return ""
    out = EMAIL_RE.sub("[EMAIL]", text)
    out = PHONE_RE.sub("[PHONE]", out)
    out = LABEL_NAME_RE.sub(r"\1[CANDIDATE]", out)
    out = GENDER_AGE_RE.sub(r"\1[REDACTED]", out)
    out = CN_UNIVERSITY_RE.sub("[UNIVERSITY]", out)
    out = EN_UNIVERSITY_RE.sub("[UNIVERSITY]", out)
    return out


def redact_parsed_sections(parsed: dict[str, Any] | None) -> dict[str, Any] | None:
    """Redact PII fields in parsed resume sections while keeping skills and GitHub URLs intact."""
    if not isinstance(parsed, dict):
        return parsed
    redacted: dict[str, Any] = {}
    for key, val in parsed.items():
        low_key = key.lower()
        if low_key in {"email", "phone", "name", "full_name", "gender", "age", "dob"}:
            continue
        if low_key in {"skills", "github_urls"}:
            redacted[key] = val
        elif isinstance(val, str):
            redacted[key] = redact_pii_text(val)
        elif isinstance(val, list):
            redacted[key] = [redact_pii_text(str(item)) for item in val]
        else:
            redacted[key] = val
    return redacted


def redact_contact_pii_text(text: str | None) -> str:
    """Mask only direct contact details (email and phone) for member DLP policies."""
    if not text:
        return ""
    out = EMAIL_RE.sub("[EMAIL]", text)
    out = PHONE_RE.sub("[PHONE]", out)
    return out


def redact_contact_parsed_sections(parsed: dict[str, Any] | None) -> dict[str, Any] | None:
    """Strip email/phone keys and mask inline email/phone inside parsed sections."""
    if not isinstance(parsed, dict):
        return parsed
    redacted: dict[str, Any] = {}
    for key, val in parsed.items():
        if key.lower() in {"email", "phone"}:
            continue
        if key.lower() in {"skills", "github_urls"}:
            redacted[key] = val
        elif isinstance(val, str):
            redacted[key] = redact_contact_pii_text(val)
        elif isinstance(val, list):
            redacted[key] = [
                redact_contact_pii_text(str(item)) if isinstance(item, str) else item
                for item in val
            ]
        else:
            redacted[key] = val
    return redacted


def blind_candidate_label(index_1based: int) -> str:
    return f"Candidate #{index_1based:02d}"
