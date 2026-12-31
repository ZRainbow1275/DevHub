import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { windowsSupplementalProbeLane } from '../runtime/WindowsCimProbeLane'

import {
  buildSystemMetrics,
  SystemMetricsCollector,
  type SystemCpuTotalProvider,
  type SystemMetricsRawInputs,
  type TaskManagerCpuProvider
} from './SystemMetricsCollector'

interface TestSiWorker {
  requests: Array<{ id: number; name: string }>
  terminate: () => Promise<number>
  emit: (event: string, value: unknown) => boolean
}

const workerState = vi.hoisted(() => ({ workers: [] as TestSiWorker[] }))
const graphicsProbe = vi.hoisted(() => ({ sample: vi.fn<() => Promise<unknown>>(), dispose: vi.fn<() => void>() }))

vi.mock('./WindowsSiGraphicsProbe', () => ({
  WindowsSiGraphicsProbe: class {
    sample = graphicsProbe.sample
    dispose = graphicsProbe.dispose
  }
}))

vi.mock('node:worker_threads', async importOriginal => {
  const actual = await importOriginal<typeof import('node:worker_threads')>()
  const { EventEmitter } = await import('node:events')
  class WorkerMock extends EventEmitter {
    readonly requests: Array<{ id: number; name: string }> = []
    readonly terminate = vi.fn(async () => 0)
    constructor() {
      super()
      workerState.workers.push(this)
    }
    unref(): void {}
    postMessage(request: { id: number; name: string }): void {
      this.requests.push(request)
    }
  }
  return {
    ...actual,
    Worker: WorkerMock,
    default: { ...actual, Worker: WorkerMock }
  }
})

// source: 02-spec §9 — representative sampled fixtures (synthetic, not live captures). The si.* values
// below are hand-authored in the shape systeminformation@5.x returns on Windows. Assertions verify
// multi-source priority (si -> pdh -> os) and honest degradation (best-effort metrics surface available:false,
// never a fabricated 0; a wrong-unit/wrong-quantity value is NEVER shown as real — idx19/idx20). These
// unit fixtures back the BUILDER logic only; the Task-Manager-parity gate condition (CPU/mem within
// tolerance of a live OS reading) is backed by the opt-in win32 live bench
// (SystemMetricsCollector.taskmgr-bench), not by these samples.

const OS_FALLBACK = { coreCount: 8, uptimeSec: 123456, totalMem: 34_359_738_368, freeMem: 12_884_901_888 }

describe('SystemMetricsCollector shared consumers', () => {
  it('coalesces concurrent samples and records wall time separately from monotonic sample time', async () => {
    let finish: (value: null) => void = () => { throw new Error('sample not started') }
    const loadModule = vi.fn(() => new Promise<null>(resolve => { finish = resolve }))
    const collector = new SystemMetricsCollector({ loadModule, systemCpuProvider: null, now: () => 123 })
    expect(collector.getLastUpdatedAt()).toBe(0)
    const first = collector.sample()
    const second = collector.sample()
    expect(second).toBe(first)
    expect(loadModule).toHaveBeenCalledTimes(1)
    const before = Date.now()
    finish(null)
    const sample = await first
    expect(sample.ts).toBe(123)
    expect(collector.getLast()).toBe(sample)
    expect(collector.getLastUpdatedAt()).toBeGreaterThanOrEqual(before)
    expect(collector.getLastUpdatedAt()).toBeLessThanOrEqual(Date.now())
    expect(collector.sample()).not.toBe(first)
    await collector.sample()
    collector.dispose()
  })

  it('releases a rejected sample so a later explicit request can recover', async () => {
    const loadModule = vi.fn().mockRejectedValueOnce(new Error('load failed')).mockResolvedValue(null)
    const collector = new SystemMetricsCollector({ loadModule, systemCpuProvider: null })
    const first = collector.sample()
    expect(collector.sample()).toBe(first)
    await expect(first).rejects.toThrow('load failed')
    expect(collector.getLastUpdatedAt()).toBe(0)
    await expect(collector.sample()).resolves.toMatchObject({ source: 'os' })
    expect(loadModule).toHaveBeenCalledTimes(2)
    collector.dispose()
  })

  it('keeps the shutdown promise pending until the owned native sampler has drained', async () => {
    let release: () => void = () => { throw new Error('native disposal did not start') }
    const nativeDispose = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
    const createSystemCpuProvider = vi.fn((): SystemCpuTotalProvider => ({
      requestSystemCpuTotal: () => true,
      getSystemCpuTotal: () => ({ available: false }),
      dispose: nativeDispose
    }))
    const collector = new SystemMetricsCollector({
      loadModule: async () => null, createSystemCpuProvider,
      createTaskManagerCpuProvider: () => null, preferTaskManagerCpu: true
    })
    await collector.sample('summary')

    const closing = collector.dispose()
    const settled = vi.fn()
    const observed = Promise.resolve(closing).then(settled)
    try {
      expect(collector.dispose()).toBe(closing)
      await Promise.resolve()
      expect(nativeDispose).toHaveBeenCalledOnce()
      expect(settled).not.toHaveBeenCalled()
      await collector.sample('summary')
      expect(createSystemCpuProvider).toHaveBeenCalledOnce()
    } finally {
      release()
      await observed
    }
    expect(settled).toHaveBeenCalledOnce()
  })
})

// Representative si.currentLoad() / si.mem() / si.fsStats() / si.networkStats() / si.graphics() sample
// for a host where every probe succeeds.
const FULL_SI: SystemMetricsRawInputs = {
  currentLoad: { currentLoad: 37.4, cpus: [{ load: 40 }, { load: 12 }, { load: 80 }, { load: 5 }, { load: 60 }, { load: 9 }, { load: 33 }, { load: 20 }] },
  mem: { total: 34_359_738_368, used: 21_474_836_480, available: 12_884_901_888, active: 18_000_000_000, cached: 5_000_000_000, swapused: 0 },
  fsStats: { rx_sec: 1_048_576, wx_sec: 524_288 },
  disksIO: { rIO_sec: 120, wIO_sec: 60, tIO_sec: 180 },
  networkStats: [{ rx_sec: 2_000_000, tx_sec: 500_000 }, { rx_sec: 0, tx_sec: 0 }],
  graphics: { controllers: [{ model: 'NVIDIA RTX 4070', utilizationGpu: 24, memoryUsed: 2048, memoryTotal: 12288 }] },
  osFallback: OS_FALLBACK,
  ts: 1000
}

describe('buildSystemMetrics — multi-source priority', () => {
  it('uses systeminformation when every probe succeeds and reports source mixed only with one source as systeminformation', () => {
    const metrics = buildSystemMetrics(FULL_SI)
    expect(metrics.cpu.totalPercent).toBe(37.4)
    expect(metrics.cpu.available).toBe(true)
    expect(metrics.cpu.source).toBe('systeminformation')
    expect(metrics.cpu.perCore).toHaveLength(8)
    expect(metrics.cpu.coreCount).toBe(8)
    expect(metrics.cpu.uptimeSec).toBe(123456)
    expect(metrics.mem.usedBytes).toBe(21_474_836_480)
    expect(metrics.mem.usedPercent).toBeCloseTo(62.5, 1)
    // idx20: committedBytes is NOT sourced from mem.active (working-set) — systeminformation does not
    // expose the Windows commit charge, so Committed/提交 stays unavailable rather than echoing a wrong
    // quantity (which on Windows equals mem.used).
    expect(metrics.mem.committedBytes).toBeUndefined()
    expect(metrics.disk.available).toBe(true)
    expect(metrics.disk.readRate).toBe(1_048_576)
    expect(metrics.network.available).toBe(true)
    expect(metrics.network.rxRate).toBe(2_000_000)
    expect(metrics.gpu.available).toBe(true)
    expect(metrics.gpu.enginePercent).toBe(24)
    expect(metrics.gpu.memUsedBytes).toBe(2048 * 1024 * 1024)
    expect(metrics.source).toBe('systeminformation')
    expect(metrics.degraded).toEqual([])
  })

  it('uses PDH _Total when si.currentLoad is unavailable', () => {
    const metrics = buildSystemMetrics({
      currentLoad: null,
      pdh: { cpuTotalPercent: 37.4 },
      mem: null,
      fsStats: null,
      disksIO: null,
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 1500
    })
    expect(metrics.cpu.totalPercent).toBe(37.4)
    expect(metrics.cpu.perCore).toEqual([])
    expect(metrics.cpu.available).toBe(true)
    expect(metrics.cpu.source).toBe('pdh')
    expect(metrics.source).toBe('mixed')
  })

  it('prefers the Task Manager-compatible PDH CPU total when explicitly requested', () => {
    const metrics = buildSystemMetrics({
      ...FULL_SI,
      currentLoad: { currentLoad: 79, cpus: [{ load: 79 }] },
      pdh: { cpuTotalPercent: 43 },
      preferTaskManagerCpu: true,
      osFallback: OS_FALLBACK,
      ts: 1
    })

    expect(metrics.cpu.totalPercent).toBe(43)
    expect(metrics.cpu.perCore).toEqual([])
    expect(metrics.cpu.source).toBe('pdh')
  })

  it('prefers the native current-Task-Manager standard process-time metric over PDH and systeminformation', () => {
    const metrics = buildSystemMetrics({
      ...FULL_SI,
      currentLoad: { currentLoad: 79, cpus: [{ load: 79 }] },
      taskManagerCpu: { totalPercent: 41.25 },
      pdh: { cpuTotalPercent: 63, cpuCounterSource: 'processor-time' },
      preferTaskManagerCpu: true,
      osFallback: OS_FALLBACK,
      ts: 1
    })

    expect(metrics.cpu.totalPercent).toBe(41.25)
    expect(metrics.cpu.perCore).toEqual([])
    expect(metrics.cpu.source).toBe('windows-taskmgr')
    expect(metrics.source).toBe('mixed')
  })

  it('uses PDH byte-rate fallbacks when systeminformation disk/network probes are unavailable', () => {
    const metrics = buildSystemMetrics({
      currentLoad: { currentLoad: 10, cpus: [] },
      pdh: {
        diskReadRate: 1_048_576,
        diskWriteRate: 524_288,
        networkRxRate: 2_000_000,
        networkTxRate: 500_000,
        gpuPercent: 28
      },
      mem: { total: 1000, used: 400, available: 600 },
      fsStats: null,
      disksIO: null,
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 1750
    })
    expect(metrics.disk).toMatchObject({ available: true, readRate: 1_048_576, writeRate: 524_288 })
    expect(metrics.network).toMatchObject({ available: true, rxRate: 2_000_000, txRate: 500_000 })
    expect(metrics.gpu).toMatchObject({ available: true, enginePercent: 28 })
    expect(metrics.degraded).not.toContain('disk')
    expect(metrics.degraded).not.toContain('network')
    expect(metrics.degraded).not.toContain('gpu')
    expect(metrics.source).toBe('mixed')
  })

  it('prefers resident PDH live rates while retaining systeminformation GPU metadata on the Task Manager path', () => {
    const metrics = buildSystemMetrics({
      ...FULL_SI,
      preferTaskManagerCpu: true,
      taskManagerCpu: { totalPercent: 21 },
      pdh: {
        diskReadRate: 7_000,
        diskWriteRate: 3_000,
        networkRxRate: 9_000,
        networkTxRate: 4_000,
        gpuPercent: 41
      }
    })

    expect(metrics.disk).toMatchObject({ available: true, readRate: 7_000, writeRate: 3_000 })
    expect(metrics.network).toMatchObject({ available: true, rxRate: 9_000, txRate: 4_000 })
    expect(metrics.gpu).toMatchObject({
      available: true,
      enginePercent: 41,
      memUsedBytes: 2048 * 1024 * 1024,
      memTotalBytes: 12288 * 1024 * 1024,
      name: 'NVIDIA RTX 4070'
    })
    expect(metrics.source).toBe('mixed')
  })

  it('chooses the largest measured VRAM when the adapters only report capacity', () => {
    const controllers = [
      { model: 'OrayIddDriver Device', vram: 0 },
      { model: 'Intel(R) Iris(R) Xe Graphics', vram: 1024 },
      { model: 'NVIDIA GeForce RTX 3060 Laptop GPU', vram: 6144 }
    ]
    const metrics = buildSystemMetrics({
      ...FULL_SI, preferTaskManagerCpu: true, pdh: { gpuPercent: 5.75 }, graphics: { controllers }
    })
    expect(metrics.gpu).toMatchObject({
      name: controllers[2].model, enginePercent: 5.75, available: true, memTotalBytes: 6 * 1024 ** 3
    })
    expect(metrics.gpu.memUsedBytes).toBeUndefined()
    const active = { ...controllers[1], utilizationGpu: 8, memoryUsed: 4 }
    const dynamic = buildSystemMetrics({ ...FULL_SI, graphics: { controllers: [controllers[2], active] } })
    expect(dynamic.gpu).toMatchObject({
      name: active.model, enginePercent: 8, memUsedBytes: 4 * 1024 ** 2, memTotalBytes: 1024 ** 3
    })
    const reportedZero = buildSystemMetrics({ ...FULL_SI, graphics: { controllers: [controllers[0]] } })
    expect(reportedZero.gpu).toMatchObject({ name: controllers[0].model, memTotalBytes: 0, available: false })
  })

  it('uses PDH network rates when systeminformation returns adapter rows with null rates', () => {
    const metrics = buildSystemMetrics({
      currentLoad: { currentLoad: 10, cpus: [] },
      pdh: { networkRxRate: 2048, networkTxRate: 1024 },
      mem: { total: 1000, used: 400, available: 600 },
      fsStats: { rx_sec: 10, wx_sec: 5 },
      networkStats: [{ rx_sec: null, tx_sec: null }],
      graphics: { controllers: [{ utilizationGpu: 8 }] },
      osFallback: OS_FALLBACK,
      ts: 1800
    })

    expect(metrics.network).toMatchObject({ available: true, rxRate: 2048, txRate: 1024 })
    expect(metrics.degraded).not.toContain('network')
    expect(metrics.source).toBe('mixed')
  })

  it('REGRESSION idx17: CPU degrades honestly when both si.currentLoad and PDH _Total are unavailable', () => {
    // os has no instantaneous CPU%. The legacy numeric total stays 0 only as a compatibility placeholder;
    // cpu.available=false is what prevents the UI from presenting it as a true 0% load.
    const metrics = buildSystemMetrics({
      currentLoad: null,
      pdh: null,
      mem: null,
      fsStats: null,
      disksIO: null,
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 1500
    })
    expect(metrics.cpu.totalPercent).toBe(0)
    expect(metrics.cpu.perCore).toEqual([])
    expect(metrics.cpu.available).toBe(false)
    expect(metrics.cpu.source).toBe('os')
    expect(metrics.cpu.unavailableReason).toBe('pdh-unavailable')
    // os is the only resolved source for this all-absent input.
    expect(metrics.source).toBe('os')
  })

  it('falls back to os for memory when si.mem is absent', () => {
    const metrics = buildSystemMetrics({
      currentLoad: null,
      mem: null,
      fsStats: null,
      disksIO: null,
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 2000
    })
    expect(metrics.mem.totalBytes).toBe(OS_FALLBACK.totalMem)
    expect(metrics.mem.availableBytes).toBe(OS_FALLBACK.freeMem)
    expect(metrics.source).toBe('os')
  })

  it('REGRESSION R9.F2: derives memory usage from available memory when si.mem used and available disagree', () => {
    const metrics = buildSystemMetrics({
      ...FULL_SI,
      mem: {
        total: 1000,
        used: 900,
        available: 400,
        cached: 50
      }
    })

    expect(metrics.mem.totalBytes).toBe(1000)
    expect(metrics.mem.availableBytes).toBe(400)
    expect(metrics.mem.usedBytes).toBe(600)
    expect(metrics.mem.usedPercent).toBe(60)
    expect(metrics.mem.cachedBytes).toBe(50)
  })

  it('marks disk/network/gpu unavailable and degraded when no source resolves (never fabricates 0)', () => {
    const metrics = buildSystemMetrics({
      currentLoad: { currentLoad: 10, cpus: [] },
      mem: { total: 100, used: 40, available: 60 },
      fsStats: null,
      disksIO: null,
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 3000
    })
    expect(metrics.disk.available).toBe(false)
    expect(metrics.disk.readRate).toBeUndefined()
    expect(metrics.network.available).toBe(false)
    expect(metrics.network.rxRate).toBeUndefined()
    expect(metrics.gpu.available).toBe(false)
    expect(metrics.gpu.enginePercent).toBeUndefined()
    expect(metrics.degraded).toEqual(expect.arrayContaining(['disk', 'network', 'gpu']))
  })

  it('REGRESSION idx19: disksIO IOPS values are NOT surfaced as byte-rate readRate/writeRate when fsStats is absent', () => {
    // si.disksIO rIO_sec/wIO_sec are I/O OPERATIONS per second (IOPS), not bytes/sec. The schema + the
    // SystemMetricsHeader render readRate/writeRate as B/s, so mapping IOPS into them showed e.g.
    // "120 B/s" for a true 120 IOPS — a mislabeled quantity presented as real (R7-NO-MOCK). When fsStats
    // is absent disk must honestly degrade to unavailable, NOT borrow the wrong-unit disksIO value.
    const metrics = buildSystemMetrics({
      currentLoad: { currentLoad: 10, cpus: [] },
      mem: { total: 100, used: 40, available: 60 },
      fsStats: null,
      disksIO: { rIO_sec: 120, wIO_sec: 60, tIO_sec: 180 },
      networkStats: null,
      graphics: null,
      osFallback: OS_FALLBACK,
      ts: 3500
    })
    expect(metrics.disk.readRate).not.toBe(120) // never the raw IOPS shown as bytes/sec
    expect(metrics.disk.readRate).toBeUndefined()
    expect(metrics.disk.writeRate).toBeUndefined()
    expect(metrics.disk.available).toBe(false)
    expect(metrics.degraded).toContain('disk')
  })

  it('REGRESSION idx20: committedBytes stays undefined even when mem.active is present (no working-set mislabeled as Committed)', () => {
    const metrics = buildSystemMetrics({
      ...FULL_SI,
      mem: { total: 100, used: 40, available: 60, active: 40, cached: 10 }
    })
    // mem.active (working-set; on Windows == used) must NOT be echoed under the Committed label.
    expect(metrics.mem.committedBytes).toBeUndefined()
    // cached still resolves honestly from mem.cached.
    expect(metrics.mem.cachedBytes).toBe(10)
  })

  it('produces metrics that are real OS readings, not a dev-process sum', () => {
    // The collector never receives per-process CPU; its CPU comes straight from currentLoad. This is
    // the structural guarantee that the header is true-system, not a dev-sum faux value.
    const metrics = buildSystemMetrics({ ...FULL_SI, currentLoad: { currentLoad: 91, cpus: [] } })
    expect(metrics.cpu.totalPercent).toBe(91)
    expect(metrics.cpu.source).toBe('systeminformation')
  })
})

describe('SystemMetricsCollector — live degradation', () => {
  function makeTaskManagerCpuProvider(
    totalPercent: number | null
  ): TaskManagerCpuProvider & { sampleCount: number } {
    const provider: TaskManagerCpuProvider & { sampleCount: number } = {
      sampleCount: 0,
      sample() {
        provider.sampleCount += 1
        return totalPercent === null
          ? { available: false, reason: 'warming-up' }
          : { available: true, totalPercent }
      }
    }
    return provider
  }

  function makeCpuProvider(
    totalPercent: number | null,
    rates?: { diskReadRate?: number; diskWriteRate?: number; networkRxRate?: number; networkTxRate?: number; gpuPercent?: number }
  ): SystemCpuTotalProvider & { requestCount: number; readCount: number } {
    const provider: SystemCpuTotalProvider & { requestCount: number; readCount: number } = {
      requestCount: 0,
      readCount: 0,
      requestSystemCpuTotal() {
        provider.requestCount += 1
        return true
      },
      getSystemCpuTotal() {
        provider.readCount += 1
        return totalPercent === null
          ? { available: false }
          : { available: true, totalPercent }
      },
      getSystemRates() {
        return {
          ...rates,
          availability: {
            disk: rates?.diskReadRate !== undefined || rates?.diskWriteRate !== undefined,
            network: rates?.networkRxRate !== undefined || rates?.networkTxRate !== undefined,
            gpu: rates?.gpuPercent !== undefined
          }
        }
      }
    }
    return provider
  }

  it('keeps summary sampling free of detailed probes and preserves the full cache', async () => {
    const mem = vi.fn(async () => ({ total: 1000, used: 500, available: 500, swapused: 123 }))
    const graphics = vi.fn(async () => ({ controllers: [{ model: 'GPU', vram: 4096, utilizationGpu: 8 }] }))
    const loadModule = vi.fn(async () => ({ currentLoad: async () => ({ currentLoad: 79 }), mem, graphics }))
    const collector = new SystemMetricsCollector({
      loadModule,
      preferTaskManagerCpu: true,
      taskManagerCpuProvider: makeTaskManagerCpuProvider(43.5),
      systemCpuProvider: null
    })

    const summary = await collector.sample('summary')
    expect(summary.cpu.totalPercent).toBe(43.5)
    expect(summary.mem.totalBytes).toBeGreaterThan(0)
    expect(loadModule).not.toHaveBeenCalled()
    expect(collector.getLast()).toBeNull()

    const full = await collector.sample()
    expect(mem).toHaveBeenCalledTimes(1)
    expect(graphics).toHaveBeenCalledTimes(1)
    expect(full.mem.swapUsedBytes).toBe(123)
    expect(full.gpu.name).toBe('GPU')
    expect(collector.getLast('summary')).not.toBeNull()
    await collector.sample('summary')
    expect(mem).toHaveBeenCalledTimes(1)
    expect(graphics).toHaveBeenCalledTimes(1)
    expect(collector.getLast()).toBe(full)
  })

  it('uses the CPU fallback alone when Windows summary has no native CPU value', async () => {
    const load = vi.fn(async () => ({ currentLoad: 79 }))
    const mem = vi.fn(async () => ({ total: 1000, used: 500 }))
    const collector = new SystemMetricsCollector({
      loadModule: async () => ({ currentLoad: load, mem }),
      preferTaskManagerCpu: true,
      taskManagerCpuProvider: null,
      systemCpuProvider: null
    })
    const summary = await collector.sample('summary')
    expect(summary.cpu).toMatchObject({ available: true, totalPercent: 79, source: 'systeminformation' })
    expect(load).toHaveBeenCalledTimes(1)
    expect(mem).not.toHaveBeenCalled()
  })

  it('returns os-sourced metrics when systeminformation is unavailable', async () => {
    const collector = new SystemMetricsCollector({
      loadModule: async () => null,
      systemCpuProvider: null,
      uptime: () => 999,
      now: () => 42
    })
    const metrics = await collector.sample()
    expect(metrics.source).toBe('os')
    expect(metrics.ts).toBe(42)
    expect(metrics.cpu.uptimeSec).toBe(999)
    expect(metrics.cpu.available).toBe(false)
    expect(collector.getLast()).toBe(metrics)
  })

  it('keeps native metrics live while deferring optional probes during startup', async () => {
    let startupSettled = false
    const loadModule = vi.fn(async () => ({
      currentLoad: async () => ({ currentLoad: 79 }),
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      graphics: async () => ({ controllers: [{ utilizationGpu: 8 }] })
    }))
    const collector = new SystemMetricsCollector({
      loadModule,
      canStartSupplementalMetrics: () => startupSettled,
      preferTaskManagerCpu: true,
      taskManagerCpuProvider: null,
      systemCpuProvider: makeCpuProvider(43.5)
    })

    const duringStartup = await collector.sample()
    expect(duringStartup.cpu.totalPercent).toBe(43.5)
    expect(duringStartup.gpu.available).toBe(false)
    expect(loadModule).not.toHaveBeenCalled()

    startupSettled = true
    expect((await collector.sample()).gpu.available).toBe(true)

    startupSettled = false
    expect((await collector.sample()).gpu.available).toBe(true)
    expect(loadModule).toHaveBeenCalledTimes(1)
  })

  it('does not allocate the resident system PDH provider during startup scans', async () => {
    let startupSettled = false
    const createSystemCpuProvider = vi.fn(() => makeCpuProvider(67, { diskReadRate: 4096 }))
    const collector = new SystemMetricsCollector({
      loadModule: async () => null,
      canStartSupplementalMetrics: () => startupSettled,
      preferTaskManagerCpu: true,
      taskManagerCpuProvider: makeTaskManagerCpuProvider(42.75),
      createSystemCpuProvider
    })

    const cold = await collector.sample()
    expect(cold.cpu).toMatchObject({ source: 'windows-taskmgr', totalPercent: 42.75 })
    expect(createSystemCpuProvider).not.toHaveBeenCalled()
    expect(cold.disk.available).toBe(false)

    startupSettled = true
    const warm = await collector.sample()
    expect(warm.disk).toMatchObject({ available: true, readRate: 4096 })
    await collector.sample()
    expect(createSystemCpuProvider).toHaveBeenCalledOnce()
    collector.dispose()
  })

  it('does not run the fallback network probe while a preferred PDH rate is available', async () => {
    const rates: { networkRxRate?: number } = { networkRxRate: 0 }
    const networkStats = vi.fn(async () => [{ rx_sec: 2048, tx_sec: 512 }])
    const collector = new SystemMetricsCollector({
      loadModule: async () => ({
        currentLoad: async () => ({ currentLoad: 10 }),
        mem: async () => ({ total: 1000, used: 500 }),
        networkStats
      }),
      preferTaskManagerCpu: true,
      taskManagerCpuProvider: makeTaskManagerCpuProvider(10),
      systemCpuProvider: makeCpuProvider(10, rates)
    })

    const preferred = await collector.sample()
    expect(preferred.network).toMatchObject({ available: true, rxRate: 0 })
    expect(preferred.network.txRate).toBeUndefined()
    expect(networkStats).not.toHaveBeenCalled()

    delete rates.networkRxRate
    const fallback = await collector.sample()
    expect(fallback.network).toMatchObject({ available: true, rxRate: 2048, txRate: 512 })
    expect(networkStats).toHaveBeenCalledOnce()
    collector.dispose()
  })

  it('uses recorded si module functions when present', async () => {
    const cpuProvider = makeCpuProvider(66)
    let disksIoCalls = 0
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 12.5, cpus: [{ load: 12.5 }] }),
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => ({ rx_sec: 10, wx_sec: 5 }),
      disksIO: async () => {
        disksIoCalls += 1
        return { rIO_sec: 1, wIO_sec: 1, tIO_sec: 2 }
      },
      networkStats: async () => [{ rx_sec: 100, tx_sec: 50 }],
      graphics: async () => ({ controllers: [{ utilizationGpu: 8, memoryUsed: 64, memoryTotal: 4096 }] })
    }
    const collector = new SystemMetricsCollector({ loadModule: async () => fakeSi, systemCpuProvider: cpuProvider, now: () => 7 })
    const metrics = await collector.sample()
    expect(metrics.cpu.totalPercent).toBe(12.5)
    expect(metrics.cpu.source).toBe('systeminformation')
    expect(cpuProvider.requestCount).toBe(0)
    expect(cpuProvider.readCount).toBe(0)
    expect(metrics.disk.available).toBe(true)
    expect(metrics.gpu.available).toBe(true)
    expect(metrics.source).toBe('systeminformation')
    expect(disksIoCalls).toBe(0)
  })

  it('requests and prefers the Task Manager CPU provider even when all systeminformation metrics resolve', async () => {
    const cpuProvider = makeCpuProvider(43.5)
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 79, cpus: [{ load: 79 }] }),
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => ({ rx_sec: 10, wx_sec: 5 }),
      disksIO: async () => ({ rIO_sec: 1, wIO_sec: 1, tIO_sec: 2 }),
      networkStats: async () => [{ rx_sec: 100, tx_sec: 50 }],
      graphics: async () => ({ controllers: [{ utilizationGpu: 8, memoryUsed: 64, memoryTotal: 4096 }] })
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      taskManagerCpuProvider: null,
      systemCpuProvider: cpuProvider,
      preferTaskManagerCpu: true
    })

    const metrics = await collector.sample()

    expect(cpuProvider.requestCount).toBe(1)
    expect(cpuProvider.readCount).toBe(1)
    expect(metrics.cpu.totalPercent).toBe(43.5)
    expect(metrics.cpu.source).toBe('pdh')
    expect(metrics.disk).toMatchObject({ available: true, readRate: 10, writeRate: 5 })
    expect(metrics.network).toMatchObject({ available: true, rxRate: 100, txRate: 50 })
    expect(metrics.gpu).toMatchObject({ available: true, enginePercent: 8 })
    collector.dispose()
  })

  it('uses the native Task Manager CPU provider before the PDH compatibility fallback', async () => {
    const taskManagerCpuProvider = makeTaskManagerCpuProvider(42.75)
    const cpuProvider = makeCpuProvider(67)
    let currentLoadCalls = 0
    let sampleResolved = false
    let currentLoadStartedBeforeSampleResolved = false
    const fakeSi = {
      currentLoad: async () => {
        currentLoadStartedBeforeSampleResolved ||= !sampleResolved
        currentLoadCalls += 1
        return { currentLoad: 81, cpus: [{ load: 81 }] }
      },
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => ({ rx_sec: 10, wx_sec: 5 }),
      disksIO: async () => ({ rIO_sec: 1, wIO_sec: 1, tIO_sec: 2 }),
      networkStats: async () => [{ rx_sec: 100, tx_sec: 50 }],
      graphics: async () => ({ controllers: [{ utilizationGpu: 8 }] })
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      taskManagerCpuProvider,
      systemCpuProvider: cpuProvider,
      preferTaskManagerCpu: true
    })

    const metrics = await collector.sample()
    sampleResolved = true
    await new Promise<void>(resolve => setImmediate(resolve))

    expect(taskManagerCpuProvider.sampleCount).toBe(1)
    expect(cpuProvider.requestCount).toBe(1)
    expect(metrics.cpu.totalPercent).toBe(42.75)
    expect(metrics.cpu.source).toBe('windows-taskmgr')
    // currentLoad is launched for per-core/cache freshness but is not allowed
    // to block an already available native Task Manager total.
    expect(currentLoadCalls).toBe(1)
    expect(currentLoadStartedBeforeSampleResolved).toBe(false)
    collector.dispose()
  })

  it('awaits a fresh currentLoad value for each sequential sample', async () => {
    let currentLoadCalls = 0
    const fakeSi = {
      currentLoad: async () => {
        currentLoadCalls += 1
        return { currentLoad: currentLoadCalls * 10, cpus: [{ load: currentLoadCalls * 10 }] }
      },
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => null
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      systemCpuProvider: null
    })

    const first = await collector.sample()
    const second = await collector.sample()

    expect(first.cpu.totalPercent).toBe(10)
    expect(second.cpu.totalPercent).toBe(20)
    expect(currentLoadCalls).toBe(2)
    collector.dispose()
  })

  it('falls back to the last currentLoad value when a fresh sample stalls', async () => {
    let currentLoadCalls = 0
    const stalledLoad = new Promise<unknown>(() => {})
    const fakeSi = {
      currentLoad: async () => {
        currentLoadCalls += 1
        return currentLoadCalls === 1
          ? { currentLoad: 31, cpus: [{ load: 31 }] }
          : stalledLoad
      },
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => null
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      systemCpuProvider: null,
      systemInformationTimeoutMs: 10
    })

    const first = await collector.sample()
    const startedAt = Date.now()
    const second = await collector.sample()

    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(first.cpu.totalPercent).toBe(31)
    expect(second.cpu.totalPercent).toBe(31)
    expect(currentLoadCalls).toBe(2)
    collector.dispose()
  })

  it('bounds a stalled systeminformation metric and reuses its in-flight call', async () => {
    let memCalls = 0
    const stalledMem = new Promise<unknown>(() => {})
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 12.5, cpus: [{ load: 12.5 }] }),
      mem: async () => {
        memCalls += 1
        return stalledMem
      },
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => null
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      systemCpuProvider: null,
      systemInformationTimeoutMs: 10
    })

    const startedAt = Date.now()
    const first = await collector.sample()
    const second = await collector.sample()

    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(memCalls).toBe(1)
    expect(first.mem.totalBytes).toBe(os.totalmem())
    expect(second.mem.totalBytes).toBe(os.totalmem())
    collector.dispose()
  })

  it('uses a late successful systeminformation value on the next sample instead of discarding it after timeout', async () => {
    let graphicsCalls = 0
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 12.5, cpus: [{ load: 12.5 }] }),
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => {
        graphicsCalls += 1
        await new Promise(resolve => setTimeout(resolve, 30))
        return { controllers: [{ utilizationGpu: 23, memoryUsed: 64, memoryTotal: 4096 }] }
      }
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      systemCpuProvider: null,
      systemInformationTimeoutMs: 10
    })

    const first = await collector.sample()
    expect(first.gpu.available).toBe(false)

    await new Promise(resolve => setTimeout(resolve, 30))
    const second = await collector.sample()

    expect(graphicsCalls).toBe(2)
    expect(second.gpu).toMatchObject({ available: true, enginePercent: 23 })
    collector.dispose()
  })

  it('retries an empty graphics probe instead of caching missing GPU metadata as last good', async () => {
    let graphicsCalls = 0
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 12.5, cpus: [{ load: 12.5 }] }),
      mem: async () => ({ total: 1000, used: 500, available: 500 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => {
        graphicsCalls += 1
        return graphicsCalls === 1
          ? { controllers: [] }
          : { controllers: [{ model: 'Discrete GPU', vram: 6144 }] }
      }
    }
    const collector = new SystemMetricsCollector({
      loadModule: async () => fakeSi,
      systemCpuProvider: null
    })

    const first = await collector.sample()
    const second = await collector.sample()

    expect(first.gpu.name).toBeUndefined()
    expect(second.gpu).toMatchObject({ name: 'Discrete GPU', memTotalBytes: 6144 * 1024 * 1024 })
    expect(graphicsCalls).toBe(2)
    collector.dispose()
  })

  it('samples PDH only when systeminformation CPU is unavailable', async () => {
    const cpuProvider = makeCpuProvider(48.25)
    const fakeSi = {
      currentLoad: async () => null,
      mem: async () => ({ total: 1000, used: 250, available: 750 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => null
    }

    const collector = new SystemMetricsCollector({ loadModule: async () => fakeSi, systemCpuProvider: cpuProvider, now: () => 9 })
    const metrics = await collector.sample()

    expect(cpuProvider.requestCount).toBe(1)
    expect(cpuProvider.readCount).toBe(1)
    expect(metrics.cpu.totalPercent).toBe(48.25)
    expect(metrics.cpu.available).toBe(true)
    expect(metrics.cpu.source).toBe('pdh')
    expect(metrics.source).toBe('mixed')
  })

  it('samples the same PDH provider for disk/network when CPU is already available from systeminformation', async () => {
    const cpuProvider = makeCpuProvider(99, {
      diskReadRate: 4096,
      diskWriteRate: 2048,
      networkRxRate: 8192,
      networkTxRate: 1024,
      gpuPercent: 17.5
    })
    const fakeSi = {
      currentLoad: async () => ({ currentLoad: 12.5, cpus: [{ load: 12.5 }] }),
      mem: async () => ({ total: 1000, used: 250, available: 750 }),
      fsStats: async () => null,
      disksIO: async () => null,
      networkStats: async () => null,
      graphics: async () => null
    }
    const collector = new SystemMetricsCollector({ loadModule: async () => fakeSi, systemCpuProvider: cpuProvider, now: () => 11 })
    const metrics = await collector.sample()

    expect(cpuProvider.requestCount).toBe(1)
    expect(metrics.cpu.totalPercent).toBe(12.5)
    expect(metrics.cpu.source).toBe('systeminformation')
    expect(metrics.disk).toMatchObject({ available: true, readRate: 4096, writeRate: 2048 })
    expect(metrics.network).toMatchObject({ available: true, rxRate: 8192, txRate: 1024 })
    expect(metrics.gpu).toMatchObject({ available: true, enginePercent: 17.5 })
    expect(metrics.source).toBe('mixed')
  })

  it('prefers an active GPU controller over an earlier adapter that only reports VRAM', () => {
    const metrics = buildSystemMetrics({
      currentLoad: { currentLoad: 12.5, cpus: [{ load: 12.5 }] },
      mem: { total: 1000, used: 500, available: 500 },
      fsStats: { rx_sec: 10, wx_sec: 5 },
      networkStats: [{ rx_sec: 100, tx_sec: 50 }],
      graphics: {
        controllers: [
          { model: 'Integrated GPU', vram: 1024 },
          { model: 'Discrete GPU', vram: 6144, memoryUsed: 2048, memoryTotal: 6144, utilizationGpu: 23 }
        ]
      },
      osFallback: OS_FALLBACK,
      ts: 12
    })

    expect(metrics.gpu).toMatchObject({
      available: true,
      enginePercent: 23,
      memUsedBytes: 2048 * 1024 * 1024,
      memTotalBytes: 6144 * 1024 * 1024,
      name: 'Discrete GPU'
    })
  })

  it('keeps CPU unavailable when both systeminformation and PDH fail', async () => {
    const cpuProvider = makeCpuProvider(null)
    const collector = new SystemMetricsCollector({
      loadModule: async () => null,
      systemCpuProvider: cpuProvider,
      uptime: () => 111,
      now: () => 10
    })
    const metrics = await collector.sample()

    expect(cpuProvider.requestCount).toBe(1)
    expect(cpuProvider.readCount).toBe(1)
    expect(metrics.cpu.totalPercent).toBe(0)
    expect(metrics.cpu.available).toBe(false)
    expect(metrics.cpu.source).toBe('os')
    expect(metrics.cpu.unavailableReason).toBe('pdh-unavailable')
  })

  describe('Windows optional worker admission', () => {
    let hostElectronVersion: PropertyDescriptor | undefined
    beforeEach(() => {
      hostElectronVersion = Object.getOwnPropertyDescriptor(process.versions, 'electron')
      // These Worker fixtures exercise the in-worker fallback unless a test explicitly selects Electron.
      expect(Reflect.deleteProperty(process.versions, 'electron')).toBe(true)
    })
    afterEach(() => {
      if (hostElectronVersion) Object.defineProperty(process.versions, 'electron', hostElectronVersion)
    })

    function createWindowsCollector(
      timeoutMs = 100, systemCpuProvider: SystemCpuTotalProvider | null = null,
      taskManagerCpuProvider: TaskManagerCpuProvider = makeTaskManagerCpuProvider(42.75)
    ): SystemMetricsCollector {
      workerState.workers.length = 0
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')
      if (!platform) throw new Error('process.platform descriptor missing')
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      try {
        const collector = new SystemMetricsCollector({
          preferTaskManagerCpu: true,
          taskManagerCpuProvider,
          systemCpuProvider,
          systemInformationTimeoutMs: timeoutMs
        })
        expect(Reflect.get(collector, 'useSystemInformationWorker')).toBe(true)
        return collector
      } finally {
        Object.defineProperty(process, 'platform', platform)
      }
    }

    async function reply(worker: TestSiWorker, value: unknown, ok = true): Promise<void> {
      const request = worker.requests.at(-1)
      if (!request) throw new Error('no dispatched SI request')
      worker.emit('message', { id: request.id, ok, value, error: ok ? undefined : 'provider failed' })
      await vi.advanceTimersByTimeAsync(0)
    }

    async function flushProbes(): Promise<void> {
      await new Promise<void>(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(0)
    }

    async function finishColdProbesWithoutNetwork(): Promise<TestSiWorker> {
      await flushProbes()
      const worker = workerState.workers[0]
      await reply(worker, { currentLoad: 8 })
      await reply(worker, { total: 8192, used: 4096, available: 4096 })
      await reply(worker, null)
      expect(worker.requests.map(request => request.name)).toEqual(['currentLoad', 'mem', 'fsStats', 'graphics'])
      await reply(worker, { controllers: [{ model: 'GPU', vram: 4096 }] })
      return worker
    }

    it('does not publish an expired CPU fallback during a summary refresh', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let elapsed = 0
      let native: number | null = null
      const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
      const primary: TaskManagerCpuProvider = {
        sample: () => native === null ? { available: false, reason: 'warming-up' } : { available: true, totalPercent: native }
      }
      const collector = createWindowsCollector(100, null, primary)
      try {
        expect((await collector.sample('summary')).cpu.available).toBe(false)
        await flushProbes()
        const worker = workerState.workers[0]
        await reply(worker, { currentLoad: 21 })
        expect((await collector.sample('summary')).cpu).toMatchObject({ totalPercent: 21, available: true })
        native = 7
        elapsed = 3000
        expect((await collector.sample('summary')).cpu).toMatchObject({ totalPercent: 7, available: true })
        native = null
        expect((await collector.sample('summary')).cpu.available).toBe(false)
        await flushProbes()
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad', 'currentLoad'])
        await reply(worker, { currentLoad: 12 })
        expect((await collector.sample('summary')).cpu).toMatchObject({ totalPercent: 12, available: true })
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        clock.mockRestore()
        vi.useRealTimers()
      }
    })

    it('defers supplemental worker children behind owners, keeping native samples live and cancelling queued work', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const collector = createWindowsCollector()
      const release = await windowsSupplementalProbeLane.acquire()
      try {
        expect((await collector.sample()).cpu.totalPercent).toBe(42.75)
        await flushProbes()
        const worker = workerState.workers[0]
        await reply(worker, { currentLoad: 10 })
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad'])
        collector.dispose()
        release()
        await flushProbes()
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad'])
        const next = windowsSupplementalProbeLane.tryAcquire()
        expect(next).toBeTypeOf('function')
        next?.()
      } finally {
        collector.dispose()
        release()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })

    it('starts the cold Windows Electron graphics probe before optional workers when native CPU is ready', async () => {
      const arch = Object.getOwnPropertyDescriptor(process, 'arch')
      const electron = Object.getOwnPropertyDescriptor(process.versions, 'electron')
      if (!arch) throw new Error('process.arch descriptor missing')
      Object.defineProperty(process, 'arch', { ...arch, value: 'x64' })
      Object.defineProperty(process.versions, 'electron', { configurable: true, value: '43.1.1' })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let finishGraphics!: (value: unknown) => void
      graphicsProbe.sample.mockReturnValueOnce(new Promise(resolve => { finishGraphics = resolve }))
      const collector = createWindowsCollector(100, makeCpuProvider(43.5, { networkRxRate: 1 }))
      try {
        const summary = await collector.sample('summary')
        await flushProbes()
        expect(summary.cpu).toMatchObject({ available: true, totalPercent: 42.75 })
        expect(graphicsProbe.sample).not.toHaveBeenCalled()
        expect(workerState.workers).toHaveLength(0)

        await collector.sample()
        await flushProbes()
        expect(graphicsProbe.sample).toHaveBeenCalledTimes(1)
        const overlappingOwner = windowsSupplementalProbeLane.tryAcquire()
        overlappingOwner?.()
        expect(overlappingOwner).toBeNull()
        expect(workerState.workers).toHaveLength(0)
        await collector.sample()
        await flushProbes()
        expect(graphicsProbe.sample).toHaveBeenCalledTimes(1)
        expect(workerState.workers).toHaveLength(0)

        finishGraphics({ controllers: [{ model: 'GPU', vram: 4096 }] })
        await flushProbes()
        expect((await collector.sample()).gpu).toMatchObject({ name: 'GPU', memTotalBytes: 4096 * 1024 * 1024 })
        const worker = workerState.workers[0]
        await reply(worker, { currentLoad: 10 })
        await reply(worker, { total: 8192, used: 4096, available: 4096 })
        await reply(worker, null)
        expect(graphicsProbe.sample).toHaveBeenCalledTimes(1)
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad', 'mem', 'fsStats'])
        collector.dispose()
        expect(graphicsProbe.dispose).toHaveBeenCalledTimes(1)
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
        graphicsProbe.sample.mockReset()
        graphicsProbe.dispose.mockReset()
        Object.defineProperty(process, 'arch', arch)
        if (electron) Object.defineProperty(process.versions, 'electron', electron)
        else Reflect.deleteProperty(process.versions, 'electron')
      }
    })

    it('reuses the first settled PDH network rate without starting the Windows fallback', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let elapsed = 0
      const time = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
      const rates: { networkRxRate?: number } = {}
      const collector = createWindowsCollector(100, makeCpuProvider(43.5, rates))
      try {
        const cold = await collector.sample()
        expect(cold.cpu.totalPercent).toBe(42.75)
        expect(cold.network.available).toBe(false)
        const worker = await finishColdProbesWithoutNetwork()

        elapsed = 1_746
        rates.networkRxRate = 0
        expect((await collector.sample()).network).toMatchObject({ available: true, rxRate: 0 })
        await flushProbes()
        expect(worker.requests.some(request => request.name === 'networkStats')).toBe(false)

        // Later missing rates are no longer a cold start.
        elapsed += 1
        delete rates.networkRxRate
        expect((await collector.sample()).network.available).toBe(false)
        await flushProbes()
        expect(worker.requests.at(-1)?.name).toBe('networkStats')
        await reply(worker, [{ rx_sec: 2048, tx_sec: 512 }])
        expect((await collector.sample()).network).toMatchObject({ available: true, rxRate: 2048, txRate: 512 })
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        time.mockRestore()
        vi.useRealTimers()
      }
    })

    it('starts a Windows network fallback at the original deadline if PDH stays unavailable', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let elapsed = 0
      const time = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
      const collector = createWindowsCollector(100, makeCpuProvider(43.5))
      try {
        expect((await collector.sample()).network.available).toBe(false)
        const worker = await finishColdProbesWithoutNetwork()

        elapsed = 2_499
        expect((await collector.sample()).network.available).toBe(false)
        await flushProbes()
        expect(worker.requests.some(request => request.name === 'networkStats')).toBe(false)
        expect(worker.requests.at(-1)?.name).toBe('currentLoad')
        await reply(worker, { currentLoad: 9 })

        elapsed = 2_500
        expect((await collector.sample()).network.available).toBe(false)
        await flushProbes()
        expect(worker.requests.filter(request => request.name === 'networkStats')).toHaveLength(1)
        await reply(worker, [{ rx_sec: 8192, tx_sec: 256 }])
        expect((await collector.sample()).network).toMatchObject({ available: true, rxRate: 8192, txRate: 256 })
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        time.mockRestore()
        vi.useRealTimers()
      }
    })

    it('keeps physical RAM live while rate-limiting Windows page-file queries', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let elapsed = 0
      const time = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
      const total = vi.spyOn(os, 'totalmem').mockReturnValue(8192)
      const available = vi.spyOn(os, 'freemem').mockReturnValue(4096)
      const collector = createWindowsCollector()
      const flush = async () => {
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
      }
      try {
        expect((await collector.sample()).mem.swapUsedBytes).toBeUndefined()
        await flush()
        const worker = workerState.workers[0]
        await reply(worker, { currentLoad: 8 })
        await reply(worker, { total: 8192, used: 4096, available: 4096, swapused: 512 })
        await reply(worker, null)
        await reply(worker, null)
        await reply(worker, { controllers: [{ model: 'GPU', vram: 4096 }] })

        elapsed = 29_999
        available.mockReturnValue(1024)
        expect((await collector.sample()).mem).toMatchObject({ totalBytes: 8192, availableBytes: 1024,
          usedBytes: 7168, swapUsedBytes: 512 })
        await flush()
        await reply(worker, { currentLoad: 9 })
        expect(worker.requests.filter(request => request.name === 'mem')).toHaveLength(1)

        elapsed = 30_000
        expect((await collector.sample()).mem.swapUsedBytes).toBe(512)
        await flush()
        expect(worker.requests.at(-1)?.name).toBe('mem')
        expect(worker.requests.filter(request => request.name === 'mem')).toHaveLength(2)
        await reply(worker, { total: 8192, used: 6144, available: 2048, swapused: 768 })
        expect((await collector.sample()).mem).toMatchObject({ availableBytes: 1024, usedBytes: 7168,
          swapUsedBytes: 768 })
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        time.mockRestore()
        total.mockRestore()
        available.mockRestore()
        vi.useRealTimers()
      }
    })

    it('skips the queued networkStats probe when a PDH rate arrives before dispatch', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const rates = { networkRxRate: Number.NaN, networkTxRate: Number.POSITIVE_INFINITY }
      const cpuProvider = makeCpuProvider(43.5, rates)
      const request = vi.spyOn(cpuProvider, 'requestSystemCpuTotal').mockReturnValueOnce(false)
      const collector = createWindowsCollector(100, cpuProvider)
      try {
        const cold = await collector.sample()
        expect(cold.network.available).toBe(false)
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        const worker = workerState.workers[0]
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad'])

        rates.networkTxRate = 0
        await reply(worker, { currentLoad: 15, cpus: [] })
        await reply(worker, { total: 1000, used: 500, available: 500 })
        await reply(worker, { rx_sec: 10, wx_sec: 5 })
        expect(worker.requests.map(request => request.name).join(',')).toBe('currentLoad,mem,fsStats,graphics')
        expect(request).toHaveBeenCalledTimes(1)
        await reply(worker, { controllers: [{ model: 'GPU', vram: 4096 }] })

        const preferred = await collector.sample()
        expect(preferred.network).toMatchObject({ available: true, txRate: 0 })
        expect(preferred.network.rxRate).toBeUndefined()

        rates.networkTxRate = Number.POSITIVE_INFINITY
        expect((await collector.sample()).network.available).toBe(false)
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        expect(worker.requests.map(request => request.name)).toEqual([
          'currentLoad', 'mem', 'fsStats', 'graphics', 'networkStats'
        ])
        await reply(worker, [{ rx_sec: 2048, tx_sec: 512 }])
        expect((await collector.sample()).network).toMatchObject({ available: true, rxRate: 2048, txRate: 512 })
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })

    it('serializes distinct providers without charging queue wait to their dispatch timeout', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const collector = createWindowsCollector()
      try {
        expect((await collector.sample()).cpu.totalPercent).toBe(42.75)
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        const worker = workerState.workers[0]
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad'])
        await collector.sample()
        await vi.advanceTimersByTimeAsync(80)
        expect(worker.requests).toHaveLength(1)
        await reply(worker, { currentLoad: 15, cpus: [] })
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad', 'mem'])
        await vi.advanceTimersByTimeAsync(80)
        expect(worker.terminate).not.toHaveBeenCalled()
        await reply(worker, { total: 1000, used: 500, available: 500 })
        expect(worker.requests.at(-1)?.name).toBe('fsStats')
        await reply(worker, { rx_sec: 10, wx_sec: 5 })
        expect(worker.requests.at(-1)?.name).toBe('networkStats')
        await reply(worker, [{ rx_sec: 100, tx_sec: 50 }])
        expect(worker.requests.at(-1)?.name).toBe('graphics')
        await reply(worker, { controllers: [{ model: 'GPU', vram: 4096 }] })
        const sampled = await collector.sample()
        expect(sampled.cpu.totalPercent).toBe(42.75)
        expect(sampled.mem.totalBytes).toBe(os.totalmem())
        expect(sampled.gpu.name).toBe('GPU')
        expect(worker.requests).toHaveLength(5)
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })

    it('continues queued providers after an ordinary provider error', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const collector = createWindowsCollector()
      try {
        await collector.sample()
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        const worker = workerState.workers[0]
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad'])
        await reply(worker, undefined, false)
        expect(worker.requests.map(request => request.name)).toEqual(['currentLoad', 'mem'])
        expect(worker.terminate).not.toHaveBeenCalled()
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })

    it('fences queued work after a fatal worker timeout and never dispatches after dispose', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const collector = createWindowsCollector(20)
      try {
        await collector.sample()
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        const firstWorker = workerState.workers[0]
        expect(firstWorker.requests).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20)
        expect(firstWorker.terminate).toHaveBeenCalledTimes(1)
        expect(workerState.workers).toHaveLength(1)
        expect(firstWorker.requests).toHaveLength(1)

        await collector.sample()
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        expect(workerState.workers).toHaveLength(2)
        const nextWorker = workerState.workers[1]
        expect(nextWorker.requests.map(request => request.name)).toEqual(['mem'])
        collector.dispose()
        await vi.advanceTimersByTimeAsync(100)
        expect(nextWorker.terminate).toHaveBeenCalledTimes(1)
        expect(nextWorker.requests).toHaveLength(1)
        expect(workerState.workers).toHaveLength(2)
      } finally {
        collector.dispose()
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })

    it('preserves healthy tail probes across repeated fatal heads without automatic worker restarts', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const collector = createWindowsCollector(20)
      const sampleAndDispatch = async () => {
        const metrics = await collector.sample()
        expect(metrics.cpu.totalPercent).toBe(42.75)
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        return metrics
      }
      try {
        await sampleAndDispatch()
        const firstWorker = workerState.workers[0]
        expect(firstWorker.requests.map(request => request.name)).toEqual(['currentLoad'])
        await collector.sample()
        await collector.sample()
        expect(firstWorker.requests).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20)
        expect(firstWorker.terminate).toHaveBeenCalledTimes(1)
        expect(workerState.workers).toHaveLength(1)

        await sampleAndDispatch()
        const secondWorker = workerState.workers[1]
        expect(secondWorker.requests.map(request => request.name)).toEqual(['mem'])
        await vi.advanceTimersByTimeAsync(20)
        expect(secondWorker.terminate).toHaveBeenCalledTimes(1)
        expect(workerState.workers).toHaveLength(2)

        await sampleAndDispatch()
        const thirdWorker = workerState.workers[2]
        expect(thirdWorker.requests.map(request => request.name)).toEqual(['fsStats'])
        await reply(thirdWorker, { rx_sec: 10, wx_sec: 5 })
        await reply(thirdWorker, [{ rx_sec: 100, tx_sec: 50 }])
        await reply(thirdWorker, { controllers: [{ model: 'Healthy GPU', vram: 4096 }] })
        expect(thirdWorker.requests.map(request => request.name)).toEqual([
          'fsStats', 'networkStats', 'graphics', 'currentLoad'
        ])
        const metrics = await collector.sample()
        expect(metrics.cpu.totalPercent).toBe(42.75)
        expect(metrics.disk).toMatchObject({ available: true, readRate: 10, writeRate: 5 })
        expect(metrics.network).toMatchObject({ available: true, rxRate: 100, txRate: 50 })
        expect(metrics.gpu).toMatchObject({ name: 'Healthy GPU', memTotalBytes: 4096 * 1024 * 1024 })
        await vi.advanceTimersByTimeAsync(20)
        expect(thirdWorker.terminate).toHaveBeenCalledTimes(1)
        expect(thirdWorker.requests).toHaveLength(4)
        expect(workerState.workers).toHaveLength(3)
      } finally {
        collector.dispose()
        await new Promise<void>(resolve => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(0)
        vi.useRealTimers()
      }
    })
  })
})
