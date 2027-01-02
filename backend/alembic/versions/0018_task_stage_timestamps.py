"""Add stage transition timestamp and history JSONB columns to resume_tasks.

Revision ID: 0018_task_stage_history
Revises: 0017_apply_portal_channel
Create Date: 2027-01-02
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0018_task_stage_history"
down_revision: str | Sequence[str] | None = "0017_apply_portal_channel"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "resume_tasks",
        sa.Column("stage_changed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "resume_tasks",
        sa.Column("stage_history_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("resume_tasks", "stage_history_json")
    op.drop_column("resume_tasks", "stage_changed_at")
