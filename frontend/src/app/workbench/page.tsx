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

const severityClass: Record<string, string> = {
  critical: 'bg-destructive/10 text-destructive',
  high: 'bg-destructive/10 text-destructive',
  warning: 'bg-amber-100 text-amber-700',
  medium: 'bg-amber-100 text-amber-700',
  low: 'bg-accent/20 text-primary',
}

const formatMoney = (value?: number) =>
  value == null
    ? 'Not supplied'
    : new Intl.NumberFormat('en-MY', {
        style: 'currency',
        currency: 'MYR',
        maximumFractionDigits: 0,
      }).format(value)

export default function WorkbenchPage() {
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [decision, setDecision] = useState<Decision>('approve')
  const [selectedOption, setSelectedOption] = useState('')
  const [notes, setNotes] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isResolving, setIsResolving] = useState(false)
  const [error, setError] = useState<string>()
  const [success, setSuccess] = useState<string>()

  const loadQueue = useCallback(async () => {
    setIsLoading(true)
    setError(undefined)
    try {
      const payload = await apiClient.get<unknown>('/api/workbench/queue')
      const nextQueue = unwrapList(payload).map(normaliseQueueItem)
      setQueue(nextQueue)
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
        <div className='grid gap-6 xl:grid-cols-[340px_minmax(0,1fr)]'>
          <Card className='h-fit'>
            <CardHeader>
              <CardTitle>Awaiting review</CardTitle>
              <CardDescription>
                {queue.length} open decision{queue.length === 1 ? '' : 's'}
              </CardDescription>
            </CardHeader>
            <CardContent className='space-y-2'>
              {queue.map((item) => (
                <button
                  key={item.id}
                  type='button'
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    'w-full rounded-xl border p-4 text-left transition-colors',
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
                </button>
              ))}
            </CardContent>
          </Card>

          {selected && (
            <div className='space-y-6'>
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

              <Card>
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
                <CardContent className='space-y-4'>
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
                            <Icons.edit className='h-4 w-4' strokeWidth={1.5} />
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
                      isResolving || (decision === 'modify' && !notes.trim())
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
            </div>
          )}
        </div>
      )}
    </motion.div>
  )
}
