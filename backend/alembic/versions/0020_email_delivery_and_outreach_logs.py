"""Add BYOK email_config_json to workspaces and outreach_logs table."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0020_email_outreach_logs"
down_revision: str | None = "0019_scorecard_blind_sla"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspaces",
        sa.Column(
            "email_config_json",
            postgresql.JSONB(none_as_null=True),
            nullable=True,
        ),
    )
    op.create_table(
        "outreach_logs",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "task_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("resume_tasks.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "workspace_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("workspaces.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column(
            "owner_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("channel", sa.String(24), nullable=False),
        sa.Column("intent", sa.String(24), nullable=False),
        sa.Column("recipient_masked", sa.String(120), nullable=False),
        sa.Column("subject", sa.String(255), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("provider_message_id", sa.String(128), nullable=True),
        sa.Column(
            "ics_attached",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column(
            "sent_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "idx_outreach_logs_task_sent",
        "outreach_logs",
        ["task_id", "sent_at"],
    )


def downgrade() -> None:
    op.drop_index("idx_outreach_logs_task_sent", table_name="outreach_logs")
    op.drop_table("outreach_logs")
    op.drop_column("workspaces", "email_config_json")
