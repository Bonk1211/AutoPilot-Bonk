"""Schemas for AI Manager conversation threads."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class ChatMessageCreate(BaseModel):
    role: str = Field(pattern="^(user|manager)$")
    content: str = Field(min_length=1)
    run_id: str | None = None


class ChatMessageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    role: str
    content: str
    run_id: str | None = None
    created_at: datetime | None = None


class ChatThreadCreate(BaseModel):
    title: str = Field(default="New conversation", min_length=1, max_length=200)


class ChatThreadUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ChatThreadResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class ChatThreadListResponse(BaseModel):
    threads: list[ChatThreadResponse]
    count: int


class ChatThreadDetailResponse(ChatThreadResponse):
    messages: list[ChatMessageResponse] = Field(default_factory=list)
