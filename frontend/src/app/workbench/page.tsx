'use client'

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

type Decision = 'approve' | 'modify' | 'reject'

interface CandidateScore {
  name: string
  score?: number
  detail?: string
}

interface RecoveryOption {
  id: string
  rank: number
  title: string
  description?: string
  cost?: number
  score?: number
  recommended?: boolean
}

interface QueueItem {
  id: string
  source: 'local' | 'supervity'
  incidentId: string
  title: string
  summary: string
  severity: string
  reason: string
  createdAt?: string
  candidateScores: CandidateScore[]
  clauseText?: string
  penaltyAmount?: number
  penaltyType?: string
  options: RecoveryOption[]
  predictedChoice?: string
  confidence?: number
}

interface AuditEvent {
  id: string
  runId: string
  workflowName?: string
  stepName: string
  phase: string
  status: string
  attempt?: number
  message: string
  output?: unknown
  createdAt?: string
  updatedAt?: string
}

interface ReviewStep {
  order: number
  title: string
  instruction: string
  reason?: string
  expectedOutcome?: string
}

const PROCUREMENT_REVIEW_STEPS: ReviewStep[] = [
  {
    order: 1,
    title: 'Check for repeated item numbers',
    instruction:
      'Review the incident, disruption notices, demand signals, and order lines. Group records by item_number and flag duplicate or recurring item exposure.',
    reason:
      'Repeated items can inflate exposure or show that multiple signals affect the same supply requirement.',
    expectedOutcome:
      'A deduplicated affected-item list with the repeat count for each item number.',
  },
  {
    order: 2,
    title: 'Validate available inventory',
    instruction:
      'Check Inventory Position for every affected item and location. Reconcile on-hand and committed quantities, then confirm the quantity actually available without consuming safety stock.',
    reason:
      'On-hand stock can overstate usable supply when units are already committed or reserved.',
    expectedOutcome:
      'Confirmed available quantity by item and location, with any safety-stock shortfall identified.',
  },
  {
    order: 3,
    title: 'Compare actual demand with forecast',
    instruction:
      'From demand_signals, compare actual_demand with forecast_qty for each affected item and calculate the demand variance.',
    reason:
      'A demand spike or forecast miss changes the true shortage and the urgency of recovery.',
    expectedOutcome:
      'Actual demand, forecast quantity, and variance are recorded for each affected item.',
  },
  {
    order: 4,
    title: 'Check customer-order sales exposure',
    instruction:
      'From customer_orders, identify sales orders containing each affected item. Total the ordered quantity and sales value, and note priority customers and promised dates.',
    reason:
      'Customer value and service commitments determine which demand should be protected first.',
    expectedOutcome:
      'Affected sales, quantities, priority customers, and delivery commitments are quantified.',
  },
  {
    order: 5,
    title: 'Check alternative suppliers',
    instruction:
      'Confirm whether another approved supplier can provide the affected item. Compare availability, capacity, lead time, minimum order quantity, and quoted cost.',
    reason:
      'An alternative source is only viable when it can meet the required quantity and recovery window.',
    expectedOutcome:
      'Viable alternative suppliers are ranked, or the absence of an alternative is documented.',
  },
  {
    order: 6,
    title: 'Review the supplier contract',
    instruction:
      'Open the active supplier contract and verify pricing, service obligations, expedite permissions, escalation thresholds, approval requirements, and relevant clause text.',
    reason:
      'A recovery action may be operationally possible but restricted by the current contract.',
    expectedOutcome:
      'The applicable contract and any approval or escalation constraint are confirmed.',
  },
  {
    order: 7,
    title: 'Assess penalty terms',
    instruction:
      'Check for linked penalty terms. Record the penalty type, amount, trigger threshold, and verbatim escalation terms, including non-numeric exposure such as a forfeited rebate.',
    reason:
      'A zero recorded amount does not always mean zero commercial impact, and penalties must be included in the recovery comparison.',
    expectedOutcome:
      'Numeric and non-numeric penalty exposure is documented before the final decision.',
  },
]

interface WorkbenchInsight {
  id: string
  title: string
  description: string
  severity: string
  confidence?: number
  suggestedAction: string
  reviewSteps: ReviewStep[]
  evidence: Record<string, unknown>
  createdAt?: string
  source: 'orchestrator' | 'case'
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const asString = (value: unknown, fallback = '') =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const asNumber = (value: unknown) => {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

const queueTimestamp = (item: QueueItem) => {
  if (!item.createdAt) return undefined
  const timestamp = Date.parse(item.createdAt)
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function unwrapList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  const record = asRecord(payload)
  return asArray(
    record.items ?? record.queue ?? record.escalations ?? record.data
  )
}

function normaliseQueueItem(value: unknown, index: number): QueueItem {
  const row = asRecord(value)
  const packageData = asRecord(
    row.pass_b_package ?? row.package ?? row.decision_package ?? row.context
  )
  const contract = asRecord(packageData.contract ?? row.contract)
  const penalty = asRecord(packageData.penalty ?? row.penalty)
  const rawCandidates = asArray(
    packageData.candidate_scores ??
      row.candidate_scores ??
      packageData.candidates
  )
  const rawOptions = asArray(
    packageData.ranked_options ??
      row.ranked_options ??
      packageData.options ??
      row.options
  )

  return {
    id: asString(row.id ?? row.queue_id, `queue-${index}`),
    source:
      asString(row.source).toLowerCase() === 'supervity'
        ? 'supervity'
        : 'local',
    incidentId: asString(
      row.incident_id ?? packageData.incident_id,
      'Unassigned'
    ),
    title: asString(
      row.title ?? packageData.title ?? row.escalation_type,
      'Procurement exception'
    ),
    summary: asString(
      row.summary ?? packageData.summary ?? packageData.situation,
      'Review the complete decision package before resolving this exception.'
    ),
    severity: asString(
      row.severity ?? packageData.severity,
      'medium'
    ).toLowerCase(),
    reason: asString(
      row.reason ?? row.escalation_reason ?? packageData.reason,
      'Human approval required by policy'
    ),
    createdAt: asString(row.created_at ?? row.queued_at) || undefined,
    candidateScores: rawCandidates.map((candidate, candidateIndex) => {
      const item = asRecord(candidate)
      return {
        name: asString(
          item.name ?? item.candidate ?? item.label ?? item.supplier_name,
          `Candidate ${candidateIndex + 1}`
        ),
        score: asNumber(item.score ?? item.total_score),
        detail: asString(item.detail ?? item.rationale) || undefined,
      }
    }),
    clauseText:
      asString(
        packageData.clause_text ??
          row.clause_text ??
          contract.clause_text ??
          contract.escalation_terms
      ) || undefined,
    penaltyAmount: asNumber(
      packageData.penalty_amount ??
        row.penalty_amount ??
        penalty.amount ??
        penalty.penalty_amount
    ),
    penaltyType:
      asString(packageData.penalty_type ?? row.penalty_type ?? penalty.type) ||
      undefined,
    options: rawOptions.map((option, optionIndex) => {
      const item = asRecord(option)
      return {
        id: asString(item.id ?? item.option_id, `option-${optionIndex + 1}`),
        rank: asNumber(item.rank) ?? optionIndex + 1,
        title: asString(
          item.title ?? item.name ?? item.option,
          `Option ${optionIndex + 1}`
        ),
        description:
          asString(item.description ?? item.rationale ?? item.trade_off) ||
          undefined,
        cost: asNumber(item.cost ?? item.total_cost ?? item.landed_cost),
        score: asNumber(item.score ?? item.estimated_cost_avoided),
        recommended: Boolean(item.recommended ?? item.is_recommended),
      }
    }),
    predictedChoice:
      asString(
        packageData.predicted_choice ??
          row.predicted_choice ??
          packageData.recommendation ??
          row.recommendation
      ) || undefined,
    confidence: asNumber(packageData.confidence ?? row.confidence),
  }
}

function normaliseAuditEvent(value: unknown, index: number): AuditEvent {
  const row = asRecord(value)
  return {
    id: asString(row.id, `audit-${index}`),
    runId: asString(row.run_id, 'Unknown run'),
    workflowName: asString(row.workflow_name) || undefined,
    stepName: asString(row.step_name, 'Workflow step'),
    phase: asString(row.phase, 'operator').toLowerCase(),
    status: asString(row.status, 'unknown').toLowerCase(),
    attempt: asNumber(row.attempt),
    message: asString(row.message, 'No step summary was supplied.'),
    output: row.output,
    createdAt: asString(row.created_at) || undefined,
    updatedAt: asString(row.updated_at) || undefined,
  }
}

function normaliseReviewInsight(
  value: unknown,
  index: number
): WorkbenchInsight {
  const row = asRecord(value)
  return {
    id: asString(row.id ?? row.insight_id, `insight-${index}`),
    title: asString(row.title, 'Recommended review path'),
    description: asString(
      row.description,
      'Follow the recommended steps before completing this review.'
    ),
    severity: asString(row.severity, 'info').toLowerCase(),
    confidence: asNumber(row.confidence),
    suggestedAction: asString(
      row.suggested_action ?? row.recommendation ?? row.action,
      'Complete the review using the evidence below.'
    ),
    reviewSteps: asArray(row.review_steps)
      .map((value, stepIndex) => {
        const step = asRecord(value)
        return {
          order:
            asNumber(step.order ?? step.step ?? step.step_number) ??
            stepIndex + 1,
          title: asString(step.title ?? step.name, `Step ${stepIndex + 1}`),
          instruction: asString(
            step.instruction ?? step.action ?? step.description,
            'Review the available case evidence.'
          ),
          reason: asString(step.reason ?? step.why) || undefined,
          expectedOutcome:
            asString(step.expected_outcome ?? step.outcome) || undefined,
        }
      })
      .sort((first, second) => first.order - second.order),
    evidence: asRecord(row.evidence),
    createdAt: asString(row.created_at ?? row.generated_at) || undefined,
    source: 'orchestrator',
  }
}

const severityClass: Record<string, string> = {
  critical: 'bg-destructive/10 text-destructive',
  high: 'bg-destructive/10 text-destructive',
  warning: 'bg-amber-100 text-amber-700',
  medium: 'bg-amber-100 text-amber-700',
  low: 'bg-accent/20 text-primary',
}

const auditStatusClass: Record<string, string> = {
  completed: 'bg-emerald-500/10 text-emerald-700',
  success: 'bg-emerald-500/10 text-emerald-700',
  succeeded: 'bg-emerald-500/10 text-emerald-700',
  running: 'bg-brand-cornflower/15 text-primary',
  waiting: 'bg-amber-500/10 text-amber-700',
  failed: 'bg-destructive/10 text-destructive',
  error: 'bg-destructive/10 text-destructive',
  cancelled: 'bg-muted text-muted-foreground',
}

const formatMoney = (value?: number) =>
  value == null
    ? 'Not supplied'
    : new Intl.NumberFormat('en-MY', {
        style: 'currency',
        currency: 'MYR',
        maximumFractionDigits: 0,
      }).format(value)

function buildCaseInsight(item: QueueItem): WorkbenchInsight {
  const recommendedOption =
    item.options.find((option) => option.recommended) ?? item.options[0]
  const recommendation =
    item.predictedChoice ??
    recommendedOption?.title ??
    (item.source === 'supervity'
      ? 'Complete the seven procurement evidence checks, then submit the Supervity review form.'
      : 'Complete the seven procurement evidence checks, choose the best recovery option, and record the decision.')

  return {
    id: `case-${item.id}`,
    title: 'Procurement evidence review',
    description:
      'Validate item recurrence, inventory, demand, customer sales, sourcing alternatives, and commercial terms before deciding.',
    severity: item.severity,
    confidence: item.confidence,
    suggestedAction: recommendation,
    reviewSteps: PROCUREMENT_REVIEW_STEPS,
    evidence: {},
    source: 'case',
  }
}

function InsightOverlay({
  insight,
  isLoading,
  error,
  completedSteps,
  onToggleStep,
}: {
  insight?: WorkbenchInsight
  isLoading: boolean
  error?: string
  completedSteps: number[]
  onToggleStep: (order: number) => void
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const [hasFocusWithin, setHasFocusWithin] = useState(false)
  const [suppressHover, setSuppressHover] = useState(false)
  const completedCount =
    insight?.reviewSteps.filter((step) => completedSteps.includes(step.order))
      .length ?? 0
  const progress = insight?.reviewSteps.length
    ? Math.round((completedCount / insight.reviewSteps.length) * 100)
    : 0
  const isVisible = isOpen || (!suppressHover && (isHovered || hasFocusWithin))

  const closeOverlay = () => {
    setIsOpen(false)
    setSuppressHover(true)
    setHasFocusWithin(false)
  }

  return (
    <div
      className='absolute right-4 top-4 z-40 sm:right-5 sm:top-5'
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => {
        setIsHovered(false)
        setSuppressHover(false)
      }}
      onFocusCapture={() => setHasFocusWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setHasFocusWithin(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          closeOverlay()
          const target = event.target as HTMLElement
          target.blur()
        }
      }}
    >
      <button
        type='button'
        onClick={(event) => {
          if (isOpen) {
            closeOverlay()
            event.currentTarget.blur()
          } else {
            setSuppressHover(false)
            setIsOpen(true)
          }
        }}
        className='flex h-11 items-center gap-2 rounded-full border border-white/20 bg-brand-navy px-3.5 text-white shadow-[0_14px_35px_rgba(20,26,66,0.28)] transition-all hover:-translate-y-0.5 hover:bg-brand-purple focus:outline-none focus:ring-2 focus:ring-brand-cornflower focus:ring-offset-2'
        aria-expanded={isVisible}
        aria-haspopup='dialog'
        aria-label='Open AI review guidance'
      >
        <span className='relative flex h-7 w-7 items-center justify-center rounded-full bg-white/10'>
          {isLoading ? (
            <Icons.loader className='h-4 w-4 animate-spin' strokeWidth={1.7} />
          ) : (
            <Icons.sparkles className='h-4 w-4' strokeWidth={1.7} />
          )}
          {!isLoading &&
            insight &&
            completedCount < insight.reviewSteps.length && (
              <span className='absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-300 ring-2 ring-brand-navy' />
            )}
        </span>
        <span className='text-left'>
          <span className='block text-[9px] font-semibold uppercase tracking-[0.12em] text-white/60'>
            AI insight
          </span>
          <span className='block text-xs font-semibold'>
            {insight
              ? `${completedCount}/${insight.reviewSteps.length} steps`
              : 'Loading guide'}
          </span>
        </span>
        <Icons.chevronDown
          className={cn(
            'h-3.5 w-3.5 text-white/65 transition-transform',
            isVisible && 'rotate-180'
          )}
          strokeWidth={1.8}
        />
      </button>

      <div
        role='dialog'
        aria-label='AI review guidance'
        className={cn(
          'pointer-events-none invisible absolute right-0 top-14 w-[min(420px,calc(100vw-3rem))] translate-y-2 overflow-hidden rounded-2xl border border-brand-cornflower/25 bg-white opacity-0 shadow-[0_28px_80px_rgba(20,26,66,0.3)] transition-all duration-200',
          isVisible && 'pointer-events-auto visible translate-y-0 opacity-100'
        )}
      >
        <div className='relative overflow-hidden bg-brand-navy p-4 text-white'>
          <div className='pointer-events-none absolute -right-10 -top-14 h-36 w-36 rounded-full bg-brand-cornflower/30 blur-3xl' />
          <div className='relative'>
            <div className='flex items-start justify-between gap-3'>
              <div className='flex min-w-0 items-center gap-3'>
                <span className='flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10'>
                  <Icons.sparkles className='h-4 w-4' strokeWidth={1.7} />
                </span>
                <div className='min-w-0'>
                  <p className='text-[9px] font-semibold uppercase tracking-[0.14em] text-brand-cornflower-light'>
                    Recommended review path
                  </p>
                  <p className='truncate font-display text-base font-semibold'>
                    {insight?.title ?? 'Preparing guidance…'}
                  </p>
                </div>
              </div>
              <button
                type='button'
                onClick={(event) => {
                  closeOverlay()
                  event.currentTarget.blur()
                }}
                className='rounded-lg p-1.5 text-white/60 transition hover:bg-white/10 hover:text-white'
                aria-label='Close AI review guidance'
              >
                <Icons.close className='h-4 w-4' strokeWidth={1.7} />
              </button>
            </div>

            {insight && (
              <>
                <p className='mt-3 text-xs leading-5 text-white/70'>
                  {insight.suggestedAction}
                </p>
                <div className='mt-3 flex items-center gap-3'>
                  <div className='h-1.5 flex-1 overflow-hidden rounded-full bg-white/10'>
                    <div
                      className='h-full rounded-full bg-brand-cornflower-light transition-[width] duration-300'
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <span className='text-[10px] font-medium text-white/60'>
                    {progress}%
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        <div className='max-h-[min(56vh,470px)] overflow-y-auto p-3'>
          {error && (
            <div className='mb-3 flex gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] leading-4 text-amber-700'>
              <Icons.alertTriangle
                className='mt-0.5 h-3.5 w-3.5 shrink-0'
                strokeWidth={1.5}
              />
              Using guidance derived from the current review package.
            </div>
          )}

          {!insight ? (
            <div className='flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground'>
              <Icons.loader
                className='h-4 w-4 animate-spin text-brand-cornflower'
                strokeWidth={1.5}
              />
              Preparing review actions…
            </div>
          ) : (
            <ol className='space-y-2'>
              {insight.reviewSteps.map((step) => {
                const isComplete = completedSteps.includes(step.order)
                return (
                  <li key={`${insight.id}-overlay-${step.order}`}>
                    <button
                      type='button'
                      onClick={() => onToggleStep(step.order)}
                      className={cn(
                        'flex w-full gap-3 rounded-xl border p-3 text-left transition-colors',
                        isComplete
                          ? 'border-emerald-500/20 bg-emerald-500/[0.06]'
                          : 'border-border bg-muted/20 hover:border-brand-cornflower/40 hover:bg-brand-cornflower/[0.05]'
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-display text-[11px] font-semibold',
                          isComplete
                            ? 'bg-emerald-600 text-white'
                            : 'bg-primary text-primary-foreground'
                        )}
                      >
                        {isComplete ? (
                          <Icons.check
                            className='h-3.5 w-3.5'
                            strokeWidth={2}
                          />
                        ) : (
                          step.order
                        )}
                      </span>
                      <span className='min-w-0 flex-1'>
                        <span
                          className={cn(
                            'block text-xs font-semibold text-foreground',
                            isComplete && 'text-muted-foreground line-through'
                          )}
                        >
                          {step.title}
                        </span>
                        <span className='mt-1 block text-[11px] leading-4 text-muted-foreground'>
                          {step.instruction}
                        </span>
                        {step.expectedOutcome && (
                          <span className='mt-1 block text-[10px] font-medium leading-4 text-brand-purple'>
                            Expected: {step.expectedOutcome}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  )
}

const reviewFormTheme = `
<style data-autopilot-review-theme>
  :root {
    color-scheme: light;
    --review-ink: #141a42;
    --review-muted: #66718e;
    --review-border: #e2e8f5;
    --review-surface: #ffffff;
    --review-soft: #f5f7ff;
    --review-accent: #535ea4;
    --review-accent-light: #8aa2df;
  }

  * { box-sizing: border-box; }

  html { background: #f5f7ff; }

  body {
    margin: 0;
    padding: 28px;
    background:
      radial-gradient(circle at 100% 0%, rgba(138, 162, 223, .22), transparent 30%),
      linear-gradient(180deg, #f8faff 0%, #f1f4fc 100%);
    color: var(--review-ink);
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.6;
  }

  form {
    width: min(100%, 760px);
    margin: 0 auto;
    padding: 30px;
    overflow: hidden;
    background: rgba(255, 255, 255, .94);
    border: 1px solid rgba(226, 232, 245, .95);
    border-radius: 24px;
    box-shadow: 0 18px 45px rgba(20, 26, 66, .10), 0 2px 8px rgba(20, 26, 66, .04);
  }

  form::before {
    content: "SUPERVITY  /  HUMAN REVIEW";
    display: block;
    margin-bottom: 22px;
    color: var(--review-accent);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: .16em;
  }

  h1, h2, h3, h4, legend {
    margin: 0 0 8px;
    color: var(--review-ink);
    font-weight: 700;
    letter-spacing: -.025em;
    line-height: 1.2;
  }

  h1 { font-size: clamp(1.55rem, 3vw, 2.15rem); }
  h2 { font-size: 1.25rem; }
  h3, h4, legend { font-size: 1rem; }

  p { color: var(--review-muted); }

  label {
    display: block;
    margin: 18px 0 7px;
    color: var(--review-ink);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: .01em;
  }

  input, select, textarea {
    width: 100%;
    min-height: 44px;
    padding: 10px 13px;
    border: 1px solid var(--review-border);
    border-radius: 12px;
    background: var(--review-surface);
    color: var(--review-ink);
    font: inherit;
    outline: none;
    transition: border-color .2s ease, box-shadow .2s ease, background .2s ease;
  }

  textarea { min-height: 112px; resize: vertical; }

  input::placeholder, textarea::placeholder { color: #9aa4bb; }

  input:focus, select:focus, textarea:focus {
    border-color: var(--review-accent-light);
    background: #fff;
    box-shadow: 0 0 0 4px rgba(138, 162, 223, .18);
  }

  input[type="checkbox"], input[type="radio"] {
    width: 17px;
    min-height: 17px;
    margin: 0 8px 0 0;
    accent-color: var(--review-accent);
    vertical-align: -3px;
  }

  fieldset {
    margin: 22px 0;
    padding: 20px;
    border: 1px solid var(--review-border);
    border-radius: 16px;
    background: linear-gradient(180deg, #fff 0%, var(--review-soft) 100%);
  }

  fieldset label { margin-top: 10px; font-weight: 500; }

  button, input[type="submit"] {
    min-height: 44px;
    margin-top: 24px;
    padding: 10px 20px;
    border: 0;
    border-radius: 12px;
    background: linear-gradient(135deg, #141a42 0%, #535ea4 100%);
    color: #fff;
    cursor: pointer;
    font: inherit;
    font-weight: 700;
    box-shadow: 0 8px 18px rgba(20, 26, 66, .18);
    transition: transform .2s ease, box-shadow .2s ease, opacity .2s ease;
  }

  button:hover, input[type="submit"]:hover {
    transform: translateY(-1px);
    box-shadow: 0 11px 22px rgba(20, 26, 66, .23);
  }

  button:active, input[type="submit"]:active { transform: translateY(0); }
  button:disabled, input[type="submit"]:disabled { cursor: not-allowed; opacity: .6; }

  table { width: 100%; margin: 18px 0; border-collapse: separate; border-spacing: 0; overflow: hidden; border: 1px solid var(--review-border); border-radius: 14px; }
  th, td { padding: 11px 13px; border-bottom: 1px solid var(--review-border); text-align: left; }
  th { background: var(--review-soft); color: var(--review-ink); font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }
  tr:last-child td { border-bottom: 0; }

  [class*="error"], [role="alert"] { color: #b42318; }

  @media (max-width: 640px) {
    body { padding: 14px; }
    form { padding: 22px 18px; border-radius: 18px; }
  }
</style>`

function themeReviewFormHtml(html: string) {
  if (html.includes('data-autopilot-review-theme')) return html
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${reviewFormTheme}</head>`)
  }
  return `${reviewFormTheme}${html}`
}

export default function WorkbenchPage() {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [decision, setDecision] = useState<Decision>('approve')
  const [selectedOption, setSelectedOption] = useState('')
  const [notes, setNotes] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isResolving, setIsResolving] = useState(false)
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([])
  const [auditRunCount, setAuditRunCount] = useState(0)
  const [isAuditLoading, setIsAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState<string>()
  const [reviewFormHtml, setReviewFormHtml] = useState<string>()
  const [isFormLoading, setIsFormLoading] = useState(false)
  const [formError, setFormError] = useState<string>()
  const [error, setError] = useState<string>()
  const [queueWarning, setQueueWarning] = useState<string>()
  const [success, setSuccess] = useState<string>()
  const [queueSearch, setQueueSearch] = useState('')
  const [severityFilter, setSeverityFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [storedInsight, setStoredInsight] = useState<WorkbenchInsight>()
  const [storedInsightReviewId, setStoredInsightReviewId] = useState<string>()
  const [isInsightLoading, setIsInsightLoading] = useState(false)
  const [insightError, setInsightError] = useState<string>()
  const [completedInsightSteps, setCompletedInsightSteps] = useState<number[]>(
    []
  )

  const loadQueue = useCallback(async () => {
    setIsLoading(true)
    setError(undefined)
    setQueueWarning(undefined)
    try {
      const payload = await apiClient.get<unknown>('/api/workbench/queue')
      const metadata = asRecord(payload)
      const nextQueue = unwrapList(payload)
        .map(normaliseQueueItem)
        .sort((first, second) => {
          const firstTimestamp = queueTimestamp(first)
          const secondTimestamp = queueTimestamp(second)
          if (firstTimestamp == null && secondTimestamp == null) return 0
          if (firstTimestamp == null) return 1
          if (secondTimestamp == null) return -1
          return secondTimestamp - firstTimestamp
        })
      setQueue(nextQueue)
      setQueueWarning(asString(metadata.warning) || undefined)
      setSelectedId((current) =>
        current && nextQueue.some((item) => item.id === current)
          ? current
          : nextQueue[0]?.id
      )
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load the queue.'
      )
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadQueue()
  }, [loadQueue])

  const selected = useMemo(
    () => queue.find((item) => item.id === selectedId),
    [queue, selectedId]
  )
  const filteredQueue = useMemo(() => {
    const search = queueSearch.trim().toLowerCase()

    return queue.filter((item) => {
      const matchesSearch =
        !search ||
        [item.incidentId, item.title, item.reason, item.summary].some((value) =>
          value.toLowerCase().includes(search)
        )
      const matchesSeverity =
        severityFilter === 'all' || item.severity === severityFilter
      const matchesSource =
        sourceFilter === 'all' || item.source === sourceFilter

      return matchesSearch && matchesSeverity && matchesSource
    })
  }, [queue, queueSearch, severityFilter, sourceFilter])
  const selectedQueueId = selected?.id
  const activeInsight = useMemo(() => {
    if (!selected) return undefined
    const caseInsight = buildCaseInsight(selected)
    if (!storedInsight || storedInsightReviewId !== selected.id) {
      return caseInsight
    }
    return {
      ...storedInsight,
      reviewSteps: storedInsight.reviewSteps.length
        ? storedInsight.reviewSteps
        : caseInsight.reviewSteps,
    }
  }, [selected, storedInsight, storedInsightReviewId])
  const completedInsightCount =
    activeInsight?.reviewSteps.filter((step) =>
      completedInsightSteps.includes(step.order)
    ).length ?? 0
  const insightProgress = activeInsight?.reviewSteps.length
    ? Math.round(
        (completedInsightCount / activeInsight.reviewSteps.length) * 100
      )
    : 0

  const hasActiveFilters =
    Boolean(queueSearch.trim()) ||
    severityFilter !== 'all' ||
    sourceFilter !== 'all'

  const clearQueueFilters = () => {
    setQueueSearch('')
    setSeverityFilter('all')
    setSourceFilter('all')
  }

  useEffect(() => {
    let cancelled = false
    setStoredInsight(undefined)
    setStoredInsightReviewId(undefined)
    setInsightError(undefined)
    setCompletedInsightSteps([])

    if (!selected) {
      setIsInsightLoading(false)
      return () => {
        cancelled = true
      }
    }

    const loadInsight = async () => {
      setIsInsightLoading(true)
      try {
        const reviewFormId =
          selected.source === 'supervity' &&
          selected.id.startsWith('supervity:')
            ? selected.id.slice('supervity:'.length)
            : undefined
        const filter = reviewFormId
          ? `review_form_id=${encodeURIComponent(reviewFormId)}`
          : `incident_id=${encodeURIComponent(selected.incidentId)}`
        const payload = await apiClient.get<unknown>(
          `/api/insights?limit=1&${filter}`
        )
        const firstInsight = asArray(asRecord(payload).insights)[0]
        if (!cancelled && firstInsight) {
          setStoredInsight(normaliseReviewInsight(firstInsight, 0))
          setStoredInsightReviewId(selected.id)
        }
      } catch (requestError) {
        if (!cancelled) {
          setInsightError(
            requestError instanceof Error
              ? requestError.message
              : 'Unable to load the stored AI insight.'
          )
        }
      } finally {
        if (!cancelled) setIsInsightLoading(false)
      }
    }

    void loadInsight()
    return () => {
      cancelled = true
    }
  }, [selected])

  const toggleInsightStep = (order: number) => {
    setCompletedInsightSteps((current) =>
      current.includes(order)
        ? current.filter((item) => item !== order)
        : [...current, order]
    )
  }

  const continueToDecision = () => {
    document
      .getElementById('workbench-decision-area')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const loadReviewForm = useCallback(async (queueId: string) => {
    setIsFormLoading(true)
    setFormError(undefined)
    try {
      const payload = await apiClient.get<unknown>(
        `/api/workbench/${encodeURIComponent(queueId)}/form`
      )
      setReviewFormHtml(asString(asRecord(payload).html) || undefined)
    } catch (requestError) {
      setFormError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load the Supervity review form.'
      )
    } finally {
      setIsFormLoading(false)
    }
  }, [])

  useEffect(() => {
    setReviewFormHtml(undefined)
    setFormError(undefined)
    if (selected?.source === 'supervity') {
      void loadReviewForm(selected.id)
    }
  }, [loadReviewForm, selected])

  const loadAudit = useCallback(async (queueId: string, quiet = false) => {
    if (!quiet) setIsAuditLoading(true)
    setAuditError(undefined)
    try {
      const payload = await apiClient.get<unknown>(
        `/api/workbench/${encodeURIComponent(queueId)}/audit`
      )
      const record = asRecord(payload)
      setAuditEvents(asArray(record.events).map(normaliseAuditEvent))
      setAuditRunCount(asArray(record.runs).length)
    } catch (requestError) {
      setAuditError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load the Supervity audit trail.'
      )
    } finally {
      setIsAuditLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!selectedQueueId) {
      setAuditEvents([])
      setAuditRunCount(0)
      setAuditError(undefined)
      return
    }
    setAuditEvents([])
    setAuditRunCount(0)
    void loadAudit(selectedQueueId)
    const timer = window.setInterval(
      () => void loadAudit(selectedQueueId, true),
      5000
    )
    return () => window.clearInterval(timer)
  }, [loadAudit, selectedQueueId])

  useEffect(() => {
    setDecision('approve')
    setSelectedOption(
      selected?.options.find((option) => option.recommended)?.id ??
        selected?.options[0]?.id ??
        ''
    )
    setNotes('')
    setSuccess(undefined)
  }, [selectedId, selected])

  const resolveItem = async () => {
    if (!selected) return
    setIsResolving(true)
    setError(undefined)
    setSuccess(undefined)
    try {
      await apiClient.post(
        `/api/workbench/${encodeURIComponent(selected.id)}/resolve`,
        {
          decision,
          resolution: decision,
          selected_option_id: selectedOption || null,
          modification: decision === 'modify' ? notes : null,
          notes: notes || null,
        }
      )
      setSuccess(
        `${selected.incidentId} was ${decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'modified'} successfully.`
      )
      await loadQueue()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to resolve the exception.'
      )
    } finally {
      setIsResolving(false)
    }
  }

  return (
    <motion.div
      className='space-y-6'
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <div className='flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between'>
        <div>
          <p className='text-micro uppercase text-brand-cornflower'>
            Human control point
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            Exception Workbench
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Review policy blocks, contract exposure, candidate scores, and
            recovery trade-offs before execution.
          </p>
        </div>
        <Button
          variant='gradient'
          onClick={() => void loadQueue()}
          disabled={isLoading}
        >
          <Icons.refresh
            className={cn('h-4 w-4', isLoading && 'animate-spin')}
            strokeWidth={1.5}
          />
          Refresh queue
        </Button>
      </div>

      {error && (
        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          {error}
        </div>
      )}
      {queueWarning && (
        <div className='rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-700'>
          {queueWarning}
        </div>
      )}
      {success && (
        <div className='rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm text-emerald-700'>
          {success}
        </div>
      )}

      {isLoading && queue.length === 0 ? (
        <Card>
          <CardContent className='flex items-center justify-center py-20'>
            <Icons.loader
              className='h-7 w-7 animate-spin text-brand-cornflower'
              strokeWidth={1.5}
            />
          </CardContent>
        </Card>
      ) : queue.length === 0 ? (
        <Card>
          <CardContent className='flex flex-col items-center py-20 text-center'>
            <div className='mb-4 rounded-2xl bg-emerald-500/10 p-4'>
              <Icons.checkCircle
                className='h-8 w-8 text-emerald-600'
                strokeWidth={1.5}
              />
            </div>
            <h2 className='font-display text-xl font-semibold text-primary'>
              Queue clear
            </h2>
            <p className='mt-2 text-sm text-muted-foreground'>
              No exceptions currently require human review.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className='grid min-w-0 items-start gap-6 xl:grid-cols-[340px_minmax(0,1fr)]'>
          <Card className='flex h-[620px] min-w-0 flex-col overflow-hidden xl:sticky xl:top-24 xl:h-[min(780px,calc(100vh-8rem))] xl:min-h-[560px]'>
            <CardHeader className='shrink-0 pb-4'>
              <div className='flex items-start justify-between gap-3'>
                <div>
                  <CardTitle>Awaiting review</CardTitle>
                  <CardDescription>
                    {filteredQueue.length} of {queue.length} open decision
                    {queue.length === 1 ? '' : 's'}
                  </CardDescription>
                </div>
                <span className='flex shrink-0 items-center gap-1.5 rounded-full bg-brand-cornflower/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-brand-purple'>
                  <Icons.clock className='h-3 w-3' strokeWidth={1.7} />
                  Newest first
                </span>
              </div>
              <div className='mt-5 rounded-2xl border border-brand-cornflower/15 bg-brand-cornflower/[0.06] p-3'>
                <div className='relative'>
                  <Icons.search
                    className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
                    strokeWidth={1.7}
                  />
                  <input
                    type='search'
                    value={queueSearch}
                    onChange={(event) => setQueueSearch(event.target.value)}
                    placeholder='Search reviews...'
                    aria-label='Search awaiting reviews'
                    className='h-10 w-full rounded-xl border border-white/80 bg-white pl-9 pr-3 text-sm text-foreground shadow-sm outline-none transition placeholder:text-muted-foreground focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                  />
                </div>
                <div className='mt-2 grid grid-cols-2 gap-2'>
                  <select
                    value={severityFilter}
                    onChange={(event) => setSeverityFilter(event.target.value)}
                    aria-label='Filter by severity'
                    className='h-9 min-w-0 rounded-lg border border-white/80 bg-white px-2 text-xs text-foreground outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                  >
                    <option value='all'>All severities</option>
                    <option value='critical'>Critical</option>
                    <option value='high'>High</option>
                    <option value='medium'>Medium</option>
                    <option value='warning'>Warning</option>
                    <option value='low'>Low</option>
                  </select>
                  <select
                    value={sourceFilter}
                    onChange={(event) => setSourceFilter(event.target.value)}
                    aria-label='Filter by source'
                    className='h-9 min-w-0 rounded-lg border border-white/80 bg-white px-2 text-xs text-foreground outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                  >
                    <option value='all'>All sources</option>
                    <option value='supervity'>Supervity</option>
                    <option value='local'>Local queue</option>
                  </select>
                </div>
                {hasActiveFilters && (
                  <button
                    type='button'
                    onClick={clearQueueFilters}
                    className='mt-2 text-[11px] font-semibold text-brand-purple hover:text-brand-navy'
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </CardHeader>
            <CardContent className='min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain pt-0'>
              {filteredQueue.length === 0 ? (
                <div className='rounded-xl border border-dashed border-border px-4 py-8 text-center'>
                  <Icons.search
                    className='mx-auto h-6 w-6 text-muted-foreground'
                    strokeWidth={1.5}
                  />
                  <p className='mt-2 text-sm font-medium text-foreground'>
                    No matching reviews
                  </p>
                  <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                    Try a different search or filter.
                  </p>
                </div>
              ) : (
                filteredQueue.map((item) => (
                  <button
                    key={item.id}
                    type='button'
                    onClick={() => {
                      setCompletedInsightSteps([])
                      setSelectedId(item.id)
                    }}
                    className={cn(
                      'min-h-[142px] w-full rounded-xl border p-4 text-left transition-colors',
                      selectedId === item.id
                        ? 'border-brand-cornflower bg-accent/20'
                        : 'border-border bg-card/60 hover:bg-accent/10'
                    )}
                  >
                    <div className='flex items-start justify-between gap-3'>
                      <p className='font-display font-semibold text-primary'>
                        {item.incidentId}
                      </p>
                      <span
                        className={cn(
                          'rounded-full px-2 py-1 text-[10px] font-semibold uppercase',
                          severityClass[item.severity] ?? severityClass.medium
                        )}
                      >
                        {item.severity}
                      </span>
                    </div>
                    <p className='mt-2 line-clamp-2 text-sm font-medium text-foreground'>
                      {item.title}
                    </p>
                    <p className='mt-1 line-clamp-2 text-xs text-muted-foreground'>
                      {item.reason}
                    </p>
                    {item.source === 'supervity' && (
                      <p className='mt-2 text-[10px] font-semibold uppercase tracking-wide text-brand-cornflower'>
                        Live from Supervity
                      </p>
                    )}
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          {selected && (
            <div className='min-w-0 space-y-6'>
              <Card>
                <CardHeader>
                  <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
                    <div>
                      <CardTitle className='text-2xl'>
                        {selected.title}
                      </CardTitle>
                      <CardDescription className='mt-2'>
                        {selected.incidentId} · {selected.reason}
                      </CardDescription>
                    </div>
                    <span
                      className={cn(
                        'w-fit rounded-full px-3 py-1 text-xs font-semibold uppercase',
                        severityClass[selected.severity] ?? severityClass.medium
                      )}
                    >
                      {selected.severity}
                    </span>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className='text-sm leading-6 text-muted-foreground'>
                    {selected.summary}
                  </p>
                  {selected.createdAt && (
                    <p className='mt-3 flex items-center gap-2 text-xs text-muted-foreground'>
                      <Icons.clock className='h-4 w-4' strokeWidth={1.5} />
                      Queued {new Date(selected.createdAt).toLocaleString()}
                    </p>
                  )}
                </CardContent>
              </Card>

              <Card className='hidden'>
                {isInsightLoading || !activeInsight ? (
                  <CardContent className='flex min-h-72 items-center justify-center'>
                    <div className='text-center'>
                      <span className='mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-cornflower/10'>
                        <Icons.loader
                          className='h-6 w-6 animate-spin text-brand-purple'
                          strokeWidth={1.5}
                        />
                      </span>
                      <p className='mt-3 text-sm font-medium text-primary'>
                        Loading this review&apos;s AI guidance…
                      </p>
                    </div>
                  </CardContent>
                ) : (
                  <div className='grid lg:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.2fr)]'>
                    <div className='relative overflow-hidden bg-brand-navy p-6 text-white sm:p-7'>
                      <div className='pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-brand-cornflower/25 blur-3xl' />
                      <div className='relative'>
                        <div className='flex flex-wrap items-center gap-2'>
                          <span className='flex h-10 w-10 items-center justify-center rounded-2xl border border-white/15 bg-white/10'>
                            <Icons.sparkles
                              className='h-5 w-5 text-brand-cornflower-light'
                              strokeWidth={1.6}
                            />
                          </span>
                          <span className='rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/80'>
                            {activeInsight.source === 'orchestrator'
                              ? 'Live AI insight'
                              : 'Case-derived guidance'}
                          </span>
                        </div>

                        <p className='mt-6 text-micro uppercase text-brand-cornflower-light'>
                          Recommended action
                        </p>
                        <h2 className='mt-2 font-display text-2xl font-semibold leading-tight text-white'>
                          {activeInsight.title}
                        </h2>
                        <p className='mt-3 text-sm leading-6 text-white/65'>
                          {activeInsight.description}
                        </p>

                        <div className='mt-6 rounded-2xl border border-brand-cornflower/25 bg-brand-cornflower/10 p-4'>
                          <div className='flex gap-3'>
                            <Icons.arrowRight
                              className='mt-0.5 h-4 w-4 shrink-0 text-brand-cornflower-light'
                              strokeWidth={1.8}
                            />
                            <p className='text-sm font-medium leading-6 text-white'>
                              {activeInsight.suggestedAction}
                            </p>
                          </div>
                        </div>

                        <div className='mt-6'>
                          <div className='flex items-center justify-between text-[11px] font-medium text-white/60'>
                            <span>Review progress</span>
                            <span>
                              {completedInsightCount}/
                              {activeInsight.reviewSteps.length} complete
                            </span>
                          </div>
                          <div className='mt-2 h-1.5 overflow-hidden rounded-full bg-white/10'>
                            <div
                              className='h-full rounded-full bg-brand-cornflower-light transition-[width] duration-300'
                              style={{ width: `${insightProgress}%` }}
                            />
                          </div>
                        </div>

                        <div className='mt-5 flex flex-wrap gap-2 text-[11px] text-white/55'>
                          <span>Case {selected.incidentId}</span>
                          {activeInsight.confidence != null && (
                            <span>
                              ·{' '}
                              {Math.round(
                                activeInsight.confidence *
                                  (activeInsight.confidence <= 1 ? 100 : 1)
                              )}
                              % confidence
                            </span>
                          )}
                          {activeInsight.createdAt && (
                            <span>
                              ·{' '}
                              {new Date(
                                activeInsight.createdAt
                              ).toLocaleString()}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className='p-6 sm:p-7'>
                      <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
                        <div>
                          <p className='text-micro uppercase text-brand-purple'>
                            Follow this playbook
                          </p>
                          <h3 className='mt-1 font-display text-xl font-semibold text-primary'>
                            Step-by-step review actions
                          </h3>
                        </div>
                        {completedInsightCount ===
                          activeInsight.reviewSteps.length && (
                          <span className='flex w-fit items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700'>
                            <Icons.checkCircle
                              className='h-3.5 w-3.5'
                              strokeWidth={1.7}
                            />
                            Ready to decide
                          </span>
                        )}
                      </div>

                      {insightError && (
                        <div className='mt-4 flex gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-700'>
                          <Icons.alertTriangle
                            className='mt-0.5 h-4 w-4 shrink-0'
                            strokeWidth={1.5}
                          />
                          Stored insight unavailable. Showing guidance derived
                          from the current case package.
                        </div>
                      )}

                      <ol className='mt-5 space-y-3'>
                        {activeInsight.reviewSteps.map((step) => {
                          const isComplete = completedInsightSteps.includes(
                            step.order
                          )
                          return (
                            <li key={`${activeInsight.id}-${step.order}`}>
                              <button
                                type='button'
                                onClick={() => toggleInsightStep(step.order)}
                                className={cn(
                                  'group/step flex w-full gap-3 rounded-2xl border p-4 text-left transition-all',
                                  isComplete
                                    ? 'border-emerald-500/20 bg-emerald-500/[0.06]'
                                    : 'border-border bg-muted/20 hover:border-brand-cornflower/40 hover:bg-brand-cornflower/[0.05]'
                                )}
                              >
                                <span
                                  className={cn(
                                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-full font-display text-xs font-semibold transition-colors',
                                    isComplete
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-primary text-primary-foreground'
                                  )}
                                >
                                  {isComplete ? (
                                    <Icons.check
                                      className='h-4 w-4'
                                      strokeWidth={2}
                                    />
                                  ) : (
                                    step.order
                                  )}
                                </span>
                                <span className='min-w-0 flex-1'>
                                  <span
                                    className={cn(
                                      'block text-sm font-semibold text-foreground',
                                      isComplete &&
                                        'text-muted-foreground line-through'
                                    )}
                                  >
                                    {step.title}
                                  </span>
                                  <span className='mt-1 block text-xs leading-5 text-muted-foreground'>
                                    {step.instruction}
                                  </span>
                                  {step.reason && (
                                    <span className='mt-1.5 block text-[11px] leading-5 text-muted-foreground'>
                                      Why: {step.reason}
                                    </span>
                                  )}
                                  {step.expectedOutcome && (
                                    <span className='mt-1.5 block text-[11px] font-medium leading-5 text-brand-purple'>
                                      Expected: {step.expectedOutcome}
                                    </span>
                                  )}
                                </span>
                              </button>
                            </li>
                          )
                        })}
                      </ol>

                      {Object.keys(activeInsight.evidence).length > 0 && (
                        <div className='mt-5 flex flex-wrap gap-2'>
                          {Object.entries(activeInsight.evidence)
                            .slice(0, 4)
                            .map(([key, value]) => (
                              <span
                                key={key}
                                className='rounded-full border border-border bg-muted/30 px-3 py-1 text-[10px] text-muted-foreground'
                              >
                                {key.replaceAll('_', ' ')}:{' '}
                                {Array.isArray(value)
                                  ? value.join(', ')
                                  : typeof value === 'object'
                                    ? JSON.stringify(value)
                                    : String(value)}
                              </span>
                            ))}
                        </div>
                      )}

                      <div className='mt-5 border-t border-border pt-5'>
                        <Button variant='gradient' onClick={continueToDecision}>
                          {selected.source === 'supervity'
                            ? 'Continue to review form'
                            : 'Continue to decision'}
                          <Icons.arrowRight
                            className='h-4 w-4'
                            strokeWidth={1.6}
                          />
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </Card>

              {selected.source === 'supervity' && (
                <Card
                  id='workbench-decision-area'
                  className='scroll-mt-6 overflow-hidden border-brand-cornflower/30 bg-gradient-to-br from-white via-white to-brand-cornflower/[0.08]'
                >
                  <CardHeader className='relative overflow-hidden border-b border-brand-cornflower/15 bg-brand-navy px-6 py-7 text-white'>
                    <div className='pointer-events-none absolute -right-8 -top-16 h-44 w-44 rounded-full bg-brand-cornflower/25 blur-3xl' />
                    <div className='relative flex items-start justify-between gap-4'>
                      <div className='flex items-start gap-4'>
                        <div className='rounded-2xl border border-white/15 bg-white/10 p-3 shadow-inner'>
                          <Icons.shield
                            className='h-6 w-6 text-brand-cornflower-light'
                            strokeWidth={1.5}
                          />
                        </div>
                        <div>
                          <div className='mb-2 flex flex-wrap items-center gap-2'>
                            <p className='text-micro uppercase text-brand-cornflower-light'>
                              Supervity checkpoint
                            </p>
                            <span className='rounded-full border border-amber-300/25 bg-amber-300/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200'>
                              Action required
                            </span>
                          </div>
                          <CardTitle className='text-2xl text-white'>
                            Human review form
                          </CardTitle>
                          <CardDescription className='mt-2 max-w-2xl text-white/65'>
                            Complete the decision below to resume the paused
                            orchestrator for {selected.incidentId}.
                          </CardDescription>
                        </div>
                      </div>
                      <div className='hidden shrink-0 items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1.5 text-xs font-medium text-emerald-200 sm:flex'>
                        <span className='h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_0_4px_rgba(110,231,183,0.12)]' />
                        Live connection
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className='p-5 sm:p-6'>
                    <div className='mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-brand-cornflower/15 bg-brand-cornflower/[0.07] px-4 py-3'>
                      <div className='flex items-center gap-3'>
                        <div className='flex h-8 w-8 items-center justify-center rounded-full bg-white text-brand-purple shadow-sm'>
                          <Icons.fileText
                            className='h-4 w-4'
                            strokeWidth={1.7}
                          />
                        </div>
                        <div>
                          <p className='text-xs font-semibold text-primary'>
                            Review the decision package
                          </p>
                          <p className='text-xs text-muted-foreground'>
                            Your response is sent securely to Supervity.
                          </p>
                        </div>
                      </div>
                      <span className='rounded-full bg-white px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-brand-purple shadow-sm'>
                        Awaiting input
                      </span>
                    </div>
                    <div className='relative'>
                      <InsightOverlay
                        key={activeInsight?.id ?? selected.id}
                        insight={activeInsight}
                        isLoading={isInsightLoading}
                        error={insightError}
                        completedSteps={completedInsightSteps}
                        onToggleStep={toggleInsightStep}
                      />
                      {formError ? (
                        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 pr-40 text-sm text-destructive'>
                          {formError}
                        </div>
                      ) : isFormLoading || !reviewFormHtml ? (
                        <div className='flex h-72 items-center justify-center rounded-xl border border-border bg-muted/20'>
                          <Icons.loader
                            className='h-6 w-6 animate-spin text-brand-cornflower'
                            strokeWidth={1.5}
                          />
                        </div>
                      ) : (
                        <iframe
                          title={`Supervity review for ${selected.incidentId}`}
                          srcDoc={themeReviewFormHtml(reviewFormHtml)}
                          sandbox='allow-forms allow-scripts allow-popups'
                          className='h-[700px] w-full rounded-2xl border border-brand-cornflower/20 bg-brand-cornflower/[0.04] shadow-inner'
                        />
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader>
                  <div className='flex items-start justify-between gap-4'>
                    <div>
                      <CardTitle>Orchestrator audit trail</CardTitle>
                      <CardDescription>
                        Live Supervity execution history for this case
                        {auditRunCount
                          ? ` · ${auditRunCount} matched ${auditRunCount === 1 ? 'run' : 'runs'}`
                          : ''}
                      </CardDescription>
                    </div>
                    <Button
                      variant='ghost'
                      size='icon-sm'
                      onClick={() =>
                        selectedQueueId && void loadAudit(selectedQueueId)
                      }
                      disabled={isAuditLoading}
                      aria-label='Refresh orchestrator audit trail'
                    >
                      <Icons.refresh
                        className={cn(
                          'h-4 w-4',
                          isAuditLoading && 'animate-spin'
                        )}
                        strokeWidth={1.5}
                      />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  {auditError ? (
                    <div className='rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-700'>
                      {auditError}
                    </div>
                  ) : isAuditLoading && auditEvents.length === 0 ? (
                    <div className='flex justify-center py-12'>
                      <Icons.loader
                        className='h-6 w-6 animate-spin text-brand-cornflower'
                        strokeWidth={1.5}
                      />
                    </div>
                  ) : auditEvents.length === 0 ? (
                    <div className='rounded-xl border border-dashed border-border p-6 text-center'>
                      <Icons.network
                        className='mx-auto h-7 w-7 text-muted-foreground'
                        strokeWidth={1.5}
                      />
                      <p className='mt-3 text-sm font-medium text-foreground'>
                        No matching Supervity run found
                      </p>
                      <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                        Include this incident ID in the workflow inputs or
                        outputs, or store workflow_run_id inside the escalation
                        package.
                      </p>
                    </div>
                  ) : (
                    <div className='max-h-[520px] space-y-0 overflow-y-auto pr-2'>
                      {auditEvents.map((event, index) => {
                        const outputText =
                          event.output == null
                            ? ''
                            : typeof event.output === 'string'
                              ? event.output
                              : JSON.stringify(event.output, null, 2)
                        const timestamp = event.updatedAt ?? event.createdAt

                        return (
                          <div
                            key={event.id}
                            className='relative flex gap-3 pb-5'
                          >
                            {index < auditEvents.length - 1 && (
                              <span className='absolute bottom-0 left-[17px] top-9 w-px bg-border' />
                            )}
                            <span className='z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/20'>
                              {event.phase === 'workflow' ? (
                                <Icons.network
                                  className='h-4 w-4 text-brand-cornflower'
                                  strokeWidth={1.5}
                                />
                              ) : (
                                <Icons.bot
                                  className='h-4 w-4 text-brand-purple'
                                  strokeWidth={1.5}
                                />
                              )}
                            </span>
                            <div className='min-w-0 flex-1'>
                              <div className='flex flex-wrap items-center gap-2'>
                                <p className='text-sm font-medium text-foreground'>
                                  {event.stepName}
                                </p>
                                <span
                                  className={cn(
                                    'rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase',
                                    auditStatusClass[event.status] ??
                                      'bg-muted text-muted-foreground'
                                  )}
                                >
                                  {event.status.replaceAll('_', ' ')}
                                </span>
                                {event.attempt != null && (
                                  <span className='text-[10px] text-muted-foreground'>
                                    Attempt {event.attempt}
                                  </span>
                                )}
                              </div>
                              <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                                {event.message}
                              </p>
                              {outputText && (
                                <details className='mt-2 rounded-lg border border-border bg-muted/30 px-3 py-2'>
                                  <summary className='cursor-pointer text-[10px] font-semibold uppercase text-muted-foreground'>
                                    Step output
                                  </summary>
                                  <pre className='mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[10px] leading-5 text-foreground'>
                                    {outputText}
                                  </pre>
                                </details>
                              )}
                              <div className='mt-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[9px] text-muted-foreground'>
                                <span className='truncate' title={event.runId}>
                                  Run {event.runId}
                                </span>
                                {timestamp && (
                                  <span>
                                    {new Date(timestamp).toLocaleString()}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              {selected.source === 'local' && (
                <>
                  <div className='grid gap-6 lg:grid-cols-2'>
                    <Card>
                      <CardHeader>
                        <CardTitle>Candidate scores</CardTitle>
                        <CardDescription>
                          Alternatives evaluated by the operator fan-out.
                        </CardDescription>
                      </CardHeader>
                      <CardContent className='space-y-3'>
                        {selected.candidateScores.length ? (
                          selected.candidateScores.map((candidate) => (
                            <div
                              key={candidate.name}
                              className='rounded-xl border border-border bg-card/70 p-3'
                            >
                              <div className='flex items-center justify-between gap-3'>
                                <span className='text-sm font-medium text-foreground'>
                                  {candidate.name}
                                </span>
                                <span className='font-display font-semibold text-primary'>
                                  {candidate.score == null
                                    ? '—'
                                    : candidate.score.toFixed(1)}
                                </span>
                              </div>
                              {candidate.detail && (
                                <p className='mt-1 text-xs text-muted-foreground'>
                                  {candidate.detail}
                                </p>
                              )}
                            </div>
                          ))
                        ) : (
                          <p className='text-sm text-muted-foreground'>
                            No candidate scores were supplied.
                          </p>
                        )}
                      </CardContent>
                    </Card>

                    <Card>
                      <CardHeader>
                        <CardTitle>Contract & penalty</CardTitle>
                        <CardDescription>
                          Verbatim clause context for this decision.
                        </CardDescription>
                      </CardHeader>
                      <CardContent>
                        <div className='rounded-xl border border-border bg-muted/40 p-4'>
                          <p className='text-sm italic leading-6 text-foreground'>
                            {selected.clauseText
                              ? `“${selected.clauseText}”`
                              : 'No clause text was supplied.'}
                          </p>
                        </div>
                        <div className='mt-4 flex items-end justify-between gap-4'>
                          <div>
                            <p className='text-micro uppercase text-muted-foreground'>
                              Penalty exposure
                            </p>
                            <p className='font-display text-2xl font-semibold text-primary'>
                              {formatMoney(selected.penaltyAmount)}
                            </p>
                          </div>
                          {selected.penaltyType && (
                            <span className='rounded-full bg-accent/20 px-3 py-1 text-xs text-primary'>
                              {selected.penaltyType.replaceAll('_', ' ')}
                            </span>
                          )}
                        </div>
                      </CardContent>
                    </Card>
                  </div>

                  <Card>
                    <CardHeader>
                      <CardTitle>Ranked recovery options</CardTitle>
                      <CardDescription>
                        Compare the complete trade-off set before choosing.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className='space-y-3'>
                      {selected.options.length ? (
                        [...selected.options]
                          .sort((a, b) => a.rank - b.rank)
                          .map((option) => (
                            <button
                              type='button'
                              key={option.id}
                              onClick={() => setSelectedOption(option.id)}
                              className={cn(
                                'grid w-full gap-3 rounded-xl border p-4 text-left transition-colors sm:grid-cols-[40px_minmax(0,1fr)_auto]',
                                selectedOption === option.id
                                  ? 'border-brand-cornflower bg-accent/20'
                                  : 'border-border bg-card/70 hover:bg-accent/10'
                              )}
                            >
                              <span className='flex h-8 w-8 items-center justify-center rounded-full bg-primary font-display text-sm font-semibold text-primary-foreground'>
                                {option.rank}
                              </span>
                              <span>
                                <span className='flex flex-wrap items-center gap-2 font-medium text-foreground'>
                                  {option.title}
                                  {option.recommended && (
                                    <span className='rounded-full bg-brand-cornflower/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-primary'>
                                      Recommended
                                    </span>
                                  )}
                                </span>
                                {option.description && (
                                  <span className='mt-1 block text-xs text-muted-foreground'>
                                    {option.description}
                                  </span>
                                )}
                              </span>
                              <span className='text-right text-sm font-semibold text-primary'>
                                {option.cost != null
                                  ? formatMoney(option.cost)
                                  : option.score != null
                                    ? `${option.score.toFixed(1)} score`
                                    : '—'}
                              </span>
                            </button>
                          ))
                      ) : (
                        <p className='text-sm text-muted-foreground'>
                          No ranked recovery options were supplied.
                        </p>
                      )}
                    </CardContent>
                  </Card>

                  <Card id='workbench-decision-area' className='scroll-mt-6'>
                    <CardHeader>
                      <CardTitle>Commander decision</CardTitle>
                      <CardDescription>
                        Predicted choice:{' '}
                        {selected.predictedChoice ?? 'Not supplied'}
                        {selected.confidence != null
                          ? ` · ${Math.round(selected.confidence * (selected.confidence <= 1 ? 100 : 1))}% confidence`
                          : ''}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className='relative space-y-4 pt-16'>
                      <InsightOverlay
                        key={activeInsight?.id ?? selected.id}
                        insight={activeInsight}
                        isLoading={isInsightLoading}
                        error={insightError}
                        completedSteps={completedInsightSteps}
                        onToggleStep={toggleInsightStep}
                      />
                      <div className='grid gap-3 sm:grid-cols-3'>
                        {(['approve', 'modify', 'reject'] as Decision[]).map(
                          (value) => (
                            <Button
                              key={value}
                              variant={
                                decision === value
                                  ? value === 'approve'
                                    ? 'gradient'
                                    : value === 'reject'
                                      ? 'destructive'
                                      : 'default'
                                  : 'outline'
                              }
                              onClick={() => setDecision(value)}
                            >
                              {value === 'approve' ? (
                                <Icons.check
                                  className='h-4 w-4'
                                  strokeWidth={1.5}
                                />
                              ) : value === 'modify' ? (
                                <Icons.edit
                                  className='h-4 w-4'
                                  strokeWidth={1.5}
                                />
                              ) : (
                                <Icons.close
                                  className='h-4 w-4'
                                  strokeWidth={1.5}
                                />
                              )}
                              {value[0].toUpperCase() + value.slice(1)}
                            </Button>
                          )
                        )}
                      </div>
                      <textarea
                        value={notes}
                        onChange={(event) => setNotes(event.target.value)}
                        placeholder={
                          decision === 'modify'
                            ? 'Describe the required modification…'
                            : 'Add decision notes (optional)…'
                        }
                        className='min-h-28 w-full rounded-xl border border-input bg-card px-4 py-3 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                      />
                      <Button
                        variant='gradient'
                        size='lg'
                        className='w-full sm:w-auto'
                        disabled={
                          isResolving ||
                          (decision === 'modify' && !notes.trim())
                        }
                        onClick={() => void resolveItem()}
                      >
                        {isResolving ? (
                          <Icons.loader
                            className='h-4 w-4 animate-spin'
                            strokeWidth={1.5}
                          />
                        ) : (
                          <Icons.send className='h-4 w-4' strokeWidth={1.5} />
                        )}
                        Resolve exception
                      </Button>
                    </CardContent>
                  </Card>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </motion.div>
  )
}
