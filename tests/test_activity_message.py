"""The activity feed must read as prose, not as a raw JSON dump."""

import json

import pytest

from app.routers.agent import _activity_message, _human_review_handoff, _sse_event

SUBWORKFLOW_CARD = (
    '<div class="ag-root"><div class="ag-card">'
    '<div class="ag-label">Subworkflow run</div>'
    '<a class="ag-link" href="https://example.test/run/1">View subworkflow run audit</a>'
    "</div></div>"
)


def test_json_output_is_summarised():
    step = {
        "stepName": "Pass A. Ambiguity Triage",
        "status": "completed",
        "outputs": {
            "output": json.dumps(
                {
                    "triage_context": {
                        "triage_summary": "The disruption notification is blank.",
                        "urgency_level": "Low",
                    }
                }
            ),
            "error": "",
        },
    }
    assert _activity_message(step) == (
        "Pass A. Ambiguity Triage: The disruption notification is blank."
    )


def test_html_card_falls_back_to_visible_text():
    step = {
        "stepName": "0. Op-S Inbound Sentry",
        "status": "running",
        "outputs": {
            "displayData": {"html": SUBWORKFLOW_CARD},
            "output": "",
            "error": "",
        },
    }
    message = _activity_message(step)
    assert "<div" not in message and "displayData" not in message
    assert message.startswith("0. Op-S Inbound Sentry: Subworkflow run")


def test_error_is_reported():
    step = {
        "stepName": "Op-LOG Logistics Monitor",
        "status": "failed",
        "outputs": {"output": "", "error": "upstream timeout"},
    }
    assert _activity_message(step) == (
        "Op-LOG Logistics Monitor failed: upstream timeout"
    )


@pytest.mark.parametrize("raw", ["true", "True", "False", "0.0", "  none  "])
def test_bare_scalar_output_is_not_shown_as_a_summary(raw):
    """Upstream emits Python-style `True`, which is not valid JSON either."""
    step = {
        "stepName": "4. Disruption Intake",
        "status": "completed",
        "outputs": {"output": raw, "error": ""},
    }
    assert _activity_message(step) == "4. Disruption Intake is completed."


def test_empty_outputs_describe_status():
    step = {"stepName": "Impact Mapper", "status": "running", "outputs": None}
    assert _activity_message(step) == "Impact Mapper is running."


def test_stream_event_is_valid_sse():
    event = _sse_event(
        "workflow-run", {"content": {"workflowRunId": "run-1", "status": "running"}}
    )

    assert event.startswith("event: workflow-run\ndata: ")
    assert '"workflowRunId": "run-1"' in event
    assert event.endswith("\n\n")


def test_waiting_run_becomes_terminal_human_handoff():
    handoff = _human_review_handoff(
        "workflow-run",
        {
            "content": {
                "workflowRunId": "run-1",
                "status": "awaiting_human_review",
            }
        },
    )

    assert handoff is not None
    assert handoff["status"] == "human_review_required"
    assert handoff["content"]["workflowRunId"] == "run-1"


def test_pending_user_form_stops_a_still_running_workflow():
    handoff = _human_review_handoff(
        "activity-run",
        {
            "content": {
                "workflowRunId": "run-2",
                "status": "running",
                "userFormId": "form-2",
                "workflowStepDescription": "Check the proposed recovery path.",
            }
        },
    )

    assert handoff is not None
    assert handoff["content"]["reviewFormId"] == "form-2"
    assert handoff["reason"] == "Check the proposed recovery path."


def test_structured_route_to_human_is_detected_inside_json_output():
    handoff = _human_review_handoff(
        "activity-run",
        {
            "content": {
                "workflowRunId": "run-3",
                "outputs": {
                    "output": '{"route_to_human": true, "reason": "Policy block"}'
                },
            }
        },
    )

    assert handoff is not None
    assert handoff["reason"] == "Policy block"


def test_normal_running_event_does_not_trigger_human_handoff():
    handoff = _human_review_handoff(
        "activity-run",
        {
            "content": {
                "workflowRunId": "run-4",
                "stepName": "Impact mapper",
                "status": "running",
            }
        },
    )

    assert handoff is None


def test_running_human_feedback_step_triggers_handoff_without_form_payload():
    handoff = _human_review_handoff(
        "activity-run",
        {
            "content": {
                "workflowRunId": "run-5",
                "stepName": "Pass B. Human Feedback",
                "status": "running",
            }
        },
    )

    assert handoff is not None


def test_completed_user_form_does_not_reopen_human_handoff():
    handoff = _human_review_handoff(
        "activity-run",
        {
            "content": {
                "workflowRunId": "run-6",
                "userFormId": "form-6",
                "stepName": "Pass B. Human Feedback",
                "status": "completed",
            }
        },
    )

    assert handoff is None
