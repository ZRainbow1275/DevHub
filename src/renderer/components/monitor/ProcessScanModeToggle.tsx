import { useId } from 'react'
import { useScanModeStore } from '../../stores/scanModeStore'
import { useT } from '../../hooks/useT'
import { Icon } from '../icon/Icon'

// source: 02-spec §6 — "show all processes" toolbar toggle (entry point #1 of >=3). Switches the
// process scan mode dev<->all. Default label is "仅开发进程" (dev). Icon tokens only (lucide/tabler),
// NO emoji. A rejected switch (R9.F2.allProcessMode OFF) surfaces a hint without crashing.
export function ProcessScanModeToggle() {
  const { t } = useT()
  const statusId = `process-scan-mode-status-${useId()}`
  const requestedMode = useScanModeStore(state => state.requestedMode)
  const effectiveMode = useScanModeStore(state => state.effectiveMode)
  const inventoryMode = useScanModeStore(state => state.inventoryMode)
  const revision = useScanModeStore(state => state.revision)
  const scanRevision = useScanModeStore(state => state.scanRevision)
  const pending = useScanModeStore(state => state.pending)
  const pendingMode = useScanModeStore(state => state.pendingMode)
  const stale = useScanModeStore(state => state.stale)
  const failureCode = useScanModeStore(state => state.failureCode)
  const failureReason = useScanModeStore(state => state.failureReason)
  const toggle = useScanModeStore(state => state.toggle)

  const isAll = requestedMode === 'all'
  const requestedLabel = isAll ? t('monitor.process.scan.all') : t('monitor.process.scan.devOnly')
  const statusText = pending
    ? `${pendingMode === 'all' ? t('monitor.process.scan.all') : t('monitor.process.scan.devOnly')}…`
    : stale && failureCode
      ? `${failureCode}${failureReason ? `: ${failureReason}` : ''}`
      : null

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        data-testid="toggle-all-processes"
        data-mode={requestedMode}
        data-effective-mode={effectiveMode}
        data-inventory-mode={inventoryMode}
        data-revision={revision}
        data-scan-revision={scanRevision}
        data-pending={String(pending)}
        data-stale={String(stale)}
        data-failure-code={failureCode ?? undefined}
        disabled={pending}
        aria-busy={pending}
        aria-pressed={isAll}
        aria-describedby={statusText ? statusId : undefined}
        onClick={() => { void toggle() }}
        title={isAll ? t('monitor.process.scan.showDevOnlyTitle') : t('monitor.process.scan.showAllTitle')}
        className="inline-flex items-center gap-1.5 rounded-md border border-surface-700 bg-surface-900 px-2 py-1 text-xs text-text hover:bg-surface-800 disabled:opacity-50"
      >
        <Icon token={isAll ? 'lucide:LayoutList' : 'tabler:filter'} size={14} />
        <span>{requestedLabel}</span>
      </button>
      {statusText ? (
        <span
          id={statusId}
          role="status"
          aria-live="polite"
          data-testid="scan-mode-status"
          className="text-[11px] text-warning"
        >
          {statusText}
        </span>
      ) : null}
    </div>
  )
}
