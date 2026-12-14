"""Add ATS pipeline_stage and reviewer_notes columns on resume_tasks.

Revision ID: 0003_ats_pipeline_and_notes
Revises: 0002_hardening_and_indexes
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0003_ats_pipeline_and_notes"
down_revision: str | Sequence[str] | None = "0002_hardening_and_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE resume_tasks
            ADD COLUMN IF NOT EXISTS pipeline_stage VARCHAR(24) NOT NULL DEFAULT 'NEW',
            ADD COLUMN IF NOT EXISTS reviewer_notes TEXT;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_resume_tasks_pipeline_stage ON resume_tasks(pipeline_stage);"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_resume_tasks_pipeline_stage;")
    op.execute(
        """
        ALTER TABLE resume_tasks
            DROP COLUMN IF EXISTS reviewer_notes,
            DROP COLUMN IF EXISTS pipeline_stage;
        """
    )
