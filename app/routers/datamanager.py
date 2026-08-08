"""Connector health API."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.datamanager import IntegrationHealth
from ..schemas.datamanager import IntegrationHealthResponse
from ..services.supervity import auto_is_configured, list_workflow_integrations
from ._utils import model_to_dict

router = APIRouter(prefix="/data-manager", tags=["Data Manager"])

CONNECTOR_TELEMETRY_FIELDS = {
    "avg_latency_ms",
    "calls_sampled",
    "last_call_at",
    "last_call_status",
    "records_processed",
    "success_rate",
}


def _connector_key(value: dict) -> str:
    return str(value.get("name", "")).strip().lower()


def _merge_workflow_connector(target: dict, workflow: dict) -> None:
    for field in CONNECTOR_TELEMETRY_FIELDS:
        if workflow.get(field) is not None:
            target[field] = workflow[field]

    workflow_status = str(workflow.get("status") or "configured").lower()
    if workflow_status != "configured":
        target["status"] = workflow_status
    target["last_ok_at"] = max(
        str(target.get("last_ok_at") or ""),
        str(workflow.get("last_ok_at") or ""),
    ) or None
    target["detail"] = workflow.get("detail") or target.get("detail")
    target["purpose"] = target.get("purpose") or workflow.get("purpose")
    target["source"] = workflow.get("source") or target.get("source")


@router.get("/health", response_model=IntegrationHealthResponse)
async def get_integration_health(db: Session = Depends(get_db)):
    connectors = (
        db.query(IntegrationHealth)
        .order_by(IntegrationHealth.category.asc(), IntegrationHealth.name.asc())
        .all()
    )
    live_connectors = [model_to_dict(row) for row in connectors]

    if auto_is_configured():
        workflow_connectors = await list_workflow_integrations()
        connectors_by_name = {
            _connector_key(connector): connector for connector in live_connectors
        }
        for workflow_connector in workflow_connectors:
            key = _connector_key(workflow_connector)
            existing = connectors_by_name.get(key)
            if existing is None:
                live_connectors.append(workflow_connector)
                connectors_by_name[key] = workflow_connector
            else:
                _merge_workflow_connector(existing, workflow_connector)

    return {
        "connectors": live_connectors,
        "count": len(live_connectors),
    }
