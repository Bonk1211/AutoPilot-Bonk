"""DeepSeek tool-calling service for the full-page AI Manager chat."""

import inspect
import json
import logging
import os
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..models.chat import ChatMessage, ChatThread
from ..models.commandcenter import Incident, InventoryPosition
from ..models.insights import AIInsight, SupplierTier
from ..models.workbench import EscalationQueue
from .audit import audit
from .supervity import auto_settings, get_workflow_run_detail, trigger_workflow_run

logger = logging.getLogger(__name__)

# Hard ceiling on the tool loop; raise only if real conversations need deeper chains.
MAX_TOOL_ITERATIONS = 5
VISIBLE_INSIGHT_STATUSES = {"active", "pending", "published"}
OPEN_QUEUE_STATUSES = {"pending", "pending_approval", "escalated", "awaiting_review"}

SYSTEM_PROMPT = """You are the AI Manager for an operations command center.
Answer clearly and concisely using the conversation context. Before asserting any
fact about incidents, insights, inventory, suppliers, the workbench queue, or KPIs,
call the relevant query tool. Never invent database facts or claim a tool succeeded
when it returned an error. Only trigger the Supervity workflow when the user clearly
asks to start or run orchestration. Starting it registers a long-running run; it does
not wait for completion. Use get_workflow_run_status when asked about an existing run.
"""


def _object_schema(
    properties: dict[str, dict[str, Any]], required: list[str] | None = None
) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": required or [],
        "additionalProperties": False,
    }


def _tool_schema(
    name: str,
    description: str,
    properties: dict[str, dict[str, Any]],
    required: list[str] | None = None,
) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": _object_schema(properties, required),
        },
    }


LIMIT_PROPERTY = {
    "type": "integer",
    "description": "Maximum records to return (1-50).",
    "minimum": 1,
    "maximum": 50,
}

TOOLS: list[dict[str, Any]] = [
    _tool_schema(
        "query_incidents",
        "Read recent operational incidents, optionally filtered by exact status.",
        {
            "status": {"type": "string", "description": "Exact incident status."},
            "limit": LIMIT_PROPERTY,
        },
    ),
    _tool_schema(
        "query_insights",
        "Read active, pending, or published AI insights.",
        {
            "incident_id": {
                "type": "string",
                "description": "Exact incident identifier.",
            },
            "limit": LIMIT_PROPERTY,
        },
    ),
    _tool_schema(
        "query_inventory_position",
        "Read inventory positions, optionally filtered by item and location.",
        {
            "item_number": {"type": "string", "description": "Exact item number."},
            "location": {"type": "string", "description": "Exact location."},
            "limit": LIMIT_PROPERTY,
        },
    ),
    _tool_schema(
        "query_workbench_queue",
        "Read unresolved local Workbench escalation queue items.",
        {"limit": LIMIT_PROPERTY},
    ),
    _tool_schema(
        "query_supplier_tiers",
        "Read supplier dependency tiers, optionally for one numeric supplier ID.",
        {
            "supplier_id": {
                "type": "integer",
                "description": "Parent or dependent supplier ID.",
            },
            "limit": LIMIT_PROPERTY,
        },
    ),
    _tool_schema(
        "query_command_center_kpis",
        "Calculate the current command-center KPIs.",
        {},
    ),
    _tool_schema(
        "trigger_supervity_workflow",
        "Start the configured long-running Supervity orchestration workflow.",
        {
            "reason": {
                "type": "string",
                "description": "Why the user asked to start orchestration.",
            }
        },
        ["reason"],
    ),
    _tool_schema(
        "get_workflow_run_status",
        "Fetch the latest detail and activity state for a Supervity workflow run.",
        {"run_id": {"type": "string", "description": "Workflow run ID."}},
        ["run_id"],
    ),
]

TOOL_LABELS = {
    "query_incidents": "Querying incidents",
    "query_insights": "Querying AI insights",
    "query_inventory_position": "Querying inventory positions",
    "query_workbench_queue": "Querying the Workbench queue",
    "query_supplier_tiers": "Querying supplier tiers",
    "query_command_center_kpis": "Calculating command center KPIs",
    "trigger_supervity_workflow": "Triggering Supervity orchestrator",
    "get_workflow_run_status": "Checking workflow run status",
}


def deepseek_settings() -> tuple[str, str, str, float]:
    api_key = os.getenv("DEEPSEEK_API_KEY")
    base_url = os.getenv("DEEPSEEK_API_URL", "https://api.deepseek.com").rstrip("/")
    model = os.getenv("DEEPSEEK_MODEL", "deepseek-v4-flash")
    if not api_key:
        raise HTTPException(
            status_code=503, detail="DEEPSEEK_API_KEY is not configured"
        )
    timeout = float(os.getenv("DEEPSEEK_API_TIMEOUT_SECONDS", "60"))
    return base_url, api_key, model, timeout


async def deepseek_json(response: httpx.Response) -> Any:
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"DeepSeek API returned HTTP {exc.response.status_code}",
        ) from exc
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="DeepSeek API returned invalid JSON"
        ) from exc


def _bounded_limit(limit: int) -> int:
    return max(1, min(int(limit), 50))


def _serialized_rows(rows: list[Any]) -> list[dict[str, Any]]:
    # Import lazily: app.routers eagerly imports chat, which imports this service.
    from ..routers._utils import model_to_dict

    return [model_to_dict(row) for row in rows]


def _tool_query_incidents(
    db: Session,
    status: str | None = None,
    limit: int = 20,
    user: dict | None = None,
) -> dict[str, Any]:
    query = db.query(Incident)
    if status:
        query = query.filter(func.lower(Incident.status) == status.lower())
    rows = (
        query.order_by(Incident.updated_at.desc(), Incident.received_at.desc())
        .limit(_bounded_limit(limit))
        .all()
    )
    return {"results": _serialized_rows(rows), "count": len(rows)}


def _tool_query_insights(
    db: Session,
    incident_id: str | None = None,
    limit: int = 20,
    user: dict | None = None,
) -> dict[str, Any]:
    query = db.query(AIInsight).filter(
        func.lower(AIInsight.status).in_(VISIBLE_INSIGHT_STATUSES)
    )
    if incident_id:
        query = query.filter(AIInsight.incident_id == incident_id)
    rows = (
        query.order_by(AIInsight.created_at.desc())
        .limit(_bounded_limit(limit))
        .all()
    )
    return {"results": _serialized_rows(rows), "count": len(rows)}


def _tool_query_inventory_position(
    db: Session,
    item_number: str | None = None,
    location: str | None = None,
    limit: int = 20,
    user: dict | None = None,
) -> dict[str, Any]:
    query = db.query(InventoryPosition)
    if item_number:
        query = query.filter(InventoryPosition.item_number == item_number)
    if location:
        query = query.filter(InventoryPosition.location == location)
    rows = (
        query.order_by(InventoryPosition.item_number, InventoryPosition.location)
        .limit(_bounded_limit(limit))
        .all()
    )
    return {"results": _serialized_rows(rows), "count": len(rows)}


def _tool_query_workbench_queue(
    db: Session, limit: int = 20, user: dict | None = None
) -> dict[str, Any]:
    rows = (
        db.query(EscalationQueue)
        .filter(func.lower(EscalationQueue.status).in_(OPEN_QUEUE_STATUSES))
        .order_by(EscalationQueue.created_at.asc())
        .limit(_bounded_limit(limit))
        .all()
    )
    return {"results": _serialized_rows(rows), "count": len(rows)}


def _tool_query_supplier_tiers(
    db: Session,
    supplier_id: int | None = None,
    limit: int = 20,
    user: dict | None = None,
) -> dict[str, Any]:
    query = db.query(SupplierTier)
    if supplier_id is not None:
        query = query.filter(
            or_(
                SupplierTier.parent_supplier_id == supplier_id,
                SupplierTier.depends_on_supplier_id == supplier_id,
            )
        )
    rows = (
        query.order_by(SupplierTier.created_at.desc())
        .limit(_bounded_limit(limit))
        .all()
    )
    return {"results": _serialized_rows(rows), "count": len(rows)}


def _tool_query_command_center_kpis(
    db: Session, user: dict | None = None
) -> dict[str, Any]:
    # See _serialized_rows: keep router imports out of module initialization.
    from ..routers.commandcenter import get_kpis

    return get_kpis(db)


async def _tool_trigger_supervity_workflow(
    db: Session, reason: str, user: dict | None = None
) -> dict[str, Any]:
    _, _, workflow_id, _ = auto_settings()
    if not workflow_id:
        raise HTTPException(
            status_code=503, detail="AUTO_WORKFLOW_ID is not configured"
        )
    run = await trigger_workflow_run(workflow_id, {})
    await audit.log(
        action="ai_manager.trigger_orchestrator",
        actor=user,
        description=reason,
        resource_type="workflow_run",
        resource_id=run.get("run_id"),
    )
    return run


async def _tool_get_workflow_run_status(
    db: Session, run_id: str, user: dict | None = None
) -> dict[str, Any]:
    return await get_workflow_run_detail(run_id)


TOOL_HANDLERS: dict[str, Callable[..., Any]] = {
    "query_incidents": _tool_query_incidents,
    "query_insights": _tool_query_insights,
    "query_inventory_position": _tool_query_inventory_position,
    "query_workbench_queue": _tool_query_workbench_queue,
    "query_supplier_tiers": _tool_query_supplier_tiers,
    "query_command_center_kpis": _tool_query_command_center_kpis,
    "trigger_supervity_workflow": _tool_trigger_supervity_workflow,
    "get_workflow_run_status": _tool_get_workflow_run_status,
}


def _history_messages(db: Session, thread: ChatThread) -> list[dict[str, Any]]:
    rows = (
        db.query(ChatMessage)
        .filter(ChatMessage.thread_id == thread.id)
        .order_by(ChatMessage.id.asc())
        .all()
    )
    return [
        {
            "role": "assistant" if row.role == "manager" else "user",
            "content": row.content,
        }
        for row in rows
    ]


async def _invoke_tool(
    name: str, arguments: dict[str, Any], db: Session, user: dict
) -> Any:
    handler = TOOL_HANDLERS.get(name)
    if handler is None:
        return {"error": f"Unknown tool: {name}"}
    try:
        if inspect.iscoroutinefunction(handler):
            return await handler(db=db, user=user, **arguments)
        return await run_in_threadpool(handler, db=db, user=user, **arguments)
    except HTTPException as exc:
        return {"error": str(exc.detail), "status_code": exc.status_code}
    except Exception as exc:
        logger.exception("AI Manager tool %s failed", name)
        return {"error": f"Tool {name} failed: {exc}"}


def _assistant_message(message: dict[str, Any]) -> dict[str, Any]:
    return {
        "role": "assistant",
        "content": message.get("content"),
        "tool_calls": message.get("tool_calls", []),
    }


async def run_chat_turn(
    db: Session, thread: ChatThread, user: dict
) -> AsyncIterator[tuple[str, dict[str, Any]]]:
    """Run one bounded DeepSeek turn and yield tool progress plus final text."""
    base_url, api_key, model, timeout = deepseek_settings()
    history = await run_in_threadpool(_history_messages, db, thread)
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        *history,
    ]
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            for _ in range(MAX_TOOL_ITERATIONS):
                response = await client.post(
                    f"{base_url}/chat/completions",
                    headers=headers,
                    json={
                        "model": model,
                        "messages": messages,
                        "tools": TOOLS,
                        "tool_choice": "auto",
                        "temperature": 0.2,
                    },
                )
                payload = await deepseek_json(response)
                try:
                    message = payload["choices"][0]["message"]
                except (KeyError, IndexError, TypeError) as exc:
                    raise HTTPException(
                        status_code=502,
                        detail="DeepSeek API returned an invalid completion",
                    ) from exc
                if not isinstance(message, dict):
                    raise HTTPException(
                        status_code=502,
                        detail="DeepSeek API returned an invalid completion",
                    )

                tool_calls = message.get("tool_calls")
                if not isinstance(tool_calls, list) or not tool_calls:
                    content = message.get("content")
                    answer = (
                        content.strip()
                        if isinstance(content, str) and content.strip()
                        else "I could not produce an answer for that request."
                    )
                    yield "result", {"response": answer, "status": "completed"}
                    return

                messages.append(_assistant_message(message))
                for call in tool_calls:
                    raw_function = (
                        call.get("function", {}) if isinstance(call, dict) else {}
                    )
                    function = raw_function if isinstance(raw_function, dict) else {}
                    name = str(function.get("name") or "unknown_tool")
                    label = TOOL_LABELS.get(name, f"Running {name}")
                    yield "activity-run", {
                        "content": {"stepName": label, "status": "running"}
                    }

                    raw_arguments = function.get("arguments", "{}")
                    try:
                        arguments = json.loads(raw_arguments or "{}")
                        if not isinstance(arguments, dict):
                            raise ValueError("tool arguments must be a JSON object")
                    except (TypeError, ValueError) as exc:
                        result: Any = {"error": f"Invalid tool arguments: {exc}"}
                    else:
                        result = await _invoke_tool(name, arguments, db, user)

                    yield "activity-run", {
                        "content": {"stepName": label, "status": "completed"}
                    }
                    tool_call_id = (
                        str(call.get("id") or "unknown")
                        if isinstance(call, dict)
                        else "unknown"
                    )
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tool_call_id,
                            "content": json.dumps(result, default=str),
                        }
                    )
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach DeepSeek API"
        ) from exc

    yield "result", {
        "response": (
            "I reached the tool-call limit before I could produce a final answer. "
            "Please narrow the request or try again."
        ),
        "status": "completed",
    }
