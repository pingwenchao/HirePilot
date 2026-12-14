"""Hardening schema changes: per-task cost, ai_original_score, benchmark dedup, and B-tree indexes.

Revision ID: 0002_hardening_and_indexes
Revises: 0001_initial_schema
Create Date: 2026-12-14
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0002_hardening_and_indexes"
down_revision: str | Sequence[str] | None = "0001_initial_schema"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 1. ResumeTask per-task estimated_cost & preserved ai_original_score
    op.execute(
        """
        ALTER TABLE resume_tasks
            ADD COLUMN IF NOT EXISTS estimated_cost NUMERIC(10, 6) NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS ai_original_score NUMERIC(5, 2);
        """
    )
    op.execute(
        """
        UPDATE resume_tasks
        SET ai_original_score = final_score
        WHERE ai_original_score IS NULL AND final_score IS NOT NULL;
        """
    )

    # 2. BenchmarkChunk content_sha256 backfill, duplicate pruning, and unique constraint
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ADD COLUMN IF NOT EXISTS content_sha256 VARCHAR(64);
        """
    )
    op.execute(
        """
        UPDATE benchmark_chunks
        SET content_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex')
        WHERE content_sha256 IS NULL;
        """
    )
    op.execute(
        """
        DELETE FROM benchmark_chunks a
        USING benchmark_chunks b
        WHERE a.ctid < b.ctid
          AND a.role_category = b.role_category
          AND a.section_type = b.section_type
          AND a.content_sha256 = b.content_sha256;
        """
    )
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ALTER COLUMN content_sha256 SET NOT NULL;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE conname = 'uq_benchmark_chunks_dedup'
            ) THEN
                ALTER TABLE benchmark_chunks
                    ADD CONSTRAINT uq_benchmark_chunks_dedup
                    UNIQUE (role_category, section_type, content_sha256);
            END IF;
        END $$;
        """
    )

    # 3. Missing B-tree indexes for filtered RAG & calibration memory queries
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_benchmark_role_category ON benchmark_chunks(role_category);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_memory_role_category ON calibration_memory(role_category);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_memory_resume_task_id ON calibration_memory(resume_task_id);"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_memory_resume_task_id;")
    op.execute("DROP INDEX IF EXISTS idx_memory_role_category;")
    op.execute("DROP INDEX IF EXISTS idx_benchmark_role_category;")

    op.execute(
        """
        ALTER TABLE benchmark_chunks
            DROP CONSTRAINT IF EXISTS uq_benchmark_chunks_dedup;
        """
    )
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            DROP COLUMN IF EXISTS content_sha256;
        """
    )
    op.execute(
        """
        ALTER TABLE resume_tasks
            DROP COLUMN IF EXISTS ai_original_score,
            DROP COLUMN IF EXISTS estimated_cost;
        """
    )
