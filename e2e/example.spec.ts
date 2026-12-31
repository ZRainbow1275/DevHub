import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { CommandHistoryEntry, GraphKind, StatusbarConfig, WindowTargetResolutionResult } from '@shared/schemas/r8-runtime'
import type { Project } from '@shared/types'
import type { AIWindowAlias, WindowInfo } from '@shared/types-extended'
import {
  createExactWindowTargetResolutionRequest,
  createWindowTargetResolutionRequest
} from '../src/renderer/utils/windowExactTarget'

const EMOJI_PATTERN = /\p{Extended_Pictographic}/u
const nodeRequire = createRequire(import.meta.url)
const AXE_CORE_PATH = nodeRequire.resolve('axe-core/axe.min.js')
const ELECTRON_BINARY_PATH = String(nodeRequire('electron'))
const AXE_WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] as const
const EXPECTED_RUNTIME_SINGLETON_KINDS = [
  'aiTask',
  'backgroundScannerManager',
  'port',
  'process',
  'scannerCache',
  'toolMonitor',
  'window'
] as const
const EXPECTED_DISPOSAL_ENTRIES = [
  'background-scanner-manager',
  'tool-monitor',
  'ai-task-tracker',
  'process-scanner',
  'window-manager',
  'scanner-cache',
  'process-manager',
  'ipc-handlers'
] as const
const EXPECTED_PRELOAD_TOP_LEVEL_KEYS = [
  'aiAlias',
  'aiTask',
  'dialog',
  'groups',
  'i18n',
  'logs',
  'notification',
  'port',
  'process',
  'projects',
  'r8',
  'scanner',
  'settings',
  'shell',
  'system',
  'systemProcess',
  'tags',
  'taskHistory',
  'tools',
  'topology',
  'window',
  'windowManager'
] as const
const EXPECTED_PRELOAD_METHODS = [
  'aiAlias.getAll',
  'aiTask.scan',
  'dialog.openDirectory',
  'groups.list',
  'logs.clear',
  'notification.getConfig',
  'port.getPortDetailIncremental',
  'process.start',
  'projects.openIn',
  'projects.watcher.start',
  'scanner.getStatus',
  'settings.get',
  'shell.openPath',
  'system.getDrives',
  'systemProcess.probeAccess',
  'tags.list',
  'taskHistory.list',
  'tools.getStatus',
  'topology.buildScopedFlow',
  'topology.buildScopedGraph',
  'topology.warmScope',
  'window.close',
  'windowManager.scan'
] as const
const OPTIONAL_DEV_OBS_METHODS = [
  'devObs.exportDiagnosticBundle',
  'devObs.getRuntimeMetrics',
  'devObs.getThrottleReport',
  'devObs.resetMetrics'
] as const
const FORBIDDEN_PRELOAD_PATHS = [
  'ipcRenderer',
  'invoke',
  'send',
  'on',
  'devhub.ipcRenderer',
  'scanner.emitScannerAck',
  'scanner.applyScannerChannelSeqs'
] as const

interface RuntimeRegistrySnapshotRow {
  kind: string
  instanceType: string
}

interface SecurityAuditEntry {
  timestamp: string
  ts: number
  action: string
  op: string
  target: Record<string, unknown>
  result: 'success' | 'refused' | 'error'
  outcome: string
  reason?: string
}

interface PortSecurityRestartReport {
  defaultCount: number
  reasons: string[]
  tier: string
  userEntryCount: number
}

interface DashboardRestartReport {
  itemId: string
  savedH: number
  widgetCount: number
}

interface ExternalElectronProbe {
  directory: string
  executablePath: string
  removeExecutable: boolean
  process: ChildProcess
  processIdentity: ProcessIdentity | null
}

interface ProcessIdentity {
  creationTime: string
  pid: number
}

type CleanupAction = 'already-exited' | 'app-quit' | 'app-quit-timeout' | 'broad-kill' | 'child-kill' | 'exact-fallback' | 'refused' | 'taskkill'
type CleanupIdentityMode = 'missing' | 'non-windows-pid' | 'windows-pid-creation-date'

interface CleanupTelemetry {
  actions: CleanupAction[]
  broadKillUsed: boolean
  exactFallbackUsed: boolean
  expectedIdentity: ProcessIdentity | null
  identityMode: CleanupIdentityMode
  identityVerified: boolean
  observedBefore: ProcessIdentity | null
  passed: boolean
  reason: string | null
  taskkillUsed: boolean
}

class CleanupError extends Error {
  readonly telemetry: CleanupTelemetry

  constructor(message: string, telemetry: CleanupTelemetry) {
    super(message)
    this.name = 'CleanupError'
    this.telemetry = telemetry
  }
}

interface CursorCopilotE2ESignal {
  instanceId: string
  tool: string
  phase: string
  confidence: number
  source: string
  rawTitle: string
  titleHash: string
  hwnd: number
  pid: number
  processName: string
  ts: number
}

interface CursorCopilotE2EStatus {
  checkedAt: number
  cursorTasks: number
  copilotTasks: number
  totalAiTasks: number
  phase: string
  confidence: number
  rawTitle: string | null
  titleHash: string | null
  ts: number
  signals: CursorCopilotE2ESignal[]
}

interface R8Spec05WindowDetectionReport {
  scannerRetrySuccess: boolean
  windowHwnd: number
  windowPid: number
  windowProcessName: string
  status: CursorCopilotE2EStatus
  matchingSignal: CursorCopilotE2ESignal | null
}

type ProcessTagE2EColor = 'accent' | 'info' | 'success' | 'warning' | 'gold' | 'steel' | 'error'

interface ProcessTagE2ERestore {
  color?: ProcessTagE2EColor
  pinned: boolean
  tag: string
}

interface ProcessTagRestartReport {
  cwd: string | null
  exe: string
  exportContainsLabel: boolean
  historyPointCount: number
  historyWindowMs: number
  key: string
  originalTag: ProcessTagE2ERestore | null
  pid: number
  pinned: boolean
  scanCount: number
  tag: string
}

interface DrawerRestartReport {
  contentId?: string
  open: boolean
  pinned: boolean
  size?: number
  slot: string
}

interface ProcessTreemapE2EReport {
  containerHeight: number
  containerWidth: number
  countLabel: string
  persistedMode: string | null
  scanProcessCount: number
  tileCount: number
  tileHeight: number
  tilePid: number
  tileWidth: number
  viewBoxHeight: number
  viewBoxWidth: number
}

interface RuntimeDisposalFailure {
  name: string
  reason: string
}

interface RuntimeDisposalReport {
  completedAt: number
  durationMs: number
  failed: RuntimeDisposalFailure[]
  remainingAfter: string[]
  startedAt: number
  succeeded: string[]
  timedOut: string[]
  total: number
}

interface RuntimeShutdownResult {
  killedChildren: number
  report: RuntimeDisposalReport
}

interface RuntimeMetricSample {
  ts: number
  v: number
}

interface RuntimeMetricSeries {
  items: RuntimeMetricSample[]
}

interface RuntimeIpcChannelTopEntry {
  channel: string
  rpm: number
  totalSinceBoot: number
}

interface RuntimeReactCommitEntry {
  avgActualMs: number
  commits: number
  id: string
  lastCommitTime: number | null
  lastPhase: string | null
}

interface RuntimeIpcThrottleReport {
  channels: Record<string, unknown>
}

interface RuntimeDevObsSnapshot {
  cpu5mAvg: number
  cpuNow: number
  extended: {
    scannerBackpressure: Array<{
      droppedEnvelopes: number
      kind: string
      pendingSeq: number
      queuedEnvelopes: number
      suspended: boolean
    }>
  }
  ipcRpm: {
    top: RuntimeIpcChannelTopEntry[]
  }
  mainRss: RuntimeMetricSeries
  psChildCount: number
  reactCommits: {
    top: RuntimeReactCommitEntry[]
  }
  rendererRss: RuntimeMetricSeries
}

interface RuntimeDevObsExportResult {
  bytes: number
  path: string
}

interface RuntimeDevObsApi {
  exportDiagnosticBundle: () => Promise<RuntimeDevObsExportResult>
  getRuntimeMetrics: () => Promise<RuntimeDevObsSnapshot>
  getThrottleReport: () => Promise<RuntimeIpcThrottleReport>
}

interface RuntimeDiagnosticManifest {
  artifactPath: string
  noTelemetry: boolean
  redactionsApplied: number
  sections: Array<{
    redactionCount: number
    relativePath: string
    section: string
  }>
  sectionsIncluded: string[]
}

interface RuntimeMonacoWorkerProbe {
  constructorName: string
  hasTerminate: boolean
  label: string
}

interface RuntimePreloadSurfaceSnapshot {
  hasDevObs: boolean
  topLevelKeys: string[]
  typeMap: Record<string, string>
}

interface SystemProcessDescriptor {
  name: string
  pid: number
}

type RuntimeMonitorState = 'idle' | 'thinking' | 'coding' | 'compiling' | 'validating' | 'waiting-input' | 'completed' | 'error'

interface RuntimeProgressProbeResult {
  pid: number
  steps: Array<{ monitorState: RuntimeMonitorState; task: { id: string; pid: number } }>
  taskId: string
}

interface ProjectOpenProbeResult {
  error: string | null
  ok: boolean
  target: 'vscode' | 'cursor' | 'explorer' | 'terminal'
}

interface AttachedFlowE2EReport {
  appendedNodeIds: string[]
  appendedTaskIds: Array<string | null>
  defaultTruncated: boolean
  defaultWarnings: string[]
  defaultWindowMs: number
  exportedStartsWithSequence: boolean
  filteredNodeCount: number
  realtimeAppendMs: number
  streamReasons: string[]
  window24hMs: number
}

interface AttachedTopologySpec25Report {
  ipcDepth: number
  ipcLazy: boolean
  ipcNodeCount: number
  ipcTruncatedAtDepth: number | null
  port: number
  portPid: number
  processPid: number
  windowHwnd: number
  windowTitle: string
}

interface ProcessProbeSnapshot {
  creationTime: string
  name: string
  pid: number
}

type E2ECliToolName = 'codex' | 'claude' | 'gemini' | 'cursor' | 'copilot' | 'unknown'
type E2ECliStreamName = 'stdout' | 'stderr' | 'title' | 'system'
type E2EParserStrategy = 'ndjson' | 'shim' | 'line' | 'sse'
type E2ECliPhase = 'idle' | 'thinking' | 'working' | 'validating' | 'waiting-input' | 'completed' | 'error'
type E2ECliEventType = 'start' | 'progress' | 'tool-use' | 'tool_invocation' | 'progress_pct' | 'message-out' | 'completion' | 'waiting-input' | 'phase_marker' | 'error' | 'unknown'

interface E2ECliOutputEvent {
  confidence: number
  eventType?: E2ECliEventType
  instanceId?: string
  line: string
  payload?: Record<string, unknown>
  phase: E2ECliPhase
  progress: number | null
  rawSource?: E2EParserStrategy | 'heuristic' | 'window-title'
  sessionId?: string
  stream: E2ECliStreamName
  tool: E2ECliToolName
}

interface E2ECliFeedInput {
  chunk: string
  instanceId?: string
  sessionId?: string
  strategy?: E2EParserStrategy
  stream?: E2ECliStreamName
  tool?: E2ECliToolName
}

interface E2EParseSession {
  bytesProcessed: number
  eventsEmitted: number
  instanceId: string
  lastEventAt: number | null
  sessionId: string
  startedAt: number
  strategy: E2EParserStrategy
  tool: E2ECliToolName
}

interface E2EProgressDataPoint {
  confidence: number
  instanceId: string
  message?: string
  observedAt: number
  percent: number
  source: 'cli-real' | 'heuristic' | 'fusion'
}

interface E2ECliProgressReport {
  count: number
  events: E2ECliOutputEvent[]
  latest: E2ECliOutputEvent | null
  progress: E2EProgressDataPoint | null
}

interface E2EShimManifest {
  installedAt: number
  ipcPipe: string
  realExePath: string
  shimExePath: string
  shimVersion: string
  toolName: 'codex' | 'claude' | 'gemini'
}

interface E2EShimInstallResult {
  artifactKind: 'node-script' | 'packaged-executable'
  env: Record<string, string>
  manifest: E2EShimManifest
  pathUpdated: boolean
  pipeServer: {
    error: string | null
    listening: boolean
    pipeName: string
    tool: 'codex' | 'claude' | 'gemini'
  }
  requiresPathRefresh: boolean
  shimDirectory: string
  shimManifestPath: string | null
  shimPath: string
  success: boolean
}

interface Spec01CliEventWindow {
  __r8Spec01CliCleanup?: () => void
  __r8Spec01CliEvents?: E2ECliOutputEvent[]
}

interface Spec02ShimEventWindow {
  __r8Spec02ShimCleanup?: () => void
  __r8Spec02ShimEvents?: E2ECliOutputEvent[]
}

interface Spec03ClaudeStreamWindow {
  __r8Spec03ClaudeCleanup?: () => void
  __r8Spec03ClaudeEvents?: Record<string, unknown>[]
  __r8Spec03CliCleanup?: () => void
  __r8Spec03CliEvents?: E2ECliOutputEvent[]
}

interface Spec04GeminiShimEventWindow {
  __r8Spec04GeminiShimCleanup?: () => void
  __r8Spec04GeminiShimEvents?: E2ECliOutputEvent[]
}

interface Spec04CommandProtocolWindow {
  __r8Spec04ProtocolCleanup?: () => void
  __r8Spec04ProtocolEvents?: Array<{ type: string; uri?: string }>
}

interface RuntimeTestHooks {
  buildGlobalTopologyFixtureForTests: (input: TopologyFixtureForTestsInput) => Promise<TopologyFixtureForTestsResult>
  disposeRuntimeForTests: () => Promise<RuntimeShutdownResult>
  driveAITaskProgressScenarioForTests: (options: {
    finalizeCompletedAfterMs?: number
    pid: number
    settleMs?: number
    states: RuntimeMonitorState[]
  }) => Promise<RuntimeProgressProbeResult>
  feedCliChunkForTests: (input: E2ECliFeedInput) => E2ECliOutputEvent[]
  emitTaskCompleteNotificationForTests: (options: {
    alias?: string
    durationMs?: number
    pid?: number
    taskId?: string
    toolName?: string
    windowHwnd?: number
  }) => Promise<unknown>
  getDisposalRegistryState: () => {
    lastReport: RuntimeDisposalReport | null
    remaining: string[]
  }
  listAliasesForTests: () => AIWindowAlias[]
  getScannerRegistrySnapshot: () => RuntimeRegistrySnapshotRow[]
  scanWindowsIntoCacheForTests: () => Promise<{
    count: number
    data: Array<{
      hwnd: number
      pid: number
      processName: string
      title: string
    }>
    error?: string
    success: boolean
  }>
  runPowerShellConcurrencyProbeForTests: (options?: {
    count?: number
    sampleIntervalMs?: number
    sleepMs?: number
    timeoutMs?: number
  }) => Promise<{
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
  }>
}


type P6ScopeKind = 'project' | 'process' | 'port' | 'window'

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

const SPEC24_TOPOLOGY_FIXTURE_NODE_COUNTS = [100, 500, 800] as const
const SPEC24_TOPOLOGY_FIXTURE_GRAPH_KINDS = ['network-topology', 'neural-relationship', 'flow'] as const satisfies readonly GraphKind[]
const SPEC24_TOPOLOGY_FIXTURE_CURSOR = 1_800_024
const SPEC24_TOPOLOGY_FIXTURE_BUDGET_MS = 2_500

interface LaunchAppOptions {
  enableDevObservability?: boolean
  userDataPath?: string
}

interface AxeViolationSummary {
  help: string
  id: string
  impact: string | null
  targets: string[]
}

interface AxeScanSummary {
  criticalViolations: AxeViolationSummary[]
  incompleteCount: number
  label: string
  passesCount: number
  violationCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createE2ESeedProject(): Project {
  const now = Date.now()
  return {
    id: 'devhub-e2e-project',
    name: 'devhub-e2e',
    path: process.cwd(),
    scripts: ['dev', 'build', 'test'],
    defaultScript: 'dev',
    projectType: 'pnpm',
    tags: [],
    status: 'stopped',
    createdAt: now,
    updatedAt: now
  }
}

function mergeSeededE2EConfig(existing: Record<string, unknown>): Record<string, unknown> {
  const currentSettings = isRecord(existing.settings) ? existing.settings : {}
  const currentNotification = isRecord(currentSettings.notification) ? currentSettings.notification : {}
  const seededSettings = {
    ...currentSettings,
    firstLaunchDone: true,
    notification: {
      ...currentNotification,
      enabled: false
    }
  }
  const currentProjects = Array.isArray(existing.projects) ? existing.projects : []
  const normalizedSeedPath = process.cwd().replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase()
  const hasSeedProject = currentProjects.some((project) => {
    if (!isRecord(project)) return false
    return String(project.path ?? '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase() === normalizedSeedPath
  })

  return {
    ...existing,
    projects: hasSeedProject ? currentProjects : [createE2ESeedProject(), ...currentProjects],
    settings: seededSettings
  }
}

const electronProcessIdentities = new WeakMap<ElectronApplication, ProcessIdentity | null>()

function readWindowsProcessIdentity(pid: number): ProcessIdentity | null {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return null
  try {
    const script = [
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
      `$row=Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object ProcessId,CreationDate`,
      'if ($null -eq $row) { exit 0 }',
      '$row | ConvertTo-Json -Compress'
    ].join('; ')
    const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true
    }).trim()
    if (!output) return null
    const parsed = JSON.parse(output) as { CreationDate?: string; ProcessId?: number }
    const creationTime = String(parsed.CreationDate ?? '').trim()
    const observedPid = Number(parsed.ProcessId ?? 0)
    return observedPid === pid && creationTime.length > 0
      ? { creationTime, pid: observedPid }
      : null
  } catch {
    return null
  }
}

function processIdentityMatches(expected: ProcessIdentity | null, observed: ProcessIdentity | null): boolean {
  return Boolean(
    expected
    && observed
    && expected.pid === observed.pid
    && expected.creationTime.length > 0
    && expected.creationTime === observed.creationTime
  )
}

function cleanupIdentityMode(expected: ProcessIdentity | null): CleanupIdentityMode {
  if (process.platform !== 'win32') return 'non-windows-pid'
  return expected?.creationTime ? 'windows-pid-creation-date' : 'missing'
}

function createCleanupTelemetry(input: {
  actions: CleanupAction[]
  expectedIdentity: ProcessIdentity | null
  identityVerified: boolean
  observedBefore: ProcessIdentity | null
  passed: boolean
  reason?: string | null
}): CleanupTelemetry {
  return {
    actions: input.actions,
    broadKillUsed: input.actions.includes('broad-kill'),
    exactFallbackUsed: input.actions.includes('exact-fallback'),
    expectedIdentity: input.expectedIdentity,
    identityMode: cleanupIdentityMode(input.expectedIdentity),
    identityVerified: input.identityVerified,
    observedBefore: input.observedBefore,
    passed: input.passed,
    reason: input.reason ?? null,
    taskkillUsed: input.actions.includes('taskkill')
  }
}

function verifyDestructiveIdentity(expected: ProcessIdentity | null, pid: number): {
  observed: ProcessIdentity | null
  reason: string | null
  verified: boolean
} {
  if (process.platform !== 'win32') {
    return {
      observed: expected,
      reason: null,
      verified: Number.isInteger(pid) && pid > 0
    }
  }
  if (!expected || expected.pid !== pid || expected.creationTime.length === 0) {
    return { observed: null, reason: 'missing-expected-pid-creation-date', verified: false }
  }
  const observed = readWindowsProcessIdentity(pid)
  if (!processIdentityMatches(expected, observed)) {
    return { observed, reason: 'pid-creation-date-mismatch', verified: false }
  }
  return { observed, reason: null, verified: true }
}

async function launchApp(
  options: LaunchAppOptions = {}
): Promise<{ electronApp: ElectronApplication; window: Page }> {
  const args = ['out/main/index.js']
  if (options.enableDevObservability) {
    args.push('--enable-dev-obs')
  }
  const userDataPath = options.userDataPath ?? join(test.info().outputDir, 'electron-user-data')
  mkdirSync(userDataPath, { recursive: true })
  const configPath = join(userDataPath, 'devhub-config.json')
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
      const existing = isRecord(parsed) ? parsed : {}
      writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig(existing), null, 2), 'utf8')
    } catch {
      writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig({}), null, 2), 'utf8')
    }
  } else {
    writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig({}), null, 2), 'utf8')
  }

  const electronApp = await electron.launch({
    args,
    env: {
      ...process.env,
      DEVHUB_USER_DATA_DIR: userDataPath,
      ...(options.enableDevObservability ? { ENABLE_DEV_OBS: '1' } : {})
    }
  })
  const launchedPid = electronApp.process().pid ?? 0
  electronProcessIdentities.set(electronApp, readWindowsProcessIdentity(launchedPid))

  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const windows = electronApp.windows()
    const mainWindow = windows.find((page) =>
      page.url().includes('/out/renderer/index.html')
      || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
    )

    if (mainWindow) {
      await mainWindow.waitForLoadState('domcontentloaded')
      await expect(mainWindow.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })
      if (!electronProcessIdentities.get(electronApp)) {
        // Win32_Process can lag the Electron launch event by one polling turn;
        // retry before allowing a successful cleanup telemetry record.
        electronProcessIdentities.set(electronApp, readWindowsProcessIdentity(launchedPid))
      }
      return { electronApp, window: mainWindow }
    }

    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  await closeElectronApp(electronApp)
  throw new Error('Timed out while waiting for DevHub main window')
}

async function closeElectronApp(electronApp: ElectronApplication): Promise<CleanupTelemetry> {
  const electronProcess = electronApp.process()
  const pid = electronProcess.pid ?? 0
  const expectedIdentity = electronProcessIdentities.get(electronApp) ?? readWindowsProcessIdentity(pid)
  const observedBefore = readWindowsProcessIdentity(pid)
  const identityEvidence = process.platform !== 'win32' || Boolean(expectedIdentity?.creationTime)
  const actions: CleanupAction[] = []
  const closePromise = new Promise<void>((resolve) => {
    electronApp.once('close', () => {
      resolve()
    })
  })

  const waitForClose = async (timeoutMs: number): Promise<boolean> => {
    const timeoutPromise = new Promise<false>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref?.()
    })

    return Promise.race([
      closePromise.then(() => true),
      timeoutPromise
    ])
  }

  try {
    await electronApp.evaluate(({ app }) => {
      app.quit()
    })
  } catch {
    // The main process may already be closing; fall back to Playwright cleanup below.
  }

  if (await waitForClose(8_000)) {
    actions.push('app-quit')
    return createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: identityEvidence,
      observedBefore,
      passed: identityEvidence,
      reason: identityEvidence ? null : 'missing-process-identity'
    })
  }

  if (electronProcess.exitCode !== null || electronProcess.signalCode !== null) {
    actions.push('already-exited')
    return createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: identityEvidence,
      observedBefore,
      passed: identityEvidence,
      reason: identityEvidence ? null : 'missing-process-identity'
    })
  }

  const processExitPromise = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 8_000)
    timer.unref?.()
    electronProcess.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  actions.push('app-quit-timeout')

  const guardBeforeTaskkill = verifyDestructiveIdentity(expectedIdentity, pid)
  if (!guardBeforeTaskkill.verified) {
    actions.push('refused')
    const telemetry = createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: false,
      observedBefore: guardBeforeTaskkill.observed ?? observedBefore,
      passed: false,
      reason: guardBeforeTaskkill.reason
    })
    throw new CleanupError(`Refused taskkill for Electron PID ${pid}: ${guardBeforeTaskkill.reason}`, telemetry)
  }

  actions.push('taskkill')
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      timeout: 5_000,
      windowsHide: true
    })
  } catch {
    const guardBeforeExactFallback = verifyDestructiveIdentity(expectedIdentity, pid)
    if (!guardBeforeExactFallback.verified) {
      actions.push('refused')
      const telemetry = createCleanupTelemetry({
        actions,
        expectedIdentity,
        identityVerified: false,
        observedBefore: guardBeforeExactFallback.observed ?? observedBefore,
        passed: false,
        reason: guardBeforeExactFallback.reason
      })
      throw new CleanupError(`Refused exact Electron fallback for PID ${pid}: ${guardBeforeExactFallback.reason}`, telemetry)
    }
    try {
      electronProcess.kill()
      actions.push('exact-fallback')
    } catch (error) {
      const telemetry = createCleanupTelemetry({
        actions,
        expectedIdentity,
        identityVerified: true,
        observedBefore: guardBeforeExactFallback.observed ?? observedBefore,
        passed: false,
        reason: error instanceof Error ? error.message : String(error)
      })
      throw new CleanupError(`Failed exact Electron fallback for PID ${pid}`, telemetry)
    }
  }

  if (await Promise.race([waitForClose(8_000), processExitPromise])) {
    return createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: true,
      observedBefore,
      passed: true
    })
  }

  const telemetry = createCleanupTelemetry({
    actions,
    expectedIdentity,
    identityVerified: true,
    observedBefore,
    passed: false,
    reason: 'electron-process-timeout'
  })
  throw new CleanupError('Timed out while closing Electron app process', telemetry)
}

async function readElectronMainProcessPid(electronApp: ElectronApplication): Promise<number> {
  const deadline = Date.now() + 10_000
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const pid = await electronApp.evaluate(() => process.pid)
      if (Number.isInteger(pid) && pid > 0) {
        return pid
      }
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown')
  throw new Error(`Unable to read Electron main process PID: ${message}`)
}

async function ensureAxeRuntime(page: Page): Promise<void> {
  const hasAxe = await page.evaluate(() => {
    return typeof (globalThis as unknown as { axe?: unknown }).axe === 'object'
  }).catch(() => false)
  if (!hasAxe) {
    await page.addScriptTag({ path: AXE_CORE_PATH })
  }
}

async function scanCriticalAxeViolations(page: Page, label: string): Promise<AxeScanSummary> {
  await ensureAxeRuntime(page)
  return page.evaluate(async ({ scanLabel, tags }) => {
    type AxeNode = { target: string[] }
    type AxeViolation = {
      help: string
      id: string
      impact: string | null
      nodes: AxeNode[]
    }
    type AxeResults = {
      incomplete: unknown[]
      passes: unknown[]
      violations: AxeViolation[]
    }
    const axeRuntime = (globalThis as unknown as {
      axe?: {
        run: (
          context: Document,
          options: { runOnly: { type: 'tag'; values: string[] } }
        ) => Promise<AxeResults>
      }
    }).axe
    if (!axeRuntime) throw new Error('axe runtime was not injected into Electron renderer')
    const results = await axeRuntime.run(document, { runOnly: { type: 'tag', values: tags } })
    const criticalViolations = results.violations
      .filter(violation => violation.impact === 'critical')
      .map(violation => ({
        help: violation.help,
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.flatMap(node => node.target)
      }))
    return {
      criticalViolations,
      incompleteCount: results.incomplete.length,
      label: scanLabel,
      passesCount: results.passes.length,
      violationCount: results.violations.length
    }
  }, { scanLabel: label, tags: [...AXE_WCAG_TAGS] })
}

async function resizeMainWindow(electronApp: ElectronApplication, width: number, height: number, page?: Page): Promise<void> {
  if (page) {
    await page.waitForLoadState('domcontentloaded').catch(() => undefined)
  }

  const deadline = Date.now() + 10_000
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      await electronApp.evaluate(({ BrowserWindow }, size) => {
        const mainWindow = BrowserWindow.getAllWindows().find((candidate) => {
          const url = candidate.webContents.getURL()
          return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
        }) ?? BrowserWindow.getAllWindows()[0]
        if (!mainWindow) {
          throw new Error('DevHub main BrowserWindow is not available')
        }
        mainWindow.setSize(size.width, size.height)
      }, { width, height })
      return
    } catch (error) {
      lastError = error
      const electronProcess = electronApp.process()
      if (electronProcess.exitCode !== null || electronProcess.signalCode !== null) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown')
  throw new Error(`Unable to resize DevHub main window: ${message}`)
}

async function createRealBrowserWindowWithTitle(electronApp: ElectronApplication, title: string): Promise<number> {
  return electronApp.evaluate(async ({ BrowserWindow }, windowTitle) => {
    const probeWindow = new BrowserWindow({
      width: 520,
      height: 280,
      show: true,
      title: windowTitle
    })
    const body = '<html><head><title>' + windowTitle + '</title></head><body><h1>' + windowTitle + '</h1></body></html>'
    await probeWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(body))
    probeWindow.setTitle(windowTitle)
    const registryHost = globalThis as typeof globalThis & {
      __DEVHUB_E2E_BROWSER_WINDOWS__?: Map<number, unknown>
    }
    const registry = registryHost.__DEVHUB_E2E_BROWSER_WINDOWS__ ?? new Map<number, unknown>()
    registryHost.__DEVHUB_E2E_BROWSER_WINDOWS__ = registry
    const probeId = probeWindow.id
    registry.set(probeId, probeWindow)
    probeWindow.once('closed', () => registry.delete(probeId))
    return probeId
  }, title)
}

async function closeRealBrowserWindowById(electronApp: ElectronApplication, id: number | null): Promise<void> {
  if (id === null) return
  await electronApp.evaluate(({ BrowserWindow }, windowId) => {
    const registryHost = globalThis as typeof globalThis & {
      __DEVHUB_E2E_BROWSER_WINDOWS__?: Map<number, unknown>
    }
    registryHost.__DEVHUB_E2E_BROWSER_WINDOWS__?.delete(windowId)
    const probeWindow = BrowserWindow.fromId(windowId)
    if (probeWindow && !probeWindow.isDestroyed()) {
      probeWindow.destroy()
    }
  }, id).catch(() => undefined)
}

async function closeLiveR8MonitorPopouts(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const monitorTools = new Set(['codex', 'claude', 'gemini', 'cursor', 'copilot'])
    if (Reflect.has(window.devhub.r8, 'popout')) {
      const popouts = await window.devhub.r8.popout.list()
      for (const popout of popouts) {
        if (popout.surface !== 'monitor' || popout.bridgeState === 'closed') continue
        if (typeof popout.targetId === 'string' && monitorTools.has(popout.targetId)) {
          await window.devhub.r8.monitor.closePopout(popout.windowId).catch(() => undefined)
          continue
        }
        await window.devhub.r8.popout.close(popout.windowId).catch(() => undefined)
      }
      return
    }
    for (const popout of await window.devhub.r8.monitor.listPopouts()) {
      await window.devhub.r8.monitor.closePopout(popout.windowId).catch(() => undefined)
    }
    if (typeof window.devhub.r8.monitor.close === 'function') await window.devhub.r8.monitor.close().catch(() => undefined)
  })
}

async function navigateMonitorPageToR8Ops(page: Page): Promise<void> {
  const r8OpsSurface = page.locator('[data-r8c-monitor-window="true"]')
  if (await r8OpsSurface.isVisible({ timeout: 1_000 }).catch(() => false)) return
  await expect(page.getByTestId('monitor-panel')).toBeVisible({ timeout: 15_000 })
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'r8-ops' } }))
  })
  if (!await r8OpsSurface.isVisible({ timeout: 1_000 }).catch(() => false)) {
    const r8OpsTab = page.getByTestId('monitor-tab-r8-ops')
    await expect(r8OpsTab).toBeVisible({ timeout: 15_000 })
    await r8OpsTab.click()
    await expect(r8OpsTab).toHaveAttribute('data-active', 'true')
  }
  await expect(r8OpsSurface).toBeVisible({ timeout: 15_000 })
}

async function waitForDedicatedMonitorPopout(page: Page, tool: string, layout: string): Promise<void> {
  await expect(page.locator(`[data-r8c-monitor-popout="true"][data-target="${tool}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(`[data-tool="${tool}"][data-layout="${layout}"]`)).toBeVisible({ timeout: 15_000 })
}

function startExternalElectronProbe(executableName: 'codex.exe' | 'cursor.exe' | 'Code.exe' | 'gh.exe', title: string): ExternalElectronProbe {
  const directory = join(tmpdir(), `devhub-r8c-spec05-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  mkdirSync(directory, { recursive: true })
  const executablePath = join(dirname(ELECTRON_BINARY_PATH), executableName)
  const scriptPath = join(directory, 'main.js')
  const removeExecutable = !existsSync(executablePath)
  if (removeExecutable) {
    copyFileSync(ELECTRON_BINARY_PATH, executablePath)
  }
  writeFileSync(scriptPath, [
    "const { app, BrowserWindow } = require('electron')",
    `const title = ${JSON.stringify(title)}`,
    "let win",
    "app.whenReady().then(async () => {",
    "  win = new BrowserWindow({ width: 560, height: 320, show: true, title })",
    "  const html = '<html><head><title>' + title + '</title></head><body><h1>' + title + '</h1></body></html>'",
    "  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))",
    "  win.setTitle(title)",
    "})",
    "app.on('window-all-closed', () => app.quit())",
    ''
  ].join('\n'), 'utf8')
  const child = spawn(executablePath, [scriptPath], {
    cwd: directory,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' },
    stdio: 'ignore',
    windowsHide: false
  })
  return {
    directory,
    executablePath,
    process: child,
    processIdentity: child.pid ? readWindowsProcessIdentity(child.pid) : null,
    removeExecutable
  }
}

async function resolveExternalProbeWindowPid(page: Page, title: string): Promise<number> {
  let resolvedPid = 0
  await expect.poll(async () => {
    const result = await page.evaluate(async (expectedTitle) => {
      const scan = await window.devhub.windowManager.scan(false)
      return scan.data.find(candidate => candidate.title === expectedTitle)?.pid ?? 0
    }, title)
    resolvedPid = result
    return result
  }, {
    message: `等待外部 Electron 探针窗口进入真实窗口扫描: ${title}`,
    timeout: 30_000
  }).toBeGreaterThan(0)
  return resolvedPid
}

async function waitForTrackedAiTask(page: Page, pid: number, toolType: 'codex'): Promise<string> {
  const deadline = Date.now() + 30_000
  let diagnostic: unknown = null
  while (Date.now() < deadline) {
    const result = await page.evaluate(async ({ expectedPid, expectedToolType }) => {
      const [processScan, windowScan] = await Promise.all([
        window.devhub.systemProcess.scan(),
        window.devhub.windowManager.scan(false)
      ])
      await window.devhub.aiTask.scan()
      const tasks = await window.devhub.aiTask.getAll()
      const task = tasks.find(candidate => candidate.pid === expectedPid && candidate.toolType === expectedToolType) ?? null
      const process = (processScan.data ?? []).find(candidate => candidate.pid === expectedPid) ?? null
      const matchedWindow = (windowScan.data ?? []).find(candidate => candidate.pid === expectedPid) ?? null
      return {
        diagnostic: {
          processFound: Boolean(process),
          processName: process?.name ?? null,
          taskPidsForTool: tasks.filter(candidate => candidate.toolType === expectedToolType).map(candidate => candidate.pid),
          windowFound: Boolean(matchedWindow),
          windowProcessName: matchedWindow?.processName ?? null
        },
        taskId: task?.id ?? ''
      }
    }, { expectedPid: pid, expectedToolType: toolType })
    if (result.taskId) return result.taskId
    diagnostic = result.diagnostic
    await page.waitForTimeout(1_000)
  }
  throw new Error(`AI task probe was not admitted: ${JSON.stringify(diagnostic)}`)
}

async function waitForChildProcessExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

async function removeDirectoryWithRetry(directory: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      rmSync(directory, { recursive: true, force: true })
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
}

async function removeFileWithRetry(filePath: string): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      rmSync(filePath, { force: true })
      if (!existsSync(filePath)) return
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to remove external Electron probe executable: ${filePath}`)
}

async function stopExternalElectronProbe(probe: ExternalElectronProbe | null): Promise<CleanupTelemetry> {
  if (!probe) {
    return createCleanupTelemetry({
      actions: ['already-exited'],
      expectedIdentity: null,
      identityVerified: false,
      observedBefore: null,
      passed: false,
      reason: 'missing-external-probe'
    })
  }

  const pid = probe.process.pid ?? 0
  const expectedIdentity = probe.processIdentity ?? readWindowsProcessIdentity(pid)
  probe.processIdentity = expectedIdentity
  const observedBefore = readWindowsProcessIdentity(pid)
  const actions: CleanupAction[] = []
  const refuse = (guard: ReturnType<typeof verifyDestructiveIdentity>, operation: string): never => {
    actions.push('refused')
    const telemetry = createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: false,
      observedBefore: guard.observed ?? observedBefore,
      passed: false,
      reason: guard.reason
    })
    throw new CleanupError(`Refused ${operation} for external probe PID ${pid}: ${guard.reason}`, telemetry)
  }

  if (probe.process.exitCode === null && probe.process.signalCode === null) {
    const guardBeforeChildKill = verifyDestructiveIdentity(expectedIdentity, pid)
    if (!guardBeforeChildKill.verified) refuse(guardBeforeChildKill, 'child kill')
    try {
      probe.process.kill()
      actions.push('child-kill')
    } catch {
      // A process can exit between the identity check and ChildProcess.kill.
    }
    await waitForChildProcessExit(probe.process, 2_000)
  }

  if (pid && probe.process.exitCode === null && probe.process.signalCode === null) {
    const guardBeforeTaskkill = verifyDestructiveIdentity(expectedIdentity, pid)
    if (!guardBeforeTaskkill.verified) refuse(guardBeforeTaskkill, 'taskkill')
    actions.push('taskkill')
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5_000, windowsHide: true })
      await waitForChildProcessExit(probe.process, 2_000)
    } catch {
      // The process may have exited between the bounded wait and taskkill.
      if (probe.process.exitCode === null && probe.process.signalCode === null) {
        const guardBeforeExactFallback = verifyDestructiveIdentity(expectedIdentity, pid)
        if (!guardBeforeExactFallback.verified) refuse(guardBeforeExactFallback, 'exact fallback')
        try {
          probe.process.kill()
          actions.push('exact-fallback')
          await waitForChildProcessExit(probe.process, 2_000)
        } catch (error) {
          const telemetry = createCleanupTelemetry({
            actions,
            expectedIdentity,
            identityVerified: true,
            observedBefore: guardBeforeExactFallback.observed ?? observedBefore,
            passed: false,
            reason: error instanceof Error ? error.message : String(error)
          })
          throw new CleanupError(`Failed exact fallback for external probe PID ${pid}`, telemetry)
        }
      }
    }
  }

  if (probe.process.exitCode === null && probe.process.signalCode === null) {
    const telemetry = createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: true,
      observedBefore,
      passed: false,
      reason: 'external-probe-process-timeout'
    })
    throw new CleanupError('Timed out while closing external Electron probe', telemetry)
  }

  try {
    if (probe.removeExecutable) {
      await removeFileWithRetry(probe.executablePath)
    }
    await removeDirectoryWithRetry(probe.directory)
  } catch (error) {
    const telemetry = createCleanupTelemetry({
      actions,
      expectedIdentity,
      identityVerified: true,
      observedBefore,
      passed: false,
      reason: error instanceof Error ? error.message : String(error)
    })
    throw new CleanupError(`Failed to remove external Electron probe files for PID ${pid}`, telemetry)
  }

  return createCleanupTelemetry({
    actions: actions.length > 0 ? actions : ['already-exited'],
    expectedIdentity,
    identityVerified: process.platform !== 'win32' || Boolean(expectedIdentity?.creationTime),
    observedBefore,
    passed: process.platform !== 'win32' || Boolean(expectedIdentity?.creationTime),
    reason: process.platform !== 'win32' || Boolean(expectedIdentity?.creationTime) ? null : 'missing-process-identity'
  })
}

async function listenOnEphemeralPort(): Promise<{ port: number; server: Server }> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('Unable to allocate an ephemeral TCP port for spec-25 E2E')
  }

  return { port: address.port, server }
}

async function closeServer(server: Server | null): Promise<void> {
  if (!server) return
  if (!server.listening) return

  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
}

type R8PortPopoutListener = {
  port: number
  server: Server
}

type R8PortPopoutProbe = {
  localAddress: string
  pid: number
  port: number
}

type R8PortPopoutHarness = {
  electronApp: ElectronApplication
  listeners: R8PortPopoutListener[]
  ports: R8PortPopoutProbe[]
  window: Page
}

async function listenOnEphemeralPorts(count: number): Promise<R8PortPopoutListener[]> {
  const listeners: R8PortPopoutListener[] = []
  try {
    for (let index = 0; index < count; index += 1) {
      listeners.push(await listenOnEphemeralPort())
    }
    return listeners
  } catch (error) {
    await Promise.all(listeners.map(async listener => closeServer(listener.server).catch(() => undefined)))
    throw error
  }
}

async function openPortMonitorView(window: Page): Promise<void> {
  await dismissAutoDiscoveryIfPresent(window)
  await window.evaluate(async () => {
    window.localStorage.setItem('devhub:port-view-mode', 'cards')
    window.localStorage.setItem('devhub:port-module-tour:v1', 'dismissed')
    window.localStorage.removeItem('devhub:r8b:port-popout-position-memory')
    const currentSettings = await window.devhub.settings.get()
    await window.devhub.settings.update({
      window: {
        ...currentSettings.window,
        portPopout: {
          ...currentSettings.window.portPopout,
          triggerEnabled: {
            hover: true,
            click: true,
            drag: true,
            contextMenu: true,
          },
          hoverDelayMs: 1000,
          dragThresholdPx: 8,
          syncPolicyDefault: {
            selection: true,
            filters: true,
            sort: true,
            search: true,
            theme: true,
            density: true,
            hover: false,
            scroll: false,
            direction: 'both',
          },
        },
      },
    })
  })
  await openMonitorTab(window, 'port', window.getByText('端口监控'))
  const cardsMode = window.locator('button[data-view-mode="cards"]')
  await expect(cardsMode).toBeVisible({ timeout: 15_000 })
  const isPressed = await cardsMode.getAttribute('aria-pressed')
  if (isPressed !== 'true') {
    await cardsMode.click()
    await expect(cardsMode).toHaveAttribute('aria-pressed', 'true')
  }
}

async function launchR8PortPopoutHarness(listenerCount: number): Promise<R8PortPopoutHarness> {
  const listeners = await listenOnEphemeralPorts(listenerCount)
  try {
    const listenerPorts = listeners.map(listener => listener.port)
    const launch = await launchApp()
    await resizeMainWindow(launch.electronApp, 1440, 900, launch.window)
    await launch.window.setViewportSize({ width: 1440, height: 900 })
    await openPortMonitorView(launch.window)

    await expect.poll(async () => {
      return launch.window.evaluate(async (targetPorts) => {
        const ports = await window.devhub.port.scan()
        return targetPorts.filter(targetPort => ports.some(port => port.port === targetPort)).length
      }, listenerPorts)
    }, {
      message: '等待本测试进程创建的真实监听端口进入端口视图',
      timeout: 30_000
    }).toBe(listenerCount)

    const ports = await launch.window.evaluate(async ({ targetPid, targetPorts }) => {
      const scanned = await window.devhub.port.scan()
      return targetPorts.map((targetPort) => {
        const candidates = scanned.filter(port => port.port === targetPort)
        const resolved = candidates.find(port => port.pid === targetPid)
          ?? candidates.find(port => port.localAddress.includes('127.0.0.1'))
          ?? candidates[0]
        if (!resolved) throw new Error('R8.B spec-01 未找到测试监听端口')
        return {
          localAddress: resolved.localAddress,
          pid: resolved.pid,
          port: resolved.port
        }
      })
    }, { targetPid: process.pid, targetPorts: listenerPorts })

    if (ports.length < listenerCount) {
      throw new Error(`R8.B spec-01 需要 ${listenerCount} 个真实端口卡片，当前只有 ${ports.length}`)
    }

    return {
      electronApp: launch.electronApp,
      listeners,
      ports,
      window: launch.window
    }
  } catch (error) {
    await Promise.all(listeners.map(async listener => closeServer(listener.server).catch(() => undefined)))
    throw error
  }
}

async function closeR8PortPopoutHarness(harness: R8PortPopoutHarness | null): Promise<void> {
  if (!harness) return
  await closeElectronApp(harness.electronApp).catch(() => undefined)
  await Promise.all(harness.listeners.map(async listener => closeServer(listener.server).catch(() => undefined)))
}

async function showR8PortCard(window: Page, target: R8PortPopoutProbe): Promise<Locator> {
  await window.getByRole('searchbox', { name: '搜索端口' }).fill(String(target.port))
  const card = window
    .locator(`[data-r8a-port-card="true"][data-port-number="${target.port}"][data-port-pid="${target.pid}"]`)
    .filter({ hasText: target.localAddress })
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await window.getByTestId('port-list-scroll').evaluate((container, selector) => {
    const targetCard = container.querySelector<HTMLElement>(selector)
    if (!targetCard) return
    const nextScrollTop = Math.max(0, targetCard.offsetTop - (container.clientHeight / 2) + (targetCard.clientHeight / 2))
    container.scrollTop = nextScrollTop
  }, `[data-r8a-port-card="true"][data-port-number="${target.port}"][data-port-pid="${target.pid}"]`)
  await card.evaluate((element) => {
    element.scrollIntoView({ block: 'center', inline: 'nearest' })
  })
  return card
}

async function readSecurityAuditEntries(electronApp: ElectronApplication): Promise<SecurityAuditEntry[]> {
  const userDataPath = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const auditPath = join(userDataPath, 'logs', 'security-audit.log')
  try {
    return readFileSync(auditPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SecurityAuditEntry)
  } catch {
    return []
  }
}

function writeRecoveryLifecycleMarker(userDataPath: string, bootId: string): void {
  const recoveryRoot = join(userDataPath, 'r8-recovery')
  mkdirSync(recoveryRoot, { recursive: true })
  writeFileSync(join(recoveryRoot, 'lifecycle.json'), `${JSON.stringify({
    status: 'running',
    pid: 987_654_321,
    bootId,
    updatedAt: Date.now(),
    appVersion: 'e2e-spec-34'
  }, null, 2)}\n`, 'utf8')
}

function writeDirtyRuntimeStoreMarker(userDataPath: string, markerId: string): string {
  const dirtyStorePath = join(userDataPath, 'devhub-r8-runtime.json.tmp')
  writeFileSync(dirtyStorePath, `${JSON.stringify({
    markerId,
    reason: 'R8.C spec-34 Playwright dirty store fixture',
    writtenAt: Date.now()
  })}\n`, 'utf8')
  return dirtyStorePath
}
async function dismissAutoDiscoveryIfPresent(window: Page): Promise<void> {
  await window.evaluate(() => {
    window.localStorage.setItem('devhub:process-module-tour:v1', 'dismissed')
    window.localStorage.setItem('devhub:port-module-tour:v1', 'dismissed')
    window.localStorage.setItem('devhub:window-module-tour:v1', 'dismissed')
  })
  const skipButton = window.locator('button').filter({ hasText: '跳过' }).first()
  if (await skipButton.isVisible().catch(() => false)) {
    await skipButton.click()
  }
}

function listWindowsProcessNames(names: string[]): ProcessProbeSnapshot[] {
  const script = [
    '$names = @(' + names.map((name) => "'" + name.replace(/'/g, "''") + "'").join(',') + ')',
    '@(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $base=[IO.Path]::GetFileNameWithoutExtension([string]$_.Name); $names -contains $base -or $names -contains $_.Name } | Select-Object @{Name="Id";Expression={$_.ProcessId}},@{Name="ProcessName";Expression={[IO.Path]::GetFileNameWithoutExtension([string]$_.Name)}},CreationDate) | ConvertTo-Json -Compress'
  ].join('; ')

  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
  if (!output) return []

  const parsed = JSON.parse(output) as Array<{ Id: number; ProcessName: string; CreationDate?: string }> | { Id: number; ProcessName: string; CreationDate?: string }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.map((row) => ({
    creationTime: String(row.CreationDate ?? '').trim(),
    name: row.ProcessName,
    pid: row.Id
  }))
}

function killWindowsProcessTree(expectedIdentity: ProcessIdentity | null): CleanupTelemetry {
  const pid = expectedIdentity?.pid ?? 0
  const observedBefore = readWindowsProcessIdentity(pid)
  const guard = verifyDestructiveIdentity(expectedIdentity, pid)
  if (!guard.verified) {
    return createCleanupTelemetry({
      actions: ['refused'],
      expectedIdentity,
      identityVerified: false,
      observedBefore: guard.observed ?? observedBefore,
      passed: false,
      reason: guard.reason
    })
  }
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true
    })
    return createCleanupTelemetry({
      actions: ['taskkill'],
      expectedIdentity,
      identityVerified: true,
      observedBefore,
      passed: true
    })
  } catch {
    return createCleanupTelemetry({
      actions: ['taskkill'],
      expectedIdentity,
      identityVerified: true,
      observedBefore,
      passed: false,
      reason: 'taskkill-failed'
    })
  }
}

function processDelta(before: ProcessProbeSnapshot[], after: ProcessProbeSnapshot[], name: string): ProcessProbeSnapshot[] {
  const beforePids = new Set(before.filter((row) => row.name.toLowerCase() === name.toLowerCase()).map((row) => row.pid))
  return after.filter((row) => row.name.toLowerCase() === name.toLowerCase() && !beforePids.has(row.pid))
}

async function openProjectInTargetsThroughPreload(window: Page, projectPath: string): Promise<ProjectOpenProbeResult[]> {
  return window.evaluate(async (pathToOpen) => {
    const targets = ['vscode', 'cursor', 'explorer', 'terminal'] as const
    const results: ProjectOpenProbeResult[] = []

    for (const target of targets) {
      try {
        const ok = await window.devhub.projects.openIn(pathToOpen, target)
        results.push({ error: null, ok: Boolean(ok), target })
      } catch (error) {
        results.push({
          error: error instanceof Error ? error.message : String(error),
          ok: false,
          target
        })
      }
    }

    return results
  }, projectPath)
}

async function runNodeShimPassthrough(
  shimPath: string,
  markerLine: string,
  scriptSource?: string
): Promise<{ exitCode: number | null; stderr: string; stdout: string }> {
  const env = { ...process.env, NO_COLOR: '1' }
  delete env.FORCE_COLOR
  const script = scriptSource ?? `console.log(${JSON.stringify(markerLine)})`
  const runsThroughNode = /\.(cjs|js|mjs)$/i.test(shimPath)
  const child = spawn(runsThroughNode ? process.execPath : shimPath, runsThroughNode ? [
    shimPath,
    '-e',
    script
  ] : [
    '-e',
    script
  ], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  const childProcessIdentity = child.pid
    ? readWindowsProcessIdentity(child.pid) ?? { pid: child.pid, creationTime: '' }
    : null

  let stderr = ''
  let stdout = ''
  child.stdout?.on('data', chunk => {
    stdout += String(chunk)
  })
  child.stderr?.on('data', chunk => {
    stderr += String(chunk)
  })

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!child.pid) {
        reject(new Error('Timed out while running generated DevHub shim: child PID is unavailable'))
        return
      }
      const cleanup = killWindowsProcessTree(childProcessIdentity)
      if (!cleanup.passed) {
        reject(new CleanupError('Timed out while running generated DevHub shim; cleanup was refused or failed', cleanup))
        return
      }
      reject(new Error('Timed out while running generated DevHub shim'))
    }, 15_000)
    timer.unref?.()

    child.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', exitCode => {
      clearTimeout(timer)
      resolve({ exitCode, stderr, stdout })
    })
  })
}

async function driveAIProgressProbe(
  electronApp: ElectronApplication,
  options: { finalizeCompletedAfterMs?: number; pid: number; settleMs?: number; states: RuntimeMonitorState[] }
): Promise<RuntimeProgressProbeResult> {
  return electronApp.evaluate(async (_electron, probeOptions) => {
    const hooks = (globalThis as typeof globalThis & {
      __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
    }).__DEVHUB_TEST_HOOKS__
    if (!hooks) {
      throw new Error('Runtime test hooks are not available')
    }
    return hooks.driveAITaskProgressScenarioForTests(probeOptions)
  }, options)
}

function parseProgressPct(raw: string | null): number | undefined {
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function buttonByText(window: Page, text: string) {
  return window.locator('button').filter({ hasText: text }).first()
}

type E2EMonitorTab = 'process' | 'port' | 'window' | 'ai-task' | 'topology' | 'r8-ops'

async function openMonitorTab(window: Page, tab: E2EMonitorTab, readyLocator: Locator): Promise<void> {
  await window.evaluate(() => {
    window.dispatchEvent(new Event('devhub:open-monitor'))
  })
  await expect(window.getByTestId('monitor-panel')).toBeVisible({ timeout: 15_000 })
  await window.evaluate((nextTab) => {
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: nextTab } }))
  }, tab)
  await expect(readyLocator).toBeVisible({ timeout: 15_000 })
}

function settingsDialogByContract(window: Page): Locator {
  return window.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]').first()
}

function settingsCategoryButton(dialog: Locator, label: RegExp): Locator {
  return dialog.locator('nav button').filter({ hasText: label }).first()
}

interface ThemeRuntimeSnapshot {
  density?: string
  durationTheme: string
  motionLevel?: string
  motionScale: string
  palette?: string
  radiusDefault: string
  radiusFamily?: string
  surface900: string
  theme?: string
  topologyEdgeNetwork: string
  topologyNodeLabel: string
  topologyNodeProcess: string
}

interface ThemeVisualContinuityFrame {
  bodyTextLength: number
  frame: number
  rootBackground: string
  rootPalette?: string
  rootTheme?: string
  shellArea: number
  shellDisplay: string
  shellOpacity: string
  shellVisibility: string
  surface900: string
}

async function readThemeRuntimeSnapshot(window: Page): Promise<ThemeRuntimeSnapshot> {
  return window.evaluate(() => {
    const root = document.documentElement
    const style = getComputedStyle(root)
    return {
      density: root.dataset.density,
      durationTheme: style.getPropertyValue('--duration-theme').trim(),
      motionLevel: root.dataset.motionLevel,
      motionScale: style.getPropertyValue('--motion-scale').trim(),
      palette: root.dataset.palette,
      radiusDefault: style.getPropertyValue('--radius-default').trim(),
      radiusFamily: root.dataset.radiusFamily,
      surface900: style.getPropertyValue('--surface-900').trim(),
      theme: root.dataset.theme,
      topologyEdgeNetwork: style.getPropertyValue('--topology-edge-network').trim(),
      topologyNodeLabel: style.getPropertyValue('--topology-node-label').trim(),
      topologyNodeProcess: style.getPropertyValue('--topology-node-process').trim()
    }
  })
}

async function collectThemeVisualContinuityFrames(window: Page, frameCount: number): Promise<ThemeVisualContinuityFrame[]> {
  return window.evaluate((framesToCollect) => {
    return new Promise<ThemeVisualContinuityFrame[]>((resolve) => {
      const frames: ThemeVisualContinuityFrame[] = []

      const sample = (frame: number): void => {
        const root = document.documentElement
        const rootStyle = getComputedStyle(root)
        const shell = document.querySelector<HTMLElement>('.responsive-app-shell')
        const shellRect = shell?.getBoundingClientRect()
        const shellStyle = shell ? getComputedStyle(shell) : null

        frames.push({
          bodyTextLength: (document.body.textContent ?? '').trim().length,
          frame,
          rootBackground: rootStyle.backgroundColor,
          rootPalette: root.dataset.palette,
          rootTheme: root.dataset.theme,
          shellArea: shellRect ? Math.round(shellRect.width * shellRect.height) : 0,
          shellDisplay: shellStyle?.display ?? 'missing',
          shellOpacity: shellStyle?.opacity ?? 'missing',
          shellVisibility: shellStyle?.visibility ?? 'missing',
          surface900: rootStyle.getPropertyValue('--surface-900').trim()
        })

        if (frames.length >= framesToCollect) {
          resolve(frames)
          return
        }

        requestAnimationFrame(() => sample(frame + 1))
      }

      requestAnimationFrame(() => sample(0))
    })
  }, frameCount)
}

async function resetAppearanceSettings(window: Page): Promise<void> {
  await window.evaluate(async () => {
    await window.devhub.settings.update({
      appearance: {
        theme: 'constructivism',
        layoutMode: 'auto',
        informationDensity: 'standard',
        radiusFamily: 'sharp',
        motionLevel: 'balanced',
        enableAnimations: true
      }
    })
    localStorage.setItem('devhub:layout-mode', 'auto')
    window.dispatchEvent(new CustomEvent('devhub:layout-mode-change', { detail: 'auto' }))
  })
}

async function seedAppearanceSettings(window: Page): Promise<void> {
  await window.evaluate(async () => {
    await window.devhub.settings.update({
      appearance: {
        theme: 'modern-light',
        layoutMode: 'auto',
        informationDensity: 'standard',
        radiusFamily: 'soft',
        motionLevel: 'balanced',
        enableAnimations: true
      }
    })
    localStorage.setItem('devhub:layout-mode', 'auto')
    window.dispatchEvent(new CustomEvent('devhub:layout-mode-change', { detail: 'auto' }))
  })
  await window.reload()
  await window.waitForLoadState('domcontentloaded')
}

async function getRuntimePreloadSurfaceSnapshot(window: Page): Promise<RuntimePreloadSurfaceSnapshot> {
  return window.evaluate(() => {
    function flatten(
      value: Record<string, unknown> | null | undefined,
      prefix = '',
      collector: Record<string, string> = {}
    ): Record<string, string> {
      if (!value || typeof value !== 'object') {
        return collector
      }

      for (const key of Object.keys(value).sort()) {
        const nextPath = prefix ? `${prefix}.${key}` : key
        const child = value[key]
        collector[nextPath] = typeof child

        if (child && typeof child === 'object') {
          flatten(child as Record<string, unknown>, nextPath, collector)
        }
      }

      return collector
    }

    const devhub = window.devhub as Record<string, unknown> | undefined
    return {
      hasDevObs: Boolean(devhub?.devObs),
      topLevelKeys: Object.keys(devhub ?? {})
        .filter((key) => key !== 'devObs')
        .sort(),
      typeMap: flatten(devhub)
    }
  })
}

async function assertDevObservabilityReady(window: Page, panel: Locator): Promise<void> {
  await expect.poll(async () => {
    return window.evaluate(async () => {
      const api = (window as typeof window & {
        devhub?: {
          devObs?: RuntimeDevObsApi
        }
      }).devhub?.devObs

      if (!api) {
        return null
      }

      const [snapshot, throttleReport] = await Promise.all([
        api.getRuntimeMetrics(),
        api.getThrottleReport()
      ])

      return {
        backpressureRows: snapshot.extended.scannerBackpressure.length,
        cpuReady: Number.isFinite(snapshot.cpuNow) && Number.isFinite(snapshot.cpu5mAvg),
        ipcChannels: Object.keys(throttleReport.channels).length,
        ipcTop: snapshot.ipcRpm.top.length,
        mainSamples: snapshot.mainRss.items.length,
        psChildCountReady: Number.isFinite(snapshot.psChildCount),
        rendererSamples: snapshot.rendererRss.items.length
      }
    })
  }, {
    message: '等待 DevObservabilityPanel 完成首次真实采样',
    timeout: 15000
  }).toMatchObject({
    cpuReady: true,
    ipcChannels: expect.any(Number),
    ipcTop: expect.any(Number),
    mainSamples: expect.any(Number),
    psChildCountReady: true,
    rendererSamples: expect.any(Number)
  })

  await expect.poll(async () => {
    const apiReady = await window.evaluate(async () => {
      const api = (window as typeof window & {
        devhub?: {
          devObs?: RuntimeDevObsApi
        }
      }).devhub?.devObs

      if (!api) {
        return false
      }

      const snapshot = await api.getRuntimeMetrics()
      return (
        snapshot.ipcRpm.top.length >= 1
        && snapshot.mainRss.items.length >= 1
        && snapshot.rendererRss.items.length >= 1
      )
    })

    const reactCommitsText = await panel.getByTestId('metric-react-commits').innerText()
    const hasReactCommitRows = !reactCommitsText.includes('暂无 React commit 采样')

    return apiReady && hasReactCommitRows
  }, {
    message: '等待 6 项核心指标进入非空状态',
    timeout: 15000
  }).toBe(true)
}

function getPreferredSystemProcessDescriptors(): SystemProcessDescriptor[] {
  const stdout = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; `
      + `Get-CimInstance Win32_Process `
      + `| Select-Object ProcessId,Name `
      + `| ConvertTo-Json -Compress`
    ],
    {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024
    }
  )

  const raw = JSON.parse(stdout) as Array<{ Name?: string; ProcessId?: number }> | { Name?: string; ProcessId?: number } | null
  const rows = Array.isArray(raw) ? raw : raw ? [raw] : []
  const preferredNames = [
    'lsass.exe',
    'winlogon.exe',
    'csrss.exe'
  ]

  const normalizedRows = rows
    .map((row) => ({
      name: String(row.Name ?? ''),
      pid: Number(row.ProcessId ?? 0)
    }))
    .filter((row) => row.name && Number.isInteger(row.pid) && row.pid > 0)

  const preferred: SystemProcessDescriptor[] = []
  for (const preferredName of preferredNames) {
    const match = normalizedRows.find((row) => row.name.toLowerCase() === preferredName)
    if (match) {
      preferred.push(match)
    }
  }

  return preferred
}

test.describe('DevHub E2E Tests', () => {
  test('应用应该正常启动并显示主窗口', async () => {
    const { electronApp, window } = await launchApp()
    try {
      await expect(buttonByText(window, '日志')).toBeVisible({ timeout: 15000 })
      await expect(buttonByText(window, '监控')).toBeVisible()
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('P1.1 脚本下拉菜单通过 Portal 渲染且可键盘关闭', async () => {
    const { electronApp, window } = await launchApp()
    try {
      const trigger = window.getByTestId('script-selector-trigger').first()
      await expect(trigger).toBeVisible({ timeout: 15000 })
      await trigger.click()

      const menu = window.getByTestId('script-selector-menu')
      await expect(menu).toBeVisible({ timeout: 5000 })
      await expect.poll(async () => menu.getByTestId('script-selector-option').count(), {
        message: '等待脚本下拉菜单渲染多个真实脚本选项',
        timeout: 5000
      }).toBeGreaterThan(1)

      const geometry = await menu.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const style = window.getComputedStyle(element)
        return {
          bottom: rect.bottom,
          left: rect.left,
          parentIsBody: element.parentElement === document.body,
          position: style.position,
          right: rect.right,
          top: rect.top,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
          zIndex: Number(style.zIndex)
        }
      })

      expect(geometry.parentIsBody).toBe(true)
      expect(geometry.position).toBe('fixed')
      expect(geometry.zIndex).toBeGreaterThanOrEqual(1000)
      expect(geometry.left).toBeGreaterThanOrEqual(0)
      expect(geometry.top).toBeGreaterThanOrEqual(0)
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth)
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight)

      await menu.getByTestId('script-selector-option').first().focus()
      await window.keyboard.press('Escape')
      await expect(menu).toBeHidden({ timeout: 5000 })
      await expect(trigger).toBeFocused()
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('P1.2-a 项目列表密度可从设置切换并同步虚拟行高', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    try {
      await dismissAutoDiscoveryIfPresent(window)

      const projectList = window.getByTestId('project-list-scroll')
      await expect(projectList).toBeVisible({ timeout: 15000 })
      await expect.poll(async () => projectList.getAttribute('data-estimated-row-height'), {
        message: '等待项目列表虚拟化容器暴露真实行高',
        timeout: 5000
      }).not.toBeNull()

      const projectCount = await window.evaluate(() => {
        const api = (window as typeof window & {
          devhub?: {
            projects?: {
              list?: () => Promise<unknown[]>
            }
          }
        }).devhub

        return api?.projects?.list?.().then((projects) => projects.length) ?? Promise.resolve(0)
      })
      expect(projectCount).toBeGreaterThanOrEqual(0)

      await window.getByTestId('sidebar-settings-button').click()
      await expect(settingsDialogByContract(window)).toBeVisible({ timeout: 5000 })

      const densitySelect = window.getByLabel('信息密度')
      await expect(densitySelect).toBeVisible({ timeout: 5000 })

      await densitySelect.selectOption('compact')
      await expect.poll(async () => window.evaluate(() => document.documentElement.dataset.density), {
        message: '等待 compact 信息密度写入 html dataset',
        timeout: 5000
      }).toBe('compact')
      await expect(projectList).toHaveAttribute('data-density', 'compact')
      await expect(projectList).toHaveAttribute('data-estimated-row-height', '64')

      await densitySelect.selectOption('comfortable')
      await expect.poll(async () => window.evaluate(() => document.documentElement.dataset.density), {
        message: '等待 comfortable 信息密度写入 html dataset',
        timeout: 5000
      }).toBe('comfortable')
      await expect(projectList).toHaveAttribute('data-density', 'comfortable')
      await expect(projectList).toHaveAttribute('data-estimated-row-height', '168')

      const savedDensity = await window.evaluate(async () => {
        const settings = await window.devhub.settings.get()
        return settings.appearance.informationDensity
      })
      expect(savedDensity).toBe('comfortable')

      await window.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(settingsDialogByContract(window)).toBeHidden({ timeout: 5000 })
      await expect(projectList).toBeVisible()
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('P1.2-b 项目打开入口可真实调用 VS Code Cursor 资源管理器和终端', async () => {
    test.setTimeout(120_000)
    const { electronApp, window } = await launchApp()
    const processNames = ['Code', 'Cursor', 'powershell']
    const before = listWindowsProcessNames(processNames)
    let after: ProcessProbeSnapshot[] = []
    let processCleanupFailure: CleanupError | null = null

    try {
      await dismissAutoDiscoveryIfPresent(window)

      const projectPath = process.cwd()
      const results = await openProjectInTargetsThroughPreload(window, projectPath)
      expect(results).toEqual([
        { error: null, ok: true, target: 'vscode' },
        { error: null, ok: true, target: 'cursor' },
        { error: null, ok: true, target: 'explorer' },
        { error: null, ok: true, target: 'terminal' }
      ])

      await expect.poll(() => {
        after = listWindowsProcessNames(processNames)
        return processDelta(before, after, 'powershell').length
      }, {
        message: '等待真实终端入口打开新的 PowerShell 进程',
        timeout: 15000
      }).toBeGreaterThan(0)

      after = listWindowsProcessNames(processNames)
      const codeSeen = after.some((row) => row.name.toLowerCase() === 'code')
      const cursorSeen = after.some((row) => row.name.toLowerCase() === 'cursor')
      expect(codeSeen, 'VS Code 入口应打开或复用真实 Code.exe 进程').toBe(true)
      expect(cursorSeen, 'Cursor 入口应打开或复用真实 Cursor.exe 进程').toBe(true)
    } finally {
      after = listWindowsProcessNames(processNames)
      for (const row of [...processDelta(before, after, 'powershell'), ...processDelta(before, after, 'Code'), ...processDelta(before, after, 'Cursor')]) {
        const cleanup = killWindowsProcessTree({ pid: row.pid, creationTime: row.creationTime })
        if (!cleanup.passed) {
          processCleanupFailure = new CleanupError(`Refused external process cleanup for PID ${row.pid}`, cleanup)
          break
        }
      }
      await closeElectronApp(electronApp)
      expect(processCleanupFailure, processCleanupFailure?.message ?? 'external process cleanup passed').toBeNull()
    }
  })

  test('R8.C spec-01 packaged CLI parser emits real stream and progress through preload', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()
    const instanceId = `r8c-spec01-${Date.now()}`

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate((id) => {
        const host = window as typeof window & Spec01CliEventWindow
        host.__r8Spec01CliCleanup?.()
        host.__r8Spec01CliEvents = []
        host.__r8Spec01CliCleanup = window.devhub.r8.cli.onEvent((event) => {
          if (event.instanceId === id) {
            host.__r8Spec01CliEvents?.push(event)
          }
        })
      }, instanceId)

      const feedReport = await electronApp.evaluate((_electron, id) => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        if (!hooks) {
          throw new Error('Runtime test hooks are not available for R8.C spec-01')
        }
        const progressEvents = hooks.feedCliChunkForTests({
          chunk: JSON.stringify({
            type: 'assistant',
            message: {
              id: 'msg-r8c-spec01-e2e',
              role: 'assistant',
              model: 'claude-sonnet-4',
              content: [{ type: 'text', text: 'Step 2/4 running validation' }],
              usage: { input_tokens: 60, output_tokens: 20 }
            }
          }),
          instanceId: id,
          strategy: 'ndjson',
          stream: 'stdout',
          tool: 'claude'
        })
        return {
          eventTypes: progressEvents.map(event => event.eventType),
          rawSources: progressEvents.map(event => event.rawSource),
          total: progressEvents.length
        }
      }, instanceId)

      expect(feedReport).toMatchObject({
        eventTypes: ['progress_pct'],
        rawSources: ['ndjson'],
        total: 1
      })

      await expect.poll(async () => window.evaluate((id) => {
        const host = window as typeof window & Spec01CliEventWindow
        return (host.__r8Spec01CliEvents ?? []).filter(event => event.instanceId === id).length
      }, instanceId), {
        message: '等待 packaged Electron renderer 通过 preload 收到 cli:event-stream',
        timeout: 10_000
      }).toBeGreaterThanOrEqual(1)

      const streamedEvents = await window.evaluate((id) => {
        const host = window as typeof window & Spec01CliEventWindow
        return (host.__r8Spec01CliEvents ?? []).filter(event => event.instanceId === id)
      }, instanceId)
      expect(streamedEvents.map(event => event.eventType)).toEqual(['progress_pct'])
      expect(streamedEvents.every(event => event.tool === 'claude' && event.rawSource === 'ndjson')).toBe(true)

      const progressReport = await window.evaluate(async (id): Promise<E2ECliProgressReport> => {
        const report = await window.devhub.r8.cli.getProgress({ instanceId: id, limit: 20, tool: 'claude' })
        return {
          count: report.count,
          events: report.events.filter(event => event.instanceId === id),
          latest: report.latest?.instanceId === id ? report.latest : null,
          progress: report.progress
        }
      }, instanceId)
      expect(progressReport.events.map(event => event.eventType)).toEqual(['progress_pct'])
      expect(progressReport.latest?.eventType).toBe('progress_pct')
      expect(progressReport.progress?.confidence).toBe(0.7)
      expect(progressReport.progress?.instanceId).toBe(instanceId)
      expect(progressReport.progress?.percent).toBeCloseTo(0.2, 5)
      expect(progressReport.progress?.source).toBe('cli-real')

      const sessions = await window.evaluate(async (id): Promise<E2EParseSession[]> => {
        const allSessions = await window.devhub.r8.cli.getSessions()
        return allSessions.filter(session => session.instanceId === id)
      }, instanceId)
      expect(sessions).toHaveLength(1)
      expect(sessions[0]).toMatchObject({
        eventsEmitted: 1,
        instanceId,
        strategy: 'ndjson',
        tool: 'claude'
      })
    } finally {
      await window.evaluate(() => {
        const host = window as typeof window & Spec01CliEventWindow
        host.__r8Spec01CliCleanup?.()
        delete host.__r8Spec01CliCleanup
        delete host.__r8Spec01CliEvents
      }).catch(() => undefined)
      await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        await hooks?.disposeRuntimeForTests()
      }).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-03 Claude stream-json lifecycle reaches preload stream and cost summary', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()
    const instanceId = `r8c-spec03-${Date.now()}`

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate((id) => {
        const host = window as typeof window & Spec03ClaudeStreamWindow
        host.__r8Spec03ClaudeCleanup?.()
        host.__r8Spec03CliCleanup?.()
        host.__r8Spec03ClaudeEvents = []
        host.__r8Spec03CliEvents = []
        host.__r8Spec03ClaudeCleanup = window.devhub.r8.ai.onClaudeStreamEvent((payload) => {
          const event = payload as unknown as Record<string, unknown>
          if (event.type === 'system' || event.type === 'assistant' || event.type === 'result') {
            host.__r8Spec03ClaudeEvents?.push(event)
          }
        })
        host.__r8Spec03CliCleanup = window.devhub.r8.cli.onEvent((event) => {
          if (event.instanceId === id) {
            host.__r8Spec03CliEvents?.push(event)
          }
        })
      }, instanceId)

      const feedReport = await electronApp.evaluate((_electron, id) => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        if (!hooks) {
          throw new Error('Runtime test hooks are not available for R8.C spec-03')
        }
        const lines = [
          {
            type: 'system',
            subtype: 'init',
            cwd: process.cwd(),
            session_id: `${id}-session`,
            tools: ['Read'],
            model: 'claude-sonnet-4'
          },
          {
            type: 'assistant',
            message: {
              id: `${id}-message`,
              role: 'assistant',
              model: 'claude-sonnet-4',
              content: [{ type: 'tool_use', id: `${id}-tool`, name: 'Read', input: { file_path: 'README.md' } }],
              usage: { input_tokens: 10, output_tokens: 2 }
            },
            parent_tool_use_id: null
          },
          {
            type: 'result',
            subtype: 'success',
            is_error: false,
            duration_ms: 1200,
            total_cost_usd: 0.001,
            usage: { input_tokens: 10, output_tokens: 2 },
            result: 'done'
          }
        ]
        const events = lines.flatMap((line) => hooks.feedCliChunkForTests({
          chunk: JSON.stringify(line),
          instanceId: id,
          sessionId: `${id}-session`,
          strategy: 'ndjson',
          stream: 'stdout',
          tool: 'claude'
        }))
        return {
          eventTypes: events.map(event => event.eventType),
          rawSources: events.map(event => event.rawSource),
          total: events.length
        }
      }, instanceId)

      expect(feedReport).toMatchObject({
        eventTypes: ['phase_marker', 'tool_invocation', 'completion'],
        rawSources: ['ndjson', 'ndjson', 'ndjson'],
        total: 3
      })

      await expect.poll(async () => window.evaluate((id) => {
        const host = window as typeof window & Spec03ClaudeStreamWindow
        return {
          claude: (host.__r8Spec03ClaudeEvents ?? []).length,
          cli: (host.__r8Spec03CliEvents ?? []).filter(event => event.instanceId === id).length
        }
      }, instanceId), {
        message: '等待 packaged Electron renderer 收到 Claude stream-json 和 cli:event-stream',
        timeout: 10_000
      }).toMatchObject({ claude: 3, cli: 3 })

      const streamTypes = await window.evaluate(() => {
        const host = window as typeof window & Spec03ClaudeStreamWindow
        return (host.__r8Spec03ClaudeEvents ?? []).map(event => ({
          schemaVersion: event.schemaVersion,
          type: event.type
        }))
      })
      expect(streamTypes).toEqual([
        { schemaVersion: 1, type: 'system' },
        { schemaVersion: 1, type: 'assistant' },
        { schemaVersion: 1, type: 'result' }
      ])

      const progressReport = await window.evaluate(async (id): Promise<E2ECliProgressReport> => {
        const report = await window.devhub.r8.cli.getProgress({ instanceId: id, limit: 20, tool: 'claude' })
        return {
          count: report.count,
          events: report.events.filter(event => event.instanceId === id),
          latest: report.latest?.instanceId === id ? report.latest : null,
          progress: report.progress
        }
      }, instanceId)
      expect(progressReport.events.map(event => event.eventType)).toEqual(['phase_marker', 'tool_invocation', 'completion'])
      expect(progressReport.latest?.eventType).toBe('completion')
      expect(progressReport.events[1].payload?.tool).toBe('Read')

      const costSummary = await window.evaluate(async (id) => window.devhub.r8.ai.claudeCostSummary(id), instanceId)
      expect(costSummary).toEqual({
        durationMs: 1200,
        totalCostUsd: 0.001,
        totalInputTokens: 10,
        totalOutputTokens: 2
      })
    } finally {
      await window.evaluate(() => {
        const host = window as typeof window & Spec03ClaudeStreamWindow
        host.__r8Spec03ClaudeCleanup?.()
        host.__r8Spec03CliCleanup?.()
        delete host.__r8Spec03ClaudeCleanup
        delete host.__r8Spec03ClaudeEvents
        delete host.__r8Spec03CliCleanup
        delete host.__r8Spec03CliEvents
      }).catch(() => undefined)
      await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        await hooks?.disposeRuntimeForTests()
      }).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-02 packaged Codex shim transparently passes marker stdout into parser stream', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    const markerLine = 'DEVHUB::MARKER::v=1::PHASE=coding'
    let previousOverridePath: string | null = null

    try {
      await dismissAutoDiscoveryIfPresent(window)
      previousOverridePath = await window.evaluate(async () => {
        const state = await window.devhub.r8.cli.detectAll({ force: true })
        const codex = state.results.find(result => result.tool === 'codex')
        return codex?.detectStrategy === 'user-override' && codex.path ? codex.path : null
      })
      await window.evaluate(async (nodePath) => {
        await window.devhub.r8.cli.setToolOverride('codex', nodePath, 'e2e-shim')
        const host = window as typeof window & Spec02ShimEventWindow
        host.__r8Spec02ShimCleanup?.()
        host.__r8Spec02ShimEvents = []
        host.__r8Spec02ShimCleanup = window.devhub.r8.cli.onEvent((event) => {
          if (event.tool === 'codex') {
            host.__r8Spec02ShimEvents?.push(event)
          }
        })
      }, process.execPath)

      const installed = await window.evaluate(async (): Promise<E2EShimInstallResult> => {
        const response = await window.devhub.r8.cli.installShim('codex', 'e2e-shim')
        return response as E2EShimInstallResult
      })
      expect(installed.success).toBe(true)
      expect(installed.manifest.realExePath).toBe(process.execPath)
      expect(installed.pipeServer).toMatchObject({ error: null, listening: true, tool: 'codex' })
      expect(existsSync(installed.shimPath)).toBe(true)
      expect(installed.artifactKind).toBe('packaged-executable')
      expect(installed.shimPath.toLowerCase()).toMatch(process.platform === 'win32' ? /codex\.exe$/ : /codex$/)
      expect(installed.shimManifestPath).toBe(`${installed.shimPath}.json`)
      expect(existsSync(installed.shimManifestPath as string)).toBe(true)

      const passthrough = await runNodeShimPassthrough(installed.shimPath, markerLine)
      expect(passthrough.exitCode).toBe(0)
      expect(passthrough.stderr).toBe('')
      expect(passthrough.stdout).toContain(markerLine)

      await expect.poll(async () => window.evaluate((line) => {
        const host = window as typeof window & Spec02ShimEventWindow
        return (host.__r8Spec02ShimEvents ?? []).some(event => event.rawSource === 'shim' && event.line === line && event.eventType === 'phase_marker')
      }, markerLine), {
        message: '等待 generated shim 通过命名管道进入 CodexParser 并转发 cli:event-stream',
        timeout: 10_000
      }).toBe(true)

      const report = await window.evaluate(async (line) => {
        const host = window as typeof window & Spec02ShimEventWindow
        const matching = (host.__r8Spec02ShimEvents ?? []).filter(event => event.rawSource === 'shim' && event.line === line)
        const status = await window.devhub.r8.cli.shimStatus()
        return {
          events: matching,
          manifest: status.codex
        }
      }, markerLine)

      expect(report.events.some(event => event.phase === 'working' && event.payload?.field === 'PHASE' && event.payload?.phase === 'coding')).toBe(true)
      expect(report.manifest).toMatchObject({
        realExePath: process.execPath,
        shimExePath: installed.shimPath,
        toolName: 'codex'
      })
    } finally {
      await window.evaluate(async (path) => {
        const host = window as typeof window & Spec02ShimEventWindow
        host.__r8Spec02ShimCleanup?.()
        delete host.__r8Spec02ShimCleanup
        delete host.__r8Spec02ShimEvents
        await window.devhub.r8.cli.uninstallShim('codex', 'e2e-restore').catch(() => undefined)
        if (path) {
          await window.devhub.r8.cli.setToolOverride('codex', path, 'e2e-restore')
          return
        }
        await window.devhub.r8.cli.clearToolOverride('codex', 'e2e-restore')
      }, previousOverridePath).catch(() => undefined)
      await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        await hooks?.disposeRuntimeForTests()
      }).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-04 packaged Gemini shim captures stdout parsing and env injection', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    let previousOverridePath: string | null = null
    const scriptSource = [
      'setTimeout(() => {',
      'console.log("Thinking...")',
      'console.log("Running tool: read_file")',
      'console.log(`${process.env.GEMINI_OUTPUT_FORMAT}:${process.env.DEVHUB_SHIM_MARKER_PROTOCOL}`)',
      '}, 250)'
    ].join(';')

    try {
      await dismissAutoDiscoveryIfPresent(window)
      previousOverridePath = await window.evaluate(async () => {
        const state = await window.devhub.r8.cli.detectAll({ force: true })
        const gemini = state.results.find(result => result.tool === 'gemini')
        return gemini?.detectStrategy === 'user-override' && gemini.path ? gemini.path : null
      })
      await window.evaluate(async (nodePath) => {
        await window.devhub.r8.cli.setToolOverride('gemini', nodePath, 'e2e-shim')
        const host = window as typeof window & Spec04GeminiShimEventWindow
        host.__r8Spec04GeminiShimCleanup?.()
        host.__r8Spec04GeminiShimEvents = []
        host.__r8Spec04GeminiShimCleanup = window.devhub.r8.cli.onEvent((event) => {
          if (event.tool === 'gemini') {
            host.__r8Spec04GeminiShimEvents?.push(event)
          }
        })
      }, process.execPath)

      const installed = await window.evaluate(async (): Promise<E2EShimInstallResult> => {
        const response = await window.devhub.r8.cli.installShim('gemini', 'e2e-shim')
        return response as E2EShimInstallResult
      })
      expect(installed.success).toBe(true)
      expect(installed.manifest.realExePath).toBe(process.execPath)
      expect(installed.pipeServer).toMatchObject({ error: null, listening: true, tool: 'gemini' })
      expect(existsSync(installed.shimPath)).toBe(true)

      const passthrough = await runNodeShimPassthrough(installed.shimPath, 'Thinking...', scriptSource)
      expect(passthrough.exitCode).toBe(0)
      expect(passthrough.stderr).toBe('')
      expect(passthrough.stdout).toContain('Thinking...')
      expect(passthrough.stdout).toContain('Running tool: read_file')
      expect(passthrough.stdout).toContain('json:v1')

      await expect.poll(async () => window.evaluate(() => {
        const host = window as typeof window & Spec04GeminiShimEventWindow
        const events = host.__r8Spec04GeminiShimEvents ?? []
        return {
          envLine: events.some(event => event.rawSource === 'line' && event.line.includes('json:v1') && event.eventType === 'message-out'),
          thinking: events.some(event => event.rawSource === 'line' && event.line.includes('Thinking...') && event.eventType === 'progress'),
          toolCall: events.some(event => event.rawSource === 'line' && event.line.includes('Running tool: read_file') && event.eventType === 'tool-use')
        }
      }), {
        message: '等待 generated gemini shim 通过命名管道进入 GeminiParser 并转发 cli:event-stream',
        timeout: 10_000
      }).toMatchObject({ envLine: true, thinking: true, toolCall: true })

      const report = await window.evaluate(async () => {
        const host = window as typeof window & Spec04GeminiShimEventWindow
        const status = await window.devhub.r8.cli.shimStatus()
        return {
          events: host.__r8Spec04GeminiShimEvents ?? [],
          manifest: status.gemini
        }
      })

      expect(report.events.some(event => event.line.includes('Thinking...') && event.phase === 'thinking')).toBe(true)
      expect(report.events.some(event => event.line.includes('Running tool: read_file') && event.eventType === 'tool-use')).toBe(true)
      expect(report.manifest).toMatchObject({
        realExePath: process.execPath,
        shimExePath: installed.shimPath,
        toolName: 'gemini'
      })
    } finally {
      await window.evaluate(async (path) => {
        const host = window as typeof window & Spec04GeminiShimEventWindow
        host.__r8Spec04GeminiShimCleanup?.()
        delete host.__r8Spec04GeminiShimCleanup
        delete host.__r8Spec04GeminiShimEvents
        await window.devhub.r8.cli.uninstallShim('gemini', 'e2e-restore').catch(() => undefined)
        if (path) {
          await window.devhub.r8.cli.setToolOverride('gemini', path, 'e2e-restore')
          return
        }
        await window.devhub.r8.cli.clearToolOverride('gemini', 'e2e-restore')
      }, previousOverridePath).catch(() => undefined)
      await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        await hooks?.disposeRuntimeForTests()
      }).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-20 packaged DAG orchestrator builds layers exports and readiness through real IPC', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    try {
      await dismissAutoDiscoveryIfPresent(window)
      const report = await window.evaluate(async () => {
        const sessionId = `e2e-dag-${Date.now()}`
        const snapshot = await window.devhub.r8.dag.build({
          sessionId,
          nodes: [
            { id: 'A', dependencyIds: [], priority: 90, parallelGroup: null, parallelGroupMax: null, estimatedDurationMs: 1000 },
            { id: 'B', dependencyIds: ['A'], priority: 70, parallelGroup: 'frontend', parallelGroupMax: 2, estimatedDurationMs: 1500 },
            { id: 'C', dependencyIds: ['A'], priority: 60, parallelGroup: 'frontend', parallelGroupMax: 2, estimatedDurationMs: 500 },
            { id: 'D', dependencyIds: ['B', 'C'], priority: 50, parallelGroup: null, parallelGroupMax: null, estimatedDurationMs: 250 }
          ]
        }) as { hash?: string; layers: string[][]; ready: string[]; sessionId: string; totalLayers: number }
        const secondLayer = await window.devhub.r8.dag.layer(sessionId, 1)
        const exported = await window.devhub.r8.dag.export(sessionId, 'mermaid')
        const readyB = await window.devhub.r8.dag.checkReady({ sessionId, taskId: 'B', completedIds: ['A'] }) as { ready: boolean; blockers: string[] }
        const readyD = await window.devhub.r8.dag.checkReady({ sessionId, taskId: 'D', completedIds: ['A', 'B'] }) as { ready: boolean; blockers: string[] }
        const cycle = await window.devhub.r8.dag.detectCycle({
          nodes: [
            { id: 'X', dependencyIds: ['Y'] },
            { id: 'Y', dependencyIds: ['X'] }
          ]
        })
        return {
          cycle,
          exported,
          readyB,
          readyD,
          secondLayer,
          snapshot
        }
      })

      expect(report.snapshot.sessionId).toMatch(/^e2e-dag-/)
      expect(report.snapshot.hash).toBeTruthy()
      expect(report.snapshot.layers).toEqual([['A'], ['B', 'C'], ['D']])
      expect(report.snapshot.ready).toEqual(['A'])
      expect(report.snapshot.totalLayers).toBe(3)
      expect(report.secondLayer).toEqual({ taskIds: ['B', 'C'] })
      expect(report.exported).toMatchObject({ format: 'mermaid', mimeType: 'text/vnd.mermaid', sessionId: report.snapshot.sessionId })
      expect(report.exported.content).toContain('graph TD')
      expect(report.exported.content).toContain('A --> B')
      expect(report.readyB).toMatchObject({ ready: true, blockers: [] })
      expect(report.readyD.ready).toBe(false)
      expect(report.readyD.blockers).toEqual(['C'])
      expect(report.cycle.hasCycle).toBe(true)
      expect(report.cycle.cyclePaths?.flat()).toEqual(expect.arrayContaining(['X', 'Y']))
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-19 inject targets covers first-time whitelist drawer and countdown cancel fixture', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    const taskId = `spec19-${Date.now()}`
    const targetAlias = `codex-${taskId}`

    try {
      await resizeMainWindow(electronApp, 1440, 900, window)
      await window.setViewportSize({ width: 1440, height: 900 })
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async ({ cwd, taskId }) => {
        await window.devhub.r8.csv.enqueueRow({
          id: taskId,
          group: 'r8c-spec19-e2e',
          tool: 'codex',
          prompt: 'R8.C spec-19 verifies real renderer inject target controls',
          cwd,
          dry_run: true
        })
        await window.devhub.r8.inject.configureCountdown({
          defaultMs: 3_000,
          confirmedBy: 'e2e-spec19'
        })
        window.dispatchEvent(new Event('devhub:open-monitor'))
      }, { cwd: process.cwd(), taskId })

      await navigateMonitorPageToR8Ops(window)

      const firstTimeResult = await window.evaluate(async (alias) => {
        const result = await window.devhub.r8.inject.resolveTarget({
          selector: 'alias',
          aliasOrId: alias,
          scenario: 'manual-template'
        })
        return result as { ok: boolean; whitelistGate: string; countdownMs: number; target: { resolvedAlias: string | null } | null }
      }, targetAlias)
      expect(firstTimeResult).toMatchObject({
        ok: false,
        whitelistGate: 'first-time-needed',
        target: { resolvedAlias: targetAlias }
      })
      expect(firstTimeResult.countdownMs).toBeGreaterThan(0)

      const firstTimeModal = window.getByTestId('inject-first-time-modal')
      await expect(firstTimeModal).toBeVisible({ timeout: 15_000 })
      await firstTimeModal.getByTestId('inject-first-time-duration-24h').check()
      await firstTimeModal.getByTestId('inject-first-time-scope-instance').check()
      await firstTimeModal.getByTestId('inject-first-time-confirm').click()
      await expect(firstTimeModal).toBeHidden({ timeout: 15_000 })

      await expect.poll(async () => window.evaluate(async (alias) => {
        const entries = await window.devhub.r8.inject.whitelist({ scope: 'instance' }) as Array<{ pattern: string; scope: string; duration?: string; enabled?: boolean }>
        return entries.some(entry => entry.pattern === alias && entry.scope === 'instance' && entry.duration === '24h' && entry.enabled !== false)
      }, targetAlias), {
        message: 'waiting for first-time modal to persist a real whitelist entry',
        timeout: 15_000
      }).toBe(true)

      await window.getByTestId('open-inject-whitelist-drawer').scrollIntoViewIfNeeded()
      await window.getByTestId('open-inject-whitelist-drawer').click()
      const whitelistDrawer = window.getByTestId('inject-whitelist-drawer')
      await expect(whitelistDrawer).toBeVisible({ timeout: 15_000 })
      await expect(whitelistDrawer.getByText(targetAlias)).toBeVisible({ timeout: 15_000 })

      await window.evaluate((alias) => {
        const host = window as typeof window & {
          __r8Spec19InjectResult?: Promise<unknown>
        }
        host.__r8Spec19InjectResult = window.devhub.r8.inject.execute({
          targetAlias: alias,
          target: { selector: 'alias', aliasOrId: alias },
          scenario: 'manual-template',
          mode: 'clipboard-paste',
          text: 'R8.C spec-19 countdown cancellation proof',
          confirmedBy: 'e2e-spec19'
        })
      }, targetAlias)

      const countdownModal = window.getByTestId('inject-countdown-modal')
      await expect(countdownModal).toBeVisible({ timeout: 15_000 })
      await expect(countdownModal.getByTestId('inject-countdown-remaining')).toHaveText(/\d+ms/)
      await window.keyboard.press('Escape')
      await expect(countdownModal).toBeHidden({ timeout: 15_000 })

      const cancelledResult = await window.evaluate(async () => {
        const host = window as typeof window & {
          __r8Spec19InjectResult?: Promise<unknown>
        }
        const result = await host.__r8Spec19InjectResult
        delete host.__r8Spec19InjectResult
        return result as { status: string; success: boolean; targetAlias: string; error: string | null }
      })
      expect(cancelledResult).toMatchObject({
        status: 'cancelled',
        success: false,
        targetAlias,
        error: 'E_CANCELLED:inject countdown cancelled'
      })
    } finally {
      await window.evaluate(async (alias) => {
        const host = window as typeof window & {
          __r8Spec19InjectResult?: Promise<unknown>
        }
        delete host.__r8Spec19InjectResult
        const entries = await window.devhub.r8.inject.whitelist({ scope: 'instance' }) as Array<{ id: string; pattern: string }>
        for (const entry of entries.filter(item => item.pattern === alias)) {
          await window.devhub.r8.inject.removeWhitelist(entry.id, 'e2e-spec19-cleanup').catch(() => undefined)
        }
        await window.devhub.r8.inject.configureCountdown({
          defaultMs: 3_000,
          confirmedBy: 'e2e-spec19-cleanup'
        }).catch(() => undefined)
      }, targetAlias).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-21 DAG editor covers edit cycle views undo and external modify fixture', async () => {
    test.setTimeout(120_000)
    const csvDir = join(tmpdir(), `devhub-r8c-spec21-${Date.now()}`)
    const csvPath = join(csvDir, 'tasks.csv')
    const csvHeader = [
      'taskId',
      'taskName',
      'priority',
      'status',
      'tool',
      'skill',
      'inputFile',
      'inputArgs',
      'outputDir',
      'outputFormat',
      'tags',
      'dependsOn',
      'timeoutMs',
      'retries',
      'concurrencyKey',
      'createdAt',
      'scheduledAt',
      'note'
    ]
    const csvEscape = (value: string): string => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
    const csvDocument = (rows: Array<Record<string, string>>): string => [
      '# devhub-csv-version=1.0; runner=devhub; concurrentMax=2',
      csvHeader.join(','),
      ...rows.map(row => csvHeader.map(column => csvEscape(row[column] ?? '')).join(','))
    ].join('\n') + '\n'
    const baseRows = [
      {
        taskId: 'A',
        taskName: 'Root A',
        priority: 'P1',
        status: 'pending',
        tool: 'codex',
        skill: 'code-review',
        inputFile: 'src/app.ts',
        inputArgs: '{}',
        outputDir: 'out',
        outputFormat: 'md',
        tags: 'spec21',
        dependsOn: '',
        timeoutMs: '60000',
        retries: '1',
        concurrencyKey: 'spec21',
        createdAt: '2026-05-18T08:00:00Z',
        scheduledAt: 'now',
        note: 'spec21 e2e root'
      },
      {
        taskId: 'B',
        taskName: 'Child B',
        priority: 'P1',
        status: 'pending',
        tool: 'codex',
        skill: 'write-tests',
        inputFile: 'src/app.ts',
        inputArgs: '{}',
        outputDir: 'out',
        outputFormat: 'md',
        tags: 'spec21',
        dependsOn: '',
        timeoutMs: '60000',
        retries: '1',
        concurrencyKey: 'spec21',
        createdAt: '2026-05-18T08:01:00Z',
        scheduledAt: 'now',
        note: 'spec21 e2e child'
      }
    ]
    mkdirSync(csvDir, { recursive: true })
    writeFileSync(csvPath, csvDocument(baseRows), 'utf8')

    const { electronApp, window } = await launchApp()
    try {
      await resizeMainWindow(electronApp, 1440, 900, window)
      await window.setViewportSize({ width: 1440, height: 900 })
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(() => {
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(window)

      const panel = window.getByTestId('dag-editor-panel')
      await expect(panel).toBeVisible({ timeout: 20_000 })
      await panel.getByPlaceholder('D:/path/tasks.csv').fill(csvPath)
      await panel.getByRole('button', { name: '锁定并载入' }).click()
      await expect(panel.locator('[data-cy-id="A"]')).toBeVisible({ timeout: 20_000 })
      await expect(panel.getByTestId('dag-editor-cytoscape-canvas')).toHaveAttribute('data-cytoscape-engine', 'cytoscape')

      await panel.getByTestId('dag-view-list-btn').click()
      await panel.getByTestId('dag-row-B-depends-on').fill('after:A')
      await expect(panel.getByTestId('dag-row-B-depends-on')).toHaveValue('after:A')
      await panel.getByTestId('dag-view-canvas-btn').click()
      await expect(panel.getByText('A -> B')).toBeVisible({ timeout: 10_000 })

      await panel.getByTestId('dag-undo-btn').click()
      await panel.getByTestId('dag-view-list-btn').click()
      await expect(panel.getByTestId('dag-row-B-depends-on')).toHaveValue('')

      await panel.getByTestId('dag-row-A-depends-on').fill('after:B')
      await panel.getByTestId('dag-row-B-depends-on').fill('after:A')
      await expect(panel.getByTestId('csv-save-btn')).toBeDisabled()
      await expect(panel.getByText('A -> B -> A')).toBeVisible({ timeout: 10_000 })

      await panel.getByRole('button', { name: 'Gantt' }).click()
      await expect(panel.getByText('等待无环 DAG snapshot')).toBeVisible()
      await panel.getByRole('button', { name: 'Kanban' }).click()
      await expect(panel.getByTestId('kanban-column-pending')).toBeVisible()
      await expect(panel.getByTestId('kanban-card-A')).toBeVisible()

      writeFileSync(csvPath, csvDocument([{ ...baseRows[0], taskName: 'Externally edited A' }]), 'utf8')
      const externalModal = panel.getByTestId('external-change-modal')
      await expect(externalModal).toBeVisible({ timeout: 20_000 })
      await expect(externalModal.getByRole('button', { name: '重新加载外部版本' })).toBeVisible()
      await expect(externalModal.getByRole('button', { name: '覆盖保存本地版本' })).toBeVisible()
      await externalModal.getByRole('button', { name: '继续本地编辑' }).click()
      await expect(externalModal).toBeHidden({ timeout: 10_000 })
    } finally {
      await closeElectronApp(electronApp)
      rmSync(csvDir, { recursive: true, force: true })
    }
  })

  test('R8.C spec-06 Settings 面板可保存真实 CLI 路径覆盖并重扫', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    let previousOverridePath: string | null = null
    try {
      await dismissAutoDiscoveryIfPresent(window)
      previousOverridePath = await window.evaluate(async () => {
        const state = await window.devhub.r8.cli.detectAll({ force: true })
        const codex = state.results.find(result => result.tool === 'codex')
        return codex?.detectStrategy === 'user-override' && codex.path ? codex.path : null
      })
      await window.getByTestId('sidebar-settings-button').click()
      const dialog = settingsDialogByContract(window)
      await expect(dialog).toBeVisible({ timeout: 5000 })
      await expect(dialog.getByText('加载中...')).toBeHidden({ timeout: 15000 })
      await settingsCategoryButton(dialog, /高级|ADVANCED/i).click()
      await expect(dialog.getByRole('heading', { name: 'AI CLI 检测' })).toBeVisible({ timeout: 15000 })

      const input = dialog.getByTestId('tool-detect-path-codex')
      await expect(input).toBeVisible({ timeout: 15000 })
      await input.fill('Z:/definitely-missing/codex.exe')
      await dialog.getByTestId('tool-detect-save-codex').click()
      await expect(dialog.getByTestId('tool-detect-message-codex')).toContainText('E_VALIDATION', { timeout: 5000 })

      await input.fill(process.execPath)
      await dialog.getByTestId('tool-detect-save-codex').click()
      await expect(dialog.getByTestId('tool-detect-message-codex')).toContainText('已保存覆盖路径', { timeout: 15000 })

      const report = await window.evaluate(async () => {
        const state = await window.devhub.r8.cli.detectAll({ force: false })
        const codex = state.results.find(result => result.tool === 'codex')
        return {
          found: codex?.found ?? false,
          path: codex?.path ?? null,
          strategy: codex?.detectStrategy ?? null,
          version: codex?.version ?? null
        }
      })

      expect(report).toMatchObject({
        found: true,
        path: process.execPath,
        strategy: 'user-override'
      })
      expect(report.version).toMatch(/^\d+\.\d+\.\d+/)
    } finally {
      await window.evaluate(async (path) => {
        if (path) {
          await window.devhub.r8.cli.setToolOverride('codex', path, 'e2e-restore')
          return
        }
        await window.devhub.r8.cli.clearToolOverride('codex', 'e2e-restore')
      }, previousOverridePath).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('P8.1 布局模式设置可驱动真实 shell reflow 并跨重启持久化', async () => {
    test.setTimeout(120_000)
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let firstWindow: Page | null = null
    let secondWindow: Page | null = null

    try {
      const launched = await launchApp()
      firstApp = launched.electronApp
      firstWindow = launched.window
      await resetAppearanceSettings(firstWindow)
      await firstWindow.reload()
      await firstWindow.waitForLoadState('domcontentloaded')
      await dismissAutoDiscoveryIfPresent(firstWindow)

      const shell = firstWindow.locator('.responsive-app-shell')
      await expect(shell).toBeVisible({ timeout: 15000 })

      await resizeMainWindow(firstApp, 1180, 760, firstWindow)
      await expect(shell).toHaveAttribute('data-layout-preference', 'auto')
      await expect(shell).toHaveAttribute('data-layout-mode', 'split')

      await resizeMainWindow(firstApp, 760, 620, firstWindow)
      await expect(shell).toHaveAttribute('data-layout-mode', 'stacked')
      await resizeMainWindow(firstApp, 1180, 760, firstWindow)
      await expect(shell).toHaveAttribute('data-layout-mode', 'split')

      await firstWindow.getByTestId('sidebar-settings-button').click()
      await expect(settingsDialogByContract(firstWindow)).toBeVisible({ timeout: 5000 })
      await firstWindow.getByLabel('布局模式').selectOption('stacked')
      await expect(shell).toHaveAttribute('data-layout-preference', 'stacked')
      await expect(shell).toHaveAttribute('data-layout-mode', 'stacked')

      await resizeMainWindow(firstApp, 1180, 760, firstWindow)
      await expect(shell).toHaveAttribute('data-layout-mode', 'stacked')
      await expect.poll(async () => firstWindow!.evaluate(async () => {
        const settings = await window.devhub.settings.get()
        return settings.appearance.layoutMode
      }), {
        message: '等待布局模式持久化为 stacked',
        timeout: 5000
      }).toBe('stacked')

      await closeElectronApp(firstApp)
      firstApp = null
      firstWindow = null

      const relaunched = await launchApp()
      secondApp = relaunched.electronApp
      secondWindow = relaunched.window
      await dismissAutoDiscoveryIfPresent(secondWindow)
      const relaunchedShell = secondWindow.locator('.responsive-app-shell')
      await expect(relaunchedShell).toBeVisible({ timeout: 15000 })
      await resizeMainWindow(secondApp, 1180, 760, secondWindow)
      await expect(relaunchedShell).toHaveAttribute('data-layout-preference', 'stacked')
      await expect(relaunchedShell).toHaveAttribute('data-layout-mode', 'stacked')

      await secondWindow.getByTestId('sidebar-settings-button').click()
      await expect(settingsDialogByContract(secondWindow)).toBeVisible({ timeout: 5000 })
      await secondWindow.getByLabel('布局模式').selectOption('auto')
      await expect(relaunchedShell).toHaveAttribute('data-layout-preference', 'auto')
      await resizeMainWindow(secondApp, 1180, 760, secondWindow)
      await expect(relaunchedShell).toHaveAttribute('data-layout-mode', 'split')
      await resizeMainWindow(secondApp, 760, 620, secondWindow)
      await expect(relaunchedShell).toHaveAttribute('data-layout-mode', 'stacked')
    } finally {
      if (secondWindow) {
        await resetAppearanceSettings(secondWindow).catch(() => undefined)
      } else if (firstWindow) {
        await resetAppearanceSettings(firstWindow).catch(() => undefined)
      }
      if (secondApp) await closeElectronApp(secondApp)
      if (firstApp) await closeElectronApp(firstApp)
    }
  })

  test('P8.2 外观四轴设置可真实应用并跨重启持久化', async () => {
    test.setTimeout(120_000)
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let firstWindow: Page | null = null
    let secondWindow: Page | null = null

    try {
      const launched = await launchApp()
      firstApp = launched.electronApp
      firstWindow = launched.window
      await seedAppearanceSettings(firstWindow)
      await dismissAutoDiscoveryIfPresent(firstWindow)

      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待 seeded 四轴主题写入 html dataset',
        timeout: 5000
      }).toMatchObject({
        density: 'standard',
        motionLevel: 'balanced',
        palette: 'modern-light',
        radiusFamily: 'soft',
        theme: 'modern-light'
      })

      const seededSnapshot = await readThemeRuntimeSnapshot(firstWindow)
      expect(seededSnapshot.surface900).toBe('#f1f3f5')

      await firstWindow.getByTestId('sidebar-settings-button').click()
      await expect(settingsDialogByContract(firstWindow)).toBeVisible({ timeout: 5000 })
      await expect(firstWindow.getByTestId('theme-preview-editor')).toBeVisible({ timeout: 5000 })
      await expect(firstWindow.getByTestId('theme-preview-card')).toBeVisible()
      await expect(firstWindow.getByTestId('theme-preview-button')).toBeVisible()
      await expect(firstWindow.getByTestId('theme-preview-table')).toBeVisible()
      await expect(firstWindow.getByTestId('theme-preview-chart')).toBeVisible()

      await firstWindow.getByTestId('theme-editor-accent').fill('#112233')
      await expect(firstWindow.getByTestId('theme-live-preview')).toHaveAttribute('data-accent-color', '#112233')
      expect((await readThemeRuntimeSnapshot(firstWindow)).palette).toBe('modern-light')

      await firstWindow.getByLabel('信息密度').selectOption('compact')
      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待信息密度独立切换为 compact',
        timeout: 5000
      }).toMatchObject({
        density: 'compact',
        motionLevel: 'balanced',
        palette: 'modern-light',
        radiusFamily: 'soft'
      })
      expect((await readThemeRuntimeSnapshot(firstWindow)).surface900).toBe(seededSnapshot.surface900)

      await firstWindow.getByLabel('圆角风格').selectOption('round')
      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待圆角族独立切换为 round',
        timeout: 5000
      }).toMatchObject({
        density: 'compact',
        palette: 'modern-light',
        radiusFamily: 'round'
      })
      expect((await readThemeRuntimeSnapshot(firstWindow)).radiusDefault).toBe('16px')

      await firstWindow.getByLabel('动效水平').selectOption('reduced')
      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待 reduced motion 写入 token',
        timeout: 5000
      }).toMatchObject({
        motionLevel: 'reduced',
        motionScale: '0',
        durationTheme: '0ms'
      })

      await firstWindow.getByTestId('palette-option-cyberpunk').scrollIntoViewIfNeeded()
      const themeContinuityFramesPromise = collectThemeVisualContinuityFrames(firstWindow, 40)
      await firstWindow.getByTestId('palette-option-cyberpunk').click()
      const themeContinuityFrames = await themeContinuityFramesPromise
      const blankFrames = themeContinuityFrames.filter((frame) => {
        return frame.shellArea <= 0 ||
          frame.shellDisplay === 'none' ||
          frame.shellVisibility === 'hidden' ||
          frame.shellOpacity === '0' ||
          frame.bodyTextLength < 100
      })
      expect(blankFrames).toEqual([])
      expect(themeContinuityFrames.some((frame) => frame.rootPalette === 'cyberpunk')).toBe(true)

      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待 cyberpunk 色板同步语义 token',
        timeout: 5000
      }).toMatchObject({
        density: 'compact',
        palette: 'cyberpunk',
        radiusFamily: 'sharp',
        motionLevel: 'expressive'
      })
      const cyberpunkSnapshot = await readThemeRuntimeSnapshot(firstWindow)
      expect(cyberpunkSnapshot.surface900).toBe('#101020')
      expect(cyberpunkSnapshot.surface900).not.toBe(seededSnapshot.surface900)
      expect(cyberpunkSnapshot.topologyNodeProcess).toBe('#00ffff')
      expect(cyberpunkSnapshot.topologyEdgeNetwork).toBe('#39ff14')
      expect(cyberpunkSnapshot.topologyNodeLabel).toBe('#ffffff')
      expect(cyberpunkSnapshot.topologyNodeProcess).not.toBe(seededSnapshot.topologyNodeProcess)
      expect(cyberpunkSnapshot.topologyEdgeNetwork).not.toBe(seededSnapshot.topologyEdgeNetwork)
      expect(cyberpunkSnapshot.topologyNodeLabel).not.toBe(seededSnapshot.topologyNodeLabel)

      await firstWindow.getByTestId('theme-preset-paper-zen').scrollIntoViewIfNeeded()
      await firstWindow.getByTestId('theme-preset-paper-zen').click()
      await expect.poll(async () => readThemeRuntimeSnapshot(firstWindow!), {
        message: '等待 Paper Zen 预设组合一次性应用四轴',
        timeout: 5000
      }).toMatchObject({
        density: 'comfortable',
        motionLevel: 'reduced',
        palette: 'warm-light',
        radiusFamily: 'round'
      })

      await expect.poll(async () => firstWindow!.evaluate(async () => {
        const settings = await window.devhub.settings.get()
        return {
          density: settings.appearance.informationDensity,
          motionLevel: settings.appearance.motionLevel,
          radiusFamily: settings.appearance.radiusFamily,
          theme: settings.appearance.theme
        }
      }), {
        message: '等待四轴外观设置真实持久化到 settings store',
        timeout: 5000
      }).toEqual({
        density: 'comfortable',
        motionLevel: 'reduced',
        radiusFamily: 'round',
        theme: 'warm-light'
      })

      await closeElectronApp(firstApp)
      firstApp = null
      firstWindow = null

      const relaunched = await launchApp()
      secondApp = relaunched.electronApp
      secondWindow = relaunched.window
      await dismissAutoDiscoveryIfPresent(secondWindow)
      await expect.poll(async () => readThemeRuntimeSnapshot(secondWindow!), {
        message: '等待重启后从 electron-store 恢复四轴主题',
        timeout: 5000
      }).toMatchObject({
        density: 'comfortable',
        motionLevel: 'reduced',
        palette: 'warm-light',
        radiusFamily: 'round'
      })
    } finally {
      if (secondWindow) {
        await resetAppearanceSettings(secondWindow).catch(() => undefined)
      } else if (firstWindow) {
        await resetAppearanceSettings(firstWindow).catch(() => undefined)
      }
      if (secondApp) await closeElectronApp(secondApp)
      if (firstApp) await closeElectronApp(firstApp)
    }
  })

  test('AI 任务面板在真实环境下无 Emoji 且品牌标识结构合法', async () => {
    const { electronApp, window } = await launchApp()
    try {
      await dismissAutoDiscoveryIfPresent(window)

      await buttonByText(window, '监控').click()
      await buttonByText(window, 'AI 任务').click()
      await expect(window.getByText('AI 任务追踪')).toBeVisible({ timeout: 15000 })

      const panelText = await window.locator('body').innerText()
      expect(panelText).not.toMatch(EMOJI_PATTERN)

      const logos = await window.locator('[data-tool-logo]').evaluateAll((elements) =>
        elements.map((element) => ({
          hasImg: element.querySelector('img') !== null,
          hasSvg: element.querySelector('svg') !== null,
          toolType: element.getAttribute('data-tool-logo')
        }))
      )

      if (logos.length > 0) {
        expect(logos.length).toBeGreaterThan(0)
        for (const logo of logos) {
          expect(logo.toolType).toBeTruthy()
          expect(logo.hasImg || logo.hasSvg).toBe(true)
        }
      } else {
        const emptyStateVisible = await window.getByText('没有检测到运行中的 AI 编程工具').isVisible().catch(() => false)
        const emptyHistoryVisible = await window.getByText('暂无任务历史').isVisible().catch(() => false)
        const emptyStatsVisible = await window.getByText('暂无统计数据').isVisible().catch(() => false)

        expect(emptyStateVisible || emptyHistoryVisible || emptyStatsVisible).toBe(true)
      }
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('R8.B spec-17 icon tokens cover command palette brand logo and no emoji', async () => {
    test.setTimeout(90_000)
    const unique = 'devhub-icon-token-probe-' + Date.now()
    const probeTitle = `Codex ${unique}`
    const externalProbe = startExternalElectronProbe('codex.exe', probeTitle)
    const { electronApp, window } = await launchApp()

    try {
      expect(externalProbe.process.pid ?? 0).toBeGreaterThan(0)

      await dismissAutoDiscoveryIfPresent(window)
      await buttonByText(window, '监控').click()
      await buttonByText(window, 'AI 任务').click()
      await expect(window.getByText('AI 任务追踪')).toBeVisible({ timeout: 15_000 })
      const probePid = await resolveExternalProbeWindowPid(window, probeTitle)

      await waitForTrackedAiTask(window, probePid, 'codex')

      const card = window.locator('[data-testid="ai-task-card"]').filter({ hasText: 'PID: ' + probePid }).first()
      await expect(card).toBeVisible({ timeout: 15_000 })
      const logo = card.locator('[data-tool-logo="codex"]').first()
      await expect(logo).toBeVisible()
      await expect(logo.locator('[data-icon-token="brand:OpenAI"]').first()).toBeVisible()

      await window.keyboard.press('Control+K')
      const commandPalette = window.getByTestId('command-palette')
      await expect(commandPalette).toBeVisible({ timeout: 5_000 })
      await expect(commandPalette.locator('[data-icon-token="lucide:Search"]').first()).toBeVisible()

      const stableIconSurfaceText = [
        await card.innerText(),
        await commandPalette.evaluate((element) => {
          const clone = element.cloneNode(true) as HTMLElement
          clone.querySelectorAll('[cmdk-item]').forEach(item => item.remove())
          return clone.innerText
        })
      ].join('\n')
      expect(stableIconSurfaceText).not.toMatch(EMOJI_PATTERN)
    } finally {
      await stopExternalElectronProbe(externalProbe)
      await closeElectronApp(electronApp)
    }
  })

  test('08-20 Terminal drawer runs real ownerless PTYs with compact session controls', async () => {
    test.setTimeout(120_000)
    const { electronApp, window } = await launchApp()
    let terminalPopout: Page | null = null
    try {
      await dismissAutoDiscoveryIfPresent(window)
      const seededProject = window.getByTestId('project-card').filter({ hasText: 'devhub-e2e' }).first()
      await expect(seededProject).toBeVisible({ timeout: 15_000 })
      await seededProject.click()
      await window.getByTestId('drawer-launcher-toggle').click()
      await window.getByTestId('open-drawer-bottom').click()

      const drawer = window.getByTestId('drawer-bottom')
      await expect(drawer).toBeVisible({ timeout: 15_000 })
      await expect(drawer.getByTestId('drawer-terminal-toolbar')).toBeVisible({ timeout: 15_000 })
      await expect(drawer.getByText(/Codex|AI task/i)).toHaveCount(0)

      const create = drawer.getByTestId('drawer-terminal-create')
      await expect(create).toBeEnabled({ timeout: 15_000 })
      await create.click()

      const sessionTabs = drawer.locator('[data-testid^="drawer-terminal-session-tab-"]')
      await expect.poll(async () => ({
        sessions: await window.evaluate(async () => {
          const result = await window.devhub.r8.terminal.managed.list()
          return result.sessions.map(session => ({
            ownerTaskId: session.ownerTaskId,
            status: session.status,
            toolType: session.toolType
          }))
        }),
        statusMessages: await drawer.getByRole('status').allInnerTexts()
      }), {
        message: '等待主进程登记 ownerless generic shell',
        timeout: 15_000
      }).toMatchObject({ sessions: [{ ownerTaskId: null, status: 'running', toolType: null }] })
      await expect(sessionTabs).toHaveCount(1, { timeout: 15_000 })
      const panel = drawer.getByTestId('managed-shell-terminal-panel')
      await expect(panel).toHaveAttribute('data-terminal-connection', 'connected', { timeout: 20_000 })
      const firstSessionId = await panel.getAttribute('data-terminal-session-id')
      if (!firstSessionId || !/^[0-9a-f-]{36}$/i.test(firstSessionId)) {
        throw new Error('first managed shell did not expose a valid session id')
      }

      const marker = `DEVHUB_TERMINAL_${Date.now()}`
      const output = drawer.getByTestId('managed-shell-terminal-output')
      const terminalInput = output.locator('.xterm-helper-textarea')
      await terminalInput.click()
      await terminalInput.pressSequentially(`echo ${marker}`, { delay: 5 })
      await terminalInput.press('Enter')
      await expect.poll(async () => output.locator('.xterm-rows').innerText(), {
        message: '等待真实 ConPTY 回显任务 marker',
        timeout: 15_000
      }).toContain(marker)

      await drawer.getByTestId('drawer-terminal-profile-menu').locator('summary').click()
      await drawer.getByTestId('drawer-terminal-profile-cmd').click()
      await expect(sessionTabs).toHaveCount(2, { timeout: 15_000 })
      await expect(panel).toHaveAttribute('data-terminal-connection', 'connected', { timeout: 20_000 })
      const secondSessionId = await panel.getAttribute('data-terminal-session-id')
      if (!secondSessionId || !/^[0-9a-f-]{36}$/i.test(secondSessionId) || secondSessionId === firstSessionId) {
        throw new Error('second managed shell did not expose a distinct valid session id')
      }
      await expect.poll(async () => window.evaluate(async (sessionId) => {
        const result = await window.devhub.r8.terminal.managed.list()
        const session = result.sessions.find(candidate => candidate.id === sessionId)
        return session
          ? { shell: session.shell, status: session.status, ownerTaskId: session.ownerTaskId, toolType: session.toolType }
          : null
      }, secondSessionId), {
        message: '等待 main 回显第二个 ownerless cmd shell 的真实 profile',
        timeout: 15_000
      }).toEqual({ shell: 'cmd', status: 'running', ownerTaskId: null, toolType: null })

      const secondMarker = `DEVHUB_TERMINAL_SECOND_${Date.now()}`
      await terminalInput.click()
      await terminalInput.pressSequentially(`echo ${secondMarker}`, { delay: 5 })
      await terminalInput.press('Enter')
      await expect.poll(async () => output.locator('.xterm-rows').innerText(), {
        message: '等待第二个真实 ConPTY 独立 buffer marker',
        timeout: 15_000
      }).toContain(secondMarker)

      await drawer.getByTestId(`drawer-terminal-session-tab-${firstSessionId}`).click()
      await expect(panel).toHaveAttribute('data-terminal-session-id', firstSessionId, { timeout: 15_000 })
      await expect.poll(async () => output.locator('.xterm-rows').innerText(), {
        message: '等待首个 shell buffer 在 tab 切回后恢复',
        timeout: 15_000
      }).toContain(marker)

      await drawer.getByTestId('drawer-task-output-tab').click()
      await expect(drawer.getByTestId('drawer-task-output')).toBeVisible()

      const popoutWindowPromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      await drawer.getByTestId('morph-to-popout').click()
      terminalPopout = await popoutWindowPromise
      await terminalPopout.waitForLoadState('domcontentloaded')
      await expect(terminalPopout.locator('[data-r8c-panel-popout="drawer"]')).toBeVisible({ timeout: 15_000 })
      await expect(terminalPopout.locator('[data-r8c-drawer-popout="terminal"]')).toHaveAttribute('data-r8c-drawer-popout-slot', 'bottom')
      await expect(terminalPopout.getByTestId('drawer-task-output')).toBeVisible({ timeout: 15_000 })
      await expect(drawer).toBeHidden({ timeout: 15_000 })

      await terminalPopout.getByTestId('drawer-terminal-tab').click()
      const popoutPanel = terminalPopout.getByTestId('managed-shell-terminal-panel')
      await expect(popoutPanel).toHaveAttribute('data-terminal-connection', 'connected', { timeout: 20_000 })
      await expect(popoutPanel).toHaveAttribute('data-terminal-session-id', firstSessionId)
      const popoutOutput = terminalPopout.getByTestId('managed-shell-terminal-output')
      await expect.poll(async () => popoutOutput.locator('.xterm-rows').innerText(), {
        message: '等待 detached Terminal 重放 exact session buffer',
        timeout: 15_000
      }).toContain(marker)

      const popoutClosed = terminalPopout.waitForEvent('close', { timeout: 20_000 })
      await terminalPopout.getByTestId('panel-popout-return-to-main').click()
      await popoutClosed
      terminalPopout = null

      await expect(drawer).toBeVisible({ timeout: 15_000 })
      await expect(panel).toHaveAttribute('data-terminal-connection', 'connected', { timeout: 20_000 })
      await expect(panel).toHaveAttribute('data-terminal-session-id', firstSessionId)
      await expect.poll(async () => output.locator('.xterm-rows').innerText(), {
        message: '等待 Terminal 回主窗后保持 exact session buffer',
        timeout: 15_000
      }).toContain(marker)
      await drawer.getByTestId('drawer-terminal-kill').click()
      await expect.poll(async () => window.evaluate(async ({ firstId, secondId }) => {
        const result = await window.devhub.r8.terminal.managed.list()
        const first = result.sessions.find(session => session.id === firstId)
        const second = result.sessions.find(session => session.id === secondId)
        return { firstStatus: first?.status ?? 'missing', secondStatus: second?.status ?? 'missing' }
      }, { firstId: firstSessionId, secondId: secondSessionId }), {
        message: '等待 exact first shell 退出且 second shell 保持运行',
        timeout: 15_000
      }).toEqual({ firstStatus: 'exited', secondStatus: 'running' })

      await drawer.getByTestId(`drawer-terminal-session-tab-${secondSessionId}`).click()
      await expect(panel).toHaveAttribute('data-terminal-session-id', secondSessionId, { timeout: 15_000 })
      await expect.poll(async () => output.locator('.xterm-rows').innerText(), {
        message: '等待第二个 shell 在 exact kill 后保留独立 buffer',
        timeout: 15_000
      }).toContain(secondMarker)
      await drawer.getByTestId('drawer-terminal-kill').click()
      await expect.poll(async () => window.evaluate(async (sessionId) => {
        const result = await window.devhub.r8.terminal.managed.list()
        return result.sessions.find(session => session.id === sessionId)?.status ?? 'missing'
      }, secondSessionId), {
        message: '等待第二个 shell 清理完成',
        timeout: 15_000
      }).toBe('exited')
    } finally {
      if (terminalPopout && !terminalPopout.isClosed()) {
        await terminalPopout.close().catch(() => undefined)
      }
      await closeElectronApp(electronApp)
    }
  })

  test.describe('R8.B port detail and independent BrowserWindow real UI matrix', () => {

    test('08-20 inline and RIGHT drawer keep the same canonical port detail', async () => {
      test.setTimeout(90_000)
      let harness: R8PortPopoutHarness | null = null
      try {
        harness = await launchR8PortPopoutHarness(1)
        const [target] = harness.ports
        if (!target) throw new Error('08-20 canonical detail requires one real listening port')
        const existingRightDrawer = harness.window.getByTestId('drawer-right')
        if (await existingRightDrawer.isVisible().catch(() => false)) {
          await existingRightDrawer.getByTestId('drawer-right-close').click()
          await expect(existingRightDrawer).toBeHidden({ timeout: 10_000 })
        }

        const card = await showR8PortCard(harness.window, target)
        await card.click({ position: { x: 20, y: 20 } })
        const portSplitter = harness.window.locator('[data-splitter-storage-key="devhub:port-view-split"]')
        await expect(portSplitter).toBeVisible({ timeout: 15_000 })
        const inlineDetail = portSplitter.getByTestId('port-focus-panel')
        await expect(inlineDetail.getByTestId('port-basic-information')).toContainText(String(target.port))

        await harness.window.getByTestId('drawer-launcher-toggle').click()
        await harness.window.getByTestId('open-drawer-right').click()
        const drawer = harness.window.getByTestId('drawer-right')
        await expect(drawer).toBeVisible({ timeout: 15_000 })
        await expect(drawer.locator('[data-r8b-drawer-lazy-content="monitor.port-detail"]')).toBeVisible()
        const drawerDetail = drawer.getByTestId('port-focus-panel')
        await expect(drawerDetail).toHaveAttribute('data-port-detail-target-state', 'resolved')
        await expect(drawerDetail.getByTestId('port-basic-information')).toContainText(String(target.port))
        await expect(drawerDetail.getByRole('heading', { name: /进程详情|Process details/i })).toBeAttached()
        await expect(drawerDetail.getByRole('heading', { name: /关联端口|Related ports/i })).toBeAttached()
        await expect(drawerDetail.getByRole('heading', { name: /网络连接|Network connections/i })).toBeAttached()
        await expect(drawerDetail.getByRole('heading', { name: /子进程|Child processes/i })).toBeAttached()
        await expect(drawer.getByRole('searchbox', { name: '搜索端口' })).toHaveCount(0)
        await expect(drawer.getByTestId('port-list-scroll')).toHaveCount(0)
      } finally {
        await closeR8PortPopoutHarness(harness)
      }
    })

    test('R8.B spec-01 BrowserWindow port popout renders the canonical exact-target detail', async () => {
      test.setTimeout(120_000)
      let harness: R8PortPopoutHarness | null = null
      let popoutPage: Page | null = null
      let browserWindowId: string | null = null

      try {
        harness = await launchR8PortPopoutHarness(1)
        const [target] = harness.ports
        if (!target) throw new Error('R8.B spec-01 BrowserWindow popout requires one real listening port')

        const card = await showR8PortCard(harness.window, target)
        await expect(card).toBeVisible({ timeout: 15_000 })

        const popoutPagePromise = harness.electronApp.waitForEvent('window', { timeout: 20_000 })
        const opened = await harness.window.evaluate(async ({ port, pid }) => {
          return window.devhub.r8.port.openPopout({
            port,
            pid,
            trigger: 'click',
            mode: 'browserwindow',
            hintPosition: { x: 96, y: 96 },
            size: { width: 1180, height: 780 }
          })
        }, { port: target.port, pid: target.pid })

        expect(opened.success).toBe(true)
        expect(opened.mode).toBe('browserwindow')
        expect(opened.port).toBe(target.port)
        expect(opened.pid).toBe(target.pid)
        expect(opened.browserPopout.route).toBe('/monitor')
        expect(opened.browserPopout.bridgeState).toBe('pending')
        expect(opened.browserPopout.targetId).toBe(`port:${target.port}:pid:${target.pid}`)

        browserWindowId = opened.browserPopout.windowId
        const livePopoutPage = await popoutPagePromise
        popoutPage = livePopoutPage
        await livePopoutPage.waitForLoadState('domcontentloaded')
        await dismissAutoDiscoveryIfPresent(livePopoutPage)

        await expect.poll(async () => livePopoutPage.url(), {
          message: '等待 BrowserWindow port popout 载入 canonical panel renderer',
          timeout: 10_000
        }).toContain('index.html')
        await expect.poll(async () => {
          const params = new URL(livePopoutPage.url()).searchParams
          return {
            panel: params.get('r8PanelPopout'),
            surface: params.get('surface'),
            popoutId: params.get('r8Popout'),
            hasTarget: params.has('r8PopoutTarget') || params.has('target'),
            hasHandoff: params.has('r8PopoutHandoffState')
          }
        }, {
          message: '等待 BrowserWindow URL 仅携带 opaque popout identity',
          timeout: 10_000
        }).toMatchObject({
          panel: 'port-detail',
          surface: 'port',
          popoutId: browserWindowId,
          hasTarget: false,
          hasHandoff: false
        })
        await expect.poll(async () => livePopoutPage.evaluate(async () => {
          const context = await window.devhub.r8.popout.getSelfContext()
          return { windowId: context.windowId, surface: context.surface, target: context.target }
        }), {
          message: '等待 sender-bound self context 恢复 exact port target',
          timeout: 10_000
        }).toMatchObject({
          windowId: browserWindowId,
          surface: 'port',
          target: opened.browserPopout.target
        })
        await expect(livePopoutPage.locator('[data-r8c-panel-popout="port-detail"]')).toBeVisible({ timeout: 15_000 })
        await expect(livePopoutPage.getByTestId('port-popout-demote-action')).toHaveCount(0)
        await expect(livePopoutPage.getByTestId('port-focus-panel')).toBeVisible({ timeout: 15_000 })
        await expect(livePopoutPage.getByTestId('port-basic-information')).toContainText(String(target.port))
        await expect(livePopoutPage.getByRole('heading', { name: /进程详情|Process details/i })).toBeVisible()
        await expect(livePopoutPage.getByRole('heading', { name: /关联端口|Related ports/i })).toBeVisible()
        await expect(livePopoutPage.getByRole('heading', { name: /网络连接|Network connections/i })).toBeVisible()
        await expect(livePopoutPage.getByRole('heading', { name: /子进程|Child processes/i })).toBeVisible()
        await expect.poll(async () => harness?.window.evaluate(async (windowId) => {
          const record = (await window.devhub.r8.popout.list()).find(popout => popout.windowId === windowId)
          return record?.bridgeState ?? null
        }, browserWindowId), {
          message: '等待 canonical port detail 完成 hydrate-and-paint acknowledgement',
          timeout: 15_000
        }).toBe('connected')
      } finally {
        if (harness && browserWindowId && !harness.window.isClosed()) {
          await harness.window.evaluate(async (windowId) => {
            await window.devhub.r8.popout.close(windowId)
          }, browserWindowId).catch(() => undefined)
        }
        if (popoutPage && !popoutPage.isClosed()) {
          await popoutPage.close().catch(() => undefined)
        }
        await closeR8PortPopoutHarness(harness)
      }
    })
  })

  test('R8.B spec-02 BrowserWindow popout lifecycle uses real IPC bridge', async () => {
    test.setTimeout(120_000)
    let harness: R8PortPopoutHarness | null = null
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let popoutPage: Page | null = null
    let popoutWindowId: string | null = null
    const bounds = { x: 72, y: 72, width: 430, height: 360 }

    try {
      harness = await launchR8PortPopoutHarness(1)
      electronApp = harness.electronApp
      window = harness.window
      const [target] = harness.ports
      if (!target) throw new Error('R8.B spec-02 lifecycle requires one real listening port')

      const popoutPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const created = await window.evaluate(async (request) => {
        return window.devhub.r8.port.openPopout(request)
      }, {
        port: target.port,
        pid: target.pid,
        trigger: 'api' as const,
        mode: 'browserwindow',
        hintPosition: { x: bounds.x, y: bounds.y },
        size: { width: bounds.width, height: bounds.height }
      })
      popoutWindowId = created.popoutId
      expect(created.browserPopout.mode).toBe('browserwindow')
      expect(created.browserPopout.surface).toBe('port')
      expect(created.port).toBe(target.port)
      expect(created.pid).toBe(target.pid)
      expect(created.bridgeState).toBe('connected')

      popoutPage = await popoutPagePromise
      await popoutPage.waitForLoadState('domcontentloaded')
      await expect.poll(() => popoutPage?.url() ?? '', {
        message: '等待 spec-02 BrowserWindow popout 真实 renderer URL 携带 r8Popout 查询参数',
        timeout: 10_000
      }).toContain(`r8Popout=${encodeURIComponent(popoutWindowId)}`)
      expect(popoutPage.url()).toContain('index.html')
      expect(popoutPage.url()).toContain('r8PanelPopout=port-detail')
      await expect(popoutPage.getByTestId('port-popout-shell')).toBeVisible({ timeout: 10_000 })
      await expect(popoutPage.getByTestId('port-popout-demote-action')).toHaveCount(0)
      await expect(popoutPage.getByTestId('port-popout-port')).toContainText(String(target.port))

      const nativePopoutWindow = await electronApp.browserWindow(popoutPage)
      await expect.poll(async () => nativePopoutWindow.evaluate(browserWindow => browserWindow.isVisible()), {
        message: '等待 spec-02 BrowserWindow popout ready-to-show 后可见',
        timeout: 10_000
      }).toBe(true)

      const listedAfterCreate = await window.evaluate(async (windowId) => {
        return (await window.devhub.r8.popout.list()).find(popout => popout.windowId === windowId) ?? null
      }, popoutWindowId)
      expect(listedAfterCreate?.mode).toBe('browserwindow')
      expect(listedAfterCreate?.bridgeState).toBe('connected')

      const savedBounds = await window.evaluate(async ({ windowId, nextBounds }) => {
        return window.devhub.r8.popout.saveBounds(windowId, nextBounds)
      }, {
        windowId: popoutWindowId,
        nextBounds: { x: 96, y: 104, width: 460, height: 390 }
      })
      expect(savedBounds.bounds).toEqual({ x: 96, y: 104, width: 460, height: 390 })
      await expect.poll(async () => nativePopoutWindow.evaluate(browserWindow => browserWindow.getBounds().width), {
        message: '等待 spec-02 BrowserWindow 原生 bounds 响应 save-bounds IPC',
        timeout: 10_000
      }).toBe(460)

      const heartbeatAt = Date.now()
      const heartbeat = await window.evaluate(async ({ windowId, at }) => {
        return window.devhub.r8.popout.bridgeMessage({ windowId, type: 'heartbeat', at })
      }, { windowId: popoutWindowId, at: heartbeatAt })
      expect(heartbeat.success).toBe(true)
      expect(heartbeat.heartbeatAt).toBe(heartbeatAt)
      expect(heartbeat.bridgeState).toBe('connected')

      const pinned = await window.evaluate(async (windowId) => {
        return window.devhub.r8.popout.pin(windowId, true)
      }, popoutWindowId)
      expect(pinned?.pinned).toBe(true)
      await expect.poll(async () => nativePopoutWindow.evaluate(browserWindow => browserWindow.isAlwaysOnTop()), {
        message: '等待 spec-02 pin IPC 真实切换 BrowserWindow always-on-top',
        timeout: 30_000,
        intervals: [250, 500, 750, 1000]
      }).toBe(true)

      const listedAfterBridge = await window.evaluate(async (windowId) => {
        return (await window.devhub.r8.popout.list()).find(popout => popout.windowId === windowId) ?? null
      }, popoutWindowId)
      expect(listedAfterBridge?.bounds).toEqual({ x: 96, y: 104, width: 460, height: 390 })
      expect(listedAfterBridge?.lastHeartbeatAt).toBe(heartbeatAt)
      expect(listedAfterBridge?.pinned).toBe(true)

      const closeObserved = popoutPage.waitForEvent('close', { timeout: 10_000 })
      const closeResult = await window.evaluate(async (windowId) => {
        return window.devhub.r8.port.closePopout({ popoutId: windowId, reason: 'user' })
      }, popoutWindowId)
      expect(closeResult.success).toBe(true)
      await closeObserved
      popoutPage = null

      const listedAfterClose = await window.evaluate(async (windowId) => {
        return (await window.devhub.r8.popout.list()).find(popout => popout.windowId === windowId) ?? null
      }, popoutWindowId)
      expect(listedAfterClose?.bridgeState).toBe('closed')
      popoutWindowId = null
    } finally {
      if (window && !window.isClosed() && popoutWindowId) {
        await window.evaluate(async (windowId) => {
          await window.devhub.r8.port.closePopout({ popoutId: windowId, reason: 'force' })
        }, popoutWindowId).catch(() => undefined)
      }
      if (popoutPage && !popoutPage.isClosed()) {
        await popoutPage.close().catch(() => undefined)
      }
      if (harness) await closeR8PortPopoutHarness(harness)
      else if (electronApp) await closeElectronApp(electronApp).catch(() => undefined)
    }
  })

  test('R8.B spec-02 BrowserWindow popout main-window close keeps pinned windows alive', async () => {
    test.setTimeout(120_000)
    let harness: R8PortPopoutHarness | null = null
    let electronApp: ElectronApplication | null = null
    let mainWindow: Page | null = null
    let pinnedPage: Page | null = null
    let unpinnedPage: Page | null = null
    let pinnedWindowId: string | null = null
    let unpinnedWindowId: string | null = null

    try {
      harness = await launchR8PortPopoutHarness(2)
      electronApp = harness.electronApp
      mainWindow = harness.window
      const [unpinnedTarget, pinnedTarget] = harness.ports
      if (!unpinnedTarget || !pinnedTarget) {
        throw new Error('R8.B spec-02 main-close requires two real listening ports')
      }

      const unpinnedPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const unpinnedCreated = await mainWindow.evaluate(async (request) => {
        return window.devhub.r8.port.openPopout(request)
      }, {
        port: unpinnedTarget.port,
        pid: unpinnedTarget.pid,
        trigger: 'api' as const,
        mode: 'browserwindow',
        hintPosition: { x: 64, y: 64 },
        size: { width: 420, height: 320 }
      })
      unpinnedWindowId = unpinnedCreated.popoutId
      unpinnedPage = await unpinnedPagePromise
      await unpinnedPage.waitForLoadState('domcontentloaded')
      await expect(unpinnedPage.getByTestId('port-popout-shell')).toBeVisible({ timeout: 10_000 })

      const pinnedPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const pinnedCreated = await mainWindow.evaluate(async (request) => {
        return window.devhub.r8.port.openPopout(request)
      }, {
        port: pinnedTarget.port,
        pid: pinnedTarget.pid,
        trigger: 'api' as const,
        mode: 'browserwindow',
        hintPosition: { x: 112, y: 96 },
        size: { width: 440, height: 340 }
      })
      pinnedWindowId = pinnedCreated.popoutId
      pinnedPage = await pinnedPagePromise
      await pinnedPage.waitForLoadState('domcontentloaded')
      await expect(pinnedPage.getByTestId('port-popout-shell')).toBeVisible({ timeout: 10_000 })

      const pinnedRecord = await mainWindow.evaluate(async (windowId) => {
        return window.devhub.r8.popout.pin(windowId, true)
      }, pinnedWindowId)
      expect(pinnedRecord?.pinned).toBe(true)
      const readPinnedNativeWindowState = async (): Promise<{ alwaysOnTop: boolean; visible?: boolean } | boolean> => {
        if (!pinnedPage || pinnedPage.isClosed()) {
          throw new Error('pinned BrowserWindow page was closed before native state check')
        }
        const nativeWindow = await electronApp.browserWindow(pinnedPage)
        return nativeWindow.evaluate(browserWindow => browserWindow.isAlwaysOnTop())
      }
      await expect.poll(readPinnedNativeWindowState, {
        message: '等待 pinned BrowserWindow main-close 前真实切换 always-on-top',
        timeout: 10_000
      }).toBe(true)

      const nativeMainWindow = await electronApp.browserWindow(mainWindow)
      const unpinnedCloseObserved = unpinnedPage.waitForEvent('close', { timeout: 15_000 })
      const mainCloseObserved = mainWindow.waitForEvent('close', { timeout: 15_000 })
      await nativeMainWindow.evaluate(browserWindow => browserWindow.close())
      await mainCloseObserved
      mainWindow = null
      await unpinnedCloseObserved
      unpinnedPage = null

      expect(pinnedPage.isClosed()).toBe(false)
      await expect.poll(async () => {
        if (!pinnedPage || pinnedPage.isClosed()) {
          throw new Error('pinned BrowserWindow page was closed before survival state check')
        }
        const nativeWindow = await electronApp.browserWindow(pinnedPage)
        return nativeWindow.evaluate(browserWindow => ({
          alwaysOnTop: browserWindow.isAlwaysOnTop(),
          visible: browserWindow.isVisible()
        }))
      }, {
        message: '等待主窗口关闭后 pinned BrowserWindow 仍作为真实原生窗口存活',
        timeout: 10_000
      }).toEqual({ alwaysOnTop: true, visible: true })

      const survivalReport = await pinnedPage.evaluate(async ({ pinnedId, unpinnedId }) => {
        const popouts = await window.devhub.r8.popout.list()
        const pinned = popouts.find(popout => popout.windowId === pinnedId) ?? null
        const unpinned = popouts.find(popout => popout.windowId === unpinnedId) ?? null
        return {
          pinnedBridgeState: pinned?.bridgeState ?? null,
          pinnedPinned: pinned?.pinned ?? false,
          unpinnedBridgeState: unpinned?.bridgeState ?? null
        }
      }, {
        pinnedId: pinnedWindowId,
        unpinnedId: unpinnedWindowId
      })
      expect(survivalReport).toEqual({
        pinnedBridgeState: 'connected',
        pinnedPinned: true,
        unpinnedBridgeState: 'closed'
      })
    } finally {
      if (pinnedPage && !pinnedPage.isClosed() && pinnedWindowId) {
        await pinnedPage.evaluate(async (windowId) => {
          await window.devhub.r8.port.closePopout({ popoutId: windowId, reason: 'force' })
        }, pinnedWindowId).catch(() => undefined)
      } else if (mainWindow && !mainWindow.isClosed() && pinnedWindowId) {
        await mainWindow.evaluate(async (windowId) => {
          await window.devhub.r8.port.closePopout({ popoutId: windowId, reason: 'force' })
        }, pinnedWindowId).catch(() => undefined)
      }
      if (mainWindow && !mainWindow.isClosed() && unpinnedWindowId) {
        await mainWindow.evaluate(async (windowId) => {
          await window.devhub.r8.port.closePopout({ popoutId: windowId, reason: 'force' })
        }, unpinnedWindowId).catch(() => undefined)
      }
      if (unpinnedPage && !unpinnedPage.isClosed()) {
        await unpinnedPage.close().catch(() => undefined)
      }
      if (pinnedPage && !pinnedPage.isClosed()) {
        await pinnedPage.close().catch(() => undefined)
      }
      if (harness) await closeR8PortPopoutHarness(harness)
      else if (electronApp) await closeElectronApp(electronApp).catch(() => undefined)
    }
  })

  test('R8.B spec-04 command palette scopes history URI and settings command use real IPC', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let originalHistory: CommandHistoryEntry[] = []
    let protocolRegisteredByTest = false

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      originalHistory = await window.evaluate(async () => window.devhub.r8.command.history())
      await window.evaluate(async () => {
        const mode = await window.devhub.systemProcess.setMode('all')
        if (!mode.ok) throw new Error(mode.reason ?? 'process:set-mode all failed')
        const retry = await window.devhub.scanner.retryScanner('processes')
        if (!retry.success) throw new Error(retry.error ?? 'process scanner retry failed')
        await window.devhub.r8.command.clearHistory('e2e-command-palette')
        await window.devhub.r8.command.addHistory({
          commandId: 'monitor.ai-task',
          confirmedBy: 'e2e-command-palette',
          invokedAt: Date.now() - 2000,
          useCount: 3
        })
      })
      await expect.poll(async () => window?.evaluate(async () => (await window.devhub.r8.command.list()).length) ?? 0, {
        message: '等待真实 scanner-backed command registry 达到 100+ entries',
        timeout: 20_000
      }).toBeGreaterThanOrEqual(100)
      const registryStats = await window.evaluate(async () => {
        const commands = await window.devhub.r8.command.list()
        return {
          total: commands.length,
          runtimeObjectCommands: commands.filter(command => command.handler === 'uri:open' && /^(process|port|window)\.open\./.test(command.id)).length
        }
      })
      expect(registryStats.total).toBeGreaterThanOrEqual(100)
      expect(registryStats.runtimeObjectCommands).toBeGreaterThan(0)

      await window.keyboard.press('Control+K')
      await expect(window.getByTestId('command-palette')).toBeVisible({ timeout: 10_000 })
      const commandInput = window.getByPlaceholder(/命令|command/i)
      await expect(commandInput).toBeFocused({ timeout: 5_000 })

      for (const groupId of ['history', 'monitor', 'navigation', 'ai-action', 'settings']) {
        await expect(window.getByTestId(`cmdk-group-${groupId}`)).toBeVisible({ timeout: 10_000 })
        await expect(window.getByTestId(`cmdk-group-${groupId}-count`)).toHaveText(/^[1-9]\d*$/)
      }
      await expect(window.getByTestId('cmdk-group-history')).toContainText('Open AI tasks')

      await commandInput.fill('@')
      await expect(window.getByTestId('cmdk-scope-filter')).toContainText('AI 范围')
      await expect(window.getByTestId('cmdk-group-ai-action')).toBeVisible()

      await commandInput.fill('#')
      await expect(window.getByTestId('cmdk-scope-filter')).toContainText('对象范围')
      await expect(window.getByTestId('cmdk-group-port')).toBeVisible()

      await commandInput.fill('!')
      await expect(window.getByTestId('cmdk-scope-filter')).toContainText('确认范围')
      await expect(window.getByText('Add port to blocklist')).toBeVisible()

      await commandInput.fill('devhub://port/3000')
      await expect(window.getByText('解析并跳转 URI')).toBeVisible()
      await window.getByText('解析并跳转 URI').click()
      await expect(window.getByTestId('command-palette')).toHaveCount(0, { timeout: 10_000 })

      await window.keyboard.press('Control+K')
      await expect(window.getByTestId('command-palette')).toBeVisible({ timeout: 10_000 })
      await window.getByPlaceholder(/命令|command/i).fill('settings')
      await window.getByText('Open settings').click()
      const settingsDialog = settingsDialogByContract(window)
      await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
      await settingsCategoryButton(settingsDialog, /高级|ADVANCED/i).click()
      await expect(window.getByTestId('custom-command-manager')).toBeVisible({ timeout: 10_000 })
      await window.getByTestId('custom-command-id').fill('custom.e2e.open-dashboard')
      await window.getByTestId('custom-command-label').fill('E2E Open Dashboard')
      await window.getByTestId('custom-command-handler').fill('command:dashboard.open')
      await window.getByTestId('custom-command-shortcut').fill('Ctrl+Shift+D')
      await window.getByTestId('custom-command-save').click()
      await expect(window.getByTestId('custom-command-status')).toContainText('custom.e2e.open-dashboard', { timeout: 10_000 })
      const customCommand = await window.evaluate(async () => {
        return (await window.devhub.r8.command.listCustom()).commands.find(command => command.id === 'custom.e2e.open-dashboard') ?? null
      })
      expect(customCommand).toMatchObject({
        enabled: true,
        handlerScript: 'command:dashboard.open',
        label: 'E2E Open Dashboard',
        shortcut: ['Ctrl', 'Shift', 'D']
      })

      const protocolUri = await window.evaluate(async () => {
        const commands = await window.devhub.r8.command.list()
        const processCommand = commands.find(command =>
          command.id.startsWith('process.open.')
          && typeof command.uri === 'string'
          && command.uri.startsWith('devhub://process/')
        )
        if (!processCommand?.uri) {
          throw new Error('R8.B spec-04 could not find a scanner-backed process URI command')
        }
        return processCommand.uri
      })

      await window.evaluate(() => {
        const host = window as typeof window & Spec04CommandProtocolWindow
        host.__r8Spec04ProtocolCleanup?.()
        host.__r8Spec04ProtocolEvents = []
        host.__r8Spec04ProtocolCleanup = window.devhub.r8.command.onEvent((event) => {
          if (event.type === 'protocol-open') {
            host.__r8Spec04ProtocolEvents?.push(event)
          }
        })
      })

      const protocolWasRegistered = await electronApp.evaluate(({ app }) => app.isDefaultProtocolClient('devhub'))
      if (!protocolWasRegistered) {
        const protocolRegistration = await window.evaluate(async () => {
          return window.devhub.r8.command.registerOsProtocol(true, 'e2e-command-palette')
        })
        expect(protocolRegistration).toMatchObject({
          action: 'register',
          registered: true,
          scheme: 'devhub',
          success: true
        })
        protocolRegisteredByTest = true
      }

      await electronApp.evaluate(async ({ shell }, uri) => {
        await shell.openExternal(uri)
      }, protocolUri)
      await expect.poll(async () => {
        return window?.evaluate((uri) => {
          const host = window as typeof window & Spec04CommandProtocolWindow
          return host.__r8Spec04ProtocolEvents?.some(event => event.uri === uri) ?? false
        }, protocolUri) ?? false
      }, {
        message: '等待系统 devhub:// 协议通过 second-instance 转发到 renderer command event',
        timeout: 20_000
      }).toBe(true)
    } finally {
      if (window && !window.isClosed()) {
        await window.evaluate(async (history) => {
          const host = window as typeof window & Spec04CommandProtocolWindow
          host.__r8Spec04ProtocolCleanup?.()
          delete host.__r8Spec04ProtocolCleanup
          delete host.__r8Spec04ProtocolEvents
          await window.devhub.r8.command.clearHistory('e2e-command-palette-restore')
          for (const entry of history) {
            await window.devhub.r8.command.addHistory(entry)
          }
          await window.devhub.r8.command.saveCustom({
            id: 'custom.e2e.open-dashboard',
            label: 'E2E Open Dashboard',
            handlerScript: 'command:dashboard.open',
            shortcut: [],
            enabled: false,
            confirmedBy: 'e2e-command-palette-cleanup'
          })
          await window.devhub.systemProcess.setMode('dev')
        }, originalHistory).catch(() => undefined)
        if (protocolRegisteredByTest) {
          await window.evaluate(async () => {
            await window.devhub.r8.command.registerOsProtocol(false, 'e2e-command-palette-cleanup')
          }).catch(() => undefined)
        }
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-08 statusbar settings persist through real IPC and live UI', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let originalConfig: StatusbarConfig | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      originalConfig = await window.evaluate(async () => window.devhub.r8.statusbar.getConfig())
      await window.evaluate(async () => {
        await window.devhub.r8.statusbar.reset('e2e-statusbar')
      })

      await expect(window.getByTestId('statusbar')).toBeVisible({ timeout: 15_000 })
      await expect(window.getByTestId('status-tile-cpu')).toBeVisible({ timeout: 15_000 })

      const pushedAggregate = await window.evaluate(async () => {
        return new Promise<{ tileCount: number; badgeCount: number; generatedAt: number } | null>((resolve) => {
          const timer = window.setTimeout(() => {
            unsubscribe()
            resolve(null)
          }, 5_000)
          const unsubscribe = window.devhub.r8.status.onAggregate((aggregate) => {
            window.clearTimeout(timer)
            unsubscribe()
            resolve({
              tileCount: aggregate.tiles.length,
              badgeCount: aggregate.badges.length,
              generatedAt: aggregate.generatedAt
            })
          })
        })
      })
      expect(pushedAggregate).not.toBeNull()
      expect(pushedAggregate?.tileCount).toBeGreaterThanOrEqual(12)
      expect(pushedAggregate?.badgeCount).toBeGreaterThanOrEqual(6)

      await window.getByTestId('sidebar-settings-button').click()
      const dialog = settingsDialogByContract(window)
      await expect(dialog).toBeVisible({ timeout: 5_000 })
      const cpuSetting = dialog.getByTestId('statusbar-setting-tile-cpu')
      await expect(cpuSetting).toBeVisible({ timeout: 15_000 })

      await window.evaluate(() => {
        const source = document.querySelector('[data-testid="statusbar-setting-tile-cmdk"]')
        const target = document.querySelector('[data-testid="statusbar-setting-tile-cpu"]')
        if (!source || !target) throw new Error('R8.B spec-08 statusbar drag targets not found')
        const dataTransfer = new DataTransfer()
        source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }))
      })
      await expect.poll(async () => window!.evaluate(async () => {
        const config = await window.devhub.r8.statusbar.getConfig()
        return [...config.tiles].sort((left, right) => left.order - right.order).map(tile => tile.id).slice(0, 2)
      }), {
        message: '等待 SettingsDialog 拖拽顺序通过 statusbar:set-config 持久化',
        timeout: 10_000
      }).toEqual(['cmdk', 'cpu'])

      await cpuSetting.click()
      await expect.poll(async () => window!.evaluate(async () => {
        const config = await window.devhub.r8.statusbar.getConfig()
        return config.tiles.find(tile => tile.id === 'cpu')?.visible ?? null
      }), {
        message: '等待 SettingsDialog tile 隐藏开关通过 statusbar:set-config 持久化',
        timeout: 10_000
      }).toBe(false)

      await expect(window.getByTestId('status-tile-cpu')).toHaveCount(0, { timeout: 10_000 })
      const aggregateAfterHide = await window.evaluate(async () => window.devhub.r8.status.aggregate())
      expect(aggregateAfterHide.tiles.find(tile => tile.id === 'cpu')).toMatchObject({ visible: false })
    } finally {
      if (window && !window.isClosed() && originalConfig) {
        await window.evaluate(async (config) => {
          await window.devhub.r8.statusbar.setConfig(config)
        }, originalConfig).catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.C spec-07 monitor BrowserWindow covers packaged five-GWT lifecycle', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let monitorPage: Page | null = null
    let monitorWindowId: string | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)
      await closeLiveR8MonitorPopouts(window)

      const monitorPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const opened = await window.evaluate(async () => {
        return window.devhub.r8.monitor.open()
      })
      monitorWindowId = opened.windowId
      expect(opened.success).toBe(true)
      expect(opened.windowState.bounds.w).toBeGreaterThanOrEqual(640)

      monitorPage = await monitorPagePromise
      await monitorPage.waitForLoadState('domcontentloaded')
      await expect.poll(() => monitorPage?.url() ?? '', {
        message: '等待 spec-07 独立 monitor BrowserWindow 携带 r8Popout 查询参数',
        timeout: 10_000
      }).toContain(`r8Popout=${encodeURIComponent(monitorWindowId)}`)
      await expect.poll(() => monitorPage?.url() ?? '', {
        message: 'wait for spec-07 monitor BrowserWindow dedicated renderer entry',
        timeout: 10_000
      }).toContain('monitor.html')
      await navigateMonitorPageToR8Ops(monitorPage)
      await expect.poll(async () => monitorPage?.locator('[data-r8c-monitor-window="true"] [data-tool]').count() ?? 0, {
        message: '等待 monitor BrowserWindow 渲染五个真实 ToolCard',
        timeout: 15_000
      }).toBe(5)

      const monitorBridgeSurface = await monitorPage.evaluate(() => ({
        hasCliApi: Reflect.has(window.devhub.r8, 'cli'),
        hasDevhub: Boolean(window.devhub),
        hasMonitorApi: Boolean(window.devhub.r8.monitor),
        hasPopoutApi: Reflect.has(window.devhub.r8, 'popout'),
        hasProjectsApi: Reflect.has(window.devhub, 'projects'),
        hasSystemProcessApi: Reflect.has(window.devhub, 'systemProcess'),
        monitorKeys: Object.keys(window.devhub.r8.monitor).sort(),
        r8Keys: Object.keys(window.devhub.r8).sort()
      }))
      expect(monitorBridgeSurface).toEqual({
        hasCliApi: false,
        hasDevhub: true,
        hasMonitorApi: true,
        hasPopoutApi: false,
        hasProjectsApi: false,
        hasSystemProcessApi: false,
        monitorKeys: ['close', 'closePopout', 'focusInstance', 'listPopouts', 'onPopoutSnapshotStream', 'onSnapshotStream', 'openPopout', 'returnPopoutToMain', 'setPopoutLayout', 'setWindowPrefs', 'snapshot'],
        r8Keys: ['monitor']
      })
      expect(existsSync(join(process.cwd(), 'out/preload/monitor.cjs'))).toBe(true)
      expect(existsSync(join(process.cwd(), 'out/renderer/monitor.html'))).toBe(true)

      const snapshot = await monitorPage.evaluate(async () => {
        return window.devhub.r8.monitor.snapshot()
      })
      expect(snapshot.cards.map(card => card.tool).sort()).toEqual(['claude', 'codex', 'copilot', 'cursor', 'gemini'])
      expect(snapshot.cards).toHaveLength(5)

      const streamReport = await monitorPage.evaluate(async () => {
        const startedAt = performance.now()
        return new Promise<{ alwaysOnTop: boolean; cardCount: number; elapsedMs: number; opacity: number; timeout: boolean }>((resolve) => {
          let unsubscribe = (): void => undefined
          const timeout = window.setTimeout(() => {
            unsubscribe()
            resolve({ alwaysOnTop: false, cardCount: 0, elapsedMs: performance.now() - startedAt, opacity: 0, timeout: true })
          }, 5_000)
          unsubscribe = window.devhub.r8.monitor.onSnapshotStream(nextSnapshot => {
            window.clearTimeout(timeout)
            unsubscribe()
            resolve({
              alwaysOnTop: nextSnapshot.windowState.alwaysOnTop,
              cardCount: nextSnapshot.cards.length,
              elapsedMs: performance.now() - startedAt,
              opacity: nextSnapshot.windowState.opacity,
              timeout: false
            })
          })
          void window.devhub.r8.monitor.setWindowPrefs({
            alwaysOnTop: true,
            confirmedBy: 'e2e-spec07',
            opacity: 0.82
          })
        })
      })
      expect(streamReport.timeout).toBe(false)
      expect(streamReport.cardCount).toBe(5)
      expect(streamReport.alwaysOnTop).toBe(true)
      expect(Math.round(streamReport.opacity * 100)).toBe(82)
      expect(streamReport.elapsedMs).toBeLessThan(5_000)

      const nativeMonitorWindow = await electronApp.browserWindow(monitorPage)
      await expect.poll(async () => nativeMonitorWindow.evaluate(browserWindow => browserWindow.isAlwaysOnTop()), {
        message: '等待 spec-07 always-on-top 偏好真实应用到 monitor BrowserWindow',
        timeout: 10_000
      }).toBe(true)
      await expect.poll(async () => nativeMonitorWindow.evaluate(browserWindow => Math.round(browserWindow.getOpacity() * 100)), {
        message: '等待 spec-07 opacity 偏好真实应用到 monitor BrowserWindow',
        timeout: 10_000
      }).toBe(82)

      const nativeMainWindow = await electronApp.browserWindow(window)
      await nativeMainWindow.evaluate(browserWindow => browserWindow.close())
      await expect.poll(() => monitorPage?.isClosed() ?? true, {
        message: '主窗关闭后 monitor BrowserWindow 必须继续存活',
        timeout: 10_000
      }).toBe(false)
      await expect(monitorPage.locator('[data-r8c-monitor-dedicated="true"]')).toBeVisible({ timeout: 10_000 })
      const snapshotAfterMainClose = await monitorPage.evaluate(async () => {
        return window.devhub.r8.monitor.snapshot()
      })
      expect(snapshotAfterMainClose.cards).toHaveLength(5)
    } finally {
      if (window && !window.isClosed()) {
        await closeLiveR8MonitorPopouts(window).catch(() => undefined)
      } else if (monitorPage && !monitorPage.isClosed()) {
        await closeLiveR8MonitorPopouts(monitorPage).catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-07 theme decoration custom SVG and sound config use real IPC', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let uploadedId: string | null = null
    let originalAppearance: unknown = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      originalAppearance = await window.evaluate(async () => {
        return (await window.devhub.settings.get()).appearance
      })

      await window.getByTestId('sidebar-settings-button').click()
      const dialog = settingsDialogByContract(window)
      await expect(dialog).toBeVisible({ timeout: 10_000 })
      await expect(dialog.getByTestId('custom-svg-uploader')).toBeVisible({ timeout: 10_000 })
      const decorationList = await window.evaluate(async () => window.devhub.r8.themeDecoration.list())
      expect(decorationList.kinds.filter(kind => kind !== 'none' && kind !== 'custom-svg')).toHaveLength(8)

      const customSvgUploader = dialog.getByTestId('custom-svg-uploader')
      await dialog.getByTestId('svg-upload').setInputFiles(join('e2e', 'fixtures', 'theme-safe.svg'))
      await expect.poll(async () => customSvgUploader.textContent(), {
        message: '等待安全 SVG 经 renderer 与 main 双重校验后保存',
        timeout: 10_000
      }).toContain('已保存 theme-safe.svg')

      const uploadState = await window.evaluate(async () => {
        const list = await window.devhub.r8.themeDecoration.listCustomSvg()
        const entry = list.items.find(item => item.name === 'theme-safe.svg') ?? null
        return {
          entry,
          listCount: list.items.length,
          settingsDecoration: (await window.devhub.settings.get()).appearance.decoration
        }
      })
      expect(uploadState.entry).not.toBeNull()
      uploadedId = uploadState.entry?.id ?? null
      expect(uploadState.entry?.sanitizedContent).toContain('<svg')
      expect(uploadState.settingsDecoration).toMatchObject({ kind: 'custom-svg', customSvgId: uploadedId })

      await window.evaluate(async (customSvgId) => {
        if (!customSvgId) throw new Error('customSvgId missing')
        const settings = await window.devhub.settings.get()
        const config = {
          kind: 'custom-svg',
          customSvgId,
          opacity: 0.22,
          positions: ['global-background', 'card-background', 'detail-panel-background', 'statusbar-background', 'empty-state', 'header'],
          blendMode: 'normal',
          scale: 1,
          motionRespect: true
        }
        await window.devhub.r8.themeDecoration.set(config)
        await window.devhub.settings.update({ appearance: { ...settings.appearance, decoration: config } })
        window.dispatchEvent(new CustomEvent('devhub:theme-decoration-change', { detail: config }))
      }, uploadedId)
      await expect(window.getByTestId('theme-decoration-custom-svg').first()).toBeVisible({ timeout: 10_000 })
      await expect.poll(async () => {
        return window.evaluate(() => {
          const positions = Array.from(document.querySelectorAll<HTMLElement>('[data-decoration-position]'))
            .map(element => element.dataset.decorationPosition)
            .filter((value): value is string => typeof value === 'string')
          return {
            positions,
            hasCardOrEmpty: positions.includes('card-background') || positions.includes('empty-state')
          }
        })
      }, { timeout: 10_000 }).toMatchObject({
        positions: expect.arrayContaining(['global-background', 'detail-panel-background', 'statusbar-background', 'header']),
        hasCardOrEmpty: true
      })

      await dialog.getByTestId('svg-upload').setInputFiles(join('e2e', 'fixtures', 'theme-malicious.svg'))
      await expect(dialog.getByText(/禁止标签：script/)).toBeVisible({ timeout: 10_000 })
      const postRejectCount = await window.evaluate(async () => {
        return (await window.devhub.r8.themeDecoration.listCustomSvg()).items.length
      })
      expect(postRejectCount).toBe(uploadState.listCount)

      const soundConfig = await window.evaluate(async () => {
        const config = {
          themeId: 'cyberpunk',
          enabled: true,
          volume: 0.25,
          events: {
            hover: 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='
          }
        }
        await window.devhub.r8.themeDecoration.setSoundConfig(config)
        return window.devhub.r8.themeDecoration.getSoundConfig('cyberpunk')
      })
      expect(soundConfig).toMatchObject({ themeId: 'cyberpunk', enabled: true, volume: 0.25 })
      expect(soundConfig.events.hover).toMatch(/^data:audio\/wav;base64,/)
    } finally {
      if (window && !window.isClosed()) {
        await window.evaluate(async ({ appearance, customSvgId }) => {
          if (customSvgId) await window.devhub.r8.themeDecoration.removeCustomSvg(customSvgId, 'theme-decoration-e2e-cleanup')
          if (appearance) {
            await window.devhub.settings.update({ appearance })
            window.dispatchEvent(new CustomEvent('devhub:theme-decoration-change', { detail: appearance.decoration }))
          }
        }, { appearance: originalAppearance, customSvgId: uploadedId }).catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.C spec-08 monitor tool popouts cover packaged five-GWT layout return and stream survival', async () => {
    test.setTimeout(150_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let monitorPage: Page | null = null
    let claudePage: Page | null = null
    let codexPage: Page | null = null
    let claudePopoutId: string | null = null
    let codexPopoutId: string | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)
      await closeLiveR8MonitorPopouts(window)

      const monitorPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const openedMonitor = await window.evaluate(async () => {
        return window.devhub.r8.monitor.open()
      })
      expect(openedMonitor.success).toBe(true)
      monitorPage = await monitorPagePromise
      await monitorPage.waitForLoadState('domcontentloaded')
      await navigateMonitorPageToR8Ops(monitorPage)

      const claudePagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const openedClaude = await monitorPage.evaluate(async () => {
        return window.devhub.r8.monitor.openPopout('claude', 'compact')
      })
      claudePopoutId = openedClaude.popoutId
      expect(openedClaude.success).toBe(true)
      expect(openedClaude.popout.tool).toBe('claude')
      expect(openedClaude.popout.miniLayout).toBe('compact')

      claudePage = await claudePagePromise
      await claudePage.waitForLoadState('domcontentloaded')
      await expect.poll(() => claudePage?.url() ?? '', {
        message: '等待 claude monitor tool popout 使用独立 BrowserWindow route',
        timeout: 10_000
      }).toContain('target=claude')
      await expect.poll(() => claudePage?.url() ?? '', {
        message: 'wait for claude monitor tool popout dedicated renderer entry',
        timeout: 10_000
      }).toContain('monitor-popout.html')
      await waitForDedicatedMonitorPopout(claudePage, 'claude', 'compact')

      const claudeBridgeSurface = await claudePage.evaluate(() => ({
        hasCliApi: Reflect.has(window.devhub.r8, 'cli'),
        hasDevhub: Boolean(window.devhub),
        hasMonitorApi: Boolean(window.devhub.r8.monitor),
        hasPopoutApi: Reflect.has(window.devhub.r8, 'popout'),
        hasProjectsApi: Reflect.has(window.devhub, 'projects'),
        hasSystemProcessApi: Reflect.has(window.devhub, 'systemProcess'),
        monitorKeys: Object.keys(window.devhub.r8.monitor).sort(),
        r8Keys: Object.keys(window.devhub.r8).sort()
      }))
      expect(claudeBridgeSurface).toEqual({
        hasCliApi: false,
        hasDevhub: true,
        hasMonitorApi: true,
        hasPopoutApi: false,
        hasProjectsApi: false,
        hasSystemProcessApi: false,
        monitorKeys: ['closePopout', 'focusInstance', 'listPopouts', 'onPopoutSnapshotStream', 'returnPopoutToMain', 'setPopoutLayout', 'snapshot'],
        r8Keys: ['monitor']
      })
      expect(existsSync(join(process.cwd(), 'out/preload/monitor-popout.cjs'))).toBe(true)
      expect(existsSync(join(process.cwd(), 'out/renderer/monitor-popout.html'))).toBe(true)

      const codexPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const openedCodex = await monitorPage.evaluate(async () => {
        return window.devhub.r8.monitor.openPopout('codex', 'compact')
      })
      codexPopoutId = openedCodex.popoutId
      expect(openedCodex.success).toBe(true)
      expect(openedCodex.popout.tool).toBe('codex')

      codexPage = await codexPagePromise
      await codexPage.waitForLoadState('domcontentloaded')
      await waitForDedicatedMonitorPopout(codexPage, 'codex', 'compact')

      const activeToolPopouts = await monitorPage.evaluate(async () => {
        return (await window.devhub.r8.monitor.listPopouts()).map(popout => ({
          bridgeState: popout.bridgeState,
          layout: popout.miniLayout,
          tool: popout.tool,
          windowId: popout.windowId
        }))
      })
      expect(activeToolPopouts.filter(popout => popout.bridgeState !== 'closed').map(popout => popout.tool).sort()).toEqual(['claude', 'codex'])

      await claudePage.locator('[data-tool="claude"]').getByRole('button', { name: '布局' }).click()
      await claudePage.getByRole('menuitem', { name: '仅事件' }).click()
      await expect(claudePage.locator('[data-tool="claude"][data-layout="events-only"]')).toBeVisible({ timeout: 10_000 })
      await expect(claudePage.locator('[data-monitor-popout-events="claude"]')).toBeVisible({ timeout: 10_000 })
      await expect(claudePage.locator('[data-tool="claude"] [role="progressbar"]')).toHaveCount(0)
      const claudeLayout = await claudePage.evaluate(async (popoutId) => {
        return (await window.devhub.r8.monitor.listPopouts()).find(popout => popout.windowId === popoutId)?.miniLayout ?? null
      }, claudePopoutId)
      expect(claudeLayout).toBe('events-only')

      const claudeClose = claudePage.waitForEvent('close', { timeout: 10_000 })
      await claudePage.locator('[data-tool="claude"]').dispatchEvent('dblclick')
      await claudeClose
      claudePage = null
      const afterReturn = await monitorPage.evaluate(async () => {
        return (await window.devhub.r8.monitor.listPopouts()).map(popout => ({ bridgeState: popout.bridgeState, tool: popout.tool }))
      })
      expect(afterReturn.some(popout => popout.tool === 'claude' && popout.bridgeState !== 'closed')).toBe(false)
      expect(afterReturn.some(popout => popout.tool === 'codex' && popout.bridgeState !== 'closed')).toBe(true)

      const monitorClose = monitorPage.waitForEvent('close', { timeout: 10_000 })
      await window.evaluate(async () => {
        await window.devhub.r8.monitor.close()
      })
      await monitorClose
      monitorPage = null

      const streamAfterMainMonitorClose = await codexPage.evaluate(async (popoutId) => {
        return new Promise<{ timeout: boolean; tool: string | null }>((resolve) => {
          let unsubscribe = (): void => undefined
          const timeout = window.setTimeout(() => {
            unsubscribe()
            resolve({ timeout: true, tool: null })
          }, 5_000)
          unsubscribe = window.devhub.r8.monitor.onPopoutSnapshotStream(card => {
            window.clearTimeout(timeout)
            unsubscribe()
            resolve({
              timeout: false,
              tool: card.tool
            })
          })
          void window.devhub.r8.monitor.setPopoutLayout(popoutId, 'progress-only')
        })
      }, codexPopoutId)
      expect(streamAfterMainMonitorClose.timeout).toBe(false)
      expect(streamAfterMainMonitorClose.tool).toBe('codex')
      await expect(codexPage.locator('[data-tool="codex"][data-layout="progress-only"]')).toBeVisible({ timeout: 10_000 })
    } finally {
      if (window && !window.isClosed()) {
        await closeLiveR8MonitorPopouts(window).catch(() => undefined)
      } else if (codexPage && !codexPage.isClosed()) {
        await closeLiveR8MonitorPopouts(codexPage).catch(() => undefined)
      }
      if (claudePage && !claudePage.isClosed()) {
        await claudePage.close().catch(() => undefined)
      }
      if (codexPage && !codexPage.isClosed()) {
        await codexPage.close().catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-10 retires Window batch preload and exposes exact-target operations', async () => {
    test.setTimeout(90_000)
    let electronApp: ElectronApplication | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      await dismissAutoDiscoveryIfPresent(launch.window)

      const contract = await launch.window.evaluate(() => {
        const api = window.devhub.windowManager as unknown as Record<string, unknown>
        return {
          hasBatchCancel: Reflect.has(api, 'batchCancel'),
          hasBatchOp: Reflect.has(api, 'batchOp'),
          hasBatchProgress: Reflect.has(api, 'onBatchProgress'),
          hasBatchUndo: Reflect.has(api, 'batchUndo'),
          hasExecuteExact: typeof api.executeExact === 'function',
          hasResolveTarget: typeof api.resolveTarget === 'function'
        }
      })
      expect(contract).toEqual({
        hasBatchCancel: false,
        hasBatchOp: false,
        hasBatchProgress: false,
        hasBatchUndo: false,
        hasExecuteExact: true,
        hasResolveTarget: true
      })
    } finally {
      if (electronApp) await closeElectronApp(electronApp).catch(() => undefined)
    }
  })

  test('ASSERT_WINDOW_EXACT_OPS resolves generations and executes minimize restore close', async () => {
    test.setTimeout(150_000)
    let electronApp: ElectronApplication | null = null
    let minimizeProbeId: number | null = null
    let closeProbeId: number | null = null
    const suffix = Date.now()
    const titles = {
      minimize: `DevHub ASSERT_WINDOW_EXACT_OPS minimize ${suffix}`,
      close: `DevHub ASSERT_WINDOW_EXACT_OPS close ${suffix}`
    }

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      const { window } = launch
      await dismissAutoDiscoveryIfPresent(window)
      minimizeProbeId = await createRealBrowserWindowWithTitle(electronApp, titles.minimize)
      closeProbeId = await createRealBrowserWindowWithTitle(electronApp, titles.close)

      await expect.poll(async () => window.evaluate(async (expectedTitles) => {
        const scan = await window.devhub.windowManager.scan(false)
        return (scan.data ?? []).filter(row => Object.values(expectedTitles).includes(row.title)).length
      }, titles), {
        message: 'wait for exact-operation probe BrowserWindows to enter WindowManager inventory',
        timeout: 30_000,
        intervals: [500, 750, 1000]
      }).toBe(2)

      const exactRows = await window.evaluate(async (expectedTitles) => {
        const scan = await window.devhub.windowManager.scan(false)
        const rows = scan.data ?? []
        return {
          minimize: rows.find(candidate => candidate.title === expectedTitles.minimize) ?? null,
          close: rows.find(candidate => candidate.title === expectedTitles.close) ?? null
        }
      }, titles)
      if (!exactRows.minimize || !exactRows.close) {
        throw new Error('Exact Window probes are missing from the WindowManager inventory')
      }
      const minimizeRequest = createExactWindowTargetResolutionRequest(exactRows.minimize, crypto.randomUUID())
      const closeRequest = createExactWindowTargetResolutionRequest(exactRows.close, crypto.randomUUID())
      if (!minimizeRequest || !closeRequest) {
        throw new Error('Exact Window probes are missing their inventory leases')
      }
      const exactTargets = await window.evaluate(async (requests) => {
        const resolve = async (request: typeof requests.minimize) => {
          const resolution = await window.devhub.windowManager.resolveTarget(request)
          if (resolution.status !== 'resolved') {
            throw new Error(`Exact Window probe did not resolve: ${resolution.status}`)
          }
          return resolution.target
        }
        return {
          minimize: await resolve(requests.minimize),
          close: await resolve(requests.close)
        }
      }, { minimize: minimizeRequest, close: closeRequest })

      const minimized = await window.evaluate(target => window.devhub.windowManager.executeExact({
        target,
        operation: 'minimize',
        confirmedBy: 'e2e-window-exact-controls'
      }), exactTargets.minimize)
      expect(minimized.success).toBe(true)
      await expect.poll(() => electronApp!.evaluate(({ BrowserWindow }, id) => (
        BrowserWindow.fromId(id)?.isMinimized() ?? false
      ), minimizeProbeId!), { timeout: 15_000 }).toBe(true)

      const restored = await window.evaluate(target => window.devhub.windowManager.executeExact({
        target,
        operation: 'restore',
        confirmedBy: 'e2e-window-exact-controls'
      }), exactTargets.minimize)
      expect(restored.success).toBe(true)
      await expect.poll(() => electronApp!.evaluate(({ BrowserWindow }, id) => (
        BrowserWindow.fromId(id)?.isMinimized() ?? true
      ), minimizeProbeId!), { timeout: 15_000 }).toBe(false)

      const closed = await window.evaluate(target => window.devhub.windowManager.executeExact({
        target,
        operation: 'close',
        confirmedBy: 'e2e-window-exact-confirm-dialog'
      }), exactTargets.close)
      expect(closed.success).toBe(true)
      await expect.poll(() => electronApp!.evaluate(({ BrowserWindow }, id) => {
        const probe = BrowserWindow.fromId(id)
        return !probe || probe.isDestroyed()
      }, closeProbeId!), { timeout: 15_000 }).toBe(true)
    } finally {
      if (electronApp) {
        await closeRealBrowserWindowById(electronApp, minimizeProbeId)
        await closeRealBrowserWindowById(electronApp, closeProbeId)
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-15 locale switch persists and updates command palette copy', async () => {
    test.setTimeout(120_000)
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let cleanupWindow: Page | null = null

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      cleanupWindow = firstLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)
      await cleanupWindow.evaluate(async () => {
        await window.devhub.i18n.setLocale('zh-CN')
      })
      await cleanupWindow.reload({ waitUntil: 'domcontentloaded' })
      await dismissAutoDiscoveryIfPresent(cleanupWindow)
      await expect.poll(async () => cleanupWindow?.evaluate(() => document.documentElement.getAttribute('lang') ?? '') ?? '', {
        message: '等待 spec-15 默认 zh-CN locale 应用到 html lang',
        timeout: 10_000
      }).toBe('zh-CN')

      await cleanupWindow.getByTestId('sidebar-settings-button').click()
      const settingsDialog = settingsDialogByContract(cleanupWindow)
      await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
      await settingsCategoryButton(settingsDialog, /高级|ADVANCED/i).click()
      const localeSwitcher = cleanupWindow.getByTestId('locale-switcher')
      await expect(localeSwitcher).toBeVisible({ timeout: 10_000 })
      await expect(localeSwitcher).toContainText('语言与区域')

      await cleanupWindow.locator('#locale-switcher-select').selectOption('en-US')
      await expect.poll(async () => cleanupWindow?.evaluate(() => document.documentElement.getAttribute('lang') ?? '') ?? '', {
        message: '等待 en-US locale 热切换到 html lang',
        timeout: 10_000
      }).toBe('en-US')
      await expect(localeSwitcher).toContainText('Language and Region')

      await cleanupWindow.keyboard.press('Escape')
      await cleanupWindow.evaluate(() => {
        window.dispatchEvent(new CustomEvent('devhub:open-command-palette'))
      })
      const commandPalette = cleanupWindow.getByTestId('command-palette')
      await expect(commandPalette).toBeVisible({ timeout: 10_000 })
      await expect(commandPalette.getByPlaceholder('Type a command, URI, or search...')).toBeVisible()

      const firstStoredLocale = await cleanupWindow.evaluate(async () => {
        return window.devhub.i18n.getLocale()
      })
      expect(firstStoredLocale.locale).toBe('en-US')

      await closeElectronApp(firstApp)
      firstApp = null
      cleanupWindow = null

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      cleanupWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      await expect.poll(async () => cleanupWindow?.evaluate(() => document.documentElement.getAttribute('lang') ?? '') ?? '', {
        message: '等待重启后 en-US locale 从 LocaleStore 恢复',
        timeout: 10_000
      }).toBe('en-US')
      const secondStoredLocale = await cleanupWindow.evaluate(async () => {
        return window.devhub.i18n.getLocale()
      })
      expect(secondStoredLocale.locale).toBe('en-US')
    } finally {
      if (cleanupWindow && !cleanupWindow.isClosed()) {
        await cleanupWindow.evaluate(async () => {
          await window.devhub.i18n.setLocale('zh-CN')
        }).catch(() => undefined)
      }
      if (secondApp) {
        await closeElectronApp(secondApp).catch(() => undefined)
      }
      if (firstApp) {
        await closeElectronApp(firstApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-16 a11y runtime exposes real IPC keyboard path and zero critical axe violations', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      await expect.poll(async () => window?.evaluate(async () => {
        try {
          const prefs = await window.devhub.r8.a11y.getPrefs()
          return typeof prefs.largeText === 'boolean'
        } catch {
          return false
        }
      }) ?? false, {
        message: '等待 a11y concrete IPC handler 注册完成',
        timeout: 15_000
      }).toBe(true)

      await window.evaluate(async () => {
        await window.devhub.i18n.setLocale('zh-CN')
        const prefs = await window.devhub.r8.a11y.getPrefs()
        await window.devhub.r8.a11y.setPrefs({
          ...prefs,
          largeText: true,
          focusRingThickness: 'thick',
          screenReaderOptimized: true
        })
        window.dispatchEvent(new Event('devhub:a11y-prefs-changed'))
      })

      await expect.poll(async () => window?.evaluate(() => document.documentElement.dataset.a11yLargeText) ?? '', {
        message: '等待 a11y prefs 通过真实 IPC 持久化并应用到 html dataset',
        timeout: 10_000
      }).toBe('true')
      await expect.poll(async () => window?.evaluate(() => document.documentElement.dataset.a11yFocusRing) ?? '', {
        message: '等待 focus ring thickness 应用到 html dataset',
        timeout: 10_000
      }).toBe('thick')

      await expect(window.locator('#main-content[role="main"]')).toBeVisible()
      await expect(window.getByTestId('a11y-live-polite')).toHaveAttribute('aria-live', 'polite')
      await expect(window.getByTestId('a11y-live-assertive')).toHaveAttribute('aria-live', 'assertive')

      await window.keyboard.press('Tab')
      await expect(window.getByText('跳到主内容')).toBeVisible()

      await window.keyboard.press('Control+K')
      const commandPalette = window.getByTestId('command-palette')
      await expect(commandPalette).toBeVisible({ timeout: 10_000 })
      await expect(commandPalette.getByPlaceholder('输入命令、URI 或搜索词...')).toBeFocused()
      await window.keyboard.press('Escape')
      await expect(commandPalette).toBeHidden({ timeout: 10_000 })

      const runtime = await window.evaluate(async () => ({
        prefs: await window.devhub.r8.a11y.getPrefs(),
        osPrefs: await window.devhub.r8.a11y.osPrefs(),
        selfCheck: await window.devhub.r8.a11y.runSelfCheck()
      }))
      expect(runtime.prefs.largeText).toBe(true)
      expect(runtime.prefs.focusRingThickness).toBe('thick')
      expect(typeof runtime.osPrefs.reducedMotion).toBe('boolean')
      expect(runtime.selfCheck.axeExecuted).toBe(false)
      expect(runtime.selfCheck.warnings.some((warning: string) => warning.includes('pnpm a11y:audit'))).toBe(true)

      const axeSummary = await scanCriticalAxeViolations(window, 'main-shell')
      expect(axeSummary.criticalViolations).toEqual([])
    } finally {
      if (window && !window.isClosed()) {
        await window.evaluate(async () => {
          const prefs = await window.devhub.r8.a11y.getPrefs()
          await window.devhub.r8.a11y.setPrefs({
            ...prefs,
            largeText: false,
            focusRingThickness: 'normal',
            screenReaderOptimized: false
          })
        }).catch(() => undefined)
        await window.evaluate(async () => {
          await window.devhub.i18n.setLocale('zh-CN')
        }).catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-16 multi-surface live axe critical violations stay zero', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null

    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      const scans: AxeScanSummary[] = []
      scans.push(await scanCriticalAxeViolations(window, 'home-main-shell'))

      await buttonByText(window, '监控').click()
      await expect(window.getByRole('heading', { name: '系统监控' })).toBeVisible({ timeout: 15_000 })
      scans.push(await scanCriticalAxeViolations(window, 'monitor-process-surface'))

      await window.getByTestId('nav-dashboard').click()
      await expect(
        window.locator('[data-testid="dashboard-page"], [data-testid="dashboard-disabled-page"]')
      ).toBeVisible({ timeout: 15_000 })
      scans.push(await scanCriticalAxeViolations(window, 'dashboard-route'))

      await window.getByTestId('sidebar-settings-button').click()
      const settingsDialog = settingsDialogByContract(window)
      await expect(settingsDialog).toBeVisible({ timeout: 10_000 })
      scans.push(await scanCriticalAxeViolations(window, 'settings-dialog'))

      await window.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden({ timeout: 10_000 })
      await window.keyboard.press('Control+K')
      const commandPalette = window.getByTestId('command-palette')
      await expect(commandPalette).toBeVisible({ timeout: 10_000 })
      scans.push(await scanCriticalAxeViolations(window, 'command-palette'))

      expect(scans.map(scan => scan.label)).toEqual([
        'home-main-shell',
        'monitor-process-surface',
        'dashboard-route',
        'settings-dialog',
        'command-palette'
      ])
      expect(scans.flatMap(scan => scan.criticalViolations)).toEqual([])
    } finally {
      if (window && !window.isClosed()) {
        await window.keyboard.press('Escape').catch(() => undefined)
        await window.evaluate(async () => {
          await window.devhub.i18n.setLocale('zh-CN')
        }).catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })

  test('P4.1 真实窗口长标题可截断、tooltip 与 marquee 且不撑破卡片', async () => {
    test.setTimeout(90_000)
    const longTitle = ('DevHub P4.1 Real Long Title ' + Date.now() + ' - ' + 'Nested terminal / pnpm build / electron-vite / attached topology verification '.repeat(3)).trim()
    const truncatedTitle = longTitle.slice(0, 40) + '…'
    const stableTitlePrefix = longTitle.slice(0, 32)
    const { electronApp, window } = await launchApp()
    let probeWindowId: number | null = null

    try {
      probeWindowId = await createRealBrowserWindowWithTitle(electronApp, longTitle)
      await dismissAutoDiscoveryIfPresent(window)

      await buttonByText(window, '监控').click()
      await buttonByText(window, '窗口').click()
      await expect(window.getByRole('heading', { name: '窗口管理' })).toBeVisible({ timeout: 15000 })

      await expect.poll(async () => window.evaluate(async (title) => {
        const result = await window.devhub.windowManager.scan(false)
        return result.data?.some((item) => item.title === title) ?? false
      }, longTitle), {
        message: '等待真实 BrowserWindow 进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBe(true)

      await window.locator('button[title="刷新"]').click()
      await window.getByPlaceholder('搜索窗口...').fill(longTitle.slice(0, 52))

      const titleCell = window.locator('[data-testid="window-title-cell"]').filter({ hasText: stableTitlePrefix }).first()
      await expect(titleCell).toBeVisible({ timeout: 15000 })
      await expect(titleCell).toHaveAttribute('title', longTitle)
      await expect(titleCell).toHaveText(truncatedTitle)

      const layoutBefore = await titleCell.evaluate((element) => {
        const card = element.closest('.monitor-card') as HTMLElement | null
        const titleRect = (element as HTMLElement).getBoundingClientRect()
        const cardRect = card?.getBoundingClientRect()
        return {
          cardHeight: cardRect?.height ?? 0,
          cardWidth: cardRect?.width ?? 0,
          titleHeight: titleRect.height
        }
      })
      expect(layoutBefore.cardHeight).toBeGreaterThanOrEqual(86)
      expect(layoutBefore.cardWidth).toBeGreaterThan(250)
      expect(layoutBefore.titleHeight).toBeLessThanOrEqual(28)

      await titleCell.click()
      await window.waitForTimeout(80)
      await titleCell.click()
      await expect(titleCell).toHaveAttribute('data-marquee-active', 'true')
      await expect(titleCell).toHaveText(longTitle)
      const marqueeHeight = await titleCell.evaluate((element) => (element as HTMLElement).getBoundingClientRect().height)
      expect(Math.abs(marqueeHeight - layoutBefore.titleHeight)).toBeLessThanOrEqual(6)

      await titleCell.click()
      await window.waitForTimeout(80)
      await titleCell.click()
      await expect(titleCell).toHaveAttribute('data-marquee-active', 'false')
      await expect(titleCell).toHaveText(truncatedTitle)
      await expect(titleCell).toHaveAttribute('title', longTitle)
    } finally {
      await closeRealBrowserWindowById(electronApp, probeWindowId)
      await closeElectronApp(electronApp)
    }
  })

  test('P4.2-a AI 窗口别名可真实应用外部标题并跨重启恢复', async () => {
    test.setTimeout(120_000)
    const unique = Date.now()
    const originalTitle = ('DevHub P4 Alias Window ' + unique).trim()
    const aliasName = ('验收别名 ' + unique).trim()
    const aliasId = 'e2e-p42a-' + unique
    const expectedAppliedTitle = '[Claude Code-' + aliasName + '] ' + originalTitle
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let firstWindow: Page | null = null
    let secondWindow: Page | null = null
    let probeWindowId: number | null = null
    let targetHwnd = 0
    let targetPid = 0

    try {
      const launched = await launchApp()
      firstApp = launched.electronApp
      firstWindow = launched.window
      probeWindowId = await createRealBrowserWindowWithTitle(firstApp, originalTitle)
      await dismissAutoDiscoveryIfPresent(firstWindow)

      await expect.poll(async () => {
        const match = await firstWindow!.evaluate(async (title) => {
          const result = await window.devhub.windowManager.scan(false)
          const item = result.data?.find((row) => row.title === title)
          return item ? { hwnd: item.hwnd, pid: item.pid, title: item.title } : null
        }, originalTitle)
        targetHwnd = match?.hwnd ?? 0
        targetPid = match?.pid ?? 0
        return targetHwnd > 0 && targetPid > 0
      }, {
        message: '等待真实 AI 别名目标窗口进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBe(true)

      const renameReport = await firstWindow.evaluate(async ({ aliasId, aliasName, hwnd, originalTitle, pid }) => {
        await window.devhub.aiAlias.remove(aliasId).catch(() => false)
        const alias = {
          id: aliasId,
          alias: aliasName,
          matchCriteria: {
            pid,
            titlePrefix: originalTitle.slice(0, 30),
            toolType: 'claude-code' as const,
            workingDir: 'D:/Desktop/CREATOR ONE/devhub'
          },
          createdAt: Date.now(),
          lastMatchedAt: Date.now(),
          autoGenerated: false
        }
        const result = await window.devhub.aiAlias.renameAndApply({
          alias,
          newName: aliasName,
          hwnd,
          pid,
          toolType: 'claude-code',
          toolDisplayName: 'Claude Code',
          originalTitle,
          applyToExternalWindow: true,
          requestedAt: Date.now()
        })
        const aliases = await window.devhub.aiAlias.getAll()
        const savedAlias = aliases.find((item) => item.id === aliasId) ?? null
        const scan = await window.devhub.windowManager.scan(false)
        const renamedWindow = scan.data?.find((item) => item.hwnd === hwnd) ?? null
        return { result, savedAlias, renamedWindow }
      }, { aliasId, aliasName, hwnd: targetHwnd, originalTitle, pid: targetPid })

      expect(renameReport.result.success).toBe(true)
      expect(renameReport.result.titleApplied).toBe(true)
      expect(renameReport.result.appliedTitle).toBe(expectedAppliedTitle)
      expect(renameReport.savedAlias?.alias).toBe(aliasName)
      expect(renameReport.savedAlias?.autoGenerated).toBe(false)
      expect(renameReport.savedAlias?.appliedExternalTitle?.hwnd).toBe(targetHwnd)
      expect(renameReport.savedAlias?.appliedExternalTitle?.appliedTitle).toBe(expectedAppliedTitle)
      expect(renameReport.savedAlias?.matchCriteria.pid).toBeUndefined()
      expect(renameReport.savedAlias?.matchCriteria.toolType).toBe('claude-code')
      expect(renameReport.savedAlias?.matchCriteria.titlePrefix).toBe(originalTitle.slice(0, 30))
      expect(renameReport.renamedWindow?.title).toBe(expectedAppliedTitle)

      await closeRealBrowserWindowById(firstApp, probeWindowId)
      probeWindowId = null
      await closeElectronApp(firstApp)
      firstApp = null

      const relaunched = await launchApp()
      secondApp = relaunched.electronApp
      secondWindow = relaunched.window
      await dismissAutoDiscoveryIfPresent(secondWindow)

      const restoredAlias = await secondWindow.evaluate(async (aliasId) => {
        const aliases = await window.devhub.aiAlias.getAll()
        return aliases.find((item) => item.id === aliasId) ?? null
      }, aliasId)

      expect(restoredAlias?.alias).toBe(aliasName)
      expect(restoredAlias?.autoGenerated).toBe(false)
      expect(restoredAlias?.appliedExternalTitle?.appliedTitle).toBe(expectedAppliedTitle)
      expect(restoredAlias?.matchCriteria.pid).toBeUndefined()

      const removed = await secondWindow.evaluate(async (aliasId) => window.devhub.aiAlias.remove(aliasId), aliasId)
      expect(removed).toBe(true)
    } finally {
      if (firstApp) {
        await closeRealBrowserWindowById(firstApp, probeWindowId)
        await closeElectronApp(firstApp).catch(() => undefined)
      }
      if (secondApp) {
        if (secondWindow) {
          await secondWindow.evaluate(async (aliasId) => window.devhub.aiAlias.remove(aliasId), aliasId).catch(() => undefined)
        }
        await closeElectronApp(secondApp).catch(() => undefined)
      }
    }
  })

  test('P4.2-c-2 窗口布局可真实保存快照恢复快照并撤销', async () => {
    test.setTimeout(120_000)
    const unique = Date.now()
    const titles = [
      'DevHub P4 Layout Window A ' + unique,
      'DevHub P4 Layout Window B ' + unique
    ]
    const snapshotName = 'E2E P4 Layout Snapshot ' + unique
    const { electronApp, window } = await launchApp()
    const probeWindowIds: number[] = []

    const rectDistance = (
      actual: { x: number; y: number; width: number; height: number },
      expected: { x: number; y: number; width: number; height: number }
    ) => Math.max(
      Math.abs(actual.x - expected.x),
      Math.abs(actual.y - expected.y),
      Math.abs(actual.width - expected.width),
      Math.abs(actual.height - expected.height)
    )

    try {
      for (const title of titles) {
        probeWindowIds.push(await createRealBrowserWindowWithTitle(electronApp, title))
      }
      await dismissAutoDiscoveryIfPresent(window)

      let targets: Array<{
        hwnd: number
        title: string
        rect: { x: number; y: number; width: number; height: number }
      }> = []
      await expect.poll(async () => {
        const rows = await window.evaluate(async (titles) => {
          const result = await window.devhub.windowManager.scan(false)
          return titles
            .map((title) => result.data?.find((row) => row.title === title) ?? null)
            .filter((row): row is NonNullable<typeof row> => Boolean(row))
            .map((row) => ({ hwnd: row.hwnd, title: row.title, rect: row.rect }))
        }, titles)
        targets = rows
        return rows.length
      }, {
        message: '等待真实布局目标窗口进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBe(titles.length)

      const hwnds = targets.map((target) => target.hwnd)
      const initialRects = targets.map((target) => target.rect)
      const targetRects = [
        { x: 80, y: 90, width: 420, height: 320 },
        { x: 540, y: 90, width: 420, height: 320 }
      ]

      const report = await window.evaluate(async ({ hwnds, snapshotName, targetRects }) => {
        const snapshot = await window.devhub.windowManager.saveSnapshot(snapshotName, 'real e2e snapshot', hwnds)
        if (!snapshot.success || !snapshot.data) {
          throw new Error('saveSnapshot failed: ' + (snapshot.error ?? 'missing data'))
        }

        const firstApply = await window.devhub.windowManager.applyLayout?.({
          customRects: hwnds.map((hwnd, index) => ({ hwnd, rect: targetRects[index] })),
          saveRestorePoint: true
        })
        if (!firstApply?.ok) {
          throw new Error('first applyLayout failed: ' + JSON.stringify(firstApply?.failed ?? []))
        }
        const afterMove = await window.devhub.windowManager.scan(false)

        const restoreSnapshot = await window.devhub.windowManager.restoreSnapshot?.(snapshot.data.id)
        if (!restoreSnapshot?.ok) {
          throw new Error('restoreSnapshot failed: ' + JSON.stringify(restoreSnapshot?.failed ?? []))
        }
        const afterSnapshotRestore = await window.devhub.windowManager.scan(false)

        const secondApply = await window.devhub.windowManager.applyLayout?.({
          customRects: hwnds.map((hwnd, index) => ({ hwnd, rect: targetRects[index] })),
          saveRestorePoint: true
        })
        if (!secondApply?.ok || !secondApply.restorePointId) {
          throw new Error('second applyLayout failed: ' + JSON.stringify(secondApply?.failed ?? []))
        }

        const undo = await window.devhub.windowManager.restorePrevious?.(secondApply.restorePointId)
        if (!undo?.ok) {
          throw new Error('restorePrevious failed: ' + JSON.stringify(undo?.failed ?? []))
        }
        const afterUndo = await window.devhub.windowManager.scan(false)
        await window.devhub.windowManager.deleteSnapshot?.(snapshot.data.id)

        const pickRects = (rows?: Array<{ hwnd: number; rect: { x: number; y: number; width: number; height: number } }>) =>
          hwnds.map((hwnd) => rows?.find((row) => row.hwnd === hwnd)?.rect ?? null)

        return {
          firstApply,
          restoreSnapshot,
          secondApply,
          undo,
          afterMove: pickRects(afterMove.data),
          afterSnapshotRestore: pickRects(afterSnapshotRestore.data),
          afterUndo: pickRects(afterUndo.data),
          snapshotId: snapshot.data.id
        }
      }, { hwnds, snapshotName, targetRects })

      expect(report.firstApply.applied.map((item) => item.hwnd).sort()).toEqual([...hwnds].sort())
      expect(report.restoreSnapshot.applied.map((item) => item.hwnd).sort()).toEqual([...hwnds].sort())
      expect(report.secondApply.restorePointId).toBeTruthy()
      expect(report.undo.applied.map((item) => item.hwnd).sort()).toEqual([...hwnds].sort())
      expect(report.snapshotId).toContain('snapshot_')

      for (let index = 0; index < hwnds.length; index += 1) {
        expect(report.afterMove[index]).not.toBeNull()
        expect(report.afterSnapshotRestore[index]).not.toBeNull()
        expect(report.afterUndo[index]).not.toBeNull()
        const afterMoveDistance = rectDistance(report.afterMove[index]!, targetRects[index])
        expect(afterMoveDistance, JSON.stringify({
          actual: report.afterMove[index],
          expected: targetRects[index],
          hwnd: hwnds[index],
          index
        })).toBeLessThanOrEqual(80)
        expect(rectDistance(report.afterSnapshotRestore[index]!, initialRects[index])).toBeLessThanOrEqual(100)
        expect(rectDistance(report.afterUndo[index]!, report.afterSnapshotRestore[index]!)).toBeLessThanOrEqual(80)
      }
    } finally {
      for (const id of probeWindowIds) {
        await closeRealBrowserWindowById(electronApp, id)
      }
      await closeElectronApp(electronApp)
    }
  })

  test('P4.2-e 窗口操作目录对真实窗口执行关键操作', async () => {
    test.setTimeout(120_000)
    const originalTitle = ('DevHub P4 Operation Window ' + Date.now()).trim()
    const renamedTitle = originalTitle + ' Renamed'
    const { electronApp, window } = await launchApp()
    let probeWindowId: number | null = null
    let targetHwnd = 0

    try {
      probeWindowId = await createRealBrowserWindowWithTitle(electronApp, originalTitle)
      await dismissAutoDiscoveryIfPresent(window)

      await expect.poll(async () => {
        const match = await window.evaluate(async (title) => {
          const result = await window.devhub.windowManager.scan(false)
          const item = result.data?.find((row) => row.title === title)
          return item ? { hwnd: item.hwnd, title: item.title } : null
        }, originalTitle)
        targetHwnd = match?.hwnd ?? 0
        return targetHwnd
      }, {
        message: '等待真实窗口操作目标进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBeGreaterThan(0)

      const report = await window.evaluate(async ({ hwnd, renamedTitle }) => {
        const focus = await window.devhub.windowManager.focus(hwnd)
        const minimize = await window.devhub.windowManager.minimize(hwnd)
        const restoreFromMinimize = await window.devhub.windowManager.restore(hwnd)
        const maximize = await window.devhub.windowManager.maximize(hwnd)
        const restoreFromMaximize = await window.devhub.windowManager.restore(hwnd)
        const topmostOn = await window.devhub.windowManager.setTopmost(hwnd, true)
        const topmostOff = await window.devhub.windowManager.setTopmost(hwnd, false)
        const opacity = await window.devhub.windowManager.setOpacity(hwnd, 92)
        const favoriteOn = await window.devhub.windowManager.toggleFavorite?.(hwnd)
        const favoritesAfterOn = await window.devhub.windowManager.getFavorites?.()
        const favoriteOff = await window.devhub.windowManager.toggleFavorite?.(hwnd)
        const screenshot = await window.devhub.windowManager.screenshot?.(hwnd)
        const setTitle = await window.devhub.windowManager.setTitle(hwnd, renamedTitle)
        const afterRename = await window.devhub.windowManager.scan(false)
        const close = await window.devhub.windowManager.close(hwnd)
        return {
          focus,
          minimize,
          restoreFromMinimize,
          maximize,
          restoreFromMaximize,
          topmostOn,
          topmostOff,
          opacity,
          favoriteOn,
          favoritesAfterOn,
          favoriteOff,
          screenshot,
          setTitle,
          renamed: afterRename.data?.find((row) => row.hwnd === hwnd)?.title ?? null,
          close
        }
      }, { hwnd: targetHwnd, renamedTitle })

      for (const result of [
        report.focus,
        report.minimize,
        report.restoreFromMinimize,
        report.maximize,
        report.restoreFromMaximize,
        report.topmostOn,
        report.topmostOff,
        report.opacity,
        report.setTitle,
        report.close
      ]) {
        expect(result.success).toBe(true)
      }
      expect(report.favoriteOn?.success).toBe(true)
      expect(report.favoriteOn?.data?.favorite).toBe(true)
      expect(report.favoritesAfterOn?.some((record) => record.hwnd === targetHwnd)).toBe(true)
      expect(report.favoriteOff?.success).toBe(true)
      expect(report.favoriteOff?.data?.favorite).toBe(false)
      expect(report.screenshot?.success).toBe(true)
      expect(report.screenshot?.data?.hwnd).toBe(targetHwnd)
      expect(report.screenshot?.data?.width).toBeGreaterThan(0)
      expect(report.screenshot?.data?.height).toBeGreaterThan(0)
      expect(['win32-copy-from-screen', 'electron-capture-page']).toContain(report.screenshot?.data?.source)
      expect(report.screenshot?.data?.path && existsSync(report.screenshot.data.path)).toBe(true)
      expect(report.renamed).toBe(renamedTitle)

      await expect.poll(async () => {
        const stillVisible = await window.evaluate(async (title) => {
          const result = await window.devhub.windowManager.scan(false)
          return Boolean(result.data?.some((row) => row.title === title))
        }, renamedTitle)
        return stillVisible
      }, {
        message: '等待 window:close 关闭真实临时窗口',
        timeout: 15000
      }).toBe(false)
      probeWindowId = null
    } finally {
      await closeRealBrowserWindowById(electronApp, probeWindowId)
      await closeElectronApp(electronApp)
    }
  })

  test('P4.2-a-3 AI 完成通知在真实 Electron 历史中携带别名 metadata', async () => {
    test.setTimeout(90_000)
    const unique = Date.now()
    const aliasName = '验收通知别名 ' + unique
    const taskId = 'e2e-task-' + unique
    const { electronApp, window } = await launchApp()
    let probeWindowId: number | null = null
    let targetHwnd = 0
    let targetPid = 0

    try {
      probeWindowId = await createRealBrowserWindowWithTitle(electronApp, 'DevHub P4 Notification Window ' + unique)
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => window.devhub.notification.clearHistory())

      await expect.poll(async () => {
        const match = await window.evaluate(async (windowId) => {
          const result = await window.devhub.windowManager.scan(false)
          const item = result.data?.find((row) => row.title.includes(String(windowId)))
          return item ? { hwnd: item.hwnd, pid: item.pid } : null
        }, unique)
        targetHwnd = match?.hwnd ?? 0
        targetPid = match?.pid ?? 0
        return targetHwnd > 0 && targetPid > 0
      }, {
        message: '等待真实通知目标窗口进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBe(true)

      const expectedDisplayName = 'Claude Code-' + aliasName
      const expectedTitle = '[' + expectedDisplayName + '] 任务完成'
      const emitted = await electronApp.evaluate(async (_electron, options) => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        if (!hooks) {
          throw new Error('Runtime test hooks are not available')
        }
        return hooks.emitTaskCompleteNotificationForTests(options)
      }, {
        alias: aliasName,
        durationMs: 185_000,
        pid: targetPid,
        taskId,
        toolName: 'Claude Code',
        windowHwnd: targetHwnd
      }) as {
        body?: string
        metadata?: Record<string, unknown>
        title?: string
        type?: string
      } | null

      expect(emitted?.type).toBe('task-complete')
      expect(emitted?.title).toBe(expectedTitle)
      expect(emitted?.body).toContain('PID:' + targetPid)
      expect(emitted?.metadata).toMatchObject({
        aliasOrToolName: aliasName,
        displayName: expectedDisplayName,
        taskId,
        windowHwnd: targetHwnd
      })

      await expect.poll(async () => {
        const history = await window.evaluate(async () => window.devhub.notification.getHistory(5))
        return history.find((entry) => entry.metadata?.taskId === taskId) ?? null
      }, {
        message: '等待 renderer IPC notification history 读到 alias metadata',
        timeout: 10000
      }).toMatchObject({
        metadata: {
          aliasOrToolName: aliasName,
          displayName: expectedDisplayName,
          taskId,
          windowHwnd: targetHwnd
        },
        title: expectedTitle,
        type: 'task-complete'
      })
    } finally {
      await closeRealBrowserWindowById(electronApp, probeWindowId)
      await closeElectronApp(electronApp)
    }
  })

  test('P4.2-d/P5.1 AI 进度状态由真实 tracker 派生且无矛盾组合', async () => {
    test.setTimeout(300_000)
    const unique = 'devhub-progress-probe-' + Date.now()
    const probeTitle = `Codex ${unique}`
    const externalProbe = startExternalElectronProbe('codex.exe', probeTitle)
    const { electronApp, window } = await launchApp()
    let taskId = ''

    try {
      expect(externalProbe.process.pid ?? 0).toBeGreaterThan(0)

      await dismissAutoDiscoveryIfPresent(window)
      await buttonByText(window, '监控').click()
      await expect(window.getByRole('heading', { name: '系统监控' })).toBeVisible({ timeout: 15000 })
      await buttonByText(window, 'AI 任务').click()
      const probePid = await resolveExternalProbeWindowPid(window, probeTitle)

      taskId = await waitForTrackedAiTask(window, probePid, 'codex')
      expect(taskId).toBeTruthy()

      const card = window.locator('[data-testid="ai-task-card"]').filter({ hasText: 'PID: ' + probePid }).first()
      await expect(card).toBeVisible()

      const readCardSnapshot = async () => card.evaluate((element) => {
        const progress = element.querySelector('[data-testid="ai-progress-bar"]') as HTMLElement | null
        const progressbar = element.querySelector('[role="progressbar"]')
        return {
          ariaValueNow: progressbar?.getAttribute('aria-valuenow') ?? null,
          barDisplay: progress ? getComputedStyle(progress).display : null,
          mode: element.getAttribute('data-progress-mode'),
          pct: element.getAttribute('data-progress-pct'),
          state: element.getAttribute('data-state'),
          text: element.textContent ?? ''
        }
      })
      const sampleCardSnapshots = async (count: number, intervalMs: number) => card.evaluate(async (element, options) => {
        const snapshots: Array<{ mode: string | null; pct: string | null; state: string | null }> = []
        for (let index = 0; index < options.count; index += 1) {
          snapshots.push({
            mode: element.getAttribute('data-progress-mode'),
            pct: element.getAttribute('data-progress-pct'),
            state: element.getAttribute('data-state')
          })
          if (index + 1 < options.count) {
            await new Promise<void>(resolve => globalThis.setTimeout(resolve, options.intervalMs))
          }
        }
        return snapshots
      }, { count, intervalMs })

      const expected: Record<RuntimeMonitorState, { mode: string; pct?: number; label: string }> = {
        idle: { mode: 'hidden', label: '空闲' },
        thinking: { mode: 'indeterminate', label: '思考中' },
        coding: { mode: 'determinate', label: '编码中' },
        compiling: { mode: 'determinate', pct: 78, label: '编译中' },
        validating: { mode: 'determinate', pct: 92, label: '确认中' },
        'waiting-input': { mode: 'determinate', pct: 98, label: '等待输入' },
        completed: { mode: 'determinate', pct: 100, label: '已完成' },
        error: { mode: 'determinate', pct: 100, label: '错误' }
      }

      const sampledStates: RuntimeMonitorState[] = ['idle', 'thinking', 'coding', 'validating', 'waiting-input', 'error']
      const samples: Array<{ mode: string | null; pct: number | undefined; state: string | null }> = []
      for (let round = 0; round < 10; round += 1) {
        for (const state of sampledStates) {
          await driveAIProgressProbe(electronApp, { pid: probePid, settleMs: 25, states: [state] })
          await expect.poll(async () => (await readCardSnapshot()).state, { timeout: 5000 }).toBe(state)
          const contract = expected[state]
          const stateSnapshot = await readCardSnapshot()
          expect(stateSnapshot.mode).toBe(contract.mode)
          expect(stateSnapshot.text).toContain(contract.label)
          if (state === 'idle') {
            expect(stateSnapshot.barDisplay).toBe('none')
            expect(parseProgressPct(stateSnapshot.pct)).toBeUndefined()
          }
          if (state === 'thinking') {
            expect(stateSnapshot.ariaValueNow).toBeNull()
            expect(parseProgressPct(stateSnapshot.pct)).toBeUndefined()
          }
          if (state === 'coding') {
            const pct = parseProgressPct(stateSnapshot.pct)
            expect(pct).toBeGreaterThanOrEqual(40)
            expect(pct).toBeLessThanOrEqual(75)
          }
          if (contract.pct !== undefined) {
            expect(parseProgressPct(stateSnapshot.pct)).toBe(contract.pct)
          }

          const stateSamples = await sampleCardSnapshots(17, 5)
          samples.push(...stateSamples.map(snapshot => ({
            mode: snapshot.mode,
            pct: parseProgressPct(snapshot.pct),
            state: snapshot.state
          })))
        }
      }

      expect(samples.length).toBeGreaterThanOrEqual(1000)
      for (const sample of samples) {
        expect(sample.state === 'idle' && sample.mode !== 'hidden').toBe(false)
        expect(sample.state === 'idle' && sample.pct !== undefined).toBe(false)
        expect(sample.state === 'completed' && sample.pct !== 100).toBe(false)
        expect(sample.state === 'thinking' && sample.mode === 'determinate').toBe(false)
      }

      await card.getByTestId('ai-progress-timeline-toggle').click()
      const timeline = card.getByTestId('ai-progress-timeline')
      await expect(timeline).toBeVisible()
      await expect.poll(async () => timeline.getAttribute('data-timeline-states'), { timeout: 5000 })
        .toContain('waiting-input')
      const timelineStates = (await timeline.getAttribute('data-timeline-states')) ?? ''
      for (const state of sampledStates) {
        expect(timelineStates).toContain(state)
      }
      await expect(timeline).toContainText('确认中')
      await expect(timeline).toContainText('等待输入')

      await driveAIProgressProbe(electronApp, { pid: probePid, settleMs: 50, states: ['coding'] })
      await expect.poll(async () => parseProgressPct((await readCardSnapshot()).pct), { timeout: 5000 })
        .toBeGreaterThanOrEqual(40)
      const beforeComplete = await readCardSnapshot()
      const beforeCompletePct = parseProgressPct(beforeComplete.pct)
      expect(beforeComplete.state).toBe('coding')
      expect(beforeCompletePct).toBeGreaterThanOrEqual(40)
      expect(beforeCompletePct).toBeLessThanOrEqual(75)

      await driveAIProgressProbe(electronApp, {
        finalizeCompletedAfterMs: 900,
        pid: probePid,
        settleMs: 50,
        states: ['completed']
      })
      const completedSnapshot = await readCardSnapshot()
      expect(completedSnapshot.state).toBe('completed')
      expect(parseProgressPct(completedSnapshot.pct)).toBe(100)
      expect(completedSnapshot.text).toContain('已完成')

      await expect.poll(async () => {
        const tasks = await window.evaluate(async () => window.devhub.aiTask.getAll())
        return tasks.some((task) => task.id === taskId)
      }, {
        message: '等待完成任务通过真实 task-completed IPC 折叠到 history',
        timeout: 15000
      }).toBe(false)

      const historyHit = await window.evaluate(async (id) => {
        const history = await window.devhub.aiTask.getHistory(10)
        return history.find((entry) => entry.id === id) ?? null
      }, taskId)
      expect(historyHit).toMatchObject({ id: taskId, status: 'completed' })
    } finally {
      await stopExternalElectronProbe(externalProbe)
      await closeElectronApp(electronApp)
    }
  })

  test('P4.2-c-1 窗口分组可对真实窗口完成 CRUD 与运行时解析', async () => {
    test.setTimeout(120_000)
    const unique = Date.now()
    const titles = [
      'DevHub P4 Group Window A ' + unique,
      'DevHub P4 Group Window B ' + unique
    ]
    const groupName = 'E2E AI 工作组 ' + unique
    const renamedGroupName = 'E2E 前端组 ' + unique
    const { electronApp, window } = await launchApp()
    const probeWindowIds: number[] = []
    let groupId: string | null = null

    try {
      for (const title of titles) {
        probeWindowIds.push(await createRealBrowserWindowWithTitle(electronApp, title))
      }
      await dismissAutoDiscoveryIfPresent(window)

      let targets: Array<{ hwnd: number; title: string }> = []
      await expect.poll(async () => {
        const rows = await window.evaluate(async (titles) => {
          const result = await window.devhub.windowManager.scan(false)
          return titles
            .map((title) => result.data?.find((row) => row.title === title) ?? null)
            .filter((row): row is NonNullable<typeof row> => Boolean(row))
            .map((row) => ({ hwnd: row.hwnd, title: row.title }))
        }, titles)
        targets = rows
        return rows.length
      }, {
        message: '等待真实分组目标窗口进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBe(titles.length)

      const hwnds = targets.map((target) => target.hwnd)
      const runGroupCrud = async () => window.evaluate(async ({ groupName, hwnds, renamedGroupName, titles }) => {
        const priorGroups = await window.devhub.windowManager.getGroups()
        for (const prior of priorGroups.filter((group) => group.name === groupName || group.name === renamedGroupName)) {
          await window.devhub.windowManager.removeGroup(prior.id)
        }
        const created = await window.devhub.windowManager.createGroup(groupName, hwnds)
        const listedAfterCreate = await window.devhub.windowManager.getGroups()
        const createdFromList = listedAfterCreate.find((group) => group.id === created.id) ?? null
        const rename = await window.devhub.windowManager.renameGroup?.(created.id, renamedGroupName)
        const listedAfterRename = await window.devhub.windowManager.getGroups()
        const renamed = listedAfterRename.find((group) => group.id === created.id) ?? null
        const removed = await window.devhub.windowManager.removeGroup(created.id)
        const listedAfterRemove = await window.devhub.windowManager.getGroups()
        const scanAfterRemove = await window.devhub.windowManager.scan(false)
        const windowsStillLive = titles.every((title) => scanAfterRemove.data?.some((row) => row.title === title))
        return {
          created,
          createdFromList,
          rename,
          renamed,
          removed,
          remaining: listedAfterRemove.some((group) => group.id === created.id),
          windowsStillLive
        }
      }, { groupName, hwnds, renamedGroupName, titles })
      let report: Awaited<ReturnType<typeof runGroupCrud>> | null = null
      let lastContextError: unknown = null
      for (let attempt = 0; attempt < 3 && !report; attempt += 1) {
        try {
          await window.waitForLoadState('domcontentloaded')
          await expect(window.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })
          report = await runGroupCrud()
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('Execution context was destroyed')) throw error
          lastContextError = error
          await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
        }
      }
      if (!report) {
        throw lastContextError instanceof Error ? lastContextError : new Error('Window group CRUD did not return a report')
      }
      groupId = report.created.id

      expect(report.created.id).toMatch(/^group_/)
      expect(report.created.name).toBe(groupName)
      expect(report.created.windows.map((item) => item.hwnd).sort()).toEqual([...hwnds].sort())
      expect(report.created.memberFingerprints?.length).toBe(hwnds.length)
      expect(report.created.resolvedMembership?.map((item) => item.hwnd).sort()).toEqual([...hwnds].sort())
      expect(report.created.resolutionReport?.matched.length).toBe(hwnds.length)
      expect(report.createdFromList?.memberFingerprints?.length).toBe(hwnds.length)
      expect(report.createdFromList?.resolvedMembership?.length).toBe(hwnds.length)
      expect(report.rename?.success).toBe(true)
      expect(report.renamed?.name).toBe(renamedGroupName)
      expect(report.removed).toBe(true)
      expect(report.remaining).toBe(false)
      expect(report.windowsStillLive).toBe(true)
      groupId = null
    } finally {
      await window.evaluate(async ({ groupId, groupName, renamedGroupName }) => {
        const groups = await window.devhub.windowManager.getGroups()
        const staleIds = groups
          .filter((group) => group.id === groupId || group.name === groupName || group.name === renamedGroupName)
          .map((group) => group.id)
        for (const staleId of staleIds) await window.devhub.windowManager.removeGroup(staleId)
      }, { groupId, groupName, renamedGroupName }).catch(() => undefined)
      for (const id of probeWindowIds) {
        await closeRealBrowserWindowById(electronApp, id)
      }
      await closeElectronApp(electronApp)
    }
  })

  test('X3 审计日志记录真实窗口敏感操作成功与失败结果', async () => {
    test.setTimeout(90_000)
    const originalTitle = ('DevHub X3 Audit Window ' + Date.now()).trim()
    const nextTitle = ('DevHub X3 Audit Renamed ' + Date.now()).trim()
    const { electronApp, window } = await launchApp()
    let probeWindowId: number | null = null
    let targetHwnd = 0

    try {
      probeWindowId = await createRealBrowserWindowWithTitle(electronApp, originalTitle)
      await dismissAutoDiscoveryIfPresent(window)

      await expect.poll(async () => {
        const match = await window.evaluate(async (title) => {
          const result = await window.devhub.windowManager.scan(false)
          const item = result.data?.find((row) => row.title === title)
          return item ? { hwnd: item.hwnd, title: item.title } : null
        }, originalTitle)
        targetHwnd = match?.hwnd ?? 0
        return targetHwnd
      }, {
        message: '等待真实审计目标窗口进入 WindowManager 扫描结果',
        timeout: 15000
      }).toBeGreaterThan(0)

      const beforeEntries = await readSecurityAuditEntries(electronApp)
      const beforeCount = beforeEntries.length

      const successResult = await window.evaluate(async ({ hwnd, title }) => {
        return window.devhub.windowManager.setTitle(hwnd, title)
      }, { hwnd: targetHwnd, title: nextTitle })
      expect(successResult.success).toBe(true)

      const failureResult = await window.evaluate(async (hwnd) => {
        return window.devhub.windowManager.setTitle(hwnd, '')
      }, targetHwnd)
      expect(failureResult.success).toBe(false)

      await expect.poll(async () => {
        const entries = (await readSecurityAuditEntries(electronApp)).slice(beforeCount)
        const successEntry = entries.find((entry) =>
          entry.op === 'window:set-title'
          && entry.result === 'success'
          && Number(entry.target.hwnd) === targetHwnd
          && entry.target.newTitlePreview === nextTitle
        )
        const failureEntry = entries.find((entry) =>
          entry.op === 'window:set-title'
          && entry.result === 'error'
          && Number(entry.target.hwnd) === targetHwnd
          && typeof entry.reason === 'string'
          && entry.reason.includes('Validation error')
        )
        const shapeOk = [successEntry, failureEntry].every((entry) => Boolean(
          entry
          && typeof entry.timestamp === 'string'
          && Number.isFinite(entry.ts)
          && entry.action === entry.op
          && typeof entry.outcome === 'string'
          && entry.target
        ))
        return {
          failure: Boolean(failureEntry),
          shape: shapeOk,
          success: Boolean(successEntry)
        }
      }, {
        message: '等待 security-audit.log 写入真实窗口 set-title 成功与失败审计记录',
        timeout: 15000
      }).toEqual({ failure: true, shape: true, success: true })
    } finally {
      await closeRealBrowserWindowById(electronApp, probeWindowId)
      await closeElectronApp(electronApp)
    }
  })

  test('P2.2 受限进程详情会降级显示基础信息并保留提权入口', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        const mode = await window.devhub.systemProcess.setMode('all')
        if (!mode.ok) throw new Error(mode.reason ?? 'process:set-mode all failed')
        const retry = await window.devhub.scanner.retryScanner('processes')
        if (!retry.success) throw new Error(retry.error ?? 'process scanner retry failed')
      })
      await window.evaluate(() => {
        window.localStorage.setItem('devhub:process-view-mode', 'list')
      })

      await openMonitorTab(window, 'process', window.getByPlaceholder('搜索进程... (pid:1234)'))
      await window.evaluate(() => {
        window.dispatchEvent(new CustomEvent('devhub:process-view-mode', { detail: { mode: 'list' } }))
      })
      await expect(window.getByPlaceholder('搜索进程... (pid:1234)')).toBeVisible({ timeout: 15000 })

      await expect.poll(async () => {
        const snapshot = await window.evaluate(async () => {
          const current = await window.devhub.scanner.getSnapshot()
          return current?.processes.data.length ?? 0
        })
        return snapshot
      }, {
        message: '等待进程扫描快照进入可用状态',
        timeout: 15000
      }).toBeGreaterThan(0)

      const scannedProcesses = await window.evaluate(async (): Promise<SystemProcessDescriptor[]> => {
        const scanResult = await window.devhub.systemProcess.scan()
        return (scanResult.data ?? [])
          .map((processInfo) => ({
            name: String(processInfo.name ?? ''),
            pid: Number(processInfo.pid ?? 0)
          }))
          .filter((processInfo) => processInfo.name.trim().length > 0 && Number.isInteger(processInfo.pid) && processInfo.pid > 0)
      })
      const preferredSystemNames = new Set(['lsass.exe', 'winlogon.exe', 'csrss.exe'])
      const processByPid = new Map<number, SystemProcessDescriptor>()
      for (const descriptor of [...getPreferredSystemProcessDescriptors(), ...scannedProcesses]) {
        processByPid.set(descriptor.pid, descriptor)
      }
      const preferredProcesses = [...processByPid.values()]
        .sort((left, right) => {
          const leftName = left.name.toLowerCase()
          const rightName = right.name.toLowerCase()
          const leftScore = preferredSystemNames.has(leftName) ? 0 : leftName.includes('system') ? 1 : 2
          const rightScore = preferredSystemNames.has(rightName) ? 0 : rightName.includes('system') ? 1 : 2
          return leftScore - rightScore || left.pid - right.pid
        })
        .slice(0, 80)
      expect(preferredProcesses.length).toBeGreaterThan(0)
      const searchInput = window.getByPlaceholder('搜索进程... (pid:1234)')

      const candidatePool = [...preferredProcesses]
      const candidateSearchResults: Array<{
        candidate: SystemProcessDescriptor
        accessReport: { suggestion: string; scanResult: string }
        deepRequiresElevation: boolean | null
      }> = []
      let matchedCandidate: SystemProcessDescriptor | null = null

      for (const candidate of candidatePool.slice(0, 6)) {
        const accessReport = await window.evaluate(async (pid) => {
          return window.devhub.systemProcess.probeAccess(pid)
        }, candidate.pid)
        const deepDetail = await window.evaluate(async (pid) => {
          return window.devhub.systemProcess.getDeepDetail(pid)
        }, candidate.pid)
        const deepRequiresElevation = deepDetail?.requiresElevation ?? null
        candidateSearchResults.push({
          candidate,
          accessReport: {
            suggestion: accessReport.suggestion,
            scanResult: accessReport.scanResult
          },
          deepRequiresElevation
        })

        if (accessReport.suggestion !== 'relaunch-as-admin') {
          continue
        }
        if (deepDetail && !deepDetail.requiresElevation) {
          continue
        }

        matchedCandidate = candidate
        break
      }

      expect(matchedCandidate, JSON.stringify(candidateSearchResults, null, 2)).not.toBeNull()
      const matchedProcess = matchedCandidate as SystemProcessDescriptor

      await searchInput.fill(`pid:${matchedProcess.pid}`)
      const row = window.getByTestId(`process-row-${matchedProcess.pid}`)
      await row.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined)
      if (!await row.isVisible().catch(() => false)) {
        throw new Error(`匹配到的受限进程行未可见: ${matchedProcess.name} (${matchedProcess.pid})`)
      }

      await row.scrollIntoViewIfNeeded()
      await row.hover()
      await window.getByTestId(`process-detail-button-${matchedProcess.pid}`).dispatchEvent('click')

      const permissionNotice = window.getByTestId('permission-notice')
      const relaunchButton = window.getByRole('button', { name: '以管理员身份重启' })
      const detailPanel = window.getByTestId('process-detail-panel')
      await expect(detailPanel).toBeVisible({ timeout: 20_000 })
      await expect(permissionNotice).toBeVisible({ timeout: 20_000 })
      await expect(relaunchButton).toBeVisible({ timeout: 20_000 })
      await expect(detailPanel.getByTestId('detail-field-pid')).toContainText(String(matchedProcess.pid))
      await expect(detailPanel).toContainText(matchedProcess.name)
      await expect(window.getByTestId('detail-error-only')).toHaveCount(0)
    } finally {
      if (!window.isClosed()) {
        await window.evaluate(async () => {
          await window.devhub.systemProcess.setMode('dev')
        }).catch(() => undefined)
      }
      await closeElectronApp(electronApp)
    }
  })

  test('P3.1-a/b 端口列表滚动条与详情分栏可用真实端口验证', async () => {
    test.setTimeout(90_000)
    const listeners = await listenOnEphemeralPorts(30)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await resizeMainWindow(electronApp, 1366, 768, window)
      await window.setViewportSize({ width: 1366, height: 768 })
      await window.waitForTimeout(250)
      await window.evaluate(() => localStorage.removeItem('devhub:port-view-split'))
      await openPortMonitorView(window)

      await expect.poll(async () => {
        return window.evaluate(async () => {
          const ports = await window.devhub.port.scan()
          return ports.length
        })
      }, {
        message: '等待真实端口扫描达到 P3.1-a 的 30 条以上前置条件',
        timeout: 20000
      }).toBeGreaterThanOrEqual(30)

      await expect.poll(async () => {
        return Number(await window.getByTestId('port-virtual-canvas').getAttribute('data-total-port-count') ?? 0)
      }, {
        message: '等待扫描结果进入端口虚拟列表后再验证滚动范围',
        timeout: 20000
      }).toBeGreaterThanOrEqual(30)

      const scrollContainer = window.getByTestId('port-list-scroll')
      await expect(scrollContainer).toBeVisible({ timeout: 15000 })
      await expect.poll(async () => scrollContainer.evaluate((element) => ({
        clientHeight: element.clientHeight,
        overflowY: window.getComputedStyle(element).overflowY,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop
      })), {
        message: '等待端口列表真实渲染成可滚动容器',
        timeout: 15000
      }).toMatchObject({ overflowY: 'scroll' })

      const initialScrollMetrics = await scrollContainer.evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight
      }))
      expect(initialScrollMetrics.scrollHeight).toBeGreaterThan(initialScrollMetrics.clientHeight)

      await scrollContainer.evaluate((element) => {
        element.scrollTop = 0
      })
      const scrollBox = await scrollContainer.boundingBox()
      if (!scrollBox) {
        throw new Error('端口列表滚动容器没有可测量边界框')
      }
      await window.mouse.move(scrollBox.x + 24, scrollBox.y + 24)
      await window.mouse.wheel(0, 720)
      await expect.poll(async () => scrollContainer.evaluate((element) => element.scrollTop), {
        message: '等待鼠标滚轮真实推动端口列表滚动',
        timeout: 5000
      }).toBeGreaterThan(0)

      await resizeMainWindow(electronApp, 1800, 900, window)
      await window.setViewportSize({ width: 1800, height: 900 })
      await window.waitForTimeout(250)

      const firstPortCard = window.locator('[data-testid^="port-card-"]').first()
      await expect(firstPortCard).toBeVisible({ timeout: 15000 })
      await firstPortCard.click({ position: { x: 20, y: 20 } })

      const focusPanel = window.getByTestId('port-focus-panel')
      await expect(focusPanel).toBeVisible({ timeout: 15000 })
      const splitterRoot = window.locator('[data-splitter-storage-key="devhub:port-view-split"]').filter({ has: focusPanel }).first()
      await expect(splitterRoot).toHaveAttribute('data-panel-mode', 'split')

      const getSplitMetrics = async () => window.evaluate(() => {
        const list = document.querySelector('[data-testid="port-list-scroll"]')
        const focus = document.querySelector('[data-testid="port-focus-panel"]')
        if (!list || !focus) {
          throw new Error('Port split panes are not mounted')
        }
        return {
          focusWidth: focus.getBoundingClientRect().width,
          listWidth: list.getBoundingClientRect().width
        }
      })

      const beforeDrag = await getSplitMetrics()
      expect(beforeDrag.listWidth).toBeGreaterThanOrEqual(640)
      expect(beforeDrag.focusWidth).toBeGreaterThanOrEqual(360)
      expect(beforeDrag.focusWidth).toBeLessThanOrEqual(560)

      const splitterHandle = splitterRoot.getByTestId('panel-splitter-handle-0')
      await expect(splitterHandle).toBeVisible()
      const handleBox = await splitterHandle.boundingBox()
      if (!handleBox) {
        throw new Error('Panel splitter handle has no bounding box')
      }

      const dragStart = {
        x: handleBox.x + handleBox.width / 2,
        y: handleBox.y + handleBox.height / 2
      }
      const dragEnd = {
        x: handleBox.x - 120,
        y: handleBox.y + handleBox.height / 2
      }
      await splitterHandle.dispatchEvent('pointerdown', {
        bubbles: true,
        button: 0,
        buttons: 1,
        cancelable: true,
        clientX: dragStart.x,
        clientY: dragStart.y,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true
      })
      await window.evaluate(({ x, y }) => {
        document.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true
        }))
        document.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: 0,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true
        }))
      }, dragEnd)

      await expect.poll(async () => getSplitMetrics(), {
        message: '等待分栏拖拽后的真实尺寸更新',
        timeout: 5000
      }).not.toEqual(beforeDrag)

      const afterDrag = await getSplitMetrics()
      expect(Math.abs(afterDrag.focusWidth - beforeDrag.focusWidth)).toBeGreaterThan(20)
      expect(afterDrag.listWidth).toBeGreaterThanOrEqual(640)
      expect(afterDrag.focusWidth).toBeGreaterThanOrEqual(360)
      expect(afterDrag.focusWidth).toBeLessThanOrEqual(560)

      await splitterHandle.dblclick()
      await expect.poll(async () => {
        const current = await getSplitMetrics()
        return Math.abs(current.focusWidth - beforeDrag.focusWidth) < 16
      }, {
        message: '等待双击 splitter 后恢复默认面板比例',
        timeout: 5000
      }).toBe(true)
    } finally {
      if (electronApp) await closeElectronApp(electronApp).catch(() => undefined)
      await Promise.all(listeners.map(async listener => closeServer(listener.server).catch(() => undefined)))
    }
  })

  test('P3.1-c 端口详情真实超时后显示缓存降级与轻量模式', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()
    try {
      await resizeMainWindow(electronApp, 1366, 768, window)
      await window.setViewportSize({ width: 1366, height: 768 })
      await window.waitForTimeout(250)
      await window.evaluate(() => localStorage.removeItem('devhub:port-view-split'))
      await dismissAutoDiscoveryIfPresent(window)

      await buttonByText(window, '监控').click()
      await buttonByText(window, '端口').click()
      await expect(window.getByText('端口监控')).toBeVisible({ timeout: 15000 })

      const timeoutCandidate = await window.evaluate(async () => {
        const ports = await window.devhub.port.scan()
        for (const port of ports.slice(0, 24)) {
          const result = await window.devhub.port.getPortDetailIncremental(port.port)
          if (result.source === 'timeout' && result.data) {
            return { pid: port.pid, port: port.port }
          }
        }
        return null
      })

      if (!timeoutCandidate) {
        throw new Error('当前真实端口环境未触发 port detail timeout，不能将 P3.1-c 标记为通过')
      }

      await window.getByPlaceholder('搜索端口...').fill(String(timeoutCandidate.port))
      const portCard = window.locator('[data-port-number="' + timeoutCandidate.port + '"]').first()
      await expect(portCard).toBeVisible({ timeout: 15000 })
      await portCard.click({ position: { x: 20, y: 20 } })

      const timeoutBanner = window.getByTestId('port-timeout-banner')
      await expect(timeoutBanner).toBeVisible({ timeout: 7000 })
      await expect(timeoutBanner).toContainText(/查询超时 - 当前显示 [0-9]+ 秒前的缓存数据/)

      await window.getByTestId('port-timeout-retry-button').click()
      await expect(timeoutBanner).toBeVisible({ timeout: 7000 })

      const lightModeToggle = window.getByTestId('port-light-mode-toggle')
      await lightModeToggle.check()
      await expect(lightModeToggle).toBeChecked()
      await expect(timeoutBanner).toContainText('已切换到轻量模式 - 当前仅显示最近一次扫描快照')
    } finally {
      await closeElectronApp(electronApp)
    }
  })


  test('R8.B spec-03 drawer right slot persists across real Electron restart', async () => {
    test.setTimeout(90_000)
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let cleanupWindow: Page | null = null

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      cleanupWindow = firstLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      await cleanupWindow.getByTestId('drawer-launcher-toggle').click()
      await cleanupWindow.getByTestId('open-drawer-right').click()
      await expect(cleanupWindow.getByTestId('drawer-right')).toBeVisible({ timeout: 15_000 })

      const firstReport = await cleanupWindow.evaluate(async (): Promise<DrawerRestartReport> => {
        const states = await window.devhub.r8.drawer.getState()
        const rightState = states.find(state => state.slot === 'right')
        if (!rightState) {
          throw new Error('R8.B spec-03 right drawer state was not persisted after UI open')
        }
        return {
          contentId: rightState.contentId,
          open: rightState.open,
          pinned: rightState.pinned,
          size: rightState.size,
          slot: rightState.slot
        }
      })

      expect(firstReport).toMatchObject({
        contentId: 'monitor.port-detail',
        open: true,
        slot: 'right'
      })
      expect(firstReport.pinned).toBe(false)
      expect(firstReport.size).toBeGreaterThanOrEqual(280)

      await closeElectronApp(firstApp)
      firstApp = null
      cleanupWindow = null

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      cleanupWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      const secondReport = await cleanupWindow.evaluate(async (): Promise<DrawerRestartReport> => {
        const states = await window.devhub.r8.drawer.getState()
        const rightState = states.find(state => state.slot === 'right')
        if (!rightState) {
          throw new Error('R8.B spec-03 right drawer state was not restored')
        }
        return {
          contentId: rightState.contentId,
          open: rightState.open,
          pinned: rightState.pinned,
          size: rightState.size,
          slot: rightState.slot
        }
      })

      expect(secondReport).toEqual(firstReport)
      const restoredDrawer = cleanupWindow.getByTestId('drawer-right')
      await expect(restoredDrawer).toBeVisible({ timeout: 15_000 })
      await expect(restoredDrawer).toHaveAttribute('data-r8b-drawer-slot', 'right')
    } finally {
      if (cleanupWindow && !cleanupWindow.isClosed()) {
        await cleanupWindow.evaluate(async () => {
          await window.devhub.r8.drawer.setState({
            open: false,
            pinned: false,
            size: 360,
            slot: 'right'
          })
        }).catch(() => undefined)
      }
      if (secondApp) {
        await closeElectronApp(secondApp).catch(() => undefined)
      }
      if (firstApp) {
        await closeElectronApp(firstApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-03 BrowserWindow popout returns to drawer through real manager UI', async () => {
    test.setTimeout(120_000)
    let electronApp: ElectronApplication | null = null
    let window: Page | null = null
    let popoutPage: Page | null = null
    let popoutWindowId: string | null = null
    try {
      const launch = await launchApp()
      electronApp = launch.electronApp
      window = launch.window
      await dismissAutoDiscoveryIfPresent(window)

      await window.evaluate(async () => {
        const popouts = await window.devhub.r8.popout.list()
        for (const popout of popouts) {
          if (popout.surface === 'drawer' && popout.target?.kind === 'drawer' && popout.target.contentId === 'terminal' && popout.bridgeState !== 'closed') {
            await window.devhub.r8.popout.close(popout.windowId)
          }
        }
        await window.devhub.r8.drawer.setState({
          contentId: 'terminal',
          open: true,
          pinned: false,
          size: 360,
          slot: 'right'
        })
      })

      const popoutPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
      const created = await window.evaluate(() => window.devhub.r8.drawer.morphToPopout('right', 'terminal'))
      popoutWindowId = created.popoutId

      popoutPage = await popoutPagePromise
      await popoutPage.waitForLoadState('domcontentloaded')
      await expect.poll(() => popoutPage?.url() ?? '', {
        message: '等待 spec-03 BrowserWindow popout 真实 renderer URL 携带 r8Popout 查询参数',
        timeout: 10_000
      }).toContain(`r8Popout=${encodeURIComponent(popoutWindowId)}`)

      await window.evaluate(async () => {
        await window.devhub.r8.drawer.setState({
          contentId: 'popout.manager',
          open: true,
          pinned: false,
          size: 360,
          slot: 'right'
        })
      })
      await expect(window.getByTestId('drawer-right')).toBeVisible({ timeout: 15_000 })
      await expect(window.getByTestId('drawer-right').locator('[data-r8b-drawer-lazy-content="popout.manager"]')).toBeVisible({ timeout: 15_000 })
      await expect(window.getByTestId(`popout-return-drawer-${popoutWindowId}`)).toBeVisible({ timeout: 15_000 })

      const closeObserved = popoutPage.waitForEvent('close', { timeout: 15_000 })
      await window.getByTestId(`popout-return-drawer-${popoutWindowId}`).click()
      await closeObserved
      popoutPage = null

      await expect(window.getByTestId('drawer-right')).toBeVisible({ timeout: 15_000 })
      await expect(window.getByTestId('drawer-right')).toHaveAttribute('data-r8b-drawer-slot', 'right')
      await expect(window.getByTestId('drawer-right').locator('[data-r8b-drawer-lazy-content="terminal"]')).toBeVisible({ timeout: 15_000 })

      const report = await window.evaluate(async (windowId) => {
        const [rightState, listed] = await Promise.all([
          window.devhub.r8.drawer.getState().then(states => states.find(state => state.slot === 'right') ?? null),
          window.devhub.r8.popout.list().then(popouts => popouts.find(popout => popout.windowId === windowId) ?? null)
        ])
        return {
          rightContentId: rightState?.contentId ?? null,
          rightOpen: rightState?.open ?? false,
          popoutBridgeState: listed?.bridgeState ?? null
        }
      }, popoutWindowId)

      expect(report).toEqual({
        rightContentId: 'terminal',
        rightOpen: true,
        popoutBridgeState: 'closed'
      })
      popoutWindowId = null
    } finally {
      if (window && !window.isClosed()) {
        await window.evaluate(async (windowId) => {
          if (windowId) await window.devhub.r8.popout.close(windowId).catch(() => undefined)
          await window.devhub.r8.drawer.setState({
            open: false,
            pinned: false,
            size: 360,
            slot: 'right'
          }).catch(() => undefined)
        }, popoutWindowId).catch(() => undefined)
      }
      if (popoutPage && !popoutPage.isClosed()) {
        await popoutPage.close().catch(() => undefined)
      }
      if (electronApp) {
        await closeElectronApp(electronApp).catch(() => undefined)
      }
    }
  })


  test('R8.B spec-05 dashboard default layout persists across real Electron restart', async () => {
    test.setTimeout(90_000)
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let cleanupWindow: Page | null = null

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      cleanupWindow = firstLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      const firstReport = await cleanupWindow.evaluate(async (): Promise<DashboardRestartReport> => {
        const response = await window.devhub.r8.dashboard.reset('default', 'e2e-spec05-prep')
        const [firstItem] = response.layout.layouts.md
        if (!firstItem) {
          throw new Error('R8.B spec-05 expected at least one dashboard widget in default layout')
        }
        const resizedItem = { ...firstItem, h: firstItem.h + 1 }
        const nextLayout = {
          ...response.layout,
          layouts: Object.fromEntries(
            Object.entries(response.layout.layouts).map(([breakpoint, items]) => [
              breakpoint,
              items.map(item => item.i === resizedItem.i ? { ...item, h: item.h + 1 } : item)
            ])
          ) as typeof response.layout.layouts
        }
        const saved = await window.devhub.r8.dashboard.saveLayout(nextLayout)
        return {
          itemId: resizedItem.i,
          savedH: saved.layout.layouts.md.find(item => item.i === resizedItem.i)?.h ?? -1,
          widgetCount: saved.layout.layouts.md.length
        }
      })

      expect(firstReport.widgetCount).toBeGreaterThanOrEqual(6)
      expect(firstReport.savedH).toBeGreaterThanOrEqual(4)

      await cleanupWindow.getByTestId('nav-dashboard').click()
      await expect(cleanupWindow.getByTestId('dashboard-page')).toBeVisible({ timeout: 15_000 })
      await expect(cleanupWindow.getByTestId(`dashboard-grid-item-${firstReport.itemId}`)).toBeVisible({ timeout: 15_000 })

      await closeElectronApp(firstApp)
      firstApp = null
      cleanupWindow = null

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      cleanupWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      const secondReport = await cleanupWindow.evaluate(async (itemId): Promise<DashboardRestartReport> => {
        const response = await window.devhub.r8.dashboard.getLayout('default')
        const restoredItem = response.layout.layouts.md.find(item => item.i === itemId)
        if (!restoredItem) {
          throw new Error(`R8.B spec-05 persisted widget ${itemId} was not restored`)
        }
        return {
          itemId,
          savedH: restoredItem.h,
          widgetCount: response.layout.layouts.md.length
        }
      }, firstReport.itemId)

      expect(secondReport.widgetCount).toBe(firstReport.widgetCount)
      expect(secondReport.savedH).toBe(firstReport.savedH)

      await cleanupWindow.getByTestId('nav-dashboard').click()
      await expect(cleanupWindow.getByTestId('dashboard-page')).toBeVisible({ timeout: 15_000 })
      await expect(cleanupWindow.getByTestId(`dashboard-grid-item-${firstReport.itemId}`)).toBeVisible({ timeout: 15_000 })
    } finally {
      if (cleanupWindow && !cleanupWindow.isClosed()) {
        await cleanupWindow.evaluate(async () => {
          await window.devhub.r8.dashboard.reset('default', 'e2e-spec05-cleanup')
        }).catch(() => undefined)
      }
      if (secondApp) {
        await closeElectronApp(secondApp).catch(() => undefined)
      }
      if (firstApp) {
        await closeElectronApp(firstApp).catch(() => undefined)
      }
    }
  })

  test('R8.B spec-05 dashboard config editor and feature flag disable use real IPC', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        await window.devhub.r8.integrations.setFlag('R8.B.dashboard.grid', true, 'e2e-spec05-prep')
        await window.devhub.r8.dashboard.reset('default', 'e2e-spec05-prep')
      })

      await window.getByTestId('nav-dashboard').click()
      await expect(window.getByTestId('dashboard-page')).toBeVisible({ timeout: 15_000 })
      await window.getByTestId('widget-configure-widget-process-summary').click()
      await expect(window.getByTestId('dashboard-widget-config-editor')).toBeVisible({ timeout: 15_000 })
      await window.getByTestId('dashboard-config-maxRows').fill('6')
      await window.getByTestId('dashboard-config-save').click()

      await expect.poll(async () => {
        return window.evaluate(async () => {
          const response = await window.devhub.r8.dashboard.getLayout('default')
          return response.layout.layouts.md.find(item => item.i === 'widget-process-summary')?.config?.maxRows ?? null
        })
      }, {
        message: 'dashboard widget config persists through dashboard:save-layout',
        timeout: 10_000
      }).toBe(6)

      await window.getByTestId('dashboard-feature-disable').click()
      await expect(window.getByTestId('dashboard-disabled-page')).toBeVisible({ timeout: 15_000 })
      await expect.poll(async () => {
        return window.evaluate(() => window.devhub.r8.integrations.getFlag('R8.B.dashboard.grid'))
      }, {
        message: 'dashboard feature flag disabled through integrations bridge',
        timeout: 10_000
      }).toBe(false)

      await window.getByTestId('dashboard-feature-enable').click()
      await expect(window.getByTestId('dashboard-page')).toBeVisible({ timeout: 15_000 })
    } finally {
      if (!window.isClosed()) {
        await window.evaluate(async () => {
          await window.devhub.r8.integrations.setFlag('R8.B.dashboard.grid', true, 'e2e-spec05-cleanup')
          await window.devhub.r8.dashboard.reset('default', 'e2e-spec05-cleanup')
        }).catch(() => undefined)
      }
      await closeElectronApp(electronApp).catch(() => undefined)
    }
  })


  test('R8.B spec-06 process treemap renders real process scan with d3 layout', async () => {
    test.setTimeout(90_000)
    const { electronApp, window } = await launchApp()

    try {
      await resizeMainWindow(electronApp, 1440, 900, window)
      await window.setViewportSize({ width: 1440, height: 900 })
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        const mode = await window.devhub.systemProcess.setMode('all')
        if (!mode.ok) throw new Error(mode.reason ?? 'process:set-mode all failed')
        const retry = await window.devhub.scanner.retryScanner('processes')
        if (!retry.success) throw new Error(retry.error ?? 'process scanner retry failed')
      })
      await window.evaluate(() => {
        window.localStorage.removeItem('devhub:process-view-mode')
      })

      await buttonByText(window, '监控').click()
      await expect(buttonByText(window, '进程')).toBeVisible({ timeout: 15_000 })
      await buttonByText(window, '进程').click()
      await window.getByPlaceholder('搜索进程... (pid:1234)').fill('')
      await window.locator('button[title="刷新"]').click()

      await expect.poll(async () => {
        return window.evaluate(async () => {
          const result = await window.devhub.systemProcess.scan()
          return result?.data.length ?? 0
        })
      }, {
        message: '等待 spec-06 真实进程扫描快照可用',
        timeout: 20_000
      }).toBeGreaterThan(0)

      await window.locator('[data-view-mode="treemap"]').click()
      const treemap = window.getByTestId('process-treemap')
      await expect(treemap).toBeVisible({ timeout: 15_000 })
      await treemap.locator('select').first().selectOption('exe')
      await treemap.locator('select').nth(1).selectOption('rss')

      await expect.poll(async () => window.locator('[data-testid^="treemap-tile-"]').count(), {
        message: '等待真实进程 Treemap SVG tile 渲染',
        timeout: 20_000
      }).toBeGreaterThan(0)

      const report = await treemap.evaluate(async (root): Promise<ProcessTreemapE2EReport> => {
        const svg = root.querySelector('svg')
        if (!svg) {
          throw new Error('process-treemap svg is not mounted')
        }

        const countLabel = root.firstElementChild?.firstElementChild?.textContent?.trim() ?? ''
        if (!/\d+\s*\/\s*\d+/.test(countLabel)) {
          throw new Error('process-treemap count label is missing')
        }

        const tiles = Array.from(root.querySelectorAll('[data-testid^="treemap-tile-"]'))
        const visibleTile = tiles.find((tile) => {
          const rect = tile.querySelector('rect')
          if (!rect) return false
          const width = Number(rect.getAttribute('width') ?? '0')
          const height = Number(rect.getAttribute('height') ?? '0')
          return width > 0 && height > 0
        })

        if (!visibleTile) {
          throw new Error('process-treemap rendered no visible process tile')
        }

        const rect = visibleTile.querySelector('rect')
        if (!rect) {
          throw new Error('process-treemap visible tile has no rect')
        }

        const viewBox = svg.getAttribute('viewBox')?.split(/\s+/).map(Number) ?? []
        const testId = visibleTile.getAttribute('data-testid') ?? ''
        const tilePid = Number(testId.replace('treemap-tile-', ''))
        const scanResult = await window.devhub.systemProcess.scan()

        return {
          containerHeight: root.getBoundingClientRect().height,
          containerWidth: root.getBoundingClientRect().width,
          countLabel,
          persistedMode: window.localStorage.getItem('devhub:process-view-mode'),
          scanProcessCount: scanResult?.data.length ?? 0,
          tileCount: tiles.length,
          tileHeight: Number(rect.getAttribute('height') ?? '0'),
          tilePid,
          tileWidth: Number(rect.getAttribute('width') ?? '0'),
          viewBoxHeight: viewBox[3] ?? 0,
          viewBoxWidth: viewBox[2] ?? 0
        }
      })

      expect(report.scanProcessCount).toBeGreaterThan(0)
      expect(report.countLabel).toMatch(/\d+\s*\/\s*\d+/)
      expect(report.tileCount).toBeGreaterThan(0)
      expect(report.tileCount).toBeLessThanOrEqual(500)
      expect(report.tilePid).toBeGreaterThan(0)
      expect(report.tileWidth).toBeGreaterThan(0)
      expect(report.tileHeight).toBeGreaterThan(0)
      expect(report.containerWidth).toBeGreaterThan(320)
      expect(report.containerHeight).toBeGreaterThan(240)
      expect(report.viewBoxWidth).toBeGreaterThan(0)
      expect(report.viewBoxHeight).toBeGreaterThan(0)
      expect(report.persistedMode).toBe('treemap')
    } finally {
      if (!window.isClosed()) {
        await window.evaluate(async () => {
          await window.devhub.systemProcess.setMode('dev')
        }).catch(() => undefined)
      }
      await closeElectronApp(electronApp)
    }
  })


  test('R8.B spec-13 port security blocklist persists across real Electron restart', async () => {
    test.setTimeout(120_000)
    const listener = await listenOnEphemeralPort()
    const reason = `e2e-spec13-${Date.now()}`
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let cleanupWindow: Page | null = null

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      cleanupWindow = firstLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)
      await cleanupWindow.evaluate(async () => {
        await window.devhub.r8.portSecurity.resetBlocklist('e2e-spec13-prep')
      })
      const createdEntry = await cleanupWindow.evaluate(async ({ port, reason }) => {
        return window.devhub.r8.portSecurity.addBlocklist({
          confirmedBy: 'e2e-spec13',
          port,
          reason
        })
      }, { port: listener.port, reason })
      expect(createdEntry.port).toBe(listener.port)
      expect(createdEntry.reason).toBe(reason)
      expect(createdEntry.source).toBe('user')

      const firstReport = await cleanupWindow.evaluate(async (port): Promise<PortSecurityRestartReport> => {
        const entries = await window.devhub.r8.portSecurity.listBlocklist()
        const tier = await window.devhub.r8.portSecurity.classify(port, '127.0.0.1')
        return {
          defaultCount: entries.filter(entry => entry.source === 'default').length,
          reasons: tier.reasons,
          tier: tier.tier,
          userEntryCount: entries.filter(entry => entry.source === 'user' && entry.port === port).length
        }
      }, listener.port)

      expect(firstReport.defaultCount).toBeGreaterThanOrEqual(30)
      expect(firstReport.userEntryCount).toBe(1)
      expect(firstReport.tier).toBe('Suspicious')
      expect(firstReport.reasons).toContain('user-blocklist')

      await closeElectronApp(firstApp)
      firstApp = null
      cleanupWindow = null

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      cleanupWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      const secondReport = await cleanupWindow.evaluate(async (port): Promise<PortSecurityRestartReport> => {
        const entries = await window.devhub.r8.portSecurity.listBlocklist()
        const tier = await window.devhub.r8.portSecurity.classify(port, '127.0.0.1')
        return {
          defaultCount: entries.filter(entry => entry.source === 'default').length,
          reasons: tier.reasons,
          tier: tier.tier,
          userEntryCount: entries.filter(entry => entry.source === 'user' && entry.port === port).length
        }
      }, listener.port)

      expect(secondReport.defaultCount).toBeGreaterThanOrEqual(30)
      expect(secondReport.userEntryCount).toBe(1)
      expect(secondReport.tier).toBe('Suspicious')
      expect(secondReport.reasons).toContain('user-blocklist')

      await expect.poll(async () => {
        return cleanupWindow?.evaluate(async (port) => {
          const ports = await window.devhub.port.scan()
          return ports.some(item => item.port === port && item.state === 'LISTENING')
        }, listener.port) ?? false
      }, {
        message: '等待 spec-13 真实监听端口进入端口扫描结果',
        timeout: 20_000
      }).toBe(true)

      await buttonByText(cleanupWindow, '监控').click()
      await buttonByText(cleanupWindow, '端口').click()
      await expect(cleanupWindow.getByText('端口监控')).toBeVisible({ timeout: 15_000 })
      await cleanupWindow.getByPlaceholder('搜索端口...').fill(String(listener.port))

      const portCard = cleanupWindow.locator(`[data-port-number="${listener.port}"]`).first()
      await expect(portCard).toBeVisible({ timeout: 15_000 })
      await expect(portCard.getByTestId('security-tier-Suspicious')).toBeVisible()
      await expect(cleanupWindow.getByTestId('public-port-banner')).toContainText('可疑端口')
    } finally {
      if (cleanupWindow && !cleanupWindow.isClosed()) {
        await cleanupWindow.evaluate(async () => {
          await window.devhub.r8.portSecurity.resetBlocklist('e2e-spec13-cleanup')
        }).catch(() => undefined)
      }
      if (secondApp) {
        await closeElectronApp(secondApp).catch(() => undefined)
      }
      if (firstApp) {
        await closeElectronApp(firstApp).catch(() => undefined)
      }
      await closeServer(listener.server)
    }
  })

  test('R8.B spec-14 process tag persists across real Electron restart', async () => {
    test.setTimeout(120_000)
    const label = `r8-spec14-${Date.now()}`
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let cleanupWindow: Page | null = null
    let cleanupReport: ProcessTagRestartReport | null = null

    const restoreTag = async (page: Page, report: ProcessTagRestartReport): Promise<void> => {
      await page.evaluate(async ({ cwd, exe, originalTag }) => {
        const processIdentity = { exe, cwd: cwd ?? undefined }
        if (originalTag) {
          await window.devhub.systemProcess.setProcessTag({
            ...processIdentity,
            color: originalTag.color,
            pinned: originalTag.pinned,
            tag: originalTag.tag
          })
          return
        }
        await window.devhub.systemProcess.removeProcessTag(processIdentity)
      }, report)
    }

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      cleanupWindow = firstLaunch.window
      await resizeMainWindow(firstApp, 1440, 900, cleanupWindow)
      await cleanupWindow.setViewportSize({ width: 1440, height: 900 })
      await dismissAutoDiscoveryIfPresent(cleanupWindow)
      const firstMainPid = await readElectronMainProcessPid(firstApp)

      const firstReport = await cleanupWindow.evaluate(async ({ label, mainPid }): Promise<ProcessTagRestartReport> => {
        type RuntimeProcessTag = {
          color?: ProcessTagE2EColor
          cwd?: string
          exe: string
          key: string
          pinned: boolean
          tag: string
        }
        const unwrapData = (value: unknown): unknown => {
          return typeof value === 'object' && value !== null && 'data' in value
            ? (value as { data?: unknown }).data
            : value
        }
        const normalizeTags = (value: unknown): RuntimeProcessTag[] => {
          const unwrapped = unwrapData(value)
          const payload = typeof unwrapped === 'object' && unwrapped !== null && 'tags' in unwrapped
            ? (unwrapped as { tags?: unknown }).tags
            : unwrapped
          if (!Array.isArray(payload)) return []
          return payload.filter((item): item is RuntimeProcessTag => {
            return typeof item === 'object'
              && item !== null
              && 'exe' in item
              && 'key' in item
              && 'tag' in item
              && typeof (item as { exe?: unknown }).exe === 'string'
              && typeof (item as { key?: unknown }).key === 'string'
              && typeof (item as { tag?: unknown }).tag === 'string'
          })
        }
        const scanResult = await window.devhub.systemProcess.scan()
        const processes = scanResult.data ?? []
        const target = processes.find(process => process.pid === mainPid) ?? processes.find(process => process.pid > 0 && process.name.trim().length > 0)
        if (!target) {
          throw new Error('R8.B spec-14 could not find a real process identity to tag')
        }

        const currentTags = await window.devhub.systemProcess.listProcessTags()
        const original = normalizeTags(currentTags).find(tag => tag.exe === target.name && (tag.cwd ?? null) === (target.workingDir ?? null)) ?? null
        await window.devhub.systemProcess.setProcessTag({
          exe: target.name,
          cwd: target.workingDir,
          color: 'accent',
          pinned: true,
          tag: label
        })
        const saved = normalizeTags(await window.devhub.systemProcess.listProcessTags())
          .find(tag => tag.exe === target.name && (tag.cwd ?? null) === (target.workingDir ?? null) && tag.tag === label)
        if (!saved) {
          throw new Error('R8.B spec-14 process tag write was not visible through listProcessTags')
        }
        const history = await window.devhub.systemProcess.getProcessHistory24h({ exe: target.name, cwd: target.workingDir })
        const historyPayload = typeof history === 'object' && history !== null ? history as { points?: unknown; windowMs?: unknown } : {}
        const historyPoints = Array.isArray(historyPayload.points) ? historyPayload.points.length : 0
        const historyWindowMs = typeof historyPayload.windowMs === 'number' ? historyPayload.windowMs : 86_400_000
        const exported = await window.devhub.systemProcess.exportProcessTags()

        return {
          cwd: saved.cwd ?? null,
          exe: saved.exe,
          exportContainsLabel: exported.json.includes(label),
          historyPointCount: historyPoints,
          historyWindowMs,
          key: saved.key,
          originalTag: original ? { color: original.color, pinned: original.pinned, tag: original.tag } : null,
          pid: target.pid,
          pinned: saved.pinned,
          scanCount: processes.length,
          tag: saved.tag
        }
      }, { label, mainPid: firstMainPid })
      cleanupReport = firstReport

      expect(firstReport.scanCount).toBeGreaterThan(0)
      expect(firstReport.tag).toBe(label)
      expect(firstReport.pinned).toBe(true)
      expect(firstReport.exportContainsLabel).toBe(true)
      expect(firstReport.historyWindowMs).toBe(86_400_000)
      expect(firstReport.historyPointCount).toBeGreaterThanOrEqual(0)

      await cleanupWindow.evaluate(() => {
        window.localStorage.setItem('devhub:process-view-mode', 'list')
      })
      await buttonByText(cleanupWindow, '监控').click()
      await expect(buttonByText(cleanupWindow, '进程')).toBeVisible({ timeout: 15_000 })
      await buttonByText(cleanupWindow, '进程').click()
      await cleanupWindow.getByPlaceholder('搜索进程... (pid:1234)').fill(`pid:${firstReport.pid}`)
      await cleanupWindow.locator('button[title="刷新"]').click()
      await expect(cleanupWindow.getByTestId(`process-row-${firstReport.pid}`)).toBeVisible({ timeout: 20_000 })
      await expect(cleanupWindow.getByTestId(`process-tag-${firstReport.key}`)).toContainText(label, { timeout: 20_000 })

      await closeElectronApp(firstApp)
      firstApp = null
      cleanupWindow = null

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      cleanupWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(cleanupWindow)

      const secondReport = await cleanupWindow.evaluate(async ({ cwd, exe, key, label }): Promise<Pick<ProcessTagRestartReport, 'exportContainsLabel' | 'key' | 'pinned' | 'tag'>> => {
        type RuntimeProcessTag = {
          cwd?: string
          exe: string
          key: string
          pinned: boolean
          tag: string
        }
        const unwrapData = (value: unknown): unknown => {
          return typeof value === 'object' && value !== null && 'data' in value
            ? (value as { data?: unknown }).data
            : value
        }
        const normalizeTags = (value: unknown): RuntimeProcessTag[] => {
          const unwrapped = unwrapData(value)
          const payload = typeof unwrapped === 'object' && unwrapped !== null && 'tags' in unwrapped
            ? (unwrapped as { tags?: unknown }).tags
            : unwrapped
          if (!Array.isArray(payload)) return []
          return payload.filter((item): item is RuntimeProcessTag => {
            return typeof item === 'object'
              && item !== null
              && 'exe' in item
              && 'key' in item
              && 'tag' in item
              && typeof (item as { exe?: unknown }).exe === 'string'
              && typeof (item as { key?: unknown }).key === 'string'
              && typeof (item as { tag?: unknown }).tag === 'string'
          })
        }
        const tags = await window.devhub.systemProcess.listProcessTags()
        const restored = normalizeTags(tags).find(tag => tag.key === key && tag.exe === exe && (tag.cwd ?? null) === cwd)
        if (!restored) {
          throw new Error('R8.B spec-14 persisted process tag was not restored after restart')
        }
        const exported = await window.devhub.systemProcess.exportProcessTags()
        return {
          exportContainsLabel: exported.json.includes(label),
          key: restored.key,
          pinned: restored.pinned,
          tag: restored.tag
        }
      }, {
        cwd: firstReport.cwd,
        exe: firstReport.exe,
        key: firstReport.key,
        label
      })

      expect(secondReport.key).toBe(firstReport.key)
      expect(secondReport.tag).toBe(label)
      expect(secondReport.pinned).toBe(true)
      expect(secondReport.exportContainsLabel).toBe(true)
    } finally {
      if (cleanupWindow && !cleanupWindow.isClosed() && cleanupReport) {
        await restoreTag(cleanupWindow, cleanupReport).catch(() => undefined)
      }
      if (secondApp) {
        await closeElectronApp(secondApp).catch(() => undefined)
      }
      if (firstApp) {
        await closeElectronApp(firstApp).catch(() => undefined)
      }
    }
  })


  test('R8.C spec-26 attached flow covers 30min 24h filter export and realtime IPC', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()
    const sessionId = `e2e-flow-${Date.now()}`

    try {
      await dismissAutoDiscoveryIfPresent(window)
      const report = await window.evaluate(async (runtimeSessionId): Promise<AttachedFlowE2EReport> => {
        const defaultSnapshot = await window.devhub.r8.topology.attachedFlow({ scope: 'runtime' })
        const window24h = await window.devhub.r8.topology.attachedFlow({ scope: 'runtime', windowMs: 86_400_000 })
        const exported = await window.devhub.r8.topology.exportFlow({ scope: 'runtime', format: 'mermaid-sequence' })
        const streamPayloads: Array<{ appendedNodeIds: string[]; appendedTaskIds: Array<string | null>; reason: string }> = []
        const unsubscribe = window.devhub.r8.topology.subscribeFlowEvents((payload) => {
          streamPayloads.push({
            appendedNodeIds: payload.appendedNodes.map((node) => node.id),
            appendedTaskIds: payload.appendedNodes.map((node) => node.taskId),
            reason: payload.reason
          })
        }, { subscriberId: runtimeSessionId, request: { scope: 'runtime' }, intervalMs: 500 })
        let appendStartedAt = performance.now()

        try {
          await new Promise<void>((resolve, reject) => {
            const deadline = performance.now() + 10_000
            const timer = window.setInterval(() => {
              if (streamPayloads.some((payload) => payload.reason === 'initial')) {
                window.clearInterval(timer)
                resolve()
                return
              }
              if (performance.now() > deadline) {
                window.clearInterval(timer)
                reject(new Error('Timed out waiting for initial flow:event-stream payload'))
              }
            }, 100)
          })
          appendStartedAt = performance.now()
          await window.devhub.r8.csv.enqueueRow({
            id: `${runtimeSessionId}-failed`,
            group: runtimeSessionId,
            tool: 'codex',
            prompt: 'R8.C spec-26 e2e realtime flow failure',
            retries: 0
          })
          await new Promise<void>((resolve, reject) => {
            const deadline = performance.now() + 10_000
            const timer = window.setInterval(async () => {
              const tasks = await window.devhub.r8.task.list(runtimeSessionId)
              if (tasks.some((task) => task.status === 'failed' || task.status === 'queued')) {
                window.clearInterval(timer)
                resolve()
                return
              }
              if (performance.now() > deadline) {
                window.clearInterval(timer)
                reject(new Error('Timed out waiting for real queued task to enter attached flow source state'))
              }
            }, 250)
          })
          await new Promise<void>((resolve, reject) => {
            const deadline = performance.now() + 10_000
            const timer = window.setInterval(() => {
              if (streamPayloads.some((payload) => payload.appendedTaskIds.includes(`${runtimeSessionId}-failed`))) {
                window.clearInterval(timer)
                resolve()
                return
              }
              if (performance.now() > deadline) {
                window.clearInterval(timer)
                reject(new Error('Timed out waiting for flow:event-stream append payload'))
              }
            }, 250)
          })
        } finally {
          unsubscribe()
        }

        const filtered = await window.devhub.r8.topology.attachedFlow({
          scope: 'runtime',
          windowMs: 1_800_000,
          filter: { kinds: ['task-start'], taskIds: [`${runtimeSessionId}-failed`] }
        })

        return {
          appendedNodeIds: streamPayloads.flatMap((payload) => payload.appendedNodeIds),
          appendedTaskIds: streamPayloads.flatMap((payload) => payload.appendedTaskIds),
          defaultTruncated: defaultSnapshot.truncated,
          defaultWarnings: defaultSnapshot.warnings.map((warning) => warning.code),
          defaultWindowMs: defaultSnapshot.windowMs,
          exportedStartsWithSequence: exported.content.startsWith('sequenceDiagram'),
          filteredNodeCount: filtered.nodes.length,
          realtimeAppendMs: performance.now() - appendStartedAt,
          streamReasons: streamPayloads.map((payload) => payload.reason),
          window24hMs: window24h.windowMs
        }
      }, sessionId)

      if (report.defaultTruncated) {
        expect(report.defaultWindowMs).toBeGreaterThan(0)
        expect(report.defaultWindowMs).toBeLessThanOrEqual(1_800_000)
        expect(report.defaultWarnings).toContain('E_GRAPH_NODE_LIMIT')
      } else {
        expect(report.defaultWindowMs).toBe(1_800_000)
      }
      expect(report.window24hMs).toBeLessThanOrEqual(86_400_000)
      expect(report.exportedStartsWithSequence).toBe(true)
      expect(report.streamReasons).toContain('initial')
      expect(report.streamReasons).toContain('append')
      expect(report.appendedTaskIds).toContain(`${sessionId}-failed`)
      expect(report.filteredNodeCount).toBeGreaterThanOrEqual(1)
      expect(report.realtimeAppendMs).toBeLessThan(10_000)
    } finally {
      await window.evaluate(async (runtimeSessionId) => {
        await window.devhub.r8.task.abortSession(runtimeSessionId, 'e2e-spec26-cleanup').catch(() => undefined)
      }, sessionId).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })


  test('P6.1/P6.2/P7.1 scoped topology 与 flow 使用真实 IPC 和真实系统数据', async () => {
    test.setTimeout(120_000)
    const { electronApp, window } = await launchApp()
    let createdProjectId: string | null = null

    try {
      await resizeMainWindow(electronApp, 1440, 860, window)
      await window.setViewportSize({ width: 1440, height: 860 })
      await dismissAutoDiscoveryIfPresent(window)

      const report = await window.evaluate(async (repoPath) => {
        const normalizePath = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase()
        const [processResult, ports, windowResult] = await Promise.all([
          window.devhub.systemProcess.scan(),
          window.devhub.port.scan(),
          window.devhub.windowManager.scan(false)
        ])
        let projects = await window.devhub.projects.list()
        let project = projects.find((candidate) => normalizePath(candidate.path) === normalizePath(repoPath)) ?? projects[0] ?? null
        let createdProjectId: string | null = null
        if (!project) {
          project = await window.devhub.projects.add(repoPath)
          createdProjectId = project.id
          projects = await window.devhub.projects.list()
        }

        const processes = processResult.data ?? []
        const windows = windowResult.data ?? []
        const processCandidate = processes.find((candidate) => ports.some((port) => port.pid === candidate.pid) || windows.some((win) => win.pid === candidate.pid)) ?? processes[0]
        const portCandidate = ports.find((candidate) => processes.some((process) => process.pid === candidate.pid)) ?? ports[0]
        const windowCandidate = windows.find((candidate) => processes.some((process) => process.pid === candidate.pid)) ?? windows[0]
        if (!processCandidate || !portCandidate || !windowCandidate || !project) {
          throw new Error('真实 process/port/window/project 数据不足，不能验证 P6/P7')
        }

        const scopes = [
          { kind: 'process' as P6ScopeKind, targetId: processCandidate.pid, rootKind: 'process', rootId: `process-${processCandidate.pid}` },
          { kind: 'port' as P6ScopeKind, targetId: portCandidate.port, rootKind: 'port', rootId: `port-${portCandidate.port}-${portCandidate.pid}-${portCandidate.protocol}` },
          { kind: 'window' as P6ScopeKind, targetId: windowCandidate.hwnd, rootKind: 'window', rootId: `window-${windowCandidate.hwnd}` },
          { kind: 'project' as P6ScopeKind, targetId: project.id, rootKind: 'project', rootId: `project-${project.id}` }
        ]

        const results = []
        for (const descriptor of scopes) {
          const scope = { kind: descriptor.kind, targetId: descriptor.targetId, depth: 2 }
          const [graph, flow, warm] = await Promise.all([
            window.devhub.topology.buildScopedGraph(scope),
            window.devhub.topology.buildScopedFlow(scope),
            window.devhub.topology.warmScope(scope)
          ])
          const root = graph.nodes.find((node) => node.root) ?? null
          results.push({
            edgeCount: graph.edges.length,
            expectedRootId: descriptor.rootId,
            expectedRootKind: descriptor.rootKind,
            kind: descriptor.kind,
            linkCount: flow.links.length,
            nodeCount: graph.nodes.length,
            rootId: root?.id ?? null,
            rootKind: root?.kind ?? null,
            source: graph.source,
            stepCount: flow.steps.length,
            warmEdgeCount: warm.edgeCount,
            warmNodeCount: warm.nodeCount,
            warmOk: warm.ok,
            warmSource: warm.source
          })
        }
        return { createdProjectId, portTarget: portCandidate.port, projectCount: projects.length, processCount: processes.length, results }
      }, process.cwd())
      createdProjectId = report.createdProjectId


      expect(report.processCount).toBeGreaterThan(0)
      expect(report.projectCount).toBeGreaterThan(0)
      expect(report.results.map((result) => result.kind).sort()).toEqual(['port', 'process', 'project', 'window'])
      for (const result of report.results) {
        expect(['cache', 'scan']).toContain(result.source)
        expect(['cache', 'scan']).toContain(result.warmSource)
        expect(result.nodeCount).toBeGreaterThan(0)
        expect(result.stepCount).toBe(result.nodeCount)
        expect(result.linkCount).toBe(result.edgeCount)
        expect(result.rootKind).toBe(result.expectedRootKind)
        expect(result.rootId).toBe(result.expectedRootId)
        expect(result.warmOk).toBe(true)
        expect(result.warmNodeCount).toBeGreaterThan(0)
        expect(result.warmEdgeCount).toBeGreaterThanOrEqual(0)
      }

      await buttonByText(window, '监控').click()
      await expect(buttonByText(window, '进程')).toBeVisible({ timeout: 15000 })
      await expect(buttonByText(window, '端口')).toBeVisible()
      await expect(buttonByText(window, '窗口')).toBeVisible()
      await expect(buttonByText(window, 'AI 任务')).toBeVisible()
      await expect(window.locator('button').filter({ hasText: '拓扑' }).first()).toBeVisible({ timeout: 15_000 })

      await buttonByText(window, '端口').click()
      await expect(window.getByText('端口监控')).toBeVisible({ timeout: 15000 })
      await window.getByPlaceholder('搜索端口...').fill(String(report.portTarget))
      const portCard = window.locator(`[data-port-number="${report.portTarget}"]`).first()
      await expect(portCard).toBeVisible({ timeout: 15000 })
      await portCard.click()

      const graphView = window.getByTestId('attached-graph-view').first()
      await expect(graphView).toBeVisible({ timeout: 15000 })
      await expect(graphView).toHaveAttribute('data-root-kind', 'port')
      await expect(graphView).not.toHaveAttribute('data-source', 'renderer-store')
      await expect.poll(async () => Number(await graphView.getAttribute('data-node-count') ?? '0'), { timeout: 15000 }).toBeGreaterThan(1)

      const flowView = window.getByTestId('attached-flow-view').first()
      await expect(flowView).toHaveAttribute('data-root-kind', 'port')
      await expect(flowView).not.toHaveAttribute('data-source', 'renderer-store')
      await expect.poll(async () => Number(await flowView.getAttribute('data-step-count') ?? '0'), { timeout: 15000 }).toBeGreaterThan(1)
    } finally {
      if (createdProjectId) {
        await window.evaluate(async (projectId) => { await window.devhub.projects.remove(projectId) }, createdProjectId).catch(() => undefined)
      }
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-05 detects a real Cursor-named Electron window through scanner cache', async () => {
    test.setTimeout(120_000)
    const title = `Cursor - Editing main.ts DevHub R8C spec05 ${Date.now()}`
    let electronApp: ElectronApplication | null = null
    let externalProbe: ExternalElectronProbe | null = null

    try {
      externalProbe = startExternalElectronProbe('cursor.exe', title)
      const launched = await launchApp()
      electronApp = launched.electronApp
      const { window } = launched
      await dismissAutoDiscoveryIfPresent(window)
      const externalPid = externalProbe.process.pid ?? 0
      expect(externalPid).toBeGreaterThan(0)

      let report: R8Spec05WindowDetectionReport | null = null
      await expect.poll(async () => {
        const hookScan = await electronApp.evaluate(async () => {
          const hooks = (globalThis as typeof globalThis & {
            __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
          }).__DEVHUB_TEST_HOOKS__
          if (!hooks) {
            throw new Error('Runtime test hooks are not available for R8.C spec-05')
          }
          return hooks.scanWindowsIntoCacheForTests()
        })
        if (!hookScan.success) return false
        const scannedWindow = hookScan.data.find(row => row.title === title) ?? null
        report = await window.evaluate(async (expectedTitle): Promise<R8Spec05WindowDetectionReport | null> => {
          const status = await window.devhub.r8.cli.cursorCopilotStatus() as CursorCopilotE2EStatus
          const matchingSignal = status.signals.find(signal => signal.rawTitle === expectedTitle) ?? null
          if (!matchingSignal) return null
          return {
            scannerRetrySuccess: true,
            windowHwnd: 0,
            windowPid: 0,
            windowProcessName: '',
            status,
            matchingSignal
          }
        }, title)
        if (report && scannedWindow) {
          report = {
            ...report,
            windowHwnd: scannedWindow.hwnd,
            windowPid: scannedWindow.pid,
            windowProcessName: scannedWindow.processName
          }
        } else {
          report = null
        }
        return report !== null
      }, {
        message: '等待真实 cursor.exe Electron 窗口经 WindowManager 扫描进入 R8.C spec-05 detector',
        timeout: 30_000,
        intervals: [750, 1000, 1500]
      }).toBe(true)

      if (!report) throw new Error('R8.C spec-05 did not produce a real Cursor/Copilot detection report')
      expect(report.scannerRetrySuccess).toBe(true)
      expect(report.windowHwnd).toBeGreaterThan(0)
      expect(report.windowPid).toBe(externalPid)
      expect(['cursor', 'cursor.exe']).toContain(report.windowProcessName.toLowerCase())
      expect(report.matchingSignal).toMatchObject({
        tool: 'cursor',
        phase: 'editing',
        confidence: 0.6,
        source: 'window-title',
        rawTitle: title
      })
      expect(report.matchingSignal.titleHash).toMatch(/^[a-f0-9]{16}$/)
      expect(['cursor', 'cursor.exe']).toContain(report.matchingSignal.processName.toLowerCase())
      expect(report.status.rawTitle).toBe(title)
      expect(report.status.phase).toBe('editing')
      expect(report.status.confidence).toBeGreaterThanOrEqual(0.6)
    } finally {
      await stopExternalElectronProbe(externalProbe)
      if (electronApp) {
        await closeElectronApp(electronApp)
      }
    }
  })

  test('R8.C spec-24 global topology covers 100 500 800 fixtures graph kind switching and time cursor', async () => {
    test.setTimeout(120_000)
    const { electronApp, window } = await launchApp()
    try {
      await resizeMainWindow(electronApp, 1440, 860, window)
      await window.setViewportSize({ width: 1440, height: 860 })
      await dismissAutoDiscoveryIfPresent(window)

      const fixtureRows = await electronApp.evaluate(async (_, config): Promise<TopologyFixtureForTestsResult[]> => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        if (!hooks) {
          throw new Error('Runtime test hooks are not available for R8.C spec-24')
        }
        const rows: TopologyFixtureForTestsResult[] = []
        for (const graphKind of config.graphKinds) {
          for (const nodeCount of config.nodeCounts) {
            rows.push(await hooks.buildGlobalTopologyFixtureForTests({
              asOfTs: config.cursor,
              expandAll: nodeCount > 500,
              graphKind,
              nodeCount
            }))
          }
        }
        return rows
      }, {
        cursor: SPEC24_TOPOLOGY_FIXTURE_CURSOR,
        graphKinds: [...SPEC24_TOPOLOGY_FIXTURE_GRAPH_KINDS],
        nodeCounts: [...SPEC24_TOPOLOGY_FIXTURE_NODE_COUNTS]
      })

      expect(fixtureRows).toHaveLength(SPEC24_TOPOLOGY_FIXTURE_GRAPH_KINDS.length * SPEC24_TOPOLOGY_FIXTURE_NODE_COUNTS.length)
      for (const row of fixtureRows) {
        expect(SPEC24_TOPOLOGY_FIXTURE_GRAPH_KINDS).toContain(row.graphKind)
        expect(SPEC24_TOPOLOGY_FIXTURE_NODE_COUNTS).toContain(row.requestedNodeCount as 100 | 500 | 800)
        expect(row.asOfTs).toBe(SPEC24_TOPOLOGY_FIXTURE_CURSOR)
        expect(row.nodeCount).toBe(row.requestedNodeCount)
        expect(row.historicalNodeCount).toBe(row.nodeCount)
        expect(row.source).toBe('scanner-cache')
        expect(row.durationMs).toBeLessThan(SPEC24_TOPOLOGY_FIXTURE_BUDGET_MS)
        expect(row.warningCodes).not.toContain('E_GRAPH_NODE_LIMIT')
      }

      const guardedRows = await electronApp.evaluate(async (_, config): Promise<TopologyFixtureForTestsResult[]> => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__
        if (!hooks) {
          throw new Error('Runtime test hooks are not available for R8.C spec-24 guard')
        }
        const rows: TopologyFixtureForTestsResult[] = []
        for (const graphKind of config.graphKinds) {
          rows.push(await hooks.buildGlobalTopologyFixtureForTests({
            expandAll: false,
            graphKind,
            nodeCount: 800
          }))
        }
        return rows
      }, { graphKinds: [...SPEC24_TOPOLOGY_FIXTURE_GRAPH_KINDS] })
      for (const row of guardedRows) {
        expect(row.degraded).toBe(true)
        expect(row.nodeCount).toBe(500)
        expect(row.warningCodes).toContain('E_GRAPH_NODE_LIMIT')
      }

      await window.evaluate(() => {
        window.dispatchEvent(new CustomEvent('devhub:open-topology-global'))
      })
      const topologyView = window.getByTestId('full-screen-topology-view')
      const graphCanvas = window.getByTestId('graph-canvas')
      await expect(topologyView).toBeVisible({ timeout: 15_000 })
      await expect(graphCanvas).toHaveAttribute('data-kind', 'network-topology', { timeout: 15_000 })

      await window.getByTestId('graph-kind-neural-relationship').click()
      await expect(graphCanvas).toHaveAttribute('data-kind', 'neural-relationship', { timeout: 15_000 })
      await window.getByTestId('graph-kind-flow').click()
      await expect(graphCanvas).toHaveAttribute('data-kind', 'flow', { timeout: 15_000 })
      await window.getByTestId('graph-kind-network-topology').click()
      await expect(graphCanvas).toHaveAttribute('data-kind', 'network-topology', { timeout: 15_000 })

      await window.getByTestId('graph-time-cursor').fill('2026-05-17T08:00')
      await expect.poll(async () => graphCanvas.getAttribute('data-as-of-ts'), {
        message: 'wait for global topology time cursor render',
        timeout: 15_000
      }).not.toBe('current')
      const renderedCursor = Number(await graphCanvas.getAttribute('data-as-of-ts'))
      expect(Number.isFinite(renderedCursor)).toBe(true)
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-25 attached topology covers real entries depth10 favorites and mini mode', async () => {
    test.setTimeout(150_000)
    let listener: { port: number; server: Server } | null = null
    let electronApp: ElectronApplication | null = null
    let probeWindowId: number | null = null
    const probeTitle = `DevHub spec-25 topology window ${Date.now()}`

    try {
      listener = await listenOnEphemeralPort()
      const launched = await launchApp()
      electronApp = launched.electronApp
      const { window } = launched
      probeWindowId = await createRealBrowserWindowWithTitle(electronApp, probeTitle)

      await resizeMainWindow(electronApp, 1440, 860, window)
      await window.setViewportSize({ width: 1440, height: 860 })
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(() => {
        window.localStorage.removeItem('devhub:attached-topology:favorites')
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })

      const report = await window.evaluate(async ({ expectedPort, titlePrefix }): Promise<AttachedTopologySpec25Report> => {
        const [processResult, ports, windowResult] = await Promise.all([
          window.devhub.systemProcess.scan(),
          window.devhub.port.scan(),
          window.devhub.windowManager.scan(false)
        ])
        const processes = processResult.data ?? []
        const windows = windowResult.data ?? []
        const portCandidate = ports.find(port => port.port === expectedPort)
          ?? ports.find(port => port.state === 'LISTENING')
          ?? ports[0]
        const processCandidate = processes.find(process => process.pid === portCandidate?.pid)
          ?? processes.find(process => windows.some(win => win.pid === process.pid))
          ?? processes[0]
        const windowCandidate = windows.find(win => win.title.includes(titlePrefix))
          ?? windows.find(win => win.pid === processCandidate?.pid)
          ?? windows[0]
        if (!processCandidate || !portCandidate || !windowCandidate) {
          throw new Error('Real process/port/window data is insufficient for R8.C spec-25 E2E')
        }

        const ipcGraph = await window.devhub.r8.topology.attachedDeep10({
          scope: 'port',
          targetId: portCandidate.port,
          graphKind: 'network-topology',
          depth: 10,
          expandedNodeIds: [],
          selectedNodeId: null,
          thumbnailMode: false
        })

        return {
          ipcDepth: ipcGraph.snapshot.slice.depth ?? 0,
          ipcLazy: ipcGraph.lazy,
          ipcNodeCount: ipcGraph.snapshot.nodes.length,
          ipcTruncatedAtDepth: ipcGraph.truncatedAtDepth,
          port: portCandidate.port,
          portPid: portCandidate.pid,
          processPid: processCandidate.pid,
          windowHwnd: windowCandidate.hwnd,
          windowTitle: windowCandidate.title
        }
      }, { expectedPort: listener.port, titlePrefix: probeTitle })

      expect(report.processPid).toBeGreaterThan(0)
      expect(report.port).toBeGreaterThan(0)
      expect(report.windowHwnd).toBeGreaterThan(0)
      expect(report.ipcDepth).toBe(10)
      expect(report.ipcLazy).toBe(true)
      expect(report.ipcNodeCount).toBeGreaterThan(0)
      expect(report.ipcTruncatedAtDepth === null || report.ipcTruncatedAtDepth >= 7).toBe(true)

      await window.evaluate(() => {
        window.localStorage.setItem('devhub:process-view-mode', 'card')
      })
      await openMonitorTab(window, 'process', window.getByPlaceholder('搜索进程... (pid:1234)'))
      await window.evaluate(() => {
        window.dispatchEvent(new CustomEvent('devhub:process-view-mode', { detail: { mode: 'card' } }))
      })
      const processSearch = window.locator('input[placeholder*="pid:1234"]').first()
      await expect(processSearch).toBeVisible({ timeout: 15000 })
      await processSearch.fill(`pid:${report.processPid}`)
      const processBadge = window.getByTestId(`process-card-graph-badge-${report.processPid}`)
      await expect(processBadge).toBeVisible({ timeout: 15000 })
      await expect(processBadge).toHaveAttribute('data-graph-entry', 'process-card-attached-topology')
      await expect(processBadge).toHaveAttribute('data-graph-scope', 'process')

      await openMonitorTab(window, 'port', window.getByTestId('port-list-scroll').first())
      await window.locator('input.input-sm').first().fill(String(report.port))
      const portCard = window.getByTestId(`port-card-${report.port}-${report.portPid}`)
      await expect(portCard).toBeVisible({ timeout: 15000 })
      const portBadge = window.getByTestId(`port-card-graph-badge-${report.port}-${report.portPid}`)
      await expect(portBadge).toHaveAttribute('data-graph-entry', 'port-card-attached-topology')
      await expect(portBadge).toHaveAttribute('data-graph-scope', 'port')
      await portCard.scrollIntoViewIfNeeded()
      await portCard.evaluate((element) => {
        element.scrollIntoView({ block: 'center', inline: 'nearest' })
      })
      await portCard.dispatchEvent('click')
      await expect(window.getByTestId('port-attached-topology-button')).toHaveAttribute('data-graph-entry', 'port-focus-attached-topology')

      const graphView = window.getByTestId('attached-graph-view').first()
      await expect(graphView).toBeVisible({ timeout: 15000 })
      await expect(graphView).toHaveAttribute('data-root-kind', 'port')
      await expect(graphView).not.toHaveAttribute('data-source', 'renderer-store')
      await expect.poll(async () => Number(await graphView.getAttribute('data-node-count') ?? '0'), { timeout: 15000 }).toBeGreaterThan(0)
      await window.getByTestId('attached-depth-slider').first().fill('10')
      await expect(graphView).toHaveAttribute('data-depth', '10')
      await expect(window.getByTestId('attached-lazy-banner').first()).toBeVisible({ timeout: 15000 })
      await expect.poll(async () => await graphView.getAttribute('data-lazy'), { timeout: 15000 }).toBe('true')

      await window.getByTestId('attached-favorite-button').first().click()
      await expect(window.getByTestId('attached-favorites-menu').first()).toBeVisible({ timeout: 15000 })
      const favoriteState = await window.evaluate(() => {
        const raw = window.localStorage.getItem('devhub:attached-topology:favorites')
        const favorites = raw ? JSON.parse(raw) as Array<{ scope: string; targetId: number | string; graphKind: string }> : []
        return {
          count: favorites.length,
          graphKind: favorites[0]?.graphKind ?? null,
          scope: favorites[0]?.scope ?? null,
          targetId: favorites[0]?.targetId !== undefined ? String(favorites[0].targetId) : null
        }
      })
      expect(favoriteState.count).toBeGreaterThan(0)
      expect(favoriteState.scope).toBe('port')
      expect(favoriteState.targetId).toBe(String(report.port))
      expect(favoriteState.graphKind).toBe('network-topology')

      await resizeMainWindow(electronApp, 430, 760, window)
      await window.setViewportSize({ width: 430, height: 760 })
      const miniThumbnail = window.getByTestId('attached-mini-thumbnail').first()
      await expect(miniThumbnail).toBeVisible({ timeout: 15000 })
      await miniThumbnail.evaluate((element) => {
        if (!(element instanceof HTMLDetailsElement)) throw new Error('spec-25 mini thumbnail is not details')
        element.open = true
      })
      await expect(window.getByTestId('attached-mini-expanded-card').first()).toBeVisible({ timeout: 15000 })
      const miniPopoutButton = window.getByTestId('attached-mini-popout-button').first()
      await expect(miniPopoutButton).toBeVisible({ timeout: 15000 })
      await miniPopoutButton.evaluate((button) => {
        if (!(button instanceof HTMLButtonElement)) throw new Error('spec-25 mini popout control is not a button')
        button.click()
      })
      await expect(window.getByTestId('attached-mini-floating-card').first()).toBeVisible({ timeout: 15000 })

      await resizeMainWindow(electronApp, 1440, 860, window)
      await window.setViewportSize({ width: 1440, height: 860 })
      await openMonitorTab(window, 'window', window.getByPlaceholder('搜索窗口...'))
      await window.locator('button[title="刷新"]').first().click()
      await expect(window.getByTestId(`window-card-${report.windowHwnd}`)).toBeVisible({ timeout: 15000 })
      await window.locator('input.w-56').first().fill(report.windowTitle)
      const windowBadge = window.getByTestId(`window-card-graph-badge-${report.windowHwnd}`).first()
      await expect(windowBadge).toBeVisible({ timeout: 15000 })
      await expect(windowBadge).toHaveAttribute('data-graph-entry', 'window-card-attached-topology')
      await expect(windowBadge).toHaveAttribute('data-graph-scope', 'window')
      await windowBadge.click()
      await expect(window.getByTestId('window-attached-topology-button')).toHaveAttribute('data-graph-entry', 'window-header-attached-topology')
      await expect(window.getByTestId('window-relationship-panel')).toHaveAttribute('data-graph-kind', 'attached')
    } finally {
      await closeServer(listener?.server ?? null)
      if (electronApp) {
        await closeRealBrowserWindowById(electronApp, probeWindowId)
        await closeElectronApp(electronApp)
      }
    }
  })

  test('X5 ScannerRegistry 在真实主进程中保持单例映射', async () => {
    const { electronApp } = await launchApp()
    try {
      const snapshot = await electronApp.evaluate(() => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__

        if (!hooks) {
          throw new Error('Runtime test hooks are not available')
        }

        return hooks.getScannerRegistrySnapshot()
      })

      expect(snapshot.map((row) => row.kind).sort()).toEqual(
        [...EXPECTED_RUNTIME_SINGLETON_KINDS].sort()
      )
      expect(new Set(snapshot.map((row) => row.kind)).size).toBe(snapshot.length)

      for (const row of snapshot) {
        expect(row.instanceType).toBeTruthy()
      }
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('X2 preload 白名单在 renderer world 中形成真实可调用 surface', async () => {
    const { electronApp, window } = await launchApp()
    try {
      await dismissAutoDiscoveryIfPresent(window)

      const surface = await getRuntimePreloadSurfaceSnapshot(window)

      expect(surface.topLevelKeys).toEqual([...EXPECTED_PRELOAD_TOP_LEVEL_KEYS])

      for (const methodPath of EXPECTED_PRELOAD_METHODS) {
        expect(surface.typeMap[methodPath]).toBe('function')
      }

      if (surface.hasDevObs) {
        for (const methodPath of OPTIONAL_DEV_OBS_METHODS) {
          expect(surface.typeMap[methodPath]).toBe('function')
        }
      }

      for (const forbiddenPath of FORBIDDEN_PRELOAD_PATHS) {
        expect(surface.typeMap[forbiddenPath]).toBeUndefined()
      }

      const runtimeCalls = await window.evaluate(async () => {
        const drives = await window.devhub.system.getDrives()
        const groups = await window.devhub.groups.list()
        const notifications = await window.devhub.notification.getUnreadCount()
        const projects = await window.devhub.projects.list()
        const scannerStatus = await window.devhub.scanner.getStatus()
        const settings = await window.devhub.settings.get()
        const tags = await window.devhub.tags.list()
        const taskHistory = await window.devhub.taskHistory.list({ limit: 5 })
        const tools = await window.devhub.tools.getStatus()
        const watcherStatus = await window.devhub.projects.watcher?.status?.()

        window.devhub.logs.clear('__codex_autoresearch_x2__')
        window.devhub.scanner.subscribe()

        return {
          drivesCount: drives.length,
          groupsCount: groups.length,
          notifications,
          projectsCount: projects.length,
          scannerStatusType: scannerStatus === null ? 'null' : typeof scannerStatus,
          settingsType: typeof settings,
          tagsCount: tags.length,
          taskHistoryCount: taskHistory.length,
          toolsCount: tools.length,
          watcherRunningType: watcherStatus ? typeof watcherStatus.running : 'undefined'
        }
      })

      expect(runtimeCalls.drivesCount).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.groupsCount).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.notifications).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.projectsCount).toBeGreaterThanOrEqual(0)
      expect(['null', 'object']).toContain(runtimeCalls.scannerStatusType)
      expect(runtimeCalls.settingsType).toBe('object')
      expect(runtimeCalls.tagsCount).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.taskHistoryCount).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.toolsCount).toBeGreaterThanOrEqual(0)
      expect(runtimeCalls.watcherRunningType).toBe('boolean')
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('X6 PowerShellGateway 在真实主进程中对并发 PowerShell 调用施加 semaphore', async () => {
    const { electronApp } = await launchApp()
    try {
      const result = await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__

        if (!hooks) {
          throw new Error('Runtime test hooks are not available')
        }

        return hooks.runPowerShellConcurrencyProbeForTests({
          count: 10,
          sampleIntervalMs: 20,
          sleepMs: 400,
          timeoutMs: 4000
        })
      })

      expect(result.count).toBe(10)
      expect(result.fulfilledCount).toBe(10)
      expect(result.rejectedCount).toBe(0)
      expect(result.maxActiveCount).toBeLessThanOrEqual(2)
      expect(result.maxRunningPids).toBeLessThanOrEqual(2)
      expect(result.maxQueuedCount).toBeGreaterThanOrEqual(8)
      expect(result.completedCount).toBeGreaterThanOrEqual(10)
      expect(result.failedCount).toBe(0)
      expect(result.timedOutCount).toBe(0)
      expect(result.abortedCount).toBe(0)
      expect(result.durationMs).toBeGreaterThanOrEqual(1500)
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('X7 统一退出清理链能够产出结构化 disposal report', async () => {
    const { electronApp } = await launchApp()
    try {
      const result = await electronApp.evaluate(async () => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__

        if (!hooks) {
          throw new Error('Runtime test hooks are not available')
        }

        return hooks.disposeRuntimeForTests()
      })

      expect(result.killedChildren).toBeGreaterThanOrEqual(0)
      expect(result.report.total).toBe(EXPECTED_DISPOSAL_ENTRIES.length)
      expect(result.report.failed).toEqual([])
      expect(result.report.timedOut).toEqual([])
      expect(result.report.remainingAfter).toEqual([])
      expect(result.report.succeeded).toEqual(expect.arrayContaining(EXPECTED_DISPOSAL_ENTRIES as unknown as string[]))

      const disposalState = await electronApp.evaluate(() => {
        const hooks = (globalThis as typeof globalThis & {
          __DEVHUB_TEST_HOOKS__?: RuntimeTestHooks
        }).__DEVHUB_TEST_HOOKS__

        if (!hooks) {
          throw new Error('Runtime test hooks are not available')
        }

        return hooks.getDisposalRegistryState()
      })

      expect(disposalState.remaining).toEqual([])
      expect(disposalState.lastReport?.remainingAfter).toEqual([])
      expect(disposalState.lastReport?.failed ?? []).toEqual([])
      expect(disposalState.lastReport?.timedOut ?? []).toEqual([])
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('X8 DevObservabilityPanel 可通过真实热键打开并暴露核心指标', async () => {
    const { electronApp, window } = await launchApp({
      enableDevObservability: true
    })
    let backpressureProbe: ChildProcess | null = null
    let backpressureProbeIdentity: ProcessIdentity | null = null

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        const mode = await window.devhub.systemProcess.setMode('all')
        if (!mode.ok) throw new Error(mode.reason ?? 'process:set-mode all failed')
        const baseline = await window.devhub.scanner.retryScanner('processes')
        if (!baseline.success) throw new Error(baseline.error ?? 'baseline process scanner retry failed')
      })

      const probe = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
        windowsHide: true
      })
      backpressureProbe = probe
      await new Promise<void>((resolve, reject) => {
        probe.once('spawn', resolve)
        probe.once('error', reject)
      })
      backpressureProbeIdentity = readWindowsProcessIdentity(probe.pid ?? 0)
        ?? (probe.pid ? { pid: probe.pid, creationTime: '' } : null)

      await window.evaluate(async () => {
        const retry = await window.devhub.scanner.retryScanner('processes')
        if (!retry.success) throw new Error(retry.error ?? 'process scanner retry failed')
      })
      await window.bringToFront()

      const devObsAvailable = await window.evaluate(() =>
        Boolean((window as typeof window & {
          devhub?: {
            devObs?: RuntimeDevObsApi
          }
        }).devhub?.devObs)
      )
      expect(devObsAvailable).toBe(true)

      await window.keyboard.press('Control+Shift+D')

      const panel = window.getByTestId('dev-obs-panel')
      await expect(panel).toBeVisible({ timeout: 5000 })

      for (const metricId of [
        'metric-main-rss',
        'metric-renderer-rss',
        'metric-ps-children',
        'metric-cpu',
        'metric-ipc-rpm',
        'metric-react-commits'
      ] as const) {
        await expect(panel.getByTestId(metricId)).toBeVisible()
      }

      await assertDevObservabilityReady(window, panel)

      await panel.getByRole('button', { name: 'IPC' }).click()
      await expect(panel.getByTestId('metric-ipc-throttle-summary')).toBeVisible()
      await expect(panel.getByTestId('metric-ipc-throttle')).toBeVisible()

      await panel.getByRole('button', { name: '扫描器' }).click()
      await expect(panel.getByTestId('metric-scanner-backpressure')).toBeVisible()
      await expect(panel.getByTestId('metric-ps-pool')).toBeVisible()
      await expect.poll(async () => {
        return window.evaluate(async () => {
          const api = (window as typeof window & {
            devhub?: {
              devObs?: RuntimeDevObsApi
            }
          }).devhub?.devObs

          if (!api) {
            return false
          }

          const snapshot = await api.getRuntimeMetrics()
          return snapshot.extended.scannerBackpressure.length >= 1
        })
      }, {
        message: '等待 Renderer ACK Backpressure 进入可观测状态',
        timeout: 15000
      }).toBe(true)

      const exportResult = await window.evaluate(async () => {
        const api = (window as typeof window & {
          devhub?: {
            devObs?: RuntimeDevObsApi
          }
        }).devhub?.devObs

        if (!api) {
          throw new Error('devObs API is not available')
        }

        return api.exportDiagnosticBundle()
      })

      expect(exportResult.bytes).toBeGreaterThan(0)
      expect(existsSync(exportResult.path)).toBe(true)

      await panel.getByRole('button', { name: '关闭' }).click()
      await expect(panel).toBeHidden()

      await window.keyboard.press('Control+Alt+D')
      await expect(panel).toBeVisible({ timeout: 5000 })
    } finally {
      let backpressureCleanupError: Error | null = null
      if (backpressureProbe) {
        if (backpressureProbe.exitCode === null && backpressureProbe.signalCode === null) {
          const guard = verifyDestructiveIdentity(backpressureProbeIdentity, backpressureProbe.pid ?? 0)
          if (!guard.verified) {
            backpressureCleanupError = new CleanupError('Refused backpressure probe child kill', createCleanupTelemetry({
              actions: ['refused'],
              expectedIdentity: backpressureProbeIdentity,
              identityVerified: false,
              observedBefore: guard.observed,
              passed: false,
              reason: guard.reason
            }))
          } else {
            backpressureProbe.kill()
            await waitForChildProcessExit(backpressureProbe, 2_000)
          }
        }
        if (!backpressureCleanupError && backpressureProbe.pid && backpressureProbe.exitCode === null && backpressureProbe.signalCode === null) {
          const cleanup = killWindowsProcessTree(backpressureProbeIdentity)
          if (!cleanup.passed) {
            backpressureCleanupError = new CleanupError('Refused backpressure probe taskkill', cleanup)
          } else {
            await waitForChildProcessExit(backpressureProbe, 2_000)
          }
        }
      }
      if (!window.isClosed()) {
        await window.evaluate(async () => {
          await window.devhub.systemProcess.setMode('dev')
        }).catch(() => undefined)
      }
      await closeElectronApp(electronApp)
      expect(backpressureCleanupError, backpressureCleanupError?.message ?? 'backpressure process cleanup passed').toBeNull()
    }
  })

  test('R8.C spec-11 skill editor renders real Monaco workers in R8 Ops', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        await window.devhub.r8.integrations.setFlag('R8.C.skill.library', true, 'e2e-spec11')
        await window.devhub.r8.integrations.setFlag('R8.C.skill.builtin', true, 'e2e-spec11')
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(window)
      const skillEditor = window.getByTestId('skill-editor-panel')
      await expect(skillEditor).toBeVisible({ timeout: 30_000 })
      await skillEditor.scrollIntoViewIfNeeded()

      await expect(skillEditor.getByTestId('skill-selector').locator('option').first()).toBeAttached({ timeout: 15_000 })
      await expect(skillEditor.getByTestId('skill-monaco-frame').locator('.monaco-editor')).toBeVisible({ timeout: 30_000 })
      await expect(skillEditor.locator('textarea[aria-label="Skill editor loading"]')).toHaveCount(0)

      await skillEditor.getByRole('button', { name: 'SCRIPT' }).click()
      await skillEditor.getByTestId('skill-script-language').selectOption('python')
      await expect(skillEditor.getByTestId('skill-monaco-frame').locator('.monaco-editor')).toBeVisible({ timeout: 15_000 })

      const workerProbe = await window.evaluate(() => {
        const monacoEnvironment = (globalThis as typeof globalThis & {
          MonacoEnvironment?: {
            getWorker: (workerId: string, label: string) => Worker
          }
        }).MonacoEnvironment
        if (!monacoEnvironment) {
          throw new Error('MonacoEnvironment is not available after loading SkillEditorPanel')
        }

        return ['editor', 'json', 'typescript', 'yaml'].map((label): RuntimeMonacoWorkerProbe => {
          const worker = monacoEnvironment.getWorker(`e2e-${label}`, label)
          const result = {
            constructorName: worker.constructor.name,
            hasTerminate: typeof worker.terminate === 'function',
            label
          }
          worker.terminate()
          return result
        })
      })

      expect(workerProbe.map(worker => worker.label)).toEqual(['editor', 'json', 'typescript', 'yaml'])
      for (const worker of workerProbe) {
        expect(worker.constructorName.length).toBeGreaterThan(0)
        expect(worker.hasTerminate).toBe(true)
      }
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-34 recovery detects dirty relaunch and creates a pre-recovery snapshot', async () => {
    test.setTimeout(120_000)
    const sessionId = `e2e-spec34-${Date.now()}`
    let firstApp: ElectronApplication | null = null
    let secondApp: ElectronApplication | null = null
    let secondWindow: Page | null = null
    let userDataPath = ''
    let dirtyStorePath = ''

    try {
      const firstLaunch = await launchApp()
      firstApp = firstLaunch.electronApp
      await dismissAutoDiscoveryIfPresent(firstLaunch.window)
      userDataPath = await firstApp.evaluate(({ app }) => app.getPath('userData'))
      await closeElectronApp(firstApp)
      firstApp = null

      dirtyStorePath = writeDirtyRuntimeStoreMarker(userDataPath, sessionId)
      writeRecoveryLifecycleMarker(userDataPath, sessionId)

      const secondLaunch = await launchApp()
      secondApp = secondLaunch.electronApp
      secondWindow = secondLaunch.window
      await dismissAutoDiscoveryIfPresent(secondWindow)

      await secondWindow.evaluate(async (runtimeSessionId) => {
        const task = await window.devhub.r8.csv.enqueueRow({
          id: `${runtimeSessionId}-row`,
          group: runtimeSessionId,
          tool: 'codex',
          prompt: 'R8.C spec-34 relaunch recovery verifies real queued work',
          dry_run: true
        })
        if (task.status !== 'queued') {
          throw new Error(`R8.C spec-34 expected a queued task, got ${task.status}`)
        }
      }, sessionId)

      dirtyStorePath = writeDirtyRuntimeStoreMarker(userDataPath, sessionId)
      writeRecoveryLifecycleMarker(userDataPath, sessionId)

      const dirtyResponse = await secondWindow.evaluate(async () => window.devhub.r8.recovery.checkDirty())
      expect(dirtyResponse.findings.map(finding => finding.kind).sort()).toEqual([
        'pending-tasks-in-queue',
        'unclean-shutdown',
        'unsaved-store'
      ])
      expect(JSON.stringify(dirtyResponse.findings.find(finding => finding.kind === 'pending-tasks-in-queue')?.details ?? {})).toContain(sessionId)
      expect(JSON.stringify(dirtyResponse.findings.find(finding => finding.kind === 'unsaved-store')?.details ?? {})).toContain('devhub-r8-runtime.json.tmp')

      await secondWindow.evaluate(() => {
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(secondWindow)
      const recoveryDialog = secondWindow.getByTestId('recovery-dialog')
      await expect(recoveryDialog).toBeVisible({ timeout: 15_000 })
      await expect(recoveryDialog.getByText('unclean-shutdown')).toBeVisible()
      await expect(recoveryDialog.getByText('pending-tasks-in-queue')).toBeVisible()
      await expect(recoveryDialog.getByText('unsaved-store')).toBeVisible()

      const restoreReport = await secondWindow.evaluate(async (kindsToRestore) => {
        return window.devhub.r8.recovery.restoreState({
          kindsToRestore,
          confirmedBy: 'e2e-spec34',
          userChoice: 'restore-all'
        })
      }, dirtyResponse.findings.map(finding => finding.kind))

      expect(restoreReport?.snapshotsCreated[0]).toMatchObject({
        reason: 'pre-recovery'
      })
      expect(restoreReport?.appliedActions.some(action => action.finding === 'pending-tasks-in-queue')).toBe(true)
    } finally {
      if (secondWindow) {
        await secondWindow.evaluate(async (runtimeSessionId) => {
          await window.devhub.r8.task.abortSession(runtimeSessionId, 'e2e-spec34-cleanup').catch(() => undefined)
          const reports = await window.devhub.r8.recovery.report()
          const targetReports = reports.filter(item => JSON.stringify(item).includes(runtimeSessionId))
          for (const report of targetReports) {
            await window.devhub.r8.recovery.dismiss({ reportId: report.reportId }).catch(() => undefined)
          }
        }, sessionId).catch(() => undefined)
      }
      if (dirtyStorePath) {
        rmSync(dirtyStorePath, { force: true })
      }
      if (secondApp) {
        await closeElectronApp(secondApp)
      }
      if (firstApp) {
        await closeElectronApp(firstApp)
      }
    }
  })

  test('R8.C spec-35 RestoreWizard restores selected backup categories through real IPC', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()
    let createdBundleId = ''

    try {
      await dismissAutoDiscoveryIfPresent(window)
      const created = await window.evaluate(async () => window.devhub.r8.backup.create({
        categories: ['settings', 'csv-tasks', 'skills', 'audit-log'],
        confirmedBy: 'e2e-spec35'
      }))
      const createdRecord = created as { backupId?: string; bundleId?: string }
      if (!createdRecord.backupId || !createdRecord.bundleId) {
        throw new Error('R8.C spec-35 backup:create did not return backupId and bundleId')
      }
      createdBundleId = createdRecord.bundleId

      await window.evaluate(() => {
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(window)
      const wizard = window.getByTestId('backup-restore-wizard')
      await expect(wizard).toBeVisible({ timeout: 15_000 })
      await wizard.scrollIntoViewIfNeeded()
      await expect(window.getByTestId('backup-count')).toHaveText(/[1-9]\d*/, { timeout: 15_000 })
      await window.getByTestId('backup-restore-select').selectOption(createdRecord.backupId)

      await expect(window.getByTestId('backup-category-settings')).toBeChecked()
      await expect(window.getByTestId('backup-category-csv-tasks')).toBeChecked()
      await expect(window.getByTestId('backup-category-skills')).toBeChecked()
      await expect(window.getByTestId('backup-category-audit-log')).toBeChecked()
      await window.getByTestId('backup-category-csv-tasks').click()
      await window.getByTestId('backup-category-audit-log').click()
      await window.getByTestId('backup-restore-confirm').click()
      await window.getByTestId('backup-restore-button').click()

      await expect(window.getByTestId('backup-restore-status')).toHaveText('2/2', { timeout: 30_000 })
      await expect(window.getByTestId('backup-pre-snapshot-id')).toHaveText(/[0-9a-f-]{36}/)

      const backupCount = await window.evaluate(async () => (await window.devhub.r8.backup.list()).length)
      expect(backupCount).toBeGreaterThan(0)
    } finally {
      if (createdBundleId) {
        await window.evaluate(async (bundleId) => {
          await window.devhub.r8.backup.delete({ bundleId, confirmedBy: 'e2e-spec35-cleanup' }).catch(() => undefined)
        }, createdBundleId).catch(() => undefined)
      }
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-36 diagnostic pack exports a redacted local artifact from R8 Ops', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()
    const seededSecret = 'sk-ant-e2e-spec36-1234567890abcdef'

    try {
      await dismissAutoDiscoveryIfPresent(window)
      const userDataPath = await electronApp.evaluate(({ app }) => app.getPath('userData'))
      const auditDir = join(userDataPath, 'logs')
      mkdirSync(auditDir, { recursive: true })
      appendFileSync(join(auditDir, 'security-audit.log'), `${JSON.stringify({
        timestamp: new Date().toISOString(),
        ts: Math.floor(Date.now() / 1000),
        action: 'e2e:diagnostic-redaction',
        op: 'e2e:diagnostic-redaction',
        target: {
          note: 'R8.C spec-36 Playwright fixture',
          token: seededSecret
        },
        result: 'success',
        outcome: 'success'
      })}\n`, 'utf8')

      await window.evaluate(() => {
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(window)
      await expect(window.getByTestId('diagnostic-pack-panel')).toBeVisible({ timeout: 15_000 })
      await window.getByTestId('diagnostic-pack-export-button').click()

      await expect(window.getByTestId('diagnostic-pack-export-status')).toHaveAttribute('data-state', 'exported', { timeout: 30_000 })
      await expect(window.getByTestId('diagnostic-pack-section-count')).toHaveText('4')
      await expect(window.getByTestId('diagnostic-pack-screenshots')).toHaveAttribute('data-state', 'excluded')
      await expect(window.getByTestId('diagnostic-pack-preview-redactions')).toHaveText(/[1-9]\d*/)
      await expect(window.getByTestId('diagnostic-pack-artifact-path')).toHaveText(/\S/)

      const artifactPathText = await window.getByTestId('diagnostic-pack-artifact-path').textContent()
      if (!artifactPathText) {
        throw new Error('R8.C spec-36 diagnostic artifact path was not rendered')
      }
      const artifactPath = artifactPathText.trim()
      expect(existsSync(artifactPath)).toBe(true)

      const manifestPath = join(artifactPath, 'manifest.json')
      expect(existsSync(manifestPath)).toBe(true)
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RuntimeDiagnosticManifest
      expect(manifest.artifactPath).toBe(artifactPath)
      expect(manifest.noTelemetry).toBe(true)
      expect(manifest.redactionsApplied).toBeGreaterThan(0)
      expect(manifest.sectionsIncluded).toEqual([
        'observability-snapshot',
        'audit-log',
        'system-info',
        'env-config-redacted'
      ])
      expect(manifest.sectionsIncluded).not.toContain('screenshots')

      const auditSection = manifest.sections.find(section => section.section === 'audit-log')
      if (!auditSection) {
        throw new Error('R8.C spec-36 diagnostic manifest did not include audit-log section metadata')
      }
      expect(auditSection.redactionCount).toBeGreaterThan(0)
      const auditSectionText = readFileSync(join(artifactPath, auditSection.relativePath), 'utf8')
      expect(auditSectionText).not.toContain(seededSecret)
      expect(auditSectionText).toContain('[REDACTED')
    } finally {
      await closeElectronApp(electronApp)
    }
  })

  test('R8.C spec-37 permission TTL countdown renders real IPC grants in R8 Ops', async () => {
    test.setTimeout(60_000)
    const { electronApp, window } = await launchApp()

    try {
      await dismissAutoDiscoveryIfPresent(window)
      await window.evaluate(async () => {
        await window.devhub.r8.permission.revokeAll('e2e-spec37')
        await window.devhub.r8.permission.request({
          op: 'inject',
          scope: { instanceId: 'e2e-spec37' },
          ttlMs: 65_000,
          confirmedBy: 'e2e-spec37'
        })
        window.dispatchEvent(new Event('devhub:open-monitor'))
      })
      await navigateMonitorPageToR8Ops(window)
      await expect(window.getByTestId('permission-countdown-list')).toBeVisible({ timeout: 15_000 })

      const countdownList = window.getByTestId('permission-countdown-list')
      const countdown = countdownList.locator('[data-testid^="permission-countdown-"]').first()
      await expect(countdown).toBeVisible({ timeout: 15_000 })
      await expect(countdown).toHaveAttribute('data-expiry-critical', 'false')
      await expect(countdown).toHaveText(/\d{2}:\d{2}/)

      await expect.poll(async () => countdown.getAttribute('data-expiry-critical'), {
        message: 'waiting for real TTL countdown to enter the red under-one-minute state',
        timeout: 12_000
      }).toBe('true')
      await expect(countdown).toHaveText(/00:[0-5]\d/)
    } finally {
      await window.evaluate(async () => {
        await window.devhub.r8.permission.revokeAll('e2e-spec37')
      }).catch(() => undefined)
      await closeElectronApp(electronApp)
    }
  })

  test('task refresh-state-continuity keeps exact detail state across refresh, resident tabs, RIGHT, and BrowserWindow', async () => {
    test.setTimeout(15 * 60_000)

    type RefreshTarget = WindowInfo
    type DiagnosticState = {
      added: number
      removed: number
      blankSamples: number
      layoutShift: number
      mismatches: Array<{ title: string; hwnd: string }>
      stop: () => void
    }
    type ProcessRow = { pid: number; parentPid: number; name: string; creationTime: string }
    type ProcessCleanupProbe = {
      exactSurvivors: ProcessRow[]
      pidReuseObservations: ProcessRow[]
      identityIncomplete: ProcessRow[]
    }

    const taskRoot = join(process.cwd(), '..', '.trellis', 'tasks', '08-27-devhub-refresh-state-continuity')
    const researchRoot = join(taskRoot, 'research')
    const generationId = `refresh-${Date.now()}-${process.pid}`
    const generationRoot = join(researchRoot, 'runtime-generations', generationId)
    const screenshotRoot = join(generationRoot, 'screenshots')
    const userDataPath = join(test.info().outputDir, `electron-user-data-${generationId}`)
    const generationPath = join(generationRoot, 'runtime-generation.json')
    const runtimeReceiptPath = join(generationRoot, 'refresh-runtime-receipt.json')
    const visualReceiptPath = join(generationRoot, 'visual-receipt.json')
    const performanceReceiptPath = join(generationRoot, 'performance-receipt.json')
    const cleanupReceiptPath = join(generationRoot, 'cleanup-receipt.json')
    const windowScanRateLimitRpm = 30
    const windowScanCadenceMs = Math.ceil(60_000 / windowScanRateLimitRpm) + 50
    mkdirSync(screenshotRoot, { recursive: true })

    const safeError = (error: unknown): string => {
      const raw = error instanceof Error ? error.message : String(error)
      return raw
        .replace(/[A-Z]:\\[^\s"']+/gi, '[path]')
        .replace(/\s+/g, ' ')
        .slice(0, 500)
    }
    const writeJson = (path: string, value: unknown): void => {
      writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    }
    const hashFile = (path: string): { bytes: number; sha256: string } => {
      const bytes = readFileSync(path)
      return { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
    }
    const hashTree = (root: string): { files: number; bytes: number; sha256: string } => {
      const paths: string[] = []
      const visit = (directory: string): void => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name)
          if (entry.isDirectory()) visit(path)
          else if (entry.isFile()) paths.push(path)
        }
      }
      visit(root)
      paths.sort((left, right) => left.localeCompare(right, 'en'))
      const digest = createHash('sha256')
      let bytes = 0
      for (const path of paths) {
        const relativePath = relative(root, path).replaceAll('\\', '/')
        const content = readFileSync(path)
        bytes += content.byteLength
        digest.update(`${relativePath}\0${content.byteLength}\0`)
        digest.update(content)
      }
      return { files: paths.length, bytes, sha256: digest.digest('hex') }
    }
    const readProcessIdentities = (pids: number[]): ProcessRow[] => {
      const exact = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))]
      if (exact.length === 0) return []
      const stdout = execFileSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ids=@(${exact.join(',')}); @(Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ProcessId } | Select-Object ProcessId,ParentProcessId,Name,CreationDate) | ConvertTo-Json -Compress`
      ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 15_000, windowsHide: true }).trim()
      if (!stdout) return []
      const parsed = JSON.parse(stdout) as Array<{ ProcessId?: number; ParentProcessId?: number; Name?: string; CreationDate?: string }> | { ProcessId?: number; ParentProcessId?: number; Name?: string; CreationDate?: string }
      return (Array.isArray(parsed) ? parsed : [parsed]).map(row => ({
        pid: Number(row.ProcessId ?? 0),
        parentPid: Number(row.ParentProcessId ?? 0),
        name: String(row.Name ?? ''),
        creationTime: String(row.CreationDate ?? '').trim()
      })).filter(row => row.pid > 0)
    }
    const readProcessTree = (roots: number[]): ProcessRow[] => {
      if (roots.length === 0) return []
      const stdout = execFileSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CreationDate | ConvertTo-Json -Compress'
      ], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 15_000, windowsHide: true }).trim()
      if (!stdout) return []
      const parsed = JSON.parse(stdout) as Array<{ ProcessId?: number; ParentProcessId?: number; Name?: string; CreationDate?: string }> | { ProcessId?: number; ParentProcessId?: number; Name?: string; CreationDate?: string }
      const rows = (Array.isArray(parsed) ? parsed : [parsed]).map(row => ({
        pid: Number(row.ProcessId ?? 0),
        parentPid: Number(row.ParentProcessId ?? 0),
        name: String(row.Name ?? ''),
        creationTime: String(row.CreationDate ?? '').trim()
      })).filter(row => row.pid > 0)
      const owned = new Set(roots)
      let changed = true
      while (changed) {
        changed = false
        for (const row of rows) {
          if (!owned.has(row.pid) && owned.has(row.parentPid)) {
            owned.add(row.pid)
            changed = true
          }
        }
      }
      return rows.filter(row => owned.has(row.pid)).sort((left, right) => left.pid - right.pid)
    }
    const processLedgerKey = (row: ProcessRow): string => {
      if (!row.creationTime) {
        throw new Error(`Process ledger identity is missing CreationDate for PID ${row.pid}`)
      }
      return `${row.pid}:${row.creationTime}`
    }
    const mergeProcessRows = (existing: ProcessRow[], observed: ProcessRow[]): ProcessRow[] => {
      const byIdentity = new Map(existing.map(row => [processLedgerKey(row), row]))
      for (const row of observed) {
        byIdentity.set(processLedgerKey(row), row)
      }
      return [...byIdentity.values()].sort((left, right) => left.pid - right.pid || left.creationTime.localeCompare(right.creationTime))
    }
    const probeExactProcessCleanup = (expected: ProcessRow[]): ProcessCleanupProbe => {
      const observed = readProcessIdentities(expected.map(row => row.pid))
      const expectedByPid = new Map<number, ProcessRow[]>()
      for (const row of expected) {
        const candidates = expectedByPid.get(row.pid) ?? []
        candidates.push(row)
        expectedByPid.set(row.pid, candidates)
      }
      const exactSurvivors: ProcessRow[] = []
      const pidReuseObservations: ProcessRow[] = []
      const identityIncomplete = expected.filter(row => row.creationTime.length === 0)
      for (const row of observed) {
        const candidates = expectedByPid.get(row.pid) ?? []
        if (candidates.length === 0 || !row.creationTime) {
          identityIncomplete.push(row)
        } else if (candidates.some(prior => prior.creationTime === row.creationTime && prior.name.toLowerCase() === row.name.toLowerCase())) {
          exactSurvivors.push(row)
        } else {
          pidReuseObservations.push(row)
        }
      }
      return { exactSurvivors, pidReuseObservations, identityIncomplete }
    }
    const harnessPath = resolve(process.cwd(), 'e2e', 'example.spec.ts')
    const builtOutputRoot = resolve(process.cwd(), 'out')
    const productSourceRoot = resolve(process.cwd(), 'src')
    const captureExecutedBytes = () => ({
      harness: hashFile(harnessPath),
      out: hashTree(builtOutputRoot),
      product: hashTree(productSourceRoot)
    })
    const executedByteCas: {
      before: ReturnType<typeof captureExecutedBytes>
      after: ReturnType<typeof captureExecutedBytes> | null
      stable: boolean
    } = {
      before: captureExecutedBytes(),
      after: null,
      stable: false
    }
    const p95 = (values: number[]): number => {
      const sorted = [...values].sort((left, right) => left - right)
      return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? Number.POSITIVE_INFINITY
    }
    const maxBoxDelta = (
      before: { x: number; y: number; width: number; height: number },
      after: { x: number; y: number; width: number; height: number }
    ): number => Math.max(
      Math.abs(before.x - after.x),
      Math.abs(before.y - after.y),
      Math.abs(before.width - after.width),
      Math.abs(before.height - after.height)
    )

    let electronApp: ElectronApplication | null = null
    let mainWindow: Page | null = null
    let popoutPage: Page | null = null
    let popoutBrowserWindowId: number | null = null
    let launchPid = 0
    let mainPid = 0
    let probeAId: number | null = null
    let probeBId: number | null = null
    let continuityPort: { port: number; server: Server } | null = null
    let continuityPortOwner: R8PortPopoutProbe | null = null
    let continuityAiProbe: ExternalElectronProbe | null = null
    let continuityAiProbePid = 0
    let continuityAiTaskId = ''
    let ownedProcesses: ProcessRow[] = []
    let operationCount = 0
    let bodyCompleted = false
    let failure: string | null = null
    const pageErrors: string[] = []
    const pageCrashes: string[] = []
    const consoleErrors: string[] = []
    const mainNavigations: string[] = []
    let mainContextRetryCount = 0
    const memorySamples: Array<Record<string, unknown>> = []
    const visual: Record<string, unknown> = {}
    const performance: Record<string, unknown> = {}
    const runtime: Record<string, unknown> = {}
    const taskResourceCleanupErrors: string[] = []
    const cleanupTelemetries: CleanupTelemetry[] = []
    const recordCleanupFailure = (error: unknown, reason: string): void => {
      if (error instanceof CleanupError) {
        cleanupTelemetries.push(error.telemetry)
        return
      }
      cleanupTelemetries.push(createCleanupTelemetry({
        actions: ['refused'],
        expectedIdentity: null,
        identityVerified: false,
        observedBefore: null,
        passed: false,
        reason: `${reason}: ${safeError(error)}`
      }))
    }
    const generation: Record<string, unknown> = {
      schemaVersion: 1,
      task: '.trellis/tasks/08-27-devhub-refresh-state-continuity',
      generationId,
      createdAt: new Date().toISOString(),
      userDataPath,
      launchArgs: ['out/main/index.js', '--enable-dev-obs'],
      roots: [],
      descendants: [],
      windows: [],
      ports: [],
      executedByteCas,
      cleanupPolicy: 'registered BrowserWindow IDs, process handles, then PID plus Win32 CreationDate verification',
      processLedgerAppendOnly: true,
      processLedgerKey: '(pid,CreationDate)',
      jobObjectUsed: false,
      jobObjectReason: 'no existing task-owned Windows Job Object helper is available in this repository'
    }

    const channelCount = async (page: Page, channel: string): Promise<number> => page.evaluate(async expectedChannel => {
      const snapshot = await window.devhub.devObs?.getRuntimeMetrics()
      return snapshot?.ipcRpm.top.find(row => row.channel === expectedChannel)?.totalSinceBoot ?? 0
    }, channel)
    const resetIpc = async (page: Page): Promise<void> => {
      const cleared = await page.evaluate(async () => window.devhub.devObs?.resetMetrics(['ipc']))
      expect(cleared?.cleared).toContain('ipc')
    }
    const secondStableFrame = async (page: Page, startedAt: number): Promise<number> => page.evaluate(start => (
      new Promise<number>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start))))
    ), startedAt)
    const measureWindowRefreshCommit = async (refreshButton: Locator): Promise<{
      elapsedMs: number
      revisionBefore: number
      revisionAfter: number
    }> => refreshButton.evaluate(async element => {
      const root = document.querySelector('[data-testid="window-monitor-root"]')
      if (!(root instanceof HTMLElement)) throw new Error('Window monitor root is unavailable')
      const revisionBefore = Number(root.getAttribute('data-window-refresh-revision'))
      if (!Number.isSafeInteger(revisionBefore)) throw new Error('Window refresh revision is invalid')
      const startedAt = performance.now()

      return new Promise((resolve, reject) => {
        let settled = false
        const observer = new MutationObserver(() => finishIfCommitted())
        const timeout = window.setTimeout(() => {
          if (settled) return
          settled = true
          observer.disconnect()
          reject(new Error(`Timed out waiting for Window refresh revision after ${revisionBefore}`))
        }, 30_000)
        const finishIfCommitted = (): void => {
          if (settled) return
          const revisionAfter = Number(root.getAttribute('data-window-refresh-revision'))
          const pending = root.getAttribute('data-window-refresh-pending')
          if (!Number.isSafeInteger(revisionAfter) || revisionAfter <= revisionBefore || pending !== 'false') return

          const stale = root.getAttribute('data-window-refresh-stale')
          const code = root.getAttribute('data-window-refresh-code') ?? ''
          settled = true
          observer.disconnect()
          window.clearTimeout(timeout)
          if (stale !== 'false' || code !== '') {
            reject(new Error(`Window refresh revision ${revisionAfter} failed: stale=${stale} code=${code}`))
            return
          }
          requestAnimationFrame(() => requestAnimationFrame(() => resolve({
            elapsedMs: performance.now() - startedAt,
            revisionBefore,
            revisionAfter
          })))
        }

        observer.observe(root, {
          attributes: true,
          attributeFilter: [
            'data-window-refresh-revision',
            'data-window-refresh-pending',
            'data-window-refresh-stale',
            'data-window-refresh-code'
          ]
        })
        ;(element as HTMLElement).click()
        finishIfCommitted()
      })
    })
    const readDisplayedIdentity = async (page: Page): Promise<{ title: string; hwnd: string; status: string | null }> => page.evaluate(() => ({
      title: document.querySelector('[data-testid="window-detail-field-title"] dd')?.textContent?.trim() ?? '',
      hwnd: document.querySelector('[data-testid="window-detail-field-hwnd"] dd')?.textContent?.trim() ?? '',
      status: document.querySelector('[data-testid="window-detail-resolution-status"]')?.getAttribute('data-resolution-status') ?? null
    }))
    const startDiagnostics = async (page: Page, targets: RefreshTarget[]): Promise<void> => page.evaluate((input) => {
      const host = globalThis as typeof globalThis & { __refreshContinuityDiagnostic?: DiagnosticState }
      host.__refreshContinuityDiagnostic?.stop()
      const state: DiagnosticState = {
        added: 0,
        removed: 0,
        blankSamples: 0,
        layoutShift: 0,
        mismatches: [],
        stop: () => undefined
      }
      const containsDetail = (node: Node): boolean => node instanceof Element
        && (node.matches('[data-testid="window-detail-content"]') || Boolean(node.querySelector('[data-testid="window-detail-content"]')))
      const mutationObserver = new MutationObserver(records => {
        for (const record of records) {
          state.added += [...record.addedNodes].filter(containsDetail).length
          state.removed += [...record.removedNodes].filter(containsDetail).length
        }
      })
      mutationObserver.observe(document.body, { childList: true, subtree: true })
      const interval = window.setInterval(() => {
        const content = document.querySelector<HTMLElement>('[data-testid="window-detail-content"]')
        if (!content || content.offsetParent === null) return
        const title = content.querySelector('[data-testid="window-detail-field-title"] dd')?.textContent?.trim() ?? ''
        const hwnd = content.querySelector('[data-testid="window-detail-field-hwnd"] dd')?.textContent?.trim() ?? ''
        if (!title || !hwnd) {
          state.blankSamples += 1
          return
        }
        if (!input.some(target => target.title === title && String(target.hwnd) === hwnd)) {
          state.mismatches.push({ title, hwnd })
        }
      }, 16)
      let layoutObserver: PerformanceObserver | null = null
      if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
        layoutObserver = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean }
            if (!shift.hadRecentInput) state.layoutShift += shift.value
          }
        })
        layoutObserver.observe({ type: 'layout-shift' })
      }
      state.stop = () => {
        mutationObserver.disconnect()
        layoutObserver?.disconnect()
        window.clearInterval(interval)
      }
      host.__refreshContinuityDiagnostic = state
    }, targets)
    const stopDiagnostics = async (page: Page): Promise<Omit<DiagnosticState, 'stop'>> => page.evaluate(() => {
      const host = globalThis as typeof globalThis & { __refreshContinuityDiagnostic?: DiagnosticState }
      const state = host.__refreshContinuityDiagnostic
      if (!state) throw new Error('refresh continuity diagnostic is not installed')
      state.stop()
      const snapshot = {
        added: state.added,
        removed: state.removed,
        blankSamples: state.blankSamples,
        layoutShift: state.layoutShift,
        mismatches: [...state.mismatches]
      }
      delete host.__refreshContinuityDiagnostic
      return snapshot
    })
    const sampleMemory = async (label: string): Promise<void> => {
      if (!electronApp || !mainWindow) return
      await (mainWindow as Page & { requestGC?: () => Promise<void> }).requestGC?.().catch(() => undefined)
      let main: { pid: number; rss: number; browserWindowCount: number } | null = null
      let lastMainContextError: unknown = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          main = await electronApp.evaluate(({ BrowserWindow }) => ({
            pid: process.pid,
            rss: process.memoryUsage().rss,
            browserWindowCount: BrowserWindow.getAllWindows().length
          }))
          if (main.pid !== mainPid) {
            throw new Error(`Electron main identity changed: expected ${mainPid}, observed ${main.pid}`)
          }
          break
        } catch (error) {
          lastMainContextError = error
          const exactMainAlive = readProcessIdentities([mainPid])
            .some(row => row.pid === mainPid && row.name.toLowerCase() === 'electron')
          if (!exactMainAlive || attempt === 2) throw error
          mainContextRetryCount += 1
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
      if (!main) throw lastMainContextError ?? new Error('Electron main runtime sample unavailable')
      const renderer = await mainWindow.evaluate(() => ({
        heap: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null
      }))
      const metrics = await mainWindow.evaluate(async () => window.devhub.devObs?.getRuntimeMetrics())
      memorySamples.push({
        label,
        operationCount,
        mainRss: main.rss,
        rendererHeap: renderer.heap,
        psChildCount: metrics?.psChildCount ?? null,
        browserWindowCount: main.browserWindowCount
      })
    }
    const destroyTaskBrowserWindow = async (id: number | null): Promise<void> => {
      if (id === null || !electronApp) return
      let lastError: unknown = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const result = await electronApp.evaluate(({ BrowserWindow }, windowId) => {
            const registryHost = globalThis as typeof globalThis & {
              __DEVHUB_E2E_BROWSER_WINDOWS__?: Map<number, unknown>
            }
            const probe = BrowserWindow.fromId(windowId)
            if (probe && !probe.isDestroyed()) probe.destroy()
            registryHost.__DEVHUB_E2E_BROWSER_WINDOWS__?.delete(windowId)
            const remaining = BrowserWindow.fromId(windowId)
            return {
              mainPid: process.pid,
              absent: !remaining || remaining.isDestroyed(),
              registered: BrowserWindow.getAllWindows().some(candidate => candidate.id === windowId)
            }
          }, id)
          if (result.mainPid !== mainPid) {
            throw new Error(`Electron main identity changed: expected ${mainPid}, observed ${result.mainPid}`)
          }
          if (!result.absent || result.registered) {
            throw new Error(`Task BrowserWindow ${id} remained registered after destroy`)
          }
          return
        } catch (error) {
          lastError = error
          const exactMainAlive = readProcessIdentities([mainPid])
            .some(row => row.pid === mainPid && row.name.toLowerCase() === 'electron')
          if (!exactMainAlive || attempt === 2) throw error
          mainContextRetryCount += 1
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
      throw lastError ?? new Error(`Task BrowserWindow ${id} destroy did not complete`)
    }
    const waitScannerSettled = async (page: Page, kind: 'ports' | 'processes' | 'aiTasks', previousUpdatedAt: number): Promise<void> => {
      await expect.poll(async () => page.evaluate(async ({ scannerKind, prior }) => {
        const metrics = await window.devhub.devObs?.getRuntimeMetrics()
        const row = metrics?.extended.scannerHealth.find(candidate => candidate.kind === scannerKind)
        return Boolean(row && row.state !== 'scanning' && ((row.lastRunAt ?? 0) > prior || row.state === 'failed'))
      }, { scannerKind: kind, prior: previousUpdatedAt }), {
        message: `waiting for ${kind} scanner retry to settle`,
        timeout: 45_000,
        intervals: [100, 250, 500, 1000]
      }).toBe(true)
    }

    try {
      const launched = await launchApp({ enableDevObservability: true, userDataPath })
      electronApp = launched.electronApp
      mainWindow = launched.window
      launchPid = electronApp.process().pid ?? 0
      mainPid = await readElectronMainProcessPid(electronApp)
      generation.roots = [launchPid, mainPid]
      writeJson(generationPath, generation)

      mainWindow.on('pageerror', error => pageErrors.push(safeError(error)))
      mainWindow.on('crash', () => pageCrashes.push('main-renderer-crash'))
      mainWindow.on('console', message => {
        if (message.type() === 'error') consoleErrors.push(safeError(message.text()))
      })
      mainWindow.on('framenavigated', frame => {
        if (frame === mainWindow?.mainFrame()) mainNavigations.push(frame.url())
      })
      await electronApp.evaluate(({ app }) => {
        const host = globalThis as typeof globalThis & {
          __REFRESH_CONTINUITY_MAIN_EVENTS__?: Array<Record<string, unknown>>
        }
        const events: Array<Record<string, unknown>> = []
        host.__REFRESH_CONTINUITY_MAIN_EVENTS__ = events
        app.on('render-process-gone', (_event, contents, details) => {
          events.push({ type: 'render-process-gone', webContentsId: contents.id, reason: details.reason, exitCode: details.exitCode })
        })
        app.on('child-process-gone', (_event, details) => {
          events.push({ type: 'child-process-gone', processType: details.type, reason: details.reason, exitCode: details.exitCode })
        })
      })

      await resizeMainWindow(electronApp, 1440, 900, mainWindow)
      await mainWindow.setViewportSize({ width: 1440, height: 900 })
      await dismissAutoDiscoveryIfPresent(mainWindow)

      const titlePrefix = `DevHub refresh harness ${generationId}`
      const titleA = `${titlePrefix} A`
      const titleB = `${titlePrefix} B`
      probeAId = await createRealBrowserWindowWithTitle(electronApp, titleA)
      probeBId = await createRealBrowserWindowWithTitle(electronApp, titleB)
      await electronApp.browserWindow(mainWindow).then(nativeWindow => nativeWindow.evaluate(browserWindow => {
        browserWindow.show()
        browserWindow.focus()
      }))
      await mainWindow.bringToFront()

      let targets: RefreshTarget[] = []
      await expect.poll(async () => {
        const found = await mainWindow!.evaluate(async (titles) => {
          const result = await window.devhub.windowManager.scan(false)
          return titles.map(title => result.data?.find(row => row.title === title) ?? null)
        }, [titleA, titleB])
        targets = found.filter((row): row is RefreshTarget => row !== null)
        return targets.filter(row => createExactWindowTargetResolutionRequest(row, crypto.randomUUID()) !== null).length
      }, {
        message: 'waiting for both registered harmless BrowserWindows to enter the real WindowManager inventory',
        timeout: 30_000,
        intervals: [250, 500, 1000]
      }).toBe(2)
      const [targetA, targetB] = targets
      expect(targetA).toBeDefined()
      expect(targetB).toBeDefined()
      let exactTargets: WindowTargetResolutionResult[] = []
      await expect.poll(async () => {
        const requests = targets
          .map(row => createExactWindowTargetResolutionRequest(row, crypto.randomUUID()))
          .filter((request): request is NonNullable<typeof request> => request !== null)
        if (requests.length !== targets.length) return []
        exactTargets = await mainWindow!.evaluate(async currentRequests => Promise.all(
          currentRequests.map(request => window.devhub.windowManager.resolveTarget(request))
        ), requests)
        return exactTargets.map(result => result.status)
      }, {
        message: 'waiting for both real BrowserWindow owner generations to enter the canonical process inventory',
        timeout: 30_000,
        intervals: [250, 500, 1000]
      }).toEqual(['resolved', 'resolved'])

      const initialOwnedProcesses = readProcessTree([launchPid, mainPid])
      const initialMainIdentity = initialOwnedProcesses.find(row => row.pid === mainPid)
      if (!initialMainIdentity?.creationTime) {
        throw new Error('Electron main Win32_Process identity is unavailable before the task generation is registered')
      }
      ownedProcesses = mergeProcessRows(ownedProcesses, initialOwnedProcesses)
      generation.descendants = ownedProcesses
      generation.windows = targets.map((target, index) => ({
        browserWindowId: index === 0 ? probeAId : probeBId,
        hwnd: target.hwnd,
        ownerPid: target.pid,
        title: target.title,
        targetIdentity: exactTargets[index]?.target ?? null
      }))
      writeJson(generationPath, generation)

      await mainWindow.evaluate(() => window.dispatchEvent(new Event('devhub:open-monitor')))
      await expect(mainWindow.getByTestId('monitor-panel')).toBeVisible({ timeout: 15_000 })
      await mainWindow.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'window' } })))
      const windowMonitorRoot = mainWindow.getByTestId('window-monitor-root')
      await expect(windowMonitorRoot).toBeVisible({ timeout: 15_000 })
      const windowRefresh = mainWindow.getByTestId('window-view-header').getByRole('button', { name: /刷新|Refresh/ }).first()
      const cardA = mainWindow.getByTestId(`window-card-${targetA.hwnd}`)
      const cardB = mainWindow.getByTestId(`window-card-${targetB.hwnd}`)
      const initialCardsVisible = await Promise.all([cardA, cardB].map(card => card.isVisible().catch(() => false)))
      if (!initialCardsVisible.every(Boolean)) {
        await windowRefresh.click()
      }
      await expect(cardA).toBeVisible({ timeout: 30_000 })
      await expect(cardB).toBeVisible({ timeout: 30_000 })
      await cardA.evaluate(element => (element as HTMLElement).click())
      const detail = mainWindow.getByTestId('window-detail-content')
      const detailTitle = mainWindow.getByTestId('window-detail-field-title').locator('dd')
      const detailHwnd = mainWindow.getByTestId('window-detail-field-hwnd').locator('dd')
      const resolution = mainWindow.getByTestId('window-detail-resolution-status')
      await expect(detailTitle).toHaveText(titleA, { timeout: 15_000 })
      await expect(detailHwnd).toHaveText(String(targetA.hwnd))
      await expect(resolution).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
      await detail.evaluate((element, token) => element.setAttribute('data-refresh-continuity-token', token), generationId)
      await cardA.evaluate((element, token) => element.setAttribute('data-refresh-continuity-row-token', token), generationId)
      await detail.evaluate(async element => {
        const host = element.closest('[data-right-slide-detail-host]')
        await Promise.all((host?.getAnimations({ subtree: true }) ?? []).map(animation => animation.finished.catch(() => undefined)))
      })

      const searchInput = mainWindow.locator('.window-view-search-input')
      const listScrollOwner = mainWindow.getByTestId('window-monitor-root').locator(':scope > .flex-1.overflow-y-auto').first()
      await searchInput.fill(titlePrefix)
      await expect(cardA).toBeVisible()
      await expect(cardB).toBeVisible()
      const scrollProbeSetup = await listScrollOwner.evaluate(element => {
        const owner = element as HTMLElement
        const priorCssText = owner.style.cssText
        owner.style.setProperty('flex', '0 0 72px')
        owner.style.setProperty('height', '72px')
        owner.style.setProperty('max-height', '72px')
        const max = Math.max(0, owner.scrollHeight - owner.clientHeight)
        owner.scrollTop = Math.min(40, max)
        return { priorCssText, initial: { top: owner.scrollTop, max } }
      })
      const initialScroll = scrollProbeSetup.initial
      await searchInput.focus()
      const headerBefore = await mainWindow.getByTestId('window-view-header').boundingBox()
      const detailBefore = await detail.boundingBox()
      if (!headerBefore || !detailBefore) throw new Error('Window header/detail bounds are unavailable before refresh')
      await detail.screenshot({ path: join(screenshotRoot, 'window-refresh-before.png') })

      // Constrain only this probe's real scroll owner so the task-owned A/B
      // subset has deterministic non-zero overflow; host window churn cannot
      // relabel native scroll anchoring as a same-content refresh regression.
      expect(initialScroll.top).toBeGreaterThan(0)
      await resetIpc(mainWindow)
      await mainWindow.waitForTimeout(windowScanCadenceMs)
      const scrollProbeCommit = await measureWindowRefreshCommit(windowRefresh)
      await expect.poll(() => channelCount(mainWindow!, 'window:scan'), {
        message: 'waiting for the non-zero scroll continuity refresh',
        timeout: 30_000
      }).toBe(1)
      const scrollAfterProbeState = await listScrollOwner.evaluate(element => {
        const owner = element as HTMLElement
        return { top: owner.scrollTop, max: Math.max(0, owner.scrollHeight - owner.clientHeight) }
      })
      const scrollAfterProbe = scrollAfterProbeState.top
      expect(scrollProbeCommit.revisionAfter - scrollProbeCommit.revisionBefore).toBe(1)
      expect(Math.abs(scrollAfterProbe - initialScroll.top)).toBeLessThanOrEqual(1)
      await listScrollOwner.evaluate((element, priorCssText) => {
        const owner = element as HTMLElement
        owner.style.cssText = priorCssText
      }, scrollProbeSetup.priorCssText)
      operationCount += 1

      await expect(cardA).toBeVisible()
      await expect(cardB).toBeVisible()
      await searchInput.focus()
      await startDiagnostics(mainWindow, targets)
      await resetIpc(mainWindow)
      await sampleMemory('before-window-refresh')

      const warmRefreshSamples: number[] = []
      for (let index = 1; index <= 30; index += 1) {
        // WINDOW_SCAN is intentionally protected by the production 30 RPM
        // high-frequency-scan bucket. Pace supported user intents before the
        // timer starts so AC8 measures real scan+commit latency rather than a
        // deliberate pre-handler throttle wait.
        await mainWindow.waitForTimeout(windowScanCadenceMs)
        await expect(windowRefresh).toBeEnabled({ timeout: 45_000 })
        const refreshCommit = await measureWindowRefreshCommit(windowRefresh)
        await expect(detailTitle).toHaveText(titleA)
        await expect(detailHwnd).toHaveText(String(targetA.hwnd))
        await expect.poll(() => channelCount(mainWindow!, 'window:scan'), {
          message: `waiting for explicit Window refresh IPC ${index}/30`,
          timeout: 30_000
        }).toBe(index)
        await expect(windowRefresh).toBeEnabled({ timeout: 45_000 })
        await expect(windowMonitorRoot).toHaveAttribute('data-window-refresh-pending', 'false')
        await expect(windowMonitorRoot).toHaveAttribute('data-window-refresh-stale', 'false')
        await expect(windowMonitorRoot).toHaveAttribute('data-window-refresh-code', '')
        await expect(detail).toHaveAttribute('data-refresh-continuity-token', generationId)
        await expect(cardA).toHaveAttribute('data-refresh-continuity-row-token', generationId)
        expect(refreshCommit.revisionAfter - refreshCommit.revisionBefore).toBe(1)
        if (index > 2 && index <= 12) warmRefreshSamples.push(refreshCommit.elapsedMs)
        operationCount += 1
      }
      performance.windowRefreshRateLimitRpm = windowScanRateLimitRpm
      performance.windowRefreshCadenceMs = windowScanCadenceMs
      performance.warmup = 2
      performance.validSamples = 10
      performance.warmRefreshMs = warmRefreshSamples
      performance.warmRefreshP95Ms = p95(warmRefreshSamples)

      const filteredScrollAfterRefresh = await listScrollOwner.evaluate(element => (element as HTMLElement).scrollTop)
      const focusAfterRefresh = await searchInput.evaluate(element => document.activeElement === element)
      const headerAfter = await mainWindow.getByTestId('window-view-header').boundingBox()
      const detailAfter = await detail.boundingBox()
      if (!headerAfter || !detailAfter) throw new Error('Window header/detail bounds are unavailable after refresh')
      const refreshDiagnostics = await stopDiagnostics(mainWindow)
      const headerDelta = maxBoxDelta(headerBefore, headerAfter)
      const detailDelta = maxBoxDelta(detailBefore, detailAfter)
      runtime.windowRefreshCheckpoint = {
        headerBefore,
        headerAfter,
        headerDelta,
        detailBefore,
        detailAfter,
        detailDelta,
        scrollBefore: initialScroll,
        scrollAfter: scrollAfterProbe,
        scrollMaxAfter: scrollAfterProbeState.max,
        filteredScrollAfterRefresh,
        focusAfter: focusAfterRefresh,
        diagnostics: refreshDiagnostics
      }
      await detail.screenshot({ path: join(screenshotRoot, 'window-refresh-after.png') })
      expect(await channelCount(mainWindow, 'window:scan')).toBe(30)
      expect(refreshDiagnostics.removed).toBe(0)
      expect(refreshDiagnostics.blankSamples).toBe(0)
      expect(refreshDiagnostics.mismatches).toEqual([])
      expect(refreshDiagnostics.layoutShift).toBeLessThanOrEqual(0.01)
      expect(headerDelta).toBeLessThanOrEqual(1)
      expect(detailDelta).toBeLessThanOrEqual(1)
      expect(Math.abs(scrollAfterProbe - initialScroll.top)).toBeLessThanOrEqual(1)
      expect(focusAfterRefresh).toBe(true)
      expect(warmRefreshSamples).toHaveLength(10)
      expect(p95(warmRefreshSamples)).toBeLessThanOrEqual(500)
      await sampleMemory('after-window-refresh-30')

      await expect(cardA).toBeVisible()
      await expect(cardB).toBeVisible()
      await cardA.evaluate(element => (element as HTMLElement).click())
      await expect(detailTitle).toHaveText(titleA)
      await expect(resolution).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
      await searchInput.focus()
      await startDiagnostics(mainWindow, targets)
      await resetIpc(mainWindow)
      const targetSwitchSamples: number[] = []
      const identityTrace: Array<Record<string, unknown>> = []
      let targetSwitchRevision = 0
      for (let round = 1; round <= 20; round += 1) {
        for (const requested of [targetB, targetA]) {
          targetSwitchRevision += 1
          const card = requested.hwnd === targetA.hwnd ? cardA : cardB
          const startedAt = await mainWindow.evaluate(() => performance.now())
          await card.evaluate(element => (element as HTMLElement).click())
          await expect(detailTitle).toHaveText(requested.title)
          await expect(detailHwnd).toHaveText(String(requested.hwnd))
          await expect(resolution).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
          const committedStableMs = await secondStableFrame(mainWindow, startedAt)
          if (targetSwitchRevision > 2 && targetSwitchRevision <= 12) targetSwitchSamples.push(committedStableMs)
          const displayed = await readDisplayedIdentity(mainWindow)
          identityTrace.push({
            revision: targetSwitchRevision,
            round,
            requestedHwnd: requested.hwnd,
            requestedTitle: requested.title,
            displayedHwnd: displayed.hwnd,
            displayedTitle: displayed.title,
            resolutionStatusAtSecondFrame: displayed.status
          })
          operationCount += 1
        }
      }
      const switchDiagnostics = await stopDiagnostics(mainWindow)
      expect(targetSwitchSamples).toHaveLength(10)
      expect(p95(targetSwitchSamples)).toBeLessThanOrEqual(500)
      expect(await channelCount(mainWindow, 'window:scan')).toBe(0)
      expect(switchDiagnostics.removed).toBe(0)
      expect(switchDiagnostics.blankSamples).toBe(0)
      expect(switchDiagnostics.mismatches).toEqual([])
      expect(switchDiagnostics.layoutShift).toBeLessThanOrEqual(0.01)
      expect(await searchInput.inputValue()).toBe(titlePrefix)
      expect(await searchInput.evaluate(element => document.activeElement === element)).toBe(true)
      await sampleMemory('after-target-switch-20-rounds')

      await startDiagnostics(mainWindow, targets)
      for (let round = 1; round <= 20; round += 1) {
        await mainWindow.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'process' } })))
        await expect(mainWindow.getByTestId('process-view')).toBeVisible({ timeout: 15_000 })
        await mainWindow.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'window' } })))
        await expect(mainWindow.getByTestId('window-monitor-root')).toBeVisible({ timeout: 15_000 })
        await expect(detailTitle).toHaveText(titleA)
        await expect(detail).toHaveAttribute('data-refresh-continuity-token', generationId)
        expect(await searchInput.inputValue()).toBe(titlePrefix)
        operationCount += 2
      }
      const residentDiagnostics = await stopDiagnostics(mainWindow)
      expect(residentDiagnostics.removed).toBe(0)
      expect(residentDiagnostics.blankSamples).toBe(0)
      expect(await searchInput.evaluate(element => document.activeElement === element)).toBe(true)
      await sampleMemory('after-resident-tab-20-rounds')

      continuityPort = await listenOnEphemeralPort()
      const continuityProbeTitle = `Codex refresh continuity ${generationId}`
      continuityAiProbe = startExternalElectronProbe('codex.exe', continuityProbeTitle)
      expect(continuityAiProbe.process.pid ?? 0).toBeGreaterThan(0)
      continuityAiProbePid = await resolveExternalProbeWindowPid(mainWindow, continuityProbeTitle)
      continuityAiProbe.processIdentity = continuityAiProbe.processIdentity
        ?? readWindowsProcessIdentity(continuityAiProbe.process.pid ?? 0)
      if (process.platform === 'win32' && !continuityAiProbe.processIdentity?.creationTime) {
        throw new Error('External Electron probe Win32_Process identity is unavailable before the generation is updated')
      }
      continuityAiTaskId = await waitForTrackedAiTask(mainWindow, continuityAiProbePid, 'codex')
      expect(continuityAiTaskId).toBeTruthy()
      await expect.poll(async () => mainWindow!.evaluate(async ({ targetPid, targetPort }) => {
        await window.devhub.scanner.retryScanner('ports')
        const snapshot = await window.devhub.scanner.getSnapshot()
        const candidates = snapshot.ports.data.filter(port => port.port === targetPort)
        const resolved = candidates.find(port => port.pid === targetPid)
          ?? candidates.find(port => port.localAddress.includes('127.0.0.1'))
          ?? candidates[0]
        return resolved
          ? { localAddress: resolved.localAddress, pid: resolved.pid, port: resolved.port }
          : null
      }, { targetPid: process.pid, targetPort: continuityPort.port }), {
        message: 'waiting for the task-owned real listener to enter the canonical port snapshot',
        timeout: 30_000,
        intervals: [250, 500, 1000]
      }).not.toBeNull()
      continuityPortOwner = await mainWindow.evaluate(async ({ targetPid, targetPort }) => {
        const snapshot = await window.devhub.scanner.getSnapshot()
        const candidates = snapshot.ports.data.filter(port => port.port === targetPort)
        const resolved = candidates.find(port => port.pid === targetPid)
          ?? candidates.find(port => port.localAddress.includes('127.0.0.1'))
          ?? candidates[0]
        return resolved
          ? { localAddress: resolved.localAddress, pid: resolved.pid, port: resolved.port }
          : null
      }, { targetPid: process.pid, targetPort: continuityPort.port })
      if (!continuityPortOwner) throw new Error('Task-owned continuity port disappeared after canonical admission')
      generation.roots = [
        launchPid,
        mainPid,
        continuityAiProbe.process.pid ?? 0,
        continuityAiProbePid
      ].filter(pid => pid > 0)
      generation.ports = [{ port: continuityPortOwner.port, pid: continuityPortOwner.pid, localAddress: continuityPortOwner.localAddress }]
      generation.externalProbe = {
        processIdentity: continuityAiProbe.processIdentity,
        pid: continuityAiProbePid,
        taskId: continuityAiTaskId,
        title: continuityProbeTitle
      }
      const siblingOwnedProcesses = readProcessTree(generation.roots as number[])
      const siblingRequiredPids = [mainPid, continuityAiProbePid]
      if (siblingRequiredPids.some(pid => !siblingOwnedProcesses.some(row => row.pid === pid && row.creationTime.length > 0))) {
        throw new Error('Task sibling Win32_Process identity is unavailable before the generation is updated')
      }
      ownedProcesses = mergeProcessRows(ownedProcesses, siblingOwnedProcesses)
      generation.descendants = ownedProcesses
      writeJson(generationPath, generation)

      const runSiblingRefresh = async (
        tab: 'port' | 'process' | 'ai-task',
        rootTestId: string,
        scannerKind: 'ports' | 'processes' | 'aiTasks',
        headerLocator: (page: Page) => Locator,
        buttonLocator: (page: Page) => Locator,
        continuityLocator: (page: Page) => Promise<Locator>,
        screenshotStem: string,
        setupContinuity: (page: Page, row: Locator) => Promise<{
          focusOwner: Locator
          scrollOwner: Locator
          selectionIsCurrent: () => Promise<boolean>
        }>,
        screenshotMasks?: (page: Page) => Locator[]
      ): Promise<Record<string, unknown>> => {
        await mainWindow!.evaluate(nextTab => window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: nextTab } })), tab)
        const root = mainWindow!.getByTestId(rootTestId)
        await expect(root).toBeVisible({ timeout: 20_000 })
        await root.evaluate((element, token) => element.setAttribute('data-refresh-continuity-token', token), generationId)
        const header = headerLocator(mainWindow!)
        const button = buttonLocator(mainWindow!)
        const continuity = await continuityLocator(mainWindow!)
        await expect(header).toBeVisible()
        await expect(button).toBeVisible()
        await expect(continuity).toBeVisible({ timeout: 30_000 })
        await continuity.evaluate((element, token) => element.setAttribute('data-refresh-continuity-row-token', token), generationId)
        const continuityState = await setupContinuity(mainWindow!, continuity)
        await expect.poll(continuityState.selectionIsCurrent, {
          message: `${scannerKind} selection did not become current before refresh`
        }).toBe(true)
        await continuityState.focusOwner.focus()
        expect(await continuityState.focusOwner.evaluate(element => document.activeElement === element)).toBe(true)
        await root.screenshot({
          path: join(screenshotRoot, `${screenshotStem}-before.png`),
          mask: screenshotMasks?.(mainWindow!) ?? [],
          maskColor: '#f3eadb'
        })
        const priorScrollState = await continuityState.scrollOwner.evaluate(element => {
          const owner = element as HTMLElement
          const prior = { cssText: owner.style.cssText, top: owner.scrollTop }
          owner.style.height = '80px'
          owner.style.minHeight = '0'
          owner.style.maxHeight = '80px'
          owner.style.flex = '0 0 80px'
          owner.style.overflowY = 'scroll'
          return prior
        })
        const scrollBefore = await continuityState.scrollOwner.evaluate(element => {
          const owner = element as HTMLElement
          const max = Math.max(0, owner.scrollHeight - owner.clientHeight)
          owner.scrollTop = Math.min(24, max)
          return { top: owner.scrollTop, max }
        })
        expect(scrollBefore.max).toBeGreaterThan(0)
        await continuityState.focusOwner.focus()
        expect(await continuityState.focusOwner.evaluate(element => document.activeElement === element)).toBe(true)
        await resetIpc(mainWindow!)
        for (let index = 1; index <= 20; index += 1) {
          await expect(button).toBeEnabled({ timeout: 45_000 })
          const previousUpdatedAt = await mainWindow!.evaluate(async kind => (
            (await window.devhub.devObs?.getRuntimeMetrics())?.extended.scannerHealth.find(row => row.kind === kind)?.lastRunAt ?? 0
          ), scannerKind)
          await button.evaluate(element => (element as HTMLElement).click())
          await expect.poll(() => channelCount(mainWindow!, 'scanner:retry'), {
            message: `waiting for ${scannerKind} explicit retry ${index}/20`,
            timeout: 30_000
          }).toBe(index)
          await waitScannerSettled(mainWindow!, scannerKind, previousUpdatedAt)
          const currentStatus = await mainWindow!.evaluate(async kind => (
            (await window.devhub.devObs?.getRuntimeMetrics())?.extended.scannerHealth.find(row => row.kind === kind) ?? null
          ), scannerKind)
          expect(currentStatus).toMatchObject({ kind: scannerKind, state: 'idle', error: null })
          await expect(root).toHaveAttribute('data-refresh-continuity-token', generationId)
          await expect(continuity).toBeVisible({ timeout: 30_000 })
          await expect(continuity).toHaveAttribute('data-refresh-continuity-row-token', generationId)
          await expect.poll(continuityState.selectionIsCurrent, {
            message: `${scannerKind} selection changed after explicit retry ${index}/20`
          }).toBe(true)
          await expect.poll(() => continuityState.scrollOwner.evaluate(element => (element as HTMLElement).scrollTop), {
            message: `${scannerKind} scroll changed after explicit retry ${index}/20`
          }).toBe(scrollBefore.top)
          expect(await continuityState.focusOwner.evaluate(element => document.activeElement === element)).toBe(true)
          operationCount += 1
        }
        const scrollAfter = await continuityState.scrollOwner.evaluate(element => (element as HTMLElement).scrollTop)
        await continuityState.scrollOwner.evaluate((element, prior) => {
          const owner = element as HTMLElement
          owner.style.cssText = prior.cssText
          owner.scrollTop = prior.top
        }, priorScrollState)
        await root.screenshot({
          path: join(screenshotRoot, `${screenshotStem}-after.png`),
          mask: screenshotMasks?.(mainWindow!) ?? [],
          maskColor: '#f3eadb'
        })
        const status = await mainWindow!.evaluate(async kind => (
          (await window.devhub.devObs?.getRuntimeMetrics())?.extended.scannerHealth.find(row => row.kind === kind) ?? null
        ), scannerKind)
        expect(await channelCount(mainWindow!, 'scanner:retry')).toBe(20)
        return {
          intents: 20,
          rootRemounted: false,
          trustedRowRemounted: false,
          selectionPreserved: await continuityState.selectionIsCurrent(),
          scrollBefore,
          scrollAfter,
          focusPreserved: await continuityState.focusOwner.evaluate(element => document.activeElement === element),
          finalScannerStatus: status
        }
      }

      const portRuntime = await runSiblingRefresh(
        'port',
        'port-view-root',
        'ports',
        page => page.getByTestId('port-view-header'),
        page => page.getByTestId('port-view-header').getByRole('button', { name: /刷新|Refresh/ }).first(),
        async page => {
          if (!continuityPortOwner) throw new Error('Task-owned continuity port is unavailable')
          await page.getByRole('searchbox', { name: /搜索端口|Search ports/i }).fill(String(continuityPortOwner.port))
          const card = page.locator(
            `[data-port-number="${continuityPortOwner.port}"][data-port-pid="${continuityPortOwner.pid}"]`
          ).first()
          await expect(card).toBeVisible({ timeout: 30_000 })
          return card
        },
        'port-refresh',
        async (page, card) => {
          await card.click()
          return {
            focusOwner: page.getByRole('searchbox', { name: /搜索端口|Search ports/i }),
            scrollOwner: page.getByTestId('port-list-scroll'),
            selectionIsCurrent: () => card.evaluate(element => (
              element.getAttribute('aria-pressed') === 'true'
              || element.className.includes('bg-accent/10')
              || element.className.includes('monitor-card-selected')
            ))
          }
        }
      )
      await sampleMemory('after-port-refresh-20')
      const processRuntime = await runSiblingRefresh(
        'process',
        'process-view',
        'processes',
        page => page.getByTestId('process-view-header'),
        page => page.getByTestId('process-refresh-button'),
        async page => {
          await page.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:process-view-mode', { detail: { mode: 'list' } })))
          await page.getByPlaceholder(/搜索进程|Search processes/i).fill(`pid:${continuityAiProbePid}`)
          const row = page.getByTestId(`process-row-${continuityAiProbePid}`)
          await expect(row).toBeVisible({ timeout: 30_000 })
          return row
        },
        'process-refresh',
        async (page, row) => {
          await row.click({ modifiers: ['Control'] })
          return {
            focusOwner: page.getByPlaceholder(/搜索进程|Search processes/i),
            scrollOwner: page.getByTestId('process-view'),
            selectionIsCurrent: () => row.evaluate(element => element.className.includes('border-accent'))
          }
        }
      )
      await sampleMemory('after-process-refresh-20')
      const aiRuntime = await runSiblingRefresh(
        'ai-task',
        'ai-task-view',
        'aiTasks',
        page => page.getByTestId('ai-task-view').locator('.ai-task-header-row'),
        page => page.getByTestId('ai-task-view').locator('.ai-task-header-actions button[title]').first(),
        async page => {
          const card = page.locator('[data-testid="ai-task-card"]')
            .filter({ hasText: `PID: ${continuityAiProbePid}` })
            .first()
          await expect(card).toBeVisible({ timeout: 30_000 })
          return card
        },
        'ai-refresh',
        async (_page, card) => {
          await card.click()
          return {
            focusOwner: card,
            scrollOwner: card.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]'),
            selectionIsCurrent: () => card.evaluate(element => element.className.includes('border-l-accent'))
          }
        },
        page => [
          page.locator('.ai-task-summary'),
          page.getByTestId('ai-task-current-overview'),
          page.locator('.ai-task-header-actions > div').first(),
          page.locator('[data-testid="ai-task-card"]').filter({
            hasNotText: `PID: ${continuityAiProbePid}`
          })
        ]
      )
      await sampleMemory('after-ai-refresh-20')

      await mainWindow.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'window' } })))
      await expect(detailTitle).toHaveText(titleA)
      await detail.screenshot({ path: join(screenshotRoot, 'window-inline-before-right.png') })
      await resetIpc(mainWindow)
      await electronApp.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find(candidate => {
          const url = candidate.webContents.getURL()
          return url.includes('out/renderer/index.html') && !url.includes('r8PanelPopout')
        })
        if (!main) throw new Error('main BrowserWindow is unavailable for the task-owned RIGHT diagnostic event')
        main.webContents.send('r8:command-event', { type: 'drawer-open', slot: 'right', contentId: 'monitor.window-detail' })
      })
      const rightDrawer = mainWindow.getByTestId('drawer-right')
      await expect(rightDrawer).toBeVisible({ timeout: 15_000 })
      const rightDetail = rightDrawer.getByTestId('window-detail-content')
      await expect(rightDetail).toBeVisible({ timeout: 15_000 })
      await expect(rightDrawer.getByTestId('window-detail-field-title').locator('dd')).toHaveText(titleA)
      await expect.poll(() => channelCount(mainWindow!, 'window:scan'), { timeout: 15_000 }).toBe(0)
      expect(await searchInput.inputValue()).toBe(titlePrefix)
      await rightDetail.evaluate((element, token) => element.setAttribute('data-refresh-continuity-token', token), generationId)
      await rightDrawer.screenshot({ path: join(screenshotRoot, 'window-right-after-open.png') })

      await resetIpc(mainWindow)
      const detailRefresh = rightDrawer.getByTestId('window-detail-refresh')
      await detailRefresh.evaluate(element => {
        ;(element as HTMLElement).click()
        ;(element as HTMLElement).click()
      })
      await expect(rightDrawer.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
      await expect.poll(() => channelCount(mainWindow!, 'window:resolve-target'), { timeout: 15_000 }).toBe(1)
      expect(await channelCount(mainWindow, 'window:scan')).toBe(0)
      await expect(rightDetail).toHaveAttribute('data-refresh-continuity-token', generationId)
      operationCount += 2

      await resetIpc(mainWindow)
      const popoutPromise = electronApp.waitForEvent('window', { timeout: 30_000 })
        .then(page => ({ page, error: null as string | null }), error => ({ page: null, error: safeError(error) }))
      await rightDrawer.getByTestId('window-detail-independent-window').click()
      const popoutResult = await popoutPromise
      if (!popoutResult.page) {
        const popoutOpenError = consoleErrors.find(message => message.includes('[panel-independent] open failed')) ?? null
        const liveWindowUrls = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
          .map(window => window.webContents.getURL()))
        throw new Error(JSON.stringify({ eventError: popoutResult.error, popoutOpenError, liveWindowUrls }))
      }
      popoutPage = popoutResult.page
      await popoutPage.waitForLoadState('domcontentloaded')
      await expect.poll(() => popoutPage?.url() ?? '', { timeout: 15_000 }).toContain('r8PanelPopout=window-detail')
      popoutPage.on('pageerror', error => pageErrors.push(safeError(error)))
      popoutPage.on('crash', () => pageCrashes.push('window-detail-popout-renderer-crash'))
      await expect(popoutPage.getByTestId('window-detail-field-title').locator('dd')).toHaveText(titleA, { timeout: 30_000 })
      await expect(popoutPage.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
      popoutBrowserWindowId = await electronApp.browserWindow(popoutPage).then(nativeWindow => nativeWindow.evaluate(browserWindow => browserWindow.id))
      await popoutPage.getByTestId('window-detail-content').screenshot({ path: join(screenshotRoot, 'window-browserwindow-open.png') })
      expect(await channelCount(mainWindow, 'window:scan')).toBe(0)
      await expect(rightDetail).toHaveAttribute('data-refresh-continuity-token', generationId)
      await expect(popoutPage.getByTestId('panel-popout-return-to-main')).toHaveCount(0)
      await popoutPage.getByTestId('panel-popout-window-controls').getByRole('button', { name: /关闭|Close/ }).click()
      await expect.poll(() => popoutPage?.isClosed() ?? true, { timeout: 15_000 }).toBe(true)
      popoutPage = null
      await expect(rightDetail).toHaveAttribute('data-refresh-continuity-token', generationId)
      await expect(rightDrawer.getByTestId('window-detail-field-title').locator('dd')).toHaveText(titleA)
      expect(await searchInput.inputValue()).toBe(titlePrefix)
      expect(await channelCount(mainWindow, 'window:scan')).toBe(0)
      await mainWindow.getByTestId('drawer-right-close').click()
      await expect(rightDrawer).toBeHidden({ timeout: 15_000 })
      await expect(detailTitle).toHaveText(titleA)
      operationCount += 3

      await destroyTaskBrowserWindow(probeAId)
      probeAId = null
      const expectedTargetA = exactTargets[0]?.target
      if (!expectedTargetA) throw new Error('Task Window A exact target is unavailable for the owner-exit fixture')
      const fixtureRequest = createWindowTargetResolutionRequest(targetA, crypto.randomUUID(), expectedTargetA)
      const fixtureStatus = await mainWindow.evaluate(async request => {
        const result = await window.devhub.windowManager.resolveTarget(request)
        return result.status
      }, fixtureRequest)
      expect(fixtureStatus).toBe('owner-exited')
      await resetIpc(mainWindow)
      await mainWindow.getByTestId('window-detail-refresh').click()
      await expect.poll(async () => mainWindow!.getByTestId('window-detail-resolution-status').getAttribute('data-resolution-status'), {
        message: 'waiting for exact owner exit to fail closed without relabeling the trusted A snapshot',
        timeout: 30_000
      }).not.toBe('resolved')
      const ownerExitStatus = await mainWindow.getByTestId('window-detail-resolution-status').getAttribute('data-resolution-status')
      await expect(detailTitle).toHaveText(titleA)
      await expect(detailHwnd).toHaveText(String(targetA.hwnd))
      await mainWindow.getByTestId('window-detail-tab-operations').click()
      await expect(mainWindow.getByTestId('window-detail-op-focus')).toBeDisabled()
      expect(await channelCount(mainWindow, 'window:scan')).toBe(0)
      await cardB.evaluate(element => (element as HTMLElement).click())
      await expect(mainWindow.getByTestId('window-detail-resolution-status')).toHaveAttribute('data-resolution-status', 'resolved', { timeout: 30_000 })
      await expect(mainWindow.getByTestId('window-detail-op-focus')).toBeEnabled()
      await mainWindow.getByTestId('window-detail-tab-basic').click()
      await expect(detailTitle).toHaveText(titleB)
      await expect(detailHwnd).toHaveText(String(targetB.hwnd))
      operationCount += 3
      await sampleMemory('after-right-browserwindow-fault-reselect')

      const mainEvents = await electronApp.evaluate(() => {
        const host = globalThis as typeof globalThis & { __REFRESH_CONTINUITY_MAIN_EVENTS__?: Array<Record<string, unknown>> }
        return host.__REFRESH_CONTINUITY_MAIN_EVENTS__ ?? []
      })
      const unexpectedMainExits = mainEvents.filter(event => (
        event.type === 'render-process-gone'
        && !['clean-exit'].includes(String(event.reason ?? ''))
      ))
      expect(pageErrors).toEqual([])
      expect(pageCrashes).toEqual([])
      expect(mainNavigations).toEqual([])
      expect(unexpectedMainExits).toEqual([])
      expect(operationCount).toBeGreaterThanOrEqual(100)

      const firstMemory = memorySamples[0]
      const finalMemory = memorySamples[memorySamples.length - 1]
      const mainGrowth = Number(finalMemory?.mainRss ?? 0) - Number(firstMemory?.mainRss ?? 0)
      const rendererGrowth = finalMemory?.rendererHeap === null || firstMemory?.rendererHeap === null
        ? null
        : Number(finalMemory?.rendererHeap ?? 0) - Number(firstMemory?.rendererHeap ?? 0)
      expect(mainGrowth).toBeLessThan(96 * 1024 * 1024)
      if (rendererGrowth !== null) expect(rendererGrowth).toBeLessThan(64 * 1024 * 1024)

      visual.viewport = mainWindow.viewportSize()
      visual.devicePixelRatio = await mainWindow.evaluate(() => window.devicePixelRatio)
      visual.windowRefresh = {
        headerBefore,
        headerAfter,
        headerDelta,
        detailBefore,
        detailAfter,
        detailDelta,
        initialScroll,
        scrollAfterProbe,
        scrollMaxAfterProbe: scrollAfterProbeState.max,
        filteredScrollAfterRefresh,
        focusAfterRefresh,
        screenshots: [
          'window-refresh-before.png',
          'window-refresh-after.png',
          'window-inline-before-right.png',
          'window-right-after-open.png',
          'window-browserwindow-open.png'
        ]
      }
      visual.siblingScreenshots = [
        'port-refresh-before.png', 'port-refresh-after.png',
        'process-refresh-before.png', 'process-refresh-after.png',
        'ai-refresh-before.png', 'ai-refresh-after.png'
      ]
      performance.targetSwitchMs = targetSwitchSamples
      performance.targetSwitchP95Ms = p95(targetSwitchSamples)
      performance.refreshLayoutShift = refreshDiagnostics.layoutShift
      performance.targetSwitchLayoutShift = switchDiagnostics.layoutShift
      performance.memorySamples = memorySamples
      performance.mainRssGrowthBytes = mainGrowth
      performance.rendererHeapGrowthBytes = rendererGrowth
      runtime.window = {
        refreshIntents: 30,
        targetSwitchRounds: 20,
        residentTabRounds: 20,
        identityTrace,
        refreshDiagnostics,
        switchDiagnostics,
        residentDiagnostics,
        explicitGlobalRefreshFullScanPerIntent: 1,
        detailAndRoundtripFullScans: 0,
        ownerExitStatus,
        reselectedHwnd: targetB.hwnd
      }
      runtime.siblings = { port: portRuntime, process: processRuntime, ai: aiRuntime }
      runtime.rightAndBrowserWindow = { popoutBrowserWindowId, returnedToMain: true, rightTokenPreserved: true }
      runtime.operationCount = operationCount
      runtime.renderer = {
        pageErrors,
        pageCrashes,
        mainNavigations,
        mainEvents,
        mainContextRetryCount,
        consoleErrorCount: consoleErrors.length,
        consoleErrors
      }
      bodyCompleted = true
    } catch (error) {
      failure = safeError(error)
      throw error
    } finally {
      const registeredRoots = [
        launchPid,
        mainPid,
        continuityAiProbe?.process.pid ?? 0,
        continuityAiProbePid
      ].filter(pid => pid > 0)

      if (electronApp) {
        if (popoutPage && !popoutPage.isClosed()) {
          await electronApp.browserWindow(popoutPage)
            .then(nativeWindow => nativeWindow.evaluate(browserWindow => browserWindow.destroy()))
            .catch(error => taskResourceCleanupErrors.push(safeError(error)))
        }
        await closeRealBrowserWindowById(electronApp, probeAId)
          .catch(error => taskResourceCleanupErrors.push(safeError(error)))
        await closeRealBrowserWindowById(electronApp, probeBId)
          .catch(error => taskResourceCleanupErrors.push(safeError(error)))
        try {
          const finalOwnedProcesses = readProcessTree(registeredRoots)
          if (!finalOwnedProcesses.some(row => row.pid === mainPid && row.creationTime.length > 0)) {
            taskResourceCleanupErrors.push('Electron main Win32_Process identity is unavailable immediately before task cleanup')
          }
          ownedProcesses = mergeProcessRows(ownedProcesses, finalOwnedProcesses)
        } catch (error) {
          taskResourceCleanupErrors.push(safeError(error))
        }
        await closeElectronApp(electronApp).then(telemetry => {
          cleanupTelemetries.push(telemetry)
        }).catch(error => {
          recordCleanupFailure(error, 'Electron cleanup telemetry unavailable')
          const message = safeError(error)
          taskResourceCleanupErrors.push(message)
          failure = failure ?? message
        })
      }

      if (continuityAiProbe) {
        await stopExternalElectronProbe(continuityAiProbe).then(telemetry => {
          cleanupTelemetries.push(telemetry)
        }).catch(error => {
          recordCleanupFailure(error, 'External Electron cleanup telemetry unavailable')
          taskResourceCleanupErrors.push(safeError(error))
        })
        continuityAiProbe = null
      }
      if (continuityPort) {
        await closeServer(continuityPort.server).catch(error => {
          taskResourceCleanupErrors.push(safeError(error))
        })
      }

      generation.roots = registeredRoots
      generation.descendants = ownedProcesses
      generation.completedAt = new Date().toISOString()
      generation.popoutBrowserWindowId = popoutBrowserWindowId
      generation.externalProbePid = continuityAiProbePid
      generation.ports = continuityPort ? [continuityPort.port] : []
      writeJson(generationPath, generation)

      await new Promise(resolve => setTimeout(resolve, 500))
      let cleanupProbeError: string | null = taskResourceCleanupErrors[0] ?? null
      let processCleanup: ProcessCleanupProbe = {
        exactSurvivors: [],
        pidReuseObservations: [],
        identityIncomplete: []
      }
      try {
        processCleanup = probeExactProcessCleanup(ownedProcesses)
        if (processCleanup.identityIncomplete.length > 0) {
          cleanupProbeError = cleanupProbeError ?? 'PID cleanup identity is missing Win32_Process CreationDate'
        }
      } catch (error) {
        cleanupProbeError = safeError(error)
      }
      const resolvedOutputDir = resolve(test.info().outputDir)
      const resolvedUserDataPath = resolve(userDataPath)
      const relativeUserDataPath = relative(resolvedOutputDir, resolvedUserDataPath)
      const userDataPathIsContained = relativeUserDataPath.length > 0
        && !relativeUserDataPath.startsWith('..')
        && !isAbsolute(relativeUserDataPath)
      if (userDataPathIsContained) {
        try {
          rmSync(resolvedUserDataPath, { recursive: true, force: true })
        } catch (error) {
          cleanupProbeError = cleanupProbeError ?? safeError(error)
        }
      } else {
        cleanupProbeError = cleanupProbeError ?? 'Refused to remove task userData outside the Playwright output directory'
      }
      try {
        executedByteCas.after = captureExecutedBytes()
        executedByteCas.stable = JSON.stringify(executedByteCas.after) === JSON.stringify(executedByteCas.before)
      } catch (error) {
        cleanupProbeError = cleanupProbeError ?? `Executed-byte CAS failed: ${safeError(error)}`
      }
      generation.executedByteCas = executedByteCas
      writeJson(generationPath, generation)
      const cleanupTelemetry = {
        attempts: cleanupTelemetries.length,
        actions: cleanupTelemetries.flatMap(telemetry => telemetry.actions),
        allPassed: cleanupTelemetries.length > 0 && cleanupTelemetries.every(telemetry => telemetry.passed),
        broadKillUsed: cleanupTelemetries.some(telemetry => telemetry.broadKillUsed),
        exactFallbackUsed: cleanupTelemetries.some(telemetry => telemetry.exactFallbackUsed),
        identityEvidenceComplete: cleanupTelemetries.length > 0 && cleanupTelemetries.every(telemetry => (
          telemetry.identityVerified && telemetry.identityMode !== 'missing'
        )),
        modeEvidenceComplete: cleanupTelemetries.length > 0 && cleanupTelemetries.every(telemetry => (
          telemetry.actions.length > 0 && telemetry.identityMode !== 'missing'
        )),
        taskkillUsed: cleanupTelemetries.some(telemetry => telemetry.taskkillUsed),
        records: cleanupTelemetries
      }
      if (!cleanupTelemetry.allPassed || !cleanupTelemetry.identityEvidenceComplete || !cleanupTelemetry.modeEvidenceComplete) {
        cleanupProbeError = cleanupProbeError ?? 'Cleanup telemetry is missing identity/mode evidence or did not pass'
      }
      const cleanup = {
        schemaVersion: 1,
        task: '.trellis/tasks/08-27-devhub-refresh-state-continuity',
        generationId,
        cleanupAt: new Date().toISOString(),
        registeredRoots,
        registeredPorts: continuityPort ? [continuityPort.port] : [],
        externalProbePid: continuityAiProbePid,
        registeredProcessTree: ownedProcesses,
        exactSurvivors: processCleanup.exactSurvivors,
        pidReuseObservations: processCleanup.pidReuseObservations,
        identityIncomplete: processCleanup.identityIncomplete,
        cleanupProbeError,
        userDataPath,
        userDataRemoved: !existsSync(userDataPath),
        portServerClosed: continuityPort ? !continuityPort.server.listening : true,
        jobObjectUsed: false,
        jobObjectReason: 'no existing task-owned Windows Job Object helper is available in this repository',
        broadKillUsed: cleanupTelemetry.broadKillUsed,
        exactFallbackUsed: cleanupTelemetry.exactFallbackUsed,
        processLedgerAppendOnly: true,
        processLedgerKey: '(pid,CreationDate)',
        taskkillUsed: cleanupTelemetry.taskkillUsed,
        cleanupTelemetry
      }
      const cleanupPassed = cleanupProbeError === null
        && processCleanup.exactSurvivors.length === 0
        && processCleanup.identityIncomplete.length === 0
        && cleanupTelemetry.allPassed
        && cleanupTelemetry.identityEvidenceComplete
        && cleanupTelemetry.modeEvidenceComplete
        && executedByteCas.stable
        && !existsSync(userDataPath)
        && !(continuityPort?.server.listening ?? false)
      const completed = bodyCompleted && failure === null && cleanupPassed
      if (bodyCompleted && !cleanupPassed) {
        failure = failure ?? 'E_TASK_CLEANUP_CONTRACT_FAILED:exact cleanup or executed-byte CAS did not pass'
      }
      Object.assign(cleanup, { cleanupPassed, taskResourceCleanupErrors })
      writeJson(cleanupReceiptPath, cleanup)
      writeJson(visualReceiptPath, {
        schemaVersion: 1,
        task: '.trellis/tasks/08-27-devhub-refresh-state-continuity',
        generationId,
        completed,
        ...visual
      })
      writeJson(performanceReceiptPath, {
        schemaVersion: 1,
        task: '.trellis/tasks/08-27-devhub-refresh-state-continuity',
        generationId,
        completed,
        ...performance
      })
      writeJson(runtimeReceiptPath, {
        schemaVersion: 1,
        task: '.trellis/tasks/08-27-devhub-refresh-state-continuity',
        generationId,
        startedAt: generation.createdAt,
        completedAt: new Date().toISOString(),
        finalBuiltEntry: join(process.cwd(), 'out', 'main', 'index.js'),
        completed,
        failure,
        executedByteCas,
        ...runtime,
        cleanup
      })
      if (bodyCompleted) {
        expect(failure).toBeNull()
        expect(cleanupProbeError).toBeNull()
        expect(processCleanup.exactSurvivors).toEqual([])
        expect(processCleanup.identityIncomplete).toEqual([])
        expect(executedByteCas.stable).toBe(true)
        expect(existsSync(userDataPath)).toBe(false)
        expect(continuityPort?.server.listening ?? false).toBe(false)
      }
    }
  })
})
