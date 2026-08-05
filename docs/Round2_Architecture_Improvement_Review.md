# Round 2 Architecture Improvement Review — Procurement Exception Commander

**Prepared as:** Senior Solution Architect review
**Baseline:** Round 1 build — 1 Orchestrator + 10 Operators (Op-S, Op-C, Op-0, Op-1, Op-2, Op-3, Op-4, Op-T, Op-6, Op-7), config-driven, Supabase system of record, saga execution, self-learning.
**Measured against:** Round 2 Problem Statement + verified Dataset 2 traps.
**Scope of this review:** Round 2 net-new capabilities · data-trap hardening · architecture & scaling. *(Platform pillars — Data Manager, Insights, Policies UI — intentionally out of scope here.)*

---

## 1. The one-line verdict

The Round 1 build is a strong **single-incident engine**: it takes one notice, cleans it, prices one supplier+item blast radius, screens one contract, and routes one decision. Round 2 is a **portfolio operation**: many incidents alive at once, cascading across tiers, competing for the same scarce resources, spanning shipments, warehouses, and downstream customers. The gap is not quality — it is **dimensionality**. Almost every Round 1 operator reasons about *one node*; Round 2 needs operators that reason about a *graph* and an *arbiter* that reasons across *concurrent incidents*.

The good news: the foundations that are hardest to retrofit — the Data Integrity Gate, config-driven governance, idempotency/locking, saga execution, and the escalation-always-fires discipline — are already in place. Most of the work is **additive**, matching your preferred pattern.

---

## 2. Gap map — Round 1 capability vs Round 2 demand

| # | Round 2 demand (PS + data) | Round 1 today | Gap | Fix type | Priority |
|---|---|---|---|---|---|
| G1 | Tier-2 failure cascades into ~3–5 tier-1 suppliers (`Supplier_Tiers`) | Op-2 prices one supplier+item | No tier traversal; blast radius under-counts 3–5× | **New operator** (Impact Mapper) | P0 |
| G2 | Two disruptions compete for the same alt supplier / same buffer stock | Op-C locks per-SKU only | No cross-incident resource arbitration | **New operator + state** (Resource Arbiter) | P0 |
| G3 | Expedite breaches clause but is cheaper once penalties counted (`Penalties`) | Op-3 captures clause+amount; Op-4 notes penalty | No true expedite-vs-penalty-vs-disruption economics; `escalation_threshold`/`terms` unused | **Extend Op-3/Op-4** | P0 |
| G4 | Alternative sourcing with price/lead-time/MOQ/validity (`Alternative_Suppliers`) | Op-3 only counts `alt_supplier_exists` | No quote comparison; MOQ & `valid_until` ignored | **New operator** (Sourcing/RFQ) | P1 |
| G5 | Port strike puts many in-transit POs past cut-off at once (`Shipments`) | Op-1 classifies `port_cutoff_miss` from notice text | No structured shipment data; no clustering of a single port event | **New operator** (Logistics Monitor) | P1 |
| G6 | Multi-node inventory + phantom stock (`inventory_positions.committed_qty`, `Warehouses`) | Op-2 reads `on_hand` at one location | Ignores `committed_qty`; no node awareness; no reallocation | **Extend Op-0/Op-2 + new operator** (Reallocation) | P0 (netting) / P1 (realloc) |
| G7 | Customer re-promising & tier-priority (`Customer_Orders`) | No operator touches downstream orders | Customer impact and comms absent; can't honour customer-tier policy | **New operator** (Customer Impact & Re-promise) | P1 |
| G8 | Duplicate/near-duplicate suppliers, inactive twins | Op-1 fuzzy ladder resolves by name→item-join | Exact-duplicate names now exist; inactive-twin risk | **Harden Op-1** | P0 |
| G9 | Planted FK orphans on new tables (shipment→PO, quote→supplier) | Op-0 covers 8 R1 tables | New tables not integrity-gated | **Extend Op-0** | P0 |
| G10 | `severity`/`confidence` now on notices; timezone `+08:00` on ETAs | Gate derives its own; dates parsed loosely | Native signals unused; cut-off math timezone-fragile | **Extend Op-1/Gate** | P2 |

P0 = required for Round 2 to be correct at all · P1 = fills a named Round 2 "what you can add" function · P2 = correctness hardening.

---

## 3. Recommended target architecture

Keep the Orchestrator-coordinates-named-operators pattern. Add a **graph/impact tier** before pricing and a **portfolio arbiter** before the gate. The incident object grows from a node into a small subgraph.

```
Op-S → Op-C → Op-0 → Op-1
                       │
                 [NEW] Op-IM  Impact Mapper ── walk Supplier_Tiers + Shipments + Customer_Orders
                       │        (blast radius = all affected tier-1 POs, in-transit shipments, at-risk customer orders)
                       ├───────────────┬───────────────┐  (parallel)
                       ▼               ▼               ▼
                Op-2 Pricer      Op-3 Screener   [NEW] Op-SRC Sourcing/RFQ
              (node-aware,      (+penalty econ,   (quote compare: price×MOQ,
               committed-net)    escalation_terms) lead time, valid_until)
                       └───────┬───────┴───────────────┘
                               ▼
                     [NEW] Op-ARB Resource Arbiter ── reserves scarce buffer stock / alt-supplier
                               │                        capacity across ALL open incidents; ranks contenders
                               ▼
                        Severity & Policy Gate  (uses native severity×confidence)
                    ┌──────────┼───────────────┬──────────────┐
                 monitored   auto           approval        cannot-auto-resolve
                               │           Op-4 Planner            │
                               │        (+ [NEW] Op-CI re-promise) │
                               └──────────┬───────────┴────────────┘
                                          ▼
                        Op-T Executor (+ [NEW] Op-RE Reallocation step)
                                          ▼
                                    Op-6 Ledger ── + cascade/customer/contention dims
                                          ▲
                                    Op-7 Reasoning & Feedback (unchanged core)
```

Net change: **~5 new operators, 4 extended** — comfortably clears the "five or more Operators" mandate with headroom, and every addition maps to a named Round 2 function.

---

## 4. Net-new capabilities (detailed recommendations)

### 4.1 Op-IM — Impact Mapper *(new, P0)* — the biggest single gap
Insert **between Op-1 and the Op-2/Op-3 fan-out**. Its job is to expand one notice into the true affected set before anything is priced.

- Walk `Supplier_Tiers` from the named supplier: if it is tier-2/3, collect every tier-1 parent that `depends_on` it (transitively) and pull *their* open PO lines. *Evidence: supplier 3020 → 5 tier-1 parents; 3033 → 4.*
- Join `Shipments` on the affected POs to surface in-transit exposure and imminent `port_cutoff` misses.
- Join `Customer_Orders` on the affected items to surface downstream promise-date risk and customer tier.
- Emit an `impact_graph` object (affected suppliers, POs, shipments, customer orders) that Op-2 prices in aggregate rather than per single line.

Without Op-IM, every cascade in the dataset is silently under-priced. This is the highest-leverage addition.

### 4.2 Op-ARB — Resource Arbiter *(new, P0)* — makes "concurrent" real
Insert **after Op-2/Op-3, before the gate**. Round 2's defining scenario is two disruptions wanting the same alternative supplier or the same buffer stock in the same hour. Op-C's per-SKU lock prevents double-*writes* but does not *arbitrate scarcity*.

- Maintain a `resource_reservations` table (scarce buffer stock per node, alt-supplier capacity/MOQ per item-window).
- When an incident's recovery needs a shared resource, attempt a reservation; if already claimed by another open incident, rank the contenders (customer tier → cost at risk → time-to-breach, all config weights) and let the loser fall through to its next-best option or to the Workbench.
- *Evidence: alt supplier 3044 is the listed fallback for both SKU-CEM-101 (9 notices) and SKU-PK-770 (11); 3016 for three contested SKUs.*

This is what turns ten single-incident runs into one governed operation, and it is exactly what judges compare on ("holds several disruptions at once, weighs them against each other").

### 4.3 Penalty economics *(extend Op-3 + Op-4, P0)*
The `Penalties` table adds `penalty_amount`, `escalation_threshold`, and `escalation_terms` you are not yet consuming.

- Op-3: resolve `contracts.x_penalty_ref → Penalties`; carry `penalty_type`, `penalty_amount`, `escalation_threshold`, verbatim `escalation_terms` forward. Handle the `volume_rebate_void` case where `penalty_amount = 0` but the real cost is a lost rebate — flag it `penalty_non_numeric` so it is never scored as "free".
- Op-4: compute the decision the PS asks for explicitly — **min( expedite_cost + penalty , disruption_cost , alt_source_cost )** — and present all three on the card. When the cheapest option breaches a clause (especially `without VP sign-off`), it becomes a **Workbench decision, not an auto-action**. *Evidence: CT20011 fixed_breach_fee 120k; several 95k; four rebate-void 0-amount clauses.*

### 4.4 Op-SRC — Sourcing / RFQ comparator *(new, P1)*
Consume `Alternative_Suppliers` properly: rank candidate quotes by landed cost = `price × max(shortfall, moq)`, add `lead_time_days`, and **honour `valid_until`** (all 41 quotes are currently valid, but build for expiry since the hidden set will seed stale ones). Reject the orphan quote (`supplier_id 3999`) per G9. Feeds Op-4 and Op-ARB.

### 4.5 Op-Logistics Monitor *(new, P1)*
Ingest `Shipments`; compute `eta > port_cutoff` and **cluster misses by `origin_port` + cut-off window** so a single port strike becomes one incident, not 7. *Evidence: 7 Port Klang shipments share cut-off day 2026-07-25.* Emit a `port_event` that Op-C can correlate and Op-ARB can prioritize.

### 4.6 Customer Impact & Multi-node Reallocation *(new, P1)*
- **Op-CI (Customer Impact & Re-promise):** on any priced breach, recompute affected `Customer_Orders.promised_date`, order by `priority` (protect `critical`/`high` first), and draft customer comms (draft-only, like Op-T emails).
- **Op-RE (Reallocation):** as a recovery option, move stock between `Warehouses` nodes to cover a priority order before expediting — often cheaper than a penalty-bearing expedite. Runs as an Op-T saga step so it rolls back cleanly.

---

## 5. Data-trap hardening (correctness before cleverness)

These are cheap to add and directly rewarded ("handle messy data / never invent a value").

- **Phantom inventory (P0):** everywhere stock is read, use **`available = on_hand_qty − committed_qty`** and compare to `safety_stock`, never raw on-hand. Add to Op-0 as a derived field so Op-2 inherits it. *Evidence: SKU-CEM-101 MY02 reads 1706 on-hand but 26 available; SKU-EL-440 MY01 620→30.*
- **Duplicate-supplier entity resolution (P0):** Op-1 must **resolve by `id`, never by `name`**, and treat exact-name matches with different IDs/tiers/status as an explicit ambiguity that carries all candidates forward. Add an "inactive-twin" guard: prefer `status = active`, and if the only match is inactive, escalate. *Evidence: 6 exact-duplicate name pairs incl. Zenith Polymers (3051/3072), Delta Rubber GmbH (3005 inactive / 3032 active); "Rapid" decoys frequently inactive.*
- **FK-orphan gating (P0):** extend Op-0's integrity rules to the new tables — `Shipments.po_header_id → headers`, `Alternative_Suppliers.supplier_id → suppliers`, `Penalties.contract_id → contracts`, `Customer_Orders.ship_from_node → Warehouses`. Any unresolved FK → quarantine + Workbench, never a fabricated parent. *Evidence: shipment `po_header_id 90999`, quote supplier `3999`.*
- **Inactive sole-source (P0):** flag `sole_source AND status=inactive` as top-severity "no viable primary" in Op-3. *Evidence: 3008 is sole-source + inactive; 3020 is sole-source + the 5-parent cascade node.*
- **Confidence-gated action (P2):** the notice now carries `severity` and `confidence` (0.56–0.96). Use confidence to gate **auto-action vs. escalate**, not act-vs-ignore (nothing is below 0.5). 29/118 notices sit below 0.70 — these should never auto-execute.
- **Timezone normalization (P2):** normalize `eta`, `eta_ts (+08:00)`, and `port_cutoff` to a single zone (UTC or fixed MYT) before any cut-off/promise comparison — a date-only compare flips near midnight.

---

## 6. Architecture & scaling improvements

- **Locking granularity → resource granularity.** Today's per-SKU `item_locks` prevents double-writes; Round 2 needs reservations on *shared resources* (buffer stock, alt-supplier capacity). Op-ARB + `resource_reservations` generalizes the lock you already have. Keep the 60-min TTL / auto-expiry discipline.
- **Single-incident gate → portfolio gate.** The Severity Gate decides one incident in isolation. Add a thin **prioritization queue** so when N incidents are gated in the same window, they are ranked (customer tier, cost at risk, time-to-breach) and scarce resources go to the top. This is Op-ARB's ranking surfaced to the Orchestrator.
- **Incident object → incident subgraph.** Op-IM changes the carried context from one row to a small graph (suppliers, POs, shipments, customer orders). Version it and keep the "never re-read raw after Op-0" rule so the subgraph is the single source of truth downstream.
- **Idempotency across new side-effects.** Extend the saga's step-keying to reallocation moves and customer re-promise drafts so a retry never double-moves stock or double-notifies a customer.
- **Ledger dimensionality.** Op-6 should record the new dimensions — cascade depth (tier-1 parents saved), customer orders protected, contention outcomes (who won the buffer), penalty avoided vs paid — so Insights and the demo can show them. Cheap now, expensive to backfill later.
- **Config additions.** New editable rows: `contention_rank_weights`, `customer_tier_priority`, `reallocation_enabled`, `penalty_vs_expedite_bias`, `confidence_auto_floor`, `port_cutoff_buffer_hours`. Keeps Round 2's richer logic tunable without code, consistent with your governance model.
- **Build for the general case.** The PS warns a judge may run an unprepared record and the scoring set is hidden. Every rule above is graph/config-driven, not row-specific — preserve that discipline; do not hardcode to the SKUs cited here.

---

## 7. Suggested sequencing (highest ROI first)

1. **P0 correctness that touches everything:** phantom-inventory netting, id-based entity resolution, FK-orphan gating in Op-0. *(Small, prevents wrong numbers.)*
2. **Op-IM Impact Mapper.** *(Unlocks correct blast radius for every cascade.)*
3. **Penalty economics in Op-3/Op-4.** *(Turns the signature "cheaper to breach" trap into a real decision.)*
4. **Op-ARB Resource Arbiter + `resource_reservations`.** *(Makes "concurrent disruptions" genuine — the headline judging scenario.)*
5. **Op-SRC, Logistics Monitor, Op-CI/Op-RE.** *(Fill the named "what you can add" functions and add operator count.)*
6. **Ledger dimensions + confidence/timezone hardening.** *(Polish and demo legibility.)*

Items 1–4 are the difference between "runs Round 1 on a bigger file" and "runs a governed multi-disruption operation." Items 5–6 are where bonus points live.

---

*Grounded in the Round 1 workflow spec and per-operator prompt pack v3, the Round 2 Problem Statement, and trap evidence verified against `dataset/csv/` (see `Round2_Dataset_Findings.md`). Record IDs are illustrative of the current export; the judging set is separate and hidden.*
