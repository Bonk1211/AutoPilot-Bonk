"""Live command-center KPIs and incident feed."""

from collections import Counter

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.commandcenter import Incident, IncidentLedger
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
    severity_counts = Counter(
        (row.severity or "unknown").lower() for row in open_incidents
    )
    recovery_hours = [
        number(row.time_to_recovery_hours)
        for row in ledger
        if row.time_to_recovery_hours is not None
    ]
    breach_hours = [
        number(row.time_to_breach_hours)
        for row in open_incidents
        if row.time_to_breach_hours is not None
    ]

    return {
        "open_disruptions_by_severity": [
            {"severity": severity, "count": count}
            for severity, count in sorted(severity_counts.items())
        ],
        "open_incidents": len(open_incidents),
        "total_incidents": len(incidents),
        "cost_at_risk_myr": sum(number(row.cost_at_risk_myr) for row in open_incidents),
        "cost_avoided_myr": sum(number(row.cost_avoided_myr) for row in ledger),
        "avg_time_to_recovery_hours": (
            sum(recovery_hours) / len(recovery_hours) if recovery_hours else None
        ),
        "customer_orders_exposed": sum(
            row.customer_orders_exposed or 0 for row in open_incidents
        ),
        "contested_resources": sum(
            row.contested_resources or 0 for row in open_incidents
        ),
        "next_breach_hours": min(breach_hours) if breach_hours else None,
        "inventory_by_node": [],
    }


@router.get("/incidents", response_model=IncidentListResponse)
def list_incidents(
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
):
    """Return the most recently updated live incidents."""
    incidents = (
        db.query(Incident)
        .order_by(Incident.updated_at.desc(), Incident.created_at.desc())
        .limit(limit)
        .all()
    )
    return {
        "incidents": [model_to_dict(row) for row in incidents],
        "count": len(incidents),
    }
