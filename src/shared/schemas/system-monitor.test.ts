import { describe, it, expect } from 'vitest'

import {
  systemMetricsSchema,
  processUnifiedViewModelSchema,
  processSortColumnSchema,
  processSetModeRequestSchema,
  processSetModeResultSchema,
  processLoadDeepResultSchema,
  processLoadDeepRequestSchema,
  processProbeRequestSchema,
  processGetUnifiedResultSchema,
  processGenerationInventorySchema
} from './system-monitor'

// source: 02-spec §3/§9 — schema backward compatibility + best-effort availability. New fields are
// optional/defaulted so old snapshots parse; rate metrics surface availability not fabricated zeros.

describe('systemMetricsSchema', () => {
  it('accepts the current Windows Task Manager process-time CPU source', () => {
    const parsed = systemMetricsSchema.parse({
      ts: 1,
      cpu: {
        totalPercent: 42.5,
        perCore: [],
        coreCount: 20,
        uptimeSec: 10,
        available: true,
        source: 'windows-taskmgr'
      },
      mem: {
        totalBytes: 100,
        usedBytes: 50,
        availableBytes: 50,
        usedPercent: 50
      },
      disk: { available: false },
      network: { available: false },
      gpu: { available: false },
      source: 'mixed',
      degraded: ['disk', 'network', 'gpu']
    })

    expect(parsed.cpu.source).toBe('windows-taskmgr')
  })

  it('parses a minimal best-effort-degraded metrics object (disk/net/gpu unavailable)', () => {
    const parsed = systemMetricsSchema.parse({
      ts: 1,
      cpu: { totalPercent: 10, coreCount: 4, uptimeSec: 100 },
      mem: { totalBytes: 100, usedBytes: 40, availableBytes: 60, usedPercent: 40 },
      disk: {},
      network: {},
      gpu: {},
      source: 'os'
    })
    expect(parsed.cpu.perCore).toEqual([])
    expect(parsed.cpu.available).toBe(true)
    expect(parsed.disk.available).toBe(false)
    expect(parsed.network.available).toBe(false)
    expect(parsed.gpu.available).toBe(false)
    expect(parsed.degraded).toEqual([])
  })

  it('rejects unknown top-level keys (strict)', () => {
    expect(() => systemMetricsSchema.parse({
      ts: 1,
      cpu: { totalPercent: 10, coreCount: 4, uptimeSec: 100 },
      mem: { totalBytes: 100, usedBytes: 40, availableBytes: 60, usedPercent: 40 },
      disk: {}, network: {}, gpu: {}, source: 'os', extra: true
    })).toThrow()
  })

  it('expresses system CPU unavailable without changing legacy totalPercent to nullable', () => {
    const parsed = systemMetricsSchema.parse({
      ts: 1,
      cpu: {
        totalPercent: 0,
        coreCount: 4,
        uptimeSec: 100,
        available: false,
        source: 'os',
        unavailableReason: 'pdh-unavailable'
      },
      mem: { totalBytes: 100, usedBytes: 40, availableBytes: 60, usedPercent: 40 },
      disk: {}, network: {}, gpu: {}, source: 'os'
    })

    expect(parsed.cpu.totalPercent).toBe(0)
    expect(parsed.cpu.available).toBe(false)
    expect(parsed.cpu.source).toBe('os')
    expect(parsed.cpu.unavailableReason).toBe('pdh-unavailable')
  })
})

describe('processUnifiedViewModelSchema', () => {
  it('parses an old-shaped row without deep fields (deep fields optional)', () => {
    const parsed = processUnifiedViewModelSchema.parse({
      pid: 4242,
      name: 'node.exe'
    })
    expect(parsed.cpu).toBe(0)
    expect(parsed.command).toBe('')
    expect(parsed.deepLoaded).toBe(false)
    expect(parsed.threadCount).toBeUndefined()
  })

  it('parses a full deep+rate row', () => {
    const parsed = processUnifiedViewModelSchema.parse({
      pid: 4242, name: 'node.exe', cpu: 12, memory: 256, threadCount: 18, handleCount: 410,
      priority: 8, userName: 'alice', startTimeReal: 1000, diskReadRate: 1024, gpuPercent: 50,
      isDev: true, deepLoaded: true
    })
    expect(parsed.gpuPercent).toBe(50)
    expect(parsed.isDev).toBe(true)
  })

  it('rejects gpuPercent out of 0-100 range', () => {
    expect(() => processUnifiedViewModelSchema.parse({ pid: 1, name: 'x', gpuPercent: 150 })).toThrow()
  })
})

describe('processSortColumnSchema', () => {
  it('keeps all existing columns and adds the new deep-field / metric columns', () => {
    for (const col of ['name', 'pid', 'cpu', 'memory', 'port', 'startTime', 'status', 'type']) {
      expect(processSortColumnSchema.safeParse(col).success).toBe(true)
    }
    for (const col of ['threads', 'handles', 'priority', 'user', 'startTimeReal', 'disk', 'network', 'gpu']) {
      expect(processSortColumnSchema.safeParse(col).success).toBe(true)
    }
    expect(processSortColumnSchema.safeParse('bogus').success).toBe(false)
  })
})

describe('process load-deep / unified result degraded report (02-spec §3.3/§5.4)', () => {
  it('bounds deep-load cardinality and rejects invalid or duplicate PIDs at the IPC trust boundary', () => {
    expect(processLoadDeepRequestSchema.parse({ pids: [1, 2, 3] }).pids).toEqual([1, 2, 3])
    expect(processLoadDeepRequestSchema.safeParse({ pids: [1, 1] }).success).toBe(false)
    expect(processLoadDeepRequestSchema.safeParse({ pids: [0] }).success).toBe(false)
    expect(processLoadDeepRequestSchema.safeParse({ pids: Array.from({ length: 61 }, (_, index) => index + 1) }).success).toBe(false)
  })

  it('requires a strict positive PID and validates optional process generation/request identity', () => {
    expect(processProbeRequestSchema.parse({ pid: 42 })).toMatchObject({ pid: 42, force: false })
    expect(processProbeRequestSchema.safeParse({ pid: -1 }).success).toBe(false)
    expect(processProbeRequestSchema.safeParse({ pid: 42, processStartedAt: 0 }).success).toBe(false)
    expect(processProbeRequestSchema.safeParse({ pid: 42, requestId: 'not-a-uuid' }).success).toBe(false)
  })

  it('defaults degraded to [] when an old payload omits it (backward compatible)', () => {
    const deep = processLoadDeepResultSchema.parse({ rows: [], loadedAt: 1 })
    expect(deep.degraded).toEqual([])
    const unified = processGetUnifiedResultSchema.parse({ mode: 'dev', rows: [], scannedAt: 1 })
    expect(unified.degraded).toEqual([])
  })

  it('carries the honest degraded families (network always unavailable per-process)', () => {
    const deep = processLoadDeepResultSchema.parse({ rows: [], loadedAt: 1, degraded: ['gpu', 'network'] })
    expect(deep.degraded).toEqual(['gpu', 'network'])
  })

  it('rejects a degraded family outside the reused enum (strict)', () => {
    expect(() => processLoadDeepResultSchema.parse({ rows: [], loadedAt: 1, degraded: ['cpu'] })).toThrow()
  })
})

describe('process set-mode contracts', () => {
  it('parses strict requested/effective/inventory revision state and typed failures', () => {
    expect(processSetModeRequestSchema.parse({ mode: 'all' }).mode).toBe('all')
    const rejected = processSetModeResultSchema.parse({
      ok: false,
      mode: 'dev',
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2,
      scanRevision: 1,
      pending: false,
      stale: false,
      retryable: false,
      rejected: true,
      code: 'E_FEATURE_DISABLED',
      reason: '全进程模式未启用'
    })
    expect(rejected.rejected).toBe(true)
    expect(rejected.code).toBe('E_FEATURE_DISABLED')
    expect(rejected.scanRevision).toBe(1)
    expect(() => processSetModeResultSchema.parse({ ...rejected, code: 'free-text-code' })).toThrow()
    expect(() => processSetModeResultSchema.parse({ ...rejected, unexpected: true })).toThrow()
  })
})

describe('complete process generation inventory', () => {
  it('accepts compact exact identities and an authoritative empty inventory', () => {
    const rows = [{ pid: 42, processStartedAt: 1_700_000_000_000 }]
    expect(processGenerationInventorySchema.parse(rows)).toEqual(rows)
    expect(processGenerationInventorySchema.parse([])).toEqual([])
  })

  it.each([
    { pid: 0, processStartedAt: 1000 },
    { pid: 0x100000000, processStartedAt: 1000 },
    { pid: 42.5, processStartedAt: 1000 },
    { pid: 42, processStartedAt: 0 },
    { pid: 42, processStartedAt: 1.5 },
    { pid: 42, processStartedAt: Number.MAX_SAFE_INTEGER + 1 },
    { pid: 42, processStartedAt: '1000' },
    { pid: 42, processStartedAt: true },
    { pid: 42, processStartedAt: 1000, startTime: 1000 }
  ])('rejects malformed generation %j', row => {
    expect(processGenerationInventorySchema.safeParse([row]).success).toBe(false)
  })

  it('rejects duplicate PID generations instead of selecting an ambiguous owner', () => {
    expect(processGenerationInventorySchema.safeParse([
      { pid: 42, processStartedAt: 1000 },
      { pid: 42, processStartedAt: 2000 }
    ]).success).toBe(false)
  })
})
