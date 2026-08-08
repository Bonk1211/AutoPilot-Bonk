"""Operational incident models used by the Command Center."""

from sqlalchemy import JSON, Column, DateTime, Integer, Numeric, String, Text, func

from ..core.database import Base


class Incident(Base):
    __tablename__ = "incidents"

    incident_id = Column(String(255), primary_key=True, index=True)
    notice_id = Column(String(255), index=True)
    title = Column(String(500))
    summary = Column(Text)
    severity = Column(String(50), index=True)
    status = Column(String(50), index=True)
    supplier_id = Column(String(255), index=True)
    supplier_name = Column(String(500))
    disruption_type = Column(String(100))
    cost_at_risk_myr = Column(Numeric(18, 2))
    customer_orders_exposed = Column(Integer)
    contested_resources = Column(Integer)
    time_to_breach_hours = Column(Numeric(12, 2))
    breach_deadline = Column(DateTime(timezone=True))
    context = Column(JSON)
    impact_graph = Column(JSON)
    customer_impact = Column(JSON)
    recovery_options = Column(JSON)
    recommendation = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class IncidentLedger(Base):
    __tablename__ = "incident_ledger"

    id = Column(Integer, primary_key=True, index=True)
    incident_id = Column(String(255), index=True, nullable=False)
    agent_name = Column(String(255), index=True)
    phase = Column(String(100))
    event_type = Column(String(100), index=True)
    status = Column(String(50), index=True)
    message = Column(Text)
    detail = Column(Text)
    data = Column(JSON)
    cost_avoided_myr = Column(Numeric(18, 2))
    time_to_recovery_hours = Column(Numeric(12, 2))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), index=True)
