import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AITask, AITaskHistory } from '@shared/types-extended'
import type { AITaskNotificationTarget } from '@shared/schemas/notification'
import { subscribeAITaskNotificationNavigation } from './utils/aiTaskNotificationNavigation'
import { useAITaskStore } from './stores/aiTaskStore'

function makeTask(startTime: number, id = 'session-1'): AITask {
  return {
    id,
    toolType: 'codex',
    pid: 42,
    startTime,
    status: { state: 'coding', lastActivity: startTime },
    metrics: {
      cpuHistory: [],
      outputLineCount: 0,
      lastOutputTime: startTime,
      idleDuration: 0
    }
  }
}

function makeTarget(overrides: Partial<AITaskNotificationTarget> = {}): AITaskNotificationTarget {
  return {
    taskId: 'session-1',
    taskStartedAt: 100,
    toolType: 'codex',
    eventId: '00000000-0000-4000-8000-000000000001',
    ...overrides
  }
}

describe('App AI task notification navigation subscription', () => {
  const originalDevhub = window.devhub
  let listener: ((target: AITaskNotificationTarget) => void) | undefined
  let unsubscribe: ReturnType<typeof vi.fn>
  let getById: ReturnType<typeof vi.fn>
  let getHistory: ReturnType<typeof vi.fn>
  let invokeAction: ReturnType<typeof vi.fn>
  let showToast: ReturnType<typeof vi.fn>
  const navigationDetails: unknown[] = []
  const onNavigate = (event: Event) => {
    navigationDetails.push((event as CustomEvent<unknown>).detail)
  }

  beforeEach(() => {
    listener = undefined
    unsubscribe = vi.fn()
    getById = vi.fn()
    getHistory = vi.fn().mockResolvedValue([])
    invokeAction = vi.fn().mockResolvedValue({ success: true })
    showToast = vi.fn()
    navigationDetails.length = 0
    useAITaskStore.setState({
      activeTasks: [],
      history: [],
      statistics: null,
      selectedTaskId: null,
      selectedTaskStartedAt: null,
      selectedHistoryEventId: null,
      handledNotificationEventIds: [],
      detectionConfigs: {}
    })
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      writable: true,
      value: {
        ...originalDevhub,
        aiTask: {
          ...originalDevhub.aiTask,
          getById,
          getHistory,
          onNavigateToTask: vi.fn((callback: (target: AITaskNotificationTarget) => void) => {
            listener = callback
            return unsubscribe
          })
        },
        r8: {
          ...originalDevhub.r8,
          notify: {
            ...originalDevhub.r8?.notify,
            invokeAction
          }
        }
      }
    })
    window.addEventListener('devhub:monitor-navigate', onNavigate)
  })

  afterEach(() => {
    window.removeEventListener('devhub:monitor-navigate', onNavigate)
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      writable: true,
      value: originalDevhub
    })
  })

  it('selects the exact generation, navigates once, ACKs duplicates, and cleans up', async () => {
    const target = makeTarget()
    getById.mockResolvedValue(makeTask(target.taskStartedAt))
    const cleanup = subscribeAITaskNotificationNavigation({
      showToast: showToast as never,
      t: ((_: string, fallback?: string) => fallback ?? '') as never
    })

    listener?.(target)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(1))
    expect(navigationDetails).toEqual([{
      tab: 'ai-task',
      ...target
    }])
    expect(useAITaskStore.getState()).toMatchObject({
      selectedTaskId: target.taskId,
      selectedTaskStartedAt: target.taskStartedAt
    })
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: target.eventId,
      actionId: 'legacy-nav-ack:selected'
    })

    listener?.(target)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(2))
    expect(navigationDetails).toHaveLength(1)
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: target.eventId,
      actionId: 'legacy-nav-ack:duplicate'
    })
    expect(showToast).not.toHaveBeenCalled()

    cleanup()
    expect(unsubscribe).toHaveBeenCalledTimes(1)

    const remountCleanup = subscribeAITaskNotificationNavigation({
      showToast: showToast as never,
      t: ((_: string, fallback?: string) => fallback ?? '') as never
    })
    listener?.(target)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(3))
    expect(navigationDetails).toHaveLength(1)
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: target.eventId,
      actionId: 'legacy-nav-ack:duplicate'
    })
    remountCleanup()
    expect(unsubscribe).toHaveBeenCalledTimes(2)
  })

  it('coalesces a retry while the generation lookup is still in flight', async () => {
    const target = makeTarget()
    let resolveTask!: (task: AITask) => void
    getById.mockImplementation(() => new Promise<AITask>(resolve => { resolveTask = resolve }))
    subscribeAITaskNotificationNavigation({
      showToast: showToast as never,
      t: ((_: string, fallback?: string) => fallback ?? '') as never
    })

    listener?.(target)
    listener?.(target)
    expect(getById).toHaveBeenCalledTimes(1)
    expect(navigationDetails).toEqual([])

    resolveTask(makeTask(target.taskStartedAt))
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(1))
    expect(navigationDetails).toHaveLength(1)
  })

  it('loads and selects the exact completed history transition when no live task remains', async () => {
    const target = makeTarget({ eventId: '00000000-0000-4000-8000-000000000004' })
    const history: AITaskHistory = {
      id: target.taskId,
      completionEventId: '10000000-0000-4000-8000-000000000004',
      notificationEventId: target.eventId,
      toolType: target.toolType,
      startTime: target.taskStartedAt,
      endTime: target.taskStartedAt + 1_000,
      duration: 1_000,
      status: 'completed'
    }
    getById.mockResolvedValue(undefined)
    getHistory.mockResolvedValue([
      ...Array.from({ length: 199 }, (_, index) => ({
        ...history,
        id: `older-session-${index}`,
        completionEventId: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        notificationEventId: undefined
      })),
      history
    ])
    subscribeAITaskNotificationNavigation({
      showToast: showToast as never,
      t: ((_: string, fallback?: string) => fallback ?? '') as never
    })

    listener?.(target)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(1))

    expect(getHistory).toHaveBeenCalledWith(200)
    expect(useAITaskStore.getState()).toMatchObject({
      selectedTaskId: null,
      selectedHistoryEventId: target.eventId
    })
    expect(showToast).not.toHaveBeenCalled()
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: target.eventId,
      actionId: 'legacy-nav-ack:selected'
    })
  })

  it('fails closed with explicit stale and missing feedback', async () => {
    const staleTarget = makeTarget({ eventId: '00000000-0000-4000-8000-000000000002' })
    getById.mockResolvedValueOnce(makeTask(staleTarget.taskStartedAt + 1))
    subscribeAITaskNotificationNavigation({
      showToast: showToast as never,
      t: ((_: string, fallback?: string) => fallback ?? '') as never
    })

    listener?.(staleTarget)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(1))
    expect(navigationDetails).toEqual([{ tab: 'ai-task', ...staleTarget }])
    expect(showToast).toHaveBeenCalledWith('warning', expect.stringContaining('newer process generation'))
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: staleTarget.eventId,
      actionId: 'legacy-nav-ack:stale'
    })

    const missingTarget = makeTarget({
      taskId: 'missing-session',
      eventId: '00000000-0000-4000-8000-000000000003'
    })
    getById.mockResolvedValueOnce(undefined)
    listener?.(missingTarget)
    await vi.waitFor(() => expect(invokeAction).toHaveBeenCalledTimes(2))
    expect(navigationDetails).toEqual([
      { tab: 'ai-task', ...staleTarget },
      { tab: 'ai-task', ...missingTarget }
    ])
    expect(showToast).toHaveBeenLastCalledWith('warning', expect.stringContaining('No current AI tool sessions detected'))
    expect(invokeAction).toHaveBeenLastCalledWith({
      id: missingTarget.eventId,
      actionId: 'legacy-nav-ack:missing'
    })
  })
})
