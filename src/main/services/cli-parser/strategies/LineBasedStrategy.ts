import {
  cliOutputEventSchema,
  parserDescriptorSchema,
  progressDataPointSchema,
  type CliOutputEvent,
  type ParseSession,
  type ParserDescriptor,
  type ProgressDataPoint
} from '@shared/schemas/r8-runtime'
import type { IParser, ParseChunkContext } from '../IParser'

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(value, 1))
}

// source: 01-spec §3.3 — legacy R8 broad completion regex (deprecated; preserved for strict=false).
// Single bare words ('done'/'complete'/'success'/'passed') matched startup/help banners and were a
// major startup-false-complete source.
const COMPLETION_RE_R8 = /\b(done|complete|completed|success|passed)\b/i
// Strict R9 completion: require a full finished phrase / independent completion line, not a bare
// word embedded in a banner. ('build complete', 'completed successfully', 'done in 1.2s', etc.)
// source: review idx15 — the time-bounded branches MUST carry a compact unit (ms|s|m|h, longest-first)
// anchored to the token end. The old `done\s+in\s+[\d.]+\s*[ms]?` left the unit OPTIONAL and the
// `finished\s+in\s+[\d.]+` branch had no unit at all, so progress/ETA prose ('done in 5 hours
// remaining', 'finished in 3 of 12 files') false-completed. Long-form units ('hours'/'minutes') are
// intentionally excluded — admitting them re-opens 'done in 5 hours remaining'. npm/yarn/vite/esbuild
// completion lines all use compact forms (1.23s, 12.4ms, 5m) and still match.
// Completion evidence must own the whole status line. Matching a phrase inside prose such as
// "verify that the task completed after tests" makes model output falsely terminate its own task.
const COMPLETION_RE_STRICT = /^\s*(?:\u2713|\u2714)?\s*(?:done\s+in\s+[\d.]+\s*(?:ms|s|m|h)|finished\s+in\s+[\d.]+\s*(?:ms|s|m|h)|(?:task\s+)?completed\s+successfully|task\s+complete(?:d)?|build\s+complete(?:\s+in\s+[\d.]+\s*(?:ms|s|m|h)|:\s*0\s+errors?)?|compilation\s+successful|all\s+tests?\s+passed|(?:任务|全部)?完成)\s*[.!。！)]*\s*$/iu
const ERROR_LINE_RE = /^\s*(?:\[(?:error|fatal|failed)\](?:\s|:)|(?:npm\s+)?err!|(?:fatal\s+)?error(?:\s+(?:ts\d+|[a-z]\d+))?\s*:|[a-z_$][\w.$]*error\s*:|failed(?:\s+to\b|:)|exception\s*:|traceback\s*\()/i

function classifyLine(line: string, strict: boolean): Pick<CliOutputEvent, 'phase' | 'progress' | 'confidence' | 'eventType' | 'payload'> {
  const lower = line.toLowerCase()
  const stepMatch = line.match(/\bStep\s+(\d+)\s*\/\s*(\d+)\b/i)
  if (stepMatch) {
    const current = Number(stepMatch[1])
    const total = Number(stepMatch[2])
    const phase = lower.includes('validat') || lower.includes('typecheck') || lower.includes('lint') || lower.includes('check') || lower.includes('test') ? 'validating' : 'working'
    // source: review idx4 — tools commonly print a 0-total before the count is known ('Step 1/0',
    // 'Step 0/0'). cliEventPayloadSchema.total is z.number().int().positive(), so emitting total:0 made
    // cliOutputEventSchema.parse THROW (caught upstream -> the ENTIRE tail's events were dropped + the
    // read degraded to title-only). When total<=0, omit the offending total key and report unknown
    // progress (null); `step` is nonnegative so 0 is valid for it.
    return total > 0
      ? { phase, progress: clampProgress(current / total), confidence: 0.82, eventType: 'progress', payload: { step: current, total } }
      : { phase, progress: null, confidence: 0.82, eventType: 'progress', payload: { step: current } }
  }

  if (/\b(waiting|input required|permission|confirm)\b/i.test(line)) return { phase: 'waiting-input', progress: null, confidence: 0.74, eventType: 'waiting-input' }
  if (ERROR_LINE_RE.test(line)) return { phase: 'error', progress: null, confidence: 0.8, eventType: 'error' }
  if ((strict ? COMPLETION_RE_STRICT : COMPLETION_RE_R8).test(line)) return { phase: 'completed', progress: 1, confidence: strict ? 0.8 : 0.76, eventType: 'completion' }
  if (/\b(thinking|reasoning|planning)\b/i.test(line)) return { phase: 'thinking', progress: null, confidence: 0.58, eventType: 'phase_marker' }
  if (/\b(start(?:ed|ing)?|launch(?:ed|ing)?|begin(?:s|ning)?)\b/i.test(line)) {
    return { phase: 'working', progress: null, confidence: 0.56, eventType: 'start' }
  }
  return { phase: 'working', progress: null, confidence: 0.45, eventType: 'message-out' }
}

export class LineBasedStrategy implements IParser {
  readonly descriptor: ParserDescriptor
  // source: 01-spec §3.3 — strict completion by default; pass strictCompletion=false to restore R8.
  private readonly strictCompletion: boolean

  constructor(tool: ParserDescriptor['tool'] = 'unknown', priority = 50, strictCompletion = true) {
    this.descriptor = parserDescriptorSchema.parse({ tool, strategy: 'line', priority, enabled: true })
    this.strictCompletion = strictCompletion
  }

  parseChunk(chunk: Buffer | string, context: ParseChunkContext): CliOutputEvent[] {
    return String(chunk).split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0).map(line => cliOutputEventSchema.parse({
      tool: context.session.tool,
      stream: context.stream,
      line,
      ...classifyLine(line, this.strictCompletion),
      observedAt: context.observedAt,
      rawSource: 'line',
      instanceId: context.session.instanceId,
      sessionId: context.session.sessionId
    }))
  }

  estimateProgress(events: readonly CliOutputEvent[], session: ParseSession): ProgressDataPoint | null {
    const latest = [...events].reverse().find(event => event.progress !== null)
    if (!latest || latest.progress === null) return null
    return progressDataPointSchema.parse({ instanceId: session.instanceId, percent: latest.progress, source: 'cli-real', confidence: latest.confidence, observedAt: latest.observedAt, message: latest.line })
  }

  reset(): void {}
  dispose(): void {}
}
