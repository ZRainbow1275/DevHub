import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => {
  class MockNotification {
    static isSupported(): boolean {
      return false
    }

    on(): void {}
    show(): void {}
  }

  return {
    Notification: MockNotification
  }
})

import { NotificationService } from './NotificationService'
import {
  getUnifiedNotificationService,
  resetUnifiedNotificationService
} from './notification'
import { notificationNavigationAckActionId } from '@shared/schemas/notification'
import { IPC_CHANNELS_EXT } from '@shared/types-extended'

describe('NotificationService runtime behavior', () => {
  const send = vi.fn()
  const show = vi.fn()
  const focus = vi.fn()
  const mainWindow = {
    isDestroyed: vi.fn(() => false),
    show,
    focus,
    webContents: {
      isDestroyed: vi.fn(() => false),
      send
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    resetUnifiedNotificationService()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses unified history and does not emit the legacy renderer stream', async () => {
    const service = new NotificationService(mainWindow as never)

    await service.notifyTaskComplete(
      'Codex CLI',
      120_000,
      '1',
      'task-1',
      1024,
      4242,
      {
        transitionId: 'ai-task-complete:codex:task-1:1000000:1:1120000',
        taskStartedAt: 1_000_000,
        toolType: 'codex'
      }
    )

    const [historyEntry] = service.getHistory()
    expect(historyEntry).toBeDefined()
    expect(historyEntry).toEqual(expect.objectContaining({
      type: 'task-complete',
      title: '[Codex CLI-1] 任务完成',
      body: 'Codex CLI (PID:4242)\n持续时间: 2分0秒',
      read: false,
      metadata: {
        legacyType: 'task-complete',
        taskId: 'task-1',
        windowHwnd: 1024,
        aliasOrToolName: '1',
        displayName: 'Codex CLI-1',
        taskStartedAt: 1_000_000,
        toolType: 'codex',
        eventId: historyEntry!.id
      }
    }))
    expect(send).not.toHaveBeenCalledWith('notification:new', expect.anything())
    expect(send).toHaveBeenCalledWith('notify:statusbar', expect.objectContaining({
      id: historyEntry?.id,
      occurrenceCount: 1
    }))
    expect(send).toHaveBeenCalledWith('notify:stream', expect.objectContaining({
      id: historyEntry?.id,
      occurrenceCount: 1
    }))
    expect(getUnifiedNotificationService().list({ includeDismissed: true })).toHaveLength(1)

    send.mockClear()
    await getUnifiedNotificationService().invokeAction({
      id: historyEntry!.id,
      actionId: historyEntry!.actions![0]!.action
    })
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, {
      taskId: 'task-1',
      taskStartedAt: 1_000_000,
      toolType: 'codex',
      eventId: historyEntry!.id
    })

    service.destroy()
  })

  it('restores persisted completion actions after restart', async () => {
    const id = '00000000-0000-4000-8000-000000000016'
    const unified = getUnifiedNotificationService()
    unified.hydrate([{
      id,
      level: 'INFO',
      ts: 2_000,
      source: 'ai-task',
      instanceId: 'task-restart',
      title: '[Codex CLI-1] 任务完成',
      body: 'Codex CLI\n持续时间: 1秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000016',
      context: {
        legacyType: 'task-complete',
        taskId: 'task-restart',
        taskStartedAt: 1_000,
        toolType: 'codex',
        eventId: id,
        windowHwnd: 2048
      },
      actions: [{ label: '打开', actionId: `legacy-focus:${id}` }],
      occurrenceCount: 1,
      dismissedAt: null
    }])
    const service = new NotificationService(mainWindow as never)

    await unified.invokeAction({ id, actionId: `legacy-focus:${id}` })

    expect(send).toHaveBeenCalledWith(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, {
      taskId: 'task-restart',
      taskStartedAt: 1_000,
      toolType: 'codex',
      eventId: id
    })
    expect(send).toHaveBeenCalledWith('notification:focus-window', 2048)
    expect(show).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledTimes(1)
    service.destroy()
  })

  it('routes native task-generation navigation through the existing selection/ack queue without raw HWND focus', async () => {
    const service = new NotificationService(mainWindow as never)
    await service.notifyTaskComplete('Codex CLI', 1_000, '1', 'task-native-generation', 2048, 4242, {
      transitionId: 'ai-task-complete:native-generation-proof', taskStartedAt: 1_000, toolType: 'codex'
    })
    const [entry] = service.getHistory()
    send.mockClear()
    await getUnifiedNotificationService().invokeAction({ id: entry!.id, actionId: entry!.actions![0]!.action }, 'os-notification')
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, {
      taskId: 'task-native-generation', taskStartedAt: 1_000, toolType: 'codex', eventId: entry!.id
    })
    expect(send).not.toHaveBeenCalledWith('notification:focus-window', expect.anything())
    await getUnifiedNotificationService().invokeAction({ id: entry!.id,
      actionId: notificationNavigationAckActionId(entry!.id, 'selected') })
    expect(service.getHistory()[0]?.read).toBe(true)
    service.destroy()
  })

  it('restores a clicked but unacknowledged navigation intent after a main-process restart', async () => {
    let now = 10_000
    const firstService = new NotificationService(undefined, undefined, {
      now: () => now,
      navigationIntentTtlMs: 1_000,
      navigationRetryMs: 20
    })
    const unified = getUnifiedNotificationService()
    await firstService.notifyTaskComplete('Codex CLI', 1_000, '1', 'task-restart', undefined, undefined, {
      transitionId: 'ai-task-complete:restart-proof',
      taskStartedAt: 1_000,
      toolType: 'codex'
    })
    const notification = firstService.getHistory()[0]!
    await unified.invokeAction({ id: notification.id, actionId: notification.actions![0]!.action })

    expect(unified.list({ includeDismissed: true })[0]).toEqual(expect.objectContaining({
      dismissedAt: null,
      context: expect.objectContaining({
        navigationRequestedAt: now,
        navigationExpiresAt: now + 1_000
      })
    }))
    firstService.destroy()
    send.mockClear()

    const restoredService = new NotificationService(mainWindow as never, undefined, {
      now: () => now,
      navigationIntentTtlMs: 1_000,
      navigationRetryMs: 20
    })
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, expect.objectContaining({
      eventId: notification.id,
      taskId: 'task-restart'
    }))

    await unified.invokeAction({
      id: notification.id,
      actionId: notificationNavigationAckActionId(notification.id, 'selected')
    })
    expect(unified.list({ includeDismissed: true })[0]?.dismissedAt).toEqual(expect.any(Number))
    restoredService.destroy()
    now += 1
  })

  it('deduplicates only an exact completion transition and keeps later transitions distinct', async () => {
    const service = new NotificationService(mainWindow as never)
    const firstTransition = {
      transitionId: 'ai-task-complete:codex:task-1:100:1:200',
      taskStartedAt: 100,
      toolType: 'codex' as const
    }

    await service.notifyTaskComplete('Codex CLI', 1000, '1', 'task-1', 1024, 4242, firstTransition)
    await service.notifyTaskComplete('Codex CLI', 1000, '1', 'task-1', 1024, 4242, firstTransition)
    await service.notifyTaskComplete('Codex CLI', 1000, '1', 'task-1', 1024, 4242, {
      ...firstTransition,
      transitionId: 'ai-task-complete:codex:task-1:100:2:300'
    })

    const unifiedHistory = getUnifiedNotificationService().list({ includeDismissed: true })
    expect(unifiedHistory).toHaveLength(2)
    expect(unifiedHistory.every(item => item.occurrenceCount === 1)).toBe(true)
    expect(new Set(unifiedHistory.map(item => item.context?.eventId)).size).toBe(2)
    expect(service.getHistory()).toHaveLength(2)

    service.destroy()
  })

  it('resends the FIFO head until an idempotent renderer ACK advances the queue', async () => {
    vi.useFakeTimers()
    const service = new NotificationService(undefined, undefined, {
      navigationRetryMs: 20,
      navigationIntentTtlMs: 1_000
    })
    const unified = getUnifiedNotificationService()

    await service.notifyTaskComplete('Codex CLI', 1000, '1', 'task-1', undefined, undefined, {
      transitionId: 'ai-task-complete:codex:task-1:100:1:200',
      taskStartedAt: 100,
      toolType: 'codex'
    })
    const first = service.getHistory()[0]!
    await service.notifyTaskComplete('Gemini CLI', 1000, '2', 'task-2', undefined, undefined, {
      transitionId: 'ai-task-complete:gemini:task-2:200:1:300',
      taskStartedAt: 200,
      toolType: 'gemini-cli'
    })
    const second = service.getHistory()[0]!
    send.mockClear()

    await unified.invokeAction({ id: first.id, actionId: first.actions![0]!.action })
    await unified.invokeAction({ id: second.id, actionId: second.actions![0]!.action })
    const navigationSends = () => send.mock.calls.filter(([channel]) => channel === IPC_CHANNELS_EXT.NAVIGATE_TO_TASK)
    expect(navigationSends()).toEqual([])

    service.setMainWindow(mainWindow as never)
    expect(navigationSends()).toEqual([[IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, expect.objectContaining({ eventId: first.id })]])

    await vi.advanceTimersByTimeAsync(20)
    expect(navigationSends()).toHaveLength(2)
    expect(navigationSends()[1]?.[1]).toEqual(expect.objectContaining({ eventId: first.id }))

    await unified.invokeAction({
      id: first.id,
      actionId: notificationNavigationAckActionId(first.id, 'selected')
    })
    expect(navigationSends()[2]?.[1]).toEqual(expect.objectContaining({ eventId: second.id }))

    await unified.invokeAction({
      id: second.id,
      actionId: notificationNavigationAckActionId(second.id, 'missing')
    })
    await vi.advanceTimersByTimeAsync(40)
    expect(navigationSends()).toHaveLength(3)

    service.destroy()
  })

  it('emits locale-correct built-in notification content before OS delivery', async () => {
    const emitUnified = vi.fn(async (_input: unknown) => ({
      id: '00000000-0000-4000-8000-000000000099',
      suppressed: false,
      aggregated: false,
      occurrenceCount: 1,
      deliveries: []
    }))
    const service = new NotificationService(mainWindow as never, emitUnified, {
      getLocale: () => 'en-US'
    })

    await service.notifyTaskComplete('Codex CLI', 61_000, '1', 'task-1', undefined, 4242, {
      transitionId: 'ai-task-complete:codex:task-1:100:1:200',
      taskStartedAt: 100,
      toolType: 'codex'
    })
    await service.notifyTaskError('Codex CLI', '1', 'task-1', undefined, 4242)
    await service.notifyPortConflict(3000, 'node.exe')
    await service.notifyZombieProcess(2)
    await service.notifyHighResource('node.exe', 90, 2048)
    await service.notifyProjectError('DevHub', 'build failed')

    const payloads = emitUnified.mock.calls.map(([input]) => input)
    expect(payloads[0]).toEqual(expect.objectContaining({
      title: '[Codex CLI-1] task completed',
      body: 'Codex CLI (PID:4242)\nDuration: 1m 1s',
      actions: expect.arrayContaining([expect.objectContaining({ label: 'Open' })])
    }))
    expect(JSON.stringify(payloads)).not.toMatch(/[\u3400-\u9fff]/u)

    service.destroy()
  })

  it('reports overflow and expiry instead of silently overwriting navigation intents', async () => {
    let now = 1_000
    let locale: 'zh-CN' | 'en-US' = 'zh-CN'
    const service = new NotificationService(mainWindow as never, undefined, {
      navigationQueueLimit: 1,
      navigationIntentTtlMs: 100,
      now: () => now,
      getLocale: () => locale
    })
    const unified = getUnifiedNotificationService()

    await service.notifyTaskComplete('Codex CLI', 1000, '1', 'task-1', undefined, undefined, {
      transitionId: 'ai-task-complete:codex:task-1:100:1:200',
      taskStartedAt: 100,
      toolType: 'codex'
    })
    const first = service.getHistory()[0]!
    await service.notifyTaskComplete('Gemini CLI', 1000, '2', 'task-2', undefined, undefined, {
      transitionId: 'ai-task-complete:gemini:task-2:200:1:300',
      taskStartedAt: 200,
      toolType: 'gemini-cli'
    })
    const second = service.getHistory()[0]!

    await unified.invokeAction({ id: first.id, actionId: first.actions![0]!.action })
    await unified.invokeAction({ id: second.id, actionId: second.actions![0]!.action })
    await Promise.resolve()
    expect(unified.list({ includeDismissed: true })).toContainEqual(expect.objectContaining({
      title: 'AI 任务导航队列已满',
      context: expect.objectContaining({ eventId: second.id })
    }))

    now += 101
    locale = 'en-US'
    service.setMainWindow(mainWindow as never)
    await Promise.resolve()
    expect(unified.list({ includeDismissed: true })).toContainEqual(expect.objectContaining({
      title: 'AI task navigation expired',
      context: expect.objectContaining({ eventId: first.id })
    }))

    service.destroy()
  })
})
