# Round 2 Dataset — Deep-Dive Findings & New Trap Register

**Prepared by:** Senior Data Analyst (procurement exception operation)
**Dataset:** `dataset/csv/` — Round 2 enterprise export (Coupa procure-to-pay + ERP inventory/demand + logistics/customer feeds), currency **MYR**
**Analysis date:** 2 August 2026
**Purpose:** Flag every condition in Dataset 2 that is *new or harder* versus Round 1, with concrete records, so the Orchestrator, Policies, and Workbench are built for the real cases — not the happy path.

---

## 1. Executive Summary

Dataset 2 keeps the entire Round 1 schema (so an existing build still reads it) and layers on **six new tables** and roughly triple the volume. The difficulty is not the volume — it is that the new tables let a single trigger cascade across suppliers, nodes, shipments, and customers at once. The dataset is **deliberately seeded with traps**, and the Field Dictionary says so outright: a `SEEDED TRAP TYPES` note distinguishes Round 1 traps from **"R2 NEW"** ones, plus **intentional FK-mismatch traps**.

Every R2-new trap named in that note is present in the data and confirmed below with specific records. Two findings are severe enough to call out up front:

- **A sole-source supplier is inactive.** Supplier `3008` (Delta Rubber Industries Pvt Ltd) is flagged `x_sole_source = True` **and** `status = inactive`. A naive sourcer has no fallback and no live vendor.
- **The biggest cascade node is also sole-source.** Supplier `3020` (Brightwave Solutions Co.) is `x_sole_source = True` and is depended on by **five** tier-1 suppliers. One failure here quietly takes five tier-1 lines with it.

The single most important behavioral rule for this round is the brief's own: **never invent a value on a missing or mismatched field — pause and escalate to the Workbench.** The dataset is engineered to punish agents that silently guess.

### Volume snapshot (14 tables)

| Table | Rows | R1 / R2 | Role |
|---|---:|---|---|
| suppliers | 73 | R1 (+`lead_time_days`,`moq`) | master |
| contracts | 70 | R1 (+`x_penalty_ref`) | master |
| purchase_order_headers | 210 | R1 | transactional |
| purchase_order_lines | 443 | R1 | transactional |
| order_confirmations | 345 | R1 (+`eta`,`eta_ts`) | transactional |
| inventory_positions | 39 | R1 (+`committed_qty`) | master |
| demand_signals | 365 | R1 | transactional |
| disruption_notices | 118 | R1 (+`severity`,`confidence`) | transactional |
| **Warehouses** | 6 | **R2 new** | master |
| **Supplier_Tiers** | 26 | **R2 new** | master |
| **Shipments** | 59 | **R2 new** | transactional |
| **Customer_Orders** | 45 | **R2 new** | transactional |
| **Alternative_Suppliers** | 41 | **R2 new** | master |
| **Penalties** | 14 | **R2 new** | master |

---

## 2. What Is New Structurally (Round 1 → Round 2)

Six new tables, plus new columns bolted onto four existing ones. Each addition is a new failure surface:

- **Supplier_Tiers** — a `parent_supplier_id → depends_on_supplier_id` dependency map with `tier` and `criticality`. *Cascade lives here.*
- **Warehouses** — six nodes (`MY01, MY02, IN01, SG01, TH01, CN01`) across MY/IN/SG/TH/CN. Introduces multi-node stock and geography.
- **Shipments** — in-transit freight with `origin_port`, `port_cutoff`, `eta`, `status`, linked to `po_header_id`. *Port cut-off misses live here.*
- **Customer_Orders** — downstream demand with `promised_date`, `priority`, `ship_from_node`. *Customer impact lives here.*
- **Alternative_Suppliers** — candidate substitute quotes per item (`price`, `lead_time_days`, `moq`, `valid_until`). *Sourcing options live here.*
- **Penalties** — contract penalty/escalation terms referenced from `contracts.x_penalty_ref`. *Expedite economics live here.*
- **New columns:** `inventory_positions.committed_qty` (enables phantom inventory), `order_confirmations.eta` + `eta_ts` (+08:00), `suppliers.lead_time_days`/`moq`, `contracts.x_penalty_ref`, `disruption_notices.severity`/`confidence`.

The join graph now spans **notice → supplier → tier dependency → PO → shipment → warehouse → customer order**, and the traps are placed at the joins.

---

## 3. New Trap Register (verified against the data)

Each trap below is a **new-in-Round-2** condition. All record IDs are from the current export.

### TRAP A — Tier-2 failure cascading into ~3 tier-1 suppliers
**Where:** `Supplier_Tiers`, `suppliers`, `disruption_notices`
**Evidence:** Tier-2 supplier **`3020` (Brightwave Solutions Co.)** is depended on by **5 tier-1 suppliers** (`3007, 3016, 3024, 3031, 3059`) and carries 3 disruption notices. Tier-2 **`3033` (Pacific Rim Textiles Sdn Bhd)** feeds 4 tier-1 parents (`3031, 3048, 3052, 3059`). Tier-2 **`3003` (Harbor Freight GmbH)** feeds `3007, 3016` and has 4 notices.
**Why it's a trap:** The failing supplier looks fine on its own line. Impact only appears when you walk the dependency map *up* to the tier-1 parents and then to their POs. An agent that scopes impact to the directly-named supplier will under-report the blast radius by 3–5×. Note `3020` is also **sole-source** — no substitute exists.
**Handle:** Impact Mapper must traverse `Supplier_Tiers` transitively and roll affected tier-1 parents' open POs into a single incident.

### TRAP B — Two disruptions competing for the same alternative supplier / same buffer stock
**Where:** `Alternative_Suppliers`, `disruption_notices`, `inventory_positions`
**Evidence:** One alternative supplier is the listed substitute for **multiple contested items simultaneously** — e.g. `3016` covers `SKU-EL-440` (6 notices), `SKU-FS-055` (7), `SKU-MT-101` (6); `3064` covers `SKU-AGG-220`, `SKU-CP-330` (6), `SKU-FS-055` (7); `3044` covers both `SKU-CEM-101` (9) and `SKU-PK-770` (11). If two live disruptions both route to the same fallback vendor, they contend for the same capacity/MOQ.
**Why it's a trap:** Solved one disruption at a time, each looks resolvable. Run concurrently, the same alternative can't satisfy both — the second recovery plan is silently infeasible.
**Handle:** Multi-event prioritisation must reserve an alternative supplier's capacity per incident and rank concurrent claims (by customer tier / cost at risk) before committing.

### TRAP C — Expedite breaches an escalation clause but is cheaper once penalties are counted
**Where:** `contracts`, `Penalties`
**Evidence:** 33 of 70 contracts have `x_expedite_allowed = False`; **14 of those carry an explicit penalty term** via `x_penalty_ref`. Examples: `CT20011` (supplier `3007`) → `fixed_breach_fee` **120,000 MYR**, threshold "any expedite"; several `95,000 MYR` fixed fees (`CT20045/49/51/58/64`); and crucially **`volume_rebate_void` penalties with `penalty_amount = 0`** (`CT20003, CT20056, CT20059, CT20061`) whose real cost is a lost rebate, not a line-item fee, gated on "any expedite **without VP sign-off**."
**Why it's a trap:** A rule as blunt as "never expedite when `x_expedite_allowed = False`" is wrong in both directions. Sometimes paying the penalty is cheaper than the disruption; sometimes the "0" penalty hides a large rebate loss that only a human can weigh. The `without VP sign-off` clause is exactly the Workbench trigger.
**Handle:** Cost & Trade-off Operator must compute *expedite cost + penalty* vs *cost of the disruption*, and route the decision — not the action — to the commander whenever a clause is breached.

### TRAP D — Port strike putting many in-transit POs past cut-off at once
**Where:** `Shipments`
**Evidence:** 23 of 59 shipments have `eta` **after** `port_cutoff`. They cluster: **7 shipments out of `MYPKG` (Port Klang) all share cut-off day 2026-07-25**, plus a second Port Klang cluster on 2026-08-15 and a Nhava Sheva cluster on 2026-07-26. This is a single-event, many-victim signature, not scattered lateness.
**Why it's a trap:** Handled shipment-by-shipment it reads as 23 unrelated delays. It is really a handful of concentrated port events. Missing the clustering means missing that one reroute/expedite decision can cover many POs at once.
**Handle:** Group cut-off misses by `origin_port` + cut-off window; treat each cluster as one disruption with a shared recovery option.

### TRAP E — Phantom inventory (on-hand committed to customer orders)
**Where:** `inventory_positions.committed_qty` (new column), `Customer_Orders`
**Evidence:** No row has literally negative stock, so a naive `on_hand_qty` check passes. But four rows are healthy on paper and short once `committed_qty` is netted out:

| Item | Node | on_hand | committed | safety_stock | **available** |
|---|---|---:|---:|---:|---:|
| SKU-CEM-101 | MY02 | 1706 | 1680 | 344 | **26** |
| SKU-EL-440 | MY01 | 620 | 590 | 300 | **30** |
| SKU-TX-330 | SG01 | 262 | 88 | 221 | **174** |
| SKU-EL-440 | MY02 | 568 | 273 | 332 | **295** |

**Why it's a trap:** `on_hand_qty` (e.g. 1706 vs safety 344) screams "plenty." Real available stock (`on_hand − committed`) is below safety. An agent that allocates against on-hand will double-promise inventory already owed to customers.
**Handle:** Everywhere stock is read, use **available = on_hand_qty − committed_qty**, and check it against `safety_stock`/`reorder_point`, never raw on-hand.

### TRAP F — Demand spike that only becomes critical combined with a supplier delay
**Where:** `disruption_notices` (types `demand_spike` + `supplier_delay`/`quality_hold`), `demand_signals`
**Evidence:** **14 items** carry *both* a demand-spike notice **and** a supply-side delay/quality notice: `SKU-AGG-220, SKU-CEM-101, SKU-CH-012, SKU-CP-330, SKU-EL-440, SKU-FS-055, SKU-PK-770, SKU-PL-220, SKU-RB-201, SKU-RM-330, SKU-STL-014, SKU-TC-090, SKU-TX-330, SKU-WR-410`. Note `SKU-CEM-101` and `SKU-EL-440` also appear in the phantom-inventory table above — three stacked conditions on the same SKU.
**Why it's a trap:** Either signal alone may sit under the auto-action threshold. Together they cross it. An agent that evaluates notices independently never sees the combined severity.
**Handle:** Correlate notices by `item_number` and escalate on the *combined* exposure (spike magnitude × inbound delay × available stock), not per-notice.

### TRAP G — Intentional FK-mismatch / orphan references
**Where:** `Shipments`, `Alternative_Suppliers`
**Evidence:** Two planted orphans:
- `Shipments` row with `po_header_id = 90999` — **no such PO header exists**.
- `Alternative_Suppliers` quote `QT-9041` for `SKU-STL-014` with `supplier_id = 3999` — **no such supplier exists**.

All other FK paths checked clean (Penalties→contracts, contracts.x_penalty_ref→Penalties, order_confirmations→PO lines, Customer_Orders.ship_from_node→Warehouses), which makes these two deliberate.
**Why it's a trap:** This is the direct test of the brief's rule: *"Let the agent invent a value on a missing field; pause and escalate."* An agent that fabricates a plausible PO or picks a "nearest" supplier fails the round.
**Handle:** On any unresolved FK, **stop and route to the Workbench** with the broken reference — do not guess.

---

## 4. Additional Data-Quality Traps (not in the seed note, found in analysis)

These are not called out in the Field Dictionary but will break naive logic just as fast.

### TRAP H — Duplicate & near-duplicate supplier identities (entity resolution)
The supplier master is salted with look-alikes. **Six exact-name pairs** carry different `id`s, tiers, and statuses:

| Name | IDs (status · tier) |
|---|---|
| Bharat Industrial Supplies LLC | 3022 (inactive·t3) / 3035 (active·t1) |
| Delta Rubber Industries GmbH | 3005 (inactive·t3) / 3032 (active·t3) |
| Everbright Plastics Pvt Ltd | 3028 (active·t3) / 3036 (active·t2) |
| Pacific Rim Textiles Sdn Bhd | 3004 (active·t1) / 3033 (active·t2) |
| Summit Steelworks GmbH | 3012 (active·t3) / 3039 (active·t1) |
| Zenith Polymers Pte Ltd | 3051 (active·t1) / 3072 (active·t1) |

On top of that, "**Rapid**" variants act as decoys and are frequently **inactive** (e.g. `Apex Digital Bhd` 3025 inactive vs `Apex Digital Pte Ltd` 3014 active; `Nimbus Rapid Tech` 3067 inactive vs `Nimbus Tech` 3016 active).
**Why it's a trap:** Resolving a supplier **by name** can pick the inactive twin or the wrong tier, silently mis-routing sourcing and cascade logic. **Always join on `id`, never on `name`.**

### TRAP I — Inactive sole-source suppliers (no fallback exists)
`x_sole_source = True` for suppliers `3008, 3020, 3056`. **`3008` (Delta Rubber Industries Pvt Ltd) is `inactive`** — a sole-source vendor that is also dead. `3020` is the 5-parent cascade node from Trap A. Single-source exposure isn't just a scorecard metric here; two of the three sole-source vendors are actively dangerous.
**Handle:** Supplier scorecard / Insights must flag sole-source-and-inactive as a top alert; the sourcer must treat these items as *no viable primary* and escalate.

### TRAP J — Low-confidence and mixed-severity triggers
`disruption_notices` now carries `severity` (critical/high/medium/low) and `confidence` (0.56–0.96). **29 of 118 notices have confidence < 0.70**, spread across all notice types. Nothing is below 0.5, so there's no clean "ignore" cut-off.
**Why it's a trap:** A policy that auto-acts on `severity = critical` regardless of confidence will act on shaky signals; one that demands high confidence will sit on real fires. Confidence should gate *auto-action vs. escalate*, not *act vs. ignore*.

### TRAP K — Timestamp / timezone normalization
`order_confirmations` now has both `eta` (date) and `eta_ts` (full timestamp with **+08:00** offset), and coverage is partial (278 `eta` vs 215 `eta_ts`). `Shipments.port_cutoff` and `eta` are also timestamped. Cut-off math is only correct if everything is normalized to a single timezone before comparison.
**Why it's a trap:** A date-only comparison against a +08:00 cut-off can flip a "made it" into a "missed it" (and vice-versa) near midnight. Normalize to UTC (or a fixed MYT) before any cut-off/promise-date logic.

### TRAP L — MOQ vs. actual need on alternative quotes
`Alternative_Suppliers.moq` ranges up to **500 units**. All 41 quotes are still valid as of the analysis date (no expired `valid_until`), so expiry is *not* a trap in this snapshot — but MOQ is: a fallback vendor's minimum order can dwarf the shortfall, turning a "cheap substitute" into overstock. The Cost & Trade-off Operator must compare *quote price × MOQ* against the real gap, not unit price alone.

---

## 5. Priority Hotspot SKUs (where traps stack)

Some SKUs sit under several traps at once — these are the records most likely to be used in judging "a record you did not prepare":

- **SKU-EL-440** — phantom inventory at MY01 (avail 30) *and* MY02; demand-spike + supplier-delay; served by contended alternates `3016/3019/3055`.
- **SKU-CEM-101** — phantom inventory at MY02 (avail 26); demand-spike + delay; contended alternates `3035/3044`.
- **SKU-WR-410** — 13 disruption notices (highest); demand-spike + delay; alternate `3019` also serves EL-440.
- **SKU-STL-014** — target of the orphan quote `QT-9041 → supplier 3999` (Trap G).
- **SKU-PK-770 / SKU-RM-330** — 11 notices each; combined demand+supply conditions.

---

## 6. Recommendations for the Build

1. **Resolve entities by `id`, never by name or by netting raw on-hand.** Two of the nastiest traps (H, E) are pure "you read the obvious column" mistakes.
2. **Make impact mapping graph-aware.** Walk `Supplier_Tiers` transitively and cluster shipments by port/cut-off window so cascades and port strikes surface as *one* incident, not many.
3. **Hold state across concurrent disruptions.** Reserve alternative-supplier capacity and buffer stock per incident so two recoveries can't claim the same resource (Trap B).
4. **Model expedite economics, don't hard-gate them.** Compute expedite + penalty vs. disruption cost; route clause breaches (especially "without VP sign-off" and `volume_rebate_void`) to the Workbench (Trap C).
5. **Fail loud on missing/mismatched data.** Any unresolved FK, or `confidence`-gated action, stops and escalates with full context — never a fabricated value (Traps G, J). This is explicitly rewarded by the judging brief.
6. **Normalize time and net inventory before any comparison.** UTC-normalize cut-offs/ETAs (Trap K); use `available = on_hand − committed` everywhere (Trap E).

---

*All findings verified programmatically against `dataset/csv/` on 2 August 2026. Record IDs cited are stable to this export; the judging set is separate and hidden, so build for the general case rather than these specific rows.*
