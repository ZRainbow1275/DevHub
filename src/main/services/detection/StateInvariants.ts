import type { AITask, AITaskState, AIMonitorState } from '@shared/types-extended'

// source: 0602/01-spec §3.7 (0503-15-H.1/H.2) — state-machine hard invariants + violation handling.
//
// Invariants enforced:
//   I1 progress=100% => state MUST be completed
//   I2 state=idle    => progress MUST be 0%
//   I3 state=error   => MUST carry an error message (currentAction)
//   I4 state=stuck   => MUST have stall-duration evidence (idleDuration >= N minutes)
//   I5 every flip MUST be triggered by >=1 signal (trigger recorded)
//   I6 cross-layer consistency: task layer idle while a working monitor phase is impossible
//   I7 flip interval >= N seconds (anti flip-storm) — enforced via the existing debounce + lastFlipAt
//
// Violation handling (H.2 B+D): degrade to 'unknown' (rolled back to last stable state) + record
// INVARIANT_VIOLATION on the task. Because AIMonitorState has no 'unknown' member (kept stable to
// preserve the outward 12-state enum), "degrade to unknown" is realized as a rollback to the last
// stable snapshot; the violation is recorded so it is observable.

const STUCK_MIN_MS = 10 * 60 * 1000

export interface StableSnapshot {
  state: AITaskState
  monitorState?: AIMonitorState
  progress: number
}

export interface InvariantCheckInput {
  task: AITask
  candidateState: AITaskState
  candidateMonitorState: AIMonitorState
  progress: number
  trigger: string
  now: number
}

export interface InvariantResult {
  violation: { rule: string; detail: string } | null
}

const WORKING_MONITOR_STATES = new Set<AIMonitorState>(['thinking', 'coding', 'compiling', 'validating', 'receiving-input'])

/** Pure invariant predicate check; returns the first violated rule or null. */
export function checkInvariants(input: InvariantCheckInput): InvariantResult {
  const { candidateState, candidateMonitorState, progress, task, trigger } = input

  // I5: a flip must be triggered by at least one signal.
  if (!trigger || trigger.trim().length === 0) {
    return { violation: { rule: 'I5_NO_TRIGGER', detail: 'state flip had no trigger signal' } }
  }

  // I1: progress=100% requires completed.
  if (progress >= 100 && candidateState !== 'completed' && candidateMonitorState !== 'completed') {
    return { violation: { rule: 'I1_PROGRESS_100_NOT_COMPLETED', detail: `progress=${progress} state=${candidateState}` } }
  }

  // I2: idle requires progress 0.
  if ((candidateState === 'idle' || candidateMonitorState === 'idle') && progress > 0) {
    return { violation: { rule: 'I2_IDLE_NONZERO_PROGRESS', detail: `state=idle progress=${progress}` } }
  }

  // I3: error requires an error message.
  if (candidateState === 'error' || candidateMonitorState === 'error') {
    const message = task.status.currentAction ?? ''
    if (message.trim().length === 0) {
      return { violation: { rule: 'I3_ERROR_NO_MESSAGE', detail: 'error state without an error message' } }
    }
  }

  // I4: stuck requires stall-duration evidence.
  if (candidateMonitorState === 'stuck' && task.metrics.idleDuration < STUCK_MIN_MS) {
    return { violation: { rule: 'I4_STUCK_NO_DURATION', detail: `idleDuration=${task.metrics.idleDuration}ms < ${STUCK_MIN_MS}ms` } }
  }

  // I6: cross-layer consistency — task idle while a working monitor phase is contradictory.
  if (candidateState === 'idle' && WORKING_MONITOR_STATES.has(candidateMonitorState)) {
    return { violation: { rule: 'I6_CROSS_LAYER_INCONSISTENT', detail: `task=idle monitor=${candidateMonitorState}` } }
  }

  return { violation: null }
}

/**
 * Enforce invariants for a candidate flip. On violation, roll the task back to `lastStable` and
 * record an INVARIANT_VIOLATION on the task. Returns the violation (or null when clean).
 * When `enabled` is false the check is skipped (R8 behaviour).
 */
export function enforceInvariants(
  input: InvariantCheckInput & { lastStable?: StableSnapshot; enabled: boolean }
): { rule: string; detail: string; rolledBackTo: string } | null {
  if (!input.enabled) return null
  const { violation } = checkInvariants(input)
  if (!violation) return null

  // Degrade to unknown == rollback to last stable state (H.2 B+D).
  const rollback = input.lastStable
  if (rollback) {
    input.task.status.state = rollback.state
    input.task.monitorState = rollback.monitorState
    if (input.task.status.progressEstimate) {
      input.task.status.progressEstimate.percentage = rollback.progress
    }
  }
  const rolledBackTo = rollback ? `${rollback.state}/${rollback.monitorState ?? 'none'}` : 'none'

  const entry = { rule: violation.rule, detail: violation.detail, detectedAt: input.now, rolledBackTo }
  if (!input.task.invariantViolations) input.task.invariantViolations = []
  input.task.invariantViolations.push(entry)
  // bound the violation log
  if (input.task.invariantViolations.length > 50) {
    input.task.invariantViolations = input.task.invariantViolations.slice(-50)
  }
  return { ...violation, rolledBackTo }
}
