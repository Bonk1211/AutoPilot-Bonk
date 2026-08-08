"""Integration health registry model."""

from sqlalchemy import Column, DateTime, String, Text, func

from ..core.database import Base


class IntegrationHealth(Base):
    __tablename__ = "integration_health"

    name = Column(String(255), primary_key=True, index=True)
    category = Column(String(100), nullable=False, index=True)
    purpose = Column(Text)
    status = Column(String(50), nullable=False, index=True)
    last_ok_at = Column(DateTime(timezone=True), index=True)
    detail = Column(Text)
    updated_at = Column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
