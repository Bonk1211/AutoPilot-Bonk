"""Unit tests for the AI Manager's bounded DeepSeek tool loop."""

import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app.services import deepseek


def _response(message):
    return httpx.Response(
        200,
        json={"choices": [{"message": message}]},
        request=httpx.Request("POST", "https://api.deepseek.com/chat/completions"),
    )


class FakeQuery:
    def __init__(self, rows=None):
        self.rows = rows or []
        self.limited_to = None

    def filter(self, *args):
        return self

    def order_by(self, *args):
        return self

    def limit(self, value):
        self.limited_to = value
        return self

    def all(self):
        return self.rows


class FakeSession:
    def __init__(self, query=None):
        self.query_result = query or FakeQuery()

    def query(self, *args):
        return self.query_result


class FakeClient:
    def __init__(self, responses):
        self.responses = list(responses)
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        return False

    async def post(self, url, **kwargs):
        self.requests.append({"url": url, **kwargs})
        if len(self.responses) == 1:
            return self.responses[0]
        return self.responses.pop(0)


def _install_client(monkeypatch, responses):
    client = FakeClient(responses)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-key")
    monkeypatch.setattr(deepseek.httpx, "AsyncClient", lambda timeout: client)
    return client


async def _events(db, thread=None, user=None):
    return [
        event
        async for event in deepseek.run_chat_turn(
            db,
            thread or SimpleNamespace(id=1),
            user or {"sub": "operator-1"},
        )
    ]


def test_tools_are_json_serializable_and_registered():
    json.dumps(deepseek.TOOLS)

    for tool in deepseek.TOOLS:
        function = tool["function"]
        assert function["name"] in deepseek.TOOL_HANDLERS
        assert function["parameters"]["additionalProperties"] is False


def test_deepseek_settings_require_api_key(monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)

    with pytest.raises(HTTPException) as exc_info:
        deepseek.deepseek_settings()

    assert exc_info.value.status_code == 503
    assert exc_info.value.detail == "DEEPSEEK_API_KEY is not configured"


@pytest.mark.asyncio
async def test_run_chat_turn_direct_answer(monkeypatch):
    _install_client(
        monkeypatch,
        [_response({"role": "assistant", "content": "There are two open cases."})],
    )

    events = await _events(FakeSession())

    assert events == [
        (
            "result",
            {"response": "There are two open cases.", "status": "completed"},
        )
    ]


@pytest.mark.asyncio
async def test_run_chat_turn_single_tool_round_trip(monkeypatch):
    client = _install_client(
        monkeypatch,
        [
            _response(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call-1",
                            "type": "function",
                            "function": {
                                "name": "query_incidents",
                                "arguments": '{"status":"open","limit":3}',
                            },
                        }
                    ],
                }
            ),
            _response({"role": "assistant", "content": "One open incident."}),
        ],
    )

    def query_incidents(db, user, **arguments):
        assert arguments == {"status": "open", "limit": 3}
        return {"results": [{"incident_id": "INC-1"}], "count": 1}

    monkeypatch.setitem(deepseek.TOOL_HANDLERS, "query_incidents", query_incidents)

    events = await _events(FakeSession())

    assert [event for event, _ in events] == [
        "activity-run",
        "activity-run",
        "result",
    ]
    assert events[0][1]["content"]["status"] == "running"
    assert events[1][1]["content"]["status"] == "completed"
    tool_message = client.requests[1]["json"]["messages"][-1]
    assert tool_message["role"] == "tool"
    assert tool_message["tool_call_id"] == "call-1"
    assert json.loads(tool_message["content"])["count"] == 1


@pytest.mark.asyncio
async def test_run_chat_turn_hits_iteration_ceiling(monkeypatch):
    repeating_call = _response(
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call-loop",
                    "type": "function",
                    "function": {"name": "missing_tool", "arguments": "{}"},
                }
            ],
        }
    )
    client = _install_client(monkeypatch, [repeating_call])

    events = await _events(FakeSession())

    assert len(client.requests) == deepseek.MAX_TOOL_ITERATIONS
    assert events[-1][0] == "result"
    assert "tool-call limit" in events[-1][1]["response"]


@pytest.mark.asyncio
async def test_invalid_tool_arguments_are_fed_back_to_model(monkeypatch):
    client = _install_client(
        monkeypatch,
        [
            _response(
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": "call-bad-json",
                            "type": "function",
                            "function": {
                                "name": "query_incidents",
                                "arguments": "{not json",
                            },
                        }
                    ],
                }
            ),
            _response(
                {"role": "assistant", "content": "I could not query incidents."}
            ),
        ],
    )

    events = await _events(FakeSession())

    tool_message = client.requests[1]["json"]["messages"][-1]
    assert "Invalid tool arguments" in tool_message["content"]
    assert events[-1][1]["response"] == "I could not query incidents."


def test_query_incidents_clamps_limit():
    query = FakeQuery()

    result = deepseek._tool_query_incidents(FakeSession(query), limit=999)

    assert query.limited_to == 50
    assert result == {"results": [], "count": 0}


@pytest.mark.asyncio
async def test_trigger_supervity_workflow_writes_audit_log(monkeypatch):
    calls = []

    monkeypatch.setattr(
        deepseek,
        "auto_settings",
        lambda: ("https://auto.example", "key", "workflow-1", None),
    )

    async def trigger(workflow_id, overrides):
        assert workflow_id == "workflow-1"
        assert overrides == {}
        return {"run_id": "run-1", "status": "running"}

    async def log(**kwargs):
        calls.append(kwargs)

    monkeypatch.setattr(deepseek, "trigger_workflow_run", trigger)
    monkeypatch.setattr(deepseek.audit, "log", log)

    result = await deepseek._tool_trigger_supervity_workflow(
        FakeSession(), reason="Investigate exposure", user={"sub": "operator-1"}
    )

    assert result["run_id"] == "run-1"
    assert calls[0]["action"] == "ai_manager.trigger_orchestrator"
    assert calls[0]["resource_id"] == "run-1"
