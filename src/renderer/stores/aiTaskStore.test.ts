import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AITask, AITaskHistory } from '@shared/types-extended'
import type { AITaskNotificationTarget } from '@shared/schemas/notification'
import { useAITaskStore } from './aiTaskStore'

function makeTask(id: string, state: AITask['status']['state'] = 'idle'): AITask {
  return {
    id,
    toolType: 'codex',
    pid: Number(id.replace(/\D/g, '')) || 1,
    startTime: 1_700_000_000_000,
    status: {
      state,
      lastActivity: 1_700_000_000_000
    },
    metrics: {
      cpuHistory: [],
      outputLineCount: 0,
      lastOutputTime: 1_700_000_000_000,
      idleDuration: 0
    }
  }
}

function makeHistory(id: string, summary: string): AITaskHistory {
  return {
    id,
    toolType: 'codex',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_001_000,
    duration: 1_000,
    status: 'completed',
    summary
  }
}

function makeTarget(overrides: Partial<AITaskNotificationTarget> = {}): AITaskNotificationTarget {
  return {
    taskId: 'session-1',
    taskStartedAt: 1_700_000_000_000,
    toolType: 'codex',
    eventId: '00000000-0000-4000-8000-000000000001',
    ...overrides
  }
}

describe('aiTaskStore session inventory reconciliation', () => {
  beforeEach(() => {
    localStorage.clear()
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
  })

  it('deduplicates backend inventory rows by stable task id and keeps the latest payload', () => {
    const idle = makeTask('session-1', 'idle')
    const coding = makeTask('session-1', 'coding')

    useAITaskStore.getState().setActiveTasks([idle, makeTask('session-2'), coding])

    const tasks = useAITaskStore.getState().activeTasks
    expect(tasks.map(task => task.id)).toEqual(['session-1', 'session-2'])
    expect(tasks[0]?.status.state).toBe('coding')
  })

  it('keeps the inventory reference stable when the canonical snapshot is unchanged', () => {
    const snapshot = [makeTask('session-1'), makeTask('session-2')]
    useAITaskStore.getState().setActiveTasks(snapshot)
    const before = useAITaskStore.getState().activeTasks

    useAITaskStore.getState().setActiveTasks(snapshot)

    expect(useAITaskStore.getState().activeTasks).toBe(before)
  })

  it('upserts a started event that arrives before the initial inventory response', () => {
    useAITaskStore.getState().updateTask(makeTask('session-1', 'thinking'))

    expect(useAITaskStore.getState().activeTasks).toHaveLength(1)
    expect(useAITaskStore.getState().activeTasks[0]?.status.state).toBe('thinking')
  })

  it('replaces an existing row instead of appending duplicate status events', () => {
    useAITaskStore.getState().setActiveTasks([makeTask('session-1', 'idle')])
    useAITaskStore.getState().updateTask(makeTask('session-1', 'coding'))

    expect(useAITaskStore.getState().activeTasks).toHaveLength(1)
    expect(useAITaskStore.getState().activeTasks[0]?.status.state).toBe('coding')
  })

  it('ignores a late status event from an older generation of the same task id', () => {
    const current = { ...makeTask('session-1', 'coding'), startTime: 200 }
    const stale = { ...makeTask('session-1', 'idle'), startTime: 100 }
    useAITaskStore.getState().setActiveTasks([current])

    useAITaskStore.getState().updateTask(stale)

    expect(useAITaskStore.getState().activeTasks).toEqual([current])
  })

  it('accepts a newer generation of the same task id', () => {
    const previous = { ...makeTask('session-1', 'idle'), startTime: 100 }
    const current = { ...makeTask('session-1', 'coding'), startTime: 200 }
    useAITaskStore.getState().setActiveTasks([previous])

    useAITaskStore.getState().updateTask(current)

    expect(useAITaskStore.getState().activeTasks).toEqual([current])
  })

  it('does not silently rebind a selected task id to a newer generation', () => {
    const previous = { ...makeTask('session-1', 'coding'), startTime: 100 }
    const current = { ...makeTask('session-1', 'coding'), startTime: 200 }
    useAITaskStore.getState().setActiveTasks([previous])
    useAITaskStore.getState().selectTask(previous.id)

    useAITaskStore.getState().updateTask(current)

    expect(useAITaskStore.getState()).toMatchObject({
      activeTasks: [current],
      selectedTaskId: null,
      selectedTaskStartedAt: null
    })
  })

  it('deduplicates completion events while removing the live inventory row', () => {
    useAITaskStore.getState().setActiveTasks([makeTask('session-1', 'coding')])
    useAITaskStore.getState().addToHistory(makeHistory('session-1', 'first'))
    useAITaskStore.getState().addToHistory(makeHistory('session-1', 'updated'))

    expect(useAITaskStore.getState().activeTasks).toEqual([])
    expect(useAITaskStore.getState().history).toHaveLength(1)
    expect(useAITaskStore.getState().history[0]?.summary).toBe('updated')
  })

  it('keeps distinct completion transitions from the same task generation', () => {
    const first = makeHistory('session-1', 'first')
    const second = { ...makeHistory('session-1', 'second'), endTime: first.endTime + 1_000, duration: 2_000 }

    useAITaskStore.getState().addToHistory(first)
    useAITaskStore.getState().addToHistory(second)

    expect(useAITaskStore.getState().history).toEqual([second, first])
  })

  it('does not remove a newer active generation when an older completion arrives', () => {
    const current = { ...makeTask('session-1', 'coding'), startTime: 200 }
    const oldCompletion = { ...makeHistory('session-1', 'old'), startTime: 100 }
    useAITaskStore.getState().setActiveTasks([current])
    useAITaskStore.getState().selectTask(current.id)

    useAITaskStore.getState().addToHistory(oldCompletion)

    expect(useAITaskStore.getState()).toMatchObject({
      activeTasks: [current],
      selectedTaskId: current.id,
      selectedTaskStartedAt: current.startTime
    })
  })

  it('selects only an exact notification generation and deduplicates the event id', () => {
    const task = makeTask('session-1', 'coding')
    const target = makeTarget()
    useAITaskStore.getState().setActiveTasks([task])

    expect(useAITaskStore.getState().selectNotificationTarget(target)).toBe('selected')
    expect(useAITaskStore.getState()).toMatchObject({
      selectedTaskId: task.id,
      selectedTaskStartedAt: task.startTime
    })
    expect(useAITaskStore.getState().selectNotificationTarget(target)).toBe('duplicate')
  })

  it('selects the exact completed history transition after the live task has been removed', () => {
    const target = makeTarget()
    const history = {
      ...makeHistory(target.taskId, 'completed'),
      completionEventId: '10000000-0000-4000-8000-000000000001',
      notificationEventId: target.eventId
    }
    useAITaskStore.getState().setHistory([history])

    expect(useAITaskStore.getState().selectNotificationTarget(target)).toBe('selected')
    expect(useAITaskStore.getState()).toMatchObject({
      selectedTaskId: null,
      selectedTaskStartedAt: null,
      selectedHistoryEventId: target.eventId
    })
  })

  it('selects the exact completed history transition instead of a live task that reused its id', () => {
    const target = makeTarget()
    const completed = { ...makeHistory(target.taskId, 'old completion'), notificationEventId: target.eventId }
    const current = { ...makeTask(target.taskId, 'coding'), startTime: completed.endTime + 1 }
    const store = useAITaskStore.getState()
    store.setHistory([completed])
    store.setActiveTasks([current])
    store.selectTask(current.id)

    expect(store.selectNotificationTarget(target)).toBe('selected')
    expect(store.selectNotificationTarget(target)).toBe('duplicate')
    expect(useAITaskStore.getState()).toMatchObject({
      activeTasks: [current],
      selectedTaskId: null,
      selectedTaskStartedAt: null,
      selectedHistoryEventId: target.eventId
    })
  })

  it('fails closed for stale and missing notification targets', () => {
    const current = { ...makeTask('session-1', 'coding'), startTime: 200 }
    useAITaskStore.getState().setActiveTasks([current])
    useAITaskStore.getState().selectTask(current.id)

    expect(useAITaskStore.getState().selectNotificationTarget(makeTarget({ taskStartedAt: 100 }))).toBe('stale')
    expect(useAITaskStore.getState().selectNotificationTarget(makeTarget({
      taskId: 'missing-session',
      eventId: '00000000-0000-4000-8000-000000000002'
    }))).toBe('missing')
    expect(useAITaskStore.getState()).toMatchObject({
      selectedTaskId: null,
      selectedTaskStartedAt: null
    })
  })

  it('keeps handled notification ids across a renderer module reload', async () => {
    const target = makeTarget()
    useAITaskStore.getState().setActiveTasks([makeTask(target.taskId, 'coding')])
    expect(useAITaskStore.getState().selectNotificationTarget(target)).toBe('selected')

    vi.resetModules()
    const { useAITaskStore: reloadedStore } = await import('./aiTaskStore')
    expect(reloadedStore.getState().selectNotificationTarget(target)).toBe('duplicate')
  })
})
