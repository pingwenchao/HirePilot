"""Track cumulative free-tier resume and AI call usage per user.

Revision ID: 0005_user_free_quota_tracking
Revises: 0004_users_and_tenant_isolation
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0005_user_free_quota_tracking"
down_revision: str | Sequence[str] | None = "0004_users_and_tenant_isolation"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE users
            ADD COLUMN IF NOT EXISTS free_resumes_used INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS free_ai_calls_used INTEGER NOT NULL DEFAULT 0;
        """
    )
    op.execute(
        """
        UPDATE users u
        SET free_resumes_used = GREATEST(
            u.free_resumes_used,
            COALESCE(
                (
                    SELECT COUNT(*)
                    FROM resume_tasks t
                    JOIN screening_batches b ON t.batch_id = b.id
                    WHERE b.owner_id = u.id
                ),
                0
            )
        );
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE users
            DROP COLUMN IF EXISTS free_ai_calls_used,
            DROP COLUMN IF EXISTS free_resumes_used;
        """
    )
