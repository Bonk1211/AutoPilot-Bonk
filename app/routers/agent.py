"""Backend proxy connecting the Command Center to Supervity Auto."""

import asyncio
import json
import os
import re
from html.parser import HTMLParser
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.commandcenter import Incident
from ..schemas.agent import (
    AgentActivityResponse,
    AgentTriggerRequest,
    AgentTriggerResponse,
)
from ._utils import model_to_dict

router = APIRouter(prefix="/agent", tags=["Agent"])

# Checked in order when turning a step's structured output into a sentence.
SUMMARY_KEYS = (
    "triage_summary",
    "summary",
    "message",
    "description",
    "response",
    "reason",
    "ambiguity_reason",
    "recommendation",
    "result",
)


def _auto_settings() -> tuple[str, str, str | None, str | None]:
    api_key = os.getenv("AUTO_API_KEY")
    workflow_id = os.getenv("AUTO_WORKFLOW_ID")
    active_org = os.getenv("AUTO_ACTIVE_ORG") or os.getenv("AUTO_ORG_KEY")
    base_url = os.getenv("AUTO_API_URL", "https://auto.supervity.ai").rstrip("/")
    if not api_key:
        raise HTTPException(status_code=503, detail="AUTO_API_KEY is not configured")
    return base_url, api_key, workflow_id, active_org


def _auto_headers(api_key: str, active_org: str | None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {api_key}", "x-source": "external"}
    if active_org:
        headers["x-active-org"] = active_org
    timezone_name = os.getenv("AUTO_USER_TIMEZONE")
    if timezone_name:
        headers["x-user-timezone"] = timezone_name
    return headers


def _form_value(value: Any) -> str:
    """Render a Python value the way the Auto multipart API expects it."""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


async def _declared_inputs(
    client: httpx.AsyncClient, base_url: str, headers: dict[str, str], workflow_id: str
) -> list[dict[str, Any]]:
    """Read the workflow's own input definitions so defaults never go stale."""
    response = await client.get(
        f"{base_url}/api/v1/workflows/{workflow_id}", headers=headers
    )
    payload = await _auto_json(response)
    definition = payload.get("workflow") if isinstance(payload, dict) else None
    inputs = definition.get("inputs") if isinstance(definition, dict) else None
    return [entry for entry in inputs if isinstance(entry, dict)] if inputs else []


async def _execution_fields(
    client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    workflow_id: str,
    overrides: dict[str, Any],
) -> list[tuple[str, tuple[None, str]]]:
    """Build one execution request from published inputs and caller overrides."""
    declared = await _declared_inputs(client, base_url, headers, workflow_id)
    fields: list[tuple[str, tuple[None, str]]] = [("workflowId", (None, workflow_id))]
    for spec in declared:
        name = spec.get("name")
        if not name:
            continue
        if name in overrides:
            value = overrides[name]
        elif spec.get("value") is not None:
            value = spec.get("value")
        else:
            value = spec.get("default")
        if value is not None:
            fields.append((f"inputs[{name}]", (None, _form_value(value))))
    return fields


async def _auto_json(response: httpx.Response) -> Any:
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Auto Workflow API returned HTTP {exc.response.status_code}",
        ) from exc
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="Auto Workflow API returned invalid JSON"
        ) from exc


@router.post("/trigger", response_model=AgentTriggerResponse)
async def trigger_agent(trigger: AgentTriggerRequest):
    """Trigger the configured Auto orchestration through its Workflow Runs API.

    Orchestrator V2 declares only structured inputs (thresholds, channel, depths)
    and takes no free-text field, so `message`/`prompt` are recorded by the caller
    but not forwarded; the workflow reads its own sources when it runs.
    """
    base_url, api_key, configured_workflow_id, active_org = _auto_settings()
    workflow_id = trigger.workflow_id or configured_workflow_id
    if not workflow_id:
        raise HTTPException(
            status_code=503, detail="AUTO_WORKFLOW_ID is not configured"
        )

    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    headers = _auto_headers(api_key, active_org)
    overrides = dict(trigger.inputs)
    run: dict[str, Any] = {}

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            fields = await _execution_fields(
                client, base_url, headers, workflow_id, overrides
            )

            async with client.stream(
                "POST",
                f"{base_url}/api/v1/workflow-runs/execute/stream",
                headers=headers,
                files=fields,
            ) as response:
                if response.status_code >= 400:
                    await response.aread()
                    raise HTTPException(
                        status_code=502,
                        detail=(
                            f"Auto Workflow API returned HTTP {response.status_code}"
                        ),
                    )
                # The run continues server-side, so stop reading as soon as it is
                # registered instead of holding the request open for the whole run.
                event = ""
                async for line in response.aiter_lines():
                    if line.startswith("event:"):
                        event = line.split(":", 1)[1].strip()
                    elif line.startswith("data:") and event == "workflow-run":
                        try:
                            payload = json.loads(line.split(":", 1)[1].strip())
                        except ValueError:
                            continue
                        content = payload.get("content")
                        run = content if isinstance(content, dict) else payload
                        break
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    run_id = run.get("workflowRunId") or run.get("id")
    status = run.get("status") or "accepted"
    return {
        **run,
        "run_id": str(run_id) if run_id is not None else None,
        "status": str(status),
        "response": (
            f"Auto orchestration {run_id or ''} started with status {status}."
        ).strip(),
    }


def _sse_event(event: str, payload: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, default=str)}\n\n"


HUMAN_REVIEW_EVENTS = {
    "humanreview",
    "humanreviewrequired",
    "humaninputrequired",
    "userform",
    "userformrequired",
}
HUMAN_REVIEW_STATUSES = {
    "awaitinghumaninput",
    "awaitinghumanreview",
    "humaninputrequired",
    "humanreview",
    "humanreviewrequired",
    "needshumanreview",
    "pausedforhumaninput",
    "pausedforhumanreview",
    "pendinghumaninput",
    "pendinghumanreview",
    "requireshumaninput",
    "requireshumanreview",
    "waitingforhumaninput",
    "waitingforhumanreview",
}
HUMAN_REVIEW_FLAGS = {
    "escalatetohuman",
    "handofftohuman",
    "humaninputrequired",
    "humanreviewrequired",
    "needshumanreview",
    "requirehumanreview",
    "requireshumanreview",
    "routetohuman",
}
HUMAN_REVIEW_FORM_IDS = {
    "formid",
    "reviewformid",
    "userformid",
}
HUMAN_REVIEW_STEP_TEXT = (
    "human approval",
    "human feedback",
    "human review",
    "manual review",
    "user form",
)
HUMAN_REVIEW_WAITING_STATUSES = {
    "awaitingreview",
    "pending",
    "pendingapproval",
    "paused",
    "running",
    "waiting",
}
COMPLETED_STATUSES = {"complete", "completed", "resolved", "success", "succeeded"}
HUMAN_REVIEW_TEXT = (
    "awaiting human input",
    "awaiting human review",
    "human input required",
    "human review required",
    "needs human review",
    "paused for human",
    "returned to human",
    "waiting for human input",
    "waiting for human review",
)


def _normalised_token(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def _payload_records(value: Any):
    """Visit nested Auto payloads, including JSON encoded activity outputs."""
    if isinstance(value, dict):
        yield value
        for nested in value.values():
            yield from _payload_records(nested)
    elif isinstance(value, list):
        for nested in value:
            yield from _payload_records(nested)
    elif isinstance(value, str) and value.lstrip().startswith(("{", "[")):
        try:
            decoded = json.loads(value)
        except (TypeError, ValueError):
            return
        yield from _payload_records(decoded)


def _first_payload_value(payload: Any, keys: set[str]) -> Any:
    for record in _payload_records(payload):
        for key, value in record.items():
            if _normalised_token(key) in keys and value not in (None, ""):
                return value
    return None


def _truthy_handoff(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    return _normalised_token(value) in {
        "1",
        "human",
        "humanreview",
        "required",
        "true",
        "yes",
    }


def _human_review_handoff(
    event: str, payload: dict[str, Any]
) -> dict[str, Any] | None:
    """Turn Auto's paused review variants into one terminal chat handoff."""
    event_token = _normalised_token(event)
    primary_status = _first_payload_value(payload, {"state", "status"})
    primary_status_token = _normalised_token(primary_status or "")
    detected = (
        event_token in HUMAN_REVIEW_EVENTS
        and primary_status_token not in COMPLETED_STATUSES
    )
    form_id = _first_payload_value(payload, HUMAN_REVIEW_FORM_IDS)

    for record in _payload_records(payload):
        normalised = {_normalised_token(key): value for key, value in record.items()}
        step_name = str(
            normalised.get("workflowstepname")
            or normalised.get("stepname")
            or normalised.get("activityname")
            or ""
        ).lower()
        step_status = _normalised_token(
            normalised.get("status") or normalised.get("state") or ""
        )
        if any(phrase in step_name for phrase in HUMAN_REVIEW_STEP_TEXT) and (
            not step_status or step_status in HUMAN_REVIEW_WAITING_STATUSES
        ):
            detected = True
        for key, value in record.items():
            key_token = _normalised_token(key)
            value_token = _normalised_token(value)
            if key_token in HUMAN_REVIEW_FLAGS and _truthy_handoff(value):
                detected = True
            if key_token in {"status", "state", "decision", "route"} and (
                value_token in HUMAN_REVIEW_STATUSES
            ):
                detected = True
            if key_token in {
                "description",
                "message",
                "reason",
                "summary",
                "workflowstepdescription",
            }:
                text = str(value).lower()
                if any(phrase in text for phrase in HUMAN_REVIEW_TEXT):
                    detected = True

    # A user/review form ID is an explicit signal that Auto has yielded control,
    # even when the enclosing workflow run still reports itself as "running".
    if form_id is not None and primary_status_token not in COMPLETED_STATUSES:
        detected = True
    if not detected:
        return None

    run_id = _first_payload_value(payload, {"runid", "workflowrunid"})
    reason = _first_payload_value(
        payload,
        {
            "reason",
            "workflowstepdescription",
        },
    )
    content: dict[str, Any] = {"status": "human_review_required"}
    if run_id is not None:
        content["workflowRunId"] = str(run_id)
    if form_id is not None:
        content["reviewFormId"] = str(form_id)

    handoff: dict[str, Any] = {
        "status": "human_review_required",
        "message": (
            "Human review required. The orchestrator paused and returned this "
            "decision to a reviewer. Open Workbench to continue."
        ),
        "sourceEvent": event,
        "content": content,
    }
    if reason is not None:
        handoff["reason"] = _shorten(str(reason))
    return handoff


def _auto_sse_block(block: list[str]) -> tuple[str, dict[str, Any] | None]:
    event = "message"
    data: list[str] = []
    for line in block:
        if line.startswith("event:"):
            event = line.split(":", 1)[1].strip()
        elif line.startswith("data:"):
            data.append(line.split(":", 1)[1].lstrip())
    if not data:
        return event, None
    try:
        payload = json.loads("\n".join(data))
    except ValueError:
        return event, None
    return event, payload if isinstance(payload, dict) else None


@router.post("/trigger/stream")
async def stream_agent(trigger: AgentTriggerRequest):
    """Proxy the complete Auto execution stream to the AI Manager chat."""
    base_url, api_key, configured_workflow_id, active_org = _auto_settings()
    workflow_id = trigger.workflow_id or configured_workflow_id
    if not workflow_id:
        raise HTTPException(
            status_code=503, detail="AUTO_WORKFLOW_ID is not configured"
        )

    headers = _auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_STREAM_TIMEOUT_SECONDS", "900"))
    overrides = dict(trigger.inputs)

    async def events():
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                fields = await _execution_fields(
                    client, base_url, headers, workflow_id, overrides
                )
                yield _sse_event(
                    "connected",
                    {"status": "connecting", "workflowId": workflow_id},
                )
                async with client.stream(
                    "POST",
                    f"{base_url}/api/v1/workflow-runs/execute/stream",
                    headers=headers,
                    files=fields,
                ) as response:
                    if response.status_code >= 400:
                        await response.aread()
                        yield _sse_event(
                            "error",
                            {
                                "error": (
                                    "Auto Workflow API returned HTTP "
                                    f"{response.status_code}"
                                )
                            },
                        )
                        return

                    # Buffer one SSE event at a time so a paused human-review
                    # state can terminate the browser stream instead of leaving
                    # the chat attached to Auto's still-open workflow request.
                    block: list[str] = []
                    async for line in response.aiter_lines():
                        if line:
                            block.append(line)
                            continue
                        if not block:
                            continue
                        event, payload = _auto_sse_block(block)
                        if payload is not None:
                            handoff = _human_review_handoff(event, payload)
                            if handoff is not None:
                                yield _sse_event("human-review", handoff)
                                return
                        yield "\n".join(block) + "\n\n"
                        block = []

                    if block:
                        event, payload = _auto_sse_block(block)
                        if payload is not None:
                            handoff = _human_review_handoff(event, payload)
                            if handoff is not None:
                                yield _sse_event("human-review", handoff)
                                return
                        yield "\n".join(block) + "\n\n"
        except httpx.RequestError:
            yield _sse_event("error", {"error": "Unable to reach Auto Workflow API"})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


class _TextExtractor(HTMLParser):
    """Collect visible text from the small HTML cards Auto returns."""

    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        text = data.strip()
        if text:
            self.parts.append(text)


def _html_to_text(markup: str) -> str:
    extractor = _TextExtractor()
    extractor.feed(markup)
    return " ".join(extractor.parts)


NON_INFORMATIVE = {"", "true", "false", "none", "null", "n/a", "nan"}


def _is_informative(text: str) -> bool:
    """A lone boolean or number tells the reader nothing without its label."""
    stripped = text.strip()
    if stripped.lower() in NON_INFORMATIVE:
        return False
    try:
        float(stripped)
    except ValueError:
        return True
    return False


def _shorten(text: str, limit: int = 400) -> str:
    collapsed = " ".join(text.split())
    return collapsed if len(collapsed) <= limit else f"{collapsed[: limit - 1]}…"


def _readable(value: Any) -> str:
    """Pull the most human-readable sentence out of a step's output payload."""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        return "; ".join(part for part in (_readable(item) for item in value) if part)
    if not isinstance(value, dict):
        # A bare boolean or number says nothing without the label it belongs to;
        # let the caller fall back to the step's status instead.
        return ""

    for key in SUMMARY_KEYS:
        candidate = value.get(key)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    for nested in value.values():
        if isinstance(nested, dict):
            found = _readable(nested)
            if found:
                return found
    return ", ".join(
        f"{key.replace('_', ' ')}: {item}"
        for key, item in value.items()
        if isinstance(item, (str, int, float, bool)) and str(item).strip()
    )


def _activity_message(activity: dict[str, Any]) -> str:
    """Describe a workflow step in prose rather than dumping its raw payload."""
    step_name = activity.get("stepName") or "Workflow step"
    status = activity.get("status") or "running"
    outputs = activity.get("outputs")
    if not isinstance(outputs, dict):
        return f"{step_name} is {status}."

    error = str(outputs.get("error") or "").strip()
    if error:
        return f"{step_name} failed: {_shorten(error)}"

    output = outputs.get("output")
    if isinstance(output, str) and output.strip():
        try:
            summary = _readable(json.loads(output))
        except ValueError:
            summary = output.strip()
    else:
        summary = _readable(output)

    if not _is_informative(summary):
        display = outputs.get("displayData")
        summary = (
            _html_to_text(str(display.get("html") or ""))
            if isinstance(display, dict)
            else ""
        )

    return (
        f"{step_name}: {_shorten(summary)}"
        if _is_informative(summary)
        else f"{step_name} is {status}."
    )


@router.get("/activity", response_model=AgentActivityResponse)
async def get_agent_activity(
    limit: int = Query(10, ge=1, le=50),
    db: Session = Depends(get_db),
):
    """Read current Auto workflow and step activity, enriched with live incidents."""
    base_url, api_key, workflow_id, active_org = _auto_settings()
    params: dict[str, Any] = {"page": 1, "limit": limit}
    if workflow_id:
        params["workflowId"] = workflow_id
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    headers = _auto_headers(api_key, active_org)

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            list_response = await client.get(
                f"{base_url}/api/v1/workflow-runs", headers=headers, params=params
            )
            list_payload = await _auto_json(list_response)
            raw_runs = (
                list_payload.get("workflowRuns", [])
                if isinstance(list_payload, dict)
                else []
            )
            runs = raw_runs if isinstance(raw_runs, list) else []
            details = await asyncio.gather(
                *[
                    client.get(
                        f"{base_url}/api/v1/workflow-runs/{run['id']}", headers=headers
                    )
                    for run in runs[:5]
                    if isinstance(run, dict) and run.get("id")
                ]
            )
            detail_payloads = [await _auto_json(response) for response in details]
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    activity: list[dict[str, Any]] = []
    for detail in detail_payloads:
        if not isinstance(detail, dict):
            continue
        run_id = detail.get("id")
        raw_steps = detail.get("activityRuns", [])
        steps = raw_steps if isinstance(raw_steps, list) else []
        for step in steps:
            if not isinstance(step, dict):
                continue
            activity.append(
                {
                    "id": step.get("id"),
                    "run_id": run_id,
                    "agent_name": step.get("stepName") or "Auto operator",
                    "phase": "operator",
                    "status": step.get("status") or "running",
                    "message": _activity_message(step),
                    "timestamp": step.get("updatedAt") or step.get("createdAt"),
                }
            )
    if not activity:
        activity = [
            {
                "id": run.get("id"),
                "run_id": run.get("id"),
                "agent_name": run.get("workflowName") or "Orchestrator",
                "phase": "orchestration",
                "status": run.get("status") or "running",
                "message": f"Workflow run is {run.get('status', 'running')}.",
                "timestamp": run.get("updatedAt") or run.get("createdAt"),
            }
            for run in runs
            if isinstance(run, dict)
        ]

    incidents = (
        db.query(Incident)
        .order_by(Incident.updated_at.desc(), Incident.received_at.desc())
        .limit(limit)
        .all()
    )
    return {
        "activity": activity,
        "runs": runs,
        "incidents": [model_to_dict(row) for row in incidents],
    }
