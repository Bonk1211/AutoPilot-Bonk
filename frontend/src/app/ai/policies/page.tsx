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

type PolicyValueType = 'number' | 'boolean' | 'text' | 'structured' | 'empty'
type PolicySort =
  | 'name-asc'
  | 'key-asc'
  | 'value-asc'
  | 'updated-desc'
  | 'active-first'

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

const serialiseInlineValue = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value)

function policyValueType(value: unknown): PolicyValueType {
  if (value == null) return 'empty'
  if (Array.isArray(value) || typeof value === 'object') return 'structured'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return 'text'
}

const valueTypeLabel: Record<PolicyValueType, string> = {
  number: 'Number',
  boolean: 'Boolean',
  text: 'Text',
  structured: 'Structured JSON',
  empty: 'Empty',
}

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

export default function AIPoliciesPage() {
  const [activeTab, setActiveTab] = useState<'policies' | 'evaluations'>(
    'policies'
  )
  const [policies, setPolicies] = useState<PolicyRow[]>([])
  const [evaluations, setEvaluations] = useState<EvaluationRow[]>([])
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>(
    'all'
  )
  const [valueTypeFilter, setValueTypeFilter] = useState<
    'all' | PolicyValueType
  >('all')
  const [sortOrder, setSortOrder] = useState<PolicySort>('name-asc')
  const [editing, setEditing] = useState<PolicyRow>()
  const [draftValue, setDraftValue] = useState('')
  const [draftActive, setDraftActive] = useState(true)
  const [inlineDrafts, setInlineDrafts] = useState<Record<string, string>>({})
  const [inlineSavingId, setInlineSavingId] = useState<string>()
  const [inlineErrors, setInlineErrors] = useState<Record<string, string>>({})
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
    setDraftValue(inlineDrafts[policy.id] ?? serialiseValue(policy.value))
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
      setInlineDrafts((current) => {
        const next = { ...current }
        delete next[editing.id]
        return next
      })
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

  const resetInlineValue = (policyId: string) => {
    setInlineDrafts((current) => {
      const next = { ...current }
      delete next[policyId]
      return next
    })
    setInlineErrors((current) => {
      const next = { ...current }
      delete next[policyId]
      return next
    })
  }

  const saveInlineValue = async (policy: PolicyRow) => {
    const draft =
      inlineDrafts[policy.id] ?? serialiseInlineValue(policy.value) ?? ''
    if (draft === serialiseInlineValue(policy.value)) return

    setInlineSavingId(policy.id)
    setInlineErrors((current) => {
      const next = { ...current }
      delete next[policy.id]
      return next
    })
    setNotice(undefined)

    try {
      const parsedValue = parseValue(draft, policy.value)
      await apiClient.put('/api/policies', {
        id: policy.id,
        key: policy.key,
        value: parsedValue,
      })
      setPolicies((current) =>
        current.map((item) =>
          item.id === policy.id
            ? {
                ...item,
                value: parsedValue,
                updatedAt: new Date().toISOString(),
              }
            : item
        )
      )
      resetInlineValue(policy.id)
      setNotice(`${policy.name} value updated successfully.`)
    } catch (requestError) {
      setInlineErrors((current) => ({
        ...current,
        [policy.id]:
          requestError instanceof Error
            ? requestError.message
            : 'Unable to update this value.',
      }))
    } finally {
      setInlineSavingId(undefined)
    }
  }

  const activeCount = useMemo(
    () => policies.filter((policy) => policy.active).length,
    [policies]
  )
  const categories = useMemo(
    () => Array.from(new Set(policies.map((policy) => policy.category))).sort(),
    [policies]
  )
  const availableValueTypes = useMemo(
    () =>
      Array.from(
        new Set(policies.map((policy) => policyValueType(policy.value)))
      ).sort(),
    [policies]
  )
  const visiblePolicies = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = policies.filter((policy) => {
      if (categoryFilter !== 'all' && policy.category !== categoryFilter)
        return false
      if (statusFilter === 'active' && !policy.active) return false
      if (statusFilter === 'paused' && policy.active) return false
      if (
        valueTypeFilter !== 'all' &&
        policyValueType(policy.value) !== valueTypeFilter
      )
        return false
      if (!needle) return true

      const searchableValue =
        inlineDrafts[policy.id] ?? serialiseInlineValue(policy.value) ?? ''
      return `${policy.name} ${policy.key} ${policy.description} ${policy.category} ${searchableValue}`
        .toLowerCase()
        .includes(needle)
    })

    return [...filtered].sort((left, right) => {
      if (sortOrder === 'key-asc') return left.key.localeCompare(right.key)
      if (sortOrder === 'value-asc') {
        return (serialiseInlineValue(left.value) ?? '').localeCompare(
          serialiseInlineValue(right.value) ?? '',
          undefined,
          { numeric: true }
        )
      }
      if (sortOrder === 'updated-desc') {
        const leftTime = left.updatedAt ? new Date(left.updatedAt).getTime() : 0
        const rightTime = right.updatedAt
          ? new Date(right.updatedAt).getTime()
          : 0
        return rightTime - leftTime || left.name.localeCompare(right.name)
      }
      if (sortOrder === 'active-first') {
        return (
          Number(right.active) - Number(left.active) ||
          left.name.localeCompare(right.name)
        )
      }
      return left.name.localeCompare(right.name)
    })
  }, [
    policies,
    query,
    categoryFilter,
    statusFilter,
    valueTypeFilter,
    sortOrder,
    inlineDrafts,
  ])
  const hasActiveFilters =
    query.trim().length > 0 ||
    categoryFilter !== 'all' ||
    statusFilter !== 'all' ||
    valueTypeFilter !== 'all' ||
    sortOrder !== 'name-asc'

  const clearFilters = () => {
    setQuery('')
    setCategoryFilter('all')
    setStatusFilter('all')
    setValueTypeFilter('all')
    setSortOrder('name-asc')
  }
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

          {policies.length > 0 && (
            <Card>
              <CardHeader className='pb-4'>
                <div className='flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'>
                  <div>
                    <CardTitle className='text-base'>Find a rule</CardTitle>
                    <CardDescription>
                      Filter by rule metadata or search inside the live value.
                    </CardDescription>
                  </div>
                  <div className='flex items-center gap-3'>
                    <span className='whitespace-nowrap text-xs text-muted-foreground'>
                      {visiblePolicies.length} of {policies.length} rules
                    </span>
                    <Button
                      variant='ghost'
                      size='sm'
                      onClick={clearFilters}
                      disabled={!hasActiveFilters}
                    >
                      <Icons.close className='h-4 w-4' strokeWidth={1.5} />
                      Clear
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className='space-y-4'>
                <div className='relative'>
                  <Icons.search
                    className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
                    strokeWidth={1.5}
                  />
                  <input
                    type='search'
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder='Search name, key, description, area, or live value'
                    aria-label='Search policies'
                    className='w-full rounded-xl border border-input bg-card py-2.5 pl-10 pr-4 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                  />
                </div>
                <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-4'>
                  <label className='space-y-1.5'>
                    <span className='text-micro uppercase text-muted-foreground'>
                      Status
                    </span>
                    <select
                      value={statusFilter}
                      onChange={(event) =>
                        setStatusFilter(
                          event.target.value as 'all' | 'active' | 'paused'
                        )
                      }
                      className='h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                    >
                      <option value='all'>Any status</option>
                      <option value='active'>Active only</option>
                      <option value='paused'>Paused only</option>
                    </select>
                  </label>
                  <label className='space-y-1.5'>
                    <span className='text-micro uppercase text-muted-foreground'>
                      Area
                    </span>
                    <select
                      value={categoryFilter}
                      onChange={(event) =>
                        setCategoryFilter(event.target.value)
                      }
                      className='h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                    >
                      <option value='all'>All areas</option>
                      {categories.map((category) => (
                        <option key={category} value={category}>
                          {titleCase(category)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className='space-y-1.5'>
                    <span className='text-micro uppercase text-muted-foreground'>
                      Value type
                    </span>
                    <select
                      value={valueTypeFilter}
                      onChange={(event) =>
                        setValueTypeFilter(
                          event.target.value as 'all' | PolicyValueType
                        )
                      }
                      className='h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                    >
                      <option value='all'>Any value type</option>
                      {availableValueTypes.map((valueType) => (
                        <option key={valueType} value={valueType}>
                          {valueTypeLabel[valueType]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className='space-y-1.5'>
                    <span className='text-micro uppercase text-muted-foreground'>
                      Sort by
                    </span>
                    <select
                      value={sortOrder}
                      onChange={(event) =>
                        setSortOrder(event.target.value as PolicySort)
                      }
                      className='h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                    >
                      <option value='name-asc'>Rule name A–Z</option>
                      <option value='key-asc'>Policy key A–Z</option>
                      <option value='value-asc'>Live value</option>
                      <option value='updated-desc'>Recently updated</option>
                      <option value='active-first'>Active first</option>
                    </select>
                  </label>
                </div>
              </CardContent>
            </Card>
          )}

          {visiblePolicies.length === 0 ? (
            <Card>
              <CardContent className='py-16 text-center text-sm text-muted-foreground'>
                {policies.length === 0
                  ? 'No config-backed policies were returned by the API.'
                  : 'No policies match this filter.'}
              </CardContent>
            </Card>
          ) : (
            <div className='overflow-hidden rounded-2xl border border-border bg-card shadow-soft'>
              <div className='hidden grid-cols-[minmax(260px,1.1fr)_minmax(280px,1fr)_auto] items-center gap-5 border-b border-border bg-muted/40 px-5 py-3 text-micro uppercase text-muted-foreground lg:grid'>
                <span>Policy</span>
                <span>Live value</span>
                <span className='text-right'>Details</span>
              </div>
              <div className='divide-y divide-border'>
                {visiblePolicies.map((policy) => {
                  const liveValue = serialiseInlineValue(policy.value) ?? ''
                  const inlineValue = inlineDrafts[policy.id] ?? liveValue
                  const isDirty = inlineValue !== liveValue
                  const isInlineSaving = inlineSavingId === policy.id

                  return (
                    <div
                      key={policy.id}
                      className={cn(
                        'grid gap-4 px-5 py-4 transition-colors hover:bg-muted/20 lg:grid-cols-[minmax(260px,1.1fr)_minmax(280px,1fr)_auto] lg:items-center lg:gap-5',
                        !policy.active && 'bg-muted/20'
                      )}
                    >
                      <div className='flex min-w-0 items-start gap-3'>
                        <span className='flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/20'>
                          <Icons.shield
                            className='h-5 w-5 text-brand-cornflower'
                            strokeWidth={1.5}
                          />
                        </span>
                        <div className='min-w-0'>
                          <div className='flex flex-wrap items-center gap-2'>
                            <p className='truncate text-sm font-semibold text-foreground'>
                              {policy.name}
                            </p>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase',
                                policy.active
                                  ? 'bg-emerald-500/10 text-emerald-700'
                                  : 'bg-muted text-muted-foreground'
                              )}
                            >
                              {policy.active ? 'Active' : 'Paused'}
                            </span>
                            <span className='rounded-full bg-accent/15 px-2 py-0.5 text-[9px] font-medium text-primary'>
                              {titleCase(policy.category)}
                            </span>
                            <span className='rounded-full bg-muted px-2 py-0.5 text-[9px] font-medium text-muted-foreground'>
                              {valueTypeLabel[policyValueType(policy.value)]}
                            </span>
                          </div>
                          <p className='mt-1 line-clamp-1 text-xs text-muted-foreground'>
                            {policy.description}
                          </p>
                          <p className='mt-1 truncate font-mono text-[10px] text-muted-foreground/80'>
                            {policy.key}
                          </p>
                        </div>
                      </div>

                      <div className='min-w-0'>
                        <label
                          htmlFor={`inline-policy-${policy.id}`}
                          className='mb-1.5 block text-micro uppercase text-muted-foreground lg:hidden'
                        >
                          Live value
                        </label>
                        <div className='flex items-center gap-2'>
                          <input
                            id={`inline-policy-${policy.id}`}
                            value={inlineValue}
                            onChange={(event) =>
                              setInlineDrafts((current) => ({
                                ...current,
                                [policy.id]: event.target.value,
                              }))
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && isDirty) {
                                event.preventDefault()
                                void saveInlineValue(policy)
                              }
                              if (event.key === 'Escape') {
                                resetInlineValue(policy.id)
                              }
                            }}
                            aria-invalid={Boolean(inlineErrors[policy.id])}
                            className={cn(
                              'h-10 min-w-0 flex-1 rounded-xl border bg-background px-3 font-mono text-sm outline-none transition-colors focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20',
                              inlineErrors[policy.id]
                                ? 'border-destructive'
                                : isDirty
                                  ? 'border-brand-cornflower'
                                  : 'border-input'
                            )}
                          />
                          {isDirty && (
                            <Button
                              variant='ghost'
                              size='icon-sm'
                              onClick={() => resetInlineValue(policy.id)}
                              disabled={isInlineSaving}
                              aria-label={`Reset ${policy.name} value`}
                            >
                              <Icons.close
                                className='h-4 w-4'
                                strokeWidth={1.5}
                              />
                            </Button>
                          )}
                          <Button
                            variant={isDirty ? 'gradient' : 'outline'}
                            size='sm'
                            onClick={() => void saveInlineValue(policy)}
                            disabled={!isDirty || isInlineSaving}
                          >
                            {isInlineSaving ? (
                              <Icons.loader
                                className='h-4 w-4 animate-spin'
                                strokeWidth={1.5}
                              />
                            ) : (
                              <Icons.check
                                className='h-4 w-4'
                                strokeWidth={1.5}
                              />
                            )}
                            Save
                          </Button>
                        </div>
                        {inlineErrors[policy.id] && (
                          <p className='mt-1.5 text-xs text-destructive'>
                            {inlineErrors[policy.id]}
                          </p>
                        )}
                      </div>

                      <div className='flex items-center justify-between gap-3 lg:justify-end'>
                        <span className='text-[10px] text-muted-foreground lg:hidden'>
                          {policy.updatedAt
                            ? `Updated ${new Date(policy.updatedAt).toLocaleDateString()}`
                            : 'Not updated yet'}
                        </span>
                        <Button
                          variant='outline'
                          size='sm'
                          onClick={() => openEditor(policy)}
                        >
                          <Icons.edit className='h-4 w-4' strokeWidth={1.5} />
                          Full edit
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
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
