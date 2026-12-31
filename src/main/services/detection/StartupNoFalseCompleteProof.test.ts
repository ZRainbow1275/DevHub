import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

import type { AITask } from '@shared/types-extended'
import type { AIToolType } from '@shared/types-extended'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'
import { AntigravityParser } from '../cli-parser/parsers/AntigravityParser'
import { buildContentSignal, contentIndicatesProgress, hasSpinner } from './ContentSignal'
import { completionPatterns } from './CompletionPatterns'
import { shouldSuppressCompletion, updateEverActive } from './EverActiveGate'
import { classifyTermination } from './TerminationClassifier'

const ENABLED = process.env.DEVHUB_STARTUP_NO_FALSE_COMPLETE_PROOF === '1'
const REPORT_PATH = process.env.DEVHUB_STARTUP_NO_FALSE_COMPLETE_REPORT
const REPRESENTATIVE_FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
const REAL_CLI_FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures', 'real-cli')

interface ProofCase {
  name: string
  passed: boolean
  details: unknown
  error?: string
}

interface StartupNoFalseCompleteReport {
  schemaVersion: 'devhub-startup-no-false-complete-proof-v1'
  generatedAt: string
  hostPlatform: NodeJS.Platform
  proofKind: 'real-readtail-fixture-replay-proof'
  allPassed: boolean
  summary: {
    caseCount: number
    failedCaseCount: number
    failedCases: string[]
  }
  cases: ProofCase[]
  limitations: string[]
}

interface FixtureSpec {
  tool: 'claude' | 'gemini' | 'codex' | 'antigravity'
  fileName: string
  expected: RegExp
  allowStrictCompletionPhrase: boolean
}

const FIXTURES: readonly FixtureSpec[] = [
  { tool: 'claude', fileName: 'claude-version-readtail.txt', expected: /\d+\.\d+\.\d+\s+\(Claude Code\)/i, allowStrictCompletionPhrase: false },
  { tool: 'gemini', fileName: 'gemini-version-readtail.txt', expected: /\d+\.\d+\.\d+/, allowStrictCompletionPhrase: false },
  { tool: 'codex', fileName: 'codex-version-readtail.txt', expected: /codex-cli\s+\d+\.\d+\.\d+/i, allowStrictCompletionPhrase: false },
  { tool: 'antigravity', fileName: 'antigravity-version-readtail.txt', expected: /\d+\.\d+\.\d+/, allowStrictCompletionPhrase: false },
  // A real non-interactive Claude print fixture contains "build complete". It intentionally proves the
  // ever-active gate still blocks completion when completion-like text appears before genuine activity.
  { tool: 'claude', fileName: 'claude-real-print.txt', expected: /build complete in 2\.3s/i, allowStrictCompletionPhrase: true }
]

const IDLE_STARTUP_PROMPT_FIXTURES: readonly FixtureSpec[] = [
  { tool: 'gemini', fileName: 'gemini-startup.txt', expected: /Gemini CLI[\s\S]*gemini>\s*$/i, allowStrictCompletionPhrase: false },
  { tool: 'antigravity', fileName: 'antigravity-startup.txt', expected: /Antigravity[\s\S]*agy>\s*$/i, allowStrictCompletionPhrase: false }
]

const CJK_PROMPT_PROSE_CASES = [
  '请分析失败原因，不要直接结束\nclaude>',
  '任务要求：补充错误处理章节\ncodex>',
  '列出异常场景覆盖矩阵\ngemini>'
] as const

const CJK_ERROR_SHAPE_CASES = [
  '错误: 构建失败',
  '失败：测试失败',
  '异常: 未处理的 Promise rejection',
  '测试失败: 3 个用例未通过'
] as const

const AI_CLI_ERROR_KIND_CASES = [
  {
    name: 'ai-cli-quota-rate-limit:error-kind',
    contentTail: '[429] RESOURCE_EXHAUSTED\nQuota exceeded for quota metric Generate requests.',
    expectedKind: 'quota'
  },
  {
    name: 'ai-cli-auth-missing:error-kind',
    contentTail: 'Please set an Auth method in your .gemini/settings.json OR specify GEMINI_API_KEY env variable.\nAPI key not valid.',
    expectedKind: 'auth'
  },
  {
    name: 'ai-cli-network-reset:error-kind',
    contentTail: 'Fetch failed: ECONNRESET while calling model endpoint',
    expectedKind: 'network'
  },
  {
    name: 'ai-cli-typescript-code-in-prompt:not-error',
    contentTail: 'User prompt: explain why TS2322 happens before editing\ncodex>'
  },
  {
    name: 'ai-cli-typescript-diagnostic:error-kind',
    contentTail: 'src/main/index.ts(42,7): error TS2322: Type string is not assignable to type number.',
    expectedKind: 'runtime'
  }
] as const

function fixtureText(fileName: string): string {
  return readFileSync(join(REAL_CLI_FIXTURE_DIR, fileName), 'utf8')
}

function representativeFixtureText(fileName: string): string {
  return readFileSync(join(REPRESENTATIVE_FIXTURE_DIR, fileName), 'utf8')
}

function makeTask(tool: FixtureSpec['tool'], now: number): AITask {
  const toolTypeByFixture: Record<FixtureSpec['tool'], AIToolType> = {
    claude: 'claude-code',
    gemini: 'gemini-cli',
    codex: 'codex',
    antigravity: 'antigravity'
  }
  return {
    id: `startup-proof-${tool}`,
    toolType: toolTypeByFixture[tool],
    pid: 8100,
    startTime: now - 5_000,
    status: { state: 'running', lastActivity: now - 4_000 },
    monitorState: 'idle',
    metrics: {
      cpuHistory: [0.3, 0.2, 0.2],
      outputLineCount: 0,
      lastOutputTime: now - 4_000,
      idleDuration: 4_000,
      outputRate: 0
    }
  }
}

function parseAntigravityTail(text: string, observedAt: number) {
  const parser = new AntigravityParser()
  return parser.parseChunk(text, {
    session: parseSessionSchema.parse({
      sessionId: 'startup-proof-antigravity-session',
      instanceId: 'startup-proof-antigravity-instance',
      tool: 'antigravity',
      strategy: 'line',
      startedAt: observedAt - 1_000,
      bytesProcessed: 0,
      eventsEmitted: 0,
      lastEventAt: null
    }),
    stream: 'stdout',
    observedAt
  })
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

async function captureCase(name: string, run: () => unknown | Promise<unknown>): Promise<ProofCase> {
  try {
    const details = await run()
    return { name, passed: true, details: details ?? {} }
  } catch (error) {
    return {
      name,
      passed: false,
      details: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function strictCompletionMatched(text: string): boolean {
  return completionPatterns(true).some(pattern => pattern.test(text))
}

function replayNeverActiveGate(tool: FixtureSpec['tool'], text: string, now: number): {
  strictCompletionMatch: boolean
  spinnerPresent: boolean
  contentProgress: boolean
  everActiveReason: string
  suppressesCompletion: boolean
  aliveReason: string
  exitedReason: string
} {
  const task = makeTask(tool, now)
  const signal = buildContentSignal({
    available: true,
    rawTail: text,
    events: [],
    observedAt: now
  })
  const everActiveReason = updateEverActive(task, {
    recentAvgCpu: 50,
    cpuActiveThreshold: 3,
    outputRate: 0,
    cliPhaseActive: false,
    contentInProgress: contentIndicatesProgress(signal),
    spinnerPresent: signal.spinnerPresent,
    isInitializing: true
  })
  const suppressesCompletion = shouldSuppressCompletion(task, true)
  const completionMatch = strictCompletionMatched(text)
  const aliveClassification = classifyTermination({
    task,
    processAlive: true,
    completionScore: completionMatch ? 1 : 0,
    threshold: 0.85,
    contentTail: text,
    recentOutput: text,
    now,
    idleDurationMs: 5_000
  })
  const exitedClassification = classifyTermination({
    task,
    processAlive: false,
    completionScore: completionMatch ? 1 : 0,
    threshold: 0.85,
    contentTail: text,
    recentOutput: text,
    now,
    idleDurationMs: 5_000
  })

  return {
    strictCompletionMatch: completionMatch,
    spinnerPresent: signal.spinnerPresent,
    contentProgress: contentIndicatesProgress(signal),
    everActiveReason,
    suppressesCompletion,
    aliveReason: aliveClassification.reason,
    exitedReason: exitedClassification.reason
  }
}

async function runProof(): Promise<StartupNoFalseCompleteReport> {
  const cases: ProofCase[] = []
  const now = 1_900_000_000_000

  for (const item of FIXTURES) {
    cases.push(await captureCase(`${item.tool}:${item.fileName}:real-readtail-startup-safe`, () => {
      const text = fixtureText(item.fileName)
      assertCondition(text.trim().length > 3, `${item.fileName} is empty`)
      assertCondition(item.expected.test(text), `${item.fileName} does not contain the expected real CLI token`)
      assertCondition(!text.toLowerCase().includes('synthetic'), `${item.fileName} is marked synthetic`)

      const replay = replayNeverActiveGate(item.tool, text, now)
      if (!item.allowStrictCompletionPhrase) {
        assertCondition(!replay.strictCompletionMatch, `${item.fileName} unexpectedly matched strict completion`)
      }
      assertCondition(!hasSpinner(text), `${item.fileName} unexpectedly contains a spinner`)
      assertCondition(replay.everActiveReason === 'none', `${item.fileName} flipped everActive during startup replay`)
      assertCondition(replay.suppressesCompletion === true, `${item.fileName} did not suppress never-active completion`)
      assertCondition(replay.aliveReason !== 'completed', `${item.fileName} classified live startup as completed`)
      assertCondition(replay.exitedReason !== 'completed', `${item.fileName} classified never-active process exit as completed`)

      return {
        tool: item.tool,
        fileName: item.fileName,
        charCount: text.length,
        excerpt: text.trim().slice(0, 160),
        allowStrictCompletionPhrase: item.allowStrictCompletionPhrase,
        replay
      }
    }))
  }

  for (const item of IDLE_STARTUP_PROMPT_FIXTURES) {
    cases.push(await captureCase(`${item.tool}:${item.fileName}:idle-startup-prompt-not-completed`, () => {
      const text = representativeFixtureText(item.fileName)
      assertCondition(text.trim().length > 3, `${item.fileName} is empty`)
      assertCondition(item.expected.test(text), `${item.fileName} does not contain the expected startup prompt shape`)

      const replay = replayNeverActiveGate(item.tool, text, now)
      assertCondition(!replay.strictCompletionMatch, `${item.fileName} unexpectedly matched strict completion`)
      assertCondition(!hasSpinner(text), `${item.fileName} unexpectedly contains a spinner`)
      assertCondition(replay.contentProgress === false, `${item.fileName} unexpectedly counted as content progress`)
      assertCondition(replay.everActiveReason === 'none', `${item.fileName} flipped everActive during startup idle prompt replay`)
      assertCondition(replay.suppressesCompletion === true, `${item.fileName} did not suppress never-active completion`)
      assertCondition(replay.aliveReason !== 'completed', `${item.fileName} classified live startup prompt as completed`)
      assertCondition(replay.exitedReason !== 'completed', `${item.fileName} classified never-active startup prompt exit as completed`)

      return {
        tool: item.tool,
        fileName: item.fileName,
        fixtureSource: 'representative-startup-prompt-fixture',
        charCount: text.length,
        excerpt: text.trim().slice(0, 160),
        replay
      }
    }))
  }

  for (const [index, contentTail] of CJK_PROMPT_PROSE_CASES.entries()) {
    cases.push(await captureCase(`cjk-prose-${index + 1}:not-error`, () => {
      const task = makeTask('claude', now)
      task.everActive = true
      const classification = classifyTermination({
        task,
        processAlive: false,
        completionScore: 0,
        threshold: 0.85,
        contentTail,
        recentOutput: contentTail,
        now,
        idleDurationMs: 5_000
      })
      assertCondition(classification.reason === 'killed', `CJK prompt prose misclassified as ${classification.reason}`)
      assertCondition(classification.source === 'process-gone', `CJK prompt prose used unexpected source ${classification.source}`)
      return {
        contentTail,
        classification
      }
    }))
  }

  for (const [index, contentTail] of CJK_ERROR_SHAPE_CASES.entries()) {
    cases.push(await captureCase(`cjk-error-shape-${index + 1}:error`, () => {
      const task = makeTask('claude', now)
      task.everActive = true
      const classification = classifyTermination({
        task,
        processAlive: false,
        completionScore: 0,
        threshold: 0.85,
        contentTail,
        recentOutput: contentTail,
        now,
        idleDurationMs: 5_000
      })
      assertCondition(classification.reason === 'error', `CJK error shape misclassified as ${classification.reason}`)
      assertCondition(classification.source === 'error-pattern', `CJK error shape used unexpected source ${classification.source}`)
      return {
        contentTail,
        classification
      }
    }))
  }

  for (const item of AI_CLI_ERROR_KIND_CASES) {
    cases.push(await captureCase(item.name, () => {
      const task = makeTask('gemini', now)
      task.everActive = true
      const classification = classifyTermination({
        task,
        processAlive: false,
        completionScore: 0,
        threshold: 0.85,
        contentTail: item.contentTail,
        recentOutput: item.contentTail,
        now,
        idleDurationMs: 5_000
      })
      if ('expectedKind' in item) {
        assertCondition(classification.reason === 'error', `${item.name} misclassified as ${classification.reason}`)
        assertCondition(classification.source === 'error-pattern', `${item.name} used unexpected source ${classification.source}`)
        assertCondition(classification.evidence.includes(`error-kind=${item.expectedKind}`), `${item.name} missed error-kind=${item.expectedKind}`)
      } else {
        assertCondition(classification.reason === 'killed', `${item.name} misclassified as ${classification.reason}`)
        assertCondition(classification.source === 'process-gone', `${item.name} used unexpected source ${classification.source}`)
      }
      return {
        contentTail: item.contentTail,
        classification
      }
    }))
  }

  cases.push(await captureCase('antigravity-non-frame-braille:not-content-progress', () => {
    const contentTail = '⣿ done\nscreen art ⣿⣿⣿\ndone ⠿'
    const events = parseAntigravityTail(contentTail, now)
    const signal = buildContentSignal({
      available: true,
      rawTail: contentTail,
      events,
      observedAt: now
    })
    const task = makeTask('antigravity', now)
    const everActiveReason = updateEverActive(task, {
      recentAvgCpu: 50,
      cpuActiveThreshold: 3,
      outputRate: 0,
      cliPhaseActive: false,
      contentInProgress: contentIndicatesProgress(signal),
      spinnerPresent: signal.spinnerPresent,
      isInitializing: true
    })
    const classification = classifyTermination({
      task,
      processAlive: false,
      completionScore: strictCompletionMatched(contentTail) ? 1 : 0,
      threshold: 0.85,
      contentTail,
      recentOutput: contentTail,
      now,
      idleDurationMs: 5_000
    })

    assertCondition(events.length === 3, `expected 3 parsed antigravity events, got ${events.length}`)
    assertCondition(events.every(event => event.payload?.kind !== 'spinner'), 'non-frame braille emitted a spinner event')
    assertCondition(events.every(event => event.progress !== 0.4), 'non-frame braille emitted spinner-only progress')
    assertCondition(!hasSpinner(contentTail), 'non-frame braille matched the shared spinner predicate')
    assertCondition(signal.spinnerPresent === false, 'non-frame braille set spinnerPresent=true')
    assertCondition(signal.progress === null, 'non-frame braille produced content progress')
    assertCondition(contentIndicatesProgress(signal) === false, 'non-frame braille counted as content progress')
    assertCondition(everActiveReason === 'none', `non-frame braille flipped everActive via ${everActiveReason}`)
    assertCondition(shouldSuppressCompletion(task, true) === true, 'non-frame braille disabled never-active completion suppression')
    assertCondition(classification.reason !== 'completed', `non-frame braille classified exit as ${classification.reason}`)

    return {
      contentTail,
      eventSummaries: events.map(event => ({
        line: event.line,
        phase: event.phase,
        eventType: event.eventType,
        progress: event.progress,
        payloadKind: event.payload?.kind
      })),
      signal,
      everActiveReason,
      classification
    }
  }))

  cases.push(await captureCase('validating-only:not-completed', () => {
    const contentTail = 'running final checks\nclaude>'
    const task = makeTask('claude', now)
    task.everActive = true
    task.monitorState = 'validating'
    task.status.currentAction = 'running final checks'
    const classification = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.2,
      threshold: 0.85,
      contentTail,
      recentOutput: 'running final checks',
      now,
      idleDurationMs: 5_000
    })
    assertCondition(classification.reason === 'killed', `validating-only task misclassified as ${classification.reason}`)
    assertCondition(classification.source === 'process-gone', `validating-only task used unexpected source ${classification.source}`)
    return {
      contentTail,
      completionScore: 0.2,
      classification
    }
  }))

  cases.push(await captureCase('validating-with-score:completed', () => {
    const contentTail = 'running final checks\nclaude>'
    const task = makeTask('claude', now)
    task.everActive = true
    task.monitorState = 'validating'
    task.status.currentAction = 'running final checks'
    const classification = classifyTermination({
      task,
      processAlive: false,
      completionScore: 0.9,
      threshold: 0.85,
      contentTail,
      recentOutput: 'running final checks',
      now,
      idleDurationMs: 5_000
    })
    assertCondition(classification.reason === 'completed', `validating with threshold score misclassified as ${classification.reason}`)
    assertCondition(classification.source === 'completion-score', `validating with threshold score used unexpected source ${classification.source}`)
    return {
      contentTail,
      completionScore: 0.9,
      classification
    }
  }))

  const report: StartupNoFalseCompleteReport = {
    schemaVersion: 'devhub-startup-no-false-complete-proof-v1',
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    proofKind: 'real-readtail-fixture-replay-proof',
    allPassed: cases.every(item => item.passed),
    summary: {
      caseCount: cases.length,
      failedCaseCount: cases.filter(item => !item.passed).length,
      failedCases: cases.filter(item => !item.passed).map(item => item.name)
    },
    cases,
    limitations: [
      'This proof replays live-captured ConsoleBridge read-tail fixtures plus deterministic startup prompt fixtures and does not open a new visible terminal.',
      'This proof is not an auth-backed live AI workload and does not replace the full 120s no-false-complete timing matrix.',
      'The Claude real-print fixture intentionally contains a completion-like phrase and proves the never-active gate blocks it from becoming completed.'
    ]
  }

  return report
}

function writeReport(report: StartupNoFalseCompleteReport): void {
  if (!REPORT_PATH) return
  const dir = dirname(REPORT_PATH)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

describe.skipIf(!ENABLED)('F1 startup no-false-complete proof (real read-tail fixtures, no visible terminal)', () => {
  it('writes a passing startup-safe replay artifact', async () => {
    const report = await runProof()
    writeReport(report)
    expect(report.allPassed).toBe(true)
  })
})
