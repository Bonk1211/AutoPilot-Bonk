"""Human escalation queue and resolution endpoints."""

import json
import os
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.workbench import DecisionMemory, EscalationQueue
from ..schemas.workbench import (
    WorkbenchAuditResponse,
    WorkbenchFormResponse,
    WorkbenchQueueResponse,
    WorkbenchResolution,
    WorkbenchResolutionResponse,
)
from ..security import get_current_user
from ..services.audit import audit
from ..services.supervity import (
    auto_is_configured,
    get_user_form_html,
    get_workflow_run_detail,
    list_user_forms,
    referenced_run_ids,
    workflow_run_details_for_case,
)
from ._utils import model_to_dict
from .agent import _activity_message

router = APIRouter(prefix="/workbench", tags=["Workbench"])

OPEN_QUEUE_STATUSES = {"pending", "pending_approval", "escalated", "awaiting_review"}
SUPERVITY_ITEM_PREFIX = "supervity:"


@router.get("/queue", response_model=WorkbenchQueueResponse)
async def list_queue(
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Return local exceptions and live Supervity human-review forms."""
    local_rows = (
        db.query(EscalationQueue)
        .filter(func.lower(EscalationQueue.status).in_(OPEN_QUEUE_STATUSES))
        .order_by(EscalationQueue.created_at.asc())
        .limit(limit)
        .all()
    )
    local_items = [{**model_to_dict(row), "source": "local"} for row in local_rows]
    remote_items: list[dict[str, Any]] = []
    warning: str | None = None

    supervity_enabled = os.getenv("AUTO_WORKBENCH_SUPERVITY_ENABLED", "true").lower()
    if auto_is_configured() and supervity_enabled not in {"false", "0", "no"}:
        try:
            forms = await list_user_forms(status="pending", limit=min(limit, 100))
            local_run_ids = {
                run_id
                for row in local_rows
                for run_id in referenced_run_ids(
                    {
                        "package": row.package,
                        "candidates": row.candidates,
                        "options": row.options,
                        "predicted_choice": row.predicted_choice,
                    }
                )
            }
            remote_items = [
                _supervity_queue_item(form)
                for form in forms
                if str(form.get("workflowRunId") or "") not in local_run_ids
            ]
        except HTTPException as exc:
            warning = f"Supervity reviews unavailable: {exc.detail}"

    queue = sorted(
        [*local_items, *remote_items],
        key=lambda item: str(item.get("created_at") or item.get("createdAt") or ""),
    )[:limit]
    return {
        "queue": queue,
        "count": len(queue),
        "local_count": len(local_items),
        "supervity_count": len(remote_items),
        "warning": warning,
    }


def _supervity_queue_item(form: dict[str, Any]) -> dict[str, Any]:
    form_id = str(form.get("id") or "unknown")
    run_id = str(form.get("workflowRunId") or "")
    workflow_name = str(form.get("workflowName") or "Supervity workflow")
    step_name = str(form.get("workflowStepName") or "Human review")
    return {
        "id": f"{SUPERVITY_ITEM_PREFIX}{form_id}",
        "source": "supervity",
        "external_form_id": form_id,
        "incident_id": str(form.get("incidentId") or f"AUTO-{run_id[:8].upper()}"),
        "title": step_name,
        "summary": str(
            form.get("workflowStepDescription")
            or form.get("workflowDescription")
            or "Complete the pending Supervity human-review form."
        ),
        "severity": "high",
        "reason": f"Pending human review in {workflow_name}",
        "status": str(form.get("status") or "pending"),
        "created_at": form.get("createdAt"),
        "updated_at": form.get("updatedAt"),
        "package": {
            "source": "supervity",
            "form_id": form_id,
            "workflow_id": form.get("workflowId"),
            "workflow_name": workflow_name,
            "workflow_run_id": run_id,
            "activity_run_id": form.get("activityRunId"),
        },
        "candidates": [],
        "options": [],
        "predicted_choice": None,
    }


def _supervity_form_id(item_id: str) -> str | None:
    if item_id.startswith(SUPERVITY_ITEM_PREFIX):
        return item_id.removeprefix(SUPERVITY_ITEM_PREFIX)
    return None


def _local_item_id(item_id: str) -> int:
    try:
        return int(item_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail="Workbench item not found") from exc


def _audit_output(step: dict[str, Any]) -> Any:
    outputs = step.get("outputs")
    if not isinstance(outputs, dict):
        return None
    output = outputs.get("output")
    if isinstance(output, str):
        try:
            return json.loads(output)
        except ValueError:
            return output
    if output is not None:
        return output
    if outputs.get("error"):
        return {"error": outputs["error"]}
    return None


def _audit_response(
    incident_id: str,
    details: list[dict[str, Any]],
    review_form: dict[str, Any] | None = None,
) -> dict[str, Any]:
    runs: list[dict[str, Any]] = []
    events: list[dict[str, Any]] = []

    for run in details:
        run_id = str(run.get("id") or run.get("workflowRunId") or "unknown")
        workflow_name = str(run.get("workflowName") or "Auto workflow")
        runs.append(
            {
                "id": run_id,
                "workflow_id": run.get("workflowId"),
                "workflow_name": workflow_name,
                "status": str(run.get("status") or "unknown"),
                "created_at": run.get("createdAt"),
                "updated_at": run.get("updatedAt"),
            }
        )
        events.append(
            {
                "id": f"{run_id}-workflow",
                "run_id": run_id,
                "workflow_name": workflow_name,
                "step_name": workflow_name,
                "phase": "workflow",
                "status": str(run.get("status") or "unknown"),
                "message": f"Workflow run is {run.get('status') or 'unknown'}.",
                "created_at": run.get("createdAt"),
                "updated_at": run.get("updatedAt"),
            }
        )

        raw_steps = run.get("activityRuns")
        steps = raw_steps if isinstance(raw_steps, list) else []
        for index, raw_step in enumerate(steps):
            if not isinstance(raw_step, dict):
                continue
            events.append(
                {
                    "id": str(raw_step.get("id") or f"{run_id}-step-{index}"),
                    "run_id": run_id,
                    "workflow_name": workflow_name,
                    "step_id": (
                        str(raw_step["stepId"])
                        if raw_step.get("stepId") is not None
                        else None
                    ),
                    "step_name": str(
                        raw_step.get("stepName") or f"Workflow step {index + 1}"
                    ),
                    "phase": "operator",
                    "status": str(raw_step.get("status") or "unknown"),
                    "attempt": raw_step.get("attempt"),
                    "message": _activity_message(raw_step),
                    "output": _audit_output(raw_step),
                    "created_at": raw_step.get("createdAt"),
                    "updated_at": raw_step.get("updatedAt"),
                }
            )

    if review_form:
        review_run_id = str(review_form.get("workflowRunId") or "unknown")
        events.append(
            {
                "id": str(review_form.get("activityRunId") or review_form.get("id")),
                "run_id": review_run_id,
                "workflow_name": review_form.get("workflowName"),
                "step_id": None,
                "step_name": str(review_form.get("workflowStepName") or "Human review"),
                "phase": "human_review",
                "status": str(review_form.get("status") or "pending"),
                "message": str(
                    review_form.get("workflowStepDescription")
                    or "Workflow paused and is waiting for human input."
                ),
                "created_at": review_form.get("createdAt"),
                "updated_at": review_form.get("updatedAt"),
            }
        )

    events.sort(key=lambda event: str(event.get("created_at") or ""))
    return {
        "incident_id": incident_id,
        "runs": runs,
        "events": events,
        "matched": bool(details or review_form),
    }


async def _pending_supervity_form(form_id: str) -> dict[str, Any]:
    forms = await list_user_forms(status="pending", limit=100)
    form = next((item for item in forms if str(item.get("id")) == form_id), None)
    if form is None:
        raise HTTPException(
            status_code=404, detail="Pending Supervity review not found"
        )
    return form


@router.get("/{id}/audit", response_model=WorkbenchAuditResponse)
async def get_queue_item_audit(
    id: str,
    scan_limit: int = Query(20, ge=1, le=50),
    db: Session = Depends(get_db),
):
    """Match a local or Supervity review to its workflow execution trace."""
    form_id = _supervity_form_id(id)
    if form_id:
        form = await _pending_supervity_form(form_id)
        run_id = str(form.get("workflowRunId") or "")
        details = [await get_workflow_run_detail(run_id)] if run_id else []
        incident_id = str(form.get("incidentId") or f"AUTO-{run_id[:8].upper()}")
        return _audit_response(incident_id, details, review_form=form)

    local_id = _local_item_id(id)
    item = db.query(EscalationQueue).filter(EscalationQueue.id == local_id).first()
    if item is None:
        raise HTTPException(status_code=404, detail="Workbench item not found")

    queue_context = {
        "package": item.package,
        "candidates": item.candidates,
        "options": item.options,
        "predicted_choice": item.predicted_choice,
    }
    details = await workflow_run_details_for_case(
        str(item.incident_id), queue_context, scan_limit=scan_limit
    )
    return _audit_response(str(item.incident_id), details)


@router.get("/{id}/form", response_model=WorkbenchFormResponse)
async def get_queue_item_form(id: str):
    """Return the native form HTML for a pending Supervity review."""
    form_id = _supervity_form_id(id)
    if not form_id:
        raise HTTPException(status_code=404, detail="Workbench form not found")
    await _pending_supervity_form(form_id)
    return {"form_id": form_id, "html": await get_user_form_html(form_id)}


@router.post("/{id}/resolve", response_model=WorkbenchResolutionResponse)
async def resolve_queue_item(
    id: str,
    resolution: WorkbenchResolution,
    request: Request,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    """Persist a human decision and close the corresponding queue item."""
    if _supervity_form_id(id):
        raise HTTPException(
            status_code=409,
            detail="Use the embedded Supervity review form to resolve this item",
        )
    local_id = _local_item_id(id)
    item = (
        db.query(EscalationQueue)
        .filter(EscalationQueue.id == local_id)
        .with_for_update()
        .first()
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Workbench item not found")
    if (item.status or "pending").lower() not in OPEN_QUEUE_STATUSES:
        raise HTTPException(
            status_code=409, detail="Workbench item is already resolved"
        )

    decision = resolution.resolution or resolution.decision
    decided_by = user.get("email") or user.get("preferred_username") or user.get("sub")
    # decision_memory has no actor column upstream; the audit log below keeps that trail.
    memory = DecisionMemory(
        incident_id=item.incident_id,
        options_offered=item.options,
        choice=decision,
        note=resolution.notes or resolution.modification,
        outcome=resolution.selected_option_id,
        decided_at=datetime.now(timezone.utc),
    )
    item.status = "resolved"
    item.resolved_at = datetime.now(timezone.utc)
    db.add(memory)
    db.commit()

    await audit.log(
        action="workbench.resolve",
        description=f"Resolved escalation {item.id} with decision {decision}",
        actor=user,
        category="data",
        resource_type="escalation_queue",
        resource_id=str(item.id),
        metadata={
            "incident_id": item.incident_id,
            "decision": decision,
            "selected_option_id": resolution.selected_option_id,
            "decided_by": decided_by,
        },
        request=request,
    )
    return {
        "id": item.id,
        "incident_id": item.incident_id,
        "status": item.status,
        "decision": decision,
    }
