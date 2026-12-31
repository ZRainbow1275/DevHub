import type { useToast } from '../components/ui/Toast'
import type { useT } from '../hooks/useT'
import { useAITaskStore } from '../stores/aiTaskStore'
import { useProcessStore } from '../stores/processStore'
import { navigateMonitorTab } from './navigateMonitorTab'
import {
  notificationNavigationAckActionId,
  type AITaskNotificationTarget
} from '@shared/schemas/notification'

const NOTIFICATION_HISTORY_LOOKUP_LIMIT = 200

interface AITaskNotificationNavigationDependencies {
  showToast: ReturnType<typeof useToast>['showToast']
  t: ReturnType<typeof useT>['t']
}

export function subscribeAITaskNotificationNavigation({
  showToast,
  t
}: AITaskNotificationNavigationDependencies): () => void {
  const subscribe = window.devhub?.aiTask?.onNavigateToTask
  const subscribeResource = window.devhub?.r8?.notify?.onResourceNavigation
  if (!subscribe && !subscribeResource) return () => undefined

  const pendingEventIds = new Set<string>()
  let disposed = false

  const unsubscribe = subscribe?.((target: AITaskNotificationTarget) => {
    if (disposed) return
    if (pendingEventIds.has(target.eventId)) return
    pendingEventIds.add(target.eventId)
    void (async () => {
      try {
        const store = useAITaskStore.getState()
        let current
        try {
          current = await window.devhub.aiTask.getById?.(target.taskId)
          if (!disposed && current) store.updateTask(current)
        } catch {
          // The canonical renderer snapshot can still resolve the target when the query races reload.
        }
        const matchesLive = current?.id === target.taskId
          && current.startTime === target.taskStartedAt
          && current.toolType === target.toolType
        if (!matchesLive) {
          try {
            const history = await window.devhub.aiTask.getHistory?.(NOTIFICATION_HISTORY_LOOKUP_LIMIT)
            if (!disposed && history) store.setHistory(history)
          } catch {
            // The existing renderer history remains the truthful fallback.
          }
        }
        if (disposed) return

        const outcome = useAITaskStore.getState().selectNotificationTarget(target)
        if (outcome !== 'duplicate') {
          navigateMonitorTab('ai-task', { detail: target })
        }
        if (outcome === 'stale') {
          showToast('warning', t(
            'monitor.aiTask.staleGeneration.description',
            'A newer process generation reused this task id. Open the current session list instead.'
          ))
        } else if (outcome === 'missing') {
          showToast('warning', `${t(
            'monitor.aiTask.staleGeneration.title',
            'The original AI session has ended'
          )} · ${t('monitor.aiTask.empty.sessions', 'No current AI tool sessions detected')}`)
        }

        try {
          await window.devhub?.r8?.notify?.invokeAction?.({
            id: target.eventId,
            actionId: notificationNavigationAckActionId(target.eventId, outcome)
          })
        } catch {
          // Main keeps the intent queued and will resend until an idempotent ACK succeeds or expires.
        }
      } finally {
        pendingEventIds.delete(target.eventId)
      }
    })()
  })
  const unsubscribeResource = subscribeResource?.(target => {
    if (disposed || target.expiresAt <= Date.now()) return
    // Resource warnings have no process identity. Clear any stale/reused PID before opening the list.
    useProcessStore.getState().selectProcess(null)
    navigateMonitorTab('process')
  })
  return () => {
    disposed = true
    pendingEventIds.clear()
    unsubscribe?.()
    unsubscribeResource?.()
  }
}
