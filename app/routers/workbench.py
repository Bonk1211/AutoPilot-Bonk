"""Human escalation queue and resolution endpoints."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.workbench import DecisionMemory, EscalationQueue
from ..schemas.workbench import (
    WorkbenchQueueResponse,
    WorkbenchResolution,
    WorkbenchResolutionResponse,
)
from ..security import get_current_user
from ..services.audit import audit
from ._utils import model_to_dict

router = APIRouter(prefix="/workbench", tags=["Workbench"])

OPEN_QUEUE_STATUSES = {"pending", "pending_approval", "escalated", "awaiting_review"}


@router.get("/queue", response_model=WorkbenchQueueResponse)
def list_queue(
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Return unresolved escalation packages, oldest first."""
    queue = (
        db.query(EscalationQueue)
        .filter(func.lower(EscalationQueue.status).in_(OPEN_QUEUE_STATUSES))
        .order_by(EscalationQueue.created_at.asc())
        .limit(limit)
        .all()
    )
    return {"queue": [model_to_dict(row) for row in queue], "count": len(queue)}


@router.post("/{id}/resolve", response_model=WorkbenchResolutionResponse)
async def resolve_queue_item(
    id: str,
    resolution: WorkbenchResolution,
    request: Request,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    """Persist a human decision and close the corresponding queue item."""
    item = (
        db.query(EscalationQueue)
        .filter(EscalationQueue.id == id)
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
    memory = DecisionMemory(
        incident_id=item.incident_id,
        escalation_id=item.id,
        decision=decision,
        selected_option_id=resolution.selected_option_id,
        modification=resolution.modification,
        notes=resolution.notes,
        decided_by=decided_by,
        context=resolution.context,
    )
    item.status = "resolved"
    item.resolution = decision
    item.selected_option_id = resolution.selected_option_id
    item.resolution_notes = resolution.notes or resolution.modification
    item.resolved_at = datetime.now(timezone.utc)
    db.add(memory)
    db.commit()

    await audit.log(
        action="workbench.resolve",
        description=f"Resolved escalation {item.id} with decision {decision}",
        actor=user,
        category="data",
        resource_type="escalation_queue",
        resource_id=item.id,
        metadata={
            "incident_id": item.incident_id,
            "decision": decision,
            "selected_option_id": resolution.selected_option_id,
        },
        request=request,
    )
    return {
        "id": item.id,
        "incident_id": item.incident_id,
        "status": item.status,
        "decision": decision,
    }
