"""Human escalation and decision-memory models."""

from sqlalchemy import JSON, Column, DateTime, Integer, String, Text, func

from ..core.database import Base


class EscalationQueue(Base):
    __tablename__ = "escalation_queue"

    id = Column(String(255), primary_key=True, index=True)
    incident_id = Column(String(255), index=True, nullable=False)
    title = Column(String(500))
    summary = Column(Text)
    severity = Column(String(50), index=True)
    status = Column(String(50), index=True, default="pending")
    escalation_reason = Column(Text)
    pass_b_package = Column(JSON)
    recommendation = Column(Text)
    selected_option_id = Column(String(255))
    resolution = Column(String(50))
    resolution_notes = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    resolved_at = Column(DateTime(timezone=True))


class DecisionMemory(Base):
    __tablename__ = "decision_memory"

    id = Column(Integer, primary_key=True, index=True)
    incident_id = Column(String(255), index=True, nullable=False)
    escalation_id = Column(String(255), index=True, nullable=False)
    decision = Column(String(50), nullable=False)
    selected_option_id = Column(String(255))
    modification = Column(Text)
    notes = Column(Text)
    decided_by = Column(String(255))
    context = Column(JSON)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
