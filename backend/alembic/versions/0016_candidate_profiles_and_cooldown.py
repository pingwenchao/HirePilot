"""Add unified candidate_profiles table and resume_tasks.candidate_profile_id FK.

Revision ID: 0016_candidate_profiles
Revises: 0015_jd_embeddings
Create Date: 2027-01-02
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0016_candidate_profiles"
down_revision: str | Sequence[str] | None = "0015_jd_embeddings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "candidate_profiles",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "owner_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "workspace_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("canonical_name", sa.String(length=120), nullable=False),
        sa.Column("email_hash", sa.CHAR(length=64), nullable=True),
        sa.Column("phone_hash", sa.CHAR(length=64), nullable=True),
        sa.Column("identity_fingerprint", sa.CHAR(length=64), nullable=True),
        sa.Column(
            "status_flag",
            sa.String(length=24),
            nullable=False,
            server_default=sa.text("'NORMAL'"),
        ),
        sa.Column("cooldown_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_rejected_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("tags_json", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "idx_candidate_profiles_ws_email",
        "candidate_profiles",
        ["workspace_id", "email_hash"],
    )
    op.create_index(
        "idx_candidate_profiles_ws_phone",
        "candidate_profiles",
        ["workspace_id", "phone_hash"],
    )
    op.create_index(
        "idx_candidate_profiles_owner_email",
        "candidate_profiles",
        ["owner_id", "email_hash"],
    )
    op.create_index(
        "idx_candidate_profiles_owner_phone",
        "candidate_profiles",
        ["owner_id", "phone_hash"],
    )
    op.create_index(
        "idx_candidate_profiles_ws_status",
        "candidate_profiles",
        ["workspace_id", "status_flag"],
    )
    op.create_index(
        "idx_candidate_profiles_fingerprint",
        "candidate_profiles",
        ["identity_fingerprint"],
    )

    op.add_column(
        "resume_tasks",
        sa.Column(
            "candidate_profile_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("candidate_profiles.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index(
        "idx_resume_tasks_profile",
        "resume_tasks",
        ["candidate_profile_id"],
    )


def downgrade() -> None:
    op.drop_index("idx_resume_tasks_profile", table_name="resume_tasks")
    op.drop_column("resume_tasks", "candidate_profile_id")
    op.drop_index("idx_candidate_profiles_fingerprint", table_name="candidate_profiles")
    op.drop_index("idx_candidate_profiles_ws_status", table_name="candidate_profiles")
    op.drop_index("idx_candidate_profiles_owner_phone", table_name="candidate_profiles")
    op.drop_index("idx_candidate_profiles_owner_email", table_name="candidate_profiles")
    op.drop_index("idx_candidate_profiles_ws_phone", table_name="candidate_profiles")
    op.drop_index("idx_candidate_profiles_ws_email", table_name="candidate_profiles")
    op.drop_table("candidate_profiles")
