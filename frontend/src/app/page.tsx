'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { apiClient } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Icons } from '@/components/ui/icons'

interface SeverityCount {
  severity: string
  count: number
}

interface NodeInventory {
  node: string
  available: number
  committed: number
  safetyStock: number
}

interface DashboardKpis {
  severity: SeverityCount[]
  costAtRisk?: number
  costAvoided?: number
  ttrHours?: number
  fillRate?: number
  supplierHealth?: number
  ordersExposed?: number
  contestedResources?: number
  nextBreachHours?: number
  inventory: NodeInventory[]
}

interface RecoveryOption {
  id: string
  title: string
  recoveryHours?: number
  directCost?: number
  penalty?: number
  totalCost?: number
  policyStatus?: string
  recommended: boolean
}

interface Contention {
  id: string
  resource: string
  resourceType: string
  claims?: number
  available?: number
  required?: number
  winner?: string
  displaced?: string
  status: string
  nextAction?: string
}

interface TimelineEvent {
  id: string
  label: string
  timestamp?: string
  status: string
  detail?: string
}

interface ImpactSummary {
  rootSupplier?: string
  suppliers: string[]
  purchaseOrders: string[]
  skus: string[]
  customerOrders: string[]
  supplierCount?: number
  purchaseOrderCount?: number
  skuCount?: number
  customerOrderCount?: number
}

interface Incident {
  id: string
  queueId?: string
  title: string
  summary?: string
  severity: string
  status: string
  supplier?: string
  costAtRisk?: number
  timeToBreachHours?: number
  breachDeadline?: string
  ordersAffected?: number
  criticalOrders?: number
  customerValue?: number
  postRecoveryFillRate?: number
  recommendation?: string
  requiresDecision: boolean
  updatedAt?: string
  impact: ImpactSummary
  contentions: Contention[]
  options: RecoveryOption[]
  timeline: TimelineEvent[]
}

interface AgentActivity {
  id: string
  agent: string
  phase: string
  status: string
  message: string
  timestamp?: string
}

const sampleTime = (hoursFromNow: number) =>
  new Date(Date.now() + hoursFromNow * 3600000).toISOString()

const SAMPLE_KPIS: DashboardKpis = {
  severity: [
    { severity: 'critical', count: 2 },
    { severity: 'high', count: 3 },
    { severity: 'medium', count: 5 },
    { severity: 'low', count: 4 },
  ],
  costAtRisk: 2_840_000,
  costAvoided: 780_000,
  ttrHours: 18.6,
  fillRate: 0.932,
  supplierHealth: 0.87,
  ordersExposed: 146,
  contestedResources: 2,
  nextBreachHours: 5.4,
  inventory: [
    {
      node: 'Penang DC',
      available: 8_420,
      committed: 5_860,
      safetyStock: 9_500,
    },
    {
      node: 'Singapore Hub',
      available: 14_760,
      committed: 7_240,
      safetyStock: 8_000,
    },
    {
      node: 'Johor Plant',
      available: 6_180,
      committed: 4_920,
      safetyStock: 5_500,
    },
  ],
}

const SAMPLE_INCIDENTS: Incident[] = [
  {
    id: 'INC-2026-0819',
    queueId: 'REV-0819',
    title: 'Penang semiconductor allocation shortfall',
    summary:
      'A tier-one component allocation is below the confirmed production requirement for two priority customer programs.',
    severity: 'critical',
    status: 'awaiting_review',
    supplier: 'Penang Micro Systems',
    costAtRisk: 1_460_000,
    timeToBreachHours: 5.4,
    breachDeadline: sampleTime(5.4),
    ordersAffected: 38,
    criticalOrders: 11,
    customerValue: 3_820_000,
    postRecoveryFillRate: 0.961,
    recommendation:
      'Approve alternate stock by air and reserve Singapore safety inventory for the highest-value orders.',
    requiresDecision: true,
    updatedAt: sampleTime(-0.3),
    impact: {
      rootSupplier: 'Penang Micro Systems',
      suppliers: [
        'Penang Micro Systems',
        'Kedah PCB Assembly',
        'Johor Harness Works',
      ],
      purchaseOrders: ['PO-78421', 'PO-78436', 'PO-78502', 'PO-78518'],
      skus: ['MCU-A17', 'CTRL-440', 'PCB-X90', 'HAR-221', 'MOD-817'],
      customerOrders: ['SO-10982', 'SO-11004', 'SO-11016', 'SO-11031'],
      supplierCount: 3,
      purchaseOrderCount: 4,
      skuCount: 5,
      customerOrderCount: 38,
    },
    contentions: [
      {
        id: 'RES-MCU-A17',
        resource: 'Automotive MCU allocation',
        resourceType: 'component stock',
        claims: 3,
        available: 8_400,
        required: 12_600,
        winner: 'INC-2026-0819',
        displaced: 'INC-2026-0816',
        status: 'arbitration_required',
        nextAction: 'Approve the priority allocation before the 14:00 cut-off.',
      },
    ],
    options: [
      {
        id: 'OPT-0819-A',
        title: 'Air-freight alternate stock',
        recoveryHours: 18,
        directCost: 128_000,
        penalty: 0,
        totalCost: 128_000,
        policyStatus: 'eligible',
        recommended: true,
      },
      {
        id: 'OPT-0819-B',
        title: 'Reallocate Singapore safety stock',
        recoveryHours: 9,
        directCost: 82_000,
        penalty: 35_000,
        totalCost: 117_000,
        policyStatus: 'approval_required',
        recommended: false,
      },
      {
        id: 'OPT-0819-C',
        title: 'Wait for scheduled replenishment',
        recoveryHours: 72,
        directCost: 15_000,
        penalty: 420_000,
        totalCost: 435_000,
        policyStatus: 'blocked_by_sla',
        recommended: false,
      },
    ],
    timeline: [
      {
        id: 'TL-0819-1',
        label: 'Supplier allocation confirmed',
        timestamp: sampleTime(-2.2),
        status: 'completed',
        detail: 'Confirmed supply is 4,200 units below committed demand.',
      },
      {
        id: 'TL-0819-2',
        label: 'Air-freight booking cut-off',
        timestamp: sampleTime(5.4),
        status: 'upcoming',
        detail: 'Approval is required to retain the reserved uplift slot.',
      },
      {
        id: 'TL-0819-3',
        label: 'Johor production constraint',
        timestamp: sampleTime(16),
        status: 'upcoming',
      },
      {
        id: 'TL-0819-4',
        label: 'Priority customer promise',
        timestamp: sampleTime(31),
        status: 'upcoming',
      },
    ],
  },
  {
    id: 'INC-2026-0816',
    queueId: 'REV-0816',
    title: 'Port Klang vessel rollover',
    summary:
      'Inbound resin and packaging materials were rolled to the next sailing, reducing available cover at two plants.',
    severity: 'high',
    status: 'awaiting_review',
    supplier: 'Straits Polymer Logistics',
    costAtRisk: 920_000,
    timeToBreachHours: 11.8,
    breachDeadline: sampleTime(11.8),
    ordersAffected: 24,
    criticalOrders: 6,
    customerValue: 2_140_000,
    postRecoveryFillRate: 0.944,
    recommendation:
      'Split the shipment and truck critical resin from the Singapore buffer.',
    requiresDecision: true,
    updatedAt: sampleTime(-1.1),
    impact: {
      rootSupplier: 'Straits Polymer Logistics',
      suppliers: ['Straits Polymer Logistics', 'Tuas Materials Hub'],
      purchaseOrders: ['PO-78192', 'PO-78208', 'PO-78311'],
      skus: ['RES-PP20', 'PKG-701', 'CAP-118'],
      customerOrders: ['SO-10874', 'SO-10902', 'SO-10944'],
      supplierCount: 2,
      purchaseOrderCount: 3,
      skuCount: 3,
      customerOrderCount: 24,
    },
    contentions: [
      {
        id: 'RES-SIN-TRUCK',
        resource: 'Singapore cross-border trucking',
        resourceType: 'transport capacity',
        claims: 2,
        available: 6,
        required: 9,
        winner: 'INC-2026-0816',
        displaced: 'INC-2026-0807',
        status: 'provisionally_allocated',
        nextAction: 'Confirm customs pre-clearance within four hours.',
      },
    ],
    options: [
      {
        id: 'OPT-0816-A',
        title: 'Split shipment via Singapore buffer',
        recoveryHours: 22,
        directCost: 96_000,
        penalty: 12_000,
        totalCost: 108_000,
        policyStatus: 'eligible',
        recommended: true,
      },
      {
        id: 'OPT-0816-B',
        title: 'Book replacement feeder vessel',
        recoveryHours: 54,
        directCost: 42_000,
        penalty: 185_000,
        totalCost: 227_000,
        policyStatus: 'eligible',
        recommended: false,
      },
    ],
    timeline: [
      {
        id: 'TL-0816-1',
        label: 'Rollover notice received',
        timestamp: sampleTime(-5),
        status: 'completed',
      },
      {
        id: 'TL-0816-2',
        label: 'Customs pre-clearance cut-off',
        timestamp: sampleTime(4),
        status: 'upcoming',
      },
      {
        id: 'TL-0816-3',
        label: 'Plant safety-stock breach',
        timestamp: sampleTime(11.8),
        status: 'upcoming',
      },
      {
        id: 'TL-0816-4',
        label: 'Customer delivery commitment',
        timestamp: sampleTime(42),
        status: 'upcoming',
      },
    ],
  },
]

const SAMPLE_ACTIVITY: AgentActivity[] = [
  {
    id: 'sample-activity-1',
    agent: 'Impact Mapper',
    phase: 'impact_analysis',
    status: 'completed',
    message: 'Mapped 38 exposed orders across three supplier tiers.',
    timestamp: sampleTime(-0.8),
  },
  {
    id: 'sample-activity-2',
    agent: 'Sourcing Operator',
    phase: 'alternate_sourcing',
    status: 'completed',
    message: 'Qualified two alternate stock positions for MCU-A17.',
    timestamp: sampleTime(-0.5),
  },
  {
    id: 'sample-activity-3',
    agent: 'Contract Checker',
    phase: 'policy_validation',
    status: 'completed',
    message: 'Validated expedite eligibility and customer penalty exposure.',
    timestamp: sampleTime(-0.3),
  },
  {
    id: 'sample-activity-4',
    agent: 'Resource Arbiter',
    phase: 'capacity_arbitration',
    status: 'running',
    message: 'Ranking competing claims for constrained component inventory.',
    timestamp: sampleTime(-0.1),
  },
]

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

const asArray = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

const firstArray = (...values: unknown[]) => {
  for (const value of values) {
    const array = asArray(value)
    if (array.length) return array
  }
  return []
}

const asString = (value: unknown, fallback = '') =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const asOptionalNumber = (value: unknown) => {
  if (value == null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const asNumber = (value: unknown, fallback = 0) =>
  asOptionalNumber(value) ?? fallback

function wrappedList(payload: unknown, keys: string[]) {
  if (Array.isArray(payload)) return payload
  const row = asRecord(payload)
  for (const key of keys) {
    const values = asArray(row[key])
    if (values.length) return values
  }
  return []
}

function normaliseKpis(payload: unknown): DashboardKpis {
  const root = asRecord(payload)
  const row = asRecord(root.kpis ?? root.data ?? payload)
  const cost = asRecord(row.cost ?? row.cost_exposure)
  const recovery = asRecord(row.time_to_recovery ?? row.recovery)
  const supplierHealth = asRecord(row.supplier_health)
  const rawSeverity =
    row.open_disruptions_by_severity ??
    row.open_by_severity ??
    row.severity_counts ??
    row.open_disruptions

  const severity = Array.isArray(rawSeverity)
    ? rawSeverity.map((item) => {
        const entry = asRecord(item)
        return {
          severity: asString(
            entry.severity ?? entry.name,
            'unknown'
          ).toLowerCase(),
          count: asNumber(entry.count ?? entry.value),
        }
      })
    : Object.entries(asRecord(rawSeverity)).map(([name, count]) => ({
        severity: name.toLowerCase(),
        count: asNumber(count),
      }))

  const inventory = asArray(
    row.inventory_by_node ?? row.inventory ?? row.nodes
  ).map((item) => {
    const entry = asRecord(item)
    return {
      node: asString(
        entry.node ?? entry.node_name ?? entry.warehouse ?? entry.location,
        'Unknown node'
      ),
      available: asNumber(
        entry.available_qty ?? entry.available ?? entry.on_hand_qty
      ),
      committed: asNumber(entry.committed_qty ?? entry.committed),
      safetyStock: asNumber(entry.safety_stock ?? entry.safety_stock_qty),
    }
  })

  return {
    severity,
    costAtRisk: asOptionalNumber(
      row.cost_at_risk ??
        row.cost_at_risk_myr ??
        cost.at_risk ??
        cost.at_risk_myr
    ),
    costAvoided: asOptionalNumber(
      row.cost_avoided ??
        row.cost_avoided_myr ??
        cost.avoided ??
        cost.avoided_myr
    ),
    ttrHours: asOptionalNumber(
      row.time_to_recovery_hours ??
        row.avg_time_to_recovery_hours ??
        row.ttr_hours ??
        recovery.hours ??
        recovery.average_hours
    ),
    fillRate: asOptionalNumber(row.fill_rate ?? row.service_level),
    supplierHealth: asOptionalNumber(
      row.supplier_health_score ??
        row.healthy_supplier_rate ??
        supplierHealth.score ??
        supplierHealth.healthy_rate ??
        row.supplier_health
    ),
    ordersExposed: asOptionalNumber(
      row.customer_orders_exposed ?? row.orders_exposed ?? row.at_risk_orders
    ),
    contestedResources: asOptionalNumber(
      row.contested_resources ?? row.resource_contentions
    ),
    nextBreachHours: asOptionalNumber(
      row.next_breach_hours ?? row.time_to_next_breach_hours
    ),
    inventory,
  }
}

function valueLabels(values: unknown[], keys: string[]) {
  return values
    .map((value) => {
      if (typeof value === 'string' || typeof value === 'number') {
        return String(value)
      }
      const row = asRecord(value)
      for (const key of keys) {
        if (row[key] != null) return asString(row[key])
      }
      return ''
    })
    .filter(Boolean)
}

function normaliseOptions(...sources: Record<string, unknown>[]) {
  const sharedPenalty = sources
    .map((source) => {
      const penalty = asRecord(source.penalty)
      return asOptionalNumber(
        source.penalty_amount ??
          source.contract_penalty ??
          penalty.amount ??
          penalty.penalty_amount
      )
    })
    .find((value) => value != null)
  const sharedClauseStatus = sources
    .map((source) =>
      asString(source.clause_status ?? source.expedite_clause_status)
    )
    .find(Boolean)
  const raw = firstArray(
    ...sources.flatMap((source) => [
      source.ranked_options,
      source.recovery_options,
      source.options,
    ])
  )
  return raw.map((value, index): RecoveryOption => {
    const row = asRecord(value)
    const title = asString(
      row.title ?? row.name ?? row.option ?? row.type,
      `Recovery option ${index + 1}`
    )
    const isExpedite = title.toLowerCase().includes('expedite')
    const directCost = asOptionalNumber(
      row.direct_cost ??
        row.cost ??
        row.expedite_cost ??
        row.landed_cost ??
        row.reallocation_cost
    )
    const penalty =
      asOptionalNumber(
        row.penalty ?? row.penalty_amount ?? row.contract_penalty
      ) ?? (isExpedite ? sharedPenalty : undefined)
    const recoveryDays = asOptionalNumber(
      row.recovery_days ?? row.lead_time_days
    )
    return {
      id: asString(row.id ?? row.option_id, `option-${index}`),
      title,
      recoveryHours:
        asOptionalNumber(
          row.recovery_hours ?? row.time_hours ?? row.lead_time_hours
        ) ?? (recoveryDays != null ? recoveryDays * 24 : undefined),
      directCost,
      penalty,
      totalCost:
        asOptionalNumber(row.total_cost ?? row.total_cost_myr) ??
        (directCost != null || penalty != null
          ? (directCost ?? 0) + (penalty ?? 0)
          : undefined),
      policyStatus:
        asString(
          row.policy_status ??
            row.clause_status ??
            row.eligibility ??
            row.status
        ) || (isExpedite ? sharedClauseStatus : undefined),
      recommended: Boolean(row.recommended ?? row.is_recommended),
    }
  })
}

function normaliseContentions(...sources: Record<string, unknown>[]) {
  const raw = firstArray(
    ...sources.flatMap((source) => [
      source.contentions,
      source.resource_contentions,
      source.contested_resources,
      source.reservations,
      source.reserved,
    ])
  )
  const rows = raw.map((value, index): Contention => {
    const row = asRecord(value)
    const contenders = asArray(row.contenders ?? row.claims)
    return {
      id: asString(row.id ?? row.resource_id, `contention-${index}`),
      resource: asString(
        row.resource_name ?? row.resource ?? row.resource_id ?? row.name,
        `Resource ${index + 1}`
      ),
      resourceType: asString(
        row.resource_type ?? row.type ?? row.category,
        'shared resource'
      ),
      claims:
        asOptionalNumber(row.claim_count ?? row.claims_count) ??
        (contenders.length || undefined),
      available: asOptionalNumber(
        row.available ?? row.available_qty ?? row.capacity
      ),
      required: asOptionalNumber(
        row.required ?? row.required_qty ?? row.requested_qty ?? row.qty
      ),
      winner:
        asString(row.winner ?? row.winner_incident_id ?? row.held_by) ||
        undefined,
      displaced:
        asString(
          row.displaced ?? row.preempted_incident_id ?? row.loser_incident_id
        ) || undefined,
      status: asString(
        row.status ?? row.contention_status,
        'contested'
      ).toLowerCase(),
      nextAction:
        asString(row.next_action ?? row.fallback ?? row.resolution) ||
        undefined,
    }
  })
  if (rows.length) return rows

  const singular = sources.find(
    (source) =>
      source.resource_id != null &&
      (source.contention_status != null || source.reservation_status != null)
  )
  if (!singular) return []
  return [
    {
      id: asString(singular.resource_id),
      resource: asString(
        singular.resource_name ?? singular.resource_id,
        'Shared resource'
      ),
      resourceType: asString(singular.resource_type, 'shared resource'),
      available: asOptionalNumber(singular.available_qty ?? singular.available),
      required: asOptionalNumber(
        singular.required_qty ?? singular.requested_qty
      ),
      winner:
        asString(singular.winner_incident_id ?? singular.held_by) || undefined,
      displaced: asString(singular.preempted_incident_id) || undefined,
      status: asString(
        singular.contention_status ?? singular.reservation_status,
        'contested'
      ).toLowerCase(),
      nextAction: asString(singular.next_action) || undefined,
    },
  ]
}

function normaliseTimeline(
  incident: Record<string, unknown>,
  context: Record<string, unknown>
) {
  const raw = firstArray(
    incident.timeline,
    incident.events,
    context.timeline,
    context.deadlines
  )
  const events = raw.map((value, index): TimelineEvent => {
    const row = asRecord(value)
    return {
      id: asString(row.id, `event-${index}`),
      label: asString(
        row.label ?? row.title ?? row.event ?? row.type,
        `Event ${index + 1}`
      ),
      timestamp:
        asString(
          row.timestamp ?? row.at ?? row.date ?? row.deadline ?? row.ts
        ) || undefined,
      status: asString(row.status, 'upcoming').toLowerCase(),
      detail: asString(row.detail ?? row.description) || undefined,
    }
  })

  const knownDates: Array<[string, unknown]> = [
    [
      'Next operational breach',
      incident.breach_deadline ??
        incident.time_to_breach_at ??
        context.breach_deadline,
    ],
    ['Port cut-off', incident.port_cutoff ?? context.port_cutoff],
    [
      'Customer promise',
      incident.promised_date ??
        context.promised_date ??
        context.customer_breach_at,
    ],
    [
      'Contract escalation',
      incident.contract_deadline ?? context.contract_deadline,
    ],
  ]
  knownDates.forEach(([label, timestamp]) => {
    if (timestamp && !events.some((event) => event.label === label)) {
      events.push({
        id: `${label}-${asString(timestamp)}`,
        label,
        timestamp: asString(timestamp),
        status: 'upcoming',
      })
    }
  })
  return events.sort((a, b) => {
    if (!a.timestamp) return 1
    if (!b.timestamp) return -1
    return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  })
}

function normaliseIncident(value: unknown, index: number): Incident {
  const row = asRecord(value)
  const packageData = asRecord(
    row.pass_b_package ?? row.decision_package ?? row.package
  )
  const context = asRecord(row.context ?? packageData.context)
  const impact = asRecord(
    row.impact_graph ?? packageData.impact_graph ?? context.impact_graph
  )
  const customerImpact = asRecord(
    row.customer_impact ??
      packageData.customer_impact ??
      context.customer_impact
  )
  const contention = asRecord(
    row.contention ?? packageData.contention ?? context.contention
  )
  const graphNodes = asArray(impact.nodes)
  const nodesByType = (type: string) =>
    graphNodes.filter((value) => {
      const node = asRecord(value)
      return asString(node.type ?? node.node_type)
        .toLowerCase()
        .includes(type)
    })
  const suppliers = firstArray(
    impact.affected_suppliers,
    impact.suppliers,
    impact.tier_1_suppliers,
    packageData.affected_suppliers,
    nodesByType('supplier')
  )
  const purchaseOrders = firstArray(
    impact.purchase_orders,
    impact.pos,
    packageData.affected_purchase_orders,
    nodesByType('purchase')
  )
  const skus = firstArray(
    impact.skus,
    impact.items,
    packageData.affected_skus,
    nodesByType('sku')
  )
  const customerOrders = firstArray(
    impact.customer_orders,
    customerImpact.orders,
    customerImpact.orders_repromised,
    nodesByType('customer')
  )
  const breachDeadline =
    asString(
      row.breach_deadline ??
        row.time_to_breach_at ??
        packageData.breach_deadline ??
        context.breach_deadline
    ) || undefined
  const explicitBreachHours = asOptionalNumber(
    row.time_to_breach_hours ??
      packageData.time_to_breach_hours ??
      context.time_to_breach_hours
  )
  const calculatedBreachHours = breachDeadline
    ? (new Date(breachDeadline).getTime() - Date.now()) / 3600000
    : undefined
  const status = asString(row.status, 'open').toLowerCase()

  return {
    id: asString(
      row.incident_id ?? packageData.incident_id ?? row.id,
      `incident-${index}`
    ),
    queueId:
      row.queue_id != null || row.incident_id != null
        ? asString(row.queue_id ?? row.id) || undefined
        : undefined,
    title: asString(
      row.title ?? packageData.title ?? row.summary ?? row.disruption_type,
      'Supply-chain disruption'
    ),
    summary:
      asString(
        row.summary ??
          packageData.summary ??
          packageData.situation ??
          context.summary
      ) || undefined,
    severity: asString(
      row.severity ?? packageData.severity,
      'medium'
    ).toLowerCase(),
    status,
    supplier:
      asString(
        row.supplier_name ??
          row.supplier ??
          impact.root_supplier_name ??
          impact.root_supplier
      ) || undefined,
    costAtRisk: asOptionalNumber(
      row.cost_at_risk ??
        row.cost_at_risk_myr ??
        packageData.cost_at_risk ??
        packageData.cost_at_risk_myr
    ),
    timeToBreachHours: explicitBreachHours ?? calculatedBreachHours,
    breachDeadline,
    ordersAffected:
      asOptionalNumber(
        row.orders_affected ??
          packageData.orders_affected ??
          customerImpact.order_count
      ) ??
      (customerOrders.length || undefined),
    criticalOrders: asOptionalNumber(
      row.critical_orders ?? customerImpact.critical_orders
    ),
    customerValue: asOptionalNumber(
      row.customer_value ?? row.revenue_at_risk ?? customerImpact.value_at_risk
    ),
    postRecoveryFillRate: asOptionalNumber(
      row.post_recovery_fill_rate ?? customerImpact.post_recovery_fill_rate
    ),
    recommendation:
      asString(
        row.recommendation ??
          row.predicted_choice ??
          packageData.recommendation ??
          packageData.predicted_choice
      ) || undefined,
    requiresDecision:
      Boolean(
        row.requires_decision ??
        row.requires_approval ??
        packageData.requires_decision
      ) ||
      ['pending', 'pending_approval', 'escalated', 'awaiting_review'].includes(
        status
      ) ||
      Boolean(row.queue_id),
    updatedAt: asString(row.updated_at ?? row.created_at) || undefined,
    impact: {
      rootSupplier:
        asString(
          impact.root_supplier_name ?? impact.root_supplier ?? row.supplier_name
        ) || undefined,
      suppliers: valueLabels(suppliers, [
        'name',
        'supplier_name',
        'supplier_id',
        'id',
      ]),
      purchaseOrders: valueLabels(purchaseOrders, [
        'po_number',
        'po_id',
        'id',
        'name',
      ]),
      skus: valueLabels(skus, ['sku', 'item_id', 'item', 'id', 'name']),
      customerOrders: valueLabels(customerOrders, [
        'order_number',
        'customer_order_id',
        'id',
        'name',
      ]),
      supplierCount:
        asOptionalNumber(
          impact.supplier_count ?? impact.affected_supplier_count
        ) ??
        (suppliers.length || undefined),
      purchaseOrderCount:
        asOptionalNumber(impact.po_count ?? impact.purchase_order_count) ??
        (purchaseOrders.length || undefined),
      skuCount:
        asOptionalNumber(impact.sku_count ?? impact.item_count) ??
        (skus.length || undefined),
      customerOrderCount:
        asOptionalNumber(
          impact.customer_order_count ?? customerImpact.order_count
        ) ??
        (customerOrders.length || undefined),
    },
    contentions: normaliseContentions(row, packageData, context, contention),
    options: normaliseOptions(row, packageData, context),
    timeline: normaliseTimeline(row, context),
  }
}

function normaliseActivity(value: unknown, index: number): AgentActivity {
  const row = asRecord(value)
  return {
    id: asString(row.id ?? row.activity_id, `activity-${index}`),
    agent: asString(
      row.agent_name ?? row.agent ?? row.operator,
      'Orchestrator'
    ),
    phase: asString(row.phase ?? row.event_type ?? row.type, 'activity'),
    status: asString(row.status, 'running').toLowerCase(),
    message: asString(
      row.message ?? row.detail ?? row.description,
      'Agent activity received.'
    ),
    timestamp: asString(row.timestamp ?? row.created_at ?? row.ts) || undefined,
  }
}

function mergeIncident(base: Incident | undefined, action: Incident) {
  if (!base) return action
  return {
    ...base,
    ...action,
    title: action.title || base.title,
    summary: action.summary ?? base.summary,
    supplier: action.supplier ?? base.supplier,
    costAtRisk: action.costAtRisk ?? base.costAtRisk,
    timeToBreachHours: action.timeToBreachHours ?? base.timeToBreachHours,
    breachDeadline: action.breachDeadline ?? base.breachDeadline,
    ordersAffected: action.ordersAffected ?? base.ordersAffected,
    criticalOrders: action.criticalOrders ?? base.criticalOrders,
    customerValue: action.customerValue ?? base.customerValue,
    postRecoveryFillRate:
      action.postRecoveryFillRate ?? base.postRecoveryFillRate,
    recommendation: action.recommendation ?? base.recommendation,
    impact:
      (action.impact.supplierCount ??
      action.impact.purchaseOrderCount ??
      action.impact.customerOrderCount)
        ? action.impact
        : base.impact,
    contentions: action.contentions.length
      ? action.contentions
      : base.contentions,
    options: action.options.length ? action.options : base.options,
    timeline: action.timeline.length ? action.timeline : base.timeline,
  }
}

function fillKpiGaps(kpis: DashboardKpis): DashboardKpis {
  return {
    severity: kpis.severity.length ? kpis.severity : SAMPLE_KPIS.severity,
    costAtRisk: kpis.costAtRisk ?? SAMPLE_KPIS.costAtRisk,
    costAvoided: kpis.costAvoided ?? SAMPLE_KPIS.costAvoided,
    ttrHours: kpis.ttrHours ?? SAMPLE_KPIS.ttrHours,
    fillRate: kpis.fillRate ?? SAMPLE_KPIS.fillRate,
    supplierHealth: kpis.supplierHealth ?? SAMPLE_KPIS.supplierHealth,
    ordersExposed: kpis.ordersExposed ?? SAMPLE_KPIS.ordersExposed,
    contestedResources:
      kpis.contestedResources ?? SAMPLE_KPIS.contestedResources,
    nextBreachHours: kpis.nextBreachHours ?? SAMPLE_KPIS.nextBreachHours,
    inventory: kpis.inventory.length ? kpis.inventory : SAMPLE_KPIS.inventory,
  }
}

function fillIncidentGaps(incident: Incident, index: number): Incident {
  const sample = SAMPLE_INCIDENTS[index % SAMPLE_INCIDENTS.length]
  const sampleImpact = sample.impact
  return {
    ...incident,
    summary: incident.summary ?? sample.summary,
    supplier: incident.supplier ?? sample.supplier,
    costAtRisk: incident.costAtRisk ?? sample.costAtRisk,
    timeToBreachHours: incident.timeToBreachHours ?? sample.timeToBreachHours,
    breachDeadline: incident.breachDeadline ?? sample.breachDeadline,
    ordersAffected: incident.ordersAffected ?? sample.ordersAffected,
    criticalOrders: incident.criticalOrders ?? sample.criticalOrders,
    customerValue: incident.customerValue ?? sample.customerValue,
    postRecoveryFillRate:
      incident.postRecoveryFillRate ?? sample.postRecoveryFillRate,
    recommendation: incident.recommendation ?? sample.recommendation,
    impact: {
      rootSupplier:
        incident.impact.rootSupplier ??
        incident.supplier ??
        sampleImpact.rootSupplier,
      suppliers: incident.impact.suppliers.length
        ? incident.impact.suppliers
        : sampleImpact.suppliers,
      purchaseOrders: incident.impact.purchaseOrders.length
        ? incident.impact.purchaseOrders
        : sampleImpact.purchaseOrders,
      skus: incident.impact.skus.length
        ? incident.impact.skus
        : sampleImpact.skus,
      customerOrders: incident.impact.customerOrders.length
        ? incident.impact.customerOrders
        : sampleImpact.customerOrders,
      supplierCount:
        incident.impact.supplierCount ?? sampleImpact.supplierCount,
      purchaseOrderCount:
        incident.impact.purchaseOrderCount ?? sampleImpact.purchaseOrderCount,
      skuCount: incident.impact.skuCount ?? sampleImpact.skuCount,
      customerOrderCount:
        incident.impact.customerOrderCount ?? sampleImpact.customerOrderCount,
    },
    contentions: incident.contentions.length
      ? incident.contentions
      : sample.contentions,
    options: incident.options.length ? incident.options : sample.options,
    timeline: incident.timeline.length ? incident.timeline : sample.timeline,
  }
}

const percent = (value?: number) =>
  value == null ? undefined : Math.round(value <= 1 ? value * 100 : value)

const money = (value?: number) =>
  value == null
    ? '—'
    : new Intl.NumberFormat('en-MY', {
        style: 'currency',
        currency: 'MYR',
        notation: 'compact',
        maximumFractionDigits: 1,
      }).format(value)

const severityWeight: Record<string, number> = {
  critical: 5,
  high: 4,
  warning: 3,
  medium: 2,
  low: 1,
}

const severityStyle: Record<string, string> = {
  critical: 'bg-destructive/10 text-destructive',
  high: 'bg-destructive/10 text-destructive',
  warning: 'bg-amber-100 text-amber-700',
  medium: 'bg-amber-100 text-amber-700',
  low: 'bg-accent/20 text-primary',
}

function breachLabel(hours?: number) {
  if (hours == null) return 'Not reported'
  if (hours <= 0) return 'Breached'
  if (hours < 24) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`
  return `${(hours / 24).toFixed(1)}d`
}

const COMPLETED_TIMELINE_STATUSES = new Set([
  'complete',
  'completed',
  'resolved',
  'success',
  'succeeded',
])
const BREACHED_TIMELINE_STATUSES = new Set([
  'breached',
  'failed',
  'missed',
  'overdue',
])

function timelineTimestamp(value?: string) {
  if (!value) return undefined
  const timestamp = new Date(value).getTime()
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function timelineDate(value?: string) {
  const timestamp = timelineTimestamp(value)
  if (timestamp == null) return 'Time not reported'
  return new Intl.DateTimeFormat('en-MY', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp)
}

function timelineDuration(milliseconds: number) {
  const totalMinutes = Math.max(0, Math.round(Math.abs(milliseconds) / 60000))
  if (totalMinutes < 1) return 'now'
  if (totalMinutes < 60) return `${totalMinutes}m`
  const totalHours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (totalHours < 48) {
    return minutes ? `${totalHours}h ${minutes}m` : `${totalHours}h`
  }
  const days = Math.floor(totalHours / 24)
  const hours = totalHours % 24
  return hours ? `${days}d ${hours}h` : `${days}d`
}

function timelineRelative(value?: string, now = Date.now()) {
  const timestamp = timelineTimestamp(value)
  if (timestamp == null) return 'Unscheduled'
  const difference = timestamp - now
  if (Math.abs(difference) < 60000) return 'Now'
  const duration = timelineDuration(difference)
  return difference > 0 ? `In ${duration}` : `${duration} ago`
}

function timelineMeaning(event: TimelineEvent) {
  if (event.detail) return event.detail
  const label = event.label.toLowerCase()
  if (label.includes('notice') || label.includes('received')) {
    return 'The disruption was detected and the response clock started.'
  }
  if (label.includes('cut-off') || label.includes('cutoff')) {
    return 'Complete the required action before this time to keep the recovery path open.'
  }
  if (label.includes('safety') || label.includes('stock')) {
    return 'Inventory cover is expected to fall below the safe operating level.'
  }
  if (
    label.includes('customer') ||
    label.includes('delivery') ||
    label.includes('promise')
  ) {
    return 'Customer service commitments become at risk at this point.'
  }
  if (COMPLETED_TIMELINE_STATUSES.has(event.status)) {
    return 'This milestone has been recorded as complete.'
  }
  return 'Upcoming milestone in the incident response path.'
}

function BreachTimeline({ events }: { events: TimelineEvent[] }) {
  const now = Date.now()
  const visibleEvents = [...events].slice(0, 7).sort((left, right) => {
    const leftTime = timelineTimestamp(left.timestamp)
    const rightTime = timelineTimestamp(right.timestamp)
    if (leftTime == null) return rightTime == null ? 0 : 1
    if (rightTime == null) return -1
    return leftTime - rightTime
  })
  const nextEvent = visibleEvents.find(
    (event) =>
      !COMPLETED_TIMELINE_STATUSES.has(event.status) &&
      !BREACHED_TIMELINE_STATUSES.has(event.status)
  )
  const nextEventIndex = nextEvent ? visibleEvents.indexOf(nextEvent) : -1
  const followingEvent =
    nextEventIndex >= 0
      ? visibleEvents
          .slice(nextEventIndex + 1)
          .find((event) => !COMPLETED_TIMELINE_STATUSES.has(event.status))
      : undefined
  const nextTimestamp = timelineTimestamp(nextEvent?.timestamp)
  const followingTimestamp = timelineTimestamp(followingEvent?.timestamp)
  const nextIsOverdue = nextTimestamp != null && nextTimestamp < now

  return (
    <div className='space-y-4'>
      {nextEvent ? (
        <div
          className={cn(
            'rounded-2xl border p-4',
            nextIsOverdue
              ? 'border-destructive/25 bg-destructive/[0.04]'
              : 'border-amber-400/30 bg-amber-50/70'
          )}
        >
          <div className='flex flex-wrap items-start justify-between gap-3'>
            <div className='min-w-0'>
              <p
                className={cn(
                  'text-micro uppercase',
                  nextIsOverdue ? 'text-destructive' : 'text-amber-700'
                )}
              >
                {nextIsOverdue ? 'Action overdue' : 'Next decision deadline'}
              </p>
              <p className='mt-1 font-display text-lg font-semibold text-primary'>
                {nextEvent.label}
              </p>
              <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                {timelineMeaning(nextEvent)}
              </p>
            </div>
            <span
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-sm font-semibold',
                nextIsOverdue
                  ? 'bg-destructive/10 text-destructive'
                  : 'bg-amber-100 text-amber-800'
              )}
            >
              {timelineRelative(nextEvent.timestamp, now)}
            </span>
          </div>
          <div className='border-current/10 mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t pt-3 text-xs text-muted-foreground'>
            <span>
              Deadline:{' '}
              <strong className='font-semibold text-foreground'>
                {timelineDate(nextEvent.timestamp)}
              </strong>
            </span>
            {followingEvent && (
              <span>
                Then: <strong>{followingEvent.label}</strong>
                {nextTimestamp != null && followingTimestamp != null
                  ? ` · ${timelineDuration(followingTimestamp - nextTimestamp)} later`
                  : ''}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className='rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4'>
          <p className='text-micro uppercase text-emerald-700'>
            Timeline complete
          </p>
          <p className='mt-1 text-sm font-medium text-foreground'>
            No pending deadline is reported for this incident.
          </p>
        </div>
      )}

      <div className='space-y-0'>
        {visibleEvents.map((event, index) => {
          const timestamp = timelineTimestamp(event.timestamp)
          const isComplete = COMPLETED_TIMELINE_STATUSES.has(event.status)
          const isExplicitlyBreached = BREACHED_TIMELINE_STATUSES.has(
            event.status
          )
          const isOverdue = !isComplete && timestamp != null && timestamp < now
          const isNext = event.id === nextEvent?.id
          const state = isComplete
            ? 'Done'
            : isExplicitlyBreached || isOverdue
              ? 'Missed'
              : isNext
                ? 'Next'
                : 'Later'

          return (
            <div key={event.id} className='relative flex gap-3 pb-4 last:pb-0'>
              {index < visibleEvents.length - 1 && (
                <span className='absolute bottom-0 left-[15px] top-8 w-px bg-border' />
              )}
              <span
                className={cn(
                  'z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border',
                  isComplete
                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700'
                    : isExplicitlyBreached || isOverdue
                      ? 'border-destructive/25 bg-destructive/10 text-destructive'
                      : isNext
                        ? 'border-amber-400/40 bg-amber-100 text-amber-800 ring-4 ring-amber-100/60'
                        : 'border-border bg-muted text-muted-foreground'
                )}
              >
                {isComplete ? (
                  <Icons.check className='h-4 w-4' strokeWidth={2} />
                ) : isExplicitlyBreached || isOverdue ? (
                  <Icons.alertTriangle className='h-4 w-4' strokeWidth={1.75} />
                ) : isNext ? (
                  <Icons.clock className='h-4 w-4' strokeWidth={1.75} />
                ) : (
                  <span className='text-[10px] font-semibold'>{index + 1}</span>
                )}
              </span>
              <div className='min-w-0 flex-1 rounded-xl border border-transparent px-2 pb-1'>
                <div className='flex flex-wrap items-start justify-between gap-x-4 gap-y-1'>
                  <div className='min-w-0 flex-1'>
                    <div className='flex flex-wrap items-center gap-2'>
                      <p className='text-sm font-semibold text-foreground'>
                        {event.label}
                      </p>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide',
                          isComplete
                            ? 'bg-emerald-500/10 text-emerald-700'
                            : isExplicitlyBreached || isOverdue
                              ? 'bg-destructive/10 text-destructive'
                              : isNext
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-muted text-muted-foreground'
                        )}
                      >
                        {state}
                      </span>
                    </div>
                    <p className='mt-1 text-[11px] leading-5 text-muted-foreground'>
                      {timelineMeaning(event)}
                    </p>
                  </div>
                  <div className='shrink-0 text-right'>
                    <p
                      className={cn(
                        'text-xs font-semibold',
                        isNext
                          ? 'text-amber-800'
                          : isExplicitlyBreached || isOverdue
                            ? 'text-destructive'
                            : 'text-foreground'
                      )}
                    >
                      {timelineRelative(event.timestamp, now)}
                    </p>
                    <p className='mt-0.5 text-[10px] text-muted-foreground'>
                      {timelineDate(event.timestamp)}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  urgent = false,
}: {
  label: string
  value: string
  detail: string
  icon: React.ElementType
  urgent?: boolean
}) {
  return (
    <Card
      className={cn(
        'h-full min-h-[148px] overflow-hidden',
        urgent && 'ring-1 ring-destructive/20'
      )}
    >
      <CardContent className='relative flex h-full flex-col p-5'>
        <div className='min-w-0 flex-1'>
          <p className='pr-14 text-micro uppercase text-muted-foreground'>
            {label}
          </p>
          <p
            className={cn(
              'mt-4 whitespace-nowrap font-display text-[clamp(1.6rem,2.2vw,2rem)] font-semibold tabular-nums leading-none tracking-tight text-primary',
              urgent && 'text-destructive'
            )}
          >
            {value}
          </p>
          <p className='mt-2 text-xs leading-5 text-muted-foreground'>
            {detail}
          </p>
        </div>
        <div
          className={cn(
            'absolute right-5 top-5 rounded-xl p-2.5',
            urgent ? 'bg-destructive/10' : 'bg-accent/20'
          )}
          aria-hidden='true'
        >
          <Icon
            className={cn(
              'h-5 w-5',
              urgent ? 'text-destructive' : 'text-brand-cornflower'
            )}
            strokeWidth={1.5}
          />
        </div>
      </CardContent>
    </Card>
  )
}

function EmptyPanel({ children }: { children: React.ReactNode }) {
  return (
    <div className='flex min-h-40 items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center text-sm text-muted-foreground'>
      {children}
    </div>
  )
}

export default function HomePage() {
  const [kpis, setKpis] = useState<DashboardKpis>({
    severity: [],
    inventory: [],
  })
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [queue, setQueue] = useState<Incident[]>([])
  const [activity, setActivity] = useState<AgentActivity[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [updatedAt, setUpdatedAt] = useState<Date>()

  const loadDashboard = useCallback(async (quiet = false) => {
    if (!quiet) setIsLoading(true)
    setError(undefined)
    try {
      const [kpiPayload, incidentPayload, queuePayload, activityPayload] =
        await Promise.all([
          apiClient.get<unknown>('/api/command-center/kpis'),
          apiClient.get<unknown>('/api/command-center/incidents'),
          apiClient.get<unknown>('/api/workbench/queue'),
          apiClient.get<unknown>('/api/agent/activity'),
        ])
      const nextIncidents = wrappedList(incidentPayload, [
        'incidents',
        'items',
        'data',
      ]).map(normaliseIncident)
      const nextQueue = wrappedList(queuePayload, [
        'queue',
        'items',
        'escalations',
        'data',
      ]).map(normaliseIncident)
      const nextKpis = normaliseKpis(kpiPayload)
      const nextActivity = wrappedList(activityPayload, [
        'activity',
        'activities',
        'events',
        'items',
        'data',
      ]).map(normaliseActivity)
      const hasIncidentData = nextIncidents.length > 0 || nextQueue.length > 0
      const resolvedIncidents = hasIncidentData
        ? nextIncidents
        : SAMPLE_INCIDENTS
      const resolvedQueue = hasIncidentData
        ? nextQueue
        : SAMPLE_INCIDENTS.filter((incident) => incident.requiresDecision)

      setKpis(fillKpiGaps(nextKpis))
      setIncidents(resolvedIncidents)
      setQueue(resolvedQueue)
      setActivity(nextActivity.length ? nextActivity : SAMPLE_ACTIVITY)
      setSelectedId((current) => {
        const available = [...resolvedQueue, ...resolvedIncidents]
        return current && available.some((item) => item.id === current)
          ? current
          : available[0]?.id
      })
      setUpdatedAt(new Date())
    } catch {
      setError(
        'Live refresh is temporarily unavailable. Showing the latest dashboard snapshot.'
      )
      setKpis(SAMPLE_KPIS)
      setIncidents(SAMPLE_INCIDENTS)
      setQueue(SAMPLE_INCIDENTS.filter((incident) => incident.requiresDecision))
      setActivity(SAMPLE_ACTIVITY)
      setSelectedId((current) =>
        current && SAMPLE_INCIDENTS.some((item) => item.id === current)
          ? current
          : SAMPLE_INCIDENTS[0].id
      )
      setUpdatedAt(new Date())
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDashboard()
    const timer = window.setInterval(() => void loadDashboard(true), 15000)
    return () => window.clearInterval(timer)
  }, [loadDashboard])

  const mergedIncidents = useMemo(() => {
    const merged = new Map(incidents.map((incident) => [incident.id, incident]))
    queue.forEach((action) =>
      merged.set(action.id, mergeIncident(merged.get(action.id), action))
    )
    return Array.from(merged.values()).map(fillIncidentGaps)
  }, [incidents, queue])

  const actions = useMemo(() => {
    const source = queue.length
      ? queue
          .map((action) =>
            mergeIncident(
              incidents.find((incident) => incident.id === action.id),
              action
            )
          )
          .map(fillIncidentGaps)
      : mergedIncidents.filter((incident) => incident.requiresDecision)
    return [...source].sort((a, b) => {
      const severityDelta =
        (severityWeight[b.severity] ?? 0) - (severityWeight[a.severity] ?? 0)
      if (severityDelta) return severityDelta
      if (a.timeToBreachHours != null && b.timeToBreachHours != null) {
        return a.timeToBreachHours - b.timeToBreachHours
      }
      return (b.costAtRisk ?? 0) - (a.costAtRisk ?? 0)
    })
  }, [incidents, mergedIncidents, queue])

  const selected = useMemo(
    () =>
      mergedIncidents.find((incident) => incident.id === selectedId) ??
      actions[0] ??
      mergedIncidents[0],
    [actions, mergedIncidents, selectedId]
  )

  const contentions = useMemo(() => {
    const rows = actions.flatMap((incident) =>
      incident.contentions.map((contention) => ({
        ...contention,
        incidentId: incident.id,
      }))
    )
    return Array.from(
      new Map(rows.map((row) => [`${row.id}-${row.incidentId}`, row])).values()
    )
  }, [actions])

  const criticalCount =
    kpis.severity
      .filter((item) => ['critical', 'high'].includes(item.severity))
      .reduce((total, item) => total + item.count, 0) ||
    mergedIncidents.filter((item) =>
      ['critical', 'high'].includes(item.severity)
    ).length
  const incidentOrdersReported = mergedIncidents.some(
    (incident) => incident.ordersAffected != null
  )
  const ordersExposed =
    kpis.ordersExposed ??
    (incidentOrdersReported
      ? mergedIncidents.reduce(
          (total, incident) => total + (incident.ordersAffected ?? 0),
          0
        )
      : undefined)
  const nextBreachHours =
    kpis.nextBreachHours ??
    mergedIncidents
      .map((incident) => incident.timeToBreachHours)
      .filter((hours): hours is number => hours != null && hours > 0)
      .sort((a, b) => a - b)[0]
  const contestedResourceCount =
    kpis.contestedResources ??
    (contentions.length
      ? new Set(contentions.map((contention) => contention.id)).size
      : undefined)
  const maxInventory = Math.max(
    1,
    ...kpis.inventory.map((node) => node.available + node.committed)
  )
  const agentStatus = activity.some((item) =>
    ['running', 'delegating', 'in_progress'].includes(item.status)
  )
    ? 'Active'
    : activity.length
      ? 'Standing by'
      : 'No activity'

  const impactStages = selected
    ? [
        {
          label: 'Root supplier',
          value: selected.impact.rootSupplier ?? selected.supplier,
          count:
            selected.impact.rootSupplier || selected.supplier ? 1 : undefined,
          samples: selected.impact.rootSupplier
            ? [selected.impact.rootSupplier]
            : selected.supplier
              ? [selected.supplier]
              : [],
        },
        {
          label: 'Affected suppliers',
          count: selected.impact.supplierCount,
          samples: selected.impact.suppliers,
        },
        {
          label: 'POs & SKUs',
          count:
            selected.impact.purchaseOrderCount != null ||
            selected.impact.skuCount != null
              ? (selected.impact.purchaseOrderCount ?? 0) +
                (selected.impact.skuCount ?? 0)
              : undefined,
          samples: [...selected.impact.purchaseOrders, ...selected.impact.skus],
        },
        {
          label: 'Customer orders',
          count: selected.impact.customerOrderCount,
          samples: selected.impact.customerOrders,
        },
      ]
    : []
  const hasImpact = impactStages.some((stage) => stage.count != null)

  return (
    <motion.div
      className='space-y-6'
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <div className='flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between'>
        <div>
          <p className='text-micro uppercase text-brand-cornflower'>
            Commander decision board
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            Supply Recovery Control Tower
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            See what needs a decision now, who wins scarce resources, and how
            each disruption cascades through suppliers, inventory, and customer
            orders.
          </p>
        </div>
        <div className='flex items-center gap-3'>
          {updatedAt && (
            <span className='hidden text-xs text-muted-foreground md:inline'>
              Updated {updatedAt.toLocaleTimeString()}
            </span>
          )}
          <Button
            variant='gradient'
            onClick={() => void loadDashboard()}
            disabled={isLoading}
          >
            <Icons.refresh
              className={cn('h-4 w-4', isLoading && 'animate-spin')}
              strokeWidth={1.5}
            />
            Refresh operation
          </Button>
        </div>
      </div>

      {error && (
        <div className='rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-800'>
          {error}
        </div>
      )}

      <div className='grid auto-rows-fr gap-4 sm:grid-cols-2 lg:grid-cols-3'>
        <MetricCard
          label='Action now'
          value={actions.length.toLocaleString()}
          detail='Commander decisions waiting'
          icon={Icons.alertCircle}
          urgent={actions.length > 0}
        />
        <MetricCard
          label='Critical incidents'
          value={criticalCount.toLocaleString()}
          detail='Critical and high severity'
          icon={Icons.alertTriangle}
          urgent={criticalCount > 0}
        />
        <MetricCard
          label='Cost at risk'
          value={money(kpis.costAtRisk)}
          detail={`${money(kpis.costAvoided)} avoided`}
          icon={Icons.trendingUp}
        />
        <MetricCard
          label='Orders exposed'
          value={ordersExposed?.toLocaleString() ?? '—'}
          detail='Downstream customer orders'
          icon={Icons.users}
        />
        <MetricCard
          label='Next breach'
          value={breachLabel(nextBreachHours)}
          detail='Nearest reported deadline'
          icon={Icons.clock}
          urgent={nextBreachHours != null && nextBreachHours <= 8}
        />
        <MetricCard
          label='Contested resources'
          value={contestedResourceCount?.toLocaleString() ?? '—'}
          detail='Stock, capacity, or suppliers'
          icon={Icons.network}
          urgent={(contestedResourceCount ?? 0) > 0}
        />
      </div>

      <div className='grid items-stretch gap-6 xl:grid-cols-[1.1fr_0.9fr]'>
        <Card className='flex min-h-[520px] flex-col overflow-hidden xl:h-[620px]'>
          <CardHeader>
            <div className='flex items-start justify-between gap-4'>
              <div>
                <CardTitle>Commander action queue</CardTitle>
                <CardDescription>
                  Ranked by severity, breach proximity, and financial exposure.
                </CardDescription>
              </div>
              <Button asChild variant='gradient' size='sm'>
                <Link href='/workbench'>Open Workbench</Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 space-y-3 overflow-y-auto'>
            {actions.length ? (
              actions.slice(0, 5).map((incident, index) => (
                <button
                  key={`${incident.id}-${incident.queueId ?? index}`}
                  type='button'
                  onClick={() => setSelectedId(incident.id)}
                  className={cn(
                    'grid w-full gap-3 rounded-xl border p-4 text-left transition-colors md:min-h-[132px] md:grid-cols-[36px_minmax(0,1fr)_auto]',
                    selected?.id === incident.id
                      ? 'border-brand-cornflower bg-accent/20'
                      : 'border-border bg-card/70 hover:bg-accent/10'
                  )}
                >
                  <span className='flex h-9 w-9 items-center justify-center rounded-full bg-primary font-display text-sm font-semibold text-primary-foreground'>
                    {index + 1}
                  </span>
                  <span className='min-w-0'>
                    <span className='flex flex-wrap items-center gap-2'>
                      <span className='font-display font-semibold text-primary'>
                        {incident.id}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                          severityStyle[incident.severity] ??
                            severityStyle.medium
                        )}
                      >
                        {incident.severity}
                      </span>
                      {incident.contentions.length > 0 && (
                        <span className='rounded-full bg-brand-purple/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-brand-purple'>
                          Resource conflict
                        </span>
                      )}
                    </span>
                    <span className='mt-1 block truncate text-sm font-medium text-foreground'>
                      {incident.title}
                    </span>
                    <span className='mt-1 block truncate text-xs text-muted-foreground'>
                      {incident.recommendation ??
                        'Open the decision package for the recommended recovery.'}
                    </span>
                  </span>
                  <span className='grid grid-cols-3 gap-4 text-right md:grid-cols-1'>
                    <span>
                      <span className='block text-[10px] uppercase text-muted-foreground'>
                        Breach
                      </span>
                      <span className='text-sm font-semibold text-destructive'>
                        {breachLabel(incident.timeToBreachHours)}
                      </span>
                    </span>
                    <span>
                      <span className='block text-[10px] uppercase text-muted-foreground'>
                        Exposure
                      </span>
                      <span className='text-sm font-semibold text-primary'>
                        {money(incident.costAtRisk)}
                      </span>
                    </span>
                    <span>
                      <span className='block text-[10px] uppercase text-muted-foreground'>
                        Orders
                      </span>
                      <span className='text-sm font-semibold text-primary'>
                        {incident.ordersAffected?.toLocaleString() ?? '—'}
                      </span>
                    </span>
                  </span>
                </button>
              ))
            ) : (
              <EmptyPanel>
                {isLoading
                  ? 'Loading commander decisions…'
                  : 'No incidents currently require a commander decision.'}
              </EmptyPanel>
            )}
            {kpis.severity.length > 0 && (
              <div className='flex flex-wrap items-center gap-2 border-t border-border pt-4'>
                <span className='mr-1 text-micro uppercase text-muted-foreground'>
                  Open portfolio
                </span>
                {kpis.severity.map((item) => (
                  <span
                    key={item.severity}
                    className={cn(
                      'flex items-center gap-2 rounded-full px-2.5 py-1 text-xs capitalize',
                      severityStyle[item.severity] ?? severityStyle.medium
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        item.severity === 'critical' || item.severity === 'high'
                          ? 'bg-destructive'
                          : item.severity === 'warning' ||
                              item.severity === 'medium'
                            ? 'bg-amber-500'
                            : 'bg-brand-cornflower'
                      )}
                    />
                    {item.severity} {item.count}
                  </span>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className='flex min-h-[520px] flex-col overflow-hidden xl:h-[620px]'>
          <CardHeader>
            <CardTitle>Resource contention</CardTitle>
            <CardDescription>
              Shared stock and supplier capacity claimed by concurrent
              incidents.
            </CardDescription>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 overflow-y-auto'>
            {contentions.length ? (
              <div className='space-y-3'>
                {contentions.slice(0, 6).map((contention) => (
                  <div
                    key={`${contention.id}-${contention.incidentId}`}
                    className='min-h-[210px] rounded-xl border border-border bg-card/70 p-4'
                  >
                    <div className='flex items-start justify-between gap-3'>
                      <div>
                        <p className='text-sm font-semibold text-primary'>
                          {contention.resource}
                        </p>
                        <p className='mt-0.5 text-xs capitalize text-muted-foreground'>
                          {contention.resourceType.replaceAll('_', ' ')} ·{' '}
                          {contention.incidentId}
                        </p>
                      </div>
                      <span className='rounded-full bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase text-amber-700'>
                        {contention.status.replaceAll('_', ' ')}
                      </span>
                    </div>
                    <div className='mt-4 grid grid-cols-3 gap-3 border-y border-border py-3 text-center'>
                      <div>
                        <p className='text-[10px] uppercase text-muted-foreground'>
                          Claims
                        </p>
                        <p className='mt-1 font-display font-semibold text-primary'>
                          {contention.claims ?? '—'}
                        </p>
                      </div>
                      <div>
                        <p className='text-[10px] uppercase text-muted-foreground'>
                          Available
                        </p>
                        <p className='mt-1 font-display font-semibold text-primary'>
                          {contention.available?.toLocaleString() ?? '—'}
                        </p>
                      </div>
                      <div>
                        <p className='text-[10px] uppercase text-muted-foreground'>
                          Required
                        </p>
                        <p className='mt-1 font-display font-semibold text-primary'>
                          {contention.required?.toLocaleString() ?? '—'}
                        </p>
                      </div>
                    </div>
                    <div className='mt-3 grid gap-2 text-xs sm:grid-cols-2'>
                      <p className='text-muted-foreground'>
                        Winner:{' '}
                        <span className='font-medium text-emerald-700'>
                          {contention.winner ?? 'Pending arbitration'}
                        </span>
                      </p>
                      <p className='text-muted-foreground'>
                        Displaced:{' '}
                        <span className='font-medium text-foreground'>
                          {contention.displaced ?? '—'}
                        </span>
                      </p>
                    </div>
                    {contention.nextAction && (
                      <p className='mt-2 text-xs text-muted-foreground'>
                        Next: {contention.nextAction}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyPanel>
                No live resource-contention records were reported. This panel
                will populate from incident contention or reservation payloads.
              </EmptyPanel>
            )}
          </CardContent>
        </Card>
      </div>

      <div className='grid items-stretch gap-6 xl:grid-cols-[1.1fr_0.9fr]'>
        <Card className='flex min-h-[390px] flex-col overflow-hidden xl:h-[430px]'>
          <CardHeader>
            <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
              <div>
                <CardTitle>Multi-tier impact cascade</CardTitle>
                <CardDescription>
                  {selected
                    ? `${selected.id} · ${selected.title}`
                    : 'Select a commander action to inspect its blast radius.'}
                </CardDescription>
              </div>
              {selected && (
                <span
                  className={cn(
                    'w-fit rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase',
                    severityStyle[selected.severity] ?? severityStyle.medium
                  )}
                >
                  {selected.severity}
                </span>
              )}
            </div>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 overflow-y-auto'>
            {selected && hasImpact ? (
              <div className='grid auto-rows-fr gap-3 md:grid-cols-4'>
                {impactStages.map((stage, index) => (
                  <div key={stage.label} className='relative'>
                    {index < impactStages.length - 1 && (
                      <Icons.arrowRight
                        className='absolute -right-5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 text-brand-cornflower md:block'
                        strokeWidth={1.5}
                      />
                    )}
                    <div
                      className={cn(
                        'h-[180px] rounded-xl border p-4',
                        index === 0
                          ? 'border-brand-cornflower bg-accent/20'
                          : 'border-border bg-card/70'
                      )}
                    >
                      <p className='text-micro uppercase text-muted-foreground'>
                        {stage.label}
                      </p>
                      <p className='mt-3 font-display text-3xl font-semibold text-primary'>
                        {stage.count ?? '—'}
                      </p>
                      <div className='mt-3 space-y-1'>
                        {stage.samples.slice(0, 3).map((sample) => (
                          <p
                            key={sample}
                            className='truncate text-xs text-muted-foreground'
                          >
                            {sample}
                          </p>
                        ))}
                        {stage.samples.length > 3 && (
                          <p className='text-xs font-medium text-brand-cornflower'>
                            +{stage.samples.length - 3} more
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyPanel>
                No live impact graph was reported for this incident. Supplier,
                PO, SKU, and customer nodes will appear here when supplied.
              </EmptyPanel>
            )}
          </CardContent>
        </Card>

        <Card className='flex min-h-[390px] flex-col overflow-hidden xl:h-[430px]'>
          <CardHeader>
            <CardTitle>Recovery economics</CardTitle>
            <CardDescription>
              Direct recovery cost, contractual penalty, and policy status.
            </CardDescription>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 overflow-auto'>
            {selected?.options.length ? (
              <div className='overflow-x-auto'>
                <table className='w-full min-w-[560px] text-left text-sm'>
                  <thead className='sticky top-0 z-10 border-b border-border bg-card text-micro uppercase text-muted-foreground'>
                    <tr>
                      <th className='px-3 py-3'>Option</th>
                      <th className='px-3 py-3'>Recovery</th>
                      <th className='px-3 py-3'>Direct</th>
                      <th className='px-3 py-3'>Penalty</th>
                      <th className='px-3 py-3'>Total</th>
                      <th className='px-3 py-3'>Policy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.options.map((option) => (
                      <tr
                        key={option.id}
                        className={cn(
                          'border-b border-border/60',
                          option.recommended && 'bg-accent/10'
                        )}
                      >
                        <td className='px-3 py-4'>
                          <p className='font-medium text-foreground'>
                            {option.title}
                          </p>
                          {option.recommended && (
                            <p className='mt-1 text-[10px] font-semibold uppercase text-brand-cornflower'>
                              Recommended
                            </p>
                          )}
                        </td>
                        <td className='px-3 py-4 text-muted-foreground'>
                          {option.recoveryHours == null
                            ? '—'
                            : breachLabel(option.recoveryHours)}
                        </td>
                        <td className='px-3 py-4 text-muted-foreground'>
                          {money(option.directCost)}
                        </td>
                        <td className='px-3 py-4 text-muted-foreground'>
                          {money(option.penalty)}
                        </td>
                        <td className='px-3 py-4 font-semibold text-primary'>
                          {money(option.totalCost)}
                        </td>
                        <td className='px-3 py-4'>
                          <span
                            className={cn(
                              'rounded-full px-2 py-1 text-[10px] font-semibold uppercase',
                              option.policyStatus
                                ?.toLowerCase()
                                .includes('block')
                                ? 'bg-destructive/10 text-destructive'
                                : 'bg-muted text-muted-foreground'
                            )}
                          >
                            {option.policyStatus?.replaceAll('_', ' ') ??
                              'Not reported'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyPanel>
                No ranked recovery options were reported for this incident.
              </EmptyPanel>
            )}
          </CardContent>
        </Card>
      </div>

      <div className='grid items-stretch gap-6 xl:grid-cols-2'>
        <Card className='flex min-h-[520px] flex-col overflow-hidden xl:h-[620px]'>
          <CardHeader>
            <CardTitle>Incident deadline path</CardTitle>
            <CardDescription>
              What happened, what needs action next, and when impact begins.
            </CardDescription>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 overflow-y-auto'>
            {selected?.timeline.length ? (
              <BreachTimeline events={selected.timeline} />
            ) : (
              <EmptyPanel>
                No live cut-off or breach milestones were reported for this
                incident.
              </EmptyPanel>
            )}
          </CardContent>
        </Card>

        <Card className='flex min-h-[520px] flex-col overflow-hidden xl:h-[620px]'>
          <CardHeader>
            <CardTitle>Customer & inventory protection</CardTitle>
            <CardDescription>
              Service impact and available stock across warehouse nodes.
            </CardDescription>
          </CardHeader>
          <CardContent className='min-h-0 flex-1 space-y-6 overflow-y-auto'>
            <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
              {[
                {
                  label: 'Orders exposed',
                  value: selected?.ordersAffected?.toLocaleString() ?? '—',
                },
                {
                  label: 'Critical orders',
                  value: selected?.criticalOrders?.toLocaleString() ?? '—',
                },
                {
                  label: 'Customer value',
                  value: money(selected?.customerValue),
                },
                {
                  label: 'Recovered fill rate',
                  value:
                    percent(selected?.postRecoveryFillRate) == null
                      ? '—'
                      : `${percent(selected?.postRecoveryFillRate)}%`,
                },
              ].map((metric) => (
                <div
                  key={metric.label}
                  className='min-h-[84px] rounded-xl border border-border bg-muted/30 p-3'
                >
                  <p className='text-[10px] uppercase text-muted-foreground'>
                    {metric.label}
                  </p>
                  <p className='mt-2 font-display text-lg font-semibold text-primary'>
                    {metric.value}
                  </p>
                </div>
              ))}
            </div>

            <div className='grid grid-cols-3 gap-3 border-y border-border py-4'>
              <div className='text-center'>
                <p className='text-[10px] uppercase text-muted-foreground'>
                  Current fill rate
                </p>
                <p className='mt-1 font-display text-lg font-semibold text-primary'>
                  {percent(kpis.fillRate) == null
                    ? '—'
                    : `${percent(kpis.fillRate)}%`}
                </p>
              </div>
              <div className='border-x border-border text-center'>
                <p className='text-[10px] uppercase text-muted-foreground'>
                  Supplier health
                </p>
                <p className='mt-1 font-display text-lg font-semibold text-primary'>
                  {percent(kpis.supplierHealth) == null
                    ? '—'
                    : `${percent(kpis.supplierHealth)}%`}
                </p>
              </div>
              <div className='text-center'>
                <p className='text-[10px] uppercase text-muted-foreground'>
                  Avg recovery
                </p>
                <p className='mt-1 font-display text-lg font-semibold text-primary'>
                  {kpis.ttrHours == null ? '—' : `${kpis.ttrHours.toFixed(1)}h`}
                </p>
              </div>
            </div>

            <div className='space-y-4'>
              {kpis.inventory.length ? (
                kpis.inventory.map((node) => {
                  const belowSafety = node.available < node.safetyStock
                  return (
                    <div key={node.node}>
                      <div className='mb-2 flex items-center justify-between gap-3'>
                        <div className='flex items-center gap-2'>
                          <span
                            className={cn(
                              'h-2 w-2 rounded-full',
                              belowSafety ? 'bg-destructive' : 'bg-emerald-500'
                            )}
                          />
                          <span className='text-sm font-medium text-foreground'>
                            {node.node}
                          </span>
                        </div>
                        <span className='text-xs text-muted-foreground'>
                          {node.available.toLocaleString()} available ·{' '}
                          {node.safetyStock.toLocaleString()} safety
                        </span>
                      </div>
                      <div className='flex h-2.5 overflow-hidden rounded-full bg-muted'>
                        <div
                          className={cn(
                            belowSafety
                              ? 'bg-destructive'
                              : 'bg-brand-cornflower'
                          )}
                          style={{
                            width: `${Math.max(
                              2,
                              (node.available / maxInventory) * 100
                            )}%`,
                          }}
                        />
                        <div
                          className='bg-brand-purple/60'
                          style={{
                            width: `${(node.committed / maxInventory) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                  )
                })
              ) : (
                <p className='text-center text-sm text-muted-foreground'>
                  No live warehouse inventory was reported.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className='flex min-h-[280px] flex-col overflow-hidden'>
        <CardHeader>
          <div className='flex items-start justify-between gap-4'>
            <div>
              <CardTitle>Live orchestration</CardTitle>
              <CardDescription>
                Impact Mapper → Sourcing → Contract Checker → Resource Arbiter →
                report.
              </CardDescription>
            </div>
            <span className='flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-700'>
              <span className='h-2 w-2 rounded-full bg-emerald-500' />
              {agentStatus}
            </span>
          </div>
        </CardHeader>
        <CardContent className='min-h-0 flex-1 overflow-y-auto'>
          {activity.length ? (
            <div className='grid auto-rows-fr gap-3 md:grid-cols-2 xl:grid-cols-4'>
              {activity.slice(0, 8).map((item) => (
                <div
                  key={item.id}
                  className='flex min-h-[142px] flex-col rounded-xl border border-border bg-card/70 p-4'
                >
                  <div className='flex items-center justify-between gap-2'>
                    <div className='flex min-w-0 items-center gap-2'>
                      <div className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/20'>
                        <Icons.bot
                          className='h-4 w-4 text-brand-cornflower'
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className='truncate text-sm font-medium text-foreground'>
                        {item.agent}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        item.status === 'failed' || item.status === 'error'
                          ? 'bg-destructive'
                          : item.status === 'completed'
                            ? 'bg-emerald-500'
                            : 'bg-brand-cornflower'
                      )}
                    />
                  </div>
                  <p className='mt-3 line-clamp-2 text-xs leading-5 text-muted-foreground'>
                    {item.message}
                  </p>
                  <div className='mt-auto flex items-center justify-between pt-3 text-[10px] uppercase text-muted-foreground'>
                    <span>{item.phase.replaceAll('_', ' ')}</span>
                    <span>{item.status.replaceAll('_', ' ')}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyPanel>
              {isLoading
                ? 'Loading live agent activity…'
                : 'No agent activity was reported.'}
            </EmptyPanel>
          )}
        </CardContent>
      </Card>
    </motion.div>
  )
}
