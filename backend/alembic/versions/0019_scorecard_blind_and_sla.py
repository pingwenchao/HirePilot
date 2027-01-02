"""Add blind_feedback_mode to screening_batches and SLA tracking to interview_scorecards."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0019_scorecard_blind_sla"
down_revision: str | None = "0018_task_stage_history"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "screening_batches",
        sa.Column(
            "blind_feedback_mode",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "interview_scorecards",
        sa.Column("sla_due_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "interview_scorecards",
        sa.Column("reminder_sent_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "idx_interview_scorecards_sla_pending",
        "interview_scorecards",
        ["sla_due_at"],
        postgresql_where=sa.text(
            "status = 'OPEN' AND reminder_sent_at IS NULL AND sla_due_at IS NOT NULL"
        ),
    )


def downgrade() -> None:
    op.drop_index("idx_interview_scorecards_sla_pending", table_name="interview_scorecards")
    op.drop_column("interview_scorecards", "reminder_sent_at")
    op.drop_column("interview_scorecards", "sla_due_at")
    op.drop_column("screening_batches", "blind_feedback_mode")
