"""Preserve shared workspace assets on user deletion and align schema drift.

Revision ID: 0008_preserve_workspace_assets
Revises: 0007_production_hardening
Create Date: 2026-12-22
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0008_preserve_workspace_assets"
down_revision: str | Sequence[str] | None = "0007_production_hardening"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


_SET_NULL_FK_TABLES = (
    ("workspace_invites", "created_by", "fk_workspace_invites_created_by_users"),
    ("screening_batches", "owner_id", "fk_screening_batches_owner_id_users"),
    ("job_templates", "owner_id", "fk_job_templates_owner_id_users"),
    ("share_links", "owner_id", "fk_share_links_owner_id_users"),
    ("benchmark_chunks", "owner_id", "fk_benchmark_chunks_owner_id_users"),
    ("calibration_memory", "owner_id", "fk_calibration_memory_owner_id_users"),
)


def _alter_fk_to_set_null(table: str, column: str, constraint_name: str) -> None:
    op.execute(
        f"""
        DO $$
        DECLARE
            fk_name text;
        BEGIN
            SELECT tc.constraint_name INTO fk_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
                ON tc.constraint_name = kcu.constraint_name
                AND tc.table_schema = kcu.table_schema
            WHERE tc.table_name = '{table}'
              AND tc.constraint_type = 'FOREIGN KEY'
              AND kcu.column_name = '{column}'
            LIMIT 1;
            IF fk_name IS NOT NULL THEN
                EXECUTE format('ALTER TABLE {table} DROP CONSTRAINT %I', fk_name);
            END IF;
        END $$;
        """
    )
    op.execute(f"ALTER TABLE {table} ALTER COLUMN {column} DROP NOT NULL;")
    op.execute(
        f"""
        ALTER TABLE {table}
            ADD CONSTRAINT {constraint_name}
            FOREIGN KEY ({column}) REFERENCES users(id) ON DELETE SET NULL;
        """
    )


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")

    for table, column, constraint_name in _SET_NULL_FK_TABLES:
        _alter_fk_to_set_null(table, column, constraint_name)

    # Delete personal-only rows (workspace_id IS NULL) when a user is deleted,
    # while keeping shared workspace assets intact with owner_id = NULL.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION cleanup_personal_user_assets()
        RETURNS TRIGGER AS $$
        BEGIN
            DELETE FROM share_links WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM screening_batches WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM job_templates WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM benchmark_chunks WHERE owner_id = OLD.id AND workspace_id IS NULL;
            DELETE FROM calibration_memory WHERE owner_id = OLD.id AND workspace_id IS NULL;
            RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
        """
    )
    op.execute("DROP TRIGGER IF EXISTS trg_cleanup_personal_user_assets ON users;")
    op.execute(
        """
        CREATE TRIGGER trg_cleanup_personal_user_assets
        BEFORE DELETE ON users
        FOR EACH ROW
        EXECUTE FUNCTION cleanup_personal_user_assets();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_cleanup_personal_user_assets ON users;")
    op.execute("DROP FUNCTION IF EXISTS cleanup_personal_user_assets();")

    for table, column, constraint_name in reversed(_SET_NULL_FK_TABLES):
        op.execute(f"ALTER TABLE {table} DROP CONSTRAINT IF EXISTS {constraint_name};")
        if table != "benchmark_chunks":
            op.execute(f"DELETE FROM {table} WHERE {column} IS NULL;")
            op.execute(f"ALTER TABLE {table} ALTER COLUMN {column} SET NOT NULL;")
        op.execute(
            f"""
            ALTER TABLE {table}
                ADD CONSTRAINT {table}_{column}_fkey
                FOREIGN KEY ({column}) REFERENCES users(id) ON DELETE CASCADE;
            """
        )
