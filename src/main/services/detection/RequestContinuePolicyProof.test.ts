import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

import { requestContinueConfigSchema, type RequestContinueArmState, type RequestContinueConfig } from '@shared/schemas/inject'
import type { InjectResult, TaskRun } from '@shared/schemas/r8-runtime'
import {
  RequestContinueScheduler,
  classifyRequestContinueRecoveryTarget,
  evaluateInjectGates,
  type RequestContinueGateInputs
} from './RequestContinueScheduler'
import {
  WatchdogActionExecutor,
  type WatchdogActionExecutorAdapters,
  type WatchdogRequestContinuePolicy
} from '../watchdog/ActionExecutor'
import type { WatchdogEvent, WatchdogInstance } from '../watchdog/WatchdogEngine'

const ENABLED = process.env.DEVHUB_REQUEST_CONTINUE_POLICY_PROOF === '1'

interface ProofCase {
  name: string
  passed: boolean
  details: unknown
  error?: string
}

interface PolicyProofReport {
  schemaVersion: 'devhub-request-continue-policy-proof-v1'
  generatedAt: string
  hostPlatform: NodeJS.Platform
  allPassed: boolean
  proofKind: 'machine-policy-proof'
  cases: ProofCase[]
  limitations: string[]
}

function monotonicSource(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms
    }
  }
}

function config(overrides: Partial<RequestContinueConfig> = {}): RequestContinueConfig {
  return requestContinueConfigSchema.parse({ enabled: true, ...overrides })
}

function passingGateInputs(inputConfig: RequestContinueConfig, overrides: Partial<RequestContinueGateInputs> = {}): RequestContinueGateInputs {
  return {
    spinnerPresent: false,
    cpuPct: 0,
    contentBusy: false,
    readTail: 'task stalled no progress\nwaiting for input',
    readAvailable: true,
    idleResamples: Array.from({ length: inputConfig.idleSampleCount }, () => 0),
    whitelisted: true,
    countdownCompleted: true,
    ...overrides
  }
}

const instance: WatchdogInstance = {
  instanceId: 'inst-request-continue',
  pid: 4321,
  processStartedAt: 123_456,
  alias: 'claude-main',
  tool: 'claude',
  mode: 'lenient',
  perPhase: { receivingInputMs: 1, thinkingMs: 1, runningMs: 1, awaitingHumanMs: 1 },
  enabledSources: ['stdout'],
  graceUntil: 0,
  state: 'stuck',
  consecutiveStuckCount: 1,
  lastHeartbeatAt: 0,
  lastAcceptedHeartbeatAt: 0,
  actionPolicy: 'restart',
  phase: 'running',
  createdAt: 0
}

function makeTask(): TaskRun {
  return {
    runId: 'run-request-continue',
    taskId: 'task-request-continue',
    row: { id: 'row-request-continue', tool: 'claude', allow_inject: true } as TaskRun['row'],
    status: 'running',
    attempts: 0,
    attemptCount: 0,
    maxRetry: 0,
    queuedAt: 10,
    startedAt: 10,
    endedAt: null,
    retryBackoffMs: null,
    nextRetryAt: null,
    exitCode: null,
    error: null,
    errorCode: null,
    errorMessage: null,
    parallelGroup: null,
    artifactsPath: null,
    injectActionId: null,
    recordingId: null
  } as TaskRun
}

function event(action: string): WatchdogEvent {
  return {
    eventId: `evt-request-continue-${action}`,
    type: 'action-taken',
    at: 1,
    instanceId: instance.instanceId,
    data: { action, reason: 'request-continue-policy-proof' }
  }
}

function injectOk(): InjectResult {
  return { actionId: 'inject-request-continue', success: true, error: null } as unknown as InjectResult
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error('expected an object record')
  return value as Record<string, unknown>
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function firstInjectCall(calls: unknown[]): Record<string, unknown> {
  const first = calls[0]
  if (!first) throw new Error('missing first inject call')
  return asRecord(first)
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

function buildR8Adapters(injectCalls: unknown[]): WatchdogActionExecutorAdapters {
  const task = makeTask()
  return {
    validateProcessIdentity: () => 'alive',
    listTasks: () => [task],
    completeTaskRun: () => task,
    markTaskAwaitingHuman: () => task,
    executeInject: async (input: unknown) => {
      injectCalls.push(input)
      return injectOk()
    },
    emitNotification: async () => ({ id: 'note-request-continue' } as never)
  }
}

function buildPolicyAdapters(input: {
  inputConfig: RequestContinueConfig
  gateInputs: RequestContinueGateInputs
  policyOverrides?: Partial<WatchdogRequestContinuePolicy>
  injectCalls: unknown[]
  gateDecisions: unknown[]
  nudgeRecords: unknown[]
}): WatchdogActionExecutorAdapters {
  const task = makeTask()
  const clock = monotonicSource()
  const scheduler = new RequestContinueScheduler({
    config: input.inputConfig,
    isEnabled: () => true,
    monotonicNow: clock.now
  })

  const taskKey = task.taskId ?? task.row.id
  return {
    validateProcessIdentity: () => 'alive',
    listTasks: () => [task],
    completeTaskRun: () => task,
    markTaskAwaitingHuman: () => task,
    executeInject: async (request: unknown) => {
      input.injectCalls.push(request)
      return injectOk()
    },
    executeManagedRequestContinue: async request => {
      input.injectCalls.push({ ...request, mode: 'managed-pty' })
      return { actionId: 'managed-inject-request-continue', success: true, error: null }
    },
    emitNotification: async () => ({ id: 'note-request-continue' } as never),
    getRequestContinuePolicy: ({ armState }) => {
      scheduler.arm(taskKey, armState)
      const snapshot = scheduler.snapshot(taskKey)
      return {
        enabled: true,
        text: input.inputConfig.text,
        armOn: input.inputConfig.armOn,
        cooldownReady: !scheduler.isCoolingDown(taskKey),
        nudgesRemaining: (snapshot?.gaveUp ?? false) === false && (snapshot?.nudgeCount ?? 0) < input.inputConfig.maxNudgesPerTask,
        ...input.policyOverrides
      }
    },
    evaluateRequestContinueGate: async ({ armState }: { armState: RequestContinueArmState }) => {
      scheduler.arm(taskKey, armState)
      const transition = scheduler.evaluateForInject(taskKey, input.gateInputs)
      input.gateDecisions.push(transition)
      if (transition.kind !== 'inject') {
        return { pass: false, vetoGate: transition.kind === 'veto' ? transition.gate : transition.kind }
      }
      return {
        pass: true,
        vetoGate: null,
        managedSessionId: '11111111-1111-4111-8111-111111111111',
        processStartedAt: 1_234_567
      }
    },
    recordRequestContinueNudge: ({ success }) => {
      const transition = scheduler.reportInjectResult(taskKey, { success })
      input.nudgeRecords.push(transition)
    }
  }
}

async function runProof(): Promise<PolicyProofReport> {
  const enabledConfig = config({ debounceMs: 0, cooldownMs: 90_000, maxNudgesPerTask: 3 })
  const cases: ProofCase[] = []

  cases.push(await captureCase('config-default-off-rejects-arm', () => {
    const disabledConfig = requestContinueConfigSchema.parse({})
    const scheduler = new RequestContinueScheduler({ config: disabledConfig, isEnabled: () => true, monotonicNow: monotonicSource().now })
    const transition = scheduler.arm('task-default-off', 'stalled')
    if (transition.kind !== 'rejected') throw new Error('default config must reject arming')
    assertCondition(transition.reason.includes('E_DISABLED'), 'default config rejection must be E_DISABLED')
    return { transition }
  }))

  cases.push(await captureCase('master-flag-off-rejects-arm', () => {
    const scheduler = new RequestContinueScheduler({ config: enabledConfig, isEnabled: () => false, monotonicNow: monotonicSource().now })
    const transition = scheduler.arm('task-flag-off', 'stalled')
    if (transition.kind !== 'rejected') throw new Error('master flag off must reject arming')
    assertCondition(transition.reason.includes('E_FLAG_OFF'), 'master flag rejection must be E_FLAG_OFF')
    return { transition }
  }))

  cases.push(await captureCase('read-unavailable-vetoes-blind-inject', () => {
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { readAvailable: false, readTail: 'task stalled no progress' }))
    assertCondition(result.pass === false, 'read-unavailable must veto')
    assertCondition(result.vetoGate === 'read-unavailable', 'veto gate must be read-unavailable')
    return { result }
  }))

  cases.push(await captureCase('spinner-vetoes-working-instance', () => {
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { spinnerPresent: true }))
    assertCondition(result.pass === false, 'spinner must veto')
    assertCondition(result.vetoGate === 'spinner-present', 'veto gate must be spinner-present')
    return { result }
  }))

  cases.push(await captureCase('no-stall-pattern-vetoes-untargeted-idle', () => {
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { readTail: 'all clear, prompt ready', readAvailable: true }))
    assertCondition(result.pass === false, 'untargeted idle must veto')
    assertCondition(result.vetoGate === 'no-stall-pattern', 'veto gate must be no-stall-pattern')
    return { result }
  }))

  cases.push(await captureCase('recoverable-network-error-targets-auto-continue', () => {
    const readTail = 'Fetch failed: ECONNRESET while calling model endpoint'
    const target = classifyRequestContinueRecoveryTarget(readTail)
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { readTail }))
    assertCondition(target.reason === 'recoverable-error', 'network error must be recoverable-error')
    assertCondition(target.errorKind === 'network', 'network error kind must be network')
    assertCondition(result.pass === true, 'recoverable network error must pass gates when idle/consented')
    assertCondition(result.targeted === true, 'recoverable network error must be targeted')
    return { target, result }
  }))

  cases.push(await captureCase('runtime-error-targets-auto-continue', () => {
    const readTail = 'Error: worker crashed while applying patch'
    const target = classifyRequestContinueRecoveryTarget(readTail)
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { readTail }))
    assertCondition(target.reason === 'recoverable-error', 'runtime error must be recoverable-error')
    assertCondition(target.errorKind === 'runtime', 'runtime error kind must be runtime')
    assertCondition(result.pass === true, 'recoverable runtime error must pass gates when idle/consented')
    assertCondition(result.targeted === true, 'recoverable runtime error must be targeted')
    return { target, result }
  }))

  cases.push(await captureCase('auth-quota-permission-errors-veto-auto-continue', () => {
    const tails = [
      ['auth', 'Please set an Auth method in your .gemini/settings.json OR specify GEMINI_API_KEY env variable.'],
      ['quota', '[429] RESOURCE_EXHAUSTED\nQuota exceeded for quota metric Generate requests.'],
      ['permission', 'Error: EACCES permission denied, open config.json']
    ] as const
    const results = tails.map(([expectedKind, readTail]) => {
      const target = classifyRequestContinueRecoveryTarget(readTail)
      const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { readTail }))
      assertCondition(target.reason === 'operator-action-required', `${expectedKind} must require operator action`)
      assertCondition(target.errorKind === expectedKind, `${expectedKind} error kind mismatch`)
      assertCondition(result.pass === false, `${expectedKind} must veto`)
      assertCondition(result.vetoGate === 'operator-action-required', `${expectedKind} veto gate must be operator-action-required`)
      return { target, result }
    })
    return { results }
  }))

  cases.push(await captureCase('whitelist-consent-vetoes-unapproved-target', () => {
    const result = evaluateInjectGates(enabledConfig, passingGateInputs(enabledConfig, { whitelisted: false }))
    assertCondition(result.pass === false, 'missing whitelist/consent must veto')
    assertCondition(result.vetoGate === 'whitelist-or-consent', 'veto gate must be whitelist-or-consent')
    return { result }
  }))

  cases.push(await captureCase('scheduler-all-gates-pass-then-cooling-blocks-reinject', () => {
    const clock = monotonicSource()
    const scheduler = new RequestContinueScheduler({ config: enabledConfig, isEnabled: () => true, monotonicNow: clock.now })
    scheduler.arm('task-pass', 'stalled')
    const inject = scheduler.evaluateForInject('task-pass', passingGateInputs(enabledConfig))
    assertCondition(inject.kind === 'inject', 'all gates must reach inject')
    const cooling = scheduler.reportInjectResult('task-pass', { success: true })
    assertCondition(cooling.kind === 'cooling', 'successful inject must enter cooling')
    clock.advance(89_999)
    const blocked = scheduler.evaluateForInject('task-pass', passingGateInputs(enabledConfig))
    assertCondition(blocked.kind === 'cooling', 'cooldown must block re-inject before 90s')
    return { inject, cooling, blocked }
  }))

  cases.push(await captureCase('watchdog-r8-restart-remains-byte-compatible', async () => {
    const injectCalls: unknown[] = []
    const executor = new WatchdogActionExecutor(buildR8Adapters(injectCalls))
    await executor.execute(event('restart'), [instance])
    assertCondition(injectCalls.length === 1, 'R8 restart path must inject once')
    const call = firstInjectCall(injectCalls)
    assertCondition(call.text === 'continue', 'R8 restart text must remain continue')
    assertCondition(call.mode === 'sendinput', 'R8 restart mode must remain sendinput')
    const fallback = call.modeFallback
    assertCondition(Array.isArray(fallback) && fallback.includes('clipboard-paste') && fallback.includes('uia'), 'R8 restart fallback must keep clipboard-paste/uia')
    return { injectRequest: call }
  }))

  cases.push(await captureCase('watchdog-policy-without-gate-evaluator-skips-auto-inject', async () => {
    const injectCalls: unknown[] = []
    const policy: WatchdogRequestContinuePolicy = {
      enabled: true,
      text: enabledConfig.text,
      armOn: enabledConfig.armOn,
      cooldownReady: true,
      nudgesRemaining: true
    }
    const adapters = buildR8Adapters(injectCalls)
    const executor = new WatchdogActionExecutor({
      ...adapters,
      getRequestContinuePolicy: () => policy
    })
    const result = await executor.execute(event('human-intervention'), [instance])
    assertCondition(injectCalls.length === 0, 'no gate evaluator must skip auto-inject')
    assertCondition(result.steps.some(step => step.kind === 'inject' && step.status === 'skipped'), 'result must record skipped inject step')
    return { steps: result.steps }
  }))

  cases.push(await captureCase('watchdog-policy-gate-veto-skips-inject', async () => {
    const injectCalls: unknown[] = []
    const gateDecisions: unknown[] = []
    const nudgeRecords: unknown[] = []
    const executor = new WatchdogActionExecutor(buildPolicyAdapters({
      inputConfig: enabledConfig,
      gateInputs: passingGateInputs(enabledConfig, { spinnerPresent: true }),
      injectCalls,
      gateDecisions,
      nudgeRecords
    }))
    const result = await executor.execute(event('human-intervention'), [instance])
    assertCondition(injectCalls.length === 0, 'spinner veto must skip inject')
    assertCondition(nudgeRecords.length === 0, 'skipped inject must not record a nudge')
    assertCondition(result.steps.some(step => step.kind === 'inject' && step.status === 'skipped'), 'result must record skipped inject step')
    return { gateDecisions, steps: result.steps }
  }))

  cases.push(await captureCase('watchdog-policy-gate-pass-uses-owned-managed-pty', async () => {
    const injectCalls: unknown[] = []
    const gateDecisions: unknown[] = []
    const nudgeRecords: unknown[] = []
    const executor = new WatchdogActionExecutor(buildPolicyAdapters({
      inputConfig: enabledConfig,
      gateInputs: passingGateInputs(enabledConfig),
      injectCalls,
      gateDecisions,
      nudgeRecords
    }))
    const result = await executor.execute(event('human-intervention'), [instance])
    assertCondition(injectCalls.length === 1, 'gate pass must inject once')
    const call = firstInjectCall(injectCalls)
    assertCondition(call.text === '请继续', 'policy text must be 请继续')
    assertCondition(call.mode === 'managed-pty', 'policy mode must be the gate-authorised managed PTY')
    assertCondition(call.managedSessionId === '11111111-1111-4111-8111-111111111111', 'policy write must retain the authorised managed session id')
    assertCondition(call.processStartedAt === 1_234_567, 'policy write must retain the authorised process generation')
    assertCondition(nudgeRecords.length === 1, 'successful auto-inject must record one nudge')
    return { injectRequest: call, gateDecisions, nudgeRecords, steps: result.steps }
  }))

  const report: PolicyProofReport = {
    schemaVersion: 'devhub-request-continue-policy-proof-v1',
    generatedAt: new Date().toISOString(),
    hostPlatform: process.platform,
    allPassed: cases.every(item => item.passed),
    proofKind: 'machine-policy-proof',
    cases,
    limitations: [
      'This proof runs the production scheduler and WatchdogActionExecutor policy path with deterministic local adapters.',
      'It proves request-continue policy gates and managed-session-bound write shape; it does not launch a real Windows ConPTY.',
      'The full 30-minute Claude oracle remains external-network dependent and is not covered by this proof.'
    ]
  }

  const reportPath = process.env.DEVHUB_REQUEST_CONTINUE_POLICY_REPORT
  if (reportPath) {
    const dir = dirname(reportPath)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }

  return report
}

describe.skipIf(!ENABLED)('request-continue policy proof artifact', () => {
  it('proves default-off, live gates, R8 compatibility, and managed-PTY write binding', async () => {
    const report = await runProof()
    expect(report.allPassed).toBe(true)
    expect(report.cases).toHaveLength(14)
  }, 20_000)
})
