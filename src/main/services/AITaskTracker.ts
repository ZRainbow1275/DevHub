import { EventEmitter } from 'events'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { env } from 'node:process'
import {
  AITask,
  AITaskHistory,
  AITaskStatistics,
  AIToolType,
  AITaskState,
  AITaskPhase,
  AIMonitorState,
  PhaseSignals,
  ProgressEstimate,
  ConfidenceReport,
  AICompletionOracleEvent,
  AICompletionOracleRecord,
  SignalContribution,
  CalibrationResult,
  CalibrationSample,
  StateTransition,
  ToolProfile,
  PHASE_LABELS,
  AI_TOOL_SIGNATURES,
  AIToolDetectionConfig,
  DEFAULT_AI_TOOL_CONFIGS,
  ProcessInfo,
  WindowInfo,
  TimelineEntry,
  isAIWorkingTask,
  isVersionedCodexNativeExecutable
} from '@shared/types-extended'
import type { CliOutputEvent } from '@shared/schemas/r8-runtime'
import { SystemProcessScanner } from './SystemProcessScanner'
import { AIAliasManager } from './AIAliasManager'
import { notificationEventId } from './NotificationService'
import { CalibrationSampleStore } from './detection/CalibrationSampleStore'
import { buildConfidenceReport, rebalanceWeightsFromCalibration } from './detection/ConfidenceEngine'
import {
  classifyMissingProcessExit,
  deriveMonitorState,
  deriveTaskState,
  shouldCancelConfirmation,
  stabilizeStateTransition,
  type StateDebounceCandidate
} from './detection/CompletionStateMachine'
import { collectDetectionSignals } from './detection/SignalCollector'
import { makeTaskKey, withCollisionSuffix } from './detection/TaskKey'
import type { CLIOutputParser } from './cli-parser'
import { completionPatterns, promptPatterns } from './detection/CompletionPatterns'
import { shouldSuppressCompletion, updateEverActive, STARTUP_CPU_GRACE_MS } from './detection/EverActiveGate'
import {
  buildContentSignal,
  contentIndicatesProgress,
  extractCodexActiveScreenMarker,
  extractCodexActivityLabel,
  extractCodexWorkingDir,
  getSpinnerFrame,
  stripControlSequences,
  withoutCodexActiveScreenMarkers
} from './detection/ContentSignal'
import { classifyTermination, terminationReasonToHistoryStatus } from './detection/TerminationClassifier'
import { enforceInvariants, type StableSnapshot } from './detection/StateInvariants'
import type { ContentDetectionSignal, StateFlipLogEntry, TerminationClassification } from '@shared/schemas/ai-detection-r9'
import { resolveFeatureFlagDefault, type FeatureFlagName } from '@shared/feature-flags'
import type { CliToolName } from './cli-parser/IParser'

export const MANAGED_TERMINAL_START_TIME_TOLERANCE_MS = 5_000

// 安全验证: 确保 hwnd 是有效的整数
function validateHwnd(hwnd: number): boolean {
  return Number.isInteger(hwnd) && hwnd > 0 && hwnd <= Number.MAX_SAFE_INTEGER
}

function collectSessionResources(
  root: ProcessInfo,
  childrenByParent: ReadonlyMap<number, readonly ProcessInfo[]>,
  memberPids?: ReadonlySet<number>
): { cpu: number; memoryMB: number; processCount: number } {
  const queue = [root]
  const seen = new Set<number>()
  let cpu = 0
  let memoryMB = 0

  while (queue.length > 0) {
    const process = queue.shift()!
    if (seen.has(process.pid)) continue
    if (memberPids && !memberPids.has(process.pid)) continue
    seen.add(process.pid)
    cpu += process.cpu
    memoryMB += process.memory
    queue.push(...(childrenByParent.get(process.pid) ?? []))
  }

  return { cpu, memoryMB, processCount: seen.size }
}

function contentIndicatesSettled(signal: ContentDetectionSignal | undefined): boolean {
  return signal?.available === true && (
    signal.phase === 'idle'
    || signal.phase === 'waiting-input'
    || signal.phase === 'completed'
    || signal.phase === 'error'
  )
}

function taskStateForMonitorState(state: AIMonitorState): AITaskState {
  switch (state) {
    case 'idle':
    case 'completed':
    case 'error':
      return state
    case 'thinking':
    case 'coding':
    case 'compiling':
      return state
    case 'initializing':
    case 'receiving-input':
    case 'validating':
      return 'running'
    case 'waiting-input':
    case 'awaiting-human':
    case 'stuck':
      return 'waiting'
  }
}

function phaseForMonitorState(state: AIMonitorState): AITaskPhase {
  switch (state) {
    case 'initializing':
      return 'initializing'
    case 'idle':
    case 'completed':
      return 'completed'
    case 'thinking':
    case 'receiving-input':
      return 'thinking'
    case 'coding':
      return 'coding'
    case 'compiling':
    case 'validating':
    case 'waiting-input':
    case 'awaiting-human':
      return 'validating'
    case 'stuck':
    case 'error':
      return 'error'
  }
}

function progressPercentageForMonitorState(state: AIMonitorState): number {
  switch (state) {
    case 'initializing':
      return 8
    case 'idle':
      return 0
    case 'thinking':
      return 30
    case 'receiving-input':
      return 24
    case 'coding':
      return 68
    case 'compiling':
      return 78
    case 'validating':
      return 92
    case 'waiting-input':
    case 'awaiting-human':
      return 98
    case 'stuck':
      return 99
    case 'completed':
    case 'error':
      return 100
  }
}

function cpuHistoryForMonitorState(state: AIMonitorState): number[] {
  switch (state) {
    case 'idle':
    case 'initializing':
    case 'receiving-input':
    case 'waiting-input':
    case 'awaiting-human':
    case 'stuck':
    case 'completed':
    case 'error':
      return [0, 0, 0, 0, 0]
    case 'thinking':
      return [24, 24, 24, 24, 24]
    case 'coding':
      return [8, 16, 11, 19, 13]
    case 'compiling':
    case 'validating':
      return [54, 66, 58, 72, 61]
  }
}

// 完成指示模式 - 用于检测终端窗口标题
const COMPLETION_PATTERNS = [
  /done\s+in\s+[\d.]+\s*[ms]/i,
  /build\s+complete/i,
  /compilation\s+successful/i,
  /\u2713\s+done/i,
  /\u2714/u,
  /finished\s+in\s+[\d.]+/i,
  /completed\s+successfully/i,
  /task\s+complete/i,
  /waiting\s+for\s+input/i,
  // Claude Code 专有模式
  /^\s*>\s*$/m,
  /Welcome to Claude Code/i,
  // Codex 专有模式
  /codex>\s*$/m,
  /Ready/,
  // Gemini 专有模式
  /gemini>\s*$/m,
]

// 错误指示模式
const ERROR_PATTERNS = [
  /error:/i,
  /failed/i,
  /exception/i,
  /fatal/i,
  /crash/i,
  /panic/i,
  /\u2717/u,
  /\u2718/u,
]

// 提示符模式 - 终端等待输入的标志
const PROMPT_PATTERNS = [
  /^\s*[>$%#]\s*$/m,
  /^\s*[\u276f]\s*$/mu,
  /^\s*>>>\s*$/m,
]

// 编译/测试命令模式
const COMPILE_PATTERNS = /\b(tsc|vite|webpack|npm\s+run|pnpm|pytest|jest|cargo\s+build|go\s+build|mvn|gradle|make|cmake)\b/i

// source: 01-spec §3.3 — the COMPLETION_PATTERNS / PROMPT_PATTERNS arrays above are the legacy R8
// sets, preserved for parity (R7-NO-DELETE). Runtime detection now selects strict-vs-legacy via
// detection/CompletionPatterns.ts through this.completionPatternSet() / this.promptPatternSet().
// Export them so the legacy definitions remain live (no dead-code warning) and externally testable.
export const LEGACY_AITASK_PATTERNS = { completion: COMPLETION_PATTERNS, prompt: PROMPT_PATTERNS } as const

interface AITaskDetectionConfig {
  outputPatternWeight: number
  cpuIdleWeight: number
  cursorWaitWeight: number
  timeThresholdWeight: number
  promptDetectionWeight: number
  childProcessWeight: number
  idleThresholdMs: number
  completionThreshold: number
  confirmationWindowMs: number
}

/** Tracks pending completion confirmation for a task */
interface ConfirmationTimer {
  timer: NodeJS.Timeout
  pid: number
  startTime: number
  // MONOTONIC-CLOCK: monotonic stamp at install time; remaining is computed monotonically.
  startedAtMonotonic: number
  // the actual window length of THIS timer (primary vs the fixed 5s secondary) so the surfaced
  // confirmationRemainingMs reflects the timer that will really fire, not always the primary window.
  windowMs: number
}

interface ChildProcessEvidence {
  hadChildren: boolean
  lastExitAt?: number
}

interface MissingProcessEvidence {
  // MONOTONIC-CLOCK: grace-window elapsed must be measured monotonically (NTP/manual wall-clock
  // jumps must never permanently block or prematurely trigger missing-process finalization).
  missingSinceMonotonic: number
}

type CliEventSource = Pick<CLIOutputParser, 'subscribe'>

interface CliParseSignalCache {
  instanceId: string
  progress: number | null
  confidence: number
  observedAt: number
  // MONOTONIC-CLOCK: TTL/staleness age is measured against this monotonic stamp, not observedAt
  // (which is the wall-clock epoch retained for display/elapsed only).
  observedAtMonotonic: number
  line: string
  phase: CliOutputEvent['phase']
  eventType?: CliOutputEvent['eventType']
  rawSource?: CliOutputEvent['rawSource']
}

const CLI_PARSE_SIGNAL_WEIGHT = 0.8
const CLI_PARSE_STALE_MS = 8_000
const CLI_PARSE_SIGNAL_LIMIT = 512
const AI_TASK_HISTORY_LIMIT = 1_000
const ORACLE_CONFIDENCE_REPORT_LIMIT = AI_TASK_HISTORY_LIMIT * 3
// source: 01-spec §3.2 — fixed secondary (re-verify) confirmation window after the primary matures.
const SECONDARY_CONFIRMATION_WINDOW_MS = 5000
const STATE_FLIP_DEBOUNCE_MS = 750
const STATE_FLIP_MIN_OBSERVATIONS = 2
const IMMEDIATE_TASK_STATES = new Set<AITaskState>(['completed', 'error'])
const IMMEDIATE_MONITOR_STATES = new Set<AIMonitorState>(['completed', 'error', 'stuck'])
// One external task receives a bounded ConsoleBridge read permit per shared refresh cycle. Managed
// sessions use PTY events and never enter this scheduler.
const CONTENT_READ_LINES = 80
const CONTENT_ACTIVE_READ_INTERVAL_MS = 4_000
const CONTENT_IDLE_READ_INTERVAL_MS = 8_000
const CONTENT_SIGNAL_FRESH_MS = 10_000
const CONTENT_SIGNAL_MAX_FRESH_MS = 30_000
const CODEX_ANIMATION_ONLY_MARKER_STALE_MS = 30_000

function fingerprintContentTail(rawTail: string): string {
  const normalized = stripControlSequences(rawTail).replace(/\r\n?/g, '\n')
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

function fingerprintCodexActiveMarkerSemantics(marker: string): string {
  const semanticMarker = extractCodexActivityLabel(marker) ?? stripControlSequences(marker).trim()
  return fingerprintContentTail(semanticMarker)
}

// source: 01-spec §3.4 — read-screen client contract (graceful degradation when unavailable).
export interface ConsoleReadResultLike {
  ok: boolean
  text?: string
  title?: string
  attached?: boolean
  degradedTo?: 'title-only' | 'unavailable'
}
export interface ContentReader {
  readTail: (input: { pid: number; lines: number }, startedAt: number) => Promise<ConsoleReadResultLike>
}

export interface ConsoleTitleReader {
  readTitle: (input: { pid: number }, startedAt: number) => Promise<{
    ok: boolean
    title?: string
    attached?: boolean
  }>
}

// source: 01-spec §3.1/§3.4 — parse a content tail via the CLI parser registry into events.
export interface ContentParser {
  parseTail: (toolType: AIToolType, instanceId: string, text: string, observedAt: number) => CliOutputEvent[]
}

// Injected, post-construction. Defaults keep the scanner-process construction working unchanged.
export interface AIDetectionDependencies {
  // Feature-flag evaluator (with user overrides). Defaults to registry defaults.
  isFlagEnabled?: (flag: FeatureFlagName) => boolean
  // ConsoleBridge read-tail (degrades to title-only when attach unavailable).
  contentReader?: ContentReader
  // Explicit, user-triggered title lookup. Never called from the periodic status refresh.
  titleReader?: ConsoleTitleReader
  // CLI parser to turn a content tail into events.
  contentParser?: ContentParser
  // Append-only JSONL state-flip log sink (0503-15-C.2). Best-effort.
  stateFlipLog?: (entry: StateFlipLogEntry) => void
}

/**
 * Trusted, value-free identity evidence from the existing Tab/Profile/terminal-launch stores.
 * Hints never create an inventory row by themselves; they may only strengthen a live process row.
 */
export interface AISessionInventoryHint {
  toolType: AIToolType
  source: 'managed-terminal' | 'tab' | 'profile' | 'launch-record'
  managedSessionId?: string
  pid?: number
  terminalPid?: number
  processStartedAt?: number
  workingDir?: string
  stableKey?: string
  tabId?: string
  profileId?: string
  codexSessionId?: string
  label?: string
}

function managedHintMatchesProcessStart(
  hint: AISessionInventoryHint,
  processStartedAt: number | undefined
): boolean {
  return Number.isFinite(hint.processStartedAt)
    && (hint.processStartedAt as number) > 0
    && processStartedAt !== undefined
    && processStartedAt === hint.processStartedAt
}

type AISessionHintProvider = () => readonly AISessionInventoryHint[] | Promise<readonly AISessionInventoryHint[]>

interface CanonicalAITaskCandidate {
  process: ProcessInfo
  toolType: AIToolType
  aiPids: Set<number>
  processPids: Set<number>
  processStartedAtByPid: Map<number, number>
  ancestorPids: Set<number>
  launchAncestorPids: Set<number>
  launchAncestorStartedAtByPid: Map<number, number>
  hasVersionedCodexNativeChild: boolean
  hasCodexToolsNativeChild: boolean
}

function commandTokens(command: string): string[] {
  return (command.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
    .map(token => token.replace(/^["']|["']$/g, ''))
}

function codexPackageRootFromWrapper(command: string): string | null {
  const [runtime, entrypoint, ...args] = commandTokens(command)
  const runtimeName = runtime?.split(/[\\/]/).at(-1)?.toLowerCase()
  if (
    (runtimeName !== 'node' && runtimeName !== 'node.exe')
    || args.some(arg => arg.toLowerCase() === 'app-server')
  ) return null

  const normalizedEntrypoint = entrypoint?.replace(/\\/g, '/').toLowerCase() ?? ''
  const absoluteEntrypoint = /^[a-z]:\//i.test(normalizedEntrypoint) || normalizedEntrypoint.startsWith('/')
  if (absoluteEntrypoint) {
    const suffix = '/node_modules/@openai/codex/bin/codex.js'
    return normalizedEntrypoint.endsWith(suffix)
      ? normalizedEntrypoint.slice(0, -'/bin/codex.js'.length)
      : null
  }
  return /^(?:node_modules\/)?@openai\/codex\/bin\/codex\.js$/i.test(normalizedEntrypoint)
    ? ''
    : null
}

function isExactCodexPackageWrapper(command: string): boolean {
  return codexPackageRootFromWrapper(command) !== null
}

function isCodexToolsNativeProcess(process: ProcessInfo, wrapperCommand?: string): boolean {
  const executableName = process.name.split(/[\\/]/).at(-1)?.toLowerCase()
  if (executableName !== 'codex.exe') return false

  const [executable, ...args] = commandTokens(process.command)
  if (args.some(arg => arg.toLowerCase() === 'app-server')) return false
  const executablePath = executable?.replace(/\\/g, '/').toLowerCase() ?? ''

  const toolsSuffix = /\/tools\/codex-[^/]+\/bin\/codex\.exe$/i.exec(executablePath)
  if (toolsSuffix) {
    const executableCodexHome = executablePath.slice(0, toolsSuffix.index).replace(/\/+$/, '')
    const expectedCodexHomes = [env.CODEX_HOME, `${homedir()}/.codex`]
      .filter((value): value is string => Boolean(value?.trim()))
      .map(value => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase())
    return expectedCodexHomes.includes(executableCodexHome)
  }

  const vendorSuffix = /\/node_modules\/@openai\/codex-win32-x64\/vendor\/[^/]+\/bin\/codex\.exe$/i.exec(executablePath)
  const wrapperPackageRoot = wrapperCommand
    ? codexPackageRootFromWrapper(wrapperCommand)
    : null
  if (!vendorSuffix || !wrapperPackageRoot) return false
  return executablePath.slice(0, vendorSuffix.index).replace(/\/+$/, '') === wrapperPackageRoot
}

function normalizeSessionWorkingDir(value: string | undefined): string | undefined {
  const normalized = value?.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return normalized || undefined
}

function normalizeTerminalWindowTitle(value: string): string {
  return value.trim().replace(/^[\u2800-\u28ff]\s*/u, '').toLocaleLowerCase()
}

function inventoryHintPriority(source: AISessionInventoryHint['source']): number {
  if (source === 'managed-terminal') return 4
  if (source === 'launch-record') return 3
  if (source === 'tab') return 2
  return 1
}

// source: 01-spec §3.1 — map AIToolType -> CLI parser tool name (antigravity gets a real parser).
// Exported for the content-parser wiring (R8RuntimeService) and tests.
export function toolTypeToCliParserTool(toolType: AIToolType): CliToolName {
  switch (toolType) {
    case 'claude-code':
      return 'claude'
    case 'gemini-cli':
      return 'gemini'
    case 'antigravity':
      return 'antigravity'
    case 'codex':
      return 'codex'
    case 'cursor':
      return 'cursor'
    default:
      return 'unknown'
  }
}

function cliToolMatchesTask(tool: CliOutputEvent['tool'], taskTool: AIToolType): boolean {
  if (tool === 'claude') return taskTool === 'claude-code'
  if (tool === 'gemini') return taskTool === 'gemini-cli'
  if (tool === 'codex' || tool === 'cursor') return taskTool === tool
  return false
}

export class AITaskTracker extends EventEmitter {
  private tasks = new Map<string, AITask>()
  private history: AITaskHistory[] = []
  private processScanner: SystemProcessScanner
  private aliasManager: AIAliasManager
  private refreshInterval: number = 2000
  private refreshTimer: NodeJS.Timeout | null = null
  private windowScannerFn: (() => Promise<WindowInfo[]>) | null = null
  private recallWindowScannerFn: (() => Promise<WindowInfo[]>) | null = null
  /** Latest coordinator-owned titles keyed by HWND; avoids one PowerShell/user32 process per task. */
  private _windowTitlesByHwnd = new Map<number, string>()
  /** Windows Terminal titles only; ConsoleBridge title evidence may bind a PID to one unique HWND. */
  private _terminalWindowTitlesByHwnd = new Map<number, string>()
  private _terminalWindowOwnerPidsByHwnd = new Map<number, number>()
  /** Last successful ConsoleBridge title; every scan re-resolves it against the live window inventory. */
  private _consoleTitlesByTaskId = new Map<string, string>()
  private sessionHintProvider: AISessionHintProvider | null = null
  private sessionHintFailureLogged = false
  private timelines = new Map<string, TimelineEntry[]>()
  /** Per-tool detection configs (user adjustable) */
  private toolConfigs = new Map<AIToolType, AIToolDetectionConfig>()
  /** Pending completion confirmation timers */
  private confirmationTimers = new Map<string, ConfirmationTimer>()
  /** False positive tracking for dynamic threshold adjustment */
  private falsePositiveCount = 0
  /** Previous child PIDs per taskId for Signal 5 child process exit detection */
  private _prevChildPids = new Map<string, Set<number>>()
  /** Canonical process membership captured during reconciliation; nested managed roots are excluded. */
  private _canonicalProcessPids = new Map<string, Set<number>>()
  /** Window owners must be in the live task process/ancestor chain before title evidence can bind an HWND. */
  private _canonicalWindowOwnerPids = new Map<string, Set<number>>()
  /** Child process evidence separates "never had children" from "children exited" */
  private _childProcessEvidence = new Map<string, ChildProcessEvidence>()
  /** Missing PID grace window prevents transient scanner gaps from finalizing tasks */
  private _missingProcessEvidence = new Map<string, MissingProcessEvidence>()
  /** Pending state candidates prevent single-sample task/UI flapping. */
  private _taskStateDebounce = new Map<string, StateDebounceCandidate<AITaskState>>()
  private _monitorStateDebounce = new Map<string, StateDebounceCandidate<AIMonitorState>>()
  /** Real CLI parser progress keyed by task id / alias / instance id. */
  private _cliParseSignals = new Map<string, CliParseSignalCache>()
  private _cliEventUnsubscribe: (() => void) | null = null
  /** Persistent real calibration samples collected from bench/manual/runtime evidence */
  private calibrationStore = new CalibrationSampleStore()
  /** Real external completion oracle reports keyed by history id/session id. */
  private oracleConfidenceReports = new Map<string, ConfidenceReport>()
  /** Refresh cycle counter for throttling expensive operations */
  private _refreshCycleCount = 0
  // Bounded content adapter state. The shared refresh grants at most one external read per cycle.
  private _contentSignals = new Map<string, ContentDetectionSignal>()
  // MONOTONIC-CLOCK: monotonic stamp (performance.now) of each cached content signal, used for the
  // evidence freshness comparison instead of the wall-clock signal.observedAt.
  private _contentSignalMonotonic = new Map<string, number>()
  // Read cadence is independent from evidence freshness: polling an unchanged tail must not make
  // old content fresh again or feed the same lines back into the CLI parser.
  private _contentReadMonotonic = new Map<string, number>()
  // Store only a digest, never raw terminal output, to detect unchanged tails without retaining
  // potentially sensitive content beyond the already-bounded diagnostic excerpt.
  private _contentTailFingerprints = new Map<string, string>()
  // A historical Codex "esc to interrupt" row can remain in scrollback while unrelated footer
  // content changes. Store only its digest so an unchanged old row cannot renew a working state.
  private _codexActiveMarkerFingerprints = new Map<string, string>()
  // Codex keeps advancing the spinner glyph and elapsed timer on some stale rows. A semantically
  // unchanged action is working briefly, then degrades to unconfirmed until real content changes.
  private _codexActiveMarkerSemanticWindows = new Map<string, {
    fingerprint: string
    firstSeenMonotonic: number
  }>()
  // A single frozen spinner frame may survive a restart. Require the native window title to advance
  // before treating it as live work; the existing content freshness window then provides hysteresis.
  private _codexWindowTitleSpinnerFrames = new Map<string, string>()
  /** One canonical reconciliation at a time; IPC and background scans share the same result. */
  private _scanForAITasksInFlight: Promise<AITask[]> | null = null
  /** Coalesces public status refreshes so one task inventory is never sampled twice concurrently. */
  private _statusRefreshInFlight: Promise<void> | null = null
  // source: 01-spec §3.7 — last stable (state, monitorState, progress) snapshot per task for rollback.
  private _lastStableSnapshot = new Map<string, StableSnapshot>()
  // source: 01-spec §3.6 + MONOTONIC-CLOCK — monotonic timestamp of the last observed real activity
  // per task. Used to compute the stall duration for the 'stalled' termination reason independent of
  // wall-clock jumps (the legacy task.metrics.idleDuration is wall-clock and is left unchanged).
  private _lastActivityMonotonic = new Map<string, number>()
  // Injected detection dependencies (flags / optional explicit content adapter / parser / flip-log).
  private deps: AIDetectionDependencies = {}
  private config: AITaskDetectionConfig = {
    outputPatternWeight: 0.20,
    cpuIdleWeight: 0.25,
    cursorWaitWeight: 0.20,
    timeThresholdWeight: 0.10,
    promptDetectionWeight: 0.25,
    childProcessWeight: 0.10,
    idleThresholdMs: 5000,
    completionThreshold: 0.80,
    confirmationWindowMs: 8000
  }

  constructor(
    processScanner: SystemProcessScanner,
    aliasManager?: AIAliasManager
  ) {
    super()
    this.setMaxListeners(20)
    this.processScanner = processScanner
    this.aliasManager = aliasManager ?? new AIAliasManager()

    // Initialize default per-tool configs
    for (const [toolType, config] of Object.entries(DEFAULT_AI_TOOL_CONFIGS)) {
      this.toolConfigs.set(toolType as AIToolType, { ...config })
    }
  }

  getAliasManager(): AIAliasManager {
    return this.aliasManager
  }

  /**
   * Inject R9 detection dependencies post-construction (R8RuntimeService owns the ConsoleBridge +
   * feature-flag overrides + CLI parser). Safe defaults keep the scanner-process construction
   * working unchanged: flags fall back to registry defaults, external content is not read, and the
   * state-flip log is a no-op.
   */
  setDetectionDependencies(deps: AIDetectionDependencies): void {
    this.deps = { ...this.deps, ...deps }
  }

  // source: 01-spec §3.2/§3.3/§3.4 — flag evaluation (defaults ON for everActiveGate/strictPatterns/
  // contentDetection; OFF returns to R8 behaviour).
  private isFlagOn(flag: FeatureFlagName): boolean {
    if (this.deps.isFlagEnabled) return this.deps.isFlagEnabled(flag)
    return resolveFeatureFlagDefault(flag)
  }

  // source: 01-spec §3.3 — select strict vs legacy completion/prompt patterns.
  private completionPatternSet(): readonly RegExp[] {
    return completionPatterns(this.isFlagOn('R9.F1.strictPatterns'))
  }

  private promptPatternSet(): readonly RegExp[] {
    return promptPatterns(this.isFlagOn('R9.F1.strictPatterns'))
  }

  // Explicit callers and the globally bounded production scheduler share this adapter. Never throws.
  private async collectContentSignal(
    task: AITask,
    now: number,
    nowMonotonic = performance.now(),
    allowContentRead = true
  ): Promise<ContentDetectionSignal | undefined> {
    if (!this.isFlagOn('R9.F1.contentDetection')) return undefined
    const cached = this._contentSignals.get(task.id)
    const cache = (signal: ContentDetectionSignal): ContentDetectionSignal => {
      this._contentSignals.set(task.id, signal)
      this._contentSignalMonotonic.set(task.id, nowMonotonic)
      return signal
    }
    const windowTitle = task.toolType === 'codex' && task.windowHwnd
      ? this._windowTitlesByHwnd.get(task.windowHwnd)?.trim()
      : undefined
    if (windowTitle) {
      const spinnerFrame = getSpinnerFrame(windowTitle)
      const previousSpinnerFrame = this._codexWindowTitleSpinnerFrames.get(task.id)
      const titleHasSpinner = spinnerFrame !== undefined
      const titleSpinnerAdvanced = spinnerFrame !== undefined
        && previousSpinnerFrame !== undefined
        && previousSpinnerFrame !== spinnerFrame
      if (spinnerFrame) this._codexWindowTitleSpinnerFrames.set(task.id, spinnerFrame)
      else this._codexWindowTitleSpinnerFrames.delete(task.id)
      const titleSignal = buildContentSignal({
        available: true,
        rawTail: windowTitle,
        events: [],
        observedAt: now,
        toolType: task.toolType
      })
      // Two distinct spinner frames on the same exact HWND/process chain are current native
      // activity evidence. A cold or frozen frame stays non-active; live animation also avoids an
      // unnecessary ConsoleBridge read for a task the shared window snapshot already resolved.
      titleSignal.spinnerPresent = titleSpinnerAdvanced
      if (titleSpinnerAdvanced) return cache(titleSignal)
      if (!allowContentRead) {
        if (cached && (titleHasSpinner || this._contentTailFingerprints.has(task.id))) return cached
        this._contentTailFingerprints.delete(task.id)
        this._codexActiveMarkerFingerprints.delete(task.id)
        this._codexActiveMarkerSemanticWindows.delete(task.id)
        return cache(titleSignal)
      }
    }
    if (!windowTitle) this._codexWindowTitleSpinnerFrames.delete(task.id)
    if (!allowContentRead) return cached

    const lastReadMonotonic = this._contentReadMonotonic.get(task.id)
    const readIntervalMs = isAIWorkingTask(task)
      ? CONTENT_ACTIVE_READ_INTERVAL_MS
      : CONTENT_IDLE_READ_INTERVAL_MS
    if (cached && lastReadMonotonic !== undefined && nowMonotonic - lastReadMonotonic < readIntervalMs) {
      return cached
    }
    this._contentReadMonotonic.set(task.id, nowMonotonic)

    const cacheUnavailable = (degradedTo: 'title-only' | 'unavailable'): ContentDetectionSignal => {
      this._contentTailFingerprints.delete(task.id)
      this._codexActiveMarkerFingerprints.delete(task.id)
      this._codexActiveMarkerSemanticWindows.delete(task.id)
      this._codexWindowTitleSpinnerFrames.delete(task.id)
      return cache(buildContentSignal({
        available: false,
        rawTail: '',
        events: [],
        observedAt: now,
        degradedTo
      }))
    }

    const reader = this.deps.contentReader
    if (!reader || !task.pid) {
      return cacheUnavailable('unavailable')
    }
    const readPid = task.pid
    const readStartTime = task.startTime
    const enforceGeneration = this.tasks.get(task.id) === task
    const isCurrentGeneration = (): boolean => (
      !enforceGeneration
      || (
        this.tasks.get(task.id) === task
        && task.pid === readPid
        && task.startTime === readStartTime
      )
    )
    try {
      const result = await reader.readTail({ pid: readPid, lines: CONTENT_READ_LINES }, readStartTime)
      if (!isCurrentGeneration()) return this._contentSignals.get(task.id)
      if (!result.ok || typeof result.text !== 'string') {
        return cacheUnavailable(result.degradedTo ?? 'title-only')
      }
      if (task.toolType === 'codex') {
        const consoleTitle = result.title?.trim()
        if (consoleTitle) this._consoleTitlesByTaskId.set(task.id, consoleTitle)
        else this._consoleTitlesByTaskId.delete(task.id)
        const matchingHwnd = consoleTitle
          ? this.matchConsoleTitleWindow(consoleTitle, undefined, this._canonicalWindowOwnerPids.get(task.id))
          : undefined
        if (matchingHwnd !== undefined) task.windowHwnd = matchingHwnd
        task.workingDir = extractCodexWorkingDir(result.text) ?? task.workingDir
      }

      let currentTail = result.text
      if (task.toolType === 'codex') {
        const activeMarker = extractCodexActiveScreenMarker(result.text)
        if (activeMarker) {
          const activeMarkerFingerprint = fingerprintContentTail(activeMarker)
          const semanticFingerprint = fingerprintCodexActiveMarkerSemantics(activeMarker)
          const previousSemanticWindow = this._codexActiveMarkerSemanticWindows.get(task.id)
          const semanticWindow = previousSemanticWindow?.fingerprint === semanticFingerprint
            ? previousSemanticWindow
            : { fingerprint: semanticFingerprint, firstSeenMonotonic: nowMonotonic }
          const exactMarkerFrozen = this._codexActiveMarkerFingerprints.get(task.id) === activeMarkerFingerprint
          const animationOnlyMarkerStale =
            nowMonotonic - semanticWindow.firstSeenMonotonic >= CODEX_ANIMATION_ONLY_MARKER_STALE_MS
          if (exactMarkerFrozen || animationOnlyMarkerStale) {
            currentTail = withoutCodexActiveScreenMarkers(result.text)
          }
          this._codexActiveMarkerFingerprints.set(task.id, activeMarkerFingerprint)
          this._codexActiveMarkerSemanticWindows.set(task.id, semanticWindow)
        } else {
          this._codexActiveMarkerFingerprints.delete(task.id)
          this._codexActiveMarkerSemanticWindows.delete(task.id)
        }
      }

      const fingerprint = fingerprintContentTail(currentTail)
      if (cached && this._contentTailFingerprints.get(task.id) === fingerprint) {
        // An unchanged active row must not renew activity, but a successful re-read of the same
        // settled screen is current proof that the live CLI is still waiting/idle.
        if (contentIndicatesSettled(cached)) return cache({ ...cached, observedAt: now })
        return cached
      }
      this._contentTailFingerprints.set(task.id, fingerprint)

      const events = this.deps.contentParser
        ? this.deps.contentParser.parseTail(task.toolType, task.id, currentTail, now)
        : []
      return cache(buildContentSignal({
        available: true,
        rawTail: currentTail,
        events,
        observedAt: now,
        toolType: task.toolType
      }))
    } catch {
      if (!isCurrentGeneration()) return this._contentSignals.get(task.id)
      return cacheUnavailable('title-only')
    }
  }

  // source: 01-spec §3.7 (0503-15-C.2) — append a state-flip entry to the JSONL log sink. Best-effort.
  private logStateFlip(entry: StateFlipLogEntry): void {
    try {
      this.deps.stateFlipLog?.(entry)
    } catch {
      /* logging must never break detection */
    }
  }

  subscribeToCliOutputParser(source: CliEventSource): () => void {
    if (this._cliEventUnsubscribe) {
      this._cliEventUnsubscribe()
      this._cliEventUnsubscribe = null
    }

    const unsubscribe = source.subscribe(events => {
      for (const event of events) {
        this.ingestCliOutputEvent(event)
      }
    })
    this._cliEventUnsubscribe = unsubscribe
    return () => {
      if (this._cliEventUnsubscribe === unsubscribe) {
        this._cliEventUnsubscribe = null
      }
      unsubscribe()
    }
  }

  ingestCliOutputEvent(event: CliOutputEvent): AITask | null {
    const signal = this.toCliParseSignal(event)
    if (!signal) return null

    this.rememberCliParseSignal(signal.instanceId, signal)
    const task = this.findTaskForCliEvent(event)
    if (!task) return null

    this.rememberCliParseSignal(task.id, signal)
    if (task.managedSessionId) this.rememberCliParseSignal(task.managedSessionId, signal)
    if (task.alias) this.rememberCliParseSignal(task.alias, signal)
    this.rememberCliParseSignal(String(task.pid), signal)
    this.applyCliParseSignal(task, signal)
    return task
  }

  private toCliParseSignal(event: CliOutputEvent): CliParseSignalCache | null {
    const instanceId = event.instanceId?.trim()
    if (!instanceId) return null
    const hasStructuredStepProgress = event.eventType === 'progress'
      && typeof event.payload?.step === 'number'
      && typeof event.payload?.total === 'number'
      && event.payload.total > 0
    const hasTrustedShimProgress = event.rawSource === 'shim'
      && (event.eventType === 'progress' || event.eventType === 'progress_pct')
    const hasTrustedCsvProgress = event.stream === 'system'
      && event.payload?.source === 'csv-launch'
      && event.payload?.kind === 'task-progress'
      && event.eventType === 'progress_pct'
    const trustedProgress = event.progress !== null
      && (hasStructuredStepProgress || hasTrustedShimProgress || hasTrustedCsvProgress)
    const progress = trustedProgress
      ? event.progress
      : event.phase === 'completed' || event.eventType === 'completion'
        ? 1
        : event.phase === 'waiting-input' || event.phase === 'idle'
          ? 0
          : null
    const carriesPhaseEvidence = event.eventType === 'phase_marker'
      || event.eventType === 'start'
      || event.eventType === 'tool-use'
      || event.eventType === 'tool_invocation'
      || event.eventType === 'error'
      || event.phase === 'error'
    if (progress === null && !carriesPhaseEvidence) return null
    return {
      instanceId,
      progress: progress === null ? null : Math.max(0, Math.min(1, progress)),
      confidence: Math.max(0, Math.min(1, event.confidence)),
      observedAt: event.observedAt,
      // MONOTONIC-CLOCK: stamp the receive time on the monotonic clock for TTL/staleness comparison.
      observedAtMonotonic: performance.now(),
      line: event.line,
      phase: event.phase,
      eventType: event.eventType,
      rawSource: event.rawSource
    }
  }

  private rememberCliParseSignal(key: string, signal: CliParseSignalCache): void {
    const normalizedKey = key.trim()
    if (!normalizedKey) return
    this._cliParseSignals.delete(normalizedKey)
    this._cliParseSignals.set(normalizedKey, signal)
    if (this._cliParseSignals.size <= CLI_PARSE_SIGNAL_LIMIT) return

    for (const [candidateKey, candidate] of this._cliParseSignals) {
      if (signal.observedAtMonotonic - candidate.observedAtMonotonic > CLI_PARSE_STALE_MS) {
        this._cliParseSignals.delete(candidateKey)
      }
    }
    while (this._cliParseSignals.size > CLI_PARSE_SIGNAL_LIMIT) {
      const oldestKey = this._cliParseSignals.keys().next().value
      if (oldestKey === undefined) break
      this._cliParseSignals.delete(oldestKey)
    }
  }

  private findTaskForCliEvent(event: CliOutputEvent): AITask | null {
    const candidates = new Set<string>()
    if (event.instanceId) candidates.add(event.instanceId)
    if (event.sessionId) candidates.add(event.sessionId)
    const payload = event.payload as Record<string, unknown> | undefined
    const payloadPid = payload?.pid
    if (typeof payloadPid === 'number' && Number.isFinite(payloadPid)) candidates.add(String(Math.trunc(payloadPid)))
    const payloadTaskId = payload?.taskId
    if (typeof payloadTaskId === 'string') candidates.add(payloadTaskId)
    const payloadAlias = payload?.alias
    if (typeof payloadAlias === 'string') candidates.add(payloadAlias)

    for (const task of this.tasks.values()) {
      if (
        candidates.has(task.id)
        || candidates.has(String(task.pid))
        || (task.managedSessionId ? candidates.has(task.managedSessionId) : false)
        || (task.alias ? candidates.has(task.alias) : false)
      ) {
        return task
      }
      if (cliToolMatchesTask(event.tool, task.toolType) && candidates.has(`${event.tool}:${task.pid}`)) {
        return task
      }
    }
    return null
  }

  private cliPhaseToTaskPhase(phase: CliOutputEvent['phase']): AITaskPhase | null {
    switch (phase) {
      case 'idle':
      case 'waiting-input':
        return null
      case 'thinking':
        return 'thinking'
      case 'working':
        return 'coding'
      case 'validating':
        return 'validating'
      case 'completed':
        return 'completed'
      case 'error':
        return 'error'
    }
  }

  private cliPhaseToTaskState(phase: CliOutputEvent['phase']): AITaskState {
    switch (phase) {
      case 'idle':
        return 'idle'
      case 'waiting-input':
        return 'waiting'
      case 'completed':
        return 'completed'
      case 'error':
        return 'error'
      case 'thinking':
        return 'thinking'
      case 'working':
        return 'running'
      case 'validating':
        return 'running'
    }
  }

  // MONOTONIC-CLOCK: staleness is measured against the monotonic clock (performance.now), not the
  // wall clock, so an NTP/manual wall-clock jump cannot keep a stale completion signal alive or evict
  // a valid one. `nowMonotonic` is injectable for deterministic tests.
  private getCliParseSignal(task: AITask, nowMonotonic = performance.now()): CliParseSignalCache | undefined {
    const candidates = [task.id, task.managedSessionId, task.alias, String(task.pid)]
      .filter((value): value is string => Boolean(value))
    for (const candidate of candidates) {
      const signal = this._cliParseSignals.get(candidate)
      if (!signal) continue
      if (nowMonotonic - signal.observedAtMonotonic > CLI_PARSE_STALE_MS) {
        this._cliParseSignals.delete(candidate)
        continue
      }
      return signal
    }
    return undefined
  }

  private applyCliParseSignal(task: AITask, signal: CliParseSignalCache): void {
    const phase = this.cliPhaseToTaskPhase(signal.phase)
    const state = this.cliPhaseToTaskState(signal.phase)
    const cliPhaseActive = signal.phase === 'thinking' ||
      signal.phase === 'working' ||
      signal.phase === 'validating'
    if (cliPhaseActive) {
      updateEverActive(task, {
        recentAvgCpu: 0,
        cpuActiveThreshold: this.toolConfigs.get(task.toolType)?.cpuBaselineThreshold ?? 3,
        outputRate: 0,
        cliPhaseActive: true,
        contentInProgress: false,
        spinnerPresent: false,
        isInitializing: true
      })
    }
    const terminalState = signal.phase === 'completed'
    const explicitProgress = signal.progress !== null
      && (signal.eventType === 'progress' || signal.eventType === 'progress_pct')
    const percentage = terminalState
      ? 100
      : explicitProgress
        ? Math.min(99, Math.round(signal.progress! * 100))
        : 0
    const basis: ProgressEstimate['basis'] = terminalState
      ? 'terminal-state'
      : explicitProgress
        ? 'explicit'
        : 'none'
    const collected = collectDetectionSignals({
      task,
      processCpu: task.metrics.cpuHistory.at(-1) ?? 0,
      isComplete: signal.phase === 'completed' || signal.eventType === 'completion',
      hasPrompt: signal.phase === 'waiting-input',
      childProcessExited: false,
      now: signal.observedAt,
      config: this.config,
      toolConfig: this.toolConfigs.get(task.toolType),
      cliParse: {
        ...signal,
        weight: CLI_PARSE_SIGNAL_WEIGHT
      }
    })

    if (state === 'completed' && shouldSuppressCompletion(task, this.isFlagOn('R9.F1.everActiveGate'))) {
      const activeIndicators = collected.activeIndicators.includes('SUPPRESS_FALSE_COMPLETE')
        ? collected.activeIndicators
        : [...collected.activeIndicators, 'SUPPRESS_FALSE_COMPLETE']
      for (const key of [signal.instanceId, task.id, task.managedSessionId, task.alias, String(task.pid)]) {
        if (key) this._cliParseSignals.delete(key)
      }
      this.cancelConfirmation(task.id)
      task.status.currentAction = signal.line
      task.detectionSignals = {
        completionScore: collected.completionScore,
        phaseConfidence: signal.confidence,
        activeIndicators,
        signalContributions: collected.signalContributions,
        inConfirmationWindow: false,
        confirmationRemainingMs: this._getConfirmationRemaining(task.id)
      }
      this.emit('task-status-changed', task)
      return
    }

    task.status.state = state
    task.monitorState = signal.phase === 'working' ? 'coding' : signal.phase
    if (phase) {
      task.status.phase = phase
      task.status.phaseLabel = PHASE_LABELS[phase]
    } else {
      delete task.status.phase
      delete task.status.phaseLabel
    }
    task.status.currentAction = signal.line
    task.status.lastActivity = signal.observedAt
    task.status.progressEstimate = {
      percentage,
      basis,
      ...(phase ? { phase, phaseLabel: PHASE_LABELS[phase] } : {}),
      elapsed: Math.max(0, signal.observedAt - task.startTime),
      estimatedRemaining: undefined,
      confidence: signal.confidence
    }
    task.detectionSignals = {
      completionScore: collected.completionScore,
      phaseConfidence: phase ? signal.confidence : 0,
      activeIndicators: collected.activeIndicators,
      signalContributions: collected.signalContributions,
      inConfirmationWindow: this.confirmationTimers.has(task.id),
      confirmationRemainingMs: this._getConfirmationRemaining(task.id)
    }
    this.recordTimelineEntry(task.id, state, signal.line, task.monitorState)
    this.emit('task-status-changed', task)
  }

  /** Register a function that provides the current window list (injected by aiTaskHandlers) */
  setWindowScanner(fn: () => Promise<WindowInfo[]>): void {
    this.windowScannerFn = fn
  }

  /** Register the explicit-only all-top-level-window scan used by recall actions. */
  setRecallWindowScanner(fn: (() => Promise<WindowInfo[]>) | null): void {
    this.recallWindowScannerFn = fn
  }

  /** Register the existing R8 Tab/Profile/launch-record identity source. */
  setSessionHintProvider(provider: AISessionHintProvider | null): void {
    this.sessionHintProvider = provider
  }

  setConfig(config: Partial<AITaskDetectionConfig>): void {
    this.config = { ...this.config, ...config }
  }

  /** Set per-tool detection config */
  setToolDetectionConfig(toolType: AIToolType, config: Partial<AIToolDetectionConfig>): void {
    const existing = this.toolConfigs.get(toolType)
    if (existing) {
      this.toolConfigs.set(toolType, { ...existing, ...config })
    }
  }

  /** Get per-tool detection config */
  getToolDetectionConfig(toolType: AIToolType): AIToolDetectionConfig | undefined {
    return this.toolConfigs.get(toolType)
  }

  /** Mark a notification as false positive -- adjusts thresholds dynamically */
  markFalsePositive(taskId: string): void {
    this.falsePositiveCount++
    // Every 3 false positives, raise the completion threshold by 0.05 (max 0.95)
    if (this.falsePositiveCount % 3 === 0) {
      this.config.completionThreshold = Math.min(0.95, this.config.completionThreshold + 0.05)
      console.warn(`AITaskTracker: raised completion threshold to ${this.config.completionThreshold} due to false positives`)
    }
    this.emit('false-positive', { taskId, totalFalsePositives: this.falsePositiveCount })
  }

  /** Generate the lowest unused runtime ordinal without renaming surviving tasks. */
  private generateAutoName(toolType: AIToolType): string {
    const prefix = `${AIAliasManager.getToolDisplayName(toolType)}-`
    const usedOrdinals = new Set<number>()
    for (const task of this.tasks.values()) {
      if (task.toolType !== toolType || !task.autoName?.startsWith(prefix)) continue
      const ordinalText = task.autoName.slice(prefix.length)
      const ordinal = Number.parseInt(ordinalText, 10)
      if (ordinal > 0 && String(ordinal) === ordinalText) usedOrdinals.add(ordinal)
    }
    let ordinal = 1
    while (usedOrdinals.has(ordinal)) ordinal += 1
    return `${prefix}${ordinal}`
  }

  private chooseAutoName(toolType: AIToolType, preferred?: string): string {
    const candidate = preferred?.trim()
    if (
      candidate
      && ![...this.tasks.values()].some(task =>
        task.toolType === toolType && task.autoName === candidate)
    ) return candidate
    return this.generateAutoName(toolType)
  }

  /**
   * Get remaining confirmation window time for a task.
   */
  private _getConfirmationRemaining(taskId: string): number | undefined {
    const ct = this.confirmationTimers.get(taskId)
    if (!ct) return undefined
    // MONOTONIC-CLOCK: elapsed since install on the monotonic clock; against THIS timer's own window
    // length (the secondary 5s timer must not be measured against the 8s primary window).
    const elapsed = performance.now() - ct.startedAtMonotonic
    return Math.max(0, ct.windowMs - elapsed)
  }

  private _scanning = false

  startTracking(): void {
    if (this.refreshTimer) return
    this.refreshTimer = setInterval(async () => {
      if (this._scanning) return // prevent overlapping scans
      this._scanning = true
      try {
        // 一次性获取进程列表，供 scan 和 update 共用，避免重复系统调用
        const processes = await this.loadProcessInventory(true)
        // 获取窗口列表以匹配 AI 任务的 windowHwnd 和别名
        let windows: WindowInfo[] | undefined
        if (this.windowScannerFn) {
          try {
            windows = await this.windowScannerFn()
          } catch (err) {
            console.warn('AITaskTracker: window scan failed:', err instanceof Error ? err.message : err)
          }
        }
        await this.scanForAITasks(processes, windows)
        await this.updateTaskStatuses(processes)
      } catch (err) {
        console.error('AITaskTracker: scan cycle error:', err instanceof Error ? err.message : err)
      } finally {
        this._scanning = false
      }
    }, this.refreshInterval)
  }

  stopTracking(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  /** Stop tracking a single task by PID. Marks it as cancelled. */
  stopTask(pid: number): boolean {
    for (const [taskId, task] of this.tasks) {
      if (task.pid === pid) {
        this.completeTask(taskId, 'cancelled')
        return true
      }
    }
    return false
  }

  private async loadSessionInventoryHints(): Promise<readonly AISessionInventoryHint[]> {
    if (!this.sessionHintProvider) return []
    try {
      const hints = await this.sessionHintProvider()
      this.sessionHintFailureLogged = false
      return hints.filter(hint => hint.toolType !== 'other')
    } catch (error) {
      if (!this.sessionHintFailureLogged) {
        console.warn('AITaskTracker: session hint provider failed:', error instanceof Error ? error.message : error)
        this.sessionHintFailureLogged = true
      }
      return []
    }
  }

  private async loadProcessInventory(refresh: boolean): Promise<ProcessInfo[]> {
    const scanner = this.processScanner as SystemProcessScanner & {
      getInventorySnapshot?: (options?: { refresh?: boolean }) => Promise<ProcessInfo[]>
    }
    if (typeof scanner.getInventorySnapshot === 'function') {
      return scanner.getInventorySnapshot({ refresh })
    }
    // Backward-compatible fallback for injected scanner implementations and focused tests.
    return this.processScanner.getAll({ refresh })
  }

  private hasFreshProcessInventory(): boolean {
    const scanner = this.processScanner as SystemProcessScanner & {
      getRawProcessEnumerationSnapshot?: () => { capturedAt: number } | null
    }
    if (typeof scanner.getRawProcessEnumerationSnapshot !== 'function') return true
    const snapshot = scanner.getRawProcessEnumerationSnapshot()
    if (!snapshot) return false
    const ageMs = Date.now() - snapshot.capturedAt
    return ageMs >= 0 && ageMs <= Math.max(this.refreshInterval * 2, 5000)
  }

  private inventoryContainsTaskGeneration(pid: number, startedAt: number, inventory: ProcessInfo[]): boolean {
    return inventory.some(process => (
      process.pid === pid
      && process.startTime === startedAt
    ))
  }

  /**
   * Collapse wrapper/native/helper processes into one live session row. The highest ancestor with the
   * same detected tool wins, even when a neutral helper (for example node_repl.exe) sits between them.
   */
  private buildCanonicalCandidates(
    processes: readonly ProcessInfo[],
    hints: readonly AISessionInventoryHint[] = []
  ): CanonicalAITaskCandidate[] {
    const processByPid = new Map(processes.map(process => [process.pid, process]))
    const childrenByParent = new Map<number, ProcessInfo[]>()
    const toolByPid = new Map<number, AIToolType>()
    const managedRootByPid = new Map<number, AIToolType>()
    for (const hint of hints) {
      if (hint.source !== 'managed-terminal') continue
      const rootPid = typeof hint.pid === 'number' && processByPid.has(hint.pid)
        ? hint.pid
        : hint.terminalPid
      const rootProcess = typeof rootPid === 'number' ? processByPid.get(rootPid) : undefined
      if (
        typeof rootPid === 'number'
        && Number.isSafeInteger(rootPid)
        && rootPid > 0
        && managedHintMatchesProcessStart(hint, rootProcess?.startTime)
      ) {
        managedRootByPid.set(rootPid, hint.toolType)
      }
    }
    for (const process of processes) {
      const children = childrenByParent.get(process.ppid ?? -1) ?? []
      children.push(process)
      childrenByParent.set(process.ppid ?? -1, children)
      const toolType = managedRootByPid.get(process.pid)
        ?? this.detectAIToolType(process.name, process.command)
      if (toolType !== 'other') toolByPid.set(process.pid, toolType)
    }

    const groups = new Map<number, CanonicalAITaskCandidate>()
    for (const process of processes) {
      const toolType = toolByPid.get(process.pid)
      if (!toolType) continue

      let root = process
      let cursor: ProcessInfo | undefined = process
      const visited = new Set<number>()
      for (let depth = 0; cursor && depth < 64; depth++) {
        if (visited.has(cursor.pid)) break
        visited.add(cursor.pid)
        if (managedRootByPid.has(cursor.pid)) break
        const parent = processByPid.get(cursor.ppid ?? -1)
        if (!parent) break
        if (
          !Number.isFinite(cursor.startTime)
          || cursor.startTime <= 0
          || !Number.isFinite(parent.startTime)
          || parent.startTime <= 0
          || parent.startTime > cursor.startTime
        ) break
        if (toolByPid.get(parent.pid) === toolType) root = parent
        cursor = parent
      }

      const existing = groups.get(root.pid)
      const isNativeChild = process.pid !== root.pid
      const isVersionedCodexNativeChild = isNativeChild
        && isVersionedCodexNativeExecutable(process.name.split(/[\\/]/).at(-1) ?? '')
      const isCodexToolsNativeChild = isNativeChild && isCodexToolsNativeProcess(process, root.command)
      if (existing) {
        existing.aiPids.add(process.pid)
        existing.hasVersionedCodexNativeChild ||= isVersionedCodexNativeChild
        existing.hasCodexToolsNativeChild ||= isCodexToolsNativeChild
      } else {
        groups.set(root.pid, {
          process: root,
          toolType,
          aiPids: new Set([root.pid, process.pid]),
          processPids: new Set(),
          processStartedAtByPid: new Map(),
          ancestorPids: new Set(),
          launchAncestorPids: new Set(),
          launchAncestorStartedAtByPid: new Map(),
          hasVersionedCodexNativeChild: isVersionedCodexNativeChild,
          hasCodexToolsNativeChild: isCodexToolsNativeChild
        })
      }
    }

    for (const candidate of groups.values()) {
      const queue = [candidate.process]
      while (queue.length > 0) {
        const process = queue.shift()!
        if (candidate.processPids.has(process.pid)) continue
        if (
          process.pid !== candidate.process.pid
          && managedRootByPid.has(process.pid)
        ) continue
        candidate.processPids.add(process.pid)
        candidate.processStartedAtByPid.set(process.pid, process.startTime)
        queue.push(...(childrenByParent.get(process.pid) ?? []))
      }
    }

    const ancestorsByRoot = new Map<number, ProcessInfo[]>()
    const ancestorUseCount = new Map<string, number>()
    for (const candidate of groups.values()) {
      const ancestors: ProcessInfo[] = []
      const visited = new Set<number>()
      let cursor = processByPid.get(candidate.process.ppid ?? -1)
      let childStartedAt = candidate.process.startTime
      for (let depth = 0; cursor && depth < 64; depth++) {
        if (
          visited.has(cursor.pid)
          || toolByPid.has(cursor.pid)
          || !Number.isFinite(cursor.startTime)
          || cursor.startTime <= 0
          || cursor.startTime > childStartedAt
        ) break
        visited.add(cursor.pid)
        ancestors.push(cursor)
        const key = `${candidate.toolType}:${cursor.pid}`
        ancestorUseCount.set(key, (ancestorUseCount.get(key) ?? 0) + 1)
        childStartedAt = cursor.startTime
        cursor = processByPid.get(cursor.ppid ?? -1)
      }
      ancestorsByRoot.set(candidate.process.pid, ancestors)
      for (const ancestor of ancestors) candidate.ancestorPids.add(ancestor.pid)
    }
    for (const candidate of groups.values()) {
      for (const ancestor of ancestorsByRoot.get(candidate.process.pid) ?? []) {
        if (ancestorUseCount.get(`${candidate.toolType}:${ancestor.pid}`) !== 1) continue
        candidate.launchAncestorPids.add(ancestor.pid)
        candidate.launchAncestorStartedAtByPid.set(ancestor.pid, ancestor.startTime)
      }
    }

    return [...groups.values()].sort((left, right) =>
      left.process.startTime - right.process.startTime || left.process.pid - right.process.pid)
  }

  private matchCandidateWindow(
    candidate: CanonicalAITaskCandidate,
    windows: readonly WindowInfo[] | undefined,
    workingDir?: string,
    consoleTitle?: string
  ): WindowInfo | undefined {
    // Resource membership includes every descendant (browser/tool subprocesses included), but a
    // window identity may only come from a process that was itself detected as this AI tool.
    const direct = windows?.find(window => candidate.aiPids.has(window.pid))
    if (direct || !windows) return direct

    if (consoleTitle) {
      const exactHwnd = this.matchConsoleTitleWindow(
        consoleTitle,
        windows,
        new Set([...candidate.aiPids, ...candidate.ancestorPids])
      )
      const exact = exactHwnd === undefined
        ? undefined
        : windows.find(window => window.hwnd === exactHwnd)
      if (exact) return exact
    }

    const directoryName = workingDir?.trim().replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)?.toLowerCase()
    if (!directoryName) return undefined
    const matches = windows.filter(window => {
      if (!candidate.ancestorPids.has(window.pid)) return false
      if (
        !/windows\s*terminal/i.test(window.processName ?? '')
        && window.className !== 'CASCADIA_HOSTING_WINDOW_CLASS'
      ) return false
      const title = normalizeTerminalWindowTitle(window.title)
      const titlePrefix = title.replace(/(?:…|\.\.\.)\s*$/u, '').trim()
      return title === directoryName || (
        titlePrefix.length >= 8
        && (titlePrefix.startsWith(directoryName) || directoryName.startsWith(titlePrefix))
      )
    })
    return matches.length === 1 ? matches[0] : undefined
  }

  private matchConsoleTitleWindow(
    title: string,
    windows?: readonly WindowInfo[],
    allowedOwnerPids?: ReadonlySet<number>
  ): number | undefined {
    const normalized = normalizeTerminalWindowTitle(title)
    if (!normalized || !allowedOwnerPids?.size) return undefined
    if (windows) {
      const matches = windows.filter(window =>
        validateHwnd(window.hwnd)
        && allowedOwnerPids.has(window.pid)
        && (
          /windowsterminal/i.test(window.processName)
          || window.className === 'CASCADIA_HOSTING_WINDOW_CLASS'
        )
        && normalizeTerminalWindowTitle(window.title) === normalized
      )
      return matches.length === 1 ? matches[0].hwnd : undefined
    }
    const matches = [...this._terminalWindowTitlesByHwnd]
      .filter(([hwnd, candidateTitle]) =>
        allowedOwnerPids.has(this._terminalWindowOwnerPidsByHwnd.get(hwnd) ?? -1)
        && normalizeTerminalWindowTitle(candidateTitle) === normalized)
    return matches.length === 1 ? matches[0][0] : undefined
  }

  private selectUnambiguousHint(hints: readonly AISessionInventoryHint[]): AISessionInventoryHint | undefined {
    if (hints.length === 0) return undefined
    const highestPriority = Math.max(...hints.map(hint => inventoryHintPriority(hint.source)))
    const strongest = hints.filter(hint => inventoryHintPriority(hint.source) === highestPriority)
    const identityKeys = new Set(strongest.map(hint =>
      hint.managedSessionId
        ? `managed:${hint.managedSessionId}`
        : hint.stableKey
        ? `stable:${hint.stableKey}`
        : hint.tabId
          ? `tab:${hint.tabId}`
          : hint.profileId
            ? `profile:${hint.profileId}`
            : `pid:${hint.pid ?? hint.terminalPid ?? 'none'}`))
    return identityKeys.size === 1 ? strongest[0] : undefined
  }

  private resolveCandidateHint(
    candidate: CanonicalAITaskCandidate,
    hints: readonly AISessionInventoryHint[],
    workingDir?: string
  ): AISessionInventoryHint | undefined {
    const sameTool = hints.filter(hint => hint.toolType === candidate.toolType)
    const direct = sameTool.filter(hint => {
      const hintedPids = [hint.pid, hint.terminalPid]
      const matchedProcessPids = hintedPids
        .filter((pid): pid is number => pid !== undefined && candidate.processPids.has(pid))
      if (hint.source === 'managed-terminal') {
        return matchedProcessPids.some(pid =>
          managedHintMatchesProcessStart(hint, candidate.processStartedAtByPid.get(pid)))
      }
      const matchedPid = matchedProcessPids[0] ?? (hint.source === 'launch-record'
        ? hintedPids.find((pid): pid is number => pid !== undefined && candidate.launchAncestorPids.has(pid))
        : undefined)
      if (matchedPid === undefined) return false
      const matchedStartedAt = candidate.processStartedAtByPid.get(matchedPid)
        ?? candidate.launchAncestorStartedAtByPid.get(matchedPid)
      if (hint.source === 'launch-record') {
        return Number.isFinite(hint.processStartedAt)
          && (hint.processStartedAt as number) > 0
          && matchedStartedAt === hint.processStartedAt
      }
      return hint.processStartedAt === undefined
        || matchedStartedAt === hint.processStartedAt
    })
    const directHint = this.selectUnambiguousHint(direct)
    if (directHint) return directHint

    const normalizedWorkingDir = normalizeSessionWorkingDir(workingDir)
    if (!normalizedWorkingDir) return undefined
    return this.selectUnambiguousHint(sameTool.filter(hint =>
      hint.source !== 'launch-record'
      && hint.source !== 'managed-terminal'
      && normalizeSessionWorkingDir(hint.workingDir) === normalizedWorkingDir))
  }

  private findExistingCandidateTask(
    candidate: CanonicalAITaskCandidate,
    hint: AISessionInventoryHint | undefined,
    usedTaskIds: ReadonlySet<string>,
    workingDir?: string
  ): AITask | undefined {
    const available = [...this.tasks.values()].filter(task =>
      task.toolType === candidate.toolType && !usedTaskIds.has(task.id))
    const selectPreferred = (matches: AITask[]): AITask | undefined => matches.sort((left, right) =>
      Number(right.pid === candidate.process.pid) - Number(left.pid === candidate.process.pid)
      || left.startTime - right.startTime
      || left.id.localeCompare(right.id))[0]
    if (hint?.managedSessionId) {
      const match = selectPreferred(available.filter(task => task.managedSessionId === hint.managedSessionId))
      if (match) return match
    }
    if (hint?.stableKey) {
      const match = selectPreferred(available.filter(task => task.stableKey === hint.stableKey))
      if (match) return match
    }
    if (hint?.tabId) {
      const match = selectPreferred(available.filter(task => task.tabId === hint.tabId))
      if (match) return match
    }
    if (hint?.profileId) {
      const normalizedWorkingDir = normalizeSessionWorkingDir(workingDir)
      const matches = available.filter(task =>
        task.profileId === hint.profileId
        && normalizeSessionWorkingDir(task.workingDir) === normalizedWorkingDir)
      if (matches.length === 1) return matches[0]
    }
    return selectPreferred(available.filter(task =>
      candidate.processStartedAtByPid.get(task.pid) === task.startTime))
  }

  private applySessionIdentity(
    task: AITask,
    process: ProcessInfo,
    hint: AISessionInventoryHint | undefined,
    workingDir: string | undefined
  ): void {
    task.projectId = process.projectId ?? task.projectId
    task.workingDir = workingDir?.trim() || hint?.workingDir?.trim() || task.workingDir
    if (!hint) {
      task.identitySource ??= task.alias ? 'alias' : 'process'
      return
    }
    task.stableKey = hint.stableKey ?? task.stableKey
    if (hint.managedSessionId) task.managedSessionId = hint.managedSessionId
    else delete task.managedSessionId
    task.tabId = hint.tabId ?? task.tabId
    task.profileId = hint.profileId ?? task.profileId
    if (hint.codexSessionId) task.codexSessionId = hint.codexSessionId
    else delete task.codexSessionId
    task.identitySource = hint.source
    if (!task.alias && hint.label && !task.autoName) {
      task.autoName = this.chooseAutoName(task.toolType, hint.label)
    }
  }

  private rebindTaskProcess(task: AITask, process: ProcessInfo): void {
    if (task.pid === process.pid && task.startTime === process.startTime) return
    const previousPid = task.pid
    const previousManagedSessionId = task.managedSessionId
    this.cancelConfirmation(task.id)
    task.pid = process.pid
    task.startTime = process.startTime
    delete task.stableKey
    delete task.managedSessionId
    delete task.tabId
    delete task.profileId
    delete task.codexSessionId
    task.identitySource = task.alias ? 'alias' : 'process'
    task.startMonotonic = performance.now()
    task.endTime = undefined
    task.status = { state: 'running', lastActivity: Date.now() }
    task.monitorState = 'idle'
    task.metrics = {
      cpuHistory: [],
      memoryHistory: [],
      outputLineCount: 0,
      lastOutputTime: Date.now(),
      idleDuration: 0,
      outputRate: 0
    }
    for (const key of [task.id, previousManagedSessionId, String(previousPid), String(process.pid), task.alias]) {
      if (key) this._cliParseSignals.delete(key)
    }
    this._contentSignals.delete(task.id)
    this._contentSignalMonotonic.delete(task.id)
    this._contentReadMonotonic.delete(task.id)
    this._contentTailFingerprints.delete(task.id)
    this._codexActiveMarkerFingerprints.delete(task.id)
    this._codexActiveMarkerSemanticWindows.delete(task.id)
    this._codexWindowTitleSpinnerFrames.delete(task.id)
    this._consoleTitlesByTaskId.delete(task.id)
    this._prevChildPids.delete(task.id)
    this._childProcessEvidence.delete(task.id)
    this._canonicalProcessPids.delete(task.id)
    this._canonicalWindowOwnerPids.delete(task.id)
    this._lastStableSnapshot.delete(task.id)
    this._lastActivityMonotonic.delete(task.id)
    task.contentSignal = undefined
    task.detectionSignals = undefined
    task.terminationReason = undefined
    task.terminationEvidence = undefined
    this._missingProcessEvidence.delete(task.id)
    this.clearStateDebounce(task.id)
    this.recordTimelineEntry(task.id, 'running', 'session reattached', 'idle')
  }

  private pruneCandidateDuplicates(candidate: CanonicalAITaskCandidate, survivor: AITask): void {
    for (const [taskId, task] of this.tasks) {
      if (
        taskId === survivor.id
        || task.toolType !== candidate.toolType
        || !candidate.processPids.has(task.pid)
      ) continue

      const duplicateSignal = [taskId, String(task.pid), task.alias]
        .filter((key): key is string => Boolean(key))
        .map(key => this._cliParseSignals.get(key))
        .filter((signal): signal is CliParseSignalCache => Boolean(signal))
        .sort((left, right) => right.observedAtMonotonic - left.observedAtMonotonic)[0]
      const survivorSignal = this.getCliParseSignal(survivor)
      if (duplicateSignal && (
        !survivorSignal
        || duplicateSignal.observedAtMonotonic > survivorSignal.observedAtMonotonic
      )) {
        this.rememberCliParseSignal(survivor.id, duplicateSignal)
        this.rememberCliParseSignal(String(survivor.pid), duplicateSignal)
        if (survivor.alias) this.rememberCliParseSignal(survivor.alias, duplicateSignal)
        this.applyCliParseSignal(survivor, duplicateSignal)
      }

      this.cancelConfirmation(taskId)
      this.aliasManager.clearAutoNamedPid(task.pid)
      this._prevChildPids.delete(taskId)
      this._canonicalProcessPids.delete(taskId)
      this._canonicalWindowOwnerPids.delete(taskId)
      this._childProcessEvidence.delete(taskId)
      this._missingProcessEvidence.delete(taskId)
      this._cliParseSignals.delete(taskId)
      this._cliParseSignals.delete(String(task.pid))
      if (task.managedSessionId) this._cliParseSignals.delete(task.managedSessionId)
      if (task.alias && task.alias !== survivor.alias) this._cliParseSignals.delete(task.alias)
      this._contentSignals.delete(taskId)
      this._contentSignalMonotonic.delete(taskId)
      this._contentReadMonotonic.delete(taskId)
      this._contentTailFingerprints.delete(taskId)
      this._codexActiveMarkerFingerprints.delete(taskId)
      this._codexActiveMarkerSemanticWindows.delete(taskId)
      this._codexWindowTitleSpinnerFrames.delete(taskId)
      this._consoleTitlesByTaskId.delete(taskId)
      this._lastStableSnapshot.delete(taskId)
      this._lastActivityMonotonic.delete(taskId)
      this.clearStateDebounce(taskId)
      this.timelines.delete(taskId)
      this.tasks.delete(taskId)
    }
  }

  async scanForAITasks(cachedProcesses?: ProcessInfo[], windows?: WindowInfo[]): Promise<AITask[]> {
    if (this._scanForAITasksInFlight) return this._scanForAITasksInFlight
    const scan = this.scanForAITasksOnce(cachedProcesses, windows)
    this._scanForAITasksInFlight = scan
    try {
      return await scan
    } finally {
      if (this._scanForAITasksInFlight === scan) this._scanForAITasksInFlight = null
    }
  }

  private async scanForAITasksOnce(cachedProcesses?: ProcessInfo[], windows?: WindowInfo[]): Promise<AITask[]> {
    const processes = cachedProcesses ?? await this.loadProcessInventory(true)
    let resolvedWindows = windows
    if (resolvedWindows === undefined && this.windowScannerFn) {
      try {
        resolvedWindows = await this.windowScannerFn()
      } catch (err) {
        console.warn('AITaskTracker: window scan failed:', err instanceof Error ? err.message : err)
      }
    }
    if (resolvedWindows !== undefined) {
      this._windowTitlesByHwnd = new Map(
        resolvedWindows
          .filter(window => validateHwnd(window.hwnd) && typeof window.title === 'string')
          .map(window => [window.hwnd, window.title] as const)
      )
      this._terminalWindowTitlesByHwnd = new Map(
        resolvedWindows
          .filter(window =>
            validateHwnd(window.hwnd)
            && typeof window.title === 'string'
            && (
              /windowsterminal/i.test(window.processName)
              || window.className === 'CASCADIA_HOSTING_WINDOW_CLASS'
            ))
          .map(window => [window.hwnd, window.title] as const)
      )
      this._terminalWindowOwnerPidsByHwnd = new Map(
        resolvedWindows
          .filter(window =>
            validateHwnd(window.hwnd)
            && (
              /windowsterminal/i.test(window.processName)
              || window.className === 'CASCADIA_HOSTING_WINDOW_CLASS'
            ))
          .map(window => [window.hwnd, window.pid] as const)
      )
    }
    const hints = await this.loadSessionInventoryHints()
    const candidates = this.buildCanonicalCandidates(processes, hints)
    const newTasks: AITask[] = []
    const usedTaskIds = new Set<string>()

    for (const candidate of candidates) {
      const { process, toolType } = candidate
      const rootExecutable = process.name.split(/[\\/]/).at(-1)?.toLowerCase()
      // Native codex.exe is evidence only beneath an exact package wrapper. Root exclusion
      // is independent of trusted launch hints, existing tasks, window evidence and flags.
      if (
        toolType === 'codex'
        && (
          rootExecutable === 'codex.exe'
          || commandTokens(process.command).slice(1).some(arg => arg.toLowerCase() === 'app-server')
        )
      ) continue
      let workingDir = process.workingDir?.trim() || undefined
      let hint = this.resolveCandidateHint(candidate, hints, workingDir)
      let existingTask = this.findExistingCandidateTask(candidate, hint, usedTaskIds, workingDir)
      let consoleTitle = existingTask?.pid === process.pid && existingTask.startTime === process.startTime
        ? this._consoleTitlesByTaskId.get(existingTask.id)
        : undefined
      let matchedWindow = hint?.source === 'managed-terminal'
        ? undefined
        : this.matchCandidateWindow(
            candidate,
            resolvedWindows,
            workingDir ?? hint?.workingDir ?? existingTask?.workingDir,
            consoleTitle
          )
      let matchedAlias = existingTask?.alias
        ? this.aliasManager.getAll().find(alias => alias.alias === existingTask?.alias)
        : undefined

      if (!existingTask) {
        const trustedLaunch = hint?.source === 'managed-terminal' || hint?.source === 'launch-record'
        if (!trustedLaunch && !await this.confirmsWindowLevel(candidate, matchedWindow)) continue
        matchedAlias = this.aliasManager.matchOrCreateAlias(matchedWindow, process, toolType) ?? undefined
        workingDir = workingDir ?? matchedAlias?.matchCriteria.workingDir
        hint = hint ?? this.resolveCandidateHint(candidate, hints, workingDir)
        existingTask = this.findExistingCandidateTask(candidate, hint, usedTaskIds, workingDir)
        consoleTitle = existingTask?.pid === process.pid && existingTask.startTime === process.startTime
          ? this._consoleTitlesByTaskId.get(existingTask.id)
          : undefined
        if (hint?.source === 'managed-terminal') {
          matchedWindow = undefined
        } else {
          matchedWindow ??= this.matchCandidateWindow(
            candidate,
            resolvedWindows,
            workingDir ?? hint?.workingDir ?? existingTask?.workingDir,
            consoleTitle
          )
        }
      }

      if (existingTask) {
        usedTaskIds.add(existingTask.id)
        this.rebindTaskProcess(existingTask, process)
        this.applySessionIdentity(existingTask, process, hint, workingDir)
        this._missingProcessEvidence.delete(existingTask.id)
        if (hint?.source === 'managed-terminal') {
          existingTask.windowHwnd = undefined
        } else if (resolvedWindows !== undefined) {
          // Never preserve an HWND merely because the integer still exists: handles are reused.
          // matchCandidateWindow already requires a live direct/unique identity match.
          existingTask.windowHwnd = matchedWindow?.hwnd
        }
        if (!existingTask.alias) {
          matchedAlias ??= this.aliasManager.matchOrCreateAlias(matchedWindow, process, toolType) ?? undefined
          if (matchedAlias) {
            existingTask.alias = matchedAlias.alias
            existingTask.aliasColor = matchedAlias.color
            existingTask.identitySource ??= 'alias'
            this.aliasManager.updateLastMatched(matchedAlias.id)
          }
        }
        this._canonicalProcessPids.set(existingTask.id, new Set(candidate.processPids))
        this._canonicalWindowOwnerPids.set(
          existingTask.id,
          new Set([...candidate.aiPids, ...candidate.ancestorPids])
        )
        this.pruneCandidateDuplicates(candidate, existingTask)
        continue
      }

      const taskKey = withCollisionSuffix(
        makeTaskKey({
          stableKey: hint?.stableKey,
          aliasId: matchedAlias?.id,
          toolType,
          pid: process.pid,
          workingDir
        }),
        new Set(this.tasks.keys())
      )
      const now = Date.now()
      const task: AITask = {
        id: taskKey,
        toolType,
        pid: process.pid,
        windowHwnd: hint?.source === 'managed-terminal' ? undefined : matchedWindow?.hwnd,
        startTime: process.startTime,
        projectId: process.projectId,
        workingDir,
        identitySource: hint?.source ?? (matchedAlias ? 'alias' : 'process'),
        stableKey: hint?.stableKey,
        managedSessionId: hint?.managedSessionId,
        tabId: hint?.tabId,
        profileId: hint?.profileId,
        codexSessionId: hint?.codexSessionId,
        // source: 01-spec §3.2 + MONOTONIC-CLOCK — record a monotonic start so the ever-active
        // startup grace window is immune to wall-clock jumps.
        startMonotonic: performance.now(),
        status: {
          state: 'running',
          lastActivity: now
        },
        monitorState: 'idle',
        autoName: this.chooseAutoName(toolType, hint?.label),
        metrics: {
          cpuHistory: [],
          memoryHistory: [],
          outputLineCount: 0,
          lastOutputTime: now,
          idleDuration: 0,
          outputRate: 0
        }
      }

      if (matchedAlias) {
        task.alias = matchedAlias.alias
        task.aliasColor = matchedAlias.color
        this.aliasManager.updateLastMatched(matchedAlias.id)
      }

      this.tasks.set(task.id, task)
      this._canonicalProcessPids.set(task.id, new Set(candidate.processPids))
      this._canonicalWindowOwnerPids.set(
        task.id,
        new Set([...candidate.aiPids, ...candidate.ancestorPids])
      )
      usedTaskIds.add(task.id)
      newTasks.push(task)
      this.recordTimelineEntry(task.id, 'running')
      this.emit('task-started', task)
    }

    // Clean up tasks for processes that no longer exist. A single missing scan is
    // not enough to mark completion because WMI snapshots can transiently miss PIDs.
    const currentGenerations = new Map(processes.map(process => [process.pid, process.startTime]))
    const now = Date.now()
    // MONOTONIC-CLOCK: the grace-window elapsed decision uses a monotonic clock; wall-clock `now` is
    // kept only for history/log timestamps inside finalizeMissingTaskIfStable.
    const nowMonotonic = performance.now()
    for (const [taskId, task] of this.tasks) {
      if (currentGenerations.get(task.pid) !== task.startTime) {
        this.finalizeMissingTaskIfStable(taskId, task, now, nowMonotonic)
      } else {
        this._missingProcessEvidence.delete(taskId)
      }
    }

    return newTasks
  }

  /**
   * Reconcile a task against the shared exact-generation process inventory and one fresh window
   * snapshot before recalling an external window. The background process scanner owns OS refreshes;
   * recall must not start a second expensive provider chain on the interaction path.
   */
  async resolveTaskWindow(
    taskId: string,
    processes?: ProcessInfo[],
    windows?: WindowInfo[]
  ): Promise<WindowInfo | undefined> {
    const requestedTask = this.tasks.get(taskId)
    if (!requestedTask || requestedTask.identitySource === 'managed-terminal') return undefined
    const requestedPid = requestedTask.pid
    const requestedTaskStartedAt = requestedTask.startTime
    let resolvedWindows = windows
    let usedRecallWindowScanner = false
    if (resolvedWindows === undefined) {
      const scanner = this.recallWindowScannerFn ?? this.windowScannerFn
      if (!scanner) return undefined
      usedRecallWindowScanner = scanner === this.recallWindowScannerFn
      try {
        resolvedWindows = await scanner()
      } catch {
        return undefined
      }
    }
    const inventory = processes ?? await this.loadProcessInventory(false)
    if (
      (processes === undefined && !this.hasFreshProcessInventory())
      || !this.inventoryContainsTaskGeneration(requestedPid, requestedTaskStartedAt, inventory)
    ) {
      requestedTask.windowHwnd = undefined
      return undefined
    }
    await this.scanForAITasks(inventory, resolvedWindows)
    const task = this.tasks.get(taskId)
    if (
      !task
      || task.identitySource === 'managed-terminal'
      || task.pid !== requestedPid
      || task.startTime !== requestedTaskStartedAt
      || !this.inventoryContainsTaskGeneration(task.pid, task.startTime, inventory)
    ) return undefined
    const directlyMatched = task.windowHwnd
      ? resolvedWindows.find(window => window.hwnd === task.windowHwnd)
      : undefined
    if (directlyMatched || !this.deps.titleReader) return directlyMatched

    try {
      const result = await this.deps.titleReader.readTitle({ pid: task.pid }, task.startTime)
      if (!result.ok || !result.title) return undefined
      const recallWindows = this.recallWindowScannerFn && !usedRecallWindowScanner
        ? await this.recallWindowScannerFn()
        : resolvedWindows
      const hwnd = this.matchConsoleTitleWindow(
        result.title,
        recallWindows,
        this._canonicalWindowOwnerPids.get(task.id)
      )
      return hwnd === undefined
        ? undefined
        : recallWindows.find(window => window.hwnd === hwnd)
    } catch {
      return undefined
    }
  }

  // source: 01-spec §3.5 — process identity alone is not sufficient for window-level admission.
  // A tool title, a unique working-directory join to Windows Terminal, an exact native executable,
  // or an exact Codex package wrapper plus its strict native child is structural evidence.
  // Generic node.exe windows still require a tool title. Terminal contents are never sampled.
  private async confirmsWindowLevel(
    candidate: CanonicalAITaskCandidate,
    window: WindowInfo | undefined
  ): Promise<boolean> {
    const { process, toolType } = candidate
    const rootExecutable = process.name.split(/[\\/]/).at(-1)?.toLowerCase()
    if (!this.isFlagOn('R9.F1.windowLevel')) return true

    const titlePatterns = AI_TOOL_SIGNATURES[toolType].windowTitlePatterns
    if (window?.title && titlePatterns.some(pattern => pattern.test(window.title))) return true
    if (window && !candidate.aiPids.has(window.pid)) return true
    if (rootExecutable && rootExecutable !== 'node.exe') return true
    if (
      toolType === 'codex'
      && rootExecutable === 'node.exe'
      && (
        candidate.hasVersionedCodexNativeChild
        || (
          candidate.hasCodexToolsNativeChild
          && isExactCodexPackageWrapper(process.command)
        )
      )
    ) return true
    return false
  }

  private finalizeMissingTaskIfStable(taskId: string, task: AITask, now: number, nowMonotonic = performance.now()): boolean {
    const missing = this._missingProcessEvidence.get(taskId)
    const graceMs = Math.max(this.refreshInterval * 2, 3000)

    if (!missing) {
      this._missingProcessEvidence.set(taskId, { missingSinceMonotonic: nowMonotonic })
      return false
    }

    // MONOTONIC-CLOCK: grace elapsed measured monotonically so a wall-clock jump can neither block
    // finalization forever nor finalize a transiently-missing PID prematurely.
    if (nowMonotonic - missing.missingSinceMonotonic < graceMs) {
      return false
    }

    // source: 01-spec §3.6 — classify termination reason + evidence from last content tail + output.
    const termination = this.classifyTerminationReason(task, false, now)
    const status = terminationReasonToHistoryStatus(termination.reason)
    this.logStateFlip({
      taskKey: taskId,
      toolType: task.toolType,
      fromState: task.status.state,
      toState: status === 'completed' ? 'completed' : status === 'error' ? 'error' : 'idle',
      trigger: 'process_missing',
      reason: `terminationReason=${termination.reason} (${termination.source}): ${termination.evidence}`.slice(0, 480),
      terminationReason: termination.reason,
      everActive: termination.everActive,
      ts: now
    })
    this.completeTask(taskId, status, termination)
    this._missingProcessEvidence.delete(taskId)
    return true
  }

  // source: 01-spec §3.6 — termination reason classification with evidence excerpt. Keeps the
  // legacy classifyMissingProcessExit logic as the fallback verdict (R7-NO-DELETE). When a monotonic
  // idle duration is supplied (live stall path) it overrides the wall-clock task.metrics.idleDuration
  // so the 'stalled' verdict is measured against a monotonic clock (MONOTONIC-CLOCK).
  private classifyTerminationReason(task: AITask, processAlive: boolean, now: number, monotonicIdleDurationMs?: number): TerminationClassification {
    const currentAction = task.status.currentAction ?? ''
    const completionScore = task.detectionSignals?.completionScore ?? 0
    const contentTail = task.contentSignal?.available ? (task.contentSignal.excerpt ?? '') : (this._contentSignals.get(task.id)?.excerpt ?? '')
    const classification = classifyTermination({
      task,
      processAlive,
      completionScore,
      threshold: this.config.completionThreshold,
      contentTail,
      recentOutput: currentAction,
      now,
      idleDurationMs: monotonicIdleDurationMs ?? task.metrics.idleDuration
    })
    // When the rich classifier is inconclusive, fall back to the legacy verdict (R7-NO-DELETE) to
    // keep parity with R8 completion/error/cancelled behaviour.
    if (classification.reason === 'unknown') {
      const legacy = this.classifyMissingProcessExitLegacy(task)
      if (legacy === 'completed') return { ...classification, reason: 'completed', source: 'completion-score' }
      if (legacy === 'error') return { ...classification, reason: 'error', source: 'error-pattern' }
    }
    return classification
  }

  // source: 01-spec §3.6 — legacy missing-exit classifier preserved (R7-NO-DELETE). The richer
  // classifyTerminationReason (with content tail + 4-reason taxonomy) supersedes it at runtime, but
  // the legacy verdict is kept available (and the underlying CompletionStateMachine helper retained).
  private classifyMissingProcessExitLegacy(task: AITask): 'completed' | 'error' | 'cancelled' {
    const currentAction = task.status.currentAction ?? ''
    const completionScore = task.detectionSignals?.completionScore ?? 0
    return classifyMissingProcessExit({
      task,
      completionScore,
      threshold: this.config.completionThreshold,
      isError: ERROR_PATTERNS.some(pattern => pattern.test(currentAction))
    })
  }

  private updateChildProcessEvidence(taskId: string, currentChildren: Set<number>, now: number): boolean {
    const evidence = this._childProcessEvidence.get(taskId) ?? { hadChildren: false }
    const previousChildren = this._prevChildPids.get(taskId)

    if (currentChildren.size > 0) {
      evidence.hadChildren = true
      delete evidence.lastExitAt
    } else if (evidence.hadChildren && previousChildren && previousChildren.size > 0) {
      evidence.lastExitAt = now
    }

    this._childProcessEvidence.set(taskId, evidence)
    this._prevChildPids.set(taskId, currentChildren)
    return this.hasRecentChildProcessExit(taskId, now)
  }

  private hasRecentChildProcessExit(taskId: string, now: number = Date.now()): boolean {
    const evidence = this._childProcessEvidence.get(taskId)
    if (!evidence?.hadChildren || evidence.lastExitAt === undefined) {
      return false
    }

    const evidenceTtlMs = Math.max(this.config.confirmationWindowMs * 2, 15000)
    return now - evidence.lastExitAt <= evidenceTtlMs
  }

  /**
   * Apply lifecycle and resource sampling to an already captured full process inventory. The shared
   * BackgroundScannerManager owns the production polling loop, so it calls this after reconciliation
   * instead of starting AITaskTracker's legacy independent timer and duplicating OS scans.
   */
  async refreshTaskStatuses(processes?: ProcessInfo[], resourceObservedAt?: number): Promise<void> {
    if (this._statusRefreshInFlight) {
      await this._statusRefreshInFlight
      return
    }
    const refresh = this.updateTaskStatuses(processes, resourceObservedAt)
    const tracked = refresh.finally(() => {
      if (this._statusRefreshInFlight === tracked) this._statusRefreshInFlight = null
    })
    this._statusRefreshInFlight = tracked
    await tracked
  }

  private async updateTaskStatuses(cachedProcesses?: ProcessInfo[], resourceObservedAt?: number): Promise<void> {
    const processes = cachedProcesses ?? await this.loadProcessInventory(true)
    const processMap = new Map(processes.map(p => [p.pid, p]))
    const childrenByParent = new Map<number, ProcessInfo[]>()
    for (const process of processes) {
      if (!process.ppid || process.ppid === process.pid) continue
      const siblings = childrenByParent.get(process.ppid) ?? []
      siblings.push(process)
      childrenByParent.set(process.ppid, siblings)
    }

    this._refreshCycleCount++
    const now = Date.now()
    const resourceSampleAt = typeof resourceObservedAt === 'number'
      && Number.isFinite(resourceObservedAt)
      && resourceObservedAt > 0
      ? resourceObservedAt
      : now
    // MONOTONIC-CLOCK: monotonic stamp for cache TTL/staleness comparisons this cycle (wall-clock `now`
    // is kept for display/history timestamps only).
    const nowMonotonic = performance.now()
    const contentReadCandidates = [...this.tasks.values()].filter(task =>
      processMap.has(task.pid)
      && task.identitySource !== 'managed-terminal'
      && !task.managedSessionId
      && task.status.state !== 'completed'
      && task.status.state !== 'error'
    )
    const contentReadTaskId = contentReadCandidates.length > 0
      ? contentReadCandidates[(this._refreshCycleCount - 1) % contentReadCandidates.length]?.id
      : undefined
    const contentSignalFreshMs = Math.min(
      CONTENT_SIGNAL_MAX_FRESH_MS,
      Math.max(
        CONTENT_SIGNAL_FRESH_MS,
        contentReadCandidates.length * this.refreshInterval + this.refreshInterval
      )
    )
    // Fetch child process trees every 5 cycles (~10s) for Signal 5
    const shouldCheckChildren = this._refreshCycleCount % 5 === 0
    const childPidSnapshots = new Map<string, Set<number>>()
    if (shouldCheckChildren) {
      for (const [taskId, task] of this.tasks) {
        if (processMap.has(task.pid)) {
          const members = this._canonicalProcessPids.get(taskId)
          childPidSnapshots.set(taskId, members
            ? new Set([...members].filter(pid => pid !== task.pid && processMap.has(pid)))
            : new Set())
        }
      }
    }

    for (const [taskId, task] of this.tasks) {
      const process = processMap.get(task.pid)
      if (!process) continue

      // Aggregate the already-fetched process snapshot. This includes the session's visible
      // descendants without another PowerShell call and keeps inventory/resource timestamps aligned.
      const resources = collectSessionResources(
        process,
        childrenByParent,
        this._canonicalProcessPids.get(taskId)
      )
      task.metrics.currentCpu = resources.cpu
      task.metrics.currentMemoryMB = resources.memoryMB
      task.metrics.processCount = resources.processCount
      task.metrics.resourceSource = resources.processCount > 1 ? 'process-tree' : 'process'
      task.metrics.resourceUpdatedAt = resourceSampleAt
      task.metrics.cpuHistory.push(resources.cpu)
      if (task.metrics.cpuHistory.length > 30) {
        task.metrics.cpuHistory.shift()
      }
      const memoryHistory = task.metrics.memoryHistory ?? []
      memoryHistory.push(resources.memoryMB)
      if (memoryHistory.length > 30) memoryHistory.shift()
      task.metrics.memoryHistory = memoryHistory

      // 检测窗口标题模式
      const { isComplete, isError, hasPrompt } = await this.detectWindowTitlePattern(task)

      // ===== Multi-signal fusion scoring =====
      const avgCpu = task.metrics.cpuHistory.reduce((a, b) => a + b, 0) / task.metrics.cpuHistory.length
      const recentCpu = task.metrics.cpuHistory.slice(-5)
      const recentAvg = recentCpu.length > 0
        ? recentCpu.reduce((a, b) => a + b, 0) / recentCpu.length
        : avgCpu
      const toolConfig = this.toolConfigs.get(task.toolType)
      const cpuThreshold = toolConfig?.cpuBaselineThreshold ?? 3
      const lastActivity = task.status.lastActivity
      const idleDuration = now - lastActivity
      task.metrics.idleDuration = idleDuration
      // Generic process write bytes include files, logs and caches; only terminal/parser
      // evidence is allowed to count as AI output activity.
      task.metrics.outputRate = 0
      const outputRate = 0

      let childProcessExited = false
      if (shouldCheckChildren) {
        const currentChildren = childPidSnapshots.get(taskId)
        childProcessExited = Boolean(currentChildren && this.updateChildProcessEvidence(taskId, currentChildren, now))
      } else if (this.hasRecentChildProcessExit(taskId, now)) {
        childProcessExited = true
      }

      // At most one external session receives a read permit per shared cycle. This recovers real CLI
      // state without one timer or renderer-side terminal mirror per window.
      const contentSignal = await this.collectContentSignal(
        task,
        now,
        nowMonotonic,
        task.id === contentReadTaskId
      )
      if (contentSignal) task.contentSignal = contentSignal
      const contentSignalMonotonic = this._contentSignalMonotonic.get(task.id)
      const contentSignalAge = contentSignalMonotonic === undefined
        ? Number.POSITIVE_INFINITY
        : nowMonotonic - contentSignalMonotonic
      const contentSignalFresh = contentSignalAge >= 0 && contentSignalAge <= contentSignalFreshMs
      const spinnerVeto = contentSignalFresh
        && contentSignal?.available === true
        && contentSignal.spinnerPresent

      const cliSignal = this.getCliParseSignal(task, nowMonotonic)
      const cliError = cliSignal?.phase === 'error'
      const contentError = contentSignalFresh && contentSignal?.phase === 'error'
      const contentSettled = contentSignalFresh && contentIndicatesSettled(contentSignal)
      const freshContentAction = contentSignalFresh ? contentSignal?.activityLabel : undefined
      const freshCliAction = cliSignal && (
        !contentSettled
        || cliSignal.observedAt > (contentSignal?.observedAt ?? 0)
      )
        ? cliSignal.line
        : undefined
      const currentAction = freshContentAction ?? freshCliAction
      if (currentAction) task.status.currentAction = currentAction
      else delete task.status.currentAction
      const cliPhaseActive = Boolean(cliSignal && (
        cliSignal.phase === 'thinking'
        || cliSignal.phase === 'working'
        || cliSignal.phase === 'validating'
      ))
      const contentProgressActive = contentSignalFresh && contentIndicatesProgress(contentSignal)
      const contentPhaseActive = contentSignalFresh && (
        contentSignal?.phase === 'thinking'
        || contentSignal?.phase === 'working'
        || contentSignal?.phase === 'validating'
      )
      const hasStrongActiveEvidence = cliPhaseActive
        || contentProgressActive
      const activePhase = cliPhaseActive
        ? cliSignal?.phase as 'thinking' | 'working' | 'validating'
        : contentPhaseActive
          ? contentSignal?.phase as 'thinking' | 'working' | 'validating'
          : undefined

      if (hasStrongActiveEvidence) {
        task.status.lastActivity = now
        task.metrics.idleDuration = 0
      }

      const collectedSignals = collectDetectionSignals({
        task,
        processCpu: resources.cpu,
        isComplete,
        hasPrompt,
        childProcessExited,
        now,
        config: this.config,
        toolConfig,
        cliParse: cliSignal
      })
      // source: 01-spec §3.4 / research/04 §5(1) — spinner in content means BUSY: suppress the
      // 'completed' score this cycle (never inject/finalize while working). Score-level veto only.
      const completionScore = spinnerVeto ? 0 : collectedSignals.completionScore
      const activeIndicators: string[] = [...collectedSignals.activeIndicators]
      if (spinnerVeto) activeIndicators.push('spinner_present')
      if (cliPhaseActive) activeIndicators.push('activity_cli_phase')
      if (contentProgressActive) activeIndicators.push('activity_content')

      // Raw CPU and process-tree shape are resource telemetry, never proof of an active AI request.
      const elapsedSinceStartMs = task.startMonotonic !== undefined
        ? nowMonotonic - task.startMonotonic
        : Math.max(0, now - task.startTime)
      const isInitializing = elapsedSinceStartMs < STARTUP_CPU_GRACE_MS
      updateEverActive(task, {
        recentAvgCpu: recentAvg,
        cpuActiveThreshold: cpuThreshold,
        outputRate,
        cliPhaseActive,
        contentInProgress: contentProgressActive,
        spinnerPresent: spinnerVeto,
        isInitializing
      })

      // 如果检测到错误模式，直接标记为错误
      if (isError || cliError || contentError) {
        this.cancelConfirmation(taskId)
        this.clearStateDebounce(taskId)
        task.status.state = 'error'
        task.monitorState = 'error'
        this.emit('task-status-changed', task)
        // source: 01-spec §3.6 — record terminationReason=error + evidence excerpt.
        const errorTermination = this.classifyTerminationReason(task, true, now)
        this.completeTask(taskId, 'error', errorTermination)
        continue
      }

      // ===== 12-state monitor state machine =====
      const prevMonitorState = task.monitorState ?? 'idle'
      const rawMonitorState = this.determineMonitorState(
        task,
        isComplete || (contentSignalFresh && contentSignal?.phase === 'completed'),
        hasPrompt || (contentSignalFresh && contentSignal?.phase === 'waiting-input'),
        {
          activePhase,
          hasStrongActiveEvidence
        }
      )
      task.monitorState = this.stabilizeMonitorState(taskId, prevMonitorState, rawMonitorState, now)

      // source: 01-spec §3.6 — a LIVE task that has gone 'stuck' (long no-activity, processAlive,
      // not error/completed) must surface terminationReason='stalled' with stall-duration evidence.
      // Without this, the 'stalled' reason was dead code: classifyTermination was only ever called on
      // the error path (processAlive=true) or the process-gone path (processAlive=false -> killed),
      // never for a still-running stuck PID. The PID is alive here (we are iterating live processes),
      // so classify with processAlive=true; the classifier uses the MONOTONIC idleDuration to decide
      // stalled vs unknown. Completed/error/killed classification is unchanged.
      if (
        task.monitorState === 'stuck' &&
        task.status.state !== 'completed' &&
        task.status.state !== 'error'
      ) {
        const lastActivityMonotonic = this._lastActivityMonotonic.get(taskId) ?? task.startMonotonic
        const monotonicIdleMs = lastActivityMonotonic !== undefined
          ? nowMonotonic - lastActivityMonotonic
          : task.metrics.idleDuration
        const stallTermination = this.classifyTerminationReason(task, true, now, monotonicIdleMs)
        if (stallTermination.reason === 'stalled' && task.terminationReason !== 'stalled') {
          task.terminationReason = 'stalled'
          task.terminationEvidence = stallTermination.evidence
          this.logStateFlip({
            taskKey: taskId,
            toolType: task.toolType,
            fromState: task.status.state,
            toState: 'stuck',
            trigger: 'stall_detected',
            reason: `terminationReason=stalled (${stallTermination.source}): ${stallTermination.evidence}`.slice(0, 480),
            terminationReason: 'stalled',
            everActive: task.everActive === true,
            ts: now
          })
        }
      }

      // ===== D7: Populate detection signals for frontend =====
      const phaseResult = this.detectPhase(task)
      task.detectionSignals = {
        completionScore,
        phaseConfidence: phaseResult?.confidence ?? 0,
        activeIndicators,
        signalContributions: collectedSignals.signalContributions,
        inConfirmationWindow: this.confirmationTimers.has(taskId),
        confirmationRemainingMs: this._getConfirmationRemaining(taskId),
      }

      // ===== Confirmation window for completion =====
      const resumedActivityDuringConfirmation = shouldCancelConfirmation({
        recentAverageCpu: recentAvg,
        cpuThreshold,
        outputRate,
        monitorState: task.monitorState
      })

      if (this.confirmationTimers.has(taskId) && resumedActivityDuringConfirmation) {
        activeIndicators.push('confirmation_cancelled_activity')
        this.cancelConfirmation(taskId)
      }

      // source: 01-spec §3.2 — ever-active state-transition gate. A task may only enter the
      // completion confirmation window (and thus flip to 'completed') if it has been observed
      // genuinely working. A never-active idle-at-startup task is suppressed and stays
      // launched-idle. Records a SUPPRESS_FALSE_COMPLETE diagnostic when blocked.
      const everActiveGateOn = this.isFlagOn('R9.F1.everActiveGate')
      const suppressCompletion = !resumedActivityDuringConfirmation &&
        completionScore >= this.config.completionThreshold &&
        shouldSuppressCompletion(task, everActiveGateOn)
      if (suppressCompletion) {
        if (!activeIndicators.includes('SUPPRESS_FALSE_COMPLETE')) activeIndicators.push('SUPPRESS_FALSE_COMPLETE')
        this.cancelConfirmation(taskId)
        this.logStateFlip({
          taskKey: taskId,
          toolType: task.toolType,
          fromState: task.status.state,
          toState: 'launched-idle',
          trigger: 'ever_active_gate',
          reason: `SUPPRESS_FALSE_COMPLETE: completionScore=${completionScore.toFixed(2)} but task never genuinely active`,
          everActive: false,
          ts: now
        })
      }

      if (!suppressCompletion && !resumedActivityDuringConfirmation && completionScore >= this.config.completionThreshold) {
        // Enter confirmation window if not already in one
        if (!this.confirmationTimers.has(taskId)) {
          const confirmMs = toolConfig?.confirmationWindowMs ?? this.config.confirmationWindowMs
          const expectedPid = task.pid
          const expectedStartTime = task.startTime
          const timer = setTimeout(async () => {
            if (!this.isConfirmationCurrent(taskId, timer, expectedPid, expectedStartTime)) return
            // Primary confirmation: re-compute the full confidence score
            const currentTask = this.tasks.get(taskId)
            if (currentTask) {
              const primaryReScore = await this._recomputeCompletionScore(taskId, currentTask)
              if (!this.isConfirmationCurrent(taskId, timer, expectedPid, expectedStartTime)) return

              if (primaryReScore >= this.config.completionThreshold) {
                // Secondary confirmation: wait 5s more, re-verify once more
                const secondaryWindowMs = SECONDARY_CONFIRMATION_WINDOW_MS
                const secondaryTimer = setTimeout(async () => {
                  if (!this.isConfirmationCurrent(taskId, secondaryTimer, expectedPid, expectedStartTime)) return
                  const stillExists = this.tasks.get(taskId)
                  if (stillExists) {
                    const secondaryReScore = await this._recomputeCompletionScore(taskId, stillExists)
                    if (!this.isConfirmationCurrent(taskId, secondaryTimer, expectedPid, expectedStartTime)) return
                    // source: 01-spec §3.2 — re-check the ever-active gate at finalize; a task that
                    // never genuinely worked can never be finalized as completed.
                    if (secondaryReScore >= this.config.completionThreshold &&
                      !shouldSuppressCompletion(stillExists, this.isFlagOn('R9.F1.everActiveGate'))) {
                      stillExists.status.state = 'completed'
                      stillExists.monitorState = 'completed'
                      this.recordTimelineEntry(taskId, 'completed', stillExists.status.currentAction)
                      this.logStateFlip({
                        taskKey: taskId,
                        toolType: stillExists.toolType,
                        fromState: 'validating',
                        toState: 'completed',
                        trigger: 'completion_confirmation',
                        reason: `confirmed completionScore=${secondaryReScore.toFixed(2)} after double-confirmation`,
                        everActive: stillExists.everActive === true,
                        ts: Date.now()
                      })
                      this.emit('task-status-changed', stillExists)
                      this.completeTask(taskId, 'completed')
                    }
                    // If secondary fails, cancel silently (avoid false positive)
                  }
                  if (this.confirmationTimers.get(taskId)?.timer === secondaryTimer) {
                    this.confirmationTimers.delete(taskId)
                  }
                }, secondaryWindowMs)
                // Update timer to secondary (track its own 5s window for accurate remaining-time).
                this.confirmationTimers.set(taskId, {
                  timer: secondaryTimer,
                  pid: expectedPid,
                  startTime: expectedStartTime,
                  startedAtMonotonic: performance.now(),
                  windowMs: secondaryWindowMs
                })
              } else {
                // Primary re-score dropped below threshold, cancel
                if (this.confirmationTimers.get(taskId)?.timer === timer) {
                  this.confirmationTimers.delete(taskId)
                }
              }
            } else {
              if (this.confirmationTimers.get(taskId)?.timer === timer) {
                this.confirmationTimers.delete(taskId)
              }
            }
          }, confirmMs)
          this.confirmationTimers.set(taskId, {
            timer,
            pid: expectedPid,
            startTime: expectedStartTime,
            startedAtMonotonic: performance.now(),
            windowMs: confirmMs
          })
        }
      } else {
        // If score drops below threshold during confirmation, cancel
        this.cancelConfirmation(taskId)
      }

      if (task.detectionSignals) {
        task.detectionSignals.inConfirmationWindow = this.confirmationTimers.has(taskId)
        task.detectionSignals.confirmationRemainingMs = this._getConfirmationRemaining(taskId)
      }

      // Determine new state (traditional)
      const prevState = task.status.state
      const rawState = hasStrongActiveEvidence
        // Debounce both layers from the same raw observation. Using the already-debounced monitor
        // state leaves task=idle one cycle behind monitor=coding, which invariant I6 rolls back forever.
        ? taskStateForMonitorState(rawMonitorState)
        : this.determineState(task, completionScore)
      let newState = this.stabilizeTaskState(taskId, prevState, rawState, now)

      // source: 01-spec §3.2 — never let the traditional path flip a never-active task to
      // completed (defense in depth alongside the confirmation-window gate).
      if (newState === 'completed' && shouldSuppressCompletion(task, this.isFlagOn('R9.F1.everActiveGate'))) {
        newState = prevState === 'completed' ? 'idle' : prevState
      }

      // Update phase and progress estimate
      const progressEstimate = this.estimateProgress(task)
      if (progressEstimate.phase && progressEstimate.phaseLabel) {
        task.status.phase = progressEstimate.phase
        task.status.phaseLabel = progressEstimate.phaseLabel
      } else {
        delete task.status.phase
        delete task.status.phaseLabel
      }
      task.status.progressEstimate = progressEstimate

      if (newState !== prevState || task.monitorState !== prevMonitorState) {
        // source: 01-spec §3.7 — enforce hard invariants on the candidate flip; on violation degrade
        // to unknown (rollback to last stable snapshot) + record INVARIANT_VIOLATION.
        const violation = enforceInvariants({
          task,
          candidateState: newState,
          candidateMonitorState: task.monitorState ?? 'idle',
          progress: progressEstimate.percentage,
          trigger: task.status.currentAction || `state:${newState}`,
          now,
          lastStable: this._lastStableSnapshot.get(taskId),
          enabled: this.isFlagOn('R9.F1.everActiveGate')
        })
        if (violation) {
          this.logStateFlip({
            taskKey: taskId,
            toolType: task.toolType,
            fromState: prevState,
            toState: task.status.state,
            trigger: 'invariant_violation',
            reason: `INVARIANT_VIOLATION ${violation.rule}: ${violation.detail}; rolled back to ${violation.rolledBackTo}`,
            everActive: task.everActive === true,
            ts: now
          })
          this.emit('task-status-changed', task)
        } else {
          task.status.state = newState
          this.recordTimelineEntry(taskId, newState, task.status.currentAction)
          if (newState !== prevState) {
            this.logStateFlip({
              taskKey: taskId,
              toolType: task.toolType,
              fromState: prevState,
              toState: newState,
              trigger: activeIndicators[0] ?? 'cpu/title',
              reason: `score=${completionScore.toFixed(2)} monitor=${task.monitorState ?? 'idle'}`,
              everActive: task.everActive === true,
              ts: now
            })
          }
          this.emit('task-status-changed', task)

          if (newState === 'completed' || newState === 'error') {
            this.cancelConfirmation(taskId)
            this.clearStateDebounce(taskId)
            this.completeTask(taskId, newState === 'error' ? 'error' : 'completed')
          }
        }
      }

      // source: 01-spec §3.7 — remember the last stable (non-violating) snapshot for rollback.
      if (task.status.state !== 'error' && (!task.invariantViolations || task.invariantViolations.length === 0 ||
        task.invariantViolations[task.invariantViolations.length - 1].detectedAt !== now)) {
        this._lastStableSnapshot.set(taskId, {
          state: task.status.state,
          monitorState: task.monitorState,
          progress: task.status.progressEstimate?.percentage ?? 0
        })
      }

      // Mirror the same strong evidence used by the working-state classifier into the monotonic
      // activity clock. CPU-only observations cannot keep a stale session artificially active.
      if (hasStrongActiveEvidence) {
        this._lastActivityMonotonic.set(taskId, performance.now())
      } else if (!this._lastActivityMonotonic.has(taskId)) {
        this._lastActivityMonotonic.set(taskId, task.startMonotonic ?? performance.now())
      }
    }
  }

  /** Re-compute completion score for a task (used during confirmation window) */
  private async _recomputeCompletionScore(taskId: string, currentTask: AITask): Promise<number> {
    const { isComplete, isError, hasPrompt } = await this.detectWindowTitlePattern(currentTask)
    if (isError) return 0 // Error detected, not a completion

    const recentCpuSlice = currentTask.metrics.cpuHistory.slice(-5)
    const processCpu = recentCpuSlice[recentCpuSlice.length - 1] ?? 0
    return collectDetectionSignals({
      task: currentTask,
      processCpu,
      isComplete,
      hasPrompt,
      childProcessExited: this.hasRecentChildProcessExit(taskId),
      now: Date.now(),
      config: this.config,
      toolConfig: this.toolConfigs.get(currentTask.toolType),
      cliParse: this.getCliParseSignal(currentTask)
    }).completionScore
  }

  /** Cancel a pending confirmation timer */
  private isConfirmationCurrent(
    taskId: string,
    timer: NodeJS.Timeout,
    pid: number,
    startTime: number
  ): boolean {
    const task = this.tasks.get(taskId)
    const active = this.confirmationTimers.get(taskId)
    return Boolean(
      task
      && active
      && active.timer === timer
      && active.pid === pid
      && active.startTime === startTime
      && task.pid === pid
      && task.startTime === startTime
    )
  }

  private cancelConfirmation(taskId: string): void {
    const timer = this.confirmationTimers.get(taskId)
    if (timer) {
      clearTimeout(timer.timer)
      this.confirmationTimers.delete(taskId)
    }
  }

  private clearStateDebounce(taskId: string): void {
    this._taskStateDebounce.delete(taskId)
    this._monitorStateDebounce.delete(taskId)
  }

  private stabilizeTaskState(taskId: string, previousState: AITaskState, candidateState: AITaskState, now: number): AITaskState {
    const decision = stabilizeStateTransition({
      previousState,
      candidateState,
      now,
      pending: this._taskStateDebounce.get(taskId),
      windowMs: STATE_FLIP_DEBOUNCE_MS,
      minObservations: STATE_FLIP_MIN_OBSERVATIONS,
      immediateStates: IMMEDIATE_TASK_STATES
    })
    if (decision.pending) {
      this._taskStateDebounce.set(taskId, decision.pending)
    } else {
      this._taskStateDebounce.delete(taskId)
    }
    return decision.state
  }

  private stabilizeMonitorState(taskId: string, previousState: AIMonitorState, candidateState: AIMonitorState, now: number): AIMonitorState {
    const decision = stabilizeStateTransition({
      previousState,
      candidateState,
      now,
      pending: this._monitorStateDebounce.get(taskId),
      windowMs: STATE_FLIP_DEBOUNCE_MS,
      minObservations: STATE_FLIP_MIN_OBSERVATIONS,
      immediateStates: IMMEDIATE_MONITOR_STATES
    })
    if (decision.pending) {
      this._monitorStateDebounce.set(taskId, decision.pending)
    } else {
      this._monitorStateDebounce.delete(taskId)
    }
    return decision.state
  }

  /** Determine the 12-state monitor state */
  private determineMonitorState(
    task: AITask,
    isComplete: boolean,
    hasPrompt: boolean,
    activity: {
      hasStrongActiveEvidence: boolean
      activePhase?: 'thinking' | 'working' | 'validating'
    }
  ): AIMonitorState {
    const action = task.status.currentAction || ''
    return deriveMonitorState({
      task,
      isComplete,
      hasPrompt,
      isError: ERROR_PATTERNS.some(p => p.test(action)),
      isCompilingAction: activity.hasStrongActiveEvidence && COMPILE_PATTERNS.test(action),
      hasStrongActiveEvidence: activity.hasStrongActiveEvidence,
      activePhase: activity.activePhase
    })
  }

  async detectWindowTitlePattern(task: AITask): Promise<{ isComplete: boolean; isError: boolean; hasPrompt: boolean }> {
    if (!task.windowHwnd) {
      return { isComplete: false, isError: false, hasPrompt: false }
    }

    // 验证 hwnd 防止命令注入
    if (!validateHwnd(task.windowHwnd)) {
      console.warn(`Invalid hwnd for detectWindowTitlePattern: ${task.windowHwnd}`)
      return { isComplete: false, isError: false, hasPrompt: false }
    }

    // WindowManager already obtains all titles in one bounded OS snapshot. Reusing that snapshot
    // removes the former N× PowerShell Add-Type/user32 call from every AI refresh cycle.
    const title = this._windowTitlesByHwnd.get(task.windowHwnd)?.trim() ?? ''
    if (!title) {
      return { isComplete: false, isError: false, hasPrompt: false }
    }

    // Check tool-specific keywords if available
    const toolConfig = this.toolConfigs.get(task.toolType)
    // source: 01-spec §3.3 — strict patterns (anchored Ready, bare '>' demoted to prompt) by default.
    const strictPatternsOn = this.isFlagOn('R9.F1.strictPatterns')
    let isComplete = this.completionPatternSet().some(p => p.test(title))
    let isError = ERROR_PATTERNS.some(p => p.test(title))
    let hasPrompt = this.promptPatternSet().some(p => p.test(title))

    if (toolConfig) {
      // source: 01-spec §3.3 — the broad completionKeywords substring fallback (e.g. a title merely
      // CONTAINING 'Done'/'Complete'/'Finished'/'Ready') re-introduces the idle-banner false-complete
      // that the strict pattern set was added to eliminate. When strictPatterns is ON, the strict
      // pattern set is the SINGLE source of isComplete on the title path; the broad keyword fallback
      // applies only when strictPatterns is OFF (preserves R8 behaviour). errorKeywords/promptPatterns
      // are unchanged.
      if (!isComplete && !strictPatternsOn) {
        isComplete = toolConfig.completionKeywords.some(kw => title.includes(kw))
      }
      if (!isError) {
        isError = toolConfig.errorKeywords.some(kw => title.includes(kw))
      }
      if (!hasPrompt) {
        hasPrompt = toolConfig.promptPatterns.some(p => {
          try {
            return new RegExp(p).test(title)
          } catch {
            return false
          }
        })
      }
    }

    return { isComplete, isError, hasPrompt }
  }

  private determineState(task: AITask, completionScore: number): AITaskState {
    const decision = deriveTaskState({
      task,
      completionScore,
      config: this.config
    })

    if (decision.markActivity) {
      task.status.lastActivity = Date.now()
    }

    return decision.state
  }

  /** Record a state transition in the task's timeline */
  private recordTimelineEntry(taskId: string, status: AITaskState, detail?: string, monitorState?: AIMonitorState): void {
    if (!this.timelines.has(taskId)) {
      this.timelines.set(taskId, [])
    }
    const timeline = this.timelines.get(taskId)!
    const now = Date.now()

    // Update duration of the previous entry
    if (timeline.length > 0) {
      const prev = timeline[timeline.length - 1]
      prev.duration = (now - new Date(prev.timestamp).getTime()) / 1000
    }

    timeline.push({
      timestamp: new Date(now).toISOString(),
      status,
      monitorState: monitorState ?? this.tasks.get(taskId)?.monitorState,
      duration: 0,
      detail
    })

    // Keep only last 200 entries to bound memory
    if (timeline.length > 200) {
      this.timelines.set(taskId, timeline.slice(-200))
    }
  }

  /** Get the progress timeline for a task */
  getTimeline(taskId: string): TimelineEntry[] {
    return this.timelines.get(taskId) ?? []
  }

  getStateHistory(taskKey: string, limit = 30): StateTransition[] {
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200)
    const task = this.tasks.get(taskKey)
    return this.getTimeline(taskKey).slice(-safeLimit).map(entry => ({
      ...entry,
      taskKey,
      monitorState: entry.monitorState ?? task?.monitorState
    }))
  }

  private appendHistory(entry: AITaskHistory): void {
    this.history.push(entry)
    const evicted = this.history.splice(0, Math.max(0, this.history.length - AI_TASK_HISTORY_LIMIT))
    for (const removed of evicted) {
      if (
        !this.tasks.has(removed.id)
        && !this.history.some(candidate => candidate.id === removed.id)
      ) this.timelines.delete(removed.id)
      const report = this.oracleConfidenceReports.get(removed.id)
      if (!report) continue
      for (const [key, candidate] of this.oracleConfidenceReports) {
        if (candidate === report) this.oracleConfidenceReports.delete(key)
      }
    }
  }

  private trimOracleConfidenceReports(): void {
    while (this.oracleConfidenceReports.size > ORACLE_CONFIDENCE_REPORT_LIMIT) {
      const oldestKey = this.oracleConfidenceReports.keys().next().value
      if (oldestKey === undefined) break
      this.oracleConfidenceReports.delete(oldestKey)
    }
  }

  recordCompletionOracleEvent(event: AICompletionOracleEvent): AICompletionOracleRecord | null {
    const alias = event.alias.trim()
    const completedAt = Math.trunc(event.completedAt)
    const hookEventName = event.hookEventName.trim()
    if (!alias || !Number.isFinite(completedAt) || completedAt <= 0 || !hookEventName) {
      return null
    }

    const stableKey = [alias, event.taskKey ?? event.sessionId ?? 'event', completedAt, hookEventName]
      .map(value => encodeURIComponent(String(value)))
      .join(':')
    const historyId = `oracle:${stableKey}`
    const existingReport = this.oracleConfidenceReports.get(historyId)
    const existingHistory = this.history.find(entry => entry.id === historyId)
    if (existingReport && existingHistory) {
      return { history: existingHistory, confidenceReport: existingReport }
    }

    const now = Date.now()
    const signalContributions: SignalContribution[] = [
      {
        name: 'terminal_keywords',
        result: {
          name: 'terminal_keywords',
          kind: 'event',
          raw: hookEventName,
          normalized: 1,
          confidence: 1,
          triggeredAt: completedAt,
          reason: `Claude Code hook ${hookEventName} reported response completion`
        },
        weight: 0.34,
        weightedContribution: 0.34
      },
      {
        name: 'child_process_exit',
        result: {
          name: 'child_process_exit',
          kind: 'event',
          raw: event.source,
          normalized: 1,
          confidence: 1,
          triggeredAt: completedAt,
          reason: 'Claude Code emitted a real completion hook for this session'
        },
        weight: 0.33,
        weightedContribution: 0.33
      },
      {
        name: 'time_threshold',
        result: {
          name: 'time_threshold',
          kind: 'event',
          raw: completedAt,
          normalized: 1,
          confidence: 1,
          triggeredAt: completedAt,
          reason: 'Completion timestamp came from the hook payload, not a synthesized timer'
        },
        weight: 0.33,
        weightedContribution: 0.33
      }
    ]

    const task: AITask = {
      id: historyId,
      toolType: 'claude-code',
      pid: 0,
      startTime: completedAt,
      endTime: completedAt,
      alias,
      status: {
        state: 'completed',
        lastActivity: completedAt,
        currentAction: `Claude hook ${hookEventName}`,
        phase: 'completed',
        phaseLabel: PHASE_LABELS.completed,
        progressEstimate: {
          percentage: 100,
          phase: 'completed',
          phaseLabel: PHASE_LABELS.completed,
          elapsed: 0,
          confidence: 1
        }
      },
      monitorState: 'completed',
      metrics: {
        cpuHistory: [],
        outputLineCount: 0,
        lastOutputTime: completedAt,
        idleDuration: 0,
        outputRate: 0
      },
      detectionSignals: {
        completionScore: 1,
        phaseConfidence: 1,
        activeIndicators: signalContributions.map(signal => signal.name),
        signalContributions,
        inConfirmationWindow: false
      }
    }

    const confidenceReport = buildConfidenceReport({
      task,
      taskKey: historyId,
      threshold: this.config.completionThreshold,
      phaseConfidence: 1,
      inConfirmationWindow: false,
      signalContributions,
      completionScore: 1,
      updatedAt: now
    })

    const historyEntry: AITaskHistory = {
      id: historyId,
      completionEventId: notificationEventId(JSON.stringify(['ai-task-oracle-completion', historyId])),
      toolType: 'claude-code',
      startTime: completedAt,
      endTime: completedAt,
      duration: 0,
      status: 'completed',
      summary: `Claude Code hook ${hookEventName} from ${event.source}`,
      taskAlias: alias
    }

    this.appendHistory(historyEntry)

    this.oracleConfidenceReports.set(historyId, confidenceReport)
    if (event.sessionId) this.oracleConfidenceReports.set(`oracle:${event.sessionId}`, confidenceReport)
    if (event.taskKey) this.oracleConfidenceReports.set(`oracle:${event.taskKey}`, confidenceReport)
    this.trimOracleConfidenceReports()
    this.recordTimelineEntry(historyId, 'completed', historyEntry.summary, 'completed')
    this.emit('task-completed', historyEntry, alias)

    return { history: historyEntry, confidenceReport }
  }

  applyProgressProbeStateForTests(input: {
    detail?: string
    finalizeAfterMs?: number
    monitorState: AIMonitorState
    taskId: string
  }): AITask | null {
    const task = this.tasks.get(input.taskId)
    if (!task) return null

    const now = Date.now()
    const phase = phaseForMonitorState(input.monitorState)
    const state = taskStateForMonitorState(input.monitorState)
    const idleBackoffMs = Math.max(this.config.idleThresholdMs + 1000, 31000)

    task.monitorState = input.monitorState
    task.status.state = state
    task.status.phase = phase
    task.status.phaseLabel = PHASE_LABELS[phase]
    task.status.currentAction = input.detail ?? input.monitorState
    task.status.lastActivity = input.monitorState === 'idle' ? now - idleBackoffMs : now
    task.metrics.cpuHistory = cpuHistoryForMonitorState(input.monitorState)
    task.metrics.idleDuration = now - task.status.lastActivity
    task.metrics.outputRate = input.monitorState === 'coding' || input.monitorState === 'compiling' ? 768 : 0
    task.status.progressEstimate = {
      percentage: progressPercentageForMonitorState(input.monitorState),
      phase,
      phaseLabel: PHASE_LABELS[phase],
      elapsed: Math.max(0, now - task.startTime),
      estimatedRemaining: input.monitorState === 'coding' ? 20_000 : undefined,
      confidence: 0.99
    }
    task.detectionSignals = {
      completionScore: input.monitorState === 'completed' ? 1 : 0,
      phaseConfidence: 0.99,
      activeIndicators: [input.monitorState],
      inConfirmationWindow: false
    }

    this.recordTimelineEntry(input.taskId, state, input.detail ?? input.monitorState, input.monitorState)
    this.emit('task-status-changed', task)

    if (input.monitorState === 'completed' && input.finalizeAfterMs !== undefined) {
      const delay = Math.min(Math.max(Math.trunc(input.finalizeAfterMs), 0), 5000)
      setTimeout(() => {
        this.completeTask(input.taskId, 'completed')
      }, delay)
    }

    return task
  }

  getConfidenceReport(taskKey: string): ConfidenceReport | null {
    const task = this.tasks.get(taskKey)
    if (!task) return this.oracleConfidenceReports.get(taskKey) ?? null

    const signals = task.detectionSignals
    const completionScore = signals?.completionScore ?? 0

    if (signals?.signalContributions) {
      return buildConfidenceReport({
        task,
        taskKey,
        threshold: this.config.completionThreshold,
        phaseConfidence: signals.phaseConfidence,
        inConfirmationWindow: signals.inConfirmationWindow ?? this.confirmationTimers.has(taskKey),
        confirmationRemainingMs: signals.confirmationRemainingMs ?? this._getConfirmationRemaining(taskKey),
        signalContributions: signals.signalContributions,
        completionScore,
        updatedAt: Date.now()
      })
    }

    const activeIndicators = signals?.activeIndicators ?? []
    const narrative = activeIndicators.length > 0
      ? `${activeIndicators.join(', ')} => ${Math.round(completionScore * 100)}%`
      : `no active completion indicators => ${Math.round(completionScore * 100)}%`

    return {
      taskKey,
      taskId: task.id,
      toolType: task.toolType,
      state: task.status.state,
      monitorState: task.monitorState,
      completionScore,
      threshold: this.config.completionThreshold,
      phaseConfidence: signals?.phaseConfidence ?? 0,
      activeIndicators,
      inConfirmationWindow: signals?.inConfirmationWindow ?? this.confirmationTimers.has(taskKey),
      confirmationRemainingMs: signals?.confirmationRemainingMs ?? this._getConfirmationRemaining(taskKey),
      updatedAt: Date.now(),
      narrative
    }
  }

  getToolProfile(toolType: AIToolType): ToolProfile | null {
    const config = this.getToolDetectionConfig(toolType)
    if (!config) return null

    return {
      ...config,
      signalWeights: {
        cliParse: CLI_PARSE_SIGNAL_WEIGHT,
        terminalKeywords: this.config.outputPatternWeight,
        cpuIdle: this.config.cpuIdleWeight,
        lowOutputRate: this.config.cursorWaitWeight,
        promptDetected: this.config.promptDetectionWeight,
        childProcessExit: this.config.childProcessWeight,
        timeThreshold: this.config.timeThresholdWeight
      },
      minHoldMs: {
        validating: config.confirmationWindowMs,
        idle: 30000
      }
    }
  }

  setToolProfile(toolType: AIToolType, profile: Partial<ToolProfile>): boolean {
    if (!this.toolConfigs.has(toolType)) {
      return false
    }

    const { signalWeights, minHoldMs: _minHoldMs, ...detectionConfig } = profile

    if (signalWeights) {
      this.config = {
        ...this.config,
        outputPatternWeight: signalWeights.terminalKeywords ?? this.config.outputPatternWeight,
        cpuIdleWeight: signalWeights.cpuIdle ?? this.config.cpuIdleWeight,
        cursorWaitWeight: signalWeights.lowOutputRate ?? this.config.cursorWaitWeight,
        promptDetectionWeight: signalWeights.promptDetected ?? this.config.promptDetectionWeight,
        childProcessWeight: signalWeights.childProcessExit ?? this.config.childProcessWeight,
        timeThresholdWeight: signalWeights.timeThreshold ?? this.config.timeThresholdWeight
      }
    }

    this.setToolDetectionConfig(toolType, detectionConfig)
    return true
  }

  calibrateToolProfile(toolType: AIToolType, sample: CalibrationSample): CalibrationResult {
    const currentProfile = this.getToolProfile(toolType)
    if (!currentProfile || toolType === 'other') {
      return {
        accepted: false,
        toolType,
        sampleCount: 0,
        updated: false,
        weights: this.getToolProfile('codex')?.signalWeights ?? {
          cliParse: CLI_PARSE_SIGNAL_WEIGHT,
          terminalKeywords: this.config.outputPatternWeight,
          cpuIdle: this.config.cpuIdleWeight,
          lowOutputRate: this.config.cursorWaitWeight,
          promptDetected: this.config.promptDetectionWeight,
          childProcessExit: this.config.childProcessWeight,
          timeThreshold: this.config.timeThresholdWeight
        },
        reason: 'PROFILE_NOT_FOUND'
      }
    }

    const normalizedSample: CalibrationSample = {
      ...sample,
      toolType,
      capturedAt: Number.isFinite(sample.capturedAt) ? sample.capturedAt : Date.now(),
      signals: { ...sample.signals }
    }
    const samples = this.calibrationStore.append(normalizedSample)

    if (samples.length < 10) {
      return {
        accepted: true,
        toolType,
        sampleCount: samples.length,
        updated: false,
        weights: currentProfile.signalWeights,
        reason: `CALIBRATION_INSUFFICIENT:${samples.length}/10`
      }
    }

    const weights = rebalanceWeightsFromCalibration(currentProfile.signalWeights, samples)
    this.setToolProfile(toolType, { signalWeights: weights })
    return {
      accepted: true,
      toolType,
      sampleCount: samples.length,
      updated: true,
      weights
    }
  }

  private detectAIToolType(processName: string, command: string): AIToolType {
    const executableName = processName.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
    if (isVersionedCodexNativeExecutable(executableName)) return 'codex'

    for (const [toolType, signatures] of Object.entries(AI_TOOL_SIGNATURES)) {
      if (toolType === 'other') continue

      // Check process patterns
      const nameMatch = signatures.processPatterns.some(
        pattern => executableName === pattern.toLowerCase()
      )
      if (!nameMatch) continue

      // If commandPatterns is empty, match on processName alone (e.g., Cursor)
      if (signatures.commandPatterns.length === 0) {
        return toolType as AIToolType
      }

      // Check command patterns
      if (signatures.commandPatterns.some(pattern => pattern.test(command))) {
        return toolType as AIToolType
      }
    }

    return 'other'
  }

  private completeTask(taskId: string, status: 'completed' | 'error' | 'cancelled', termination?: TerminationClassification): void {
    const task = this.tasks.get(taskId)
    if (!task) return

    // Cancel any pending confirmation
    this.cancelConfirmation(taskId)

    // Clear auto-named PID tracking
    this.aliasManager.clearAutoNamedPid(task.pid)

    // Clean up per-task tracking data
    this._prevChildPids.delete(taskId)
    this._canonicalProcessPids.delete(taskId)
    this._canonicalWindowOwnerPids.delete(taskId)
    this._childProcessEvidence.delete(taskId)
    this._missingProcessEvidence.delete(taskId)
    this._cliParseSignals.delete(taskId)
    this._cliParseSignals.delete(String(task.pid))
    if (task.managedSessionId) this._cliParseSignals.delete(task.managedSessionId)
    this._contentSignals.delete(taskId)
    this._contentSignalMonotonic.delete(taskId)
    this._contentReadMonotonic.delete(taskId)
    this._contentTailFingerprints.delete(taskId)
    this._codexActiveMarkerFingerprints.delete(taskId)
    this._codexActiveMarkerSemanticWindows.delete(taskId)
    this._codexWindowTitleSpinnerFrames.delete(taskId)
    this._consoleTitlesByTaskId.delete(taskId)
    this._lastStableSnapshot.delete(taskId)
    this._lastActivityMonotonic.delete(taskId)
    if (task.alias) this._cliParseSignals.delete(task.alias)

    const shouldEmitTerminalError = status === 'error' && task.status.state !== 'error'
    const terminalState: AITaskState = status === 'error'
      ? 'error'
      : status === 'cancelled'
        ? 'idle'
        : 'completed'
    const terminalMonitorState: AIMonitorState = status === 'error'
      ? 'error'
      : status === 'cancelled'
        ? 'idle'
        : 'completed'

    task.endTime = Date.now()
    task.status.state = terminalState
    task.monitorState = terminalMonitorState

    if (shouldEmitTerminalError) {
      this.emit('task-status-changed', task)
    }

    // source: 01-spec §3.6 — derive a termination reason when one was not supplied (e.g. inline
    // completed/error finalize) so every history record carries a reason + evidence.
    const terminationReason = termination?.reason ?? (
      status === 'completed' ? 'completed' : status === 'error' ? 'error' : 'unknown'
    )
    const historyEntry: AITaskHistory = {
      id: task.id,
      completionEventId: notificationEventId(JSON.stringify([
        'ai-task-completion',
        task.id,
        task.startTime,
        task.endTime,
        status,
        terminationReason
      ])),
      toolType: task.toolType,
      projectId: task.projectId,
      startTime: task.startTime,
      endTime: task.endTime,
      duration: task.endTime - task.startTime,
      status,
      taskAlias: task.alias,
      windowHwnd: task.windowHwnd,
      terminationReason,
      terminationEvidence: termination?.evidence ?? task.status.currentAction ?? undefined
    }

    this.appendHistory(historyEntry)
    const taskAlias = historyEntry.taskAlias
    const taskWindowHwnd = historyEntry.windowHwnd
    // Finalize timeline last entry duration
    const timeline = this.timelines.get(taskId)
    if (timeline && timeline.length > 0) {
      const last = timeline[timeline.length - 1]
      last.duration = (Date.now() - new Date(last.timestamp).getTime()) / 1000
    }
    this.tasks.delete(taskId)
    // Keep timeline for a while (cleaned up in cleanup())
    this.emit('task-completed', historyEntry, taskAlias, taskWindowHwnd)
  }

  getAllTasks(): AITask[] {
    return Array.from(this.tasks.values())
  }

  getActiveTasks(): AITask[] {
    return this.getAllTasks().filter(isAIWorkingTask)
  }

  getTaskById(taskId: string): AITask | undefined {
    return this.tasks.get(taskId)
  }

  restoreNotificationCompletion(entry: AITaskHistory & { notificationEventId: string }): void {
    if (!this.history.some(item => item.notificationEventId === entry.notificationEventId)) {
      this.appendHistory(entry)
    }
  }

  getHistory(limit?: number): AITaskHistory[] {
    const sorted = [...this.history].sort((a, b) =>
      b.startTime - a.startTime
    )
    return limit ? sorted.slice(0, limit) : sorted
  }

  getStatistics(): AITaskStatistics {
    const current = this.getAllTasks()
    const workingTasks = current.filter(isAIWorkingTask).length
    const completedTasks = this.history.filter(h => h.status === 'completed').length
    const errorTasks = this.history.filter(h => h.status === 'error').length
    const totalDuration = this.history.reduce((sum, h) => sum + h.duration, 0)
    const currentCpu = current.reduce((sum, task) => (
      sum + (task.metrics.currentCpu ?? task.metrics.cpuHistory.at(-1) ?? 0)
    ), 0)
    const memorySamples = current
      .map(task => task.metrics.currentMemoryMB)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    const currentMemoryMB = memorySamples.reduce((sum, value) => sum + value, 0)

    const byTool: Record<AIToolType, number> = {
      'codex': 0,
      'claude-code': 0,
      'gemini-cli': 0,
      'antigravity': 0,
      'cursor': 0,
      'opencode': 0,
      'aider': 0,
      'windsurf': 0,
      'continue-dev': 0,
      'cline': 0,
      'other': 0
    }

    for (const task of this.history) {
      byTool[task.toolType]++
    }
    for (const task of current) {
      byTool[task.toolType]++
    }

    return {
      totalTasks: current.length + this.history.length,
      currentTasks: current.length,
      workingTasks,
      idleTasks: current.length - workingTasks,
      historyTasks: this.history.length,
      completedTasks,
      errorTasks,
      avgDuration: this.history.length > 0 ? totalDuration / this.history.length : 0,
      currentCpu,
      averageCpu: current.length > 0 ? currentCpu / current.length : 0,
      currentMemoryMB,
      averageMemoryMB: memorySamples.length > 0 ? currentMemoryMB / memorySamples.length : 0,
      byTool
    }
  }

  // ==================== Phase Detection ====================

  detectPhase(task: AITask): PhaseSignals | null {
    const state = task.monitorState
    if (state === 'idle' || state === 'receiving-input' || state === 'waiting-input'
      || state === 'awaiting-human' || state === 'stuck') return null

    const cliSignal = this.getCliParseSignal(task)
    const confidence = cliSignal?.confidence ?? 0.85
    const indicators = [cliSignal ? 'cli_parse' : `monitor_state:${state ?? 'unknown'}`]
    switch (state) {
      case 'thinking':
        return { phase: 'thinking', confidence, indicators }
      case 'coding':
        return { phase: 'coding', confidence, indicators }
      case 'compiling':
      case 'validating':
        return { phase: 'validating', confidence, indicators }
      case 'completed':
        return { phase: 'completed', confidence, indicators }
      case 'error':
        return { phase: 'error', confidence, indicators }
      case 'initializing':
        return { phase: 'initializing', confidence, indicators }
      case undefined:
        return Date.now() - task.startTime < 10_000
          ? { phase: 'initializing', confidence: 0.9, indicators: ['process_young'] }
          : null
    }
  }

  estimateProgress(task: AITask): ProgressEstimate {
    const phaseSignals = this.detectPhase(task)
    const elapsed = Date.now() - task.startTime

    if (!phaseSignals) {
      return {
        percentage: 0,
        basis: 'none',
        elapsed,
        estimatedRemaining: undefined,
        confidence: 0
      }
    }

    // source: 01-spec §3.7 (I2) — an idle task MUST report 0% progress.
    const resolvesIdle = task.monitorState === 'idle' ||
      (task.metrics.idleDuration >= 30000 && phaseSignals.phase !== 'completed' && phaseSignals.phase !== 'error')
    if (resolvesIdle) {
      return {
        percentage: 0,
        basis: 'none',
        phase: phaseSignals.phase,
        phaseLabel: PHASE_LABELS[phaseSignals.phase],
        elapsed,
        estimatedRemaining: undefined,
        confidence: phaseSignals.confidence,
      }
    }

    const cliSignal = this.getCliParseSignal(task)
    const completed = phaseSignals.phase === 'completed'
    const explicitProgress = cliSignal?.progress !== null
      && cliSignal?.progress !== undefined
      && (cliSignal.eventType === 'progress' || cliSignal.eventType === 'progress_pct')
    const percentage = completed
      ? 100
      : explicitProgress
        ? Math.min(99, Math.round(cliSignal.progress! * 100))
        : 0

    return {
      percentage,
      basis: completed ? 'terminal-state' : explicitProgress ? 'explicit' : 'none',
      phase: phaseSignals.phase,
      phaseLabel: PHASE_LABELS[phaseSignals.phase],
      elapsed,
      estimatedRemaining: undefined,
      confidence: explicitProgress ? cliSignal.confidence : phaseSignals.confidence,
    }
  }

  getProgress(taskId: string): ProgressEstimate | null {
    const task = this.tasks.get(taskId)
    if (!task) return null
    return this.estimateProgress(task)
  }

  cleanup(): void {
    this.stopTracking()
    if (this._cliEventUnsubscribe) {
      this._cliEventUnsubscribe()
      this._cliEventUnsubscribe = null
    }
    // Clear all confirmation timers
    for (const [, ct] of this.confirmationTimers) {
      clearTimeout(ct.timer)
    }
    this.confirmationTimers.clear()
    this.tasks.clear()
    this.history = []
    this.oracleConfidenceReports.clear()
    this.timelines.clear()
    this._prevChildPids.clear()
    this._canonicalProcessPids.clear()
    this._canonicalWindowOwnerPids.clear()
    this._childProcessEvidence.clear()
    this._missingProcessEvidence.clear()
    this._cliParseSignals.clear()
    this._windowTitlesByHwnd.clear()
    this._terminalWindowTitlesByHwnd.clear()
    this._terminalWindowOwnerPidsByHwnd.clear()
    this._consoleTitlesByTaskId.clear()
    this._contentSignals.clear()
    this._contentSignalMonotonic.clear()
    this._contentReadMonotonic.clear()
    this._contentTailFingerprints.clear()
    this._codexActiveMarkerFingerprints.clear()
    this._codexActiveMarkerSemanticWindows.clear()
    this._codexWindowTitleSpinnerFrames.clear()
    this._scanForAITasksInFlight = null
    this._statusRefreshInFlight = null
    this._refreshCycleCount = 0
    this.sessionHintProvider = null
    this.sessionHintFailureLogged = false
    this.removeAllListeners()
  }
}
