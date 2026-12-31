import { create } from 'zustand'

import {
  processScanModeStateSchema,
  processSetModeResultSchema,
  type ProcessScanMode,
  type ProcessScanModeFailureCode,
  type ProcessScanModeState
} from '@shared/schemas/system-monitor'

export interface ScanModeState {
  /** Compatibility alias: the persisted requested mode, never the row inventory. */
  mode: ProcessScanMode
  requestedMode: ProcessScanMode
  effectiveMode: ProcessScanMode
  inventoryMode: ProcessScanMode
  revision: number
  scanRevision: number
  pending: boolean
  pendingMode: ProcessScanMode | null
  stale: boolean
  retryable: boolean
  failureCode: ProcessScanModeFailureCode | null
  failureReason: string | null
  authoritative: boolean
  setMode: (mode: ProcessScanMode) => Promise<ProcessScanMode>
  toggle: () => Promise<ProcessScanMode>
  hydrate: (state: ProcessScanModeState) => boolean
  hydrateIntent: (mode: ProcessScanMode) => void
  resetForTests: () => void
}

const initialState = {
  mode: 'dev' as const,
  requestedMode: 'dev' as const,
  effectiveMode: 'dev' as const,
  inventoryMode: 'dev' as const,
  revision: 0,
  scanRevision: 0,
  pending: false,
  pendingMode: null,
  stale: false,
  retryable: false,
  failureCode: null,
  failureReason: null,
  authoritative: false
}

let latestLocalRequest = 0

function statePatch(state: ProcessScanModeState): Partial<ScanModeState> {
  return {
    mode: state.requestedMode,
    requestedMode: state.requestedMode,
    effectiveMode: state.effectiveMode,
    inventoryMode: state.inventoryMode,
    revision: state.revision,
    scanRevision: state.scanRevision,
    pending: state.pending,
    pendingMode: state.pendingMode ?? null,
    stale: state.stale,
    retryable: state.retryable,
    failureCode: state.code ?? null,
    failureReason: state.reason ?? null,
    authoritative: true
  }
}

function isOlderVersion(
  incoming: Pick<ProcessScanModeState, 'revision' | 'scanRevision'>,
  current: Pick<ScanModeState, 'revision' | 'scanRevision'>
): boolean {
  return incoming.revision < current.revision
    || (incoming.revision === current.revision && incoming.scanRevision < current.scanRevision)
}

export const useScanModeStore = create<ScanModeState>((set, get) => ({
  ...initialState,

  hydrate: (input) => {
    const parsed = processScanModeStateSchema.parse(input)
    if (isOlderVersion(parsed, get())) return false
    set(statePatch(parsed))
    return true
  },

  hydrateIntent: (mode) => {
    const current = get()
    if (current.authoritative || current.pending) return
    set({ mode, requestedMode: mode })
  },

  setMode: async (mode) => {
    const localRequest = ++latestLocalRequest
    const revisionAtRequest = get().revision
    set({
      pending: true,
      pendingMode: mode,
      retryable: false,
      failureCode: null,
      failureReason: null
    })
    try {
      const rawResult = await window.devhub.systemProcess?.setMode?.(mode)
      if (!rawResult) throw new Error('Process scan-mode bridge unavailable')
      const result = processSetModeResultSchema.parse(rawResult)
      if (localRequest !== latestLocalRequest) return get().effectiveMode
      // Another BrowserWindow may already have published a newer main-global
      // revision while this renderer was waiting for its IPC response.
      if (isOlderVersion(result, get())) return get().effectiveMode
      set(statePatch(result))
      return result.effectiveMode
    } catch (error) {
      if (localRequest === latestLocalRequest && get().revision <= revisionAtRequest) {
        set({
          pending: false,
          pendingMode: null,
          stale: true,
          retryable: true,
          failureCode: 'E_SET_MODE_FAILED',
          failureReason: error instanceof Error ? error.message : String(error)
        })
      }
      return get().effectiveMode
    }
  },

  toggle: async () => {
    const current = get()
    if (current.stale && current.retryable && !current.pending) {
      return current.setMode(current.requestedMode)
    }
    const base = current.pendingMode ?? current.requestedMode
    return current.setMode(base === 'dev' ? 'all' : 'dev')
  },

  resetForTests: () => {
    latestLocalRequest = 0
    set(initialState)
  }
}))

// Command palette and every other DOM entry reuse the same transition action.
if (typeof window !== 'undefined') {
  window.addEventListener('devhub:process-scan-mode-toggle', () => {
    void useScanModeStore.getState().toggle()
  })
}
