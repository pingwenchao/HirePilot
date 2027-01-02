"""Safe ZIP batch extraction with Zip-Slip, Zip-Bomb, symlink, and magic-byte defenses (#22)."""

from __future__ import annotations

import io
import zipfile
import zlib
from pathlib import Path

VALID_SOURCE_CHANNELS: frozenset[str] = frozenset(
    {
        "boss",
        "liepin",
        "referral",
        "direct_apply",
        "agency",
        "linkedin",
        "manual_upload",
    }
)
ALLOWED_RESUME_EXTS: frozenset[str] = frozenset({".pdf", ".docx", ".txt", ".md"})
MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024
MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024
MAX_ZIP_FILES = 50
MAX_COMPRESSION_RATIO = 100.0


class ZipIntakeError(ValueError):
    """Raised when an uploaded ZIP archive fails security or format checks."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.status_code = status_code


def normalize_source_channel(raw: str | None, *, default: str = "manual_upload") -> str:
    cleaned = (raw or "").strip().lower()
    if cleaned in VALID_SOURCE_CHANNELS:
        return cleaned
    return default


def _is_unsafe_archive_path(member_name: str, info: zipfile.ZipInfo) -> bool:
    normalized = (member_name or "").replace("\\", "/")
    if not normalized or "\x00" in normalized:
        return True
    if normalized.startswith("/") or ":" in normalized:
        return True
    parts = [p for p in normalized.split("/") if p]
    if any(p == ".." for p in parts):
        return True
    # Reject POSIX symlinks (0o120000)
    mode = (info.external_attr >> 16) & 0o170000
    return mode == 0o120000


def _validate_resume_magic(filename: str, data: bytes) -> bool:
    ext = Path(filename).suffix.lower()
    if ext == ".pdf":
        return data[:64].lstrip().startswith(b"%PDF-")
    if ext == ".docx":
        if len(data) < 4 or data[:4] != b"PK\x03\x04":
            return False
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as inner_zf:
                if "word/document.xml" not in inner_zf.namelist():
                    return False
                xml_info = inner_zf.getinfo("word/document.xml")
                return xml_info.file_size <= MAX_SINGLE_FILE_BYTES
        except (zipfile.BadZipFile, zlib.error, RuntimeError, OSError):
            return False
    return ext in {".txt", ".md"} and len(data) > 0


def _dedupe_filename(base_name: str, used: set[str]) -> str:
    candidate = base_name
    stem = Path(base_name).stem or "resume"
    suffix = Path(base_name).suffix.lower()
    idx = 2
    while candidate.lower() in used:
        candidate = f"{stem}_{idx}{suffix}"
        idx += 1
    used.add(candidate.lower())
    return candidate


def extract_resumes_from_zip_bytes(
    zip_bytes: bytes,
    *,
    max_total_bytes: int = MAX_ZIP_TOTAL_BYTES,
    max_single_bytes: int = MAX_SINGLE_FILE_BYTES,
    max_files: int = MAX_ZIP_FILES,
    max_ratio: float = MAX_COMPRESSION_RATIO,
) -> list[tuple[str, bytes]]:
    if not zip_bytes or len(zip_bytes) > max_total_bytes:
        raise ZipIntakeError("ZIP archive is empty or exceeds the maximum allowed size.")

    extracted: list[tuple[str, bytes]] = []
    used_names: set[str] = set()
    total_uncompressed = 0

    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            infos = zf.infolist()
            for info in infos:
                name = info.filename or ""
                if _is_unsafe_archive_path(name, info):
                    raise ZipIntakeError("Unsafe archive path detected (Zip-Slip rejected).")

                if info.is_dir():
                    continue

                normalized = name.replace("\\", "/")
                segments = [s for s in normalized.split("/") if s]
                if any(s == "__MACOSX" for s in segments):
                    continue
                basename = segments[-1] if segments else ""
                if not basename or basename.startswith("."):
                    continue

                ext = Path(basename).suffix.lower()
                if ext not in ALLOWED_RESUME_EXTS:
                    continue

                if info.flag_bits & 0x1:
                    raise ZipIntakeError("Encrypted ZIP archives are not supported.")

                if len(extracted) >= max_files:
                    raise ZipIntakeError(
                        f"ZIP archive contains more than {max_files} resume files."
                    )

                if info.file_size > max_single_bytes:
                    raise ZipIntakeError(
                        f"File '{basename}' exceeds single-file limit ({max_single_bytes // (1024 * 1024)} MB)."
                    )

                if info.compress_size > 0 and (info.file_size / info.compress_size) > max_ratio:
                    raise ZipIntakeError(
                        "Suspicious ZIP compression ratio detected (Zip-Bomb rejected)."
                    )

                with zf.open(info, "r") as member:
                    data = member.read(max_single_bytes + 1)

                if len(data) > max_single_bytes:
                    raise ZipIntakeError(
                        f"File '{basename}' uncompressed payload exceeds safe limit."
                    )

                if len(data) > 65536 and (len(data) / max(1, info.compress_size)) > max_ratio:
                    raise ZipIntakeError(
                        "Suspicious ZIP compression ratio detected (Zip-Bomb rejected)."
                    )

                total_uncompressed += len(data)
                if total_uncompressed > max_total_bytes:
                    raise ZipIntakeError(
                        "ZIP uncompressed payload exceeds safe total limit."
                    )

                if not _validate_resume_magic(basename, data):
                    continue

                unique_name = _dedupe_filename(basename, used_names)
                extracted.append((unique_name, data))
    except ZipIntakeError:
        raise
    except (zipfile.BadZipFile, zlib.error, RuntimeError, NotImplementedError, OSError) as exc:
        raise ZipIntakeError("Corrupted or invalid ZIP archive.") from exc

    if not extracted:
        raise ZipIntakeError(
            "No valid resume files (.pdf, .docx, .txt, .md) found in ZIP archive."
        )
    return extracted
