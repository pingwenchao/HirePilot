import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from typing import Any, Literal
from uuid import UUID

from app.config import get_settings

logger = logging.getLogger("hirepilot.auth.security")

_WARNED_EPHEMERAL_SECRET = False


class TokenError(ValueError):
    """Raised when an access or resource token is missing, malformed, or expired."""


class SecretDecryptError(ValueError):
    """Raised when an encrypted BYOK secret fails integrity verification."""


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def validate_runtime_security() -> None:
    """Fail fast in production when signing/encryption secrets are missing or weak."""
    settings = get_settings()
    if settings.app_env.strip().lower() == "production":
        raw_secret = settings.auth_secret_key.strip()
        if len(raw_secret) < 32:
            raise RuntimeError(
                "AUTH_SECRET_KEY must be configured with at least 32 characters in production."
            )
        raw_byok_key = settings.byok_encryption_key.strip()
        if raw_byok_key:
            if len(raw_byok_key) < 32:
                raise RuntimeError(
                    "BYOK_ENCRYPTION_KEY must be configured with at least 32 characters in production."
                )
        else:
            logger.warning(
                "BYOK_ENCRYPTION_KEY is not set in production; deriving BYOK encryption key from AUTH_SECRET_KEY."
            )


def _get_signing_secret() -> bytes:
    global _WARNED_EPHEMERAL_SECRET
    settings = get_settings()
    raw = settings.auth_secret_key.strip()
    if raw:
        return raw.encode("utf-8")
    if settings.app_env.strip().lower() == "production":
        raise RuntimeError(
            "AUTH_SECRET_KEY is required in production and cannot fall back to DATABASE_URL."
        )
    if not _WARNED_EPHEMERAL_SECRET:
        _WARNED_EPHEMERAL_SECRET = True
        logger.warning(
            "AUTH_SECRET_KEY is not set; using ephemeral development key derived from DATABASE_URL."
        )
    return hashlib.sha256(f"hirepilot:{settings.database_url}".encode()).digest()


def _get_byok_master_secret(*, legacy_fallback: bool = False) -> bytes:
    settings = get_settings()
    dedicated = settings.byok_encryption_key.strip()
    if dedicated and not legacy_fallback:
        return dedicated.encode("utf-8")
    return _get_signing_secret()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    n, r, p = 16384, 8, 1
    derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32)
    return f"scrypt${n}${r}${p}${_b64url_encode(salt)}${_b64url_encode(derived)}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not stored_hash or not password:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = _b64url_decode(parts[4])
        expected = _b64url_decode(parts[5])
    except (ValueError, TypeError):
        return False
    candidate = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n,
        r=r,
        p=p,
        dklen=len(expected),
    )
    return hmac.compare_digest(candidate, expected)


_DUMMY_SCRYPT_HASH = hash_password("hirepilot-timing-normalization-dummy")


def verify_password_constant_time(password: str, stored_hash: str | None) -> bool:
    """Verify password against stored hash (or dummy scrypt hash when user missing) to prevent timing enumeration."""
    if not stored_hash:
        verify_password(password or "dummy", _DUMMY_SCRYPT_HASH)
        return False
    return verify_password(password, stored_hash)


def _encode_jwt(payload: dict[str, Any]) -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    head_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    body_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{head_b64}.{body_b64}".encode("ascii")
    sig = hmac.new(_get_signing_secret(), signing_input, hashlib.sha256).digest()
    return f"{head_b64}.{body_b64}.{_b64url_encode(sig)}"


def decode_token(token: str) -> dict[str, Any]:
    parts = token.strip().split(".")
    if len(parts) != 3:
        raise TokenError("Malformed bearer token")
    head_b64, body_b64, sig_b64 = parts
    signing_input = f"{head_b64}.{body_b64}".encode("ascii")
    expected_sig = hmac.new(_get_signing_secret(), signing_input, hashlib.sha256).digest()
    try:
        provided_sig = _b64url_decode(sig_b64)
    except (ValueError, TypeError) as exc:
        raise TokenError("Invalid token signature encoding") from exc
    if not hmac.compare_digest(provided_sig, expected_sig):
        raise TokenError("Invalid token signature")
    try:
        header = json.loads(_b64url_decode(head_b64))
        payload = json.loads(_b64url_decode(body_b64))
    except (ValueError, json.JSONDecodeError) as exc:
        raise TokenError("Corrupted token payload") from exc
    if not isinstance(header, dict) or header.get("alg") != "HS256" or not isinstance(payload, dict):
        raise TokenError("Unsupported token header or payload")
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or time.time() >= float(exp):
        raise TokenError("Token has expired")
    return payload


def create_access_token(
    user_id: UUID,
    role: str,
    *,
    token_version: int = 1,
    ttl_hours: int | None = None,
) -> str:
    settings = get_settings()
    hours = ttl_hours if ttl_hours is not None else settings.auth_token_ttl_hours
    now = int(time.time())
    payload = {
        "sub": str(user_id),
        "role": role,
        "scope": "access",
        "tv": int(token_version),
        "iat": now,
        "exp": now + max(60, hours * 3600),
    }
    return _encode_jwt(payload)


def create_resource_token(
    user_id: UUID,
    resource_type: Literal["batch", "task"],
    resource_id: UUID,
    *,
    token_version: int = 1,
    ttl_seconds: int | None = None,
) -> str:
    settings = get_settings()
    ttl = ttl_seconds if ttl_seconds is not None else settings.resource_token_ttl_seconds
    now = int(time.time())
    payload = {
        "sub": str(user_id),
        "scope": "resource",
        "rtype": resource_type,
        "rid": str(resource_id),
        "tv": int(token_version),
        "iat": now,
        "exp": now + max(30, ttl),
    }
    return _encode_jwt(payload)


def _derive_enc_keys(*, legacy_fallback: bool = False) -> tuple[bytes, bytes]:
    master = _get_byok_master_secret(legacy_fallback=legacy_fallback)
    enc_key = hashlib.sha256(b"hirepilot-byok-enc:" + master).digest()
    mac_key = hashlib.sha256(b"hirepilot-byok-mac:" + master).digest()
    return enc_key, mac_key


def _ctr_keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    out = bytearray()
    counter = 0
    while len(out) < length:
        block = hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest()
        out.extend(block)
        counter += 1
    return bytes(out[:length])


def encrypt_secret(plaintext: str) -> str:
    enc_key, mac_key = _derive_enc_keys()
    nonce = secrets.token_bytes(16)
    pt_bytes = plaintext.encode("utf-8")
    stream = _ctr_keystream(enc_key, nonce, len(pt_bytes))
    ct_bytes = bytes(a ^ b for a, b in zip(pt_bytes, stream, strict=True))
    mac = hmac.new(mac_key, nonce + ct_bytes, hashlib.sha256).digest()
    version = "enc2" if get_settings().byok_encryption_key.strip() else "enc1"
    return f"{version}${_b64url_encode(nonce)}${_b64url_encode(ct_bytes)}${_b64url_encode(mac)}"


def decrypt_secret(ciphertext: str) -> str:
    parts = ciphertext.split("$")
    if len(parts) != 4 or parts[0] not in {"enc1", "enc2"}:
        raise SecretDecryptError("Unsupported encrypted secret format")
    try:
        nonce = _b64url_decode(parts[1])
        ct_bytes = _b64url_decode(parts[2])
        provided_mac = _b64url_decode(parts[3])
    except (ValueError, TypeError) as exc:
        raise SecretDecryptError("Malformed encrypted secret") from exc

    enc_key, mac_key = _derive_enc_keys()
    expected_mac = hmac.new(mac_key, nonce + ct_bytes, hashlib.sha256).digest()
    if not hmac.compare_digest(provided_mac, expected_mac):
        # Allow seamless decryption of legacy enc1 secrets after dedicated BYOK_ENCRYPTION_KEY rollout
        if parts[0] == "enc1" and get_settings().byok_encryption_key.strip():
            enc_key, mac_key = _derive_enc_keys(legacy_fallback=True)
            expected_mac = hmac.new(mac_key, nonce + ct_bytes, hashlib.sha256).digest()
            if not hmac.compare_digest(provided_mac, expected_mac):
                raise SecretDecryptError("Secret integrity check failed")
        else:
            raise SecretDecryptError("Secret integrity check failed")
    stream = _ctr_keystream(enc_key, nonce, len(ct_bytes))
    pt_bytes = bytes(a ^ b for a, b in zip(ct_bytes, stream, strict=True))
    return pt_bytes.decode("utf-8")


def mask_api_key(plaintext: str) -> str:
    clean = plaintext.strip()
    if not clean:
        return ""
    if len(clean) <= 6:
        return "••••"
    return f"{clean[:3]}••••{clean[-4:]}"
