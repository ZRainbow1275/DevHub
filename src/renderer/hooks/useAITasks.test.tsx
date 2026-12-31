import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AITask, AITaskHistory } from '@shared/types-extended'
import { useAITaskStore } from '../stores/aiTaskStore'
import { useScannerStore } from '../stores/scannerStore'
import { useAITasks } from './useAITasks'

function createTask(index: number, working = false): AITask {
  const now = Date.now()
  return {
    id: `codex-${index}`,
    toolType: 'codex',
    pid: 20_000 + index,
    startTime: now - 60_000,
    status: {
      state: working ? 'coding' : 'idle',
      lastActivity: now - 1000
    },
    monitorState: working ? 'coding' : 'idle',
    autoName: `Codex CLI-${index}`,
    metrics: {
      cpuHistory: [],
      outputLineCount: 0,
      lastOutputTime: now - 1000,
      idleDuration: working ? 0 : 60_000
    }
  }
}

function createHistory(id: string): AITaskHistory {
  return {
    id,
    taskAlias: id,
    toolType: 'codex',
    projectId: 'project',
    startTime: 1,
    endTime: 2,
    duration: 1,
    status: 'completed',
    summary: id
  }
}

describe('useAITasks scanner snapshot bridge', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/')
    act(() => {
      useAITaskStore.setState({
        activeTasks: [],
        history: [],
        statistics: null,
        selectedTaskId: null,
        detectionConfigs: {}
      })
      useScannerStore.setState(state => ({
        aiTasks: [],
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: false, count: 0, error: null }
        }
      }))
    })
  })

  it('replaces stale event rows with six canonical Codex sessions and one working task', async () => {
    useAITaskStore.setState({
      activeTasks: Array.from({ length: 48 }, (_, index) => createTask(index + 100)),
      selectedTaskId: 'codex-100'
    })
    const canonicalTasks = Array.from({ length: 6 }, (_, index) => createTask(index + 1, index === 0))
    const { result } = renderHook(() => useAITasks())

    act(() => {
      useScannerStore.setState(state => ({
        aiTasks: canonicalTasks,
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: true, count: canonicalTasks.length, error: null }
        }
      }))
    })

    await waitFor(() => expect(result.current.activeTasks).toEqual(canonicalTasks))
    expect(result.current.getActiveTaskCount()).toBe(1)
    expect(useAITaskStore.getState().selectedTaskId).toBeNull()
  })

  it('keeps the authoritative task inventory inside a detached AI panel', async () => {
    window.history.replaceState({}, '', '/?r8PanelPopout=ai-task-detail')
    const authoritativeTasks = Array.from({ length: 6 }, (_, index) => createTask(index + 1, index === 0))
    useAITaskStore.setState({ activeTasks: authoritativeTasks })
    const { result } = renderHook(() => useAITasks())

    act(() => {
      const staleScannerTasks = Array.from({ length: 15 }, (_, index) => createTask(index + 100))
      useScannerStore.setState(state => ({
        aiTasks: staleScannerTasks,
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: true, count: staleScannerTasks.length, error: null }
        }
      }))
    })

    await waitFor(() => expect(result.current.activeTasks).toEqual(authoritativeTasks))
    expect(result.current.getActiveTaskCount()).toBe(1)
  })

  it('keeps hidden AI views frozen and hydrates the current scanner inventory when reactivated', async () => {
    const staleTasks = [createTask(100)]
    const canonicalTasks = [createTask(1, true), createTask(2)]
    useAITaskStore.setState({ activeTasks: staleTasks })
    const { result, rerender } = renderHook(
      ({ enabled }) => useAITasks(enabled),
      { initialProps: { enabled: false } }
    )

    act(() => {
      useScannerStore.setState(state => ({
        aiTasks: canonicalTasks,
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: true, count: canonicalTasks.length, error: null }
        }
      }))
    })
    expect(result.current.activeTasks).toEqual(staleTasks)

    rerender({ enabled: true })
    await waitFor(() => expect(result.current.activeTasks).toEqual(canonicalTasks))
  })

  it('does not let a late initial getAll response overwrite an authoritative scanner snapshot', async () => {
    let resolveGetAll!: (tasks: AITask[]) => void
    const pendingGetAll = new Promise<AITask[]>(resolve => {
      resolveGetAll = resolve
    })
    const originalAiTask = window.devhub.aiTask
    const getAll = vi.fn(() => pendingGetAll)
    window.devhub.aiTask = { ...originalAiTask, getAll }
    const staleTasks = Array.from({ length: 12 }, (_, index) => createTask(index + 100))
    const canonicalTasks = Array.from({ length: 6 }, (_, index) => createTask(index + 1, index === 0))
    try {
      const { result } = renderHook(() => useAITasks())

      let request!: Promise<AITask[]>
      act(() => {
        request = result.current.fetchActiveTasks()
      })
      act(() => {
        useScannerStore.setState(state => ({
          aiTasks: canonicalTasks,
          scannerStatus: {
            ...state.scannerStatus,
            aiTasks: { ready: true, count: canonicalTasks.length, error: null }
          }
        }))
      })
      resolveGetAll(staleTasks)

      await expect(request).resolves.toEqual(canonicalTasks)
      await waitFor(() => expect(result.current.activeTasks).toEqual(canonicalTasks))
      expect(getAll).toHaveBeenCalledOnce()
    } finally {
      window.devhub.aiTask = originalAiTask
    }
  })

  it('routes an explicit refresh through the global scanner owner', async () => {
    const staleTasks = [createTask(100)]
    const freshTasks = [createTask(1, true), createTask(2)]
    const originalAiTask = window.devhub.aiTask
    const originalRetryScanner = window.devhub.scanner.retryScanner
    const scan = vi.fn(async () => freshTasks)
    const retryScanner = vi.fn(async () => {
      useScannerStore.setState(state => ({
        aiTasks: freshTasks,
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: true, count: freshTasks.length, error: null }
        }
      }))
      return { success: true }
    })
    window.devhub.aiTask = { ...originalAiTask, scan }
    Object.assign(window.devhub.scanner, { retryScanner })
    useScannerStore.setState(state => ({
      aiTasks: staleTasks,
      scannerStatus: {
        ...state.scannerStatus,
        aiTasks: { ready: true, count: staleTasks.length, error: null }
      }
    }))
    try {
      const { result } = renderHook(() => useAITasks())

      await act(async () => {
        await expect(result.current.fetchActiveTasks(true)).resolves.toEqual(freshTasks)
      })

      expect(retryScanner).toHaveBeenCalledWith('aiTasks')
      expect(scan).not.toHaveBeenCalled()
      expect(result.current.activeTasks).toEqual(freshTasks)
    } finally {
      window.devhub.aiTask = originalAiTask
      Object.assign(window.devhub.scanner, { retryScanner: originalRetryScanner })
    }
  })

  it('preserves the exact selected generation when an explicit refresh fails', async () => {
    const trusted = createTask(1, true)
    const originalRetryScanner = window.devhub.scanner.retryScanner
    const retryScanner = vi.fn().mockResolvedValue({ success: false, error: 'E_PROVIDER' })
    Object.assign(window.devhub.scanner, { retryScanner })
    act(() => {
      useAITaskStore.getState().setActiveTasks([trusted])
      useAITaskStore.getState().selectTask(trusted.id)
    })
    try {
      const { result } = renderHook(() => useAITasks())

      await act(async () => {
        await expect(result.current.fetchActiveTasks(true)).resolves.toEqual([trusted])
      })

      expect(result.current.activeTasks).toEqual([trusted])
      expect(useAITaskStore.getState()).toMatchObject({
        selectedTaskId: trusted.id,
        selectedTaskStartedAt: trusted.startTime
      })
    } finally {
      Object.assign(window.devhub.scanner, { retryScanner: originalRetryScanner })
    }
  })

  it('ignores a status event from an older generation when the scanner has the canonical task', async () => {
    const canonical = { ...createTask(1, true), startTime: 200 }
    const stale = { ...createTask(1), startTime: 100 }
    let statusListener: ((task: AITask) => void) | null = null
    const originalAiTask = window.devhub.aiTask
    window.devhub.aiTask = {
      ...originalAiTask,
      onStatusChanged: (listener) => {
        statusListener = listener
        return () => { statusListener = null }
      }
    }
    useScannerStore.setState(state => ({
      aiTasks: [canonical],
      scannerStatus: {
        ...state.scannerStatus,
        aiTasks: { ready: true, count: 1, error: null }
      }
    }))
    try {
      const { result } = renderHook(() => useAITasks())
      await waitFor(() => expect(result.current.activeTasks).toEqual([canonical]))

      act(() => {
        statusListener?.(stale)
      })

      expect(result.current.activeTasks).toEqual([canonical])
    } finally {
      window.devhub.aiTask = originalAiTask
    }
  })

  it('keeps the newest history request when an older request completes last', async () => {
    let resolveOld!: (entries: AITaskHistory[]) => void
    let resolveNew!: (entries: AITaskHistory[]) => void
    const oldRequest = new Promise<AITaskHistory[]>(resolve => { resolveOld = resolve })
    const newRequest = new Promise<AITaskHistory[]>(resolve => { resolveNew = resolve })
    const originalAiTask = window.devhub.aiTask
    window.devhub.aiTask = {
      ...originalAiTask,
      getHistory: vi.fn()
        .mockReturnValueOnce(oldRequest)
        .mockReturnValueOnce(newRequest)
    }
    try {
      const { result } = renderHook(() => useAITasks())
      let first!: Promise<AITaskHistory[]>
      let second!: Promise<AITaskHistory[]>
      act(() => {
        first = result.current.fetchHistory()
        second = result.current.fetchHistory()
      })

      resolveNew([createHistory('new')])
      await act(async () => { await second })
      resolveOld([createHistory('old')])
      await act(async () => { await first })

      expect(useAITaskStore.getState().history.map(entry => entry.id)).toEqual(['new'])
    } finally {
      window.devhub.aiTask = originalAiTask
    }
  })

  it('does not let a pending history request erase a newer completion event', async () => {
    let resolveHistory!: (entries: AITaskHistory[]) => void
    let completedListener: ((entry: AITaskHistory) => void) | null = null
    const pendingHistory = new Promise<AITaskHistory[]>(resolve => { resolveHistory = resolve })
    const originalAiTask = window.devhub.aiTask
    window.devhub.aiTask = {
      ...originalAiTask,
      getHistory: vi.fn(() => pendingHistory),
      onCompleted: (listener) => {
        completedListener = listener
        return () => { completedListener = null }
      }
    }
    try {
      const { result } = renderHook(() => useAITasks())
      let request!: Promise<AITaskHistory[]>
      act(() => { request = result.current.fetchHistory() })
      act(() => { completedListener?.(createHistory('completed-now')) })
      resolveHistory([createHistory('old')])
      await act(async () => { await request })

      expect(useAITaskStore.getState().history.map(entry => entry.id)).toEqual(['completed-now'])
    } finally {
      window.devhub.aiTask = originalAiTask
    }
  })
})
