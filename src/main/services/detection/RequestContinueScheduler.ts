import type {
  RequestContinueArmEntry,
  RequestContinueArmState,
  RequestContinueConfig,
  RequestContinueGate,
  RequestContinueSchedulerState
} from '@shared/schemas/inject'
import { hasSpinner, stripControlSequences } from './ContentSignal'
import { classifyTerminationErrorKind, type TerminationErrorKind } from './TerminationClassifier'

// source: 0602/01-spec §3.8 + research/04 §6 (codex-watchdog state machine) + research/07 §5
// (MONOTONIC-CLOCK Q-21.E.1, state-machine invariants 0503-15-H.1).
//
// RequestContinueScheduler is the self-driving loop that research/02 §5 flagged as missing (gap 1:
// no periodic scheduler; gap 3: restart-only trigger; gap: hardcoded 'continue' / no cooldown /
// no max-nudges). It ports the codex-watchdog §6 state machine:
//
//   NORMAL --(stall / external arm signal)--> ARMED
//   ARMED --(debounceMs settle)--> RECOVERING
//   RECOVERING --(all 6 gates pass)--> INJECTING
//   RECOVERING --(maxRecoveryMs elapsed / no source)--> NORMAL (give up round)
//   INJECTING --(success)--> COOLING(cooldownMs) --> NORMAL
//   INJECTING --(still busy / gate veto)--> RECOVERING
//
// HARD SAFETY INVARIANTS (the defining property of this feature):
//   - NEVER reach INJECTING without ALL SIX gates passing (illegal transition rejected -> rollback).
//   - NEVER re-INJECT during COOLING (cooldownUntilMonotonic guards re-arm).
//   - give-up after maxNudgesPerTask: the loop stops nudging and hands control back to NORMAL.
// ALL timing uses a MONOTONIC clock injected via DI (default performance.now); a wall-clock jump must
// never trigger spurious injection.

export type { RequestContinueSchedulerState, RequestContinueGate, RequestContinueArmState }

// The six inject gates, evaluated for a single arm cycle. A SKIP from ANY gate vetoes injection.
export interface RequestContinueGateInputs {
  // gate (a) spinner present in the read tail / title -> SKIP (BUSY veto, beats CPU-idle).
  spinnerPresent: boolean
  // gate (b) CPU busy above idleCpuThresholdPct OR content shows active output -> SKIP.
  cpuPct: number | null
  contentBusy: boolean
  // gate (c) the read-screen tail; only a stall pattern hit makes the target eligible (targeted).
  readTail: string | null
  readAvailable: boolean
  // gate (d) idle re-confirmation: short consecutive CPU samples; ANY busy sample short-circuits.
  idleResamples: readonly number[]
  // gate (e) whitelist membership + first-time confirmation (REUSE the existing inject consent surface).
  whitelisted: boolean
  // gate (f) a user-cancellable countdown; true once the countdown completed without cancel.
  countdownCompleted: boolean
}

export interface RequestContinueGateResult {
  pass: boolean
  // populated when a gate vetoes; null when all gates pass.
  vetoGate: RequestContinueGate | null
  // true when gate (c) matched a stall pattern (targeted injection). When false (and read available)
  // the target is not targeted even if otherwise idle.
  targeted: boolean
}

// source: research/04 §1(e) — stall/error text patterns (the "definitely stuck" strong signal).
// Conservative: a hit makes the target eligible; absence means NOT targeted (no blind idle injection).
const STALL_PATTERNS: readonly RegExp[] = [
  /(?:任务|task)[\s\S]{0,40}(?:停滞|卡死|无进展|stalled|stuck|no progress)/i,
  /(?:watchdog|autoteam)[\s\S]{0,80}(?:心跳停滞|任务卡死|no progress)/i,
  /RECOVERING[\s\S]{0,80}仍未就绪/i,
  /(?:auth_unavailable|quota)[\s\S]{0,80}(?:请继续|continue|retry|重试)/i,
  // a CLI input prompt waiting for the user with no spinner is the native "awaiting human" stall.
  // source: review idx2 — the old pattern made the 'input' alternative depend on a REQUIRED
  // (?:response|reply), so a bare 'Waiting for input' (a very common CLI prompt) matched NOTHING and the
  // gate (c) vetoed a genuine awaiting-human stall. The 'input' branch is now independent of the
  // response/reply branch so 'waiting for input' matches on its own (still matching 'waiting for
  // response', 'waiting for your reply', etc.). This also re-aligns with CompletionStateMachine
  // HUMAN_PROMPT_PATTERNS which arms on 'waiting for ... input'.
  /(?:waiting for (?:input|(?:your )?(?:response|reply))|等待(?:输入|回复)|press enter to continue|继续\?)/i
]

const OPERATOR_ACTION_ERROR_KINDS: ReadonlySet<TerminationErrorKind> = new Set(['auth', 'quota', 'permission'])
const RECOVERABLE_ERROR_KINDS: ReadonlySet<TerminationErrorKind> = new Set(['network', 'runtime'])

export interface RequestContinueRecoveryTarget {
  targeted: boolean
  reason: 'stall-pattern' | 'recoverable-error' | 'operator-action-required' | 'none'
  errorKind: TerminationErrorKind | null
}

export function classifyRequestContinueRecoveryTarget(tail: string | null): RequestContinueRecoveryTarget {
  if (!tail) return { targeted: false, reason: 'none', errorKind: null }

  const errorKind = classifyTerminationErrorKind(tail)
  if (errorKind && OPERATOR_ACTION_ERROR_KINDS.has(errorKind)) {
    return { targeted: false, reason: 'operator-action-required', errorKind }
  }
  if (errorKind && RECOVERABLE_ERROR_KINDS.has(errorKind)) {
    return { targeted: true, reason: 'recoverable-error', errorKind }
  }

  if (STALL_PATTERNS.some(pattern => pattern.test(tail))) {
    return { targeted: true, reason: 'stall-pattern', errorKind: null }
  }
  return { targeted: false, reason: 'none', errorKind: null }
}

export function matchesStallPattern(tail: string | null): boolean {
  return classifyRequestContinueRecoveryTarget(tail).targeted
}

// source: 0602/01-spec §3.8 ①②④ — fold the LIVE samples taken from the target (N console read-tails +
// N per-instance CPU samples over a short monotonic interval) into the six-gate inputs. Factored out
// of R8RuntimeService.buildRequestContinueGateInputs so the production path and its tests run the SAME
// code (no divergent duplicate). The samples are produced by the caller's read-tail / CPU seam.
//
// CRITICAL (C1 / 'never miss a real stall'): contentBusy compares the CONTROL-STRIPPED tail across
// resamples, NOT the raw bytes. A genuinely STALLED CLI still mutates its raw tail every frame (a
// blinking cursor toggle, an elapsed-time footer, an ANSI redraw) without printing new content — a RAW
// comparison would judge it busy and a real stall would NEVER be nudged. Stripping the SAME way the
// spinner gate does means contentBusy fires only on real new printable output; genuine new output still
// differs after stripping and is correctly flagged busy.
export interface RequestContinueSample {
  // raw console read-tail for this sample (null when this read was unavailable).
  rawTail: string | null
  available: boolean
  // per-instance CPU% for this sample (null when the scanner had no row for the PID; treated as 0 for
  // the idle-resample array so absence does not falsely register a busy CPU sample).
  cpuPct: number | null
}

export function buildGateInputsFromSamples(
  config: RequestContinueConfig,
  samples: readonly RequestContinueSample[]
): RequestContinueGateInputs {
  const first = samples[0]
  // read-screen unavailable on the FIRST read -> the caller fail-safe SKIPs; return a non-targeted
  // unavailable input (idle array sized to idleSampleCount so the shape is stable).
  if (!first || !first.available || first.rawTail === null) {
    return {
      spinnerPresent: false,
      cpuPct: null,
      contentBusy: false,
      readTail: null,
      readAvailable: false,
      idleResamples: Array.from({ length: config.idleSampleCount }, () => 0),
      whitelisted: true,
      countdownCompleted: true
    }
  }

  const rawTail = first.rawTail
  const clean = stripControlSequences(rawTail)
  const spinnerPresent = hasSpinner(rawTail) || hasSpinner(clean)

  const idleResamples: number[] = []
  let contentBusy = false
  let lastClean = clean
  // source: review idx14 — the first-read fail-safe ('never inject blind') was applied ONLY to the
  // FIRST sample. If reads 2..N become UNAVAILABLE (the console handle died / a transient read timeout)
  // their cpuPct ?? 0 was pushed as an IDLE (0) sample and skipped for the content-change comparison, so
  // a console that DIED after the first read could still pass all gates and be injected. Track any later
  // unavailable resample and, if seen, fail-safe SKIP exactly like the first-read branch (readAvailable
  // false -> caller vetoes with 'read-unavailable') rather than treating absence as idle.
  let anyResampleUnavailable = false
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i]
    if (i > 0 && (!sample.available || sample.rawTail === null)) {
      anyResampleUnavailable = true
    }
    // gate (b): a content change across resamples means the instance is producing PRINTABLE output.
    // Compare the control-stripped view (see C1 note above), skipping the first (it seeds lastClean).
    if (i > 0 && sample.available && sample.rawTail !== null) {
      const sampleClean = stripControlSequences(sample.rawTail)
      if (sampleClean !== lastClean) {
        contentBusy = true
        lastClean = sampleClean
      }
    }
    // gate (d): record each CPU sample; ANY busy sample short-circuits the idle gate downstream.
    idleResamples.push(sample.cpuPct ?? 0)
  }

  if (anyResampleUnavailable) {
    return {
      spinnerPresent: false,
      cpuPct: null,
      contentBusy: false,
      readTail: null,
      readAvailable: false,
      idleResamples: Array.from({ length: config.idleSampleCount }, () => 0),
      whitelisted: true,
      countdownCompleted: true
    }
  }

  return {
    spinnerPresent,
    // gate (b): the first real per-instance CPU sample (null only when the scanner has no row for the PID).
    cpuPct: first.cpuPct,
    contentBusy,
    readTail: rawTail,
    readAvailable: true,
    idleResamples,
    whitelisted: true,
    countdownCompleted: true
  }
}

/**
 * Evaluate the six inject gates in spec order. Injection proceeds ONLY when every gate passes.
 * The first failing gate short-circuits and is reported as the veto reason.
 */
export function evaluateInjectGates(config: RequestContinueConfig, inputs: RequestContinueGateInputs): RequestContinueGateResult {
  const skip = (gate: RequestContinueGate, targeted: boolean): RequestContinueGateResult => ({ pass: false, vetoGate: gate, targeted })

  // gate (0) DEFENSE-IN-DEPTH (U4): the read-screen tail was UNAVAILABLE -> NEVER inject blind.
  // Enforce the read-availability invariant INSIDE the evaluator (not only in the caller's external
  // SKIP) so a future second caller that forgets the external `if (!gateInputs.readAvailable)` check
  // cannot inject on a dead/unread console. Without an available read we cannot confirm the target is
  // stalled-and-idle (gate (c) targeting depends on real tail content), so the only safe verdict is a
  // veto, regardless of the other (possibly default-favourable) inputs. The external SKIP is kept too.
  if (inputs.readAvailable === false) return skip('read-unavailable', false)

  // gate (a): spinner present (in tail or title) -> BUSY veto. Beats CPU-idle (research/04 §5.1).
  const spinner = inputs.spinnerPresent || (typeof inputs.readTail === 'string' && hasSpinner(inputs.readTail))
  if (spinner) return skip('spinner-present', false)

  // gate (b): CPU busy above threshold OR content shows active output -> SKIP.
  const cpuBusy = typeof inputs.cpuPct === 'number' && inputs.cpuPct >= config.idleCpuThresholdPct
  if (cpuBusy || inputs.contentBusy) return skip('cpu-or-content-busy', false)

  // gate (c): read the ConsoleBridge tail; only a stall pattern or recoverable error makes the target
  // targeted. Operator-action errors (auth/quota/permission) are explicit non-targets so the loop does
  // not spam "请继续" when a user credential, quota, or permission fix is required.
  const target = classifyRequestContinueRecoveryTarget(inputs.readTail)
  if (target.reason === 'operator-action-required') return skip('operator-action-required', false)
  const targeted = target.targeted
  if (inputs.readAvailable && !targeted) return skip('no-stall-pattern', false)

  // gate (d): idle re-confirmation via idleSampleCount short samples; ANY busy sample short-circuits.
  const samples = inputs.idleResamples
  const enoughSamples = samples.length >= config.idleSampleCount
  const anyBusySample = samples.some(sample => sample >= config.idleCpuThresholdPct)
  if (!enoughSamples || anyBusySample) return skip('idle-resample-busy', targeted)

  // gate (e): whitelist membership + first-time confirmation (existing consent surface).
  if (config.whitelistRequired && !inputs.whitelisted) return skip('whitelist-or-consent', targeted)

  // gate (f): the user-cancellable countdown must have completed (not cancelled).
  if (!inputs.countdownCompleted) return skip('countdown-cancelled', targeted)

  return { pass: true, vetoGate: null, targeted }
}

export interface RequestContinueSchedulerOptions {
  config: RequestContinueConfig
  // Feature gate: when false NOTHING auto-injects. Read lazily so
  // a runtime flag flip is honoured.
  isEnabled: () => boolean
  // MONOTONIC clock (performance.now / process.hrtime), NOT Date.now. Injected for deterministic tests.
  monotonicNow?: () => number
  // observability hook (no telemetry; local only).
  audit?: (event: string, detail: Record<string, unknown>) => void
}

interface SchedulerTaskState {
  taskKey: string
  schedulerState: RequestContinueSchedulerState
  armState: RequestContinueArmState
  nudgeCount: number
  gaveUp: boolean
  lastGate: RequestContinueGate | null
  armedAtMonotonic: number | null
  recoveringSinceMonotonic: number | null
  cooldownUntilMonotonic: number | null
  updatedAtMonotonic: number
  // source: 01-spec §3.8 give-up '连续 0 目标' — consecutive RECOVERING rounds whose read-tail matched
  // no stall pattern (gate (c) veto). Reset whenever a targeted hit occurs.
  noTargetStreak: number
}

export type RequestContinueTransition =
  | { kind: 'armed'; taskKey: string; armState: RequestContinueArmState }
  | { kind: 'recovering'; taskKey: string }
  | { kind: 'inject'; taskKey: string; targeted: boolean; nudgeCount: number }
  | { kind: 'veto'; taskKey: string; gate: RequestContinueGate }
  | { kind: 'cooling'; taskKey: string; cooldownUntilMonotonic: number }
  | { kind: 'give-up'; taskKey: string; nudgeCount: number }
  | { kind: 'normal'; taskKey: string; reason: string }
  | { kind: 'rejected'; taskKey: string; reason: string }

export class RequestContinueScheduler {
  private readonly options: RequestContinueSchedulerOptions
  private readonly monotonicNow: () => number
  private config: RequestContinueConfig
  private readonly tasks = new Map<string, SchedulerTaskState>()

  constructor(options: RequestContinueSchedulerOptions) {
    this.options = options
    this.config = options.config
    this.monotonicNow = options.monotonicNow ?? (() => performance.now())
  }

  setConfig(config: RequestContinueConfig): void {
    this.config = config
  }

  /** Arm a task/tab as a candidate for the conservative loop. No-op when the feature flag is OFF. */
  arm(taskKey: string, armState: RequestContinueArmState): RequestContinueTransition {
    if (!this.options.isEnabled()) return { kind: 'rejected', taskKey, reason: 'E_FLAG_OFF:R9.F1.requestContinue disabled' }
    if (!this.config.enabled) return { kind: 'rejected', taskKey, reason: 'E_DISABLED:requestContinue config disabled' }
    if (!this.config.armOn.includes(armState)) return { kind: 'rejected', taskKey, reason: `E_ARM_NOT_ALLOWED:${armState}` }
    const now = this.monotonicNow()
    const existing = this.tasks.get(taskKey)
    if (existing?.gaveUp) return { kind: 'rejected', taskKey, reason: 'E_GAVE_UP:max nudges reached' }
    // Re-arming a task that is cooling or already armed is idempotent; the cooldown window is preserved.
    const next: SchedulerTaskState = existing
      ? { ...existing, armState, schedulerState: existing.schedulerState === 'normal' ? 'armed' : existing.schedulerState, armedAtMonotonic: existing.armedAtMonotonic ?? now, updatedAtMonotonic: now }
      : { taskKey, schedulerState: 'armed', armState, nudgeCount: 0, gaveUp: false, lastGate: null, armedAtMonotonic: now, recoveringSinceMonotonic: null, cooldownUntilMonotonic: null, updatedAtMonotonic: now, noTargetStreak: 0 }
    this.tasks.set(taskKey, next)
    this.options.audit?.('request-continue:armed', { taskKey, armState })
    return { kind: 'armed', taskKey, armState }
  }

  /** Disarm a task/tab; resets it to NORMAL and clears any nudge counter. */
  disarm(taskKey: string, reason = 'user-disarm'): RequestContinueTransition {
    this.tasks.delete(taskKey)
    this.options.audit?.('request-continue:disarmed', { taskKey, reason })
    return { kind: 'normal', taskKey, reason }
  }

  /**
   * Drive one scheduler tick for an armed task. This is the self-driving step the periodic loop calls
   * per cycle. It advances ARMED -> RECOVERING (after debounce), RECOVERING -> INJECTING (gates) or
   * gives up, and is a no-op for COOLING/NORMAL. The caller passes the live gate inputs; the scheduler
   * owns all state-machine + timing logic.
   */
  tick(taskKey: string, gateInputs: RequestContinueGateInputs): RequestContinueTransition {
    if (!this.options.isEnabled() || !this.config.enabled) return { kind: 'rejected', taskKey, reason: 'E_FLAG_OFF:R9.F1.requestContinue disabled' }
    const task = this.tasks.get(taskKey)
    if (!task) return { kind: 'rejected', taskKey, reason: 'E_NOT_ARMED:task not armed' }
    if (task.gaveUp) return { kind: 'give-up', taskKey, nudgeCount: task.nudgeCount }
    const now = this.monotonicNow()

    // COOLING -> NORMAL once the monotonic cooldown window elapses. While cooling, never re-inject.
    if (task.schedulerState === 'cooling') {
      if (task.cooldownUntilMonotonic !== null && now < task.cooldownUntilMonotonic) {
        return { kind: 'cooling', taskKey, cooldownUntilMonotonic: task.cooldownUntilMonotonic }
      }
      return this.toNormal(task, now, 'cooldown-elapsed')
    }

    if (task.schedulerState === 'normal') return { kind: 'normal', taskKey, reason: 'idle' }

    // ARMED -> RECOVERING after the debounce settle window (monotonic).
    if (task.schedulerState === 'armed') {
      const armedAt = task.armedAtMonotonic ?? now
      if (now - armedAt < this.config.debounceMs) return { kind: 'armed', taskKey, armState: task.armState }
      task.schedulerState = 'recovering'
      task.recoveringSinceMonotonic = now
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      this.options.audit?.('request-continue:recovering', { taskKey })
      return { kind: 'recovering', taskKey }
    }

    // RECOVERING: give up if the recovery window is exhausted (hand control back to NORMAL).
    if (task.schedulerState === 'recovering') {
      const since = task.recoveringSinceMonotonic ?? now
      if (now - since >= this.config.maxRecoveryMs) {
        return this.toNormal(task, now, 'max-recovery-elapsed')
      }
      const gates = evaluateInjectGates(this.config, gateInputs)
      if (!gates.pass) {
        task.lastGate = gates.vetoGate
        // source: 01-spec §3.8 give-up '连续 0 目标'. A gate-(c) 'no-stall-pattern' veto is a
        // no-target round; accumulate the streak and hand control back to NORMAL once it reaches
        // maxNoTargetStreak so we never spin for the full maxRecoveryMs window with no eligible target.
        if (gates.vetoGate === 'no-stall-pattern' || gates.vetoGate === 'operator-action-required') {
          task.noTargetStreak += 1
          if (task.noTargetStreak >= this.config.maxNoTargetStreak) {
            this.options.audit?.('request-continue:give-up-no-target', { taskKey, noTargetStreak: task.noTargetStreak })
            return this.toNormal(task, now, 'max-no-target-streak')
          }
        }
        task.updatedAtMonotonic = now
        this.tasks.set(taskKey, task)
        this.options.audit?.('request-continue:veto', { taskKey, gate: gates.vetoGate })
        return { kind: 'veto', taskKey, gate: gates.vetoGate as RequestContinueGate }
      }
      // All gates passed -> the only legal path to INJECTING. Mark INJECTING then count the nudge.
      // A targeted hit clears the no-target streak.
      task.noTargetStreak = 0
      task.schedulerState = 'injecting'
      task.lastGate = null
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      return { kind: 'inject', taskKey, targeted: gates.targeted, nudgeCount: task.nudgeCount }
    }

    // INJECTING handled by reportInjectResult; reaching here mid-INJECTING is a no-op snapshot.
    return { kind: 'rejected', taskKey, reason: 'E_INJECTING:awaiting inject result' }
  }

  /**
   * Drive an armed task through ARMED -> RECOVERING -> INJECTING in a single call, evaluating the SIX
   * gates against the supplied LIVE inputs. Returns the resulting transition. The watchdog one-shot
   * path uses this so its auto-injection is gated by the real spinner/CPU/content/stall/idle/countdown
   * vetoes (NOT a hard-coded all-pass stub) and is left in INJECTING only when every gate passes; the
   * caller MUST then call reportInjectResult so cooldown / nudge math runs from the legal INJECTING
   * state. Debounce is bypassed (the watchdog already established a stall) but the safety gates are not.
   */
  evaluateForInject(taskKey: string, gateInputs: RequestContinueGateInputs): RequestContinueTransition {
    if (!this.options.isEnabled() || !this.config.enabled) return { kind: 'rejected', taskKey, reason: 'E_FLAG_OFF:R9.F1.requestContinue disabled' }
    const task = this.tasks.get(taskKey)
    if (!task) return { kind: 'rejected', taskKey, reason: 'E_NOT_ARMED:task not armed' }
    if (task.gaveUp) return { kind: 'give-up', taskKey, nudgeCount: task.nudgeCount }
    const now = this.monotonicNow()
    // Respect the cooldown window: never re-arm into INJECTING while COOLING.
    if (task.schedulerState === 'cooling') {
      if (task.cooldownUntilMonotonic !== null && now < task.cooldownUntilMonotonic) {
        return { kind: 'cooling', taskKey, cooldownUntilMonotonic: task.cooldownUntilMonotonic }
      }
      this.toNormal(task, now, 'cooldown-elapsed')
    }
    // Promote ARMED -> RECOVERING without waiting for debounce (stall already confirmed by watchdog).
    if (task.schedulerState === 'armed' || task.schedulerState === 'normal') {
      task.schedulerState = 'recovering'
      task.recoveringSinceMonotonic = task.recoveringSinceMonotonic ?? now
      task.armedAtMonotonic = task.armedAtMonotonic ?? now
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      this.options.audit?.('request-continue:recovering', { taskKey, via: 'evaluate-for-inject' })
    }
    if (task.schedulerState !== 'recovering') {
      return { kind: 'rejected', taskKey, reason: `E_STATE:${task.schedulerState} not eligible for inject` }
    }
    return this.tick(taskKey, gateInputs)
  }

  /**
   * Report the outcome of an injection the scheduler authorised via a tick() 'inject' transition.
   * success -> COOLING(cooldownMs) and increment the nudge counter; give up once nudges >= max.
   * stillBusy -> back to RECOVERING (no cooldown), retry next cycle.
   * INVARIANT: this only advances a task that is in INJECTING; any other state is rejected + rolled
   * back to RECOVERING rather than injecting again.
   */
  reportInjectResult(taskKey: string, outcome: { success: boolean; stillBusy?: boolean }): RequestContinueTransition {
    const task = this.tasks.get(taskKey)
    if (!task) return { kind: 'rejected', taskKey, reason: 'E_NOT_ARMED:task not armed' }
    const now = this.monotonicNow()
    if (task.schedulerState !== 'injecting') {
      // Illegal transition: roll back to a safe state (RECOVERING) rather than injecting.
      const from = task.schedulerState
      task.schedulerState = 'recovering'
      task.recoveringSinceMonotonic = task.recoveringSinceMonotonic ?? now
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      this.options.audit?.('request-continue:invariant-rollback', { taskKey, from })
      return { kind: 'rejected', taskKey, reason: 'E_INVARIANT:inject result without INJECTING state' }
    }

    if (outcome.stillBusy === true) {
      task.schedulerState = 'recovering'
      task.recoveringSinceMonotonic = task.recoveringSinceMonotonic ?? now
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      return { kind: 'recovering', taskKey }
    }

    if (outcome.success) {
      task.nudgeCount += 1
      this.options.audit?.('request-continue:injected', { taskKey, nudgeCount: task.nudgeCount })
      if (task.nudgeCount >= this.config.maxNudgesPerTask) {
        task.gaveUp = true
        task.schedulerState = 'normal'
        task.armedAtMonotonic = null
        task.recoveringSinceMonotonic = null
        task.cooldownUntilMonotonic = null
        task.updatedAtMonotonic = now
        this.tasks.set(taskKey, task)
        this.options.audit?.('request-continue:give-up', { taskKey, nudgeCount: task.nudgeCount })
        return { kind: 'give-up', taskKey, nudgeCount: task.nudgeCount }
      }
      task.schedulerState = 'cooling'
      task.cooldownUntilMonotonic = now + this.config.cooldownMs
      task.recoveringSinceMonotonic = null
      task.updatedAtMonotonic = now
      this.tasks.set(taskKey, task)
      return { kind: 'cooling', taskKey, cooldownUntilMonotonic: task.cooldownUntilMonotonic }
    }

    // Inject failed (not busy, not success) -> back to RECOVERING to re-evaluate next cycle.
    task.schedulerState = 'recovering'
    task.recoveringSinceMonotonic = task.recoveringSinceMonotonic ?? now
    task.updatedAtMonotonic = now
    this.tasks.set(taskKey, task)
    return { kind: 'recovering', taskKey }
  }

  /** Snapshot of a task's arm-state, for the scheduler-state stream + diagnostics UI. */
  snapshot(taskKey: string): RequestContinueArmEntry | null {
    const task = this.tasks.get(taskKey)
    if (!task) return null
    return this.toArmEntry(task)
  }

  /** Snapshot of every tracked task. */
  list(): RequestContinueArmEntry[] {
    return [...this.tasks.values()].map(task => this.toArmEntry(task))
  }

  /** Whether a task is in COOLING (cannot be re-injected) at the current monotonic time. */
  isCoolingDown(taskKey: string): boolean {
    const task = this.tasks.get(taskKey)
    if (!task || task.schedulerState !== 'cooling' || task.cooldownUntilMonotonic === null) return false
    return this.monotonicNow() < task.cooldownUntilMonotonic
  }

  private toNormal(task: SchedulerTaskState, now: number, reason: string): RequestContinueTransition {
    task.schedulerState = 'normal'
    task.armedAtMonotonic = null
    task.recoveringSinceMonotonic = null
    task.cooldownUntilMonotonic = null
    task.lastGate = null
    task.noTargetStreak = 0
    task.updatedAtMonotonic = now
    this.tasks.set(task.taskKey, task)
    this.options.audit?.('request-continue:normal', { taskKey: task.taskKey, reason })
    return { kind: 'normal', taskKey: task.taskKey, reason }
  }

  private toArmEntry(task: SchedulerTaskState): RequestContinueArmEntry {
    return {
      taskKey: task.taskKey,
      schedulerState: task.schedulerState,
      armState: task.armState,
      nudgeCount: task.nudgeCount,
      gaveUp: task.gaveUp,
      lastGate: task.lastGate,
      armedAtMonotonic: task.armedAtMonotonic,
      cooldownUntilMonotonic: task.cooldownUntilMonotonic,
      updatedAtMonotonic: task.updatedAtMonotonic
    }
  }
}
