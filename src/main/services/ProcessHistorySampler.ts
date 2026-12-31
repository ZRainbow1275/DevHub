import type { ProcessInfo } from '@shared/types-extended'
import {
  processHistoryPointSchema,
  TAG_HISTORY_LIMITS,
  type ProcessHistory,
  type ProcessHistoryPoint,
} from '@shared/schemas/r8-runtime'
import { makeProcessTagKey } from './ProcessTagStore'
import { ProcessHistoryStore } from './ProcessHistoryStore'

const SAMPLE_INTERVAL_MS = TAG_HISTORY_LIMITS.SAMPLE_INTERVAL_S * 1000
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000

export class ProcessHistorySampler {
  private readonly lastSampleByKey = new Map<string, number>()
  private lastCleanupAt = 0

  constructor(
    private readonly store: ProcessHistoryStore = new ProcessHistoryStore(),
    private readonly now: () => number = () => Date.now(),
  ) {}

  sampleProcess(process: ProcessInfo): boolean {
    return this.sampleProcesses([process]) === 1
  }

  sampleProcesses(processes: readonly ProcessInfo[]): number {
    const pendingKeys = new Set<string>()
    const samples: Array<{ key: string; point: ProcessHistoryPoint }> = []
    for (const process of processes) {
      if (process.measurementAvailability?.cpu !== true && process.measurementAvailability?.memory !== true) continue
      const key = makeProcessTagKey(process.name, process.workingDir)
      const ts = this.now()
      const previous = this.lastSampleByKey.get(key) ?? 0
      if (pendingKeys.has(key) || (previous > 0 && ts - previous < SAMPLE_INTERVAL_MS)) continue
      const handles = typeof process.handleCount === 'number' && Number.isFinite(process.handleCount)
        ? Math.max(0, Math.trunc(process.handleCount))
        : undefined
      const threads = typeof process.threadCount === 'number' && Number.isFinite(process.threadCount)
        ? Math.max(0, Math.trunc(process.threadCount))
        : undefined

      pendingKeys.add(key)
      samples.push({
        key,
        point: processHistoryPointSchema.parse({
          ts,
          cpu: process.measurementAvailability?.cpu === true && Number.isFinite(process.cpu) && process.cpu >= 0 ? process.cpu : null,
          rssMb: process.measurementAvailability?.memory === true && Number.isFinite(process.memory) && process.memory >= 0 ? process.memory : null,
          handles,
          threads,
          missing: false,
        }),
      })
    }

    this.store.insertMany(samples)
    for (const { key, point } of samples) {
      this.lastSampleByKey.set(key, point.ts)
    }
    if (samples.length > 0) this.cleanupIfDue(samples[samples.length - 1].point.ts)
    return samples.length
  }

  historyFor(exe: string, cwd?: string): ProcessHistory {
    return this.store.historyFor(exe, cwd, this.now())
  }

  batchByKeys(keys: string[]): ProcessHistory[] {
    return this.store.batchByKeys(keys, this.now())
  }

  setRetentionDays(days: number): number {
    return this.store.setRetentionDays(days, this.now())
  }

  cleanupIfDue(ts: number = this.now()): void {
    if (ts - this.lastCleanupAt < CLEANUP_INTERVAL_MS) return
    this.store.cleanup(ts)
    for (const [key, sampledAt] of this.lastSampleByKey) {
      if (ts - sampledAt >= SAMPLE_INTERVAL_MS) this.lastSampleByKey.delete(key)
    }
    this.lastCleanupAt = ts
  }

  close(): void {
    this.lastSampleByKey.clear()
    this.store.close()
  }
}
