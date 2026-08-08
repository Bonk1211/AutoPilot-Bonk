"""Source-data models used to derive operational insights.

Mapped to the live Supabase tables the Auto pipeline writes to.
"""

from sqlalchemy import BigInteger, Column, DateTime, Integer, Text
from sqlalchemy.dialects.postgresql import JSONB

from ..core.database import Base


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
