import { describe, expect, it } from 'vitest'
import { formatCodexMarker, parseCodexMarkerLine, MARKER_PREFIX } from './MarkerProtocol'

// source: 0602 code-review finding #8 — multi-field markers must be DETERMINISTIC: when a marker body
// carries multiple recognized field segments (e.g. a terminal DONE plus a trailing PROGRESS), the parser
// must keep the terminal field, never silently keep only the LAST segment.
describe('MarkerProtocol multi-field resolution (finding #8)', () => {
  it('round-trips a single-field marker', () => {
    const line = formatCodexMarker({ version: 1, field: 'PROGRESS', value: '42', ts: 10 })
    expect(parseCodexMarkerLine(line, 10)).toMatchObject({ version: 1, field: 'PROGRESS', value: '42', ts: 10 })
  })

  it('prefers a terminal DONE over a trailing PROGRESS in the same marker body', () => {
    // RED before fix: the loop kept the LAST recognized field -> PROGRESS masked DONE.
    const line = `${MARKER_PREFIX}v=1::DONE=0::PROGRESS=80`
    expect(parseCodexMarkerLine(line, 10)).toMatchObject({ field: 'DONE', value: '0' })
  })

  it('prefers DONE/ERROR regardless of segment order', () => {
    const errFirst = `${MARKER_PREFIX}v=1::ERROR=boom::PROGRESS=10`
    expect(parseCodexMarkerLine(errFirst, 5)).toMatchObject({ field: 'ERROR', value: 'boom' })
    const progFirst = `${MARKER_PREFIX}v=1::PROGRESS=10::DONE=0`
    expect(parseCodexMarkerLine(progFirst, 5)).toMatchObject({ field: 'DONE', value: '0' })
    // DONE outranks ERROR (terminal-success priority is highest).
    const both = `${MARKER_PREFIX}v=1::ERROR=boom::DONE=0`
    expect(parseCodexMarkerLine(both, 5)).toMatchObject({ field: 'DONE' })
  })

  it('rejects a marker with an unrecognized field segment', () => {
    expect(parseCodexMarkerLine(`${MARKER_PREFIX}v=1::BOGUS=1`, 5)).toBeNull()
    expect(parseCodexMarkerLine('DEVHUB::MARKER::FAKE', 5)).toBeNull()
  })

  it('rejects a marker with the wrong protocol version', () => {
    expect(parseCodexMarkerLine(`${MARKER_PREFIX}v=2::DONE=0`, 5)).toBeNull()
  })

  it('returns null for a non-marker line', () => {
    expect(parseCodexMarkerLine('just some stdout', 5)).toBeNull()
  })
})
