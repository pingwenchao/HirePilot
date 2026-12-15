"""Production hardening: token_version, batch billing_mode, workspace creator SET NULL, composite & trigram indexes.

Revision ID: 0007_production_hardening
Revises: 0006_team_workspaces_and_comments
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0007_production_hardening"
down_revision: str | Sequence[str] | None = "0006_team_workspaces_and_comments"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;"
    )
    op.execute(
        "ALTER TABLE screening_batches ADD COLUMN IF NOT EXISTS billing_mode VARCHAR(24) NOT NULL DEFAULT 'free';"
    )

    # Preserve team workspaces if the original creator deletes their account (ON DELETE SET NULL).
    op.execute(
        """
        DO $$
        DECLARE
            fk_name text;
        BEGIN
            SELECT tc.constraint_name INTO fk_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
                ON tc.constraint_name = kcu.constraint_name
                AND tc.table_schema = kcu.table_schema
            WHERE tc.table_name = 'workspaces'
              AND tc.constraint_type = 'FOREIGN KEY'
              AND kcu.column_name = 'created_by'
            LIMIT 1;
            IF fk_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE workspaces DROP CONSTRAINT %I', fk_name);
            END IF;
        END $$;
        """
    )
    op.execute("ALTER TABLE workspaces ALTER COLUMN created_by DROP NOT NULL;")
    op.execute(
        """
        ALTER TABLE workspaces
            ADD CONSTRAINT fk_workspaces_created_by_users
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
        """
    )

    # Composite & CJK trigram indexes
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_resume_tasks_status_updated ON resume_tasks (status, updated_at);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_resume_tasks_batch_status ON resume_tasks (batch_id, status);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_resume_tasks_batch_score ON resume_tasks (batch_id, final_score DESC);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_screening_batches_ws_created ON screening_batches (workspace_id, created_at DESC);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_screening_batches_owner_created ON screening_batches (owner_id, created_at DESC);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_task_comments_task_created ON task_comments (task_id, created_at ASC);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_benchmark_ws_role ON benchmark_chunks (workspace_id, role_category);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_benchmark_content_trgm ON benchmark_chunks USING gin (content gin_trgm_ops);"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_benchmark_content_trgm;")
    op.execute("DROP INDEX IF EXISTS idx_benchmark_ws_role;")
    op.execute("DROP INDEX IF EXISTS idx_task_comments_task_created;")
    op.execute("DROP INDEX IF EXISTS idx_screening_batches_owner_created;")
    op.execute("DROP INDEX IF EXISTS idx_screening_batches_ws_created;")
    op.execute("DROP INDEX IF EXISTS idx_resume_tasks_batch_score;")
    op.execute("DROP INDEX IF EXISTS idx_resume_tasks_batch_status;")
    op.execute("DROP INDEX IF EXISTS idx_resume_tasks_status_updated;")

    op.execute("ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS fk_workspaces_created_by_users;")
    op.execute("DELETE FROM workspaces WHERE created_by IS NULL;")
    op.execute("ALTER TABLE workspaces ALTER COLUMN created_by SET NOT NULL;")
    op.execute(
        """
        ALTER TABLE workspaces
            ADD CONSTRAINT workspaces_created_by_fkey
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;
        """
    )

    op.execute("ALTER TABLE screening_batches DROP COLUMN IF EXISTS billing_mode;")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS token_version;")
