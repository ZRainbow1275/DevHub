import { ipcMain, BrowserWindow, shell, type WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import type { ProcessSettings } from '@shared/types'
import { IPC_CHANNELS_EXT, ProcessInfo, ProcessGroup, ProcessDeepDetail, ProcessConnectionsResult, type ProcessEnvironmentResult, type ProcessModulesResult, ServiceResult, isProtectedProcess, AccessReport } from '@shared/types-extended'
import { SystemProcessScanner } from '../services/SystemProcessScanner'
import { PortScanner } from '../services/PortScanner'
import { AppStore } from '../store/AppStore'
import { validatePid } from '../utils/validation'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import { auditLogger } from '../services/AuditLogger'
import { AdminRelaunch } from '../services/elevation/AdminRelaunch'
import { ScannerRegistry } from '../services/runtime/ScannerRegistry'
import { ProcessTagStore } from '../services/ProcessTagStore'
import { ProcessBatchExecutor } from '../services/ProcessBatchExecutor'
import { z } from 'zod'
import type { SharedMonitorRuntime } from './runtimeBundle'
import type { R8RuntimeService } from '../services/R8RuntimeService'
import {
  processBatchCancelResponseSchema,
  processBatchJobRequestSchema,
  processBatchRequestSchema,
  processBatchStartResponseSchema,
  processBatchProgressSchema,
  processBatchUndoResponseSchema,
  PROCESS_BATCH_LIMITS,
  processHistoryBatchRequestSchema,
  processHistoryBatchResponseSchema,
  processHistoryReadResultSchema,
  processHistoryRequestSchema,
  processRelationshipResultSchema,
  processShortHistoryResultSchema,
  popoutProcessTargetSchema,
  processPriorityRequestSchema,
  processTerminationRequestSchema,
  processTerminationResultSchema,
  processZombieCleanupRequestSchema,
  processZombieCleanupResultSchema,
  processTagRemoveRequestSchema,
  processTagSetRequestSchema,
  type ProcessBatchCancelResponse,
  type ProcessBatchStartResponse,
  type ProcessBatchProgress,
  type ProcessBatchUndoResponse,
  processTagsImportRequestSchema,
  type ProcessHistoryBatchResponse,
  type ProcessHistoryReadResult,
  type ProcessRelationshipResult,
  type ProcessShortHistoryResult,
  type ProcessTerminationRequest,
  type ProcessTerminationResult,
  type ProcessZombieCleanupResult,
  type ProcessTag,
  type ProcessTagsImportResponse,
  type ProcessTagsListResponse,
} from '@shared/schemas/r8-runtime'
// source: 02-spec §4 — F2 system monitor IPC (set-mode / system-metrics / unified / load-deep).
import {
  processSetModeRequestSchema,
  processGetUnifiedRequestSchema,
  processLoadDeepRequestSchema,
  processProbeCancelRequestSchema,
  processProbeRequestSchema,
  processGetUnifiedResultSchema,
  processLoadDeepResultSchema,
  processSetModeResultSchema,
  systemMetricsScopeSchema,
  type ProcessScanMode,
  type ProcessSetModeResult,
  type SystemMetrics,
} from '@shared/schemas/system-monitor'
import { SystemMetricsCollector } from '../services/monitor/SystemMetricsCollector'
import { PdhSession } from '../services/monitor/PdhSession'
import { isFeatureEnabled } from '@shared/feature-flags'
import { createProcessResourceNotificationUpdater } from '../services/monitor/MonitorNotifications'
import { configureProcessScanner } from '../services/monitor/ResidentMonitorSettings'
import { getCurrentLocale } from './i18nHandlers'
import { ProcessScanModeCoordinator } from '../services/ProcessScanModeCoordinator'

// Zod schemas for IPC input validation
const pidSchema = z.number().int().positive()
const filePathSchema = z.string().min(1).max(500).regex(/^[A-Za-z]:[/\\]/, 'Must be an absolute path')
const processHistoryHashKeySchema = /^[a-f0-9]{64}$/i

export function normalizeProcessHistoryBatchKey(key: string): string {
  const normalized = key.trim()
  return processHistoryHashKeySchema.test(normalized)
    ? normalized.toLowerCase()
    : createHash('sha256').update(normalized).digest('hex')
}

let processScanner: SystemProcessScanner | null = null
let portScanner: PortScanner | null = null
let processTagStore: ProcessTagStore | null = null
let processBatchExecutor: ProcessBatchExecutor | null = null
let ownsProcessScanner = false
// source: 02-spec §5.2 — true system metrics collector (additive; faux summary kept intact).
let systemMetricsCollector: SystemMetricsCollector | null = null
let systemMetricsRuntime: SharedMonitorRuntime | undefined
// source: 02-spec §5.4/§5.5 — resident PDH session supplying per-process disk/gpu rates. Single
// long-lived child (NO spawn-per-call). Only started when R9.F2.perProcDiskNetGpu is ON.
let pdhSession: PdhSession | null = null
let allProcessModeEnabled = false
let deepRowFieldsEnabled = true
let processScanModeCoordinator: ProcessScanModeCoordinator | null = null
let zombieCleanupInFlight: Promise<ProcessZombieCleanupResult> | null = null
let activeResourceNotifications: ReturnType<typeof createProcessResourceNotificationUpdater> | null = null
const activeProcessProbes = new Map<string, { controller: AbortController; senderId: number }>()
interface ProcessBatchOwnerEntry {
  owner: WebContents
  onDestroyed: () => void
  cleanupTimer: ReturnType<typeof setTimeout> | null
}

const processBatchOwners = new Map<string, ProcessBatchOwnerEntry>()

function isTerminalProcessBatchProgress(progress: ProcessBatchProgress): boolean {
  return progress.state === 'completed' || progress.state === 'cancelled'
}

function unrefProcessBatchTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref()
  }
}

function removeProcessBatchOwner(jobId: string, expected?: ProcessBatchOwnerEntry): void {
  const entry = processBatchOwners.get(jobId)
  if (!entry || (expected && entry !== expected)) return
  if (entry.cleanupTimer) {
    clearTimeout(entry.cleanupTimer)
    entry.cleanupTimer = null
  }
  entry.owner.removeListener('destroyed', entry.onDestroyed)
  processBatchOwners.delete(jobId)
}

function scheduleProcessBatchOwnerCleanup(jobId: string): void {
  const entry = processBatchOwners.get(jobId)
  if (!entry || entry.cleanupTimer) return
  entry.cleanupTimer = setTimeout(() => {
    entry.cleanupTimer = null
    removeProcessBatchOwner(jobId, entry)
  }, PROCESS_BATCH_LIMITS.JOB_RETENTION_MS)
  unrefProcessBatchTimer(entry.cleanupTimer)
}

function normalizeProcessProbeRequest(input: unknown) {
  return processProbeRequestSchema.parse(typeof input === 'number' ? { pid: input } : input)
}

function assertProcessProbeSender(
  mainWindow: BrowserWindow,
  runtime: R8RuntimeService | undefined,
  senderId: number,
  request: ReturnType<typeof normalizeProcessProbeRequest>
): void {
  if (mainWindow.webContents.id === senderId) return
  if (!Number.isSafeInteger(request.processStartedAt) || Number(request.processStartedAt) <= 0) {
    throw Object.assign(new Error('E_PERMISSION:process probes from a secondary renderer require an exact generation'), { code: 'E_PERMISSION' })
  }
  assertProcessOperationSender(mainWindow, runtime, senderId, {
    kind: 'process',
    pid: request.pid,
    processStartedAt: Number(request.processStartedAt)
  })
}

async function runProcessProbe<T>(
  event: Electron.IpcMainInvokeEvent,
  input: unknown,
  run: (request: ReturnType<typeof normalizeProcessProbeRequest>, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const parsed = normalizeProcessProbeRequest(input)
  const request = { ...parsed, requestId: parsed.requestId ?? randomUUID() }
  if (activeProcessProbes.has(request.requestId)) {
    throw new Error(`Duplicate process probe requestId: ${request.requestId}`)
  }
  const controller = new AbortController()
  const abortOnDestroyed = (): void => controller.abort()
  activeProcessProbes.set(request.requestId, { controller, senderId: event.sender.id })
  event.sender.once('destroyed', abortOnDestroyed)
  try {
    return await run(request, controller.signal)
  } finally {
    event.sender.removeListener('destroyed', abortOnDestroyed)
    if (activeProcessProbes.get(request.requestId)?.controller === controller) {
      activeProcessProbes.delete(request.requestId)
    }
  }
}

// Resolve an R9 feature flag honouring runtime overrides when the R8 runtime is available, else the
// shared default. Used to gate the additive F2 behaviours (all-process mode / deep fields / rates).
function resolveFlag(
  runtime: R8RuntimeService | undefined,
  flag: 'R9.F2.allProcessMode' | 'R9.F2.trueSystemMetrics' | 'R9.F2.deepRowFields' | 'R9.F2.perProcDiskNetGpu'
): boolean {
  if (runtime) {
    try {
      return runtime.getFeatureFlag(flag)
    } catch {
      // fall through to the shared default
    }
  }
  return isFeatureEnabled(flag)
}

function effectiveZombiePolicy(settings: ProcessSettings): ProcessSettings['zombiePolicy'] {
  return settings.autoCleanZombies && settings.zombiePolicy === 'manual'
    ? 'auto-safe'
    : settings.zombiePolicy
}

function assertProcessOperationSender(
  mainWindow: BrowserWindow,
  runtime: R8RuntimeService | undefined,
  senderId: number,
  target: ProcessTerminationRequest['target']
): void {
  if (mainWindow.webContents.id === senderId) return
  if (runtime?.isProcessOperationSender(senderId, target)) return
  throw Object.assign(new Error('E_PERMISSION:sender is not authorized for this process target'), { code: 'E_PERMISSION' })
}

type ProcessTerminationOperation = 'process:kill' | 'process:kill-tree'

function terminationFailure(
  target: ProcessTerminationRequest['target'],
  code: Exclude<ProcessTerminationResult['code'], 'OK'>,
  retryable: boolean,
  reason: string
): ProcessTerminationResult {
  return processTerminationResultSchema.parse({ success: false, code, retryable, reason, target })
}

async function terminateExactProcess(
  scanner: SystemProcessScanner | null,
  request: ProcessTerminationRequest,
  operation: ProcessTerminationOperation,
  tree: boolean
): Promise<ProcessTerminationResult> {
  const { target } = request
  const { pid, processStartedAt } = target
  const audit = (result: ProcessTerminationResult, name?: string): ProcessTerminationResult => {
    auditLogger.log(operation, {
      target,
      name,
      confirmedBy: request.confirmedBy,
      code: result.code,
      retryable: result.retryable
    }, result.success ? 'success' : result.code === 'E_STALE' || result.code === 'E_PROTECTED' ? 'refused' : 'error', result.reason)
    return result
  }

  if (!scanner) {
    return audit(terminationFailure(target, 'E_NOT_READY', true, 'Process scanner is not ready.'))
  }

  const process = scanner.getCachedInventorySnapshot()
    .find(candidate => candidate.pid === pid && candidate.startTimeReal === processStartedAt)
  if (!process) {
    return audit(terminationFailure(target, 'E_STALE', false, 'Process generation is stale or unavailable.'))
  }
  if (isProtectedProcess(process.name)) {
    return audit(terminationFailure(target, 'E_PROTECTED', false, 'Protected processes cannot be terminated.'), process.name)
  }

  try {
    const terminated = await scanner.killExactProcess(target, tree ? { force: true, tree: true } : { force: false })
    return audit(terminated
      ? processTerminationResultSchema.parse({
          success: true,
          code: 'OK',
          retryable: false,
          reason: tree ? 'Process tree terminated.' : 'Process terminated.',
          target
        })
      : terminationFailure(target, 'E_FAILED', true, 'Exact process termination did not complete.'), process.name)
  } catch (error) {
    const errorCode = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined
    const code: Exclude<ProcessTerminationResult['code'], 'OK'> = errorCode === 'E_NOT_READY'
      ? 'E_NOT_READY'
      : errorCode === 'E_TIMEOUT'
        ? 'E_TIMEOUT'
        : errorCode === 'E_REMAINING'
          ? 'E_REMAINING'
          : errorCode === 'PROCESS_GENERATION_MISMATCH' || errorCode === 'PROCESS_GENERATION_MISSING'
            ? 'E_STALE'
            : 'E_ACCESS'
    const reason = error instanceof Error ? error.message : String(error)
    return audit(terminationFailure(
      target,
      code,
      code === 'E_TIMEOUT' || code === 'E_REMAINING' || code === 'E_ACCESS',
      reason
    ), process.name)
  }
}

function assertProcessBatchOwner(sender: WebContents, jobId: string): void {
  if (processBatchOwners.get(jobId)?.owner === sender) return
  throw Object.assign(new Error('E_PERMISSION:sender does not own this process batch job'), { code: 'E_PERMISSION' })
}

export function applyProcessSettings(settings: ProcessSettings): void {
  if (!processScanner) return
  configureProcessScanner(processScanner, settings, deepRowFieldsEnabled, allProcessModeEnabled)

  if (ownsProcessScanner) {
    if (settings.enabled) processScanner.startAutoRefresh()
    else processScanner.stopAutoRefresh()
  }
}

function notReadyModeResult(mode: ProcessScanMode): ProcessSetModeResult {
  const effectiveMode = processScanner?.getScanMode() ?? 'dev'
  return processSetModeResultSchema.parse({
    ok: false,
    mode: effectiveMode,
    requestedMode: effectiveMode,
    effectiveMode,
    inventoryMode: effectiveMode,
    revision: 0,
    scanRevision: 0,
    pending: false,
    stale: mode !== effectiveMode,
    retryable: false,
    rejected: true,
    code: 'E_NOT_READY',
    reason: 'Process scan-mode coordinator is not ready'
  })
}

export async function requestProcessScanMode(mode: ProcessScanMode): Promise<ProcessSetModeResult> {
  return processScanModeCoordinator?.request(mode) ?? notReadyModeResult(mode)
}

export function setupProcessHandlers(
  mainWindow: BrowserWindow,
  appStore: AppStore,
  runtime?: SharedMonitorRuntime,
  r8RuntimeService?: R8RuntimeService
): void {
  const registeredPortScanner = ScannerRegistry.getInstance('port')
  const registeredProcessScanner = ScannerRegistry.getInstance('process')

  portScanner = runtime?.portScanner ?? registeredPortScanner ?? new PortScanner()
  processScanner = runtime?.processScanner ?? registeredProcessScanner ?? new SystemProcessScanner(portScanner)
  processTagStore = new ProcessTagStore()
  ownsProcessScanner = !runtime?.processScanner && !registeredProcessScanner
  processBatchExecutor = new ProcessBatchExecutor(
    processScanner,
    () => undefined,
    {
      tagStore: processTagStore,
      windowManager: runtime?.windowManager,
      runtimeService: r8RuntimeService
    }
  )

  // source: 02-spec §5.2/§5.3/§5.4 — additive F2 wiring. Default scan mode stays 'dev' (unchanged
  // behaviour). Deep row fields follow R9.F2.deepRowFields (default ON); per-proc rates follow
  // R9.F2.perProcDiskNetGpu (default OFF). The true-metrics collector is independent of scanning.
  // Keep the latency-sensitive system-total counters isolated from the optional wildcard
  // Process/GPU query. A shared stdin queue let the expensive wildcard query delay Task Manager CPU
  // frames by several seconds under a large process set. SystemMetricsCollector owns one hidden
  // system-only resident session; this local session exists only for optional per-process rates.
  const perProcRatesEnabled = resolveFlag(r8RuntimeService, 'R9.F2.perProcDiskNetGpu')
  allProcessModeEnabled = resolveFlag(r8RuntimeService, 'R9.F2.allProcessMode')
  deepRowFieldsEnabled = resolveFlag(r8RuntimeService, 'R9.F2.deepRowFields')
  if (process.platform === 'win32' && perProcRatesEnabled && ownsProcessScanner) {
    pdhSession = new PdhSession({ sampleIntervalMs: 2000 })
    pdhSession.start()
  }
  systemMetricsCollector = new SystemMetricsCollector({
    preferTaskManagerCpu: process.platform === 'win32',
    canStartSupplementalMetrics: runtime?.canStartSupplementalMetrics
  })
  systemMetricsRuntime = runtime
  if (runtime) runtime.systemMetricsCollector = systemMetricsCollector
  processScanner.setPerProcRates(perProcRatesEnabled)
  // source: 02-spec §5.4/§5.5 — only spin up the resident PDH session when the flag is ON. When OFF,
  // no provider is attached and rates stay undefined ("unavailable"), byte-identical to prior behaviour.
  if (perProcRatesEnabled && ownsProcessScanner && pdhSession) {
    processScanner.setRateProvider(pdhSession)
  }

  const resourceNotifications = r8RuntimeService ? createProcessResourceNotificationUpdater({
    getSettings: () => appStore.getSettings(),
    getLocale: getCurrentLocale,
    emitNotification: input => r8RuntimeService.emitNotification(input),
  }) : null
  activeResourceNotifications = resourceNotifications
  processScanner.onUpdate(processes => {
    // Retire this callback without clearing another owner's replacement on the shared scanner.
    if (activeResourceNotifications === resourceNotifications) resourceNotifications?.onUpdate(processes)
  })

  processScanner.onZombieDetected((zombies) => {
    mainWindow.webContents.send(IPC_CHANNELS_EXT.PROCESS_ZOMBIE_DETECTED, zombies)
    const settings = appStore.getSettings().process
    if (effectiveZombiePolicy(settings) !== 'auto-safe' || zombieCleanupInFlight || zombies.length === 0 || !processScanner) return
    const targets = zombies.flatMap(zombie => (
      Number.isSafeInteger(zombie.startTimeReal) && Number(zombie.startTimeReal) > 0
        ? [{ pid: zombie.pid, processStartedAt: Number(zombie.startTimeReal) }]
        : []
    ))
    if (targets.length !== zombies.length) {
      console.warn('Automatic safe zombie cleanup refused: one or more process generations are unavailable')
      return
    }
    zombieCleanupInFlight = processScanner.cleanupZombies(targets)
      .catch(error => {
        console.warn('Automatic safe zombie cleanup failed:', error instanceof Error ? error.message : error)
        return {
          cleaned: 0,
          failures: targets.map(target => ({
            target: { kind: 'process' as const, ...target },
            code: 'E_ACCESS' as const,
            reason: error instanceof Error ? error.message : 'Automatic zombie cleanup failed.'
          }))
        }
      })
      .finally(() => {
        zombieCleanupInFlight = null
      })
  })

  applyProcessSettings(appStore.getSettings().process)
  processScanModeCoordinator = new ProcessScanModeCoordinator({
    appStore,
    scanner: processScanner,
    scannerManager: ScannerRegistry.getInstance('backgroundScannerManager'),
    featureEnabled: () => resolveFlag(r8RuntimeService, 'R9.F2.allProcessMode'),
    applySettings: applyProcessSettings
  })

  // IPC Handlers
  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_SCAN, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_SCAN, RATE_LIMITS.SCAN,
    async (): Promise<ServiceResult<ProcessInfo[]>> => {
      // Legacy/manual process:scan remains available for older renderers, but
      // it must use the registered resident manager.  The manager owns retry,
      // mode intent, and the versioned cache snapshot; a direct scanner result
      // would let an unversioned row list race a newer mode revision.
      const scannerManager = ScannerRegistry.getInstance('backgroundScannerManager')
      if (!scannerManager) {
        return { success: false, data: [], error: 'E_NOT_READY' }
      }

      const retry = await scannerManager.retryScanner('processes')
      const snapshot = scannerManager.getCache().getSnapshot()
      return {
        success: retry.success,
        data: snapshot.processes.data,
        error: retry.error
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_KILL, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_KILL, RATE_LIMITS.DESTRUCTIVE,
    async (event, input: unknown): Promise<ProcessTerminationResult> => {
      const request = processTerminationRequestSchema.parse(input)
      assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, request.target)
      return terminateExactProcess(processScanner, request, 'process:kill', false)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_CLEANUP_ZOMBIES, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_CLEANUP_ZOMBIES, RATE_LIMITS.DESTRUCTIVE,
    async (event, input: unknown): Promise<ProcessZombieCleanupResult> => {
      const request = processZombieCleanupRequestSchema.parse(input)
      for (const target of request.targets) {
        assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, target)
      }
      if (!processScanner) {
        return processZombieCleanupResultSchema.parse({
          cleaned: 0,
          failures: request.targets.map(target => ({
            target,
            code: 'E_NOT_READY',
            reason: 'Process scanner is not ready.'
          }))
        })
      }
      const result = processZombieCleanupResultSchema.parse(await processScanner.cleanupZombies(request.targets))
      auditLogger.log('process:cleanup-zombies', {
        cleaned: result.cleaned,
        failed: result.failures.length,
        confirmedBy: request.confirmedBy
      }, result.failures.length === 0 ? 'success' : 'error')
      return result
    }
  ))

  ipcMain.handle('process:get-groups', withRateLimit(
    'process:get-groups', RATE_LIMITS.QUERY,
    async (): Promise<ProcessGroup[]> => {
      if (!processScanner) return []
      const projects = appStore.getProjects()
      return processScanner.groupByProject(projects)
    }
  ))

  ipcMain.handle('process:get-tree', withRateLimit(
    'process:get-tree', RATE_LIMITS.QUERY,
    async (_, pid: unknown): Promise<ProcessInfo[]> => {
      if (!processScanner) return []
      pidSchema.parse(pid)
      validatePid(pid)
      return processScanner.getProcessTree(pid)
    }
  ))

  // Basic info handler: fast, no PowerShell call, reads from in-memory cache
  ipcMain.handle('process:get-basic-info', withRateLimit(
    'process:get-basic-info', RATE_LIMITS.QUERY,
    async (_, pid: unknown): Promise<ProcessInfo | null> => {
      if (!processScanner) return null
      const parsed = pidSchema.safeParse(pid)
      if (!parsed.success) return null
      return processScanner.lookupProcessByPid(parsed.data)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessRelationshipResult> => {
      const target = popoutProcessTargetSchema.parse(input)
      assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, target)
      if (!processScanner) {
        return processRelationshipResultSchema.parse({
          target,
          available: false,
          failure: { code: 'E_NOT_READY', retryable: true, reason: 'Process relationship scanner is not ready.' }
        })
      }
      return processRelationshipResultSchema.parse(await processScanner.getFullRelationship(target))
    }
  ))

  ipcMain.handle('process:get-history', withRateLimit(
    'process:get-history', RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessShortHistoryResult> => {
      const target = popoutProcessTargetSchema.parse(input)
      assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, target)
      if (!processScanner) {
        throw Object.assign(new Error('E_NOT_READY: Process history scanner is not ready.'), { code: 'E_NOT_READY' as const })
      }
      return processShortHistoryResultSchema.parse(processScanner.getProcessHistory(target))
    }
  ))

  // === F2 system monitor handlers (02-spec §4, additive) ===

  // source: 02-spec §5.1 — switch scan mode. 'all' is refused when R9.F2.allProcessMode is OFF so the
  // default dev-filtered experience is preserved until the user opts in. TASKKILL-PER-PID and the
  // protected-process gates are unaffected — they are enforced in the kill handlers regardless of mode.
  ipcMain.handle('process:set-mode', withRateLimit(
    'process:set-mode', 'low_freq_op',
    async (_, input: unknown): Promise<ProcessSetModeResult> => {
      const parsed = processSetModeRequestSchema.parse(input)
      const result = await requestProcessScanMode(parsed.mode)
      auditLogger.log(
        'process:set-mode',
        { mode: parsed.mode, revision: result.revision, scanRevision: result.scanRevision },
        result.ok ? 'success' : result.rejected ? 'refused' : 'error',
        result.code
      )
      return processSetModeResultSchema.parse(result)
    }
  ))

  // source: 02-spec §5.2 — true system totals (independent cadence). Returns systemMetricsSchema with
  // per-metric degradation; never the dev-sum faux summary.
  ipcMain.handle('process:get-system-metrics', withRateLimit(
    'process:get-system-metrics', {
      channel: 'process:get-system-metrics',
      rateClass: 'medium_query',
      burstAllowance: 5,
      perSenderBucket: true,
      description: 'Per-renderer true system metrics polling',
      source: '0602/02-spec §4'
    },
    async (_event, input?: unknown): Promise<SystemMetrics | null> => {
      const scope = systemMetricsScopeSchema.optional().parse(input)
      const collector = systemMetricsCollector
      if (!collector) return null
      try {
        return await collector.sample(scope)
      } catch (err) {
        console.error('process:get-system-metrics failed:', err instanceof Error ? err.message : err)
        return collector.getLast(scope)
      }
    }
  ))

  // source: 02-spec §4 — unified light VM (Card/List shared field set). Old process:scan / relationship
  // / deep-detail channels remain available (deprecated, not deleted).
  ipcMain.handle('process:get-unified', withRateLimit(
    'process:get-unified', RATE_LIMITS.QUERY,
    async (_, input: unknown) => {
      if (!processScanner) return processGetUnifiedResultSchema.parse({ mode: 'dev', rows: [], scannedAt: Date.now() })
      const parsed = processGetUnifiedRequestSchema.parse(input ?? {})
      const requestedMode = parsed.mode && parsed.mode === 'all' && !resolveFlag(r8RuntimeService, 'R9.F2.allProcessMode')
        ? undefined
        : parsed.mode
      const rows = await processScanner.getUnifiedViewModels(requestedMode)
      return processGetUnifiedResultSchema.parse({
        mode: processScanner.getScanMode(),
        rows,
        scannedAt: Date.now(),
        degraded: processScanner.getRateDegraded()
      })
    }
  ))

  // source: 02-spec §4 — lazy deep-field load for visible/selected rows (wraps existing deep-detail).
  ipcMain.handle('process:load-deep', withRateLimit(
    'process:load-deep', RATE_LIMITS.QUERY,
    async (_, input: unknown) => {
      if (!processScanner) return processLoadDeepResultSchema.parse({ rows: [], loadedAt: Date.now() })
      const parsed = processLoadDeepRequestSchema.parse(input)
      const rows = await processScanner.loadDeepUnified(parsed.pids)
      return processLoadDeepResultSchema.parse({
        rows,
        loadedAt: Date.now(),
        degraded: processScanner.getRateDegraded()
      })
    }
  ))

  ipcMain.handle('process:tags-list', withRateLimit(
    'process:tags-list', RATE_LIMITS.QUERY,
    async (): Promise<ProcessTagsListResponse> => ({ tags: processTagStore?.list() ?? [] })
  ))

  ipcMain.handle('process:tags-set', withRateLimit(
    'process:tags-set', RATE_LIMITS.ACTION,
    async (_, input: unknown): Promise<ProcessTag> => {
      if (!processTagStore) throw new Error('Process tag store not initialized')
      return processTagStore.set(processTagSetRequestSchema.parse(input))
    }
  ))

  ipcMain.handle('process:tags-remove', withRateLimit(
    'process:tags-remove', RATE_LIMITS.ACTION,
    async (_, input: unknown): Promise<{ success: boolean; removed: number; key: string }> => {
      if (!processTagStore) return { success: false, removed: 0, key: '' }
      const parsed = processTagRemoveRequestSchema.parse(input)
      return processTagStore.remove(parsed.exe, parsed.cwd)
    }
  ))

  ipcMain.handle('process:tags-export', withRateLimit(
    'process:tags-export', RATE_LIMITS.QUERY,
    async (): Promise<{ json: string }> => ({
      json: processTagStore?.exportJson() ?? JSON.stringify({ version: 1, exportedAt: Date.now(), tags: [] })
    })
  ))

  ipcMain.handle('process:tags-import', withRateLimit(
    'process:tags-import', RATE_LIMITS.ACTION,
    async (_, input: unknown): Promise<ProcessTagsImportResponse> => {
      if (!processTagStore) return { success: false, imported: 0, skipped: 0 }
      const parsed = processTagsImportRequestSchema.parse(input)
      return processTagStore.importJson(parsed.json)
    }
  ))

  ipcMain.handle('process:history-24h', withRateLimit(
    'process:history-24h', RATE_LIMITS.QUERY,
    async (_, input: unknown): Promise<ProcessHistoryReadResult> => {
      const parsed = processHistoryRequestSchema.parse(input)
      if (!processScanner) {
        throw Object.assign(new Error('E_NOT_READY: Process history scanner is not ready.'), { code: 'E_NOT_READY' as const })
      }
      return processHistoryReadResultSchema.parse(processScanner.getProcessHistory24h(parsed.exe, parsed.cwd))
    }
  ))

  ipcMain.handle('process:history-batch', withRateLimit(
    'process:history-batch', RATE_LIMITS.QUERY,
    async (_, input: unknown): Promise<ProcessHistoryBatchResponse> => {
      const parsed = processHistoryBatchRequestSchema.parse(input)
      if (!processScanner) {
        throw Object.assign(new Error('E_NOT_READY: Process history scanner is not ready.'), { code: 'E_NOT_READY' as const })
      }
      return processHistoryBatchResponseSchema.parse({
        histories: processScanner.getProcessHistoryBatch(
          parsed.keys.map(normalizeProcessHistoryBatchKey),
          parsed.keys
        )
      })
    }
  ))

  ipcMain.handle('process:batch-op', withRateLimit(
    'process:batch-op',
    'low_freq_op',
    async (event, input: unknown): Promise<ProcessBatchStartResponse> => {
      const request = processBatchRequestSchema.parse(input)
      if (request.action === 'focus' || request.action === 'inject-text') {
        throw Object.assign(
          new Error(`E_EXACT_RENDERER_PATH_REQUIRED:${request.action} must resolve and execute one exact live Window target at a time`),
          { code: 'E_EXACT_RENDERER_PATH_REQUIRED' }
        )
      }
      if (request.action === 'add-watchdog' && (!request.confirmed || !request.confirmedBy)) {
        throw Object.assign(new Error('E_NEEDS_CONFIRM:add-watchdog requires explicit confirmation'), { code: 'E_NEEDS_CONFIRM' })
      }
      if (request.action === 'kill' || request.action === 'add-watchdog') {
        for (const target of request.targets ?? []) {
          assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, target)
        }
      }
      if (!processBatchExecutor) throw new Error('E_NOT_READY: Process batch executor not initialized')
      const owner = event.sender
      let jobId: string | null = null
      let terminalProgressBeforeOwnerRegistration = false
      const response = processBatchStartResponseSchema.parse(processBatchExecutor.run(request, progress => {
        if (!owner.isDestroyed()) owner.send('process:batch-progress', progress)
        if (!isTerminalProcessBatchProgress(progress)) return
        if (jobId) scheduleProcessBatchOwnerCleanup(jobId)
        else terminalProgressBeforeOwnerRegistration = true
      }))
      jobId = response.jobId
      const ownerEntry: ProcessBatchOwnerEntry = {
        owner,
        onDestroyed: () => undefined,
        cleanupTimer: null
      }
      ownerEntry.onDestroyed = () => {
        if (processBatchOwners.get(response.jobId) !== ownerEntry) return
        try {
          processBatchExecutor?.cancel({ jobId: response.jobId })
        } catch (error) {
          auditLogger.log('process:batch-owner-destroyed', {
            jobId: response.jobId,
            error: error instanceof Error ? error.message : String(error)
          }, 'error')
        } finally {
          removeProcessBatchOwner(response.jobId, ownerEntry)
        }
      }
      processBatchOwners.set(response.jobId, ownerEntry)
      if (owner.isDestroyed()) ownerEntry.onDestroyed()
      else owner.once('destroyed', ownerEntry.onDestroyed)
      if (terminalProgressBeforeOwnerRegistration) scheduleProcessBatchOwnerCleanup(response.jobId)
      try {
        const currentProgress = processBatchExecutor.getProgress(response.jobId)
        if (isTerminalProcessBatchProgress(currentProgress)) scheduleProcessBatchOwnerCleanup(response.jobId)
      } catch {
        // A job can expire between start and the owner registration; its status is already gone.
      }
      auditLogger.log('process:batch-op', {
        action: request.action,
        pidCount: request.pids.length,
        jobId: response.jobId,
        dryRun: request.dryRun
      }, 'success')
      return response
    }
  ))

  ipcMain.handle('process:batch-status', withRateLimit(
    'process:batch-status',
    'meta',
    async (event, input: unknown): Promise<ProcessBatchProgress> => {
      const request = processBatchJobRequestSchema.parse(input)
      if (!processBatchExecutor) throw new Error('E_NOT_READY: Process batch executor not initialized')
      assertProcessBatchOwner(event.sender, request.jobId)
      return processBatchProgressSchema.parse(processBatchExecutor.getProgress(request.jobId))
    }
  ))

  ipcMain.handle('process:batch-cancel', withRateLimit(
    'process:batch-cancel',
    'meta',
    async (event, input: unknown): Promise<ProcessBatchCancelResponse> => {
      const request = processBatchJobRequestSchema.parse(input)
      if (!processBatchExecutor) throw new Error('E_NOT_READY: Process batch executor not initialized')
      assertProcessBatchOwner(event.sender, request.jobId)
      const response = processBatchCancelResponseSchema.parse(processBatchExecutor.cancel(request))
      auditLogger.log('process:batch-cancel', {
        jobId: request.jobId,
        confirmedBy: request.confirmedBy,
        skipped: response.skipped
      }, response.cancelled ? 'success' : 'refused')
      return response
    }
  ))

  ipcMain.handle('process:batch-undo', withRateLimit(
    'process:batch-undo',
    'meta',
    async (event, input: unknown): Promise<ProcessBatchUndoResponse> => {
      const request = processBatchJobRequestSchema.parse(input)
      if (!processBatchExecutor) throw new Error('E_NOT_READY: Process batch executor not initialized')
      assertProcessBatchOwner(event.sender, request.jobId)
      const response = processBatchUndoResponseSchema.parse(await processBatchExecutor.undo(request))
      auditLogger.log('process:batch-undo', {
        jobId: request.jobId,
        confirmedBy: request.confirmedBy,
        undone: response.undone
      }, response.undone > 0 ? 'success' : 'refused')
      return response
    }
  ))

  // === Deep Detail Handlers (Layer 2) ===

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessDeepDetail | null> => {
      const parsed = normalizeProcessProbeRequest(input)
      assertProcessProbeSender(mainWindow, r8RuntimeService, event.sender.id, parsed)
      if (!processScanner) return null
      return runProcessProbe(event, parsed, (request, signal) => processScanner!.getProcessDeepDetail(request.pid, {
        processStartedAt: request.processStartedAt,
        force: request.force,
        signal
      }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_PROBE_ACCESS, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_PROBE_ACCESS, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<AccessReport> => {
      const parsed = normalizeProcessProbeRequest(input)
      assertProcessProbeSender(mainWindow, r8RuntimeService, event.sender.id, parsed)
      const fallbackUser = process.env.USERDOMAIN && process.env.USERNAME
        ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
        : process.env.USERNAME || 'unknown'

      if (!processScanner) {
        return {
          pid: parsed.pid,
          processStartedAt: parsed.processStartedAt,
          source: 'snapshot',
          elevationRequired: false,
          scanAttempted: false,
          scanResult: 'wmi-error',
          currentUser: fallbackUser,
          suggestion: 'retry',
          triedAt: Date.now()
        }
      }

      return runProcessProbe(event, parsed, (request, signal) => processScanner!.probeProcessAccess(request.pid, {
        processStartedAt: request.processStartedAt,
        force: request.force,
        signal
      }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_GET_CONNECTIONS, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_GET_CONNECTIONS, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessConnectionsResult> => {
      const parsed = normalizeProcessProbeRequest(input)
      assertProcessProbeSender(mainWindow, r8RuntimeService, event.sender.id, parsed)
      if (!processScanner) return {
        pid: parsed.pid,
        processStartedAt: parsed.processStartedAt,
        connections: [],
        available: false,
        source: 'powershell',
        triedAt: Date.now(),
        unavailableReason: 'provider-error'
      }
      return runProcessProbe(event, parsed, (request, signal) => processScanner!.getProcessConnections(request.pid, {
        processStartedAt: request.processStartedAt,
        force: request.force,
        signal
      }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_CANCEL_PROBE, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_CANCEL_PROBE, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<boolean> => {
      const { requestId } = processProbeCancelRequestSchema.parse(input)
      const active = activeProcessProbes.get(requestId)
      if (!active || active.senderId !== event.sender.id) return false
      active.controller.abort()
      return true
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_GET_ENVIRONMENT, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_GET_ENVIRONMENT, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessEnvironmentResult> => {
      const parsed = normalizeProcessProbeRequest(input)
      assertProcessProbeSender(mainWindow, r8RuntimeService, event.sender.id, parsed)
      if (!processScanner) return {
        pid: parsed.pid,
        processStartedAt: parsed.processStartedAt,
        variables: {},
        available: false,
        requiresElevation: false,
        source: 'snapshot',
        triedAt: Date.now(),
        unavailableReason: 'provider-error'
      }
      return runProcessProbe(event, parsed, (request, signal) => processScanner!.getProcessEnvironment(request.pid, {
        processStartedAt: request.processStartedAt,
        force: request.force,
        signal
      }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_KILL_TREE, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_KILL_TREE, RATE_LIMITS.DESTRUCTIVE,
    async (event, input: unknown): Promise<ProcessTerminationResult> => {
      const request = processTerminationRequestSchema.parse(input)
      assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, request.target)
      return terminateExactProcess(processScanner, request, 'process:kill-tree', true)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_SET_PRIORITY, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_SET_PRIORITY, RATE_LIMITS.ACTION,
    async (event, input: unknown): Promise<boolean> => {
      if (!processScanner) return false
      const request = processPriorityRequestSchema.parse(input)
      assertProcessOperationSender(mainWindow, r8RuntimeService, event.sender.id, request.target)
      const { pid, processStartedAt } = request.target
      const proc = processScanner.getCachedInventorySnapshot()
        .find(process => process.pid === pid && process.startTimeReal === processStartedAt)
      if (!proc || isProtectedProcess(proc.name)) {
        auditLogger.log('process:set-priority', { pid, processStartedAt, priority: request.priority }, 'refused', proc ? 'protected process' : 'stale or unknown process generation')
        return false
      }
      try {
        const result = await processScanner.setProcessPriority(request.target, request.priority)
        auditLogger.log('process:set-priority', { pid, processStartedAt, priority: request.priority, confirmedBy: request.confirmedBy }, result ? 'success' : 'error')
        return result
      } catch (error) {
        auditLogger.log('process:set-priority', { pid, processStartedAt, priority: request.priority, confirmedBy: request.confirmedBy }, 'refused', error instanceof Error ? error.message : String(error))
        return false
      }
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_OPEN_FILE_LOCATION, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_OPEN_FILE_LOCATION, RATE_LIMITS.ACTION,
    async (_, filePath: unknown): Promise<void> => {
      const parsed = filePathSchema.safeParse(filePath)
      if (!parsed.success) {
        throw new Error(`Invalid file path: ${parsed.error.issues[0]?.message ?? 'validation failed'}`)
      }
      shell.showItemInFolder(parsed.data)
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.PROCESS_GET_MODULES, withRateLimit(
    IPC_CHANNELS_EXT.PROCESS_GET_MODULES, RATE_LIMITS.QUERY,
    async (event, input: unknown): Promise<ProcessModulesResult> => {
      const parsed = normalizeProcessProbeRequest(input)
      assertProcessProbeSender(mainWindow, r8RuntimeService, event.sender.id, parsed)
      if (!processScanner) return {
        pid: parsed.pid,
        processStartedAt: parsed.processStartedAt,
        modules: [],
        available: false,
        requiresElevation: false,
        source: 'snapshot',
        triedAt: Date.now(),
        unavailableReason: 'provider-error'
      }
      return runProcessProbe(event, parsed, (request, signal) => processScanner!.getLoadedModules(request.pid, {
        processStartedAt: request.processStartedAt,
        force: request.force,
        signal
      }))
    }
  ))

  ipcMain.handle(IPC_CHANNELS_EXT.APP_RELAUNCH_AS_ADMIN, withRateLimit(
    IPC_CHANNELS_EXT.APP_RELAUNCH_AS_ADMIN, RATE_LIMITS.ACTION,
    async (): Promise<{ ok: boolean; reason?: string }> => {
      const result = await AdminRelaunch.relaunch()
      auditLogger.log(
        IPC_CHANNELS_EXT.APP_RELAUNCH_AS_ADMIN,
        {},
        result.ok ? 'success' : result.reason === 'user-cancelled' ? 'refused' : 'error',
        result.reason
      )
      return result
    }
  ))
}

export function cleanupProcessHandlers(): Promise<void> {
  activeResourceNotifications?.reset()
  activeResourceNotifications = null
  for (const { controller } of activeProcessProbes.values()) controller.abort()
  activeProcessProbes.clear()
  for (const [jobId, entry] of processBatchOwners) removeProcessBatchOwner(jobId, entry)
  processBatchExecutor?.dispose()
  processBatchExecutor = null
  if (processScanner && ownsProcessScanner) {
    processScanner.stopAutoRefresh()
  }
  // source: 02-spec §5.5 — tear down the resident PDH session so no PowerShell child leaks.
  processScanner?.setRateProvider(null)
  pdhSession?.dispose()
  pdhSession = null
  if (systemMetricsRuntime && systemMetricsRuntime.systemMetricsCollector === systemMetricsCollector) {
    delete systemMetricsRuntime.systemMetricsCollector
  }
  systemMetricsRuntime = undefined
  const metricsDisposal = systemMetricsCollector?.dispose() ?? Promise.resolve()
  ownsProcessScanner = false
  allProcessModeEnabled = false
  deepRowFieldsEnabled = true
  processScanModeCoordinator = null
  zombieCleanupInFlight = null
  processScanner = null
  portScanner = null
  processTagStore = null
  systemMetricsCollector = null

  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_SCAN)
  ipcMain.removeHandler('process:set-mode')
  ipcMain.removeHandler('process:get-system-metrics')
  ipcMain.removeHandler('process:get-unified')
  ipcMain.removeHandler('process:load-deep')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_KILL)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_CLEANUP_ZOMBIES)
  ipcMain.removeHandler('process:get-groups')
  ipcMain.removeHandler('process:get-tree')
  ipcMain.removeHandler('process:get-basic-info')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_GET_FULL_RELATIONSHIP)
  ipcMain.removeHandler('process:get-history')
  ipcMain.removeHandler('process:tags-list')
  ipcMain.removeHandler('process:tags-set')
  ipcMain.removeHandler('process:tags-remove')
  ipcMain.removeHandler('process:tags-export')
  ipcMain.removeHandler('process:tags-import')
  ipcMain.removeHandler('process:history-24h')
  ipcMain.removeHandler('process:history-batch')
  ipcMain.removeHandler('process:batch-op')
  ipcMain.removeHandler('process:batch-status')
  ipcMain.removeHandler('process:batch-cancel')
  ipcMain.removeHandler('process:batch-undo')
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_GET_DEEP_DETAIL)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_PROBE_ACCESS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_GET_CONNECTIONS)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_CANCEL_PROBE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_GET_ENVIRONMENT)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_KILL_TREE)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_SET_PRIORITY)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_OPEN_FILE_LOCATION)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.PROCESS_GET_MODULES)
  ipcMain.removeHandler(IPC_CHANNELS_EXT.APP_RELAUNCH_AS_ADMIN)
  return metricsDisposal
}

export function getProcessScanner(): SystemProcessScanner | null {
  return processScanner ?? ScannerRegistry.getInstance('process')
}

export function getPortScanner(): PortScanner | null {
  return portScanner ?? ScannerRegistry.getInstance('port')
}
