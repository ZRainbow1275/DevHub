import { describe, expect, it } from 'vitest'
import { parseSessionSchema } from '@shared/schemas/r8-runtime'
import { LineBasedStrategy } from './LineBasedStrategy'

function context(tool: 'codex' | 'claude' | 'gemini' | 'unknown' = 'codex') {
  return {
    session: parseSessionSchema.parse({
      sessionId: 'line-session',
      instanceId: 'line-instance',
      tool,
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

describe('LineBasedStrategy', () => {
  it('does not throw on a "Step n/0" line and reports unknown progress (review idx4)', () => {
    // source: review idx4 — tools commonly print a 0-total before the count is known ('Step 0/0',
    // 'Step 1/0'). cliEventPayloadSchema.total is positive(), so emitting total:0 made the schema parse
    // THROW (caught upstream -> the whole tail was discarded + the read degraded to title-only). The fix
    // omits the offending total and reports progress null while keeping the (valid) step.
    const strategy = new LineBasedStrategy('codex')
    expect(() => strategy.parseChunk('Step 0/0', context())).not.toThrow()
    const zero = strategy.parseChunk('Step 0/0', context())
    expect(zero).toHaveLength(1)
    expect(zero[0]).toMatchObject({ eventType: 'progress', progress: null })
    expect(zero[0].payload).not.toHaveProperty('total')

    const oneOverZero = strategy.parseChunk('Step 1/0', context())[0]
    expect(oneOverZero).toMatchObject({ eventType: 'progress', progress: null })
    expect(oneOverZero.payload).toMatchObject({ step: 1 })
    expect(oneOverZero.payload).not.toHaveProperty('total')
  })

  it('still emits a positive total for a normal "Step n/m" line', () => {
    const strategy = new LineBasedStrategy('codex')
    const event = strategy.parseChunk('Step 3/10', context())[0]
    expect(event).toMatchObject({ eventType: 'progress', progress: 0.3, payload: { step: 3, total: 10 } })
  })

  it('recognizes common start/launch/begin verb forms as real work starting', () => {
    const strategy = new LineBasedStrategy('claude')
    for (const line of ['Starting now.', 'Task started', 'Launching tool', 'Process begins', 'Beginning validation']) {
      const event = strategy.parseChunk(line, context('claude'))[0]
      expect(event, line).toMatchObject({ phase: 'working', eventType: 'start', progress: null })
    }
    expect(strategy.parseChunk('Restart preference', context('claude'))[0].eventType).not.toBe('start')
  })

  it('keeps phase evidence without inventing task progress', () => {
    const strategy = new LineBasedStrategy('codex')

    expect(strategy.parseChunk('Thinking...', context())[0]).toMatchObject({
      phase: 'thinking',
      eventType: 'phase_marker',
      progress: null
    })
    expect(strategy.parseChunk(
      'gpt-5.6-sol max · D:\\work · Context 51% left · 258K window',
      context()
    )[0]).toMatchObject({
      eventType: 'message-out',
      progress: null
    })
    for (const line of ['CPU 51%', 'Memory 44%', 'Context 51% left', 'Token budget 72%']) {
      expect(strategy.parseChunk(line, context())[0].progress, line).toBeNull()
    }
  })

  it('does not trust percentage prose as task progress', () => {
    const strategy = new LineBasedStrategy('codex')
    for (const line of ['Progress: 42%', 'The report says progress: 42% while planning', '75% complete']) {
      expect(strategy.parseChunk(line, context())[0], line).toMatchObject({ progress: null })
      expect(strategy.parseChunk(line, context())[0]?.eventType, line).not.toBe('progress')
    }
  })

  it('does not throw and preserves later events when a chunk mixes "Step n/0" with a real line', () => {
    // source: review idx4 — before the fix a single Step n/0 line aborted the ENTIRE map, dropping all
    // other validly-parseable events in the same tail.
    const strategy = new LineBasedStrategy('codex')
    const events = strategy.parseChunk(['Step 0/0', 'Build complete'].join('\n'), context())
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ progress: null })
    expect(events[1]).toMatchObject({ phase: 'completed', eventType: 'completion' })
  })

  it('strict completion does NOT over-match "done in N <prose>" / unit-less "finished in N of M" (review idx15)', () => {
    // source: review idx15 — the strict completion regex left the time unit OPTIONAL and the
    // `finished in N` branch had no unit, so progress/ETA prose false-completed. This regex is the
    // DEFAULT for every tool routed through LineBasedStrategy (incl. the bare unknown parser).
    const strategy = new LineBasedStrategy('unknown')
    for (const line of ['done in 5 hours remaining', 'done in 2 steps', 'finished in 3 of 12 files']) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.eventType, line).not.toBe('completion')
    }
  })

  it('strict completion still matches genuine compact-unit completions (review idx15)', () => {
    const strategy = new LineBasedStrategy('unknown')
    for (const line of ['done in 1.2s', 'finished in 4.2s', 'Build complete', 'All tests passed']) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event, line).toMatchObject({ phase: 'completed', eventType: 'completion' })
    }
  })

  it('strict completion does NOT over-match "task completely"/"task completion" (finding #6)', () => {
    // source: 0602 code-review finding #6 — the `task complete(d)?` branch must carry an explicit right
    // boundary so prose like 'task completely configurable' / 'waiting for task completion' does NOT flip
    // to completed.
    const strategy = new LineBasedStrategy('unknown')
    for (const line of ['task completely configurable', 'waiting for task completion', 'this is task completeness']) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.eventType, line).not.toBe('completion')
    }
  })

  it('strict completion still matches independent terminal completion lines', () => {
    const strategy = new LineBasedStrategy('unknown')
    for (const line of ['task complete', 'task completed', 'Task completed successfully', '全部完成。']) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event, line).toMatchObject({ phase: 'completed', eventType: 'completion' })
    }
  })

  it('strict completion does not treat model prose about completion as terminal evidence', () => {
    const strategy = new LineBasedStrategy('unknown')
    for (const line of [
      'the task completed cleanly',
      'I will verify that the task completed cleanly after tests',
      'Do not claim task completed until QA',
      '该步骤完成后继续'
    ]) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event.phase, line).not.toBe('completed')
      expect(event.eventType, line).not.toBe('completion')
    }
  })

  it('recognizes real error status lines without treating model prose about errors as failures', () => {
    const strategy = new LineBasedStrategy('unknown')
    for (const line of ['Error: build failed', 'TypeError: invalid value', 'failed to compile', 'npm ERR! lifecycle']) {
      expect(strategy.parseChunk(line, context('unknown'))[0], line).toMatchObject({
        phase: 'error',
        eventType: 'error'
      })
    }
    for (const line of ['I will test error handling', 'Error handling: keep the exception visible', 'The previous command failed because the fixture is intentional']) {
      const event = strategy.parseChunk(line, context('unknown'))[0]
      expect(event.phase, line).not.toBe('error')
      expect(event.eventType, line).not.toBe('error')
    }
  })
})
