# Plan: DeepSeek Tool-Calling Brain for the AI Manager Chatbot

## Summary
Give the full-page AI Manager chat (`/ai/manager`) a real LLM brain: every user
message goes to DeepSeek's chat-completions API first. DeepSeek decides, per
turn, whether to answer directly, call one of several read-only "query the
database" tools, or call a "trigger the Supervity orchestrator" tool — then
replies in natural language. The existing SSE event contract the frontend
already parses is reused unchanged; only the endpoint it points at and the
backend behind it change.

## User Story
As an operator using the AI Manager chat,
I want to ask questions about incidents/inventory/suppliers or ask the system
to kick off an orchestration run,
So that I get a grounded natural-language answer or a started run without
leaving the chat or knowing which API to call.

## Problem → Solution
**Current**: AI Manager chat is a dumb proxy — every message is forwarded
verbatim to Supervity's orchestrator via `POST /api/agent/trigger/stream`
(`app/routers/agent.py`), which ignores the free-text `message` entirely
(orchestrator "V2" only reads structured inputs). There is no LLM in this
chat, no database Q&A, and no way to just ask a question without kicking off
a full orchestration run.
**Solution**: A new `POST /api/chat/threads/{thread_id}/respond/stream`
endpoint in `app/routers/chat.py` runs a bounded DeepSeek tool-calling loop
(`app/services/deepseek.py`) against the thread's history, streaming SSE
progress events the frontend's existing consumer already understands, and
returning a synthesized final answer that the frontend persists exactly as
it does today.

## Metadata
- **Complexity**: Large
- **Source PRD**: N/A
- **PRD Phase**: N/A
- **Estimated Files**: 8 (2 create, 6 update)

---

## UX Design

### Before
```
┌──────────────────────────────────────────────┐
│ AI Manager (/ai/manager)                      │
│                                                │
│ User: "which supplier is most at risk?"       │
│ → POST /api/agent/trigger/stream               │
│   (message is recorded but NOT read by the    │
│    orchestrator — it just runs its configured  │
│    workflow with no awareness of the question) │
│ Manager: "Auto orchestration run-123 started   │
│           with status running."                │
└──────────────────────────────────────────────┘
```

### After
```
┌──────────────────────────────────────────────┐
│ AI Manager (/ai/manager)                      │
│                                                │
│ User: "which supplier is most at risk?"       │
│ → POST /api/chat/threads/9/respond/stream      │
│   DeepSeek reads the question, calls           │
│   query_supplier_tiers + query_incidents,      │
│   then answers directly.                       │
│ Live steps shown: "Querying supplier tiers ·   │
│   completed", "Querying incidents · completed" │
│ Manager: "Supplier SUP-104 has 3 open high-    │
│           severity incidents tied to..."       │
│                                                │
│ User: "ok, start the orchestrator for it"      │
│ Live steps: "Triggering Supervity orchestrator │
│   · completed"                                 │
│ Manager: "Started run wf-run-8842 (status:     │
│           running). Ask me to check its status │
│           any time."                            │
└──────────────────────────────────────────────┘
```

### Interaction Changes
| Touchpoint | Before | After | Notes |
|---|---|---|---|
| `AIManagerContext.triggerMessage` stream call | `POST /api/agent/trigger/stream` with `{message, prompt, source}` | `POST /api/chat/threads/{id}/respond/stream` with no body | Same `apiClient.stream` + SSE consumer, only URL/body change |
| Live step labels | Supervity workflow/activity step names | Tool names ("Querying incidents", "Triggering Supervity orchestrator") | Reuses the same `activity-run` event shape |
| Final answer | Orchestrator's own text or a generic "started with status X" line | DeepSeek's natural-language synthesis, grounded in tool results | |
| Floating "Ask AI" modal (`components/ai/AIManager.tsx`, `/api/agent/trigger`) | Unchanged | Unchanged | Out of scope — see NOT Building |

---

## Mandatory Reading

| Priority | File | Lines | Why |
|---|---|---|---|
| P0 | `app/routers/agent.py` | 1-60, 110-175 | `_auto_settings`/`_auto_headers`/`trigger_agent` — the exact trigger-and-register-run logic to extract into `supervity.py` |
| P0 | `app/services/supervity.py` | 1-60, 330-420 | Existing service-layer patterns (`auto_settings`, `auto_json`, `get_workflow_run_detail`, `execute_workflow_for_result`) to mirror for the new `trigger_workflow_run` helper and for the `get_workflow_run_status` tool |
| P0 | `app/routers/chat.py` | whole file | Thread/message CRUD, `_owner`/`_owned_thread` ownership pattern the new endpoint must reuse |
| P0 | `frontend/src/context/AIManagerContext.tsx` | 100-260, 330-420, 393-520 | The SSE event vocabulary (`connected`, `activity-run`, `thinking`, `human-review`, `result`, `error`, `ping`) already implemented client-side — the new endpoint must speak this exact contract |
| P1 | `app/models/commandcenter.py`, `app/models/insights.py`, `app/models/workbench.py` | whole files | Column-accurate schema for the query tools — do not invent columns |
| P1 | `app/routers/commandcenter.py` | 1-115 | `list_incidents`/`get_kpis` query shape to mirror for `query_incidents`/`query_command_center_kpis` tools |
| P1 | `app/routers/workbench.py` | 1-60 | Cross-router import precedent (`from .agent import _activity_message`) — justifies importing `_sse_event` from `agent.py` into `chat.py` instead of duplicating it |
| P2 | `tests/test_supervity_integration.py` | whole file | Test style to mirror: plain pytest functions, no fixtures/DB, `SimpleNamespace` fakes |
| P2 | `README.md` | 269-296, 388-398 | "Supervity Workbench audit and LLM insights" section documents the current chat proxy behavior and must be updated to describe the new flow |

## External Documentation

| Topic | Source | Key Takeaway |
|---|---|---|
| DeepSeek chat completions | `https://api-docs.deepseek.com/api/create-chat-completion` | `POST https://api.deepseek.com/chat/completions`, OpenAI-compatible body (`model`, `messages`, `tools`, `tool_choice`), Bearer auth |
| DeepSeek tool calling | `https://api-docs.deepseek.com/guides/tool_calls` | Tool schema is `{"type":"function","function":{name,description,parameters}}` (JSON Schema). Assistant reply carries `tool_calls: [{id, type:"function", function:{name, arguments (JSON string)}}]`. Send results back as `{"role":"tool","tool_call_id":..., "content":...}` appended to `messages`, then call again |
| DeepSeek model names | same tool-calling guide | Current models are `deepseek-v4-flash` and `deepseek-v4-pro` (as of Aug 2026 docs); flash supports tool calling and is the right default for a multi-round tool loop — configure via `DEEPSEEK_MODEL` env var so this can move without a code change |

```
KEY_INSIGHT: DeepSeek's function-calling wire format is byte-for-byte the OpenAI convention (tools/tool_calls/tool_call_id/role:"tool").
APPLIES_TO: app/services/deepseek.py request/response handling
GOTCHA: "the model does not always generate valid JSON, and may hallucinate parameters" per DeepSeek's own docs — wrap each tool_call's `json.loads(arguments)` and treat failures as a tool error message fed back to the model, not a crash.
```

```
KEY_INSIGHT: Model names have moved from the older deepseek-chat/deepseek-reasoner naming to deepseek-v4-flash/deepseek-v4-pro.
APPLIES_TO: DEEPSEEK_MODEL default in .env.example and deepseek_settings()
GOTCHA: Do not hardcode the model name in code — read it from env with a sane default so it can be bumped without a deploy.
```

---

## Patterns to Mirror

### SERVICE_SETTINGS_PATTERN
// SOURCE: app/services/supervity.py:36-44
```python
def auto_settings() -> tuple[str, str, str | None, str | None]:
    api_key = os.getenv("AUTO_API_KEY")
    workflow_id = os.getenv("AUTO_WORKFLOW_ID")
    active_org = os.getenv("AUTO_ACTIVE_ORG") or os.getenv("AUTO_ORG_KEY")
    base_url = os.getenv("AUTO_API_URL", "https://auto.supervity.ai").rstrip("/")
    if not api_key:
        raise HTTPException(status_code=503, detail="AUTO_API_KEY is not configured")
    return base_url, api_key, workflow_id, active_org
```
`deepseek_settings()` follows this exact shape: read env, 503 if the API key is missing.

### JSON_RESPONSE_GUARD_PATTERN
// SOURCE: app/services/supervity.py:180-193
```python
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
```
Mirror this exactly for `deepseek_json()`.

### SSE_HELPER_AND_EVENT_LOOP
// SOURCE: app/routers/agent.py:220-222, 470-520
```python
def _sse_event(event: str, payload: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, default=str)}\n\n"
```
`chat.py` imports this directly (`from .agent import _sse_event`) — same precedent as
`workbench.py` importing `_activity_message` from `agent.py`. Do not duplicate it.

### OWNED_THREAD_PATTERN
// SOURCE: app/routers/chat.py:29-38
```python
def _owned_thread(db: Session, thread_id: int, owner: str) -> ChatThread:
    thread = (
        db.query(ChatThread)
        .filter(ChatThread.id == thread_id, ChatThread.owner == owner)
        .first()
    )
    if thread is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return thread
```
The new streaming endpoint must call `_owner(user)` / `_owned_thread(...)` before
touching a thread — this is the one real trust boundary in this feature (one
user must never read or drive another user's conversation).

### QUERY_TOOL_PATTERN (read-only, whitelisted)
// SOURCE: app/routers/commandcenter.py:110-121
```python
@router.get("/incidents", response_model=IncidentListResponse)
def list_incidents(limit: int = Query(100, ge=1, le=500), db: Session = Depends(get_db)):
    incidents = (
        db.query(Incident)
        .order_by(Incident.updated_at.desc(), Incident.received_at.desc())
        .limit(limit)
        .all()
    )
    return {"incidents": [model_to_dict(row) for row in incidents]}
```
Every `query_*` tool function is this same shape — a bounded, filtered
`db.query(Model)...limit(n).all()` mapped through `model_to_dict` — never a
freeform SQL string.

### SERIALIZATION_PATTERN
// SOURCE: app/routers/_utils.py
```python
def model_to_dict(instance: Any) -> dict[str, Any]:
    return {
        attribute.key: getattr(instance, attribute.key)
        for attribute in inspect(instance).mapper.column_attrs
    }
```
Use directly — it already exists, do not reimplement it.

### CROSS_ROUTER_REUSE_PATTERN (precedent for extraction)
// SOURCE: app/routers/workbench.py:20-29
```python
from ..services.supervity import (
    auto_is_configured,
    get_user_form_html,
    get_workflow_run_detail,
    list_user_forms,
    referenced_run_ids,
    workflow_run_details_for_case,
)
from .agent import _activity_message
```
Confirms the codebase already treats `services/supervity.py` as the shared
Auto client and freely imports small router helpers across router modules —
this justifies moving the trigger logic out of `agent.py` and into
`supervity.py` so both the HTTP route and the new DeepSeek tool can call it.

### TEST_STRUCTURE
// SOURCE: tests/test_supervity_integration.py:1-25
```python
from app.services.supervity import contains_identifier, referenced_run_ids

def test_referenced_run_ids_find_nested_queue_references():
    package = {...}
    assert referenced_run_ids(package) == [...]
```
Plain functions, no classes/fixtures, no live DB — import the pure function
and assert. Mirror this for `tests/test_deepseek_service.py`.

---

## Files to Change

| File | Action | Justification |
|---|---|---|
| `app/services/deepseek.py` | CREATE | DeepSeek client, tool registry, bounded tool-calling loop |
| `tests/test_deepseek_service.py` | CREATE | Cover tool-call loop termination, bad-JSON tool args, and the tool dispatch table |
| `app/services/supervity.py` | UPDATE | Add `trigger_workflow_run(workflow_id, overrides)` extracted from `agent.py`'s inline trigger logic, so both the HTTP route and the new tool share one implementation |
| `app/routers/agent.py` | UPDATE | `trigger_agent()` calls the new `supervity.trigger_workflow_run` instead of inlining the same ~40 lines (removes duplication, behavior unchanged) |
| `app/routers/chat.py` | UPDATE | Add `POST /threads/{thread_id}/respond/stream` |
| `.env.example` | UPDATE | Add `DEEPSEEK_API_KEY`, `DEEPSEEK_API_URL`, `DEEPSEEK_MODEL`, `DEEPSEEK_API_TIMEOUT_SECONDS` |
| `frontend/src/context/AIManagerContext.tsx` | UPDATE | Point `triggerMessage`'s stream call at the new endpoint; drop the now-unused `message/prompt/source` stream body (the message is already persisted via the existing `POST /threads/{id}/messages` call right before it) |
| `README.md` | UPDATE | Rewrite the "Supervity Workbench audit and LLM insights" paragraph describing the chat proxy, document new env vars |

## NOT Building

- Token-level streaming of DeepSeek's own text generation — SSE is used for
  tool-call *progress* only; the final answer is sent as one complete
  `result` event, matching how the frontend already renders it (whole-string
  updates, not token deltas).
- Freeform/generated SQL — rejected in favor of whitelisted parameterized
  tools per the confirmed decision.
- Updating the separate floating "Ask AI" modal
  (`frontend/src/components/ai/AIManager.tsx` + `AIContext`, which calls
  non-streaming `POST /api/agent/trigger`) — different component, different
  context, out of scope for this pass.
- Detecting a Supervity "human review required" pause from inside the
  `trigger_supervity_workflow` tool call itself — the trigger call only
  waits for the run to *register*, not to reach a pause state; a paused run
  is only observable via a later `get_workflow_run_status` call. A true
  live human-review handoff mid-tool-call is a follow-up.
- Write/mutate tools (creating incidents, resolving workbench items, editing
  policies) — every DB tool in this pass is read-only.
- Per-message workflow_id override from chat — the tool always uses the
  server-configured `AUTO_WORKFLOW_ID`; `/api/agent/trigger` already covers
  the override case for other callers.
- New Alembic migration — no new tables/columns; tool-call scratchpad
  messages are never persisted, only the final assistant text (existing
  `chat_messages` schema already supports this).

---

## Step-by-Step Tasks

### Task 1: Extract shared Supervity trigger helper
- **ACTION**: In `app/services/supervity.py`, add `async def trigger_workflow_run(workflow_id: str, overrides: dict[str, Any]) -> dict[str, Any]`.
- **IMPLEMENT**: Move the body of `agent.py`'s `trigger_agent()` (the `_execution_fields` build + `client.stream(...)` POST to `/api/v1/workflow-runs/execute/stream` + read until the `workflow-run` event) here, keyed off `auto_settings()`/`auto_headers()`/`auto_json()` already in this file. Return the same `run` dict shape (`workflowRunId`/`id`, `status`).
- **MIRROR**: `SERVICE_SETTINGS_PATTERN`, `JSON_RESPONSE_GUARD_PATTERN` above; existing `_execution_fields`/`_declared_inputs` helpers in `agent.py` move here too (they're only used by this call).
- **IMPORTS**: `httpx`, `json`, `os`, `Any` already imported in `supervity.py`.
- **GOTCHA**: `agent.py` currently defines its own private `_auto_settings`/`_auto_headers`/`_auto_json` that duplicate `supervity.py`'s public `auto_settings`/`auto_headers`/`auto_json`. Do not create a third copy — have the moved code use the `supervity.py` originals.
- **VALIDATE**: `python -m pytest tests/test_supervity_integration.py -v` still passes; `POST /api/agent/trigger` manually still returns a `run_id`/`status`.

### Task 2: Update `agent.py` to call the shared helper
- **ACTION**: Replace `trigger_agent()`'s inline body with a call to `supervity.trigger_workflow_run(workflow_id, dict(trigger.inputs))`.
- **IMPLEMENT**: Keep the response-shaping (`run_id`, `status`, `response` sentence) in the route; only the HTTP-calling internals move.
- **MIRROR**: existing thin-route-delegates-to-service pattern already used by `workbench.py` calling into `supervity.py`.
- **IMPORTS**: `from ..services.supervity import trigger_workflow_run`.
- **GOTCHA**: `/agent/trigger/stream` (the full SSE proxy used by the floating widget) stays untouched — only the non-streaming `/agent/trigger` route changes.
- **VALIDATE**: `python -m pytest tests/ -v`; manual `curl -X POST localhost:8001/api/agent/trigger -d '{"message":"test"}'`.

### Task 3: DeepSeek service — settings, client, tool registry
- **ACTION**: Create `app/services/deepseek.py`.
- **IMPLEMENT**:
  - `deepseek_settings() -> tuple[str, str, str, float]` returning `(base_url, api_key, model, timeout)` from `DEEPSEEK_API_URL` (default `https://api.deepseek.com`), `DEEPSEEK_API_KEY` (503 if unset), `DEEPSEEK_MODEL` (default `deepseek-v4-flash`), `DEEPSEEK_API_TIMEOUT_SECONDS` (default `60`).
  - `async def deepseek_json(response: httpx.Response) -> Any` — copy of `JSON_RESPONSE_GUARD_PATTERN`, HTTP 502 detail `"DeepSeek API returned HTTP {status}"` / `"...invalid JSON"`.
  - `TOOLS: list[dict]` — OpenAI/DeepSeek function-schema list for: `query_incidents(status?, limit?)`, `query_insights(incident_id?, limit?)`, `query_inventory_position(item_number?, location?, limit?)`, `query_workbench_queue(limit?)`, `query_supplier_tiers(supplier_id?, limit?)`, `query_command_center_kpis()`, `trigger_supervity_workflow(reason)`, `get_workflow_run_status(run_id)`.
  - `TOOL_HANDLERS: dict[str, Callable]` mapping each name to an implementation function (Task 4).
  - `MAX_TOOL_ITERATIONS = 5  # ponytail: hard ceiling on the tool loop, raise if a real conversation needs deeper chains`
- **MIRROR**: `SERVICE_SETTINGS_PATTERN`, `JSON_RESPONSE_GUARD_PATTERN`.
- **IMPORTS**: `httpx`, `json`, `os`, `logging`, `typing.Any/Callable`, `fastapi.HTTPException`, `sqlalchemy.orm.Session`.
- **GOTCHA**: Tool `parameters` schemas need `"additionalProperties": false` and every field's `type` explicit — DeepSeek (like OpenAI) is stricter about malformed schemas than it looks.
- **VALIDATE**: `python -c "from app.services.deepseek import TOOLS; import json; json.dumps(TOOLS)"` — must not raise.

### Task 4: DeepSeek service — query tool implementations
- **ACTION**: In the same file, implement each `TOOL_HANDLERS` entry as `def _tool_query_incidents(db: Session, status: str | None = None, limit: int = 20) -> dict`, etc.
- **IMPLEMENT**: Each is a thin, bounded, sync SQLAlchemy query (`limit` clamped `1..50`) returning `{"results": [model_to_dict(row) ...], "count": n}`. Source models:
  - `query_incidents` → `app.models.commandcenter.Incident`, optional `.filter(func.lower(Incident.status) == status.lower())`
  - `query_insights` → `app.models.insights.AIInsight`, optional `incident_id` filter, `status` restricted to `{"active","pending","published"}` like `insights.py`'s `VISIBLE_STATUSES`
  - `query_inventory_position` → `app.models.commandcenter.InventoryPosition`, optional `item_number`/`location` filters
  - `query_workbench_queue` → `app.models.workbench.EscalationQueue`, status in `workbench.py`'s `OPEN_QUEUE_STATUSES`
  - `query_supplier_tiers` → `app.models.insights.SupplierTier`, optional `supplier_id` (matches either `parent_supplier_id` or `depends_on_supplier_id`)
  - `query_command_center_kpis` → reuse the aggregate logic already in `commandcenter.py`'s `get_kpis` (import and call it directly with a fresh `db` — it already returns a plain dict)
  - `trigger_supervity_workflow` → `async def`, calls `supervity.trigger_workflow_run(configured_workflow_id, {})`, then `await audit.log(action="ai_manager.trigger_orchestrator", actor=user, description=reason, resource_type="workflow_run", resource_id=run.get("run_id"))`
  - `get_workflow_run_status` → `async def`, calls `supervity.get_workflow_run_detail(run_id)` directly (already exists, zero new logic)
- **MIRROR**: `QUERY_TOOL_PATTERN`, `SERIALIZATION_PATTERN`.
- **IMPORTS**: `from ..models.commandcenter import Incident, InventoryPosition`, `from ..models.insights import AIInsight, SupplierTier`, `from ..models.workbench import EscalationQueue`, `from ..routers._utils import model_to_dict`, `from ..routers.commandcenter import get_kpis`, `from .supervity import trigger_workflow_run, get_workflow_run_detail, auto_settings`, `from .audit import audit`.
- **GOTCHA**: sync DB tool handlers get called from an async SSE generator (Task 6) — the caller must wrap each sync handler in `fastapi.concurrency.run_in_threadpool(...)`, never call it directly, or a slow query blocks the whole event loop mid-stream for every other concurrent request.
- **VALIDATE**: unit tests in Task 8 call each handler against a fake `Session`/query chain.

### Task 5: DeepSeek service — the tool-calling loop
- **ACTION**: Add `async def run_chat_turn(db: Session, thread: ChatThread, user: dict, emit: Callable[[str, dict], Awaitable[None]]) -> str`.
- **IMPLEMENT**:
  1. Load `db.query(ChatMessage).filter(thread_id=thread.id).order_by(id.asc()).all()`, map `role == "manager"` → `"assistant"`, else `"user"`, build `messages = [{"role":"system","content": SYSTEM_PROMPT}] + mapped_history`.
  2. Loop up to `MAX_TOOL_ITERATIONS`: POST to `{base_url}/chat/completions` with `{model, messages, tools: TOOLS, tool_choice: "auto", temperature: 0.2}`; `await deepseek_json(...)`.
  3. If `message.tool_calls` is empty → `return message.content` (final answer).
  4. Else, append the assistant message (with its `tool_calls`) to `messages`; for each tool call: `await emit("activity-run", {"content": {"stepName": <friendly name>, "status": "running"}})`, `json.loads(call.function.arguments)` (catch `ValueError` → tool error string, do not crash), dispatch via `TOOL_HANDLERS` (through `run_in_threadpool` for sync ones, `await` for async ones), `await emit("activity-run", {"content": {"stepName": ..., "status": "completed"}})`, append `{"role": "tool", "tool_call_id": call.id, "content": json.dumps(result, default=str)}`.
  5. If the loop exhausts `MAX_TOOL_ITERATIONS` without a final answer, return a fixed fallback string rather than looping forever.
- **MIRROR**: none directly — this is the one genuinely new piece of control flow in the feature; keep it a single function, no framework.
- **IMPORTS**: `from fastapi.concurrency import run_in_threadpool`, `from ..models.chat import ChatMessage, ChatThread`.
- **GOTCHA**: `SYSTEM_PROMPT` must explicitly tell DeepSeek to call a query tool before asserting any incident/inventory/supplier fact, and that `trigger_supervity_workflow` starts a long-running run rather than waiting for it — grounding this correctly is what makes the feature trustworthy rather than a hallucination risk.
- **VALIDATE**: unit tests in Task 8 (mocked `httpx`).

### Task 6: New streaming chat endpoint
- **ACTION**: In `app/routers/chat.py`, add `POST /threads/{thread_id}/respond/stream`.
- **IMPLEMENT**: An async generator that yields `connected`, then relays `activity-run` events straight out of `run_chat_turn` as it executes tools, then a final `result` event, catching `HTTPException` into an `error` event. Prefer making `run_chat_turn` itself an `async def run_chat_turn(...) -> AsyncIterator[tuple[str, dict]]` that yields `("activity-run", {...})` for each tool call and a final `("result", {"response": ..., "status": "completed"})`, so `respond_stream`'s generator just does `async for event, payload in run_chat_turn(db, thread, user): yield _sse_event(event, payload)` — no queue/task juggling needed.
  ```python
  @router.post("/threads/{thread_id}/respond/stream")
  async def respond_stream(
      thread_id: int,
      db: Session = Depends(get_db),
      user: dict = Depends(get_current_user),
  ):
      thread = _owned_thread(db, thread_id, _owner(user))

      async def events():
          yield _sse_event("connected", {"status": "connecting"})
          try:
              async for event, payload in run_chat_turn(db, thread, user):
                  yield _sse_event(event, payload)
          except HTTPException as exc:
              yield _sse_event("error", {"error": str(exc.detail)})

      return StreamingResponse(
          events(),
          media_type="text/event-stream",
          headers={
              "Cache-Control": "no-cache, no-transform",
              "Connection": "keep-alive",
              "X-Accel-Buffering": "no",
          },
      )
  ```
- **MIRROR**: `SSE_HELPER_AND_EVENT_LOOP`, `OWNED_THREAD_PATTERN`; `StreamingResponse` headers copied verbatim from `agent.py`'s `stream_agent`.
- **IMPORTS**: `from fastapi.responses import StreamingResponse`, `from .agent import _sse_event`, `from ..services.deepseek import run_chat_turn`.
- **GOTCHA**: this changes Task 5's signature from "callback-based" to "async-generator-returning" — keep both tasks consistent on this shape (async generator, no `emit` callback, no queue).
- **VALIDATE**: `curl -N -X POST localhost:8001/api/chat/threads/1/respond/stream` (after seeding a thread) streams `connected` → zero or more `activity-run` → `result`.

### Task 7: Frontend — point the AI Manager at the new endpoint
- **ACTION**: In `frontend/src/context/AIManagerContext.tsx`, change the stream call inside `triggerMessage`.
- **IMPLEMENT**: Replace
  ```ts
  const response = await apiClient.stream('/api/agent/trigger/stream', {
    message, prompt: message, source: 'ai-manager',
  })
  ```
  with
  ```ts
  const response = await apiClient.stream(
    `/api/chat/threads/${threadId}/respond/stream`
  )
  ```
  placed after the existing `POST /api/chat/threads/${threadId}/messages` call (which already persists the user's message and must still run first, unchanged).
- **MIRROR**: the surrounding event-handling code (`connected`, `activity-run`, `thinking`, `human-review`, `result`, `error`, `ping` branches) is left completely as-is — that's the point of matching the SSE contract server-side.
- **IMPORTS**: none new.
- **GOTCHA**: `workflow-run` events will simply never fire from the new endpoint (this feature doesn't emit them) — that branch in `AIManagerContext.tsx` becomes dead code for this path but must stay, since the floating "Ask AI" widget's flow is unaffected and unrelated code paths shouldn't be touched.
- **VALIDATE**: `cd frontend && npm run build` (or `tsc --noEmit`); manual browser test in Task "Manual Validation".

### Task 8: Tests
- **ACTION**: Create `tests/test_deepseek_service.py`.
- **IMPLEMENT**: Mirror `TEST_STRUCTURE` — plain functions, mock `httpx.AsyncClient.post` (via `unittest.mock.patch` or a small fake client class), `SimpleNamespace`/fake `Session.query(...)` chains where a DB tool is tested directly. Cover:
  - `TOOLS` is valid JSON and every entry has `function.name` in `TOOL_HANDLERS`.
  - `run_chat_turn` yields a final `result` event with the model's `content` when the first DeepSeek response has no `tool_calls`.
  - `run_chat_turn` executes a tool, yields matching `activity-run` running/completed events, appends the `role:"tool"` message with the right `tool_call_id`, and calls DeepSeek a second time.
  - `run_chat_turn` stops at `MAX_TOOL_ITERATIONS` and yields the fallback string when DeepSeek keeps requesting tools forever (fake client always returns `tool_calls`).
  - malformed `function.arguments` JSON is fed back as a tool error, not raised.
- **MIRROR**: `TEST_STRUCTURE`.
- **IMPORTS**: `pytest`, `pytest-asyncio` (already a dependency), `unittest.mock`.
- **GOTCHA**: don't spin a real DB or make real HTTP calls — everything here is pure/mocked, matching every existing test file in `tests/`.
- **VALIDATE**: `python -m pytest tests/test_deepseek_service.py -v`.

---

## Testing Strategy

### Unit Tests
| Test | Input | Expected Output | Edge Case? |
|---|---|---|---|
| `test_run_chat_turn_direct_answer` | DeepSeek returns content, no tool_calls | Yields one `result` event with that content verbatim | No |
| `test_run_chat_turn_single_tool_round_trip` | DeepSeek requests `query_incidents`, then answers | `activity-run` events emitted, tool result appended, final `result` event returned | No |
| `test_run_chat_turn_hits_iteration_ceiling` | DeepSeek always returns tool_calls | Loop stops at `MAX_TOOL_ITERATIONS`, fallback `result` event returned | Yes — runaway loop |
| `test_tool_arguments_invalid_json` | `function.arguments = "{not json"` | Tool error message fed back to model, no exception raised | Yes |
| `test_query_incidents_clamps_limit` | `limit=999` | Clamped to 50 | Yes |
| `test_trigger_supervity_workflow_writes_audit_log` | tool invoked | `audit.log` called with `action="ai_manager.trigger_orchestrator"` | No |

### Edge Cases Checklist
- [x] Empty thread history (first message ever) — system prompt + one user message only
- [x] DeepSeek returns malformed tool arguments
- [x] Tool loop never converges (ceiling enforced)
- [x] `DEEPSEEK_API_KEY` unset → 503, not a stack trace
- [x] Supervity `AUTO_API_KEY` unset while `trigger_supervity_workflow` is called → tool result carries the error, DeepSeek relays it in plain language instead of the whole stream crashing
- [ ] Concurrent access — out of scope; each request owns its own `db`/`httpx` clients already, no shared mutable state introduced

---

## Validation Commands

### Static Analysis
```bash
cd /Users/limjiale/AutoPilot-Bonk
python -m py_compile app/services/deepseek.py app/routers/chat.py app/services/supervity.py app/routers/agent.py
cd frontend && npx tsc --noEmit
```
EXPECT: Zero errors

### Unit Tests
```bash
python -m pytest tests/test_deepseek_service.py tests/test_supervity_integration.py -v
```
EXPECT: All tests pass

### Full Test Suite
```bash
python -m pytest tests/ -v
```
EXPECT: No regressions

### Database Validation
```bash
alembic upgrade head   # no-op for this feature — confirms no drift, no new migration needed
```
EXPECT: Already at head

### Browser Validation
```bash
make up   # or: docker compose up
```
Open `http://localhost:3001/ai/manager`, ask a DB question ("show open incidents"), then ask it to trigger the orchestrator.
EXPECT: Live steps show tool names, final answer is grounded prose, no console errors.

### Manual Validation
- [ ] Set `DEEPSEEK_API_KEY` in `.env`, restart backend, confirm chat responds instead of 503
- [ ] Ask "what's our current exposure?" → expect `query_command_center_kpis` tool call visible in live steps
- [ ] Ask "show suppliers tied to incident INC-xxx" → expect `query_supplier_tiers`/`query_incidents`
- [ ] Ask "start the orchestrator" → expect `trigger_supervity_workflow`, a run ID in the reply, and a new row in `/api/admin/audit`
- [ ] Unset `DEEPSEEK_API_KEY` → chat surfaces a clean error via the `error` SSE event, not a broken UI
- [ ] Two different users' threads never leak into each other's tool-calling context (ownership check)

---

## Acceptance Criteria
- [ ] All tasks completed
- [ ] All validation commands pass
- [ ] Tests written and passing
- [ ] No type errors
- [ ] No lint errors
- [ ] Matches UX design (live tool-call steps → grounded final answer)

## Completion Checklist
- [ ] Code follows discovered patterns (service settings, JSON guard, owned-thread, query-tool shape)
- [ ] Error handling matches codebase style (`HTTPException` with the same status-code conventions as `supervity.py`)
- [ ] Logging follows codebase conventions (no new logging framework)
- [ ] Tests follow test patterns (plain functions, mocked I/O)
- [ ] No hardcoded values (model name, base URL, timeouts all env-driven)
- [ ] README updated
- [ ] No unnecessary scope additions (floating widget, write-tools, freeform SQL all explicitly deferred)
- [ ] Self-contained — no questions needed during implementation

## Risks
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| DeepSeek tool-calling loop runs long, blocking the SSE stream open | Medium | Medium | `MAX_TOOL_ITERATIONS = 5` ceiling + `DEEPSEEK_API_TIMEOUT_SECONDS` per-call timeout |
| Sync DB tool calls block the event loop during an async stream | Medium | High (stalls other requests) | Mandatory `run_in_threadpool` wrapping, called out explicitly in Task 4/5 GOTCHA |
| DeepSeek model name changes again before implementation | Low | Low | Model is env-driven (`DEEPSEEK_MODEL`), not hardcoded |
| Malformed tool-call JSON from DeepSeek | Medium | Low | Caught and fed back as a tool error, not raised |
| Scope creep into the floating "Ask AI" widget | Medium | Medium | Explicitly listed under NOT Building |

## Notes
- Architecture and DB-query safety scope were confirmed with the user before
  this plan was written: DeepSeek is the tool-calling brain (not a parallel
  mode), and database access is whitelisted read-only tool functions (not
  freeform SQL).
- This repo is a hackathon template whose brief says "LLMs power policies and
  insights, Auto powers orchestration — don't mix these up." This feature
  intentionally does mix them, at the user's explicit request, scoped to the
  AI Manager chat only — Policies/Insights generation pipelines are untouched.
- Additional tool ideas intentionally deferred rather than bundled in:
  triggering AI Insight generation from chat, evaluating a policy on demand,
  and write-capable tools (resolve a workbench item, ack an incident). Each
  would need its own authz/audit consideration and is a natural follow-up
  plan, not part of this one.
