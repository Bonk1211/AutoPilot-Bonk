"""Schemas for human Workbench decisions."""

from typing import Any, Literal

from pydantic import BaseModel, Field


class WorkbenchQueueResponse(BaseModel):
    queue: list[dict[str, Any]]
    count: int
    local_count: int = 0
    supervity_count: int = 0
    warning: str | None = None


class WorkbenchAuditEvent(BaseModel):
    id: str
    run_id: str
    workflow_name: str | None = None
    step_id: str | None = None
    step_name: str
    phase: str
    status: str
    attempt: int | None = None
    message: str
    output: Any = None
    created_at: str | None = None
    updated_at: str | None = None


class WorkbenchAuditResponse(BaseModel):
    incident_id: str
    runs: list[dict[str, Any]]
    events: list[WorkbenchAuditEvent]
    matched: bool


class WorkbenchFormResponse(BaseModel):
    form_id: str
    html: str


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
