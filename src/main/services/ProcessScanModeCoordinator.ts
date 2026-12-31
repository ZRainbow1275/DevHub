import type { AppSettings, ProcessSettings } from '@shared/types'
import {
  processSetModeResultSchema,
  type ProcessScanMode,
  type ProcessScanModeFailureCode,
  type ProcessScanModeState,
  type ProcessSetModeResult
} from '@shared/schemas/system-monitor'
import type { ScannerCache } from './ScannerCache'

interface ProcessModeAppStore {
  getSettings(): AppSettings
  updateSettings(updates: Partial<AppSettings>): void
}

interface ProcessModeScanner {
  getScanMode?(): ProcessScanMode
  setScanMode?(mode: ProcessScanMode): void
}

export interface ProcessScanRetryCommit {
  inventoryMode: ProcessScanMode
  scanRevision: number
  shouldCommit(): boolean
}

export interface ProcessModeScannerManager {
  getCache(): ScannerCache
  retryScanner(
    type: 'processes',
    options?: { processScan?: ProcessScanRetryCommit }
  ): Promise<{ success: boolean; error?: string }>
}

interface ProcessScanModeCoordinatorOptions {
  appStore: ProcessModeAppStore
  scanner: ProcessModeScanner | null
  scannerManager: ProcessModeScannerManager | null
  featureEnabled(): boolean
  applySettings(settings: ProcessSettings): void
}

interface Intent {
  mode: ProcessScanMode
  revision: number
}

function persistedMode(settings: AppSettings): ProcessScanMode {
  return settings.process.showSystemProcesses ? 'all' : 'dev'
}

function initialState(options: ProcessScanModeCoordinatorOptions): ProcessScanModeState {
  const requestedMode = persistedMode(options.appStore.getSettings())
  const effectiveMode = options.scanner?.getScanMode?.() ?? 'dev'
  const cached = options.scannerManager?.getCache().getProcessScanState()
  const inventoryMode = cached?.inventoryMode ?? effectiveMode
  const revision = cached?.revision ?? 0
  const scanRevision = cached?.scanRevision ?? 0
  const stale = requestedMode !== effectiveMode || effectiveMode !== inventoryMode
  const featureDisabled = requestedMode === 'all' && !options.featureEnabled()
  return {
    requestedMode,
    effectiveMode,
    inventoryMode,
    revision,
    scanRevision,
    pending: false,
    stale,
    retryable: stale && !featureDisabled,
    code: featureDisabled ? 'E_FEATURE_DISABLED' : stale ? 'E_INVENTORY_STALE' : undefined,
    reason: featureDisabled ? 'All-process mode is disabled' : undefined
  }
}

export class ProcessScanModeCoordinator {
  private readonly options: ProcessScanModeCoordinatorOptions
  private latestRevision: number
  private queue: Promise<void> = Promise.resolve()
  private localState: ProcessScanModeState

  constructor(options: ProcessScanModeCoordinatorOptions) {
    this.options = options
    this.localState = initialState(options)
    this.latestRevision = this.localState.revision
    this.publish(this.localState)
  }

  getState(): ProcessScanModeState {
    return this.options.scannerManager?.getCache().getProcessScanState() ?? this.localState
  }

  request(mode: ProcessScanMode): Promise<ProcessSetModeResult> {
    // A renderer can observe the shared cache after another window has
    // advanced the global mode revision.  Rebase before allocating a new
    // intent so this coordinator never publishes a lower revision.
    this.latestRevision = Math.max(this.latestRevision, this.getState().revision)
    const intent: Intent = { mode, revision: ++this.latestRevision }
    const current = this.getState()
    this.publish({
      ...current,
      revision: intent.revision,
      pending: true,
      pendingMode: mode,
      stale: current.requestedMode !== mode
        || current.effectiveMode !== mode
        || current.inventoryMode !== mode,
      retryable: false,
      code: undefined,
      reason: undefined
    })

    const transition = this.queue.then(() => this.execute(intent))
    this.queue = transition.then(() => undefined, () => undefined)
    return transition
  }

  private publish(state: ProcessScanModeState): ProcessScanModeState {
    this.localState = state
    return this.options.scannerManager?.getCache().updateProcessScanState(state) ?? state
  }

  private result(
    state: ProcessScanModeState,
    ok: boolean,
    rejected: boolean
  ): ProcessSetModeResult {
    return processSetModeResultSchema.parse({
      ...state,
      ok,
      mode: state.effectiveMode,
      rejected
    })
  }

  private staleResult(intent: Intent): ProcessSetModeResult {
    const current = this.getState()
    return this.result({
      ...current,
      revision: intent.revision,
      pending: false,
      pendingMode: undefined,
      stale: true,
      retryable: false,
      code: 'E_STALE_INTENT',
      reason: 'A newer process scan-mode intent superseded this transition'
    }, false, false)
  }

  private fail(
    intent: Intent,
    code: ProcessScanModeFailureCode,
    reason: string,
    retryable: boolean,
    rejected: boolean,
    overrides: Partial<ProcessScanModeState> = {}
  ): ProcessSetModeResult {
    if (intent.revision !== this.latestRevision) return this.staleResult(intent)
    const current = this.getState()
    const next = this.publish({
      ...current,
      ...overrides,
      revision: intent.revision,
      pending: false,
      pendingMode: undefined,
      stale: overrides.stale ?? (
        (overrides.requestedMode ?? current.requestedMode) !== (overrides.effectiveMode ?? current.effectiveMode)
        || (overrides.effectiveMode ?? current.effectiveMode) !== (overrides.inventoryMode ?? current.inventoryMode)
      ),
      retryable,
      code,
      reason
    })
    return this.result(next, false, rejected)
  }

  private async execute(intent: Intent): Promise<ProcessSetModeResult> {
    if (intent.revision !== this.latestRevision) return this.staleResult(intent)

    const { appStore, scanner, scannerManager } = this.options
    if (!scanner?.getScanMode || !scanner.setScanMode || !scannerManager) {
      return this.fail(intent, 'E_NOT_READY', 'Process scanner is not ready', false, true)
    }
    if (intent.mode === 'all' && !this.options.featureEnabled()) {
      return this.fail(intent, 'E_FEATURE_DISABLED', 'All-process mode is disabled', false, true)
    }

    const beforePersist = this.getState()
    if (
      beforePersist.requestedMode === intent.mode
      && beforePersist.effectiveMode === intent.mode
      && beforePersist.inventoryMode === intent.mode
      && !beforePersist.stale
    ) {
      const settled = this.publish({
        ...beforePersist,
        revision: intent.revision,
        scanRevision: intent.revision,
        pending: false,
        pendingMode: undefined,
        retryable: false,
        code: undefined,
        reason: undefined
      })
      return this.result(settled, true, false)
    }

    try {
      appStore.updateSettings({
        process: { showSystemProcesses: intent.mode === 'all' } as ProcessSettings
      })
    } catch (error) {
      return this.fail(
        intent,
        'E_PERSIST_FAILED',
        error instanceof Error ? error.message : String(error),
        false,
        true,
        {
          requestedMode: beforePersist.requestedMode,
          effectiveMode: beforePersist.effectiveMode,
          inventoryMode: beforePersist.inventoryMode,
          scanRevision: beforePersist.scanRevision
        }
      )
    }

    if (intent.revision !== this.latestRevision) return this.staleResult(intent)
    this.publish({
      ...this.getState(),
      requestedMode: intent.mode,
      revision: intent.revision,
      pending: true,
      pendingMode: intent.mode,
      stale: true,
      retryable: false,
      code: undefined,
      reason: undefined
    })

    const previousEffective = scanner.getScanMode()
    try {
      this.options.applySettings(appStore.getSettings().process)
      if (scanner.getScanMode() !== intent.mode) {
        throw new Error('Applied process settings did not select the requested scan mode')
      }
    } catch (error) {
      scanner.setScanMode(previousEffective)
      return this.fail(
        intent,
        'E_APPLY_FAILED',
        error instanceof Error ? error.message : String(error),
        true,
        false,
        {
          requestedMode: intent.mode,
          effectiveMode: previousEffective,
          inventoryMode: beforePersist.inventoryMode,
          scanRevision: beforePersist.scanRevision,
          stale: true
        }
      )
    }

    if (intent.revision !== this.latestRevision) return this.staleResult(intent)
    this.publish({
      ...this.getState(),
      requestedMode: intent.mode,
      effectiveMode: intent.mode,
      revision: intent.revision,
      pending: true,
      pendingMode: intent.mode,
      stale: this.getState().inventoryMode !== intent.mode,
      retryable: false,
      code: undefined,
      reason: undefined
    })

    const retry = await scannerManager.retryScanner('processes', {
      processScan: {
        inventoryMode: intent.mode,
        scanRevision: intent.revision,
        shouldCommit: () => intent.revision === this.latestRevision
      }
    })
    if (intent.revision !== this.latestRevision || retry.error === 'E_STALE_INTENT') {
      return this.staleResult(intent)
    }
    if (!retry.success) {
      return this.fail(
        intent,
        retry.error === 'E_NOT_READY' ? 'E_NOT_READY' : 'E_SCAN_FAILED',
        retry.error ?? 'Process scan failed',
        true,
        false,
        {
          requestedMode: intent.mode,
          effectiveMode: intent.mode,
          inventoryMode: beforePersist.inventoryMode,
          scanRevision: beforePersist.scanRevision,
          stale: true
        }
      )
    }

    const committed = scannerManager.getCache().getProcessScanState()
    if (
      committed.scanRevision !== intent.revision
      || committed.inventoryMode !== intent.mode
    ) {
      return this.fail(
        intent,
        'E_SCAN_FAILED',
        'Process scan completed without publishing the requested inventory revision',
        true,
        false,
        { requestedMode: intent.mode, effectiveMode: intent.mode, stale: true }
      )
    }
    return this.result(committed, true, false)
  }
}
