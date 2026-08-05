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

interface PolicyRow {
  id: string
  key: string
  name: string
  description: string
  category: string
  value: unknown
  active: boolean
  updatedAt?: string
}

interface EvaluationRow {
  id: string
  policyKey: string
  incidentId?: string
  outcome: string
  inputs: unknown
  createdAt?: string
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const asString = (value: unknown, fallback = '') =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const unwrap = (payload: unknown, keys: string[]): unknown[] => {
  if (Array.isArray(payload)) return payload
  const record = asRecord(payload)
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key]
    const keyedRows = asRecord(record[key])
    if (Object.keys(keyedRows).length) {
      return Object.entries(keyedRows).map(([rowKey, rowValue]) => {
        const row = asRecord(rowValue)
        return Object.keys(row).length
          ? { key: rowKey, ...row }
          : { key: rowKey, value: rowValue }
      })
    }
  }
  return []
}

const titleCase = (value: string) =>
  value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())

function normalisePolicy(value: unknown, index: number): PolicyRow {
  const row = asRecord(value)
  const key = asString(row.key ?? row.config_key ?? row.name, `policy-${index}`)
  let policyValue = row.value ?? row.config_value ?? row.settings
  if (typeof policyValue === 'string') {
    try {
      policyValue = JSON.parse(policyValue)
    } catch {
      // Scalar strings are valid config values.
    }
  }
  return {
    id: asString(row.id ?? key),
    key,
    name: asString(row.display_name ?? row.title, titleCase(key)),
    description: asString(
      row.description,
      'Runtime guardrail used by the procurement orchestrator.'
    ),
    category: asString(row.category ?? row.group, 'governance'),
    value: policyValue,
    active:
      row.is_active == null && row.active == null
        ? true
        : Boolean(row.is_active ?? row.active),
    updatedAt: asString(row.updated_at) || undefined,
  }
}

function normaliseEvaluation(value: unknown, index: number): EvaluationRow {
  const row = asRecord(value)
  return {
    id: asString(row.id, `evaluation-${index}`),
    policyKey: asString(row.policy_key ?? row.key, 'Unknown policy'),
    incidentId: asString(row.incident_id) || undefined,
    outcome: asString(row.outcome ?? row.result, 'evaluated'),
    inputs: row.inputs ?? row.context ?? {},
    createdAt:
      asString(row.ts ?? row.created_at ?? row.evaluated_at) || undefined,
  }
}

const serialiseValue = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2)

function parseValue(value: string, original: unknown): unknown {
  const trimmed = value.trim()
  if (typeof original === 'string') return value
  if (typeof original === 'number') {
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) throw new Error('Enter a valid number.')
    return parsed
  }
  if (typeof original === 'boolean') {
    if (trimmed !== 'true' && trimmed !== 'false')
      throw new Error('Enter true or false.')
    return trimmed === 'true'
  }
  try {
    return JSON.parse(trimmed)
  } catch {
    throw new Error('Enter valid JSON for this structured policy.')
  }
}

function valueSummary(value: unknown) {
  if (value == null) return 'Not configured'
  if (typeof value === 'object') {
    const entries = Object.entries(asRecord(value))
    return entries.length
      ? entries
          .slice(0, 3)
          .map(([key, item]) => `${titleCase(key)}: ${String(item)}`)
          .join(' · ')
      : 'Empty configuration'
  }
  return String(value)
}

export default function AIPoliciesPage() {
  const [activeTab, setActiveTab] = useState<'policies' | 'evaluations'>(
    'policies'
  )
  const [policies, setPolicies] = useState<PolicyRow[]>([])
  const [evaluations, setEvaluations] = useState<EvaluationRow[]>([])
  const [editing, setEditing] = useState<PolicyRow>()
  const [draftValue, setDraftValue] = useState('')
  const [draftActive, setDraftActive] = useState(true)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()

  const loadData = useCallback(async () => {
    setIsLoading(true)
    setError(undefined)
    try {
      const [policyPayload, evaluationPayload] = await Promise.all([
        apiClient.get<unknown>('/api/policies'),
        apiClient.get<unknown>('/api/policies/evaluations'),
      ])
      setPolicies(
        unwrap(policyPayload, ['policies', 'items', 'data', 'config']).map(
          normalisePolicy
        )
      )
      setEvaluations(
        unwrap(evaluationPayload, ['evaluations', 'items', 'data']).map(
          normaliseEvaluation
        )
      )
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load policy data.'
      )
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const openEditor = (policy: PolicyRow) => {
    setEditing(policy)
    setDraftValue(serialiseValue(policy.value))
    setDraftActive(policy.active)
    setError(undefined)
    setNotice(undefined)
  }

  const savePolicy = async () => {
    if (!editing) return
    setIsSaving(true)
    setError(undefined)
    try {
      const parsedValue = parseValue(draftValue, editing.value)
      await apiClient.put('/api/policies', {
        id: editing.id,
        key: editing.key,
        value: parsedValue,
        is_active: draftActive,
      })
      setNotice(
        `${editing.name} is live. Future evaluations will use the updated value.`
      )
      setEditing(undefined)
      await loadData()
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to update the policy.'
      )
    } finally {
      setIsSaving(false)
    }
  }

  const activeCount = useMemo(
    () => policies.filter((policy) => policy.active).length,
    [policies]
  )
  const outcomeCounts = useMemo(
    () =>
      evaluations.reduce<Record<string, number>>((counts, evaluation) => {
        counts[evaluation.outcome] = (counts[evaluation.outcome] ?? 0) + 1
        return counts
      }, {}),
    [evaluations]
  )

  return (
    <motion.div
      className='space-y-6'
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <div className='flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between'>
        <div>
          <p className='text-micro uppercase text-brand-cornflower'>
            Runtime governance
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            AI Policies
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Edit the config rows that control escalation, clause blocks,
            customer priority, and resource contention.
          </p>
        </div>
        <Button
          variant='gradient'
          onClick={() => void loadData()}
          disabled={isLoading}
        >
          <Icons.refresh
            className={cn('h-4 w-4', isLoading && 'animate-spin')}
            strokeWidth={1.5}
          />
          Refresh policies
        </Button>
      </div>

      {error && (
        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          {error}
        </div>
      )}
      {notice && (
        <div className='rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm text-emerald-700'>
          {notice}
        </div>
      )}

      <div className='inline-flex rounded-xl border border-border bg-card/70 p-1 backdrop-blur-sm'>
        {(['policies', 'evaluations'] as const).map((tab) => (
          <button
            key={tab}
            type='button'
            onClick={() => setActiveTab(tab)}
            className={cn(
              'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors',
              activeTab === tab
                ? 'bg-brand-cornflower text-primary shadow-soft'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {tab === 'policies' ? (
              <Icons.shield className='h-4 w-4' strokeWidth={1.5} />
            ) : (
              <Icons.activity className='h-4 w-4' strokeWidth={1.5} />
            )}
            {tab === 'policies' ? 'Active rules' : 'Evaluation log'}
          </button>
        ))}
      </div>

      {isLoading && policies.length === 0 ? (
        <Card>
          <CardContent className='flex justify-center py-20'>
            <Icons.loader
              className='h-7 w-7 animate-spin text-brand-cornflower'
              strokeWidth={1.5}
            />
          </CardContent>
        </Card>
      ) : activeTab === 'policies' ? (
        <>
          <div className='grid gap-4 sm:grid-cols-3'>
            <Card>
              <CardContent className='pt-6'>
                <p className='text-micro uppercase text-muted-foreground'>
                  Config rules
                </p>
                <p className='mt-2 font-display text-3xl font-semibold text-primary'>
                  {policies.length}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className='pt-6'>
                <p className='text-micro uppercase text-muted-foreground'>
                  Active now
                </p>
                <p className='mt-2 font-display text-3xl font-semibold text-emerald-600'>
                  {activeCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className='pt-6'>
                <p className='text-micro uppercase text-muted-foreground'>
                  Logged evaluations
                </p>
                <p className='mt-2 font-display text-3xl font-semibold text-primary'>
                  {evaluations.length}
                </p>
              </CardContent>
            </Card>
          </div>

          {policies.length === 0 ? (
            <Card>
              <CardContent className='py-16 text-center text-sm text-muted-foreground'>
                No config-backed policies were returned by the API.
              </CardContent>
            </Card>
          ) : (
            <div className='grid gap-5 md:grid-cols-2 xl:grid-cols-3'>
              {policies.map((policy) => (
                <Card
                  key={policy.id}
                  className={cn(
                    'relative overflow-hidden',
                    !policy.active && 'opacity-70'
                  )}
                >
                  <CardHeader>
                    <div className='flex items-start justify-between gap-3'>
                      <div className='rounded-xl bg-accent/20 p-2.5'>
                        <Icons.shield
                          className='h-5 w-5 text-brand-cornflower'
                          strokeWidth={1.5}
                        />
                      </div>
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase',
                          policy.active
                            ? 'bg-emerald-500/10 text-emerald-700'
                            : 'bg-muted text-muted-foreground'
                        )}
                      >
                        {policy.active ? 'Active' : 'Paused'}
                      </span>
                    </div>
                    <CardTitle className='pt-3'>{policy.name}</CardTitle>
                    <CardDescription>{policy.description}</CardDescription>
                  </CardHeader>
                  <CardContent className='space-y-4'>
                    <div className='rounded-xl border border-border bg-muted/30 p-3'>
                      <p className='text-micro uppercase text-muted-foreground'>
                        Current value
                      </p>
                      <p className='mt-2 break-words text-sm font-medium leading-6 text-foreground'>
                        {valueSummary(policy.value)}
                      </p>
                    </div>
                    <div className='flex items-center justify-between gap-3 text-xs text-muted-foreground'>
                      <span>{titleCase(policy.category)}</span>
                      <span>
                        {policy.updatedAt
                          ? `Updated ${new Date(policy.updatedAt).toLocaleDateString()}`
                          : policy.key}
                      </span>
                    </div>
                    <Button
                      variant='gradient'
                      className='w-full'
                      onClick={() => openEditor(policy)}
                    >
                      <Icons.edit className='h-4 w-4' strokeWidth={1.5} />
                      Edit live rule
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Policy evaluation log</CardTitle>
            <CardDescription>
              Every gate and arbiter decision, with its inputs and outcome.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {evaluations.length === 0 ? (
              <div className='py-12 text-center text-sm text-muted-foreground'>
                No policy evaluations have been logged yet.
              </div>
            ) : (
              <div className='overflow-x-auto'>
                <table className='w-full min-w-[720px] text-left text-sm'>
                  <thead className='border-b border-border text-micro uppercase text-muted-foreground'>
                    <tr>
                      <th className='px-3 py-3'>Policy</th>
                      <th className='px-3 py-3'>Incident</th>
                      <th className='px-3 py-3'>Outcome</th>
                      <th className='px-3 py-3'>Inputs</th>
                      <th className='px-3 py-3'>Evaluated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {evaluations.map((evaluation) => (
                      <tr
                        key={evaluation.id}
                        className='border-b border-border/60 align-top'
                      >
                        <td className='px-3 py-4 font-medium text-primary'>
                          {titleCase(evaluation.policyKey)}
                        </td>
                        <td className='px-3 py-4 text-muted-foreground'>
                          {evaluation.incidentId ?? '—'}
                        </td>
                        <td className='px-3 py-4'>
                          <span className='rounded-full bg-accent/20 px-2.5 py-1 text-xs font-medium text-primary'>
                            {titleCase(evaluation.outcome)}
                          </span>
                        </td>
                        <td className='max-w-xs px-3 py-4'>
                          <pre className='whitespace-pre-wrap break-words font-sans text-xs text-muted-foreground'>
                            {typeof evaluation.inputs === 'string'
                              ? evaluation.inputs
                              : JSON.stringify(evaluation.inputs, null, 2)}
                          </pre>
                        </td>
                        <td className='px-3 py-4 text-muted-foreground'>
                          {evaluation.createdAt
                            ? new Date(evaluation.createdAt).toLocaleString()
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {Object.keys(outcomeCounts).length > 0 && (
              <div className='mt-5 flex flex-wrap gap-2 border-t border-border pt-5'>
                {Object.entries(outcomeCounts).map(([outcome, count]) => (
                  <span
                    key={outcome}
                    className='rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground'
                  >
                    {titleCase(outcome)} · {count}
                  </span>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {editing && (
        <div
          className='fixed inset-0 z-modal flex items-center justify-center bg-primary/40 p-4 backdrop-blur-sm'
          role='presentation'
          onMouseDown={(event) =>
            event.target === event.currentTarget && setEditing(undefined)
          }
        >
          <Card
            className='w-full max-w-2xl'
            role='dialog'
            aria-modal='true'
            aria-labelledby='edit-policy-title'
          >
            <CardHeader>
              <div className='flex items-start justify-between gap-4'>
                <div>
                  <CardTitle id='edit-policy-title'>
                    Edit {editing.name}
                  </CardTitle>
                  <CardDescription className='mt-2'>
                    Changes apply to live orchestrator behaviour after saving.
                  </CardDescription>
                </div>
                <Button
                  variant='ghost'
                  size='icon'
                  onClick={() => setEditing(undefined)}
                  aria-label='Close editor'
                >
                  <Icons.close className='h-5 w-5' strokeWidth={1.5} />
                </Button>
              </div>
            </CardHeader>
            <CardContent className='space-y-5'>
              <div>
                <label
                  htmlFor='policy-value'
                  className='text-sm font-medium text-foreground'
                >
                  Policy value
                </label>
                <textarea
                  id='policy-value'
                  value={draftValue}
                  onChange={(event) => setDraftValue(event.target.value)}
                  className='mt-2 min-h-44 w-full rounded-xl border border-input bg-card px-4 py-3 font-mono text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                />
                <p className='mt-2 text-xs text-muted-foreground'>
                  Structured values must remain valid JSON. Numeric thresholds
                  accept numbers only.
                </p>
              </div>
              <label className='flex items-center justify-between rounded-xl border border-border bg-muted/30 p-4'>
                <span>
                  <span className='block text-sm font-medium text-foreground'>
                    Policy active
                  </span>
                  <span className='block text-xs text-muted-foreground'>
                    Inactive policies are skipped at runtime.
                  </span>
                </span>
                <input
                  type='checkbox'
                  checked={draftActive}
                  onChange={(event) => setDraftActive(event.target.checked)}
                  className='h-5 w-5 accent-brand-cornflower'
                />
              </label>
              <div className='flex justify-end gap-3'>
                <Button variant='ghost' onClick={() => setEditing(undefined)}>
                  Cancel
                </Button>
                <Button
                  variant='gradient'
                  disabled={isSaving}
                  onClick={() => void savePolicy()}
                >
                  {isSaving ? (
                    <Icons.loader
                      className='h-4 w-4 animate-spin'
                      strokeWidth={1.5}
                    />
                  ) : (
                    <Icons.check className='h-4 w-4' strokeWidth={1.5} />
                  )}
                  Save & activate
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </motion.div>
  )
}
