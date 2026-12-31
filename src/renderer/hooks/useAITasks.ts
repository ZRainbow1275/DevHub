import { useEffect, useCallback, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAITaskStore } from '../stores/aiTaskStore'
import { useScannerStore } from '../stores/scannerStore'
import { AITask, AITaskHistory, DEFAULT_AI_TOOL_CONFIGS, AIToolType } from '@shared/types-extended'
import { isInsidePanelPopout } from '../utils/navigateMonitorTab'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

export function useAITasks(enabled = true) {
  const mountedRef = useRef(true)
  const activeTaskRequestRef = useRef(0)
  const historyRequestRef = useRef(0)
  const statisticsRequestRef = useRef(0)
  const {
    activeTasks,
    history,
    statistics,
    selectedTaskId,
    selectedHistoryEventId,
    detectionConfigs,
    setActiveTasks,
    updateTask,
    addToHistory,
    setHistory,
    setStatistics,
    selectTask,
    setDetectionConfigs,
    getTasksByTool,
    getActiveTaskCount
  } = useAITaskStore(
    useShallow(s => ({
      activeTasks: s.activeTasks,
      history: s.history,
      statistics: s.statistics,
      selectedTaskId: s.selectedTaskId,
      selectedHistoryEventId: s.selectedHistoryEventId,
      detectionConfigs: s.detectionConfigs,
      setActiveTasks: s.setActiveTasks,
      updateTask: s.updateTask,
      addToHistory: s.addToHistory,
      setHistory: s.setHistory,
      setStatistics: s.setStatistics,
      selectTask: s.selectTask,
      setDetectionConfigs: s.setDetectionConfigs,
      getTasksByTool: s.getTasksByTool,
      getActiveTaskCount: s.getActiveTaskCount
    }))
  )

  const fetchActiveTasks = useCallback(async (refresh = false): Promise<AITask[]> => {
    if (!isElectron) return []
    const request = ++activeTaskRequestRef.current
    try {
      if (refresh) {
        const scannerApi = window.devhub.scanner
        if (!scannerApi?.retryScanner) {
          console.warn('Failed to refresh active tasks: E_NOT_READY')
          return useAITaskStore.getState().activeTasks
        }
        const refreshed = await scannerApi.retryScanner('aiTasks')
        if (!refreshed.success) {
          console.warn('Failed to refresh active tasks:', refreshed.error ?? 'E_SCAN_FAILED')
          return useAITaskStore.getState().activeTasks
        }
        if (!mountedRef.current) return useAITaskStore.getState().activeTasks
        const scanner = useScannerStore.getState()
        if (scanner.scannerStatus.aiTasks.ready) setActiveTasks(scanner.aiTasks)
        return useAITaskStore.getState().activeTasks
      }

      const result = await window.devhub.aiTask?.getAll?.() ?? []
      if (!mountedRef.current) return result
      const scanner = useScannerStore.getState()
      if (scanner.scannerStatus.aiTasks.ready && !isInsidePanelPopout()) {
        setActiveTasks(scanner.aiTasks)
        return scanner.aiTasks
      }
      if (request !== activeTaskRequestRef.current) return result
      setActiveTasks(result)
      return result
    } catch (error) {
      console.warn('Failed to fetch active tasks:', error instanceof Error ? error.message : 'Unknown error')
      return refresh ? useAITaskStore.getState().activeTasks : []
    }
  }, [setActiveTasks])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      activeTaskRequestRef.current += 1
      historyRequestRef.current += 1
      statisticsRequestRef.current += 1
    }
  }, [])

  const loadInitialTasks = useCallback(async (): Promise<AITask[]> => {
    const scanner = useScannerStore.getState()
    if (scanner.scannerStatus.aiTasks.ready && !isInsidePanelPopout()) {
      setActiveTasks(scanner.aiTasks)
      return scanner.aiTasks
    }
    return fetchActiveTasks()
  }, [fetchActiveTasks, setActiveTasks])

  useEffect(() => {
    if (!enabled || isInsidePanelPopout()) return

    let previousTasks: AITask[] | null = null
    let previousReady = false
    const syncCanonicalTasks = (scanner: ReturnType<typeof useScannerStore.getState>) => {
      const ready = scanner.scannerStatus.aiTasks.ready
      if (!ready || (previousReady && scanner.aiTasks === previousTasks)) {
        previousReady = ready
        previousTasks = scanner.aiTasks
        return
      }
      previousReady = true
      previousTasks = scanner.aiTasks
      activeTaskRequestRef.current += 1
      setActiveTasks(scanner.aiTasks)
    }

    syncCanonicalTasks(useScannerStore.getState())
    return useScannerStore.subscribe(syncCanonicalTasks)
  }, [enabled, setActiveTasks])

  const fetchHistory = useCallback(async (limit?: number): Promise<AITaskHistory[]> => {
    if (!isElectron) return []
    const request = ++historyRequestRef.current
    try {
      const result = await window.devhub.aiTask?.getHistory?.(limit) ?? []
      if (mountedRef.current && request === historyRequestRef.current) setHistory(result)
      return result
    } catch (error) {
      console.warn('Failed to fetch history:', error instanceof Error ? error.message : 'Unknown error')
      return []
    }
  }, [setHistory])

  const fetchStatistics = useCallback(async () => {
    if (!isElectron) return null
    const request = ++statisticsRequestRef.current
    try {
      const result = await window.devhub.aiTask?.getStatistics?.() ?? null
      if (result && mountedRef.current && request === statisticsRequestRef.current) {
        setStatistics(result)
      }
      return result
    } catch (error) {
      console.warn('Failed to fetch statistics:', error instanceof Error ? error.message : 'Unknown error')
      return null
    }
  }, [setStatistics])

  const getTaskById = useCallback(async (taskId: string): Promise<AITask | undefined> => {
    if (!isElectron) return undefined
    return window.devhub.aiTask?.getById?.(taskId)
  }, [])

  /** Fetch detection config for a tool type (uses static DEFAULT_AI_TOOL_CONFIGS, cached in store) */
  const fetchDetectionConfig = useCallback((toolType: AIToolType) => {
    // Detection configs are static from DEFAULT_AI_TOOL_CONFIGS -- no IPC needed
    if (detectionConfigs[toolType]) return detectionConfigs[toolType]
    const toolKey = toolType as Exclude<AIToolType, 'other'>
    const config = DEFAULT_AI_TOOL_CONFIGS[toolKey]
    if (config) {
      setDetectionConfigs({ ...detectionConfigs, [toolType]: config })
    }
    return config ?? null
  }, [detectionConfigs, setDetectionConfigs])

  useEffect(() => {
    if (!isElectron || !enabled) return

    const devhub = window.devhub
    const updateCanonicalTask = (task: AITask) => {
      const scanner = useScannerStore.getState()
      const canonicalTask = scanner.aiTasks.find(candidate => candidate.id === task.id)
      if (
        scanner.scannerStatus.aiTasks.ready
        && canonicalTask?.startTime !== task.startTime
      ) {
        return
      }
      updateTask(task)
    }

    const unsubStarted = devhub.aiTask?.onStarted?.((task: AITask) => {
      updateCanonicalTask(task)
    })

    const unsubStatusChanged = devhub.aiTask?.onStatusChanged?.((task: AITask) => {
      updateCanonicalTask(task)
    })

    const unsubCompleted = devhub.aiTask?.onCompleted?.((entry: AITaskHistory) => {
      historyRequestRef.current += 1
      addToHistory(entry)
    })

    return () => {
      unsubStarted?.()
      unsubStatusChanged?.()
      unsubCompleted?.()
    }
  }, [enabled, updateTask, addToHistory])

  return {
    activeTasks,
    history,
    statistics,
    selectedTaskId,
    selectedHistoryEventId,
    detectionConfigs,
    fetchActiveTasks,
    loadInitialTasks,
    fetchHistory,
    fetchStatistics,
    getTaskById,
    fetchDetectionConfig,
    selectTask,
    getTasksByTool,
    getActiveTaskCount
  }
}
