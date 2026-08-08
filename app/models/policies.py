"""Runtime policy configuration and evaluation models.

Mapped to the live Supabase tables the Auto pipeline reads for governance.
"""

from sqlalchemy import BigInteger, Column, DateTime, Text
from sqlalchemy.dialects.postgresql import JSONB

from ..core.database import Base


class Config(Base):
    __tablename__ = "config"

    key = Column(Text, primary_key=True)
    # Values are stored as text; value_type ("number" | "string") says how to read them.
    value = Column(Text)
    value_type = Column(Text)
    description = Column(Text)


class PolicyEvaluation(Base):
    __tablename__ = "policy_evaluations"

    id = Column(BigInteger, primary_key=True)
    policy_key = Column(Text)
    incident_id = Column(Text)
    inputs = Column(JSONB)
    outcome = Column(Text)
    created_at = Column(DateTime(timezone=True))
