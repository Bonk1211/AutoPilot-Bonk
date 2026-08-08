"""Shared Supervity Auto API client helpers.

The application keeps Supervity credentials server-side. Frontends call our
FastAPI routes, which proxy only the run and output data needed by the UI.
"""

import asyncio
import json
import os
from datetime import datetime
from typing import Any

import httpx
from fastapi import HTTPException

AUTO_RUNTIME_SERVICES = {
    "human_input_form",
    "llm",
    "output_artifacts",
    "pandas",
    "python",
}

SUCCESS_STATUSES = {"completed", "success", "succeeded"}
FAILURE_STATUSES = {"failed", "error", "cancelled", "timed_out", "timeout"}
RECORD_COUNT_KEYS = {
    "count",
    "record_count",
    "records_processed",
    "row_count",
    "rows_affected",
}
RECORD_COLLECTION_KEYS = {"data", "items", "records", "results", "rows"}


def auto_settings() -> tuple[str, str, str | None, str | None]:
    api_key = os.getenv("AUTO_API_KEY")
    workflow_id = os.getenv("AUTO_WORKFLOW_ID")
    active_org = os.getenv("AUTO_ACTIVE_ORG") or os.getenv("AUTO_ORG_KEY")
    base_url = os.getenv("AUTO_API_URL", "https://auto.supervity.ai").rstrip("/")
    if not api_key:
        raise HTTPException(status_code=503, detail="AUTO_API_KEY is not configured")
    return base_url, api_key, workflow_id, active_org


def auto_headers(api_key: str, active_org: str | None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {api_key}", "x-source": "external"}
    if active_org:
        headers["x-active-org"] = active_org
    timezone_name = os.getenv("AUTO_USER_TIMEZONE")
    if timezone_name:
        headers["x-user-timezone"] = timezone_name
    return headers


def auto_is_configured() -> bool:
    """Return whether server-side Supervity credentials are available."""
    return bool(os.getenv("AUTO_API_KEY"))


def _parse_timestamp(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def _reported_record_count(value: Any) -> int | None:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if isinstance(value, list):
        return len(value)
    if not isinstance(value, dict):
        return None

    for key, nested in value.items():
        if (
            str(key).lower() in RECORD_COUNT_KEYS
            and isinstance(nested, (int, float))
            and not isinstance(nested, bool)
        ):
            return max(0, int(nested))
    for key, nested in value.items():
        if str(key).lower() not in RECORD_COLLECTION_KEYS:
            continue
        if isinstance(nested, list):
            return len(nested)
        nested_count = _reported_record_count(nested)
        if nested_count is not None:
            return nested_count
    return None


def _empty_connector_metric() -> dict[str, Any]:
    return {
        "call_count": 0,
        "success_count": 0,
        "failure_count": 0,
        "latencies_ms": [],
        "records_processed": 0,
        "records_reported": False,
        "last_call_at": None,
        "last_call_status": None,
    }


def _add_connector_activity(metric: dict[str, Any], activity: dict[str, Any]) -> None:
    # Auto emits separate condition records under the same step ID. They do not
    # execute a connector and must not inflate API-call telemetry.
    if activity.get("conditionId") is not None:
        return

    status = str(activity.get("status") or "unknown").lower()
    call_at = str(
        activity.get("startedAt")
        or activity.get("createdAt")
        or activity.get("updatedAt")
        or ""
    )
    metric["call_count"] += 1
    if status in SUCCESS_STATUSES:
        metric["success_count"] += 1
    elif status in FAILURE_STATUSES:
        metric["failure_count"] += 1

    if call_at and (
        metric["last_call_at"] is None or call_at > metric["last_call_at"]
    ):
        metric["last_call_at"] = call_at
        metric["last_call_status"] = status

    started_at = _parse_timestamp(activity.get("startedAt"))
    completed_at = _parse_timestamp(
        activity.get("completedAt") or activity.get("updatedAt")
    )
    if started_at and completed_at and completed_at >= started_at:
        metric["latencies_ms"].append(
            (completed_at - started_at).total_seconds() * 1000
        )

    outputs = activity.get("outputs")
    output = outputs.get("output") if isinstance(outputs, dict) else None
    record_count = _reported_record_count(output)
    if record_count is not None:
        metric["records_processed"] += record_count
        metric["records_reported"] = True


def _connector_metric_snapshot(metric: dict[str, Any]) -> dict[str, Any]:
    terminal_count = metric["success_count"] + metric["failure_count"]
    latencies = metric["latencies_ms"]
    return {
        "calls_sampled": metric["call_count"],
        "success_rate": (
            round(metric["success_count"] / terminal_count * 100, 1)
            if terminal_count
            else None
        ),
        "avg_latency_ms": (
            round(sum(latencies) / len(latencies)) if latencies else None
        ),
        "records_processed": (
            metric["records_processed"] if metric["records_reported"] else None
        ),
        "last_call_at": metric["last_call_at"],
        "last_call_status": metric["last_call_status"],
    }


async def auto_json(response: httpx.Response) -> Any:
    try:
        response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Auto Workflow API returned HTTP {exc.response.status_code}",
        ) from exc
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="Auto Workflow API returned invalid JSON"
        ) from exc


def _form_value(value: Any) -> str:
    """Render a Python value the way the Auto multipart API expects it."""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


async def _declared_inputs(
    client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    workflow_id: str,
) -> list[dict[str, Any]]:
    """Read the workflow's published input definitions."""
    response = await client.get(
        f"{base_url}/api/v1/workflows/{workflow_id}", headers=headers
    )
    payload = await auto_json(response)
    definition = payload.get("workflow") if isinstance(payload, dict) else None
    inputs = definition.get("inputs") if isinstance(definition, dict) else None
    return [entry for entry in inputs if isinstance(entry, dict)] if inputs else []


async def _execution_fields(
    client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    workflow_id: str,
    overrides: dict[str, Any],
) -> list[tuple[str, tuple[None, str]]]:
    """Build an execution request from published inputs and caller overrides."""
    declared = await _declared_inputs(client, base_url, headers, workflow_id)
    fields: list[tuple[str, tuple[None, str]]] = [("workflowId", (None, workflow_id))]
    for spec in declared:
        name = spec.get("name")
        if not name:
            continue
        if name in overrides:
            value = overrides[name]
        elif spec.get("value") is not None:
            value = spec.get("value")
        else:
            value = spec.get("default")
        if value is not None:
            fields.append((f"inputs[{name}]", (None, _form_value(value))))
    return fields


async def trigger_workflow_run(
    workflow_id: str, overrides: dict[str, Any]
) -> dict[str, Any]:
    """Start an Auto workflow and return once its run has been registered."""
    base_url, api_key, _, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    run: dict[str, Any] = {}

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            fields = await _execution_fields(
                client, base_url, headers, workflow_id, overrides
            )
            async with client.stream(
                "POST",
                f"{base_url}/api/v1/workflow-runs/execute/stream",
                headers=headers,
                files=fields,
            ) as response:
                if response.status_code >= 400:
                    await response.aread()
                    raise HTTPException(
                        status_code=502,
                        detail=(
                            f"Auto Workflow API returned HTTP {response.status_code}"
                        ),
                    )
                event = ""
                async for line in response.aiter_lines():
                    if line.startswith("event:"):
                        event = line.split(":", 1)[1].strip()
                    elif line.startswith("data:") and event == "workflow-run":
                        try:
                            payload = json.loads(line.split(":", 1)[1].strip())
                        except ValueError:
                            continue
                        content = payload.get("content")
                        run = content if isinstance(content, dict) else payload
                        break
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    run_id = run.get("workflowRunId") or run.get("id")
    status = run.get("status") or "accepted"
    return {
        **run,
        "run_id": str(run_id) if run_id is not None else None,
        "status": str(status),
    }


async def list_workflow_integrations(max_workflows: int = 50) -> list[dict[str, Any]]:
    """Discover services declared by the live Auto workflow graph.

    The root workflow often delegates connector calls to child workflows, so
    discovery follows every published subworkflow reference instead of relying
    on a static provider registry in the web application.
    """
    base_url, api_key, workflow_id, active_org = auto_settings()
    if not workflow_id:
        raise HTTPException(
            status_code=503, detail="AUTO_WORKFLOW_ID is not configured"
        )

    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    pending = [workflow_id]
    visited: set[str] = set()
    service_workflows: dict[str, set[str]] = {}
    step_services: dict[tuple[str, str], set[str]] = {}
    workflow_names: dict[str, str] = {}
    last_success: dict[str, tuple[str, str]] = {}
    connector_metrics: dict[str, dict[str, Any]] = {}

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            while pending and len(visited) < max_workflows:
                current_id = pending.pop(0)
                if current_id in visited:
                    continue
                visited.add(current_id)

                response = await client.get(
                    f"{base_url}/api/v1/workflows/{current_id}", headers=headers
                )
                payload = await auto_json(response)
                if not isinstance(payload, dict):
                    continue
                workflow = payload.get("workflow")
                if not isinstance(workflow, dict):
                    workflow = payload
                workflow_name = str(
                    workflow.get("name") or payload.get("name") or current_id
                )
                workflow_names[current_id] = workflow_name
                steps = workflow.get("steps")
                if not isinstance(steps, list):
                    continue

                for step in steps:
                    if not isinstance(step, dict):
                        continue
                    services = step.get("services")
                    if isinstance(services, list):
                        for service in services:
                            service_id = str(service).strip().lower()
                            if service_id and service_id not in AUTO_RUNTIME_SERVICES:
                                service_workflows.setdefault(service_id, set()).add(
                                    workflow_name
                                )
                                step_id = str(step.get("id") or "").strip()
                                if step_id:
                                    step_services.setdefault(
                                        (current_id, step_id), set()
                                    ).add(service_id)

                    subworkflow = step.get("subworkflow_call")
                    if isinstance(subworkflow, dict):
                        child_id = subworkflow.get("workflow_id")
                        if child_id and str(child_id) not in visited:
                            pending.append(str(child_id))

            service_workflow_ids = {
                workflow_id for workflow_id, _ in step_services.keys()
            }
            for service_workflow_id in sorted(service_workflow_ids):
                response = await client.get(
                    f"{base_url}/api/v1/workflow-runs",
                    headers=headers,
                    params={
                        "page": 1,
                        "limit": 10,
                        "workflowId": service_workflow_id,
                    },
                )
                payload = await auto_json(response)
                runs = (
                    payload.get("workflowRuns", [])
                    if isinstance(payload, dict)
                    else []
                )
                target_services = {
                    service_id
                    for (candidate_workflow_id, _), service_ids in step_services.items()
                    if candidate_workflow_id == service_workflow_id
                    for service_id in service_ids
                }
                found_services: set[str] = set()
                sampled_runs = 0

                for run in runs if isinstance(runs, list) else []:
                    if not isinstance(run, dict):
                        continue
                    run_id = run.get("id")
                    if not run_id:
                        continue
                    sampled_runs += 1
                    detail_response = await client.get(
                        f"{base_url}/api/v1/workflow-runs/{run_id}", headers=headers
                    )
                    detail = await auto_json(detail_response)
                    activities = (
                        detail.get("activityRuns", [])
                        if isinstance(detail, dict)
                        else []
                    )
                    for activity in activities if isinstance(activities, list) else []:
                        if not isinstance(activity, dict):
                            continue
                        step_id = str(activity.get("stepId") or "")
                        activity_services = step_services.get(
                            (service_workflow_id, step_id), set()
                        )
                        if not activity_services or activity.get("conditionId") is not None:
                            continue
                        activity_status = str(
                            activity.get("status", "unknown")
                        ).lower()
                        completed_at = str(
                            activity.get("completedAt")
                            or activity.get("updatedAt")
                            or run.get("updatedAt")
                            or ""
                        )
                        for service_id in activity_services:
                            metric = connector_metrics.setdefault(
                                service_id, _empty_connector_metric()
                            )
                            _add_connector_activity(metric, activity)
                            if activity_status in SUCCESS_STATUSES:
                                previous = last_success.get(service_id)
                                if completed_at and (
                                    previous is None or completed_at > previous[0]
                                ):
                                    last_success[service_id] = (
                                        completed_at,
                                        workflow_names.get(
                                            service_workflow_id, service_workflow_id
                                        ),
                                    )
                            found_services.add(service_id)
                    if sampled_runs >= 3 and target_services.issubset(found_services):
                        break
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    integrations = []
    for service_id, declaring_workflows in sorted(service_workflows.items()):
        success = last_success.get(service_id)
        metrics = _connector_metric_snapshot(
            connector_metrics.get(service_id, _empty_connector_metric())
        )
        success_rate = metrics["success_rate"]
        status = (
            "degraded"
            if metrics["last_call_status"] in FAILURE_STATUSES
            or (success_rate is not None and success_rate < 80)
            else "healthy"
            if success
            else "configured"
        )
        integrations.append(
            {
                "id": f"auto:{service_id}",
                "name": service_id.replace("_", " ").replace("-", " ").title(),
                "category": "auto_workflow_service",
                "purpose": "Verified from the live Auto workflow graph.",
                "status": status,
                "last_ok_at": success[0] if success else None,
                "detail": (
                    f"Last successful connector activity in {success[1]}."
                    if success
                    else f"Declared by {', '.join(sorted(declaring_workflows))}; "
                    "no completed connector activity was found."
                ),
                "source": "auto_workflow_activity",
                **metrics,
            }
        )
    return integrations


def _workflow_run(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    nested = payload.get("workflowRun") or payload.get("workflow_run")
    return nested if isinstance(nested, dict) else payload


def _normalised_key(value: str) -> str:
    return value.lower().replace("-", "").replace("_", "")


RUN_ID_KEYS = {"runid", "workflowrunid", "autorunid"}


def referenced_run_ids(value: Any) -> list[str]:
    """Collect explicit workflow-run references from a queue package."""
    found: list[str] = []

    def visit(item: Any) -> None:
        if isinstance(item, dict):
            for key, nested in item.items():
                if _normalised_key(str(key)) in RUN_ID_KEYS and nested is not None:
                    candidate = str(nested).strip()
                    if candidate and candidate not in found:
                        found.append(candidate)
                else:
                    visit(nested)
        elif isinstance(item, list):
            for nested in item:
                visit(nested)

    visit(value)
    return found


def contains_identifier(value: Any, identifier: str) -> bool:
    """Match a case ID in nested run inputs/outputs, including JSON strings."""
    target = identifier.strip().lower()
    if not target:
        return False
    if isinstance(value, dict):
        return any(contains_identifier(item, target) for item in value.values())
    if isinstance(value, list):
        return any(contains_identifier(item, target) for item in value)
    if value is None:
        return False
    text = str(value).strip()
    if not text:
        return False
    if text[0] in "[{":
        try:
            return contains_identifier(json.loads(text), target)
        except (TypeError, ValueError):
            pass
    return target in text.lower()


async def workflow_run_details_for_case(
    incident_id: str,
    queue_package: Any = None,
    scan_limit: int = 20,
) -> list[dict[str, Any]]:
    """Return recent run details that reference one Workbench incident."""
    base_url, api_key, workflow_id, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    explicit_ids = referenced_run_ids(queue_package)
    params: dict[str, Any] = {"page": 1, "limit": max(1, min(scan_limit, 50))}
    if workflow_id:
        params["workflowId"] = workflow_id

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            list_response = await client.get(
                f"{base_url}/api/v1/workflow-runs", headers=headers, params=params
            )
            list_payload = await auto_json(list_response)
            raw_runs = (
                list_payload.get("workflowRuns", [])
                if isinstance(list_payload, dict)
                else []
            )
            runs = raw_runs if isinstance(raw_runs, list) else []

            candidate_ids = list(explicit_ids)
            for run in runs:
                if not isinstance(run, dict) or not run.get("id"):
                    continue
                run_id = str(run["id"])
                if run_id in candidate_ids:
                    continue
                if contains_identifier(run.get("inputs"), incident_id):
                    candidate_ids.append(run_id)

            # Some workflows read incidents from the database, so their list-level
            # inputs do not contain the incident ID. Inspect recent details as a
            # bounded fallback and match their activity outputs.
            if not candidate_ids:
                candidate_ids.extend(
                    str(run["id"])
                    for run in runs
                    if isinstance(run, dict) and run.get("id")
                )

            responses = await asyncio.gather(
                *[
                    client.get(
                        f"{base_url}/api/v1/workflow-runs/{run_id}",
                        headers=headers,
                    )
                    for run_id in candidate_ids[:scan_limit]
                ]
            )
            details = [
                _workflow_run(await auto_json(response)) for response in responses
            ]
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc

    explicit = set(explicit_ids)
    matched = [
        detail
        for detail in details
        if str(detail.get("id")) in explicit or contains_identifier(detail, incident_id)
    ]
    return sorted(
        matched,
        key=lambda run: str(run.get("createdAt") or run.get("updatedAt") or ""),
    )


async def list_user_forms(
    status: str = "pending", limit: int = 100
) -> list[dict[str, Any]]:
    """List Supervity human-review forms for the configured organization."""
    base_url, api_key, _, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    params = {
        "page": 1,
        "limit": max(1, min(limit, 100)),
        "status": status,
        "sortBy": "createdAt",
        "sortOrder": "asc",
    }
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(
                f"{base_url}/api/v1/user-forms", headers=headers, params=params
            )
            payload = await auto_json(response)
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto human-review API"
        ) from exc

    if not isinstance(payload, dict):
        return []
    raw_forms = payload.get("forms") or payload.get("userForms") or []
    return [form for form in raw_forms if isinstance(form, dict)]


async def get_user_form_html(form_id: str) -> str:
    """Fetch the native Supervity form HTML for an embedded review."""
    base_url, api_key, _, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(
                f"{base_url}/api/v1/user-forms/{form_id}", headers=headers
            )
            payload = await auto_json(response)
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto human-review API"
        ) from exc

    html = payload.get("html") if isinstance(payload, dict) else None
    if not isinstance(html, str) or not html.strip():
        raise HTTPException(
            status_code=502, detail="Auto human-review API returned no form HTML"
        )
    return html


async def get_workflow_run_detail(run_id: str) -> dict[str, Any]:
    """Fetch one workflow run together with its activity runs."""
    base_url, api_key, _, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_API_TIMEOUT_SECONDS", "120"))
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(
                f"{base_url}/api/v1/workflow-runs/{run_id}", headers=headers
            )
            return _workflow_run(await auto_json(response))
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto Workflow API"
        ) from exc


async def execute_workflow_for_result(
    workflow_id: str, inputs: dict[str, Any]
) -> dict[str, Any]:
    """Execute a workflow via SSE and wait for its structured final result."""
    base_url, api_key, _, active_org = auto_settings()
    headers = auto_headers(api_key, active_org)
    timeout = float(os.getenv("AUTO_INSIGHT_TIMEOUT_SECONDS", "180"))
    fields = [
        ("workflowId", (None, workflow_id)),
        ("inputs", (None, json.dumps(inputs, default=str))),
    ]
    run_id: str | None = None

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream(
                "POST",
                f"{base_url}/api/v1/workflow-runs/execute/stream",
                headers=headers,
                files=fields,
            ) as response:
                if response.status_code >= 400:
                    await response.aread()
                    raise HTTPException(
                        status_code=502,
                        detail=(
                            "Auto insight workflow returned HTTP "
                            f"{response.status_code}"
                        ),
                    )
                event = ""
                async for line in response.aiter_lines():
                    if line.startswith("event:"):
                        event = line.split(":", 1)[1].strip()
                        continue
                    if not line.startswith("data:"):
                        continue
                    try:
                        payload = json.loads(line.split(":", 1)[1].strip())
                    except ValueError:
                        continue
                    if event == "workflow-run":
                        content = payload.get("content")
                        if isinstance(content, dict):
                            run_id = (
                                str(
                                    content.get("workflowRunId")
                                    or content.get("id")
                                    or run_id
                                    or ""
                                )
                                or None
                            )
                    elif event == "result":
                        result = payload if isinstance(payload, dict) else {}
                        if run_id and not (
                            result.get("workflowRunId") or result.get("workflow_run_id")
                        ):
                            result["workflowRunId"] = run_id
                        return result
                    elif event == "error":
                        raise HTTPException(
                            status_code=502,
                            detail=str(
                                payload.get("error") or "Insight workflow failed"
                            ),
                        )

            if run_id:
                detail_response = await client.get(
                    f"{base_url}/api/v1/workflow-runs/{run_id}", headers=headers
                )
                return _workflow_run(await auto_json(detail_response))
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502, detail="Unable to reach Auto insight workflow"
        ) from exc

    raise HTTPException(
        status_code=502,
        detail="Auto insight workflow ended without a result",
    )
