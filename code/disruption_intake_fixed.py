# =====================================================================
# Disruption Intake — corrected node implementations (4 nodes)
#
# Fixes applied:
#   1. suppliers.supplier_id -> suppliers.id  (column does not exist)
#   2. PO-line supplier filter -> join via purchase_order_headers
#   3. contracts.item_number filter removed (column does not exist)
#   4. notice_type vocabulary aligned to the database set
#   5. bare uuid4() fabrication removed from both nodes
#   6. notice row now written with all available columns + backfilled
#   7. idempotency_key now written (was always null -> unique guard inert)
#   8. incidents.received_at now written
#   9. fuzzy threshold scale normalised + read from config
#  10. inactive-twin guard added to identity resolution
#  11. merge-duplicates upsert -> ignore-duplicates (no silent overwrite)
#  12. node 2 consumes node 1's cleaned text instead of re-parsing raw input
#
# Input form for this operator must be:
#   Notice ID (optional, ^DN-)  |  Raw Notice Data (required)
#   Channel (email|teams|manual) |  Fuzzy Match Minimum Confidence (0-1)
# "Incident ID" must NOT be an input — this operator produces it.
# =====================================================================


# =====================================================================
# NODE 1 of 4 — Upsert Raw Notice
# =====================================================================
import os
import sys
import json
import httpx
from datetime import datetime, timezone, timedelta
from IPython.display import HTML, display

MYT = timezone(timedelta(hours=8))          # operations run UTC+8, not UTC

# Database notice_type vocabulary. The classifier MUST emit from this set —
# the previous enum (delay/short_ship/port_cut_off/price_capacity) shared zero
# values with the database, so every downstream type branch missed.
DB_NOTICE_TYPES = {
    "supplier_delay",
    "demand_spike",
    "quality_hold",
    "port_cutoff_miss",
    "supplier_shutdown",
    "other",
}


def _sb_env():
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise RuntimeError("Supabase configuration (URL or Service Role Key) is missing.")
    return url.rstrip("/"), key


def _sb_headers(key, prefer=None):
    h = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    if prefer:
        h["Prefer"] = prefer
    return h


async def step_upsert_notice_run():
    step_id = "upsert_notice"
    sb_url, sb_key = _sb_env()

    raw_notice_id = str(user_inputs.get("notice_id") or "").strip()
    raw_payload = user_inputs.get("notice_data")
    channel = str(user_inputs.get("channel") or "manual").strip().lower()

    # --- Unwrap the payload ONCE, here. Nodes 2-4 consume notice_text.
    # Previously node 1 unwrapped the dict but node 2 re-read the raw input and
    # stringified it, so the LLM saw Python dict braces instead of prose.
    if isinstance(raw_payload, dict):
        notice_text = (
            raw_payload.get("extracted_message")
            or raw_payload.get("message_body")
            or raw_payload.get("body_text")
            or ""
        )
    else:
        notice_text = str(raw_payload or "")
    notice_text = notice_text.strip()

    # --- Guard the inversion. This operator CREATES incidents; an incident key
    #     is never a valid input to it.
    if raw_notice_id.upper().startswith("INC-"):
        raise ValueError(
            f"incident_id_supplied_expected_notice_id: '{raw_notice_id}' is an incident "
            "key. This node ingests a disruption NOTICE and emits incident_id as output. "
            "Supply a DN- notice id, or leave blank to auto-generate."
        )
    if len(raw_notice_id) > 60 and raw_notice_id.endswith("=="):
        raise ValueError(
            "graph_message_id_supplied_expected_notice_id: an Outlook message id was "
            "supplied where a DN- notice id is required."
        )

    # --- No bare uuid4. Every generated key conforms to the DN- convention so it
    #     can never masquerade as, or collide with, an incident key.
    notice_id = raw_notice_id or ("DN-" + datetime.now(MYT).strftime("%Y%m%d%H%M%S"))
    if not notice_id.upper().startswith("DN-"):
        raise ValueError(f"notice_id_format_invalid: '{notice_id}' must start with 'DN-'.")

    body_empty = not bool(notice_text)

    notices_url = f"{sb_url}/rest/v1/disruption_notices"
    exists = False

    async with httpx.AsyncClient(timeout=30.0) as client:
        # --- Existence check. No 'id' column fallback: the primary key is
        #     notice_id and guessing schema hid real failures.
        check = await client.get(
            notices_url,
            headers=_sb_headers(sb_key),
            params={"notice_id": f"eq.{notice_id}", "select": "notice_id"},
        )
        check.raise_for_status()
        exists = bool(check.json())

        if not exists:
            # --- Write every column known at intake time. The old insert wrote
            #     only notice_id + message_body, leaving 7 columns permanently
            #     null. item_number / supplier_id / notice_type / severity /
            #     confidence are backfilled by node 4 after extraction.
            insert_body = {
                "notice_id": notice_id,
                "received_at": datetime.now(MYT).isoformat(),  # TEXT column: raw form preserved
                "channel": channel,
                "message_body": notice_text,
            }
            post = await client.post(
                notices_url,
                headers=_sb_headers(sb_key, prefer="return=minimal"),
                json=insert_body,
            )
            if post.status_code >= 400:
                # Fail loudly. The old code retried against a guessed 'id' column
                # and never checked the response, so failures looked like success.
                print(f"Notice insert failed: {post.status_code} {post.text}", file=sys.stderr)
                post.raise_for_status()

    result = {
        "exists": exists,
        "notice_id": notice_id,
        "notice_text": notice_text,     # canonical text for nodes 2-4
        "channel": channel,
        "body_empty": body_empty,
    }
    user_inputs[step_id] = result
    print(json.dumps({k: v for k, v in result.items() if k != "notice_text"}, indent=2))

    badge = "ag-badge-neutral" if exists else ("ag-badge-warning" if body_empty else "ag-badge-success")
    label = "Existing Record" if exists else ("Ingested - Empty Body" if body_empty else "New Ingestion")
    display(HTML(f"""
    <div class="ag-root"><div class="ag-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h2 class="ag-h2">Notice Ingestion</h2>
        <span class="ag-badge {badge}">{label}</span>
      </div>
      <p class="ag-body"><span class="ag-muted">Notice ID</span>
         <span style="font-family:monospace;">{notice_id}</span></p>
      <p class="ag-body"><span class="ag-muted">Channel</span> {channel}</p>
      <p class="ag-body"><span class="ag-muted">Body</span>
         {len(notice_text)} characters</p>
    </div></div>
    """))


await step_upsert_notice_run()


# =====================================================================
# NODE 2 of 4 — Extract & Classify
# =====================================================================
import sys
import json
from datetime import datetime, timezone, timedelta, date
from typing import List, Optional
from pydantic import BaseModel, Field
from IPython.display import HTML, display

MYT = timezone(timedelta(hours=8))


class Step_ExtractAndClassify_Result(BaseModel):
    """Structured extraction result. notice_type is constrained to the DATABASE
    vocabulary — the previous enum shared no values with disruption_notices."""

    notice_type: str = Field(
        description=(
            "Classified disruption type. Exactly one of: supplier_delay, demand_spike, "
            "quality_hold, port_cutoff_miss, supplier_shutdown, other."
        )
    )
    item_number: Optional[str] = Field(default=None, description="SKU if present.")
    delay_days: Optional[int] = Field(
        default=None, description="Days delayed, only when explicitly stated."
    )
    effective_dates: List[str] = Field(
        default_factory=list, description="Effective/cut-off dates as YYYY-MM-DD."
    )
    quantities: Optional[str] = Field(default=None, description="Impacted quantities, if stated.")
    supplier_explicit_id: Optional[str] = Field(
        default=None, description="Explicit supplier identifier if stated in the body."
    )
    supplier_name_mention: Optional[str] = Field(
        default=None, description="Supplier name from the body. Never from an email domain."
    )
    human_readable_summary: str = Field(description="Short title, e.g. 'Supplier - Delay'.")
    date_in_past: bool = Field(description="True if any extracted date precedes today.")
    status: str = Field(description="'validated' or 'needs_human_triage'.")


async def step_extract_and_classify_run() -> None:
    step_id = "extract_and_classify"

    # --- Consume node 1's cleaned text. Do NOT re-read user_inputs["notice_data"]:
    #     that re-stringifies the dict and feeds '{'extracted_message': ...}' to the LLM.
    upstream = user_inputs.get("upsert_notice", {})
    text = str(upstream.get("notice_text") or "").strip()
    body_empty = bool(upstream.get("body_empty"))

    today: date = datetime.now(MYT).date()      # MYT, not utcnow()

    def triage(reason: str) -> Step_ExtractAndClassify_Result:
        return Step_ExtractAndClassify_Result(
            notice_type="other",
            item_number=None,
            delay_days=None,
            effective_dates=[],
            quantities=None,
            supplier_explicit_id=None,
            supplier_name_mention=None,
            human_readable_summary=f"Triage Required - {reason or 'unspecified'}",
            date_in_past=False,
            status="needs_human_triage",
        )

    # --- Broader placeholder detection. The old check only matched one exact
    #     prefix, so '{"extracted_message":"Manual entry fallback."}' reached the LLM.
    lowered = text.lower()
    PLACEHOLDERS = (
        "no disruption content extracted",
        "manual entry fallback",
        "n/a",
        "test",
    )
    is_placeholder = (
        body_empty
        or len(text) < 20
        or any(p in lowered for p in PLACEHOLDERS)
    )

    if is_placeholder:
        result = triage("Empty or placeholder notice body")
    else:
        system_prompt = (
            "You are a meticulous supply chain disruption analyst. Extract structured "
            "fields from a single free-form notice body.\n\n"
            f"Current date (Asia/Kuala_Lumpur): {today.isoformat()}.\n\n"
            "CLASSIFICATION — notice_type must be EXACTLY one of these database values:\n"
            "- supplier_delay: supplier states a shipment is late/delayed/postponed.\n"
            "- demand_spike: demand surge, forecast exceeded, consumption above plan.\n"
            "- quality_hold: QA hold, inspection pending, lot frozen, quarantine.\n"
            "- port_cutoff_miss: vessel/port/terminal cut-off missed, sailing missed.\n"
            "- supplier_shutdown: plant fire, closure, indefinite production halt.\n"
            "- other: none of the above clearly applies.\n"
            "Do NOT invent categories outside this list.\n\n"
            "EXTRACTION RULES:\n"
            "- Normalize all dates to YYYY-MM-DD.\n"
            "- delay_days ONLY when an explicit number of days is stated. Never infer.\n"
            "- item_number only if a concrete SKU appears; otherwise null.\n"
            "- supplier_name_mention from the BODY only. Never from a sender domain.\n"
            "- supplier_explicit_id only from an explicit identifier in the text.\n"
            "- If the body is unparseable or too thin to populate core fields, set "
            "  status='needs_human_triage'. Otherwise 'validated'.\n"
            "- Never fabricate. Leaving an optional field null is always acceptable.\n"
        )
        try:
            result = await call_ai_llm(
                system_prompt=system_prompt,
                user_prompt=text,
                response_schema_pydantic_model=Step_ExtractAndClassify_Result,
                model="gemini-3-flash-preview",
            )
        except Exception as e:
            print(f"extract_and_classify: LLM failed, routing to triage. {e}", file=sys.stderr)
            result = triage("LLM extraction failure")

    # --- Normalise against the DATABASE vocabulary.
    ntype = (result.notice_type or "other").strip().lower().replace("-", "_")
    if ntype not in DB_NOTICE_TYPES:
        ntype = "other"
    result.notice_type = ntype

    if result.status not in {"validated", "needs_human_triage"}:
        result.status = "needs_human_triage"

    # --- Recompute date_in_past deterministically.
    any_past = False
    for ds in (result.effective_dates or []):
        try:
            if datetime.strptime(str(ds)[:10], "%Y-%m-%d").date() < today:
                any_past = True
                break
        except Exception:
            continue
    result.date_in_past = any_past

    if not result.human_readable_summary:
        result.human_readable_summary = (
            f"{result.supplier_name_mention or 'Unknown Supplier'} - "
            f"{result.notice_type.replace('_', ' ').title()}"
        )

    user_inputs[step_id] = result.model_dump()
    print(f"extract_and_classify status={result.status} | type={result.notice_type} "
          f"| supplier={result.supplier_name_mention or 'Unknown'} "
          f"| item={result.item_number or 'None'}")

    badge = "ag-badge-success" if result.status == "validated" else "ag-badge-warning"
    dates_disp = ", ".join(result.effective_dates) if result.effective_dates else "None detected"
    display(HTML(f"""
    <div class="ag-root"><div class="ag-card">
      <h2 class="ag-h2">{result.human_readable_summary}</h2>
      <p class="ag-body"><span class="ag-muted">Status:</span>
        <span class="ag-badge {badge}">{result.status.replace('_',' ').title()}</span></p>
      <p class="ag-body"><span class="ag-muted">Category:</span> {result.notice_type}</p>
      <p class="ag-body"><span class="ag-muted">Item / SKU:</span> {result.item_number or 'Not Found'}</p>
      <p class="ag-body"><span class="ag-muted">Supplier:</span> {result.supplier_name_mention or 'Unknown'}</p>
      <p class="ag-body"><span class="ag-muted">Delay days:</span> {result.delay_days if result.delay_days is not None else 'Not stated'}</p>
      <p class="ag-body"><span class="ag-muted">Effective dates:</span> {dates_disp}</p>
    </div></div>
    """))


await step_extract_and_classify_run()


# =====================================================================
# NODE 3 of 4 — Resolve Supplier Identity
# =====================================================================
import os
import json
import httpx
from thefuzz import process, fuzz
from IPython.display import HTML, display


async def step_resolve_identity_exec():
    step_id = "resolve_identity"
    sb_url, sb_key = _sb_env()
    headers = _sb_headers(sb_key)

    extract = user_inputs.get("extract_and_classify", {})
    explicit_id = extract.get("supplier_explicit_id")
    name_mention = extract.get("supplier_name_mention")
    item_number = extract.get("item_number")

    identity_status = "ambiguous"
    method = "none"
    resolved_supplier_id = None
    candidates = []

    async with httpx.AsyncClient(timeout=30.0) as client:

        # --- Threshold: normalise scale and read the default from config rather
        #     than hardcoding 85. A 0-1 value passed against a 0-100 scorer made
        #     every supplier a candidate.
        raw_thr = user_inputs.get("fuzzy_match_min_confidence")
        if raw_thr is None:
            cfg = await client.get(
                f"{sb_url}/rest/v1/config",
                headers=headers,
                params={"key": "eq.fuzzy_match_min_confidence", "select": "value"},
            )
            raw_thr = cfg.json()[0]["value"] if cfg.status_code == 200 and cfg.json() else 0.80
        thr = float(raw_thr)
        min_score = thr * 100.0 if thr <= 1.0 else thr        # normalise to 0-100

        # ---------- Rung 1: explicit identifier ----------
        # FIX: suppliers has no 'supplier_id' column. Primary key is 'id'.
        # 'supplier_number' is a separate business code, so try both correctly.
        if explicit_id:
            for col in ("id", "supplier_number"):
                try:
                    r = await client.get(
                        f"{sb_url}/rest/v1/suppliers",
                        headers=headers,
                        params={col: f"eq.{explicit_id}", "select": "id,name,status"},
                    )
                    if r.status_code == 200 and r.json():
                        s = r.json()[0]
                        identity_status = "resolved"
                        method = "explicit"
                        resolved_supplier_id = int(s["id"])       # int4 column
                        candidates = [{
                            "supplier_id": int(s["id"]), "name": s["name"],
                            "status": s.get("status"), "score": 100,
                        }]
                        break
                except Exception:
                    continue

        # ---------- Rung 2: fuzzy name match ----------
        if identity_status == "ambiguous" and name_mention:
            r = await client.get(
                f"{sb_url}/rest/v1/suppliers",
                headers=headers,
                params={"select": "id,name,status"},        # FIX: was supplier_id,name
            )
            if r.status_code == 200:
                all_suppliers = r.json()
                # Collapse the double-spacing trap ("Kirana  Traders  LLC") so
                # duplicates score honestly against each other.
                def norm(s):
                    return " ".join((s or "").split())

                name_to_rows = {}
                for s in all_suppliers:
                    if s.get("name"):
                        name_to_rows.setdefault(norm(s["name"]), []).append(s)

                matches = process.extract(
                    norm(name_mention), list(name_to_rows.keys()),
                    scorer=fuzz.token_set_ratio, limit=None,
                )
                for matched_name, score in [(m[0], m[1]) for m in matches]:
                    if score >= min_score:
                        for s in name_to_rows[matched_name]:
                            candidates.append({
                                "supplier_id": int(s["id"]),
                                "name": s["name"],
                                "status": s.get("status"),
                                "score": int(score),
                            })

                # --- Inactive-twin guard. Where active and inactive suppliers tie
                #     on name, prefer active. If the ONLY match is inactive, stay
                #     ambiguous and escalate rather than silently using a dead supplier.
                active = [c for c in candidates if (c.get("status") or "").lower() == "active"]
                if len(candidates) == 1 and not active:
                    identity_status = "ambiguous"
                    method = "inactive_only"
                elif len(active) == 1:
                    identity_status = "resolved"
                    method = "fuzzy" if len(candidates) == 1 else "fuzzy_active_preferred"
                    resolved_supplier_id = active[0]["supplier_id"]
                elif len(active) > 1:
                    # ---------- Rung 3: item join ----------
                    if item_number:
                        viable = []
                        for c in active:
                            # FIX: purchase_order_lines has NO supplier_id. Supplier
                            # lives on the header; join through po_header_id.
                            hr = await client.get(
                                f"{sb_url}/rest/v1/purchase_order_headers",
                                headers=headers,
                                params={"supplier_id": f"eq.{c['supplier_id']}", "select": "id"},
                            )
                            header_ids = [str(h["id"]) for h in hr.json()] if hr.status_code == 200 else []
                            if header_ids:
                                lr = await client.get(
                                    f"{sb_url}/rest/v1/purchase_order_lines",
                                    headers=headers,
                                    params={
                                        "po_header_id": f"in.({','.join(header_ids)})",
                                        "item_number": f"eq.{item_number}",
                                        "select": "id",
                                    },
                                )
                                if lr.status_code == 200 and lr.json():
                                    viable.append(c)
                                    continue
                            # FIX: contracts has NO item_number column. Contract
                            # existence is a weak supplier-level signal only.
                            cr = await client.get(
                                f"{sb_url}/rest/v1/contracts",
                                headers=headers,
                                params={
                                    "supplier_id": f"eq.{c['supplier_id']}",
                                    "status": "eq.published",
                                    "select": "id",
                                },
                            )
                            if cr.status_code == 200 and cr.json():
                                viable.append(c)

                        if len(viable) == 1:
                            identity_status = "resolved"
                            method = "item_join"
                            resolved_supplier_id = viable[0]["supplier_id"]

    output = {
        "identity_status": identity_status,
        "method": method,
        "resolved_supplier_id": resolved_supplier_id,
        "candidates": candidates,
        "min_score_applied": min_score,
    }
    user_inputs[step_id] = output
    print(json.dumps(output, indent=2))

    badge = "ag-badge-success" if identity_status == "resolved" else "ag-badge-error"
    rows = "".join(
        f"<tr><td>{c['name']}</td><td>{c['supplier_id']}</td>"
        f"<td>{c.get('status','?')}</td><td>{c['score']}</td></tr>"
        for c in candidates
    )
    table = (
        f"<table class='ag-table'><thead><tr><th>Supplier</th><th>ID</th>"
        f"<th>Status</th><th>Score</th></tr></thead><tbody>{rows}</tbody></table>"
        if candidates else
        f"<p class='ag-body ag-muted'>No candidates for "
        f"'{name_mention or 'no name in body'}' at or above {min_score:.0f}.</p>"
    )
    display(HTML(f"""
    <div class="ag-root"><div class="ag-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
        <h2 class="ag-h2">Identity Resolution</h2>
        <div><span class="ag-badge {badge}">{identity_status.title()}</span>
             <span class="ag-badge ag-badge-neutral">{method.replace('_',' ').title()}</span></div>
      </div>
      {table}
    </div></div>
    """))


await step_resolve_identity_exec()


# =====================================================================
# NODE 4 of 4 — Write Incident Row (+ backfill the notice)
# =====================================================================
import os
import sys
import json
import httpx
from datetime import datetime, timezone, timedelta
from IPython.display import HTML, display

MYT = timezone(timedelta(hours=8))


async def step_write_incident_final_exec():
    step_id = "write_incident"
    sb_url, sb_key = _sb_env()

    upsert = user_inputs.get("upsert_notice", {})
    extract = user_inputs.get("extract_and_classify", {})
    resolve = user_inputs.get("resolve_identity", {})

    notice_id = upsert.get("notice_id")
    if not notice_id:
        raise ValueError("Critical: 'notice_id' missing from the upsert_notice step.")

    now_myt = datetime.now(MYT)

    # --- No bare uuid4. Prefixed key, consistent with the DN-/INC- convention.
    incident_id = "INC-" + now_myt.strftime("%Y%m%d%H%M%S")

    supplier_id = resolve.get("resolved_supplier_id")     # int or None
    item_number = extract.get("item_number")
    notice_type = extract.get("notice_type") or "other"

    # --- idempotency_key was NEVER written, so it was always null. Postgres does
    #     not enforce UNIQUE across nulls, which is exactly how duplicate junk
    #     rows accumulated unchecked. Honour idempotency_window_days from config.
    async with httpx.AsyncClient(timeout=30.0) as client:
        cfg = await client.get(
            f"{sb_url}/rest/v1/config",
            headers=_sb_headers(sb_key),
            params={"key": "eq.idempotency_window_days", "select": "value"},
        )
        window_days = int(float(cfg.json()[0]["value"])) if (cfg.status_code == 200 and cfg.json()) else 3
        bucket = now_myt.date().toordinal() // max(window_days, 1)
        idempotency_key = (
            f"{supplier_id or 'UNRESOLVED'}-{item_number or 'NOITEM'}-{notice_type}-B{bucket}"
        )

        data_quality = {
            "flags": [],
            "human_readable_summary": extract.get("human_readable_summary"),
            "delay_days": extract.get("delay_days"),
            "effective_dates": extract.get("effective_dates"),
            "quantities": extract.get("quantities"),
            "date_in_past": extract.get("date_in_past"),
            "identity_status": resolve.get("identity_status"),
            "identity_method": resolve.get("method"),
            "candidates": resolve.get("candidates"),
            "body_empty": upsert.get("body_empty", False),
        }
        if resolve.get("identity_status") != "resolved":
            data_quality["flags"].append("supplier_unresolved")
        if upsert.get("body_empty"):
            data_quality["flags"].append("empty_notice_body")

        payload = {
            "incident_id": incident_id,
            "idempotency_key": idempotency_key,
            "notice_id": notice_id,
            "notice_type": notice_type,
            "item_number": item_number,
            # int4 FK. NULL when unresolved — never a guessed id, which would
            # silently price the wrong supplier's blast radius.
            "supplier_id": supplier_id,
            "status": extract.get("status", "validated"),
            "confidence": str(extract.get("confidence")) if extract.get("confidence") else None,
            "data_quality": data_quality,
            "received_at": now_myt.replace(tzinfo=None).isoformat(),   # was never written
            # exposure_myr / price_basis deliberately omitted — Op-2 fills them.
        }

        # --- ignore-duplicates, NOT merge-duplicates. The old header let a run
        #     silently overwrite an existing incident row.
        resp = await client.post(
            f"{sb_url}/rest/v1/incidents",
            headers=_sb_headers(sb_key, prefer="resolution=ignore-duplicates,return=representation"),
            json=payload,
        )
        if resp.status_code >= 400:
            print(f"Incident write failed: {resp.status_code} {resp.text}", file=sys.stderr)
            resp.raise_for_status()

        returned = resp.json()
        duplicate_suppressed = not returned

        # --- Backfill the notice with the extracted fields. Previously the notice
        #     row kept 7 null columns forever and the data lived only in the
        #     incident's data_quality blob.
        if not duplicate_suppressed:
            patch_body = {"notice_type": notice_type}
            if item_number:
                patch_body["item_number"] = item_number
            if supplier_id:
                patch_body["supplier_id"] = supplier_id
            cands = resolve.get("candidates") or []
            if cands:
                patch_body["confidence"] = str(round(max(c["score"] for c in cands) / 100.0, 2))
            await client.patch(
                f"{sb_url}/rest/v1/disruption_notices",
                headers=_sb_headers(sb_key, prefer="return=minimal"),
                params={"notice_id": f"eq.{notice_id}"},
                json=patch_body,
            )

    output = {
        "incident_id": incident_id,
        "notice_id": notice_id,
        "idempotency_key": idempotency_key,
        "duplicate_suppressed": duplicate_suppressed,
        "human_readable_summary": extract.get("human_readable_summary", "Disruption Incident"),
        "identity_status": resolve.get("identity_status"),
        "supplier_id": supplier_id,
        "item_number": item_number,
    }
    user_inputs[step_id] = output
    print(json.dumps(output, indent=2))

    status_val = payload["status"]
    status_badge = "ag-badge-success" if status_val == "validated" else "ag-badge-warning"
    res_badge = "ag-badge-success" if resolve.get("identity_status") == "resolved" else "ag-badge-error"
    dup_note = (
        "<p class='ag-body ag-muted'>Duplicate suppressed by idempotency key — "
        "no new row written.</p>" if duplicate_suppressed else ""
    )
    display(HTML(f"""
    <div class="ag-root"><div class="ag-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">
        <h2 class="ag-h2" style="margin:0;">{output['human_readable_summary']}</h2>
        <span class="ag-badge {status_badge}">{status_val.replace('_',' ').title()}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;">
        <div><span class="ag-muted">Incident</span><br/>
             <span style="font-family:monospace;">{incident_id}</span></div>
        <div><span class="ag-muted">Notice</span><br/>
             <span style="font-family:monospace;">{notice_id}</span></div>
        <div><span class="ag-muted">Identity</span><br/>
             <span class="ag-badge {res_badge}">{(resolve.get('identity_status') or 'unknown').title()}</span></div>
        <div><span class="ag-muted">Supplier / Item</span><br/>
             <span class="ag-body">{supplier_id or 'Unresolved'} / {item_number or 'N/A'}</span></div>
      </div>
      {dup_note}
    </div></div>
    """))


await step_write_incident_final_exec()
