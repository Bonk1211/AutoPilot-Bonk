'use client'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '@/lib/utils'
import { useAIManager, type AIManagerMessage } from '@/context/AIManagerContext'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Icons } from '@/components/ui/icons'

const quickPrompts = [
  'Summarize the cases waiting for human review',
  'Which disruption needs attention first?',
  'Show the latest orchestration failures',
]

function ManagerMarkdown({ content }: { content: string }) {
  return (
    <div className='prose prose-sm max-w-none break-words text-foreground prose-headings:mb-2 prose-headings:mt-5 prose-headings:font-display prose-headings:text-primary first:prose-headings:mt-0 prose-p:my-2 prose-p:leading-6 first:prose-p:mt-0 last:prose-p:mb-0 prose-a:text-brand-purple prose-a:underline prose-a:underline-offset-2 hover:prose-a:text-brand-cornflower prose-blockquote:my-3 prose-blockquote:border-brand-cornflower/50 prose-blockquote:text-muted-foreground prose-strong:font-semibold prose-strong:text-primary prose-code:rounded prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:font-mono prose-code:text-[0.82em] prose-code:text-primary prose-code:before:content-none prose-code:after:content-none prose-pre:my-3 prose-pre:max-w-full prose-pre:overflow-x-auto prose-pre:rounded-xl prose-pre:bg-primary prose-pre:text-primary-foreground prose-ol:my-3 prose-ul:my-3 prose-li:my-1 prose-li:marker:text-brand-cornflower prose-table:my-0 prose-th:bg-muted/70 prose-th:px-3 prose-th:py-2 prose-td:px-3 prose-td:py-2'>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node, ...props }) => {
            void node
            return <a {...props} target='_blank' rel='noreferrer noopener' />
          },
          table: ({ node, ...props }) => {
            void node
            return (
              <div className='my-3 max-w-full overflow-x-auto rounded-xl border border-border'>
                <table {...props} />
              </div>
            )
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}

function threadDate(value?: string) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function ReasoningTrace({ message }: { message: AIManagerMessage }) {
  const state =
    message.liveState ?? (message.streaming ? 'working' : 'complete')
  const steps = message.liveSteps ?? []
  const isError = state === 'error'
  const isComplete = state === 'complete'
  const isHandoff = state === 'handoff'

  return (
    <div
      className={cn(
        'mt-3 overflow-hidden rounded-xl border',
        isError
          ? 'border-destructive/20 bg-destructive/[0.03]'
          : isHandoff
            ? 'border-amber-500/25 bg-amber-500/[0.04]'
            : isComplete
              ? 'border-emerald-500/20 bg-emerald-500/[0.03]'
              : 'border-brand-cornflower/20 bg-accent/10'
      )}
      aria-live='polite'
    >
      <div className='flex items-center justify-between gap-3 px-3 py-2.5'>
        <div className='flex min-w-0 items-center gap-2.5'>
          <span
            className={cn(
              'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
              isError
                ? 'bg-destructive/10 text-destructive'
                : isHandoff
                  ? 'bg-amber-500/10 text-amber-700'
                  : isComplete
                    ? 'bg-emerald-500/10 text-emerald-600'
                    : 'bg-brand-cornflower/15 text-brand-cornflower'
            )}
          >
            {isError ? (
              <Icons.alertCircle className='h-4 w-4' strokeWidth={1.75} />
            ) : isHandoff ? (
              <Icons.user className='h-4 w-4' strokeWidth={1.75} />
            ) : isComplete ? (
              <Icons.checkCircle className='h-4 w-4' strokeWidth={1.75} />
            ) : (
              <Icons.brain
                className='h-4 w-4 animate-pulse'
                strokeWidth={1.75}
              />
            )}
          </span>
          <div className='min-w-0'>
            <p className='text-[10px] font-semibold uppercase tracking-wider text-muted-foreground'>
              {isHandoff
                ? 'Human handoff'
                : isComplete
                  ? 'Execution trace'
                  : 'Live reasoning'}
            </p>
            <p className='truncate text-xs font-medium text-foreground'>
              {message.liveLabel ?? 'Following the workflow'}
            </p>
          </div>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[9px] font-semibold uppercase tracking-wide',
            isError
              ? 'bg-destructive/10 text-destructive'
              : isHandoff
                ? 'bg-amber-500/10 text-amber-700'
                : isComplete
                  ? 'bg-emerald-500/10 text-emerald-700'
                  : 'bg-brand-cornflower/10 text-primary'
          )}
        >
          {!isComplete && !isError && !isHandoff && (
            <span className='h-1.5 w-1.5 animate-pulse rounded-full bg-brand-cornflower' />
          )}
          {isError
            ? 'Interrupted'
            : isHandoff
              ? 'Review needed'
              : isComplete
                ? 'Complete'
                : 'Live'}
        </span>
      </div>

      {message.streaming && (
        <div className='h-0.5 overflow-hidden bg-brand-cornflower/10'>
          <motion.div
            className='h-full w-1/3 bg-gradient-to-r from-transparent via-brand-cornflower to-transparent'
            animate={{ x: ['-100%', '300%'] }}
            transition={{ duration: 1.4, ease: 'linear', repeat: Infinity }}
          />
        </div>
      )}

      <div className='space-y-0.5 border-t border-border/70 px-3 py-2'>
        {steps.map((step, index) => {
          const isLatest = index === steps.length - 1
          const isActive = isLatest && message.streaming
          const stepFailed = isLatest && isError
          const stepHandoff = isLatest && isHandoff
          return (
            <motion.div
              key={`${message.id}-live-${index}-${step}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              className={cn(
                'flex min-w-0 items-center gap-2 rounded-lg px-1 py-1.5 text-[11px]',
                isActive || stepFailed || stepHandoff
                  ? 'text-foreground'
                  : 'text-muted-foreground'
              )}
            >
              {stepFailed ? (
                <Icons.alertCircle
                  className='h-3.5 w-3.5 shrink-0 text-destructive'
                  strokeWidth={1.75}
                />
              ) : stepHandoff ? (
                <Icons.user
                  className='h-3.5 w-3.5 shrink-0 text-amber-700'
                  strokeWidth={1.75}
                />
              ) : isActive ? (
                <span className='relative flex h-3.5 w-3.5 shrink-0 items-center justify-center'>
                  <span className='absolute h-3.5 w-3.5 animate-ping rounded-full bg-brand-cornflower/25' />
                  <span className='relative h-2 w-2 rounded-full bg-brand-cornflower' />
                </span>
              ) : (
                <Icons.checkCircle
                  className='h-3.5 w-3.5 shrink-0 text-emerald-600'
                  strokeWidth={1.75}
                />
              )}
              <span className='truncate'>{step}</span>
              {isActive && (
                <span
                  className='ml-auto flex shrink-0 gap-0.5'
                  aria-hidden='true'
                >
                  {[0, 1, 2].map((dot) => (
                    <motion.span
                      key={dot}
                      className='h-1 w-1 rounded-full bg-brand-cornflower'
                      animate={{ opacity: [0.25, 1, 0.25] }}
                      transition={{
                        duration: 1,
                        delay: dot * 0.18,
                        repeat: Infinity,
                      }}
                    />
                  ))}
                </span>
              )}
            </motion.div>
          )
        })}
      </div>
    </div>
  )
}

export default function AIManagerPage() {
  const [input, setInput] = useState('')
  const [threadQuery, setThreadQuery] = useState('')
  const {
    threads,
    activeThreadId,
    messages,
    isSending,
    isThreadLoading,
    error,
    initialize,
    openThread,
    startNewThread,
    renameThread,
    deleteThread,
    triggerMessage,
    dismissError,
  } = useAIManager()
  const messagesViewport = useRef<HTMLDivElement>(null)
  const shouldFollowMessages = useRef(true)
  const previousMessageCount = useRef(0)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const viewport = messagesViewport.current
    if (!viewport) return
    shouldFollowMessages.current = true
    setShowJumpToLatest(false)
    viewport.scrollTo({ top: viewport.scrollHeight, behavior })
  }, [])

  const handleMessagesScroll = useCallback(() => {
    const viewport = messagesViewport.current
    if (!viewport) return
    const distanceFromBottom =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
    const isNearBottom = distanceFromBottom <= 72
    shouldFollowMessages.current = isNearBottom
    setShowJumpToLatest(!isNearBottom)
  }, [])

  useEffect(() => {
    void initialize()
  }, [initialize])

  useEffect(() => {
    shouldFollowMessages.current = true
    previousMessageCount.current = 0
    setShowJumpToLatest(false)
  }, [activeThreadId])

  useEffect(() => {
    const hasNewMessage = messages.length > previousMessageCount.current
    const latestMessage = messages[messages.length - 1]
    previousMessageCount.current = messages.length

    // A submitted user message should always remain visible. Streaming updates
    // only follow while the reader is already near the bottom.
    if (hasNewMessage && latestMessage?.role === 'user') {
      shouldFollowMessages.current = true
    }
    if (!shouldFollowMessages.current) return

    const frame = window.requestAnimationFrame(() => scrollToLatest('auto'))
    return () => window.cancelAnimationFrame(frame)
  }, [messages, scrollToLatest])

  const trigger = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const message = input.trim()
    if (!message || isSending) return
    setInput('')
    void triggerMessage(message)
  }

  const isRunning = isSending || messages.some((message) => message.streaming)

  const activeThread = threads.find((thread) => thread.id === activeThreadId)
  const filteredThreads = useMemo(() => {
    const query = threadQuery.trim().toLowerCase()
    return query
      ? threads.filter((thread) => thread.title.toLowerCase().includes(query))
      : threads
  }, [threadQuery, threads])
  const threadRunIds = useMemo(
    () =>
      new Set(
        messages.flatMap((message) => (message.runId ? [message.runId] : []))
      ),
    [messages]
  )
  return (
    <motion.div
      className='space-y-6'
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
    >
      <div className='flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between'>
        <div>
          <p className='text-micro uppercase text-brand-cornflower'>
            Orchestration control room
          </p>
          <h1 className='font-display text-display-3 font-bold tracking-tight text-primary'>
            AI Manager
          </h1>
          <p className='mt-2 max-w-3xl text-muted-foreground'>
            Ask the operation a question and follow its reasoning, operator
            handoffs, and final response directly in the conversation.
          </p>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='rounded-full border border-border bg-card/70 px-3 py-1.5 text-xs text-muted-foreground'>
            {threads.length} conversation{threads.length === 1 ? '' : 's'}
          </span>
          <span className='rounded-full border border-border bg-card/70 px-3 py-1.5 text-xs text-muted-foreground'>
            {threadRunIds.size} linked run{threadRunIds.size === 1 ? '' : 's'}
          </span>
          <span
            className={cn(
              'flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium',
              isRunning
                ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700'
                : 'border-border bg-muted text-muted-foreground'
            )}
          >
            <span
              className={cn(
                'h-2 w-2 rounded-full',
                isRunning
                  ? 'animate-pulse bg-emerald-500'
                  : 'bg-muted-foreground'
              )}
            />
            {isRunning ? 'Orchestrator active' : 'Standing by'}
          </span>
        </div>
      </div>

      {error && (
        <div className='flex items-start justify-between gap-4 rounded-xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive'>
          <span>{error}</span>
          <button
            type='button'
            onClick={dismissError}
            aria-label='Dismiss error'
            className='rounded-md p-0.5 hover:bg-destructive/10'
          >
            <Icons.close className='h-4 w-4' strokeWidth={1.5} />
          </button>
        </div>
      )}

      <div className='grid gap-5 xl:grid-cols-[280px_minmax(0,1fr)]'>
        <Card className='flex h-[360px] flex-col overflow-hidden xl:h-[720px]'>
          <CardHeader className='space-y-3 border-b border-border p-4'>
            <div className='flex items-center justify-between gap-3'>
              <div>
                <CardTitle className='text-base'>Conversations</CardTitle>
                <CardDescription className='mt-1'>
                  One thread per use case
                </CardDescription>
              </div>
              <span className='rounded-full bg-muted px-2.5 py-1 text-[10px] font-semibold text-muted-foreground'>
                {threads.length}
              </span>
            </div>
            <div className='relative'>
              <Icons.search
                className='pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground'
                strokeWidth={1.5}
              />
              <input
                value={threadQuery}
                onChange={(event) => setThreadQuery(event.target.value)}
                placeholder='Find a conversation'
                aria-label='Search conversations'
                className='h-9 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-xs outline-none focus:border-brand-cornflower focus:ring-2 focus:ring-brand-cornflower/20'
              />
            </div>
          </CardHeader>
          <CardContent className='flex min-h-0 flex-1 flex-col p-0'>
            <div className='border-b border-border p-3'>
              <Button
                variant='gradient'
                size='sm'
                className='w-full justify-center gap-2'
                onClick={startNewThread}
                disabled={isSending}
              >
                <Icons.plus className='h-4 w-4' strokeWidth={1.5} />
                New conversation
              </Button>
            </div>
            <div className='min-h-0 flex-1 space-y-1 overflow-y-auto p-2'>
              {threads.length === 0 ? (
                <div className='px-3 py-10 text-center'>
                  <Icons.messageSquare
                    className='mx-auto h-6 w-6 text-muted-foreground'
                    strokeWidth={1.5}
                  />
                  <p className='mt-3 text-xs text-muted-foreground'>
                    No saved conversations yet.
                  </p>
                </div>
              ) : filteredThreads.length === 0 ? (
                <p className='px-3 py-10 text-center text-xs text-muted-foreground'>
                  No conversations match “{threadQuery}”.
                </p>
              ) : (
                filteredThreads.map((thread) => (
                  <div
                    key={thread.id}
                    className={cn(
                      'group flex items-center gap-1 rounded-xl border px-2 py-2.5 text-sm transition-colors',
                      thread.id === activeThreadId
                        ? 'border-brand-cornflower/30 bg-accent/25 text-primary'
                        : 'border-transparent hover:border-border hover:bg-muted/70'
                    )}
                  >
                    <button
                      type='button'
                      onClick={() => void openThread(thread.id)}
                      disabled={isSending}
                      className='flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60'
                    >
                      <Icons.messageSquare
                        className='h-4 w-4 shrink-0 text-brand-cornflower'
                        strokeWidth={1.5}
                      />
                      <span className='min-w-0 flex-1'>
                        <span className='block truncate font-medium'>
                          {thread.title}
                        </span>
                        {thread.updated_at && (
                          <span className='mt-0.5 block text-[10px] text-muted-foreground'>
                            Updated {threadDate(thread.updated_at)}
                          </span>
                        )}
                      </span>
                    </button>
                    <button
                      type='button'
                      aria-label={`Rename ${thread.title}`}
                      onClick={() => void renameThread(thread)}
                      disabled={isSending}
                      className='rounded-md p-1 opacity-60 transition-colors hover:bg-background hover:opacity-100 focus:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 lg:opacity-0 lg:group-hover:opacity-100'
                    >
                      <Icons.pencil
                        className='h-3.5 w-3.5 text-muted-foreground hover:text-primary'
                        strokeWidth={1.5}
                      />
                    </button>
                    <button
                      type='button'
                      aria-label={`Delete ${thread.title}`}
                      onClick={() => void deleteThread(thread)}
                      disabled={isSending}
                      className='rounded-md p-1 opacity-60 transition-colors hover:bg-destructive/10 hover:opacity-100 focus:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 lg:opacity-0 lg:group-hover:opacity-100'
                    >
                      <Icons.trash
                        className='h-3.5 w-3.5 text-muted-foreground hover:text-destructive'
                        strokeWidth={1.5}
                      />
                    </button>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>

        <Card className='flex h-[720px] flex-col overflow-hidden'>
          <CardHeader className='border-b border-border px-5 py-4'>
            <div className='flex items-start justify-between gap-4'>
              <div className='min-w-0'>
                <CardTitle className='truncate text-lg'>
                  {activeThread?.title ?? 'Talk to the operation'}
                </CardTitle>
                <CardDescription className='mt-1'>
                  {activeThread
                    ? `${messages.length} message${messages.length === 1 ? '' : 's'} · ${threadRunIds.size} linked run${threadRunIds.size === 1 ? '' : 's'}`
                    : 'A new thread is created with your first message.'}
                </CardDescription>
              </div>
              <span className='flex shrink-0 items-center gap-2 rounded-full bg-accent/20 px-3 py-1.5 text-[10px] font-semibold uppercase text-primary'>
                <Icons.bot className='h-3.5 w-3.5' strokeWidth={1.5} />
                Commander
              </span>
            </div>
          </CardHeader>
          <CardContent className='relative flex min-h-0 flex-1 flex-col p-0'>
            <div
              ref={messagesViewport}
              onScroll={handleMessagesScroll}
              className='min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain bg-muted/10 p-4 [scrollbar-gutter:stable] sm:p-6'
              aria-label='Conversation messages'
            >
              {isThreadLoading ? (
                <div className='flex h-full min-h-80 items-center justify-center'>
                  <div className='flex items-center gap-2 text-sm text-muted-foreground'>
                    <Icons.loader
                      className='h-5 w-5 animate-spin text-brand-cornflower'
                      strokeWidth={1.5}
                    />
                    Loading conversation…
                  </div>
                </div>
              ) : messages.length === 0 ? (
                <div className='flex h-full min-h-80 flex-col items-center justify-center px-4 text-center'>
                  <div className='mb-5 rounded-2xl border border-brand-cornflower/15 bg-accent/20 p-5 shadow-sm'>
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
                  <div className='mt-6 grid w-full max-w-lg gap-2 sm:grid-cols-3'>
                    {quickPrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type='button'
                        onClick={() => setInput(prompt)}
                        className='rounded-xl border border-border bg-card px-3 py-3 text-left text-xs leading-5 text-muted-foreground transition-colors hover:border-brand-cornflower/40 hover:bg-accent/15 hover:text-foreground'
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((message) => (
                  <div
                    key={message.id}
                    className={cn(
                      'flex items-start gap-3',
                      message.role === 'user' ? 'justify-end' : 'justify-start'
                    )}
                  >
                    {message.role === 'manager' && (
                      <span className='mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-cornflower/15 text-brand-cornflower'>
                        <Icons.bot className='h-4 w-4' strokeWidth={1.5} />
                      </span>
                    )}
                    <div
                      className={cn(
                        'rounded-2xl px-4 py-3 shadow-sm',
                        message.role === 'user'
                          ? 'max-w-[86%] rounded-br-md bg-primary text-primary-foreground'
                          : 'w-full max-w-[94%] rounded-bl-md border border-border bg-card text-foreground sm:max-w-[88%]'
                      )}
                    >
                      <p
                        className={cn(
                          'mb-1.5 text-[10px] font-semibold uppercase tracking-wide',
                          message.role === 'user'
                            ? 'text-primary-foreground/65'
                            : 'text-brand-cornflower'
                        )}
                      >
                        {message.role === 'user' ? 'You' : 'AI Manager'}
                        {message.streaming && (
                          <span className='ml-2 inline-flex items-center gap-1 normal-case tracking-normal text-emerald-600'>
                            <span className='h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500' />
                            Live
                          </span>
                        )}
                      </p>
                      <div
                        className='text-sm leading-6'
                        aria-live={message.streaming ? 'polite' : undefined}
                      >
                        {message.role === 'manager' ? (
                          <ManagerMarkdown content={message.content} />
                        ) : (
                          <p className='whitespace-pre-wrap break-words'>
                            {message.content}
                          </p>
                        )}
                        {message.streaming && (
                          <span className='ml-1 inline-block h-4 w-1 animate-pulse rounded-full bg-brand-cornflower align-middle' />
                        )}
                      </div>
                      {message.role === 'manager' &&
                        message.liveSteps &&
                        message.liveSteps.length > 0 && (
                          <ReasoningTrace message={message} />
                        )}
                      {message.role === 'manager' &&
                        message.liveState === 'handoff' && (
                          <Link
                            href='/workbench'
                            className='mt-3 inline-flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-500/20'
                          >
                            Open Workbench
                            <Icons.arrowRight
                              className='h-3.5 w-3.5'
                              strokeWidth={1.75}
                            />
                          </Link>
                        )}
                      <div
                        className={cn(
                          'mt-2 flex flex-wrap items-center justify-between gap-3 text-[10px]',
                          message.role === 'user'
                            ? 'text-primary-foreground/60'
                            : 'text-muted-foreground'
                        )}
                      >
                        <span>{message.timestamp.toLocaleTimeString()}</span>
                        {message.runId && (
                          <span className='font-mono' title={message.runId}>
                            Run {message.runId.slice(0, 8)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
              <div aria-hidden='true' />
            </div>
            {showJumpToLatest && (
              <button
                type='button'
                onClick={() => scrollToLatest('smooth')}
                className='focus-ring absolute bottom-[7.75rem] right-5 z-10 inline-flex items-center gap-2 rounded-full border border-brand-cornflower/30 bg-card/95 px-3 py-2 text-xs font-semibold text-primary shadow-float backdrop-blur transition-colors hover:border-brand-cornflower/60 hover:bg-accent/15 sm:right-7'
                aria-label='Jump to the latest message'
              >
                <Icons.chevronDown className='h-4 w-4' strokeWidth={1.75} />
                Latest
              </button>
            )}
            <form
              onSubmit={trigger}
              className='border-t border-border bg-card p-4'
            >
              <div className='rounded-2xl border border-input bg-background p-2 shadow-sm transition-shadow focus-within:border-brand-cornflower focus-within:ring-2 focus-within:ring-brand-cornflower/15'>
                <textarea
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      event.currentTarget.form?.requestSubmit()
                    }
                  }}
                  placeholder='Ask the Procurement Exception Commander…'
                  rows={2}
                  className='max-h-32 min-h-14 w-full resize-none bg-transparent px-3 py-2 text-sm leading-6 outline-none placeholder:text-muted-foreground'
                />
                <div className='flex items-center justify-between gap-3 px-1'>
                  <p className='text-[10px] text-muted-foreground'>
                    Enter to trigger · Shift + Enter for a new line
                  </p>
                  <Button
                    variant='gradient'
                    size='sm'
                    type='submit'
                    disabled={!input.trim() || isSending}
                  >
                    {isSending ? (
                      <Icons.loader
                        className='h-4 w-4 animate-spin'
                        strokeWidth={1.5}
                      />
                    ) : (
                      <Icons.send className='h-4 w-4' strokeWidth={1.5} />
                    )}
                    Trigger
                  </Button>
                </div>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </motion.div>
  )
}
