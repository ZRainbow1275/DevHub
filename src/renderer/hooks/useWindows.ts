import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { getWindowScanError, useWindowStore, withSystemWindows } from '../stores/windowStore'
import { useScannerStore } from '../stores/scannerStore'
import { WindowInfo, WindowGroup, WindowLayout, ApplyLayoutIntent, ApplyLayoutResult, WindowLayoutSnapshot, TilePreset, MonitorInfo, WindowFavoriteRecord, WindowFavoriteToggleResult, WindowOpenDirectoryResult, WindowScreenshotResult, ServiceResult } from '@shared/types-extended'
import type {
  WindowExactOperationData,
  WindowExactOperationRequest,
  WindowExactTarget,
  WindowTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import {
  createExactWindowTargetResolutionRequest,
  createWindowTargetResolutionRequest,
  getWindowExactTargetLease
} from '../utils/windowExactTarget'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
let windowScanRevision = 0
let lastExactRestorePointId: string | null = null

type ExactWindowOperationInput = Omit<WindowExactOperationRequest, 'target'>

interface ExactRectTarget {
  hwnd: number
  rect: WindowInfo['rect']
  sourceWindow?: WindowInfo
  exactTarget?: WindowExactTarget
}

interface SavedWindowRect {
  processName: string
  titlePattern: string
  className?: string
  rect: WindowInfo['rect']
}

function matchSavedWindowRects(
  savedWindows: readonly SavedWindowRect[],
  liveWindows: readonly WindowInfo[]
): Array<{ hwnd: number; rect: WindowInfo['rect'] }> | null {
  const used = new Set<number>()
  const targets: Array<{ hwnd: number; rect: WindowInfo['rect'] }> = []
  for (const saved of savedWindows) {
    const candidates = liveWindows
      .filter(windowInfo => !used.has(windowInfo.hwnd) && windowInfo.processName === saved.processName)
      .map(windowInfo => ({
        windowInfo,
        score: 40
          + (saved.className && saved.className === windowInfo.className ? 20 : 0)
          + (saved.titlePattern && windowInfo.title.includes(saved.titlePattern.slice(0, 20)) ? 30 : 0)
      }))
      .sort((left, right) => right.score - left.score)
    if (candidates.length === 0 || candidates[0].score < 40) return null
    if (candidates[1]?.score === candidates[0].score) return null
    used.add(candidates[0].windowInfo.hwnd)
    targets.push({ hwnd: candidates[0].windowInfo.hwnd, rect: saved.rect })
  }
  return targets.length > 0 ? targets : null
}

export async function resolveExactWindowTarget(
  windowInfo: WindowInfo,
  expectedTarget: WindowExactTarget | null = getWindowExactTargetLease(windowInfo)
): Promise<WindowExactTarget | null> {
  const bridge = window.devhub?.windowManager
  const requestId = crypto.randomUUID()
  if (!bridge?.resolveTarget) return null
  const sourceTarget = getWindowExactTargetLease(windowInfo)
  if (!sourceTarget) return null
  if (expectedTarget && (
    sourceTarget.hwnd !== expectedTarget.hwnd
    || sourceTarget.ownerPid !== expectedTarget.ownerPid
    || sourceTarget.ownerProcessStartedAt !== expectedTarget.ownerProcessStartedAt
    || sourceTarget.fingerprintHash !== expectedTarget.fingerprintHash
    || sourceTarget.windowLeaseId !== expectedTarget.windowLeaseId
  )) return null
  const request = createExactWindowTargetResolutionRequest(windowInfo, requestId)
  if (!request) return null
  const resolution = await bridge.resolveTarget(request)
  if (resolution.requestId !== requestId || resolution.status !== 'resolved') return null
  const target = resolution.target
  const ownerProcessStartedAt = target.ownerProcessStartedAt
  const fingerprintHash = target.fingerprintHash
  const windowLeaseId = target.windowLeaseId
  if (
    target.hwnd !== windowInfo.hwnd
    || target.ownerPid !== windowInfo.pid
    || !Number.isSafeInteger(ownerProcessStartedAt)
    || Number(ownerProcessStartedAt) <= 0
    || typeof fingerprintHash !== 'string'
    || fingerprintHash.length < 8
    || !Number.isSafeInteger(windowLeaseId)
    || Number(windowLeaseId) <= 0
  ) return null
  const resolvedTarget: WindowExactTarget = {
    kind: 'window',
    hwnd: target.hwnd,
    ownerPid: target.ownerPid,
    ownerProcessStartedAt: Number(ownerProcessStartedAt),
    fingerprintHash,
    windowLeaseId: Number(windowLeaseId)
  }
  if (expectedTarget !== null && (
    resolvedTarget.hwnd !== expectedTarget.hwnd
    || resolvedTarget.ownerPid !== expectedTarget.ownerPid
    || resolvedTarget.ownerProcessStartedAt !== expectedTarget.ownerProcessStartedAt
    || resolvedTarget.fingerprintHash !== expectedTarget.fingerprintHash
    || resolvedTarget.windowLeaseId !== expectedTarget.windowLeaseId
  )) return null
  return resolvedTarget
}

export async function executeExactWindowOperationForInfo(
  windowInfo: WindowInfo,
  operation: ExactWindowOperationInput
): Promise<ServiceResult<WindowExactOperationData | undefined>> {
  const bridge = window.devhub?.windowManager
  if (!bridge?.executeExact) return { success: false, error: 'Exact window operation API unavailable' }
  if (!getWindowExactTargetLease(windowInfo)) {
    return { success: false, error: 'E_NOT_READY:window exact lease is unavailable' }
  }
  const target = await resolveExactWindowTarget(windowInfo)
  if (!target) return { success: false, error: 'E_STALE:window target could not be resolved' }
  return bridge.executeExact({
    target,
    ...operation,
    confirmedBy: operation.confirmedBy ?? 'window-ui'
  } as WindowExactOperationRequest)
}

export function useWindows() {
  const {
    windows,
    groups,
    layouts,
    isScanning,
    refreshState,
    selectedHwnd,
    selectedWindowSnapshot,
    rejectedWindow,
    rejectWindow,
    showSystemWindows,
    selectionRevision,
    selectedGroupId,
    setWindows,
    setGroups,
    setLayouts,
    setScanning,
    setRefreshState,
    selectWindow,
    selectGroup,
    addGroup,
    removeGroup: removeGroupFromStore,
    addLayout,
    removeLayout: removeLayoutFromStore,
    getWindowsByPid,
    getWindowsByProcess
  } = useWindowStore(
    useShallow(s => ({
      windows: s.windows,
      groups: s.groups,
      layouts: s.layouts,
      isScanning: s.isScanning,
      refreshState: s.refreshState,
      selectedHwnd: s.selectedHwnd,
      selectedWindowSnapshot: s.selectedWindowSnapshot,
      rejectedWindow: s.rejectedWindow,
      rejectWindow: s.rejectWindow,
      showSystemWindows: s.showSystemWindows,
      selectionRevision: s.selectionRevision,
      selectedGroupId: s.selectedGroupId,
      setWindows: s.setWindows,
      setGroups: s.setGroups,
      setLayouts: s.setLayouts,
      setScanning: s.setScanning,
      setRefreshState: s.setRefreshState,
      selectWindow: s.selectWindow,
      selectGroup: s.selectGroup,
      addGroup: s.addGroup,
      removeGroup: s.removeGroup,
      addLayout: s.addLayout,
      removeLayout: s.removeLayout,
      getWindowsByPid: s.getWindowsByPid,
      getWindowsByProcess: s.getWindowsByProcess
    }))
  )

  const scan = useCallback(async (includeSystemWindows?: boolean): Promise<WindowInfo[]> => {
    if (!isElectron) return []
    const revision = ++windowScanRevision
    const trustedRows = useWindowStore.getState().windows
    const scannerAtRequest = useScannerStore.getState().scannerStatus.windows
    setScanning(true)
    setRefreshState({
      revision,
      pending: true,
      stale: trustedRows.length > 0,
      retryable: false
    })
    try {
      const result = await window.devhub.windowManager?.scan?.(includeSystemWindows)
      if (!result?.success || !Array.isArray(result.data)) {
        const failure = result?.success
          ? { code: 'E_INVALID_RESPONSE', reason: 'E_INVALID_RESPONSE: window scan payload is missing or invalid' }
          : getWindowScanError(result?.error)
        console.error('Window scan failed:', failure.reason)
        if (revision === windowScanRevision) {
          setRefreshState({
            revision,
            pending: false,
            stale: useWindowStore.getState().windows.length > 0,
            retryable: true,
            ...failure
          })
        }
        return useWindowStore.getState().windows
      }

      if (revision !== windowScanRevision) return useWindowStore.getState().windows

      const current = useWindowStore.getState().windows
      const scanner = useScannerStore.getState().scannerStatus.windows
      if (result.windowRevision !== undefined) {
        // Cache order, not invocation or arrival time, decides the ordinary
        // inventory. The current manual intent still owns the system filter.
        const ordinary = includeSystemWindows ? result.data.filter(row => !row.isSystemWindow) : result.data
        useScannerStore.getState().applyWindowInventory(ordinary, result.windowRevision)
        const latest = useScannerStore.getState()
        setWindows(includeSystemWindows ? withSystemWindows(latest.windows, result.data) : latest.windows, Boolean(includeSystemWindows))
        if (latest.scannerStatus.windows.error !== null) {
          const rows = useWindowStore.getState().windows
          setRefreshState({
            revision, pending: false, stale: rows.length > 0, retryable: true,
            ...getWindowScanError(latest.scannerStatus.windows.error)
          })
          return rows
        }
      } else if (current !== trustedRows || (scanner !== scannerAtRequest && scanner.ready)) {
        // The newer background generation owns ordinary rows; only the manual scan covers the system filter.
        const ordinary = current.filter(row => !row.isSystemWindow)
        setWindows(includeSystemWindows ? withSystemWindows(ordinary, result.data) : ordinary, Boolean(includeSystemWindows))
      } else {
        setWindows(result.data, Boolean(includeSystemWindows))
      }
      setRefreshState({ revision, pending: false, stale: false, retryable: false })
      return useWindowStore.getState().windows
    } catch (error) {
      const failure = getWindowScanError(error)
      console.error('Window scan failed:', failure.reason)
      if (revision === windowScanRevision) {
        setRefreshState({
          revision,
          pending: false,
          stale: useWindowStore.getState().windows.length > 0,
          retryable: true,
          ...failure
        })
      }
      return useWindowStore.getState().windows
    } finally {
      if (revision === windowScanRevision) setScanning(false)
    }
  }, [setRefreshState, setScanning, setWindows])

  const resolveWindowTarget = useCallback(async (
    windowInfo: WindowInfo,
    expectedTarget?: WindowExactTarget
  ): Promise<WindowTargetResolutionResult> => {
    const requestId = crypto.randomUUID()
    const unavailable = (): WindowTargetResolutionResult => ({
      requestId,
      observedAt: Date.now(),
      status: 'scanner-not-ready',
      target: null,
      retryable: true
    })
    if (!isElectron || !window.devhub.windowManager?.resolveTarget) return unavailable()
    const result = await window.devhub.windowManager.resolveTarget(
      createWindowTargetResolutionRequest(windowInfo, requestId, expectedTarget ?? getWindowExactTargetLease(windowInfo))
    )
    if (result.requestId !== requestId) {
      throw Object.assign(new Error('E_PROTOCOL:window target resolution request mismatch'), { code: 'E_PROTOCOL' })
    }
    return result
  }, [])

  const executeExactWindowOperation = useCallback(async (
    request: WindowExactOperationRequest
  ): Promise<ServiceResult<WindowExactOperationData | undefined>> => {
    if (!isElectron || !window.devhub.windowManager?.executeExact) {
      return { success: false, error: 'Exact window operation API unavailable' }
    }
    return window.devhub.windowManager.executeExact(request)
  }, [])

  const executeExactForHwnd = useCallback(async (
    hwnd: number,
    operation: ExactWindowOperationInput
  ): Promise<ServiceResult<WindowExactOperationData | undefined>> => {
    const windowInfo = useWindowStore.getState().windows.find(candidate => candidate.hwnd === hwnd)
    if (!windowInfo) return { success: false, error: `E_STALE:window ${hwnd} is not in the current inventory` }
    return executeExactWindowOperationForInfo(windowInfo, operation)
  }, [])

  const executeExactForHwnds = useCallback(async (
    hwnds: readonly number[],
    operation: ExactWindowOperationInput
  ): Promise<boolean> => {
    const inventory = useWindowStore.getState().windows
    const selected = hwnds.map(hwnd => inventory.find(candidate => candidate.hwnd === hwnd))
    if (selected.some(windowInfo => !windowInfo)) return false
    const resolvedTargets = await Promise.all(selected.map(windowInfo => resolveExactWindowTarget(windowInfo!)))
    if (resolvedTargets.some(target => !target)) return false
    for (const target of resolvedTargets) {
      const result = await executeExactWindowOperation({
        target: target!,
        ...operation
      } as WindowExactOperationRequest)
      if (!result.success) return false
    }
    return true
  }, [executeExactWindowOperation])

  const applyExactRects = useCallback(async (
    targets: ExactRectTarget[],
    saveRestorePoint = true
  ): Promise<ApplyLayoutResult> => {
    const inventory = useWindowStore.getState().windows
    const windowsByHwnd = new Map(inventory.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const sourceWindows = targets.map(target => target.sourceWindow ?? windowsByHwnd.get(target.hwnd))
    if (sourceWindows.some(windowInfo => !windowInfo)) {
      return {
        ok: false,
        applied: [],
        failed: targets
          .filter(target => !windowsByHwnd.has(target.hwnd))
          .map(target => ({ hwnd: target.hwnd, error: 'WINDOW_NOT_FOUND', message: `Window not found: ${target.hwnd}` }))
      }
    }

    const exactTargets = await Promise.all(targets.map((target, index) => (
      target.exactTarget ?? resolveExactWindowTarget(sourceWindows[index]!)
    )))
    if (!exactTargets.every((target): target is WindowExactTarget => target !== null)) {
      return {
        ok: false,
        applied: [],
        failed: targets.map(target => ({ hwnd: target.hwnd, error: 'WINDOW_NOT_FOUND', message: 'E_STALE:exact target resolution failed' }))
      }
    }

    let restorePointId: string | undefined
    if (saveRestorePoint) {
      const snapshot = await window.devhub.windowManager?.saveSnapshot?.(
        `DevHub restore point ${new Date().toISOString()}`,
        'Exact layout restore point',
        exactTargets
      )
      if (!snapshot?.success || !snapshot.data) {
        return {
          ok: false,
          applied: [],
          failed: targets.map(target => ({ hwnd: target.hwnd, error: 'WINDOW_NOT_FOUND', message: snapshot?.error ?? 'E_RESTORE_POINT_FAILED' }))
        }
      }
      restorePointId = snapshot.data.id
      lastExactRestorePointId = snapshot.data.id
    }

    const applied: ApplyLayoutResult['applied'] = []
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index]
      const sourceWindow = sourceWindows[index]!
      const exactTarget = exactTargets[index]!
      if (sourceWindow.isMinimized) {
        const restored = await executeExactWindowOperation({
          target: exactTarget,
          operation: 'restore',
          confirmedBy: 'window-layout'
        })
        if (!restored.success) {
          return {
            ok: false,
            applied,
            failed: [{ hwnd: target.hwnd, error: 'MINIMIZED_CANNOT_REPOSITION', message: restored.error }],
            restorePointId
          }
        }
      }
      const moved = await executeExactWindowOperation({
        target: exactTarget,
        operation: 'move-resize',
        rect: target.rect,
        confirmedBy: 'window-layout'
      })
      if (!moved.success) {
        return {
          ok: false,
          applied,
          failed: [{ hwnd: target.hwnd, error: 'WIN32_SETPOS_FAILED', message: moved.error }],
          restorePointId
        }
      }
      applied.push({ hwnd: target.hwnd, prevRect: sourceWindow.rect, newRect: target.rect })
    }
    return { ok: applied.length > 0, applied, failed: [], restorePointId }
  }, [executeExactWindowOperation])

  const applyPreviewedExactLayout = useCallback(async (
    preset: TilePreset,
    hwnds: number[],
    monitorId?: number,
    saveRestorePoint = true
  ): Promise<ApplyLayoutResult> => {
    const inventory = useWindowStore.getState().windows
    const sourceWindows = hwnds.map(hwnd => inventory.find(windowInfo => windowInfo.hwnd === hwnd))
    if (sourceWindows.some(windowInfo => !windowInfo)) {
      return { ok: false, applied: [], failed: [{ hwnd: 0, error: 'WINDOW_NOT_FOUND' }] }
    }
    const exactTargets = await Promise.all(sourceWindows.map(windowInfo => resolveExactWindowTarget(windowInfo!)))
    if (!exactTargets.every((target): target is WindowExactTarget => target !== null)) {
      return { ok: false, applied: [], failed: [{ hwnd: 0, error: 'WINDOW_NOT_FOUND', message: 'E_STALE:exact target resolution failed' }] }
    }
    const rects = await window.devhub.windowManager?.previewLayout?.(preset, hwnds.length, monitorId) ?? []
    if (rects.length !== hwnds.length) {
      return { ok: false, applied: [], failed: [{ hwnd: 0, error: 'PRESET_REQUIRES_HWNDS' }] }
    }
    return applyExactRects(hwnds.map((hwnd, index) => ({
      hwnd,
      rect: rects[index],
      sourceWindow: sourceWindows[index]!,
      exactTarget: exactTargets[index]!
    })), saveRestorePoint)
  }, [applyExactRects])

  const loadInitialWindows = useCallback(async (): Promise<WindowInfo[]> => {
    if (!isElectron) return []
    const hydrationRevision = windowScanRevision
    const scanner = useScannerStore.getState()
    const current = useWindowStore.getState()
    // A later detail mount must not replay the default scanner filter over a manual inventory.
    if (current.isScanning || current.windows.length || (current.refreshState.revision > 0 && !current.refreshState.retryable)) {
      return current.windows
    }
    if (scanner.scannerStatus.windows.ready && scanner.scannerStatus.windows.error === null) {
      setWindows(scanner.windows)
      return useWindowStore.getState().windows
    }
    try {
      const snapshot = await window.devhub.scanner?.getSnapshot?.()
      if (hydrationRevision !== windowScanRevision || useScannerStore.getState().scannerStatus.windows.ready) {
        return useWindowStore.getState().windows
      }
      if (snapshot && snapshot.windows.lastUpdated > 0 && snapshot.windows.error === null) {
        const { data, windowRevision } = snapshot.windows
        if (windowRevision === undefined) setWindows(data)
        else {
          useScannerStore.getState().applyWindowInventory(data, windowRevision)
          setWindows(useScannerStore.getState().windows)
        }
        return useWindowStore.getState().windows
      }
    } catch (error) {
      console.warn('Window cache hydration failed, falling back to a direct scan:', error)
    }
    return hydrationRevision === windowScanRevision && !useScannerStore.getState().scannerStatus.windows.ready
      ? scan(false)
      : useWindowStore.getState().windows
  }, [scan, setWindows])

  const focusWindow = useCallback(async (hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'focus' })
    if (result && !result.success) {
      console.error('Focus window failed:', result.error)
    }
    return result?.success ?? false
  }, [executeExactForHwnd])

  const focusGroup = useCallback(async (groupId: string): Promise<boolean> => {
    if (!isElectron) return false
    const liveGroups = await window.devhub.windowManager?.getGroups?.() ?? []
    const group = liveGroups.find(candidate => candidate.id === groupId)
    if (!group) return false
    return executeExactForHwnds(group.windows.map(windowInfo => windowInfo.hwnd), { operation: 'focus' })
  }, [executeExactForHwnds])

  const moveWindow = useCallback(async (hwnd: number, x: number, y: number, width: number, height: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, {
      operation: 'move-resize',
      rect: { x, y, width, height },
      confirmedBy: 'window-ui'
    })
    if (result && !result.success) {
      console.error('Move window failed:', result.error)
    }
    return result?.success ?? false
  }, [executeExactForHwnd])

  const createGroup = useCallback(async (name: string, windowHwnds: number[], projectId?: string): Promise<WindowGroup | null> => {
    if (!isElectron) return null
    const group = await window.devhub.windowManager?.createGroup?.(name, windowHwnds, projectId) ?? null
    if (group) {
      addGroup(group)
    }
    return group
  }, [addGroup])

  const fetchGroups = useCallback(async (): Promise<WindowGroup[]> => {
    if (!isElectron) return []
    const result = await window.devhub.windowManager?.getGroups?.() ?? []
    setGroups(result)
    return result
  }, [setGroups])

  const removeGroup = useCallback(async (groupId: string): Promise<boolean> => {
    if (!isElectron) return false
    const success = await window.devhub.windowManager?.removeGroup?.(groupId) ?? false
    if (success) {
      removeGroupFromStore(groupId)
    }
    return success
  }, [removeGroupFromStore])

  const renameGroup = useCallback(async (groupId: string, newName: string): Promise<boolean> => {
    if (!isElectron) return false
    const result = await window.devhub.windowManager?.renameGroup?.(groupId, newName)
    if (result?.success) {
      const refreshed = await window.devhub.windowManager?.getGroups?.() ?? []
      setGroups(refreshed)
    } else if (result) {
      console.error('Rename group failed:', result.error)
    }
    return result?.success ?? false
  }, [setGroups])

  const minimizeGroup = useCallback(async (groupId: string): Promise<boolean> => {
    if (!isElectron) return false
    const liveGroups = await window.devhub.windowManager?.getGroups?.() ?? []
    const group = liveGroups.find(candidate => candidate.id === groupId)
    if (!group) return false
    return executeExactForHwnds(group.windows.map(windowInfo => windowInfo.hwnd), { operation: 'minimize' })
  }, [executeExactForHwnds])

  const saveLayout = useCallback(async (name: string, description?: string): Promise<WindowLayout | null> => {
    if (!isElectron) return null
    const layout = await window.devhub.windowManager?.saveLayout?.(name, description) ?? null
    if (layout) {
      addLayout(layout)
    }
    return layout
  }, [addLayout])

  const restoreLayout = useCallback(async (layoutId: string): Promise<boolean> => {
    if (!isElectron) return false
    const liveLayouts = await window.devhub.windowManager?.getLayouts?.() ?? []
    const layout = liveLayouts.find(candidate => candidate.id === layoutId)
    if (!layout) return false
    const targets = matchSavedWindowRects(
      layout.groups.flatMap(group => group.windows),
      useWindowStore.getState().windows
    )
    if (!targets) return false
    return (await applyExactRects(targets)).ok
  }, [applyExactRects])

  const fetchLayouts = useCallback(async (): Promise<WindowLayout[]> => {
    if (!isElectron) return []
    const result = await window.devhub.windowManager?.getLayouts?.() ?? []
    setLayouts(result)
    return result
  }, [setLayouts])

  const removeLayout = useCallback(async (layoutId: string): Promise<boolean> => {
    if (!isElectron) return false
    const success = await window.devhub.windowManager?.removeLayout?.(layoutId) ?? false
    if (success) {
      removeLayoutFromStore(layoutId)
    }
    return success
  }, [removeLayoutFromStore])

  const applyLayout = useCallback(async (intent: ApplyLayoutIntent): Promise<ApplyLayoutResult | null> => {
    if (!isElectron) return null
    if (intent.snapshotId) {
      const snapshot = (await window.devhub.windowManager?.listSnapshots?.() ?? [])
        .find(candidate => candidate.id === intent.snapshotId)
      if (!snapshot) return { ok: false, applied: [], failed: [{ hwnd: 0, error: 'SNAPSHOT_NOT_FOUND' }] }
      const targets = matchSavedWindowRects(snapshot.items.map(item => ({
        processName: item.windowFingerprint?.processName ?? item.processName,
        titlePattern: item.windowFingerprint?.titlePattern.value ?? item.titlePattern,
        className: item.windowFingerprint?.classNameHint ?? item.className,
        rect: item.rect
      })), useWindowStore.getState().windows)
      if (!targets) return { ok: false, applied: [], failed: [{ hwnd: 0, error: 'SNAPSHOT_MEMBERS_ALL_GONE' }] }
      return applyExactRects(targets, intent.saveRestorePoint !== false)
    }

    const targets = intent.customRects?.map(target => ({ hwnd: target.hwnd, rect: target.rect })) ?? []
    if (targets.length === 0 && intent.preset && intent.hwnds?.length) {
      return applyPreviewedExactLayout(
        intent.preset,
        intent.hwnds,
        intent.monitorId,
        intent.saveRestorePoint !== false
      )
    }
    const result = targets.length > 0
      ? await applyExactRects(targets, intent.saveRestorePoint !== false)
      : { ok: false, applied: [], failed: [{ hwnd: 0, error: 'PRESET_REQUIRES_HWNDS' as const }] }
    if (result && !result.ok) {
      console.error('Apply layout failed:', result.failed)
    }
    return result
  }, [applyExactRects, applyPreviewedExactLayout])

  const saveSnapshot = useCallback(async (name: string, description: string | undefined, hwnds: number[], monitorId?: number): Promise<WindowLayoutSnapshot | null> => {
    if (!isElectron) return null
    const bridge = window.devhub.windowManager
    if (!bridge?.saveSnapshot) return null
    const windowsByHwnd = new Map(useWindowStore.getState().windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const sourceWindows = [...new Set(hwnds)].map(hwnd => windowsByHwnd.get(hwnd))
    if (!sourceWindows.every((windowInfo): windowInfo is WindowInfo => windowInfo !== undefined)) {
      console.error('Save snapshot failed: E_STALE:window is no longer in inventory')
      return null
    }
    const targets = await Promise.all(sourceWindows.map(windowInfo => resolveExactWindowTarget(windowInfo)))
    if (!targets.every((target): target is WindowExactTarget => target !== null)) {
      console.error('Save snapshot failed: E_STALE:window exact target could not be resolved')
      return null
    }
    const result = await bridge.saveSnapshot(name, description, targets, monitorId)
    if (!result.success) {
      console.error('Save snapshot failed:', result.error)
    }
    return result.data ?? null
  }, [])

  const listSnapshots = useCallback(async (): Promise<WindowLayoutSnapshot[]> => {
    if (!isElectron) return []
    return window.devhub.windowManager?.listSnapshots?.() ?? []
  }, [])

  const restoreSnapshot = useCallback(async (id: string): Promise<boolean> => {
    if (!isElectron) return false
    const result = await applyLayout({ snapshotId: id, saveRestorePoint: true })
    if (result && !result.ok) console.error('Restore snapshot failed:', result.failed)
    return result?.ok ?? false
  }, [applyLayout])

  const restorePreviousLayout = useCallback(async (restorePointId?: string): Promise<boolean> => {
    if (!isElectron) return false
    const targetId = restorePointId ?? lastExactRestorePointId
    if (!targetId) return false
    const result = await applyLayout({ snapshotId: targetId, saveRestorePoint: false })
    if (result && !result.ok) console.error('Restore previous layout failed:', result.failed)
    return result?.ok ?? false
  }, [applyLayout])

  const previewLayout = useCallback(async (preset: TilePreset, count: number, monitorId?: number): Promise<WindowInfo['rect'][]> => {
    if (!isElectron) return []
    return window.devhub.windowManager?.previewLayout?.(preset, count, monitorId) ?? []
  }, [])

  const getMonitorInfo = useCallback(async (): Promise<MonitorInfo[]> => {
    if (!isElectron) return []
    return window.devhub.windowManager?.getMonitorInfo?.() ?? []
  }, [])

  // ==================== Advanced Window Operations ====================

  const minimizeWindow = useCallback(async (hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'minimize' })
    return result?.success ?? false
  }, [executeExactForHwnd])

  const maximizeWindow = useCallback(async (hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'maximize' })
    return result?.success ?? false
  }, [executeExactForHwnd])

  const restoreWindow = useCallback(async (hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'restore' })
    return result?.success ?? false
  }, [executeExactForHwnd])

  const setWindowTopmost = useCallback(async (hwnd: number, topmost: boolean): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'toggle-always-on-top', topmost })
    return result?.success ?? false
  }, [executeExactForHwnd])

  const getWindowTopmost = useCallback(async (hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await window.devhub.windowManager?.getTopmost?.(hwnd)
    return result?.success ? result.data?.topmost ?? false : false
  }, [])

  const listTopmostWindows = useCallback(async (): Promise<Map<number, number>> => {
    if (!isElectron) return new Map()
    const result = await window.devhub.windowManager?.listTopmost?.()
    return new Map(result?.success ? result.data?.leases.map(entry => [entry.hwnd, entry.windowLeaseId]) ?? [] : [])
  }, [])

  const setWindowOpacity = useCallback(async (hwnd: number, opacity: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'set-opacity', opacity })
    return result?.success ?? false
  }, [executeExactForHwnd])
  const setWindowTitle = useCallback(async (hwnd: number, title: string): Promise<boolean> => {
    if (!isElectron) return false
    const result = await executeExactForHwnd(hwnd, { operation: 'set-title', title })
    return result?.success ?? false
  }, [executeExactForHwnd])

  const tileWindows = useCallback(async (hwnds: number[]): Promise<boolean> => {
    if (!isElectron) return false
    return (await applyPreviewedExactLayout('tile-auto', hwnds)).ok
  }, [applyPreviewedExactLayout])

  const cascadeWindows = useCallback(async (hwnds: number[]): Promise<boolean> => {
    if (!isElectron) return false
    return (await applyPreviewedExactLayout('cascade', hwnds)).ok
  }, [applyPreviewedExactLayout])

  const stackWindows = useCallback(async (hwnds: number[]): Promise<boolean> => {
    if (!isElectron) return false
    return (await applyPreviewedExactLayout('stack-center', hwnds)).ok
  }, [applyPreviewedExactLayout])

  const minimizeAll = useCallback(async (): Promise<boolean> => {
    if (!isElectron) return false
    return executeExactForHwnds(useWindowStore.getState().windows.map(windowInfo => windowInfo.hwnd), { operation: 'minimize' })
  }, [executeExactForHwnds])

  const restoreAll = useCallback(async (): Promise<boolean> => {
    if (!isElectron) return false
    return executeExactForHwnds(useWindowStore.getState().windows.map(windowInfo => windowInfo.hwnd), { operation: 'restore' })
  }, [executeExactForHwnds])

  const addToGroup = useCallback(async (groupId: string, hwnd: number): Promise<boolean> => {
    if (!isElectron) return false
    const result = await window.devhub.windowManager?.addToGroup?.(groupId, hwnd)
    return result?.success ?? false
  }, [])

  const restoreGroup = useCallback(async (groupId: string): Promise<boolean> => {
    if (!isElectron) return false
    const liveGroups = await window.devhub.windowManager?.getGroups?.() ?? []
    const group = liveGroups.find(candidate => candidate.id === groupId)
    if (!group) return false
    return executeExactForHwnds(group.windows.map(windowInfo => windowInfo.hwnd), { operation: 'restore' })
  }, [executeExactForHwnds])

  const screenshotWindow = useCallback(async (hwnd: number): Promise<ServiceResult<WindowScreenshotResult>> => {
    if (!isElectron) return { success: false, error: 'Electron runtime unavailable' }
    return executeExactForHwnd(hwnd, { operation: 'screenshot' }) as Promise<ServiceResult<WindowScreenshotResult>>
  }, [executeExactForHwnd])

  const toggleFavoriteWindow = useCallback(async (hwnd: number): Promise<ServiceResult<WindowFavoriteToggleResult>> => {
    if (!isElectron) return { success: false, error: 'Electron runtime unavailable' }
    return executeExactForHwnd(hwnd, { operation: 'toggle-favorite' }) as Promise<ServiceResult<WindowFavoriteToggleResult>>
  }, [executeExactForHwnd])

  const getFavoriteWindows = useCallback(async (): Promise<WindowFavoriteRecord[]> => {
    if (!isElectron) return []
    return window.devhub.windowManager?.getFavorites?.() ?? []
  }, [])

  const openWorkingDir = useCallback(async (hwnd: number): Promise<ServiceResult<WindowOpenDirectoryResult>> => {
    if (!isElectron) return { success: false, error: 'Electron runtime unavailable' }
    return executeExactForHwnd(hwnd, { operation: 'open-working-dir' }) as Promise<ServiceResult<WindowOpenDirectoryResult>>
  }, [executeExactForHwnd])

  return {
    windows,
    groups,
    layouts,
    isScanning,
    refreshState,
    selectedHwnd,
    selectedWindowSnapshot,
    rejectedWindow,
    rejectWindow,
    showSystemWindows,
    selectionRevision,
    selectedGroupId,
    scan,
    resolveWindowTarget,
    executeExactWindowOperation,
    loadInitialWindows,
    focusWindow,
    focusGroup,
    moveWindow,
    createGroup,
    fetchGroups,
    removeGroup,
    renameGroup,
    minimizeGroup,
    saveLayout,
    restoreLayout,
    fetchLayouts,
    removeLayout,
    applyLayout,
    saveSnapshot,
    listSnapshots,
    restoreSnapshot,
    restorePreviousLayout,
    previewLayout,
    getMonitorInfo,
    selectWindow,
    selectGroup,
    getWindowsByPid,
    getWindowsByProcess,
    // Advanced operations
    minimizeWindow,
    maximizeWindow,
    restoreWindow,
    setWindowTopmost,
    getWindowTopmost,
    listTopmostWindows,
    setWindowOpacity,
    setWindowTitle,
    tileWindows,
    cascadeWindows,
    stackWindows,
    minimizeAll,
    restoreAll,
    addToGroup,
    restoreGroup,
    screenshotWindow,
    toggleFavoriteWindow,
    getFavoriteWindows,
    openWorkingDir
  }
}
