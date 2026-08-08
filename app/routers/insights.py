"""Operational insights derived from live procurement data."""

from collections import Counter, defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.insights import DisruptionNotice, ResolutionLog, SupplierTier
from ..schemas.insights import InsightListResponse
from ._utils import number

router = APIRouter(prefix="/insights", tags=["Insights"])

FAILED_RESULTS = {"failed", "error", "blocked"}


def _severity_for_count(count: int) -> str:
    if count >= 10:
        return "high"
    if count >= 5:
        return "medium"
    return "info"


@router.get("", response_model=InsightListResponse)
def get_insights(db: Session = Depends(get_db)):
    """Generate repeatable observations without template/demo data."""
    notices = db.query(DisruptionNotice).all()
    supplier_tiers = db.query(SupplierTier).all()
    resolutions = db.query(ResolutionLog).all()
    generated_at = datetime.now(timezone.utc).isoformat()
    insights: list[dict] = []

    notice_types = Counter((row.notice_type or "unknown").lower() for row in notices)
    for notice_type, count in notice_types.most_common(3):
        related = [
            row
            for row in notices
            if (row.notice_type or "unknown").lower() == notice_type
        ]
        scored = [row for row in related if row.confidence is not None]
        average_confidence = (
            sum(number(row.confidence) for row in scored) / len(scored)
            if scored
            else None
        )
        insights.append(
            {
                "id": f"notice-pattern-{notice_type}",
                "category": "disruption_pattern",
                "title": f"{notice_type.replace('_', ' ').title()} pattern",
                "description": (
                    f"{count} disruption notices share this operational pattern."
                ),
                "severity": _severity_for_count(count),
                "confidence": average_confidence,
                "suggested_action": (
                    "Review affected incidents and supplier recovery options."
                ),
                "action_type": "workbench_review",
                "evidence": {"notice_type": notice_type, "notice_count": count},
                "created_at": generated_at,
            }
        )

    dependencies: dict[str, list[SupplierTier]] = defaultdict(list)
    for row in supplier_tiers:
        dependencies[str(row.depends_on_supplier_id)].append(row)
    for supplier_id, rows in sorted(
        dependencies.items(), key=lambda item: len(item[1]), reverse=True
    )[:3]:
        critical_count = sum(
            1 for row in rows if (row.criticality or "").lower() in {"critical", "high"}
        )
        insights.append(
            {
                "id": f"tier-exposure-{supplier_id}",
                "category": "tier_exposure",
                "title": f"Supplier {supplier_id} is a cascade dependency",
                "description": (
                    f"{len(rows)} parent suppliers depend on this lower-tier source."
                ),
                "severity": (
                    "high" if critical_count else _severity_for_count(len(rows))
                ),
                "suggested_action": "Validate alternatives before the next disruption.",
                "action_type": "policy_review",
                "evidence": {
                    "supplier_id": supplier_id,
                    "parent_supplier_count": len(rows),
                    "critical_dependencies": critical_count,
                },
                "created_at": generated_at,
            }
        )

    # incident_ledger carries no status upstream; resolution attempts hold the outcome.
    failed_events = [
        row for row in resolutions if (row.result or "").lower() in FAILED_RESULTS
    ]
    if failed_events:
        affected_incidents = {row.incident_id for row in failed_events}
        insights.append(
            {
                "id": "resolution-failures",
                "category": "agent_reliability",
                "title": "Recovery attempts need review",
                "description": (
                    f"{len(failed_events)} failed resolution attempts affect "
                    f"{len(affected_incidents)} incidents."
                ),
                "severity": "high",
                "suggested_action": (
                    "Inspect the failed tactics and retry recoverable runs."
                ),
                "action_type": "workbench_review",
                "evidence": {
                    "failed_events": len(failed_events),
                    "affected_incidents": len(affected_incidents),
                },
                "created_at": generated_at,
            }
        )

    return {"insights": insights, "count": len(insights)}
