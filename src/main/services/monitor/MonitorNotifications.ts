import type { EventEmitter } from 'node:events'
import type { DevhubNotification } from '@shared/schemas/notification'
import type { AppSettings } from '@shared/types'
import { IPC_CHANNELS_EXT, type AITask, type AITaskHistory, type AIToolType, type ProcessInfo } from '@shared/types-extended'
import type { NotificationService } from '../NotificationService'
import { ProcessResourceAlertTracker } from '../ProcessResourceAlertTracker'

interface ProcessResourceNotificationOptions {
  getSettings: () => Pick<AppSettings, 'process' | 'notification'>
  getLocale: () => 'zh-CN' | 'en-US'
  emitNotification: (input: Pick<DevhubNotification,
    'level' | 'source' | 'instanceId' | 'title' | 'body' | 'channels' | 'aggregationKey' | 'actions'>) => Promise<unknown>
}

export function createProcessResourceNotificationUpdater({
  getSettings, getLocale, emitNotification
}: ProcessResourceNotificationOptions) {
  const tracker = new ProcessResourceAlertTracker()

  return {
    onUpdate(processes: readonly ProcessInfo[]): void {
      const settings = getSettings()
      if (!settings.process.enabled || !settings.notification.enabled || settings.notification.typeToggles['high-resource'] === false) {
        tracker.reset()
        return
      }

      const isEnglish = getLocale() === 'en-US'
      for (const alert of tracker.evaluate(processes, settings.process)) {
        const metricLabel = alert.metric === 'cpu' ? 'CPU' : (isEnglish ? 'memory' : '内存')
        const value = alert.metric === 'cpu' ? `${alert.value.toFixed(1)}%` : `${Math.round(alert.value)} MB`
        const threshold = alert.metric === 'cpu' ? `${alert.threshold}%` : `${alert.threshold} MB`
        const priority = alert.blacklisted ? (isEnglish ? 'Priority watchlist. ' : '重点监控名单。') : ''
        void emitNotification({
          level: alert.blacklisted ? 'ERROR' : 'WARN',
          channels: ['toast', 'statusbar', 'os-notification'],
          source: 'system',
          instanceId: `process:${alert.pid}`,
          aggregationKey: `process-resource:${alert.pid}:${alert.processStartedAt ?? 'unknown'}:${alert.metric}`,
          actions: [{ actionId: 'process-resource:open', label: isEnglish ? 'Open process monitor' : '查看进程监控' }],
          title: isEnglish ? 'Process resource threshold sustained' : '进程资源持续超限',
          body: isEnglish
            ? `${priority}${alert.name} (PID ${alert.pid}) ${metricLabel} is ${value}; threshold ${threshold}.`
            : `${priority}${alert.name}（PID ${alert.pid}）${metricLabel}为 ${value}，阈值为 ${threshold}。`,
        }).catch(error => {
          console.warn('Process resource notification failed:', error instanceof Error ? error.message : error)
        })
      }
    },
    reset: () => tracker.reset()
  }
}

interface AiTaskNotificationOptions {
  getNotificationService: () => Pick<NotificationService, 'notifyTaskComplete' | 'notifyTaskError'>
  getToolDisplayName: (toolType: AIToolType) => string
  notificationEventId: (eventKey: string) => string
  broadcast?: (channel: string, payload: AITask | AITaskHistory) => void
}

function completionTransitionId(history: AITaskHistory): string {
  if (history.completionEventId) return history.completionEventId
  return [
    'ai-task-complete',
    history.toolType,
    history.id,
    history.startTime,
    history.endTime,
    history.duration
  ].join(':')
}

export function attachAiTaskNotificationEvents(
  tracker: Pick<EventEmitter, 'on' | 'off'>,
  { getNotificationService, getToolDisplayName, notificationEventId, broadcast }: AiTaskNotificationOptions
): () => void {
  const onTaskStarted = (task: AITask): void => {
    broadcast?.('ai-task:started', task)
  }

  const onTaskStatusChanged = (task: AITask): void => {
    broadcast?.(IPC_CHANNELS_EXT.AI_TASK_STATUS_CHANGED, task)
    if (task.status.state === 'error') {
      const notificationService = getNotificationService()
      const toolName = getToolDisplayName(task.toolType)
      void notificationService.notifyTaskError(toolName, task.alias, task.id, task.windowHwnd, task.pid).catch(error => {
        console.error('Failed to emit AI task error notification:', error)
      })
    }
  }

  const onTaskCompleted = (history: AITaskHistory, taskAlias?: string, taskWindowHwnd?: number): void => {
    const transitionId = completionTransitionId(history)
    if (history.status === 'completed') history.notificationEventId = notificationEventId(transitionId)
    broadcast?.(IPC_CHANNELS_EXT.AI_TASK_COMPLETED, history)

    if (history.status !== 'completed') return

    const notificationService = getNotificationService()
    const toolName = getToolDisplayName(history.toolType)
    void notificationService.notifyTaskComplete(
      toolName,
      history.duration,
      taskAlias,
      history.id,
      taskWindowHwnd,
      undefined, // PID is available only from a live task.
      { transitionId, taskStartedAt: history.startTime, toolType: history.toolType }
    ).catch(error => {
      console.error('Failed to emit AI completion notification:', error)
    })
  }

  tracker.on('task-started', onTaskStarted)
  tracker.on('task-status-changed', onTaskStatusChanged)
  tracker.on('task-completed', onTaskCompleted)
  return () => {
    tracker.off('task-started', onTaskStarted)
    tracker.off('task-status-changed', onTaskStatusChanged)
    tracker.off('task-completed', onTaskCompleted)
  }
}
