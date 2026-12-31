import { create } from 'zustand'
import { WindowInfo, WindowGroup, WindowLayout } from '@shared/types-extended'
import type { WindowExactTarget } from '@shared/schemas/r8-runtime'
import { createExactWindowTargetResolutionRequest, getWindowExactTargetLease, windowInfoMatchesExactTarget } from '../utils/windowExactTarget'

export const LAYOUT_PRESETS = {
  tile: { name: '平铺 (Tile)', description: '等分屏幕给所有窗口' },
  masterSlave: { name: '主次分区 (Master-Slave)', description: '主窗口占大面积，其余小排列' },
  cascade: { name: '层叠 (Cascade)', description: '窗口斜向层叠排列' },
} as const

export interface WindowRefreshState {
  revision: number
  pending: boolean
  stale: boolean
  retryable: boolean
  code?: string
  reason?: string
}

export function getWindowScanError(error: unknown): { code: string; reason: string } {
  const reason = error instanceof Error ? error.message : String(error ?? 'Window scan failed')
  return {
    code: reason.match(/\bE_[A-Z0-9_]+\b/)?.[0] ?? 'E_SCAN_FAILED',
    reason
  }
}

const INITIAL_WINDOW_REFRESH_STATE: WindowRefreshState = {
  revision: 0,
  pending: false,
  stale: false,
  retryable: false
}

function isSameWindow(left: WindowInfo, right: WindowInfo): boolean {
  return left.hwnd === right.hwnd
    && left.title === right.title
    && left.processName === right.processName
    && left.pid === right.pid
    && left.ownerProcessStartedAt === right.ownerProcessStartedAt
    && left.fingerprintHash === right.fingerprintHash
    && left.windowLeaseId === right.windowLeaseId
    && left.className === right.className
    && left.rect.x === right.rect.x
    && left.rect.y === right.rect.y
    && left.rect.width === right.rect.width
    && left.rect.height === right.rect.height
    && left.isVisible === right.isVisible
    && left.isMinimized === right.isMinimized
    && left.isSystemWindow === right.isSystemWindow
}

function mergeWindows(current: WindowInfo[], incoming: WindowInfo[]): WindowInfo[] {
  if (current === incoming) return current

  const currentByHwnd = new Map(current.map(window => [window.hwnd, window]))
  const next = incoming.map(window => {
    const previous = currentByHwnd.get(window.hwnd)
    return previous && isSameWindow(previous, window) ? previous : window
  })

  if (
    current.length === next.length
    && current.every((window, index) => window === next[index])
  ) {
    return current
  }

  return next
}

// Background snapshots omit system windows. A current ordinary HWND wins over a saved system row.
export function withSystemWindows(ordinary: WindowInfo[], inventory: WindowInfo[]): WindowInfo[] {
  const system = inventory.filter(row => row.isSystemWindow)
  if (system.length === 0) return ordinary
  const liveHandles = new Set(ordinary.map(row => row.hwnd))
  return [...ordinary, ...system.filter(row => !liveHandles.has(row.hwnd))]
}

interface WindowState {
  windows: WindowInfo[]
  showSystemWindows: boolean
  groups: WindowGroup[]
  layouts: WindowLayout[]
  isScanning: boolean
  refreshState: WindowRefreshState
  selectedHwnd: number | null
  selectedWindowSnapshot: WindowInfo | null
  selectedWindowTarget: WindowExactTarget | null
  rejectedWindow: { target: WindowExactTarget; reason: 'owner-exited' | 'pid-reused' } | null
  selectionRevision: number
  selectedGroupId: string | null
  activePreset: string | null

  // Actions
  setWindows: (windows: WindowInfo[], showSystemWindows?: boolean) => void
  rejectWindow: (target: WindowExactTarget, revision: number, reason: 'owner-exited' | 'pid-reused') => void
  setGroups: (groups: WindowGroup[]) => void
  setLayouts: (layouts: WindowLayout[]) => void
  setScanning: (scanning: boolean) => void
  setRefreshState: (refreshState: WindowRefreshState) => void
  selectWindow: (hwnd: number | null) => void
  applySelectionSnapshot: (target: WindowExactTarget, revision: number) => boolean
  selectGroup: (groupId: string | null) => void
  setActivePreset: (preset: string | null) => void
  addGroup: (group: WindowGroup) => void
  removeGroup: (groupId: string) => void
  addLayout: (layout: WindowLayout) => void
  removeLayout: (layoutId: string) => void

  // Layout preset
  applyLayoutPreset: (preset: keyof typeof LAYOUT_PRESETS, hwnds: number[]) => Promise<boolean>

  // Computed
  getWindowsByPid: (pid: number) => WindowInfo[]
  getWindowsByProcess: (processName: string) => WindowInfo[]
}

export function getLiveWindowSelection(state: WindowState): WindowExactTarget | null {
  const snapshot = state.selectedWindowSnapshot
  if (!snapshot || snapshot.isSystemWindow || state.rejectedWindow || state.selectedHwnd !== snapshot.hwnd) return null
  const target = getWindowExactTargetLease(snapshot)
  return target && state.windows.some(row => windowInfoMatchesExactTarget(row, target)) ? target : null
}

export const useWindowStore = create<WindowState>((set, get) => ({
  windows: [],
  showSystemWindows: false,
  groups: [],
  layouts: [],
  isScanning: false,
  refreshState: INITIAL_WINDOW_REFRESH_STATE,
  selectedHwnd: null,
  selectedWindowSnapshot: null,
  selectedWindowTarget: null,
  rejectedWindow: null,
  selectionRevision: 0,
  selectedGroupId: null,
  activePreset: null,

  setWindows: (windows, includeSystem) => set((state) => {
    const showSystemWindows = includeSystem ?? state.showSystemWindows
    const merged = mergeWindows(state.windows, windows)
    let selectedWindowSnapshot: WindowInfo | null = null
    if (state.selectedHwnd !== null) {
      if (state.selectedWindowSnapshot?.hwnd === state.selectedHwnd) {
        // Keep the click-time snapshot until the user explicitly reselects.
        // The live row is consumed separately while its owner identity remains
        // trusted; replacing this anchor here would silently accept HWND/PID reuse.
        selectedWindowSnapshot = state.selectedWindowSnapshot
      } else {
        selectedWindowSnapshot = merged.find(window => window.hwnd === state.selectedHwnd
          && (!state.selectedWindowTarget || JSON.stringify(getWindowExactTargetLease(window)) === JSON.stringify(state.selectedWindowTarget))) ?? null
      }
    }
    if (state.windows === merged && state.selectedWindowSnapshot === selectedWindowSnapshot && state.showSystemWindows === showSystemWindows) return state
    return { windows: merged, selectedWindowSnapshot, showSystemWindows }
  }),

  rejectWindow: (target, revision, reason) => set(state => {
    if (revision !== state.selectionRevision || !state.selectedWindowSnapshot || state.rejectedWindow
      || !windowInfoMatchesExactTarget(state.selectedWindowSnapshot, target)) return state
    return { rejectedWindow: { target, reason } }
  }),

  setGroups: (groups) => set({ groups }),

  setLayouts: (layouts) => set({ layouts }),

  setScanning: (isScanning) => set({ isScanning }),

  setRefreshState: (refreshState) => set({ refreshState }),

  selectWindow: (selectedHwnd) => set((state) => {
    const selectedWindowSnapshot = selectedHwnd === null ? null : state.windows.find(window => window.hwnd === selectedHwnd) ?? null
    return { selectedHwnd, selectedWindowSnapshot, rejectedWindow: null,
      selectedWindowTarget: selectedWindowSnapshot ? getWindowExactTargetLease(selectedWindowSnapshot) : null,
      selectionRevision: state.selectionRevision + 1 }
  }),

  applySelectionSnapshot: (target, selectionRevision) => {
    const current = get()
    const currentTarget = current.selectedWindowSnapshot ? getWindowExactTargetLease(current.selectedWindowSnapshot) : current.selectedWindowTarget
    const sameTarget = JSON.stringify(currentTarget) === JSON.stringify(target)
    if (current.selectionRevision > selectionRevision || (current.selectionRevision === selectionRevision && !sameTarget)) return false
    if (current.selectionRevision === selectionRevision && sameTarget) return true
    const selectedWindowSnapshot = current.windows.find(window => JSON.stringify(getWindowExactTargetLease(window)) === JSON.stringify(target))
      ?? (sameTarget ? current.selectedWindowSnapshot : null)
    set({ selectedHwnd: target.hwnd, selectedWindowTarget: target, selectedWindowSnapshot, selectionRevision, rejectedWindow: null })
    return true
  },

  selectGroup: (selectedGroupId) => set({ selectedGroupId }),

  setActivePreset: (activePreset) => set({ activePreset }),

  addGroup: (group) =>
    set((state) => ({
      groups: [...state.groups, group]
    })),

  removeGroup: (groupId) =>
    set((state) => ({
      groups: state.groups.filter((g) => g.id !== groupId),
      selectedGroupId: state.selectedGroupId === groupId ? null : state.selectedGroupId
    })),

  addLayout: (layout) =>
    set((state) => ({
      layouts: [...state.layouts, layout]
    })),

  removeLayout: (layoutId) =>
    set((state) => ({
      layouts: state.layouts.filter((l) => l.id !== layoutId)
    })),

  applyLayoutPreset: async (preset, hwnds) => {
    if (hwnds.length === 0) return false
    const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
    if (!isElectron) return false
    try {
      const bridge = window.devhub.windowManager
      const sourceWindows = hwnds.map(hwnd => get().windows.find(windowInfo => windowInfo.hwnd === hwnd))
      if (!bridge?.resolveTarget || !bridge.executeExact || sourceWindows.some(windowInfo => !windowInfo)) return false
      const layoutPreset = preset === 'cascade' ? 'cascade' : 'tile-auto'
      const rects = await bridge.previewLayout?.(layoutPreset, hwnds.length) ?? []
      if (rects.length !== hwnds.length) return false
      const targets = await Promise.all(sourceWindows.map(async windowInfo => {
        const requestId = crypto.randomUUID()
        const request = createExactWindowTargetResolutionRequest(windowInfo!, requestId)
        if (!request) return null
        const resolution = await bridge.resolveTarget(request)
        return resolution.requestId === requestId && resolution.status === 'resolved' ? resolution.target : null
      }))
      if (!targets.every((target): target is WindowExactTarget => target !== null)) return false
      const restorePoint = await bridge.saveSnapshot?.(
        `DevHub restore point ${new Date().toISOString()}`,
        'Exact layout restore point',
        targets
      )
      if (!restorePoint?.success) return false
      let success = true
      for (let index = 0; index < targets.length; index += 1) {
        const result = await bridge.executeExact({
          target: targets[index]!,
          operation: 'move-resize',
          rect: rects[index],
          confirmedBy: 'window-store-layout'
        })
        if (!result.success) {
          success = false
          break
        }
      }
      if (success) {
        set({ activePreset: preset })
      }
      return success
    } catch (error) {
      console.warn('Failed to apply layout preset:', error instanceof Error ? error.message : 'Unknown error')
      return false
    }
  },

  getWindowsByPid: (pid) => {
    return get().windows.filter((w) => w.pid === pid)
  },

  getWindowsByProcess: (processName) => {
    const lowerName = processName.toLowerCase()
    return get().windows.filter((w) =>
      w.processName.toLowerCase().includes(lowerName)
    )
  }
}))
