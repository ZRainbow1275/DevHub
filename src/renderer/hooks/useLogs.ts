import { useEffect, useCallback } from 'react'
import { useProjectStore } from '../stores/projectStore'
import { LogEntry } from '@shared/types'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
const logSubscriptionCounts = new Map<string, number>()
let detachLogEntryListener: (() => void) | null = null

function retainProjectLogs(projectId: string): () => void {
  if (!isElectron) return () => undefined

  try {
    if (!detachLogEntryListener) {
      detachLogEntryListener = window.devhub.logs.onEntry((entry: LogEntry) => {
        if (logSubscriptionCounts.has(entry.projectId)) {
          useProjectStore.getState().addLog(entry)
        }
      })
    }

    const count = logSubscriptionCounts.get(projectId) ?? 0
    if (count === 0) window.devhub.logs.subscribe(projectId)
    logSubscriptionCounts.set(projectId, count + 1)
  } catch (error) {
    console.warn('Failed to subscribe to logs:', error instanceof Error ? error.message : 'Unknown error')
    if (logSubscriptionCounts.size === 0) {
      detachLogEntryListener?.()
      detachLogEntryListener = null
    }
    return () => undefined
  }

  let released = false
  return () => {
    if (released) return
    released = true
    const count = logSubscriptionCounts.get(projectId) ?? 0
    if (count <= 1) {
      logSubscriptionCounts.delete(projectId)
      try {
        window.devhub.logs.unsubscribe(projectId)
      } catch (error) {
        console.warn('Failed to unsubscribe from logs:', error instanceof Error ? error.message : 'Unknown error')
      }
    } else {
      logSubscriptionCounts.set(projectId, count - 1)
    }

    if (logSubscriptionCounts.size === 0) {
      detachLogEntryListener?.()
      detachLogEntryListener = null
    }
  }
}

export function useLogs(projectId: string | null) {
  const logs = useProjectStore(s => s.logs)
  const clearLogs = useProjectStore(s => s.clearLogs)

  useEffect(() => {
    if (!projectId || !isElectron) return
    return retainProjectLogs(projectId)
  }, [projectId])

  const projectLogs = projectId ? logs.get(projectId) || [] : []

  const handleClearLogs = useCallback(() => {
    if (projectId) {
      clearLogs(projectId)
      if (isElectron) {
        try {
          window.devhub?.logs?.clear?.(projectId)
        } catch (error) {
          console.warn('Failed to clear logs:', error instanceof Error ? error.message : 'Unknown error')
        }
      }
    }
  }, [projectId, clearLogs])

  return {
    logs: projectLogs,
    clearLogs: handleClearLogs
  }
}
