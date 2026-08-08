"""Connector health API."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.datamanager import IntegrationHealth
from ..schemas.datamanager import IntegrationHealthResponse
from ._utils import model_to_dict

router = APIRouter(prefix="/data-manager", tags=["Data Manager"])


@router.get("/health", response_model=IntegrationHealthResponse)
def get_integration_health(db: Session = Depends(get_db)):
    connectors = (
        db.query(IntegrationHealth)
        .order_by(IntegrationHealth.category.asc(), IntegrationHealth.name.asc())
        .all()
    )
    return {
        "connectors": [model_to_dict(row) for row in connectors],
        "count": len(connectors),
    }
