"""Editable runtime policies and their evaluation history."""

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from ..core.database import get_db
from ..models.policies import Config, PolicyEvaluation
from ..schemas.policies import (
    PolicyEvaluationListResponse,
    PolicyListResponse,
    PolicyUpdate,
    PolicyUpdateResponse,
)
from ..security import get_current_user
from ..services.audit import audit
from ._utils import model_to_dict

router = APIRouter(prefix="/policies", tags=["Policies"])


@router.get("", response_model=PolicyListResponse)
def list_policies(db: Session = Depends(get_db)):
    policies = db.query(Config).order_by(Config.key.asc()).all()
    return {
        "policies": [model_to_dict(row) for row in policies],
        "count": len(policies),
    }


@router.put("", response_model=PolicyUpdateResponse)
async def update_policy(
    update: PolicyUpdate,
    request: Request,
    db: Session = Depends(get_db),
    user: dict = Depends(get_current_user),
):
    policy = db.query(Config).filter(Config.key == update.key).with_for_update().first()
    if policy is None:
        raise HTTPException(status_code=404, detail="Policy not found")

    old_value = policy.value
    # config.value is a text column; value_type records how to interpret it.
    policy.value = str(update.value)
    db.commit()
    db.refresh(policy)

    await audit.log(
        action="policy.update",
        description=f"Updated runtime policy {policy.key}",
        actor=user,
        category="settings",
        resource_type="config",
        resource_id=policy.key,
        metadata={"old_value": old_value, "new_value": policy.value},
        request=request,
    )
    return {"policy": model_to_dict(policy)}


@router.get("/evaluations", response_model=PolicyEvaluationListResponse)
def list_policy_evaluations(
    limit: int = Query(200, ge=1, le=1000),
    db: Session = Depends(get_db),
):
    evaluations = (
        db.query(PolicyEvaluation)
        .order_by(PolicyEvaluation.created_at.desc())
        .limit(limit)
        .all()
    )
    return {
        "evaluations": [model_to_dict(row) for row in evaluations],
        "count": len(evaluations),
    }
