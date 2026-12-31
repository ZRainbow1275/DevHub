import { z } from 'zod'

// source: 0602/01-spec §3.2/§3.4/§3.6/§3.7 — R9 F1 AI window detection hardening.
// Zod single source of truth (ZOD-SINGLE-SOURCE) for the additive detection state that
// AITaskTracker now tracks per task: ever-active gate, content signal (ConsoleBridge read-tail
// parsed by the CLI parser), spinner veto, termination reason, and state-machine invariant
// violations. All members are additive; existing AITask/AITaskHistory fields are preserved
// (R7-NO-DELETE). Patterns/strings carry no emoji (R7-NO-EMOJI).

// §3.6 — termination reason classification with evidence excerpt.
export const terminationReasonSchema = z.enum([
  'completed',
  'error',
  'stalled',
  'killed',
  'unknown'
])
export type TerminationReason = z.infer<typeof terminationReasonSchema>

export const terminationClassificationSchema = z.object({
  reason: terminationReasonSchema,
  // human-readable evidence excerpt (bounded; redaction is the caller's responsibility).
  evidence: z.string().max(2000).default(''),
  // which signal channel produced the verdict.
  source: z.enum(['content-tail', 'completion-score', 'error-pattern', 'cpu-stall', 'process-gone', 'unknown']),
  everActive: z.boolean().default(false),
  classifiedAt: z.number().int().nonnegative()
}).strict()
export type TerminationClassification = z.infer<typeof terminationClassificationSchema>

// §3.4 — content signal derived from ConsoleBridge read-tail parsed by the CLI parser.
// `spinnerPresent` is a BUSY veto (suppresses completion scoring). `degradedTo` records the
// graceful-degradation fallback when read-screen is unavailable (title+CPU only).
export const contentDetectionSignalSchema = z.object({
  available: z.boolean(),
  // 0..1 progress derived from the parsed content phase (mirrors cli_parse).
  progress: z.number().min(0).max(1).nullable().default(null),
  confidence: z.number().min(0).max(1).default(0),
  phase: z.enum(['idle', 'thinking', 'working', 'validating', 'waiting-input', 'completed', 'error']).optional(),
  spinnerPresent: z.boolean().default(false),
  // Current semantic activity extracted from fresh visible content (never historical scrollback).
  activityLabel: z.string().min(1).max(240).optional(),
  // bounded excerpt of the latest content tail used for diagnostics.
  excerpt: z.string().max(2000).default(''),
  degradedTo: z.enum(['title-only', 'unavailable']).optional(),
  observedAt: z.number().int().nonnegative()
}).strict()
export type ContentDetectionSignal = z.infer<typeof contentDetectionSignalSchema>

// §3.7 — state-machine hard invariant violation record (0503-15-H.1/H.2: degrade to unknown +
// record INVARIANT_VIOLATION + rollback to last stable state).
export const invariantViolationSchema = z.object({
  rule: z.string().min(1),
  detail: z.string().max(500).default(''),
  detectedAt: z.number().int().nonnegative(),
  rolledBackTo: z.string().min(1).optional()
}).strict()
export type InvariantViolation = z.infer<typeof invariantViolationSchema>

// §3.2 — ever-active gate snapshot exposed for diagnostics/UI.
export const everActiveGateSchema = z.object({
  everActive: z.boolean(),
  // why everActive flipped true (cpu-active / output-rate / cli-phase / content-progress).
  reason: z.enum(['cpu-active', 'output-rate', 'cli-phase', 'content-progress', 'none']).default('none'),
  // set when a completion was suppressed because the task was never genuinely active.
  suppressedCompletion: z.boolean().default(false),
  observedAt: z.number().int().nonnegative()
}).strict()
export type EverActiveGate = z.infer<typeof everActiveGateSchema>

// §3.7 — JSONL state-flip log entry (0503-15-C.2): every flip carries the trigger signal + reason.
export const stateFlipLogEntrySchema = z.object({
  taskKey: z.string().min(1),
  toolType: z.string().min(1),
  fromState: z.string().min(1),
  toState: z.string().min(1),
  trigger: z.string().min(1),
  reason: z.string().min(1),
  terminationReason: terminationReasonSchema.optional(),
  everActive: z.boolean().optional(),
  ts: z.number().int().nonnegative()
}).strict()
export type StateFlipLogEntry = z.infer<typeof stateFlipLogEntrySchema>
