import { describe, expect, it } from 'vitest'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'
import { AntigravityParser } from './AntigravityParser'

function context() {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'agy-session',
      instanceId: 'agy-instance',
      tool: 'antigravity',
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

describe('AntigravityParser', () => {
  it('does not false-complete on "done in N <prose>" / unit-less "finished in N of M" (review idx5)', () => {
    // source: review idx5 — the completion rule used a single-char `[ms]` class (never matched a full
    // 'ms') and a unit-less `finished in N` branch (over-matched progress prose). The fix requires a
    // compact unit (ms|s|m|h) anchored to the token end.
    const parser = new AntigravityParser()
    for (const line of ['Done in 5 hours of work remaining', 'done in 3 steps', 'finished in 3 of 10 tasks']) {
      const event = parser.parseChunk(line, context())[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.eventType, line).not.toBe('completion')
    }
  })

  it('still classifies a genuine "done in 500ms" / "finished in 4.2s" as completion (review idx5)', () => {
    const parser = new AntigravityParser()
    expect(parser.parseChunk('done in 500ms', context())[0]).toMatchObject({ phase: 'completed', eventType: 'completion' })
    expect(parser.parseChunk('finished in 4.2s', context())[0]).toMatchObject({ phase: 'completed', eventType: 'completion' })
  })

  it('does not throw on a bare control sequence empty after ANSI strip (review idx3 mirror)', () => {
    // source: review idx3 (mirror) — a line empty after ANSI strip (e.g. ESC[2J, common in the agy
    // Alt-Screen TUI) was dropped by the LineBasedStrategy fallback, so `[0]` was undefined and the
    // spread of `undefined.payload` threw (swallowed -> tail degraded). It must now parse safely.
    const parser = new AntigravityParser()
    const clear = `${String.fromCharCode(27)}[2J`
    expect(() => parser.parseChunk(clear, context())).not.toThrow()
    const events = parser.parseChunk(clear, context())
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ tool: 'antigravity', phase: 'working' })
    expect(events[0].eventType).not.toBe('completion')
  })

  it('surfaces a braille spinner frame as in-progress working, never completion', () => {
    const parser = new AntigravityParser()
    const event = parser.parseChunk('⠋ working...', context())[0]
    expect(event).toMatchObject({ phase: 'working', eventType: 'phase_marker', progress: null, payload: { kind: 'spinner' } })
    expect(event.eventType).not.toBe('completion')
  })

  it('keeps phases and tool use without fabricating percentages', () => {
    const parser = new AntigravityParser()
    for (const line of ['Thinking...', 'Verifying changes', '[tool: read_file]']) {
      expect(parser.parseChunk(line, context())[0].progress, line).toBeNull()
    }
  })

  it('does not treat non-spinner braille art as an Antigravity spinner', () => {
    const parser = new AntigravityParser()
    for (const line of ['⣿ done', 'screen art ⣿⣿⣿', 'done ⠿']) {
      const event = parser.parseChunk(line, context())[0]
      expect(event.payload?.kind, line).not.toBe('spinner')
      expect(event.progress, line).toBeNull()
      expect(event.eventType, line).not.toBe('completion')
    }
  })
})
