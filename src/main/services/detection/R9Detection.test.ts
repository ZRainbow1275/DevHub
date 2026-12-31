import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AITask } from '@shared/types-extended'
import { evaluateActivity, shouldSuppressCompletion, updateEverActive } from './EverActiveGate'
import {
  buildContentSignal,
  contentIndicatesProgress,
  extractCodexTruncatedWorkingDirName,
  extractCodexWorkingDir,
  hasSpinner,
  stripControlSequences
} from './ContentSignal'
import { completionPatterns, promptPatterns } from './CompletionPatterns'
import { classifyTermination } from './TerminationClassifier'
import { checkInvariants, enforceInvariants } from './StateInvariants'
import { AntigravityParser } from '../cli-parser/parsers/AntigravityParser'
import { parseSessionSchema, type CliOutputEvent } from '@shared/schemas/r8-runtime'

// source: 0602/01-spec §8/§9 — fixtures are synthetic representative read-tail samples (NOT live
// captures; see fixtures/README.md). The parser/classifier logic under test runs its real production
// code against them; a recorded-tail integration test is still owed before the F1 gates are PASS.
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
const REAL_CLI_FIXTURE_DIR = join(FIXTURE_DIR, 'real-cli')
function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8')
}

function realCliFixture(name: string): string {
  return readFileSync(join(REAL_CLI_FIXTURE_DIR, name), 'utf8')
}

function makeTask(partial: Partial<AITask> = {}): AITask {
  const now = Date.now()
  return {
    id: 'task-r9',
    toolType: 'gemini-cli',
    pid: 4321,
    startTime: now - 5000,
    status: { state: 'running', lastActivity: now - 4000 },
    monitorState: 'idle',
    metrics: { cpuHistory: [0.2, 0.1, 0.2], outputLineCount: 0, lastOutputTime: now - 4000, idleDuration: 4000, outputRate: 0 },
    ...partial
  }
}

function agyContext(instanceId = 'agy-instance') {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'agy-session', instanceId, tool: 'antigravity', strategy: 'line',
      startedAt: 1, bytesProcessed: 0, eventsEmitted: 0, lastEventAt: null
    }),
    stream: 'stdout' as const,
    observedAt: 20
  }
}

function parseTail(parser: AntigravityParser, text: string): CliOutputEvent[] {
  return parser.parseChunk(text, agyContext())
}

describe('R9.F1 ever-active gate (§3.2)', () => {
  it('does not flip a never-active idle-at-startup task to ever-active', () => {
    const task = makeTask()
    const reason = updateEverActive(task, {
      recentAvgCpu: 0.2, cpuActiveThreshold: 3, outputRate: 0,
      cliPhaseActive: false, contentInProgress: false, spinnerPresent: false
    })
    expect(reason).toBe('none')
    expect(task.everActive).toBeUndefined()
  })

  it('does not treat CPU-only activity as proof that an AI task worked', () => {
    const task = makeTask()
    updateEverActive(task, { recentAvgCpu: 25, cpuActiveThreshold: 3, outputRate: 0, cliPhaseActive: false, contentInProgress: false, spinnerPresent: false })
    expect(task.everActive).not.toBe(true)
    expect(task.everActiveReason).toBeUndefined()
    expect(shouldSuppressCompletion(task, true)).toBe(true)
  })

  it('requires parser or current content evidence instead of generic process output rate', () => {
    expect(evaluateActivity({ recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 500, cliPhaseActive: false, contentInProgress: false, spinnerPresent: false })).toBe('none')
    expect(evaluateActivity({ recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 0, cliPhaseActive: true, contentInProgress: false, spinnerPresent: false })).toBe('cli-phase')
    expect(evaluateActivity({ recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 0, cliPhaseActive: false, contentInProgress: true, spinnerPresent: false })).toBe('content-progress')
  })

  it('suppresses completion for a never-active task when the gate is ON (score may still be high)', () => {
    const startupTask = makeTask()
    // score-level completion can still be 1 for co-fired startup signals; the GATE blocks the STATE flip.
    expect(shouldSuppressCompletion(startupTask, true)).toBe(true)
    startupTask.everActive = true
    expect(shouldSuppressCompletion(startupTask, true)).toBe(false)
  })

  it('restores R8 behaviour (no suppression) when the gate flag is OFF', () => {
    expect(shouldSuppressCompletion(makeTask(), false)).toBe(false)
  })

  // ============================================================================================
  // P0 regression: CPU is a resource metric, not proof that an AI request is active. Background
  // helpers, renderer work and stale sessions can all consume CPU. Only fresh output/parser/content
  // evidence may open the completion gate; this applies both during and after startup grace.
  // ============================================================================================
  describe('P0: everActive excludes CPU-only observations (§3.2)', () => {
    it('a cpu-only spike while initializing does NOT flip everActive (suppression stays ON)', () => {
      const task = makeTask()
      // RED before fix: this cpu-only spike flipped everActive true (no isInitializing guard).
      const reason = updateEverActive(task, {
        recentAvgCpu: 60, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: false, contentInProgress: false, spinnerPresent: false,
        isInitializing: true
      })
      expect(reason).toBe('none')
      expect(task.everActive).not.toBe(true)
      // the gate must still SUPPRESS completion (the launch spike did not count as genuine work).
      expect(shouldSuppressCompletion(task, true)).toBe(true)
    })

    it('genuine early work while initializing DOES flip everActive (no false-negative)', () => {
      // an active cli phase (thinking/working/validating) during init counts immediately.
      const byPhase = makeTask()
      expect(updateEverActive(byPhase, {
        recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: true, contentInProgress: false, spinnerPresent: false, isInitializing: true
      })).toBe('cli-phase')
      expect(byPhase.everActive).toBe(true)

      // content in-progress / spinner during init counts immediately.
      const byContent = makeTask()
      expect(updateEverActive(byContent, {
        recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: false, contentInProgress: true, spinnerPresent: false, isInitializing: true
      })).toBe('content-progress')
      expect(byContent.everActive).toBe(true)

      const bySpinner = makeTask()
      expect(updateEverActive(bySpinner, {
        recentAvgCpu: 0, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: false, contentInProgress: false, spinnerPresent: true, isInitializing: true
      })).toBe('content-progress')
      expect(bySpinner.everActive).toBe(true)
    })

    it('a cpu spike after the grace still does not flip everActive', () => {
      const task = makeTask()
      expect(updateEverActive(task, {
        recentAvgCpu: 60, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: false, contentInProgress: false, spinnerPresent: false,
        isInitializing: false
      })).toBe('none')
      expect(task.everActive).not.toBe(true)

      const legacy = makeTask()
      expect(updateEverActive(legacy, {
        recentAvgCpu: 60, cpuActiveThreshold: 3, outputRate: 0,
        cliPhaseActive: false, contentInProgress: false, spinnerPresent: false
      })).toBe('none')
      expect(legacy.everActive).not.toBe(true)
    })
  })
})

describe('R9.F1 real CLI read-tail fixtures', () => {
  it.each([
    ['claude-version-readtail.txt', /\d+\.\d+\.\d+\s+\(Claude Code\)/i],
    ['gemini-version-readtail.txt', /\d+\.\d+\.\d+/],
    ['codex-version-readtail.txt', /codex-cli\s+\d+\.\d+\.\d+/i],
    ['antigravity-version-readtail.txt', /\d+\.\d+\.\d+/]
  ])('keeps %s as a real recorded ConsoleBridge read-tail fixture', (fileName, expected) => {
    const text = realCliFixture(fileName)
    expect(text.trim().length).toBeGreaterThan(3)
    expect(text).toMatch(expected)
    expect(text).not.toContain('synthetic')
    expect(hasSpinner(text)).toBe(false)
    const signal = buildContentSignal({
      available: true,
      rawTail: text,
      events: [],
      observedAt: 1
    })
    expect(signal.available).toBe(true)
    expect(signal.excerpt).toMatch(expected)
    expect(signal.spinnerPresent).toBe(false)
  })
})

describe('R9.F1 strict patterns (§3.3)', () => {
  it('anchors Ready and drops the bare prompt from the completion set', () => {
    const strict = completionPatterns(true)
    expect(strict.some(p => p.test('Ready'))).toBe(true)            // a "Ready" line still matches anchored
    expect(strict.some(p => p.test('Ready to deploy the rocket'))).toBe(false) // unanchored noise no longer matches
    expect(strict.some(p => p.test('>'))).toBe(false)              // bare prompt is NOT completion
    expect(strict.some(p => p.test('gemini>'))).toBe(false)         // idle prompt is NOT completion
  })

  it('keeps the legacy R8 broad patterns available for flag-OFF rollback (no deletion)', () => {
    const legacy = completionPatterns(false)
    expect(legacy.some(p => p.test('Ready to do anything'))).toBe(true) // legacy unanchored /Ready/
    expect(legacy.some(p => p.test('>'))).toBe(true)                    // legacy bare prompt completion
  })

  it('routes idle prompts to prompt detection under strict patterns', () => {
    const prompts = promptPatterns(true)
    expect(prompts.some(p => p.test('gemini>'))).toBe(true)
    expect(prompts.some(p => p.test('agy>'))).toBe(true)
    expect(prompts.some(p => p.test('codex>'))).toBe(true)
  })

  it('does not match completion in a representative startup banner sample', () => {
    const strict = completionPatterns(true)
    for (const name of ['gemini-startup.txt', 'antigravity-startup.txt', 'claude-startup.txt', 'codex-startup.txt']) {
      const banner = fixture(name)
      expect(strict.some(p => p.test(banner))).toBe(false)
    }
  })

  it('does not match completion on bare success/done/passed vocabulary or long-form progress prose', () => {
    const strict = completionPatterns(true)
    for (const line of [
      'Prepare the success metrics section',
      'List the done criteria before editing',
      'Keep passed arguments unchanged',
      'done in 5 hours of work remaining',
      'finished in 3 of 10 tasks',
      'done in .s',
      'finished in ..m',
      'done in 5 h remaining',
      'Do not claim All tests passed until manual QA finishes',
      'Prompt: run until all tests passed, then report evidence'
    ]) {
      expect(strict.some(pattern => pattern.test(line)), line).toBe(false)
    }
    for (const line of ['done in 500ms', 'done in 500ms.', 'finished in 4.2s', 'Finished in 1.23s)', 'All tests passed']) {
      expect(strict.some(pattern => pattern.test(line)), line).toBe(true)
    }
  })
})

describe('R9.F1 content signal + spinner veto (§3.4)', () => {
  it('detects the braille spinner in representative running read-tail samples', () => {
    expect(hasSpinner(fixture('gemini-running.txt'))).toBe(true)
    expect(hasSpinner(fixture('antigravity-running.txt'))).toBe(true)
    expect(hasSpinner(fixture('codex-running.txt'))).toBe(true)
    expect(hasSpinner(fixture('claude-running.txt'))).toBe(true)
    // startup banners have no spinner
    expect(hasSpinner(fixture('gemini-startup.txt'))).toBe(false)
  })

  // source: finding #13/#34 — hasSpinner must match ACTUAL spinner FRAMES, not any glyph in the whole
  // braille block. A finished task whose final screen still shows non-frame braille (e.g. a `⣿⣿⣿`
  // progress-bar / art) must NOT be vetoed from completing.
  it('does not treat non-frame braille glyphs (progress-bar / art) as a spinner', () => {
    // each of the 10 real animation frames is still detected
    for (const frame of '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏') {
      expect(hasSpinner(`Working ${frame} (3s)`)).toBe(true)
    }
    // U+28FF full block and other non-frame braille must NOT count as a spinner
    expect(hasSpinner('⣿ done')).toBe(false)
    expect(hasSpinner('progress ⣿⣿⣿⣀⣀ 60%')).toBe(false)
    expect(hasSpinner('done ⠿')).toBe(false)
    // the blank braille pattern (U+2800) and plain text are not spinners
    expect(hasSpinner('⠀ idle')).toBe(false)
    expect(hasSpinner('Task completed successfully')).toBe(false)
  })

  it('strips ANSI control sequences from Alt-Screen TUI output', () => {
    expect(stripControlSequences(`[32mThinking...[0m`)).toBe('Thinking...')
  })

  it('builds a content signal that flags spinner-present BUSY and yields in-progress', () => {
    const parser = new AntigravityParser()
    const text = fixture('antigravity-running.txt')
    const events = parseTail(parser, text)
    const signal = buildContentSignal({ available: true, rawTail: text, events, observedAt: 100 })
    expect(signal.available).toBe(true)
    expect(signal.spinnerPresent).toBe(true)
    expect(contentIndicatesProgress(signal)).toBe(true)
  })

  it('degrades gracefully (unavailable) without throwing when read-screen is absent', () => {
    const signal = buildContentSignal({ available: false, rawTail: '', events: [], observedAt: 1, degradedTo: 'unavailable' })
    expect(signal.available).toBe(false)
    expect(signal.degradedTo).toBe('unavailable')
    expect(contentIndicatesProgress(signal)).toBe(false)
  })

  it('reports running content activity without fabricating a percentage', () => {
    const parser = new AntigravityParser()
    const events = parseTail(parser, fixture('antigravity-running.txt'))
    const signal = buildContentSignal({ available: true, rawTail: fixture('antigravity-running.txt'), events, observedAt: 100 })
    expect(signal.progress).toBeNull()
    expect(contentIndicatesProgress(signal)).toBe(true)
  })

  it('lets the current waiting prompt override historical progress and spinner frames', () => {
    const events: CliOutputEvent[] = [
      {
        tool: 'codex',
        stream: 'stdout',
        line: 'Step 2/4 ⠋',
        progress: 0.5,
        confidence: 0.8,
        phase: 'working',
        observedAt: 100,
        eventType: 'progress'
      },
      {
        tool: 'codex',
        stream: 'stdout',
        line: 'Waiting for input',
        progress: null,
        confidence: 0.9,
        phase: 'waiting-input',
        observedAt: 101,
        eventType: 'waiting-input'
      }
    ]
    const signal = buildContentSignal({
      available: true,
      rawTail: 'Step 2/4 ⠋\nWaiting for input\n>',
      events,
      observedAt: 101
    })

    expect(signal).toMatchObject({
      phase: 'waiting-input',
      progress: null,
      spinnerPresent: false
    })
    expect(contentIndicatesProgress(signal)).toBe(false)
  })

  it('does not mistake the Codex Context percentage footer for active task progress', () => {
    const events: CliOutputEvent[] = [{
      tool: 'codex',
      stream: 'stdout',
      line: 'gpt-5.6-sol max · Context 14% left · 258K window',
      progress: 0.14,
      confidence: 0.78,
      phase: 'working',
      observedAt: 100,
      eventType: 'progress'
    }]
    const signal = buildContentSignal({
      available: true,
      rawTail: [
        '─ Worked for 5h 27m 30s ─',
        '',
        '› Use /skills to list available skills',
        '',
        'gpt-5.6-sol max · D:\\Desktop\\workdemo · Context 14% left · 258K window'
      ].join('\n'),
      events,
      observedAt: 100,
      toolType: 'codex'
    })

    expect(signal).toMatchObject({
      phase: 'waiting-input',
      progress: null,
      spinnerPresent: false
    })
    expect(contentIndicatesProgress(signal)).toBe(false)
  })

  it('lets the current Codex prompt and ordinary footer override a historical active row', () => {
    const signal = buildContentSignal({
      available: true,
      rawTail: [
        '• Inspecting old files (12s • esc to interrupt)',
        '',
        '› New prompt is waiting here',
        '',
        'gpt-5.6-sol max · D:\\work · Context 51% left · 258K window'
      ].join('\n'),
      events: [],
      observedAt: 100,
      toolType: 'codex'
    })

    expect(signal).toMatchObject({
      phase: 'waiting-input',
      progress: null,
      spinnerPresent: false
    })
    expect(signal.activityLabel).toBeUndefined()
    expect(contentIndicatesProgress(signal)).toBe(false)
  })

  it('keeps an active Codex screen working when the same Context footer is present', () => {
    const signal = buildContentSignal({
      available: true,
      rawTail: [
        'gpt-5.6-sol max · D:\\Desktop\\old · Context 90% left · 258K window · Goal achieved (2h)',
        '• Reviewing documentation and testing status (5m 17s • esc to interrupt)',
        '',
        '› Find and fix a bug in @filename',
        '',
        'gpt-5.6-sol max · D:\\Desktop\\CREATOR FOUR · Context 29% left · 258K window · Pursuing goal (3h 43m)'
      ].join('\n'),
      events: [],
      observedAt: 101,
      toolType: 'codex'
    })

    expect(signal).toMatchObject({
      phase: 'working',
      progress: null,
      spinnerPresent: false,
      activityLabel: 'Reviewing documentation and testing status'
    })
    expect(contentIndicatesProgress(signal)).toBe(true)
  })

  it('lets the Codex Goal achieved status override a stale animated interrupt row', () => {
    const signal = buildContentSignal({
      available: true,
      rawTail: [
        '◦ Retrieving test output (2m 43s • esc to interrupt)',
        '',
        '› Find and fix a bug in @filename',
        '',
        'gpt-5.6-sol max · D:\\Desktop\\CREATOR FOUR · Context 68% left · 258K window · Goal achieved (3h 43m)'
      ].join('\n'),
      events: [],
      observedAt: 102,
      toolType: 'codex'
    })

    expect(signal).toMatchObject({
      phase: 'waiting-input',
      progress: null,
      spinnerPresent: false
    })
    expect(signal.activityLabel).toBeUndefined()
    expect(contentIndicatesProgress(signal)).toBe(false)
  })

  it('extracts the real Codex footer working directory without accepting prose', () => {
    expect(extractCodexWorkingDir(
      'gpt-5.6-sol max · D:\\Desktop\\CREATOR ONE · Context 17% left · 0.145.0'
    )).toBe('D:\\Desktop\\CREATOR ONE')
    expect(extractCodexWorkingDir(
      'gpt-5.6-sol max · D:\\Desktop\\workdemo · 0.145.0 · 258K window'
    )).toBe('D:\\Desktop\\workdemo')
    expect(extractCodexWorkingDir(
      'The docs mention gpt-5.6 · Context 17% left but contain no terminal cwd'
    )).toBeUndefined()
    expect(extractCodexWorkingDir(
      'The docs mention gpt-5.6-sol max · D:\\Desktop\\workdemo · 0.145.0'
    )).toBeUndefined()
    expect(extractCodexWorkingDir('opened D:\\Desktop\\workdemo during the task')).toBeUndefined()
    expect(extractCodexWorkingDir(
      'gpt-5.6-sol max · D:\\Desktop\\Tests\\sample\\观察多个工作区… Goal achieved (1d 9h)'
    )).toBeUndefined()
    expect(extractCodexTruncatedWorkingDirName(
      'gpt-5.6-sol max · D:\\Desktop\\Tests\\sample\\观察多个工作区…'
    )).toBe('观察多个工作区')
    expect(extractCodexTruncatedWorkingDirName(
      'gpt-5.6-sol max · D:\\Desktop\\Tests\\sample\\观察多个工作区… Goal active (3h 43m)'
    )).toBe('观察多个工作区')
    expect(extractCodexTruncatedWorkingDirName(
      'gpt-5.6-sol max · D:\\Desktop\\Tests\\sample\\观察多个工作区… 0.145.0 Goal active (3h 43m)'
    )).toBe('观察多个工作区')
    expect(extractCodexTruncatedWorkingDirName(
      'gpt-5.6-sol max · D:\\Desktop\\Tests\\sample\\观察多个工作区，逐项核对目录图标是否为… Goal achieved (1d 9h)'
    )).toBe('观察多个工作区，逐项核对目录图标是否为')
  })
})

describe('R9.F1 antigravity parser (§3.1/§3.3)', () => {
  it('parses a representative agy running tail into in-progress events, never completion at startup', () => {
    const parser = new AntigravityParser()
    const startup = parseTail(parser, fixture('antigravity-startup.txt'))
    expect(startup.every(e => e.phase !== 'completed')).toBe(true)
    expect(startup.every(e => e.tool === 'antigravity')).toBe(true)
  })

  it('treats a spinner line as working, not completion', () => {
    const parser = new AntigravityParser()
    const events = parser.parseChunk('⠹ Working (3s)', agyContext())
    expect(events[0].phase).toBe('working')
    expect(events[0].eventType).not.toBe('completion')
  })

  it('only scores completion on a full finished phrase, not a bare word', () => {
    const parser = new AntigravityParser()
    expect(parser.parseChunk('done', agyContext())[0].phase).not.toBe('completed')
    expect(parser.parseChunk('Task completed successfully', agyContext())[0].phase).toBe('completed')
  })

  it('treats the agy> idle prompt as idle, not completion', () => {
    const parser = new AntigravityParser()
    const events = parser.parseChunk('agy>', agyContext())
    expect(events[0].phase).toBe('idle')
  })
})

describe('R9.F1 termination classification (§3.6)', () => {
  it('classifies completed with evidence when the tail shows a completion phrase and the task was active', () => {
    const task = makeTask({ everActive: true, monitorState: 'validating', status: { state: 'running', lastActivity: Date.now(), currentAction: 'Task completed successfully' } })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0.9, threshold: 0.8,
      contentTail: fixture('claude-completed-tail.txt'), recentOutput: 'Task completed successfully', now: Date.now(), idleDurationMs: 1000
    })
    expect(result.reason).toBe('completed')
    expect(result.evidence.length).toBeGreaterThan(0)
  })

  it('classifies error with an excerpt from a representative error tail', () => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0, threshold: 0.8,
      contentTail: fixture('claude-error-tail.txt'), recentOutput: '', now: Date.now(), idleDurationMs: 1000
    })
    expect(result.reason).toBe('error')
    expect(result.evidence).toMatch(/error|Traceback/i)
  })

  it('classifies stalled with stall-duration evidence when alive and long-idle without done/error', () => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task, processAlive: true, completionScore: 0, threshold: 0.8,
      contentTail: 'analyzing repository structure', recentOutput: '', now: Date.now(), idleDurationMs: 12 * 60 * 1000
    })
    expect(result.reason).toBe('stalled')
    expect(result.evidence).toMatch(/stall-duration>=\d+min/)
  })

  it('classifies killed when the process is gone without completion evidence', () => {
    const task = makeTask({ everActive: false })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0.9, threshold: 0.8,
      contentTail: fixture('gemini-startup.txt'), recentOutput: 'gemini>', now: Date.now(), idleDurationMs: 5000
    })
    expect(result.reason).toBe('killed')
  })

  // source: finding #32 — a clean completion mentioning "0 errors" / benign "error" words must NOT be
  // mislabelled terminationReason 'error'. ERROR_PHRASE_RE must match genuine failure SHAPES only.
  it('does not mislabel a clean completion that mentions "0 errors" / benign error words as error', () => {
    const task = makeTask({ everActive: true, monitorState: 'validating', status: { state: 'running', lastActivity: Date.now(), currentAction: 'Task completed successfully' } })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0.9, threshold: 0.8,
      contentTail: 'Build complete: 0 errors\nAll tests passed', recentOutput: 'Task completed successfully', now: Date.now(), idleDurationMs: 1000
    })
    expect(result.reason).toBe('completed')
  })

  it('does not mislabel a completion whose prompt asked for "error handling" as error', () => {
    const task = makeTask({ everActive: true, status: { state: 'running', lastActivity: Date.now(), currentAction: 'Done' } })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0.9, threshold: 0.8,
      contentTail: '> add error handling to the parser\nDone in 3.2s', recentOutput: 'Done', now: Date.now(), idleDurationMs: 1000
    })
    expect(result.reason).toBe('completed')
  })

  it('still classifies a genuine build/test failure tail as error', () => {
    const task = makeTask({ everActive: true })
    const result = classifyTermination({
      task, processAlive: false, completionScore: 0, threshold: 0.8,
      contentTail: 'Running: pnpm build\nError: build failed with 1 error', recentOutput: '', now: Date.now(), idleDurationMs: 1000
    })
    expect(result.reason).toBe('error')
  })
})

describe('R9.F1 state-machine invariants (§3.7)', () => {
  const base = makeTask({ status: { state: 'running', lastActivity: Date.now(), currentAction: 'working' } })

  it('flags progress=100 without completed (I1)', () => {
    expect(checkInvariants({ task: base, candidateState: 'running', candidateMonitorState: 'coding', progress: 100, trigger: 't', now: 1 }).violation?.rule).toBe('I1_PROGRESS_100_NOT_COMPLETED')
  })

  it('flags idle with non-zero progress (I2)', () => {
    expect(checkInvariants({ task: base, candidateState: 'idle', candidateMonitorState: 'idle', progress: 30, trigger: 't', now: 1 }).violation?.rule).toBe('I2_IDLE_NONZERO_PROGRESS')
  })

  it('flags a flip with no trigger (I5)', () => {
    expect(checkInvariants({ task: base, candidateState: 'running', candidateMonitorState: 'coding', progress: 50, trigger: '', now: 1 }).violation?.rule).toBe('I5_NO_TRIGGER')
  })

  it('flags cross-layer inconsistency (I6)', () => {
    expect(checkInvariants({ task: base, candidateState: 'idle', candidateMonitorState: 'coding', progress: 0, trigger: 't', now: 1 }).violation?.rule).toBe('I6_CROSS_LAYER_INCONSISTENT')
  })

  it('rolls back to the last stable state and records the violation on enforce', () => {
    const task = makeTask({ status: { state: 'running', lastActivity: Date.now(), currentAction: 'working', progressEstimate: { percentage: 60, phase: 'coding', phaseLabel: 'coding', elapsed: 1, confidence: 0.8 } } })
    const violation = enforceInvariants({
      task, candidateState: 'idle', candidateMonitorState: 'coding', progress: 0, trigger: 't', now: 5,
      lastStable: { state: 'coding', monitorState: 'coding', progress: 60 }, enabled: true
    })
    expect(violation?.rule).toBe('I6_CROSS_LAYER_INCONSISTENT')
    expect(task.status.state).toBe('coding')
    expect(task.invariantViolations?.[0].rule).toBe('I6_CROSS_LAYER_INCONSISTENT')
  })

  it('is a no-op when the flag is OFF (R8 behaviour)', () => {
    const task = makeTask()
    expect(enforceInvariants({ task, candidateState: 'idle', candidateMonitorState: 'coding', progress: 99, trigger: '', now: 1, enabled: false })).toBeNull()
    expect(task.invariantViolations).toBeUndefined()
  })
})
