"""Add team workspaces, RBAC members, invite links, team BYOK, and collaborative comments.

Revision ID: 0006_team_workspaces_and_comments
Revises: 0005_user_free_quota_tracking
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0006_team_workspaces_and_comments"
down_revision: str | Sequence[str] | None = "0005_user_free_quota_tracking"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS workspaces (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name VARCHAR(80) NOT NULL,
            description VARCHAR(300),
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            byok_preferences_json JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_workspaces_created_by ON workspaces(created_by);"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS workspace_members (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role VARCHAR(24) NOT NULL DEFAULT 'member',
            joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_workspace_members_ws_user UNIQUE (workspace_id, user_id)
        );
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS workspace_invites (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            code VARCHAR(64) NOT NULL UNIQUE,
            role VARCHAR(24) NOT NULL DEFAULT 'member',
            max_uses INTEGER NOT NULL DEFAULT 20,
            used_count INTEGER NOT NULL DEFAULT 0,
            expires_at TIMESTAMPTZ,
            revoked BOOLEAN NOT NULL DEFAULT false,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_workspace_invites_code ON workspace_invites(code);"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_workspace_invites_workspace ON workspace_invites(workspace_id);"
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS task_comments (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            task_id UUID NOT NULL REFERENCES resume_tasks(id) ON DELETE CASCADE,
            author_id UUID REFERENCES users(id) ON DELETE SET NULL,
            author_name VARCHAR(100) NOT NULL,
            content TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id);"
    )

    for tbl, idx in [
        ("screening_batches", "idx_screening_batches_workspace"),
        ("benchmark_chunks", "idx_benchmark_workspace_id"),
        ("calibration_memory", "idx_memory_workspace_id"),
        ("job_templates", "idx_job_templates_workspace"),
        ("share_links", "idx_share_links_workspace"),
    ]:
        op.execute(
            f"""
            ALTER TABLE {tbl}
                ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE;
            """
        )
        op.execute(f"CREATE INDEX IF NOT EXISTS {idx} ON {tbl}(workspace_id);")

    op.execute("DROP INDEX IF EXISTS uq_benchmark_chunks_public_dedup;")
    op.execute("ALTER TABLE benchmark_chunks DROP CONSTRAINT IF EXISTS uq_benchmark_chunks_dedup;")
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ADD CONSTRAINT uq_benchmark_chunks_dedup
            UNIQUE (owner_id, workspace_id, role_category, section_type, content_sha256);
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_benchmark_chunks_public_dedup
            ON benchmark_chunks (role_category, section_type, content_sha256)
            WHERE owner_id IS NULL AND workspace_id IS NULL;
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_benchmark_chunks_personal_dedup
            ON benchmark_chunks (owner_id, role_category, section_type, content_sha256)
            WHERE owner_id IS NOT NULL AND workspace_id IS NULL;
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_benchmark_chunks_workspace_dedup
            ON benchmark_chunks (workspace_id, role_category, section_type, content_sha256)
            WHERE workspace_id IS NOT NULL;
        """
    )


def downgrade() -> None:
    op.execute("DELETE FROM benchmark_chunks WHERE workspace_id IS NOT NULL;")
    op.execute("DROP INDEX IF EXISTS uq_benchmark_chunks_workspace_dedup;")
    op.execute("DROP INDEX IF EXISTS uq_benchmark_chunks_personal_dedup;")
    op.execute("DROP INDEX IF EXISTS uq_benchmark_chunks_public_dedup;")
    op.execute("ALTER TABLE benchmark_chunks DROP CONSTRAINT IF EXISTS uq_benchmark_chunks_dedup;")
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ADD CONSTRAINT uq_benchmark_chunks_dedup
            UNIQUE (owner_id, role_category, section_type, content_sha256);
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_benchmark_chunks_public_dedup
            ON benchmark_chunks (role_category, section_type, content_sha256)
            WHERE owner_id IS NULL;
        """
    )

    for tbl, idx in [
        ("share_links", "idx_share_links_workspace"),
        ("job_templates", "idx_job_templates_workspace"),
        ("calibration_memory", "idx_memory_workspace_id"),
        ("benchmark_chunks", "idx_benchmark_workspace_id"),
        ("screening_batches", "idx_screening_batches_workspace"),
    ]:
        op.execute(f"DROP INDEX IF EXISTS {idx};")
        op.execute(f"ALTER TABLE {tbl} DROP COLUMN IF EXISTS workspace_id;")

    op.execute("DROP TABLE IF EXISTS task_comments;")
    op.execute("DROP TABLE IF EXISTS workspace_invites;")
    op.execute("DROP TABLE IF EXISTS workspace_members;")
    op.execute("DROP TABLE IF EXISTS workspaces;")
