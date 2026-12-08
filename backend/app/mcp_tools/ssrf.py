import ipaddress
import socket
from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

ALLOWED_GITHUB_HOSTS: frozenset[str] = frozenset({"github.com", "api.github.com"})
HTTP_TIMEOUT_SECONDS: float = 5.0
MAX_RESPONSE_BYTES: int = 1 * 1024 * 1024  # 1 MB hard cap against OOM


class SSRFBlockedError(ValueError):
    """Raised whenever an outbound URL violates HirePilot's SSRF defense rules."""


@dataclass(frozen=True)
class ValidatedTarget:
    url: str
    host: str
    resolved_ips: tuple[str, ...]


ResolverFn = Callable[[str, int], list[str]]


def _default_dns_resolve(host: str, port: int) -> list[str]:
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if sockaddr and sockaddr[0] not in ips:
            ips.append(str(sockaddr[0]))
    return ips


def _is_forbidden_ip(ip_str: str) -> bool:
    ip_obj = ipaddress.ip_address(ip_str)
    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_reserved
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
    ):
        return True
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        mapped = ip_obj.ipv4_mapped
        return (
            mapped.is_private
            or mapped.is_loopback
            or mapped.is_link_local
            or mapped.is_reserved
            or mapped.is_multicast
            or mapped.is_unspecified
        )
    return False


def validate_github_url(
    url: str,
    *,
    allowed_hosts: frozenset[str] = ALLOWED_GITHUB_HOSTS,
    resolver: ResolverFn = _default_dns_resolve,
) -> ValidatedTarget:
    """Enforce HTTPS, strict hostname allowlist, and DNS-resolved public IP validation."""
    if not url or not isinstance(url, str):
        raise SSRFBlockedError("Empty URL is not allowed.")

    parsed = urlparse(url.strip())
    if parsed.scheme.lower() != "https":
        raise SSRFBlockedError(f"Blocked non-HTTPS scheme: '{parsed.scheme}'.")

    if parsed.username or parsed.password:
        raise SSRFBlockedError("Blocked URL containing embedded credentials.")

    if parsed.port is not None and parsed.port != 443:
        raise SSRFBlockedError(f"Blocked non-443 port: {parsed.port}.")

    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        raise SSRFBlockedError("Missing hostname in URL.")

    # Reject raw IP literals immediately (e.g. 127.0.0.1, 169.254.169.254, ::1)
    try:
        ipaddress.ip_address(host)
        raise SSRFBlockedError(f"Blocked direct IP literal host: '{host}'.")
    except ValueError:
        pass

    if host not in allowed_hosts:
        raise SSRFBlockedError(f"Blocked host outside GitHub allowlist: '{host}'.")

    try:
        resolved_ips = resolver(host, 443)
    except OSError as exc:
        raise SSRFBlockedError(f"DNS resolution failed for '{host}': {exc}") from exc

    if not resolved_ips:
        raise SSRFBlockedError(f"No IP addresses resolved for '{host}'.")

    for ip_str in resolved_ips:
        if _is_forbidden_ip(ip_str):
            raise SSRFBlockedError(
                f"Blocked DNS resolution to private/reserved IP '{ip_str}' for '{host}'."
            )

    return ValidatedTarget(url=url.strip(), host=host, resolved_ips=tuple(resolved_ips))


async def safe_github_get_json(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    resolver: ResolverFn = _default_dns_resolve,
    timeout: float = HTTP_TIMEOUT_SECONDS,
    max_bytes: int = MAX_RESPONSE_BYTES,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    """Perform an SSRF-hardened GET with redirects disabled, 5s timeout, and 1MB size cap."""
    validate_github_url(url, resolver=resolver)

    req_headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "HirePilot-MCP-Verifier/1.0",
    }
    if headers:
        req_headers.update(headers)

    async with (
        httpx.AsyncClient(
            follow_redirects=False,
            timeout=timeout,
            transport=transport,
        ) as client,
        client.stream("GET", url, headers=req_headers) as response,
    ):
        if 300 <= response.status_code < 400:
            location = response.headers.get("location", "")
            raise SSRFBlockedError(
                f"Blocked HTTP redirect ({response.status_code}) to '{location}'."
            )
        response.raise_for_status()

        chunks: list[bytes] = []
        total = 0
        async for chunk in response.aiter_bytes():
            total += len(chunk)
            if total > max_bytes:
                raise SSRFBlockedError(
                    f"Response exceeded hard safety limit of {max_bytes} bytes."
                )
            chunks.append(chunk)

    import json

    return json.loads(b"".join(chunks).decode("utf-8"))
