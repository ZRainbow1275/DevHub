import { useEffect, useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProcessStore } from '../stores/processStore'
import { useScannerStore } from '../stores/scannerStore'
import { ProcessInfo, ProcessGroup, ProcessDeepDetail, ProcessConnectionsResult, ProcessEnvironmentResult, ProcessModulesResult, AccessReport, type ProcessPriority } from '@shared/types-extended'
import { processScanModeStateSchema } from '@shared/schemas/system-monitor'
import {
  processShortHistoryResultSchema,
  popoutProcessTargetSchema,
  processRelationshipResultSchema,
  processTerminationResultSchema,
  type PopoutTarget,
  type ProcessShortHistoryResult,
  type ProcessRelationshipResult,
  type ProcessTerminationResult,
  type ProcessZombieCleanupResult,
} from '@shared/schemas/r8-runtime'
import { useScanModeStore } from '../stores/scanModeStore'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
let processGroupsSource: unknown = null
let cachedProcessGroups: ProcessGroup[] | null = null
let processGroupsRequest: Promise<ProcessGroup[]> | null = null
let processGroupsRequestSource: unknown = null
let processDetailSource: unknown = null
let processScanRevision = 0
const processDetailCache = new Map<string, { expiresAt: number; value: ProcessDeepDetail | null }>()
const processDetailRequests = new Map<string, Promise<ProcessDeepDetail | null>>()
const PROCESS_DETAIL_CACHE_TTL_MS = 2_000
const PROCESS_DETAIL_CACHE_LIMIT = 64
type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

function terminationBridgeFailure(error: unknown, target: ProcessTarget): ProcessTerminationResult {
  const reason = (error instanceof Error ? error.message : String(error || 'Process termination bridge failed.')).slice(0, 512)
  const errorCode = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : reason.match(/^(E_[A-Z_]+)\b/)?.[1]
  const code = errorCode === 'E_NOT_READY'
    || errorCode === 'E_STALE'
    || errorCode === 'E_PROTECTED'
    || errorCode === 'E_TIMEOUT'
    || errorCode === 'E_REMAINING'
    || errorCode === 'E_ACCESS'
    || errorCode === 'E_FAILED'
    ? errorCode
    : 'E_FAILED'
  return processTerminationResultSchema.parse({
    success: false,
    code,
    retryable: code !== 'E_STALE' && code !== 'E_PROTECTED',
    reason: reason || 'Process termination bridge failed.',
    target,
  })
}

function invalidateProcessDetail(pid: number): void {
  const prefix = `${pid}:`
  for (const key of processDetailCache.keys()) if (key.startsWith(prefix)) processDetailCache.delete(key)
  for (const key of processDetailRequests.keys()) if (key.startsWith(prefix)) processDetailRequests.delete(key)
}

function processProbeKey(pid: number, processStartedAt: number): string {
  return `${pid}:${processStartedAt}`
}

function createProbeRequest(pid: number, processStartedAt?: number, force = false) {
  return { pid, processStartedAt, force, requestId: globalThis.crypto.randomUUID() }
}

function throwIfProbeAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  throw error
}

function cancelProbeOnAbort(requestId: string, signal?: AbortSignal): () => void {
  if (!signal) return () => undefined
  const cancel = () => { void window.devhub.systemProcess?.cancelProbe?.(requestId) }
  signal.addEventListener('abort', cancel, { once: true })
  return () => signal.removeEventListener('abort', cancel)
}

function applyVersionedProcessSnapshot(snapshot: Awaited<ReturnType<NonNullable<typeof window.devhub.scanner>['getSnapshot']>>): ProcessInfo[] | null {
  if (!snapshot) return null
  const parsedState = processScanModeStateSchema.safeParse(snapshot.processes.processScanState)
  if (!parsedState.success) {
    console.error('Process snapshot missing validated scan-mode metadata')
    return null
  }

  const currentState = useScanModeStore.getState()
  if (
    parsedState.data.revision < currentState.revision
    || parsedState.data.scanRevision < currentState.scanRevision
  ) {
    console.warn('Ignored stale process snapshot', {
      revision: parsedState.data.revision,
      scanRevision: parsedState.data.scanRevision,
      currentRevision: currentState.revision,
      currentScanRevision: currentState.scanRevision
    })
    return null
  }

  useScannerStore.getState().applySnapshot(snapshot)
  return snapshot.processes.data
}

export function useSystemProcesses(enabled = true) {
  const {
    processes,
    groups,
    zombies,
    isScanning,
    lastScanTime,
    selectedPid,
    sortConfigs,
    searchQuery,
    statusFilters,
    typeFilters,
    setGroups,
    setZombies,
    setScanning,
    selectProcess,
    removeProcess,
    mergeDeepFields,
    toggleSort,
    clearSort,
    setSearchQuery,
    toggleStatusFilter,
    toggleTypeFilter,
    clearFilters,
    getProcessesByProject,
    getProcessByPid,
    getTotalResources,
    getFilteredAndSortedProcesses
  } = useProcessStore(
    useShallow(s => ({
      processes: s.processes,
      groups: s.groups,
      zombies: s.zombies,
      isScanning: s.isScanning,
      lastScanTime: s.lastScanTime,
      selectedPid: s.selectedPid,
      sortConfigs: s.sortConfigs,
      searchQuery: s.searchQuery,
      statusFilters: s.statusFilters,
      typeFilters: s.typeFilters,
      setGroups: s.setGroups,
      setZombies: s.setZombies,
      setScanning: s.setScanning,
      selectProcess: s.selectProcess,
      removeProcess: s.removeProcess,
      mergeDeepFields: s.mergeDeepFields,
      toggleSort: s.toggleSort,
      clearSort: s.clearSort,
      setSearchQuery: s.setSearchQuery,
      toggleStatusFilter: s.toggleStatusFilter,
      toggleTypeFilter: s.toggleTypeFilter,
      clearFilters: s.clearFilters,
      getProcessesByProject: s.getProcessesByProject,
      getProcessByPid: s.getProcessByPid,
      getTotalResources: s.getTotalResources,
      getFilteredAndSortedProcesses: s.getFilteredAndSortedProcesses
    }))
  )

  const scan = useCallback(async (): Promise<ProcessInfo[]> => {
    if (!isElectron) return []
    const revision = ++processScanRevision
    setScanning(true)
    try {
      const scanner = window.devhub.scanner
      if (!scanner?.retryScanner) {
        console.error('Process scan failed: scanner manager bridge unavailable')
        return useProcessStore.getState().processes
      }
      const result = await scanner.retryScanner('processes')
      if (!result.success) {
        console.error('Process scan failed:', result.error)
        return useProcessStore.getState().processes
      }
      if (revision !== processScanRevision) return useProcessStore.getState().processes
      return useProcessStore.getState().processes
    } catch (error) {
      console.error('Process scan failed:', error instanceof Error ? error.message : 'E_SCAN_FAILED')
      return useProcessStore.getState().processes
    } finally {
      if (revision === processScanRevision) setScanning(false)
    }
  }, [setScanning])

  const loadInitialProcesses = useCallback(async (): Promise<ProcessInfo[]> => {
    if (!isElectron) return []
    try {
      const snapshot = await window.devhub.scanner?.getSnapshot?.()
      if (snapshot && snapshot.processes.lastUpdated > 0) {
        const rows = applyVersionedProcessSnapshot(snapshot)
        if (rows) return rows
      }
    } catch (error) {
      console.warn('Process cache hydration failed, falling back to the central scan manager:', error)
    }
    return scan()
  }, [scan])

  const getGroups = useCallback(async (force = false): Promise<ProcessGroup[]> => {
    if (!isElectron) return []
    const source = window.devhub.systemProcess
    if (!source) return []
    if (!force && processGroupsSource === source && cachedProcessGroups !== null) {
      setGroups(cachedProcessGroups)
      return cachedProcessGroups
    }
    if (!force && processGroupsRequest && processGroupsRequestSource === source) {
      const result = await processGroupsRequest
      setGroups(result)
      return result
    }

    const pending = Promise.resolve(source.getGroups?.() ?? [])
    processGroupsRequest = pending
    processGroupsRequestSource = source
    try {
      const result = await pending
      processGroupsSource = source
      cachedProcessGroups = result
      setGroups(result)
      return result
    } finally {
      if (processGroupsRequest === pending) {
        processGroupsRequest = null
        processGroupsRequestSource = null
      }
    }
  }, [setGroups])

  const killProcess = useCallback(async (target: ProcessTarget): Promise<ProcessTerminationResult> => {
    const kill = window.devhub?.systemProcess?.kill
    if (!isElectron || !kill) {
      return { success: false, code: 'E_NOT_READY', retryable: true, reason: 'Process termination bridge is unavailable.', target }
    }
    let result: ProcessTerminationResult
    try {
      result = processTerminationResultSchema.parse(await kill({
        target,
        confirmedBy: 'process-terminate-confirm-dialog'
      }))
    } catch (error) {
      return terminationBridgeFailure(error, target)
    }
    if (result.target.pid !== target.pid || result.target.processStartedAt !== target.processStartedAt) {
      return processTerminationResultSchema.parse({
        success: false,
        code: 'E_STALE',
        retryable: false,
        reason: 'Process termination response target does not match the request.',
        target,
      })
    }
    if (result.success) {
      invalidateProcessDetail(target.pid)
      removeProcess(target.pid, target.processStartedAt)
    }
    return result
  }, [removeProcess])

  const cleanupZombies = useCallback(async (targets: ProcessTarget[]): Promise<ProcessZombieCleanupResult> => {
    const liveZombieTargets = new Map(zombies.flatMap(zombie => (
      Number.isSafeInteger(zombie.startTimeReal) && Number(zombie.startTimeReal) > 0
        ? [[zombie.pid, Number(zombie.startTimeReal)] as const]
        : []
    )))
    const confirmationIsCurrent = targets.length > 0 && targets.every(target => (
      liveZombieTargets.get(target.pid) === target.processStartedAt
    ))
    if (!isElectron || !confirmationIsCurrent) {
      return {
        cleaned: 0,
        failures: targets.map(target => ({
          target,
          code: confirmationIsCurrent ? 'E_NOT_READY' : 'E_STALE',
          reason: confirmationIsCurrent
            ? 'Process cleanup bridge is unavailable.'
            : 'The confirmed zombie process generation is stale or no longer eligible.'
        }))
      }
    }
    const result = await window.devhub.systemProcess?.cleanupZombies?.({
      targets,
      confirmedBy: 'process-zombie-cleanup-dialog'
    }) ?? {
      cleaned: 0,
      failures: targets.map(target => ({ target, code: 'E_NOT_READY' as const, reason: 'Process cleanup bridge is unavailable.' }))
    }
    if (result.cleaned > 0) {
      await scan()
    }
    return result
  }, [scan, zombies])

  const getProcessTree = useCallback(async (pid: number): Promise<ProcessInfo[]> => {
    if (!isElectron) return []
    return window.devhub.systemProcess?.getProcessTree?.(pid) ?? []
  }, [])

  const getFullRelationship = useCallback(async (target: ProcessTarget): Promise<ProcessRelationshipResult> => {
    const parsedTarget = popoutProcessTargetSchema.parse(target)
    const provider = window.devhub.systemProcess?.getFullRelationship
    if (!isElectron || !provider) {
      return {
        target: parsedTarget,
        available: false,
        failure: { code: 'E_NOT_READY', retryable: true, reason: 'Process relationship provider is not ready.' }
      }
    }
    return processRelationshipResultSchema.parse(await provider(parsedTarget))
  }, [])

  const getProcessHistory = useCallback(async (target: ProcessTarget): Promise<ProcessShortHistoryResult> => {
    const provider = window.devhub.systemProcess?.getProcessHistory
    if (!isElectron || !provider) {
      throw Object.assign(new Error('E_NOT_READY: Process history provider is not ready.'), { code: 'E_NOT_READY' as const })
    }
    return processShortHistoryResultSchema.parse(await provider(target))
  }, [])

  const getBasicInfo = useCallback(async (pid: number): Promise<ProcessInfo | null> => {
    if (!isElectron) return null
    return window.devhub.systemProcess?.getBasicInfo?.(pid) ?? null
  }, [])

  const getDeepDetail = useCallback(async (
    pid: number,
    force = false,
    processStartedAt?: number,
    signal?: AbortSignal
  ): Promise<ProcessDeepDetail | null> => {
    throwIfProbeAborted(signal)
    if (!isElectron) return null
    const source = window.devhub.systemProcess
    if (!source?.getDeepDetail) return null
    if (processDetailSource !== source) {
      processDetailSource = source
      processDetailCache.clear()
      processDetailRequests.clear()
    }

    const generation = processStartedAt ?? useProcessStore.getState().getProcessByPid(pid)?.startTimeReal
    const key = generation === undefined ? null : processProbeKey(pid, generation)
    if (key) {
      const cached = processDetailCache.get(key)
      if (!force && cached && cached.expiresAt > Date.now()) return cached.value

      const currentRequest = processDetailRequests.get(key)
      if (currentRequest && !signal) return currentRequest
    }

    const request = createProbeRequest(pid, generation, force)
    const removeAbort = cancelProbeOnAbort(request.requestId, signal)
    const pending = Promise.resolve(source.getDeepDetail(request)).then((value) => {
      if (value?.processStartedAt !== undefined && generation !== undefined && value.processStartedAt !== generation) {
        return null
      }
      if (key && processDetailRequests.get(key) === pending) {
        processDetailCache.set(key, { expiresAt: Date.now() + PROCESS_DETAIL_CACHE_TTL_MS, value })
        if (processDetailCache.size > PROCESS_DETAIL_CACHE_LIMIT) {
          const oldestKey = processDetailCache.keys().next().value
          if (oldestKey !== undefined) processDetailCache.delete(oldestKey)
        }
      }
      return value
    }).finally(() => {
      removeAbort()
      if (key && processDetailRequests.get(key) === pending) processDetailRequests.delete(key)
    })
    if (key) processDetailRequests.set(key, pending)
    return pending
  }, [])

  const probeAccess = useCallback(async (pid: number, processStartedAt?: number, signal?: AbortSignal): Promise<AccessReport> => {
    throwIfProbeAborted(signal)
    if (!isElectron) {
      return {
        pid,
        source: 'snapshot',
        elevationRequired: false,
        scanAttempted: false,
        scanResult: 'wmi-error',
        currentUser: 'browser',
        suggestion: 'retry',
        triedAt: Date.now()
      }
    }

    const request = createProbeRequest(pid, processStartedAt)
    const removeAbort = cancelProbeOnAbort(request.requestId, signal)
    try {
      return await window.devhub.systemProcess?.probeAccess?.(request) ?? {
      pid,
      processStartedAt,
      source: 'snapshot',
      elevationRequired: false,
      scanAttempted: false,
      scanResult: 'wmi-error',
      currentUser: 'unknown',
      suggestion: 'retry',
      triedAt: Date.now()
      }
    } finally {
      removeAbort()
    }
  }, [])

  const getConnections = useCallback(async (pid: number, processStartedAt?: number, signal?: AbortSignal): Promise<ProcessConnectionsResult> => {
    throwIfProbeAborted(signal)
    if (!isElectron) return { pid, processStartedAt, connections: [], available: false, source: 'powershell', triedAt: Date.now(), unavailableReason: 'provider-error' }
    const request = createProbeRequest(pid, processStartedAt)
    const removeAbort = cancelProbeOnAbort(request.requestId, signal)
    try {
      return await window.devhub.systemProcess?.getConnections?.(request)
        ?? { pid, processStartedAt, connections: [], available: false, source: 'powershell', triedAt: Date.now(), unavailableReason: 'provider-error' }
    } finally {
      removeAbort()
    }
  }, [])

  const getEnvironment = useCallback(async (pid: number, processStartedAt?: number, signal?: AbortSignal): Promise<ProcessEnvironmentResult> => {
    throwIfProbeAborted(signal)
    if (!isElectron) return { pid, processStartedAt, variables: {}, available: false, requiresElevation: false, source: 'snapshot', triedAt: Date.now(), unavailableReason: 'provider-error' }
    const request = createProbeRequest(pid, processStartedAt)
    const removeAbort = cancelProbeOnAbort(request.requestId, signal)
    try {
      return await window.devhub.systemProcess?.getEnvironment?.(request)
        ?? { pid, processStartedAt, variables: {}, available: false, requiresElevation: false, source: 'snapshot', triedAt: Date.now(), unavailableReason: 'provider-error' }
    } finally {
      removeAbort()
    }
  }, [])

  const killProcessTree = useCallback(async (target: ProcessTarget): Promise<ProcessTerminationResult> => {
    const killTree = window.devhub?.systemProcess?.killTree
    if (!isElectron || !killTree) {
      return { success: false, code: 'E_NOT_READY', retryable: true, reason: 'Process-tree termination bridge is unavailable.', target }
    }
    let result: ProcessTerminationResult
    try {
      result = processTerminationResultSchema.parse(await killTree({
        target,
        confirmedBy: 'process-tree-terminate-confirm-dialog'
      }))
    } catch (error) {
      return terminationBridgeFailure(error, target)
    }
    if (result.target.pid !== target.pid || result.target.processStartedAt !== target.processStartedAt) {
      return processTerminationResultSchema.parse({
        success: false,
        code: 'E_STALE',
        retryable: false,
        reason: 'Process-tree termination response target does not match the request.',
        target,
      })
    }
    if (result.success) {
      invalidateProcessDetail(target.pid)
      removeProcess(target.pid, target.processStartedAt)
    }
    return result
  }, [removeProcess])

  const setProcessPriority = useCallback(async (target: ProcessTarget, priority: ProcessPriority): Promise<boolean> => {
    if (!isElectron) return false
    return window.devhub.systemProcess?.setPriority?.({
      target,
      priority,
      confirmedBy: 'process-priority-menu'
    }) ?? false
  }, [])

  const openFileLocation = useCallback(async (filePath: string): Promise<void> => {
    if (!isElectron) return
    await window.devhub.systemProcess?.openFileLocation?.(filePath)
  }, [])

  const getModules = useCallback(async (pid: number, processStartedAt?: number, signal?: AbortSignal): Promise<ProcessModulesResult> => {
    throwIfProbeAborted(signal)
    if (!isElectron) return { pid, processStartedAt, modules: [], available: false, requiresElevation: false, source: 'snapshot', triedAt: Date.now(), unavailableReason: 'provider-error' }
    const request = createProbeRequest(pid, processStartedAt)
    const removeAbort = cancelProbeOnAbort(request.requestId, signal)
    try {
      return await window.devhub.systemProcess?.getModules?.(request)
        ?? { pid, processStartedAt, modules: [], available: false, requiresElevation: false, source: 'snapshot', triedAt: Date.now(), unavailableReason: 'provider-error' }
    } finally {
      removeAbort()
    }
  }, [])

  const relaunchAsAdmin = useCallback(async (): Promise<{ ok: boolean; reason?: string }> => {
    if (!isElectron) {
      return { ok: false, reason: 'not-electron' }
    }

    return window.devhub.systemProcess?.relaunchAsAdmin?.() ?? { ok: false, reason: 'unavailable' }
  }, [])

  useEffect(() => {
    if (!isElectron || !enabled) return

    const unsubUpdated = window.devhub.systemProcess?.onUpdated?.(() => {
      // Legacy onUpdated payloads do not carry the mode revision.  Rehydrate
      // through the central scanner snapshot instead of committing those rows
      // directly into the renderer store.
      void window.devhub.scanner?.getSnapshot?.().then(snapshot => {
        applyVersionedProcessSnapshot(snapshot)
      }).catch(error => {
        console.warn('Versioned process update hydration failed:', error)
      })
    })

    const unsubZombies = window.devhub.systemProcess?.onZombieDetected?.((zs: ProcessInfo[]) => {
      setZombies(zs)
    })

    return () => {
      unsubUpdated?.()
      unsubZombies?.()
    }
  }, [enabled, setZombies])

  return {
    processes,
    groups,
    zombies,
    isScanning,
    lastScanTime,
    selectedPid,
    sortConfigs,
    searchQuery,
    statusFilters,
    typeFilters,
    scan,
    loadInitialProcesses,
    getGroups,
    killProcess,
    cleanupZombies,
    selectProcess,
    mergeDeepFields,
    getProcessesByProject,
    getProcessByPid,
    getTotalResources,
    getProcessTree,
    getFullRelationship,
    getProcessHistory,
    getBasicInfo,
    getDeepDetail,
    probeAccess,
    getConnections,
    getEnvironment,
    killProcessTree,
    setProcessPriority,
    openFileLocation,
    getModules,
    relaunchAsAdmin,
    toggleSort,
    clearSort,
    setSearchQuery,
    toggleStatusFilter,
    toggleTypeFilter,
    clearFilters,
    getFilteredAndSortedProcesses
  }
}
