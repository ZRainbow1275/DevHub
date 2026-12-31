import { createRequire } from 'node:module'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'

import { systemMetricsSchema, type SystemMetrics, type SystemMetricsDegraded, type SystemMetricsScope, type SystemMetricsSource } from '@shared/schemas/system-monitor'
import { importOptionalNativeModule, toRecord } from '../integrations/nativeImport'
import { PdhSession, type PdhCpuCounterSource, type PdhSystemCpuTotal, type PdhSystemRates } from './PdhSession'
import { createWindowsPdhSystemSampler } from './WindowsPdhSystemSampler'
import { WindowsSiGraphicsProbe } from './WindowsSiGraphicsProbe'
import { windowsSupplementalProbeLane } from '../runtime/WindowsCimProbeLane'
import {
  createCurrentWindowsTaskManagerCpuSampler,
  type WindowsTaskManagerCpuSample
} from './WindowsTaskManagerCpuSampler'

// source: 0602/02-spec §5.2 — true system-wide metrics via systeminformation (currentLoad / mem /
// fsStats / networkStats / graphics) + os(uptime), returning systemMetricsSchema. `disksIO` remains a
// raw-input compatibility field but is not sampled live because it reports IOPS, not the byte rate the
// schema exposes. Per-metric
// degradation is si -> pdh -> os by default. The Windows product path explicitly prefers the current
// Task Manager definition: native surviving-process time on current Windows 11, or the generation-
// selected PDH total (`Processor Utility` on legacy Task Manager / Windows Server). Native sampling
// degrades to the PDH compatibility total and then fresh si data; if all fail CPU is marked unavailable
// and the legacy `totalPercent` stays 0 only as a compatibility placeholder. Memory falls back to the
// always-available os reading. Best-effort rate metrics (disk/network/gpu) surface `available:false` +
// degraded[] (never a fabricated 0).
// Monotonic-clock sampling interval (default 1s). The faux dev-sum summary (ScannerCache.computeSummary)
// is kept intact; this collector is additive and powers the display layer only.

const DEFAULT_SYSTEM_INFORMATION_TIMEOUT_MS = 5000
const nodeRequire = createRequire(import.meta.url)

// ---- systeminformation raw shapes (only the fields we read) ----

export interface SiCurrentLoad {
  currentLoad?: number
  cpus?: Array<{ load?: number }>
}
export interface SiMem {
  total?: number
  used?: number
  available?: number
  active?: number
  cached?: number
  buffcache?: number
  swapused?: number
}
export interface SiDisksIO {
  rIO_sec?: number | null
  wIO_sec?: number | null
  tIO_sec?: number | null
}
export interface SiFsStats {
  rx_sec?: number | null
  wx_sec?: number | null
}
export interface SiNetworkStatsEntry {
  rx_sec?: number | null
  tx_sec?: number | null
}
export interface SiGraphics {
  controllers?: Array<{
    model?: string
    name?: string
    utilizationGpu?: number | null
    memoryUsed?: number | null
    memoryTotal?: number | null
    vram?: number | null
  }>
}

type SiGraphicsController = NonNullable<SiGraphics['controllers']>[number]

function reportedGpuCapacityMb(controller: SiGraphicsController | undefined): number | undefined {
  const { memoryTotal, vram } = controller ?? {}
  if (isFiniteNumber(memoryTotal) && memoryTotal >= 0) return memoryTotal
  return isFiniteNumber(vram) && vram >= 0 ? vram : undefined
}

export interface SystemMetricsRawInputs {
  currentLoad?: SiCurrentLoad | null
  /** Prefer the current Task Manager CPU definition over systeminformation. */
  preferTaskManagerCpu?: boolean
  taskManagerCpu?: {
    totalPercent?: number
  } | null
  pdh?: {
    cpuTotalPercent?: number
    cpuCounterSource?: PdhCpuCounterSource
    diskReadRate?: number
    diskWriteRate?: number
    networkRxRate?: number
    networkTxRate?: number
    gpuPercent?: number
  } | null
  mem?: SiMem | null
  disksIO?: SiDisksIO | null
  fsStats?: SiFsStats | null
  networkStats?: SiNetworkStatsEntry[] | null
  graphics?: SiGraphics | null
  /** os-level fallbacks (always available). */
  osFallback: {
    coreCount: number
    uptimeSec: number
    totalMem: number
    freeMem: number
  }
  /** monotonic sample instant (MONOTONIC-CLOCK). */
  ts: number
}

export interface SystemCpuTotalProvider {
  requestSystemCpuTotal(includeGpu?: boolean): boolean
  getSystemCpuTotal(): PdhSystemCpuTotal
  getSystemRates?: () => PdhSystemRates
  dispose?: () => void | Promise<void>
}

export interface TaskManagerCpuProvider {
  sample(): WindowsTaskManagerCpuSample
  dispose?: () => void
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function hasPdhNetworkRates(pdh: SystemMetricsRawInputs['pdh']): pdh is NonNullable<SystemMetricsRawInputs['pdh']> {
  return isFiniteNumber(pdh?.networkRxRate) || isFiniteNumber(pdh?.networkTxRate)
}

/**
 * Pure builder: take raw multi-source inputs and produce a validated SystemMetrics. CPU source priority
 * is si -> pdh -> os-unavailable by default, or native Task Manager -> PDH compatibility -> si ->
 * os-unavailable for the explicit Windows Task Manager path. Memory falls back to os; best-effort rate
 * metrics (disk/network/gpu) that resolve from no source set `available:false` and push the corresponding
 * degraded tag — never a fabricated 0. Exposed for fixture-based tests.
 */
export function buildSystemMetrics(inputs: SystemMetricsRawInputs): SystemMetrics {
  const degraded: SystemMetricsDegraded[] = []
  const usedSources = new Set<SystemMetricsSource>()

  // ---- CPU ----
  let totalPercent: number
  let perCore: number[]
  let cpuAvailable: boolean
  let cpuSource: 'systeminformation' | 'windows-taskmgr' | 'pdh' | 'os'
  let cpuUnavailableReason: 'systeminformation-unavailable' | 'pdh-unavailable' | 'unsupported' | undefined
  if (
    inputs.preferTaskManagerCpu === true
    && isFiniteNumber(inputs.taskManagerCpu?.totalPercent)
  ) {
    totalPercent = Math.max(0, Math.min(100, inputs.taskManagerCpu.totalPercent))
    perCore = []
    cpuAvailable = true
    cpuSource = 'windows-taskmgr'
    usedSources.add('windows-taskmgr')
  } else if (inputs.preferTaskManagerCpu === true && isFiniteNumber(inputs.pdh?.cpuTotalPercent)) {
    totalPercent = Math.max(0, Math.min(100, inputs.pdh.cpuTotalPercent))
    perCore = []
    cpuAvailable = true
    cpuSource = 'pdh'
    usedSources.add('pdh')
  } else if (isFiniteNumber(inputs.currentLoad?.currentLoad)) {
    totalPercent = inputs.currentLoad!.currentLoad as number
    perCore = (inputs.currentLoad?.cpus ?? [])
      .map(core => (isFiniteNumber(core.load) ? core.load : 0))
    cpuAvailable = true
    cpuSource = 'systeminformation'
    usedSources.add('systeminformation')
  } else if (isFiniteNumber(inputs.pdh?.cpuTotalPercent)) {
    totalPercent = Math.max(0, Math.min(100, inputs.pdh!.cpuTotalPercent as number))
    perCore = []
    cpuAvailable = true
    cpuSource = 'pdh'
    usedSources.add('pdh')
  } else {
    // os has no instantaneous CPU%; the legacy numeric total stays 0 only as a compatibility placeholder.
    // `available:false` is the real contract so UI does not present the placeholder as a true 0% load.
    totalPercent = 0
    perCore = []
    cpuAvailable = false
    cpuSource = 'os'
    cpuUnavailableReason = inputs.pdh === null ? 'pdh-unavailable' : 'unsupported'
    usedSources.add('os')
  }

  // ---- Memory ----
  const mem = inputs.mem
  let memUsed: number
  let memAvailable: number
  let memTotal: number
  let cachedBytes: number | undefined
  let committedBytes: number | undefined
  let swapUsedBytes: number | undefined
  if (mem && isFiniteNumber(mem.total) && isFiniteNumber(mem.used)) {
    memTotal = mem.total as number
    if (isFiniteNumber(mem.available)) {
      memAvailable = Math.min(memTotal, Math.max(0, mem.available as number))
      memUsed = Math.max(0, memTotal - memAvailable)
    } else {
      memUsed = Math.min(memTotal, Math.max(0, mem.used as number))
      memAvailable = Math.max(0, memTotal - memUsed)
    }
    cachedBytes = isFiniteNumber(mem.cached) ? mem.cached : (isFiniteNumber(mem.buffcache) ? mem.buffcache : undefined)
    // committedBytes (Windows commit charge) is intentionally left undefined: systeminformation does
    // NOT expose the OS commit charge — mem.active is working-set/active memory (on Windows it equals
    // mem.used), a DIFFERENT quantity. Surfacing active under the "Committed/提交" label would present a
    // wrong value as real (R7-NO-MOCK). Until a true commit-charge source (PDH \Memory\Committed Bytes
    // or Win32_OperatingSystem virtual-memory delta) is wired in, committed stays unavailable.
    committedBytes = undefined
    swapUsedBytes = isFiniteNumber(mem.swapused) ? mem.swapused : undefined
    usedSources.add('systeminformation')
  } else {
    memTotal = inputs.osFallback.totalMem
    memAvailable = inputs.osFallback.freeMem
    memUsed = Math.max(0, memTotal - memAvailable)
    usedSources.add('os')
  }
  const usedPercent = memTotal > 0 ? Math.min(100, Math.max(0, (memUsed / memTotal) * 100)) : 0

  // ---- Disk (best-effort) ----
  let diskRead: number | undefined
  let diskWrite: number | undefined
  let diskAvailable = false
  const preferPdhRates = inputs.preferTaskManagerCpu === true
  if (preferPdhRates && (isFiniteNumber(inputs.pdh?.diskReadRate) || isFiniteNumber(inputs.pdh?.diskWriteRate))) {
    diskRead = isFiniteNumber(inputs.pdh?.diskReadRate) ? Math.max(0, inputs.pdh.diskReadRate) : undefined
    diskWrite = isFiniteNumber(inputs.pdh?.diskWriteRate) ? Math.max(0, inputs.pdh.diskWriteRate) : undefined
    diskAvailable = true
    usedSources.add('pdh')
  } else if (inputs.fsStats && (isFiniteNumber(inputs.fsStats.rx_sec) || isFiniteNumber(inputs.fsStats.wx_sec))) {
    // fsStats rx_sec/wx_sec are BYTES read/written per second — the byte-rate the schema/UI expect.
    diskRead = isFiniteNumber(inputs.fsStats.rx_sec) ? Math.max(0, inputs.fsStats.rx_sec as number) : undefined
    diskWrite = isFiniteNumber(inputs.fsStats.wx_sec) ? Math.max(0, inputs.fsStats.wx_sec as number) : undefined
    diskAvailable = true
    usedSources.add('systeminformation')
  } else if (isFiniteNumber(inputs.pdh?.diskReadRate) || isFiniteNumber(inputs.pdh?.diskWriteRate)) {
    diskRead = isFiniteNumber(inputs.pdh?.diskReadRate) ? Math.max(0, inputs.pdh.diskReadRate) : undefined
    diskWrite = isFiniteNumber(inputs.pdh?.diskWriteRate) ? Math.max(0, inputs.pdh.diskWriteRate) : undefined
    diskAvailable = true
    usedSources.add('pdh')
  }
  // NOTE: si.disksIO rIO_sec/wIO_sec are I/O OPERATIONS per second (IOPS), NOT bytes/sec. They must
  // NOT be surfaced through readRate/writeRate (which the schema + SystemMetricsHeader render as B/s):
  // doing so showed e.g. "120 B/s" for a true 120 IOPS — a mislabeled quantity presented as real
  // (R7-NO-MOCK). When fsStats is absent disk honestly degrades to available:false rather than
  // borrowing the wrong-unit disksIO value. (A dedicated IOPS field could be added later with an
  // explicit IOPS label/formatter; that is a feature, not this fix.)
  if (!diskAvailable) degraded.push('disk')

  // ---- Network (best-effort) ----
  let rxRate: number | undefined
  let txRate: number | undefined
  let networkAvailable = false
  if (preferPdhRates && hasPdhNetworkRates(inputs.pdh)) {
    rxRate = isFiniteNumber(inputs.pdh?.networkRxRate) ? Math.max(0, inputs.pdh.networkRxRate) : undefined
    txRate = isFiniteNumber(inputs.pdh?.networkTxRate) ? Math.max(0, inputs.pdh.networkTxRate) : undefined
    networkAvailable = true
    usedSources.add('pdh')
  } else if (Array.isArray(inputs.networkStats) && inputs.networkStats.length > 0) {
    let rx = 0
    let tx = 0
    let any = false
    for (const entry of inputs.networkStats) {
      if (isFiniteNumber(entry.rx_sec)) { rx += Math.max(0, entry.rx_sec as number); any = true }
      if (isFiniteNumber(entry.tx_sec)) { tx += Math.max(0, entry.tx_sec as number); any = true }
    }
    if (any) {
      rxRate = rx
      txRate = tx
      networkAvailable = true
      usedSources.add('systeminformation')
    }
  }
  if (!networkAvailable && hasPdhNetworkRates(inputs.pdh)) {
    rxRate = isFiniteNumber(inputs.pdh?.networkRxRate) ? Math.max(0, inputs.pdh.networkRxRate) : undefined
    txRate = isFiniteNumber(inputs.pdh?.networkTxRate) ? Math.max(0, inputs.pdh.networkTxRate) : undefined
    networkAvailable = true
    usedSources.add('pdh')
  }
  if (!networkAvailable) degraded.push('network')

  // ---- GPU (best-effort) ----
  let enginePercent: number | undefined
  let memUsedBytes: number | undefined
  let memTotalBytes: number | undefined
  let gpuName: string | undefined
  let gpuAvailable = false
  const controllers = inputs.graphics?.controllers ?? []
  const controller = controllers.find(c =>
    isFiniteNumber(c.utilizationGpu) || isFiniteNumber(c.memoryUsed)
  ) ?? controllers.reduce<SiGraphicsController | undefined>((best, candidate) => {
    return (reportedGpuCapacityMb(candidate) ?? -1) > (reportedGpuCapacityMb(best) ?? -1) ? candidate : best
  }, undefined)
  if (controller) {
    memUsedBytes = isFiniteNumber(controller.memoryUsed) ? (controller.memoryUsed as number) * 1024 * 1024 : undefined
    const totalMb = reportedGpuCapacityMb(controller)
    memTotalBytes = totalMb !== undefined ? totalMb * 1024 * 1024 : undefined
    gpuName = controller.model ?? controller.name
    if (memUsedBytes !== undefined || memTotalBytes !== undefined || gpuName !== undefined) {
      usedSources.add('systeminformation')
    }
  }
  if (preferPdhRates && isFiniteNumber(inputs.pdh?.gpuPercent)) {
    enginePercent = Math.max(0, Math.min(100, inputs.pdh.gpuPercent))
    gpuAvailable = true
    usedSources.add('pdh')
  } else if (controller && isFiniteNumber(controller.utilizationGpu)) {
    enginePercent = controller.utilizationGpu
    gpuAvailable = true
    usedSources.add('systeminformation')
  } else if (controller && memUsedBytes !== undefined) {
    gpuAvailable = true
    usedSources.add('systeminformation')
  }
  if (!gpuAvailable && isFiniteNumber(inputs.pdh?.gpuPercent)) {
    enginePercent = Math.max(0, Math.min(100, inputs.pdh.gpuPercent))
    gpuAvailable = true
    usedSources.add('pdh')
  }
  if (!gpuAvailable) degraded.push('gpu')

  // ---- Source label ----
  let source: SystemMetricsSource
  if (usedSources.size > 1) source = 'mixed'
  else source = (usedSources.values().next().value as SystemMetricsSource) ?? 'os'

  return systemMetricsSchema.parse({
    ts: inputs.ts,
    cpu: {
      totalPercent,
      perCore,
      coreCount: inputs.osFallback.coreCount,
      uptimeSec: inputs.osFallback.uptimeSec,
      available: cpuAvailable,
      source: cpuSource,
      unavailableReason: cpuUnavailableReason
    },
    mem: {
      totalBytes: memTotal,
      usedBytes: memUsed,
      availableBytes: memAvailable,
      usedPercent,
      cachedBytes,
      committedBytes,
      swapUsedBytes
    },
    disk: { readRate: diskRead, writeRate: diskWrite, available: diskAvailable },
    network: { rxRate, txRate, available: networkAvailable },
    gpu: { enginePercent, memUsedBytes, memTotalBytes, name: gpuName, available: gpuAvailable },
    source,
    degraded
  })
}

const SYSTEM_INFORMATION_METHODS = [
  'currentLoad',
  'mem',
  'fsStats',
  'disksIO',
  'networkStats',
  'graphics'
] as const
type SiRuntimeMethod = typeof SYSTEM_INFORMATION_METHODS[number]
const SKIPPED_SI_NETWORK_PROBE = Symbol('systeminformation network probe skipped')
// The resident PDH process needs one Windows counter interval plus startup time.
const WINDOWS_COLD_PDH_NETWORK_GRACE_MS = 2_500

function hasCompleteGraphicsMetadata(value: unknown): boolean {
  const controllers = toRecord(value)?.controllers
  return Array.isArray(controllers) && controllers.some(rawController => {
    const controller = toRecord(rawController)
    const name = controller?.model ?? controller?.name
    const totalMb = controller?.memoryTotal ?? controller?.vram
    return typeof name === 'string' && name.trim().length > 0
      && isFiniteNumber(totalMb) && totalMb > 0
  })
}

const WINDOWS_PREFERRED_SI_REFRESH_MS: Record<SiRuntimeMethod, number> = {
  currentLoad: 2_000,
  mem: 30_000,
  fsStats: 30_000,
  disksIO: 0,
  networkStats: 30_000,
  graphics: 60_000
}

interface SiRuntime {
  currentLoad: () => Promise<unknown>
  mem: () => Promise<unknown>
  fsStats: () => Promise<unknown>
  disksIO: () => Promise<unknown>
  networkStats: () => Promise<unknown>
  graphics: () => Promise<unknown>
  dispose?: () => void
}

function toSiRuntime(moduleValue: unknown): SiRuntime | null {
  const moduleRecord = toRecord(moduleValue)
  const defaultRecord = toRecord(moduleRecord?.default)
  const candidate = defaultRecord ?? moduleRecord
  if (!candidate) return null
  const call = (name: SiRuntimeMethod): (() => Promise<unknown>) | null => {
    const fn = candidate[name]
    return typeof fn === 'function' ? () => (fn as (...a: unknown[]) => Promise<unknown>).call(candidate) : null
  }
  const currentLoad = call('currentLoad')
  const mem = call('mem')
  const fsStats = call('fsStats')
  const disksIO = call('disksIO')
  const networkStats = call('networkStats')
  const graphics = call('graphics')
  if (!currentLoad || !mem) return null
  return {
    currentLoad,
    mem,
    fsStats: fsStats ?? (async () => null),
    disksIO: disksIO ?? (async () => null),
    networkStats: networkStats ?? (async () => null),
    graphics: graphics ?? (async () => null)
  }
}

const SYSTEM_INFORMATION_WORKER_SOURCE = String.raw`
'use strict'
const { parentPort, workerData } = require('node:worker_threads')
const allowed = new Set(${JSON.stringify(SYSTEM_INFORMATION_METHODS)})
const loaded = require(workerData.modulePath)
const runtime = loaded && loaded.default ? loaded.default : loaded

parentPort.on('message', async message => {
  const id = message && message.id
  const name = message && message.name
  if (!Number.isInteger(id) || id <= 0 || !allowed.has(name)) {
    parentPort.postMessage({ id, ok: false, error: 'invalid systeminformation worker request' })
    return
  }
  try {
    const fn = runtime && runtime[name]
    if (typeof fn !== 'function') throw new Error('systeminformation method unavailable')
    const value = await fn.call(runtime)
    parentPort.postMessage({ id, ok: true, value })
  } catch (error) {
    parentPort.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})
`

interface WorkerPendingCall {
  name: SiRuntimeMethod
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

class WorkerSiRuntime implements SiRuntime {
  private worker: Worker | null = null
  private graphicsProbe: WindowsSiGraphicsProbe | undefined
  private nextRequestId = 1
  private readonly pending = new Map<number, WorkerPendingCall>()
  private invocationTail: Promise<void> = Promise.resolve()
  private readonly admission = new AbortController()
  private workerGeneration = 0
  private workerFailure: Error | null = null
  private lastFatalMethod: SiRuntimeMethod | null = null
  private disposed = false

  constructor(
    private readonly modulePath: string,
    private readonly timeoutMs: number,
    private readonly hasPreferredNetworkRates: () => boolean
  ) {}

  currentLoad(): Promise<unknown> { return this.call('currentLoad') }
  mem(): Promise<unknown> { return this.call('mem') }
  fsStats(): Promise<unknown> { return this.call('fsStats') }
  disksIO(): Promise<unknown> { return this.call('disksIO') }
  networkStats(): Promise<unknown> { return this.call('networkStats') }
  graphics(): Promise<unknown> { return this.call('graphics') }

  orderProbes<T extends { name: SiRuntimeMethod }>(probes: readonly T[], prioritizeGraphics: boolean): readonly T[] {
    const failedIndex = probes.findIndex(probe => probe.name === this.lastFatalMethod)
    const ordered = failedIndex < 0
      ? probes
      : [...probes.slice(failedIndex + 1), ...probes.slice(0, failedIndex + 1)]
    if (!prioritizeGraphics || process.arch !== 'x64' || !process.versions.electron) return ordered
    const graphics = ordered.find(probe => probe.name === 'graphics')
    return graphics ? [graphics, ...ordered.filter(probe => probe !== graphics)] : ordered
  }

  dispose(): void {
    this.disposed = true
    this.admission.abort()
    this.graphicsProbe?.dispose()
    const worker = this.worker
    this.worker = null
    this.rejectPending(new Error('systeminformation worker disposed'))
    if (worker) void worker.terminate()
  }

  private call(name: SiRuntimeMethod): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('systeminformation worker disposed'))
    const generation = this.workerGeneration
    const invocation = this.invocationTail.then(async () => {
      if (generation !== this.workerGeneration) {
        throw this.workerFailure ?? new Error('systeminformation worker replaced')
      }
      // Windows launches child processes for graphics, page-file usage and network rates.
      if (name !== 'graphics' && name !== 'mem' && name !== 'networkStats') return this.dispatch(name)
      const release = await windowsSupplementalProbeLane.acquire(this.admission.signal)
      try {
        return await this.dispatch(name)
      } finally {
        release()
      }
    })
    this.invocationTail = invocation.then(() => undefined, () => undefined)
    return invocation
  }

  private dispatch(name: SiRuntimeMethod): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('systeminformation worker disposed'))
    // PDH can settle while this probe is waiting behind other probes.
    if (name === 'networkStats' && this.hasPreferredNetworkRates()) {
      return Promise.resolve(SKIPPED_SI_NETWORK_PROBE)
    }
    if (name === 'graphics' && process.arch === 'x64' && process.versions.electron) {
      this.graphicsProbe ??= new WindowsSiGraphicsProbe(this.modulePath, nodeRequire.resolve('koffi'), this.timeoutMs)
      return this.graphicsProbe.sample()
    }
    const worker = this.ensureWorker()
    const id = this.nextRequestId++
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.handleWorkerFailure(
          worker,
          new Error(`systeminformation.${name} timed out after ${this.timeoutMs}ms`),
          true
        )
      }, this.timeoutMs)
      timeout.unref?.()
      this.pending.set(id, { name, resolve, reject, timeout })
      try {
        worker.postMessage({ id, name })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timeout)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(SYSTEM_INFORMATION_WORKER_SOURCE, {
      eval: true,
      workerData: { modulePath: this.modulePath }
    })
    worker.unref()
    worker.on('message', value => this.handleMessage(worker, value))
    worker.once('error', error => this.handleWorkerFailure(worker, error))
    worker.once('exit', code => {
      if (!this.disposed && this.worker === worker) {
        this.handleWorkerFailure(worker, new Error(`systeminformation worker exited with code ${code}`))
      }
    })
    this.worker = worker
    return worker
  }

  private handleMessage(worker: Worker, value: unknown): void {
    if (this.worker !== worker) return
    const response = toRecord(value)
    const id = response?.id
    const ok = response?.ok
    if (!Number.isInteger(id) || (id as number) <= 0 || typeof ok !== 'boolean') {
      this.handleWorkerFailure(worker, new Error('invalid systeminformation worker response'), true)
      return
    }
    const call = this.pending.get(id as number)
    if (!call) return
    this.pending.delete(id as number)
    clearTimeout(call.timeout)
    if (ok) {
      call.resolve(response?.value)
      return
    }
    call.reject(new Error(typeof response?.error === 'string' ? response.error : 'systeminformation worker request failed'))
  }

  private handleWorkerFailure(worker: Worker, error: Error, terminate = false): void {
    if (this.worker !== worker) return
    const failedCall = this.pending.values().next().value
    if (failedCall) this.lastFatalMethod = failedCall.name
    this.worker = null
    this.workerGeneration += 1
    this.workerFailure = error
    this.rejectPending(error)
    if (terminate) void worker.terminate()
  }

  private rejectPending(error: Error): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timeout)
      call.reject(error)
    }
    this.pending.clear()
  }
}

function createWorkerSiRuntime(timeoutMs: number, hasPreferredNetworkRates: () => boolean): SiRuntime | null {
  try {
    return new WorkerSiRuntime(nodeRequire.resolve('systeminformation'), timeoutMs, hasPreferredNetworkRates)
  } catch {
    return null
  }
}

export interface SystemMetricsCollectorOptions {
  loadModule?: () => Promise<unknown | null>
  canStartSupplementalMetrics?: () => boolean
  now?: () => number
  uptime?: () => number
  taskManagerCpuProvider?: TaskManagerCpuProvider | null
  createTaskManagerCpuProvider?: () => TaskManagerCpuProvider | null
  systemCpuProvider?: SystemCpuTotalProvider | null
  createSystemCpuProvider?: () => SystemCpuTotalProvider | null
  preferTaskManagerCpu?: boolean
  systemInformationTimeoutMs?: number
}

interface SampleState {
  metrics: SystemMetrics | null
  updatedAt: number
  pending: Promise<SystemMetrics> | null
}

/**
 * Live collector. Lazily loads systeminformation, samples on demand, and degrades per-metric. The
 * collector caches the last good metrics so a transient si failure does not blank the header.
 */
export class SystemMetricsCollector {
  private runtime: SiRuntime | null = null
  private runtimeResolved = false
  private systemInformationRunsOffMain = false
  private readonly loadModule: () => Promise<unknown | null>
  private readonly now: () => number
  private readonly uptime: () => number
  private readonly createTaskManagerCpuProvider: () => TaskManagerCpuProvider | null
  private readonly createSystemCpuProvider: () => SystemCpuTotalProvider | null
  private readonly preferTaskManagerCpu: boolean
  private readonly canStartSupplementalMetrics?: () => boolean
  private readonly useSystemInformationWorker: boolean
  private readonly systemInformationTimeoutMs: number
  private readonly pendingSystemInformationCalls = new Map<SiRuntimeMethod, Promise<unknown>>()
  private readonly latestSystemInformationValues = new Map<SiRuntimeMethod, unknown>()
  private readonly latestSystemInformationUpdatedAt = new Map<SiRuntimeMethod, number>()
  private taskManagerCpuProvider: TaskManagerCpuProvider | null = null
  private taskManagerCpuProviderResolved = false
  private systemCpuProvider: SystemCpuTotalProvider | null = null
  private systemCpuProviderResolved = false
  private disposal?: Promise<void>
  private readonly ownsSystemCpuProvider: boolean
  private readonly ownsTaskManagerCpuProvider: boolean
  private readonly samples: Record<SystemMetricsScope, SampleState> = {
    full: { metrics: null, updatedAt: 0, pending: null },
    summary: { metrics: null, updatedAt: 0, pending: null }
  }
  // Undefined before the first PDH request; zero after readiness or failure.
  private coldPdhNetworkUntil: number | undefined

  constructor(options: SystemMetricsCollectorOptions = {}) {
    const systemInformationTimeoutMs = options.systemInformationTimeoutMs ?? DEFAULT_SYSTEM_INFORMATION_TIMEOUT_MS
    if (!Number.isFinite(systemInformationTimeoutMs) || systemInformationTimeoutMs <= 0) {
      throw new RangeError('systemInformationTimeoutMs must be a positive finite number')
    }
    this.loadModule = options.loadModule ?? (() => importOptionalNativeModule('systeminformation'))
    this.now = options.now ?? (() => Number(process.hrtime.bigint() / 1_000_000n))
    this.uptime = options.uptime ?? (() => os.uptime())
    this.preferTaskManagerCpu = options.preferTaskManagerCpu ?? false
    this.canStartSupplementalMetrics = options.canStartSupplementalMetrics
    this.useSystemInformationWorker = options.loadModule === undefined
      && process.platform === 'win32'
      && this.preferTaskManagerCpu
    this.systemInformationTimeoutMs = systemInformationTimeoutMs
    this.createTaskManagerCpuProvider = options.createTaskManagerCpuProvider
      ?? (() => createCurrentWindowsTaskManagerCpuSampler())
    this.createSystemCpuProvider = options.createSystemCpuProvider ?? (() => {
      if (process.platform !== 'win32') return null
      const native = createWindowsPdhSystemSampler()
      if (native) return native
      const session = new PdhSession({ sampleIntervalMs: 0 })
      session.start()
      return session
    })
    if ('systemCpuProvider' in options) {
      this.systemCpuProvider = options.systemCpuProvider ?? null
      this.systemCpuProviderResolved = true
      this.ownsSystemCpuProvider = false
    } else {
      this.ownsSystemCpuProvider = true
    }
    if ('taskManagerCpuProvider' in options) {
      this.taskManagerCpuProvider = options.taskManagerCpuProvider ?? null
      this.taskManagerCpuProviderResolved = true
      this.ownsTaskManagerCpuProvider = false
    } else {
      this.ownsTaskManagerCpuProvider = true
    }
  }

  private async ensureRuntime(): Promise<SiRuntime | null> {
    if (this.runtimeResolved) return this.runtime
    if (this.canStartSupplementalMetrics?.() === false) return null
    if (this.useSystemInformationWorker) {
      this.runtime = createWorkerSiRuntime(this.systemInformationTimeoutMs, () => {
        try {
          const rates = this.systemCpuProvider?.getSystemRates?.()
          return rates?.availability.network === true && hasPdhNetworkRates(rates)
        } catch {
          return false
        }
      })
      if (this.runtime) {
        this.systemInformationRunsOffMain = true
        this.runtimeResolved = true
        return this.runtime
      }
    }
    this.runtime = toSiRuntime(await this.loadModule())
    this.runtimeResolved = true
    return this.runtime
  }

  private async sampleSystemInformation<T>(
    runtime: SiRuntime,
    name: SiRuntimeMethod,
    awaitFresh = false,
    returnCachedWithoutWaiting = false,
    refreshIntervalMs = 0,
    requireFreshCache = false
  ): Promise<T | null> {
    const hasCachedValue = this.latestSystemInformationValues.has(name)
    const updatedAt = this.latestSystemInformationUpdatedAt.get(name)
    const cacheIsFresh = refreshIntervalMs > 0 && updatedAt !== undefined
      && performance.now() - updatedAt < refreshIntervalMs
    if (!awaitFresh && hasCachedValue && cacheIsFresh) {
      return this.latestSystemInformationValues.get(name) as T | null
    }

    let pending = this.pendingSystemInformationCalls.get(name)
    if (!pending) {
      const invocationReady = returnCachedWithoutWaiting
        ? new Promise<void>(resolve => setImmediate(resolve))
        : Promise.resolve()
      const tracked = invocationReady
        .then(() => runtime[name]())
        .then(value => {
          if (value === SKIPPED_SI_NETWORK_PROBE) return this.latestSystemInformationValues.get(name) ?? null
          if (name !== 'graphics' || hasCompleteGraphicsMetadata(value)) {
            this.latestSystemInformationValues.set(name, value)
            this.latestSystemInformationUpdatedAt.set(name, performance.now())
          } else if (!hasCompleteGraphicsMetadata(this.latestSystemInformationValues.get(name))) {
            this.latestSystemInformationValues.set(name, value)
            this.latestSystemInformationUpdatedAt.delete(name)
          }
          return value
        })
        .finally(() => {
          if (this.pendingSystemInformationCalls.get(name) === tracked) {
            this.pendingSystemInformationCalls.delete(name)
          }
        })
      pending = tracked
      this.pendingSystemInformationCalls.set(name, tracked)
      void tracked.catch(() => undefined)
    }

    if (requireFreshCache && !cacheIsFresh) return null
    const cachedValue = this.latestSystemInformationValues.get(name)
    const canReturnCachedImmediately = name !== 'graphics'
      || hasCompleteGraphicsMetadata(cachedValue)
      || returnCachedWithoutWaiting
    if (!awaitFresh && hasCachedValue && canReturnCachedImmediately) {
      return this.latestSystemInformationValues.get(name) as T | null
    }
    if (returnCachedWithoutWaiting) {
      return hasCachedValue
        ? this.latestSystemInformationValues.get(name) as T | null
        : null
    }

    let timeoutHandle: NodeJS.Timeout | null = null
    try {
      return await Promise.race([
        pending as Promise<T>,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`systeminformation.${name} timed out after ${this.systemInformationTimeoutMs}ms`))
          }, this.systemInformationTimeoutMs)
          timeoutHandle.unref?.()
        })
      ])
    } catch {
      return this.latestSystemInformationValues.has(name)
        ? this.latestSystemInformationValues.get(name) as T | null
        : null
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle)
    }
  }

  private ensureSystemCpuProvider(): SystemCpuTotalProvider | null {
    if (this.systemCpuProviderResolved) return this.systemCpuProvider
    if (this.canStartSupplementalMetrics?.() === false) return null
    this.systemCpuProviderResolved = true
    this.systemCpuProvider = this.createSystemCpuProvider()
    return this.systemCpuProvider
  }

  private ensureTaskManagerCpuProvider(): TaskManagerCpuProvider | null {
    if (this.taskManagerCpuProviderResolved) return this.taskManagerCpuProvider
    this.taskManagerCpuProviderResolved = true
    this.taskManagerCpuProvider = this.createTaskManagerCpuProvider()
    return this.taskManagerCpuProvider
  }

  private sampleTaskManagerCpu(): SystemMetricsRawInputs['taskManagerCpu'] {
    const provider = this.ensureTaskManagerCpuProvider()
    if (!provider) return null
    try {
      const sample = provider.sample()
      return sample.available && isFiniteNumber(sample.totalPercent)
        ? { totalPercent: sample.totalPercent }
        : null
    } catch {
      return null
    }
  }

  private samplePdhSystem(includeDetails = true): SystemMetricsRawInputs['pdh'] {
    const provider = this.ensureSystemCpuProvider()
    if (!provider) return null
    try {
      const requested = includeDetails ? provider.requestSystemCpuTotal() : provider.requestSystemCpuTotal(false)
      if (includeDetails && this.useSystemInformationWorker && this.coldPdhNetworkUntil === undefined) {
        this.coldPdhNetworkUntil = requested && provider.getSystemRates
          ? performance.now() + WINDOWS_COLD_PDH_NETWORK_GRACE_MS
          : 0
      }
      const sample = provider.getSystemCpuTotal()
      const rates = includeDetails ? provider.getSystemRates?.() : undefined
      const result: NonNullable<SystemMetricsRawInputs['pdh']> = {}
      if (sample.counterSource) result.cpuCounterSource = sample.counterSource
      if (sample.available && isFiniteNumber(sample.totalPercent)) {
        result.cpuTotalPercent = sample.totalPercent
      }
      if (rates?.availability.disk) {
        if (isFiniteNumber(rates.diskReadRate)) result.diskReadRate = rates.diskReadRate
        if (isFiniteNumber(rates.diskWriteRate)) result.diskWriteRate = rates.diskWriteRate
      }
      if (rates?.availability.network) {
        if (isFiniteNumber(rates.networkRxRate)) result.networkRxRate = rates.networkRxRate
        if (isFiniteNumber(rates.networkTxRate)) result.networkTxRate = rates.networkTxRate
      }
      if (rates?.availability.gpu && isFiniteNumber(rates.gpuPercent)) {
        result.gpuPercent = rates.gpuPercent
      }
      if (includeDetails && (!requested || hasPdhNetworkRates(result))) this.coldPdhNetworkUntil = 0
      return Object.keys(result).length > 0 ? result : null
    } catch {
      if (includeDetails) this.coldPdhNetworkUntil = 0
      return null
    }
  }

  sample(scope: SystemMetricsScope = 'full'): Promise<SystemMetrics> {
    // The non-Windows path still uses its existing full provider, including MemAvailable.
    const summary = scope === 'summary' && this.preferTaskManagerCpu
    const state = this.samples[summary ? 'summary' : 'full']
    const inFlight = summary ? this.samples.full.pending ?? state.pending : state.pending
    if (inFlight) return inFlight
    const pending = this.collectSample(summary).then(metrics => {
      state.metrics = metrics
      state.updatedAt = Date.now()
      return metrics
    })
    state.pending = pending
    const clear = () => { if (state.pending === pending) state.pending = null }
    void pending.then(clear, clear)
    return pending
  }

  private async collectSample(summary: boolean): Promise<SystemMetrics> {
    // The current Windows 11 Task Manager metric is a cheap synchronous native
    // snapshot. Take it before the optional systeminformation probes so CPU
    // refresh is not serialized behind a slow currentLoad() call.
    const taskManagerCpu = this.preferTaskManagerCpu
      ? this.sampleTaskManagerCpu()
      : undefined
    let pdh = this.preferTaskManagerCpu
      ? this.samplePdhSystem(!summary)
      : undefined
    const preferredCpuAvailable = isFiniteNumber(taskManagerCpu?.totalPercent) || isFiniteNumber(pdh?.cpuTotalPercent)
    const runtime = !summary || !preferredCpuAvailable ? await this.ensureRuntime() : null
    const osFallback = {
      coreCount: os.cpus().length,
      uptimeSec: this.uptime(),
      totalMem: os.totalmem(),
      freeMem: os.freemem()
    }

    const sampled: Pick<SystemMetricsRawInputs, 'currentLoad' | 'mem' | 'fsStats' | 'networkStats' | 'graphics'> = {
      currentLoad: null,
      mem: null,
      fsStats: null,
      networkStats: null,
      graphics: null
    }
    if (runtime) {
      const returnCachedWithoutWaiting = this.preferTaskManagerCpu
        && this.systemInformationRunsOffMain
      const nativeCpuAvailable = taskManagerCpu !== null && taskManagerCpu !== undefined
      const refreshInterval = (name: SiRuntimeMethod): number => returnCachedWithoutWaiting
        ? WINDOWS_PREFERRED_SI_REFRESH_MS[name]
        : 0
      const probes = [
        { name: 'currentLoad', run: async () => {
          sampled.currentLoad = await this.sampleSystemInformation<SiCurrentLoad>(
            runtime, 'currentLoad',
            !returnCachedWithoutWaiting && !nativeCpuAvailable,
            returnCachedWithoutWaiting || nativeCpuAvailable,
            refreshInterval('currentLoad'),
            returnCachedWithoutWaiting && !preferredCpuAvailable
          )
        } },
        { name: 'mem', run: async () => {
          sampled.mem = await this.sampleSystemInformation<SiMem>(
            runtime, 'mem', false, returnCachedWithoutWaiting, refreshInterval('mem')
          )
        } },
        { name: 'fsStats', run: async () => {
          sampled.fsStats = await this.sampleSystemInformation<SiFsStats>(
            runtime, 'fsStats', false, returnCachedWithoutWaiting, refreshInterval('fsStats')
          )
        } },
        { name: 'networkStats', run: async () => {
          // Do not launch a second PowerShell while the first PDH network sample
          // is warming. Missing rates after this one deadline use the normal fallback.
          if (this.preferTaskManagerCpu && hasPdhNetworkRates(pdh)) return
          if (returnCachedWithoutWaiting && (this.coldPdhNetworkUntil ?? 0) > performance.now()) return
          sampled.networkStats = await this.sampleSystemInformation<SiNetworkStatsEntry[]>(
            runtime, 'networkStats', false, returnCachedWithoutWaiting, refreshInterval('networkStats')
          )
        } },
        { name: 'graphics', run: async () => {
          sampled.graphics = await this.sampleSystemInformation<SiGraphics>(
            runtime, 'graphics', false, returnCachedWithoutWaiting, refreshInterval('graphics')
          )
        } }
      ] as const
      const requested = summary ? probes.filter(probe => probe.name === 'currentLoad') : probes
      // A visible cold GPU card need not wait for the optional worker to warm up when CPU is already native.
      const prioritizeGraphics = !summary && preferredCpuAvailable
        && !hasCompleteGraphicsMetadata(this.latestSystemInformationValues.get('graphics'))
      const ordered = runtime instanceof WorkerSiRuntime ? runtime.orderProbes(requested, prioritizeGraphics) : requested
      await Promise.all(ordered.map(probe => probe.run()))
    }

    const { currentLoad, fsStats, networkStats, graphics } = sampled
    // The Windows SI worker runs PowerShell for page-file usage. Its physical
    // RAM fields already use os.totalmem/freemem, so keep those live independently.
    const mem = this.systemInformationRunsOffMain && sampled.mem
      ? {
          ...sampled.mem,
          total: osFallback.totalMem,
          available: osFallback.freeMem,
          used: Math.max(0, osFallback.totalMem - osFallback.freeMem)
        }
      : sampled.mem

    if (!this.preferTaskManagerCpu) {
      const needsPdh = !isFiniteNumber(currentLoad?.currentLoad)
        || !(fsStats && (isFiniteNumber(fsStats.rx_sec) || isFiniteNumber(fsStats.wx_sec)))
        || !(Array.isArray(networkStats) && networkStats.some(entry => isFiniteNumber(entry.rx_sec) || isFiniteNumber(entry.tx_sec)))
        || !(graphics?.controllers?.some(controller => isFiniteNumber(controller.utilizationGpu)))
      if (needsPdh) pdh = this.samplePdhSystem()
    }

    const inputs: SystemMetricsRawInputs = {
      currentLoad,
      preferTaskManagerCpu: this.preferTaskManagerCpu,
      taskManagerCpu,
      pdh,
      mem,
      fsStats,
      disksIO: null,
      networkStats,
      graphics,
      osFallback,
      ts: this.now()
    }

    return buildSystemMetrics(inputs)
  }

  private latestSample(scope: SystemMetricsScope): SampleState {
    const { full, summary } = this.samples
    return scope === 'full' || !summary.metrics || (full.metrics && full.metrics.ts >= summary.metrics.ts)
      ? full
      : summary
  }

  getLast(scope: SystemMetricsScope = 'full'): SystemMetrics | null {
    return this.latestSample(scope).metrics
  }

  getLastUpdatedAt(scope: SystemMetricsScope = 'full'): number {
    // Display epoch time, separate from the monotonic SystemMetrics.ts sample instant.
    return this.latestSample(scope).updatedAt
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    if (this.ownsTaskManagerCpuProvider) this.taskManagerCpuProvider?.dispose?.()
    const nativeDisposal = this.ownsSystemCpuProvider ? this.systemCpuProvider?.dispose?.() : undefined
    this.runtime?.dispose?.()
    this.pendingSystemInformationCalls.clear()
    this.latestSystemInformationValues.clear()
    this.latestSystemInformationUpdatedAt.clear()
    this.runtime = null
    this.runtimeResolved = true
    this.systemInformationRunsOffMain = false
    this.systemCpuProvider = null
    this.systemCpuProviderResolved = true
    this.taskManagerCpuProvider = null
    this.taskManagerCpuProviderResolved = true
    this.disposal = Promise.resolve(nativeDisposal)
    return this.disposal
  }
}
