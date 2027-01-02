"""Add governance_policy_json to workspaces and workspace_api_tokens table."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0021_enterprise_pat_dlp"
down_revision: str | None = "0020_email_outreach_logs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspaces",
        sa.Column(
            "governance_policy_json",
            postgresql.JSONB(none_as_null=True),
            nullable=True,
        ),
    )
    op.create_table(
        "workspace_api_tokens",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "workspace_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("token_prefix", sa.String(16), nullable=False),
        sa.Column("token_hash", sa.CHAR(64), unique=True, nullable=False),
        sa.Column("scopes_json", postgresql.JSONB(none_as_null=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "idx_ws_api_tokens_ws",
        "workspace_api_tokens",
        ["workspace_id"],
    )


def downgrade() -> None:
    op.drop_index("idx_ws_api_tokens_ws", table_name="workspace_api_tokens")
    op.drop_table("workspace_api_tokens")
    op.drop_column("workspaces", "governance_policy_json")
