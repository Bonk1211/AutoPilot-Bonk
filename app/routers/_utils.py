"""Small serialization helpers shared by operational routers."""

import json
from decimal import Decimal
from typing import Any

from sqlalchemy import inspect


def model_to_dict(instance: Any) -> dict[str, Any]:
    """Return mapped SQLAlchemy columns without leaking ORM internals."""
    return {
        attribute.key: getattr(instance, attribute.key)
        for attribute in inspect(instance).mapper.column_attrs
    }


def json_object(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def number(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, Decimal):
        return float(value)
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0
