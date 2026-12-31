import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatCodexMarker, parseCodexMarkerLine, MARKER_PREFIX } from '../../shim/MarkerProtocol'
import { CodexParser } from './CodexParser'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'

// source: 0602 code-review finding #9 — exercise CodexParser against its own real read-tail fixtures.
const FIXTURE_DIR = join(process.cwd(), 'src', 'main', 'services', 'detection', 'fixtures')
function fixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8')
}

function context() {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'codex-session',
      instanceId: 'codex-instance',
      tool: 'codex',
      strategy: 'shim',
      startedAt: 1,
      bytesProcessed: 0,
      eventsEmitted: 0,
      lastEventAt: null
    }),
    stream: 'stdout' as const,
    observedAt: 10
  }
}

describe('CodexParser', () => {
  it.each([
    ['PHASE', 'coding', 'phase_marker'],
    ['PROGRESS', '42', 'progress'],
    ['TOKENS', '1024', 'progress'],
    ['TOOL', 'shell', 'tool-use'],
    ['ERROR', 'failed', 'error'],
    ['DONE', '0', 'completion'],
    ['HEARTBEAT', 'alive', 'progress']
  ] as const)('parses strict marker field %s', (field, value, eventType) => {
    const parser = new CodexParser()
    const marker = parseCodexMarkerLine(formatCodexMarker({ version: 1, field, value, ts: 10 }), 10)
    const events = parser.parseChunk(`DEVHUB::MARKER::v=1::${field}=${value}`, context())

    expect(marker).toMatchObject({ version: 1, field, value, ts: 10 })
    expect(events[0]).toMatchObject({
      eventType,
      rawSource: 'shim',
      confidence: 1,
      payload: { field, value }
    })
  })

  it('parses strict DevHub marker protocol into high-confidence phase events', () => {
    const parser = new CodexParser()
    const events = parser.parseChunk('DEVHUB::MARKER::v=1::PHASE=coding', context())

    expect(events[0]).toMatchObject({
      tool: 'codex',
      eventType: 'phase_marker',
      rawSource: 'shim',
      confidence: 1,
      phase: 'working',
      payload: { field: 'PHASE', value: 'coding', phase: 'coding' }
    })
  })

  it('discards a malformed marker line as a low-confidence diagnostic, NOT raw prose (finding #8)', () => {
    // source: 0602 code-review finding #8 — a line that LOOKS like a marker but fails to parse must not be
    // surfaced as user-facing prose (it would leak the raw DEVHUB::MARKER:: protocol text and could trip a
    // keyword match inside the marker body). It is discarded as a low-confidence 'unknown' diagnostic with
    // a redacted line.
    const parser = new CodexParser()
    const events = parser.parseChunk('DEVHUB::MARKER::FAKE', context())

    expect(parseCodexMarkerLine('DEVHUB::MARKER::FAKE', 1)).toBeNull()
    expect(events).toHaveLength(1)
    expect(events[0].eventType).not.toBe('phase_marker')
    expect(events[0].confidence).toBeLessThan(1)
    // the raw marker protocol text must NOT be surfaced as the user-facing line.
    expect(events[0].line.startsWith(MARKER_PREFIX)).toBe(false)
    expect(events[0].line).not.toContain('FAKE')
  })

  // source: 0602 code-review finding #5 — the shim emits PERCENT (0-100); `PROGRESS=42` => 0.42. The old
  // heuristic misread an integer percent of exactly 1 (`PROGRESS=1` meaning 1%) as the fraction 1.0
  // (=100%). RED before fix for PROGRESS=1.
  describe('PROGRESS marker percent interpretation (finding #5)', () => {
    it('interprets PROGRESS=1 as 1% (0.01), not 100%', () => {
      const parser = new CodexParser()
      const event = parser.parseChunk('DEVHUB::MARKER::v=1::PROGRESS=1', context())[0]
      expect(event.progress).toBeCloseTo(0.01, 5)
    })

    it('interprets PROGRESS=100 as 1.0', () => {
      const parser = new CodexParser()
      const event = parser.parseChunk('DEVHUB::MARKER::v=1::PROGRESS=100', context())[0]
      expect(event.progress).toBe(1)
    })

    it('keeps PROGRESS=42 as 0.42 (no regression)', () => {
      const parser = new CodexParser()
      const event = parser.parseChunk('DEVHUB::MARKER::v=1::PROGRESS=42', context())[0]
      expect(event.progress).toBeCloseTo(0.42, 5)
    })

    it('interprets an explicit decimal fraction <1 (PROGRESS=0.5) as 0.5', () => {
      const parser = new CodexParser()
      const event = parser.parseChunk('DEVHUB::MARKER::v=1::PROGRESS=0.5', context())[0]
      expect(event.progress).toBeCloseTo(0.5, 5)
    })
  })

  // source: 0602 code-review finding #9 — CodexParser was never run against its own real read-tail fixtures.
  describe('codex read-tail fixtures (finding #9)', () => {
    it('classifies the running tail as working/progress, NOT completion', () => {
      const parser = new CodexParser()
      const events = parser.parseChunk(fixture('codex-running.txt'), context())
      expect(events.length).toBeGreaterThan(0)
      expect(events.every(e => e.phase !== 'completed')).toBe(true)
      expect(events.some(e => e.phase === 'working' || e.eventType === 'progress')).toBe(true)
    })

    it('does not false-complete on the startup banner tail', () => {
      const parser = new CodexParser()
      const events = parser.parseChunk(fixture('codex-startup.txt'), context())
      expect(events.every(e => e.phase !== 'completed')).toBe(true)
    })
  })
})
