# =====================================================================
# Data Integrity Gate (Op-0) — corrected node implementations (3 nodes)
#
# POSITION IN FLOW:  Disruption Intake  ->  THIS OPERATOR  ->  Op-2 / Op-3
# Input: incident_id emitted by the intake operator's Write Incident Row step.
#
# Fixes applied:
#   1. DEMO FALLBACK removed — it silently retargeted the gate at an arbitrary
#      incident and then wrote to it. This is what overwrote the seeded rows.
#   2. id-column guessing removed (list(cols)[0] could pick any column).
#   3. Reads the disruption text via incident.notice_id -> disruption_notices
#      .message_body. incidents has no 'description'/'email_body' column, so
#      the old body was always "" and nature was always "General Disruption".
#   4. shipments no longer filtered by a nonexistent supplier_id column;
#      joined through purchase_order_headers.id -> shipments.po_header_id.
#   5. penalties scoped to THIS supplier's contracts (was a full-table read).
#   6. FK-orphan checks guarded: an empty/failed parent fetch is UNDECIDABLE,
#      not a failure. Previously all 14 penalties were quarantined as orphans
#      when 0 genuinely are.
#   7. fetch failures distinguished from genuine empties (fetch_context_complete).
#   8. config keys corrected: confirmed_qty_cap_multiple (not cap_multiplier).
#   9. po_lines grouped by po_header_id (purchase_order_id does not exist).
#  10. unit_cost 0.0 default removed — it prices exposure at zero.
#  11. contract validity uses status as authority, per config.contract_authority.
#  12. regex fabrication of item_number/supplier_id removed.
#  13. naive timestamps localised to MYT, not UTC.
#  14. status/price_basis/confidence written in the schema's own vocabulary.
#  15. SUPABASE_SERVICE_ROLE_KEY used directly (no management-token exchange).
# =====================================================================


# =====================================================================
# NODE A of 3 — Fetch Incident Data
# =====================================================================
import os
import sys
import json
import asyncio
import httpx
from datetime import datetime, timezone, timedelta
from IPython.display import HTML, display

MYT = timezone(timedelta(hours=8))


def _sb_env():
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise EnvironmentError(
            "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing. "
            "Do not fall back to a management (sbp_) token: it has far broader "
            "scope than service_role and adds a network dependency per run."
        )
    return url.rstrip("/"), key


def _sb_headers(key):
    return {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }


async def step_fetch_data_implementation_final():
    sb_url, sb_key = _sb_env()
    headers = _sb_headers(sb_key)
    incident_id = str(user_inputs.get("incident_id") or "").strip()

    if not incident_id:
        raise ValueError("incident_id_missing: this operator runs AFTER intake and "
                         "requires the incident_id that intake emitted.")

    # --- Guard the wrong-type inputs that have reached this node before.
    if incident_id.upper().startswith("DN-"):
        raise ValueError(f"notice_id_supplied_expected_incident_id: '{incident_id}'.")
    if len(incident_id) > 60 and incident_id.endswith("=="):
        raise ValueError("graph_message_id_supplied_expected_incident_id.")

    fetch_ok = {}          # table -> bool (did the request actually succeed?)
    results = {}

    async with httpx.AsyncClient(timeout=30.0) as client:

        async def get(table, params, label=None):
            """Returns (rows, ok). ok=False means the REQUEST failed — which is
            different from a successful request returning zero rows. The old
            helper swallowed every exception and returned [], so a broken query
            was indistinguishable from an empty table."""
            label = label or table
            try:
                r = await client.get(f"{sb_url}/rest/v1/{table}",
                                     headers=headers, params=params)
                if r.status_code >= 400:
                    print(f"[fetch] {label} failed: {r.status_code} {r.text}", file=sys.stderr)
                    return [], False
                return r.json(), True
            except Exception as e:
                print(f"[fetch] {label} exception: {e}", file=sys.stderr)
                return [], False

        # ---------- Incident: exact lookup, NO fallback ----------
        # The primary key is incident_id. It is not discovered at runtime.
        inc_rows, ok = await get("incidents",
                                 {"incident_id": f"eq.{incident_id}", "select": "*"})
        if not ok:
            raise RuntimeError(f"incident_fetch_failed for {incident_id}.")
        if not inc_rows:
            # HARD FAIL. The removed fallback grabbed an arbitrary row here and
            # every downstream step then reported success against the wrong
            # incident — including the write-back, which overwrote its status.
            raise ValueError(
                f"incident_not_found: '{incident_id}' does not exist in incidents. "
                "Refusing to substitute another record."
            )

        incident = inc_rows[0]
        s_id = incident.get("supplier_id")
        i_no = incident.get("item_number")
        notice_id = incident.get("notice_id")

        # ---------- Notice body ----------
        # incidents has no description/email_body column. The disruption text
        # lives on the notice; resolve it explicitly.
        notice = {}
        if notice_id:
            n_rows, n_ok = await get("disruption_notices",
                                     {"notice_id": f"eq.{notice_id}", "select": "*"})
            fetch_ok["notice"] = n_ok
            notice = n_rows[0] if n_rows else {}
        results["notice"] = notice

        # ---------- Supplier-scoped ----------
        tasks = {}
        if s_id is not None:
            tasks["supplier"] = get("suppliers", {"id": f"eq.{s_id}", "select": "*"})
            tasks["contracts"] = get("contracts", {"supplier_id": f"eq.{s_id}", "select": "*"})
            tasks["confirmations"] = get("order_confirmations",
                                         {"supplier_id": f"eq.{s_id}", "select": "*"})
            tasks["purchase_order_headers"] = get("purchase_order_headers",
                                                  {"supplier_id": f"eq.{s_id}", "select": "*"})
            tasks["supplier_tiers"] = get("supplier_tiers",
                                          {"depends_on_supplier_id": f"eq.{s_id}", "select": "*"})

        # ---------- Item-scoped ----------
        # Item-level, deliberately: when a supplier disrupts an item, exposure
        # lives in every open line for that item, not only that supplier's.
        if i_no:
            tasks["po_lines"] = get("purchase_order_lines",
                                    {"item_number": f"eq.{i_no}", "select": "*"})
            tasks["inventory"] = get("inventory_positions",
                                     {"item_number": f"eq.{i_no}", "select": "*"})
            tasks["demand"] = get("demand_signals",
                                  {"item_number": f"eq.{i_no}", "select": "*"})
            tasks["alternative_suppliers"] = get("alternative_suppliers",
                                                 {"item_number": f"eq.{i_no}", "select": "*"})
            tasks["customer_orders"] = get("customer_orders",
                                           {"item_number": f"eq.{i_no}", "select": "*"})

        # ---------- Reference tables (legitimately unscoped) ----------
        tasks["config"] = get("config", {"select": "*"})
        tasks["warehouses"] = get("warehouses", {"select": "*"})

        keys = list(tasks.keys())
        gathered = await asyncio.gather(*tasks.values())
        for k, (rows, ok_flag) in zip(keys, gathered):
            results[k] = rows
            fetch_ok[k] = ok_flag

        # ---------- Derived joins ----------
        # shipments has NO supplier_id column. Reach it via the supplier's headers.
        header_ids = [str(h["id"]) for h in results.get("purchase_order_headers", []) if h.get("id")]
        if header_ids:
            rows, ok_flag = await get("shipments",
                                      {"po_header_id": f"in.({','.join(header_ids)})", "select": "*"})
            results["shipments"], fetch_ok["shipments"] = rows, ok_flag
        else:
            results["shipments"], fetch_ok["shipments"] = [], bool(s_id is None)

        # penalties scoped to THIS supplier's contracts (was a full-table read,
        # which is why all 14 rows arrived and were then quarantined as orphans).
        contract_ids = [str(c["id"]) for c in results.get("contracts", []) if c.get("id")]
        if contract_ids:
            rows, ok_flag = await get("penalties",
                                      {"contract_id": f"in.({','.join(contract_ids)})", "select": "*"})
            results["penalties"], fetch_ok["penalties"] = rows, ok_flag
        else:
            results["penalties"], fetch_ok["penalties"] = [], True

    results["incident"] = incident

    # --- Context completeness. Downstream rules that compare across two tables
    #     must not run against a partially-failed fetch.
    failed = [k for k, v in fetch_ok.items() if v is False]
    context_complete = not failed and s_id is not None and bool(i_no)

    results["_meta"] = {
        "incident_id": incident_id,
        "supplier_id": s_id,
        "item_number": i_no,
        "notice_id": notice_id,
        "fetch_ok": fetch_ok,
        "failed_tables": failed,
        "fetch_context_complete": context_complete,
    }
    globals()["step_fetch_data_results"] = results

    def status_cell(k):
        if fetch_ok.get(k) is False:
            return "<span class='ag-badge ag-badge-error'>Fetch failed</span>"
        n = len(results.get(k) or [])
        if n == 0:
            # Never label an empty incident-scoped result "Synced".
            return "<span class='ag-badge ag-badge-warning'>Empty</span>"
        return "<span class='ag-badge ag-badge-success'>Synced</span>"

    shown = [k for k in results.keys() if k not in ("incident", "_meta")]
    rows_html = "".join(
        f"<tr><td>{k.replace('_',' ').title()}</td><td>{status_cell(k)}</td>"
        f"<td>{len(results.get(k) or []) if isinstance(results.get(k), list) else 1}</td></tr>"
        for k in shown
    )
    warn = "" if context_complete else (
        "<p class='ag-body' style='color:#f59e0b;'>Context incomplete — "
        f"{'failed: ' + ', '.join(failed) if failed else 'incident missing supplier_id or item_number'}. "
        "Cross-table integrity rules will be skipped.</p>"
    )
    display(HTML(f"""
    <div class='ag-root'><div class='ag-card'>
      <h2 class='ag-h2'>Data Context</h2>
      {warn}
      <table class='ag-table'><thead><tr><th>Table</th><th>Status</th><th>Count</th></tr></thead>
      <tbody>{rows_html}</tbody></table>
    </div></div>
    """))
    print(json.dumps(results["_meta"], indent=2, default=str))


await step_fetch_data_implementation_final()


# =====================================================================
# NODE B of 3 — Clean and Validate Data
# =====================================================================
import json
import re
from datetime import datetime, timezone, timedelta
from dateutil import parser
from IPython.display import HTML, display

MYT = timezone(timedelta(hours=8))


async def step_process_data_implementation():
    ctx = globals().get("step_fetch_data_results", {})
    if not ctx:
        raise ValueError("No data from the fetch step.")

    meta = ctx.get("_meta", {})
    context_complete = meta.get("fetch_context_complete", False)
    fetch_ok = meta.get("fetch_ok", {})

    incident = ctx.get("incident", {})
    notice = ctx.get("notice", {})
    suppliers = ctx.get("supplier", [])
    contracts = ctx.get("contracts", [])
    po_lines = ctx.get("po_lines", [])
    confirmations = ctx.get("confirmations", [])
    inventory = ctx.get("inventory", [])
    demand = ctx.get("demand", [])
    config = ctx.get("config", [])
    po_headers = ctx.get("purchase_order_headers", [])
    shipments = ctx.get("shipments", [])
    alt_suppliers = ctx.get("alternative_suppliers", [])
    penalties = ctx.get("penalties", [])
    cust_orders = ctx.get("customer_orders", [])
    warehouses = ctx.get("warehouses", [])

    flags = []
    quarantine = []
    gate_status = "validated"
    repairs = {"po_totals_repaired": 0, "confirmations_capped": 0}

    # ---------- Config (real keys) ----------
    def cfg(key, default):
        for c in config:
            if c.get("key") == key:
                return c.get("value")
        flags.append(f"config_key_missing:{key}")
        return default

    # was 'cap_multiplier' (nonexistent) defaulting to 1.2; real key is
    # confirmed_qty_cap_multiple = 2
    cap_mult = float(cfg("confirmed_qty_cap_multiple", 2))
    contract_authority = str(cfg("contract_authority", "status"))
    price_basis = str(cfg("price_basis", "unit_cost"))

    # ---------- Disruption text comes from the NOTICE ----------
    body = str(notice.get("message_body") or "").lower()
    if not body:
        flags.append("notice_body_unavailable")

    disruption_map = {
        "logistics": ["logistics", "shipping", "port", "vessel", "freight", "transit", "cut-off", "cut off"],
        "production": ["factory", "production", "manufacturing", "plant", "assembly", "shutdown", "fire"],
        "supply": ["shortage", "raw material", "component", "stockout", "parts", "delay"],
        "quality": ["qa hold", "quality", "inspection", "quarantine", "defect"],
    }
    nature = "unclassified"
    for n, kws in disruption_map.items():
        if any(kw in body for kw in kws):
            nature = n
            break
    incident["disruption_nature"] = nature

    # ---------- Missing anchors: FLAG, never fabricate ----------
    # The old code regex-scraped an item/supplier out of free text and assigned
    # it. supplier_id is an int4 FK; an uppercased regex capture would either
    # fail the write or point at the wrong supplier. It also mangled SKUs:
    # r'(?:SKU)[:\s-]*([A-Z0-9]+)' on "SKU-EL-440" captures only "EL".
    if not incident.get("item_number"):
        flags.append("missing_item_number")
        gate_status = "flagged"
    if incident.get("supplier_id") is None:
        flags.append("missing_supplier_id")
        gate_status = "flagged"

    # ---------- FK-orphan gating, GUARDED ----------
    def fk_check(child_rows, child_table, child_col, parent_ids, parent_table, parent_fetched):
        """An empty or failed parent set makes the check UNDECIDABLE, not failed.
        Previously all 14 penalties were quarantined as orphans because the
        parent contracts set was empty — 0 are genuinely orphaned."""
        if not parent_fetched:
            flags.append(f"fk_check_skipped_parent_unavailable:{child_table}->{parent_table}")
            return
        if not parent_ids:
            flags.append(f"fk_check_skipped_parent_empty:{child_table}->{parent_table}")
            return
        for row in child_rows:
            val = row.get(child_col)
            if val is not None and str(val) not in parent_ids:
                quarantine.append({
                    "table": child_table, "row": row,
                    "reason": f"genuine_orphan:{child_col} -> {parent_table}",
                })

    if context_complete:
        fk_check(shipments, "shipments", "po_header_id",
                 {str(h.get("id")) for h in po_headers if h.get("id")},
                 "purchase_order_headers", fetch_ok.get("purchase_order_headers", False))
        fk_check(alt_suppliers, "alternative_suppliers", "supplier_id",
                 {str(s.get("id")) for s in suppliers if s.get("id")},
                 "suppliers", fetch_ok.get("supplier", False))
        fk_check(penalties, "penalties", "contract_id",
                 {str(c.get("id")) for c in contracts if c.get("id")},
                 "contracts", fetch_ok.get("contracts", False))
        fk_check(cust_orders, "customer_orders", "ship_from_node",
                 {str(w.get("warehouse_code")) for w in warehouses if w.get("warehouse_code")},
                 "warehouses", fetch_ok.get("warehouses", False))
    else:
        flags.append("fk_gating_skipped_incomplete_context")

    if quarantine:
        gate_status = "quarantined"

    # ---------- Rule 1: line_total repair ----------
    for l in po_lines:
        qty = float(l.get("quantity") or 0)
        price = float(l.get("unit_price") or 0)
        calc = qty * price
        if abs(calc - float(l.get("line_total") or 0)) > 0.01:
            l["line_total_repaired"] = calc
            repairs["po_totals_repaired"] += 1

    # ---------- Rule 2: contract validity — status is authoritative ----------
    # config.contract_authority = 'status'. The old code used end_date, which
    # contradicts the governance rule and flips ~24 contradictory rows.
    for c in contracts:
        status_valid = str(c.get("status", "")).lower() == "published"
        c["is_currently_valid"] = status_valid
        try:
            e_dt = parser.isoparse(c["end_date"]).date() if c.get("end_date") else None
            if e_dt and status_valid is False and e_dt > datetime.now(MYT).date():
                c["contract_conflict"] = True
                flags.append(f"contract_status_enddate_conflict:{c.get('contract_number')}")
        except Exception:
            pass

    # ---------- Rule 3: cap over-confirmations ----------
    # po_lines has po_header_id, not purchase_order_id; confirmations link by
    # po_line_id. The old grouping keyed everything on None.
    line_qty = {str(l.get("id")): float(l.get("quantity") or 0) for l in po_lines}
    for conf in confirmations:
        ordered = line_qty.get(str(conf.get("po_line_id")))
        if ordered:
            conf_qty = float(conf.get("confirmed_quantity") or 0)
            if conf_qty > ordered:
                conf["original_confirmed_quantity"] = conf_qty
                conf["confirmed_quantity"] = ordered
                repairs["confirmations_capped"] += 1
                if conf_qty > ordered * cap_mult:
                    flags.append(f"confirmation_over_{cap_mult}x:{conf.get('id')}")

    # ---------- Rule 4: demand density ----------
    if len(demand) < 3:
        flags.append("demand_sparsity")

    # ---------- Rule 5: phantom inventory ----------
    phantom_hits = []
    for inv in inventory:
        on_hand = float(inv.get("on_hand_qty") or 0)
        committed = float(inv.get("committed_qty") or 0)
        safety = float(inv.get("safety_stock") or 0)
        inv["available_qty"] = on_hand - committed
        if inv["available_qty"] < safety:
            inv["below_safety"] = True
            if on_hand >= safety:
                inv["is_phantom"] = True
                phantom_hits.append(f"{inv.get('item_number')}@{inv.get('location')}")
            else:
                flags.append(f"pre_existing_stockout:{inv.get('item_number')}@{inv.get('location')}")
    if phantom_hits:
        flags.append("phantom_inventory:" + ",".join(phantom_hits))

    # ---------- Rule 6: unit_cost has NO safe default ----------
    # The old code applied 0.0. Because price_basis is unit_cost, that prices
    # exposure at exactly zero and the incident clears every threshold silently.
    missing_cost = [i for i in inventory if i.get("unit_cost") in (None, "")]
    if missing_cost:
        flags.append("unit_cost_unavailable")
        gate_status = "quarantined"

    # ---------- Rule 7: supplier guards ----------
    sup = next((s for s in suppliers if str(s.get("id")) == str(incident.get("supplier_id"))), None)
    if sup:
        s_status = str(sup.get("status", "")).lower()
        if s_status != "active":
            flags.append("inactive_supplier")
        if sup.get("x_sole_source") is True:
            flags.append("sole_source_supplier")
            if s_status == "inactive":
                flags.append("critical_no_viable_primary")
                gate_status = "quarantined"

    # ---------- Rule 8: timezone normalisation to MYT ----------
    # Naive timestamps in this dataset are MYT, not UTC. Localising them to UTC
    # shifts every cut-off comparison by 8 hours.
    def to_myt_iso(ts):
        if not ts:
            return None
        try:
            dt = parser.parse(str(ts))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=MYT)
            return dt.astimezone(MYT).isoformat()
        except Exception:
            return ts

    for conf in confirmations:
        conf["eta_ts"] = to_myt_iso(conf.get("eta_ts"))
    for ship in shipments:
        ship["eta"] = to_myt_iso(ship.get("eta"))
        ship["port_cutoff"] = to_myt_iso(ship.get("port_cutoff"))

    # ---------- Confidence ----------
    hard = {"unit_cost_unavailable", "critical_no_viable_primary",
            "missing_item_number", "missing_supplier_id", "notice_body_unavailable"}
    if any(f in hard for f in flags) or not context_complete:
        confidence = "low"
    elif len(flags) >= 3:
        confidence = "medium"
    else:
        confidence = "high"

    genuine = [q for q in quarantine if q["reason"].startswith("genuine_orphan")]
    data_quality = {
        "flags": flags,
        "gate_status": gate_status,
        "confidence": confidence,
        "price_basis": price_basis,          # unit_cost / unit_price, per config
        "fetch_context_complete": context_complete,
        "repairs": repairs,
        "quarantined_genuine": len(genuine),
        "processed_at": datetime.now(MYT).isoformat(),
    }
    report = (
        f"Data Integrity Gate: {gate_status}. "
        f"Context {'complete' if context_complete else 'INCOMPLETE'}. "
        f"Analysed {len(po_lines)} PO lines, {len(confirmations)} confirmations, "
        f"{len(inventory)} inventory positions. Nature: {nature}. "
        f"Repaired {repairs['po_totals_repaired']} line totals, "
        f"capped {repairs['confirmations_capped']} confirmations, "
        f"quarantined {len(genuine)} genuine orphans."
    )

    globals()["step_process_data_results"] = {
        "cleaned_incident": incident,
        "cleaned_po_lines": po_lines,
        "cleaned_confirmations": confirmations,
        "cleaned_shipments": shipments,
        "cleaned_inventory": inventory,
        "quarantine_rows": quarantine,
        "data_quality": data_quality,
        "catch_report": report,
    }

    badge = {"validated": "ag-badge-success", "flagged": "ag-badge-warning"}.get(
        gate_status, "ag-badge-error")
    flags_li = "".join(f"<li>{f}</li>" for f in flags) or "<li>No quality issues detected.</li>"
    display(HTML(f"""
    <div class='ag-root'><div class='ag-card'>
      <h2 class='ag-h2'>Data Integrity Summary</h2>
      <p class='ag-body'>{report}</p>
      <div style='margin-top:20px;display:grid;grid-template-columns:repeat(3,1fr);gap:16px;'>
        <div><span class='ag-muted'>Gate Status</span><br/>
             <span class='ag-badge {badge}'>{gate_status.title()}</span></div>
        <div><span class='ag-muted'>Confidence</span><br/>
             <span class='ag-badge ag-badge-neutral'>{confidence.upper()}</span></div>
        <div><span class='ag-muted'>Genuine Orphans</span><br/>
             <span class='ag-metric'>{len(genuine)}</span></div>
      </div>
      <h3 class='ag-h3' style='margin-top:24px;'>Quality Flags &amp; Logic Trace</h3>
      <ul class='ag-body'>{flags_li}</ul>
    </div></div>
    """))
    print(json.dumps(data_quality, indent=2))


await step_process_data_implementation()


# =====================================================================
# NODE C of 3 — Update Incident Record and Quarantine
# =====================================================================
import os
import sys
import json
import httpx
from IPython.display import HTML, display


async def step_update_incident_final_final():
    sb_url, sb_key = _sb_env()
    headers = _sb_headers(sb_key)

    ctx = globals().get("step_fetch_data_results", {})
    meta = ctx.get("_meta", {})
    proc = globals().get("step_process_data_results", {})

    # --- Use the id we actually validated in node A. No "try different id keys"
    #     chain: with the fallback removed there is exactly one correct id.
    incident_id = meta.get("incident_id")
    notice_id = meta.get("notice_id")
    if not incident_id:
        raise ValueError("incident_id missing from fetch context.")

    dq = proc.get("data_quality", {})
    report = proc.get("catch_report", "No report generated.")
    quarantine_rows = proc.get("quarantine_rows", [])

    # --- status vocabulary. 'Processed' is not a lifecycle state and collided
    #     with the spec'd set (received/validated/priced/screened/
    #     awaiting_approval/executing/resolved/parked/needs_human_triage).
    gate_status = dq.get("gate_status", "validated")
    if gate_status in ("quarantined", "flagged") or dq.get("confidence") == "low":
        next_status = "needs_human_triage"
    else:
        next_status = "validated"

    payload = {
        "data_quality": {**dq, "catch_report": report},
        # confidence column holds a numeric-ish string elsewhere ('0.80');
        # keep the band in data_quality rather than colliding vocabularies.
        "price_basis": dq.get("price_basis"),      # unit_cost / unit_price
        "status": next_status,
    }

    update_ok = False
    update_error = None
    q_count = 0

    async with httpx.AsyncClient(timeout=30.0) as client:
        r = await client.patch(
            f"{sb_url}/rest/v1/incidents",
            headers={**headers, "Prefer": "return=representation"},
            params={"incident_id": f"eq.{incident_id}"},   # always scoped
            json=payload,
        )
        if r.status_code >= 400:
            update_error = f"{r.status_code} {r.text}"
        elif not r.json():
            update_error = f"Record {incident_id} not found."
        else:
            update_ok = True

        if quarantine_rows:
            q_payload = [{
                "source_table": q.get("table"),
                "raw": q.get("row"),
                "reason": q.get("reason"),
                # this column is notice_id — the old code wrote an incident id here
                "notice_id": notice_id,
                "status": "held",          # table default vocabulary
            } for q in quarantine_rows]
            qr = await client.post(
                f"{sb_url}/rest/v1/quarantine_queue",
                headers={**headers, "Prefer": "return=representation"},
                json=q_payload,
            )
            if qr.status_code < 400:
                q_count = len(qr.json() or [])
            else:
                print(f"Quarantine log failure: {qr.status_code} {qr.text}", file=sys.stderr)

    badge = "ag-badge-success" if update_ok else "ag-badge-error"
    display(HTML(f"""
    <div class='ag-root'><div class='ag-card'>
      <h2 class='ag-h2'>Data Integrity Gate: Finalised</h2>
      <div style='display:flex;gap:12px;margin-bottom:24px;'>
        <span class='ag-badge {badge}'>{'Synchronised' if update_ok else 'Write Failed'}</span>
        <span class='ag-badge ag-badge-neutral'>Confidence: {str(dq.get('confidence','n/a')).upper()}</span>
        <span class='ag-badge ag-badge-warning'>Quarantined: {q_count}</span>
        <span class='ag-badge ag-badge-neutral'>Status: {next_status}</span>
      </div>
      {f"<p class='ag-body' style='color:#ef4444;'>{update_error}</p>" if update_error else ""}
      <div style='background:rgba(255,255,255,0.05);padding:16px;border-radius:8px;'>
        <h3 class='ag-h3'>Final Integrity Report</h3>
        <p class='ag-body'>{report}</p>
      </div>
      <p class='ag-muted' style='margin-top:16px;'>Incident {incident_id} processed.</p>
    </div></div>
    """))
    print(json.dumps({
        "incident_id": incident_id,
        "success": update_ok,
        "status_written": next_status,
        "quarantine_count": q_count,
    }, indent=2))


await step_update_incident_final_final()
