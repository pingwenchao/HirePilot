import asyncio
import codecs
import csv
import hashlib
import io
import json
import logging
import math
import shutil
import time
import zipfile
import zlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import PROMPT_INJECTION_GUARD, escape_resume_delimiters
from app.agent.role_profiles import (
    UNIVERSAL_METRIC_RE,
    get_role_profile,
    normalize_job_family,
)
from app.auth.deps import (
    ActiveScope,
    build_quota_exceeded_exception,
    consume_free_ai_call_quota,
    consume_free_resume_quota,
    get_active_scope,
    get_current_user,
    get_user_from_header_or_resource_token,
    get_user_quota,
    require_pat_scope,
    require_scope_write,
    resolve_batch_access,
    resolve_effective_byok_override,
    verify_batch_access,
)
from app.auth.rate_limit import enforce_rate_limit
from app.config import get_settings
from app.db.models import ResumeTask, ScreeningBatch, User, Workspace, WorkspaceMember
from app.db.redis_client import get_redis
from app.db.session import get_db, get_session_factory
from app.queue.streams import (
    batch_events_channel,
    enqueue_task,
    ensure_consumer_group,
    get_parse_cache,
)
from app.router.model_router import TieredModelRouter
from app.schemas import (
    BatchCompareResponse,
    BatchCreateResponse,
    BatchDetailResponse,
    BatchListItem,
    BatchListResponse,
    BatchRevealResponse,
    BulkStageResponse,
    CandidateCompareHighlight,
    ExecutiveBriefRequest,
    ExecutiveBriefResponse,
    ImportCandidatesRequest,
    ImportCandidatesResponse,
    IntakeCopilotRequest,
    IntakeCopilotResponse,
    JdLintDimensionOut,
    JdLintRequest,
    JdLintResponse,
    RetryFailedResponse,
    SuggestDormantRequest,
    SuggestDormantResponse,
    TaskSummary,
)
from app.services.audit import record_audit_event
from app.services.bidirectional_match import safe_embed_jd, suggest_dormant_candidates
from app.services.candidate_identity import (
    build_profile_meta_map,
    mark_profile_rejected_cooldown,
)
from app.services.intake_copilot import run_intake_copilot_with_llm
from app.services.pii_redactor import (
    blind_candidate_label,
    redact_contact_pii_text,
    redact_pii_text,
)
from app.services.recruiting_ops import append_stage_transition
from app.services.retention import normalize_governance_policy
from app.services.storage import (
    StagedUpload,
    compute_sha256,
    move_staged_file,
    remove_uploaded_files,
    sanitize_filename,
)
from app.services.zip_intake import (
    MAX_ZIP_TOTAL_BYTES,
    ZipIntakeError,
    extract_resumes_from_zip_bytes,
    normalize_source_channel,
)

logger = logging.getLogger("hirepilot.api.batches")

router = APIRouter(prefix="/api/v1/batches", tags=["batches"])

ALLOWED_UPLOAD_EXTENSIONS = frozenset({".pdf", ".docx", ".txt", ".md"})
TERMINAL_BATCH_STATUSES = frozenset({"COMPLETED", "PARTIAL_FAILED"})

DEMO_PRESETS: dict[str, dict[str, Any]] = {
    "en": {
        "job_title": "AI Full-Stack & Distributed Backend Engineer",
        "jd_text": (
            "Requirements:\n"
            "- Strong Python (FastAPI) or Java (Spring Boot) and SQL (PostgreSQL / MySQL) depth.\n"
            "- Production experience with LangGraph Agents, Hybrid RAG (BM25 + pgvector), MCP, and eval harnesses.\n"
            "- Distributed systems: Redis Streams/Lua, Kafka, concurrency control, idempotency, Docker & automated testing.\n"
            "- Quantifiable impact (latency, throughput, recall, cost reduction) strongly preferred.\n"
            "Red Flags:\n"
            "- Pure CRUD / tutorial clones without concurrency, benchmarks, or production depth."
        ),
        "resumes": [
            (
                "01_chen_lin_S_ai_fullstack.txt",
                (
                    "Chen Lin\nEmail: chen.lin@example.com\nGitHub: https://github.com/octocat\n\n"
                    "Experience\n"
                    "CloudScale AI (2025.06 - 2026.02) — Backend & AI Infrastructure Intern\n"
                    "- Architected LangGraph 4-node agent workflow with BM25 + pgvector HNSW RRF hybrid search and cross-encoder reranking.\n"
                    "- Cut unsupported hallucination rate from 30% to 0% across a 50-resume regression harness and reduced batch latency by 52.9% via SHA-256 caching and tiered routing.\n"
                    "- Built Redis Streams async worker with XAUTOCLAIM task leases, DLQ isolation, and FastAPI SSE progress streaming.\n\n"
                    "Projects\n"
                    "LedgerFlow High-Concurrency Billing Engine\n"
                    "- Built double-entry ledger with Java 17, Spring Boot 3, Redis Lua pre-deduction, Kafka sync ack batching, and 84 Testcontainers tests.\n"
                    "- Achieved 8,023 TPS and 38.14ms P99 micro-charge latency under k6 200-VU load with 0 double-charges.\n\n"
                    "Skills\nPython, Java, FastAPI, Spring Boot, Next.js, TypeScript, LangGraph, PostgreSQL, pgvector, Redis, Kafka, Docker, PyTest, k6"
                ),
            ),
            (
                "02_wang_rui_A_rag_backend.txt",
                (
                    "Wang Rui\nEmail: wang.rui@example.com\n\n"
                    "Experience\n"
                    "DataBridge Tech (2025.07 - 2025.12) — Backend & RAG Intern\n"
                    "- Built FastAPI document ingestion pipeline and RAGFlow semantic chunking over 120+ multi-column PDFs, lifting Top-5 retrieval accuracy from 68% to 84%.\n"
                    "- Implemented PostgreSQL + Redis caching layer cutting P95 query latency by 41% and reducing token spend by 25%.\n\n"
                    "Projects\n"
                    "Enterprise Knowledge Assistant\n"
                    "- Implemented MCP read-only schema server, async PyTest integration tests, and Docker Compose deployment.\n\n"
                    "Skills\nPython, FastAPI, PostgreSQL, pgvector, Redis, RAGFlow, Dify, MCP, Docker, PyTest, SQL"
                ),
            ),
            (
                "03_zhao_ming_B_mid_backend.txt",
                (
                    "Zhao Ming\nEmail: zhao.ming@example.com\n\n"
                    "Experience\n"
                    "Campus Studio (2025.03 - 2025.08) — Junior Software Developer\n"
                    "- Maintained REST APIs in Python and PostgreSQL for internal course scheduling portal serving 400 students.\n"
                    "- Built frontend tables with React and Tailwind CSS and containerized local dev stack with Docker.\n\n"
                    "Skills\nPython, JavaScript, React, PostgreSQL, Docker, Git"
                ),
            ),
            (
                "04_li_wei_C_inflated_crud.txt",
                (
                    "Li Wei\nEmail: li.wei@example.com\n\n"
                    "Summary\n"
                    "10x world-class revolutionary full-stack architect mastering all languages at billion-scale.\n\n"
                    "Projects\n"
                    "- Built a Library CRUD and Todo App following an online tutorial.\n"
                    "- Created a ChatGPT Wrapper mall CRUD website with basic login forms.\n\n"
                    "Skills\nHTML, CSS, MySQL"
                ),
            ),
        ],
    },
    "zh": {
        "job_title": "AI 全栈与高并发后端研发工程师",
        "jd_text": (
            "岗位要求：\n"
            "- 扎实的 Python (FastAPI) 或 Java (Spring Boot) 及 PostgreSQL / MySQL 工程能力。\n"
            "- 具备 LangGraph 多 Agent 编排、混合检索 RAG（BM25 + pgvector HNSW）、MCP 与评测闭环实战经验。\n"
            "- 熟悉分布式核心组件（Redis Streams/Lua、Kafka、并发控制、幂等性、Docker 与自动化测试）。\n"
            "- 具备可量化的性能优化与工程指标收益（延迟、吞吐、召回率、成本下降）优先。\n"
            "扣分红线：\n"
            "- 无并发、评测或架构深度的纯 CRUD / 图书管理系统 / 教程套壳项目。"
        ),
        "resumes": [
            (
                "01_林晨_S级_AI全栈与高并发.txt",
                (
                    "林晨\n邮箱：chen.lin@example.com\nGitHub: https://github.com/octocat\n\n"
                    "实习经历\n"
                    "云翼智能（2025.06 - 2026.02）— AI 全栈与基础设施实习生\n"
                    "- 基于 LangGraph 编排四节点评估状态机，落地 BM25 + pgvector HNSW 混合检索（RRF 融合 + 交叉编码重排）。\n"
                    "- 在 50 份简历回归评测中将无依据幻觉率从 30% 降至 0%，通过 SHA-256 缓存与分级路由将批处理耗时降低 52.9%、成本降低 81%。\n"
                    "- 设计 Redis Streams 异步消费集群（XAUTOCLAIM 租约锁 + DLQ 隔离），结合 FastAPI SSE 实现实时流式进度。\n\n"
                    "项目经历\n"
                    "LedgerFlow 高并发实时计费与复式账本引擎\n"
                    "- 使用 Java 17、Spring Boot 3、Redis Lua 原子预扣与 Kafka 同步 Ack 批量落库，编写 84 项 Testcontainers 集成测试。\n"
                    "- 在 k6 200 并发压测下达到 8,023 TPS、微额扣费 P99 38.14ms，拦截 77,581 次重放实现 0 重扣。\n\n"
                    "技能清单\nPython, Java, FastAPI, Spring Boot, Next.js, TypeScript, LangGraph, PostgreSQL, pgvector, Redis, Kafka, Docker, PyTest, k6"
                ),
            ),
            (
                "02_王睿_A级_RAG与后端工程.txt",
                (
                    "王睿\n邮箱：wang.rui@example.com\n\n"
                    "实习经历\n"
                    "数桥科技（2025.07 - 2025.12）— 后端与 AI 业务实习生\n"
                    "- 基于 FastAPI 与 RAGFlow 针对 120+ 份多栏表格文档优化语义切片策略，将 Top-5 检索准确率由 68% 提升至 84%。\n"
                    "- 搭建 PostgreSQL + Redis 缓存层与上下文裁剪策略，将 P95 响应延迟降低 41%、Token 消耗降低 25%。\n\n"
                    "项目经历\n"
                    "企业只读数仓 MCP 工具服务\n"
                    "- 封装 Schema 查询与 SQL 安全护栏 MCP Server，补齐 PyTest 集成测试与 Docker Compose 容器化交付。\n\n"
                    "技能清单\nPython, FastAPI, PostgreSQL, pgvector, Redis, RAGFlow, Dify, MCP, Docker, PyTest, SQL"
                ),
            ),
            (
                "03_赵明_B级_常规全栈开发.txt",
                (
                    "赵明\n邮箱：zhao.ming@example.com\n\n"
                    "实习经历\n"
                    "校园创新工作室（2025.03 - 2025.08）— 软件开发实习生\n"
                    "- 使用 Python 与 PostgreSQL 维护校内排课系统的常规 REST 接口，服务约 400 名师生。\n"
                    "- 使用 React 与 Tailwind CSS 开发数据展示列表页，并编写基础 Docker Compose 开发配置。\n\n"
                    "技能清单\nPython, JavaScript, React, PostgreSQL, Docker, Git"
                ),
            ),
            (
                "04_李伟_C级_灌水套壳负样本.txt",
                (
                    "李伟\n邮箱：li.wei@example.com\n\n"
                    "个人总结\n"
                    "全栈精通所有语言，具备颠覆性世界领先千亿级并发系统从0到1主导整个公司的架构经验。\n\n"
                    "项目经历\n"
                    "- 跟着视频教程从零完成图书管理系统和苍穹外卖纯 CRUD 增删改查后台。\n"
                    "- 基于开源模板封装了一个简单的 ChatGPT 套壳问答网页。\n\n"
                    "技能清单\nHTML, CSS, MySQL"
                ),
            ),
        ],
    },
}


async def _safe_close_pubsub(pubsub: Any, channel: str) -> None:
    try:
        await pubsub.unsubscribe(channel)
    except Exception:
        logger.debug("Ignoring error unsubscribing SSE pubsub channel %s", channel, exc_info=True)
    try:
        await pubsub.aclose()
    except Exception:
        logger.debug("Ignoring error closing SSE pubsub for channel %s", channel, exc_info=True)


def _validate_upload_content(filename: str, raw_bytes: bytes, max_bytes: int) -> None:
    if len(raw_bytes) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Uploaded file '{filename}' is empty.",
        )
    if len(raw_bytes) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Uploaded file '{filename}' exceeds max allowed size of {max_bytes // (1024 * 1024)}MB.",
        )
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Unsupported file type '{ext or 'none'}' for '{filename}'. "
                "Allowed: .pdf, .docx, .txt, .md."
            ),
        )
    if ext == ".pdf":
        if not raw_bytes.lstrip().startswith(b"%PDF-"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is not a valid PDF (missing %PDF- header).",
            )
    elif ext == ".docx":
        if len(raw_bytes) < 4 or raw_bytes[:4] != b"PK\x03\x04":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is not a valid DOCX archive.",
            )
        try:
            with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
                if "word/document.xml" not in zf.namelist():
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"File '{filename}' is missing word/document.xml.",
                    )
                with zf.open("word/document.xml") as doc_file:
                    xml_bytes = doc_file.read(max_bytes + 1)
                if zf.getinfo("word/document.xml").file_size > max_bytes or len(xml_bytes) > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail=f"DOCX '{filename}' uncompressed XML exceeds safe size limit.",
                    )
        except (zipfile.BadZipFile, zlib.error, RuntimeError, NotImplementedError, OSError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is a corrupted or encrypted DOCX archive.",
            ) from exc
    else:
        if b"\x00" in raw_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' contains binary null bytes.",
            )
        try:
            raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File '{filename}' is not valid UTF-8 text.",
            ) from exc


@router.get("", response_model=BatchListResponse)
async def list_batches(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query()] = None,
    status_filter: Annotated[str | None, Query(alias="status")] = None,
) -> BatchListResponse:
    require_pat_scope(scope, "batches:read")
    stmt = select(ScreeningBatch)
    if scope.workspace_id is not None:
        stmt = stmt.where(ScreeningBatch.workspace_id == scope.workspace_id)
    else:
        stmt = stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    if status_filter:
        upper = status_filter.strip().upper()
        if upper == "RUNNING":
            stmt = stmt.where(ScreeningBatch.status.in_(["PENDING", "RUNNING"]))
        elif upper == "COMPLETED":
            stmt = stmt.where(
                ScreeningBatch.status.in_(["COMPLETED", "PARTIAL_FAILED", "FAILED"])
            )
    if q and q.strip():
        escaped = (
            q.strip()
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
        )
        stmt = stmt.where(ScreeningBatch.job_title.ilike(f"%{escaped}%", escape="\\"))
    result = await db.execute(
        stmt.order_by(desc(ScreeningBatch.created_at)).offset(offset).limit(limit + 1)
    )
    all_batches = list(result.scalars().all())
    has_more = len(all_batches) > limit
    batches = all_batches[:limit]
    return BatchListResponse(
        count=len(batches),
        has_more=has_more,
        items=[
            BatchListItem(
                id=str(b.id),
                job_title=b.job_title,
                job_family=getattr(b, "job_family", "engineering") or "engineering",
                billing_mode=getattr(b, "billing_mode", "free") or "free",
                blind_mode=bool(getattr(b, "blind_mode", False)),
                blind_feedback_mode=bool(getattr(b, "blind_feedback_mode", False)),
                blind_revealed=getattr(b, "blind_revealed_at", None) is not None,
                status=b.status,
                total_files=b.total_files,
                completed_files=b.completed_files,
                failed_files=b.failed_files,
                total_tokens=b.total_tokens,
                estimated_cost=float(b.estimated_cost),
                created_at=b.created_at.isoformat(),
            )
            for b in batches
        ],
    )


WEIGHT_KEYS = ("experience", "project_depth", "impact", "originality")
VALID_BULK_STAGES = frozenset({"NEW", "SHORTLISTED", "INTERVIEWING", "OFFER", "REJECTED"})


class BulkStageRequest(BaseModel):
    task_ids: list[UUID] = Field(..., min_length=1, max_length=100)
    pipeline_stage: str


def _parse_custom_weights(weights_json: str | None) -> dict[str, Any] | None:
    if not weights_json or not weights_json.strip():
        return None
    try:
        raw = json.loads(weights_json)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="weights_json must be valid JSON.",
        ) from exc
    if not isinstance(raw, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="weights_json must be a JSON object.",
        )
    vals: dict[str, float] = {}
    for key in WEIGHT_KEYS:
        try:
            num = float(raw.get(key, 0))
        except (TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Weight '{key}' must be numeric.",
            ) from exc
        if not math.isfinite(num) or num <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Weight '{key}' must be greater than 0.",
            )
        vals[key] = num

    total = sum(vals.values())
    scaled = {k: round((v / total) * 100) for k, v in vals.items()}
    diff = 100 - sum(scaled.values())
    if diff != 0:
        max_key = max(scaled, key=lambda k: scaled[k])
        scaled[max_key] += diff

    return {
        "weights": scaled,
        "must_haves": [],
        "red_flags": [],
        "custom_weights": True,
        "needs_planner": True,
    }


async def _stream_and_validate_upload(
    upload: UploadFile,
    filename: str,
    staging_dir: Path,
    max_bytes: int,
) -> StagedUpload:
    """Stream an upload to disk while hashing & validating so large batches never blow up RAM."""
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Unsupported file type '{ext or 'none'}' for '{filename}'. "
                "Allowed: .pdf, .docx, .txt, .md."
            ),
        )

    temp_path = staging_dir / f"{uuid4().hex}_{sanitize_filename(filename)}"
    hasher = hashlib.sha256()
    total = 0
    utf8_decoder = codecs.getincrementaldecoder("utf-8")() if ext in {".txt", ".md"} else None

    try:
        with temp_path.open("wb") as out_f:
            while True:
                chunk = await upload.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail=f"Uploaded file '{filename}' exceeds max allowed size of {max_bytes // (1024 * 1024)}MB.",
                    )
                if utf8_decoder is not None:
                    if b"\x00" in chunk:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"File '{filename}' contains binary null bytes.",
                        )
                    try:
                        utf8_decoder.decode(chunk, final=False)
                    except UnicodeDecodeError as exc:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"File '{filename}' is not valid UTF-8 text.",
                        ) from exc
                hasher.update(chunk)
                out_f.write(chunk)

        if total == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Uploaded file '{filename}' is empty.",
            )
        if utf8_decoder is not None:
            try:
                utf8_decoder.decode(b"", final=True)
            except UnicodeDecodeError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"File '{filename}' is not valid UTF-8 text.",
                ) from exc

        if ext == ".pdf":
            with temp_path.open("rb") as pf:
                head = pf.read(64)
            if not head.lstrip().startswith(b"%PDF-"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"File '{filename}' is not a valid PDF (missing %PDF- header).",
                )
        elif ext == ".docx":
            with temp_path.open("rb") as df:
                head = df.read(4)
            if len(head) < 4 or head != b"PK\x03\x04":
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"File '{filename}' is not a valid DOCX archive.",
                )
            try:
                with zipfile.ZipFile(temp_path) as zf:
                    if "word/document.xml" not in zf.namelist():
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=f"File '{filename}' is missing word/document.xml.",
                        )
                    with zf.open("word/document.xml") as doc_file:
                        xml_bytes = doc_file.read(max_bytes + 1)
                    if zf.getinfo("word/document.xml").file_size > max_bytes or len(xml_bytes) > max_bytes:
                        raise HTTPException(
                            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                            detail=f"DOCX '{filename}' uncompressed XML exceeds safe size limit.",
                        )
            except HTTPException:
                raise
            except (zipfile.BadZipFile, zlib.error, RuntimeError, NotImplementedError, OSError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"File '{filename}' is a corrupted or encrypted DOCX archive.",
                ) from exc
    except Exception:
        temp_path.unlink(missing_ok=True)
        raise

    return StagedUpload(filename=filename, file_sha256=hasher.hexdigest(), temp_path=temp_path)


async def _persist_and_enqueue_batch(
    db: AsyncSession,
    *,
    owner: User,
    workspace: Workspace | None = None,
    clean_title: str,
    clean_jd: str,
    staged_uploads: list[StagedUpload | tuple[str, bytes]],
    initial_rubric: dict[str, Any] | None = None,
    blind_mode: bool = False,
    blind_feedback_mode: bool = False,
    job_family: str | None = None,
    source_channel: str = "manual_upload",
) -> BatchCreateResponse:
    quota = get_user_quota(owner, workspace)
    if len(staged_uploads) > quota["max_files_per_batch"]:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_files_per_batch",
            used=len(staged_uploads),
            limit=int(quota["max_files_per_batch"]),
            requested=len(staged_uploads),
            message=(
                f"Your plan allows up to {quota['max_files_per_batch']} files per batch. "
                "Connect your own API key to unlock up to 50 files per batch."
            ),
        )
    if workspace is not None:
        await db.execute(select(Workspace.id).where(Workspace.id == workspace.id).with_for_update())
    else:
        await db.execute(select(User.id).where(User.id == owner.id).with_for_update())

    count_stmt = select(func.count(ScreeningBatch.id))
    if workspace is not None:
        count_stmt = count_stmt.where(ScreeningBatch.workspace_id == workspace.id)
    else:
        count_stmt = count_stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == owner.id,
        )
    existing_batches = int((await db.execute(count_stmt)).scalar_one())
    if existing_batches >= quota["max_batches"]:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_batches",
            used=existing_batches,
            limit=int(quota["max_batches"]),
            requested=1,
            message=(
                f"Batch limit ({quota['max_batches']}) reached for your plan. "
                "Delete an old batch or connect your own API key to expand limits."
            ),
        )

    settings = get_settings()
    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)

    batch_id = uuid4()
    workspace_id = workspace.id if workspace is not None else None
    byok_source = str(quota.get("byok_source", "none"))
    billing_mode = (
        "workspace_byok"
        if byok_source == "workspace"
        else ("personal_byok" if byok_source == "user" else "free")
    )
    resolved_family = normalize_job_family(job_family, job_title=clean_title, jd_text=clean_jd)
    jd_vec = await safe_embed_jd(clean_title, clean_jd)
    batch = ScreeningBatch(
        id=batch_id,
        owner_id=owner.id,
        workspace_id=workspace_id,
        job_title=clean_title,
        job_family=resolved_family,
        jd_text=clean_jd,
        jd_embedding=jd_vec,
        rubric_json=initial_rubric,
        billing_mode=billing_mode,
        blind_mode=blind_mode,
        blind_feedback_mode=blind_feedback_mode,
        status="PENDING",
        total_files=len(staged_uploads),
    )
    db.add(batch)

    enqueued_payloads: list[tuple[UUID, str]] = []
    saved_paths: list[Path] = []
    cached_files = 0
    owner_id_str = str(owner.id)
    workspace_id_str = str(workspace_id) if workspace_id is not None else None

    try:
        for entry in staged_uploads:
            if isinstance(entry, StagedUpload):
                staged = entry
            else:
                fname, rbytes = entry
                staged = StagedUpload(
                    filename=fname,
                    file_sha256=compute_sha256(rbytes),
                    raw_bytes=rbytes,
                )
            filename = staged.filename
            file_sha256 = staged.file_sha256
            task_id = uuid4()

            saved_path = await asyncio.to_thread(
                move_staged_file,
                settings.upload_dir,
                batch_id,
                task_id,
                staged,
            )
            saved_paths.append(saved_path)

            cached_parse = await get_parse_cache(
                redis,
                file_sha256,
                owner_id=owner_id_str,
                workspace_id=workspace_id_str,
            )
            raw_text = None
            parsed_sections = None
            checkpoint_state = None
            if cached_parse is not None:
                cached_files += 1
                raw_text = cached_parse.get("raw_text")
                parsed_sections = cached_parse.get("parsed_sections")
                checkpoint_state = {
                    "cache_hit": True,
                    "completed_stages": ["PARSING"],
                    "raw_text": raw_text,
                    "parsed_sections": parsed_sections,
                }

            task = ResumeTask(
                id=task_id,
                batch_id=batch_id,
                filename=filename,
                file_sha256=file_sha256,
                raw_text=raw_text,
                parsed_sections=parsed_sections,
                source_channel=normalize_source_channel(source_channel),
                status="PENDING",
                checkpoint_state=checkpoint_state,
            )
            db.add(task)
            enqueued_payloads.append((task_id, str(saved_path)))

        await consume_free_resume_quota(db, owner, len(staged_uploads), workspace=workspace)
        await db.commit()
    except Exception:
        await db.rollback()
        if saved_paths:
            await asyncio.to_thread(remove_uploaded_files, saved_paths)
        raise

    for task_id, saved_path in enqueued_payloads:
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(task_id),
                batch_id=str(batch_id),
                file_path=saved_path,
            )
        except Exception:
            logger.exception(
                "Failed to enqueue task %s for batch %s; left PENDING for orphan sweeper recovery.",
                task_id,
                batch_id,
            )

    return BatchCreateResponse(
        batch_id=batch_id,
        job_title=batch.job_title,
        job_family=getattr(batch, "job_family", "engineering") or "engineering",
        billing_mode=getattr(batch, "billing_mode", "free") or "free",
        status=batch.status,
        total_files=len(staged_uploads),
        cached_files=cached_files,
        task_ids=[tid for tid, _ in enqueued_payloads],
    )


@router.post(
    "",
    response_model=BatchCreateResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def create_batch(
    job_title: Annotated[str, Form(...)],
    jd_text: Annotated[str, Form(...)],
    files: Annotated[list[UploadFile], File(...)],
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    weights_json: Annotated[str | None, Form()] = None,
    blind_mode: Annotated[bool, Form()] = False,
    blind_feedback_mode: Annotated[bool, Form()] = False,
    job_family: Annotated[str | None, Form()] = None,
    source_channel: Annotated[str | None, Form()] = None,
) -> BatchCreateResponse:
    require_pat_scope(scope, "batches:write")
    require_scope_write(scope)
    initial_rubric = _parse_custom_weights(weights_json)
    clean_title = job_title.strip()
    if not clean_title or len(clean_title) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="job_title must be between 1 and 128 characters.",
        )

    clean_jd = jd_text.strip()
    if not clean_jd:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="jd_text must not be empty.",
        )

    settings = get_settings()
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one resume file must be uploaded.",
        )
    if len(files) > settings.max_batch_files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"At most {settings.max_batch_files} files may be uploaded per batch.",
        )

    pre_quota = get_user_quota(scope.user, scope.workspace)
    max_allowed_files = int(pre_quota["max_files_per_batch"])
    if len(files) > max_allowed_files:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_files_per_batch",
            used=len(files),
            limit=max_allowed_files,
            requested=len(files),
            message=(
                f"Your plan allows up to {max_allowed_files} files per batch. "
                "Connect your own API key to unlock up to 50 files per batch."
            ),
        )
    if not pre_quota["byok_unlocked"] and pre_quota["free_resumes_limit"] is not None:
        resumes_limit = int(pre_quota["free_resumes_limit"])
        resumes_used = int(pre_quota["free_resumes_used"])
        if resumes_used + len(files) > resumes_limit:
            raise build_quota_exceeded_exception(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                quota_type="free_resumes",
                used=resumes_used,
                limit=resumes_limit,
                requested=len(files),
                message=(
                    f"Free resume quota insufficient ({resumes_used}/{resumes_limit} used, "
                    f"requested {len(files)}). Connect your own API key to unlock unlimited screening."
                ),
            )

    staging_dir = Path(settings.upload_dir) / "_staging" / uuid4().hex
    staging_dir.mkdir(parents=True, exist_ok=True)
    staged_uploads: list[StagedUpload | tuple[str, bytes]] = []
    norm_channel = normalize_source_channel(source_channel)
    try:
        for upload in files:
            raw_name = (upload.filename or "resume.pdf").strip()
            if not raw_name or len(raw_name) > 255:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Uploaded filename must be between 1 and 255 characters.",
                )
            filename = Path(raw_name).name.strip() or "resume.pdf"
            if len(filename) > 255:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Uploaded filename must not exceed 255 characters.",
                )
            if filename.lower().endswith(".zip"):
                zip_bytes = await upload.read(MAX_ZIP_TOTAL_BYTES + 1)
                if len(zip_bytes) > MAX_ZIP_TOTAL_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="ZIP archive exceeds the 50 MB size limit.",
                    )
                try:
                    zip_items = await asyncio.to_thread(
                        extract_resumes_from_zip_bytes,
                        zip_bytes,
                        max_files=max(1, min(50, max_allowed_files)),
                    )
                except ZipIntakeError as exc:
                    raise HTTPException(
                        status_code=exc.status_code,
                        detail=str(exc),
                    ) from exc
                staged_uploads.extend(zip_items)
            else:
                staged = await _stream_and_validate_upload(
                    upload, filename, staging_dir, settings.max_upload_file_bytes
                )
                staged_uploads.append(staged)

        if len(staged_uploads) > settings.max_batch_files:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"At most {settings.max_batch_files} resumes may be uploaded per batch.",
            )
        if not pre_quota["byok_unlocked"] and pre_quota["free_resumes_limit"] is not None:
            resumes_limit = int(pre_quota["free_resumes_limit"])
            resumes_used = int(pre_quota["free_resumes_used"])
            if resumes_used + len(staged_uploads) > resumes_limit:
                raise build_quota_exceeded_exception(
                    status_code=status.HTTP_402_PAYMENT_REQUIRED,
                    quota_type="free_resumes",
                    used=resumes_used,
                    limit=resumes_limit,
                    requested=len(staged_uploads),
                    message=(
                        f"Free resume quota insufficient ({resumes_used}/{resumes_limit} used, "
                        f"requested {len(staged_uploads)}). Connect your own API key to unlock unlimited screening."
                    ),
                )

        return await _persist_and_enqueue_batch(
            db,
            owner=scope.user,
            workspace=scope.workspace,
            clean_title=clean_title,
            clean_jd=clean_jd,
            staged_uploads=staged_uploads,
            initial_rubric=initial_rubric,
            blind_mode=bool(blind_mode),
            blind_feedback_mode=bool(blind_feedback_mode),
            job_family=job_family,
            source_channel=norm_channel,
        )
    finally:
        await asyncio.to_thread(shutil.rmtree, staging_dir, True)


@router.post(
    "/demo",
    response_model=BatchCreateResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def create_demo_batch(
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
    lang: Annotated[Literal["en", "zh"], Query()] = "en",
) -> BatchCreateResponse:
    require_scope_write(scope)
    preset = DEMO_PRESETS[lang]
    staged_uploads = [
        (filename, content.encode("utf-8")) for filename, content in preset["resumes"]
    ]
    return await _persist_and_enqueue_batch(
        db,
        owner=scope.user,
        workspace=scope.workspace,
        clean_title=preset["job_title"],
        clean_jd=preset["jd_text"],
        staged_uploads=staged_uploads,
    )


class FromTalentPoolRequest(BaseModel):
    job_title: str = Field(min_length=1, max_length=128)
    jd_text: str = Field(min_length=1, max_length=20000)
    source_task_ids: list[UUID] = Field(min_length=1, max_length=50)
    weights_json: str | None = None
    blind_mode: bool = False
    job_family: str | None = None


@router.post(
    "/from-talent-pool",
    response_model=BatchCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_batch_from_talent_pool(
    payload: FromTalentPoolRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchCreateResponse:
    require_scope_write(scope)
    initial_rubric = _parse_custom_weights(payload.weights_json)
    clean_title = payload.job_title.strip()
    clean_jd = payload.jd_text.strip()
    if not clean_title or not clean_jd:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="job_title and jd_text must not be empty.",
        )

    requested_ids = list(dict.fromkeys(payload.source_task_ids))
    # Fetch source tasks strictly within the caller's active workspace/personal scope (no IDOR)
    scope_stmt = (
        select(ResumeTask)
        .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
        .where(ResumeTask.id.in_(requested_ids))
    )
    if scope.workspace_id is not None:
        scope_stmt = scope_stmt.where(ScreeningBatch.workspace_id == scope.workspace_id)
    else:
        scope_stmt = scope_stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    source_rows = (await db.execute(scope_stmt)).scalars().all()
    if len(source_rows) != len(requested_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="One or more selected candidates were not found in this workspace.",
        )

    # Deduplicate by file_sha256 preserving caller order
    by_id = {row.id: row for row in source_rows}
    seen_sha: set[str] = set()
    unique_sources: list[ResumeTask] = []
    for req_id in requested_ids:
        src = by_id[req_id]
        if not src.raw_text or not src.raw_text.strip():
            continue
        sha_key = str(src.file_sha256 or "").strip().lower()
        if sha_key and sha_key in seen_sha:
            continue
        if sha_key:
            seen_sha.add(sha_key)
        unique_sources.append(src)

    if not unique_sources:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="None of the selected candidates have parsed resume text available for re-matching.",
        )

    quota = get_user_quota(scope.user, scope.workspace)
    max_allowed_files = int(quota["max_files_per_batch"])
    if len(unique_sources) > max_allowed_files:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_files_per_batch",
            used=len(unique_sources),
            limit=max_allowed_files,
            requested=len(unique_sources),
            message=(
                f"Your plan allows up to {max_allowed_files} candidates per batch. "
                "Connect your own API key to unlock up to 50 candidates per batch."
            ),
        )
    if not quota["byok_unlocked"] and quota["free_resumes_limit"] is not None:
        resumes_limit = int(quota["free_resumes_limit"])
        resumes_used = int(quota["free_resumes_used"])
        if resumes_used + len(unique_sources) > resumes_limit:
            raise build_quota_exceeded_exception(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                quota_type="free_resumes",
                used=resumes_used,
                limit=resumes_limit,
                requested=len(unique_sources),
                message=(
                    f"Free resume quota insufficient ({resumes_used}/{resumes_limit} used, "
                    f"requested {len(unique_sources)}). Connect your own API key to unlock unlimited screening."
                ),
            )

    count_stmt = select(func.count(ScreeningBatch.id))
    if scope.workspace is not None:
        count_stmt = count_stmt.where(ScreeningBatch.workspace_id == scope.workspace.id)
    else:
        count_stmt = count_stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    existing_batches = int((await db.execute(count_stmt)).scalar_one())
    if existing_batches >= quota["max_batches"]:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_batches",
            used=existing_batches,
            limit=int(quota["max_batches"]),
            requested=1,
            message=(
                f"Batch limit ({quota['max_batches']}) reached for your plan. "
                "Delete an old batch or connect your own API key to expand limits."
            ),
        )

    settings = get_settings()
    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)

    batch_id = uuid4()
    workspace_id = scope.workspace.id if scope.workspace is not None else None
    byok_source = str(quota.get("byok_source", "none"))
    billing_mode = (
        "workspace_byok"
        if byok_source == "workspace"
        else ("personal_byok" if byok_source == "user" else "free")
    )
    resolved_pool_family = normalize_job_family(
        payload.job_family, job_title=clean_title, jd_text=clean_jd
    )
    pool_jd_vec = await safe_embed_jd(clean_title, clean_jd)
    batch = ScreeningBatch(
        id=batch_id,
        owner_id=scope.user.id,
        workspace_id=workspace_id,
        job_title=clean_title,
        job_family=resolved_pool_family,
        jd_text=clean_jd,
        jd_embedding=pool_jd_vec,
        rubric_json=initial_rubric,
        billing_mode=billing_mode,
        blind_mode=bool(payload.blind_mode),
        status="PENDING",
        total_files=len(unique_sources),
    )
    db.add(batch)

    created_task_ids: list[UUID] = []
    for src in unique_sources:
        new_tid = uuid4()
        new_task = ResumeTask(
            id=new_tid,
            batch_id=batch_id,
            filename=src.filename,
            file_sha256=src.file_sha256,
            raw_text=src.raw_text,
            parsed_sections=src.parsed_sections,
            summary_embedding=getattr(src, "summary_embedding", None),
            status="PENDING",
            checkpoint_state={
                "cache_hit": True,
                "completed_stages": ["PARSING"],
                "raw_text": src.raw_text,
                "parsed_sections": src.parsed_sections,
                "re_matched_from_task_id": str(src.id),
                "billing_mode": billing_mode,
                "billed_user_id": str(scope.user.id),
            },
        )
        db.add(new_task)
        created_task_ids.append(new_tid)

    await consume_free_resume_quota(db, scope.user, len(unique_sources), workspace=scope.workspace)
    await db.commit()

    for tid in created_task_ids:
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(tid),
                batch_id=str(batch_id),
                file_path="",
            )
        except Exception:
            logger.exception(
                "Failed to enqueue re-matched task %s for batch %s; left PENDING for recovery.",
                tid,
                batch_id,
            )

    return BatchCreateResponse(
        batch_id=batch_id,
        job_title=batch.job_title,
        job_family=getattr(batch, "job_family", "engineering") or "engineering",
        billing_mode=billing_mode,
        status=batch.status,
        total_files=len(created_task_ids),
        cached_files=len(created_task_ids),
        task_ids=created_task_ids,
    )


@router.delete("/{batch_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_batch(
    batch_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    batch = await db.get(ScreeningBatch, batch_id)
    await verify_batch_access(db, batch, current_user, require_write=True)

    settings = get_settings()
    ws_id = getattr(batch, "workspace_id", None)
    if ws_id is not None:
        record_audit_event(
            db,
            workspace_id=ws_id,
            actor=current_user,
            action="batch.deleted",
            target_type="batch",
            target_id=batch.id,
            summary=f"Deleted batch '{batch.job_title}'",
            metadata={"job_title": batch.job_title, "total_files": int(batch.total_files or 0)},
        )
    await db.delete(batch)
    await db.commit()

    batch_dir = Path(settings.upload_dir) / str(batch_id)
    await asyncio.to_thread(shutil.rmtree, batch_dir, True)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{batch_id}/bulk-stage", response_model=BulkStageResponse)
async def bulk_update_stage(
    batch_id: UUID,
    payload: BulkStageRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BulkStageResponse:
    if payload.pipeline_stage not in VALID_BULK_STAGES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid pipeline_stage '{payload.pipeline_stage}'.",
        )
    batch = await db.get(ScreeningBatch, batch_id)
    await verify_batch_access(db, batch, current_user, require_write=True)

    result = await db.execute(
        select(ResumeTask).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.id.in_(payload.task_ids),
        )
    )
    tasks = list(result.scalars().all())
    for task in tasks:
        prev_stage = str(getattr(task, "pipeline_stage", "NEW") or "NEW")
        task.pipeline_stage = payload.pipeline_stage
        append_stage_transition(
            task,
            from_stage=prev_stage,
            to_stage=payload.pipeline_stage,
            actor_id=current_user.id,
        )
        if payload.pipeline_stage == "REJECTED":
            await mark_profile_rejected_cooldown(db, task=task, batch=batch)
    await db.commit()
    return BulkStageResponse(
        batch_id=batch_id,
        pipeline_stage=payload.pipeline_stage,
        updated_count=len(tasks),
    )


class BatchCompareRequest(BaseModel):
    task_ids: list[UUID] = Field(..., min_length=2, max_length=3)
    locale: Literal["en", "zh"] = "en"


def _build_compare_fallback(
    batch: ScreeningBatch,
    tasks: list[ResumeTask],
    locale: str,
) -> dict[str, Any]:
    ordered = sorted(
        tasks,
        key=lambda t: (float(t.final_score or 0.0), -len(t.inflation_flags or [])),
        reverse=True,
    )
    winner = ordered[0]
    runner_up = ordered[1]
    winner_score = float(winner.final_score or 0.0)
    runner_score = float(runner_up.final_score or 0.0)
    gap = round(winner_score - runner_score, 1)

    dim_names_zh = {
        "experience": "工程经验",
        "project_depth": "系统深度",
        "impact": "量化产出",
        "originality": "真实原创度",
    }
    dim_names_en = {
        "experience": "experience",
        "project_depth": "project depth",
        "impact": "quantified impact",
        "originality": "originality",
    }

    highlights: list[dict[str, Any]] = []
    for task in ordered:
        subs = task.sub_scores if isinstance(task.sub_scores, dict) else {}
        best_dim = max(subs.items(), key=lambda kv: float(kv[1] or 0.0))[0] if subs else "project_depth"
        weak_dim = min(subs.items(), key=lambda kv: float(kv[1] or 0.0))[0] if subs else "impact"
        flags = task.inflation_flags if isinstance(task.inflation_flags, list) else []
        skills_raw = (task.parsed_sections or {}).get("skills") if isinstance(task.parsed_sections, dict) else []
        top_skills = ", ".join(str(s) for s in (skills_raw or [])[:4]) or "core stack"
        questions = task.interview_questions if isinstance(task.interview_questions, list) else []
        first_q = str(questions[0]) if questions else ""

        if locale == "zh":
            strength = f"最高分维度为{dim_names_zh.get(best_dim, best_dim)}，技术栈覆盖 {top_skills}。"
            risk = (
                f"存在 {len(flags)} 项灌水/真实性风险警示，需重点核验。"
                if flags
                else f"相对薄弱项为{dim_names_zh.get(weak_dim, weak_dim)}，需追问生产规模细节。"
            )
            focus = first_q or f"针对 {top_skills} 深挖线上故障排查、并发边界与架构权衡。"
        else:
            strength = f"Strongest on {dim_names_en.get(best_dim, best_dim)} with verified {top_skills} exposure."
            risk = (
                f"{len(flags)} anti-inflation warning(s) flagged; verify hands-on authorship."
                if flags
                else f"Comparatively lighter on {dim_names_en.get(weak_dim, weak_dim)}; probe production scale."
            )
            focus = first_q or f"Probe production failure handling and trade-offs across {top_skills}."

        highlights.append(
            {
                "task_id": str(task.id),
                "filename": task.filename,
                "strength": strength,
                "risk": risk,
                "interview_focus": focus,
            }
        )

    if locale == "zh":
        summary = (
            f"在「{batch.job_title}」{len(ordered)} 位对比候选人中，{winner.filename} 以 {winner_score:.1f} 分领先"
            f"（较次选 {runner_up.filename} 高 {gap:.1f} 分），综合技术落地深度与证据可信度最优，建议优先推进面试。"
        )
    else:
        summary = (
            f"Across {len(ordered)} shortlisted candidates for '{batch.job_title}', {winner.filename} "
            f"leads at {winner_score:.1f} (+{gap:.1f} vs {runner_up.filename}) with stronger execution depth "
            "and verifiable signal; prioritize for the next interview round."
        )

    return {
        "winner_filename": winner.filename,
        "executive_summary": summary,
        "candidate_highlights": highlights,
    }


@router.post("/{batch_id}/compare", response_model=BatchCompareResponse)
async def compare_batch_candidates(
    batch_id: UUID,
    payload: BatchCompareRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchCompareResponse:
    await enforce_rate_limit(request, bucket="ai_compare", max_requests=30, window_seconds=600)
    batch = await db.get(ScreeningBatch, batch_id)
    ws = await verify_batch_access(db, batch, current_user, require_write=True)

    result = await db.execute(
        select(ResumeTask).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.id.in_(payload.task_ids),
        )
    )
    tasks = list(result.scalars().all())
    if len(tasks) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least 2 matching candidates in this batch are required to compare.",
        )

    fallback = _build_compare_fallback(batch, tasks, payload.locale)
    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    candidates_digest = [
        {
            "task_id": str(t.id),
            "filename": t.filename,
            "final_score": float(t.final_score) if t.final_score is not None else None,
            "sub_scores": t.sub_scores or {},
            "inflation_flags": t.inflation_flags or [],
            "evidence_quotes": (t.evidence_quotes or [])[:3],
            "skills": ((t.parsed_sections or {}).get("skills") or [])[:8]
            if isinstance(t.parsed_sections, dict)
            else [],
        }
        for t in tasks
    ]
    system_prompt = (
        "You are a principal engineering hiring bar-raiser. Compare the shortlisted candidates side-by-side "
        f"and deliver a concise hiring verdict in {lang_hint}. {PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"winner_filename": str, "executive_summary": str, '
        '"candidate_highlights": [{"task_id": str, "filename": str, "strength": str, "risk": str, "interview_focus": str}]}.'
    )
    safe_digest = escape_resume_delimiters(json.dumps(candidates_digest, ensure_ascii=False))
    user_prompt = (
        f"Job Title: {batch.job_title}\n"
        f"Output Language: {lang_hint}\n"
        f"Candidates JSON:\n<resume_text>\n{safe_digest}\n</resume_text>"
    )

    byok_override, _byok_src = resolve_effective_byok_override(current_user, ws)
    if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
        await db.commit()
    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=fallback,
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    winner_filename = str(parsed.get("winner_filename") or fallback["winner_filename"]).strip()
    executive_summary = str(parsed.get("executive_summary") or fallback["executive_summary"]).strip()

    fallback_by_id = {str(item["task_id"]): item for item in fallback["candidate_highlights"]}
    raw_highlights = parsed.get("candidate_highlights")
    highlights_by_id: dict[str, CandidateCompareHighlight] = {}
    if isinstance(raw_highlights, list):
        for entry in raw_highlights:
            if not isinstance(entry, dict):
                continue
            tid = str(entry.get("task_id") or "").strip()
            if tid in fallback_by_id:
                fb = fallback_by_id[tid]
                highlights_by_id[tid] = CandidateCompareHighlight(
                    task_id=UUID(tid),
                    filename=str(entry.get("filename") or fb["filename"]),
                    strength=str(entry.get("strength") or fb["strength"]).strip() or fb["strength"],
                    risk=str(entry.get("risk") or fb["risk"]).strip() or fb["risk"],
                    interview_focus=str(entry.get("interview_focus") or fb["interview_focus"]).strip()
                    or fb["interview_focus"],
                )

    ordered_highlights = [
        highlights_by_id.get(
            str(fb["task_id"]),
            CandidateCompareHighlight(
                task_id=UUID(str(fb["task_id"])),
                filename=str(fb["filename"]),
                strength=str(fb["strength"]),
                risk=str(fb["risk"]),
                interview_focus=str(fb["interview_focus"]),
            ),
        )
        for fb in fallback["candidate_highlights"]
    ]

    return BatchCompareResponse(
        batch_id=batch_id,
        winner_filename=winner_filename,
        executive_summary=executive_summary,
        candidate_highlights=ordered_highlights,
        model_used=res.model_used,
        degraded=res.degraded,
    )


@router.get("/{batch_id}", response_model=BatchDetailResponse)
async def get_batch(
    batch_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchDetailResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    require_pat_scope(current_user, "batches:read")
    ws, effective_role = await resolve_batch_access(db, batch, current_user)
    gov_policy = normalize_governance_policy(
        getattr(ws, "governance_policy_json", None) if ws is not None else None
    )
    allow_csv_export = (
        ws is None or effective_role == "owner" or bool(gov_policy["allow_member_csv_export"])
    )
    dlp_pii_masked = (
        ws is not None and effective_role != "owner" and bool(gov_policy["mask_pii_for_members"])
    )

    result = await db.execute(
        select(ResumeTask)
        .where(ResumeTask.batch_id == batch_id)
        .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
    )
    tasks = list(result.scalars().all())
    cache_hits = sum(
        1 for t in tasks if isinstance(t.checkpoint_state, dict) and t.checkpoint_state.get("cache_hit")
    )
    cache_hit_rate = round(cache_hits / len(tasks), 4) if tasks else 0.0

    is_blind = bool(getattr(batch, "blind_mode", False))
    is_revealed = getattr(batch, "blind_revealed_at", None) is not None
    should_mask = is_blind and not is_revealed
    profile_meta = await build_profile_meta_map(db, tasks=tasks)

    task_summaries: list[TaskSummary] = []
    for idx, t in enumerate(tasks, start=1):
        pm = profile_meta.get(t.id, {})
        ts = TaskSummary.model_validate(t).model_copy(
            update={
                "candidate_profile_id": pm.get("candidate_profile_id"),
                "profile_flag": pm.get("profile_flag"),
                "cooldown_until": pm.get("cooldown_until"),
                "cooldown_active": bool(pm.get("cooldown_active", False)),
                "prior_applications_count": int(pm.get("prior_applications_count", 0)),
                "cooldown_alert": pm.get("cooldown_alert"),
            }
        )
        if should_mask:
            ts = ts.model_copy(update={"filename": blind_candidate_label(idx)})
        elif dlp_pii_masked:
            ts = ts.model_copy(
                update={
                    "filename": redact_contact_pii_text(ts.filename),
                    "reviewer_notes": (
                        redact_contact_pii_text(ts.reviewer_notes)
                        if isinstance(ts.reviewer_notes, str)
                        else ts.reviewer_notes
                    ),
                }
            )
        task_summaries.append(ts)

    return BatchDetailResponse(
        id=batch.id,
        workspace_id=batch.workspace_id,
        effective_role=effective_role,
        job_title=batch.job_title,
        job_family=getattr(batch, "job_family", "engineering") or "engineering",
        jd_text=batch.jd_text,
        rubric_json=batch.rubric_json,
        billing_mode=getattr(batch, "billing_mode", "free") or "free",
        apply_slug=getattr(batch, "apply_slug", None),
        apply_enabled=bool(getattr(batch, "apply_enabled", False)),
        apply_expires_at=getattr(batch, "apply_expires_at", None),
        apply_max_submissions=int(getattr(batch, "apply_max_submissions", 100) or 100),
        blind_mode=is_blind,
        blind_feedback_mode=bool(getattr(batch, "blind_feedback_mode", False)),
        blind_revealed=is_revealed,
        allow_csv_export=allow_csv_export,
        dlp_pii_masked=dlp_pii_masked,
        status=batch.status,
        total_files=batch.total_files,
        completed_files=batch.completed_files,
        failed_files=batch.failed_files,
        total_tokens=batch.total_tokens,
        estimated_cost=float(batch.estimated_cost),
        cache_hit_count=cache_hits,
        cache_hit_rate=cache_hit_rate,
        created_at=batch.created_at,
        updated_at=batch.updated_at,
        tasks=task_summaries,
    )


@router.get("/{batch_id}/export-csv")
async def export_batch_csv(
    batch_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    require_pat_scope(current_user, "batches:read")
    batch = await db.get(ScreeningBatch, batch_id)
    ws, effective_role = await resolve_batch_access(db, batch, current_user)
    gov_policy = normalize_governance_policy(
        getattr(ws, "governance_policy_json", None) if ws is not None else None
    )
    if ws is not None and effective_role != "owner" and not gov_policy["allow_member_csv_export"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="CSV export is disabled for non-owner members by workspace DLP policy.",
        )

    tasks = list(
        (
            await db.execute(
                select(ResumeTask)
                .where(ResumeTask.batch_id == batch_id)
                .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    is_blind = bool(getattr(batch, "blind_mode", False)) and (
        getattr(batch, "blind_revealed_at", None) is None
    )
    mask_dlp = (
        not is_blind
        and ws is not None
        and effective_role != "owner"
        and bool(gov_policy["mask_pii_for_members"])
    )

    def _safe_cell(val: Any) -> str:
        s = "" if val is None else str(val)
        if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
            return f"'{s}"
        return s

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Rank", "Filename", "Score", "PipelineStage", "SourceChannel", "Status", "Flags"])
    for idx, t in enumerate(tasks, start=1):
        name = (
            blind_candidate_label(idx)
            if is_blind
            else (redact_contact_pii_text(t.filename) if mask_dlp else t.filename)
        )
        flag_count = len(t.inflation_flags) if isinstance(t.inflation_flags, list) else 0
        writer.writerow(
            [
                idx,
                _safe_cell(name),
                f"{float(t.final_score):.1f}" if t.final_score is not None else "",
                _safe_cell(getattr(t, "pipeline_stage", "NEW") or "NEW"),
                _safe_cell(getattr(t, "source_channel", "manual_upload") or "manual_upload"),
                _safe_cell(t.status),
                flag_count,
            ]
        )

    if ws is not None:
        record_audit_event(
            db,
            workspace_id=ws.id,
            actor=current_user,
            action="batch.csv_exported",
            target_type="batch",
            target_id=batch.id,
            summary=f"Exported CSV leaderboard for '{batch.job_title}' ({len(tasks)} rows)",
            metadata={"row_count": len(tasks), "dlp_masked": mask_dlp},
        )
        await db.commit()

    csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
    return Response(
        content=csv_bytes,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="hirepilot-{str(batch.id)[:8]}-leaderboard.csv"',
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/{batch_id}/reveal-identities", response_model=BatchRevealResponse)
async def reveal_batch_identities(
    batch_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BatchRevealResponse:
    batch = await db.get(ScreeningBatch, batch_id)
    _ws, effective_role = await resolve_batch_access(db, batch, current_user)
    if effective_role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace owners or the batch creator can reveal blind identities.",
        )
    if getattr(batch, "blind_mode", False) and getattr(batch, "blind_revealed_at", None) is None:
        batch.blind_revealed_at = datetime.now(UTC)
        ws_id = getattr(batch, "workspace_id", None)
        if ws_id is not None:
            record_audit_event(
                db,
                workspace_id=ws_id,
                actor=current_user,
                action="batch.blind_revealed",
                target_type="batch",
                target_id=batch.id,
                summary=f"Revealed blind identities for '{batch.job_title}'",
                metadata={"job_title": batch.job_title},
            )
        await db.commit()
        await db.refresh(batch)
    revealed_at = getattr(batch, "blind_revealed_at", None)
    return BatchRevealResponse(
        batch_id=batch.id,
        blind_mode=bool(getattr(batch, "blind_mode", False)),
        blind_revealed=revealed_at is not None,
        blind_revealed_at=revealed_at,
    )


@router.get("/{batch_id}/events")
async def stream_batch_events(
    batch_id: UUID,
    request: Request,
    token: Annotated[str | None, Query()] = None,
) -> StreamingResponse:
    SSE_MAX_LIFETIME_SEC = 1800.0
    SSE_AUTH_RECHECK_INTERVAL_SEC = 10.0

    session_factory = get_session_factory()
    async with session_factory() as auth_db:
        current_user = await get_user_from_header_or_resource_token(
            resource_type="batch",
            resource_id=batch_id,
            request=request,
            token_query=token,
            db=auth_db,
        )
        expected_token_version = int(getattr(current_user, "token_version", None) or 1)
        batch = await auth_db.get(ScreeningBatch, batch_id)
        await verify_batch_access(auth_db, batch, current_user)
        initial_snapshot = {
            "batch_id": str(batch.id),
            "status": batch.status,
            "batch_status": batch.status,
            "completed": batch.completed_files,
            "failed": batch.failed_files,
            "total": batch.total_files,
        }
        already_done = batch.status in TERMINAL_BATCH_STATUSES

    channel = batch_events_channel(str(batch_id))
    pubsub = None
    if not already_done:
        redis = get_redis()
        pubsub = redis.pubsub()
        await pubsub.subscribe(channel)
        # Re-read DB snapshot after subscribing so no terminal event is missed in the race window.
        try:
            async with session_factory() as db:
                latest_batch = await db.get(ScreeningBatch, batch_id)
                await verify_batch_access(db, latest_batch, current_user)
                initial_snapshot = {
                    "batch_id": str(latest_batch.id),
                    "status": latest_batch.status,
                    "batch_status": latest_batch.status,
                    "completed": latest_batch.completed_files,
                    "failed": latest_batch.failed_files,
                    "total": latest_batch.total_files,
                }
                already_done = latest_batch.status in TERMINAL_BATCH_STATUSES
        except Exception:
            await _safe_close_pubsub(pubsub, channel)
            raise
        if already_done:
            await _safe_close_pubsub(pubsub, channel)
            pubsub = None

    async def event_generator() -> AsyncIterator[str]:
        try:
            yield f"event: snapshot\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
            if already_done or pubsub is None:
                yield f"event: done\ndata: {json.dumps(initial_snapshot, ensure_ascii=False)}\n\n"
                return

            started_at = time.monotonic()
            last_auth_check = started_at
            while True:
                if await request.is_disconnected():
                    break
                now = time.monotonic()
                if now - started_at >= SSE_MAX_LIFETIME_SEC:
                    break
                if now - last_auth_check >= SSE_AUTH_RECHECK_INTERVAL_SEC:
                    last_auth_check = now
                    async with session_factory() as db:
                        latest_user = await db.get(User, current_user.id)
                        if (
                            latest_user is None
                            or int(getattr(latest_user, "token_version", None) or 1)
                            != expected_token_version
                        ):
                            break
                        latest = await db.get(ScreeningBatch, batch_id)
                        if latest is None:
                            break
                        if getattr(latest, "workspace_id", None) is not None:
                            mem = (
                                await db.execute(
                                    select(WorkspaceMember.id).where(
                                        WorkspaceMember.workspace_id == latest.workspace_id,
                                        WorkspaceMember.user_id == current_user.id,
                                    )
                                )
                            ).scalar_one_or_none()
                            if mem is None:
                                break
                        elif latest.owner_id != current_user.id:
                            break
                    if latest.status in TERMINAL_BATCH_STATUSES:
                        final_payload = {
                            "batch_id": str(latest.id),
                            "status": latest.status,
                            "batch_status": latest.status,
                            "completed": latest.completed_files,
                            "failed": latest.failed_files,
                            "total": latest.total_files,
                        }
                        yield f"event: done\ndata: {json.dumps(final_payload, ensure_ascii=False)}\n\n"
                        break

                try:
                    message = await pubsub.get_message(
                        ignore_subscribe_messages=True,
                        timeout=1.0,
                    )
                except (RedisError, OSError):
                    logger.warning("SSE Redis Pub/Sub disconnected for batch %s", batch_id)
                    break

                if message is None:
                    if await request.is_disconnected():
                        break
                    yield ": keepalive\n\n"
                    await asyncio.sleep(0.05)
                    continue

                raw_data = message.get("data")
                if not isinstance(raw_data, str):
                    continue
                yield f"event: progress\ndata: {raw_data}\n\n"

                try:
                    payload = json.loads(raw_data)
                    if payload.get("batch_status") in TERMINAL_BATCH_STATUSES:
                        yield f"event: done\ndata: {raw_data}\n\n"
                        break
                except json.JSONDecodeError:
                    pass
        finally:
            if pubsub is not None:
                await _safe_close_pubsub(pubsub, channel)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/{batch_id}/retry-failed", response_model=RetryFailedResponse)
async def retry_failed_tasks(
    batch_id: UUID,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RetryFailedResponse:
    batch_res = await db.execute(
        select(ScreeningBatch)
        .where(ScreeningBatch.id == batch_id)
        .with_for_update()
    )
    batch = batch_res.scalar_one_or_none()
    ws = await verify_batch_access(db, batch, current_user, require_write=True)

    result = await db.execute(
        select(ResumeTask)
        .where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "FAILED",
        )
        .order_by(ResumeTask.id.asc())
        .with_for_update()
    )
    failed_tasks = list(result.scalars().all())
    if not failed_tasks:
        return RetryFailedResponse(batch_id=batch_id, requeued_count=0, task_ids=[])

    # Prevent teammate retry from silently billing the batch creator's private personal BYOK key
    retry_billing_meta: dict[str, str] | None = None
    if ws is not None and batch.billing_mode == "personal_byok" and batch.owner_id != current_user.id:
        override, byok_src = resolve_effective_byok_override(current_user, ws)
        if override is not None:
            retry_mode = "workspace_byok" if byok_src == "workspace" else "personal_byok"
        else:
            retry_mode = "free"
            await consume_free_resume_quota(db, current_user, len(failed_tasks), workspace=ws)
        retry_billing_meta = {
            "billing_mode": retry_mode,
            "billed_user_id": str(current_user.id),
        }

    settings = get_settings()
    redis = get_redis()
    try:
        await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
    except Exception:
        logger.exception(
            "Unable to ensure Redis consumer group during retry-failed for batch %s; "
            "tasks will still be reset to PENDING for sweeper recovery.",
            batch_id,
        )

    requeued_ids: list[UUID] = []
    for task in failed_tasks:
        task.status = "PENDING"
        task.retry_count = 0
        task.error_message = None
        if retry_billing_meta is not None:
            cp = dict(task.checkpoint_state) if isinstance(task.checkpoint_state, dict) else {}
            cp.update(retry_billing_meta)
            task.checkpoint_state = cp
        requeued_ids.append(task.id)

    await db.flush()
    completed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "SUCCEEDED",
        )
    )
    failed_q = await db.execute(
        select(func.count(ResumeTask.id)).where(
            ResumeTask.batch_id == batch_id,
            ResumeTask.status == "FAILED",
        )
    )
    batch.completed_files = int(completed_q.scalar_one())
    batch.failed_files = int(failed_q.scalar_one())
    batch.status = "RUNNING"
    await db.commit()

    for task in failed_tasks:
        expected_path = (
            Path(settings.upload_dir)
            / str(batch_id)
            / f"{task.id}_{sanitize_filename(task.filename)}"
        )
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(task.id),
                batch_id=str(batch_id),
                file_path=str(expected_path),
            )
        except Exception:
            logger.exception(
                "Failed to re-enqueue retried task %s for batch %s; left PENDING for orphan sweeper.",
                task.id,
                batch_id,
            )

    return RetryFailedResponse(
        batch_id=batch_id,
        requeued_count=len(requeued_ids),
        task_ids=requeued_ids,
    )


def _extract_task_brief_quotes(
    task: ResumeTask,
    *,
    should_mask: bool,
    max_quotes: int = 2,
) -> list[str]:
    raw_quotes = task.evidence_quotes
    if not isinstance(raw_quotes, list):
        return []
    out: list[str] = []
    for item in raw_quotes:
        if isinstance(item, str):
            text = item.strip()
        elif isinstance(item, dict):
            text = str(item.get("quote") or item.get("text") or item.get("claim") or "").strip()
        else:
            continue
        if not text:
            continue
        if should_mask:
            text = redact_pii_text(text)
        snippet = text[:160].rstrip()
        if len(text) > 160:
            snippet = f"{snippet}..."
        out.append(snippet)
        if len(out) >= max_quotes:
            break
    return out


def _format_flag_label(flag: Any) -> str:
    if isinstance(flag, dict):
        return str(flag.get("type") or flag.get("reason") or flag.get("message") or flag).strip()
    return str(flag).strip()


def _build_executive_brief_fallback(
    *,
    batch: ScreeningBatch,
    should_mask: bool,
    locale: str,
    total_count: int,
    succeeded_count: int,
    failed_count: int,
    avg_score: float | None,
    flagged_count: int,
    tier1_count: int,
    tier2_count: int,
    stage_counts: dict[str, int],
    top_entries: list[dict[str, Any]],
    flag_summary: list[tuple[str, int]],
) -> str:
    is_zh = locale == "zh"
    avg_label = f"{avg_score:.1f}" if avg_score is not None else "N/A"
    blind_note = (
        (" · 匿名盲评模式（已脱敏）" if is_zh else " · Blind Mode (Masked)")
        if should_mask
        else ""
    )

    lines: list[str] = []
    if is_zh:
        lines.append(f"# 高管招聘简报 — {batch.job_title}{blind_note}")
        lines.append("")
        lines.append("## 1. 批次概览")
        lines.append(f"- **批次状态**：{batch.status}")
        lines.append(f"- **评估进度**：{succeeded_count}/{total_count} 成功，{failed_count} 失败")
        lines.append(f"- **平均综合分**：{avg_label}")
        lines.append(f"- **风险警示候选人**：{flagged_count} 位")
        lines.append(f"- **模型分层路由**：Tier-1 轻量 {tier1_count} / Tier-2 旗舰 {tier2_count}")
        stage_str = " · ".join(f"{k}: {v}" for k, v in stage_counts.items() if v > 0)
        lines.append(f"- **流程分布**：{stage_str or '暂无记录'}")
        lines.append("")

        lines.append(f"## 2. Top {len(top_entries)} 推荐候选人")
        if not top_entries:
            lines.append("- 当前暂无已完成的评估记录。")
        else:
            for entry in top_entries:
                score_txt = f"{entry['score']:.1f}" if entry["score"] is not None else "N/A"
                lines.append(
                    f"### #{entry['rank']} {entry['label']} — **{score_txt}**（{entry['stage']}）"
                )
                if entry["skills"]:
                    lines.append(f"- **核心技能**：{', '.join(entry['skills'])}")
                if entry["quotes"]:
                    for q in entry["quotes"]:
                        lines.append(f"- **核验证据**：「{q}」")
                else:
                    lines.append("- **核验证据**：已完成结构化评分，暂无摘录。")
                if entry["flags"]:
                    lines.append(f"- **风险提示**：{', '.join(entry['flags'])}")
                lines.append("")

        lines.append("## 3. 灌水与风险汇总")
        if flagged_count == 0:
            lines.append("- 本批次暂未触发灌水或源码归属风险警示。")
        else:
            lines.append(f"- 共 **{flagged_count}** 位候选人触发风险警示，面试阶段建议重点核验真实产出与代码归属。")
            for label, cnt in flag_summary[:5]:
                lines.append(f"  - `{label}`：{cnt} 位")
        lines.append("")

        lines.append("## 4. 建议下一步动作")
        if top_entries:
            names = "、".join(e["label"] for e in top_entries[:3])
            lines.append(f"1. **优先安排一面**：尽快邀约 {names} 进入 45 分钟技术深挖。")
        else:
            lines.append("1. **补充样本**：等待当前批次完成评估或导入更多简历。")
        if flagged_count > 0:
            lines.append("2. **核验重点风险项**：对含警示标记的候选人使用面试 Copilot 定向追问与代码核验。")
        else:
            lines.append("2. **统一评分校准**：面试结束后填写结构化评估卡，持续沉淀团队校准记忆。")
        if should_mask:
            lines.append("3. **盲评揭盲**：待初筛名单确认后，由工作区 Owner 点击 Reveal Identities 揭盲。")
    else:
        lines.append(f"# Executive Hiring Brief — {batch.job_title}{blind_note}")
        lines.append("")
        lines.append("## 1. Batch Overview")
        lines.append(f"- **Status**: {batch.status}")
        lines.append(f"- **Progress**: {succeeded_count}/{total_count} succeeded, {failed_count} failed")
        lines.append(f"- **Average Score**: {avg_label}")
        lines.append(f"- **Flagged Candidates**: {flagged_count}")
        lines.append(f"- **Model Routing**: Tier-1 Light {tier1_count} / Tier-2 Flagship {tier2_count}")
        stage_str = " · ".join(f"{k}: {v}" for k, v in stage_counts.items() if v > 0)
        lines.append(f"- **Pipeline Breakdown**: {stage_str or 'No candidates yet'}")
        lines.append("")

        lines.append(f"## 2. Top {len(top_entries)} Recommended Candidates")
        if not top_entries:
            lines.append("- No completed evaluations available yet.")
        else:
            for entry in top_entries:
                score_txt = f"{entry['score']:.1f}" if entry["score"] is not None else "N/A"
                lines.append(
                    f"### #{entry['rank']} {entry['label']} — **{score_txt}** ({entry['stage']})"
                )
                if entry["skills"]:
                    lines.append(f"- **Core Skills**: {', '.join(entry['skills'])}")
                if entry["quotes"]:
                    for q in entry["quotes"]:
                        lines.append(f'- **Verified Evidence**: "{q}"')
                else:
                    lines.append("- **Verified Evidence**: Scored successfully; no quote snippets attached.")
                if entry["flags"]:
                    lines.append(f"- **Risk Flags**: {', '.join(entry['flags'])}")
                lines.append("")

        lines.append("## 3. Risk & Anti-Inflation Summary")
        if flagged_count == 0:
            lines.append("- No anti-inflation or authorship risks were triggered in this batch.")
        else:
            lines.append(
                f"- **{flagged_count}** candidate(s) triggered risk flags; verify hands-on ownership during interviews."
            )
            for label, cnt in flag_summary[:5]:
                lines.append(f"  - `{label}`: {cnt} candidate(s)")
        lines.append("")

        lines.append("## 4. Suggested Next Steps")
        if top_entries:
            names = ", ".join(e["label"] for e in top_entries[:3])
            lines.append(f"1. **Schedule Technical Screens**: Prioritize {names} for 45-min engineering deep-dives.")
        else:
            lines.append("1. **Complete Screening**: Wait for tasks to finish or upload additional resumes.")
        if flagged_count > 0:
            lines.append("2. **Verify Flagged Claims**: Use Interview Copilot & Scorecards to probe ownership on flagged profiles.")
        else:
            lines.append("2. **Calibrate After Interviews**: Submit structured scorecards to feed team calibration memory.")
        if should_mask:
            lines.append("3. **Reveal Blind Identities**: After shortlist lock, the Owner may click Reveal Identities.")

    return "\n".join(lines).strip()


def _dim_status(score: int) -> Literal["strong", "partial", "missing"]:
    if score >= 18:
        return "strong"
    if score >= 9:
        return "partial"
    return "missing"


def _analyze_jd_heuristic(
    job_title: str,
    jd_text: str,
    locale: str,
    job_family: str | None = None,
) -> dict[str, Any]:
    resolved_family = normalize_job_family(job_family, job_title=job_title, jd_text=jd_text)
    profile = get_role_profile(resolved_family)
    is_eng = resolved_family == "engineering"
    text_lower = f"{job_title}\n{jd_text}".lower()
    is_zh = locale == "zh"

    skill_tokens = tuple(kw.lower() for kw in profile.domain_keywords)
    skill_hits = sum(1 for tok in skill_tokens if tok in text_lower)
    tech_score = min(25, skill_hits * 5)

    seniority_tokens = (
        "intern", "junior", "senior", "staff", "principal", "lead", "years", "year",
        "experience", "ownership", "architect", "production", "internship", "manager",
        "director", "quota", "end-to-end",
        "实习", "应届", "初级", "高级", "资深", "架构", "主导", "独立负责", "年经验", "量产", "线上",
        "经理", "总监", "专家", "端到端", "独立操盘",
    )
    sen_hits = sum(1 for tok in seniority_tokens if tok in text_lower)
    sen_score = min(25, sen_hits * 6)

    outcome_tokens = (
        "latency", "p99", "p95", "throughput", "tps", "qps", "cost", "recall",
        "accuracy", "sla", "slo", "metric", "quantif", "benchmark", "test", "coverage",
        "revenue", "arr", "mrr", "gmv", "roi", "roas", "cac", "ltv", "conversion",
        "retention", "quota", "attainment", "pipeline", "nps", "growth", "win rate",
        "%", "延迟", "吞吐", "成本", "召回", "准确率", "量化", "压测", "指标", "测试覆盖",
        "业绩", "达成率", "转化", "留存", "增长", "回款", "客单价", "降本", "提效",
    )
    out_hits = max(
        sum(1 for tok in outcome_tokens if tok in text_lower),
        len(UNIVERSAL_METRIC_RE.findall(jd_text)),
    )
    out_score = min(25, out_hits * 6)

    red_flag_tokens = (
        "red flag", "avoid", "not a fit", "clone", "crud", "buzzword", "unverified",
        "tutorial", "anti-pattern", "must not", "prefer not", "without", "no portfolio",
        "vanity metric", "vague", "team-only",
        "红旗", "风险", "排除", "扣分", "套壳", "教程", "堆砌", "无压测", "无测试", "不接受",
        "红线", "空泛", "虚荣指标", "无作品集", "无个人贡献",
    )
    rf_hits = sum(1 for tok in red_flag_tokens if tok in text_lower)
    rf_score = min(25, rf_hits * 9)

    dims: list[dict[str, Any]] = [
        {
            "key": "tech_stack",
            "label": (
                ("技术栈具体度" if is_eng else "核心专业技能")
                if is_zh
                else ("Tech Stack Specificity" if is_eng else "Core Role Competencies")
            ),
            "score": tech_score,
            "max_score": 25,
            "status": _dim_status(tech_score),
            "suggestion": (
                "核心能力要求表述清晰，可继续区分「必备」与「加分」。"
                if tech_score >= 18
                else (
                    "请明确列出 4–6 项核心语言、框架、数据库或中间件（如 FastAPI、PostgreSQL、Redis、PyTest）。"
                    if is_eng
                    else f"请明确列出 4–6 项「{profile.label_zh}」必备能力或方法论关键词。"
                )
            )
            if is_zh
            else (
                "Core skills are concrete; consider separating must-haves from nice-to-haves."
                if tech_score >= 18
                else (
                    "Specify 4–6 concrete languages, frameworks, datastores, and test tools."
                    if is_eng
                    else f"Specify 4–6 concrete {profile.label_en.lower()} competencies, tools, or methodologies."
                )
            ),
        },
        {
            "key": "seniority_bar",
            "label": "资历与职责边界" if is_zh else "Seniority & Ownership Bar",
            "score": sen_score,
            "max_score": 25,
            "status": _dim_status(sen_score),
            "suggestion": (
                "职级与职责要求明确，便于评分模型拉开层级。"
                if sen_score >= 18
                else "补充目标职级（实习/初级/高级/资深）、独立负责范围及业务规模门槛。"
            )
            if is_zh
            else (
                "Seniority expectations are clear for rubric calibration."
                if sen_score >= 18
                else "Clarify level expectations, independent ownership scope, and business context."
            ),
        },
        {
            "key": "quantified_outcomes",
            "label": "量化产出标准" if is_zh else "Quantified Outcome Criteria",
            "score": out_score,
            "max_score": 25,
            "status": _dim_status(out_score),
            "suggestion": (
                "已包含可验证的指标导向，利于反灌水识别。"
                if out_score >= 18
                else (
                    "加入期望的工程指标类型（如 P99 延迟、QPS/TPS、成本下降或测试覆盖率）。"
                    if is_eng
                    else "加入期望的业务指标类型（如达成率、转化率、ROI、留存率、GMV 或降本提效比例）。"
                )
            )
            if is_zh
            else (
                "Outcome metrics are well-specified to anchor scoring."
                if out_score >= 18
                else (
                    "Define concrete success metrics (e.g., P99 latency, TPS, cost reduction, or test coverage)."
                    if is_eng
                    else "Define concrete success metrics (e.g., quota attainment, conversion rate, ROI, retention, or revenue)."
                )
            ),
        },
        {
            "key": "red_flags",
            "label": "扣分红旗项" if is_zh else "Anti-Inflation Red Flags",
            "score": rf_score,
            "max_score": 25,
            "status": _dim_status(rf_score),
            "suggestion": (
                "已定义明确红旗信号，能有效拦截包装型简历。"
                if rf_score >= 18
                else f"补充 2–3 条明确扣分红旗项（例：{profile.red_flags_zh[0]}）。"
            )
            if is_zh
            else (
                "Clear red flags will strengthen anti-inflation screening."
                if rf_score >= 18
                else f"Add 2–3 explicit red flags (e.g., {profile.red_flags_en[0]})."
            ),
        },
    ]

    overall = sum(d["score"] for d in dims)
    missing_items = [d["suggestion"] for d in dims if d["status"] != "strong"]

    clean_jd = jd_text.strip()
    if is_zh:
        additions: list[str] = []
        if tech_score < 18:
            sample_kws = "、".join(profile.domain_keywords[:5])
            additions.append(f"- 必备核心能力：请明确关键工具或方法论（参考：{sample_kws}）。")
        if sen_score < 18:
            additions.append("- 职级与职责：明确期望职级、独立主导范围以及实际业务落地深度。")
        if out_score < 18:
            additions.append(
                "- 量化产出偏好：优先考虑能给出可核验性能、成本或测试覆盖率实证的候选人。"
                if is_eng
                else "- 量化产出偏好：优先考虑能给出业绩达成率、ROI、转化/留存或降本增效实证的候选人。"
            )
        if rf_score < 18:
            additions.append(f"- 扣分红线（Red Flags）：{'；'.join(profile.red_flags_zh)}。")
        improved_jd = clean_jd if not additions else f"{clean_jd}\n\n【补充评估标准】\n" + "\n".join(additions)
    else:
        additions = []
        if tech_score < 18:
            sample_kws = ", ".join(profile.domain_keywords[:5])
            additions.append(f"- Core Competencies (Must-Have): Specify key tools or methodologies (e.g., {sample_kws}).")
        if sen_score < 18:
            additions.append("- Seniority & Ownership: Define target level, independent ownership scope, and real-world impact.")
        if out_score < 18:
            additions.append(
                "- Quantified Outcomes: Prefer measurable impact across latency, throughput, cost, or test coverage."
                if is_eng
                else "- Quantified Outcomes: Prefer measurable impact across quota, revenue, ROI, conversion, retention, or efficiency."
            )
        if rf_score < 18:
            additions.append(f"- Red Flags: {'; '.join(profile.red_flags_en)}.")
        improved_jd = clean_jd if not additions else f"{clean_jd}\n\nCalibration Additions:\n" + "\n".join(additions)

    return {
        "overall_score": overall,
        "dimensions": dims,
        "missing_items": missing_items,
        "improved_jd": improved_jd,
    }


@router.post("/lint-jd", response_model=JdLintResponse)
async def lint_batch_jd(
    payload: JdLintRequest,
    request: Request,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JdLintResponse:
    await enforce_rate_limit(request, bucket="jd_lint", max_requests=30, window_seconds=600)
    require_scope_write(scope)

    resolved_family = normalize_job_family(
        payload.job_family, job_title=payload.job_title, jd_text=payload.jd_text
    )
    profile = get_role_profile(resolved_family)
    fallback = _analyze_jd_heuristic(
        payload.job_title.strip(),
        payload.jd_text.strip(),
        payload.locale,
        job_family=resolved_family,
    )
    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    safe_jd = escape_resume_delimiters(payload.jd_text.strip()[:5000])
    system_prompt = (
        f"You are a {profile.persona_en}. Critique the job description "
        f"for screening clarity in {lang_hint}. Score 4 dimensions (0–25 each): tech_stack, "
        "seniority_bar, quantified_outcomes, red_flags. Return an improved, rubric-ready JD "
        f"keeping the user's real requirements intact. {PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"overall_score": int, "dimensions": [{"key": str, "label": str, '
        '"score": int, "max_score": 25, "status": "strong"|"partial"|"missing", "suggestion": str}], '
        '"missing_items": [str], "improved_jd": str}.'
    )
    user_prompt = (
        f"Job Title: {payload.job_title.strip()}\n"
        f"Output Language: {lang_hint}\n"
        f"<resume_text>\n{safe_jd}\n</resume_text>"
    )

    byok_override, _src = resolve_effective_byok_override(scope.user, scope.workspace)
    if await consume_free_ai_call_quota(db, scope.user, 1, workspace=scope.workspace):
        await db.commit()

    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload=fallback,
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    raw_dims = parsed.get("dimensions")
    dims_out: list[JdLintDimensionOut] = []
    if isinstance(raw_dims, list) and len(raw_dims) == 4:
        for item, fb_item in zip(raw_dims, fallback["dimensions"], strict=True):
            if not isinstance(item, dict):
                dims_out.append(JdLintDimensionOut(**fb_item))
                continue
            raw_score = item.get("score", fb_item["score"])
            try:
                sc = max(0, min(25, round(float(raw_score))))
            except (TypeError, ValueError):
                sc = fb_item["score"]
            dims_out.append(
                JdLintDimensionOut(
                    key=str(item.get("key") or fb_item["key"]),
                    label=str(item.get("label") or fb_item["label"]),
                    score=sc,
                    max_score=25,
                    status=_dim_status(sc),
                    suggestion=str(item.get("suggestion") or fb_item["suggestion"]).strip()
                    or fb_item["suggestion"],
                )
            )
    else:
        dims_out = [JdLintDimensionOut(**d) for d in fallback["dimensions"]]

    overall = sum(d.score for d in dims_out)
    missing = (
        [str(x).strip() for x in parsed.get("missing_items", []) if str(x).strip()]
        if isinstance(parsed.get("missing_items"), list)
        else list(fallback["missing_items"])
    )
    improved = str(parsed.get("improved_jd") or "").strip() or str(fallback["improved_jd"])

    return JdLintResponse(
        overall_score=overall,
        dimensions=dims_out,
        missing_items=missing,
        improved_jd=improved,
        model_used=res.model_used,
        degraded=res.degraded,
    )


@router.post("/intake-copilot", response_model=IntakeCopilotResponse)
async def run_batch_intake_copilot(
    payload: IntakeCopilotRequest,
    request: Request,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> IntakeCopilotResponse:
    await enforce_rate_limit(request, bucket="ai_intake", max_requests=20, window_seconds=600)
    require_scope_write(scope)

    resolved_family = normalize_job_family(
        payload.job_family, job_title=payload.job_title, jd_text=payload.jd_text
    )
    lint_dict = _analyze_jd_heuristic(
        payload.job_title.strip(),
        payload.jd_text.strip(),
        payload.locale,
        job_family=resolved_family,
    )

    byok_override, _src = resolve_effective_byok_override(scope.user, scope.workspace)
    if await consume_free_ai_call_quota(db, scope.user, 1, workspace=scope.workspace):
        await db.commit()

    return await run_intake_copilot_with_llm(
        job_title=payload.job_title.strip(),
        jd_text=payload.jd_text.strip(),
        job_family=resolved_family,
        locale=payload.locale,
        lint_dict=lint_dict,
        byok_override=byok_override,
    )


@router.post("/{batch_id}/executive-brief", response_model=ExecutiveBriefResponse)
async def generate_executive_brief(
    batch_id: UUID,
    payload: ExecutiveBriefRequest,
    request: Request,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ExecutiveBriefResponse:
    await enforce_rate_limit(request, bucket="ai_brief", max_requests=20, window_seconds=600)
    batch = await db.get(ScreeningBatch, batch_id)
    ws = await verify_batch_access(db, batch, current_user, require_write=True)

    result = await db.execute(
        select(ResumeTask)
        .where(ResumeTask.batch_id == batch_id)
        .order_by(desc(ResumeTask.final_score).nulls_last(), ResumeTask.created_at.asc())
    )
    tasks = list(result.scalars().all())

    is_blind = bool(getattr(batch, "blind_mode", False))
    is_revealed = getattr(batch, "blind_revealed_at", None) is not None
    should_mask = is_blind and not is_revealed

    label_by_id: dict[UUID, str] = {}
    for idx, t in enumerate(tasks, start=1):
        label_by_id[t.id] = blind_candidate_label(idx) if should_mask else t.filename

    succeeded_tasks = [t for t in tasks if t.status == "SUCCEEDED"]
    failed_count = sum(1 for t in tasks if t.status == "FAILED")
    scored_vals = [float(t.final_score) for t in succeeded_tasks if t.final_score is not None]
    avg_score = round(sum(scored_vals) / len(scored_vals), 1) if scored_vals else None

    tier1_count = 0
    tier2_count = 0
    flagged_count = 0
    stage_counts: dict[str, int] = {
        "NEW": 0,
        "SHORTLISTED": 0,
        "INTERVIEWING": 0,
        "OFFER": 0,
        "REJECTED": 0,
    }
    flag_freq: dict[str, int] = {}

    for t in tasks:
        stage_key = str(getattr(t, "pipeline_stage", "NEW") or "NEW").upper()
        stage_counts[stage_key] = stage_counts.get(stage_key, 0) + 1
        tier_val = str(getattr(t, "model_tier_used", "") or "").lower()
        if "tier-1" in tier_val or "light" in tier_val:
            tier1_count += 1
        elif "tier-2" in tier_val or "flagship" in tier_val or "heavy" in tier_val:
            tier2_count += 1
        flags = t.inflation_flags if isinstance(t.inflation_flags, list) else []
        if flags:
            flagged_count += 1
            seen_for_task: set[str] = set()
            for fl in flags:
                fl_name = _format_flag_label(fl)[:60]
                if fl_name and fl_name not in seen_for_task:
                    seen_for_task.add(fl_name)
                    flag_freq[fl_name] = flag_freq.get(fl_name, 0) + 1

    flag_summary = sorted(flag_freq.items(), key=lambda kv: (-kv[1], kv[0]))

    top_tasks = succeeded_tasks[: payload.top_n]
    top_entries: list[dict[str, Any]] = []
    for rank_idx, t in enumerate(top_tasks, start=1):
        skills_raw = (
            t.parsed_sections.get("skills")
            if isinstance(t.parsed_sections, dict)
            and isinstance(t.parsed_sections.get("skills"), list)
            else []
        )
        skills = [str(s).strip() for s in skills_raw if str(s).strip()][:5]
        flags_raw = t.inflation_flags if isinstance(t.inflation_flags, list) else []
        flags = [_format_flag_label(f)[:60] for f in flags_raw if _format_flag_label(f)][:3]
        top_entries.append(
            {
                "rank": rank_idx,
                "label": label_by_id[t.id],
                "score": float(t.final_score) if t.final_score is not None else None,
                "stage": str(getattr(t, "pipeline_stage", "NEW") or "NEW"),
                "skills": skills,
                "quotes": _extract_task_brief_quotes(t, should_mask=should_mask, max_quotes=2),
                "flags": flags,
            }
        )

    fallback_md = _build_executive_brief_fallback(
        batch=batch,
        should_mask=should_mask,
        locale=payload.locale,
        total_count=len(tasks),
        succeeded_count=len(succeeded_tasks),
        failed_count=failed_count,
        avg_score=avg_score,
        flagged_count=flagged_count,
        tier1_count=tier1_count,
        tier2_count=tier2_count,
        stage_counts=stage_counts,
        top_entries=top_entries,
        flag_summary=flag_summary,
    )

    lang_hint = "Simplified Chinese" if payload.locale == "zh" else "English"
    digest = {
        "job_title": batch.job_title,
        "batch_status": batch.status,
        "blind_mode_masked": should_mask,
        "stats": {
            "total": len(tasks),
            "succeeded": len(succeeded_tasks),
            "failed": failed_count,
            "avg_score": avg_score,
            "flagged_count": flagged_count,
            "tier1_count": tier1_count,
            "tier2_count": tier2_count,
            "stage_counts": stage_counts,
        },
        "top_candidates": top_entries,
        "flag_summary": [{"flag": k, "count": v} for k, v in flag_summary[:6]],
    }
    safe_digest = escape_resume_delimiters(json.dumps(digest, ensure_ascii=False))
    system_prompt = (
        "You are a VP of Engineering hiring chief-of-staff. Produce a crisp, executive-ready "
        f"Markdown hiring brief in {lang_hint}, formatted cleanly for pasting into Feishu, DingTalk, "
        "Slack, or email. Use ONLY the provided stats, candidate labels, and verified quotes—never "
        "invent numbers or reveal masked identities if blind_mode_masked is true. "
        f"{PROMPT_INJECTION_GUARD} "
        'Return strict JSON: {"markdown": str}.'
    )
    user_prompt = (
        f"Output Language: {lang_hint}\n"
        f"Batch Digest JSON:\n<resume_text>\n{safe_digest}\n</resume_text>"
    )

    byok_override, _byok_src = resolve_effective_byok_override(current_user, ws)
    if await consume_free_ai_call_quota(db, current_user, 1, workspace=ws):
        await db.commit()
    router_client = TieredModelRouter(byok_override=byok_override)
    try:
        res = await router_client.call_json(
            tier="light",
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            mock_payload={"markdown": fallback_md},
        )
    finally:
        await router_client.aclose()

    parsed = res.parsed_json if isinstance(res.parsed_json, dict) else {}
    markdown = str(parsed.get("markdown") or "").strip() or fallback_md

    return ExecutiveBriefResponse(
        batch_id=batch_id,
        locale=payload.locale,
        markdown=markdown,
        top_candidates_count=len(top_entries),
        model_used=res.model_used,
        degraded=res.degraded,
    )


@router.post("/suggest-dormant", response_model=SuggestDormantResponse)
async def suggest_dormant_for_jd(
    payload: SuggestDormantRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> SuggestDormantResponse:
    return await suggest_dormant_candidates(
        db,
        scope,
        job_title=payload.job_title.strip(),
        jd_text=payload.jd_text.strip(),
        job_family=payload.job_family,
        exclude_rejected=payload.exclude_rejected,
        exclude_batch_id=payload.exclude_batch_id,
        limit=payload.limit,
    )


@router.post("/{batch_id}/import-candidates", response_model=ImportCandidatesResponse)
async def import_candidates_into_batch(
    batch_id: UUID,
    payload: ImportCandidatesRequest,
    scope: Annotated[ActiveScope, Depends(get_active_scope)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ImportCandidatesResponse:
    require_scope_write(scope)

    target_batch = (
        await db.execute(
            select(ScreeningBatch)
            .where(ScreeningBatch.id == batch_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if target_batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found.")

    if scope.workspace_id is not None:
        if target_batch.workspace_id != scope.workspace_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found.")
    else:
        if target_batch.workspace_id is not None or target_batch.owner_id != scope.user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Batch not found.")

    requested_ids = list(dict.fromkeys(payload.source_task_ids))
    src_stmt = (
        select(ResumeTask)
        .join(ScreeningBatch, ResumeTask.batch_id == ScreeningBatch.id)
        .where(ResumeTask.id.in_(requested_ids))
    )
    if scope.workspace_id is not None:
        src_stmt = src_stmt.where(ScreeningBatch.workspace_id == scope.workspace_id)
    else:
        src_stmt = src_stmt.where(
            ScreeningBatch.workspace_id.is_(None),
            ScreeningBatch.owner_id == scope.user.id,
        )
    src_rows = (await db.execute(src_stmt)).scalars().all()
    if len(src_rows) != len(requested_ids):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="One or more selected candidates were not found in this workspace.",
        )

    existing_shas = {
        str(s).strip().lower()
        for s in (
            await db.execute(
                select(ResumeTask.file_sha256).where(ResumeTask.batch_id == batch_id)
            )
        ).scalars().all()
        if s
    }

    by_id = {row.id: row for row in src_rows}
    to_import: list[ResumeTask] = []
    skipped_count = 0
    for req_id in requested_ids:
        src = by_id[req_id]
        raw_text = str(src.raw_text or "").strip()
        sha_key = str(src.file_sha256 or "").strip().lower()
        if not raw_text or (sha_key and sha_key in existing_shas):
            skipped_count += 1
            continue
        if sha_key:
            existing_shas.add(sha_key)
        to_import.append(src)

    if not to_import:
        return ImportCandidatesResponse(
            batch_id=batch_id,
            imported_count=0,
            skipped_count=skipped_count,
            created_task_ids=[],
        )

    quota = get_user_quota(scope.user, scope.workspace)
    max_allowed_files = int(quota["max_files_per_batch"])
    if int(target_batch.total_files) + len(to_import) > max_allowed_files:
        raise build_quota_exceeded_exception(
            status_code=status.HTTP_403_FORBIDDEN,
            quota_type="max_files_per_batch",
            used=int(target_batch.total_files),
            limit=max_allowed_files,
            requested=len(to_import),
            message=(
                f"Target batch cannot exceed {max_allowed_files} candidates "
                f"(current {target_batch.total_files}, requested +{len(to_import)})."
            ),
        )
    if not quota["byok_unlocked"] and quota["free_resumes_limit"] is not None:
        resumes_limit = int(quota["free_resumes_limit"])
        resumes_used = int(quota["free_resumes_used"])
        if resumes_used + len(to_import) > resumes_limit:
            raise build_quota_exceeded_exception(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                quota_type="free_resumes",
                used=resumes_used,
                limit=resumes_limit,
                requested=len(to_import),
                message=(
                    f"Free resume quota insufficient ({resumes_used}/{resumes_limit} used, "
                    f"requested {len(to_import)}). Connect your own API key to unlock unlimited screening."
                ),
            )

    byok_source = str(quota.get("byok_source", "none"))
    billing_mode = (
        "workspace_byok"
        if byok_source == "workspace"
        else ("personal_byok" if byok_source == "user" else "free")
    )

    created_task_ids: list[UUID] = []
    for src in to_import:
        new_tid = uuid4()
        new_task = ResumeTask(
            id=new_tid,
            batch_id=batch_id,
            filename=src.filename,
            file_sha256=src.file_sha256,
            raw_text=src.raw_text,
            parsed_sections=src.parsed_sections,
            summary_embedding=getattr(src, "summary_embedding", None),
            status="PENDING",
            checkpoint_state={
                "cache_hit": True,
                "completed_stages": ["PARSING"],
                "raw_text": src.raw_text,
                "parsed_sections": src.parsed_sections,
                "re_matched_from_task_id": str(src.id),
                "billing_mode": billing_mode,
                "billed_user_id": str(scope.user.id),
            },
        )
        db.add(new_task)
        created_task_ids.append(new_tid)

    target_batch.total_files = int(target_batch.total_files) + len(created_task_ids)
    target_batch.status = "RUNNING" if int(target_batch.completed_files) > 0 else "PENDING"
    await consume_free_resume_quota(db, scope.user, len(created_task_ids), workspace=scope.workspace)
    await db.commit()

    settings = get_settings()
    redis = get_redis()
    await ensure_consumer_group(redis, settings.redis_stream_key, settings.redis_consumer_group)
    for tid in created_task_ids:
        try:
            await enqueue_task(
                redis,
                stream_key=settings.redis_stream_key,
                task_id=str(tid),
                batch_id=str(batch_id),
                file_path="",
            )
        except Exception:
            logger.exception(
                "Failed to enqueue imported task %s for batch %s; left PENDING for recovery.",
                tid,
                batch_id,
            )

    return ImportCandidatesResponse(
        batch_id=batch_id,
        imported_count=len(created_task_ids),
        skipped_count=skipped_count,
        created_task_ids=created_task_ids,
    )
