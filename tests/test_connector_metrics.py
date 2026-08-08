"""Unit tests for Data Manager connector telemetry."""

import os

os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")

from app.routers.datamanager import _merge_workflow_connector
from app.services.supervity import (
    _add_connector_activity,
    _connector_metric_snapshot,
    _empty_connector_metric,
    _reported_record_count,
)


def test_reported_record_count_reads_common_output_shapes():
    assert _reported_record_count('[{"id": 1}, {"id": 2}]') == 2
    assert _reported_record_count({"data": {"rows": [1, 2, 3]}}) == 3
    assert _reported_record_count({"rows_affected": 4}) == 4
    assert _reported_record_count({"message": "ok"}) is None


def test_connector_metric_snapshot_uses_real_activity_timestamps():
    metric = _empty_connector_metric()
    _add_connector_activity(
        metric,
        {
            "status": "completed",
            "startedAt": "2026-08-08T10:00:00.000Z",
            "completedAt": "2026-08-08T10:00:00.250Z",
            "outputs": {"output": '{"rows": [{"id": 1}, {"id": 2}]}'},
        },
    )
    _add_connector_activity(
        metric,
        {
            "status": "failed",
            "startedAt": "2026-08-08T10:01:00.000Z",
            "completedAt": "2026-08-08T10:01:00.100Z",
            "outputs": {"error": "timeout"},
        },
    )
    _add_connector_activity(
        metric,
        {
            "conditionId": "condition-1",
            "status": "completed",
            "startedAt": "2026-08-08T10:02:00.000Z",
            "completedAt": "2026-08-08T10:02:00.010Z",
        },
    )

    snapshot = _connector_metric_snapshot(metric)

    assert snapshot["calls_sampled"] == 2
    assert snapshot["success_rate"] == 50.0
    assert snapshot["avg_latency_ms"] == 175
    assert snapshot["records_processed"] == 2
    assert snapshot["last_call_at"] == "2026-08-08T10:01:00.000Z"
    assert snapshot["last_call_status"] == "failed"


def test_workflow_telemetry_enriches_existing_heartbeat():
    heartbeat = {
        "name": "Supabase",
        "status": "healthy",
        "last_ok_at": "2026-08-08T09:00:00Z",
    }
    workflow = {
        "name": "Supabase",
        "status": "degraded",
        "last_ok_at": "2026-08-08T10:00:00Z",
        "calls_sampled": 10,
        "success_rate": 70.0,
        "avg_latency_ms": 320,
        "records_processed": 25,
        "last_call_at": "2026-08-08T10:01:00Z",
        "last_call_status": "failed",
        "detail": "Latest Auto activity sample.",
        "source": "auto_workflow_activity",
    }

    _merge_workflow_connector(heartbeat, workflow)

    assert heartbeat["status"] == "degraded"
    assert heartbeat["success_rate"] == 70.0
    assert heartbeat["last_ok_at"] == "2026-08-08T10:00:00Z"
    assert heartbeat["source"] == "auto_workflow_activity"
