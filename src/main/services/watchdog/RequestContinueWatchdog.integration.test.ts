import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { InjectResult, TaskRun } from '@shared/schemas/r8-runtime'
import { requestContinueConfigSchema, type RequestContinueConfig } from '@shared/schemas/inject'
import {
  RequestContinueScheduler,
  buildGateInputsFromSamples,
  evaluateInjectGates,
  type RequestContinueGateInputs,
  type RequestContinueSample
} from '../detection/RequestContinueScheduler'
import {
  WatchdogActionExecutor,
  type WatchdogActionExecutorAdapters,
  type WatchdogRequestContinueGateDecision,
  type WatchdogRequestContinuePolicy
} from './ActionExecutor'
import type { WatchdogEvent, WatchdogInstance } from './WatchdogEngine'

// source: 0602/01-spec §3.8 ①②③④ + §7 ASSERT_REQUEST_CONTINUE_CONSENT + §9 — END-TO-END proof that the
// REAL watchdog auto-inject path is gated by the REAL RequestContinueScheduler against a LIVE read-tail:
//   - a running (braille spinner) instance is NEVER injected (gate (a) veto on the watchdog path),
//   - two consecutive armed actions within the 90s cooldown produce EXACTLY ONE inject,
//   - the scheduler gives up after maxNudgesPerTask (no unbounded nudging).
// This wires WatchdogActionExecutor + RequestContinueScheduler with adapters mirroring R8RuntimeService,
// so the previously-dead evaluateInjectGates / cooldown / nudge math are exercised on the live path.
// R7-NO-MOCK: the read-tail comes from synthetic representative fixtures (see fixtures/README.md), NOT
// live captures; the REAL scheduler/gate logic runs against them. A genuine recorded-tail test (control
// sequences intact) is still owed before the §6.2 F1 gates are marked PASS.

const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
const fixture = (name: string): string => readFileSync(join(FIXTURE_DIR, name), 'utf8')

const instance: WatchdogInstance = {
  instanceId: 'inst-1',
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
  actionPolicy: 'human-intervention',
  phase: 'running',
  createdAt: 0
}

function makeTask(): TaskRun {
  return {
    runId: 'run-1',
    taskId: 'task-1',
    row: { id: 'row-1', tool: 'claude', allow_inject: true } as TaskRun['row'],
    status: 'running'
  } as TaskRun
}

function event(action: string): WatchdogEvent {
  return { eventId: `evt-${action}-${Math.random().toString(36).slice(2)}`, type: 'action-taken', at: 1, instanceId: 'inst-1', processStartedAt: instance.processStartedAt, data: { action, reason: 'heartbeat-timeout-final' } }
}

// Run the SAME production folding the live R8RuntimeService.buildRequestContinueGateInputs now uses
// (buildGateInputsFromSamples) against scripted read-tail + CPU samples. This is NOT a divergent
// duplicate: the production method reads the console tail idleSampleCount times + samples the scanner
// CPU, then calls buildGateInputsFromSamples — exactly what this drives. The samplesFor() seam below
// stands in for the ConsoleBridge read-tail + scanner-CPU seams.
function buildGateInputs(config: RequestContinueConfig, samples: readonly RequestContinueSample[]): RequestContinueGateInputs {
  return buildGateInputsFromSamples(config, samples)
}

// An IDLE instance: the same tail observed on every resample (no printable-content change) at idle CPU.
function idleSamples(config: RequestContinueConfig, rawTail: string | null, cpuPct = 0): RequestContinueSample[] {
  const count = Math.max(1, config.idleSampleCount)
  return Array.from({ length: count }, () => ({ rawTail, available: rawTail !== null, cpuPct }))
}

// Wire WatchdogActionExecutor adapters the way R8RuntimeService does, against a REAL scheduler.
// samplesFor() produces the scripted read-tail + CPU samples for one gate evaluation (the seam the
// production method fills from the owned managed-PTY tail x N + scanner CPU x N).
function wire(options: {
  config: RequestContinueConfig
  scheduler: RequestContinueScheduler
  samplesFor: () => RequestContinueSample[]
}): { adapters: WatchdogActionExecutorAdapters; executeInject: ReturnType<typeof vi.fn> } {
  const task = makeTask()
  const taskKey = task.taskId ?? task.row.id
  const executeInject = vi.fn(async () => ({ actionId: 'inj-1', success: true, error: null }))
  const adapters: WatchdogActionExecutorAdapters = {
    validateProcessIdentity: () => 'alive',
    listTasks: () => [task],
    completeTaskRun: () => task,
    markTaskAwaitingHuman: () => task,
    executeInject: async (): Promise<InjectResult> => ({ actionId: 'legacy-inject', success: true, error: null } as unknown as InjectResult),
    executeManagedRequestContinue: executeInject,
    emitNotification: vi.fn(async () => ({ id: 'note-1' } as never)),
    getRequestContinuePolicy: ({ armState }): WatchdogRequestContinuePolicy => {
      if (options.config.armOn.includes(armState)) options.scheduler.arm(taskKey, armState)
      const snapshot = options.scheduler.snapshot(taskKey)
      return {
        enabled: options.config.enabled,
        text: options.config.text,
        armOn: options.config.armOn,
        cooldownReady: !options.scheduler.isCoolingDown(taskKey),
        nudgesRemaining: (snapshot?.gaveUp ?? false) === false && (snapshot?.nudgeCount ?? 0) < options.config.maxNudgesPerTask
      }
    },
    evaluateRequestContinueGate: async ({ armState }): Promise<WatchdogRequestContinueGateDecision> => {
      if (!options.config.enabled || !options.config.armOn.includes(armState)) return { pass: false, vetoGate: 'flag-off' }
      options.scheduler.arm(taskKey, armState)
      const inputs = buildGateInputs(options.config, options.samplesFor())
      // SAFETY: read-screen unavailable -> SKIP (mirrors R8RuntimeService.evaluateRequestContinueGate).
      if (!inputs.readAvailable) return { pass: false, vetoGate: 'read-unavailable' }
      const transition = options.scheduler.evaluateForInject(taskKey, inputs)
      if (transition.kind === 'inject') {
        return {
          pass: true,
          vetoGate: null,
          managedSessionId: '11111111-1111-4111-8111-111111111111',
          processStartedAt: instance.processStartedAt
        }
      }
      return { pass: false, vetoGate: transition.kind === 'veto' ? transition.gate : transition.kind }
    },
    recordRequestContinueNudge: ({ success }) => {
      options.scheduler.reportInjectResult(taskKey, { success })
    }
  }
  return { adapters, executeInject }
}

describe('request-continue watchdog integration (REAL scheduler + live gate)', () => {
  it('SAFETY: a running (braille spinner) instance is NEVER auto-injected on the watchdog path', async () => {
    const config = requestContinueConfigSchema.parse({ enabled: true, debounceMs: 0 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => Date.now() })
    // a synthetic representative running tail carries a braille spinner -> gate (a) veto.
    const { adapters, executeInject } = wire({ config, scheduler, samplesFor: () => idleSamples(config, fixture('claude-running.txt')) })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(0)
  })

  it('a genuinely stalled instance IS injected, and a second action within 90s is SKIPPED by cooldown (exactly one inject)', async () => {
    let now = 1_000
    const config = requestContinueConfigSchema.parse({ enabled: true, debounceMs: 0, cooldownMs: 90_000, maxNudgesPerTask: 5 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => now })
    const { adapters, executeInject } = wire({ config, scheduler, samplesFor: () => idleSamples(config, fixture('claude-stalled.txt')) })
    const executor = new WatchdogActionExecutor(adapters)

    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).toHaveBeenCalledTimes(1)
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(1)
    expect(scheduler.isCoolingDown('task-1')).toBe(true)

    // second watchdog action 89.999s later: cooldown still active -> NO second inject.
    now += 89_999
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).toHaveBeenCalledTimes(1)

    // after 90s the cooldown releases -> a fresh inject is authorised.
    now += 1
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).toHaveBeenCalledTimes(2)
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(2)
  })

  it('gives up after maxNudgesPerTask -> no unbounded nudging on the watchdog path', async () => {
    let now = 1_000
    const config = requestContinueConfigSchema.parse({ enabled: true, debounceMs: 0, cooldownMs: 0, maxNudgesPerTask: 2 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => now })
    const { adapters, executeInject } = wire({ config, scheduler, samplesFor: () => idleSamples(config, fixture('claude-stalled.txt')) })
    const executor = new WatchdogActionExecutor(adapters)

    await executor.execute(event('human-intervention'), [instance]); now += 1
    await executor.execute(event('human-intervention'), [instance]); now += 1
    expect(scheduler.snapshot('task-1')?.gaveUp).toBe(true)
    expect(executeInject).toHaveBeenCalledTimes(2)

    // further actions never inject again (gave up).
    await executor.execute(event('human-intervention'), [instance])
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).toHaveBeenCalledTimes(2)
  })

  it('flag OFF (config disabled): the armed watchdog path never auto-injects', async () => {
    const config = requestContinueConfigSchema.parse({ enabled: false, debounceMs: 0 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => Date.now() })
    const { adapters, executeInject } = wire({ config, scheduler, samplesFor: () => idleSamples(config, fixture('claude-stalled.txt')) })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
  })

  it('SAFETY: read-screen unavailable -> SKIP (never inject blind without screen visibility)', async () => {
    const config = requestContinueConfigSchema.parse({ enabled: true, debounceMs: 0 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => Date.now() })
    // samplesFor returns an unavailable first read => read-screen unavailable.
    const { adapters, executeInject } = wire({ config, scheduler, samplesFor: () => idleSamples(config, null) })
    const executor = new WatchdogActionExecutor(adapters)
    await executor.execute(event('human-intervention'), [instance])
    expect(executeInject).not.toHaveBeenCalled()
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(0)
  })
})

// ==============================================================================================
// BUG 5 (audit): the live gate-input builder. The previous integration helper hardcoded
// cpuPct:null / contentBusy:false / idleResamples:[0,0,0] and so passed identically against the
// pre-fix code WITHOUT exercising the live wiring. These tests drive the REAL production folding
// (buildGateInputsFromSamples — the same function R8RuntimeService.buildRequestContinueGateInputs now
// calls) against scripted read-tail + CPU samples, then the REAL evaluateInjectGates. They prove:
//   (i)   a WORKING instance (stall phrase present but cpu busy OR printable content changing) is
//         VETOED by gate (b) cpu-or-content-busy -> NOT injected;
//   (ii)  a GENUINE stall (idle CPU, no printable content change, stall phrase, no spinner) injects;
//   (iii) C1: a cursor-blink / footer-redraw STALL whose RAW bytes change but whose PRINTABLE content
//         does NOT (control-stripped tails identical) is NOT falsely judged busy -> still injects;
//   (iv)  signals-unavailable (first read unavailable) -> fail-safe SKIP (readAvailable=false).
// ==============================================================================================
const ESC = String.fromCharCode(27)
describe('BUG 5: live request-continue gate inputs (real folding + real gates)', () => {
  const config = requestContinueConfigSchema.parse({ enabled: true, idleSampleCount: 3, idleCpuThresholdPct: 5 })
  const stalled = fixture('claude-stalled.txt') // carries a stall phrase, no spinner.

  it('(i) WORKING instance: busy CPU OR changing printable content is VETOED (not injected)', () => {
    // (i-a) a busy CPU sample on a stall-phrase tail -> gate (b) cpu-or-content-busy veto.
    const cpuBusy: RequestContinueSample[] = [
      { rawTail: stalled, available: true, cpuPct: 42 },
      { rawTail: stalled, available: true, cpuPct: 40 },
      { rawTail: stalled, available: true, cpuPct: 38 }
    ]
    const cpuResult = evaluateInjectGates(config, buildGateInputsFromSamples(config, cpuBusy))
    expect(cpuResult.pass).toBe(false)
    expect(cpuResult.vetoGate).toBe('cpu-or-content-busy')

    // (i-b) idle CPU but the PRINTABLE content grows across resamples (real new output) -> veto.
    const contentGrowing: RequestContinueSample[] = [
      { rawTail: stalled, available: true, cpuPct: 0 },
      { rawTail: `${stalled}\nReading src/db/schema.sql`, available: true, cpuPct: 0 },
      { rawTail: `${stalled}\nReading src/db/schema.sql\nEditing migration.ts`, available: true, cpuPct: 0 }
    ]
    const inputs = buildGateInputsFromSamples(config, contentGrowing)
    expect(inputs.contentBusy).toBe(true)
    const contentResult = evaluateInjectGates(config, inputs)
    expect(contentResult.pass).toBe(false)
    expect(contentResult.vetoGate).toBe('cpu-or-content-busy')
  })

  it('(ii) GENUINE stall: idle CPU + no printable change + stall phrase + no spinner -> INJECT', () => {
    const inputs = buildGateInputsFromSamples(config, idleSamples(config, stalled))
    expect(inputs.spinnerPresent).toBe(false)
    expect(inputs.contentBusy).toBe(false)
    expect(inputs.cpuPct).toBe(0)
    const result = evaluateInjectGates(config, inputs)
    expect(result.pass).toBe(true)
    expect(result.targeted).toBe(true)
  })

  it('(iii) C1: cursor-blink/footer-redraw STALL (raw bytes change, printable content does not) is NOT falsely vetoed', () => {
    // Each resample mutates ONLY control sequences (cursor hide/show + reposition/clear): a stalled CLI
    // redrawing its idle frame. RAW bytes differ every sample (pre-fix: contentBusy=true -> wrongly
    // vetoed, real stall NEVER nudged). Control-stripped content is identical -> contentBusy must be
    // false and the genuine stall still injects.
    const redrawSamples: RequestContinueSample[] = [
      { rawTail: `${stalled}${ESC}[?25l${ESC}[H`, available: true, cpuPct: 0 },
      { rawTail: `${stalled}${ESC}[?25h${ESC}[2J`, available: true, cpuPct: 0 },
      { rawTail: `${stalled}${ESC}[?25l${ESC}[1;1H`, available: true, cpuPct: 0 }
    ]
    // sanity: the raw bytes really do differ each sample (so the pre-fix RAW comparison would be busy).
    expect(redrawSamples[0].rawTail).not.toBe(redrawSamples[1].rawTail)
    const inputs = buildGateInputsFromSamples(config, redrawSamples)
    expect(inputs.contentBusy).toBe(false) // C1: control noise is NOT printable-content change.
    const result = evaluateInjectGates(config, inputs)
    expect(result.pass).toBe(true)
    expect(result.targeted).toBe(true)
  })

  it('(iv) signals-unavailable (first read unavailable) -> fail-safe readAvailable=false (caller SKIPs)', () => {
    const inputs = buildGateInputsFromSamples(config, [{ rawTail: null, available: false, cpuPct: null }])
    expect(inputs.readAvailable).toBe(false)
    expect(inputs.cpuPct).toBeNull()
    // the production caller (evaluateRequestContinueGate) returns vetoGate:'read-unavailable' on this.
  })
})
