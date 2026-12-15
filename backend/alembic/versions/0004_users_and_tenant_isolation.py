"""Add users, job_templates, share_links, and enforce multi-tenant owner_id isolation.

Revision ID: 0004_users_and_tenant_isolation
Revises: 0003_ats_pipeline_and_notes
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0004_users_and_tenant_isolation"
down_revision: str | Sequence[str] | None = "0003_ats_pipeline_and_notes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            email VARCHAR(255) UNIQUE,
            name VARCHAR(100) NOT NULL,
            password_hash VARCHAR(255),
            role VARCHAR(24) NOT NULL DEFAULT 'user',
            preferences_json JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);")

    # Wipe legacy shared/demo batches & calibration rules so every tenant starts isolated.
    # Public benchmark_chunks (owner_id IS NULL) are preserved as system benchmarks.
    op.execute("DELETE FROM calibration_memory;")
    op.execute("DELETE FROM screening_batches;")

    op.execute(
        """
        ALTER TABLE screening_batches
            ADD COLUMN IF NOT EXISTS owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_screening_batches_owner ON screening_batches(owner_id);"
    )

    op.execute(
        """
        ALTER TABLE calibration_memory
            ADD COLUMN IF NOT EXISTS owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_memory_owner_id ON calibration_memory(owner_id);"
    )

    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE CASCADE;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_benchmark_owner_id ON benchmark_chunks(owner_id);"
    )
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

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS job_templates (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name VARCHAR(80) NOT NULL,
            job_title VARCHAR(128) NOT NULL,
            jd_text TEXT NOT NULL,
            weights_json JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_job_templates_owner ON job_templates(owner_id);")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS share_links (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            token VARCHAR(64) NOT NULL UNIQUE,
            owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            batch_id UUID NOT NULL REFERENCES screening_batches(id) ON DELETE CASCADE,
            task_id UUID REFERENCES resume_tasks(id) ON DELETE CASCADE,
            expires_at TIMESTAMPTZ,
            revoked BOOLEAN NOT NULL DEFAULT false,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_share_links_token ON share_links(token);")
    op.execute("CREATE INDEX IF NOT EXISTS idx_share_links_owner ON share_links(owner_id);")
    op.execute("CREATE INDEX IF NOT EXISTS idx_share_links_batch ON share_links(batch_id);")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS share_links;")
    op.execute("DROP TABLE IF EXISTS job_templates;")
    op.execute("DROP INDEX IF EXISTS uq_benchmark_chunks_public_dedup;")
    op.execute("ALTER TABLE benchmark_chunks DROP CONSTRAINT IF EXISTS uq_benchmark_chunks_dedup;")
    op.execute(
        """
        ALTER TABLE benchmark_chunks
            ADD CONSTRAINT uq_benchmark_chunks_dedup
            UNIQUE (role_category, section_type, content_sha256);
        """
    )
    op.execute("DROP INDEX IF EXISTS idx_benchmark_owner_id;")
    op.execute("ALTER TABLE benchmark_chunks DROP COLUMN IF EXISTS owner_id;")
    op.execute("DROP INDEX IF EXISTS idx_memory_owner_id;")
    op.execute("ALTER TABLE calibration_memory DROP COLUMN IF EXISTS owner_id;")
    op.execute("DROP INDEX IF EXISTS idx_screening_batches_owner;")
    op.execute("ALTER TABLE screening_batches DROP COLUMN IF EXISTS owner_id;")
    op.execute("DROP TABLE IF EXISTS users;")
