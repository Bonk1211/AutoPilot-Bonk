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

interface ConnectorHealth {
  id: string
  name: string
  category: string
  purpose: string
  status: string
  lastOkAt?: string
  detail?: string
  callsSampled?: number
  successRate?: number
  avgLatencyMs?: number
  recordsProcessed?: number
  lastCallAt?: string
  lastCallStatus?: string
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

function connectorList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  const row = asRecord(payload)
  for (const key of ['connectors', 'integrations', 'health', 'items', 'data']) {
    if (Array.isArray(row[key])) return row[key] as unknown[]
    const keyedConnectors = asRecord(row[key])
    if (Object.keys(keyedConnectors).length) {
      return Object.entries(keyedConnectors).map(([name, value]) => ({
        name,
        ...asRecord(value),
      }))
    }
  }
  return []
}

function normaliseConnector(value: unknown, index: number): ConnectorHealth {
  const row = asRecord(value)
  const status = asString(row.status ?? row.health, 'unknown').toLowerCase()
  return {
    id: asString(row.id ?? row.connector_id, `connector-${index}`),
    name: asString(
      row.name ?? row.connector_name ?? row.integration,
      'Unnamed connector'
    ),
    category: asString(row.category ?? row.type, 'integration'),
    purpose: asString(
      row.purpose ?? row.description ?? row.used_for,
      'Connected operational service'
    ),
    status,
    lastOkAt:
      asString(row.last_ok_at ?? row.last_success_at ?? row.checked_at) ||
      undefined,
    detail: asString(row.detail ?? row.message ?? row.error) || undefined,
    callsSampled: asNumber(row.calls_sampled ?? row.call_count),
    successRate: asNumber(row.success_rate),
    avgLatencyMs: asNumber(row.avg_latency_ms),
    recordsProcessed: asNumber(row.records_processed),
    lastCallAt: asString(row.last_call_at ?? row.last_activity_at) || undefined,
    lastCallStatus: asString(row.last_call_status) || undefined,
  }
}

function formatLatency(value?: number) {
  if (value == null) return '—'
  if (value >= 1000) return `${(value / 1000).toFixed(1)} s`
  return `${Math.round(value)} ms`
}

const compactNumber = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

function healthStyle(status: string) {
  if (['healthy', 'connected', 'online', 'ok', 'green'].includes(status))
    return {
      dot: 'bg-emerald-500',
      badge: 'bg-emerald-500/10 text-emerald-700',
      label: 'Healthy',
    }
  if (['configured', 'registered'].includes(status))
    return {
      dot: 'bg-sky-500',
      badge: 'bg-sky-500/10 text-sky-700',
      label: 'Configured in Auto',
    }
  if (['degraded', 'warning', 'stale', 'amber', 'pending'].includes(status))
    return {
      dot: 'bg-amber-500',
      badge: 'bg-amber-500/10 text-amber-700',
      label: 'Degraded',
    }
  return {
    dot: 'bg-destructive',
    badge: 'bg-destructive/10 text-destructive',
    label: status === 'unknown' ? 'Unknown' : 'Offline',
  }
}

export default function DataManagerPage() {
  const [connectors, setConnectors] = useState<ConnectorHealth[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [checkedAt, setCheckedAt] = useState<Date>()

  const loadHealth = useCallback(async (quiet = false) => {
    if (!quiet) {
      setIsLoading(true)
      setError(undefined)
    }
    try {
      const payload = await apiClient.get<unknown>('/api/data-manager/health')
      setConnectors(connectorList(payload).map(normaliseConnector))
      setCheckedAt(new Date())
    } catch (requestError) {
      if (!quiet) {
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Unable to load integration health.'
        )
      }
    } finally {
      if (!quiet) setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadHealth()
    const timer = window.setInterval(() => void loadHealth(true), 30_000)
    return () => window.clearInterval(timer)
  }, [loadHealth])

  const healthyCount = useMemo(
    () =>
      connectors.filter(
        (connector) => healthStyle(connector.status).label === 'Healthy'
      ).length,
    [connectors]
  )
  const categoryCount = useMemo(
    () => new Set(connectors.map((connector) => connector.category)).size,
    [connectors]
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
            Integration registry
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            Data Manager
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Live service discovery from Auto, enriched with connector heartbeats
            from Supabase.
          </p>
        </div>
        <Button
          variant='gradient'
          onClick={() => void loadHealth()}
          disabled={isLoading}
        >
          <Icons.refresh
            className={cn('h-4 w-4', isLoading && 'animate-spin')}
            strokeWidth={1.5}
          />
          Check connections
        </Button>
      </div>

      {error && (
        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          {error}
        </div>
      )}

      <div className='grid gap-4 sm:grid-cols-3'>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Registered
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-primary'>
              {connectors.length}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              Discovered live from Auto
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Healthy
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-emerald-600'>
              {healthyCount}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              Passing health checks
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className='pt-6'>
            <p className='text-micro uppercase text-muted-foreground'>
              Categories
            </p>
            <p className='mt-2 font-display text-3xl font-semibold text-primary'>
              {categoryCount}
            </p>
            <p className='mt-1 text-xs text-muted-foreground'>
              {checkedAt
                ? `Checked ${checkedAt.toLocaleTimeString()} · auto 30s`
                : 'Awaiting health API'}
            </p>
          </CardContent>
        </Card>
      </div>

      {isLoading && connectors.length === 0 ? (
        <Card>
          <CardContent className='flex justify-center py-20'>
            <Icons.loader
              className='h-7 w-7 animate-spin text-brand-cornflower'
              strokeWidth={1.5}
            />
          </CardContent>
        </Card>
      ) : connectors.length === 0 ? (
        <Card>
          <CardContent className='flex flex-col items-center py-20 text-center'>
            <div className='mb-4 rounded-2xl bg-accent/20 p-4'>
              <Icons.network
                className='h-8 w-8 text-brand-cornflower'
                strokeWidth={1.5}
              />
            </div>
            <h2 className='font-display text-xl font-semibold text-primary'>
              No live integrations reported
            </h2>
            <p className='mt-2 text-sm text-muted-foreground'>
              Auto returned no workflow services and Supabase contains no
              connector heartbeat rows.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className='grid gap-5 md:grid-cols-2 xl:grid-cols-4'>
          {connectors.map((connector) => {
            const style = healthStyle(connector.status)
            return (
              <Card key={connector.id} className='relative overflow-hidden'>
                <CardHeader>
                  <div className='flex items-start justify-between gap-3'>
                    <div className='rounded-xl bg-accent/20 p-3'>
                      <Icons.network
                        className='h-5 w-5 text-brand-cornflower'
                        strokeWidth={1.5}
                      />
                    </div>
                    <span
                      className={cn(
                        'flex items-center gap-2 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase',
                        style.badge
                      )}
                    >
                      <span className={cn('h-2 w-2 rounded-full', style.dot)} />
                      {style.label}
                    </span>
                  </div>
                  <CardTitle className='pt-3'>{connector.name}</CardTitle>
                  <CardDescription className='capitalize'>
                    {connector.category.replaceAll('_', ' ')}
                  </CardDescription>
                </CardHeader>
                <CardContent className='space-y-4'>
                  <p className='min-h-12 text-sm leading-6 text-muted-foreground'>
                    {connector.purpose}
                  </p>
                  <div className='grid grid-cols-2 gap-2'>
                    <div className='rounded-xl border border-border bg-muted/25 p-3'>
                      <p className='text-[9px] font-semibold uppercase tracking-wide text-muted-foreground'>
                        Success rate
                      </p>
                      <p
                        className={cn(
                          'mt-1 font-display text-lg font-semibold',
                          connector.successRate == null
                            ? 'text-muted-foreground'
                            : connector.successRate >= 95
                              ? 'text-emerald-600'
                              : connector.successRate >= 80
                                ? 'text-amber-600'
                                : 'text-destructive'
                        )}
                      >
                        {connector.successRate == null
                          ? '—'
                          : `${connector.successRate.toFixed(1)}%`}
                      </p>
                    </div>
                    <div className='rounded-xl border border-border bg-muted/25 p-3'>
                      <p className='text-[9px] font-semibold uppercase tracking-wide text-muted-foreground'>
                        Avg latency
                      </p>
                      <p className='mt-1 font-display text-lg font-semibold text-primary'>
                        {formatLatency(connector.avgLatencyMs)}
                      </p>
                    </div>
                    <div className='rounded-xl border border-border bg-muted/25 p-3'>
                      <p className='text-[9px] font-semibold uppercase tracking-wide text-muted-foreground'>
                        API calls
                      </p>
                      <p className='mt-1 font-display text-lg font-semibold text-primary'>
                        {connector.callsSampled == null
                          ? '—'
                          : compactNumber.format(connector.callsSampled)}
                      </p>
                      <p className='text-[9px] text-muted-foreground'>
                        recent sample
                      </p>
                    </div>
                    <div className='rounded-xl border border-border bg-muted/25 p-3'>
                      <p className='text-[9px] font-semibold uppercase tracking-wide text-muted-foreground'>
                        Records
                      </p>
                      <p className='mt-1 font-display text-lg font-semibold text-primary'>
                        {connector.recordsProcessed == null
                          ? '—'
                          : compactNumber.format(connector.recordsProcessed)}
                      </p>
                      <p className='text-[9px] text-muted-foreground'>
                        when reported
                      </p>
                    </div>
                  </div>
                  {connector.detail && (
                    <div className='rounded-xl bg-muted/40 p-3 text-xs leading-5 text-muted-foreground'>
                      {connector.detail}
                    </div>
                  )}
                  <div className='space-y-3 border-t border-border pt-4'>
                    <div>
                      <div className='flex items-center justify-between gap-2'>
                        <p className='text-micro uppercase text-muted-foreground'>
                          Last API activity
                        </p>
                        {connector.lastCallStatus && (
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase',
                              ['completed', 'success', 'succeeded'].includes(
                                connector.lastCallStatus
                              )
                                ? 'bg-emerald-500/10 text-emerald-700'
                                : ['running', 'pending'].includes(
                                      connector.lastCallStatus
                                    )
                                  ? 'bg-sky-500/10 text-sky-700'
                                  : 'bg-destructive/10 text-destructive'
                            )}
                          >
                            {connector.lastCallStatus.replaceAll('_', ' ')}
                          </span>
                        )}
                      </div>
                      <p className='mt-1 text-sm font-medium text-foreground'>
                        {connector.lastCallAt
                          ? new Date(connector.lastCallAt).toLocaleString()
                          : 'No activity reported'}
                      </p>
                    </div>
                    <div>
                      <p className='text-[9px] font-semibold uppercase tracking-wide text-muted-foreground'>
                        Last successful check
                      </p>
                      <p className='mt-1 text-xs font-medium text-foreground'>
                        {connector.lastOkAt
                          ? new Date(connector.lastOkAt).toLocaleString()
                          : 'Not reported'}
                      </p>
                    </div>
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
