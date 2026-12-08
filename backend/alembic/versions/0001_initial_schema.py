"""Initial HirePilot schema: 4 core tables with pgvector HNSW and tsvector GIN.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-12-02
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0001_initial_schema"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector;")
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

    op.execute(
        """
        CREATE TABLE screening_batches (
            id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            job_title       VARCHAR(128) NOT NULL,
            jd_text         TEXT NOT NULL,
            rubric_json     JSONB,
            status          VARCHAR(24) NOT NULL DEFAULT 'PENDING',
            total_files     INT NOT NULL DEFAULT 0,
            completed_files INT NOT NULL DEFAULT 0,
            failed_files    INT NOT NULL DEFAULT 0,
            total_tokens    INT NOT NULL DEFAULT 0,
            estimated_cost  NUMERIC(10, 6) NOT NULL DEFAULT 0,
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )

    op.execute(
        """
        CREATE TABLE resume_tasks (
            id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            batch_id            UUID NOT NULL REFERENCES screening_batches(id) ON DELETE CASCADE,
            filename            VARCHAR(255) NOT NULL,
            file_sha256         CHAR(64) NOT NULL,
            raw_text            TEXT,
            parsed_sections     JSONB,
            status              VARCHAR(24) NOT NULL DEFAULT 'PENDING',
            retry_count         INT NOT NULL DEFAULT 0,
            checkpoint_state    JSONB,
            github_verification JSONB,
            final_score         NUMERIC(5, 2),
            sub_scores          JSONB,
            evidence_quotes     JSONB,
            inflation_flags     JSONB,
            interview_questions JSONB,
            model_tier_used     VARCHAR(32),
            token_usage         INT NOT NULL DEFAULT 0,
            latency_ms          INT NOT NULL DEFAULT 0,
            error_message       TEXT,
            created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )
    op.execute("CREATE INDEX idx_resume_tasks_batch ON resume_tasks(batch_id);")
    op.execute("CREATE INDEX idx_resume_tasks_sha256 ON resume_tasks(file_sha256);")

    op.execute(
        """
        CREATE TABLE benchmark_chunks (
            id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            role_category   VARCHAR(64) NOT NULL,
            section_type    VARCHAR(32) NOT NULL,
            tier_label      VARCHAR(16) NOT NULL,
            content         TEXT NOT NULL,
            metadata        JSONB,
            tsv             TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
            embedding       VECTOR(1024),
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )
    op.execute("CREATE INDEX idx_benchmark_tsv ON benchmark_chunks USING GIN(tsv);")
    op.execute(
        """
        CREATE INDEX idx_benchmark_vec
        ON benchmark_chunks
        USING HNSW(embedding vector_cosine_ops)
        WITH (m = 16, ef_construction = 64);
        """
    )

    op.execute(
        """
        CREATE TABLE calibration_memory (
            id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            role_category   VARCHAR(64) NOT NULL,
            resume_task_id  UUID REFERENCES resume_tasks(id) ON DELETE SET NULL,
            original_score  NUMERIC(5, 2) NOT NULL,
            adjusted_score  NUMERIC(5, 2) NOT NULL,
            reason          TEXT NOT NULL,
            embedding       VECTOR(1024),
            created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        """
    )
    op.execute(
        """
        CREATE INDEX idx_memory_vec
        ON calibration_memory
        USING HNSW(embedding vector_cosine_ops);
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS calibration_memory CASCADE;")
    op.execute("DROP TABLE IF EXISTS benchmark_chunks CASCADE;")
    op.execute("DROP TABLE IF EXISTS resume_tasks CASCADE;")
    op.execute("DROP TABLE IF EXISTS screening_batches CASCADE;")
