import type { AITask } from '@shared/types-extended'
import type { TerminationClassification, TerminationReason } from '@shared/schemas/ai-detection-r9'
import { stripControlSequences } from './ContentSignal'
import { completionPatterns } from './CompletionPatterns'

// source: 0602/01-spec §3.6 — termination reason identification.
// On process disappearance / stall, take the last read-screen tail + recent output and classify
// terminationReason in {completed, error, stalled, killed, unknown} with an evidence excerpt.
//   - completion phrase + everActive  -> completed
//   - error / exception / traceback   -> error (with excerpt)
//   - long no-activity, no done/error, process still alive -> stalled (with stall-duration proof)
//   - PID died with no completion evidence -> killed
//   - otherwise -> unknown

// source: 01-spec §3.6 + CompletionPatterns.ts strict-anchoring — match GENUINE failure SHAPES, not the
// bare word "error"/"failed" anywhere in the echoed prompt/tail. A clean completion mentioning
// "0 errors" / "no errors" / "error handling" / "fix the exception" must NOT be mislabelled 'error'.
// Shapes: line-leading Error:/Traceback/panic:/FAILED, a non-zero exit/error/failure count, build/test
// failed, and the structural state signals (task.status.state==='error'). CJK error words must also be
// shaped as line-leading labels / build-test failure lines; prompt prose such as "失败原因" / "错误处理"
// / "异常场景" is not termination evidence by itself.
const ERROR_PHRASE_RE = new RegExp(
  [
    '^[\\s>]*Error:', // line-leading "Error:"
    '^[\\s>]*Traceback \\(most recent call last\\)',
    '^[\\s>]*panic:',
    '^[\\s>]*(FAILED|FAIL)\\b',
    '\\b(exit code|exited with)\\s+(?!0\\b)\\d+', // non-zero exit code
    '\\b([1-9]\\d*)\\s+(errors?|failures?)\\b', // a non-zero count of errors/failures
    '\\bbuild\\s+failed\\b',
    '\\btests?\\s+failed\\b',
    '\\berror\\s+TS\\d{3,}\\b', // TypeScript compiler shape, not a prompt that merely mentions TS2322.
    '\\b(?:RESOURCE_EXHAUSTED|quota exceeded|rate limit(?:ed)?|too many requests|HTTP\\s*429|\\[429\\]|status\\s*429)\\b',
    '\\b(?:API key not valid|invalid API key|GEMINI_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|not authenticated|unauthorized|forbidden|login required|Please set an Auth method)\\b',
    '\\b(?:permission denied|access denied|operation not permitted|EACCES|EPERM)\\b',
    '\\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network error|connection timed out|socket hang up|TLS handshake|SSL error)\\b',
    '^[\\s>]*(?:错误|失败|异常)\\s*[:：]',
    '^[\\s>]*(?:构建|编译|测试|运行|执行)\\s*(?:失败|错误|异常)\\s*[:：]?'
  ].join('|'),
  'im'
)

const STALL_MIN_MS = 10 * 60 * 1000 // 0503-15-H invariant: stuck requires >= N minutes of no progress.
export type TerminationErrorKind = 'auth' | 'quota' | 'permission' | 'network' | 'runtime'

const ERROR_KIND_PATTERNS: ReadonlyArray<{ kind: TerminationErrorKind; pattern: RegExp }> = [
  {
    kind: 'auth',
    pattern: /\b(?:API key not valid|invalid API key|GEMINI_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|not authenticated|unauthorized|forbidden|login required|Please set an Auth method)\b/i
  },
  {
    kind: 'quota',
    pattern: /\b(?:RESOURCE_EXHAUSTED|quota exceeded|rate limit(?:ed)?|too many requests|HTTP\s*429|\[429\]|status\s*429)\b/i
  },
  {
    kind: 'permission',
    pattern: /\b(?:permission denied|access denied|operation not permitted|EACCES|EPERM)\b/i
  },
  {
    kind: 'network',
    pattern: /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network error|connection timed out|socket hang up|TLS handshake|SSL error)\b/i
  }
]

function lastEvidence(text: string, max = 600): string {
  const clean = stripControlSequences(text).trim()
  if (clean.length <= max) return clean
  return clean.slice(-max)
}

function hasStrictCompletionPhrase(text: string): boolean {
  if (!text.trim()) return false
  return completionPatterns(true).some(pattern => pattern.test(text))
}

function classifyErrorKind(text: string): TerminationErrorKind {
  for (const item of ERROR_KIND_PATTERNS) {
    if (item.pattern.test(text)) return item.kind
  }
  return 'runtime'
}

export function classifyTerminationErrorKind(text: string | null | undefined): TerminationErrorKind | null {
  const value = text ?? ''
  if (!ERROR_PHRASE_RE.test(value)) return null
  return classifyErrorKind(value)
}

function errorEvidence(text: string): string {
  const excerpt = lastEvidence(text)
  const kind = classifyTerminationErrorKind(text) ?? 'runtime'
  return excerpt ? `error-kind=${kind};${excerpt}` : `error-kind=${kind}`
}

export interface TerminationInput {
  task: AITask
  // process still observed alive at classification time (stall vs killed disambiguation).
  processAlive: boolean
  completionScore: number
  threshold: number
  // most recent read-screen content tail (may be empty when read-screen unavailable).
  contentTail: string
  // recent window-title / currentAction text.
  recentOutput: string
  now: number
  idleDurationMs: number
  // source: U1 (deep-review hardening) — caller-supplied evidence that the task PREVIOUSLY reached
  // completion (e.g. a peak completion score crossed the threshold earlier, or a prior 'completed'
  // signal latched). Optional + defaults false so existing callers (AITaskTracker) compile unchanged.
  // A genuinely COMPLETED task whose completion phrase has SCROLLED OUT of the read-tail and whose
  // live completionScore has DECAYED would otherwise be mislabelled 'killed' on clean exit (step 4);
  // when everCompleted is true (or the task itself carries durable completion evidence), prefer
  // 'completed' over 'killed'.
  everCompleted?: boolean
}

// source: U1 — durable prior-completion evidence the TASK ITSELF carries, independent of the (possibly
// decayed) live completionScore / (possibly scrolled-off) content tail. Used so a clean exit after a
// real completion is classified 'completed' rather than 'killed'. Read-only; no new task fields needed.
function taskHasPriorCompletionEvidence(task: AITask): boolean {
  if (task.monitorState === 'completed') return true
  if (task.terminationReason === 'completed') return true
  if (task.status.state === 'completed') return true
  if ((task.status.progressEstimate?.percentage ?? 0) >= 100) return true
  if ((task.status.progress ?? 0) >= 100) return true
  return false
}

export function classifyTermination(input: TerminationInput): TerminationClassification {
  const { task } = input
  const haystack = `${input.contentTail}\n${input.recentOutput}`.trim()
  const everActive = task.everActive === true

  // 1) explicit error text wins (so an errored finish is never mislabelled completed).
  if (ERROR_PHRASE_RE.test(haystack) || task.status.state === 'error' || task.monitorState === 'error') {
    return {
      reason: 'error',
      evidence: errorEvidence(haystack || input.recentOutput),
      source: 'error-pattern',
      everActive,
      classifiedAt: input.now
    }
  }

  // 2) completion phrase + genuine prior activity -> completed.
  // `validating` is only a confirmation/intermediate monitor state. It must not, by itself, turn a
  // process-gone verdict into `completed`; require a strict completion phrase, a completed state, a
  // current threshold-crossing score, or durable prior-completion evidence in step 4.
  const hasContentCompletionEvidence = hasStrictCompletionPhrase(haystack)
  const hasCompletionEvidence = hasContentCompletionEvidence ||
    task.monitorState === 'completed' ||
    input.completionScore >= input.threshold
  if (hasCompletionEvidence && everActive) {
    return {
      reason: 'completed',
      evidence: lastEvidence(haystack || input.recentOutput),
      source: hasContentCompletionEvidence ? 'content-tail' : 'completion-score',
      everActive,
      classifiedAt: input.now
    }
  }

  // 3) process still alive + long idle, no completion/error -> stalled (with duration proof).
  if (input.processAlive && input.idleDurationMs >= STALL_MIN_MS) {
    const minutes = Math.floor(input.idleDurationMs / 60000)
    return {
      reason: 'stalled',
      evidence: `stall-duration>=${minutes}min;${lastEvidence(haystack, 400)}`,
      source: 'cpu-stall',
      everActive,
      classifiedAt: input.now
    }
  }

  // 4) PID gone. Before defaulting to 'killed', check for DURABLE prior-completion evidence: a task
  // that genuinely finished may have its completion phrase scrolled out of the tail AND a decayed live
  // completionScore by the time the CLI exits cleanly. source: U1 — prefer 'completed' over 'killed'
  // when everCompleted was signalled by the caller OR the task itself latched completion. A not-alive
  // task with NO such evidence still classifies 'killed' (unchanged behaviour).
  if (!input.processAlive) {
    const everCompleted = input.everCompleted === true || taskHasPriorCompletionEvidence(task)
    if (everCompleted) {
      return {
        reason: 'completed',
        evidence: lastEvidence(haystack || input.recentOutput) || 'process exited after prior completion',
        source: 'completion-score',
        everActive,
        classifiedAt: input.now
      }
    }
    return {
      reason: 'killed',
      evidence: lastEvidence(haystack || input.recentOutput) || 'process exited without completion evidence',
      source: 'process-gone',
      everActive,
      classifiedAt: input.now
    }
  }

  return {
    reason: 'unknown',
    evidence: lastEvidence(haystack || input.recentOutput),
    source: 'unknown',
    everActive,
    classifiedAt: input.now
  }
}

/** Map a termination reason to the legacy AITaskHistory status (completed|error|cancelled). */
export function terminationReasonToHistoryStatus(reason: TerminationReason): 'completed' | 'error' | 'cancelled' {
  if (reason === 'completed') return 'completed'
  if (reason === 'error') return 'error'
  // stalled / killed / unknown are not successful completions -> cancelled (R8-compatible).
  return 'cancelled'
}
