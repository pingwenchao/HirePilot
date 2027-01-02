"""Add batch apply portal fields and resume_tasks.source_channel.

Revision ID: 0017_apply_portal_channel
Revises: 0016_candidate_profiles
Create Date: 2027-01-02
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017_apply_portal_channel"
down_revision: str | Sequence[str] | None = "0016_candidate_profiles"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "screening_batches",
        sa.Column("apply_slug", sa.String(length=48), nullable=True),
    )
    op.create_index(
        "uq_screening_batches_apply_slug",
        "screening_batches",
        ["apply_slug"],
        unique=True,
    )
    op.add_column(
        "screening_batches",
        sa.Column(
            "apply_enabled",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "screening_batches",
        sa.Column("apply_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "screening_batches",
        sa.Column(
            "apply_max_submissions",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("100"),
        ),
    )

    op.add_column(
        "resume_tasks",
        sa.Column(
            "source_channel",
            sa.String(length=32),
            nullable=False,
            server_default=sa.text("'manual_upload'"),
        ),
    )
    op.create_index(
        "idx_resume_tasks_source_channel",
        "resume_tasks",
        ["source_channel"],
    )


def downgrade() -> None:
    op.drop_index("idx_resume_tasks_source_channel", table_name="resume_tasks")
    op.drop_column("resume_tasks", "source_channel")
    op.drop_column("screening_batches", "apply_max_submissions")
    op.drop_column("screening_batches", "apply_expires_at")
    op.drop_column("screening_batches", "apply_enabled")
    op.drop_index("uq_screening_batches_apply_slug", table_name="screening_batches")
    op.drop_column("screening_batches", "apply_slug")
