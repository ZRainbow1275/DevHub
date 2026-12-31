import { describe, expect, it } from 'vitest'
import {
  computeBufferRowRange,
  probeTargetCapabilityFromFixtureForTests,
  readTitleFromFixtureForTests,
  readTailFromBufferFixtureForTests,
  type ConsoleBufferFixture
} from './consoleNative'

describe('consoleNative target capability probe', () => {
  it('reports read-write only after both CONOUT$ and CONIN$ handles open', () => {
    expect(probeTargetCapabilityFromFixtureForTests({
      alive: true,
      attachable: true,
      conoutReadable: true,
      coninWritable: true,
    })).toEqual({
      mode: 'console-bridge-rw',
      readable: true,
      writable: true,
    })
  })

  it('reports read-only when CONOUT$ opens but CONIN$ cannot be opened for writing', () => {
    expect(probeTargetCapabilityFromFixtureForTests({
      alive: true,
      attachable: true,
      conoutReadable: true,
      coninWritable: false,
    })).toEqual({
      mode: 'console-bridge-ro',
      readable: true,
      writable: false,
      reason: 'E_CONIN_OPEN',
    })
  })

  it('reports unavailable without claiming access when the target console cannot be attached', () => {
    expect(probeTargetCapabilityFromFixtureForTests({
      alive: true,
      attachable: false,
      conoutReadable: true,
      coninWritable: true,
    })).toEqual({
      mode: 'unavailable',
      readable: false,
      writable: false,
      reason: 'E_ATTACH_FAILED',
    })
  })
})

describe('consoleNative.readTitle', () => {
  it('reads only the attached console title without opening or sampling the screen buffer', () => {
    expect(readTitleFromFixtureForTests({
      alive: true,
      attachable: true,
      title: '⠹ CREATOR FOUR'
    })).toEqual({
      ok: true,
      attached: true,
      title: '⠹ CREATOR FOUR'
    })
  })

  it('fails closed for a dead or unattached target', () => {
    expect(readTitleFromFixtureForTests({
      alive: false,
      attachable: true,
      title: 'stale'
    })).toEqual({
      ok: false,
      attached: false,
      error: 'E_TARGET_DEAD'
    })
    expect(readTitleFromFixtureForTests({
      alive: true,
      attachable: false,
      title: 'stale'
    })).toEqual({
      ok: false,
      attached: false,
      error: 'E_ATTACH_FAILED'
    })
  })
})

// Use the real readTail loop with a buffer grid, Win32 cursor and scrollable viewport.

describe('consoleNative.computeBufferRowRange (U2 buffer row-range math)', () => {
  it('reads the last requested rows when the active output fills the buffer', () => {
    expect(computeBufferRowRange(100, 80, 99)).toEqual({ startRow: 20, endRow: 99 })
  })

  it('clamps the start to row 0 when lines >= buffer height', () => {
    expect(computeBufferRowRange(50, 80, 49)).toEqual({ startRow: 0, endRow: 49 })
    expect(computeBufferRowRange(80, 80, 79)).toEqual({ startRow: 0, endRow: 79 })
  })

  it('yields an empty range for a zero-height buffer', () => {
    expect(computeBufferRowRange(0, 80, 0)).toEqual({ startRow: 0, endRow: -1 })
  })
})

describe('consoleNative.readTail (U2: scrolled-off buffer content is captured)', () => {
  it('finds the active terminal UI near the start of a preallocated scrollback buffer', () => {
    const rows = Array<string>(9001).fill('')
    rows[1] = 'OpenAI Codex'
    rows[19] = 'Status below the caret'
    const fixture = { rows, width: 80, srWindowTop: 1, srWindowBottom: 30, cursorY: 14 }
    const result = readTailFromBufferFixtureForTests(fixture, 80, 20000)
    expect(result.text).toContain('OpenAI Codex')
    expect(result.text).toContain('Status below the caret')
    expect(result.lineCount).toBe(31)
  })

  it.each([20, 90])('uses the live cursor instead of a viewport scrolled away to row %i', srWindowTop => {
    const rows = Array<string>(160).fill('')
    rows[74] = 'recent output'
    rows[75] = 'codex>'
    const fixture = { rows, width: 80, srWindowTop, srWindowBottom: srWindowTop + 9, cursorY: 75 }
    expect(readTailFromBufferFixtureForTests(fixture, 2, 20000).text).toBe('recent output\ncodex>')
  })

  // A 30-row buffer whose visible window only shows the bottom 10 rows (20..29). The completion phrase
  // sits at row 5 — well ABOVE the visible fold but inside the buffer. The OLD code (srWindow only)
  // would NEVER see it; the fixed code reads rows [30-80 clamped to 0 .. 29] = the whole buffer.
  function bufferWithScrolledOffCompletion(): ConsoleBufferFixture {
    const rows: string[] = []
    for (let i = 0; i < 30; i += 1) rows.push(`line ${i}`)
    rows[5] = 'Task completed successfully' // scrolled-off completion phrase
    rows[27] = 'agy>' // a later idle prompt that IS visible
    return {
      rows,
      width: 80,
      srWindowTop: 20,
      srWindowBottom: 29,
      title: '[ . ] Action Required | Inkforge',
    }
  }

  it('includes recent scrollback above the visible srWindow region', () => {
    const fixture = bufferWithScrolledOffCompletion()
    // request 80 lines: the buffer is only 30 rows, so we read all of them (rows 0..29).
    const result = readTailFromBufferFixtureForTests(fixture, 80, 20000)
    expect(result.ok).toBe(true)
    expect(result.attached).toBe(true)
    // the scrolled-off completion phrase (row 5, NOT in srWindow 20..29) must be present.
    expect(result.text).toContain('Task completed successfully')
    // a visible-region line is also present.
    expect(result.text).toContain('agy>')
    // lineCount reflects buffer rows collected (30), not just the 10 visible rows.
    expect(result.lineCount).toBe(30)
    expect(result.title).toBe('[ . ] Action Required | Inkforge')
  })

  it('proves the OLD visible-window-only behaviour would have MISSED the completion phrase', () => {
    const fixture = bufferWithScrolledOffCompletion()
    // The completion phrase is at row 5; the visible window is rows 20..29. Had readTail clamped to
    // srWindow (the pre-fix behaviour), the phrase would be excluded. Assert it is NOT excluded now.
    const result = readTailFromBufferFixtureForTests(fixture, 80, 20000)
    const visibleOnly = fixture.rows.slice(fixture.srWindowTop, fixture.srWindowBottom + 1).join('\n')
    expect(visibleOnly).not.toContain('Task completed successfully') // confirms it was scrolled off
    expect(result.text).toContain('Task completed successfully') // confirms the fix captures it
  })

  it('caps to the requested `lines` when the active output fills a larger buffer', () => {
    // 100-row buffer, request only the bottom 3 lines.
    const rows: string[] = []
    for (let i = 0; i < 100; i += 1) rows.push(`row-${i}`)
    const fixture: ConsoleBufferFixture = { rows, width: 80, srWindowTop: 90, srWindowBottom: 99 }
    const result = readTailFromBufferFixtureForTests(fixture, 3, 20000)
    expect(result.ok).toBe(true)
    // only the last 3 buffer rows (97, 98, 99) are returned.
    expect(result.text).toBe('row-97\nrow-98\nrow-99')
  })
})
