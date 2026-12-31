import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { processHistoryPointSchema } from '@shared/schemas/r8-runtime'
import { makeProcessTagKey } from './ProcessTagStore'
import { ProcessHistorySampler } from './ProcessHistorySampler'
import { ProcessHistoryStore } from './ProcessHistoryStore'

function tempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devhub-process-history-'))
  return path.join(dir, 'history.sqlite3')
}

describe('ProcessHistoryStore', () => {
  it('stores real SQLite samples and returns 24h history by exe and cwd key', () => {
    const store = new ProcessHistoryStore(tempDbPath())
    const key = makeProcessTagKey('node.exe', 'D:/repo/devhub')
    store.insert(key, processHistoryPointSchema.parse({ ts: 1_000, cpu: 12.5, rssMb: 512 }))

    const history = store.historyFor('node.exe', 'D:/repo/devhub', 2_000)

    expect(history.key).toBe(key)
    expect(history.points).toEqual([
      expect.objectContaining({ ts: 1_000, cpu: 12.5, rssMb: 512, missing: false }),
    ])
    store.close()
  })

  it('marks clock gaps as missing points without fabricating metric values', () => {
    const store = new ProcessHistoryStore(tempDbPath())
    const key = makeProcessTagKey('codex.exe', 'D:/repo/myapp')
    store.insert(key, processHistoryPointSchema.parse({ ts: 60_000, cpu: 10, rssMb: 100 }))
    store.insert(key, processHistoryPointSchema.parse({ ts: 240_000, cpu: 20, rssMb: 140 }))

    const history = store.historyFor('codex.exe', 'D:/repo/myapp', 300_000)

    expect(history.points.some(point => point.missing && point.cpu === null && point.rssMb === null)).toBe(true)
    store.close()
  })

  it('applies the configured retention window and deletes stale persisted samples', () => {
    const store = new ProcessHistoryStore(tempDbPath())
    const now = 10 * 24 * 60 * 60 * 1000
    const key = makeProcessTagKey('node.exe', 'D:/repo/retention')
    store.insert(key, processHistoryPointSchema.parse({ ts: now - 2 * 24 * 60 * 60 * 1000, cpu: 1, rssMb: 10 }))
    store.insert(key, processHistoryPointSchema.parse({ ts: now - 1_000, cpu: 2, rssMb: 20 }))

    expect(store.setRetentionDays(1, now)).toBe(1)
    expect(store.historyFor('node.exe', 'D:/repo/retention', now).points.map(point => point.cpu)).toEqual([2])
    expect(() => store.setRetentionDays(0, now)).toThrow(RangeError)
    store.close()
  })
})

describe('ProcessHistorySampler', () => {
  it('skips legacy unknown values and persists only proven zero observations', () => {
    const sampler = new ProcessHistorySampler(new ProcessHistoryStore(tempDbPath()), () => 1_000)
    const process = { pid: 101, name: 'node.exe', command: '', cpu: 0, memory: 0,
      status: 'idle' as const, startTime: 1, type: 'other' as const }
    expect(sampler.sampleProcess(process)).toBe(false)
    expect(sampler.sampleProcess({ ...process, measurementAvailability: { cpu: false, memory: true } })).toBe(true)
    expect(sampler.historyFor('node.exe').points).toEqual([
      expect.objectContaining({ cpu: null, rssMb: 0 })
    ])
    sampler.close()
  })
  it('samples the same exe and cwd at most once per minute', () => {
    let now = 1_000
    const sampler = new ProcessHistorySampler(new ProcessHistoryStore(tempDbPath()), () => now)
    const process = {
      pid: 101,
      name: 'node.exe',
      command: 'node server.js',
      cpu: 3,
      memory: 256,
      measurementAvailability: { cpu: true, memory: true },
      status: 'running' as const,
      startTime: 1,
      type: 'dev-server' as const,
      workingDir: 'D:/repo/devhub',
      handleCount: 78,
      threadCount: 9,
    }

    expect(sampler.sampleProcess(process)).toBe(true)
    now += 10_000
    expect(sampler.sampleProcess({ ...process, pid: 102, cpu: 9 })).toBe(false)
    now += 60_000
    expect(sampler.sampleProcess({ ...process, pid: 103, cpu: 11 })).toBe(true)

    const history = sampler.historyFor('node.exe', 'D:/repo/devhub')
    expect(history.points.map(point => point.cpu)).toEqual([3, 11])
    expect(history.points).toEqual([
      expect.objectContaining({ handles: 78, threads: 9 }),
      expect.objectContaining({ handles: 78, threads: 9 })
    ])
    sampler.close()
  })

  it('persists one atomic batch without weakening the per-key sample gate', () => {
    const now = 120_000
    const sampler = new ProcessHistorySampler(new ProcessHistoryStore(tempDbPath()), () => now)
    const base = {
      command: 'tool',
      cpu: 3,
      memory: 256,
      measurementAvailability: { cpu: true, memory: true },
      status: 'running' as const,
      startTime: 1,
      type: 'dev-server' as const,
    }

    expect(sampler.sampleProcesses([
      { ...base, pid: 201, name: 'node.exe', workingDir: 'D:/repo/devhub' },
      { ...base, pid: 202, name: 'node.exe', workingDir: 'D:/repo/devhub', cpu: 9 },
      { ...base, pid: 203, name: 'codex.exe', workingDir: 'D:/repo/writing', cpu: 11 },
    ])).toBe(2)
    expect(sampler.historyFor('node.exe', 'D:/repo/devhub').points.map(point => point.cpu)).toEqual([3])
    expect(sampler.historyFor('codex.exe', 'D:/repo/writing').points.map(point => point.cpu)).toEqual([11])
    sampler.close()
  })


  it('releases expired per-key sample gates during hourly cleanup', () => {
    let now = 4_000_000
    const sampler = new ProcessHistorySampler(new ProcessHistoryStore(tempDbPath()), () => now)
    const base = {
      command: 'tool',
      cpu: 1,
      memory: 64,
      measurementAvailability: { cpu: true, memory: true },
      status: 'running' as const,
      startTime: 1,
      type: 'dev-server' as const,
    }

    for (let index = 0; index < 100; index += 1) {
      sampler.sampleProcess({
        ...base,
        pid: 300 + index,
        name: `tool-${index}.exe`,
        workingDir: `D:/repo/${index}`,
      })
    }
    now += 3_600_001
    sampler.sampleProcess({ ...base, pid: 999, name: 'fresh.exe', workingDir: 'D:/repo/fresh' })

    expect((sampler as unknown as { lastSampleByKey: Map<string, number> }).lastSampleByKey.size).toBe(1)
    sampler.close()
  })
})
