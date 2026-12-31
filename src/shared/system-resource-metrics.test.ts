import { describe, expect, it } from 'vitest'
import { statusTileSchema } from './schemas/r8-runtime'
import type { SystemMetrics } from './schemas/system-monitor'
import { buildSystemResourceStatusTiles, readSystemResourcePercentages } from './system-resource-metrics'

const metrics: SystemMetrics = {
  ts: 42,
  cpu: { available: true, totalPercent: 0, perCore: [], coreCount: 8, uptimeSec: 60, source: 'windows-taskmgr' },
  mem: { totalBytes: 100, usedBytes: 0, availableBytes: 100, usedPercent: 0 },
  disk: { available: false }, network: { available: false }, gpu: { available: false },
  source: 'mixed', degraded: []
}

describe('true system resource display', () => {
  it('preserves genuine zero and emits valid source-bound status tiles', () => {
    expect(readSystemResourcePercentages(metrics)).toEqual({ cpu: 0, memory: 0 })
    const tiles = buildSystemResourceStatusTiles(metrics, 1000)
    tiles.forEach(tile => expect(statusTileSchema.safeParse(tile).success).toBe(true))
    expect(tiles[0]).toMatchObject({ value: 0, badgeValue: '0%', updatedAt: 1000, source: 'system-metrics:windows-taskmgr' })
    expect(tiles[1]).toMatchObject({ value: 0, badgeValue: '0%', source: 'system-metrics:mixed' })
  })

  it.each([undefined, null])('keeps a missing snapshot unavailable (%s)', input => {
    expect(readSystemResourcePercentages(input)).toEqual({ cpu: null, memory: null })
    buildSystemResourceStatusTiles(input).forEach(tile => {
      expect(tile).toMatchObject({ value: '—', updatedAt: 0, source: 'system-metrics:unavailable' })
      expect(tile.badgeValue).toBeUndefined()
      expect(tile.badgeType).toBeUndefined()
    })
  })

  it('distinguishes an unavailable CPU placeholder from real zero memory', () => {
    const input = { ...metrics, cpu: { ...metrics.cpu, available: false } }
    expect(readSystemResourcePercentages(input)).toEqual({ cpu: null, memory: 0 })
    expect(buildSystemResourceStatusTiles(input, 1000)[0]).toMatchObject({ value: '—', updatedAt: 1000 })
  })

  it.each([NaN, Infinity, -1, 100.1])('rejects invalid percentages instead of clamping %s', value => {
    expect(readSystemResourcePercentages({
      ...metrics, cpu: { ...metrics.cpu, totalPercent: value }, mem: { ...metrics.mem, usedPercent: value }
    })).toEqual({ cpu: null, memory: null })
  })

  it.each([0, NaN, Infinity])('requires a positive finite memory total (%s)', totalBytes => {
    expect(readSystemResourcePercentages({ ...metrics, mem: { ...metrics.mem, totalBytes } }).memory).toBeNull()
  })
})
