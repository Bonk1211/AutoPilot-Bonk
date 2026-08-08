"""Schemas for generated operational insights."""

from typing import Any

from pydantic import BaseModel


class Insight(BaseModel):
    id: str
    category: str
    title: str
    description: str
    severity: str
    confidence: float | None = None
    suggested_action: str | None = None
    action_type: str | None = None
    evidence: dict[str, Any]
    created_at: str | None = None


class InsightListResponse(BaseModel):
    insights: list[Insight]
    count: int
