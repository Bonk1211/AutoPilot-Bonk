"""Operational incident models.

Mapped to the live Supabase tables the Auto pipeline writes to — column names
and types here mirror that schema exactly and must not drift from it.
"""

from sqlalchemy import BigInteger, Column, DateTime, Integer, Numeric, Text
from sqlalchemy.dialects.postgresql import JSONB

from ..core.database import Base


class Incident(Base):
    __tablename__ = "incidents"

    incident_id = Column(Text, primary_key=True)
    idempotency_key = Column(Text)
    notice_id = Column(Text)
    item_number = Column(Text)
    supplier_id = Column(Integer)
    notice_type = Column(Text)
    status = Column(Text)
    exposure_myr = Column(Numeric)
    price_basis = Column(Text)
    # Upstream stores confidence as a numeric-looking string ("0.90"), not a number.
    confidence = Column(Text)
    data_quality = Column(JSONB)
    received_at = Column(DateTime)
    updated_at = Column(DateTime)


class IncidentLedger(Base):
    __tablename__ = "incident_ledger"

    ledger_id = Column(BigInteger, primary_key=True)
    incident_id = Column(Text)
    exposure_myr = Column(Numeric)
    action_taken = Column(Text)
    cost_avoided_myr = Column(Numeric)
    time_in = Column(DateTime)
    time_resolved = Column(DateTime)
    time_to_recovery_min = Column(Numeric)
    data_quality = Column(JSONB)
    created_at = Column(DateTime)


class CustomerImpact(Base):
    __tablename__ = "customer_impact"

    id = Column(BigInteger, primary_key=True)
    incident_id = Column(Text)
    customer_order_id = Column(Text)
    customer = Column(Text)
    old_promised_date = Column(Text)
    new_promised_date = Column(Text)
    priority = Column(Text)
    notify_state = Column(Text)
    draft = Column(JSONB)
    created_at = Column(DateTime(timezone=True))


class ResourceReservation(Base):
    __tablename__ = "resource_reservations"

    id = Column(BigInteger, primary_key=True)
    resource_id = Column(Text)
    resource_type = Column(Text)
    incident_id = Column(Text)
    qty = Column(Numeric)
    status = Column(Text)
    locked_at = Column(DateTime(timezone=True))
    expires_at = Column(DateTime(timezone=True))


class InventoryPosition(Base):
    __tablename__ = "inventory_positions"

    # No surrogate key upstream; a row is unique per item per location.
    item_number = Column(Text, primary_key=True)
    location = Column(Text, primary_key=True)
    description = Column(Text)
    on_hand_qty = Column(Integer)
    safety_stock = Column(Integer)
    reorder_point = Column(Integer)
    unit_cost = Column(Numeric)
    uom = Column(Text)
    committed_qty = Column(Integer)
