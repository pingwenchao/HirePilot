"""Pure Python RFC-5545 .ics calendar invite builder (zero external dependencies)."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta


def escape_ics_text(value: str | None) -> str:
    """Escape text values per RFC-5545 section 3.3.11."""
    if not value:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\\", "\\\\")
    text = text.replace(";", "\\;")
    text = text.replace(",", "\\,")
    text = text.replace("\n", "\\n")
    return text


def fold_ics_line(line: str, max_octets: int = 75) -> str:
    """Fold a content line to max 75 UTF-8 octets per RFC-5545 section 3.1."""
    encoded = line.encode("utf-8")
    if len(encoded) <= max_octets:
        return line

    parts: list[str] = []
    current = ""
    current_bytes = 0
    limit = max_octets
    for ch in line:
        ch_bytes = len(ch.encode("utf-8"))
        if current and current_bytes + ch_bytes > limit:
            parts.append(current)
            current = ch
            current_bytes = ch_bytes
            limit = max_octets - 1  # Leading space counts as 1 octet on folded lines
        else:
            current += ch
            current_bytes += ch_bytes
    if current:
        parts.append(current)
    return "\r\n ".join(parts)


def _format_utc(dt: datetime) -> str:
    utc_dt = dt.astimezone(UTC) if dt.tzinfo is not None else dt.replace(tzinfo=UTC)
    return utc_dt.strftime("%Y%m%dT%H%M%SZ")


def _clean_header_param(value: str | None) -> str:
    if not value:
        return ""
    return str(value).replace("\r", " ").replace("\n", " ").replace('"', "").replace(";", "").strip()


def build_interview_ics(
    *,
    uid_seed: str,
    summary: str,
    start_time: datetime,
    duration_minutes: int = 45,
    description: str = "",
    location: str = "",
    organizer_name: str | None = None,
    organizer_email: str | None = None,
    attendee_name: str | None = None,
    attendee_email: str | None = None,
    now: datetime | None = None,
) -> str:
    """Build a valid RFC-5545 VCALENDAR invite compatible with Outlook, Apple, Google, and Feishu."""
    dt_start = start_time.astimezone(UTC) if start_time.tzinfo is not None else start_time.replace(tzinfo=UTC)
    safe_duration = max(15, min(480, int(duration_minutes)))
    dt_end = dt_start + timedelta(minutes=safe_duration)
    dt_stamp = now or datetime.now(UTC)

    digest = hashlib.sha256(f"{uid_seed}:{_format_utc(dt_start)}:{safe_duration}".encode()).hexdigest()[:24]
    uid = f"hirepilot-{digest}@hirepilot.app"

    raw_lines: list[str] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//HirePilot//Interview Scheduler//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        f"UID:{uid}",
        f"DTSTAMP:{_format_utc(dt_stamp)}",
        f"DTSTART:{_format_utc(dt_start)}",
        f"DTEND:{_format_utc(dt_end)}",
        f"SUMMARY:{escape_ics_text(summary)}",
    ]
    if description.strip():
        raw_lines.append(f"DESCRIPTION:{escape_ics_text(description.strip())}")
    if location.strip():
        raw_lines.append(f"LOCATION:{escape_ics_text(location.strip())}")

    org_email = _clean_header_param(organizer_email)
    org_name = _clean_header_param(organizer_name)
    if org_email and "@" in org_email:
        if org_name:
            raw_lines.append(f'ORGANIZER;CN="{org_name}":mailto:{org_email}')
        else:
            raw_lines.append(f"ORGANIZER:mailto:{org_email}")

    att_email = _clean_header_param(attendee_email)
    att_name = _clean_header_param(attendee_name)
    if att_email and "@" in att_email:
        if att_name:
            raw_lines.append(
                f'ATTENDEE;CN="{att_name}";ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:{att_email}'
            )
        else:
            raw_lines.append(f"ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:{att_email}")

    raw_lines.extend(
        [
            "STATUS:CONFIRMED",
            "SEQUENCE:0",
            "END:VEVENT",
            "END:VCALENDAR",
        ]
    )
    folded = [fold_ics_line(line) for line in raw_lines]
    return "\r\n".join(folded) + "\r\n"
