import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { requestContinueConfigSchema, type RequestContinueConfig } from '@shared/schemas/inject'
import {
  RequestContinueScheduler,
  buildGateInputsFromSamples,
  classifyRequestContinueRecoveryTarget,
  evaluateInjectGates,
  matchesStallPattern,
  type RequestContinueGateInputs,
  type RequestContinueSample
} from './RequestContinueScheduler'

// source: 0602/01-spec §8 (state machine gate branches + cooldown + give-up + sampled fixtures),
// §3.8, research/07 §5 (MONOTONIC-CLOCK via DI, NOT system-clock mocking). The fixtures are synthetic
// representative read-tail samples (see fixtures/README.md), NOT live captures; the scheduler runs its
// real production gate/state logic against them.
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
const fixture = (name: string): string => readFileSync(join(FIXTURE_DIR, name), 'utf8')

// A deterministic, MONOTONIC time source injected via DI. We advance it explicitly; we never mock the
// system clock (Date.now). This proves the scheduler's debounce/cooldown/give-up use a monotonic clock.
function monotonicSource(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000
  return { now: () => t, advance: (ms: number) => { t += ms } }
}

const baseConfig = (overrides: Partial<RequestContinueConfig> = {}): RequestContinueConfig =>
  requestContinueConfigSchema.parse({ enabled: true, ...overrides })

// Gate inputs that pass ALL six gates (idle, no spinner, stall pattern present, whitelisted, countdown done).
function passingGateInputs(config: RequestContinueConfig, overrides: Partial<RequestContinueGateInputs> = {}): RequestContinueGateInputs {
  return {
    spinnerPresent: false,
    cpuPct: 0,
    contentBusy: false,
    readTail: 'task stalled no progress\nwaiting for input',
    readAvailable: true,
    idleResamples: Array.from({ length: config.idleSampleCount }, () => 0),
    whitelisted: true,
    countdownCompleted: true,
    ...overrides
  }
}

function armedScheduler(config: RequestContinueConfig, clock = monotonicSource()) {
  const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: clock.now })
  scheduler.arm('task-1', 'stalled')
  return { scheduler, clock }
}

describe('RequestContinueScheduler state machine', () => {
  it('arm -> debounce -> gates -> inject -> cooling -> normal', () => {
    const config = baseConfig({ debounceMs: 6000, cooldownMs: 90000, maxNudgesPerTask: 3 })
    const { scheduler, clock } = armedScheduler(config)
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('armed')

    // Before debounce elapses, stays ARMED (does not reach RECOVERING).
    clock.advance(5999)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('armed')

    // After debounce, ARMED -> RECOVERING.
    clock.advance(1)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('recovering')

    // RECOVERING with all gates passing -> INJECTING.
    const injectTransition = scheduler.tick('task-1', passingGateInputs(config))
    expect(injectTransition.kind).toBe('inject')
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('injecting')

    // success -> COOLING.
    const cooling = scheduler.reportInjectResult('task-1', { success: true })
    expect(cooling.kind).toBe('cooling')
    expect(scheduler.isCoolingDown('task-1')).toBe(true)
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(1)

    // After cooldown, COOLING -> NORMAL.
    clock.advance(90000)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('normal')
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('normal')
  })

  it('cooldown blocks re-inject for 90s on the monotonic clock', () => {
    const config = baseConfig({ debounceMs: 0, cooldownMs: 90000 })
    const { scheduler, clock } = armedScheduler(config)
    scheduler.tick('task-1', passingGateInputs(config)) // -> recovering
    scheduler.tick('task-1', passingGateInputs(config)) // -> inject
    scheduler.reportInjectResult('task-1', { success: true }) // -> cooling

    // 89.999s: still cooling, NOT re-injectable.
    clock.advance(89_999)
    expect(scheduler.isCoolingDown('task-1')).toBe(true)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('cooling')

    // exactly 90s elapsed -> cooldown released to NORMAL.
    clock.advance(1)
    expect(scheduler.isCoolingDown('task-1')).toBe(false)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('normal')
  })

  it('gives up after maxNudgesPerTask and does not loop forever', () => {
    const config = baseConfig({ debounceMs: 0, cooldownMs: 100, maxNudgesPerTask: 2 })
    const { scheduler, clock } = armedScheduler(config)

    // nudge 1
    scheduler.tick('task-1', passingGateInputs(config))
    scheduler.tick('task-1', passingGateInputs(config))
    expect(scheduler.reportInjectResult('task-1', { success: true }).kind).toBe('cooling')
    clock.advance(100)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('normal')

    // re-arm for nudge 2 -> give up (nudgeCount reaches max).
    scheduler.arm('task-1', 'stalled')
    scheduler.tick('task-1', passingGateInputs(config))
    scheduler.tick('task-1', passingGateInputs(config))
    const giveUp = scheduler.reportInjectResult('task-1', { success: true })
    expect(giveUp.kind).toBe('give-up')
    expect(scheduler.snapshot('task-1')?.gaveUp).toBe(true)

    // After give-up, further ticks report give-up and re-arm is rejected (no spinning).
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('give-up')
    expect(scheduler.arm('task-1', 'stalled').kind).toBe('rejected')
  })

  it('INJECTING still-busy returns to RECOVERING without cooldown', () => {
    const config = baseConfig({ debounceMs: 0 })
    const { scheduler } = armedScheduler(config)
    scheduler.tick('task-1', passingGateInputs(config))
    scheduler.tick('task-1', passingGateInputs(config))
    expect(scheduler.reportInjectResult('task-1', { success: false, stillBusy: true }).kind).toBe('recovering')
    expect(scheduler.isCoolingDown('task-1')).toBe(false)
  })

  it('rolls back to a safe state on an illegal inject-result transition (HARD INVARIANT)', () => {
    const config = baseConfig({ debounceMs: 0 })
    const { scheduler } = armedScheduler(config)
    // task is RECOVERING (never authorised to INJECT); reporting a result is an invariant violation.
    scheduler.tick('task-1', passingGateInputs(config)) // -> recovering
    const rejected = scheduler.reportInjectResult('task-1', { success: true })
    expect(rejected.kind).toBe('rejected')
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(0)
  })

  it('gives up the recovery round after maxRecoveryMs instead of spinning', () => {
    const config = baseConfig({ debounceMs: 0, maxRecoveryMs: 30_000 })
    const { scheduler, clock } = armedScheduler(config)
    scheduler.tick('task-1', passingGateInputs(config)) // -> recovering
    // Keep vetoing (still busy) past the recovery window.
    clock.advance(30_000)
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('normal')
  })

  it('gives up after maxNoTargetStreak consecutive no-stall-pattern rounds (codex-watchdog max_no_target_streak)', () => {
    const config = baseConfig({ debounceMs: 0, maxRecoveryMs: 1_800_000, maxNoTargetStreak: 3 })
    const { scheduler } = armedScheduler(config)
    scheduler.tick('task-1', passingGateInputs(config)) // -> recovering
    // read available but no stall pattern -> gate (c) 'no-stall-pattern' veto each round.
    const noTarget = passingGateInputs(config, { readTail: 'all done, nothing to do here', readAvailable: true })
    // streak 1, 2 -> veto (still RECOVERING).
    expect(scheduler.tick('task-1', noTarget).kind).toBe('veto')
    expect(scheduler.tick('task-1', noTarget).kind).toBe('veto')
    // streak reaches 3 == maxNoTargetStreak -> give up the round back to NORMAL (no maxRecoveryMs wait).
    expect(scheduler.tick('task-1', noTarget).kind).toBe('normal')
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('normal')
  })

  it('a targeted (stall-pattern) hit resets the no-target streak so transient idle rounds do not give up', () => {
    const config = baseConfig({ debounceMs: 0, maxNoTargetStreak: 2 })
    const { scheduler } = armedScheduler(config)
    scheduler.tick('task-1', passingGateInputs(config)) // -> recovering
    const noTarget = passingGateInputs(config, { readTail: 'nothing here', readAvailable: true })
    expect(scheduler.tick('task-1', noTarget).kind).toBe('veto') // streak 1
    // a real stall tail resets the streak by reaching INJECT.
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('inject')
    scheduler.reportInjectResult('task-1', { success: false, stillBusy: true }) // back to recovering, streak reset
    expect(scheduler.tick('task-1', noTarget).kind).toBe('veto') // streak 1 again, NOT give-up
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('recovering')
  })

  it('evaluateForInject drives ARMED -> INJECTING through the live gates and vetoes a spinner tail', () => {
    const config = baseConfig({ debounceMs: 6000 })
    const { scheduler } = armedScheduler(config)
    // A working instance (spinner) must NOT reach INJECTING even though the watchdog already armed it.
    const busy = passingGateInputs(config, { spinnerPresent: true })
    expect(scheduler.evaluateForInject('task-1', busy).kind).toBe('veto')
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('recovering')
    // A genuinely stalled instance reaches INJECTING (debounce bypassed for the watchdog one-shot path).
    expect(scheduler.evaluateForInject('task-1', passingGateInputs(config)).kind).toBe('inject')
    expect(scheduler.snapshot('task-1')?.schedulerState).toBe('injecting')
  })

  it('evaluateForInject + reportInjectResult enforces the 90s cooldown across watchdog one-shot injects', () => {
    const config = baseConfig({ cooldownMs: 90_000, maxNudgesPerTask: 5 })
    const clock = monotonicSource()
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: clock.now })
    scheduler.arm('task-1', 'stalled')
    // first watchdog inject: gate passes -> INJECTING -> report success -> COOLING + nudgeCount 1.
    expect(scheduler.evaluateForInject('task-1', passingGateInputs(config)).kind).toBe('inject')
    expect(scheduler.reportInjectResult('task-1', { success: true }).kind).toBe('cooling')
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(1)
    // second watchdog action within 90s: re-arm is idempotent, the cooldown blocks the inject.
    scheduler.arm('task-1', 'stalled')
    clock.advance(89_999)
    expect(scheduler.evaluateForInject('task-1', passingGateInputs(config)).kind).toBe('cooling')
    // after 90s the cooldown releases and a fresh inject is authorised (nudgeCount advances to 2).
    clock.advance(1)
    expect(scheduler.evaluateForInject('task-1', passingGateInputs(config)).kind).toBe('inject')
    expect(scheduler.reportInjectResult('task-1', { success: true }).kind).toBe('cooling')
    expect(scheduler.snapshot('task-1')?.nudgeCount).toBe(2)
  })

  it('evaluateForInject + reportInjectResult gives up after maxNudgesPerTask on the watchdog one-shot path', () => {
    const config = baseConfig({ cooldownMs: 0, maxNudgesPerTask: 2 })
    const clock = monotonicSource()
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: clock.now })
    scheduler.arm('task-1', 'stalled')
    scheduler.evaluateForInject('task-1', passingGateInputs(config))
    expect(scheduler.reportInjectResult('task-1', { success: true }).kind).toBe('cooling')
    clock.advance(1)
    scheduler.arm('task-1', 'stalled')
    scheduler.evaluateForInject('task-1', passingGateInputs(config))
    // nudgeCount reaches maxNudgesPerTask -> give up, further arming rejected (no unbounded nudging).
    expect(scheduler.reportInjectResult('task-1', { success: true }).kind).toBe('give-up')
    expect(scheduler.snapshot('task-1')?.gaveUp).toBe(true)
    expect(scheduler.arm('task-1', 'stalled').kind).toBe('rejected')
  })
})

describe('the six inject gates (each independently vetoes injection)', () => {
  const config = baseConfig()

  it('gate (a): spinner present vetoes', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { spinnerPresent: true }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('spinner-present')
  })

  it('gate (b): CPU busy vetoes', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { cpuPct: 42 }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('cpu-or-content-busy')
  })

  it('gate (b): active content output vetoes', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { contentBusy: true }))
    expect(result.vetoGate).toBe('cpu-or-content-busy')
  })

  it('gate (c): no stall pattern (read available) is not targeted -> veto', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { readTail: 'all done, nothing here', readAvailable: true }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('no-stall-pattern')
  })

  it('gate (c): recoverable AI CLI network/runtime errors are targeted for request-continue', () => {
    for (const readTail of [
      'Fetch failed: ECONNRESET while calling model endpoint',
      'Error: worker crashed while applying patch'
    ]) {
      const result = evaluateInjectGates(config, passingGateInputs(config, { readTail, readAvailable: true }))
      expect(result.pass, readTail).toBe(true)
      expect(result.targeted, readTail).toBe(true)
      expect(result.vetoGate, readTail).toBeNull()
    }
  })

  it('gate (c): auth/quota/permission AI CLI errors require operator action and veto auto-continue', () => {
    for (const readTail of [
      'Please set an Auth method in your .gemini/settings.json OR specify GEMINI_API_KEY env variable.',
      '[429] RESOURCE_EXHAUSTED\nQuota exceeded for quota metric Generate requests.',
      'Error: EACCES permission denied, open config.json'
    ]) {
      const result = evaluateInjectGates(config, passingGateInputs(config, { readTail, readAvailable: true }))
      expect(result.pass, readTail).toBe(false)
      expect(result.targeted, readTail).toBe(false)
      expect(result.vetoGate, readTail).toBe('operator-action-required')
    }
  })

  it('gate (d): one busy idle re-sample short-circuits -> veto', () => {
    const samples = Array.from({ length: config.idleSampleCount }, () => 0)
    samples[1] = 80
    const result = evaluateInjectGates(config, passingGateInputs(config, { idleResamples: samples }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('idle-resample-busy')
  })

  it('gate (d): too few idle samples -> veto', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { idleResamples: [0] }))
    expect(result.vetoGate).toBe('idle-resample-busy')
  })

  it('gate (e): whitelist absent -> veto', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { whitelisted: false }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('whitelist-or-consent')
  })

  it('gate (f): countdown cancelled -> no inject', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config, { countdownCompleted: false }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('countdown-cancelled')
  })

  it('all gates pass -> INJECT (targeted)', () => {
    const result = evaluateInjectGates(config, passingGateInputs(config))
    expect(result.pass).toBe(true)
    expect(result.targeted).toBe(true)
    expect(result.vetoGate).toBeNull()
  })

  // source: U4 (deep-review hardening) — defense in depth. evaluateInjectGates must veto INTERNALLY
  // when readAvailable === false (never inject blind), regardless of the other (favourable) inputs, so
  // a future caller that forgets the external `if (!gateInputs.readAvailable)` SKIP cannot inject on a
  // dead/unread console. Before the fix this returned pass:true (gate (c) didn't veto on no-pattern when
  // readAvailable was false; idleResamples seeded with zeros passed gate (d); whitelist/countdown
  // defaulted true) and only the caller's separate SKIP prevented a blind inject.
  it('gate (0): readAvailable=false vetoes internally even when every other input is favourable', () => {
    const blindButFavourable: RequestContinueGateInputs = {
      // all other inputs are as favourable as possible (no spinner, idle CPU, whitelisted, countdown done)
      spinnerPresent: false,
      cpuPct: 0,
      contentBusy: false,
      readTail: null,
      readAvailable: false,
      idleResamples: Array.from({ length: config.idleSampleCount }, () => 0),
      whitelisted: true,
      countdownCompleted: true
    }
    const result = evaluateInjectGates(config, blindButFavourable)
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('read-unavailable')
    expect(result.targeted).toBe(false)
  })

  it('gate (0): a stale non-null readTail with readAvailable=false still vetoes (cannot trust the tail)', () => {
    // even if a caller left a previous tail string in place, readAvailable=false means we have no FRESH
    // read this cycle -> veto. The fail-safe SKIP must not depend on the tail being null.
    const result = evaluateInjectGates(config, passingGateInputs(config, { readAvailable: false, readTail: 'task stalled no progress' }))
    expect(result.pass).toBe(false)
    expect(result.vetoGate).toBe('read-unavailable')
  })
})

describe('matchesStallPattern (gate (c) stall-text discrimination)', () => {
  it('matches a BARE "Waiting for input" prompt with no co-occurring stall phrase (review idx2)', () => {
    // source: review idx2 — the old pattern required a (?:response|reply) after 'input', so a bare
    // 'Waiting for input' (a very common CLI awaiting-human prompt) matched NO stall pattern and a
    // genuine awaiting-human stall was vetoed by gate (c). The fixtures masked it by also containing a
    // 'task ... stalled' phrase (pattern 0). A standalone prompt must match on its own.
    expect(matchesStallPattern('Some output\nWaiting for input\n>')).toBe(true)
    expect(matchesStallPattern('waiting for input')).toBe(true)
  })

  it('still matches the response/reply/CJK/enter variants (no regression from idx2)', () => {
    for (const tail of [
      'waiting for response',
      'waiting for your response',
      'waiting for reply',
      'waiting for your reply',
      '等待输入',
      '等待回复',
      'Press enter to continue',
      '继续?'
    ]) {
      expect(matchesStallPattern(tail), tail).toBe(true)
    }
  })

  it('does not match unrelated running output', () => {
    expect(matchesStallPattern('compiling module 3 of 10')).toBe(false)
    expect(matchesStallPattern(null)).toBe(false)
  })

  it('classifies request-continue recovery targets by actionability', () => {
    expect(classifyRequestContinueRecoveryTarget('task stalled no progress')).toMatchObject({
      targeted: true,
      reason: 'stall-pattern',
      errorKind: null
    })
    expect(classifyRequestContinueRecoveryTarget('Fetch failed: ECONNRESET while calling model endpoint')).toMatchObject({
      targeted: true,
      reason: 'recoverable-error',
      errorKind: 'network'
    })
    expect(classifyRequestContinueRecoveryTarget('API key not valid. Please set an Auth method.')).toMatchObject({
      targeted: false,
      reason: 'operator-action-required',
      errorKind: 'auth'
    })
  })
})

describe('representative sampled fixtures (synthetic, not live captures)', () => {
  it('arms / matches stall pattern on STALLED tail samples of gemini, agy, claude', () => {
    expect(matchesStallPattern(fixture('gemini-stalled.txt'))).toBe(true)
    expect(matchesStallPattern(fixture('antigravity-stalled.txt'))).toBe(true)
    expect(matchesStallPattern(fixture('claude-stalled.txt'))).toBe(true)
  })

  it('does NOT match stall pattern on RUNNING (spinner) tail samples', () => {
    // Running tail samples carry a braille spinner -> gate (a) BUSY veto and no stall-pattern hit.
    for (const name of ['gemini-running.txt', 'antigravity-running.txt', 'claude-running.txt', 'codex-running.txt']) {
      const tail = fixture(name)
      const result = evaluateInjectGates(baseConfig(), {
        spinnerPresent: false,
        cpuPct: 0,
        contentBusy: false,
        readTail: tail,
        readAvailable: true,
        idleResamples: [0, 0, 0],
        whitelisted: true,
        countdownCompleted: true
      })
      // The spinner glyph in the running-tail sample trips the spinner veto first.
      expect(result.pass).toBe(false)
      expect(result.vetoGate).toBe('spinner-present')
    }
  })

  it('the scheduler reaches INJECT on a stalled tail sample but never on a running tail sample', () => {
    const config = baseConfig({ debounceMs: 0 })
    const stalledClock = monotonicSource()
    const stalled = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: stalledClock.now })
    stalled.arm('gemini', 'stalled')
    const stalledInputs: RequestContinueGateInputs = {
      spinnerPresent: false, cpuPct: 0, contentBusy: false,
      readTail: fixture('gemini-stalled.txt'), readAvailable: true,
      idleResamples: [0, 0, 0], whitelisted: true, countdownCompleted: true
    }
    stalled.tick('gemini', stalledInputs) // -> recovering
    expect(stalled.tick('gemini', stalledInputs).kind).toBe('inject')

    const runningClock = monotonicSource()
    const running = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: runningClock.now })
    running.arm('gemini', 'stalled')
    const runningInputs: RequestContinueGateInputs = {
      spinnerPresent: false, cpuPct: 0, contentBusy: false,
      readTail: fixture('gemini-running.txt'), readAvailable: true,
      idleResamples: [0, 0, 0], whitelisted: true, countdownCompleted: true
    }
    running.tick('gemini', runningInputs) // -> recovering
    expect(running.tick('gemini', runningInputs).kind).toBe('veto')
  })
})

describe('buildGateInputsFromSamples (live-sample folding fail-safe)', () => {
  it('folds a LATER unavailable resample into a fail-safe SKIP, not an idle CPU sample (review idx14)', () => {
    // source: review idx14 — the first-read 'never inject blind' fail-safe was applied ONLY to the FIRST
    // sample. If reads 2..N became unavailable (console handle died / read timeout) their cpu was pushed
    // as an idle 0 and skipped for the content comparison, so a console that DIED after the first read
    // could still pass all gates. A later unavailable read must now veto via readAvailable=false.
    const config = baseConfig({ idleSampleCount: 3 })
    const samples: RequestContinueSample[] = [
      { rawTail: 'task stalled no progress\nwaiting for input', available: true, cpuPct: 0 },
      { rawTail: null, available: false, cpuPct: null },
      { rawTail: null, available: false, cpuPct: null }
    ]
    const inputs = buildGateInputsFromSamples(config, samples)
    // readAvailable=false is the fail-safe signal the production caller (R8RuntimeService request-continue
    // gate) SKIPs on with vetoGate 'read-unavailable' BEFORE it ever calls evaluateForInject — exactly
    // the same path as the first-read-unavailable branch. Without the idx14 fix this would have been
    // readAvailable=true with idleResamples=[0,0,0] (idle), letting a DEAD console pass.
    expect(inputs.readAvailable).toBe(false)
    expect(inputs.readTail).toBeNull()
    expect(inputs.cpuPct).toBeNull()
    expect(inputs.contentBusy).toBe(false)
  })

  it('still produces a passing input when ALL resamples remain available and idle (no false veto)', () => {
    const config = baseConfig({ idleSampleCount: 3 })
    const stalled = 'task stalled no progress\nwaiting for input'
    const samples: RequestContinueSample[] = [
      { rawTail: stalled, available: true, cpuPct: 0 },
      { rawTail: stalled, available: true, cpuPct: 0 },
      { rawTail: stalled, available: true, cpuPct: 0 }
    ]
    const inputs = buildGateInputsFromSamples(config, samples)
    expect(inputs.readAvailable).toBe(true)
    expect(inputs.contentBusy).toBe(false)
    expect(evaluateInjectGates(config, inputs).pass).toBe(true)
  })

  it('first-read unavailable is also a fail-safe SKIP (existing contract preserved)', () => {
    const config = baseConfig({ idleSampleCount: 3 })
    const inputs = buildGateInputsFromSamples(config, [{ rawTail: null, available: false, cpuPct: null }])
    expect(inputs.readAvailable).toBe(false)
  })
})

describe('feature flag gating (R9.F1.requestContinue override OFF)', () => {
  it('arm/tick are rejected when the flag is OFF (nothing auto-injects)', () => {
    const config = baseConfig({ debounceMs: 0 })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => false, monotonicNow: () => 1 })
    expect(scheduler.arm('task-1', 'stalled').kind).toBe('rejected')
    expect(scheduler.tick('task-1', passingGateInputs(config)).kind).toBe('rejected')
  })

  it('arm rejected when config.enabled is false', () => {
    const config = requestContinueConfigSchema.parse({ enabled: false })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => 1 })
    expect(scheduler.arm('task-1', 'stalled').kind).toBe('rejected')
  })

  it('arm rejected for a state not in armOn', () => {
    const config = baseConfig({ armOn: ['stalled'] })
    const scheduler = new RequestContinueScheduler({ config, isEnabled: () => true, monotonicNow: () => 1 })
    expect(scheduler.arm('task-1', 'suspect').kind).toBe('rejected')
    expect(scheduler.arm('task-1', 'stalled').kind).toBe('armed')
  })
})
