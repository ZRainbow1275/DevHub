import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'

import type { PdhCpuCounterSource, PdhSystemCpuTotal, PdhSystemRates } from './PdhSession'
import { currentTaskManagerCpuCounterSource } from './WindowsTaskManagerCpuSampler'

const SYSTEM_PATHS = {
  'processor-time': String.raw`\Processor(_Total)\% Processor Time`,
  'processor-utility': String.raw`\Processor Information(_Total)\% Processor Utility`,
  diskReadRate: String.raw`\PhysicalDisk(_Total)\Disk Read Bytes/sec`,
  diskWriteRate: String.raw`\PhysicalDisk(_Total)\Disk Write Bytes/sec`,
  networkRxRate: String.raw`\Network Interface(*)\Bytes Received/sec`,
  networkTxRate: String.raw`\Network Interface(*)\Bytes Sent/sec`
}
const GPU_PATHS = { gpuPercent: String.raw`\GPU Engine(*)\Utilization Percentage` }
const INTERVAL_MS = 1000
const PDH_FMT_DOUBLE = 0x200
const PDH_MORE_DATA = 0x800007d2
const MAX_ARRAY_BYTES = 1024 * 1024
const requireNative = createRequire(import.meta.url)

type Counter = keyof typeof SYSTEM_PATHS | keyof typeof GPU_PATHS
type Values = Partial<Record<Counter, number>>
interface Query {
  sample: (signal: AbortSignal) => Promise<Values>
  close: () => Promise<void>
}
interface Slot {
  query: Query
  value: Values
  nextAt: number
  pending?: Promise<void>
}

/** Only system totals use these queries. Per-process PDH still uses its original session. */
export class WindowsPdhSystemSampler {
  private readonly stop = new AbortController()
  private readonly system: Slot
  private readonly gpu: Slot | null
  private closing?: Promise<void>

  constructor(system: Query, gpu: Query | null, private readonly preferredCpu: PdhCpuCounterSource) {
    this.system = { query: system, value: {}, nextAt: 0 }
    this.gpu = gpu ? { query: gpu, value: {}, nextAt: 0 } : null
  }

  requestSystemCpuTotal(includeGpu = true): boolean {
    if (this.stop.signal.aborted) return false
    this.request(this.system)
    if (includeGpu && this.gpu) this.request(this.gpu)
    return true
  }

  private request(slot: Slot): void {
    if (slot.pending || performance.now() < slot.nextAt) return
    const signal = this.stop.signal
    slot.pending = Promise.resolve().then(() => slot.query.sample(signal)).then(value => {
      if (!signal.aborted) slot.value = value
    }, () => {
      slot.value = {}
    }).finally(() => {
      slot.nextAt = performance.now() + INTERVAL_MS
      slot.pending = undefined
    })
  }

  getSystemCpuTotal(): PdhSystemCpuTotal {
    const alternate = this.preferredCpu === 'processor-time' ? 'processor-utility' : 'processor-time'
    for (const counterSource of [this.preferredCpu, alternate] as const) {
      const value = this.system.value[counterSource]
      if (value !== undefined && Number.isFinite(value) && value >= 0) {
        return { available: true, totalPercent: Math.min(100, value), counterSource }
      }
    }
    return { available: false }
  }

  getSystemRates(): PdhSystemRates {
    const { diskReadRate, diskWriteRate, networkRxRate, networkTxRate } = this.system.value
    const gpuPercent = this.gpu?.value.gpuPercent
    return {
      diskReadRate, diskWriteRate, networkRxRate, networkTxRate, gpuPercent,
      availability: {
        disk: diskReadRate !== undefined || diskWriteRate !== undefined,
        network: networkRxRate !== undefined || networkTxRate !== undefined,
        gpu: gpuPercent !== undefined
      }
    }
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing
    this.stop.abort()
    const slots = this.gpu ? [this.system, this.gpu] : [this.system]
    this.closing = Promise.allSettled(slots.map(async slot => {
      slot.value = {}
      await slot.pending
      await slot.query.close()
    })).then(() => undefined)
    return this.closing
  }
}

type NativeCall = { async: (...args: unknown[]) => unknown }

function call(fn: NativeCall, ...args: unknown[]): Promise<number> {
  return new Promise((resolve, reject) => {
    fn.async(...args, (error: unknown, status: number) => {
      if (error != null) reject(error)
      else resolve(status >>> 0)
    })
  })
}

/** Win64 PDH_FMT_COUNTERVALUE is 16 bytes; the double begins at byte 8. */
function readValue(buffer: Buffer, offset = 0): number | undefined {
  const status = buffer.readUInt32LE(offset)
  const value = buffer.readDoubleLE(offset + 8)
  return (status === 0 || status === 1) && Number.isFinite(value) ? value : undefined
}

export function createWindowsPdhSystemSampler(): WindowsPdhSystemSampler | null {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || process.arch !== 'x64' || !root || !isAbsolute(root)) return null
  try {
    const koffi = requireNative('koffi') as typeof import('koffi')
    const pdh = koffi.load(join(root, 'System32', 'pdh.dll'))
    const open = pdh.func('__stdcall', 'PdhOpenQueryW', 'uint32', ['str16', 'uintptr_t', 'void*'])
    const add = pdh.func('__stdcall', 'PdhAddEnglishCounterW', 'uint32', ['uintptr_t', 'str16', 'uintptr_t', 'void*'])
    const collect = pdh.func('__stdcall', 'PdhCollectQueryData', 'uint32', ['uintptr_t'])
    const format = pdh.func('__stdcall', 'PdhGetFormattedCounterValue', 'uint32', ['uintptr_t', 'uint32', 'void*', 'void*'])
    const formatArray = pdh.func('__stdcall', 'PdhGetFormattedCounterArrayW', 'uint32',
      ['uintptr_t', 'uint32', 'void*', 'void*', 'void*'])
    const close = pdh.func('__stdcall', 'PdhCloseQuery', 'uint32', ['uintptr_t'])
    const preferredCpu = currentTaskManagerCpuCounterSource()

    async function readArray(handle: bigint, gpu: boolean): Promise<number | undefined> {
      const size = Buffer.alloc(4)
      const count = Buffer.alloc(4)
      if (await call(formatArray, handle, PDH_FMT_DOUBLE, size, count, null) !== PDH_MORE_DATA) return undefined
      const bytes = size.readUInt32LE()
      if (!bytes || bytes > MAX_ARRAY_BYTES) return undefined
      const data = Buffer.alloc(bytes)
      if (await call(formatArray, handle, PDH_FMT_DOUBLE, size, count, data) !== 0) return undefined
      // Win64 PDH_FMT_COUNTERVALUE_ITEM_W: name pointer followed by the formatted value.
      const stride = 24
      const items = count.readUInt32LE()
      if (size.readUInt32LE() > bytes || items * stride > size.readUInt32LE()) return undefined
      let measured: number | undefined
      for (let i = 0; i < items; i += 1) {
        const value = readValue(data, i * stride + 8)
        if (value === undefined) continue
        const nonnegative = Math.max(0, value)
        measured = gpu ? Math.min(100, Math.max(measured ?? 0, nonnegative)) : (measured ?? 0) + nonnegative
      }
      return measured !== undefined && Number.isFinite(measured) ? measured : undefined
    }

    function openQuery(paths: Partial<Record<Counter, string>>): Query | null {
      const output = Buffer.alloc(8)
      if (open(null, 0, output) !== 0) return null
      const query = output.readBigUInt64LE()
      if (query === 0n) return null
      let counters: Array<{ name: Counter; handle: bigint; array: boolean }> | undefined
      let primed = false
      return {
        async sample(signal) {
          if (!counters) {
            counters = []
            for (const [name, path] of Object.entries(paths) as [Counter, string][]) {
              signal.throwIfAborted()
              const result = Buffer.alloc(8)
              if (await call(add, query, path, 0, result) === 0 && result.readBigUInt64LE() !== 0n) {
                counters.push({ name, handle: result.readBigUInt64LE(), array: path.includes('(*)') })
              }
            }
          }
          signal.throwIfAborted()
          if (!counters.length || await call(collect, query) !== 0) {
            primed = false
            return {}
          }
          if (!primed) {
            // Rate counters need two real collections; keep the cold interval off the main thread.
            await sleep(INTERVAL_MS, undefined, { signal, ref: false })
            if (await call(collect, query) !== 0) return {}
            primed = true
          }
          const values: Values = {}
          const point = Buffer.alloc(16)
          for (const { name, handle, array } of counters) {
            signal.throwIfAborted()
            const value = array ? await readArray(handle, name === 'gpuPercent')
              : await call(format, handle, PDH_FMT_DOUBLE, null, point) === 0 ? readValue(point) : undefined
            if (value !== undefined) values[name] = name.startsWith('disk') ? Math.max(0, value) : value
          }
          return values
        },
        async close() { await call(close, query) }
      }
    }

    const system = openQuery(SYSTEM_PATHS)
    if (!system) return null
    let gpu: Query | null = null
    try { gpu = openQuery(GPU_PATHS) } catch { /* GPU admission does not invalidate system totals. */ }
    return new WindowsPdhSystemSampler(system, gpu, preferredCpu)
  } catch {
    return null
  }
}
