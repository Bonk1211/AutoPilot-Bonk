"""Guard: every mapped ORM column must exist in the live database.

These models map tables owned by the Auto pipeline rather than by Alembic, so a
column that drifts upstream fails at request time (500) instead of at import.
This catches that drift up front.
"""

import os

import pytest
from sqlalchemy import create_engine, inspect

from app.models import (
    Config,
    CustomerImpact,
    DecisionMemory,
    DisruptionNotice,
    EscalationQueue,
    Incident,
    IncidentLedger,
    IntegrationHealth,
    InventoryPosition,
    PolicyEvaluation,
    ResolutionLog,
    ResourceReservation,
    SupplierTier,
)

PIPELINE_MODELS = [
    Incident,
    IncidentLedger,
    CustomerImpact,
    ResourceReservation,
    InventoryPosition,
    EscalationQueue,
    DecisionMemory,
    DisruptionNotice,
    SupplierTier,
    ResolutionLog,
    Config,
    PolicyEvaluation,
    IntegrationHealth,
]


@pytest.fixture(scope="module")
def db_inspector():
    url = os.getenv("DATABASE_URL")
    if not url:
        pytest.skip("DATABASE_URL not set")
    return inspect(create_engine(url))


@pytest.mark.parametrize(
    "model", PIPELINE_MODELS, ids=lambda model: model.__tablename__
)
def test_mapped_columns_exist(model, db_inspector):
    table = model.__tablename__
    assert db_inspector.has_table(table), f"table {table} is missing"
    actual = {column["name"] for column in db_inspector.get_columns(table)}
    mapped = {column.name for column in model.__table__.columns}
    assert not mapped - actual, f"{table} missing columns: {sorted(mapped - actual)}"
