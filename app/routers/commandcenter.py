"""Live command-center KPIs and incident feed."""

from collections import Counter

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.commandcenter import (
    CustomerImpact,
    Incident,
    IncidentLedger,
    InventoryPosition,
    ResourceReservation,
)
from ..models.insights import DisruptionNotice
from ..schemas.commandcenter import CommandCenterKpis, IncidentListResponse
from ._utils import model_to_dict, number

router = APIRouter(prefix="/command-center", tags=["Command Center"])

TERMINAL_STATUSES = {"closed", "completed", "resolved", "cancelled"}


@router.get("/kpis", response_model=CommandCenterKpis)
def get_kpis(db: Session = Depends(get_db)):
    """Calculate current operational KPIs from the shared system of record."""
    incidents = db.query(Incident).all()
    ledger = db.query(IncidentLedger).all()
    open_incidents = [
        row
        for row in incidents
        if (row.status or "open").lower() not in TERMINAL_STATUSES
    ]
    open_ids = [row.incident_id for row in open_incidents if row.incident_id]

    # Severity is carried by the originating notice, not the incident row.
    severity_by_notice = dict(
        db.query(DisruptionNotice.notice_id, DisruptionNotice.severity).all()
    )
    severity_counts = Counter(
        (severity_by_notice.get(row.notice_id) or "unknown").lower()
        for row in open_incidents
    )

    recovery_hours = [
        number(row.time_to_recovery_min) / 60
        for row in ledger
        if row.time_to_recovery_min is not None
    ]

    customer_orders_exposed = 0
    contested_resources = 0
    if open_ids:
        customer_orders_exposed = (
            db.query(func.count(func.distinct(CustomerImpact.customer_order_id)))
            .filter(CustomerImpact.incident_id.in_(open_ids))
            .scalar()
            or 0
        )
        contested_resources = (
            db.query(func.count(ResourceReservation.id))
            .filter(ResourceReservation.incident_id.in_(open_ids))
            .scalar()
            or 0
        )

    inventory_by_node = [
        {
            "location": location,
            "on_hand_qty": int(on_hand or 0),
            "committed_qty": int(committed or 0),
        }
        for location, on_hand, committed in (
            db.query(
                InventoryPosition.location,
                func.sum(InventoryPosition.on_hand_qty),
                func.sum(InventoryPosition.committed_qty),
            )
            .group_by(InventoryPosition.location)
            .order_by(InventoryPosition.location)
            .all()
        )
    ]

    return {
        "open_disruptions_by_severity": [
            {"severity": severity, "count": count}
            for severity, count in sorted(severity_counts.items())
        ],
        "open_incidents": len(open_incidents),
        "total_incidents": len(incidents),
        "cost_at_risk_myr": sum(number(row.exposure_myr) for row in open_incidents),
        "cost_avoided_myr": sum(number(row.cost_avoided_myr) for row in ledger),
        "avg_time_to_recovery_hours": (
            sum(recovery_hours) / len(recovery_hours) if recovery_hours else None
        ),
        "customer_orders_exposed": customer_orders_exposed,
        "contested_resources": contested_resources,
        # No breach-deadline column exists upstream yet, so this stays unset.
        "next_breach_hours": None,
        "inventory_by_node": inventory_by_node,
    }


@router.get("/incidents", response_model=IncidentListResponse)
def list_incidents(
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Return the most recently updated live incidents."""
    incidents = (
        db.query(Incident)
        .order_by(Incident.updated_at.desc(), Incident.received_at.desc())
        .limit(limit)
        .all()
    )
    return {
        "incidents": [model_to_dict(row) for row in incidents],
        "count": len(incidents),
    }
