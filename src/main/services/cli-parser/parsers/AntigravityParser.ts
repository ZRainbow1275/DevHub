import {
  cliOutputEventSchema,
  type CliOutputEvent,
  type ParseSession,
  type ParserDescriptor,
  type ProgressDataPoint
} from '@shared/schemas/r8-runtime'
import { hasSpinner } from '../../detection/ContentSignal'
import type { IParser, ParseChunkContext } from '../IParser'
import { LineBasedStrategy } from '../strategies/LineBasedStrategy'

// source: 0602/01-spec §3.1/§3.3 — antigravity (agy) CLI parser.
// agy output approximates gemini, but uses the STRICTER rules from §3.3: completion requires a
// full phrase (not a bare 'done' word), the bare '>' / 'agy>' prompt is treated as idle (not
// completion), and partial text needs meaningful content (not any non-empty line). The TUI runs
// in an Alt-Screen with control sequences, so ANSI is stripped before matching and braille
// spinner frames are surfaced as in-progress (never completion).

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27, 91)}[0-?]*[ -/]*[@-~]`, 'g')
const MAX_LINE_CHARS = 16_000

interface StrictRule {
  phase: CliOutputEvent['phase']
  eventType: NonNullable<CliOutputEvent['eventType']>
  regex: RegExp
  confidence: number
  progress: number | null
}

// Strict rules: completion requires a full finished phrase; idle prompts never complete.
const STRICT_RULES: readonly StrictRule[] = [
  { phase: 'error', eventType: 'error', regex: /\b(error|failed|failure|exception|traceback|fatal|panic)\b|错误|失败|异常/i, confidence: 0.82, progress: null },
  { phase: 'error', eventType: 'error', regex: /\b(rate limit|quota|429|safety|blocked|policy)\b/i, confidence: 0.8, progress: null },
  // strong, anchored completion phrases only (no bare 'done' word; no idle prompt).
  // source: review idx5 — both time-bounded branches require a compact unit (ms|s|m|h, longest-first)
  // anchored to the token end. The old `done\s+in\s+[\d.]+\s*[ms]` used a single-char class that never
  // matched a full 'ms' ('done in 500ms' missed), and the `finished\s+in\s+[\d.]+` branch had NO unit at
  // all so it over-matched progress prose ('finished in 3 of 10 tasks').
  // source: 0602 code-review finding #6 — `task\s+complete(?:d)?(?![a-z])` and
  // `all\s+tasks?\s+complete(?:d)?(?![a-z])` carry an explicit right boundary so `task completely` /
  // `task completion` do NOT flip to completed (while `task complete` / `task completed` still do).
  { phase: 'completed', eventType: 'completion', regex: /\b(done\s+in\s+[\d.]+\s*(?:ms|s|m|h)(?=\s|$)|completed\s+successfully|task\s+complete(?:d)?(?![a-z])|finished\s+in\s+[\d.]+\s*(?:ms|s|m|h)(?=\s|$)|build\s+complete|all\s+tasks?\s+complete(?:d)?(?![a-z]))\b|任务完成|全部完成/i, confidence: 0.86, progress: 1 },
  { phase: 'validating', eventType: 'phase_marker', regex: /\b(validating|verifying|typecheck|lint|running\s+tests?|test\s+suite)\b/i, confidence: 0.74, progress: null },
  { phase: 'working', eventType: 'tool-use', regex: /\[tool:\s*([^\]]+)\]|\b(?:calling|running)\s+tool[:\s]+([A-Za-z0-9_.:-]+)/i, confidence: 0.86, progress: null },
  { phase: 'thinking', eventType: 'phase_marker', regex: /\b(thinking|reasoning|planning|analy[sz]ing)\b|思考中/i, confidence: 0.8, progress: null },
  // idle prompts -> idle (NOT completion). Bare '>' / 'agy>' / 'gemini>' lines.
  { phase: 'idle', eventType: 'waiting-input', regex: /^\s*(?:agy|gemini)?>\s*$/i, confidence: 0.7, progress: null }
]

function stripAnsi(line: string): string {
  try {
    return line.replace(ANSI_PATTERN, '')
  } catch {
    return line
  }
}

function boundLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  return `${line.slice(0, MAX_LINE_CHARS)} [truncated:${line.length - MAX_LINE_CHARS}]`
}

export class AntigravityParser implements IParser {
  private readonly fallback = new LineBasedStrategy('antigravity', 45)
  readonly descriptor: ParserDescriptor = { tool: 'antigravity', strategy: 'line', priority: 92, enabled: true }

  parseChunk(chunk: Buffer | string, context: ParseChunkContext): CliOutputEvent[] {
    return String(chunk)
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => this.parseLine(line, context))
  }

  estimateProgress(events: readonly CliOutputEvent[], session: ParseSession): ProgressDataPoint | null {
    return this.fallback.estimateProgress(events, session)
  }

  reset(): void {
    this.fallback.reset()
  }

  dispose(): void {
    this.fallback.dispose()
  }

  private parseLine(rawLine: string, context: ParseChunkContext): CliOutputEvent {
    const clean = stripAnsi(boundLine(rawLine))
    const spinner = hasSpinner(rawLine) || hasSpinner(clean)

    // spinner present -> in-progress working, never completion (BUSY veto upstream).
    if (spinner) {
      return cliOutputEventSchema.parse({
        tool: 'antigravity',
        stream: context.stream,
        line: clean,
        progress: null,
        confidence: 0.7,
        phase: 'working',
        observedAt: context.observedAt,
        eventType: 'phase_marker',
        rawSource: 'line',
        instanceId: context.session.instanceId,
        sessionId: context.session.sessionId,
        payload: { kind: 'spinner' }
      })
    }

    for (const rule of STRICT_RULES) {
      rule.regex.lastIndex = 0
      if (rule.regex.test(clean)) {
        return cliOutputEventSchema.parse({
          tool: 'antigravity',
          stream: context.stream,
          line: clean,
          progress: rule.progress,
          confidence: rule.confidence,
          phase: rule.phase,
          observedAt: context.observedAt,
          eventType: rule.eventType,
          rawSource: 'line',
          instanceId: context.session.instanceId,
          sessionId: context.session.sessionId,
          payload: { kind: rule.phase }
        })
      }
    }

    // meaningful but unclassified content -> working message-out (NOT completion).
    const fallbackEvent = this.fallback.parseChunk(clean, context)[0]
    // source: review idx3 (mirror) — a line empty after ANSI strip (e.g. a bare ESC[2J control sequence,
    // common in the agy Alt-Screen TUI) is dropped by the LineBasedStrategy length filter, so `[0]` is
    // undefined and spreading `undefined.payload` would throw (swallowed -> tail degraded). Synthesize a
    // minimal schema-valid working event instead of crashing.
    if (!fallbackEvent) {
      return cliOutputEventSchema.parse({
        tool: 'antigravity',
        stream: context.stream,
        line: clean,
        progress: null,
        confidence: 0.4,
        phase: 'working',
        observedAt: context.observedAt,
        eventType: 'message-out',
        rawSource: 'line',
        instanceId: context.session.instanceId,
        sessionId: context.session.sessionId,
        payload: { kind: 'partial_text' }
      })
    }
    return { ...fallbackEvent, tool: 'antigravity', payload: { ...fallbackEvent.payload, kind: 'partial_text' } }
  }
}
