import io
import re
import xml.etree.ElementTree as ET
import zipfile
import zlib
from pathlib import Path
from typing import Any

import pdfplumber
from pypdf import PdfReader

from app.config import get_settings

DOCX_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DOCX_MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024

SECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "education",
        re.compile(
            r"^(?:#+\s*)?(?:(?:education|academic background)\b|(?:教育背景|学历背景|教育经历))",
            re.IGNORECASE,
        ),
    ),
    (
        "experience",
        re.compile(
            r"^(?:#+\s*)?(?:(?:(?:work|internship|professional)\s+experience|experience)\b|(?:实习经历|工作经历))",
            re.IGNORECASE,
        ),
    ),
    (
        "projects",
        re.compile(
            r"^(?:#+\s*)?(?:(?:selected\s+projects|projects|project\s+experience)\b|(?:项目经历|个人项目|开源项目))",
            re.IGNORECASE,
        ),
    ),
    (
        "skills",
        re.compile(
            r"^(?:#+\s*)?(?:(?:technical\s+skills|skills)\b|(?:技能清单|专业技能|技术栈))",
            re.IGNORECASE,
        ),
    ),
    (
        "awards",
        re.compile(
            r"^(?:#+\s*)?(?:(?:awards|honors|honours|achievements)\b|(?:获奖经历|荣誉奖项))",
            re.IGNORECASE,
        ),
    ),
]

SHORT_HEADER_SUFFIX_RE = re.compile(
    r"^(?:介绍|概览|详情|总结|清单|列表|汇总|信息|背景|经历|成果|及成果|与成果|"
    r"\d{4}(?:\s*[-~–—至/]\s*(?:\d{4}|至今|present|now))?|"
    r"\([^)]{1,16}\)|（[^）]{1,16}）)$",
    re.IGNORECASE,
)

GITHUB_URL_RE = re.compile(
    r"(?:https?://)?(?:www\.)?github\.com/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:/[A-Za-z0-9._-]+)?)",
    re.IGNORECASE,
)

RESERVED_GITHUB_PATHS: frozenset[str] = frozenset(
    {
        "features",
        "topics",
        "orgs",
        "about",
        "pricing",
        "enterprise",
        "marketplace",
        "explore",
        "login",
        "signup",
        "settings",
        "notifications",
        "pulls",
        "issues",
        "sponsors",
        "security",
        "blog",
        "collections",
        "events",
        "trending",
        "apps",
        "docs",
    }
)

SKILL_TOKEN_RE = re.compile(
    r"\b(?:Python|Java|Go|Golang|Rust|C\+\+|C#|Node\.js|TypeScript|JavaScript|SQL|FastAPI|Spring Boot|"
    r"Django|Next\.js|React|Vue|PostgreSQL|MySQL|ClickHouse|MongoDB|Elasticsearch|pgvector|Redis|"
    r"Kafka|RabbitMQ|Docker|Kubernetes|K8s|LangGraph|LangChain|MCP|RAG|RAGFlow|Dify|Ollama|"
    r"PyTorch|TensorFlow|CUDA|vLLM|Spark|Flink|gRPC|GraphQL|Nginx|PyTest|Testcontainers|k6|"
    r"Prometheus|Grafana|Git|Linux|AWS|GCP|Azure|LLM|BM25|HNSW)\b",
    re.IGNORECASE,
)


def extract_text_from_pdf_bytes(data: bytes) -> str:
    """Extract text preserving tables with pdfplumber, falling back to pypdf and plain text."""
    if not data:
        return ""

    if not data.lstrip().startswith(b"%PDF"):
        return data.decode("utf-8", errors="ignore").strip()

    pages_text: list[str] = []
    max_pages = max(1, get_settings().max_pdf_pages)
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            for page in pdf.pages[:max_pages]:
                parts: list[str] = []
                page_text = (page.extract_text(x_tolerance=2, y_tolerance=2) or "").strip()
                if page_text:
                    parts.append(page_text)
                norm_page_text = re.sub(r"\s+", " ", page_text).strip().lower()
                tables = page.extract_tables() or []
                for table in tables:
                    raw_rows = [
                        [(cell or "").strip() for cell in row]
                        for row in table
                        if row and any((cell or "").strip() for cell in row)
                    ]
                    rows = [" | ".join(r) for r in raw_rows]
                    missing_rows = [
                        row_str
                        for r, row_str in zip(raw_rows, rows, strict=True)
                        if re.sub(r"\s+", " ", " ".join(c for c in r if c)).strip().lower()
                        not in norm_page_text
                    ]
                    if missing_rows:
                        parts.append("\n".join(missing_rows))
                if parts:
                    pages_text.append("\n".join(parts))
    except Exception:  # noqa: BLE001
        pages_text = []

    combined = "\n\n".join(pages_text).strip()
    if combined:
        return combined

    # Fallback to pypdf if pdfplumber returned empty text; never decode raw %PDF binary as UTF-8
    try:
        reader = PdfReader(io.BytesIO(data))
        pypdf_pages = [(page.extract_text() or "").strip() for page in reader.pages[:max_pages]]
        return "\n\n".join(p for p in pypdf_pages if p).strip()
    except Exception:  # noqa: BLE001
        return ""


def _extract_docx_paragraph_text(p_elem: ET.Element) -> str:
    texts: list[str] = []
    for node in p_elem.iter():
        if node.tag == f"{DOCX_NS}t" and node.text:
            texts.append(node.text)
        elif node.tag in {f"{DOCX_NS}br", f"{DOCX_NS}cr"}:
            texts.append("\n")
        elif node.tag == f"{DOCX_NS}tab":
            texts.append(" ")
    return "".join(texts).strip()


def _walk_docx_container(container: ET.Element, blocks: list[str]) -> None:
    """Recursively collect paragraphs, tables (including nested), SDTs, and text boxes."""
    for child in container:
        tag = child.tag
        if tag == f"{DOCX_NS}p":
            para = _extract_docx_paragraph_text(child)
            if para:
                blocks.append(para)
        elif tag == f"{DOCX_NS}tbl":
            for tr in child.findall(f"{DOCX_NS}tr"):
                cells: list[str] = []
                for tc in tr.findall(f"{DOCX_NS}tc"):
                    cell_blocks: list[str] = []
                    _walk_docx_container(tc, cell_blocks)
                    cell_text = " ".join(b for b in cell_blocks if b).strip()
                    if cell_text:
                        cells.append(cell_text)
                if cells:
                    blocks.append(" | ".join(cells))
        elif tag in {f"{DOCX_NS}sdt", f"{DOCX_NS}sdtContent", f"{DOCX_NS}txbxContent"}:
            _walk_docx_container(child, blocks)
        else:
            # Capture text boxes nested inside drawings/shapes without re-walking table paragraphs
            for txbx in child.findall(f".//{DOCX_NS}txbxContent"):
                _walk_docx_container(txbx, blocks)


def _read_bounded_zip_xml(zf: zipfile.ZipFile, name: str, limit: int) -> bytes:
    info = zf.getinfo(name)
    if info.file_size > limit:
        raise ValueError(f"DOCX {name} exceeds max safe uncompressed limit.")
    with zf.open(name) as fp:
        raw = fp.read(limit + 1)
    if len(raw) > limit:
        raise ValueError(f"DOCX {name} exceeds max safe uncompressed limit.")
    return raw


def extract_text_from_docx_bytes(data: bytes) -> str:
    """Extract text, headers/footers, SDTs, text boxes, and tables from OOXML .docx bytes."""
    if not data or len(data) < 4 or data[:4] != b"PK\x03\x04":
        return ""

    header_xmls: list[bytes] = []
    footer_xmls: list[bytes] = []
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            names = zf.namelist()
            if "word/document.xml" not in names:
                return ""
            # Stream-read with a hard byte bound to defeat spoofed ZIP file_size headers (Zip Bombs)
            xml_bytes = _read_bounded_zip_xml(zf, "word/document.xml", DOCX_MAX_UNCOMPRESSED_BYTES)
            remaining = max(0, DOCX_MAX_UNCOMPRESSED_BYTES - len(xml_bytes))
            for name in sorted(names):
                if remaining <= 0:
                    break
                if re.fullmatch(r"word/header\d*\.xml", name):
                    h_bytes = _read_bounded_zip_xml(zf, name, remaining)
                    remaining -= len(h_bytes)
                    header_xmls.append(h_bytes)
                elif re.fullmatch(r"word/footer\d*\.xml", name):
                    f_bytes = _read_bounded_zip_xml(zf, name, remaining)
                    remaining -= len(f_bytes)
                    footer_xmls.append(f_bytes)
    except ValueError:
        raise
    except (zipfile.BadZipFile, zlib.error, RuntimeError, NotImplementedError, OSError, KeyError):
        return ""

    blocks: list[str] = []
    for raw_part in [*header_xmls, xml_bytes, *footer_xmls]:
        try:
            root = ET.fromstring(raw_part)
        except ET.ParseError:
            continue
        body = root.find(f"{DOCX_NS}body")
        _walk_docx_container(body if body is not None else root, blocks)
    return "\n".join(blocks).strip()


def extract_text_from_file(file_path: str | Path) -> str:
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"Resume file not found: {path.name}")
    raw_bytes = path.read_bytes()
    suffix = path.suffix.lower()
    if suffix == ".docx" or raw_bytes[:4] == b"PK\x03\x04":
        return extract_text_from_docx_bytes(raw_bytes)
    return extract_text_from_pdf_bytes(raw_bytes)


def extract_github_urls(text: str) -> list[str]:
    seen: set[str] = set()
    urls: list[str] = []
    for match in GITHUB_URL_RE.finditer(text):
        path = match.group(1).rstrip(".,);:]")
        first_segment = path.split("/", 1)[0].lower()
        if first_segment in RESERVED_GITHUB_PATHS:
            continue
        normalized = f"https://github.com/{path}"
        lower = normalized.lower()
        if lower not in seen:
            seen.add(lower)
            urls.append(normalized)
    return urls


def extract_skills(text: str) -> list[str]:
    seen: dict[str, str] = {}
    for match in SKILL_TOKEN_RE.finditer(text):
        token = match.group(0)
        key = token.lower()
        if key not in seen:
            seen[key] = token
    return list(seen.values())


def parse_resume_sections(raw_text: str) -> dict[str, Any]:
    """Semantically segment resume text by logical sections without mid-entry truncation."""
    buckets: dict[str, list[str]] = {
        "header": [],
        "education": [],
        "experience": [],
        "projects": [],
        "skills": [],
        "awards": [],
    }
    current_section = "header"

    for raw_line in raw_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        matched_section: str | None = None
        inline_remainder = ""
        for sec_name, pattern in SECTION_PATTERNS:
            match = pattern.match(line)
            if not match:
                continue
            trailing = line[match.end() :]
            stripped_trailing = trailing.lstrip()
            has_colon = stripped_trailing.startswith((":", "："))
            if not stripped_trailing:
                matched_section = sec_name
                break
            if has_colon:
                matched_section = sec_name
                inline_remainder = stripped_trailing[1:].strip()
                break
            if len(line) <= 64 and stripped_trailing[0] in {"-", "—", "|", "·"}:
                matched_section = sec_name
                inline_remainder = stripped_trailing[1:].strip()
                break
            if len(line) <= 24 and SHORT_HEADER_SUFFIX_RE.fullmatch(stripped_trailing):
                matched_section = sec_name
                break
        if matched_section is not None:
            current_section = matched_section
            if inline_remainder:
                buckets[current_section].append(inline_remainder)
            continue
        buckets[current_section].append(line)

    sections_text = {key: "\n".join(lines).strip() for key, lines in buckets.items()}

    # Build coherent retrieval chunks keeping each experience/project section intact
    chunks: list[dict[str, str]] = []
    for sec_type in ("experience", "projects", "education", "skills", "awards"):
        content = sections_text[sec_type]
        if not content:
            continue
        # Split very long sections only on blank/entry boundaries, never mid-sentence
        if len(content) <= 1800:
            chunks.append({"section_type": sec_type, "content": content})
        else:
            lines = buckets[sec_type]
            current_buf: list[str] = []
            current_len = 0
            for ln in lines:
                if current_len + len(ln) > 1500 and current_buf:
                    chunks.append({"section_type": sec_type, "content": "\n".join(current_buf)})
                    current_buf = [ln]
                    current_len = len(ln)
                else:
                    current_buf.append(ln)
                    current_len += len(ln) + 1
            if current_buf:
                chunks.append({"section_type": sec_type, "content": "\n".join(current_buf)})

    if not chunks and raw_text.strip():
        chunks.append({"section_type": "experience", "content": raw_text.strip()[:1800]})

    return {
        "header": sections_text["header"],
        "education": sections_text["education"],
        "experience": sections_text["experience"],
        "projects": sections_text["projects"],
        "skills_text": sections_text["skills"],
        "skills": extract_skills(raw_text),
        "awards": sections_text["awards"],
        "github_urls": extract_github_urls(raw_text),
        "chunks": chunks,
    }
