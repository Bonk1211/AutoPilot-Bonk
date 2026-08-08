'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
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

interface LiveInsight {
  id: string
  incidentId?: string
  reviewFormId?: string
  workflowRunId?: string
  category: string
  title: string
  description: string
  severity: string
  confidence?: number
  suggestedAction?: string
  actionType?: string
  reviewSteps: ReviewStep[]
  evidence: Record<string, unknown>
  createdAt?: string
}

interface ReviewStep {
  order: number
  title: string
  instruction: string
  reason?: string
  expectedOutcome?: string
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
const titleCase = (value: string) =>
  value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())

function collectInsights(
  payload: unknown
): Array<{ value: unknown; category?: string }> {
  if (Array.isArray(payload)) return payload.map((value) => ({ value }))
  const root = asRecord(payload)
  const direct = root.insights ?? root.items ?? root.data
  if (Array.isArray(direct)) return direct.map((value) => ({ value }))

  const nested = asRecord(direct)
  const source = Object.keys(nested).length ? nested : root
  return Object.entries(source).flatMap(([category, value]) =>
    Array.isArray(value) ? value.map((item) => ({ value: item, category })) : []
  )
}

function normaliseInsight(
  entry: { value: unknown; category?: string },
  index: number
): LiveInsight {
  const row = asRecord(entry.value)
  const evidence = asRecord(
    row.evidence ?? row.data ?? row.metrics ?? row.context
  )
  const category = asString(
    row.category ?? row.type ?? row.insight_type ?? entry.category,
    'observation'
  ).toLowerCase()
  return {
    id: asString(row.id ?? row.insight_id, `insight-${index}`),
    incidentId: asString(row.incident_id) || undefined,
    reviewFormId: asString(row.review_form_id) || undefined,
    workflowRunId: asString(row.workflow_run_id) || undefined,
    category,
    title: asString(row.title ?? row.headline ?? row.name, titleCase(category)),
    description: asString(
      row.description ?? row.observation ?? row.summary ?? row.message,
      'Generated observation'
    ),
    severity: asString(row.severity ?? row.priority, 'info').toLowerCase(),
    confidence: asNumber(row.confidence),
    suggestedAction:
      asString(row.suggested_action ?? row.recommendation ?? row.action) ||
      undefined,
    actionType: asString(row.action_type) || undefined,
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
      .sort((a, b) => a.order - b.order),
    evidence,
    createdAt:
      asString(row.created_at ?? row.generated_at ?? row.ts) || undefined,
  }
}

const severityStyle: Record<
  string,
  { badge: string; icon: typeof Icons.info }
> = {
  critical: {
    badge: 'bg-destructive/10 text-destructive',
    icon: Icons.alertCircle,
  },
  high: {
    badge: 'bg-destructive/10 text-destructive',
    icon: Icons.alertCircle,
  },
  warning: { badge: 'bg-amber-100 text-amber-700', icon: Icons.alertTriangle },
  medium: { badge: 'bg-amber-100 text-amber-700', icon: Icons.alertTriangle },
  low: { badge: 'bg-accent/20 text-primary', icon: Icons.info },
  info: { badge: 'bg-accent/20 text-primary', icon: Icons.lightbulb },
}

export default function AIInsightsPage() {
  const [insights, setInsights] = useState<LiveInsight[]>([])
  const [category, setCategory] = useState('all')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [generatedAt, setGeneratedAt] = useState<Date>()
  const [source, setSource] = useState('unknown')
  const [warning, setWarning] = useState<string>()
  const router = useRouter()

  const loadInsights = useCallback(async () => {
    setIsLoading(true)
    setError(undefined)
    setWarning(undefined)
    try {
      const payload = await apiClient.get<unknown>('/api/insights')
      const metadata = asRecord(payload)
      setInsights(collectInsights(payload).map(normaliseInsight))
      setSource(asString(metadata.source, 'unknown'))
      setWarning(asString(metadata.warning) || undefined)
      const serverGeneratedAt = asString(metadata.generated_at)
      setGeneratedAt(
        serverGeneratedAt ? new Date(serverGeneratedAt) : new Date()
      )
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load generated insights.'
      )
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadInsights()
  }, [loadInsights])

  const categories = useMemo(
    () => Array.from(new Set(insights.map((item) => item.category))).sort(),
    [insights]
  )
  const visibleInsights = useMemo(
    () =>
      category === 'all'
        ? insights
        : insights.filter((item) => item.category === category),
    [category, insights]
  )
  const criticalCount = insights.filter(
    (item) => item.severity === 'critical' || item.severity === 'high'
  ).length
  const warningCount = insights.filter(
    (item) => item.severity === 'warning' || item.severity === 'medium'
  ).length

  const followAction = (insight: LiveInsight) => {
    if (insight.actionType?.includes('policy')) router.push('/ai/policies')
    else router.push('/workbench')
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
            Stored human-review guidance
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            AI Insights
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Read orchestrator-generated insights and step-by-step review
            instructions stored in Supabase.
          </p>
        </div>
        <Button
          variant='gradient'
          onClick={() => void loadInsights()}
          disabled={isLoading}
        >
          <Icons.refresh
            className={cn('h-4 w-4', isLoading && 'animate-pulse')}
            strokeWidth={1.5}
          />
          Refresh insights
        </Button>
      </div>

      {error && (
        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          {error}
        </div>
      )}
      {warning && (
        <div className='rounded-xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm text-amber-700'>
          {warning}
        </div>
      )}

      <div className='grid gap-4 sm:grid-cols-3'>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Generated insights
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-primary'>
              {insights.length}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              {generatedAt
                ? `Refreshed ${generatedAt.toLocaleTimeString()}`
                : 'Awaiting backend'}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              {source === 'supabase'
                ? 'Supabase · orchestrator generated'
                : titleCase(source)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Critical attention
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-destructive'>
              {criticalCount}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              Immediate intervention candidates
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Review soon
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-amber-600'>
              {warningCount}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              Warnings from processed records
            </p>
          </CardContent>
        </Card>
      </div>

      <div className='flex flex-wrap gap-2'>
        {['all', ...categories].map((item) => (
          <button
            key={item}
            type='button'
            onClick={() => setCategory(item)}
            className={cn(
              'rounded-full border px-4 py-2 text-xs font-medium transition-colors',
              category === item
                ? 'border-brand-cornflower bg-brand-cornflower text-primary'
                : 'border-border bg-card/70 text-muted-foreground hover:text-foreground'
            )}
          >
            {item === 'all'
              ? `All (${insights.length})`
              : `${titleCase(item)} (${insights.filter((insight) => insight.category === item).length})`}
          </button>
        ))}
      </div>

      {isLoading && insights.length === 0 ? (
        <Card>
          <CardContent className='flex justify-center py-20'>
            <Icons.loader
              className='h-7 w-7 animate-spin text-brand-cornflower'
              strokeWidth={1.5}
            />
          </CardContent>
        </Card>
      ) : visibleInsights.length === 0 ? (
        <Card>
          <CardContent className='flex flex-col items-center py-20 text-center'>
            <div className='mb-4 rounded-2xl bg-accent/20 p-4'>
              <Icons.lightbulb
                className='h-8 w-8 text-brand-cornflower'
                strokeWidth={1.5}
              />
            </div>
            <h2 className='font-display text-xl font-semibold text-primary'>
              No generated insights
            </h2>
            <p className='mt-2 text-sm text-muted-foreground'>
              No active insight records are stored in Supabase yet. Configure
              the orchestrator to write into the ai_insights table.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className='grid gap-5 lg:grid-cols-2'>
          {visibleInsights.map((insight) => {
            const style = severityStyle[insight.severity] ?? severityStyle.info
            const Icon = style.icon
            return (
              <Card key={insight.id} className='overflow-hidden'>
                <CardHeader>
                  <div className='flex items-start justify-between gap-4'>
                    <div className='rounded-xl bg-accent/20 p-3'>
                      <Icon
                        className='h-5 w-5 text-brand-cornflower'
                        strokeWidth={1.5}
                      />
                    </div>
                    <div className='flex flex-wrap justify-end gap-2'>
                      <span className='rounded-full bg-muted px-2.5 py-1 text-[10px] font-semibold uppercase text-muted-foreground'>
                        {titleCase(insight.category)}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase',
                          style.badge
                        )}
                      >
                        {insight.severity}
                      </span>
                    </div>
                  </div>
                  <CardTitle className='pt-3'>{insight.title}</CardTitle>
                  <CardDescription className='text-sm leading-6'>
                    {insight.description}
                  </CardDescription>
                </CardHeader>
                <CardContent className='space-y-4'>
                  {insight.reviewSteps.length > 0 && (
                    <div className='rounded-xl border border-border bg-muted/20 p-4'>
                      <p className='text-micro uppercase text-muted-foreground'>
                        Human review steps
                      </p>
                      <ol className='mt-4 space-y-4'>
                        {insight.reviewSteps.map((step) => (
                          <li
                            key={`${insight.id}-step-${step.order}`}
                            className='flex gap-3'
                          >
                            <span className='flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary font-display text-xs font-semibold text-primary-foreground'>
                              {step.order}
                            </span>
                            <div className='min-w-0'>
                              <p className='text-sm font-semibold text-foreground'>
                                {step.title}
                              </p>
                              <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                                {step.instruction}
                              </p>
                              {step.reason && (
                                <p className='mt-1 text-[11px] leading-5 text-muted-foreground'>
                                  Why: {step.reason}
                                </p>
                              )}
                              {step.expectedOutcome && (
                                <p className='mt-1 text-[11px] font-medium leading-5 text-primary'>
                                  Expected: {step.expectedOutcome}
                                </p>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {Object.keys(insight.evidence).length > 0 && (
                    <div className='flex flex-wrap gap-2'>
                      {Object.entries(insight.evidence)
                        .slice(0, 5)
                        .map(([key, value]) => (
                          <div
                            key={key}
                            className='rounded-xl border border-border bg-muted/30 px-3 py-2'
                          >
                            <p className='text-[10px] uppercase text-muted-foreground'>
                              {titleCase(key)}
                            </p>
                            <p className='mt-1 max-w-48 truncate text-sm font-medium text-foreground'>
                              {Array.isArray(value)
                                ? value.join(', ')
                                : typeof value === 'object'
                                  ? JSON.stringify(value)
                                  : String(value)}
                            </p>
                          </div>
                        ))}
                    </div>
                  )}
                  <div className='flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between'>
                    <div className='text-xs text-muted-foreground'>
                      {insight.incidentId && (
                        <span>Case {insight.incidentId}</span>
                      )}
                      {insight.confidence != null && (
                        <span>
                          {insight.incidentId ? ' · ' : ''}
                          {Math.round(
                            insight.confidence *
                              (insight.confidence <= 1 ? 100 : 1)
                          )}
                          % confidence
                        </span>
                      )}
                      {insight.createdAt && (
                        <span>
                          {insight.incidentId || insight.confidence != null
                            ? ' · '
                            : ''}
                          {new Date(insight.createdAt).toLocaleString()}
                        </span>
                      )}
                      {insight.workflowRunId && (
                        <span title={insight.workflowRunId}>
                          {' · '}Run {insight.workflowRunId.slice(0, 8)}
                        </span>
                      )}
                    </div>
                    {insight.suggestedAction && (
                      <Button
                        variant='gradient'
                        size='sm'
                        onClick={() => followAction(insight)}
                      >
                        <Icons.arrowRight
                          className='h-4 w-4'
                          strokeWidth={1.5}
                        />
                        {insight.suggestedAction}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </motion.div>
  )
}
