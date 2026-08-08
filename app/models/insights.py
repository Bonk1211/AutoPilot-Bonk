"""Source-data models used to derive operational insights."""

from sqlalchemy import Column, DateTime, Numeric, String, Text

from ..core.database import Base


class DisruptionNotice(Base):
    __tablename__ = "disruption_notices"

    notice_id = Column(String(255), primary_key=True, index=True)
    received_at = Column(DateTime(timezone=True), index=True)
    channel = Column(String(100))
    supplier_id = Column(String(255), index=True)
    item_number = Column(String(255), index=True)
    notice_type = Column(String(100), index=True)
    message_body = Column(Text)
    severity = Column(String(50), index=True)
    confidence = Column(Numeric(8, 4))


class SupplierTier(Base):
    __tablename__ = "Supplier_Tiers"

    id = Column(String(255), primary_key=True, index=True)
    parent_supplier_id = Column(String(255), index=True)
    depends_on_supplier_id = Column(String(255), index=True)
    parent_tier = Column(String(50))
    depends_on_tier = Column(String(50))
    component = Column(String(500))
    criticality = Column(String(50), index=True)
    created_at = Column(DateTime(timezone=True))
