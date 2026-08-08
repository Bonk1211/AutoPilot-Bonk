"""Runtime policy configuration and evaluation models."""

from sqlalchemy import JSON, Boolean, Column, DateTime, Integer, String, Text, func

from ..core.database import Base


class Config(Base):
    __tablename__ = "config"

    key = Column(String(255), primary_key=True, index=True)
    value = Column(JSON, nullable=False)
    description = Column(Text)
    category = Column(String(100), default="governance")
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PolicyEvaluation(Base):
    __tablename__ = "policy_evaluations"

    id = Column(Integer, primary_key=True, index=True)
    policy_key = Column(String(255), index=True, nullable=False)
    incident_id = Column(String(255), index=True)
    inputs = Column(JSON)
    outcome = Column(String(255), nullable=False)
    ts = Column(DateTime(timezone=True), server_default=func.now(), index=True)
