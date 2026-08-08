"""Unit tests for Workbench/Supervity correlation and stored insights."""

from datetime import datetime, timezone
from decimal import Decimal
from types import SimpleNamespace

from app.routers.insights import _stored_insight
from app.routers.workbench import _supervity_form_id, _supervity_queue_item
from app.services.insight_templates import (
    PROCUREMENT_REVIEW_INSIGHT,
    PROCUREMENT_REVIEW_STEPS,
)
from app.services.supervity import contains_identifier, referenced_run_ids


def test_referenced_run_ids_find_nested_queue_references():
    package = {
        "context": {"workflow_run_id": "run-123"},
        "history": [{"autoRunId": "run-456"}, {"run_id": "run-123"}],
    }

    assert referenced_run_ids(package) == ["run-123", "run-456"]


def test_contains_identifier_reads_json_step_output():
    detail = {
        "activityRuns": [
            {"outputs": {"output": '{"incident_id":"INC-204","status":"review"}'}}
        ]
    }

    assert contains_identifier(detail, "INC-204")
    assert not contains_identifier(detail, "INC-999")


def test_pending_form_maps_to_remote_workbench_item_and_insight_case():
    form = {
        "id": "form-123",
        "workflowId": "workflow-123",
        "workflowName": "Orchestrator V2",
        "workflowRunId": "run-12345678",
        "activityRunId": "activity-123",
        "workflowStepName": "Pass B. Human Feedback",
        "workflowStepDescription": "Human handling is required.",
        "status": "pending",
        "createdAt": "2026-08-08T08:43:54.039Z",
    }

    queue_item = _supervity_queue_item(form)
    assert queue_item["id"] == "supervity:form-123"
    assert queue_item["incident_id"] == "AUTO-RUN-1234"
    assert queue_item["package"]["workflow_run_id"] == "run-12345678"
    assert _supervity_form_id(queue_item["id"]) == "form-123"


def test_stored_insight_keeps_ordered_human_review_steps():
    row = SimpleNamespace(
        id="insight-1",
        incident_id="INC-1",
        review_form_id="form-1",
        workflow_run_id="run-1",
        category="queue_risk",
        title="Review supplier exposure",
        description="The case needs a human decision.",
        severity="high",
        confidence=Decimal("0.91"),
        suggested_action="Open the Workbench case",
        action_type="workbench_review",
        review_steps=[
            {"order": 1, "title": "Verify", "instruction": "Check the notice."},
            {"order": 2, "title": "Decide", "instruction": "Choose a path."},
        ],
        evidence={"case_ids": ["INC-1"]},
        status="active",
        source="supervity_orchestrator",
        created_at=datetime(2026, 8, 8, tzinfo=timezone.utc),
        updated_at=None,
    )

    insight = _stored_insight(row)

    assert insight["confidence"] == 0.91
    assert [step["order"] for step in insight["review_steps"]] == [1, 2]
    assert insight["created_at"] == "2026-08-08T00:00:00+00:00"


def test_seeded_procurement_insight_has_the_seven_review_checks():
    assert PROCUREMENT_REVIEW_INSIGHT["category"] == "procurement_review"
    assert PROCUREMENT_REVIEW_INSIGHT["status"] == "published"
    assert [step["order"] for step in PROCUREMENT_REVIEW_STEPS] == list(range(1, 8))
    assert [step["title"] for step in PROCUREMENT_REVIEW_STEPS] == [
        "Check for repeated item numbers",
        "Validate available inventory",
        "Compare actual demand with forecast",
        "Check customer-order sales exposure",
        "Check alternative suppliers",
        "Review the supplier contract",
        "Assess penalty terms",
    ]
