import { useEffect, useRef } from 'react'
import { useScannerStore, type InitStatus } from '../stores/scannerStore'
import { getWindowScanError, useWindowStore, withSystemWindows } from '../stores/windowStore'

export function useScannerRuntime(enabled = true): InitStatus {
  const initialize = useScannerStore(state => state.initialize)
  const initStatus = useScannerStore(state => state.initStatus)
  const applySnapshot = useScannerStore(state => state.applySnapshot)
  const applyProcessesDiff = useScannerStore(state => state.applyProcessesDiff)
  const applyPortsDiff = useScannerStore(state => state.applyPortsDiff)
  const applyWindowsDiff = useScannerStore(state => state.applyWindowsDiff)
  const applyAiTasksDiff = useScannerStore(state => state.applyAiTasksDiff)
  const updateSummary = useScannerStore(state => state.updateSummary)
  const handlers = useRef({ applySnapshot, applyProcessesDiff, applyPortsDiff, applyWindowsDiff, applyAiTasksDiff, updateSummary })
  handlers.current = { applySnapshot, applyProcessesDiff, applyPortsDiff, applyWindowsDiff, applyAiTasksDiff, updateSummary }

  useEffect(() => {
    if (!enabled || !window.devhub?.scanner) return
    const scanner = window.devhub.scanner
    let disposed = false
    let recovering = false
    let gapRevision = 0
    const recoverWindowGap = async () => {
      if (recovering) return
      recovering = true
      const caughtUp = () => (useScannerStore.getState().scannerStatus.windows.windowRevision ?? 0) >= gapRevision
      try {
        // A concurrent channel can invalidate a full preload pull. Retry once
        // against the highest missing revision, never against a wall clock.
        for (let attempt = 0; attempt < 2 && !disposed && !caughtUp(); attempt++) {
          try {
            const snapshot = await scanner.getSnapshot()
            if (!disposed && snapshot) handlers.current.applySnapshot(snapshot)
          } catch (error) {
            if (attempt === 1 && !disposed && !caughtUp()) console.warn('Window cache resync failed:', error)
          }
        }
        if (!disposed && !caughtUp()) useScannerStore.getState().setScannerTypeError('windows', 'E_INVENTORY_STALE')
      } finally {
        recovering = false
      }
    }
    const unsubscribers = [
      // Project once per renderer, including while the resident monitor is hidden.
      useScannerStore.subscribe((current, previous) => {
        const status = current.scannerStatus.windows
        if (status === previous.scannerStatus.windows && previous.windows === current.windows) return
        const inventory = useWindowStore.getState()
        const { refreshState } = inventory
        if (status.error !== null) {
          // A secondary renderer may first see the last successful inventory
          // in the error snapshot that flushed its pending batch.
          const advanced = (status.windowRevision ?? 0) > (previous.scannerStatus.windows.windowRevision ?? 0)
          const rows = advanced ? withSystemWindows(current.windows, inventory.windows) : inventory.windows
          if (advanced) inventory.setWindows(rows)
          if (!refreshState.pending) inventory.setRefreshState({
            revision: refreshState.revision, pending: false, stale: rows.length > 0,
            retryable: true, ...getWindowScanError(status.error)
          })
          return
        }
        if (!status.ready) return
        if (refreshState.retryable && !refreshState.pending) {
          inventory.setRefreshState({ revision: refreshState.revision, pending: false, stale: false, retryable: false })
        }
        if (previous.scannerStatus.windows.ready && previous.windows === current.windows) return
        inventory.setWindows(withSystemWindows(current.windows, inventory.windows))
      }),
      scanner.onProcessesDiff(diff => handlers.current.applyProcessesDiff(diff)),
      scanner.onPortsDiff(diff => handlers.current.applyPortsDiff(diff)),
      scanner.onWindowsDiff(diff => {
        if (handlers.current.applyWindowsDiff(diff) === 'gap') {
          gapRevision = Math.max(gapRevision, diff.windowRevision!)
          void recoverWindowGap()
        }
      }),
      scanner.onAiTasksDiff(diff => handlers.current.applyAiTasksDiff(diff)),
      scanner.onSummaryUpdate(summary => handlers.current.updateSummary(summary)),
      scanner.onSnapshotPush(snapshot => handlers.current.applySnapshot(snapshot))
    ]
    void initialize()
    return () => {
      disposed = true
      unsubscribers.forEach(unsubscribe => unsubscribe())
    }
  }, [enabled, initialize])

  return initStatus
}
