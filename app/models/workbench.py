"""Human escalation and decision-memory models.

Mapped to the live Supabase tables the Auto pipeline writes to.
"""

from sqlalchemy import BigInteger, Column, DateTime, Text
from sqlalchemy.dialects.postgresql import JSONB

from ..core.database import Base


class EscalationQueue(Base):
    __tablename__ = "escalation_queue"

    id = Column(BigInteger, primary_key=True)
    incident_id = Column(Text)
    status = Column(Text)
    package = Column(JSONB)
    candidates = Column(JSONB)
    options = Column(JSONB)
    predicted_choice = Column(JSONB)
    created_at = Column(DateTime(timezone=True))
    resolved_at = Column(DateTime(timezone=True))


class DecisionMemory(Base):
    __tablename__ = "decision_memory"

    id = Column(BigInteger, primary_key=True)
    incident_id = Column(Text)
    fingerprint = Column(Text)
    options_offered = Column(JSONB)
    choice = Column(Text)
    note = Column(Text)
    outcome = Column(Text)
    decided_at = Column(DateTime(timezone=True))
