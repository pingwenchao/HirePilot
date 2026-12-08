import hashlib
import re
from pathlib import Path
from uuid import UUID

SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+")


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sanitize_filename(filename: str) -> str:
    base = Path(filename).name.strip() or "resume.pdf"
    cleaned = SAFE_FILENAME_RE.sub("_", base)
    return cleaned[:180]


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
