import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, release, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { AITask, AIToolType } from '@shared/types-extended'
import { redactLogText } from '@shared/utils/logRedactor'
import { CLIOutputParser } from '../cli-parser'
import { buildContentSignal, contentIndicatesProgress, hasSpinner, stripControlSequences } from '../detection/ContentSignal'
import { completionPatterns } from '../detection/CompletionPatterns'
import { shouldSuppressCompletion, updateEverActive } from '../detection/EverActiveGate'
import { classifyTerminationErrorKind, type TerminationErrorKind } from '../detection/TerminationClassifier'
import { loadConsoleNative } from '../console-bridge/consoleNative'
import type { LoadedNative, NativeReadResult } from '../console-bridge/consoleNative'
import { ExternalTerminalLauncher } from './ExternalTerminalLauncher'
import { SystemProcessScanner } from '../SystemProcessScanner'
import {
  cleanupMarkedCmdShell,
  cleanupProcessTree,
  delay,
  isVisibleTerminalBenchEnabled,
  LIVE_BENCH_TIMEOUT_MS,
  matchingLiveCliProcessIds,
  monotonicNowMs,
  waitForConsoleText
} from './liveBenchSupport'

// source: 0602/01-spec §8/§9 + completion report §18.4.
//
// This is an opt-in live proof for the remaining real CLI read-tail boundary.
// It launches the actual local CLI binaries through the production wt resolver path, reads their real
// console output through native ConsoleBridge, and can refresh the committed real-cli fixtures.
//
// It deliberately uses `--version`, not a synthetic prompt and not a long agent run:
//   - proves ConsoleBridge can read real claude/gemini/codex/antigravity CLI output through the wt tab shell;
//   - does NOT prove 120s task progress, auth-backed model execution, or request-continue policy.
//
// DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_REAL_CLI_READ_TAIL_BENCH=1 pnpm exec vitest run ...
// DEVHUB_UPDATE_REAL_CLI_FIXTURES=1 also writes src/main/services/detection/fixtures/real-cli/*.txt.

const ENABLED = isVisibleTerminalBenchEnabled('DEVHUB_REAL_CLI_READ_TAIL_BENCH')
const LIVE_EVIDENCE_ENABLED = isVisibleTerminalBenchEnabled('DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH')
const UPDATE_FIXTURES = process.env.DEVHUB_UPDATE_REAL_CLI_FIXTURES === '1'
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures', 'real-cli')
const CLAUDE_BIN = toForwardSlash(process.env.DEVHUB_CLAUDE_BIN?.trim() || 'claude')
const GEMINI_BIN = toForwardSlash(process.env.DEVHUB_GEMINI_BIN?.trim() || 'gemini')
const CODEX_BIN = toForwardSlash(process.env.DEVHUB_CODEX_BIN?.trim() || 'codex')
const ANTIGRAVITY_BIN = toForwardSlash(
  process.env.DEVHUB_ANTIGRAVITY_BIN?.trim() ||
    (process.env.DEVHUB_ANTIGRAVITY_ROOT?.trim()
      ? join(process.env.DEVHUB_ANTIGRAVITY_ROOT.trim(), 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy')
      : 'agy')
)
const R9_AI_LIVE_EVIDENCE_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence'
const LIVE_MATRIX_DURATION_MS = 120_000
const LIVE_MATRIX_POLL_INTERVAL_MS = 1_000
const LIVE_PROGRESS_TIMEOUT_MS = 30_000
const LIVE_READY_TIMEOUT_MS = 20_000
const LIVE_EVIDENCE_TEST_TIMEOUT_MS = 240_000
const LIVE_INJECT_CHAR_DELAY_MS = 25
const LIVE_PROGRESS_EXPECTED_TOKEN = 'DEVHUB_R9_PROGRESS_OK'
const LIVE_PROGRESS_PROMPT = 'First say Starting now. Then use the Bash tool to run exactly node -e "setTimeout(() => 0, 8000)" and wait for it to finish; after it finishes reply with the four segments DEVHUB, R9, PROGRESS, and OK joined by underscores. Do not edit files or start subagents.'
const LIVE_EVIDENCE_DIR = join(
  process.cwd(),
  'artifacts',
  'r9-owner-evidence-submissions',
  'incoming'
)

interface RealCliReadTailCase {
  tool: 'claude' | 'gemini' | 'codex' | 'antigravity'
  bin: string
  args: string[]
  expected: RegExp
  fixtureFile: string
}

type LiveToolName = RealCliReadTailCase['tool']

interface LiveLaunchHandle {
  launchId: string
  tool: LiveToolName
  attachablePid: number
  terminalPid?: number
  auditDir: string
}

interface LiveMatrixRow {
  toolName: LiveToolName
  startedAt: string
  endedAt: string
  durationSeconds: number
  falseCompleteObserved: boolean
  passed: boolean
  attachablePidResolved: boolean
  baselineAttachedReadObserved: boolean
  attachedReadObserved: boolean
  interactiveMarkerObserved: boolean
  sessionAliveForDuration: boolean
  baselineCliProcessIds: number[]
  finalCliProcessIds: number[]
  sameCliProcessAliveForDuration: boolean
  successfulReadCount: number
  readFailureCount: number
  parserErrorCount: number
  strictCompletionMatchCount: number
  suppressedCompletionMatchCount: number
  parserCompletedCount: number
  everActive: boolean
  everActiveReason: string | null
  authErrorObserved: boolean
  errorKinds: TerminationErrorKind[]
  finalExcerpt: string
  redactionCount: number
  error: string | null
}

interface LiveContentProgressObservation {
  toolName: 'claude'
  startedAt: string
  endedAt: string
  contentSignalProgressWithinSeconds: number | null
  expectedOutputTokenWithinSeconds: number | null
  firstProgressWithinSeconds: number | null
  baselineContentProgressObserved: boolean
  contentProgressObserved: boolean
  expectedOutputTokenObserved: boolean
  promptInputEchoExcluded: boolean
  attachedReadObserved: boolean
  readFailureCount: number
  parserErrorCount: number
  authErrorObserved: boolean
  errorKinds: TerminationErrorKind[]
  passed: boolean
  finalExcerpt: string
  redactionCount: number
  error: string | null
}

const REAL_CLI_READ_TAIL_CASES: RealCliReadTailCase[] = [
  {
    tool: 'claude',
    bin: CLAUDE_BIN,
    args: ['--version'],
    expected: /\d+\.\d+\.\d+\s+\(Claude Code\)/i,
    fixtureFile: 'claude-version-readtail.txt'
  },
  {
    tool: 'gemini',
    bin: GEMINI_BIN,
    args: ['--version'],
    // Short version output can share a screen-buffer row with stale cells; assert the real version token.
    expected: /\d+\.\d+\.\d+/,
    fixtureFile: 'gemini-version-readtail.txt'
  },
  {
    tool: 'codex',
    bin: CODEX_BIN,
    args: ['--version'],
    expected: /codex-cli\s+\d+\.\d+\.\d+/i,
    fixtureFile: 'codex-version-readtail.txt'
  },
  {
    tool: 'antigravity',
    bin: ANTIGRAVITY_BIN,
    args: ['--version'],
    expected: /\d+\.\d+\.\d+/,
    fixtureFile: 'antigravity-version-readtail.txt'
  }
]

interface LiveCliCase {
  tool: LiveToolName
  bin: string
  args: string[]
  env?: Record<string, string>
  interactiveMarker: RegExp
}

const LIVE_INTERACTIVE_MARKERS: Record<LiveToolName, RegExp> = {
  claude: /Claude Code/i,
  gemini: /Gemini CLI/i,
  codex: /(?:OpenAI\s+)?Codex/i,
  antigravity: /Antigravity CLI[\s\S]*\n>\s*\n/i
}

const LIVE_CLI_CASES: readonly LiveCliCase[] = REAL_CLI_READ_TAIL_CASES.map(cliCase => ({
  tool: cliCase.tool,
  bin: cliCase.bin,
  args: [],
  interactiveMarker: LIVE_INTERACTIVE_MARKERS[cliCase.tool]
}))

function toForwardSlash(value: string): string {
  return value.replace(/\\/g, '/')
}

function timestampForFile(value = new Date()): string {
  return value.toISOString().replace(/[:.]/g, '-')
}

function toolTypeFor(tool: LiveToolName): AIToolType {
  if (tool === 'claude') return 'claude-code'
  if (tool === 'gemini') return 'gemini-cli'
  return tool
}

function makeLiveTask(tool: LiveToolName, pid: number, startedAt: number): AITask {
  return {
    id: `r9-live-evidence-${tool}-${pid}`,
    toolType: toolTypeFor(tool),
    pid,
    startTime: startedAt,
    status: { state: 'running', lastActivity: startedAt },
    monitorState: 'idle',
    metrics: {
      cpuHistory: [0, 0, 0],
      outputLineCount: 0,
      lastOutputTime: startedAt,
      idleDuration: 0,
      outputRate: 0
    }
  }
}

function strictCompletionMatched(text: string): boolean {
  return completionPatterns(true).some(pattern => pattern.test(text))
}

function toSeconds(milliseconds: number): number {
  return Number((milliseconds / 1_000).toFixed(3))
}

function errorMessage(error: unknown): string {
  return redactedExcerpt(error instanceof Error ? error.message : String(error)).text
}

function evidenceHostId(): string {
  return createHash('sha256').update(hostname()).digest('hex').slice(0, 16)
}

function redactedExcerpt(text: string): { text: string; redactionCount: number } {
  const redacted = redactLogText(stripControlSequences(text))
  let evidenceOnlyRedactionCount = 0
  const minimized = redacted.text
    .replace(/\b[A-Z]:[\\/]Users[\\/][^\\/\s]+/gi, match => {
      evidenceOnlyRedactionCount += 1
      return match.replace(/[^\\/]+$/u, '[REDACTED]')
    })
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, () => {
      evidenceOnlyRedactionCount += 1
      return '[REDACTED:email]'
    })
  return {
    text: minimized.slice(-2_000),
    redactionCount: redacted.redactionCount + evidenceOnlyRedactionCount
  }
}

async function launchLiveCli(cliCase: LiveCliCase, purpose: string): Promise<LiveLaunchHandle> {
  const launchId = randomUUID()
  const auditDir = join(tmpdir(), `devhub-r9-live-evidence-${launchId}`)
  const launcher = new ExternalTerminalLauncher({ auditDir })
  const launch = await launcher.launch({
    id: launchId,
    toolType: toolTypeFor(cliCase.tool),
    bin: cliCase.bin,
    args: cliCase.args,
    cwd: process.cwd(),
    env: cliCase.env ?? {},
    terminalKind: 'wt',
    title: `DevHub R9 ${cliCase.tool} ${purpose}`,
    audit: { confirmedBy: 'opt-in-r9-ai-live-evidence-bench' }
  })

  if (!launch.ok || !launch.pid) {
    await cleanupMarkedCmdShell(launchId)
    await cleanupProcessTree(launch.terminalPid)
    cleanupLiveAuditDir(auditDir)
    throw new Error(`${cliCase.tool} live launch did not return an attachable pid: ${JSON.stringify(launch)}`)
  }

  return {
    launchId,
    tool: cliCase.tool,
    attachablePid: launch.pid,
    terminalPid: launch.terminalPid,
    auditDir
  }
}

function cleanupLiveAuditDir(auditDir: string): void {
  rmSync(auditDir, { force: true, recursive: true })
}

async function cleanupLiveCli(handle: LiveLaunchHandle | null): Promise<void> {
  if (!handle) return
  await cleanupMarkedCmdShell(handle.launchId, handle.attachablePid)
  await cleanupProcessTree(handle.terminalPid)
  cleanupLiveAuditDir(handle.auditDir)
}

function failedMatrixRow(toolName: LiveToolName, startedAt: Date, error: string): LiveMatrixRow {
  return {
    toolName,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    durationSeconds: 0,
    falseCompleteObserved: false,
    passed: false,
    attachablePidResolved: false,
    baselineAttachedReadObserved: false,
    attachedReadObserved: false,
    interactiveMarkerObserved: false,
    sessionAliveForDuration: false,
    baselineCliProcessIds: [],
    finalCliProcessIds: [],
    sameCliProcessAliveForDuration: false,
    successfulReadCount: 0,
    readFailureCount: 0,
    parserErrorCount: 0,
    strictCompletionMatchCount: 0,
    suppressedCompletionMatchCount: 0,
    parserCompletedCount: 0,
    everActive: false,
    everActiveReason: null,
    authErrorObserved: false,
    errorKinds: [],
    finalExcerpt: '',
    redactionCount: 0,
    error
  }
}

async function collectLiveMatrixRow(native: LoadedNative, cliCase: LiveCliCase): Promise<LiveMatrixRow> {
  const requestedAt = new Date()
  let observationStartedAt = requestedAt
  let observationStartedMonotonic = 0
  let handle: LiveLaunchHandle | null = null

  try {
    handle = await launchLiveCli(cliCase, '120s startup observation')
    const baseline = await waitForConsoleText(
      native,
      handle.attachablePid,
      cliCase.interactiveMarker,
      LIVE_READY_TIMEOUT_MS
    )
    if (!baseline.ok || baseline.attached !== true || typeof baseline.text !== 'string') {
      throw new Error(`${cliCase.tool} baseline attached read failed: ${JSON.stringify({
        attached: baseline.attached,
        error: baseline.error
      })}`)
    }
    const processScanner = new SystemProcessScanner()
    const baselineRoot = await processScanner.lookupProcessByPid(handle.attachablePid)
    const baselineProcessTree = [
      ...(baselineRoot ? [baselineRoot] : []),
      ...await processScanner.getProcessTree(handle.attachablePid)
    ]
    const baselineCliProcessIds = matchingLiveCliProcessIds(
      baselineProcessTree,
      cliCase.tool,
      cliCase.bin
    )
    if (baselineCliProcessIds.length === 0) {
      const processSummary = baselineProcessTree.slice(0, 24).map(process => ({
        pid: process.pid,
        ppid: process.ppid,
        name: process.name,
        command: redactedExcerpt(process.command ?? '').text.slice(-300)
      }))
      throw new Error(`${cliCase.tool} baseline did not resolve a matching live CLI child process: ${JSON.stringify({
        processes: processSummary,
        baseline: redactedExcerpt(baseline.text).text
      })}`)
    }
    observationStartedAt = new Date()
    observationStartedMonotonic = monotonicNowMs()
    const parser = new CLIOutputParser()
    const task = makeLiveTask(cliCase.tool, handle.attachablePid, observationStartedAt.getTime())
    const deadline = observationStartedMonotonic + LIVE_MATRIX_DURATION_MS
    const errorKinds = new Set<TerminationErrorKind>()
    let successfulReadCount = 0
    let readFailureCount = 0
    let parserErrorCount = 0
    let strictCompletionMatchCount = 0
    let suppressedCompletionMatchCount = 0
    let parserCompletedCount = 0
    let attachedReadObserved = false
    let interactiveMarkerObserved = false
    let targetDiedEarly = false
    let observationFailed = false
    let falseCompleteObserved = false
    let finalExcerpt = ''
    let redactionCount = 0

    const observeRead = (read: NativeReadResult): boolean => {
      attachedReadObserved ||= read.attached
      if (!read.ok || read.attached !== true || typeof read.text !== 'string') {
        readFailureCount += 1
        observationFailed = true
        if (read.error === 'E_TARGET_DEAD') targetDiedEarly = true
        return false
      }

      successfulReadCount += 1
      cliCase.interactiveMarker.lastIndex = 0
      interactiveMarkerObserved ||= cliCase.interactiveMarker.test(read.text)
      const observedAt = Date.now()
      const elapsedMs = monotonicNowMs() - observationStartedMonotonic
      const excerpt = redactedExcerpt(read.text)
      finalExcerpt = excerpt.text
      redactionCount = Math.max(redactionCount, excerpt.redactionCount)

      const errorKind = classifyTerminationErrorKind(read.text)
      if (errorKind) errorKinds.add(errorKind)

      let events: ReturnType<CLIOutputParser['parseChunk']> = []
      try {
        events = parser.parseChunk({
          chunk: read.text,
          tool: cliCase.tool,
          stream: 'stdout',
          instanceId: task.id,
          strategy: 'line',
          observedAt
        })
      } catch {
        parserErrorCount += 1
        observationFailed = true
      }

      const signal = buildContentSignal({
        available: true,
        rawTail: read.text,
        events,
        observedAt
      })
      const cliPhaseActive = events.some(event =>
        event.phase === 'thinking' || event.phase === 'working' || event.phase === 'validating'
      )
      updateEverActive(task, {
        recentAvgCpu: 0,
        cpuActiveThreshold: 3,
        outputRate: 0,
        cliPhaseActive,
        contentInProgress: contentIndicatesProgress(signal),
        spinnerPresent: signal.spinnerPresent,
        isInitializing: elapsedMs < 10_000
      })

      const strictMatch = strictCompletionMatched(read.text)
      const parserCompleted = events.some(event => event.phase === 'completed' || event.eventType === 'completion')
      const completionEvidence = strictMatch || parserCompleted
      if (strictMatch) strictCompletionMatchCount += 1
      if (parserCompleted) parserCompletedCount += 1
      if (completionEvidence) {
        if (shouldSuppressCompletion(task, true)) suppressedCompletionMatchCount += 1
        else falseCompleteObserved = true
      }
      return true
    }

    const observe = (): boolean => observeRead(native.readTail(handle!.attachablePid, 120, 20_000))
    observeRead(baseline)

    while (monotonicNowMs() < deadline && !targetDiedEarly && !observationFailed) {
      observe()
      const remaining = deadline - monotonicNowMs()
      if (remaining > 0) await delay(Math.min(LIVE_MATRIX_POLL_INTERVAL_MS, remaining))
    }

    const durationReached = monotonicNowMs() - observationStartedMonotonic >= LIVE_MATRIX_DURATION_MS
    const finalAttachedReadPassed = durationReached && observe()
    const finalRoot = durationReached
      ? await processScanner.lookupProcessByPid(handle.attachablePid)
      : null
    const finalCliProcessIds = durationReached
      ? matchingLiveCliProcessIds([
          ...(finalRoot ? [finalRoot] : []),
          ...await processScanner.getProcessTree(handle.attachablePid)
        ], cliCase.tool, cliCase.bin)
      : []
    const sameCliProcessAliveForDuration = baselineCliProcessIds.some(pid =>
      finalCliProcessIds.includes(pid)
    )
    const sessionAliveForDuration = finalAttachedReadPassed && sameCliProcessAliveForDuration
    const durationMs = monotonicNowMs() - observationStartedMonotonic
    const authErrorObserved = errorKinds.has('auth')
    const terminalErrorObserved = errorKinds.size > 0
    const passed = durationMs >= LIVE_MATRIX_DURATION_MS &&
      sessionAliveForDuration &&
      successfulReadCount > 0 &&
      readFailureCount === 0 &&
      parserErrorCount === 0 &&
      attachedReadObserved &&
      interactiveMarkerObserved &&
      !falseCompleteObserved &&
      !terminalErrorObserved
    const failures = [
      durationMs < LIVE_MATRIX_DURATION_MS ? 'duration-below-120s' : null,
      !sessionAliveForDuration ? 'session-not-alive-at-120s' : null,
      successfulReadCount === 0 ? 'no-successful-console-read' : null,
      readFailureCount > 0 ? `console-read-failure-count=${readFailureCount}` : null,
      parserErrorCount > 0 ? `parser-error-count=${parserErrorCount}` : null,
      !attachedReadObserved ? 'no-attached-console-read' : null,
      !interactiveMarkerObserved ? 'no-tool-specific-interactive-marker' : null,
      !sameCliProcessAliveForDuration ? 'same-cli-process-not-alive-at-120s' : null,
      falseCompleteObserved ? 'false-complete-observed' : null,
      terminalErrorObserved ? `terminal-error-kinds=${[...errorKinds].sort().join(',')}` : null
    ].filter((value): value is string => value !== null)

    return {
      toolName: cliCase.tool,
      startedAt: observationStartedAt.toISOString(),
      endedAt: new Date().toISOString(),
      durationSeconds: toSeconds(durationMs),
      falseCompleteObserved,
      passed,
      attachablePidResolved: true,
      baselineAttachedReadObserved: true,
      attachedReadObserved,
      interactiveMarkerObserved,
      sessionAliveForDuration,
      baselineCliProcessIds,
      finalCliProcessIds,
      sameCliProcessAliveForDuration,
      successfulReadCount,
      readFailureCount,
      parserErrorCount,
      strictCompletionMatchCount,
      suppressedCompletionMatchCount,
      parserCompletedCount,
      everActive: task.everActive === true,
      everActiveReason: task.everActiveReason ?? null,
      authErrorObserved,
      errorKinds: [...errorKinds].sort(),
      finalExcerpt,
      redactionCount,
      error: failures.length > 0 ? failures.join(';') : null
    }
  } catch (error) {
    return failedMatrixRow(cliCase.tool, requestedAt, errorMessage(error))
  } finally {
    await cleanupLiveCli(handle)
  }
}

function failedContentProgress(startedAt: Date, error: string): LiveContentProgressObservation {
  return {
    toolName: 'claude',
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    contentSignalProgressWithinSeconds: null,
    expectedOutputTokenWithinSeconds: null,
    firstProgressWithinSeconds: null,
    baselineContentProgressObserved: false,
    contentProgressObserved: false,
    expectedOutputTokenObserved: false,
    promptInputEchoExcluded: !LIVE_PROGRESS_PROMPT.includes(LIVE_PROGRESS_EXPECTED_TOKEN),
    attachedReadObserved: false,
    readFailureCount: 0,
    parserErrorCount: 0,
    authErrorObserved: false,
    errorKinds: [],
    passed: false,
    finalExcerpt: '',
    redactionCount: 0,
    error
  }
}

async function collectAuthBackedContentProgress(native: LoadedNative): Promise<LiveContentProgressObservation> {
  const requestedAt = new Date()
  let observationStartedAt = requestedAt
  let handle: LiveLaunchHandle | null = null

  try {
    const claudeCase = LIVE_CLI_CASES.find(item => item.tool === 'claude')
    if (!claudeCase) throw new Error('Claude live case is not configured')
    handle = await launchLiveCli({
      ...claudeCase,
      args: ['--model', 'haiku', '--permission-mode', 'bypassPermissions'],
      env: { TRELLIS_DISABLE_HOOKS: '1' }
    }, 'auth-backed content progress')

    const baseline = await waitForConsoleText(native, handle.attachablePid, /\S/u, LIVE_READY_TIMEOUT_MS)
    if (!baseline.ok || baseline.attached !== true || typeof baseline.text !== 'string') {
      throw new Error(`Claude baseline read failed: ${JSON.stringify({
        attached: baseline.attached,
        error: baseline.error
      })}`)
    }

    const parser = new CLIOutputParser()
    const baselineObservedAt = Date.now()
    const baselineEvents = parser.parseChunk({
      chunk: baseline.text,
      tool: 'claude',
      stream: 'stdout',
      instanceId: `r9-live-progress-${handle.attachablePid}`,
      strategy: 'line',
      observedAt: baselineObservedAt
    })
    const baselineSignal = buildContentSignal({
      available: true,
      rawTail: baseline.text,
      events: baselineEvents,
      observedAt: baselineObservedAt
    })
    const baselineContentProgressObserved = contentIndicatesProgress(baselineSignal)
    if (baselineContentProgressObserved) {
      throw new Error('Claude baseline already indicated content progress before prompt injection')
    }

    const promptInputEchoExcluded = !LIVE_PROGRESS_PROMPT.includes(LIVE_PROGRESS_EXPECTED_TOKEN) &&
      !baseline.text.includes(LIVE_PROGRESS_EXPECTED_TOKEN)
    // Type first, capture the real prompt echo, then submit Enter separately. This keeps wrapped input
    // text out of the post-submit activity parse and proves the production ContentSignal from Claude's
    // actual `● ...` output rows rather than from the user's prompt echo.
    const typed = native.inject(handle.attachablePid, LIVE_PROGRESS_PROMPT, false, LIVE_INJECT_CHAR_DELAY_MS)
    if (!typed.ok) throw new Error(`Claude prompt typing failed: ${JSON.stringify(typed)}`)
    await delay(500)
    const promptEcho = native.readTail(handle.attachablePid, 120, 20_000)
    if (!promptEcho.ok || promptEcho.attached !== true || typeof promptEcho.text !== 'string') {
      throw new Error(`Claude prompt echo read failed: ${JSON.stringify({
        attached: promptEcho.attached,
        error: promptEcho.error
      })}`)
    }
    observationStartedAt = new Date()
    const injectedAtMonotonic = monotonicNowMs()
    const submitted = native.inject(handle.attachablePid, '', true, LIVE_INJECT_CHAR_DELAY_MS)
    if (!submitted.ok) throw new Error(`Claude prompt submit failed: ${JSON.stringify(submitted)}`)

    const deadline = injectedAtMonotonic + LIVE_PROGRESS_TIMEOUT_MS
    let firstProgressWithinSeconds: number | null = null
    let contentSignalProgressWithinSeconds: number | null = null
    let expectedOutputTokenWithinSeconds: number | null = null
    let attachedReadObserved: boolean = baseline.attached
    let readFailureCount = 0
    let parserErrorCount = 0
    const errorKinds = new Set<TerminationErrorKind>()
    const baselineExcerpt = redactedExcerpt(promptEcho.text)
    let finalExcerpt = baselineExcerpt.text
    let redactionCount = baselineExcerpt.redactionCount
    let targetDiedEarly = false

    while (monotonicNowMs() < deadline && !targetDiedEarly) {
      const read = native.readTail(handle.attachablePid, 120, 20_000)
      attachedReadObserved ||= read.attached
      if (!read.ok || read.attached !== true || typeof read.text !== 'string') {
        readFailureCount += 1
        if (read.error === 'E_TARGET_DEAD') targetDiedEarly = true
        break
      } else {
        const observedAt = Date.now()
        const excerpt = redactedExcerpt(read.text)
        finalExcerpt = excerpt.text
        redactionCount = Math.max(redactionCount, excerpt.redactionCount)
        const changedAfterInjection = stripControlSequences(read.text) !== stripControlSequences(promptEcho.text)
        const errorKind = classifyTerminationErrorKind(read.text)
        if (errorKind) errorKinds.add(errorKind)

        let events: ReturnType<CLIOutputParser['parseChunk']> = []
        try {
          const activityChunk = stripControlSequences(read.text)
            .split(/\r?\n/u)
            .filter(line => /^\s*●\s+/u.test(line))
            .join('\n')
          if (activityChunk.length > 0) {
            events = parser.parseChunk({
              chunk: activityChunk,
              tool: 'claude',
              stream: 'stdout',
              instanceId: `r9-live-progress-${handle.attachablePid}`,
              strategy: 'line',
              observedAt
            })
          }
        } catch {
          parserErrorCount += 1
          break
        }
        const signal = buildContentSignal({
          available: true,
          rawTail: read.text,
          events,
          observedAt
        })
        if (
          contentSignalProgressWithinSeconds === null &&
          changedAfterInjection &&
          contentIndicatesProgress(signal)
        ) {
          contentSignalProgressWithinSeconds = toSeconds(monotonicNowMs() - injectedAtMonotonic)
        }
        if (
          expectedOutputTokenWithinSeconds === null &&
          promptInputEchoExcluded &&
          changedAfterInjection &&
          read.text.includes(LIVE_PROGRESS_EXPECTED_TOKEN)
        ) {
          expectedOutputTokenWithinSeconds = toSeconds(monotonicNowMs() - injectedAtMonotonic)
        }
        if (contentSignalProgressWithinSeconds !== null && expectedOutputTokenWithinSeconds !== null) {
          firstProgressWithinSeconds = Math.max(
            contentSignalProgressWithinSeconds,
            expectedOutputTokenWithinSeconds
          )
          break
        }
      }
      await delay(LIVE_MATRIX_POLL_INTERVAL_MS)
    }

    const expectedOutputTokenObserved = expectedOutputTokenWithinSeconds !== null
    const contentProgressObserved = contentSignalProgressWithinSeconds !== null &&
      firstProgressWithinSeconds !== null &&
      firstProgressWithinSeconds >= 0 &&
      firstProgressWithinSeconds <= LIVE_PROGRESS_TIMEOUT_MS / 1_000
    const authErrorObserved = errorKinds.has('auth')
    const terminalErrorObserved = errorKinds.size > 0
    const passed = contentProgressObserved &&
      expectedOutputTokenObserved &&
      promptInputEchoExcluded &&
      attachedReadObserved &&
      readFailureCount === 0 &&
      parserErrorCount === 0 &&
      !terminalErrorObserved
    const failures = [
      !contentProgressObserved ? 'production-content-progress-not-observed-within-30s' : null,
      !expectedOutputTokenObserved ? 'expected-auth-backed-output-token-not-observed' : null,
      !promptInputEchoExcluded ? 'expected-token-present-in-input-prompt' : null,
      !attachedReadObserved ? 'no-attached-console-read' : null,
      readFailureCount > 0 ? `console-read-failure-count=${readFailureCount}` : null,
      parserErrorCount > 0 ? `parser-error-count=${parserErrorCount}` : null,
      terminalErrorObserved ? `terminal-error-kinds=${[...errorKinds].sort().join(',')}` : null,
      targetDiedEarly ? 'session-exited-before-progress-proof' : null
    ].filter((value): value is string => value !== null)

    return {
      toolName: 'claude',
      startedAt: observationStartedAt.toISOString(),
      endedAt: new Date().toISOString(),
      contentSignalProgressWithinSeconds,
      expectedOutputTokenWithinSeconds,
      firstProgressWithinSeconds,
      baselineContentProgressObserved,
      contentProgressObserved,
      expectedOutputTokenObserved,
      promptInputEchoExcluded,
      attachedReadObserved,
      readFailureCount,
      parserErrorCount,
      authErrorObserved,
      errorKinds: [...errorKinds].sort(),
      passed,
      finalExcerpt,
      redactionCount,
      error: failures.length > 0 ? failures.join(';') : null
    }
  } catch (error) {
    return failedContentProgress(observationStartedAt, errorMessage(error))
  } finally {
    await cleanupLiveCli(handle)
  }
}

function writeLiveEvidenceArtifact(
  matrixRows: readonly LiveMatrixRow[],
  contentProgress: LiveContentProgressObservation,
  collectorError: string | null = null
): { artifactPath: string; report: Record<string, unknown> } {
  mkdirSync(LIVE_EVIDENCE_DIR, { recursive: true })
  const capturedAt = new Date()
  const artifactPath = join(LIVE_EVIDENCE_DIR, `${timestampForFile(capturedAt)}-r9-ai-live-evidence.log`)
  const durationSeconds = matrixRows.length > 0
    ? Math.min(...matrixRows.map(row => row.durationSeconds))
    : 0
  const falseCompleteObserved = matrixRows.some(row => row.falseCompleteObserved)
  const matrixPassed = matrixRows.length === LIVE_CLI_CASES.length &&
    matrixRows.every(row => row.passed)
  const safeCollectorError = collectorError === null ? null : redactedExcerpt(collectorError).text
  const allPassed = safeCollectorError === null &&
    matrixPassed &&
    contentProgress.passed
  const report: Record<string, unknown> = {
    schemaVersion: 'devhub-r9-ai-live-evidence-collector-v1',
    capturedAt: capturedAt.toISOString(),
    command: R9_AI_LIVE_EVIDENCE_COMMAND,
    allPassed,
    collectorError: safeCollectorError,
    environment: {
      hostId: evidenceHostId(),
      platform: process.platform,
      windowsVersion: release(),
      visibleTerminalAuthorized: true,
      authBackedCli: true
    },
    matrix: {
      passed: matrixPassed,
      tools: matrixRows.map(row => row.toolName),
      durationSeconds,
      falseCompleteObserved,
      matrixRows
    },
    contentProgress: {
      passed: contentProgress.passed,
      contentSignalProgressWithinSeconds: contentProgress.contentSignalProgressWithinSeconds,
      expectedOutputTokenWithinSeconds: contentProgress.expectedOutputTokenWithinSeconds,
      firstProgressWithinSeconds: contentProgress.firstProgressWithinSeconds,
      baselineContentProgressObserved: contentProgress.baselineContentProgressObserved,
      contentProgressObserved: contentProgress.contentProgressObserved,
      expectedOutputTokenObserved: contentProgress.expectedOutputTokenObserved,
      promptInputEchoExcluded: contentProgress.promptInputEchoExcluded,
      toolName: contentProgress.toolName,
      details: contentProgress
    },
    completionBoundary: {
      readyToClaimR9Complete: false,
      productGateClosed: false,
      independentClosureReviewRequired: true
    },
    limitations: [
      'This opt-in collector writes redacted operator evidence input only; it does not submit owner evidence or close a product gate.',
      'A failed row is retained as blocker evidence and must not be rewritten as a passing observation.',
      'Antigravity is tested through the configured production CLI entry; an IDE-only wrapper that cannot sustain an attachable AI session remains a failed row.'
    ]
  }
  writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  return { artifactPath, report }
}

describe.skipIf(!ENABLED)('real CLI ConsoleBridge read-tail live proof (win32, opt-in)', () => {
  it.each(REAL_CLI_READ_TAIL_CASES)('captures real $tool CLI version output through ConsoleBridge', async (cliCase) => {
    const native = loadConsoleNative()
    if (!native.available) throw new Error(native.reason)

    const launchId = randomUUID()
    const auditDir = join(tmpdir(), `devhub-real-cli-${launchId}`)
    const launcher = new ExternalTerminalLauncher({ auditDir })
    let attachablePid: number | undefined
    let terminalPid: number | undefined

    try {
      const launch = await launcher.launch({
        id: launchId,
        toolType: cliCase.tool === 'claude'
          ? 'claude-code'
          : cliCase.tool === 'gemini'
            ? 'gemini-cli'
            : cliCase.tool,
        bin: cliCase.bin,
        args: cliCase.args,
        cwd: process.cwd(),
        env: {},
        terminalKind: 'wt',
        title: `DevHub real ${cliCase.tool} read-tail`,
        audit: { confirmedBy: 'opt-in-real-cli-read-tail-bench' }
      })

      if (!launch.ok) {
        throw new Error(`${cliCase.tool} live launch failed: ${JSON.stringify(launch)}`)
      }
      expect(launch.pid).toEqual(expect.any(Number))
      expect(launch.terminalPid).toEqual(expect.any(Number))
      terminalPid = launch.terminalPid
      attachablePid = launch.pid
      if (!attachablePid) throw new Error(`${cliCase.tool} launch did not return an attachable pid`)

      const read = await waitForConsoleText(native, attachablePid, cliCase.expected)
      if (!read.ok || !cliCase.expected.test(read.text ?? '')) {
        throw new Error(`${cliCase.tool} read-tail failed: ${JSON.stringify({
          ok: read.ok,
          attached: read.attached,
          error: read.error,
          text: read.text?.slice(-1000)
        })}`)
      }
      expect(read.ok).toBe(true)
      expect(read.attached).toBe(true)
      expect(read.text).toMatch(cliCase.expected)

      const text = read.text ?? ''
      expect(hasSpinner(text)).toBe(false)
      const signal = buildContentSignal({
        available: true,
        rawTail: text,
        events: [],
        observedAt: Date.now()
      })
      expect(signal.available).toBe(true)
      expect(signal.excerpt).toMatch(cliCase.expected)
      expect(signal.spinnerPresent).toBe(false)

      if (UPDATE_FIXTURES) {
        mkdirSync(FIXTURE_DIR, { recursive: true })
        writeFileSync(join(FIXTURE_DIR, cliCase.fixtureFile), `${text.trimEnd()}\n`, 'utf8')
      }

      if (existsSync(join(FIXTURE_DIR, cliCase.fixtureFile))) {
        const fixtureText = readFileSync(join(FIXTURE_DIR, cliCase.fixtureFile), 'utf8')
        expect(fixtureText).toMatch(cliCase.expected)
      }
    } finally {
      if (attachablePid) {
        await cleanupMarkedCmdShell(launchId, attachablePid)
      } else {
        await cleanupMarkedCmdShell(launchId)
      }
      await cleanupProcessTree(terminalPid)
      cleanupLiveAuditDir(auditDir)
    }
  }, LIVE_BENCH_TIMEOUT_MS * 2)
})

describe.skipIf(!LIVE_EVIDENCE_ENABLED)('R9 AI live evidence collector (win32, visible/auth-backed opt-in)', () => {
  it('records the 4-tool 120s startup matrix and Claude 30s content-progress input without closing gates', async () => {
    const native = loadConsoleNative()
    if (!native.available) {
      const matrixRows = LIVE_CLI_CASES.map(cliCase =>
        failedMatrixRow(cliCase.tool, new Date(), native.reason)
      )
      const contentProgress = failedContentProgress(new Date(), native.reason)
      const written = writeLiveEvidenceArtifact(matrixRows, contentProgress, native.reason)
      throw new Error(`R9 live evidence collector unavailable; artifact=${relative(process.cwd(), written.artifactPath)}`)
    }

    const matrixRows = await Promise.all(
      LIVE_CLI_CASES.map(cliCase => collectLiveMatrixRow(native, cliCase))
    )
    const contentProgress = await collectAuthBackedContentProgress(native)
    const written = writeLiveEvidenceArtifact(matrixRows, contentProgress)
    const artifactRelativePath = toForwardSlash(relative(process.cwd(), written.artifactPath))
    process.stdout.write(`[DevHub][R9LiveEvidence] Artifact: ${artifactRelativePath}\n`)
    expect(written.report.allPassed).toBe(true)
  }, LIVE_EVIDENCE_TEST_TIMEOUT_MS)
})
