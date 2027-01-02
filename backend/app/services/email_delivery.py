"""BYOK workspace email delivery service (Resend HTTPS API or TLS SMTP) with CRLF injection guards."""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import re
import smtplib
import socket
import ssl
from email.message import EmailMessage
from email.utils import formataddr
from typing import Any

import httpx

from app.auth.security import SecretDecryptError, decrypt_secret
from app.mcp_tools.ssrf import SSRFBlockedError
from app.schemas import WorkspaceEmailOut

RESEND_API_URL = "https://api.resend.com/emails"
EMAIL_TIMEOUT_SECONDS = 12.0
BASIC_EMAIL_RE = re.compile(r"^[^@\s<>\"']+@[^@\s<>\"']+\.[^@\s<>\"']+$")


class EmailDeliveryError(Exception):
    """Raised when BYOK email validation or delivery fails."""

    def __init__(self, message: str, *, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def validate_no_crlf(value: str, field_name: str) -> str:
    """Reject CR/LF/NUL characters to prevent SMTP/email header injection."""
    if "\r" in value or "\n" in value or "\x00" in value:
        raise EmailDeliveryError(
            f"Invalid {field_name}: newline or control characters are not allowed.",
            status_code=400,
        )
    return value.strip()


def validate_email_address(address: str, field_name: str = "email") -> str:
    cleaned = validate_no_crlf(address or "", field_name)
    if not cleaned or len(cleaned) > 254 or not BASIC_EMAIL_RE.fullmatch(cleaned):
        raise EmailDeliveryError(f"Invalid {field_name} address.", status_code=400)
    return cleaned


def mask_email_address(address: str) -> str:
    cleaned = (address or "").strip()
    if "@" not in cleaned:
        return "***"
    local, domain = cleaned.split("@", 1)
    if len(local) <= 1:
        masked_local = "*"
    elif len(local) == 2:
        masked_local = f"{local[0]}*"
    else:
        masked_local = f"{local[0]}***{local[-1]}"
    return f"{masked_local}@{domain}"


def sanitize_ws_email_config(raw: dict[str, Any] | None) -> WorkspaceEmailOut:
    """Return non-sensitive email config metadata without ever exposing secrets."""
    cfg = raw if isinstance(raw, dict) else {}
    has_secret = bool(cfg.get("secret_enc"))
    raw_port = cfg.get("smtp_port")
    smtp_port = int(raw_port) if isinstance(raw_port, (int, float)) else 587
    return WorkspaceEmailOut(
        enabled=bool(cfg.get("enabled", False)),
        provider=str(cfg.get("provider") or "resend"),
        from_email=str(cfg.get("from_email") or ""),
        from_name=str(cfg.get("from_name") or ""),
        smtp_host=str(cfg.get("smtp_host") or ""),
        smtp_port=smtp_port,
        smtp_username=str(cfg.get("smtp_username") or ""),
        smtp_use_tls=bool(cfg.get("smtp_use_tls", True)),
        has_secret=has_secret,
        secret_hint=str(cfg.get("secret_hint") or "") if has_secret else "",
    )


def _validate_public_smtp_host(host: str) -> None:
    cleaned = validate_no_crlf(host, "smtp_host").lower()
    if not cleaned:
        raise EmailDeliveryError("SMTP host is required.", status_code=400)
    if cleaned in {"localhost", "127.0.0.1", "::1"} or cleaned.endswith(".local"):
        raise SSRFBlockedError("Private or loopback SMTP hosts are not permitted.")
    try:
        infos = socket.getaddrinfo(cleaned, None, proto=socket.IPPROTO_TCP)
    except OSError as exc:
        raise EmailDeliveryError(f"Unable to resolve SMTP host '{cleaned}'.", status_code=400) from exc
    for info in infos:
        ip_str = info[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise SSRFBlockedError(f"Blocked private/internal SMTP host address ({ip_str}).")


def _send_via_smtp_sync(
    *,
    host: str,
    port: int,
    username: str,
    password: str,
    use_tls: bool,
    from_email: str,
    from_name: str,
    to_email: str,
    subject: str,
    body_text: str,
    ics_content: str | None = None,
    ics_filename: str = "interview-invite.ics",
) -> str | None:
    msg = EmailMessage()
    msg["From"] = formataddr((from_name, from_email)) if from_name else from_email
    msg["To"] = to_email
    msg["Subject"] = subject
    msg.set_content(body_text, charset="utf-8")

    if ics_content:
        msg.add_attachment(
            ics_content.encode("utf-8"),
            maintype="text",
            subtype="calendar",
            filename=ics_filename,
            params={"method": "REQUEST", "charset": "UTF-8"},
        )

    context = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=EMAIL_TIMEOUT_SECONDS, context=context) as server:
            if username:
                server.login(username, password)
            server.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=EMAIL_TIMEOUT_SECONDS) as server:
            server.ehlo()
            if not use_tls:
                raise EmailDeliveryError("SMTP TLS must be enabled for security.", status_code=400)
            server.starttls(context=context)
            server.ehlo()
            if username:
                server.login(username, password)
            server.send_message(msg)
    return msg.get("Message-ID")


async def send_workspace_email(
    raw_config: dict[str, Any] | None,
    *,
    to_email: str,
    subject: str,
    body_text: str,
    ics_content: str | None = None,
    ics_filename: str = "interview-invite.ics",
    transport: httpx.AsyncBaseTransport | None = None,
    skip_smtp_ssrf_check: bool = False,
) -> dict[str, Any]:
    """Send an email using the workspace's encrypted BYOK Resend or TLS SMTP credentials."""
    cfg = raw_config if isinstance(raw_config, dict) else {}
    if not cfg.get("enabled"):
        raise EmailDeliveryError(
            "Workspace BYOK email delivery is not enabled. Configure it in Workspace Settings.",
            status_code=400,
        )

    safe_to = validate_email_address(to_email, "recipient_email")
    safe_subject = validate_no_crlf(subject, "subject")
    if not safe_subject:
        raise EmailDeliveryError("Email subject cannot be empty.", status_code=400)
    if len(safe_subject) > 255:
        raise EmailDeliveryError("Email subject must not exceed 255 characters.", status_code=400)

    from_email = validate_email_address(str(cfg.get("from_email") or ""), "from_email")
    from_name = validate_no_crlf(str(cfg.get("from_name") or ""), "from_name")
    enc_secret = str(cfg.get("secret_enc") or "").strip()
    if not enc_secret:
        raise EmailDeliveryError("Email provider credentials are missing.", status_code=400)
    try:
        secret = decrypt_secret(enc_secret).strip()
    except SecretDecryptError as exc:
        raise EmailDeliveryError("Unable to decrypt workspace email credentials.", status_code=500) from exc

    provider = str(cfg.get("provider") or "resend").lower()
    if provider == "resend":
        from_header = f"{from_name} <{from_email}>" if from_name else from_email
        payload: dict[str, Any] = {
            "from": from_header,
            "to": [safe_to],
            "subject": safe_subject,
            "text": body_text,
        }
        if ics_content:
            payload["attachments"] = [
                {
                    "filename": ics_filename,
                    "content": base64.b64encode(ics_content.encode("utf-8")).decode("ascii"),
                    "content_type": "text/calendar; charset=utf-8; method=REQUEST",
                }
            ]
        async with httpx.AsyncClient(
            timeout=EMAIL_TIMEOUT_SECONDS,
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        ) as client:
            resp = await client.post(
                RESEND_API_URL,
                json=payload,
                headers={
                    "Authorization": f"Bearer {secret}",
                    "Content-Type": "application/json",
                },
            )
        if not (200 <= resp.status_code < 300):
            raise EmailDeliveryError(
                f"Resend API rejected the email (HTTP {resp.status_code}).",
                status_code=502,
            )
        msg_id: str | None = None
        try:
            body_json = resp.json()
            if isinstance(body_json, dict) and body_json.get("id"):
                msg_id = str(body_json["id"])[:128]
        except ValueError:
            msg_id = None
        return {"provider": "resend", "provider_message_id": msg_id}

    if provider == "smtp":
        smtp_host = validate_no_crlf(str(cfg.get("smtp_host") or ""), "smtp_host")
        smtp_port = int(cfg.get("smtp_port") or 587)
        if smtp_port < 1 or smtp_port > 65535:
            raise EmailDeliveryError("Invalid SMTP port.", status_code=400)
        smtp_username = validate_no_crlf(str(cfg.get("smtp_username") or ""), "smtp_username")
        if not skip_smtp_ssrf_check:
            try:
                _validate_public_smtp_host(smtp_host)
            except SSRFBlockedError as exc:
                raise EmailDeliveryError(str(exc), status_code=400) from exc
        try:
            msg_id = await asyncio.to_thread(
                _send_via_smtp_sync,
                host=smtp_host,
                port=smtp_port,
                username=smtp_username,
                password=secret,
                use_tls=bool(cfg.get("smtp_use_tls", True)),
                from_email=from_email,
                from_name=from_name,
                to_email=safe_to,
                subject=safe_subject,
                body_text=body_text,
                ics_content=ics_content,
                ics_filename=ics_filename,
            )
        except EmailDeliveryError:
            raise
        except Exception as exc:
            raise EmailDeliveryError(
                f"SMTP delivery failed ({exc.__class__.__name__}).",
                status_code=502,
            ) from exc
        return {"provider": "smtp", "provider_message_id": str(msg_id)[:128] if msg_id else None}

    raise EmailDeliveryError(f"Unsupported email provider '{provider}'.", status_code=400)
