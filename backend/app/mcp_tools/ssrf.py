import asyncio
import ipaddress
import json
import socket
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

import httpx
from httpcore._backends.anyio import AnyIOBackend
from httpcore._backends.base import SOCKET_OPTION, AsyncNetworkStream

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


async def _async_dns_resolve(host: str, port: int) -> list[str]:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    ips: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if sockaddr and sockaddr[0] not in ips:
            ips.append(str(sockaddr[0]))
    return ips


_NAT64_NETS = (
    ipaddress.ip_network("64:ff9b::/96"),
    ipaddress.ip_network("64:ff9b:1::/48"),
)


def _is_forbidden_ip(ip_str: str) -> bool:
    ip_obj = ipaddress.ip_address(ip_str)
    if isinstance(ip_obj, ipaddress.IPv6Address):
        if any(ip_obj in net for net in _NAT64_NETS):
            return True
        if ip_obj.sixtofour is not None and _is_forbidden_ip(str(ip_obj.sixtofour)):
            return True
        if ip_obj.teredo is not None:
            server_ip, client_ip = ip_obj.teredo
            if _is_forbidden_ip(str(server_ip)) or _is_forbidden_ip(str(client_ip)):
                return True
        if ip_obj.ipv4_mapped is not None:
            ip_obj = ip_obj.ipv4_mapped
    # `not is_global` blocks loopback, RFC1918 private, link-local (169.254.0.0/16),
    # RFC6598 CGNAT (100.64.0.0/10, e.g. Alibaba metadata 100.100.100.200), reserved,
    # and unspecified addresses. Also explicitly block multicast.
    return (not ip_obj.is_global) or ip_obj.is_multicast


def _normalize_host_idna(host: str) -> str:
    raw = (host or "").strip().lower().rstrip(".")
    if not raw:
        return ""
    try:
        ipaddress.ip_address(raw)
        return raw
    except ValueError:
        pass
    try:
        return raw.encode("idna").decode("ascii").lower().rstrip(".")
    except UnicodeError as exc:
        raise SSRFBlockedError(f"Invalid IDNA hostname: '{host}'.") from exc


def _validate_url_syntax_and_host(
    url: str,
    allowed_hosts: frozenset[str],
) -> tuple[str, str]:
    if not url or not isinstance(url, str):
        raise SSRFBlockedError("Empty URL is not allowed.")

    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() != "https":
        raise SSRFBlockedError(f"Blocked non-HTTPS scheme: '{parsed.scheme}'.")

    if parsed.username or parsed.password:
        raise SSRFBlockedError("Blocked URL containing embedded credentials.")

    if parsed.port is not None and parsed.port != 443:
        raise SSRFBlockedError(f"Blocked non-443 port: {parsed.port}.")

    host = _normalize_host_idna(parsed.hostname or "")
    if not host:
        raise SSRFBlockedError("Missing hostname in URL.")

    # Reject raw IP literals immediately (e.g. 127.0.0.1, 169.254.169.254, ::1)
    is_ip_literal = False
    try:
        ipaddress.ip_address(host)
        is_ip_literal = True
    except ValueError:
        pass
    if is_ip_literal:
        raise SSRFBlockedError(f"Blocked direct IP literal host: '{host}'.")

    if host not in allowed_hosts:
        raise SSRFBlockedError(f"Blocked host outside GitHub allowlist: '{host}'.")

    return cleaned, host


def _verify_resolved_ips(host: str, resolved_ips: list[str]) -> None:
    if not resolved_ips:
        raise SSRFBlockedError(f"No IP addresses resolved for '{host}'.")

    for ip_str in resolved_ips:
        if _is_forbidden_ip(ip_str):
            raise SSRFBlockedError(
                f"Blocked DNS resolution to private/reserved IP '{ip_str}' for '{host}'."
            )


def validate_public_api_base_url_syntax(url: str) -> str:
    """Ensure a user-supplied BYOK OpenAI-compatible base URL is HTTPS and non-internal."""
    if not url or not isinstance(url, str):
        raise SSRFBlockedError("API Base URL cannot be empty.")

    cleaned = url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() != "https":
        raise SSRFBlockedError("API Base URL must use https://.")

    if parsed.username or parsed.password:
        raise SSRFBlockedError("Blocked API Base URL containing embedded credentials.")

    if parsed.port is not None and parsed.port != 443:
        raise SSRFBlockedError(f"Blocked non-443 port in API Base URL: {parsed.port}.")

    host = _normalize_host_idna(parsed.hostname or "")
    if not host:
        raise SSRFBlockedError("Missing hostname in API Base URL.")

    is_ip_literal = False
    try:
        ipaddress.ip_address(host)
        is_ip_literal = True
    except ValueError:
        pass
    if is_ip_literal:
        raise SSRFBlockedError(f"Direct IP literal hosts are not allowed: '{host}'.")

    if host in {"localhost", "metadata.google.internal"} or host.endswith(
        (".local", ".internal", ".localhost")
    ):
        raise SSRFBlockedError(f"Internal or reserved hostname is not allowed: '{host}'.")

    return cleaned


async def validate_public_api_base_url_target_async(
    url: str,
    *,
    resolver: ResolverFn | None = None,
) -> ValidatedTarget:
    """Validate BYOK API Base URL syntax and return ValidatedTarget with DNS-resolved public IPs."""
    cleaned = validate_public_api_base_url_syntax(url)
    parsed = urlparse(cleaned)
    host = _normalize_host_idna(parsed.hostname or "")
    port = parsed.port or 443

    try:
        if resolver is None or resolver is _default_dns_resolve:
            resolved_ips = await _async_dns_resolve(host, port)
        else:
            resolved_ips = resolver(host, port)
    except OSError as exc:
        raise SSRFBlockedError(f"DNS resolution failed for '{host}': {exc}") from exc

    _verify_resolved_ips(host, resolved_ips)
    return ValidatedTarget(url=cleaned, host=host, resolved_ips=tuple(resolved_ips))


async def validate_public_api_base_url_async(
    url: str,
    *,
    resolver: ResolverFn | None = None,
) -> str:
    """Validate BYOK API Base URL syntax and verify DNS resolves exclusively to public IPs."""
    target = await validate_public_api_base_url_target_async(url, resolver=resolver)
    return target.url


def validate_github_url(
    url: str,
    *,
    allowed_hosts: frozenset[str] = ALLOWED_GITHUB_HOSTS,
    resolver: ResolverFn = _default_dns_resolve,
) -> ValidatedTarget:
    """Enforce HTTPS, strict hostname allowlist, and DNS-resolved public IP validation."""
    cleaned, host = _validate_url_syntax_and_host(url, allowed_hosts)

    try:
        resolved_ips = resolver(host, 443)
    except OSError as exc:
        raise SSRFBlockedError(f"DNS resolution failed for '{host}': {exc}") from exc

    _verify_resolved_ips(host, resolved_ips)
    return ValidatedTarget(url=cleaned, host=host, resolved_ips=tuple(resolved_ips))


async def validate_github_url_async(
    url: str,
    *,
    allowed_hosts: frozenset[str] = ALLOWED_GITHUB_HOSTS,
    resolver: ResolverFn | None = None,
) -> ValidatedTarget:
    """Async variant using non-blocking `loop.getaddrinfo` for DNS resolution."""
    cleaned, host = _validate_url_syntax_and_host(url, allowed_hosts)

    try:
        if resolver is None or resolver is _default_dns_resolve:
            resolved_ips = await _async_dns_resolve(host, 443)
        else:
            resolved_ips = resolver(host, 443)
    except OSError as exc:
        raise SSRFBlockedError(f"DNS resolution failed for '{host}': {exc}") from exc

    _verify_resolved_ips(host, resolved_ips)
    return ValidatedTarget(url=cleaned, host=host, resolved_ips=tuple(resolved_ips))


class PinnedIPAnyIOBackend(AnyIOBackend):
    """AnyIO network backend that pins TCP dial to a pre-validated IP while keeping TLS SNI/Host."""

    def __init__(self, *, pinned_host: str, pinned_ip: str) -> None:
        super().__init__()
        self.pinned_host = _normalize_host_idna(pinned_host)
        self.pinned_ip = pinned_ip

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[SOCKET_OPTION] | None = None,
    ) -> AsyncNetworkStream:
        req_host = _normalize_host_idna(host)
        if req_host != self.pinned_host:
            raise SSRFBlockedError(
                f"Blocked unpinned TCP connection to '{host}' (expected '{self.pinned_host}')."
            )
        return await super().connect_tcp(
            self.pinned_ip,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )


def build_pinned_transport(target: ValidatedTarget) -> httpx.AsyncHTTPTransport:
    """Create an AsyncHTTPTransport pinned to the first DNS-validated public IP (prefer IPv4)."""
    ipv4_ips = [ip for ip in target.resolved_ips if ":" not in ip]
    chosen_ip = ipv4_ips[0] if ipv4_ips else target.resolved_ips[0]
    transport = httpx.AsyncHTTPTransport()
    transport._pool._network_backend = PinnedIPAnyIOBackend(
        pinned_host=target.host,
        pinned_ip=chosen_ip,
    )
    return transport


def build_ssrf_safe_httpx_client(
    target: ValidatedTarget,
    *,
    timeout: float = 30.0,
) -> httpx.AsyncClient:
    """Create a redirect-disabled httpx client pinned to pre-validated public IPs."""
    return httpx.AsyncClient(
        follow_redirects=False,
        trust_env=False,
        timeout=timeout,
        transport=build_pinned_transport(target),
    )


async def safe_github_get_json(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    resolver: ResolverFn | None = None,
    timeout: float = HTTP_TIMEOUT_SECONDS,
    max_bytes: int = MAX_RESPONSE_BYTES,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Any:
    """Perform an SSRF-hardened GET with IP pinning, redirects disabled, 5s timeout, 1MB cap."""
    target = await validate_github_url_async(url, resolver=resolver)

    req_headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "HirePilot-MCP-Verifier/1.0",
    }
    if headers:
        req_headers.update(headers)

    effective_transport = transport if transport is not None else build_pinned_transport(target)

    async with (
        httpx.AsyncClient(
            follow_redirects=False,
            trust_env=False,
            timeout=timeout,
            transport=effective_transport,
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

    return json.loads(b"".join(chunks).decode("utf-8"))
