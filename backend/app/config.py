import json
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]
ROOT_ENV_FILE = PROJECT_ROOT / ".env"
BACKEND_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


class Settings(BaseSettings):
    """Application settings loaded from environment variables and `.env`."""

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_ENV_FILE), str(BACKEND_ENV_FILE)),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # App
    app_env: str = "development"
    log_level: str = "INFO"
    json_logs: bool = False
    upload_dir: str = str(PROJECT_ROOT / "data" / "uploads")
    cors_origins: str = "http://localhost:3000"
    max_upload_file_bytes: int = 10 * 1024 * 1024  # 10 MB per file
    max_batch_files: int = 50
    max_pdf_pages: int = 30
    trusted_proxy_cidrs: str = ""

    @property
    def cors_origins_list(self) -> list[str]:
        raw = self.cors_origins.strip()
        if not raw:
            return ["http://localhost:3000"]
        if raw.startswith("["):
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, list):
                    origins = [str(item).strip() for item in parsed if str(item).strip()]
                    return origins or ["http://localhost:3000"]
            except json.JSONDecodeError:
                pass
        origins = [part.strip() for part in raw.split(",") if part.strip()]
        return origins or ["http://localhost:3000"]

    # PostgreSQL 16 (pgvector)
    database_url: str = (
        "postgresql+asyncpg://hirepilot:hirepilot_dev_pass@localhost:5432/hirepilot"
    )
    db_pool_size: int = 10
    db_max_overflow: int = 10
    db_pool_recycle: int = 1800
    db_pool_timeout: int = 30

    # Redis 7
    redis_url: str = "redis://localhost:6379/0"
    redis_stream_key: str = "hirepilot:tasks"
    redis_dlq_key: str = "hirepilot:dlq"
    redis_stream_maxlen: int = 5000
    redis_dlq_maxlen: int = 2000
    redis_consumer_group: str = "workers"
    redis_claim_idle_ms: int = 180000
    worker_concurrency: int = 5
    max_task_retries: int = 3

    # LLM Tiered Router (OpenAI-compatible)
    llm_mock_mode: bool = False
    tier1_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai/"
    tier1_api_key: str = ""
    tier1_model: str = "gemini-3.5-flash-lite"

    tier2_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai/"
    tier2_api_key: str = ""
    tier2_model: str = "gemini-3-flash-preview"

    fallback_base_url: str = "https://api.siliconflow.cn/v1"
    fallback_api_key: str = ""
    fallback_model: str = "Qwen/Qwen2.5-7B-Instruct"

    # Hybrid RAG Embedding & Rerank (1024-dim)
    embedding_base_url: str = "https://api.siliconflow.cn/v1"
    embedding_api_key: str = ""
    embedding_model: str = "BAAI/bge-m3"
    embedding_dim: int = 1024

    rerank_base_url: str = "https://api.siliconflow.cn/v1/rerank"
    rerank_api_key: str = ""
    rerank_model: str = "BAAI/bge-reranker-v2-m3"
    rerank_enabled: bool = True

    # Auth, Multi-Tenant Quotas & Encryption
    auth_secret_key: str = ""
    byok_encryption_key: str = ""
    auth_token_ttl_hours: int = 168
    resource_token_ttl_seconds: int = 600
    guest_max_batches: int = 3
    guest_max_files_per_batch: int = 6
    guest_free_resumes: int = 8
    guest_free_ai_calls: int = 5
    user_max_batches: int = 10
    user_free_max_files_per_batch: int = 10
    user_free_resumes: int = 20
    user_free_ai_calls: int = 15
    byok_max_batches: int = 200
    user_free_max_workspaces: int = 3
    user_byok_max_workspaces: int = 20

    # GitHub MCP Verifier
    github_token: str = ""


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
