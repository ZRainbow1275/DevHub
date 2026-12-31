import { EventEmitter } from 'events'
import os from 'os'
import { isDeepStrictEqual } from 'node:util'
import {
  ProcessInfo, PortInfo, WindowInfo, AITask, createPortInfoIdentity,
  ScannerDiff, ScannerCacheEntry, SystemSummary, ScannerCacheSnapshot,
  ScannerType, WindowScannerDiff
} from '@shared/types-extended'
import {
  processGenerationInventorySchema,
  processScanModeStateSchema,
  type ProcessScanMode,
  type ProcessScanModeState
} from '@shared/schemas/system-monitor'

// Re-export shared types for backward compatibility
export type { ScannerDiff, ScannerCacheSnapshot, SystemSummary, ScannerType }
export type CacheEntry<T> = ScannerCacheEntry<T>

export interface ProcessInventoryCommit {
  inventoryMode: ProcessScanMode
  scanRevision: number
}

function defaultProcessScanState(): ProcessScanModeState {
  return {
    requestedMode: 'dev',
    effectiveMode: 'dev',
    inventoryMode: 'dev',
    revision: 0,
    scanRevision: 0,
    pending: false,
    stale: false,
    retryable: false
  }
}

// ============ ID Extractors ============

function getProcessId(item: ProcessInfo): string {
  return String(item.pid)
}

function getWindowId(item: WindowInfo): string {
  return String(item.hwnd)
}

function getAITaskId(item: AITask): string {
  return item.id
}

// ============ Diff Computation ============

function shallowDiff<T extends Record<string, unknown>>(
  prev: T,
  next: T,
  valuesEqual: (left: unknown, right: unknown) => boolean = Object.is
): Partial<T> {
  const changes: Partial<T> = {}
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof T>) {
    if (!valuesEqual(prev[key], next[key])) {
      changes[key] = next[key]
    }
  }
  return changes
}

export function computeDiff<T>(
  prev: T[],
  next: T[],
  getId: (item: T) => string,
  valuesEqual?: (left: unknown, right: unknown) => boolean
): ScannerDiff<T> {
  const prevMap = new Map(prev.map(x => [getId(x), x]))
  const nextMap = new Map(next.map(x => [getId(x), x]))

  const added = next.filter(x => !prevMap.has(getId(x)))
  const removed = prev.filter(x => !nextMap.has(getId(x)))
  const updated = next
    .filter(x => prevMap.has(getId(x)))
    .map(x => {
      // computeDiff is called by callers with Scanner item shapes (ProcessInfo,
      // PortInfo, WindowInfo, AITask) that are all plain objects, so they
      // structurally match Record<string, unknown>. The single cast at the
      // call site is safer than dual-as-unknown chains.
      const prevItem = prevMap.get(getId(x))!
      const prevRecord = prevItem as Record<string, unknown>
      const nextRecord = x as Record<string, unknown>
      return {
        id: getId(x),
        changes: shallowDiff(prevRecord, nextRecord, valuesEqual) as Partial<T>
      }
    })
    .filter(x => Object.keys(x.changes).length > 0)

  const hasChanges = added.length > 0 || removed.length > 0 || updated.length > 0

  return { hasChanges, added, removed, updated }
}

// ============ Scanner Cache ============

export class ScannerCache extends EventEmitter {
  private processes: CacheEntry<ProcessInfo> = {
    data: [],
    lastUpdated: 0,
    isScanning: false,
    error: null,
    processScanState: defaultProcessScanState()
  }

  private ports: CacheEntry<PortInfo> = {
    data: [],
    lastUpdated: 0,
    isScanning: false,
    error: null
  }

  private windows: ScannerCacheSnapshot['windows'] = {
    data: [],
    lastUpdated: 0,
    isScanning: false,
    error: null
  }

  private aiTasks: CacheEntry<AITask> = {
    data: [],
    lastUpdated: 0,
    isScanning: false,
    error: null
  }

  constructor() {
    super()
    this.setMaxListeners(30)
  }

  // ---- Getters ----

  getSnapshot(): ScannerCacheSnapshot {
    return {
      processes: { ...this.processes },
      ports: { ...this.ports },
      windows: { ...this.windows },
      aiTasks: { ...this.aiTasks },
      systemSummary: this.computeSummary()
    }
  }

  getProcesses(): ProcessInfo[] {
    return this.processes.data
  }

  getProcessScanState(): ProcessScanModeState {
    return processScanModeStateSchema.parse(
      this.processes.processScanState ?? defaultProcessScanState()
    )
  }

  getPorts(): PortInfo[] {
    return this.ports.data
  }

  getWindows(): WindowInfo[] {
    return this.windows.data
  }

  getAITasks(): AITask[] {
    return this.aiTasks.data
  }

  getScanStatus(): Record<ScannerType, { isScanning: boolean; lastUpdated: number; error: string | null }> {
    return {
      processes: {
        isScanning: this.processes.isScanning,
        lastUpdated: this.processes.lastUpdated,
        error: this.processes.error
      },
      ports: {
        isScanning: this.ports.isScanning,
        lastUpdated: this.ports.lastUpdated,
        error: this.ports.error
      },
      windows: {
        isScanning: this.windows.isScanning,
        lastUpdated: this.windows.lastUpdated,
        error: this.windows.error
      },
      aiTasks: {
        isScanning: this.aiTasks.isScanning,
        lastUpdated: this.aiTasks.lastUpdated,
        error: this.aiTasks.error
      }
    }
  }

  // ---- Setters (with diff) ----

  updateProcesses(data: ProcessInfo[], commit?: ProcessInventoryCommit, inventory: ProcessInfo[] = data): ScannerDiff<ProcessInfo> {
    const currentState = this.getProcessScanState()
    const recoveredFromError = this.processes.error !== null
    const inventoryMode = commit?.inventoryMode ?? currentState.inventoryMode
    const scanRevision = commit?.scanRevision ?? currentState.scanRevision

    // A completed scan from an older intent is never allowed to replace newer rows.
    if (
      scanRevision < currentState.revision
      || scanRevision < currentState.scanRevision
    ) {
      return {
        ...computeDiff(this.processes.data, this.processes.data, getProcessId),
        processScanState: currentState
      }
    }

    const stateAtRevision = scanRevision > currentState.revision
      ? {
          ...currentState,
          requestedMode: inventoryMode,
          effectiveMode: inventoryMode,
          revision: scanRevision
        }
      : currentState
    const intentStale = stateAtRevision.requestedMode !== stateAtRevision.effectiveMode
    const stale = intentStale || stateAtRevision.effectiveMode !== inventoryMode
    const processScanState = processScanModeStateSchema.parse({
      ...stateAtRevision,
      inventoryMode,
      scanRevision,
      pending: false,
      pendingMode: undefined,
      stale,
      // A successful inventory refresh can resolve an inventory-only failure,
      // but it must not turn a non-retryable intent failure (for example a
      // disabled feature flag) into a retryable transition.
      retryable: stale && (intentStale ? stateAtRevision.retryable : true),
      code: stale ? (stateAtRevision.code ?? 'E_INVENTORY_STALE') : undefined,
      reason: stale ? stateAtRevision.reason : undefined
    })
    const processGenerations = processGenerationInventorySchema.parse(inventory
      .filter(process => process.startTimeReal !== undefined)
      .map(process => ({ pid: process.pid, processStartedAt: process.startTimeReal })))
    const stateChanged = !isDeepStrictEqual(currentState, processScanState)
    const generationsChanged = !isDeepStrictEqual(this.processes.processGenerations, processGenerations)
    const diff = {
      ...computeDiff(this.processes.data, data, getProcessId),
      processScanState,
      processGenerations
    }
    this.processes = {
      data,
      lastUpdated: Date.now(),
      isScanning: false,
      error: null,
      processScanState,
      processGenerations
    }
    if (diff.hasChanges || stateChanged || generationsChanged || recoveredFromError) {
      this.emit('processes:updated', diff)
      if (stateChanged) this.emit('processScanState:updated', processScanState)
      if (diff.hasChanges) this.emit('summary:updated', this.computeSummary())
      if (recoveredFromError) this.emit('scanner:recovered', { type: 'processes' })
    }
    return diff
  }

  updateProcessScanState(input: ProcessScanModeState): ProcessScanModeState {
    const next = processScanModeStateSchema.parse(input)
    const current = this.getProcessScanState()
    if (
      next.revision < current.revision
      || next.scanRevision < current.scanRevision
      || isDeepStrictEqual(current, next)
    ) return current

    this.processes = { ...this.processes, processScanState: next }
    const diff: ScannerDiff<ProcessInfo> = {
      hasChanges: false,
      added: [],
      removed: [],
      updated: [],
      processScanState: next
    }
    this.emit('processes:updated', diff)
    this.emit('processScanState:updated', next)
    return next
  }

  updatePorts(data: PortInfo[]): ScannerDiff<PortInfo> {
    const recoveredFromError = this.ports.error !== null
    const diff = computeDiff(this.ports.data, data, createPortInfoIdentity)
    this.ports = {
      data,
      lastUpdated: Date.now(),
      isScanning: false,
      error: null
    }
    if (diff.hasChanges || recoveredFromError) {
      this.emit('ports:updated', diff)
      if (diff.hasChanges) this.emit('summary:updated', this.computeSummary())
      if (recoveredFromError) this.emit('scanner:recovered', { type: 'ports' })
    }
    return diff
  }

  updateWindows(data: WindowInfo[], source: 'background' | 'manual' = 'background'): WindowScannerDiff {
    const recoveredFromError = this.windows.error !== null
    const diff: WindowScannerDiff = computeDiff(this.windows.data, data, getWindowId, isDeepStrictEqual)
    // Idle background reads need no event. A manual reply (even unchanged or
    // empty) is a new baseline, so every renderer must see the same sequence.
    const publish = diff.hasChanges || recoveredFromError || source === 'manual' || !this.windows.lastUpdated
    const windowRevision = (this.windows.windowRevision ?? 0) + (publish ? 1 : 0)
    diff.windowRevision = windowRevision
    this.windows = {
      data,
      windowRevision,
      lastUpdated: Date.now(),
      isScanning: false,
      error: null
    }
    if (publish) {
      this.emit('windows:updated', diff)
      if (diff.hasChanges) this.emit('summary:updated', this.computeSummary())
      if (recoveredFromError) this.emit('scanner:recovered', { type: 'windows' })
    }
    return diff
  }

  updateAITasks(data: AITask[]): ScannerDiff<AITask> {
    const snapshot = structuredClone(data)
    const diff = computeDiff(this.aiTasks.data, snapshot, getAITaskId, isDeepStrictEqual)
    this.aiTasks = {
      data: snapshot,
      lastUpdated: Date.now(),
      isScanning: false,
      error: null
    }
    if (diff.hasChanges) {
      this.emit('aiTasks:updated', diff)
      this.emit('summary:updated', this.computeSummary())
    }
    return diff
  }

  // ---- Scanning state ----

  setScanning(type: ScannerType, isScanning: boolean): void {
    this[type].isScanning = isScanning
    this.emit('scanning:changed', { type, isScanning })
  }

  setError(type: ScannerType, error: string): void {
    this[type].error = error
    this[type].isScanning = false
    this.emit('scanner:error', { type, error })
  }

  // ---- Summary computation ----

  private computeSummary(): SystemSummary {
    const processes = this.processes.data
    const ports = this.ports.data
    const windows = this.windows.data
    const aiTasks = this.aiTasks.data

    // Count unique listening ports
    const listeningPorts = new Set(
      ports.filter(p => p.state === 'LISTENING').map(p => p.port)
    )

    const cpuTotal = processes.reduce((sum, p) => sum + p.cpu, 0)
    // p.memory is per-process RSS in MB (see SystemProcessScanner: memoryBytes / 1024 / 1024).
    // Express memoryUsedPercent as a true percentage of total system RAM, clamped to 0-100.
    const totalMemoryMb = processes.reduce((sum, p) => sum + p.memory, 0)
    const totalSystemMb = os.totalmem() / (1024 * 1024)
    const memoryUsedPercent = totalSystemMb > 0
      ? Math.min(100, Math.max(0, Math.round((totalMemoryMb / totalSystemMb) * 100)))
      : 0

    return {
      processCount: processes.length,
      activePortCount: listeningPorts.size,
      windowCount: windows.length,
      aiToolCount: aiTasks.length,
      cpuTotal: Math.round(cpuTotal * 10) / 10,
      memoryUsedPercent
    }
  }

  // ---- Cleanup ----

  cleanup(): void {
    this.removeAllListeners()
    this.processes = {
      data: [],
      lastUpdated: 0,
      isScanning: false,
      error: null,
      processScanState: defaultProcessScanState()
    }
    this.ports = { data: [], lastUpdated: 0, isScanning: false, error: null }
    // Invalidate the old diff base even if this cache is started again.
    this.windows = { data: [], lastUpdated: 0, isScanning: false, error: null, windowRevision: (this.windows.windowRevision ?? 0) + 1 }
    this.aiTasks = { data: [], lastUpdated: 0, isScanning: false, error: null }
  }
}
