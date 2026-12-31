import { describe, expect, it } from 'vitest'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'
import { NdjsonStrategy } from './NdjsonStrategy'

function context(tool: 'codex' | 'claude' | 'gemini' | 'unknown' = 'codex') {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'ndjson-session',
      instanceId: 'ndjson-instance',
      tool,
      strategy: 'ndjson',
      startedAt: 1,
      bytesProcessed: 0,
      eventsEmitted: 0,
      lastEventAt: null
    }),
    stream: 'stdout' as const,
    observedAt: 20
  }
}

describe('NdjsonStrategy total guard (finding #4)', () => {
  it('does not throw and yields progress null for an NDJSON frame with total:0', () => {
    // source: 0602 code-review finding #4 — cliEventPayloadSchema.total is z.number().int().positive(), so
    // a `{"type":"progress","step":0,"total":0}` frame made cliOutputEventSchema.parse THROW, degrading the
    // event to a raw unknown fallback (and dropping the real frame). The fix omits a non-positive total and
    // reports progress null.
    const strategy = new NdjsonStrategy('codex')
    const line = JSON.stringify({ type: 'progress', step: 0, total: 0 })
    expect(() => strategy.parseChunk(line, context())).not.toThrow()
    const event = strategy.parseChunk(line, context())[0]
    expect(event.eventType).toBe('progress')
    expect(event.progress).toBeNull()
    expect(event.payload).not.toHaveProperty('total')
  })

  it('does not throw for a non-integer total and yields progress null', () => {
    const strategy = new NdjsonStrategy('codex')
    const line = JSON.stringify({ type: 'progress', step: 1, total: 3.5 })
    expect(() => strategy.parseChunk(line, context())).not.toThrow()
    const event = strategy.parseChunk(line, context())[0]
    expect(event.progress).toBeNull()
    expect(event.payload).not.toHaveProperty('total')
  })

  it('still derives progress and emits total for a valid positive-integer total', () => {
    const strategy = new NdjsonStrategy('codex')
    const line = JSON.stringify({ type: 'progress', step: 3, total: 10 })
    const event = strategy.parseChunk(line, context())[0]
    expect(event.progress).toBeCloseTo(0.3, 5)
    expect(event.payload).toMatchObject({ step: 3, total: 10 })
  })

  it('preserves later events when a chunk mixes a total:0 frame with a valid frame', () => {
    const strategy = new NdjsonStrategy('codex')
    const chunk = [
      JSON.stringify({ type: 'progress', step: 0, total: 0 }),
      JSON.stringify({ type: 'progress', step: 2, total: 4 })
    ].join('\n')
    const events = strategy.parseChunk(chunk, context())
    expect(events).toHaveLength(2)
    expect(events[0].progress).toBeNull()
    expect(events[1].progress).toBeCloseTo(0.5, 5)
  })
})
