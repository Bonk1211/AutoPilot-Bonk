"""Backend proxy connecting the Command Center to Supervity Auto."""

import asyncio
import json
import os
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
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
    return headers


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
    """Trigger the configured Auto orchestration through its Workflow Runs API."""
    base_url, api_key, configured_workflow_id, active_org = _auto_settings()
    workflow_id = trigger.workflow_id or configured_workflow_id
    if not workflow_id:
        raise HTTPException(
            status_code=503, detail="AUTO_WORKFLOW_ID is not configured"
        )

    prompt = trigger.message or trigger.prompt
    inputs = {
        "message": prompt,
        "prompt": prompt,
        "source": trigger.source,
        "context": trigger.context,
    }
    multipart = {
        "workflowId": (None, workflow_id),
        "inputs": (None, json.dumps(inputs)),
        "envs": (None, "{}"),
    }
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(
                f"{base_url}/api/v1/workflow-runs/execute",
                headers=_auto_headers(api_key, active_org),
                files=multipart,
            )
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    payload = await _auto_json(response)
    root = payload if isinstance(payload, dict) else {}
    run = root.get("workflowRun") if isinstance(root.get("workflowRun"), dict) else root
    run_id = run.get("id") or run.get("workflowRunId") or root.get("run_id")
    status = run.get("status") or ("completed" if root.get("success") else "accepted")
    result = dict(root)
    fallback_message = (
        f"Auto orchestration {run_id or ''} finished with status {status}."
    )
    result.update(
        {
            "run_id": str(run_id) if run_id is not None else None,
            "status": str(status),
            "response": root.get("response")
            or root.get("message")
            or fallback_message.strip(),
        }
    )
    return result


def _activity_message(activity: dict[str, Any]) -> str:
    outputs = activity.get("outputs")
    if outputs in (None, {}, []):
        step_name = activity.get("stepName") or "Workflow step"
        return f"{step_name} is {activity.get('status', 'running')}."
    rendered = json.dumps(outputs, default=str, separators=(",", ":"))
    return rendered if len(rendered) <= 500 else f"{rendered[:497]}..."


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
