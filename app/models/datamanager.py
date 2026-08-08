"""Integration health registry model.

Mapped to the live Supabase table the Auto pipeline heartbeats into.
"""

from sqlalchemy import Column, DateTime, Text

from ..core.database import Base


class IntegrationHealth(Base):
    __tablename__ = "integration_health"

    name = Column(Text, primary_key=True)
    category = Column(Text)
    last_ok_at = Column(DateTime(timezone=True))
    status = Column(Text)
