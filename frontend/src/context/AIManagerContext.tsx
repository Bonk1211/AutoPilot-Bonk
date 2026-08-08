'use client'

import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { apiClient } from '@/lib/api-client'

export type LiveReasoningState =
  | 'connecting'
  | 'working'
  | 'complete'
  | 'handoff'
  | 'error'

export interface AIManagerMessage {
  id: string
  role: 'user' | 'manager'
  content: string
  timestamp: Date
  runId?: string
  streaming?: boolean
  liveSteps?: string[]
  liveState?: LiveReasoningState
  liveLabel?: string
}

export interface AIManagerThread {
  id: number
  title: string
  updated_at?: string
}

interface AIManagerContextValue {
  threads: AIManagerThread[]
  activeThreadId?: number
  messages: AIManagerMessage[]
  isSending: boolean
  isThreadLoading: boolean
  error?: string
  initialize: () => Promise<void>
  openThread: (threadId: number) => Promise<void>
  startNewThread: () => void
  renameThread: (thread: AIManagerThread) => Promise<void>
  deleteThread: (thread: AIManagerThread) => Promise<void>
  triggerMessage: (message: string) => Promise<void>
  dismissError: () => void
}

const AIManagerContext = createContext<AIManagerContextValue | null>(null)

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const asString = (value: unknown, fallback = '') =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

function normaliseMessage(value: unknown, index: number): AIManagerMessage {
  const row = asRecord(value)
  const stored = asString(row.created_at)
  const role = asString(row.role) === 'user' ? 'user' : 'manager'
  const content = asString(row.content)
  const isHumanHandoff =
    role === 'manager' &&
    content.toLowerCase().startsWith('human review required')
  return {
    id: asString(row.id, `message-${index}`),
    role,
    content,
    timestamp: stored ? new Date(stored) : new Date(),
    runId: asString(row.run_id) || undefined,
    liveSteps: isHumanHandoff
      ? ['Decision returned to human review']
      : undefined,
    liveState: isHumanHandoff ? 'handoff' : undefined,
    liveLabel: isHumanHandoff ? 'Waiting in Workbench' : undefined,
  }
}

function streamRunId(payload: unknown) {
  const row = asRecord(payload)
  const content = asRecord(row.content)
  const workflowRun = asRecord(row.workflowRun ?? row.workflow_run)
  return (
    asString(
      content.workflowRunId ??
        content.runId ??
        workflowRun.id ??
        workflowRun.workflowRunId ??
        row.workflowRunId ??
        row.run_id
    ) || undefined
  )
}

function streamStatus(payload: unknown, fallback = 'running') {
  const row = asRecord(payload)
  const content = asRecord(row.content)
  const workflowRun = asRecord(row.workflowRun ?? row.workflow_run)
  return asString(
    content.status ?? workflowRun.status ?? row.status,
    fallback
  ).toLowerCase()
}

function streamActivityLabel(payload: unknown) {
  const row = asRecord(payload)
  const content = asRecord(row.content)
  const name = asString(
    content.stepName ?? content.agentName ?? content.activityName,
    'Operator activity'
  )
  return `${name} · ${streamStatus(payload).replaceAll('_', ' ')}`
}

function mergeLiveStep(current: string[] | undefined, next: string) {
  const steps = [...(current ?? [])]
  const currentStep = steps[steps.length - 1]
  const stepName = (value: string) => value.split(' · ', 1)[0]

  if (currentStep && stepName(currentStep) === stepName(next)) {
    steps[steps.length - 1] = next
  } else if (currentStep !== next) {
    steps.push(next)
  }
  return steps.slice(-6)
}

function finalStreamText(payload: unknown, runId?: string) {
  const row = asRecord(payload)
  const workflowRun = asRecord(row.workflowRun ?? row.workflow_run)
  const candidate =
    row.response ?? row.message ?? row.summary ?? row.report ?? row.result
  const direct = typeof candidate === 'string' ? candidate.trim() : ''
  if (direct) return direct
  const status = streamStatus(payload, 'completed').replaceAll('_', ' ')
  return `Orchestration run ${runId ?? asString(workflowRun.id, '')} finished with status ${status}.`.replace(
    'run  finished',
    'finished'
  )
}

function humanReviewStreamText(payload: unknown) {
  const row = asRecord(payload)
  const message = asString(
    row.message,
    'Human review required. The orchestrator paused and returned this decision to a reviewer. Open Workbench to continue.'
  )
  const reason = asString(row.reason).trim()
  return reason && !message.toLowerCase().includes(reason.toLowerCase())
    ? `${message}\n\nReview reason: ${reason}`
    : message
}

async function consumeEventStream(
  response: Response,
  onEvent: (event: string, payload: unknown) => void
) {
  if (!response.body)
    throw new Error('The live stream returned no response body.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const consumeBlock = (block: string) => {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length === 0) return
    const text = data.join('\n')
    try {
      onEvent(event, JSON.parse(text))
    } catch {
      onEvent(event, { content: text })
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      consumeBlock(buffer.slice(0, boundary))
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
    }
    if (done) break
  }
  if (buffer.trim()) consumeBlock(buffer)
}

function titleFrom(message: string) {
  const trimmed = message.trim().replace(/\s+/g, ' ')
  return trimmed.length <= 60 ? trimmed : `${trimmed.slice(0, 59)}…`
}

export function useAIManager(): AIManagerContextValue {
  const context = useContext(AIManagerContext)
  if (!context) {
    throw new Error('useAIManager must be used within an AIManagerProvider')
  }
  return context
}

export function AIManagerProvider({ children }: { children: ReactNode }) {
  const [threads, setThreads] = useState<AIManagerThread[]>([])
  const [activeThreadId, setActiveThreadId] = useState<number>()
  const [messages, setMessages] = useState<AIManagerMessage[]>([])
  const [isSending, setIsSending] = useState(false)
  const [isThreadLoading, setIsThreadLoading] = useState(false)
  const [error, setError] = useState<string>()
  const threadRequestId = useRef(0)
  const initialized = useRef(false)
  const isSendingRef = useRef(false)

  const loadThreads = useCallback(async () => {
    try {
      const payload = await apiClient.get<{ threads: AIManagerThread[] }>(
        '/api/chat/threads'
      )
      const loaded = payload.threads ?? []
      setThreads(loaded)
      return loaded
    } catch (requestError) {
      setError(errorMessage(requestError, 'Unable to load conversations.'))
      return []
    }
  }, [])

  const openThread = useCallback(async (threadId: number) => {
    if (isSendingRef.current) return
    const requestId = ++threadRequestId.current
    setActiveThreadId(threadId)
    setMessages([])
    setIsThreadLoading(true)
    try {
      const payload = await apiClient.get<{ messages: unknown[] }>(
        `/api/chat/threads/${threadId}`
      )
      if (requestId === threadRequestId.current) {
        setMessages((payload.messages ?? []).map(normaliseMessage))
      }
    } catch (requestError) {
      setError(errorMessage(requestError, 'Unable to load this conversation.'))
    } finally {
      if (requestId === threadRequestId.current) setIsThreadLoading(false)
    }
  }, [])

  const initialize = useCallback(async () => {
    if (initialized.current) return
    initialized.current = true
    const loaded = await loadThreads()
    if (loaded.length > 0) await openThread(loaded[0].id)
  }, [loadThreads, openThread])

  const startNewThread = useCallback(() => {
    if (isSendingRef.current) return
    threadRequestId.current += 1
    setActiveThreadId(undefined)
    setMessages([])
    setIsThreadLoading(false)
    setError(undefined)
  }, [])

  const renameThread = useCallback(
    async (thread: AIManagerThread) => {
      if (isSendingRef.current) return
      const title = window.prompt('Rename conversation', thread.title)?.trim()
      if (!title || title === thread.title) return
      try {
        await apiClient.patch(`/api/chat/threads/${thread.id}`, { title })
        await loadThreads()
      } catch (requestError) {
        setError(
          errorMessage(requestError, 'Unable to rename this conversation.')
        )
      }
    },
    [loadThreads]
  )

  const deleteThread = useCallback(
    async (thread: AIManagerThread) => {
      if (isSendingRef.current) return
      if (!window.confirm(`Delete "${thread.title}" and its history?`)) return
      try {
        await apiClient.delete(`/api/chat/threads/${thread.id}`)
        const remaining = await loadThreads()
        if (thread.id === activeThreadId) {
          if (remaining.length > 0) await openThread(remaining[0].id)
          else startNewThread()
        }
      } catch (requestError) {
        setError(
          errorMessage(requestError, 'Unable to delete this conversation.')
        )
      }
    },
    [activeThreadId, loadThreads, openThread, startNewThread]
  )

  const triggerMessage = useCallback(
    async (rawMessage: string) => {
      const message = rawMessage.trim()
      if (!message || isSendingRef.current) return

      isSendingRef.current = true
      setIsSending(true)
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

      try {
        let threadId = activeThreadId
        if (!threadId) {
          const created = await apiClient.post<AIManagerThread>(
            '/api/chat/threads',
            { title: titleFrom(message) }
          )
          threadId = created.id
          setActiveThreadId(threadId)
          setThreads((current) => [
            created,
            ...current.filter((thread) => thread.id !== created.id),
          ])
        }
        await apiClient.post(`/api/chat/threads/${threadId}/messages`, {
          role: 'user',
          content: message,
        })

        const managerMessageId = crypto.randomUUID()
        let runId: string | undefined
        let finalReply = 'Connecting to the orchestrator…'
        let thinkingText = ''
        let streamError: string | undefined
        let receivedResult = false
        setMessages((current) => [
          ...current,
          {
            id: managerMessageId,
            role: 'manager',
            content: finalReply,
            timestamp: new Date(),
            streaming: true,
            liveSteps: ['Opening secure live stream'],
            liveState: 'connecting',
            liveLabel: 'Connecting to the orchestrator',
          },
        ])

        const updateStreamMessage = (
          content: string,
          step?: string,
          eventRunId?: string,
          streaming = true,
          liveState: LiveReasoningState = streaming ? 'working' : 'complete',
          liveLabel = streaming ? 'Following the workflow' : 'Response ready'
        ) => {
          if (eventRunId) runId = eventRunId
          finalReply = content
          setMessages((current) =>
            current.map((item) => {
              if (item.id !== managerMessageId) return item
              const steps = step
                ? mergeLiveStep(item.liveSteps, step)
                : item.liveSteps
              return {
                ...item,
                content,
                runId: eventRunId ?? item.runId,
                streaming,
                liveSteps: steps,
                liveState,
                liveLabel,
              }
            })
          )
        }

        const response = await apiClient.stream(
          `/api/chat/threads/${threadId}/respond/stream`
        )
        await consumeEventStream(response, (eventName, payload) => {
          const eventRunId = streamRunId(payload)
          if (eventName === 'ping') return
          if (eventName === 'connected') {
            updateStreamMessage(
              'Connected. Waiting for the workflow to start…',
              'Live stream connected',
              eventRunId,
              true,
              'working',
              'Preparing the workflow'
            )
            return
          }
          if (eventName === 'workflow-run') {
            const status = streamStatus(payload).replaceAll('_', ' ')
            updateStreamMessage(
              `The orchestration workflow is ${status}.`,
              `Workflow · ${status}`,
              eventRunId,
              true,
              'working',
              `Workflow ${status}`
            )
            return
          }
          if (eventName === 'activity-run') {
            const label = streamActivityLabel(payload)
            updateStreamMessage(
              `${label}.`,
              label,
              eventRunId,
              true,
              'working',
              label
            )
            return
          }
          if (eventName === 'thinking') {
            const row = asRecord(payload)
            const text = asString(
              row.content ?? row.message ?? row.text,
              'Analyzing the current workflow state…'
            )
            thinkingText =
              text.startsWith(thinkingText) || !thinkingText
                ? text
                : `${thinkingText} ${text}`
            thinkingText = thinkingText.slice(-4000)
            updateStreamMessage(
              thinkingText,
              'AI analysis in progress',
              eventRunId,
              true,
              'working',
              'Reasoning through the workflow state'
            )
            return
          }
          if (eventName === 'human-review') {
            receivedResult = true
            const resolvedRunId = eventRunId ?? runId
            updateStreamMessage(
              humanReviewStreamText(payload),
              'Decision returned to human review',
              resolvedRunId,
              false,
              'handoff',
              'Waiting in Workbench'
            )
            return
          }
          if (eventName === 'result') {
            receivedResult = true
            const resolvedRunId = eventRunId ?? runId
            const reply = finalStreamText(payload, resolvedRunId)
            updateStreamMessage(
              reply,
              `Workflow · ${streamStatus(payload, 'completed').replaceAll('_', ' ')}`,
              resolvedRunId,
              false,
              'complete',
              'Response ready'
            )
            return
          }
          if (eventName === 'error') {
            const row = asRecord(payload)
            streamError = asString(
              row.error ?? row.detail ?? row.message,
              'The orchestration stream failed.'
            )
            updateStreamMessage(
              streamError,
              'Live stream interrupted',
              eventRunId,
              false,
              'error',
              'Stream interrupted'
            )
          }
        })

        if (streamError) throw new Error(streamError)
        if (!receivedResult) {
          const reply =
            thinkingText ||
            `Orchestration run ${runId ?? ''} stopped streaming before a final result was reported.`.replace(
              'run  stopped',
              'stopped'
            )
          updateStreamMessage(
            reply,
            'Live stream closed',
            runId,
            false,
            'complete',
            'Stream closed'
          )
        }
        await apiClient.post(`/api/chat/threads/${threadId}/messages`, {
          role: 'manager',
          content: finalReply,
          run_id: runId || null,
        })
        await loadThreads()
      } catch (requestError) {
        const failure = errorMessage(
          requestError,
          'Unable to trigger the orchestrator.'
        )
        setError(failure)
        setMessages((current) =>
          current.map((item) =>
            item.streaming
              ? {
                  ...item,
                  content: failure,
                  streaming: false,
                  liveSteps: [
                    ...(item.liveSteps ?? []),
                    'Live stream interrupted',
                  ],
                  liveState: 'error',
                  liveLabel: 'Stream interrupted',
                }
              : item
          )
        )
      } finally {
        isSendingRef.current = false
        setIsSending(false)
      }
    },
    [activeThreadId, loadThreads]
  )

  const dismissError = useCallback(() => setError(undefined), [])

  return (
    <AIManagerContext.Provider
      value={{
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
      }}
    >
      {children}
    </AIManagerContext.Provider>
  )
}
