"""Schemas for the Auto workflow proxy."""

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator


class AgentTriggerRequest(BaseModel):
    message: str | None = None
    prompt: str | None = None
    source: str = "command-center"
    workflow_id: str | None = None
    context: dict[str, Any] = Field(default_factory=dict)
    # Overrides for the workflow's declared inputs; anything omitted falls back
    # to the default the workflow itself publishes.
    inputs: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def require_prompt(self):
        if not (self.message or self.prompt):
            raise ValueError("message or prompt is required")
        return self


class AgentTriggerResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    run_id: str | None = None
    status: str
    response: str | None = None


class AgentActivityResponse(BaseModel):
    activity: list[dict[str, Any]]
    runs: list[dict[str, Any]]
    incidents: list[dict[str, Any]]
