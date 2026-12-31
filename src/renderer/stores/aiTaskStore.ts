import { create } from 'zustand'
import { AITask, AITaskHistory, AIToolType, AIToolDetectionConfig, AITaskStatistics, isAIWorkingTask } from '@shared/types-extended'
import type {
  AITaskNotificationTarget,
  NotificationNavigationOutcome
} from '@shared/schemas/notification'

const MAX_HANDLED_NOTIFICATION_EVENTS = 64
const HANDLED_NOTIFICATION_EVENTS_STORAGE_KEY = 'devhub.ai-task.handled-notification-events.v1'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function loadHandledNotificationEventIds(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const value = JSON.parse(localStorage.getItem(HANDLED_NOTIFICATION_EVENTS_STORAGE_KEY) ?? '[]')
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string' && UUID_PATTERN.test(item)).slice(-MAX_HANDLED_NOTIFICATION_EVENTS)
      : []
  } catch {
    return []
  }
}

function persistHandledNotificationEventIds(eventIds: string[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(HANDLED_NOTIFICATION_EVENTS_STORAGE_KEY, JSON.stringify(eventIds))
  } catch {
    // Navigation remains idempotent for the current renderer lifetime when storage is unavailable.
  }
}

interface AITaskState {
  activeTasks: AITask[]
  history: AITaskHistory[]
  statistics: AITaskStatistics | null
  selectedTaskId: string | null
  selectedTaskStartedAt: number | null
  selectedHistoryEventId: string | null
  handledNotificationEventIds: string[]
  /** Cached per-tool detection configs from backend */
  detectionConfigs: Record<string, AIToolDetectionConfig>

  // Actions
  setActiveTasks: (tasks: AITask[]) => void
  updateTask: (task: AITask) => void
  addToHistory: (entry: AITaskHistory) => void
  setHistory: (history: AITaskHistory[]) => void
  setStatistics: (stats: AITaskStatistics) => void
  selectTask: (taskId: string | null) => void
  selectNotificationTarget: (target: AITaskNotificationTarget) => NotificationNavigationOutcome
  setDetectionConfigs: (configs: Record<string, AIToolDetectionConfig>) => void

  // Computed
  getTasksByTool: (toolType: AIToolType) => AITask[]
  getActiveTaskCount: () => number
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map(item => [item.id, item])).values()]
}

function historyIdentity(entry: AITaskHistory): string {
  return entry.completionEventId ?? `${entry.id}:${entry.startTime}:${entry.endTime}:${entry.status}`
}

function dedupeHistory(items: AITaskHistory[]): AITaskHistory[] {
  return [...new Map(items.map(item => [historyIdentity(item), item])).values()]
}

export const useAITaskStore = create<AITaskState>((set, get) => ({
  activeTasks: [],
  history: [],
  statistics: null,
  selectedTaskId: null,
  selectedTaskStartedAt: null,
  selectedHistoryEventId: null,
  handledNotificationEventIds: loadHandledNotificationEventIds(),
  detectionConfigs: {},

  setActiveTasks: (tasks) =>
    set((state) => {
      const activeTasks = dedupeById(tasks)
      if (
        activeTasks.length === state.activeTasks.length
        && activeTasks.every((task, index) => task === state.activeTasks[index])
      ) {
        return state
      }
      const selectedTask = state.selectedTaskId
        ? activeTasks.find(task => task.id === state.selectedTaskId)
        : undefined
      const selectionMatches = Boolean(
        selectedTask
        && (state.selectedTaskStartedAt === null || selectedTask.startTime === state.selectedTaskStartedAt)
      )
      return {
        activeTasks,
        selectedTaskId: selectionMatches ? selectedTask!.id : null,
        selectedTaskStartedAt: selectionMatches ? selectedTask!.startTime : null
      }
    }),

  updateTask: (updatedTask) =>
    set((state) => {
      const existingIndex = state.activeTasks.findIndex(task => task.id === updatedTask.id)
      if (existingIndex < 0) {
        return { activeTasks: [...state.activeTasks, updatedTask] }
      }
      if (state.activeTasks[existingIndex]!.startTime > updatedTask.startTime) return state
      const replacesSelectedGeneration = state.selectedTaskId === updatedTask.id
        && state.selectedTaskStartedAt !== null
        && state.selectedTaskStartedAt !== updatedTask.startTime
      return {
        activeTasks: state.activeTasks.map(task => task.id === updatedTask.id ? updatedTask : task),
        ...(replacesSelectedGeneration ? { selectedTaskId: null, selectedTaskStartedAt: null } : {})
      }
    }),

  addToHistory: (entry) =>
    set((state) => {
      const completesSelectedGeneration = state.selectedTaskId === entry.id
        && (state.selectedTaskStartedAt === null || state.selectedTaskStartedAt === entry.startTime)
      return {
        history: [entry, ...state.history.filter(item => historyIdentity(item) !== historyIdentity(entry))],
        activeTasks: state.activeTasks.filter(task => (
          task.id !== entry.id || task.startTime !== entry.startTime
        )),
        selectedTaskId: completesSelectedGeneration ? null : state.selectedTaskId,
        selectedTaskStartedAt: completesSelectedGeneration ? null : state.selectedTaskStartedAt
      }
    }),

  setHistory: (history) => set((state) => {
    const nextHistory = dedupeHistory(history)
    return {
      history: nextHistory,
      selectedHistoryEventId: state.selectedHistoryEventId
        && nextHistory.some(entry => entry.notificationEventId === state.selectedHistoryEventId)
        ? state.selectedHistoryEventId
        : null
    }
  }),

  setStatistics: (statistics) => set({ statistics }),

  selectTask: (selectedTaskId) => set((state) => ({
    selectedTaskId,
    selectedHistoryEventId: null,
    selectedTaskStartedAt: selectedTaskId
      ? state.activeTasks.find(task => task.id === selectedTaskId)?.startTime ?? null
      : null
  })),

  selectNotificationTarget: (target) => {
    const state = get()
    if (state.handledNotificationEventIds.includes(target.eventId)) return 'duplicate'

    const current = state.activeTasks.find(task => task.id === target.taskId)
    const liveMatch = current && current.startTime === target.taskStartedAt && current.toolType === target.toolType
      ? current : undefined
    const completedMatch = state.history.find(entry => (
      entry.notificationEventId === target.eventId
      && entry.id === target.taskId
      && entry.startTime === target.taskStartedAt
      && entry.toolType === target.toolType
    ))
    let outcome: NotificationNavigationOutcome
    if (liveMatch || completedMatch) {
      outcome = 'selected'
    } else {
      const prior = current ?? state.history.find(entry => entry.id === target.taskId)
      outcome = prior && (prior.startTime !== target.taskStartedAt || prior.toolType !== target.toolType)
        ? 'stale'
        : 'missing'
    }

    const handledNotificationEventIds = [
      ...state.handledNotificationEventIds.filter(eventId => eventId !== target.eventId),
      target.eventId
    ].slice(-MAX_HANDLED_NOTIFICATION_EVENTS)
    persistHandledNotificationEventIds(handledNotificationEventIds)
    set({
      handledNotificationEventIds,
      selectedTaskId: liveMatch?.id ?? null,
      selectedTaskStartedAt: liveMatch?.startTime ?? null,
      selectedHistoryEventId: liveMatch ? null : completedMatch?.notificationEventId ?? null
    })
    return outcome
  },

  setDetectionConfigs: (detectionConfigs) => set({ detectionConfigs }),

  getTasksByTool: (toolType) => {
    return get().activeTasks.filter((t) => t.toolType === toolType)
  },

  getActiveTaskCount: () => {
    return get().activeTasks.filter(isAIWorkingTask).length
  }
}))
