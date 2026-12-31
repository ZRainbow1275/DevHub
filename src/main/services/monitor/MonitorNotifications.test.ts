import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { IPC_CHANNELS_EXT, type AITask, type AITaskHistory, type ProcessInfo } from '@shared/types-extended'
import { attachAiTaskNotificationEvents, createProcessResourceNotificationUpdater } from './MonitorNotifications'

afterEach(() => { vi.useRealTimers() })

it('uses current resource settings and locale without carrying duration or cooldown across process generations', () => {
  vi.useFakeTimers()
  let locale: 'en-US' | 'zh-CN' = 'en-US'
  const settings = {
    process: {
      ...DEFAULT_SETTINGS.process, enabled: true,
      memoryWarningThresholdMB: 1024, alertDurationSeconds: 10, alertCooldownMinutes: 1,
    },
    notification: {
      ...DEFAULT_SETTINGS.notification, enabled: true,
      typeToggles: { ...DEFAULT_SETTINGS.notification.typeToggles, 'high-resource': true },
    },
  }
  const observed: ProcessInfo = {
    pid: 42, name: 'node.exe', command: 'node server.js', cpu: 0, memory: 1200,
    startTime: 1, startTimeReal: 100, status: 'running', type: 'dev-server',
  }
  const emitNotification = vi.fn().mockResolvedValue(undefined)
  const updater = createProcessResourceNotificationUpdater({
    getSettings: () => settings, getLocale: () => locale, emitNotification,
  })
  const sample = (at: number): void => {
    vi.setSystemTime(at)
    updater.onUpdate([observed])
  }

  sample(1_000)
  sample(10_999)
  expect(emitNotification).not.toHaveBeenCalled()
  sample(11_000)
  sample(12_000)
  expect(emitNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    level: 'WARN', source: 'system', channels: ['toast', 'statusbar', 'os-notification'],
    instanceId: 'process:42', aggregationKey: 'process-resource:42:100:memory',
    actions: [{ actionId: 'process-resource:open', label: 'Open process monitor' }],
    body: 'node.exe (PID 42) memory is 1200 MB; threshold 1024 MB.',
  }))

  observed.startTimeReal = 200
  locale = 'zh-CN'
  sample(13_000)
  expect(emitNotification).toHaveBeenCalledOnce()
  sample(23_000)
  expect(emitNotification).toHaveBeenLastCalledWith(expect.objectContaining({
    aggregationKey: 'process-resource:42:200:memory', title: '进程资源持续超限',
  }))

  settings.notification.typeToggles['high-resource'] = false
  sample(24_000)
  settings.notification.typeToggles['high-resource'] = true
  sample(25_000)
  expect(emitNotification).toHaveBeenCalledTimes(2)
  sample(35_000)
  expect(emitNotification).toHaveBeenCalledTimes(3)
})

it.each([true, false])('keeps exact completion/error identity and detaches the owner (broadcast %s)', withBroadcast => {
  const tracker = new EventEmitter()
  const unrelated = vi.fn()
  tracker.on('task-completed', unrelated)
  const notifyTaskComplete = vi.fn().mockResolvedValue(undefined)
  const notifyTaskError = vi.fn().mockResolvedValue(undefined)
  const eventId = '11111111-1111-4111-8111-111111111111'
  const notificationEventId = vi.fn(() => eventId)
  const broadcast = vi.fn((channel: string, payload: AITask | AITaskHistory) => ({ channel, payload: { ...payload } }))
  const detach = attachAiTaskNotificationEvents(tracker, {
    getNotificationService: () => ({ notifyTaskComplete, notifyTaskError }),
    getToolDisplayName: () => 'Codex CLI',
    notificationEventId,
    ...(withBroadcast ? { broadcast } : {}),
  })
  const task: AITask = {
    id: 'codex:42', toolType: 'codex', startTime: 1000, pid: 42, windowHwnd: 123, alias: 'Dev',
    status: { state: 'running', lastActivity: 2000 },
    metrics: { cpuHistory: [], outputLineCount: 0, lastOutputTime: 0, idleDuration: 0 },
  }
  const failedTask: AITask = { ...task, status: { state: 'error', lastActivity: 2400 } }
  const history: AITaskHistory = {
    id: task.id, toolType: task.toolType, startTime: task.startTime, endTime: 2500, duration: 1500, status: 'completed',
  }
  const cancelled: AITaskHistory = { ...history, id: 'cancelled', status: 'cancelled' }

  tracker.emit('task-started', task)
  tracker.emit('task-status-changed', failedTask)
  tracker.emit('task-completed', history, task.alias, task.windowHwnd)
  tracker.emit('task-completed', cancelled)

  const transitionId = 'ai-task-complete:codex:codex:42:1000:2500:1500'
  expect(notificationEventId).toHaveBeenCalledExactlyOnceWith(transitionId)
  expect(history.notificationEventId).toBe(eventId)
  expect(notifyTaskError).toHaveBeenCalledExactlyOnceWith('Codex CLI', 'Dev', task.id, 123, 42)
  expect(notifyTaskComplete).toHaveBeenCalledExactlyOnceWith('Codex CLI', 1500, 'Dev', task.id, 123, undefined, {
    transitionId, taskStartedAt: task.startTime, toolType: 'codex',
  })
  expect(broadcast.mock.results.map(result => result.value)).toEqual(withBroadcast ? [
    { channel: 'ai-task:started', payload: task },
    { channel: IPC_CHANNELS_EXT.AI_TASK_STATUS_CHANGED, payload: failedTask },
    { channel: IPC_CHANNELS_EXT.AI_TASK_COMPLETED, payload: { ...history, notificationEventId: eventId } },
    { channel: IPC_CHANNELS_EXT.AI_TASK_COMPLETED, payload: cancelled },
  ] : [])

  detach()
  tracker.emit('task-completed', history)
  tracker.emit('task-status-changed', failedTask)
  expect(unrelated).toHaveBeenCalledTimes(3)
  expect(notifyTaskComplete).toHaveBeenCalledOnce()
  expect(notifyTaskError).toHaveBeenCalledOnce()
  expect(broadcast).toHaveBeenCalledTimes(withBroadcast ? 4 : 0)
})
