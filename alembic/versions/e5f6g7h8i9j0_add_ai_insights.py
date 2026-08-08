"""Add persisted AI insights

Revision ID: e5f6g7h8i9j0
Revises: d4e5f6g7h8i9
Create Date: 2026-08-08 16:00:00.000000

Stores orchestrator-generated guidance separately from the web request so the
Workbench and Insights views share a durable, auditable source of truth.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision = "e5f6g7h8i9j0"
down_revision = "d4e5f6g7h8i9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_insights",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("incident_id", sa.Text(), nullable=True),
        sa.Column("review_form_id", sa.Text(), nullable=True),
        sa.Column("workflow_run_id", sa.Text(), nullable=True),
        sa.Column("category", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("severity", sa.Text(), server_default="info", nullable=False),
        sa.Column("confidence", sa.Numeric(), nullable=True),
        sa.Column("suggested_action", sa.Text(), nullable=True),
        sa.Column(
            "action_type",
            sa.Text(),
            server_default="workbench_review",
            nullable=True,
        ),
        sa.Column(
            "review_steps",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "evidence",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("status", sa.Text(), server_default="active", nullable=False),
        sa.Column(
            "source",
            sa.Text(),
            server_default="supervity_orchestrator",
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=True,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=True,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_ai_insights_incident_id", "ai_insights", ["incident_id"])
    op.create_index("ix_ai_insights_review_form_id", "ai_insights", ["review_form_id"])
    op.create_index(
        "ix_ai_insights_workflow_run_id", "ai_insights", ["workflow_run_id"]
    )
    op.create_index("ix_ai_insights_status", "ai_insights", ["status"])
    op.create_index("ix_ai_insights_created_at", "ai_insights", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_ai_insights_created_at", table_name="ai_insights")
    op.drop_index("ix_ai_insights_status", table_name="ai_insights")
    op.drop_index("ix_ai_insights_workflow_run_id", table_name="ai_insights")
    op.drop_index("ix_ai_insights_review_form_id", table_name="ai_insights")
    op.drop_index("ix_ai_insights_incident_id", table_name="ai_insights")
    op.drop_table("ai_insights")
