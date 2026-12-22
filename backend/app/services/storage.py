import hashlib
import re
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+")


@dataclass(slots=True)
class StagedUpload:
    filename: str
    file_sha256: str
    temp_path: Path | None = None
    raw_bytes: bytes | None = None


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sanitize_filename(filename: str) -> str:
    base = Path(filename).name.strip() or "resume.pdf"
    cleaned = SAFE_FILENAME_RE.sub("_", base)
    if len(cleaned) <= 180:
        return cleaned
    p = Path(cleaned)
    ext = p.suffix[:24]
    stem = p.stem[: max(1, 180 - len(ext))]
    return f"{stem}{ext}"


def save_uploaded_file(
    upload_root: str | Path,
    batch_id: UUID,
    task_id: UUID,
    filename: str,
    content: bytes,
) -> Path:
    batch_dir = Path(upload_root) / str(batch_id)
    batch_dir.mkdir(parents=True, exist_ok=True)
    safe_name = sanitize_filename(filename)
    dest = batch_dir / f"{task_id}_{safe_name}"
    dest.write_bytes(content)
    return dest


def move_staged_file(
    upload_root: str | Path,
    batch_id: UUID,
    task_id: UUID,
    staged: StagedUpload,
) -> Path:
    """Persist a staged upload into its final batch path without buffering extra copies in RAM."""
    batch_dir = Path(upload_root) / str(batch_id)
    batch_dir.mkdir(parents=True, exist_ok=True)
    safe_name = sanitize_filename(staged.filename)
    dest = batch_dir / f"{task_id}_{safe_name}"
    if staged.temp_path is not None:
        shutil.move(str(staged.temp_path), str(dest))
        return dest
    dest.write_bytes(staged.raw_bytes or b"")
    return dest


def remove_uploaded_files(paths: list[Path]) -> None:
    """Best-effort cleanup of uploaded files and empty parent batch directories."""
    parent_dirs: set[Path] = set()
    for path in paths:
        parent_dirs.add(path.parent)
        try:
            if path.exists():
                path.unlink()
        except OSError:
            pass
    for directory in parent_dirs:
        try:
            if directory.exists() and not any(directory.iterdir()):
                directory.rmdir()
        except OSError:
            pass


def cleanup_expired_uploads(
    upload_dir: str | Path,
    *,
    ttl_hours: float = 72.0,
    active_batch_ids: set[str] | None = None,
) -> int:
    """Delete expired uploaded files outside active/non-terminal batches and prune empty dirs."""
    root = Path(upload_dir)
    if not root.exists() or not root.is_dir():
        return 0

    cutoff = time.time() - max(0.0, ttl_hours) * 3600.0
    protected = active_batch_ids or set()
    removed = 0

    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        if entry.name in protected:
            continue
        for file_path in list(entry.iterdir()):
            if not file_path.is_file():
                continue
            try:
                if file_path.stat().st_mtime < cutoff:
                    file_path.unlink()
                    removed += 1
            except OSError:
                continue
        try:
            if entry.exists() and not any(entry.iterdir()):
                entry.rmdir()
        except OSError:
            pass

    return removed
