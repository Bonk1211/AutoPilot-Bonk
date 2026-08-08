"""Seeded AI insight templates shared by setup and API lookup logic."""

from typing import Any

from sqlalchemy.orm import Session

from ..models.insights import AIInsight

PROCUREMENT_REVIEW_INSIGHT_ID = "seeded-procurement-evidence-review"

PROCUREMENT_REVIEW_STEPS: list[dict[str, Any]] = [
    {
        "order": 1,
        "title": "Check for repeated item numbers",
        "instruction": (
            "Review the incident, disruption notices, demand signals, and order "
            "lines. Group records by item_number and flag duplicate or recurring "
            "item exposure."
        ),
        "reason": (
            "Repeated items can inflate exposure or show that multiple signals "
            "affect the same supply requirement."
        ),
        "expected_outcome": (
            "A deduplicated affected-item list with the repeat count for each item "
            "number."
        ),
    },
    {
        "order": 2,
        "title": "Validate available inventory",
        "instruction": (
            "Check Inventory Position for every affected item and location. "
            "Reconcile on-hand and committed quantities, then confirm the quantity "
            "actually available without consuming safety stock."
        ),
        "reason": (
            "On-hand stock can overstate usable supply when units are already "
            "committed or reserved."
        ),
        "expected_outcome": (
            "Confirmed available quantity by item and location, with any "
            "safety-stock shortfall identified."
        ),
    },
    {
        "order": 3,
        "title": "Compare actual demand with forecast",
        "instruction": (
            "From demand_signals, compare actual_demand with forecast_qty for each "
            "affected item and calculate the demand variance."
        ),
        "reason": (
            "A demand spike or forecast miss changes the true shortage and the "
            "urgency of recovery."
        ),
        "expected_outcome": (
            "Actual demand, forecast quantity, and variance are recorded for each "
            "affected item."
        ),
    },
    {
        "order": 4,
        "title": "Check customer-order sales exposure",
        "instruction": (
            "From customer_orders, identify sales orders containing each affected "
            "item. Total the ordered quantity and sales value, and note priority "
            "customers and promised dates."
        ),
        "reason": (
            "Customer value and service commitments determine which demand should "
            "be protected first."
        ),
        "expected_outcome": (
            "Affected sales, quantities, priority customers, and delivery "
            "commitments are quantified."
        ),
    },
    {
        "order": 5,
        "title": "Check alternative suppliers",
        "instruction": (
            "Confirm whether another approved supplier can provide the affected "
            "item. Compare availability, capacity, lead time, minimum order "
            "quantity, and quoted cost."
        ),
        "reason": (
            "An alternative source is only viable when it can meet the required "
            "quantity and recovery window."
        ),
        "expected_outcome": (
            "Viable alternative suppliers are ranked, or the absence of an "
            "alternative is documented."
        ),
    },
    {
        "order": 6,
        "title": "Review the supplier contract",
        "instruction": (
            "Open the active supplier contract and verify pricing, service "
            "obligations, expedite permissions, escalation thresholds, approval "
            "requirements, and relevant clause text."
        ),
        "reason": (
            "A recovery action may be operationally possible but restricted by the "
            "current contract."
        ),
        "expected_outcome": (
            "The applicable contract and any approval or escalation constraint are "
            "confirmed."
        ),
    },
    {
        "order": 7,
        "title": "Assess penalty terms",
        "instruction": (
            "Check for linked penalty terms. Record the penalty type, amount, "
            "trigger threshold, and verbatim escalation terms, including "
            "non-numeric exposure such as a forfeited rebate."
        ),
        "reason": (
            "A zero recorded amount does not always mean zero commercial impact, "
            "and penalties must be included in the recovery comparison."
        ),
        "expected_outcome": (
            "Numeric and non-numeric penalty exposure is documented before the "
            "final decision."
        ),
    },
]

PROCUREMENT_REVIEW_INSIGHT: dict[str, Any] = {
    "id": PROCUREMENT_REVIEW_INSIGHT_ID,
    "incident_id": None,
    "review_form_id": None,
    "workflow_run_id": None,
    "category": "procurement_review",
    "title": "Procurement evidence review",
    "description": (
        "Validate item recurrence, inventory, demand, customer sales, sourcing "
        "alternatives, and commercial terms before deciding."
    ),
    "severity": "info",
    "confidence": None,
    "suggested_action": (
        "Complete the seven procurement evidence checks before submitting the "
        "Workbench decision."
    ),
    "action_type": "workbench_review",
    "review_steps": PROCUREMENT_REVIEW_STEPS,
    "evidence": {
        "seeded": True,
        "data_sources": [
            "disruption_notices",
            "inventory_position",
            "demand_signals",
            "customer_orders",
            "suppliers",
            "supplier_contracts",
            "penalty_terms",
        ],
    },
    "status": "published",
    "source": "application_seed",
}


def seed_procurement_review_insight(db: Session) -> AIInsight:
    """Create or refresh the canonical seven-step procurement review insight."""
    insight_id = PROCUREMENT_REVIEW_INSIGHT["id"]
    insight = db.get(AIInsight, insight_id)
    if insight is None:
        insight = AIInsight(id=insight_id)
        db.add(insight)

    for field, value in PROCUREMENT_REVIEW_INSIGHT.items():
        setattr(insight, field, value)

    return insight
