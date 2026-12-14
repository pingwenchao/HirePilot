import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.batches import router as batches_router
from app.api.benchmarks import router as benchmarks_router
from app.api.tasks import router as tasks_router
from app.config import get_settings
from app.db.redis_client import check_redis_health, close_redis
from app.db.session import check_postgres_health, close_engine

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")


class RequestIDMiddleware:
    """Pure ASGI middleware that attaches X-Request-ID without buffering SSE streams."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming_id = ""
        for header_name, header_val in scope.get("headers", []):
            if header_name.lower() == b"x-request-id":
                candidate = header_val.decode("latin-1").strip()
                if REQUEST_ID_RE.fullmatch(candidate):
                    incoming_id = candidate
                break

        request_id = incoming_id or uuid4().hex
        scope.setdefault("state", {})["request_id"] = request_id
        encoded_id = request_id.encode("latin-1")

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                headers.append((b"x-request-id", encoded_id))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_request_id)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    await close_redis()
    await close_engine()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="HirePilot API",
        description=(
            "Full-stack multi-agent technical resume screening, Hybrid RAG benchmark matching, "
            "and anti-inflation verification platform."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    cors_origins = settings.cors_origins_list
    allow_wildcard = "*" in cors_origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=not allow_wildcard,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(RequestIDMiddleware)

    app.include_router(batches_router)
    app.include_router(benchmarks_router)
    app.include_router(tasks_router)

    @app.get("/health", tags=["system"])
    async def health_check() -> JSONResponse:
        pg_status = await check_postgres_health()
        redis_status = await check_redis_health()
        overall_ok = pg_status.get("status") == "ok" and redis_status.get("status") == "ok"
        payload: dict[str, Any] = {
            "status": "ok" if overall_ok else "degraded",
            "services": {
                "postgres": pg_status,
                "redis": redis_status,
            },
        }
        return JSONResponse(
            content=payload,
            status_code=status.HTTP_200_OK if overall_ok else status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    return app


app = create_app()
