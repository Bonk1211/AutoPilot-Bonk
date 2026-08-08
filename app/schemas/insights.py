"""Schemas for generated operational insights."""

from typing import Any

from pydantic import BaseModel


class Insight(BaseModel):
    id: str
    incident_id: str | None = None
    review_form_id: str | None = None
    workflow_run_id: str | None = None
    category: str
    title: str
    description: str
    severity: str
    confidence: float | None = None
    suggested_action: str | None = None
    action_type: str | None = None
    review_steps: list[dict[str, Any]]
    evidence: dict[str, Any]
    created_at: str | None = None
    updated_at: str | None = None


class InsightListResponse(BaseModel):
    insights: list[Insight]
    count: int
    source: str = "supabase"
    generated_at: str | None = None
    warning: str | None = None
