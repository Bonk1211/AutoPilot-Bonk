"""Per-use-case conversation history for the AI Manager."""

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.chat import ChatMessage, ChatThread
from ..schemas.chat import (
    ChatMessageCreate,
    ChatMessageResponse,
    ChatThreadCreate,
    ChatThreadDetailResponse,
    ChatThreadListResponse,
    ChatThreadResponse,
    ChatThreadUpdate,
)
from ..security import get_current_user
from ..services.deepseek import run_chat_turn
from .agent import _sse_event

router = APIRouter(prefix="/chat", tags=["Chat"])


def _owner(user: dict | None) -> str:
    """Identify the thread owner so histories stay separated per user."""
    identity = (user or {}).get("sub") or (user or {}).get("email")
    if not identity:
        raise HTTPException(status_code=401, detail="Authentication required")
    return str(identity)


def _owned_thread(db: Session, thread_id: int, owner: str) -> ChatThread:
    """Fetch a thread the caller owns, or 404 — never another user's."""
    thread = (
        db.query(ChatThread)
        .filter(ChatThread.id == thread_id, ChatThread.owner == owner)
        .first()
    )
    if thread is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return thread


@router.get("/threads", response_model=ChatThreadListResponse)
def list_threads(
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    """List the caller's conversations, most recently used first."""
    threads = (
        db.query(ChatThread)
        .filter(ChatThread.owner == _owner(user))
        .order_by(ChatThread.updated_at.desc(), ChatThread.id.desc())
        .all()
    )
    return {"threads": threads, "count": len(threads)}


@router.post("/threads", response_model=ChatThreadResponse, status_code=201)
def create_thread(
    payload: ChatThreadCreate,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    thread = ChatThread(owner=_owner(user), title=payload.title.strip())
    db.add(thread)
    db.commit()
    db.refresh(thread)
    return thread


@router.get("/threads/{thread_id}", response_model=ChatThreadDetailResponse)
def get_thread(
    thread_id: int,
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    thread = _owned_thread(db, thread_id, _owner(user))
    messages = (
        db.query(ChatMessage)
        .filter(ChatMessage.thread_id == thread.id)
        .order_by(ChatMessage.id.asc())
        .limit(limit)
        .all()
    )
    return ChatThreadDetailResponse(
        id=thread.id,
        title=thread.title,
        created_at=thread.created_at,
        updated_at=thread.updated_at,
        messages=[ChatMessageResponse.model_validate(row) for row in messages],
    )


@router.patch("/threads/{thread_id}", response_model=ChatThreadResponse)
def rename_thread(
    thread_id: int,
    payload: ChatThreadUpdate,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    thread = _owned_thread(db, thread_id, _owner(user))
    thread.title = payload.title.strip()
    db.commit()
    db.refresh(thread)
    return thread


@router.delete("/threads/{thread_id}", status_code=204)
def delete_thread(
    thread_id: int,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    thread = _owned_thread(db, thread_id, _owner(user))
    db.delete(thread)
    db.commit()


@router.post(
    "/threads/{thread_id}/messages",
    response_model=ChatMessageResponse,
    status_code=201,
)
def append_message(
    thread_id: int,
    payload: ChatMessageCreate,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    """Append one message and bump the thread so it sorts to the top."""
    thread = _owned_thread(db, thread_id, _owner(user))
    message = ChatMessage(
        thread_id=thread.id,
        role=payload.role,
        content=payload.content,
        run_id=payload.run_id,
    )
    db.add(message)
    thread.updated_at = func.now()
    db.commit()
    db.refresh(message)
    return message


@router.post("/threads/{thread_id}/respond/stream")
async def respond_stream(
    thread_id: int,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    """Run a grounded DeepSeek turn for one conversation and stream progress."""
    thread = _owned_thread(db, thread_id, _owner(user))

    async def events():
        yield _sse_event("connected", {"status": "connecting"})
        try:
            async for event, payload in run_chat_turn(db, thread, user):
                yield _sse_event(event, payload)
        except HTTPException as exc:
            yield _sse_event("error", {"error": str(exc.detail)})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
