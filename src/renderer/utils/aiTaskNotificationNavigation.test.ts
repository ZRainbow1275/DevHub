import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import type { AITaskNotificationTarget, ResourceNotificationNavigation } from '@shared/schemas/notification'
import type { AITask, AITaskHistory } from '@shared/types-extended'
import { subscribeAITaskNotificationNavigation } from './aiTaskNotificationNavigation'
import { useProcessStore } from '../stores/processStore'
import { useAITaskStore } from '../stores/aiTaskStore'
import type { useT } from '../hooks/useT'

const originalDevhub = window.devhub
let listener: ((payload: ResourceNotificationNavigation) => void) | undefined
let unsubscribe: () => void

beforeEach(() => {
  listener = undefined
  unsubscribe = vi.fn()
  ;(window as unknown as { devhub: unknown }).devhub = {
    r8: { notify: { onResourceNavigation: vi.fn((callback: (payload: ResourceNotificationNavigation) => void) => { listener = callback; return unsubscribe }) } }
  }
  useProcessStore.getState().setProcesses([{ pid: 77, name: 'old.exe', command: 'old', cpu: 0, memory: 1, status: 'running', startTime: 1, startTimeReal: 1000, type: 'dev-server' }])
  useProcessStore.getState().selectProcess(77)
})

afterEach(() => {
  window.devhub = originalDevhub
  useProcessStore.getState().selectProcess(null)
})

it('subscribes neutral resource navigation independently of AI and never chooses a reused PID', () => {
  const stop = subscribeAITaskNotificationNavigation({ showToast: vi.fn(), t: ((key: string) => key) as ReturnType<typeof useT>['t'] })
  expect(listener).toBeTypeOf('function')
  useProcessStore.getState().setProcesses([{ pid: 77, name: 'new.exe', command: 'new', cpu: 0, memory: 1, status: 'running', startTime: 2, startTimeReal: 2000, type: 'dev-server' }])
  const navigate = vi.fn()
  window.addEventListener('devhub:monitor-navigate', navigate)
  listener?.({ view: 'process', neutral: true, expiresAt: Date.now() + 1000 })
  const state = useProcessStore.getState()
  expect(state.selectedPid).toBeNull()
  expect(state.selectedProcessTarget).toBeNull()
  expect(state.selectedProcessSnapshot).toBeNull()
  expect((navigate.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ tab: 'process' })
  stop()
  expect(unsubscribe).toHaveBeenCalledOnce()
  navigate.mockClear()
  listener?.({ view: 'process', neutral: true, expiresAt: Date.now() + 1000 })
  expect(navigate).not.toHaveBeenCalled()
  window.removeEventListener('devhub:monitor-navigate', navigate)
})

it('does not clear selection or navigate for an expired resource intent', () => {
  const stop = subscribeAITaskNotificationNavigation({ showToast: vi.fn(), t: ((key: string) => key) as ReturnType<typeof useT>['t'] })
  expect(listener).toBeTypeOf('function')
  listener?.({ view: 'process', neutral: true, expiresAt: Date.now() - 1 })
  expect(useProcessStore.getState().selectedProcessTarget?.processStartedAt).toBe(1000)
  stop()
})

it('preserves AI exact-generation intent and ACK while disposing both subscriptions', async () => {
  let aiListener: ((target: AITaskNotificationTarget) => void) | undefined
  const stopAI = vi.fn()
  const ack = vi.fn(async () => undefined)
  useAITaskStore.setState({ activeTasks: [], history: [], handledNotificationEventIds: [], selectedTaskId: null, selectedTaskStartedAt: null, selectedHistoryEventId: null })
  window.devhub = {
    aiTask: { onNavigateToTask: (callback: (target: AITaskNotificationTarget) => void) => { aiListener = callback; return stopAI }, getById: async () => undefined, getHistory: async () => [] },
    r8: { notify: { onResourceNavigation: (callback: (target: ResourceNotificationNavigation) => void) => { listener = callback; return unsubscribe }, invokeAction: ack } }
  } as unknown as typeof window.devhub
  const navigate = vi.fn()
  window.addEventListener('devhub:monitor-navigate', navigate)
  const stop = subscribeAITaskNotificationNavigation({ showToast: vi.fn(), t: ((key: string) => key) as ReturnType<typeof useT>['t'] })
  const target: AITaskNotificationTarget = { taskId: 'ended-task', taskStartedAt: 1234, toolType: 'codex', eventId: '00000000-0000-4000-8000-000000000009' }
  aiListener?.(target)
  await waitFor(() => expect(ack).toHaveBeenCalledWith({ id: target.eventId, actionId: 'legacy-nav-ack:missing' }))
  expect((navigate.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ tab: 'ai-task', ...target })
  expect(useProcessStore.getState().selectedProcessTarget?.processStartedAt).toBe(1000)
  stop()
  expect(stopAI).toHaveBeenCalledOnce()
  expect(unsubscribe).toHaveBeenCalledOnce()
  window.removeEventListener('devhub:monitor-navigate', navigate)
  useAITaskStore.setState({ activeTasks: [], history: [], handledNotificationEventIds: [], selectedTaskId: null, selectedTaskStartedAt: null, selectedHistoryEventId: null })
})

it.each(['history', 'stale', 'live'] as const)('resolves AI navigation as %s when the renderer history is empty', async result => {
  const target: AITaskNotificationTarget = {
    taskId: 'reused-session', taskStartedAt: 1234, toolType: 'codex', eventId: '00000000-0000-4000-8000-000000000010'
  }
  const completed: AITaskHistory = {
    id: target.taskId, startTime: target.taskStartedAt, toolType: target.toolType, notificationEventId: target.eventId,
    endTime: 2000, duration: 766, status: 'completed'
  }
  const startTime = result === 'live' ? target.taskStartedAt : completed.endTime + 1
  const current: AITask = {
    id: target.taskId, pid: 77, startTime, toolType: target.toolType,
    status: { state: 'coding', lastActivity: startTime },
    metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: startTime, idleDuration: 0 }
  }
  const getById = vi.fn(async () => current)
  const getHistory = vi.fn(async () => result === 'history' ? [completed]
    : [{ ...completed, notificationEventId: '00000000-0000-4000-8000-000000000011' }])
  const ack = vi.fn(async () => undefined)
  const showToast = vi.fn()
  let onNavigation: ((target: AITaskNotificationTarget) => void) | undefined
  const emptySelection = { activeTasks: [], history: [], handledNotificationEventIds: [],
    selectedTaskId: null, selectedTaskStartedAt: null, selectedHistoryEventId: null }
  useAITaskStore.setState(emptySelection)
  window.devhub = {
    aiTask: {
      onNavigateToTask: (callback: (target: AITaskNotificationTarget) => void) => { onNavigation = callback; return () => undefined },
      getById, getHistory
    },
    r8: { notify: { invokeAction: ack } }
  } as unknown as typeof window.devhub

  const stop = subscribeAITaskNotificationNavigation({ showToast, t: ((key: string) => key) as ReturnType<typeof useT>['t'] })
  try {
    onNavigation?.(target)
    await waitFor(() => expect(ack).toHaveBeenCalledOnce())
    expect(ack).toHaveBeenCalledWith({ id: target.eventId, actionId: `legacy-nav-ack:${result === 'stale' ? 'stale' : 'selected'}` })
    expect(getById).toHaveBeenCalledExactlyOnceWith(target.taskId)
    if (result === 'live') expect(getHistory).not.toHaveBeenCalled()
    else expect(getHistory).toHaveBeenCalledExactlyOnceWith(200)
    expect(useAITaskStore.getState()).toMatchObject({
      activeTasks: [current],
      selectedTaskId: result === 'live' ? current.id : null,
      selectedTaskStartedAt: result === 'live' ? current.startTime : null,
      selectedHistoryEventId: result === 'history' ? target.eventId : null
    })
    if (result === 'stale') expect(showToast).toHaveBeenCalledWith('warning', 'monitor.aiTask.staleGeneration.description')
    else expect(showToast).not.toHaveBeenCalled()
  } finally {
    stop()
    useAITaskStore.setState(emptySelection)
  }
})
