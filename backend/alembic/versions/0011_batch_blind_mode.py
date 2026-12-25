"""Add blind_mode and blind_revealed_at columns to screening_batches.

Revision ID: 0011_batch_blind_mode
Revises: 0010_resume_summary_embedding
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011_batch_blind_mode"
down_revision: str | Sequence[str] | None = "0010_resume_summary_embedding"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "screening_batches",
        sa.Column(
            "blind_mode",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "screening_batches",
        sa.Column(
            "blind_revealed_at",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("screening_batches", "blind_revealed_at")
    op.drop_column("screening_batches", "blind_mode")
