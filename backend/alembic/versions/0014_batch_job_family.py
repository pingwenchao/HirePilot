"""Add job_family column to screening_batches for universal multi-role screening.

Revision ID: 0014_batch_job_family
Revises: 0013_enterprise_webhooks_audit
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014_batch_job_family"
down_revision: str | Sequence[str] | None = "0013_enterprise_webhooks_audit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "screening_batches",
        sa.Column(
            "job_family",
            sa.String(length=32),
            nullable=False,
            server_default=sa.text("'engineering'"),
        ),
    )
    op.create_index("idx_screening_batches_job_family", "screening_batches", ["job_family"])


def downgrade() -> None:
    op.drop_index("idx_screening_batches_job_family", table_name="screening_batches")
    op.drop_column("screening_batches", "job_family")
