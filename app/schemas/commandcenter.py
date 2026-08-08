"""Schemas for the Command Center API."""

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class SeverityCount(BaseModel):
    severity: str
    count: int


class CommandCenterKpis(BaseModel):
    open_disruptions_by_severity: list[SeverityCount] = Field(default_factory=list)
    open_incidents: int = 0
    total_incidents: int = 0
    cost_at_risk_myr: float = 0
    cost_avoided_myr: float = 0
    avg_time_to_recovery_hours: float | None = None
    customer_orders_exposed: int = 0
    contested_resources: int = 0
    next_breach_hours: float | None = None
    inventory_by_node: list[dict[str, Any]] = Field(default_factory=list)


class IncidentListResponse(BaseModel):
    incidents: list[dict[str, Any]]
    count: int


class IncidentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="allow")

    incident_id: str
