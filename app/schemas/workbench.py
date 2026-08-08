"""Schemas for human Workbench decisions."""

from typing import Any, Literal

from pydantic import BaseModel, Field


class WorkbenchQueueResponse(BaseModel):
    queue: list[dict[str, Any]]
    count: int


class WorkbenchResolution(BaseModel):
    decision: Literal["approve", "modify", "reject"]
    resolution: Literal["approve", "modify", "reject"] | None = None
    selected_option_id: str | None = None
    modification: str | None = None
    notes: str | None = None
    context: dict[str, Any] = Field(default_factory=dict)


class WorkbenchResolutionResponse(BaseModel):
    id: int
    incident_id: str
    status: str
    decision: str
