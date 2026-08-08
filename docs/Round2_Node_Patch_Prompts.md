# Round 2 — Per-Node Patch Prompts

Each block below is copy-pasteable into the Supervity builder against one operator.
They are **additive patches**: they state only what changes. Nothing here repeats
existing v3 operator content.

Grounded in: the Round 2 Architecture Improvement Review, the live Supabase schema,
and the fetch/security defects observed in the 8 Aug run.

**Build order:** 1 → 2 → 3 → 4 (correctness of the intake path), then 5 → 7 (P0 data
truth), then 8 → 9, then the two new operators (10, 11), then 12.

---

## 1. Fetch Security Configuration

```
PATCH — Fetch Security Configuration node

Bug: in the 8 Aug run this step logged "Started at" and "Last update" but never a
completion time; status stayed `running` while downstream steps proceeded. Because
consumers read its outputs via globals().get(key, default), a stall silently falls
back to hardcoded defaults — meaning the Supabase-governed config is NOT the config
actually in effect, and no one is told.

Changes:
1. Add an explicit terminal state. The step must finish as either `config_loaded` or
   `config_failed` — never remain open. Wrap the Supabase read in a bounded timeout
   (10s) so a hung connection resolves instead of hanging the run.
2. On success, set step_fetch_config_loaded = True and emit the count of config rows
   retrieved plus the resolved values actually in use.
3. On failure or timeout, set step_fetch_config_loaded = False and emit which keys
   fell back to defaults, by name. Defaults are permitted, silent defaults are not.
4. Downstream nodes must read step_fetch_config_loaded. If it is False, tag every
   incident produced in that run with data_quality flag "config_defaults_only" so the
   ledger records that the run was not governed by live config.
5. Do not fabricate a config value that was neither retrieved nor has a declared
   default — raise config_failed instead.

Unchanged: the config table read query, the key list, and all consuming logic.
```

---

## 2. Fetch New Inbound Message

```
PATCH — Fetch New Inbound Message (step_fetch_message_v4)

Two defects beyond the body fix already applied.

Changes:
1. Timezone boundary. today_start is computed as midnight UTC, but operations are
   UTC+8. Any message received between 00:00 and 08:00 local time falls into
   UTC-yesterday and is silently excluded by the receivedDateTime filter. Compute the
   day boundary in MYT (UTC+8), then convert to UTC for the Graph $filter.
2. Observability on body retrieval. Add to the summary output:
     - raw_body_length  (character count of the resolved body)
     - raw_body_source  ('body' | 'uniqueBody' | 'bodyPreview' | 'mime')
   Set raw_body_source inside the fallback chain to whichever branch returned
   non-blank content. A short length paired with source 'bodyPreview' means the two
   better sources are still returning blank and the underlying defect is masked, not
   fixed — that must be visible, not inferred.
3. Fourth fallback. If body, uniqueBody, and bodyPreview are all blank, fetch
   GET /me/messages/{id}/$value (raw MIME), parse with Python's email module, and
   extract the text/plain part. Set raw_body_source = 'mime'.
4. Attachment check. Call GET /me/messages/{id}/attachments and emit
   attachment_count plus filenames. Disruption notices that carry structured detail
   in an attached document must not be treated as fully ingested from the body alone.

Unchanged: subject/sender matching, the supplier keyword list, folder resolution,
and the read-only guarantee (never modify or mark messages).
```

---

## 3. Op-S — Inbound Sentry (Verdict & Action)

```
PATCH — Op-S Inbound Sentry, Verdict & Action step

Bug: in the 8 Aug run the message body was empty and the verdict returned PASS with
"Strike Summary: None". That is a vacuous pass — an empty body means the injection and
content scanners had nothing to scan, which is not evidence of a clean message. An
empty body must never be able to auto-clear.

Changes:
1. Precondition gate, evaluated before any scanner runs: if raw_body is blank after
   the full fallback chain, emit verdict BODY_UNAVAILABLE and route to
   needs_human_triage. Do not emit PASS. Do not emit QUARANTINE either — this is a
   retrieval failure, not a threat finding.
2. The verdict contract gains a third terminal value. It is now
   PASS | QUARANTINE | BODY_UNAVAILABLE.
3. Every verdict must record scanned_char_count. A PASS carrying
   scanned_char_count = 0 is a contradiction and must be rejected by the output
   contract check.
4. When raw_body_source = 'bodyPreview', tag the verdict with flag
   "partial_body_scanned" — a 255-character preview is not the full message, and any
   PASS on it is provisional. Downstream, this flag blocks the auto lane.
5. Sender-domain and subject checks continue to run on BODY_UNAVAILABLE so the
   triage package still carries whatever signal exists.

Unchanged: the suspicious_keywords list (read from config), trusted_sender_check
behaviour, domain verification logic, and the strike-counting model.
```

---

## 4. Op-1 — Intake & Normalizer

```
PATCH — Op-1 Intake & Normalizer, Supabase write contract

The notice and the incident are two different rows in two different tables with a
foreign key between them. Getting this wrong crashes on the FK or silently drops
fields that have no column.

Changes:
1. Write order is fixed: disruption_notices first, then incidents. incidents.notice_id
   is a foreign key to disruption_notices.notice_id; the reverse order fails.
2. Write to disruption_notices exactly these columns:
     notice_id, received_at, channel, supplier_id, item_number, notice_type,
     message_body, severity, confidence
   received_at here is TEXT and stores the RAW inbound value. Do not normalize it —
   messy formats are evidence and are preserved deliberately.
   severity and confidence are TEXT columns, not numeric.
   Use ON CONFLICT (notice_id) DO NOTHING.
3. Write to incidents exactly these columns:
     incident_id, idempotency_key, notice_id, item_number, supplier_id, notice_type,
     status, confidence, data_quality, received_at
   received_at here is TIMESTAMP — the multi-format parser runs at this boundary, not
   earlier. status defaults to 'received' and updated_at to now(); omit both.
   Use ON CONFLICT (idempotency_key) DO NOTHING.
4. Do NOT attempt to write severity to incidents — no such column exists. Severity
   lives on the notice and is read by the Severity Gate directly.
5. Do NOT write exposure_myr or price_basis at intake. Both stay NULL until Op-2
   prices the incident and fills them by UPDATE. Writing a placeholder here is
   exactly the fabricated-value failure the brief forbids.
6. supplier_id is an integer foreign key to suppliers.id. If fuzzy matching did not
   clear fuzzy_match_min_confidence (config, currently 0.80), write NULL and carry
   the full candidate list in data_quality. A guessed ID silently prices the wrong
   supplier's blast radius.
7. Idempotency key format: {supplier_id}-{item_number}-{notice_type}-{period},
   honouring idempotency_window_days from config (currently 3).

Unchanged: semantic schema mapping, notice-type classification, per-type delay
extraction, and the attach-to-existing-incident behaviour on duplicate keys.
```

---

## 5. Op-0 — Data Integrity Gate

```
PATCH — Op-0 Data Integrity Gate, Round 2 additions

Three additions. The first is the highest-value correctness fix in Round 2.

Changes:
1. Phantom inventory netting (P0). Everywhere stock is read, derive and expose
     available_qty = on_hand_qty - committed_qty
   and compare THAT to safety_stock. Never pass raw on_hand_qty downstream as though
   it were usable stock. Emit available_qty as a derived field so Op-2 inherits it
   without recomputing.
   Verified in live data: SKU-EL-440 at MY01 reads 620 on-hand but only 30 available
   against a 300 safety line; SKU-CEM-101 at MY02 reads 1706 but 26 available against
   344. Both look healthy on raw on-hand and are in fact already in stockout.
2. FK-orphan gating (P0). Extend integrity rules to the Round 2 tables:
     shipments.po_header_id      -> purchase_order_headers.id
     alternative_suppliers.supplier_id -> suppliers.id
     penalties.contract_id       -> contracts.id
     customer_orders.ship_from_node -> warehouses.warehouse_code
   Any unresolved FK goes to quarantine_queue with a reason, and the incident carries
   the flag. Never fabricate a parent row to satisfy a join.
3. Quote plausibility. Flag any alternative_suppliers.price that is implausible
   against the item's inventory_positions.unit_cost basis (order-of-magnitude
   deviation). Quarantine it as price_outlier_unverified rather than letting it win a
   ranking on the strength of being corrupt. Observed: a SKU-PL-220 quote at RM248.35
   against a unit_cost basis of RM2,104-3,747.

Unchanged: all Round 1 repair/default/cap/flag rules, the data_quality object shape,
and the confidence model.
```

---

## 6. Op-C — Incident Correlator

```
PATCH — Op-C Incident Correlator, port-event correlation

Change:
1. Accept a port_event object emitted by the new Logistics Monitor. When several
   shipments share an origin_port and fall inside the same cut-off window
   (port_cutoff_buffer_hours, config, currently 24), they are ONE event, not N
   incidents. Correlate them under a single parent incident and suppress the
   duplicate children rather than opening one incident per shipment.
2. Cluster size threshold comes from config (port_event_min_size, currently 3). Below
   that, treat the shipments as independent incidents as today.

Unchanged: per-SKU item locking, the double-commitment prevention model, the
supplier_event_threshold systemic-risk rule, and all existing correlation logic.
```

---

## 7. Op-2 — Blast Radius Pricer

```
PATCH — Op-2 Blast Radius Pricer, Round 2 corrections

Changes:
1. Consume available_qty from Op-0, never on_hand_qty. Days-of-cover becomes
     (available_qty - safety_stock) / demand denominator
   where available_qty already nets out committed_qty. Pricing off raw on-hand
   understates exposure on every item carrying commitments.
2. Node awareness. inventory_positions is keyed on (item_number, location) and the
   same SKU carries materially different unit_cost by node — SKU-RB-201 ranges from
   RM638 at SG01 to RM3,698 at TH01. Price at the affected node's unit_cost. Do not
   average across nodes and do not silently pick the first row returned.
3. Aggregate pricing over the impact graph. When Op-IM supplies an impact_graph,
   price the union of affected PO lines across all affected tier-1 parents, not the
   single notified supplier+item pair. Emit both the single-node figure and the
   cascade total so the ledger can show what the cascade walk added.

Unchanged: type-aware pricing branches, the P75 demand denominator, price_basis from
config (unit_cost), the pre-existing-stockout short-circuit, and confidence
inheritance from Op-0 flags.
```

---

## 8. Op-3 — Contract & Supplier Screener

```
PATCH — Op-3 Contract & Supplier Screener, penalty economics

The penalties table carries three fields not currently consumed.

Changes:
1. Resolve contracts.x_penalty_ref -> penalties and carry forward penalty_type,
   penalty_amount, escalation_threshold, and the VERBATIM escalation_terms text.
   Never paraphrase the clause text — it is what the human approver reads.
2. Handle the zero-amount trap. penalty_type = 'volume_rebate_void' carries
   penalty_amount = 0 while the real cost is a forfeited rebate described only in
   escalation_terms (one such clause states a ~RM85k rebate value). Flag these
   penalty_non_numeric. A zero in penalty_amount must never be scored as "free".
3. Enforce escalation_threshold as a hard routing input, independent of cost. Where
   the threshold reads "any expedite" or "any expedite without VP sign-off", an
   expedite becomes a Workbench decision requiring sign-off even when it is the
   cheapest option on the board.
4. Inactive sole-source is top severity. Flag suppliers where
   x_sole_source = true AND status = 'inactive' as "no viable primary" — there is no
   alternative path AND no working primary. Supplier 3008 is exactly this shape.
5. Alt-supplier self-match exclusion. Exclude from the alternatives list any supplier
   that is the disrupted supplier itself. Observed live: supplier 3007 is listed as an
   alternative source for SKU-PL-220 and is also the supplier that raised the delay.
6. Compromised-alternative check. Exclude or flag any alternative that is itself a
   tier-1 dependent of the failed supplier in supplier_tiers. Observed live: supplier
   3024 is the headline alternative for SKU-RB-201 and simultaneously depends on
   supplier 3020 for the same feedstock — it fails when 3020 fails.

Unchanged: contract resolution via status as authority, the multi-published tiebreak,
expedite_allowed determination, and the thin_alt_source rule.
```

---

## 9. Op-4 — Recovery Planner

```
PATCH — Op-4 Recovery Planner, three-way economics

Change:
1. Compute and present all three paths explicitly on every approval card:
     min( expedite_cost + penalty_amount , disruption_cost , alt_source_cost )
   Show all three figures, not just the winner. The signature Round 2 scenario is that
   breaching a clause is genuinely cheaper — the card must make that visible and
   attributable rather than presenting a single recommendation.
2. Where penalty_non_numeric is flagged, surface the escalation_terms text in place of
   an amount. Do not substitute zero and do not estimate the rebate value.
3. When the cheapest option breaches a clause whose escalation_threshold requires
   sign-off, the card is an approval request — never an auto-action, regardless of how
   far below approval_threshold_myr the net cost sits.
4. Rank alternative quotes on landed cost = price x max(shortfall, moq), plus
   lead_time_days, honouring valid_until. An expired quote is not an option. Order per
   sourcing_rank_weights from config (currently landed_cost_asc, lead_time_asc).
5. Sole-source and thin-alt-source incidents produce an honest reduced option set.
   Where the only remaining honest answer is partial mitigation, say so and carry the
   residual exposure forward rather than presenting a full recovery.

Unchanged: option generation from the availability profile, cost-avoided and TTR
estimation, and the ranked card format.
```

---

## 10. NEW OPERATOR — Op-IM Impact Mapper

```
NEW OPERATOR — Op-IM Impact Mapper

This is a build, not a patch. Insert between Op-1 and the Op-2 / Op-3 fan-out.

Responsibility: expand one notice into the true affected set before anything is
priced. Round 1 prices one supplier + one item; a tier-2 failure actually propagates
to every tier-1 parent that depends on it, and blast radius is under-counted several
fold without this step.

Logic:
1. Walk supplier_tiers from the notified supplier. If it is tier-2 or tier-3, collect
   every tier-1 parent whose depends_on_supplier_id resolves to it, transitively, to a
   maximum of cascade_max_depth (config, currently 3). Verified live: supplier 3020
   has five tier-1 relationships depending on it across two component types.
2. Pull the open PO lines belonging to those affected parents.
3. Join shipments on the affected POs to surface in-transit exposure and imminent
   port_cutoff misses.
4. Join customer_orders on the affected items to surface downstream promise-date risk
   and customer priority tier.
5. Write one impact_graph row: affected_supplier_ids, affected_po_ids, shipment_ids,
   customer_order_ids, cascade_depth, tier1_parents_count.

Output: an impact_graph object that Op-2 prices in aggregate and Op-ARB uses to rank
contention.

Constraints: traversal is data-driven from supplier_tiers — never hardcode supplier
IDs or SKUs. Respect cascade_max_depth. Any unresolved FK during traversal goes to
quarantine rather than being skipped silently.
```

---

## 11. NEW OPERATOR — Op-ARB Resource Arbiter

```
NEW OPERATOR — Op-ARB Resource Arbiter

This is a build, not a patch. Insert after Op-2 / Op-3, before the Severity Gate.

Responsibility: arbitrate scarcity across ALL open incidents. Op-C's per-SKU lock
prevents double-writes; it does not decide who gets a scarce resource when two live
incidents both need it. This is what makes "several disruptions at once" real rather
than ten independent single-incident runs.

Logic:
1. When a recovery plan requires a shared resource — buffer stock at a node, or
   alt-supplier capacity for an item-window — attempt a reservation in
   resource_reservations before the plan is presented as available.
2. If the resource is already reserved by another open incident, rank the contenders
   using contention_rank_weights from config (currently customer_tier_desc,
   cost_at_risk_desc, time_to_breach_asc). Customer tier order comes from
   customer_tier_priority (critical, high, medium, low).
3. The winner holds the reservation. The loser falls through to its next-best option,
   or to the Workbench if none remains. A loser must never be told a resource is
   available when it has been claimed.
4. Reservations expire at reservation_ttl_min (config, currently 120 minutes) and
   auto-release. Consumed reservations are marked, not deleted, so the ledger can
   report who won each contention.
5. Surface the ranking to the Orchestrator so that when N incidents gate in the same
   window they are processed in priority order rather than arrival order.

Constraints: reservation attempts must be idempotent under retry — a saga retry must
never double-reserve. All ranking weights come from config rows; no ranking logic is
hardcoded.
```

---

## 12. Op-6 — Ledger & Recovery Clock

```
PATCH — Op-6 Ledger & Recovery Clock, Round 2 dimensions

Change:
1. Record the new dimensions on every ledger line, in data_quality:
     - cascade_depth and tier1_parents_count (how much the impact walk added)
     - customer_orders_protected (count, and how many were critical/high priority)
     - contention_outcome (which incident won a contested resource, and what the
       loser fell through to)
     - penalty_avoided_myr vs penalty_paid_myr, kept as separate figures
     - residual_exposure_myr for any incident resolved only partially
2. Parked incidents must still write a ledger line. An incident that reached only
   interim mitigation records its cost avoided AND its residual exposure — reporting
   the protected figure alone overstates the result.
3. Distinguish outcome honestly: 'resolved' and 'parked' are different states and the
   dashboard aggregate must not silently roll partial mitigations in as full
   recoveries.

Unchanged: exposure/cost-avoided/TTR computation, timestamp capture from state
transitions, and the dashboard aggregate query shape.

Note: these dimensions are cheap to add now and expensive to backfill later — every
run before this patch lands is a run whose cascade and contention data is lost.
```

---

## 13. Fetch Incident Data — input contract (URGENT)

```
PATCH — Fetch Incident Data node, input validation

Bug observed 8 Aug 18:39 run. The "Incident ID" input received an Outlook Graph
message ID (AQMkADAw...OBNw7wAAAA==) instead of an incidents.incident_id. No such row
exists. Every incident-scoped query returned 0 rows; only the three unscoped
full-table reads (config 22, penalties 14, warehouses 6) returned data. The gate then
minted a NEW incident row under a generated UUID and wrote a LOW-confidence verdict
against it — fabricating a record instead of failing.

Changes:
1. Validate the input before any query runs. Resolve it against incidents.incident_id.
   If it does not resolve, HARD FAIL the step with reason incident_not_found. Do not
   generate a replacement ID. Do not create an incident row. Do not proceed to the
   integrity gate.
2. Detect the wrong-type case explicitly. A Graph message ID is long, base64-ish, and
   ends in '=='. If the input matches that shape, fail with reason
   graph_message_id_supplied_expected_incident_id so the misconfiguration is named
   rather than reported as missing data.
3. Fix the upstream wiring: the intake path must pass incidents.incident_id (the value
   Op-1 wrote), not the message ID. The message ID belongs in
   disruption_notices/message provenance, not as an incident key.
4. Emit a fetch_context_complete boolean. It is False whenever a table expected to be
   incident-scoped returns 0 rows. The integrity gate must refuse to run against an
   incomplete context rather than scoring it.
5. Never report "Synced" for a table that returned 0 rows on an incident-scoped query.
   Report it as "Empty — context incomplete". Zero rows labelled Synced reads as a
   successful fetch of an empty world.

Unchanged: the table list, the query shapes, and the config/warehouse full-table reads.
```

---

## 14. Op-0 — FK-orphan false positives and unsafe defaults

```
PATCH — Op-0 Data Integrity Gate, orphan gating guard

Bug observed 8 Aug 18:39 run. All 14 penalties were quarantined as FK orphans. In the
live database all 14 resolve to real contracts — zero genuine orphans. The rule fired
against an empty contracts set caused by an upstream fetch failure, scoring "parent
table not loaded" as "parent row missing."

Changes:
1. Guard every FK-orphan rule with a parent-set sanity check. If the parent table
   returned 0 rows, the FK check is UNDECIDABLE, not failed. Emit
   fk_check_skipped_parent_unavailable and quarantine nothing. An empty parent set is
   an upstream defect, never evidence about the child rows.
2. Require fetch_context_complete = True before any integrity rule that compares
   across two tables. Single-table rules may still run.
3. unit_cost has NO safe default. Remove the "Applied default 0.0" behaviour entirely.
   Because price_basis is unit_cost, a zero default prices exposure at zero and the
   incident passes under every threshold silently. Missing unit_cost must flag
   unit_cost_unavailable, block pricing, and route to triage.
4. Distinguish the two quarantine reasons in the catch report so a demo never shows
   fabricated catches: 'genuine_orphan' vs 'undecidable_parent_unavailable'.

Unchanged: all Round 1 repair/default/cap/flag rules, phantom inventory netting, and
the data_quality object shape.
```

---

## Config rows to add

The review calls for six new tunable rows. Three already exist
(`contention_rank_weights`, `customer_tier_priority`, `port_cutoff_buffer_hours`).
These three do not and should be seeded before the patches above go live:

```sql
INSERT INTO config (key, value, value_type, description) VALUES
('reallocation_enabled','true','string','Op-RE: allow inter-node stock moves as a recovery option'),
('penalty_vs_expedite_bias','1.0','number','Op-4: multiplier on penalty cost when comparing against disruption cost'),
('confidence_auto_floor','0.70','number','Notices below this confidence may never auto-execute')
ON CONFLICT (key) DO NOTHING;
```

`confidence_auto_floor` is the one that changes behaviour immediately: per the review,
29 of 118 notices sit below 0.70, and none of them should ever reach the auto lane.
