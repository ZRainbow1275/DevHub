import { describe, it, expect } from 'vitest'

import * as SignalFusion from './signal-fusion'
import { SIGNAL_SOURCES, signalWeightMapSchema, type SignalSource } from './signal-fusion'

// source: 0602/01-spec §3.4 + finding #25 — single-source-of-truth for default signal weights.
// A prior divergent DEFAULT_SIGNAL_WEIGHTS constant in this file summed to 1.2 (would fail
// signalWeightMapSchema's sum-to-1.0 invariant), had zero consumers, and diverged from the real
// runtime defaults (RAW_DEFAULT_SIGNAL_WEIGHTS in main/services/detection/WeightProfile.ts).
// These tests lock in: (1) the dead divergent constant is gone, (2) the authoritative runtime
// default, after normalization (the path the engine actually uses), validates and sums to 1.0.
describe('signal-fusion default weights (ZOD-SINGLE-SOURCE)', () => {
  it('no longer exports a divergent DEFAULT_SIGNAL_WEIGHTS constant', () => {
    expect((SignalFusion as Record<string, unknown>).DEFAULT_SIGNAL_WEIGHTS).toBeUndefined()
  })

  it('the authoritative normalized default weights validate against signalWeightMapSchema and sum to 1.0', () => {
    // Mirrors RAW_DEFAULT_SIGNAL_WEIGHTS (main/services/detection/WeightProfile.ts) — the single
    // authoritative source the runtime normalizes before validation. Kept in lockstep here only to
    // assert the invariant; the runtime constant remains the source of truth.
    const rawDefault: Record<SignalSource, number> = {
      cli_parse: 0.8,
      window_title: 0.4,
      process_cpu_io: 0.2,
      task_queue: 0.18,
      watchdog: 0.12,
      user_feedback: 0.3,
      console_content: 0.8,
      spinner_present: 0,
      ever_active: 0
    }

    const rawSum = SIGNAL_SOURCES.reduce((total, source) => total + rawDefault[source], 0)
    const normalized = SIGNAL_SOURCES.reduce<Record<SignalSource, number>>((weights, source) => {
      weights[source] = rawDefault[source] / rawSum
      return weights
    }, {} as Record<SignalSource, number>)

    const sum = Object.values(normalized).reduce((total, value) => total + value, 0)
    expect(Math.abs(sum - 1)).toBeLessThanOrEqual(0.01)
    expect(signalWeightMapSchema.safeParse(normalized).success).toBe(true)
  })

  it('rejects an unnormalized weight map that does not sum to 1.0 (e.g. the old 1.2 table)', () => {
    const divergent: Record<SignalSource, number> = {
      cli_parse: 0.4,
      console_content: 0.4,
      window_title: 0.2,
      process_cpu_io: 0.2,
      task_queue: 0,
      watchdog: 0,
      user_feedback: 0,
      spinner_present: 0,
      ever_active: 0
    }
    const result = signalWeightMapSchema.safeParse(divergent)
    expect(result.success).toBe(false)
  })
})
