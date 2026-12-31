import type { AITask } from '@shared/types-extended'

// source: 0602/01-spec §3.2 — anti-startup-false-complete "ever-active" gate.
//
// The gate operates at the STATE-TRANSITION layer (whether a task may FLIP to 'completed'),
// NOT at the raw completionScore layer. The existing weighted completion score is unchanged;
// this module only decides whether a task has been observed genuinely working at least once.
//
// A task is everActive once ANY of these real-activity signals is observed:
//   - cli phase in {thinking, coding, compiling, validating} (real parser progress)
//   - explicit managed/parser content signal shows in-progress / spinner present
// Raw CPU and generic process I/O are excluded: helpers, renderers, logs and caches can stay busy
// without an active AI request, so single-process or single-sample resource observations never open the gate.
// A never-active idle-at-startup task stays launched-idle and may NOT transition to completed.
//
// STARTUP-GRACE COMPATIBILITY:
//   `isInitializing` remains in the input contract for additive compatibility. Generic CPU never opens
//   the gate; only parser/content evidence may do so.

// Default startup grace (monotonic, ms). Long enough to cover model-load / JIT warm-up; aligns with
// (and intentionally exceeds) the 10s 'initializing' window in CompletionStateMachine.ts:56.
export const STARTUP_CPU_GRACE_MS = 10_000

export interface EverActiveInput {
  recentAvgCpu: number
  cpuActiveThreshold: number
  // Retained for compatibility; generic process I/O never proves AI activity.
  outputRate: number
  // monitor/task signals that indicate genuine in-progress work
  cliPhaseActive: boolean
  contentInProgress: boolean
  spinnerPresent: boolean
  // Retained for schema/caller compatibility. CPU-only activity is excluded in every lifecycle phase.
  isInitializing?: boolean
}

export type EverActiveReason = 'cpu-active' | 'output-rate' | 'cli-phase' | 'content-progress' | 'none'

/**
 * Evaluate whether the current observation cycle shows genuine activity. Returns the reason the
 * gate would flip true, or 'none' when no real-activity evidence is present this cycle.
 *
 * Raw CPU is kept for resource diagnostics/backward compatibility but never proves genuine AI work.
 */
export function evaluateActivity(input: EverActiveInput): EverActiveReason {
  // real-work signals first: these flip everActive even during the startup grace window.
  if (input.cliPhaseActive) return 'cli-phase'
  if (input.contentInProgress || input.spinnerPresent) return 'content-progress'
  return 'none'
}

/**
 * Fold a new observation into the task's persistent everActive flag. everActive is monotonic
 * (once a task has genuinely worked, it stays everActive for the rest of its life) so a task
 * that finishes and falls idle can still complete.
 */
export function updateEverActive(task: AITask, input: EverActiveInput): EverActiveReason {
  if (task.everActive) return task.everActiveReason ?? 'none'
  const reason = evaluateActivity(input)
  if (reason !== 'none') {
    task.everActive = true
    task.everActiveReason = reason
  }
  return reason
}

/**
 * The core gate: a task may only transition to 'completed' / enter the completion confirmation
 * window if it has been everActive. Returns true when completion must be SUPPRESSED.
 * When the gate flag is OFF, this always returns false (R8 behaviour).
 */
export function shouldSuppressCompletion(task: AITask, gateEnabled: boolean): boolean {
  if (!gateEnabled) return false
  return task.everActive !== true
}
