# Demo Trigger Emails — Procurement Exception Command Center

Both emails are built from real seeded Round 2 records so the judges can watch the system react to the exact rows sitting in Supabase, not a scripted mock. Send Email 1 first, then Email 2 a minute or two later into whatever inbox your Gmail/Outlook connector is watching (swap `ops-exceptions@yourcompany.com` below for that real address). Both concern the same item and warehouse node — `SKU-CEM-101` (Portland Cement Type I) at `MY02` — which is what makes the pairing land: the first email looks routine, the second reveals that the "safe" buffer everyone assumed they had doesn't actually exist.

Grounding data, straight from the database: `inventory_positions` shows MY02 holding `on_hand_qty = 1706` against `safety_stock = 344`, which reads as comfortable. But `committed_qty = 1680`, leaving a true `available_qty` of only 26 — this is the seeded phantom-inventory trap (row 3 of 4 in the trap set). That committed figure isn't arbitrary: it's exactly `customer_orders` CO-8001 (KL Metro Rail, 900 units, promised 2026-08-04, ship-from MY02) plus CO-8002 (Meridian Build Group, 780 units, promised 2026-08-07, ship-from MY02) — both open, both high priority. As of today (2026-08-06), the KL Metro Rail promise is already past due and Meridian's is due tomorrow.

---

## Email 1 — Normal flow (source: DN-5053)

**From:** Summit Steelworks GmbH \<orders@selangor.com\> (Supplier SUP10039, Thailand, Tier-1)
**To:** ops-exceptions@yourcompany.com
**Date:** 2026-07-27
**Subject:** Delay Notice — Portland Cement Type I (SKU-CEM-101) — 9 Days

> Hi Procurement Team,
>
> Our production schedule for Portland Cement Type I (SKU-CEM-101) has slipped. We're now expecting a 9-day delay against the current order on file with us.
>
> Given the timeline, you may want to draw down your MY02 buffer stock to cover the gap while we recover — our records show you're carrying decent on-hand inventory there.
>
> Apologies for the disruption. Happy to jump on a call if useful.
>
> Regards,
> Summit Steelworks GmbH

**What the judges should see happen:** Op-1 ingests the notice and opens an incident (`notice_type = supplier_delay`, `severity = high`, `confidence = 0.81`). Op-IM checks `inventory_positions` for SKU-CEM-101 at MY02, sees 1,706 on hand against a 344 safety stock, and — reading the ERP field at face value — concludes the buffer absorbs the delay. Op-SRC quietly ranks Sunrise Logistics GmbH as the standby alternate (MYR 520.02/unit, 10-day lead time, MOQ 500) but doesn't need to act on it. The incident resolves itself with no escalation — the system did the sensible thing with the data it was given.

---

## Email 2 — Seeded trap flow (source: DN-5050)

**From:** Nexus Logistics Pvt Ltd — MY02 warehouse ops \<orders@johor.com\> (Supplier SUP10034, India, Tier-2)
**To:** ops-exceptions@yourcompany.com
**Date:** 2026-07-27
**Subject:** URGENT — MY02 Inventory Discrepancy on SKU-CEM-101

> Hi Procurement Team,
>
> Flagging something before anyone commits stock against it. The ERP shows 1,706 units on-hand for Portland Cement Type I (SKU-CEM-101) at MY02, but a large share of that is already committed to open customer orders.
>
> If you're planning to lean on this stock as buffer for the Summit Steelworks delay, please confirm the real available quantity first — MY02 has open, high-priority orders promised in the next one to two weeks.
>
> Nexus Logistics Pvt Ltd (MY02 warehouse ops)

**What the judges should see happen — this is the payoff:** Op-0's Data Integrity Gate doesn't take `on_hand_qty` at face value. It computes `available_qty = on_hand_qty − committed_qty = 1706 − 1680 = 26`, checks that against `safety_stock = 344`, and flags `phantom_inventory` — the exact trap seeded into the dataset. That single check invalidates the resolution Email 1 just closed: the "buffer" was already spoken for by CO-8001 (KL Metro Rail, 900 units — promise already breached as of today) and CO-8002 (Meridian Build Group, 780 units — due tomorrow). Op-IM recomputes the blast radius to include both live customer orders, not just the supplier PO. Op-SRC/Op-ARB reserve capacity against Sunrise Logistics GmbH (MYR 520.02/unit, 10-day lead, MOQ 500) — the same alternate that sat on the bench in the normal flow, now actually engaged. Because even the fastest alternate can't hit the original dates, Op-CI drafts customer notifications and the incident lands in `escalation_queue` for human sign-off instead of silently auto-resolving like Email 1 did.

---

**The one-line pitch for judges:** two emails, same item, same warehouse, one day apart. The normal path shows the system doing correct exception handling. The trap path shows what happens when the underlying ERP data is misleading — most systems would have silently trusted the on-hand number and let a live customer promise blow past due date with nobody watching it. Ours doesn't.
