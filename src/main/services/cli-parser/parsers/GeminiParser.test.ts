import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'
import { GeminiParser } from './GeminiParser'

// source: 0602 code-review finding #9 — exercise the gemini rate_limit/safety rules against a realistic
// read-tail fixture, not only inline tautological strings.
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8')
}

function context() {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'gemini-session',
      instanceId: 'gemini-instance',
      tool: 'gemini',
      strategy: 'line',
      startedAt: 1,
      bytesProcessed: 0,
      eventsEmitted: 0,
      lastEventAt: null
    }),
    stream: 'stdout' as const,
    observedAt: 20
  }
}

describe('GeminiParser', () => {
  it('classifies thinking stdout as a phase without inventing progress', () => {
    const parser = new GeminiParser()
    const events = parser.parseChunk('Thinking...', context())

    expect(events[0]).toMatchObject({
      tool: 'gemini',
      eventType: 'phase_marker',
      phase: 'thinking',
      progress: null,
      confidence: 0.85,
      payload: { kind: 'thinking' }
    })
  })

  it('extracts Gemini tool calls from real stdout lines', () => {
    const parser = new GeminiParser()
    const events = parser.parseChunk('[tool: read_file] path=/tmp/a.ts', context())

    expect(events[0]).toMatchObject({
      eventType: 'tool-use',
      payload: { kind: 'tool_call', tool: 'read_file' }
    })
  })

  it('extracts prose-style Gemini tool calls from stdout', () => {
    const parser = new GeminiParser()
    const events = parser.parseChunk('Running tool: read_file path=/tmp/a.ts', context())

    expect(events[0]).toMatchObject({
      eventType: 'tool-use',
      payload: { kind: 'tool_call', tool: 'read_file' }
    })
  })

  it('classifies completion, rate limit, and safety block stdout', () => {
    // source: 01-spec §3.3 — strict patterns: completion now requires a full finished phrase, not a
    // bare 'Done' word (which matched startup banners). A real completion line is "completed successfully".
    const parser = new GeminiParser()
    const events = parser.parseChunk([
      'Task completed successfully',
      '429 quota exceeded',
      'Safety policy blocked this request'
    ].join('\n'), context())

    expect(events.map(event => event.eventType)).toEqual(['completion', 'error', 'error'])
    expect(events.map(event => event.payload?.kind)).toEqual(['completion', 'rate_limit', 'safety_block'])
  })

  it('does not treat a bare "Done" word as completion under strict patterns (anti startup false-complete)', () => {
    // source: 01-spec §3.3 — a lone 'Done' (e.g. in a startup/help banner) must NOT score completion.
    const parser = new GeminiParser()
    const events = parser.parseChunk('Done', context())
    expect(events[0].phase).not.toBe('completed')
    expect(events[0].eventType).not.toBe('completion')
  })

  it('does not false-complete on "done in N <prose>" / unit-less "finished in N of M" (review idx5)', () => {
    // source: review idx5 — the strict completion regex made the time unit OPTIONAL (`[ms]?`) and the
    // `finished in N` branch had no unit at all, so progress/ETA prose flipped a running instance to
    // completed. A real completion MUST carry a compact time unit anchored to the token end.
    const parser = new GeminiParser()
    for (const line of ['Done in 5 hours of work remaining', 'done in 3 steps', 'finished in 3 of 10 tasks']) {
      const event = parser.parseChunk(line, context())[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.eventType, line).not.toBe('completion')
    }
  })

  it('still classifies a genuine "done in 500ms" / "finished in 4.2s" as completion (review idx5)', () => {
    // source: review idx5 — the old single-char `[ms]` class never matched a full 'ms' ('done in 500ms'
    // missed). The compact-unit fix (ms|s|m|h) restores true completion lines.
    const parser = new GeminiParser()
    expect(parser.parseChunk('Build done in 500ms', context())[0]).toMatchObject({ phase: 'completed', eventType: 'completion' })
    expect(parser.parseChunk('finished in 4.2s', context())[0]).toMatchObject({ phase: 'completed', eventType: 'completion' })
  })

  it('does not throw on a bare control sequence that is empty after ANSI strip (review idx3)', () => {
    // source: review idx3 — a line empty after ANSI strip (e.g. ESC[2J clear-screen, common in the
    // gemini-cli TUI) survived the trim+Boolean filter but the LineBasedStrategy fallback dropped it,
    // so `[0]` was undefined and spreading `undefined.payload` threw a TypeError (swallowed -> the whole
    // tail degraded to title-only). It must now parse without throwing and yield a schema-valid event.
    const parser = new GeminiParser()
    const clear = `${String.fromCharCode(27)}[2J`
    expect(() => parser.parseChunk(clear, context())).not.toThrow()
    const events = parser.parseChunk(clear, context())
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ tool: 'gemini', phase: 'working' })
    expect(events[0].eventType).not.toBe('completion')
    // a tail mixing a control-only line with a real line still parses every line (no abort).
    const mixed = parser.parseChunk([`${String.fromCharCode(27)}[H`, 'Thinking...'].join('\n'), context())
    expect(mixed).toHaveLength(2)
    expect(mixed[1]).toMatchObject({ phase: 'thinking' })
  })

  it('strips ANSI sequences and bounds oversized unmatched lines', () => {
    const parser = new GeminiParser()
    const ansi = parser.parseChunk(`\u001B[32mThinking...\u001B[0m`, context())
    const oversized = parser.parseChunk('x'.repeat(20_000), context())

    expect(ansi[0]).toMatchObject({ eventType: 'phase_marker', phase: 'thinking', progress: null })
    expect(oversized[0].line.length).toBeLessThan(16_100)
    expect(parser.getStats('gemini-instance').partialBufferBytes).toBeLessThanOrEqual(4096)
  })

  it('tracks pattern stats and unmatched ratio per instance', () => {
    const parser = new GeminiParser()
    parser.parseChunk(['Thinking...', 'plain model text'].join('\n'), context())

    const stats = parser.getStats('gemini-instance')

    expect(stats.totalLines).toBe(2)
    expect(stats.kindCounts.thinking).toBe(1)
    expect(stats.unmatchedLines).toBe(1)
    expect(stats.unmatchedRatio).toBe(0.5)
  })

  it('lets a genuine completion win when a line ALSO carries a thinking token (finding #7)', () => {
    // source: 0602 code-review finding #7 — the thinking rule preceded completion, so a line carrying BOTH
    // a thinking token and a genuine completion phrase was classified thinking and the completion was
    // missed. Completion is now checked first; the STRICT completion regex means a bare thinking line still
    // does not false-complete.
    const parser = new GeminiParser()
    const both = parser.parseChunk('reasoning about the plan; done in 1.2s', context())[0]
    expect(both).toMatchObject({ phase: 'completed', eventType: 'completion', payload: { kind: 'completion' } })
    // a thinking-only line (no finished phrase) is still thinking, never completion (no false-complete).
    const thinkingOnly = parser.parseChunk('reasoning about the plan', context())[0]
    expect(thinkingOnly).toMatchObject({ phase: 'thinking', payload: { kind: 'thinking' } })
  })

  it('does not over-match "task completely"/"task completion" (finding #6)', () => {
    const parser = new GeminiParser()
    for (const line of ['the API is task completely configurable', 'still waiting for task completion']) {
      const event = parser.parseChunk(line, context())[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.payload?.kind, line).not.toBe('completion')
    }
    // positives still classify as completion.
    expect(parser.parseChunk('task completed', context())[0]).toMatchObject({ phase: 'completed' })
  })

  it('classifies the real gemini auth/quota error fixture as error, not completion (finding #9)', () => {
    // source: 0602 code-review finding #9 — the rate_limit/safety rules must fire on the real-shaped
    // RESOURCE_EXHAUSTED / Quota exceeded read-tail (not only inline tautological strings).
    const parser = new GeminiParser()
    const events = parser.parseChunk(fixture('gemini-error.txt'), context())
    const errorEvents = events.filter(e => e.eventType === 'error')
    expect(errorEvents.length).toBeGreaterThan(0)
    expect(errorEvents.some(e => e.payload?.kind === 'rate_limit')).toBe(true)
    // the auth/quota tail must NOT be read as a completion.
    expect(events.every(e => e.eventType !== 'completion')).toBe(true)
  })

  it('reloads Gemini stdout rules without restarting the parser', () => {
    const parser = new GeminiParser()

    expect(() => parser.reloadRules([{ kind: 'thinking', regex: '(', confidence: 0.5 }])).toThrow('E_VALIDATION')
    const reloaded = parser.reloadRules([{ kind: 'thinking', regex: 'Waiting for approval', flags: 'i', confidence: 0.77, ansiStrip: true }])
    const events = parser.parseChunk('Waiting for approval', context())

    expect(reloaded).toMatchObject({ success: true, applied: 1 })
    expect(events[0]).toMatchObject({ eventType: 'phase_marker', phase: 'thinking', progress: null, confidence: 0.77, payload: { kind: 'thinking', ruleVersion: reloaded.ruleVersion } })
  })
})
