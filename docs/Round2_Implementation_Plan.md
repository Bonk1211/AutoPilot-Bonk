# Round 2 Implementation Plan — Procurement Exception Command Center

**Author:** Senior Solution Architect
**Basis (strictly followed):** `docs/Round2_Problem_Statement.md`, `docs/hackathon-brief.md`, `docs/command-center-guide.md`, `docs/design-system-template.md`, `docs/Audit System Guide.md`, `README.md`, `docs/Round2_Dataset_Findings.md`, `docs/Round2_Architecture_Improvement_Review.md`, and the Round 1 build (`Procurement_Exception_Commander_Workflow.md` + `Supervity_Prompts_v3_Per_Operator.md`).
**Rule of the round (from the PS):** never invent a value on a missing/mismatched field — pause and escalate. Agents run on Auto; everything else you code around them. Nothing hardcoded to sample rows.

---

## 0. How to read this plan

Five phases, in build order. Phase 1 (Auto operators) contains the **paste-ready prompts** you asked for — additive, in your v3 house style, so they drop onto the existing build without repeating what an operator already does. Every phase ends with a **Done-when** check tied to a mandatory requirement or judging bucket.

| Phase | What | Maps to |
|---|---|---|
| 0 | Foundations: Supabase, schema, seed, template up, connectors | Mandatory #5, "working with the data" |
| 1 | Improve/add Operators on Auto (with prompts) | Mandatory #1, Architecture G1–G10 |
| 2 | Data integration: Supabase ↔ Auto ↔ FastAPI backend | Mandatory #2, #5 |
| 3 | Frontend: wire the template shells + new Data Manager | Mandatory #2, Pillars |
| 4 | Policies · Insights · Workbench end-to-end | Mandatory #3, #4 |
| 5 | Demo, test matrix, verification | "The demo" (20%) |

---

## 1. Requirement deep-dive (what we are actually graded on)

Straight from the Problem Statement's five **MANDATORY** items and the judging rubric, translated into our build:

1. **Agent on Auto — 1 Orchestrator + ≥5 distinct Operators, with parallel/branching/stateful behaviour.**
   We already have 10 operators. Round 2 adds cascade, contention, sourcing, logistics, and customer operators (Phase 1). Parallel = Op-2 ∥ Op-3 ∥ Op-SRC; branching = severity gate lanes; stateful = incident status + `resource_reservations` held across concurrent disruptions.

2. **Connected Command Center — coded frontend wired to Auto through the backend, showing live agent activity, not template demo data.**
   The template's Policies/Insights pages currently render *demo data* (README says so). That is an explicit **Don't**. Phase 3 replaces every demo array with a live backend call.

3. **Working AI Policies — ≥3 active, editable without code, every evaluation logged.**
   Our `config` table already stores tunable rows. Round 2 requires (a) an editable Policies UI bound to those rows and (b) a `policy_evaluations` log written on every gate decision. Phase 4.

4. **A live human loop — ≥1 real exception routed to the Workbench with full context and resolved there.**
   Op-7 Pass B already builds a rich escalation package. Round 2 wants it *visible and resolvable in the coded Workbench page*, not only Slack. Phase 4 wires `escalation_queue` → Workbench UI → resolve → Op-7 Pass C.

5. **Live integrations — ≥3 across two categories (one channel, one system of record), visible and healthy in the Data Manager.**
   Channel = Outlook/Teams (inbound) + Slack/Teams (approval). System of record = Supabase. Downstream = Asana. The **Data Manager page is new** and mandatory — it must show each connector and a health status (Phase 3).

**Judging weights to optimise (hackathon-brief):** Agent Architecture 25 · Policy Engine 20 · Exception Handling 20 · Insights 15 · UI/UX 10 · Innovation 10. Read together with the PS "Golden Rule": a clean exception→Workbench→resolution flow beats broad-but-fragile automation. **Build the human loop first, breadth second.**

**Non-negotiables to honour throughout:** operators only on Auto (no LangChain/CrewAI); data reaches operators through live integrations, never a local file read; no hardcoding to these rows (a judge runs an unseen record); on any missing/mismatched field, pause and escalate.

---

## 2. Target topology

```
  Outlook/Teams ─(inbound notice)─┐
                                  ▼
                         ┌──────────────────┐   native connectors    ┌───────────────┐
                         │   AUTO PLATFORM   │◄──────────────────────►│   SUPABASE     │
                         │ Orchestrator +    │  read/write incidents, │  (Postgres,    │
                         │ 15 Operators      │  ledger, config, etc.  │  system of     │
                         └───────┬───────────┘                        │  record)       │
        Slack/Teams (approval) ◄─┤  Asana (tasks) ◄─┐                 └───────┬────────┘
                                 │                  │                         │ same DB
                                 ▼                  ▼                         ▼
                        human commander      corrective task        ┌───────────────────┐
                                                                     │  FastAPI backend   │  (template)
                                                                     │  read/write same   │
                                                                     │  Supabase tables   │
                                                                     └───────┬───────────┘
                                                                             │ /api/*
                                                                             ▼
                                                                     ┌───────────────────┐
                                                                     │  Next.js frontend  │  (template)
                                                                     │  Dashboard·Workbench│
                                                                     │  Policies·Insights │
                                                                     │  Manager·DataMgr   │
                                                                     └───────────────────┘
```

**Key decision — one system of record.** Point the template's FastAPI `DATABASE_URL` at the **same Supabase Postgres** the Auto operators write to. Supabase *is* Postgres, so Alembic, SQLAlchemy, and the existing routers work unchanged. The frontend then shows live agent activity because it reads the exact tables the operators are updating — satisfying Mandatory #2 with no sync layer.

---

## 3. Phase 0 — Foundations

**0.1 Provision Supabase.** Create a project; grab the connection string and the service key. Generate the Auto Workflow API key at `auto.supervity.ai/u/api-keys`.

**0.2 Schema.** Create the 14 Round 2 source tables + the AI-Employee-owned tables. Round 1 already defined: `config, incidents, incident_ledger, resolution_log, escalation_queue, decision_memory, config_proposals, learned_rules, quarantine_queue, item_locks`. **Add for Round 2:**

| New table | Purpose | Feeds |
|---|---|---|
| `resource_reservations` | scarce buffer-stock / alt-supplier-capacity claims across concurrent incidents | Op-ARB |
| `impact_graph` | expanded blast radius per incident (affected tier-1 POs, shipments, customer orders) | Op-IM → Op-2 |
| `customer_impact` | recomputed promise dates + notify state per customer order | Op-CI |
| `policy_evaluations` | one row per gate/policy decision (Mandatory #3 logging) | Gate, Policies UI |
| `integration_health` | last-seen + status per connector (Mandatory #5 Data Manager) | Data Manager |

**0.3 Seed the data pack (≈1,850 rows).** Reuse your validated SQL-migration approach (pglast parse-check, CSV dry-run) but for all 14 R2 tables. Load via the Supabase SQL editor. Seed the `config` rows from the v3 pre-flight table **plus** the new Round 2 keys in §4.9.

**0.4 Bring up the template.** `cp .env.example .env`, set `NEXTAUTH_SECRET`, then `make up`. Verify the three containers healthy (README Step 5), dashboard on `localhost:3001`, API docs on `localhost:8001/api/docs`. Keep `AUTH_BYPASS=true` for the demo.

**0.5 Point the backend at Supabase.** Set `DATABASE_URL` in `.env` to the Supabase connection string; `make migrate-up`. (Keep the local Postgres container for offline dev if you prefer; the demo uses Supabase.)

**Done-when:** operators can read/write Supabase, and the FastAPI backend queries the same tables. Foundations for Mandatory #2 and #5 are in place.

---

## 4. Phase 1 — Operators on Auto (improve + add) with prompts

Build order (append to your existing v3 order): **Op-0 patch → Op-1 patch → Op-IM → Op-SRC → Op-2 patch → Op-3 patch → Op-ARB → Op-4 patch → Op-LOG → Op-CI → Op-RE → Orchestrator patch.** Every prompt keeps your house rules: outcome-first, config-driven, defaults-first, terminal status for gate joins, and ends with the standard approval line. Build each in its own chat, test alone, save under the given name.

> Standard closing line for every prompt below: **"Show me the plan first. I will reply 'yes, proceed' to build, or list changes."**

### 4.1 Op-0 patch — extend the Data Integrity Gate (P0)
Save over: `Data Integrity Gate — Procurement (Ops)`.

> **Add these rules to your existing behaviour — do not restate the Round 1 rules.**
>
> **New derived field (phantom inventory):** for every `inventory_positions` row compute `available_qty = on_hand_qty − committed_qty`. All downstream stock checks use `available_qty`, never raw `on_hand_qty`. If `available_qty < safety_stock` while `on_hand_qty ≥ safety_stock`, flag `phantom_inventory`. *(Seeded: SKU-CEM-101 MY02 1706→26; SKU-EL-440 MY01 620→30.)*
>
> **New FK-orphan gate (extend to Round 2 tables):** validate `Shipments.po_header_id → purchase_order_headers.id`, `Alternative_Suppliers.supplier_id → suppliers.id`, `Penalties.contract_id → contracts.id`, `Customer_Orders.ship_from_node → Warehouses.warehouse_code`. Any unresolved reference → do **not** repair or guess a parent; write the row to `quarantine_queue` with reason `fk_orphan` and flag the incident `data_orphan`. *(Seeded: shipment `po_header_id 90999`, quote `supplier_id 3999`.)*
>
> **New supplier-identity guard:** never resolve a supplier by `name`. Exact-duplicate `suppliers.name` values now exist across different `id`s, tiers, and statuses; surface them as an ambiguity for Op-1, and prefer `status = active` — if the only match is `inactive`, flag `inactive_supplier`.
>
> **New sole-source guard:** if `x_sole_source = true` AND `status = inactive`, flag `sole_source_inactive` at top severity (no viable primary). *(Seeded: 3008.)*
>
> **Timezone normalisation:** normalise `order_confirmations.eta_ts (+08:00)`, `Shipments.eta`, and `Shipments.port_cutoff` to UTC before any cut-off/promise comparison; flag `tz_normalised`.
>
> Output: add `available_qty` to inventory rows and append `phantom_inventory, data_orphan, inactive_supplier, sole_source_inactive` to the incident's `data_quality.flags[]`. All thresholds stay in `config`.

### 4.2 Op-1 patch — identity ladder hardening (P0)
Save over: `Disruption Intake & Normalizer — Procurement (Ops)`.

> **Add to the identity-resolution ladder — keep the existing four levels.**
>
> Between level (a) explicit-id and (b) fuzzy-name: when a name matches **multiple `suppliers.id`** exactly (duplicate legal entities), never auto-pick. Carry **all** matching ids with their `status` and `x_tier` into `candidates[]`, prefer the `active` one only if the item-join in level (c) confirms it, else mark `identity_status = ambiguous`. Treat `"Rapid"`-suffixed and `inactive` twins as decoys — they may only be selected if the item-join uniquely supports them. The full candidate list must travel to Op-7 Pass A and the human card, exactly as today.

### 4.3 Op-IM — Impact Mapper (NEW, P0) — the highest-leverage addition
Save as: `Impact Mapper — Procurement (Ops)`. Runs **after Op-1, before the Op-2/Op-3/Op-SRC fan-out**.

> **Outcome:** one disruption notice is expanded into its true blast radius before anything is priced — every tier-1 supplier that depends on the affected supplier, every in-transit shipment on the affected POs, and every downstream customer order for the affected items — so exposure is never under-counted on a cascade.
>
> **Constraints:** read `Supplier_Tiers, suppliers, purchase_order_headers, purchase_order_lines, Shipments, Customer_Orders` from Supabase; write only the `impact_graph` row for this incident; never invent a dependency that isn't in `Supplier_Tiers`; traverse depth is bounded by `config.cascade_max_depth`; run only on identity-resolved incidents (return `skipped_identity_unresolved` otherwise); must end in a terminal status so the fan-out can wait on it.
>
> **Steps:**
> 1. Start from the incident's supplier. If its `x_tier` is tier-2/tier-3, walk `Supplier_Tiers` where `depends_on_supplier_id = affected supplier`, collecting every `parent_supplier_id` up the chain to `cascade_max_depth`. *(Seeded cascade: 3020 → 5 tier-1 parents; 3033 → 4.)*
> 2. For the affected supplier **and** every collected tier-1 parent, pull open `purchase_order_lines` for the incident's item(s) → the affected-PO set.
> 3. Join `Shipments` on those PO headers → in-transit / at-port shipments, noting any `eta > port_cutoff`.
> 4. Join `Customer_Orders` on the affected item(s) → downstream orders, carrying `priority`, `promised_date`, `ship_from_node`, `customer`.
> 5. Write one `impact_graph` row: `{affected_supplier_ids[], affected_po_ids[], shipment_ids[], customer_order_ids[], cascade_depth, tier1_parents_count}` and set the incident to `mapped`.
>
> **Clarifications answered in advance:** trigger = Orchestrator after Op-1; output = `impact_graph` id + counts; a supplier with no `Supplier_Tiers` row is a normal leaf (cascade_depth 0), not an error; currency MYR; no schedule.

### 4.4 Op-SRC — Sourcing / RFQ comparator (NEW, P1)
Save as: `Sourcing & RFQ Comparator — Procurement (Ops)`. Runs in the parallel fan-out with Op-2/Op-3.

> **Outcome:** for any item at risk, the feasible substitute quotes are compared on true landed cost, lead time, and minimum-order reality — so Op-4 and the arbiter choose from real options, never a vague "an alternative exists".
>
> **Constraints:** read `Alternative_Suppliers, suppliers, contracts` from Supabase; write only a `sourcing_options` payload onto the incident; **honour `valid_until`** — an expired quote is excluded and flagged `quote_expired`, never used; skip any quote whose `supplier_id` failed Op-0's FK-orphan check; landed cost = `price × max(shortfall_qty, moq)`; ranking weights come from `config`; terminal status for the gate join.
>
> **Steps:**
> 1. For the incident's item, gather `Alternative_Suppliers` quotes; drop expired (`valid_until < today`) and orphaned suppliers.
> 2. For each surviving quote, confirm the supplier is `active` and compute `landed_cost = price × max(shortfall_qty, moq)`, `moq_overshoot = max(0, moq − shortfall_qty)`, and `lead_time_days`.
> 3. Rank by `config.sourcing_rank_weights` (default: landed_cost asc, then lead_time asc); mark `sole_viable = true` if exactly one survives.
> 4. Output `{ranked_quotes[]{supplier_id, landed_cost, lead_time_days, moq, moq_overshoot, valid_until}, sole_viable}`; if zero survive, return `no_alt_source` so the gate can route to cannot-auto-resolve.
>
> **Clarifications answered in advance:** trigger = Orchestrator, parallel with Op-2/Op-3; MOQ that dwarfs the shortfall is surfaced (`moq_overshoot`), never hidden; currency MYR; no schedule.

### 4.5 Op-2 patch — node-aware, cascade-aware pricing (P0)
Save over: `Blast Radius Pricer — Procurement (Ops)`.

> **Two changes to your existing pricing — keep the type-aware logic.**
> 1. Price the **whole `impact_graph`** from Op-IM, not just the notice's single line: sum shortfall exposure across every affected PO and tier-1 parent, and add the at-risk value of `Customer_Orders` on the affected items. Report `cascade_exposure_myr` alongside the direct figure.
> 2. Everywhere you read stock, use Op-0's **`available_qty`** (`on_hand − committed`), never `on_hand_qty`. A `phantom_inventory` flag forces confidence to `medium` at best.

### 4.6 Op-3 patch — penalty economics (P0)
Save over: `Contract & Supplier Screener — Procurement (Ops)`.

> **Add penalty resolution — keep the clause-text discipline.**
> Resolve `contracts.x_penalty_ref → Penalties` and carry forward `penalty_type, penalty_amount, escalation_threshold, escalation_terms` (verbatim). Handle the non-numeric case: `penalty_type = volume_rebate_void` with `penalty_amount = 0` is **not** "free" — flag `penalty_non_numeric` and pass the terms text so a human weighs the lost rebate. The expedite verdict is unchanged, but the penalty figures now always travel to Op-4 and Op-ARB. *(Seeded: CT20011 120k; several 95k; four rebate-void 0-amount clauses gated "without VP sign-off".)*

### 4.7 Op-ARB — Resource Arbiter (NEW, P0) — makes "concurrent" real
Save as: `Resource Arbiter — Procurement (Ops)`. Runs **after Op-2/Op-3/Op-SRC, before the Severity Gate**.

> **Outcome:** when two or more open disruptions want the same buffer stock or the same alternative supplier in the same window, only one wins it — chosen by policy — and the others are transparently re-routed to their next-best option or to the Workbench, so the operation never double-promises a scarce resource.
>
> **Constraints:** read `resource_reservations, impact_graph, inventory_positions (available_qty), Alternative_Suppliers, Customer_Orders, config`; write only `resource_reservations` and an arbitration verdict onto the incident; **a reservation is atomic and idempotent** (keyed on resource + incident); ranking weights come from `config.contention_rank_weights`; never starve a `critical` customer-tier incident of a resource a lower-tier incident holds without recording the trade-off; terminal status for the gate join.
>
> **Steps:**
> 1. Determine the scarce resources this incident's recovery needs: (a) buffer stock at a node = `available_qty` to be drawn; (b) an alternative supplier's capacity/MOQ from Op-SRC's top quote.
> 2. For each, check `resource_reservations` for an open claim by another incident in the overlapping window. **Unclaimed** → reserve it (`resource_id, incident_id, qty, locked_at`) and proceed. **Claimed** → rank this incident against the holder by `contention_rank_weights` (default: customer tier desc → cost_at_risk desc → time_to_breach asc). *(Seeded contention: alt supplier 3044 serves both SKU-CEM-101 and SKU-PK-770; 3016 serves three contested SKUs.)*
> 3. **Win** → transfer the reservation, and mark the displaced incident `resource_preempted` so the Orchestrator re-runs its planning against its next-best option. **Lose** → set this incident's `contention_status = waiting` and route it to its next-best sourcing option; if none, `no_resource` → cannot-auto-resolve with the contention trace.
> 4. Output `{reserved[], contention_status: won|waiting|no_resource, preempted_incident_id?}`; reservation TTL = `config.reservation_ttl_min` with auto-expiry logged.
>
> **Clarifications answered in advance:** trigger = Orchestrator after the assessment fan-out joins; output = arbitration verdict JSON; every win/lose/preempt writes a line the Insights page can read; on a reservation-store failure, retry once then route to cannot-auto-resolve — never proceed unreserved; MYR.

### 4.8 Op-4 patch — three-way expedite economics (P0)
Save over: `Recovery Planner — Procurement (Ops)`.

> **Add the penalty-vs-alternatives comparison — keep the expedite firewall.**
> For approval-lane incidents, always compute and show three numbers on the card: **(1) expedite_cost + penalty_amount** (only if the clause is breach-with-penalty, shown as a labelled option with verbatim `escalation_terms`), **(2) alt-source landed cost** from Op-SRC's top quote, **(3) reallocation cost** from Op-RE if a node can cover it. Rank by estimated cost-avoided. When option (1) is cheapest but breaches a clause "without VP sign-off", it is a **Workbench decision, not an auto-action** — present it, never auto-select it. If Op-ARB returned `no_resource`, drop the resource-dependent options and say so honestly (no padded fake option).

### 4.9 Op-LOG — Logistics Monitor (NEW, P1)
Save as: `Logistics Monitor — Procurement (Ops)`.

> **Outcome:** a port event that pushes many in-transit POs past cut-off in the same window is recognised as one incident, not a pile of unrelated late shipments — so one reroute/expedite decision can cover the whole cluster.
>
> **Constraints:** read `Shipments, purchase_order_headers` (UTC-normalised times from Op-0); write a `port_event` correlation onto the affected incidents; cluster window and buffer come from `config.port_cutoff_buffer_hours`; never modify shipment rows.
>
> **Steps:**
> 1. Compute `miss = eta > port_cutoff` per shipment. 2. Cluster misses by `origin_port` + cut-off window. 3. When a cluster size ≥ `config.port_event_min_size`, raise one `port_event` referencing all member shipments/POs and hand it to Op-C for correlation and Op-ARB for prioritisation. *(Seeded: 7 Port Klang shipments share cut-off 2026-07-25.)*
>
> **Clarifications answered in advance:** trigger = Orchestrator on a `port_cutoff_miss` notice or a scheduled shipment sweep; output = `port_event` id + member list; a single isolated miss stays a normal incident; no fabricated ETAs.

### 4.10 Op-CI — Customer Impact & Re-promise (NEW, P1) and Op-RE — Reallocation (NEW, P1)
Save as: `Customer Impact & Re-promise — Procurement (Ops)` and `Node Reallocation — Procurement (Ops)`.

> **Op-CI outcome:** every breach recomputes affected customer promise dates in priority order and drafts (never sends) the customer notice, so downstream customers are re-promised before they chase us.
> **Constraints/steps:** read `Customer_Orders, impact_graph, config`; write `customer_impact` rows; order by `priority` (protect `critical`/`high` first, weights in `config.customer_tier_priority`); recompute `new_promised_date = recovery_eta`; draft comms from a `config` template; output `{orders_repromised[], drafts[]}`. Drafts only, like Op-T emails.
>
> **Op-RE outcome:** as a recovery option, move stock between `Warehouses` nodes to cover a priority order before resorting to a penalty-bearing expedite.
> **Constraints/steps:** read `inventory_positions (available_qty), Warehouses, Customer_Orders`; propose a transfer `{from_node, to_node, qty, cost}` only when the source node's `available_qty` (post-reservation, from Op-ARB) can spare it; never move committed stock; runs as an **Op-T saga step** so it rolls back on failure; output a priced reallocation option for Op-4.

### 4.11 Orchestrator patch
Save over: `Procurement Exception Commander — Orchestrator (Ops)`.

> **Insert into the existing flow — keep every Round 1 rule (B1 short-circuit, gate join, firewall, retry, stateful resume, ledger-always).**
> 1. After Op-1 resolves identity, call **Impact Mapper** before the assessment fan-out. Unresolved identity still short-circuits to Op-7 Pass A (Op-IM is skipped).
> 2. Fan-out is now **Op-2 ∥ Op-3 ∥ Sourcing & RFQ Comparator**; the gate join waits for all three terminal outputs.
> 3. After the join, call **Resource Arbiter** before the Severity Gate. `contention_status = no_resource` → cannot-auto-resolve (Op-7 Pass B). A `preempted_incident_id` re-enters the Reprocessed gate.
> 4. On the approval lane, Op-4 may call **Node Reallocation** for a transfer option and **Customer Impact & Re-promise** for downstream notices before building the card.
> 5. `port_cutoff_miss` notices (or the shipment sweep) run through **Logistics Monitor** → Op-C correlation so a port cluster is one incident.
> All new operators obey the same one-retry, escalate-don't-fabricate, terminal-status contract.

**Done-when (Phase 1):** 15 operators saved and individually tested; a cascade notice prices the full graph; two contending notices produce one winner + one transparently re-routed loser. Satisfies Mandatory #1 with parallel + branching + stateful behaviour, plus Architecture G1–G10.

---

## 5. Phase 2 — Data integration (Supabase ↔ Auto ↔ backend)

**5.1 Auto connectors (the live integrations, Mandatory #5).** In Auto, connect: Supabase (system of record, read/write), Outlook/Teams (inbound channel), Slack/Teams (approval channel), Asana (task PAT, numeric GIDs — curl-201 verified). Each connector, on first successful call, upserts a row into `integration_health` (`name, category, last_ok_at, status`). Google connectors stay excluded per PS.

**5.2 Backend routers (code around the agent).** Follow the template's exact pattern (`app/routers/items.py`: `APIRouter(prefix=…)`, `Depends(get_db)`, SQLAlchemy models in `app/models`, Pydantic schemas in `app/schemas`), and register each under `api_router` in `app/main.py` beside the existing `include_router` calls so they resolve at `/api/*`. Add:

| Router (`app/routers/…`) | Endpoints | Reads/writes |
|---|---|---|
| `commandcenter.py` | `GET /api/command-center/kpis`, `GET /api/command-center/incidents` | `incident_ledger`, `incidents` |
| `workbench.py` | `GET /api/workbench/queue`, `POST /api/workbench/{id}/resolve` | `escalation_queue`, `decision_memory` |
| `policies.py` | `GET/PUT /api/policies`, `GET /api/policies/evaluations` | `config`, `policy_evaluations` |
| `insights.py` | `GET /api/insights` | derived from `incident_ledger`, `disruption_notices`, `Supplier_Tiers` |
| `datamanager.py` | `GET /api/data-manager/health` | `integration_health` |
| `agent.py` | `POST /api/agent/trigger`, `GET /api/agent/activity` | proxy to Auto Workflow API + `incidents` |

`agent.py` calls the Auto Workflow API using the key from `.env` (`AUTO_API_KEY`) to trigger an orchestration and to read live agent activity — this is the wire that makes the Command Center "connected" (Mandatory #2). The audit middleware (see `Audit System Guide.md`) already logs every one of these calls automatically; use the custom `audit.log(...)` service for business events like a Workbench resolution.

**5.3 Never read the CSV directly.** The backend and operators both read Supabase; the CSV only ever seeds it (PS "working with the data").

**Done-when:** `POST /api/agent/trigger` runs a real orchestration; `GET /api/command-center/kpis` returns live ledger numbers; `integration_health` shows four healthy connectors.

---

## 6. Phase 3 — Frontend (what to build, on the template)

The template already ships the shells (README + design-system file): a Dashboard, `workbench/`, `ai/policies/`, `ai/insights/`, `ai/manager` (AIManager component), and `admin/audit/`. **Do not rebuild them — extend them, and replace demo data with live calls** via `apiClient.get/post` from `src/lib/api-client.ts` (endpoints include the `/api` prefix). Strictly follow `design-system-template.md`: `font-display` headings, `Card`/glass containers, `Button variant="gradient"` for primary actions, Lucide icons at `strokeWidth={1.5}`, cornflower `#8AA2DF` active state, the `VisualPattern` blobs, 260px sidebar. No raw hex in components — semantic tokens only.

| Page | Route | What it shows (live) | Endpoint |
|---|---|---|---|
| **Dashboard** | `/` | KPIs the PS names: open disruptions by severity, cost-at-risk vs cost-avoided, time-to-recovery, fill rate, supplier health, inventory by node; agent status | `GET /api/command-center/kpis`, `/incidents`, `/api/agent/activity` |
| **Workbench** | `/workbench` | Queue of `escalation_queue` items with the full Op-7 Pass B package: candidate scores, clause text + penalty, ranked options, predicted choice; Approve/Modify/Reject → resolve | `GET /api/workbench/queue`, `POST /…/resolve` |
| **AI Policies** | `/ai/policies` | The ≥3 editable rules bound to `config` rows (thresholds, expedite/clause blocks, customer-tier priority, contention weights); edit → PUT → live behaviour change; an evaluations tab reading the log | `GET/PUT /api/policies`, `/evaluations` |
| **AI Insights** | `/ai/insights` | Generated observations: recurring delay by supplier, POs trending at risk, demand anomalies beyond safety stock, single-source & sole-source exposure, contracts expiring into a risky window, contention outcomes | `GET /api/insights` |
| **AI Manager** | `/ai/manager` | Chat surface that triggers the Orchestrator and streams delegate→operator→report activity | `POST /api/agent/trigger`, `GET /api/agent/activity` |
| **Data Manager** (NEW) | `/data-manager` | One card per connector (Supabase, Outlook/Teams, Slack/Teams, Asana): what it's for + health dot; **mandatory** | `GET /api/data-manager/health` |

**Build the new Data Manager page** by copying an existing page's structure (e.g. `ai/insights`) for layout and the sidebar entry, then rendering `integration_health` rows as glass cards with a green/amber/red status dot. Add the sidebar link in `components/layout/Sidebar.tsx` following the existing icon+active-state pattern.

**Priority order for UI work (Golden Rule):** Workbench first (Mandatory #4, 20% of score), then Policies (20%), then Dashboard + Insights (15%), then Manager + Data Manager, then polish (10%).

**Done-when:** every page reads live backend data (zero template demo arrays remain), and the Data Manager shows connector health. Satisfies Mandatory #2 and the Pillars.

---

## 7. Phase 4 — Policies · Insights · Workbench end-to-end

**7.1 Policies (Mandatory #3).** Expose ≥3 `config`-backed rules in the Policies UI, e.g. `approval_threshold_myr` (severity threshold for auto-action vs escalation), an **expedite-clause block** (`x_expedite_allowed=false` routes to Workbench), and `customer_tier_priority` (who wins contention). On every gate/arbiter decision, write a `policy_evaluations` row (`policy_key, incident_id, inputs, outcome, ts`). Demo the dynamism: edit `approval_threshold_myr` from 50000→10000 and re-run — the same notice flips from auto to approval lane, with the evaluation logged. Editable without code = editing a row, not a prompt.

**7.2 Insights (15%).** Generate from data the agent actually processed (PS "Don't ship static demo data"). Minimum set, each with severity + a suggested action per `command-center-guide.md`: recurring supplier delay pattern, single-source/sole-source exposure (flagging the inactive sole-source 3008), demand anomalies beyond safety stock, contracts expiring into a risky window, and Op-ARB contention outcomes. Use any LLM for phrasing; the numbers come from the ledger and source tables.

**7.3 Workbench (Mandatory #4).** Wire `escalation_queue` → Workbench UI → human resolve → `POST /api/workbench/{id}/resolve` → Op-7 Pass C (Type A loop-back / Type B → Op-T / Type C park). The item must show full context (the Pass B package) and a recommendation. This one end-to-end flow is the single highest-value deliverable.

**Done-when:** a policy edit changes agent behaviour live with a logged evaluation; the Insights page shows generated (not demo) observations; one real exception is resolved in the Workbench and flows back through Pass C.

---

## 8. Phase 5 — Demo, tests, verification

**8.1 Extend your v3 test matrix** with Round 2 cases: cascade notice (3020) → full-graph pricing; two contending notices (SKU-CEM-101 + SKU-PK-770 via alt 3044) → one wins, one re-routes; penalty-cheaper-than-disruption expedite → Workbench decision; port cluster (Port Klang 2026-07-25) → one `port_event`; phantom-inventory SKU → priced on `available_qty`; FK-orphan shipment 90999 → quarantined, not fabricated; duplicate supplier name → ambiguous, id-resolved.

**8.2 Demo arc (~5–10 min, per PS deliverables):** judge drops an unseen notice into Outlook/Teams → Orchestrator delegates (watch in AI Manager) → Impact Mapper expands the cascade → parallel assessment + sourcing → Arbiter resolves a live contention → Slack approval card → resolve in Workbench → Op-T executes (Supabase update + Asana task + draft email) → ledger ticks cost-avoided/TTR → edit a policy threshold and re-run to show the routing flip with zero code → feed the inactive sole-source notice to show it parking gracefully.

**8.3 Verification before submission:** re-run the dataset-forensics checks (`Round2_Dataset_Findings.md`) against live Supabase to confirm the seed matches; parse-validate the SQL migration (pglast); curl every new `/api/*` endpoint; confirm no page still renders a template demo array; confirm `integration_health` shows all connectors green. Keep everything config/graph-driven so an unseen judge record runs without code changes.

---

## 9. Sequencing against the hackathon timeline

Mapping to `hackathon-brief.md` phases:

| Brief phase | Do this |
|---|---|
| First 2h | Phase 0 (Supabase, schema, seed, template up) + design the operator additions |
| Hours 2–6 | Phase 1 P0 operators (Op-0/Op-1 patches, Op-IM, Op-2/Op-3 patches, Op-ARB) + Phase 2 backend routers |
| Hours 6–10 | Remaining operators (Op-SRC, Op-LOG, Op-CI, Op-RE, Op-4 patch, Orchestrator) + Workbench end-to-end (Phase 4.3) |
| Hours 10–14 | Frontend wiring (Phase 3) + Policies live-edit + Insights (Phase 4.1–4.2) + UI polish |
| Final 2h | Phase 5: test matrix, demo rehearsal, verification, docs |

**The critical path** is: Supabase seeded → Op-IM + Op-ARB working → Workbench resolves one real exception → one policy edit changes behaviour live. Everything else is breadth and polish on top of that spine.

---

*Every recommendation here is traceable to a repo doc or a verified dataset finding; record IDs are illustrative of the current export, and the build stays general because the judging set is hidden.*
