import { create } from 'zustand'
import { ProcessInfo, ProcessGroup, SortConfig, SortColumn, ProcessStatusType, ProcessType } from '@shared/types-extended'
import type { PopoutTarget } from '@shared/schemas/r8-runtime'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

export type ProcessDetailNavigation = {
  target: ProcessTarget
  selectionRevision: number
  tab: 'overview' | 'relations' | 'relation-view'
}

interface ProcessParentFields {
  ppid?: unknown
  parentPid?: unknown
}

// source: 02-spec §3.1/§3.4 — the additive deep/rate field subset merged into base rows by PID via
// mergeDeepFields. Only optional deep/rate fields; base identity/metric fields are never overwritten.
export type ProcessDeepFields = Pick<
  ProcessInfo,
  | 'threadCount'
  | 'handleCount'
  | 'priority'
  | 'userName'
  | 'startTimeReal'
  | 'diskReadRate'
  | 'diskWriteRate'
  | 'netRate'
  | 'gpuPercent'
  | 'isSuspended'
  | 'elevatedFieldsAvailable'
>

// Merge only DEFINED deep/rate fields onto a base row. An undefined field never clobbers an existing
// value (so a row keeps its last-known deep value between polls) and never fabricates a value.
function mergeDeepFieldsIntoProcess(base: ProcessInfo, deep: ProcessDeepFields): ProcessInfo {
  const merged: ProcessInfo = { ...base }
  let changed = false
  for (const key of Object.keys(deep) as Array<keyof ProcessDeepFields>) {
    const value = deep[key]
    if (value !== undefined && merged[key] !== value) {
      ;(merged as Record<keyof ProcessDeepFields, unknown>)[key] = value
      changed = true
    }
  }
  return changed ? merged : base
}

interface ProcessIndexes {
  processByPid: Map<number, ProcessInfo>
  childPidsByParentPid: Map<number, number[]>
}

interface ProcessState {
  processes: ProcessInfo[]
  processByPid: Map<number, ProcessInfo>
  childPidsByParentPid: Map<number, number[]>
  groups: ProcessGroup[]
  zombies: ProcessInfo[]
  isScanning: boolean
  lastScanTime: Date | null
  selectedPid: number | null
  selectedProcessTarget: ProcessTarget | null
  selectedProcessSnapshot: ProcessInfo | null
  selectionRevision: number
  detailNavigation: ProcessDetailNavigation | null

  // Sort state (multi-level, max 3)
  sortConfigs: SortConfig[]

  // Filter state
  searchQuery: string
  statusFilters: Set<ProcessStatusType>
  typeFilters: Set<ProcessType>

  // Actions
  setProcesses: (processes: ProcessInfo[]) => void
  setGroups: (groups: ProcessGroup[]) => void
  setZombies: (zombies: ProcessInfo[]) => void
  setScanning: (scanning: boolean) => void
  selectProcess: (pid: number | null) => void
  applySelectionSnapshot: (target: ProcessTarget, revision: number) => boolean
  navigateToDetail: (process: ProcessInfo, tab: ProcessDetailNavigation['tab'], expectedRevision: number) => boolean
  clearDetailNavigation: (intent: ProcessDetailNavigation) => void
  removeProcess: (pid: number, processStartedAt?: number) => void
  // source: 02-spec §3.4/§5.4 — additive merge of deep/rate fields by PID. Does NOT replace the base
  // scan path: only PIDs present in `byPid` AND in the current store are patched, base fields stay.
  mergeDeepFields: (byPid: Map<number, ProcessDeepFields>) => void

  // Sort/Filter Actions
  toggleSort: (column: SortColumn, append: boolean) => void
  clearSort: () => void
  setSearchQuery: (query: string) => void
  toggleStatusFilter: (status: ProcessStatusType) => void
  toggleTypeFilter: (type: ProcessType) => void
  clearFilters: () => void

  // Computed
  getProcessesByProject: (projectId: string) => ProcessInfo[]
  getProcessByPid: (pid: number) => ProcessInfo | undefined
  getChildPidsByParentPid: (parentPid: number) => number[]
  getChildrenByParentPid: (parentPid: number) => ProcessInfo[]
  getTotalResources: () => { cpu: number; memory: number }
  getFilteredAndSortedProcesses: () => ProcessInfo[]
}

// Status priority for sorting
const STATUS_PRIORITY: Record<ProcessStatusType, number> = {
  running: 3,
  idle: 2,
  waiting: 1,
  unknown: 0
}

// Type priority for sorting
const TYPE_PRIORITY: Record<ProcessType, number> = {
  'ai-tool': 5,
  'dev-server': 4,
  'build': 3,
  'database': 2,
  'other': 1
}

function compareProcesses(a: ProcessInfo, b: ProcessInfo, config: SortConfig): number {
  const { column, direction } = config
  const dir = direction === 'asc' ? 1 : -1

  switch (column) {
    case 'name':
      return dir * a.name.localeCompare(b.name)
    case 'pid':
      return dir * (a.pid - b.pid)
    case 'cpu':
      return dir * (a.cpu - b.cpu)
    case 'memory':
      return dir * (a.memory - b.memory)
    case 'port': {
      const aPort = a.port ?? Number.MAX_SAFE_INTEGER
      const bPort = b.port ?? Number.MAX_SAFE_INTEGER
      return dir * (aPort - bPort)
    }
    case 'startTime':
      return dir * (a.startTime - b.startTime)
    case 'status':
      return dir * ((STATUS_PRIORITY[a.status] || 0) - (STATUS_PRIORITY[b.status] || 0))
    case 'type':
      return dir * ((TYPE_PRIORITY[a.type] || 0) - (TYPE_PRIORITY[b.type] || 0))
    // source: 02-spec §3.4 — new deep-field / metric sort columns. Missing values sink to the bottom
    // (UI shows "unavailable", not 0) regardless of sort direction.
    case 'threads':
      return compareOptionalNumber(a.threadCount, b.threadCount, dir)
    case 'handles':
      return compareOptionalNumber(a.handleCount, b.handleCount, dir)
    case 'priority':
      return compareOptionalNumber(a.priority, b.priority, dir)
    case 'user':
      return compareOptionalString(a.userName, b.userName, dir)
    case 'startTimeReal':
      return compareOptionalNumber(a.startTimeReal, b.startTimeReal, dir)
    case 'disk':
      return compareOptionalNumber(diskRateOf(a), diskRateOf(b), dir)
    case 'network':
      return compareOptionalNumber(a.netRate, b.netRate, dir)
    case 'gpu':
      return compareOptionalNumber(a.gpuPercent, b.gpuPercent, dir)
    default:
      return 0
  }
}

// Combined disk rate (read + write) for sort; undefined when neither is available.
function diskRateOf(p: ProcessInfo): number | undefined {
  if (p.diskReadRate === undefined && p.diskWriteRate === undefined) return undefined
  return (p.diskReadRate ?? 0) + (p.diskWriteRate ?? 0)
}

// Missing values always sort last (sink to bottom) irrespective of direction.
function compareOptionalNumber(a: number | undefined, b: number | undefined, dir: number): number {
  const aMissing = a === undefined
  const bMissing = b === undefined
  if (aMissing && bMissing) return 0
  if (aMissing) return 1
  if (bMissing) return -1
  return dir * (a - b)
}

function compareOptionalString(a: string | undefined, b: string | undefined, dir: number): number {
  const aMissing = a === undefined || a.length === 0
  const bMissing = b === undefined || b.length === 0
  if (aMissing && bMissing) return 0
  if (aMissing) return 1
  if (bMissing) return -1
  return dir * a!.localeCompare(b!)
}

function matchesSearch(process: ProcessInfo, query: string): boolean {
  if (!query) return true

  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true

  // Support pid:1234 exact matching
  if (trimmed.startsWith('pid:')) {
    const pidStr = trimmed.slice(4).trim()
    return process.pid.toString() === pidStr
  }

  // Fuzzy match on name, pid, port, command, workingDir
  const searchFields = [
    process.name,
    process.pid.toString(),
    process.port?.toString() || '',
    process.command || '',
    process.workingDir || ''
  ].join(' ').toLowerCase()

  return searchFields.includes(trimmed)
}

function readParentField(process: ProcessInfo, key: keyof ProcessParentFields): unknown {
  if (!Object.prototype.hasOwnProperty.call(process, key)) return undefined
  return (process as unknown as Record<keyof ProcessParentFields, unknown>)[key]
}

function parentPidOf(process: ProcessInfo): number {
  const parentPid = Number(readParentField(process, 'ppid') ?? readParentField(process, 'parentPid') ?? 0)
  return Number.isFinite(parentPid) ? parentPid : 0
}

export function buildProcessIndexes(processes: ProcessInfo[]): ProcessIndexes {
  const processByPid = new Map<number, ProcessInfo>()
  const childPidsByParentPid = new Map<number, number[]>()

  for (const process of processes) {
    processByPid.set(process.pid, process)
    const parentPid = parentPidOf(process)
    const childPids = childPidsByParentPid.get(parentPid) ?? []
    childPids.push(process.pid)
    childPidsByParentPid.set(parentPid, childPids)
  }

  for (const childPids of childPidsByParentPid.values()) {
    childPids.sort((leftPid, rightPid) => {
      const left = processByPid.get(leftPid)
      const right = processByPid.get(rightPid)
      const nameOrder = (left?.name ?? '').localeCompare(right?.name ?? '')
      return nameOrder !== 0 ? nameOrder : leftPid - rightPid
    })
  }

  return { processByPid, childPidsByParentPid }
}

export const useProcessStore = create<ProcessState>((set, get) => ({
  processes: [],
  processByPid: new Map(),
  childPidsByParentPid: new Map(),
  groups: [],
  zombies: [],
  isScanning: false,
  lastScanTime: null,
  selectedPid: null,
  selectedProcessTarget: null,
  selectedProcessSnapshot: null,
  selectionRevision: 0,
  detailNavigation: null,
  sortConfigs: [{ column: 'cpu' as SortColumn, direction: 'desc' as const }],
  searchQuery: '',
  statusFilters: new Set<ProcessStatusType>(),
  typeFilters: new Set<ProcessType>(),

  setProcesses: (processes) =>
    set((state) => {
      if (state.processes === processes) return state
      const selectedProcessSnapshot = state.selectedProcessTarget
        ? processes.find(process =>
            process.pid === state.selectedProcessTarget?.pid
            && process.startTimeReal === state.selectedProcessTarget?.processStartedAt
          ) ?? state.selectedProcessSnapshot
        : state.selectedProcessSnapshot
      const detailNavigation = state.detailNavigation && processes.some(process =>
        process.pid === state.detailNavigation?.target.pid
        && process.startTimeReal === state.detailNavigation.target.processStartedAt
      ) ? state.detailNavigation : null
      return {
        ...buildProcessIndexes(processes),
        processes,
        lastScanTime: new Date(),
        selectedProcessSnapshot,
        detailNavigation,
        selectionRevision: state.selectionRevision + (state.detailNavigation && !detailNavigation ? 1 : 0)
      }
    }),

  setGroups: (groups) => set((state) => state.groups === groups ? state : { groups }),

  setZombies: (zombies) => set({ zombies }),

  setScanning: (isScanning) => set({ isScanning }),

  selectProcess: (selectedPid) => set((state) => {
    if (selectedPid === null) {
      return { selectedPid: null, selectedProcessTarget: null, selectedProcessSnapshot: null, selectionRevision: state.selectionRevision + 1, detailNavigation: null }
    }
    const selectedProcessSnapshot = state.processByPid.get(selectedPid) ?? null
    const processStartedAt = selectedProcessSnapshot?.startTimeReal
    const selectedProcessTarget = Number.isSafeInteger(processStartedAt) && Number(processStartedAt) > 0
      ? { kind: 'process' as const, pid: selectedPid, processStartedAt: Number(processStartedAt) }
      : null
    return { selectedPid, selectedProcessTarget, selectedProcessSnapshot, selectionRevision: state.selectionRevision + 1, detailNavigation: null }
  }),

  applySelectionSnapshot: (target, selectionRevision) => {
    const current = get()
    const sameTarget = current.selectedProcessTarget?.pid === target.pid
      && current.selectedProcessTarget.processStartedAt === target.processStartedAt
    if (current.selectionRevision > selectionRevision || (current.selectionRevision === selectionRevision && !sameTarget)) return false
    if (current.selectionRevision === selectionRevision && sameTarget) return true
    const row = current.processByPid.get(target.pid)
    const selectedProcessSnapshot = row?.startTimeReal === target.processStartedAt ? row
      : sameTarget ? current.selectedProcessSnapshot : null
    set({ selectedPid: target.pid, selectedProcessTarget: target, selectedProcessSnapshot, selectionRevision, detailNavigation: null })
    return true
  },

  navigateToDetail: (process, tab, expectedRevision) => {
    const current = get()
    const processStartedAt = process.startTimeReal
    const row = current.processByPid.get(process.pid)
    if (
      current.selectionRevision !== expectedRevision
      || !Number.isSafeInteger(process.pid) || process.pid <= 0
      || !Number.isSafeInteger(processStartedAt) || Number(processStartedAt) <= 0
      || (row && row.startTimeReal !== processStartedAt)
    ) return false
    const target: ProcessTarget = { kind: 'process', pid: process.pid, processStartedAt: Number(processStartedAt) }
    const selectionRevision = current.selectionRevision + 1
    set({
      selectedPid: process.pid, selectedProcessTarget: target, selectedProcessSnapshot: row ?? process, selectionRevision,
      detailNavigation: { target, selectionRevision, tab }
    })
    return true
  },

  clearDetailNavigation: (intent) => set(state => state.detailNavigation === intent
    ? { detailNavigation: null, selectionRevision: state.selectionRevision + 1 } : state),

  removeProcess: (pid, processStartedAt) =>
    set((state) => {
      const current = state.processByPid.get(pid)
      if (processStartedAt !== undefined && current?.startTimeReal !== processStartedAt) return state
      const processes = state.processes.filter((p) => p.pid !== pid)
      const clearsSelection = state.selectedPid === pid
      return {
        ...buildProcessIndexes(processes),
        processes,
        zombies: state.zombies.filter((p) => p.pid !== pid),
        selectedPid: clearsSelection ? null : state.selectedPid,
        selectedProcessTarget: clearsSelection ? null : state.selectedProcessTarget,
        selectedProcessSnapshot: clearsSelection ? null : state.selectedProcessSnapshot,
        selectionRevision: state.selectionRevision + (clearsSelection ? 1 : 0),
        detailNavigation: clearsSelection ? null : state.detailNavigation
      }
    }),

  // source: 02-spec §3.4/§5.4 — additive deep/rate merge for the visible/virtualized rows. Patches
  // only matching PIDs; base scan fields are preserved. No-op when nothing actually changes (keeps
  // the reference stable so the virtualized list does not re-render needlessly).
  mergeDeepFields: (byPid) =>
    set((state) => {
      if (byPid.size === 0) return state
      let mutated = false
      const processes = state.processes.map((process) => {
        const deep = byPid.get(process.pid)
        if (
          !deep
          || process.startTimeReal === undefined
          || deep.startTimeReal === undefined
          || process.startTimeReal !== deep.startTimeReal
        ) return process
        const merged = mergeDeepFieldsIntoProcess(process, deep)
        if (merged !== process) mutated = true
        return merged
      })
      if (!mutated) return state
      const selectedProcessSnapshot = state.selectedProcessTarget
        ? processes.find(process =>
            process.pid === state.selectedProcessTarget?.pid
            && process.startTimeReal === state.selectedProcessTarget?.processStartedAt
          ) ?? state.selectedProcessSnapshot
        : state.selectedProcessSnapshot
      return { ...buildProcessIndexes(processes), processes, selectedProcessSnapshot }
    }),

  // Sort: click toggles asc/desc/clear. Shift+click appends (max 3 levels).
  toggleSort: (column, append) =>
    set((state) => {
      const existing = state.sortConfigs.findIndex(s => s.column === column)

      if (append && existing === -1) {
        // Append new sort level (max 3)
        if (state.sortConfigs.length >= 3) return state
        return { sortConfigs: [...state.sortConfigs, { column, direction: 'asc' as const }] }
      }

      if (existing !== -1) {
        const current = state.sortConfigs[existing]
        if (current.direction === 'asc') {
          // asc -> desc
          const updated = [...state.sortConfigs]
          updated[existing] = { column, direction: 'desc' as const }
          return { sortConfigs: updated }
        } else {
          // desc -> remove
          return { sortConfigs: state.sortConfigs.filter((_, i) => i !== existing) }
        }
      }

      // New sort (replace all if not appending)
      return { sortConfigs: [{ column, direction: 'asc' as const }] }
    }),

  clearSort: () => set({ sortConfigs: [] }),

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  toggleStatusFilter: (status) =>
    set((state) => {
      const next = new Set(state.statusFilters)
      if (next.has(status)) {
        next.delete(status)
      } else {
        next.add(status)
      }
      return { statusFilters: next }
    }),

  toggleTypeFilter: (type) =>
    set((state) => {
      const next = new Set(state.typeFilters)
      if (next.has(type)) {
        next.delete(type)
      } else {
        next.add(type)
      }
      return { typeFilters: next }
    }),

  clearFilters: () =>
    set({
      searchQuery: '',
      statusFilters: new Set<ProcessStatusType>(),
      typeFilters: new Set<ProcessType>()
    }),

  getProcessesByProject: (projectId) => {
    return get().processes.filter((p) => p.projectId === projectId)
  },

  getProcessByPid: (pid) => {
    return get().processByPid.get(pid)
  },

  getChildPidsByParentPid: (parentPid) => {
    return get().childPidsByParentPid.get(parentPid) ?? []
  },

  getChildrenByParentPid: (parentPid) => {
    const state = get()
    return (state.childPidsByParentPid.get(parentPid) ?? [])
      .map(pid => state.processByPid.get(pid))
      .filter((process): process is ProcessInfo => process !== undefined)
  },

  getTotalResources: () => {
    const { processes } = get()
    return {
      cpu: processes.reduce((sum, p) => sum + p.cpu, 0),
      memory: processes.reduce((sum, p) => sum + p.memory, 0)
    }
  },

  getFilteredAndSortedProcesses: () => {
    const { processes, sortConfigs, searchQuery, statusFilters, typeFilters } = get()

    // Filter
    let filtered = processes

    if (searchQuery) {
      filtered = filtered.filter(p => matchesSearch(p, searchQuery))
    }

    if (statusFilters.size > 0) {
      filtered = filtered.filter(p => statusFilters.has(p.status))
    }

    if (typeFilters.size > 0) {
      filtered = filtered.filter(p => typeFilters.has(p.type))
    }

    // Sort (multi-level)
    if (sortConfigs.length > 0) {
      filtered = [...filtered].sort((a, b) => {
        for (const config of sortConfigs) {
          const result = compareProcesses(a, b, config)
          if (result !== 0) return result
        }
        return 0
      })
    }

    return filtered
  }
}))
