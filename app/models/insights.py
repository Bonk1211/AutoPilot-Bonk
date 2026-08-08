"""Source-data models used to derive operational insights.

Mapped to the live Supabase tables the Auto pipeline writes to.
"""

from sqlalchemy import BigInteger, Column, DateTime, Integer, Numeric, Text, func
from sqlalchemy.dialects.postgresql import JSONB

from ..core.database import Base


class AIInsight(Base):
    """Orchestrator-generated review guidance persisted in Supabase."""

    __tablename__ = "ai_insights"

    id = Column(Text, primary_key=True)
    incident_id = Column(Text, index=True)
    review_form_id = Column(Text, index=True)
    workflow_run_id = Column(Text, index=True)
    category = Column(Text, nullable=False)
    title = Column(Text, nullable=False)
    description = Column(Text, nullable=False)
    severity = Column(Text, nullable=False, default="info")
    confidence = Column(Numeric)
    suggested_action = Column(Text)
    action_type = Column(Text, default="workbench_review")
    review_steps = Column(JSONB, nullable=False, default=list)
    evidence = Column(JSONB, nullable=False, default=dict)
    status = Column(Text, nullable=False, default="active", index=True)
    source = Column(Text, nullable=False, default="supervity_orchestrator")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class DisruptionNotice(Base):
    __tablename__ = "disruption_notices"

    notice_id = Column(Text, primary_key=True)
    # Upstream writes received_at and confidence as text, not timestamp/numeric.
    received_at = Column(Text)
    channel = Column(Text)
    supplier_id = Column(Integer)
    item_number = Column(Text)
    notice_type = Column(Text)
    message_body = Column(Text)
    severity = Column(Text)
    confidence = Column(Text)


class SupplierTier(Base):
    __tablename__ = "supplier_tiers"

    id = Column(Text, primary_key=True)
    parent_supplier_id = Column(Integer)
    depends_on_supplier_id = Column(Integer)
    parent_tier = Column(Text)
    depends_on_tier = Column(Text)
    component = Column(Text)
    criticality = Column(Text)
    created_at = Column(DateTime(timezone=True))


class ResolutionLog(Base):
    __tablename__ = "resolution_log"

    id = Column(BigInteger, primary_key=True)
    incident_id = Column(Text)
    attempt = Column(Text)
    tactic = Column(Text)
    result = Column(Text)
    detail = Column(JSONB)
    created_at = Column(DateTime(timezone=True))
