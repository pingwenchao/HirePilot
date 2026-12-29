"""Add jd_embedding vectors to screening_batches/job_templates and job_family to job_templates.

Revision ID: 0015_jd_embeddings_and_template_family
Revises: 0014_batch_job_family
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from pgvector.sqlalchemy import Vector

revision: str = "0015_jd_embeddings_and_template_family"
down_revision: str | Sequence[str] | None = "0014_batch_job_family"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "screening_batches",
        sa.Column("jd_embedding", Vector(1024), nullable=True),
    )
    op.create_index(
        "idx_screening_batches_jd_vec",
        "screening_batches",
        ["jd_embedding"],
        postgresql_using="hnsw",
        postgresql_with={"m": 16, "ef_construction": 64},
        postgresql_ops={"jd_embedding": "vector_cosine_ops"},
    )

    op.add_column(
        "job_templates",
        sa.Column(
            "job_family",
            sa.String(length=32),
            nullable=False,
            server_default=sa.text("'engineering'"),
        ),
    )
    op.create_index("idx_job_templates_job_family", "job_templates", ["job_family"])
    op.add_column(
        "job_templates",
        sa.Column("jd_embedding", Vector(1024), nullable=True),
    )
    op.create_index(
        "idx_job_templates_jd_vec",
        "job_templates",
        ["jd_embedding"],
        postgresql_using="hnsw",
        postgresql_with={"m": 16, "ef_construction": 64},
        postgresql_ops={"jd_embedding": "vector_cosine_ops"},
    )


def downgrade() -> None:
    op.drop_index("idx_job_templates_jd_vec", table_name="job_templates")
    op.drop_column("job_templates", "jd_embedding")
    op.drop_index("idx_job_templates_job_family", table_name="job_templates")
    op.drop_column("job_templates", "job_family")
    op.drop_index("idx_screening_batches_jd_vec", table_name="screening_batches")
    op.drop_column("screening_batches", "jd_embedding")
