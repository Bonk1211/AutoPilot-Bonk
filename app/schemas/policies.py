"""Schemas for runtime policies and policy evaluations."""

from typing import Any

from pydantic import BaseModel


class PolicyListResponse(BaseModel):
    policies: list[dict[str, Any]]
    count: int


class PolicyUpdate(BaseModel):
    id: str | None = None
    key: str
    value: Any
    is_active: bool | None = None


class PolicyUpdateResponse(BaseModel):
    policy: dict[str, Any]


class PolicyEvaluationListResponse(BaseModel):
    evaluations: list[dict[str, Any]]
    count: int
