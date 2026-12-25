"""Add interview_scorecards table for structured interviews and calibration loops.

Revision ID: 0009_interview_scorecards
Revises: 0008_preserve_workspace_assets
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009_interview_scorecards"
down_revision: str | Sequence[str] | None = "0008_preserve_workspace_assets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "interview_scorecards",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "task_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("resume_tasks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "owner_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "workspace_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("token", sa.String(length=64), nullable=False, unique=True),
        sa.Column(
            "round_name",
            sa.String(length=80),
            nullable=False,
            server_default=sa.text("'Technical Round 1'"),
        ),
        sa.Column("interviewer_name", sa.String(length=100), nullable=True),
        sa.Column(
            "questions_json",
            postgresql.JSONB(none_as_null=True),
            nullable=False,
        ),
        sa.Column(
            "responses_json",
            postgresql.JSONB(none_as_null=True),
            nullable=True,
        ),
        sa.Column("overall_verdict", sa.String(length=24), nullable=True),
        sa.Column("overall_score", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("summary_notes", sa.Text(), nullable=True),
        sa.Column(
            "status",
            sa.String(length=24),
            nullable=False,
            server_default=sa.text("'OPEN'"),
        ),
        sa.Column(
            "calibration_applied",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column(
            "calibration_memory_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("calibration_memory.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index("idx_interview_scorecards_task", "interview_scorecards", ["task_id"])
    op.create_index("idx_interview_scorecards_workspace", "interview_scorecards", ["workspace_id"])
    op.create_index("idx_interview_scorecards_owner", "interview_scorecards", ["owner_id"])
    op.create_index("idx_interview_scorecards_status", "interview_scorecards", ["status"])

    # Extend personal asset cleanup trigger to include personal interview scorecards
    op.execute(
        """
        CREATE OR REPLACE FUNCTION cleanup_personal_user_assets()
        RETURNS TRIGGER AS $$
        BEGIN
            DELETE FROM interview_scorecards WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM share_links WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM screening_batches WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM job_templates WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM benchmark_chunks WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM calibration_memory WHERE owner_id = OLD.id AND workspace_id IS NULL;
            RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        CREATE OR REPLACE FUNCTION cleanup_personal_user_assets()
        RETURNS TRIGGER AS $$
        BEGIN
            DELETE FROM share_links WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM screening_batches WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM job_templates WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM benchmark_chunks WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM calibration_memory WHERE owner_id = OLD.id AND workspace_id IS NULL;
            RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.drop_index("idx_interview_scorecards_status", table_name="interview_scorecards")
    op.drop_index("idx_interview_scorecards_owner", table_name="interview_scorecards")
    op.drop_index("idx_interview_scorecards_workspace", table_name="interview_scorecards")
    op.drop_index("idx_interview_scorecards_task", table_name="interview_scorecards")
    op.drop_table("interview_scorecards")
