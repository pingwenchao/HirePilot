from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.batches import router as batches_router
from app.api.benchmarks import router as benchmarks_router
from app.api.tasks import router as tasks_router
from app.db.redis_client import check_redis_health, close_redis
from app.db.session import check_postgres_health, close_engine


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    await close_redis()
    await close_engine()


def create_app() -> FastAPI:
    app = FastAPI(
        title="HirePilot API",
        description=(
            "Full-stack multi-agent technical resume screening, Hybrid RAG benchmark matching, "
            "and anti-inflation verification platform."
        ),
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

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
