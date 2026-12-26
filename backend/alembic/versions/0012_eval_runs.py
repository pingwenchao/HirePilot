"""Create eval_runs table for Online Eval Harness & Model/Rubric A/B Arena.

Revision ID: 0012_eval_runs
Revises: 0011_batch_blind_mode
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0012_eval_runs"
down_revision: str | Sequence[str] | None = "0011_batch_blind_mode"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "eval_runs",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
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
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("dataset_id", sa.String(length=64), nullable=False),
        sa.Column(
            "preset",
            sa.String(length=48),
            nullable=False,
            server_default=sa.text("'tiered_vs_frontier'"),
        ),
        sa.Column(
            "execution_mode",
            sa.String(length=16),
            nullable=False,
            server_default=sa.text("'mock'"),
        ),
        sa.Column("config_json", postgresql.JSONB(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=24),
            nullable=False,
            server_default=sa.text("'PENDING'"),
        ),
        sa.Column("metrics_json", postgresql.JSONB(), nullable=True),
        sa.Column("per_resume_json", postgresql.JSONB(), nullable=True),
        sa.Column(
            "total_tokens",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "estimated_cost",
            sa.Numeric(precision=10, scale=6),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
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
    op.create_index("idx_eval_runs_workspace", "eval_runs", ["workspace_id"])
    op.create_index("idx_eval_runs_owner", "eval_runs", ["owner_id"])
    op.create_index("idx_eval_runs_status_created", "eval_runs", ["status", "created_at"])


def downgrade() -> None:
    op.drop_index("idx_eval_runs_status_created", table_name="eval_runs")
    op.drop_index("idx_eval_runs_owner", table_name="eval_runs")
    op.drop_index("idx_eval_runs_workspace", table_name="eval_runs")
    op.drop_table("eval_runs")
