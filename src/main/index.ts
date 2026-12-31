import { app, BrowserWindow, shell, Tray, Menu, nativeImage, screen, session } from 'electron'
import { IPC_CHANNELS } from '@shared/types'
import type { AIMonitorState, AITask, AIWindowAlias, PortInfo, ProcessInfo, ScannerCacheSnapshot, WindowInfo } from '@shared/types-extended'
import type { CliOutputEvent, GraphKind, ParserStrategy } from '@shared/schemas/r8-runtime'
import os from 'os'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import {
  registerIpcHandlers,
  cleanupIpcHandlers,
  getR8RuntimeServiceForTests,
  getOwnedRuntimeWork,
  holdDrainedWorkbenchOwners,
  restorePinnedPopoutsAfterScannerHydration
} from './ipc'
import { isDevObservabilityEnabled } from './ipc/devObservabilityHandlers'
import { checkoutWorkbenchRenderer } from './ipc/workbenchRendererCheckout'
import { AppStore } from './store/AppStore'
import { ProcessManager } from './services/ProcessManager'
import { MainWindowClosePolicy } from './services/MainWindowClosePolicy'
import { connectWin32ResidentSeat, NATIVE_RESIDENT_ENV, type Win32ResidentSeat } from './services/integrations/Win32ResidentSeat'
import { ToolMonitor } from './services/ToolMonitor'
import { ProjectScanner } from './services/ProjectScanner'
import { getNotificationService } from './services/NotificationService'
import { getUnifiedNotificationService } from './services/notification/NotificationService'
import { holdMonitorForPark } from './services/monitor/holdMonitorForPark'
import { requiresFullMonitor } from './services/monitor/ResidentMonitorSettings'
import { BackgroundScannerManager } from './services/BackgroundScannerManager'
import { ScannerCache } from './services/ScannerCache'
import { SystemProcessScanner } from './services/SystemProcessScanner'
import { PortScanner } from './services/PortScanner'
import { WindowManager as WindowManagerService } from './services/WindowManager'
import { AITaskTracker } from './services/AITaskTracker'
import { AIAliasManager } from './services/AIAliasManager'
import { getDisposalRegistry, type DisposalReport } from './services/runtime/DisposalRegistry'
import { getPowerShellGateway, shutdownPowerShellGateway } from './services/runtime/PowerShellGateway'
import { getScannerRegistry, type ScannerRegistrySnapshotRow } from './services/runtime/ScannerRegistry'
import { MetricsCollector } from './services/observability/MetricsCollector'
import { setRateLimitObserver } from './utils/rateLimiter'
import { installSafeConsole } from './utils/safeConsole'
import { reconcileAutoStartOnBoot } from './utils/autoStart'
import { DEVHUB_APP_ID, DEVHUB_TOAST_ACTIVATOR_CLSID, resolveDevhubIconPath, resolveDevhubWindowsAppDetails } from './utils/appIcon'
import { isAllowedRendererRequestUrl } from './utils/security'
import { applyWorkbenchTileBudget } from './utils/workbenchTileBudget'
import type { StatusAggregatorPublishResult } from './services/StatusAggregator'
import { GraphService } from './services/graph/GraphService'
import { NATIVE_MONITOR_MODE_ENV, isResidentNotificationsLaunch, takeResidentNotificationHandoff } from './residentEntryArgs'

installSafeConsole()

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
const residentClaim = process.env[NATIVE_RESIDENT_ENV]
const nativeMonitorMode = process.env[NATIVE_MONITOR_MODE_ENV] === '1'
delete process.env[NATIVE_RESIDENT_ENV]
delete process.env[NATIVE_MONITOR_MODE_ENV]
let residentNotificationHandoff = takeResidentNotificationHandoff(process.env)
let residentSeat: Win32ResidentSeat | null = null
let residentPoll: NodeJS.Timeout | undefined
let parkOnQuit = false
let parkMonitorCheck: (() => boolean) | undefined
const pendingProtocolUris: string[] = []
const DEVHUB_PROTOCOL_SCHEME = 'devhub'
const DEVHUB_ICON_PATH = resolveDevhubIconPath(__dirname)
const DEVHUB_WINDOWS_APP_DETAILS = resolveDevhubWindowsAppDetails(__dirname)
const MANAGED_TERMINAL_DISPOSAL_TIMEOUT_MS = 7_000
// The registry is serial: leave room for the remaining bounded entries and PowerShell cleanup.
const MAIN_PROCESS_FORCE_EXIT_TIMEOUT_MS = MANAGED_TERMINAL_DISPOSAL_TIMEOUT_MS + 10_000

interface MainProcessShutdownResult {
  killedChildren: number
  report: DisposalReport
}

interface PowerShellConcurrencyProbeOptions {
  count?: number
  sampleIntervalMs?: number
  sleepMs?: number
  timeoutMs?: number
}

interface PowerShellHoldProbeState {
  activeCount: number
  count: number
  queuedCount: number
  runningPids: number[]
  sleepMs: number
  timeoutMs: number
}

interface PowerShellConcurrencyProbeResult {
  abortedCount: number
  completedCount: number
  count: number
  durationMs: number
  failedCount: number
  finalActiveCount: number
  finalQueuedCount: number
  fulfilledCount: number
  maxActiveCount: number
  maxQueuedCount: number
  maxRunningPids: number
  rejectedCount: number
  sampleCount: number
  sleepMs: number
  timedOutCount: number
  timeoutMs: number
}

interface AITaskProgressProbeStepResult {
  monitorState: AIMonitorState
  task: AITask
}

interface AITaskProgressProbeResult {
  pid: number
  steps: AITaskProgressProbeStepResult[]
  taskId: string
}

interface CliChunkFeedForTestsInput {
  chunk: string
  instanceId?: string
  sessionId?: string
  strategy?: ParserStrategy
  stream?: CliOutputEvent['stream']
  tool?: CliOutputEvent['tool']
}

interface TopologyFixtureForTestsInput {
  asOfTs?: number | null
  expandAll?: boolean
  graphKind: GraphKind
  nodeCount: number
}

interface TopologyFixtureForTestsResult {
  asOfTs: number | null
  degraded: boolean
  durationMs: number
  edgeCount: number
  graphKind: GraphKind
  historicalNodeCount: number
  nodeCount: number
  requestedNodeCount: number
  source: string
  warningCodes: string[]
}

interface DevhubRuntimeTestHooks {
  buildGlobalTopologyFixtureForTests: (input: TopologyFixtureForTestsInput) => Promise<TopologyFixtureForTestsResult>
  disposeRuntimeForTests: () => Promise<MainProcessShutdownResult>
  driveAITaskProgressScenarioForTests: (options: {
    finalizeCompletedAfterMs?: number
    pid: number
    settleMs?: number
    states: AIMonitorState[]
  }) => Promise<AITaskProgressProbeResult>
  feedCliChunkForTests: (input: CliChunkFeedForTestsInput) => CliOutputEvent[]
  publishStatusAggregateNowForTests: () => Promise<StatusAggregatorPublishResult>
  setStatusAggregatorRunningForTests: (running: boolean) => boolean
  emitTaskCompleteNotificationForTests: (options: {
    alias?: string
    durationMs?: number
    pid?: number
    taskId?: string
    toolName?: string
    windowHwnd?: number
  }) => Promise<unknown>
  getDisposalRegistryState: () => {
    lastReport: DisposalReport | null
    remaining: string[]
  }
  listAliasesForTests: () => AIWindowAlias[]
  getScannerRegistrySnapshot: () => ScannerRegistrySnapshotRow[]
  scanWindowsIntoCacheForTests: () => Promise<{
    count: number
    data: WindowInfo[]
    error?: string
    success: boolean
  }>
  runPowerShellConcurrencyProbeForTests: (
    options?: PowerShellConcurrencyProbeOptions
  ) => Promise<PowerShellConcurrencyProbeResult>
  startPowerShellHoldProbeForTests: (
    options?: PowerShellConcurrencyProbeOptions
  ) => Promise<PowerShellHoldProbeState>
}

type DevhubGlobal = typeof globalThis & {
  __DEVHUB_TEST_HOOKS__?: DevhubRuntimeTestHooks
}

function isTopologyFixtureGraphKind(value: unknown): value is GraphKind {
  return value === 'network-topology' || value === 'neural-relationship' || value === 'flow'
}

function createTopologyFixtureProcessForTests(index: number): ProcessInfo {
  const pid = 70_000 + index
  const base: ProcessInfo = {
    pid,
    name: `spec24-proc-${index}`,
    command: '',
    cpu: index % 17,
    memory: 64 + (index % 31),
    status: 'running',
    startTime: index,
    type: 'other',
    workingDir: ''
  }
  return index === 0 ? base : { ...base, ppid: pid - 1 }
}

function createTopologyFixtureTaskForTests(index: number): AITask {
  return {
    id: `spec24-task-${index}`,
    toolType: 'codex',
    pid: 80_000 + index,
    startTime: index,
    status: { state: 'running', lastActivity: index },
    metrics: { cpuHistory: [], outputLineCount: index, lastOutputTime: index, idleDuration: 0 }
  }
}

function createTopologyFixtureSnapshotForTests(graphKind: GraphKind, nodeCount: number): ScannerCacheSnapshot {
  const timestamp = Date.now()
  const processes = graphKind === 'flow'
    ? []
    : Array.from(
      { length: graphKind === 'neural-relationship' ? nodeCount - 1 : nodeCount },
      (_, index) => createTopologyFixtureProcessForTests(index)
    )
  const aiTasks = graphKind === 'flow'
    ? Array.from({ length: nodeCount }, (_, index) => createTopologyFixtureTaskForTests(index))
    : []
  const ports: PortInfo[] = []
  const windows: WindowInfo[] = []
  return {
    processes: { data: processes, error: null, isScanning: false, lastUpdated: timestamp },
    ports: { data: ports, error: null, isScanning: false, lastUpdated: timestamp },
    windows: { data: windows, error: null, isScanning: false, lastUpdated: timestamp },
    aiTasks: { data: aiTasks, error: null, isScanning: false, lastUpdated: timestamp },
    systemSummary: {
      activePortCount: 0,
      aiToolCount: aiTasks.length,
      cpuTotal: processes.reduce((total, processInfo) => total + processInfo.cpu, 0),
      // memoryUsedPercent is a true percentage of system RAM (processInfo.memory is per-process RSS in MB).
      memoryUsedPercent: (() => {
        const totalMemoryMb = processes.reduce((total, processInfo) => total + processInfo.memory, 0)
        const totalSystemMb = os.totalmem() / (1024 * 1024)
        return totalSystemMb > 0
          ? Math.min(100, Math.max(0, Math.round((totalMemoryMb / totalSystemMb) * 100)))
          : 0
      })(),
      processCount: processes.length,
      windowCount: 0
    }
  }
}

async function buildGlobalTopologyFixtureForTests(input: TopologyFixtureForTestsInput): Promise<TopologyFixtureForTestsResult> {
  if (!isTopologyFixtureGraphKind(input.graphKind)) throw new Error('Invalid topology fixture graphKind')
  if (!Number.isInteger(input.nodeCount) || input.nodeCount < 2 || input.nodeCount > 800) throw new Error('Invalid topology fixture nodeCount')
  const graphService = new GraphService({
    getSnapshot: () => createTopologyFixtureSnapshotForTests(input.graphKind, input.nodeCount),
    getProjects: () => [],
    getUserDataRoot: () => app.getPath('userData')
  })
  const startedAt = Date.now()
  const snapshot = await graphService.buildGlobal({
    asOfTs: input.asOfTs ?? null,
    expandAll: input.expandAll ?? input.nodeCount > 500,
    graphKind: input.graphKind
  })
  return {
    asOfTs: snapshot.slice.asOfTs,
    degraded: snapshot.degraded,
    durationMs: Date.now() - startedAt,
    edgeCount: snapshot.edges.length,
    graphKind: snapshot.slice.graphKind,
    historicalNodeCount: snapshot.nodes.filter(node => node.signals?.state === 'historical').length,
    nodeCount: snapshot.nodes.length,
    requestedNodeCount: input.nodeCount,
    source: snapshot.source,
    warningCodes: snapshot.warnings.map(warning => warning.code)
  }
}

function isDevhubProtocolUri(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === `${DEVHUB_PROTOCOL_SCHEME}:`
  } catch {
    return false
  }
}

function extractDevhubProtocolUri(argv: readonly string[]): string | null {
  return argv.find(isDevhubProtocolUri) ?? null
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function emitDevhubProtocolUri(uri: string): void {
  if (!isDevhubProtocolUri(uri)) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingProtocolUris.push(uri)
    return
  }
  focusMainWindow()
  mainWindow.webContents.send('r8:command-event', { type: 'protocol-open', uri })
}

function flushPendingProtocolUris(): void {
  const queued = pendingProtocolUris.splice(0)
  for (const uri of queued) emitDevhubProtocolUri(uri)
}

// Initialize services
const appStore = new AppStore()
if (process.platform === 'win32' && process.arch === 'x64') {
  if (appStore.isLowMemoryRenderingEnabled()) {
    app.commandLine.appendSwitch('disable-gpu-compositing')
  }
  // Keep ordinary dual-window rendering within budget without turning off GPU compositing.
  if (!app.commandLine.hasSwitch('js-flags')) {
    app.commandLine.appendSwitch('js-flags', '--optimize-for-size')
  }
}
const processManager = new ProcessManager()
const toolMonitor = new ToolMonitor()
const closePolicy = new MainWindowClosePolicy({
  getPreference: () => appStore.getSettings().advanced.closePreference,
  savePreference: choice => { appStore.updateSettings({ advanced: { ...appStore.getSettings().advanced, closePreference: choice } }) },
  getOwnedWork: () => {
    const names = new Map(appStore.getProjects().map(project => [project.id, project.name]))
    const projects = processManager.getOwnedWork().map(work => ({ ...work, title: names.get(work.title) ?? work.title }))
    return [...projects, ...getOwnedRuntimeWork()]
  },
  prompt: request => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('E_WINDOW_UNAVAILABLE:close confirmation')
    focusMainWindow()
    mainWindow.webContents.send(IPC_CHANNELS.WINDOW_CLOSE_CONFIRM, request)
  },
  ensureTray: () => residentSeat?.isAvailable() || createTray(),
  hide: () => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('E_WINDOW_UNAVAILABLE')
    mainWindow.hide()
  },
  quit: mode => {
    if (mode === 'park' && mainWindow && !mainWindow.isDestroyed() && appStore.getSettings().window.saveLayoutOnExit) {
      appStore.saveBounds(mainWindow.getNormalBounds())
    }
    parkOnQuit = mode === 'park'
    try { app.quit() } catch (error) { parkOnQuit = false; throw error }
  },
  get nativeResidentHandoff() {
    if (!residentSeat) return undefined
    return {
      waitForTray: async () => residentSeat?.isAvailable() ? residentSeat : null,
      checkoutWorkbench: () => checkoutWorkbenchRenderer(() => mainWindow),
      holdDrainedWorkbench: () => holdDrainedWorkbenchOwners(processManager),
      prepareMonitoring: async () => {
        const notifications = getUnifiedNotificationService()
        const canTransfer = () => {
          if (!nativeMonitorMode) return true
          const runtime = getR8RuntimeServiceForTests()
          if (!runtime || notifications.hasRuntimeOverrides || scannerAITaskTracker.getActiveTasks().length > 0) return false
          const watchdog = runtime.getWatchdogStatus()
          return !(watchdog.enabled && watchdog.monitoredInstances.some(instance => instance.state !== 'dead'))
            && !requiresFullMonitor(appStore.getSettings(), flag => runtime.getFeatureFlag(flag))
        }
        if (!canTransfer()) return null
        const lease = await holdMonitorForPark(scannerManager, notifications, getPowerShellGateway())
        if (lease && !canTransfer()) { lease.release(); return null }
        parkMonitorCheck = lease?.isCurrent
        return lease
      }
    }
  }
})

function requestWindowClose(origin: 'close' | 'quit'): void {
  void closePolicy.request(origin).then(result => {
    if (result.status !== 'failed') return
    focusMainWindow()
    mainWindow?.webContents.send(IPC_CHANNELS.WINDOW_CLOSE_RESULT, result)
  })
}
let metricsCollector: MetricsCollector | null = null

// Initialize background scanner infrastructure
const scannerCache = new ScannerCache()
const scannerPortScanner = new PortScanner()
const scannerProcessScanner = new SystemProcessScanner(scannerPortScanner)
const scannerWindowManager = new WindowManagerService()
const scannerAliasManager = new AIAliasManager()
const scannerAITaskTracker = new AITaskTracker(scannerProcessScanner, scannerAliasManager)
toolMonitor.setProcessSnapshotProvider(async () => {
  const status = scannerCache.getScanStatus().processes
  const enumeration = scannerProcessScanner.getRawProcessEnumerationSnapshot()
  const commandLineSource = enumeration?.source === 'cache'
    ? enumeration.cachedSource
    : enumeration?.source
  if (status.lastUpdated <= 0 || status.error || commandLineSource !== 'cim') return null
  const inventory = await scannerProcessScanner.getInventorySnapshot()
  return inventory.length > 0 ? inventory : null
})

const scannerManager = new BackgroundScannerManager(scannerCache)
scannerManager.setScanners({
  processScanner: scannerProcessScanner,
  portScanner: scannerPortScanner,
  windowManager: scannerWindowManager,
  aiTaskTracker: scannerAITaskTracker
})

const scannerRegistry = getScannerRegistry()
scannerRegistry.register('scannerCache', scannerCache)
scannerRegistry.register('port', scannerPortScanner)
scannerRegistry.register('process', scannerProcessScanner)
scannerRegistry.register('window', scannerWindowManager)
scannerRegistry.register('aiTask', scannerAITaskTracker)
scannerRegistry.register('toolMonitor', toolMonitor)
scannerRegistry.register('backgroundScannerManager', scannerManager)

const disposalRegistry = getDisposalRegistry()
disposalRegistry.register({
  name: 'ipc-handlers',
  dispose: () => cleanupIpcHandlers(),
  timeoutMs: MANAGED_TERMINAL_DISPOSAL_TIMEOUT_MS
})
disposalRegistry.register({
  name: 'background-scanner-manager',
  dispose: () => scannerManager.stopAll()
})
disposalRegistry.register({
  name: 'tool-monitor',
  dispose: () => {
    toolMonitor.stop()
  }
})
disposalRegistry.register({
  name: 'ai-task-tracker',
  dispose: () => {
    scannerAITaskTracker.cleanup()
  }
})
disposalRegistry.register({
  name: 'process-scanner',
  dispose: () => {
    scannerProcessScanner.cleanup()
  }
})
disposalRegistry.register({
  name: 'window-manager',
  dispose: () => {
    scannerWindowManager.cleanup()
  }
})
disposalRegistry.register({
  name: 'scanner-cache',
  dispose: () => {
    scannerCache.cleanup()
  }
})
disposalRegistry.register({
  name: 'process-manager',
  dispose: () => processManager.stopAll()
})

const shouldExposeRuntimeTestHooks = isDevObservabilityEnabled()

async function disposeMainProcessRuntime(): Promise<MainProcessShutdownResult> {
  // 停止新的观测写入，再执行统一 disposal 链，避免退出阶段继续产生噪音。
  setRateLimitObserver(null)
  metricsCollector?.stop()
  metricsCollector = null

  // Keep app quit bounded even when Windows process tools stall behind scanner cleanup.
  const report = await disposalRegistry.disposeAll(1000)
  console.warn('Main process disposal report:', report)

  const killedChildren = await shutdownPowerShellGateway()
  if (killedChildren > 0) {
    console.warn(`Main process shutdown reclaimed ${killedChildren} PowerShell child process(es)`)
  }

  return {
    killedChildren,
    report
  }
}

async function runPowerShellConcurrencyProbeForTests(
  options: PowerShellConcurrencyProbeOptions = {}
): Promise<PowerShellConcurrencyProbeResult> {
  const count = Math.max(1, Math.trunc(options.count ?? 10))
  const sleepMs = Math.max(100, Math.trunc(options.sleepMs ?? 400))
  const timeoutMs = Math.max(sleepMs + 1000, Math.trunc(options.timeoutMs ?? sleepMs + 3000))
  const sampleIntervalMs = Math.max(10, Math.trunc(options.sampleIntervalMs ?? 25))
  const gateway = getPowerShellGateway()
  const baselineStats = gateway.getStats()
  let maxActiveCount = 0
  let maxQueuedCount = 0
  let maxRunningPids = 0
  let sampleCount = 0

  const sample = (): void => {
    const stats = gateway.getStats()
    maxActiveCount = Math.max(maxActiveCount, stats.activeCount)
    maxQueuedCount = Math.max(maxQueuedCount, stats.queuedCount)
    maxRunningPids = Math.max(maxRunningPids, stats.runningPids.length)
    sampleCount += 1
  }

  sample()

  const sampler = setInterval(sample, sampleIntervalMs)
  sampler.unref?.()
  const startedAt = Date.now()

  try {
    const probeTasks = Array.from({ length: count }, (_, index) =>
      gateway.execute(
        `Start-Sleep -Milliseconds ${sleepMs}; Write-Output "probe-${index}"`,
        {
          killOnTimeout: true,
          label: `probe-${index}`,
          timeoutMs
        }
      )
    )

    const settled = await Promise.allSettled(probeTasks)
    sample()

    const finalStats = gateway.getStats()
    const fulfilledCount = settled.filter((result) => result.status === 'fulfilled').length
    const rejectedCount = settled.length - fulfilledCount

    return {
      abortedCount: Math.max(0, finalStats.abortedCount - baselineStats.abortedCount),
      completedCount: Math.max(0, finalStats.completedCount - baselineStats.completedCount),
      count,
      durationMs: Date.now() - startedAt,
      failedCount: Math.max(0, finalStats.failedCount - baselineStats.failedCount),
      finalActiveCount: finalStats.activeCount,
      finalQueuedCount: finalStats.queuedCount,
      fulfilledCount,
      maxActiveCount,
      maxQueuedCount,
      maxRunningPids,
      rejectedCount,
      sampleCount,
      sleepMs,
      timedOutCount: Math.max(0, finalStats.timedOutCount - baselineStats.timedOutCount),
      timeoutMs
    }
  } finally {
    clearInterval(sampler)
  }
}

async function startPowerShellHoldProbeForTests(
  options: PowerShellConcurrencyProbeOptions = {}
): Promise<PowerShellHoldProbeState> {
  const count = Math.max(1, Math.trunc(options.count ?? 4))
  const sleepMs = Math.max(250, Math.trunc(options.sleepMs ?? 8000))
  const timeoutMs = Math.max(sleepMs + 1000, Math.trunc(options.timeoutMs ?? sleepMs + 4000))
  const gateway = getPowerShellGateway()

  const probeTasks = Array.from({ length: count }, (_, index) =>
    gateway.execute(
      `Start-Sleep -Milliseconds ${sleepMs}; Write-Output "hold-${index}"`,
      {
        killOnTimeout: true,
        label: `hold-${index}`,
        timeoutMs
      }
    )
  )

  void Promise.allSettled(probeTasks)

  const deadline = Date.now() + 1500
  while (Date.now() < deadline) {
    const stats = gateway.getStats()
    if (stats.activeCount > 0 || stats.queuedCount > 0) {
      return {
        activeCount: stats.activeCount,
        count,
        queuedCount: stats.queuedCount,
        runningPids: [...stats.runningPids],
        sleepMs,
        timeoutMs
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  const stats = gateway.getStats()
  return {
    activeCount: stats.activeCount,
    count,
    queuedCount: stats.queuedCount,
    runningPids: [...stats.runningPids],
    sleepMs,
    timeoutMs
  }
}

if (shouldExposeRuntimeTestHooks) {
  ;(globalThis as DevhubGlobal).__DEVHUB_TEST_HOOKS__ = {
    buildGlobalTopologyFixtureForTests,
    disposeRuntimeForTests: () => disposeMainProcessRuntime(),
    driveAITaskProgressScenarioForTests: async (options) => {
      let target = scannerAITaskTracker.getAllTasks().find((task) => task.pid === options.pid)
      if (!target) {
        await scannerAITaskTracker.scanForAITasks()
        target = scannerAITaskTracker.getAllTasks().find((task) => task.pid === options.pid)
      }
      if (!target) {
        throw new Error('AI progress probe target PID was not detected by AITaskTracker: ' + options.pid)
      }

      const steps: AITaskProgressProbeStepResult[] = []
      const settleMs = Math.min(Math.max(Math.trunc(options.settleMs ?? 80), 0), 1000)
      for (const monitorState of options.states) {
        const task = scannerAITaskTracker.applyProgressProbeStateForTests({
          detail: 'P4.2-d/P5.1 probe: ' + monitorState,
          finalizeAfterMs: monitorState === 'completed' ? options.finalizeCompletedAfterMs : undefined,
          monitorState,
          taskId: target.id
        })
        if (!task) {
          throw new Error('AI progress probe task disappeared before state ' + monitorState)
        }
        steps.push({ monitorState, task })
        if (settleMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, settleMs))
        }
      }

      return { pid: target.pid, steps, taskId: target.id }
    },
    emitTaskCompleteNotificationForTests: async (options) => {
      const notificationService = getNotificationService()
      await notificationService.notifyTaskComplete(
        options.toolName ?? 'Claude Code',
        options.durationMs ?? 120_000,
        options.alias,
        options.taskId,
        options.windowHwnd,
        options.pid,
        `runtime-test:${options.taskId ?? options.toolName ?? 'Claude Code'}:${Date.now()}`
      )
      return notificationService.getHistory(1)[0] ?? null
    },
    feedCliChunkForTests: (input) => {
      const service = getR8RuntimeServiceForTests()
      if (!service) {
        throw new Error('R8 runtime service is not initialized')
      }
      return service.parseCliChunk(input)
    },
    publishStatusAggregateNowForTests: async () => {
      const service = getR8RuntimeServiceForTests()
      if (!service) {
        throw new Error('R8 runtime service is not initialized')
      }
      return new Promise<StatusAggregatorPublishResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          void service.publishStatusAggregateNow().then(resolve, reject)
        }, 0)
        timer.unref?.()
      })
    },
    setStatusAggregatorRunningForTests: (running) => {
      const service = getR8RuntimeServiceForTests()
      if (!service) {
        throw new Error('R8 runtime service is not initialized')
      }
      if (running) {
        service.startStatusAggregator()
      } else {
        service.stopStatusAggregator()
      }
      return running
    },
    getDisposalRegistryState: () => ({
      lastReport: disposalRegistry.getLastReport(),
      remaining: disposalRegistry.remaining()
    }),
    listAliasesForTests: () => scannerAliasManager.getAll(),
    getScannerRegistrySnapshot: () => scannerRegistry.snapshot(),
    scanWindowsIntoCacheForTests: async () => {
      const result = await scannerWindowManager.scanWindows(false)
      if (result.success && result.data) {
        scannerCache.updateWindows(result.data)
      }
      return {
        count: result.data?.length ?? 0,
        data: result.data ?? [],
        error: result.error,
        success: result.success
      }
    },
    startPowerShellHoldProbeForTests: (options) =>
      startPowerShellHoldProbeForTests(options),
    runPowerShellConcurrencyProbeForTests: (options) =>
      runPowerShellConcurrencyProbeForTests(options)
  }
}

// ============ Main Window ============

function createWindow(): void {
  const preloadPath = join(__dirname, '../preload/index.cjs')
  const savedBounds = residentSeat && appStore.getSettings().window.saveLayoutOnExit ? appStore.getBounds() : undefined
  const restoreBounds = savedBounds && screen.getAllDisplays().some(({ workArea }) => (
    Math.min(savedBounds.x + savedBounds.width, workArea.x + workArea.width) - Math.max(savedBounds.x, workArea.x) >= 160 &&
    Math.min(savedBounds.y + savedBounds.height, workArea.y + workArea.height) - Math.max(savedBounds.y, workArea.y) >= 80
  )) ? savedBounds : undefined

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 600,
    ...restoreBounds,
    show: false,
    icon: DEVHUB_ICON_PATH,
    frame: false, // Custom title bar
    backgroundColor: '#1A1A1A',
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: preloadPath,
      additionalArguments: isDevObservabilityEnabled() ? ['--enable-dev-obs'] : [],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (process.platform === 'win32') {
    mainWindow.setAppDetails(DEVHUB_WINDOWS_APP_DETAILS)
  }

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        shell.openExternal(details.url)
      }
    } catch {
      // Invalid URL, ignore
    }
    return { action: 'deny' }
  })

  // Prevent navigation to untrusted origins
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // Allow dev server in development
    if (is.dev && (url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1'))) {
      return
    }
    // Allow file:// for production
    if (url.startsWith('file://')) {
      return
    }
    event.preventDefault()
  })

  const createdWindow = mainWindow
  let revealed = false
  const revealMainWindow = (): void => {
    if (revealed || createdWindow !== mainWindow || createdWindow.isDestroyed() || closePolicy.quitApproved) return
    revealed = true
    if (!createdWindow.isVisible()) createdWindow.show()
    if (process.platform === 'win32' && mainWindow === createdWindow && !createdWindow.isDestroyed()) {
      getUnifiedNotificationService(mainWindow).installWindowsActivationHandler(app.isPackaged, undefined, { waitForStartupRenderer: true })
    }
  }

  createdWindow.once('ready-to-show', revealMainWindow)
  createdWindow.webContents.once('did-finish-load', () => {
    if (!revealed) setTimeout(revealMainWindow, 300)
  })

  // Load the app
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  createdWindow.on('close', (event) => {
    if (!closePolicy.quitApproved) {
      event.preventDefault()
      requestWindowClose('close')
      return
    }
    const currentSettings = appStore.getSettings()
    if (currentSettings.window.saveLayoutOnExit && !createdWindow.isMinimized()) {
      const bounds = createdWindow.getBounds()
      // Persist bounds so next launch can restore window position/size
      appStore.saveBounds(bounds)
    }
  })
}

function createTray(): boolean {
  if (tray && !tray.isDestroyed()) return true
  let createdTray: Tray | null = null
  try {
    const icon = nativeImage.createFromPath(DEVHUB_ICON_PATH)
    if (icon.isEmpty()) throw new Error('E_ICON_UNAVAILABLE:tray')
    createdTray = new Tray(icon.resize({ width: 16, height: 16 }))
    createdTray.setToolTip('DevHub - 开发项目管理器')
    createdTray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示 DevHub', click: focusMainWindow },
      { type: 'separator' },
      { label: '退出', click: () => requestWindowClose('quit') }
    ]))
    createdTray.on('double-click', focusMainWindow)
    tray = createdTray
    return true
  } catch (error) {
    if (createdTray && !createdTray.isDestroyed()) createdTray.destroy()
    if (tray && !tray.isDestroyed()) tray.destroy()
    tray = null
    console.error('Tray initialization failed:', error instanceof Error ? error.message : error)
    return false
  }
}

// 第二实例尝试启动时聚焦已有窗口，并接收 devhub:// 外部 URI
app.on('second-instance', (_event, argv) => {
  const uri = extractDevhubProtocolUri(argv)
  if (uri) {
    emitDevhubProtocolUri(uri)
    return
  }
  focusMainWindow()
})

app.on('open-url', (event, url) => {
  event.preventDefault()
  emitDevhubProtocolUri(url)
})

// App lifecycle
app.whenReady().then(async () => {
  applyWorkbenchTileBudget(app.commandLine, () => screen.getAllDisplays())

  // Set app user model id for windows notifications
  electronApp.setAppUserModelId(DEVHUB_APP_ID)
  if (process.platform === 'win32') app.setToastActivatorCLSID(DEVHUB_TOAST_ACTIVATOR_CLSID)

  if (residentClaim && app.isPackaged && process.platform === 'win32' && process.arch === 'x64') {
    const bound = await connectWin32ResidentSeat(residentClaim, process.ppid, join(process.resourcesPath, 'helpers', 'devhub-resident-win32-x64.exe'))
    if (bound) {
      residentSeat = bound
      residentPoll = setInterval(() => {
        if (isQuitting) return
        if (!bound.isParentLive()) {
          clearInterval(residentPoll)
          residentSeat = null
          bound.dispose()
          if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && !createTray()) focusMainWindow()
          return
        }
        if (!mainWindow || mainWindow.isDestroyed()) return
        if (bound.takeQuit()) requestWindowClose('quit')
        else if (bound.takeShow()) focusMainWindow()
      }, 200)
      residentPoll.unref()
    }
  }

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedRendererRequestUrl(details.url) })
  })

  // Optimize shortcuts
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Set Content Security Policy headers
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const csp = is.dev
      ? "default-src 'self' 'unsafe-inline' 'unsafe-eval'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'"
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    })
  })

  const settings = appStore.getSettings()

  // Align the OS login item with the persisted auto-start preference. Guarded /
  // no-op on unsupported platforms (Linux) and never throws.
  reconcileAutoStartOnBoot(settings.advanced.autoStartOnBoot)

  // The main renderer also owns the initialization progress view.
  createWindow()
  let mainWindowPresented = false
  mainWindow?.once('show', () => { mainWindowPresented = true })
  metricsCollector = new MetricsCollector({
    getMainWindow: () => mainWindow,
    scannerManager
  })
  setRateLimitObserver((channel) => metricsCollector?.trackIpcChannel(channel))
  metricsCollector.start()

  // Only create tray if minimizeToTray is enabled
  if (settings.advanced.minimizeToTray && !residentSeat?.isAvailable()) {
    createTray()
  }

  // Register IPC handlers AFTER window is created
  let initialScansSettled = false
  scannerManager.setMainWindowGetter(() => mainWindow)
  const startupWindow = mainWindow
  const notificationSeat = isResidentNotificationsLaunch(process.argv, nativeMonitorMode, residentSeat !== null) ? residentSeat : null
  const notificationReceipt = residentNotificationHandoff
  residentNotificationHandoff = undefined
  registerIpcHandlers(
    appStore,
    processManager,
    toolMonitor,
    () => mainWindow,
    scannerManager,
    {
      processScanner: scannerProcessScanner,
      portScanner: scannerPortScanner,
      windowManager: scannerWindowManager,
      aiTaskTracker: scannerAITaskTracker,
      aliasManager: scannerAliasManager,
      canStartSupplementalMetrics: () => {
        if (process.platform !== 'win32') return true
        // Initial AI reconciliation still has native work after the Windows scan.
        return mainWindowPresented && initialScansSettled
      },
      metricsCollector: metricsCollector ?? undefined,
      scannerCache
    },
    closePolicy,
    notificationSeat ? async window => {
      if (window !== startupWindow || isQuitting) return null
      const receipt = residentSeat === notificationSeat && notificationSeat.isParentLive() ? notificationReceipt : undefined
      try {
        return await getUnifiedNotificationService(window).resumeResidentNotificationActivation(
          receipt, entry => scannerAITaskTracker.restoreNotificationCompletion(entry)
        )
      } catch (error) {
        console.warn('Resident notification activation failed:', error instanceof Error ? error.message : String(error))
        return null
      }
    } : undefined
  )
  startupWindow?.webContents.once('did-finish-load', () => {
    setTimeout(flushPendingProtocolUris, 250)
  })
  flushPendingProtocolUris()

  // Start background scanners without competing with the supplemental probes.
  scannerManager.startAll()
    .finally(() => { initialScansSettled = true })
    .then(() => restorePinnedPopoutsAfterScannerHydration())
    .catch((err) => {
      console.error('Failed to start background scanners or restore pinned popouts:', err)
    })

  // Auto-discover projects on first launch
  if (appStore.getProjects().length === 0 && !settings.firstLaunchDone) {
    const projectScanner = new ProjectScanner()
    mainWindow!.webContents.once('did-finish-load', () => {
      // 延迟发送，确保 React useEffect listener 已挂载
      setTimeout(() => {
        projectScanner.scanAssets({
          mode: 'common',
          scanDrives: settings.scan.scanDrives,
          scanRoots: settings.scan.scanRoots,
          excludePaths: settings.scan.excludePaths,
          maxDepth: settings.scan.maxScanDepth,
          lastScanAt: settings.scan.lastScanAt,
        }).then((report) => {
          if (report.results.length > 0 && mainWindow) {
            mainWindow.webContents.send('projects:auto-discovered', report.results)
          }
          appStore.updateSettings({
            firstLaunchDone: true,
            scan: { ...appStore.getSettings().scan, lastScanAt: report.progress.completedAt },
          })
        }).catch((err) => {
          console.error('Auto-discovery failed:', err)
          appStore.updateSettings({ firstLaunchDone: true })
        })
      }, 1000)
    })
  }

  if (settings.notification.enabled) {
    toolMonitor.start(appStore.getTools(), settings.scan.checkInterval, (tool) => {
      // ToolMonitor only knows whether any process for a tool exists. It cannot identify a task
      // generation, so publishing an OS completion notification here produces startup/probe false
      // positives. AITaskTracker is the sole task-completion notification owner.
      mainWindow?.webContents.send('tool:complete', tool)
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// Clean up on quit
let isQuitting = false
app.on('before-quit', (event) => {
  if (isQuitting) return
  if (!closePolicy.quitApproved && mainWindow && !mainWindow.isDestroyed()) {
    event.preventDefault()
    requestWindowClose('quit')
    return
  }
  isQuitting = true
  event.preventDefault()

  let parked = false
  const forceExitTimer = setTimeout(() => {
    console.error('Main process shutdown exceeded force-exit timeout')
    app.exit(parkOnQuit ? 1 : 0)
  }, MAIN_PROCESS_FORCE_EXIT_TIMEOUT_MS)
  forceExitTimer.unref?.()

  void disposeMainProcessRuntime()
    .then(({ report, killedChildren }) => {
      if (!parkOnQuit) return
      parked = killedChildren === 0 && report.failed.length === 0 && report.timedOut.length === 0 &&
        report.remainingAfter.length === 0 && parkMonitorCheck?.() === true && residentSeat?.markParked() === true
      if (!parked) console.warn('Workbench did not complete parking; keeping the native tray recovery path')
    })
    .catch((error) => {
      console.error('Main process shutdown failed:', error)
    })
    .finally(() => {
      clearTimeout(forceExitTimer)
      clearInterval(residentPoll)
      residentSeat?.dispose()
      // The native tray retains its recovery path on a nonzero workbench exit.
      app.exit(parkOnQuit && !parked ? 1 : 0)
    })
})
