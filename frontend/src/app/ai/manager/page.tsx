'use client'

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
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

interface Message {
  id: string
  role: 'user' | 'manager'
  content: string
  timestamp: Date
}

interface ActivityEvent {
  id: string
  agent: string
  phase: string
  status: string
  detail: string
  timestamp?: string
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const asString = (value: unknown, fallback = '') =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

function activityList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  const row = asRecord(payload)
  for (const key of ['activity', 'activities', 'events', 'items', 'data']) {
    if (Array.isArray(row[key])) return row[key] as unknown[]
  }
  return []
}

function normaliseActivity(value: unknown, index: number): ActivityEvent {
  const row = asRecord(value)
  return {
    id: asString(row.id ?? row.activity_id, `event-${index}`),
    agent: asString(
      row.agent_name ?? row.agent ?? row.operator,
      'Orchestrator'
    ),
    phase: asString(
      row.phase ?? row.event_type ?? row.type,
      'activity'
    ).toLowerCase(),
    status: asString(row.status, 'running').toLowerCase(),
    detail: asString(
      row.message ?? row.detail ?? row.description ?? row.output,
      'Activity received.'
    ),
    timestamp: asString(row.timestamp ?? row.created_at ?? row.ts) || undefined,
  }
}

function responseText(payload: unknown) {
  const row = asRecord(payload)
  return asString(
    row.response ?? row.message ?? row.summary ?? row.report ?? row.detail,
    row.run_id
      ? `Orchestration run ${String(row.run_id)} accepted with status ${asString(row.status, 'queued')}.`
      : 'The orchestration request was accepted.'
  )
}

const phaseStyle: Record<string, string> = {
  delegate: 'bg-brand-cornflower/20 text-primary',
  delegated: 'bg-brand-cornflower/20 text-primary',
  operator: 'bg-brand-purple/10 text-brand-purple',
  execute: 'bg-brand-purple/10 text-brand-purple',
  report: 'bg-emerald-500/10 text-emerald-700',
  completed: 'bg-emerald-500/10 text-emerald-700',
  error: 'bg-destructive/10 text-destructive',
}

export default function AIManagerPage() {
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  const [isSending, setIsSending] = useState(false)
  const [isActivityLoading, setIsActivityLoading] = useState(true)
  const [error, setError] = useState<string>()
  const messagesEnd = useRef<HTMLDivElement>(null)

  const loadActivity = useCallback(async (quiet = false) => {
    if (!quiet) setIsActivityLoading(true)
    try {
      const payload = await apiClient.get<unknown>('/api/agent/activity')
      setActivity(activityList(payload).map(normaliseActivity))
    } catch (requestError) {
      if (!quiet)
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Unable to load agent activity.'
        )
    } finally {
      setIsActivityLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadActivity()
    const timer = window.setInterval(() => void loadActivity(true), 3000)
    return () => window.clearInterval(timer)
  }, [loadActivity])

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const trigger = async (event: FormEvent) => {
    event.preventDefault()
    const message = input.trim()
    if (!message || isSending) return
    setInput('')
    setError(undefined)
    setMessages((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: 'user',
        content: message,
        timestamp: new Date(),
      },
    ])
    setIsSending(true)
    try {
      const payload = await apiClient.post<unknown>('/api/agent/trigger', {
        message,
        prompt: message,
        source: 'ai-manager',
      })
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'manager',
          content: responseText(payload),
          timestamp: new Date(),
        },
      ])
      await loadActivity(true)
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to trigger the orchestrator.'
      )
    } finally {
      setIsSending(false)
    }
  }

  const isRunning = activity.some((item) =>
    ['running', 'in_progress', 'delegating', 'queued'].includes(item.status)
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
            Orchestration control room
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            AI Manager
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Ask the operation a question, trigger Auto, and watch work move from
            delegation through specialist operators to the final report.
          </p>
        </div>
        <span
          className={cn(
            'flex w-fit items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium',
            isRunning
              ? 'bg-emerald-500/10 text-emerald-700'
              : 'bg-muted text-muted-foreground'
          )}
        >
          <span
            className={cn(
              'h-2 w-2 rounded-full',
              isRunning ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground'
            )}
          />
          {isRunning ? 'Orchestrator active' : 'Standing by'}
        </span>
      </div>

      {error && (
        <div className='rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          {error}
        </div>
      )}

      <div className='grid min-h-[650px] gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(380px,0.9fr)]'>
        <Card className='flex min-h-[650px] flex-col overflow-hidden'>
          <CardHeader className='border-b border-border'>
            <CardTitle>Talk to the operation</CardTitle>
            <CardDescription>
              Messages trigger the live Procurement Exception Commander.
            </CardDescription>
          </CardHeader>
          <CardContent className='flex flex-1 flex-col p-0'>
            <div className='flex-1 space-y-4 overflow-y-auto p-6'>
              {messages.length === 0 ? (
                <div className='flex h-full min-h-80 flex-col items-center justify-center text-center'>
                  <div className='mb-5 rounded-2xl bg-accent/20 p-5'>
                    <Icons.bot
                      className='h-10 w-10 text-brand-cornflower'
                      strokeWidth={1.5}
                    />
                  </div>
                  <h2 className='font-display text-xl font-semibold text-primary'>
                    What should the operation investigate?
                  </h2>
                  <p className='mt-2 max-w-md text-sm leading-6 text-muted-foreground'>
                    Ask about a disruption, supplier exposure, recovery choice,
                    inventory contention, or a current orchestration run.
                  </p>
                </div>
              ) : (
                messages.map((message) => (
                  <div
                    key={message.id}
                    className={cn(
                      'flex',
                      message.role === 'user' ? 'justify-end' : 'justify-start'
                    )}
                  >
                    <div
                      className={cn(
                        'max-w-[85%] rounded-2xl px-4 py-3',
                        message.role === 'user'
                          ? 'bg-primary text-primary-foreground'
                          : 'border border-border bg-card text-foreground'
                      )}
                    >
                      <p className='whitespace-pre-wrap text-sm leading-6'>
                        {message.content}
                      </p>
                      <p
                        className={cn(
                          'mt-2 text-[10px]',
                          message.role === 'user'
                            ? 'text-primary-foreground/60'
                            : 'text-muted-foreground'
                        )}
                      >
                        {message.timestamp.toLocaleTimeString()}
                      </p>
                    </div>
                  </div>
                ))
              )}
              {isSending && (
                <div className='flex justify-start'>
                  <div className='flex items-center gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground'>
                    <Icons.loader
                      className='h-4 w-4 animate-spin text-brand-cornflower'
                      strokeWidth={1.5}
                    />
                    Triggering orchestrator…
                  </div>
                </div>
              )}
              <div ref={messagesEnd} />
            </div>
            <form
              onSubmit={trigger}
              className='border-t border-border bg-card/70 p-4'
            >
              <div className='flex gap-3'>
                <input
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder='Ask the Procurement Exception Commander…'
                  className='h-12 flex-1 rounded-full border border-input bg-background px-5 text-sm outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
                />
                <Button
                  variant='gradient'
                  size='lg'
                  type='submit'
                  disabled={!input.trim() || isSending}
                >
                  <Icons.send className='h-4 w-4' strokeWidth={1.5} />
                  <span className='hidden sm:inline'>Trigger</span>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Card className='min-h-[650px] overflow-hidden'>
          <CardHeader className='border-b border-border'>
            <div className='flex items-start justify-between gap-4'>
              <div>
                <CardTitle>Live activity</CardTitle>
                <CardDescription>
                  Delegate → operator → report stream.
                </CardDescription>
              </div>
              <Button
                variant='ghost'
                size='icon-sm'
                onClick={() => void loadActivity()}
                aria-label='Refresh activity'
              >
                <Icons.refresh
                  className={cn('h-4 w-4', isActivityLoading && 'animate-spin')}
                  strokeWidth={1.5}
                />
              </Button>
            </div>
          </CardHeader>
          <CardContent className='max-h-[565px] space-y-1 overflow-y-auto py-5'>
            {isActivityLoading && activity.length === 0 ? (
              <div className='flex justify-center py-20'>
                <Icons.loader
                  className='h-6 w-6 animate-spin text-brand-cornflower'
                  strokeWidth={1.5}
                />
              </div>
            ) : activity.length === 0 ? (
              <div className='py-20 text-center text-sm text-muted-foreground'>
                No agent activity has been reported.
              </div>
            ) : (
              activity.map((item, index) => {
                const phaseClass =
                  phaseStyle[item.phase] ??
                  (item.status === 'error' || item.status === 'failed'
                    ? phaseStyle.error
                    : 'bg-muted text-muted-foreground')
                return (
                  <div key={item.id} className='relative flex gap-3 pb-5'>
                    {index < activity.length - 1 && (
                      <span className='absolute bottom-0 left-[17px] top-9 w-px bg-border' />
                    )}
                    <div className='z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/20'>
                      <Icons.bot
                        className='h-4 w-4 text-brand-cornflower'
                        strokeWidth={1.5}
                      />
                    </div>
                    <div className='min-w-0 flex-1'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <p className='text-sm font-medium text-foreground'>
                          {item.agent}
                        </p>
                        <span
                          className={cn(
                            'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                            phaseClass
                          )}
                        >
                          {item.phase.replaceAll('_', ' ')}
                        </span>
                      </div>
                      <p className='mt-1 text-xs leading-5 text-muted-foreground'>
                        {item.detail}
                      </p>
                      <div className='mt-1 flex items-center justify-between text-[10px] text-muted-foreground'>
                        <span className='capitalize'>
                          {item.status.replaceAll('_', ' ')}
                        </span>
                        {item.timestamp && (
                          <span>
                            {new Date(item.timestamp).toLocaleTimeString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })
            )}
          </CardContent>
        </Card>
      </div>
    </motion.div>
  )
}
