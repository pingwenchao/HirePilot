"""Add semantic search TSVector and pgvector summary embedding columns on resume_tasks.

Revision ID: 0010_resume_summary_embedding
Revises: 0009_interview_scorecards
Create Date: 2026-12-26
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector
from sqlalchemy.dialects import postgresql

revision: str = "0010_resume_summary_embedding"
down_revision: str | Sequence[str] | None = "0009_interview_scorecards"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "resume_tasks",
        sa.Column(
            "search_tsv",
            postgresql.TSVECTOR(),
            sa.Computed(
                "to_tsvector('simple', coalesce(filename, '') || ' ' || coalesce(raw_text, ''))",
                persisted=True,
            ),
            nullable=True,
        ),
    )
    op.add_column(
        "resume_tasks",
        sa.Column("summary_embedding", Vector(1024), nullable=True),
    )
    op.create_index(
        "idx_resume_tasks_search_tsv",
        "resume_tasks",
        ["search_tsv"],
        postgresql_using="gin",
    )
    op.create_index(
        "idx_resume_tasks_summary_vec",
        "resume_tasks",
        ["summary_embedding"],
        postgresql_using="hnsw",
        postgresql_with={"m": 16, "ef_construction": 64},
        postgresql_ops={"summary_embedding": "vector_cosine_ops"},
    )


def downgrade() -> None:
    op.drop_index("idx_resume_tasks_summary_vec", table_name="resume_tasks")
    op.drop_index("idx_resume_tasks_search_tsv", table_name="resume_tasks")
    op.drop_column("resume_tasks", "summary_embedding")
    op.drop_column("resume_tasks", "search_tsv")
