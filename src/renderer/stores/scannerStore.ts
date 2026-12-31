import { create } from 'zustand'
import {
  ProcessInfo,
  PortInfo,
  WindowInfo,
  WindowInventoryVersion,
  WindowScannerDiff,
  AITask,
  SystemSummary,
  ScannerCacheSnapshot,
  ScannerDiff,
  ScannerType,
  createPortInfoIdentity
} from '@shared/types-extended'
import { processGenerationInventorySchema, processScanModeStateSchema, type ProcessGeneration } from '@shared/schemas/system-monitor'
import { useScanModeStore } from './scanModeStore'
import { useProcessStore } from './processStore'

// ============ Init Status ============

export type InitStatus = 'loading' | 'partial' | 'ready' | 'error'

interface ScannerTypeStatus extends WindowInventoryVersion {
  ready: boolean
  count: number
  error: string | null
  lastUpdated?: number
}

// ============ Previous Summary (for delta display) ============

interface SummaryDelta {
  processCount: number
  activePortCount: number
  windowCount: number
  aiToolCount: number
}

// ============ Store Interface ============

interface ScannerState {
  // Data
  processes: ProcessInfo[]
  processGenerations: ProcessGeneration[] | null
  ports: PortInfo[]
  windows: WindowInfo[]
  aiTasks: AITask[]
  summary: SystemSummary

  // Status
  initStatus: InitStatus
  scannerStatus: Record<ScannerType, ScannerTypeStatus>
  summaryDelta: SummaryDelta

  // Previous summary values (for computing delta)
  _prevSummary: SystemSummary | null

  // Actions
  initialize: () => Promise<void>
  applySnapshot: (snapshot: ScannerCacheSnapshot, windowsAtRequest?: ScannerTypeStatus) => void
  applyProcessesDiff: (diff: ScannerDiff<ProcessInfo>) => void
  applyPortsDiff: (diff: ScannerDiff<PortInfo>) => void
  applyWindowsDiff: (diff: WindowScannerDiff) => 'gap' | undefined
  applyWindowInventory: (data: WindowInfo[], windowRevision: number) => void
  applyAiTasksDiff: (diff: ScannerDiff<AITask>) => void
  updateSummary: (summary: SystemSummary) => void
  setScannerTypeReady: (type: ScannerType, count: number) => void
  setScannerTypeError: (type: ScannerType, error: string) => void
}

// ============ Helper: apply diff to array ============

function applyDiffToArray<T>(
  current: T[],
  diff: ScannerDiff<T>,
  getId: (item: T) => string
): T[] {
  if (!diff.hasChanges) return current

  const result = new Map(current.map(item => [getId(item), item]))

  // Remove
  for (const removed of diff.removed) {
    result.delete(getId(removed))
  }

  // Add
  for (const added of diff.added) {
    result.set(getId(added), added)
  }

  // Update
  for (const update of diff.updated) {
    const existing = result.get(update.id)
    if (existing) {
      result.set(update.id, { ...existing, ...update.changes } as T)
    }
  }

  return Array.from(result.values())
}

// ============ Default Summary ============

const defaultSummary: SystemSummary = {
  processCount: 0,
  activePortCount: 0,
  windowCount: 0,
  aiToolCount: 0,
  cpuTotal: 0,
  memoryUsedPercent: 0
}

const defaultScannerStatus: Record<ScannerType, ScannerTypeStatus> = {
  processes: { ready: false, count: 0, error: null },
  ports: { ready: false, count: 0, error: null },
  windows: { ready: false, count: 0, error: null },
  aiTasks: { ready: false, count: 0, error: null }
}

function hydrateProcessScanState(input: unknown): boolean {
  const current = useScanModeStore.getState()
  if (input === undefined) return !current.authoritative
  const parsed = processScanModeStateSchema.safeParse(input)
  return parsed.success && current.hydrate(parsed.data)
}

// ============ Store ============

export const useScannerStore = create<ScannerState>((set, get) => ({
  processes: [],
  processGenerations: null,
  ports: [],
  windows: [],
  aiTasks: [],
  summary: defaultSummary,
  initStatus: 'loading',
  scannerStatus: { ...defaultScannerStatus },
  summaryDelta: { processCount: 0, activePortCount: 0, windowCount: 0, aiToolCount: 0 },
  _prevSummary: null,

  applySnapshot: (snapshot, windowsAtRequest) => {
    const generations = snapshot.processes.processGenerations === undefined
      ? null : processGenerationInventorySchema.safeParse(snapshot.processes.processGenerations)
    const applyProcesses = (generations === null || generations.success)
      && hydrateProcessScanState(snapshot.processes.processScanState)
    const current = get()
    const previousWindows = current.scannerStatus.windows
    const { lastUpdated, error, windowRevision } = snapshot.windows
    const lastSnapshot = previousWindows.lastUpdated ?? 0
    // Full inventories may jump revisions. An error describes the most recent
    // successful revision; recovery always publishes a new one.
    const acceptWindows = windowRevision !== undefined
      ? lastUpdated > 0 && Number.isSafeInteger(windowRevision) && (
          windowRevision > (previousWindows.windowRevision ?? 0)
          || (windowRevision === previousWindows.windowRevision && error !== null && error !== previousWindows.error)
        )
      : previousWindows.windowRevision === undefined && (!windowsAtRequest || windowsAtRequest === previousWindows)
        && (lastUpdated > lastSnapshot || (lastUpdated === lastSnapshot && error !== previousWindows.error))
    const windowsReady = lastUpdated > 0 && error === null
    const seedCache = windowRevision !== undefined
      ? windowRevision > (previousWindows.windowRevision ?? 0)
      : lastUpdated > 0 && !lastSnapshot && !previousWindows.ready
    const windows = acceptWindows && (windowsReady || seedCache) ? snapshot.windows.data : current.windows
    const windowStatus = acceptWindows
      ? { ready: windowsReady, count: windows.length, error, lastUpdated, windowRevision }
      : previousWindows
    const allReady =
      (applyProcesses ? snapshot.processes.lastUpdated > 0 && snapshot.processes.error === null : current.scannerStatus.processes.ready) &&
      snapshot.ports.lastUpdated > 0 && snapshot.ports.error === null &&
      windowStatus.ready

    set({
      processes: applyProcesses ? snapshot.processes.data : current.processes,
      processGenerations: applyProcesses
        ? generations?.success ? generations.data : null
        : current.processGenerations,
      ports: snapshot.ports.data,
      windows,
      aiTasks: snapshot.aiTasks.data,
      summary: snapshot.systemSummary,
      _prevSummary: snapshot.systemSummary,
      initStatus: allReady ? 'ready' : 'partial',
      scannerStatus: {
        processes: {
          ready: applyProcesses ? snapshot.processes.lastUpdated > 0 && snapshot.processes.error === null : current.scannerStatus.processes.ready,
          count: applyProcesses ? snapshot.processes.data.length : current.scannerStatus.processes.count,
          error: applyProcesses ? snapshot.processes.error : current.scannerStatus.processes.error
        },
        ports: {
          ready: snapshot.ports.lastUpdated > 0 && snapshot.ports.error === null,
          count: snapshot.ports.data.length,
          error: snapshot.ports.error
        },
        windows: windowStatus,
        aiTasks: {
          ready: snapshot.aiTasks.lastUpdated > 0 && snapshot.aiTasks.error === null,
          count: snapshot.aiTasks.data.length,
          error: snapshot.aiTasks.error
        }
      }
    })
    if (applyProcesses) useProcessStore.getState().setProcesses(snapshot.processes.data)
  },

  initialize: async () => {
    try {
      const windowsAtRequest = get().scannerStatus.windows
      // Subscribe to background scanner events
      window.devhub?.scanner?.subscribe()

      // Request initial snapshot
      const snapshot = await window.devhub?.scanner?.getSnapshot()
      if (!snapshot) {
        return
      }

      get().applySnapshot(snapshot, windowsAtRequest)
    } catch (err) {
      console.error('Scanner store initialization failed:', err)
      set({ initStatus: 'error' })
    }
  },

  applyProcessesDiff: (diff) => {
    const generations = diff.processGenerations === undefined
      ? null : processGenerationInventorySchema.safeParse(diff.processGenerations)
    if (generations && !generations.success) return
    if (!hydrateProcessScanState(diff.processScanState)) return
    if (!diff.hasChanges && generations === null) return
    set((state) => {
      const processes = applyDiffToArray<ProcessInfo>(state.processes, diff, (p) => String(p.pid))
      return {
        processes,
        processGenerations: generations?.success ? generations.data : null,
        scannerStatus: {
          ...state.scannerStatus,
          processes: { ready: true, count: processes.length, error: null }
        }
      }
    })
    if (diff.hasChanges) useProcessStore.getState().setProcesses(get().processes)
    // Check if we should transition to ready
    checkAndTransitionToReady(get, set)
  },

  applyPortsDiff: (diff) => {
    set((state) => {
      const ports = diff.hasChanges
        ? applyDiffToArray<PortInfo>(state.ports, diff, createPortInfoIdentity)
        : state.ports
      return {
        ports,
        scannerStatus: {
          ...state.scannerStatus,
          ports: { ready: true, count: ports.length, error: null }
        }
      }
    })
    checkAndTransitionToReady(get, set)
  },

  applyWindowInventory: (windows, windowRevision) => {
    if (!Number.isSafeInteger(windowRevision) || windowRevision <= (get().scannerStatus.windows.windowRevision ?? 0)) return
    set(state => ({
      windows,
      scannerStatus: {
        ...state.scannerStatus,
        windows: { ready: true, count: windows.length, error: null, windowRevision }
      }
    }))
    checkAndTransitionToReady(get, set)
  },

  applyWindowsDiff: (diff) => {
    const previous = get().scannerStatus.windows.windowRevision
    const revision = diff.windowRevision
    if (revision === undefined) {
      if (previous !== undefined) return
    } else {
      if (!Number.isSafeInteger(revision) || revision <= (previous ?? 0)) return
      if (revision !== (previous ?? 0) + 1) return 'gap'
    }
    set((state) => {
      const windows = diff.hasChanges
        ? applyDiffToArray<WindowInfo>(state.windows, diff, (w) => String(w.hwnd))
        : state.windows
      return {
        windows,
        scannerStatus: {
          ...state.scannerStatus,
          windows: { ...state.scannerStatus.windows, ready: true, count: windows.length, error: null, windowRevision: revision }
        }
      }
    })
    checkAndTransitionToReady(get, set)
  },

  applyAiTasksDiff: (diff) => {
    if (!diff.hasChanges) return
    set((state) => {
      const aiTasks = applyDiffToArray<AITask>(
        state.aiTasks,
        diff,
        (t) => t.id
      )
      return {
        aiTasks,
        scannerStatus: {
          ...state.scannerStatus,
          aiTasks: { ready: true, count: aiTasks.length, error: null }
        }
      }
    })
    checkAndTransitionToReady(get, set)
  },

  updateSummary: (summary) => {
    set((state) => {
      const prev = state._prevSummary || state.summary
      const delta: SummaryDelta = {
        processCount: summary.processCount - prev.processCount,
        activePortCount: summary.activePortCount - prev.activePortCount,
        windowCount: summary.windowCount - prev.windowCount,
        aiToolCount: summary.aiToolCount - prev.aiToolCount
      }
      return {
        summary,
        summaryDelta: delta,
        _prevSummary: summary
      }
    })
  },

  setScannerTypeReady: (type, count) => {
    set((state) => ({
      scannerStatus: {
        ...state.scannerStatus,
        [type]: { ready: true, count, error: null }
      }
    }))
    checkAndTransitionToReady(get, set)
  },

  setScannerTypeError: (type, error) => {
    set((state) => ({
      scannerStatus: {
        ...state.scannerStatus,
        [type]: { ...state.scannerStatus[type], ready: false, error }
      }
    }))
    checkAndTransitionToReady(get, set)
  }
}))

// ============ Helper: check if all scanners are ready ============

function checkAndTransitionToReady(
  get: () => ScannerState,
  set: (fn: (state: ScannerState) => Partial<ScannerState>) => void
): void {
  const state = get()
  if (state.initStatus === 'ready') return

  const initRequiredScanners: ScannerType[] = ['processes', 'ports', 'windows']
  const allReady = initRequiredScanners
    .map(key => state.scannerStatus[key])
    .every(s => s.ready)

  if (allReady) {
    set(() => ({ initStatus: 'ready' }))
  } else {
    const someReady = Object.values(state.scannerStatus).some(s => s.ready)
    if (someReady && state.initStatus === 'loading') {
      set(() => ({ initStatus: 'partial' }))
    }
  }
}
