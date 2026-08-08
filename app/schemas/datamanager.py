"""Schemas for connector health reporting."""

from typing import Any

from pydantic import BaseModel


class IntegrationHealthResponse(BaseModel):
    connectors: list[dict[str, Any]]
    count: int
