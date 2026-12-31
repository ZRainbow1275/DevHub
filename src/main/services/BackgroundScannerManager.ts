import { BrowserWindow } from 'electron'
import { SystemProcessScanner } from './SystemProcessScanner'
import { PortScanner } from './PortScanner'
import { WindowManager } from './WindowManager'
import { AITaskTracker } from './AITaskTracker'
import { ScannerCache, ScannerType } from './ScannerCache'
import type {
  AITask,
  IPCEnvelope,
  ProcessInfo,
  ScannerAckResponse,
  ScannerChannelSeqMap,
  ScannerDiff,
  ScannerDiffChannel,
  SystemSummary,
  WindowInfo
} from '@shared/types-extended'
import type { ScannerBackpressureRow } from '@shared/observability'
import type { PortInfo } from '@shared/types-extended'
import { BroadcastBatcher } from '../ipc/BroadcastBatcher'
import type { ProcessScanRetryCommit } from './ProcessScanModeCoordinator'

// ============ Scanner Intervals (ms) ============

const SCANNER_INTERVALS: Record<ScannerType, number> = {
  processes: 2000,
  ports: 5000,
  windows: 3000,
  aiTasks: 2000
}

// ============ Retry Config ============

const MAX_RETRIES = 5
const MAX_RETRY_DELAY_MS = 30000
const ACK_TIMEOUT_SUSPEND_THRESHOLD = 3
const DIFF_QUEUE_CAPACITY = 256
const RENDERER_ACK_TIMEOUT_MS = 10_000

type ProgressCallback = (stage: string, percent: number, text: string) => void
type ScannerEnvelopePayload = ScannerDiff<unknown> | ScannerDiff<unknown>[]
type QueuedScannerEnvelope = IPCEnvelope<ScannerEnvelopePayload>

export interface ScannerRetryOptions {
  processScan?: ProcessScanRetryCommit
}

interface ScanHandoff {
  markDrained: () => void
  released: Promise<void>
  release: () => void
}

interface ChannelAckState {
  consecutiveTimeouts: number
  droppedEnvelopes: number
  lastAckedAt: number | null
  lastAckedSeq: number | null
  lastSentAt: number | null
  lastSentSeq: number | null
  lastTimeoutAt: number | null
  pendingSeq: number | null
  pendingEnvelopes: QueuedScannerEnvelope[]
  pendingSince: number | null
  suspended: boolean
  suspendedAt: number | null
  timedOut: boolean
  timeoutCount: number
  timer: NodeJS.Timeout | null
}

function createChannelAckState(): ChannelAckState {
  return {
    consecutiveTimeouts: 0,
    droppedEnvelopes: 0,
    lastAckedAt: null,
    lastAckedSeq: null,
    lastSentAt: null,
    lastSentSeq: null,
    lastTimeoutAt: null,
    pendingSeq: null,
    pendingEnvelopes: [],
    pendingSince: null,
    suspended: false,
    suspendedAt: null,
    timedOut: false,
    timeoutCount: 0,
    timer: null
  }
}

// ============ Background Scanner Manager ============

export class BackgroundScannerManager {
  private channelAckStates = new Map<ScannerDiffChannel, ChannelAckState>()
  private batchers = new Map<string, BroadcastBatcher<unknown>>()
  private channelSeqs = new Map<ScannerDiffChannel, number>()
  private timers = new Map<ScannerType, NodeJS.Timeout>()
  private retryTimers = new Map<ScannerType, NodeJS.Timeout>()
  private scanningGuards = new Set<ScannerType>()
  private backgroundScanQueue: Promise<void> = Promise.resolve()
  private manualRetryInFlight = new Map<string, Promise<{ success: boolean; error?: string }>>()
  private scansInFlight = 0
  private scanRun: { ready: boolean } | null = null
  private scanHandoff: ScanHandoff | null = null
  private cache: ScannerCache
  private cacheForwardingInitialized = false
  private isRunning = false

  // Retry state
  private retryCounts = new Map<ScannerType, number>()

  // Progress callback for splash screen
  private progressCallback: ProgressCallback | null = null

  // External scanners (may be shared with existing IPC handlers)
  private processScanner: SystemProcessScanner | null = null
  private portScanner: PortScanner | null = null
  private windowManager: WindowManager | null = null
  private aiTaskTracker: AITaskTracker | null = null
  private latestProcessInventory: ProcessInfo[] = []
  private latestProcessInventoryAvailable = false
  private latestProcessInventoryObservedAt = 0

  // Reference to main window for IPC push
  private getMainWindow: (() => BrowserWindow | null) | null = null

  constructor(cache: ScannerCache) {
    this.cache = cache
  }

  /**
   * Inject external scanner instances so we coordinate with the existing
   * processHandlers / portHandlers / windowHandlers instead of creating duplicates.
   */
  setScanners(options: {
    processScanner?: SystemProcessScanner
    portScanner?: PortScanner
    windowManager?: WindowManager
    aiTaskTracker?: AITaskTracker
  }): void {
    if (options.processScanner) {
      this.processScanner = options.processScanner
      this.latestProcessInventoryAvailable = false
      this.latestProcessInventoryObservedAt = 0
    }
    if (options.portScanner) this.portScanner = options.portScanner
    if (options.windowManager) this.windowManager = options.windowManager
    if (options.aiTaskTracker) this.aiTaskTracker = options.aiTaskTracker
  }

  setMainWindowGetter(getter: () => BrowserWindow | null): void {
    this.getMainWindow = getter
  }

  /**
   * Register a callback for progress updates (used by splash screen).
   */
  onProgress(callback: ProgressCallback): void {
    this.progressCallback = callback
  }

  private emitProgress(stage: string, percent: number, text: string): void {
    this.progressCallback?.(stage, percent, text)
  }

  /**
   * Start all background scanners in parallel.
   * Each scanner does a first full scan, then enters a periodic polling loop.
   */
  async startAll(): Promise<void> {
    if (this.isRunning) return
    this.isRunning = true
    const run = { ready: false }
    this.scanRun = run

    // Wire cache events to IPC push
    this.setupCacheEventForwarding()

    // Launch first scans with progress reporting
    // Process scan (Stage 4)
    this.emitProgress('processes', 50, 'Scanning system processes...')
    const processResult = await Promise.allSettled([this.startScanner('processes')])
    if (processResult[0].status === 'rejected') {
      console.error('BackgroundScannerManager: process scan failed:', processResult[0].reason)
    }
    if (this.scanRun !== run) return
    this.emitProgress('processes-done', 60, 'Scanning system processes... done')

    // Port scan (Stage 5)
    this.emitProgress('ports', 65, 'Scanning ports...')
    const portResult = await Promise.allSettled([this.startScanner('ports')])
    if (portResult[0].status === 'rejected') {
      console.error('BackgroundScannerManager: port scan failed:', portResult[0].reason)
    }
    if (this.scanRun !== run) return
    this.emitProgress('ports-done', 75, 'Scanning ports... done')

    // Window scan must hydrate the cache before AI identity reconciliation reads it.
    this.emitProgress('windows', 80, 'Scanning windows...')
    const windowResult = await Promise.allSettled([this.startScanner('windows')])
    if (windowResult[0].status === 'rejected') {
      console.error('BackgroundScannerManager: window scan failed:', windowResult[0].reason)
    }
    if (this.scanRun !== run) return
    this.emitProgress('windows-done', 90, 'Scanning windows... done')

    const aiResult = await Promise.allSettled([this.startScanner('aiTasks')])
    if (aiResult[0].status === 'rejected') {
      console.error('BackgroundScannerManager: AI task scan failed:', aiResult[0].reason)
    }
    run.ready = true
  }

  /**
   * Stop all scanners and release timers.
   */
  async stopAll(): Promise<void> {
    this.isRunning = false
    this.scanRun = null
    this.scanHandoff?.release()
    this.timers.forEach((timer, type) => {
      clearInterval(timer)
      console.warn(`BackgroundScannerManager: stopped ${type} scanner`)
    })
    this.timers.clear()
    this.retryTimers.forEach((timer) => clearTimeout(timer))
    this.retryTimers.clear()
    this.retryCounts.clear()
    this.scanningGuards.clear()
    const batchers = Array.from(this.batchers.values())
    await Promise.all(batchers.map(async (batcher) => batcher.close()))
    this.batchers.clear()
    this.clearAllAckTimers()
    this.channelAckStates.clear()
    this.channelSeqs.clear()
    this.cacheForwardingInitialized = false
    this.latestProcessInventory = []
    this.latestProcessInventoryObservedAt = 0
    // Stop sub-scanner timers
    this.aiTaskTracker?.stopTracking()
    this.processScanner?.cleanup()
    this.cache.cleanup()
  }

  getCache(): ScannerCache {
    return this.cache
  }

  isActive(): boolean {
    return this.isRunning
  }

  async holdDrainedScans(timeoutMs: number): Promise<(() => void) | null> {
    if (!this.isRunning || !this.scanRun?.ready || this.scanHandoff ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) return null

    let finish!: (success: boolean) => void
    const drained = new Promise<boolean>(resolve => { finish = resolve })
    let resume!: () => void
    const released = new Promise<void>(resolve => { resume = resolve })
    const handoff: ScanHandoff = {
      markDrained: () => finish(true),
      released,
      release: () => {
        if (this.scanHandoff !== handoff) return
        this.scanHandoff = null
        finish(false)
        resume()
      }
    }
    this.scanHandoff = handoff
    const deadline = performance.now() + timeoutMs
    const timer = setTimeout(handoff.release, timeoutMs)
    if (this.scansInFlight === 0) handoff.markDrained()

    try {
      if (await drained && this.scanHandoff === handoff && performance.now() < deadline) return handoff.release
      handoff.release()
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  getChannelSeqSnapshot(): ScannerChannelSeqMap {
    return Object.fromEntries(this.channelSeqs.entries()) as ScannerChannelSeqMap
  }

  getChannelAckSnapshot(): ScannerBackpressureRow[] {
    return Array.from(this.channelAckStates.entries())
      .map(([channel, state]) => ({
        channel,
        droppedEnvelopes: state.droppedEnvelopes,
        lastSentSeq: state.lastSentSeq,
        lastSentAt: state.lastSentAt,
        lastAckedSeq: state.lastAckedSeq,
        lastAckedAt: state.lastAckedAt,
        pendingSeq: state.pendingSeq,
        queuedEnvelopes: state.pendingEnvelopes.length,
        pendingSince: state.pendingSince,
        ackLag: state.lastSentSeq === null
          ? 0
          : Math.max(state.lastSentSeq - (state.lastAckedSeq ?? 0), 0),
        suspended: state.suspended,
        suspendedAt: state.suspendedAt,
        timedOut: state.timedOut,
        timeoutCount: state.timeoutCount,
        lastTimeoutAt: state.lastTimeoutAt
      }))
      .sort((left, right) => {
        if (Number(right.suspended) !== Number(left.suspended)) {
          return Number(right.suspended) - Number(left.suspended)
        }

        if (Number(right.timedOut) !== Number(left.timedOut)) {
          return Number(right.timedOut) - Number(left.timedOut)
        }

        return right.ackLag - left.ackLag
      })
  }

  prepareChannelsForSnapshot(channelSeqs?: ScannerChannelSeqMap): void {
    const channels = (channelSeqs ? Object.keys(channelSeqs) : Array.from(this.channelSeqs.keys()))
      .filter((channel): channel is ScannerDiffChannel => typeof channel === 'string')

    if (channels.length === 0) {
      return
    }

    const now = Date.now()
    for (const channel of channels) {
      const state = this.getChannelAckState(channel)
      state.pendingEnvelopes = []
      state.suspended = false
      state.suspendedAt = null
      state.timedOut = false
      state.consecutiveTimeouts = 0

      if (state.pendingSeq !== null) {
        state.pendingSince = now
        this.scheduleAckTimeout(channel)
      } else {
        this.clearAckTimeout(channel)
      }
    }
  }

  ackChannelSeq(channel: ScannerDiffChannel, seq: number): ScannerAckResponse {
    const state = this.getChannelAckState(channel)
    if (!Number.isInteger(seq) || seq < 1) {
      return {
        accepted: false,
        channel,
        ackedSeq: seq,
        lastSentSeq: state.lastSentSeq,
        pendingSeq: state.pendingSeq
      }
    }

    if (state.lastAckedSeq !== null && seq <= state.lastAckedSeq) {
      return {
        accepted: true,
        channel,
        ackedSeq: state.lastAckedSeq,
        lastSentSeq: state.lastSentSeq,
        pendingSeq: state.pendingSeq
      }
    }

    const now = Date.now()
    state.lastAckedSeq = seq
    state.lastAckedAt = now
    state.timedOut = false
    state.consecutiveTimeouts = 0

    if (state.pendingSeq !== null && seq >= state.pendingSeq) {
      state.pendingSeq = null
      state.pendingSince = null
      this.clearAckTimeout(channel)
      this.pruneQueuedEnvelopes(channel, seq)

      if (!state.suspended) {
        this.flushQueuedEnvelope(channel)
      }
    }

    return {
      accepted: true,
      channel,
      ackedSeq: seq,
      lastSentSeq: state.lastSentSeq,
      pendingSeq: state.pendingSeq
    }
  }

  // ---- Private: individual scanner lifecycle ----

  private async startScanner(type: ScannerType): Promise<void> {
    const run = this.scanRun
    const isCurrent = () => this.isRunning && this.scanRun === run
    if (!isCurrent()) return

    // Mark scanning
    this.cache.setScanning(type, true)

    // First full scan
    try {
      await this.queueForcedScan(type)
      if (!isCurrent()) return
      // Reset retry count on success
      this.retryCounts.set(type, 0)
    } catch (err) {
      if (!isCurrent()) return
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`BackgroundScannerManager: first scan for ${type} failed:`, msg)
      this.cache.setError(type, msg)
      // Schedule retry for failed first scan
      this.scheduleRetry(type)
    }

    if (!isCurrent()) return

    // Set up interval with overlap guard
    const interval = SCANNER_INTERVALS[type]
    const timer = setInterval(async () => {
      if (!isCurrent() || this.scanHandoff) return
      if (this.retryTimers.has(type)) return
      if (this.scanningGuards.has(type)) return // prevent overlapping scans
      this.scanningGuards.add(type)
      try {
        await this.queueBackgroundScan(type)
        // Reset retry count on successful scan
        if (isCurrent()) this.retryCounts.set(type, 0)
      } catch (err) {
        if (!isCurrent()) return
        const msg = err instanceof Error ? err.message : String(err)
        this.cache.setError(type, msg)
        this.scheduleRetry(type)
      } finally {
        if (isCurrent()) this.scanningGuards.delete(type)
      }
    }, interval)

    this.timers.set(type, timer)
  }

  /**
   * Schedule a retry with exponential backoff for a failed scanner.
   */
  private scheduleRetry(type: ScannerType): void {
    if (!this.isRunning || this.retryTimers.has(type)) return
    const run = this.scanRun
    const isCurrent = () => this.isRunning && this.scanRun === run

    const currentRetries = this.retryCounts.get(type) || 0
    const nextRetry = Math.min(currentRetries + 1, MAX_RETRIES)
    const exhausted = currentRetries >= MAX_RETRIES
    const delay = exhausted
      ? MAX_RETRY_DELAY_MS
      : Math.min(1000 * Math.pow(2, nextRetry), MAX_RETRY_DELAY_MS)
    this.retryCounts.set(type, nextRetry)

    if (currentRetries === MAX_RETRIES - 1) {
      console.error(`BackgroundScannerManager: ${type} scanner exhausted ${MAX_RETRIES} retries; continuing health checks every ${MAX_RETRY_DELAY_MS}ms`)
      this.cache.setError(type, `Scanner failed after ${MAX_RETRIES} retries`)
      const win = this.getMainWindow?.()
      if (win && !win.isDestroyed()) {
        win.webContents.send('scanner:failed', { type, retries: MAX_RETRIES })
      }
    }

    console.warn(`BackgroundScannerManager: scheduling retry ${nextRetry}/${MAX_RETRIES} for ${type} in ${delay}ms`)

    const retryTimer = setTimeout(async () => {
      // Keep the due retry in its slot so periodic polling cannot replace it.
      while (this.scanHandoff && this.retryTimers.get(type) === retryTimer) await this.scanHandoff.released
      if (!isCurrent() || this.retryTimers.get(type) !== retryTimer) return
      this.retryTimers.delete(type)
      if (this.scanningGuards.has(type)) {
        this.scheduleRetry(type)
        return
      }
      this.scanningGuards.add(type)
      try {
        await this.queueBackgroundScan(type)
        if (!isCurrent()) return
        this.retryCounts.set(type, 0)
        console.warn(`BackgroundScannerManager: ${type} scanner recovered after retry ${nextRetry}`)
      } catch (err) {
        if (!isCurrent()) return
        const msg = err instanceof Error ? err.message : String(err)
        this.cache.setError(type, msg)
        this.scheduleRetry(type)
      } finally {
        if (isCurrent()) this.scanningGuards.delete(type)
      }
    }, delay)

    this.retryTimers.set(type, retryTimer)
  }

  /**
   * Manual retry for a specific scanner (called from renderer via IPC).
   */
  retryScanner(
    type: ScannerType,
    options?: ScannerRetryOptions
  ): Promise<{ success: boolean; error?: string }> {
    const processIntent = options?.processScan
    const intentKey = processIntent
      ? `${type}:${processIntent.inventoryMode}:${processIntent.scanRevision}`
      : type
    const existing = this.manualRetryInFlight.get(intentKey)
    if (existing) return existing
    if (this.scanHandoff) return Promise.resolve({ success: false, error: 'E_WORKBENCH_RESIDENT_HANDOFF' })

    const request = this.trackScan(() => this.runManualRetry(type, options))
    this.manualRetryInFlight.set(intentKey, request)
    const clear = (): void => {
      if (this.manualRetryInFlight.get(intentKey) === request) {
        this.manualRetryInFlight.delete(intentKey)
      }
    }
    void request.then(clear, clear)
    return request
  }

  private async runManualRetry(
    type: ScannerType,
    options?: ScannerRetryOptions
  ): Promise<{ success: boolean; error?: string }> {
    const retryTimer = this.retryTimers.get(type)
    if (retryTimer) clearTimeout(retryTimer)
    this.retryTimers.delete(type)
    this.retryCounts.set(type, 0)
    this.cache.setScanning(type, true)
    try {
      await this.queueForcedScan(type, options, true)
      return { success: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg === 'E_STALE_INTENT') {
        this.cache.setScanning(type, false)
        return { success: false, error: msg }
      }
      this.cache.setError(type, msg)
      this.scheduleRetry(type)
      return { success: false, error: msg }
    }
  }

  private queueForcedScan(
    type: ScannerType,
    options?: ScannerRetryOptions,
    propagateSoftFailure = false
  ): Promise<void> {
    return this.trackScan(() => {
      // AI reconciliation consumes cached inventories and must not wait behind OS scans.
      if (type === 'aiTasks') return this.runScan(type, options, propagateSoftFailure)
      const queued = this.backgroundScanQueue.then(() => this.runScan(type, options, propagateSoftFailure))
      this.backgroundScanQueue = queued.catch(() => undefined)
      return queued
    })
  }

  private queueBackgroundScan(type: ScannerType): Promise<void> {
    if (!this.isRunning || this.scanHandoff) return Promise.resolve()
    return this.queueForcedScan(type)
  }

  private trackScan<T>(start: () => Promise<T>): Promise<T> {
    this.scansInFlight += 1
    const work = start()
    const settle = () => {
      this.scansInFlight -= 1
      if (this.scansInFlight === 0) this.scanHandoff?.markDrained()
    }
    void work.then(settle, settle)
    return work
  }

  private async runScan(
    type: ScannerType,
    options?: ScannerRetryOptions,
    propagateSoftFailure = false
  ): Promise<void> {
    switch (type) {
      case 'processes':
        await this.scanProcesses(options?.processScan, propagateSoftFailure)
        break
      case 'ports':
        await this.scanPorts(propagateSoftFailure)
        break
      case 'windows':
        await this.scanWindows(propagateSoftFailure)
        break
      case 'aiTasks':
        await this.scanAITasks(propagateSoftFailure)
        break
    }
  }

  private async scanProcesses(
    explicitCommit?: ProcessScanRetryCommit,
    propagateSoftFailure = false
  ): Promise<void> {
    if (!this.processScanner) {
      if (propagateSoftFailure) throw new Error('E_NOT_READY')
      return
    }
    const stateAtStart = this.cache.getProcessScanState()
    const inventoryMode = this.processScanner.getScanMode?.() ?? stateAtStart.effectiveMode
    const commit: ProcessScanRetryCommit = explicitCommit ?? {
      inventoryMode,
      scanRevision: stateAtStart.revision,
      shouldCommit: () => {
        const current = this.cache.getProcessScanState()
        return !current.pending
          && current.revision === stateAtStart.revision
          && current.scanRevision === stateAtStart.scanRevision
          && current.effectiveMode === inventoryMode
      }
    }
    const result = await this.processScanner.scan({
      portSnapshot: this.cache.getPorts()
    })
    if (!result.success || !result.data) {
      this.latestProcessInventoryAvailable = false
      this.latestProcessInventoryObservedAt = 0
      const error = result.error ?? 'E_SCAN_FAILED'
      if (propagateSoftFailure) throw new Error(error)
      this.cache.setError('processes', error)
      return
    }
    if (!commit.shouldCommit()) {
      // A manual process:scan is an explicit renderer request.  Do not report
      // success when a mode transition (or newer cross-window revision) made
      // the result unsafe to publish; the caller must retry from the central
      // cache snapshot instead of committing unversioned rows.
      if (explicitCommit || propagateSoftFailure) throw new Error('E_STALE_INTENT')
      return
    }

    // The complete backend lineage and visible rows are committed together. A
    // lineage read failure must preserve the previous trusted renderer snapshot.
    let inventory: ProcessInfo[]
    try {
      inventory = await this.processScanner.getInventorySnapshot()
    } catch (error) {
      this.latestProcessInventoryAvailable = false
      this.latestProcessInventoryObservedAt = 0
      if (propagateSoftFailure) throw error
      this.cache.setError('processes', error instanceof Error ? error.message : 'process inventory unavailable')
      return
    }
    if (!commit.shouldCommit()) {
      if (explicitCommit || propagateSoftFailure) throw new Error('E_STALE_INTENT')
      return
    }

    this.latestProcessInventory = inventory
    this.latestProcessInventoryAvailable = true
    this.latestProcessInventoryObservedAt = this.processScanner
      .getRawProcessEnumerationSnapshot?.()
      ?.capturedAt ?? 0
    this.cache.updateProcesses(result.data, commit, inventory)
  }

  private async scanPorts(propagateSoftFailure = false): Promise<void> {
    if (!this.portScanner) {
      if (propagateSoftFailure) throw new Error('E_NOT_READY')
      return
    }
    const ports = await this.portScanner.scanAll()
    this.cache.updatePorts(ports)
  }

  private async scanWindows(propagateSoftFailure = false): Promise<void> {
    if (!this.windowManager) {
      if (propagateSoftFailure) throw new Error('E_NOT_READY')
      return
    }
    const result = await this.windowManager.scanWindows()
    if (result.success && Array.isArray(result.data)) {
      this.cache.updateWindows(result.data)
      return
    }
    const error = result.error ?? 'E_INVALID_RESPONSE'
    if (propagateSoftFailure) throw new Error(error)
    this.cache.setError('windows', error)
  }

  private async scanAITasks(propagateSoftFailure = false): Promise<void> {
    if (!this.aiTaskTracker) {
      if (propagateSoftFailure) throw new Error('E_NOT_READY')
      return
    }

    if (this.processScanner && !this.latestProcessInventoryAvailable) {
      const error = 'Process inventory unavailable; preserving last trusted AI snapshot'
      if (propagateSoftFailure) throw new Error(error)
      this.cache.setError('aiTasks', error)
      return
    }

    // The process scanner owns OS enumeration. AI reconciliation consumes only its latest
    // exact-generation backend lineage; an empty identity snapshot must not fall back to UI
    // firstSeen rows.
    const processes = this.processScanner
      ? this.latestProcessInventory
      : this.cache.getProcesses()
    const windows = this.cache.getWindows()
    await this.aiTaskTracker.scanForAITasks(processes, windows)
    if (this.processScanner && this.latestProcessInventoryObservedAt > 0) {
      await this.aiTaskTracker.refreshTaskStatuses(processes, this.latestProcessInventoryObservedAt)
    } else {
      await this.aiTaskTracker.refreshTaskStatuses(processes)
    }
    const tasks = this.aiTaskTracker.getAllTasks()
    const hadDependencyError = this.cache.getSnapshot().aiTasks.error !== null
    this.cache.updateAITasks(tasks)
    if (hadDependencyError) this.pushCacheSnapshotToAllRenderers()
  }

  // ---- Private: IPC forwarding ----

  private setupCacheEventForwarding(): void {
    if (this.cacheForwardingInitialized) {
      return
    }

    this.cacheForwardingInitialized = true

    const sendToRenderer = (channel: string, data: unknown): void => {
      const win = this.getMainWindow?.()
      if (win && !win.isDestroyed()) {
        win.webContents.send(channel, data)
      }
    }
    const sendToAllRenderers = (channel: string, data: unknown): void => {
      const windows = new Set(BrowserWindow.getAllWindows())
      const mainWindow = this.getMainWindow?.()
      if (mainWindow) windows.add(mainWindow)
      for (const window of windows) {
        if (!window.isDestroyed()) window.webContents.send(channel, data)
      }
    }

    const registerDiffBatcher = <T>(
      sourceEvent: 'processes:updated' | 'ports:updated' | 'windows:updated' | 'aiTasks:updated',
      channel: ScannerDiffChannel,
      options: { windowMs: number; maxBatchSize: number; maxBufferBytes: number }
    ): void => {
      const batcher = new BroadcastBatcher<ScannerDiff<T>>({
        channel,
        maxBatchSize: options.maxBatchSize,
        maxBufferBytes: options.maxBufferBytes,
        windowMs: options.windowMs
      })

      batcher.onFlush((batch, seq, meta) => {
        this.channelSeqs.set(channel, seq)
        const envelope: IPCEnvelope<ScannerDiff<T> | ScannerDiff<T>[]> = {
          channel,
          seq,
          timestamp: Date.now(),
          batch: batch.length > 1,
          partial: true,
          payload: batch.length === 1 ? batch[0] : batch
        }

        if (meta.truncated) {
          envelope.meta = { truncated: true }
        }

        this.dispatchDiffEnvelope(channel, envelope as QueuedScannerEnvelope)
        this.pushCacheSnapshotToSecondaryRenderers()
      })

      this.batchers.set(channel, batcher as BroadcastBatcher<unknown>)
      this.cache.on(sourceEvent, (diff: ScannerDiff<T>) => {
        if ((channel === 'scanner:processes:diff' || channel === 'scanner:windows:diff')
          && Buffer.byteLength(JSON.stringify(diff), 'utf8') > options.maxBufferBytes) {
          batcher.flush()
          this.pushCacheSnapshotToAllRenderers()
          return
        }
        batcher.enqueue(diff)
      })
    }

    registerDiffBatcher<ProcessInfo>('processes:updated', 'scanner:processes:diff', {
      windowMs: 200,
      maxBatchSize: 50,
      maxBufferBytes: 256 * 1024
    })
    this.cache.on('processes:updated', (diff: ScannerDiff<ProcessInfo>) => {
      if (diff.hasChanges) sendToAllRenderers('process:updated', this.cache.getProcesses())
    })
    // Mode-state changes are rare and ordering-sensitive. Publish the cache's
    // atomic rows+mode snapshot to every BrowserWindow, including recovery by a
    // later background retry and same-row inventory-mode transitions.
    this.cache.on('processScanState:updated', () => {
      this.pushCacheSnapshotToAllRenderers()
    })

    registerDiffBatcher<PortInfo>('ports:updated', 'scanner:ports:diff', {
      windowMs: 300,
      maxBatchSize: 50,
      maxBufferBytes: 256 * 1024
    })

    registerDiffBatcher<WindowInfo>('windows:updated', 'scanner:windows:diff', {
      windowMs: 150,
      maxBatchSize: 80,
      maxBufferBytes: 256 * 1024
    })
    this.cache.on('windows:updated', () => {
      sendToAllRenderers('window:updated', this.cache.getWindows())
    })

    registerDiffBatcher<AITask>('aiTasks:updated', 'scanner:aiTasks:diff', {
      windowMs: 500,
      maxBatchSize: 30,
      maxBufferBytes: 256 * 1024
    })

    this.cache.on('summary:updated', (summary: SystemSummary) => {
      sendToRenderer('scanner:summary:update', summary)
    })

    this.cache.on('scanning:changed', (status) => {
      sendToRenderer('scanner:scanning:changed', status)
    })

    this.cache.on('scanner:error', () => {
      for (const batcher of this.batchers.values()) batcher.flush()
      this.pushCacheSnapshotToAllRenderers()
    })
    this.cache.on('scanner:recovered', () => {
      for (const batcher of this.batchers.values()) batcher.flush()
      this.pushCacheSnapshotToAllRenderers()
    })
  }

  private pushCacheSnapshotToAllRenderers(): void {
    const mainWindow = this.getMainWindow?.()
    const channelSeqs = this.getChannelSeqSnapshot()
    if (mainWindow && !mainWindow.isDestroyed()) this.prepareChannelsForSnapshot(channelSeqs)
    const payload = { snapshot: this.cache.getSnapshot(), channelSeqs }
    const windows = new Set(BrowserWindow.getAllWindows())
    if (mainWindow) windows.add(mainWindow)
    for (const window of windows) {
      if (!window.isDestroyed()) {
        window.webContents.send('scanner:snapshot:push', window === mainWindow
          ? payload
          : { ...payload, ackRequired: false })
      }
    }
  }

  private pushCacheSnapshotToSecondaryRenderers(): void {
    const mainWindow = this.getMainWindow?.()
    const payload = {
      snapshot: this.cache.getSnapshot(),
      channelSeqs: this.getChannelSeqSnapshot(),
      ackRequired: false
    }
    // ponytail: detached windows get atomic snapshots at the existing scanner batch cadence;
    // add per-sender diff ACK state only if BrowserWindow scale makes this measurable.
    for (const window of BrowserWindow.getAllWindows()) {
      if (window === mainWindow || window.isDestroyed()) continue
      window.webContents.send('scanner:snapshot:push', payload)
    }
  }

  private clearAckTimeout(channel: ScannerDiffChannel): void {
    const state = this.channelAckStates.get(channel)
    if (!state?.timer) {
      return
    }

    clearTimeout(state.timer)
    state.timer = null
  }

  private clearAllAckTimers(): void {
    for (const [channel] of this.channelAckStates) {
      this.clearAckTimeout(channel)
    }
  }

  private getChannelAckState(channel: ScannerDiffChannel): ChannelAckState {
    const existing = this.channelAckStates.get(channel)
    if (existing) {
      return existing
    }

    const created = createChannelAckState()
    this.channelAckStates.set(channel, created)
    return created
  }

  private scheduleAckTimeout(channel: ScannerDiffChannel): void {
    const state = this.getChannelAckState(channel)
    this.clearAckTimeout(channel)

    if (state.pendingSeq === null || state.suspended) {
      return
    }

    state.timer = setTimeout(() => {
      if (state.pendingSeq === null) {
        state.timer = null
        return
      }

      state.timedOut = true
      state.timeoutCount += 1
      state.consecutiveTimeouts += 1
      state.lastTimeoutAt = Date.now()
      state.timer = null

      if (state.consecutiveTimeouts >= ACK_TIMEOUT_SUSPEND_THRESHOLD) {
        state.suspended = true
        state.suspendedAt = state.lastTimeoutAt
      }

      console.warn(
        `BackgroundScannerManager: renderer ack timeout on ${channel} pending=${state.pendingSeq} lastSent=${state.lastSentSeq ?? 'none'} lastAcked=${state.lastAckedSeq ?? 'none'} suspended=${state.suspended}`
      )

      if (!state.suspended) {
        this.scheduleAckTimeout(channel)
      }
    }, RENDERER_ACK_TIMEOUT_MS)
    state.timer.unref?.()
  }

  private trackChannelSeqSent(channel: ScannerDiffChannel, seq: number): void {
    const state = this.getChannelAckState(channel)
    const now = Date.now()
    state.lastSentSeq = seq
    state.lastSentAt = now

    if (state.pendingSeq === null) {
      state.pendingSeq = seq
      state.pendingSince = now
    }

    if (state.timer === null) {
      this.scheduleAckTimeout(channel)
    }
  }

  private dispatchDiffEnvelope(channel: ScannerDiffChannel, envelope: QueuedScannerEnvelope): void {
    const state = this.getChannelAckState(channel)
    if (state.pendingSeq !== null || state.suspended) {
      this.enqueuePendingEnvelope(channel, envelope)
      return
    }

    if (!this.sendEnvelope(channel, envelope)) {
      this.enqueuePendingEnvelope(channel, envelope)
    }
  }

  private enqueuePendingEnvelope(channel: ScannerDiffChannel, envelope: QueuedScannerEnvelope): void {
    const state = this.getChannelAckState(channel)
    if (state.pendingEnvelopes.length >= DIFF_QUEUE_CAPACITY) {
      state.pendingEnvelopes.shift()
      state.droppedEnvelopes += 1
      const nextDeliverable = state.pendingEnvelopes[0]
      if (nextDeliverable) {
        nextDeliverable.meta = {
          ...nextDeliverable.meta,
          causedBy: 'backpressure-drop-oldest',
          truncated: true
        }
      } else {
        envelope.meta = {
          ...envelope.meta,
          causedBy: 'backpressure-drop-oldest',
          truncated: true
        }
      }

      envelope.meta = {
        ...envelope.meta,
        causedBy: 'backpressure-drop-oldest',
        truncated: true
      }
    }

    state.pendingEnvelopes.push(envelope)
  }

  private flushQueuedEnvelope(channel: ScannerDiffChannel): void {
    const state = this.getChannelAckState(channel)
    if (state.pendingSeq !== null || state.suspended) {
      return
    }

    const next = state.pendingEnvelopes.shift()
    if (!next) {
      return
    }

    if (!this.sendEnvelope(channel, next)) {
      state.pendingEnvelopes.unshift(next)
    }
  }

  private pruneQueuedEnvelopes(channel: ScannerDiffChannel, ackedSeq: number): void {
    const state = this.getChannelAckState(channel)
    if (state.pendingEnvelopes.length === 0) {
      return
    }

    state.pendingEnvelopes = state.pendingEnvelopes.filter((envelope) => envelope.seq > ackedSeq)
  }

  private sendEnvelope(channel: ScannerDiffChannel, envelope: QueuedScannerEnvelope): boolean {
    const win = this.getMainWindow?.()
    if (!win || win.isDestroyed()) {
      return false
    }

    win.webContents.send(channel, envelope)
    this.trackChannelSeqSent(channel, envelope.seq)
    return true
  }
}
