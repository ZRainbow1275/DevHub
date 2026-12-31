import { describe, expect, it } from 'vitest'

import {
  currentTaskManagerCpuCounterSource,
  deriveWindowsTaskManagerCpuPercent,
  parseWindowsProcessTimes64,
  WindowsTaskManagerCpuSampler,
  type WindowsProcessTimeSnapshot
} from './WindowsTaskManagerCpuSampler'

function snapshot(
  currentTime100ns: bigint,
  rows: Array<[identity: string, processTime100ns: bigint]>
): WindowsProcessTimeSnapshot {
  return {
    currentTime100ns,
    processTimes100ns: new Map(rows)
  }
}

describe('deriveWindowsTaskManagerCpuPercent', () => {
  it('sums matched non-idle process time over elapsed logical-CPU capacity', () => {
    const result = deriveWindowsTaskManagerCpuPercent(
      snapshot(1_000n, [
        ['0:1', 100n],
        ['4:2', 200n],
        ['42:3', 300n]
      ]),
      snapshot(1_100n, [
        ['0:1', 160n],
        ['4:2', 230n],
        ['42:3', 320n]
      ]),
      2
    )

    // Active delta = 30 + 20; capacity = elapsed 100 * 2 logical CPUs.
    expect(result).toMatchObject({
      available: true,
      totalPercent: 25,
      matchedProcessCount: 3,
      newProcessCount: 0,
      terminatedProcessCount: 0
    })
  })

  it('ignores new, terminated, PID-reused, and idle-process deltas', () => {
    const result = deriveWindowsTaskManagerCpuPercent(
      snapshot(1_000n, [
        ['0:1', 100n],
        ['7:100', 50n],
        ['8:200', 80n]
      ]),
      snapshot(1_100n, [
        ['0:1', 190n],
        ['7:101', 75n],
        ['8:200', 100n],
        ['9:300', 40n]
      ]),
      1
    )

    expect(result).toMatchObject({
      available: true,
      totalPercent: 20,
      matchedProcessCount: 2,
      newProcessCount: 2,
      terminatedProcessCount: 1
    })
  })

  it('rejects non-monotonic time and invalid core counts', () => {
    const previous = snapshot(100n, [['4:1', 20n]])
    const current = snapshot(100n, [['4:1', 30n]])
    expect(deriveWindowsTaskManagerCpuPercent(previous, current, 1)).toEqual({
      available: false,
      reason: 'invalid-sample'
    })
    expect(deriveWindowsTaskManagerCpuPercent(previous, snapshot(200n, []), 0)).toEqual({
      available: false,
      reason: 'invalid-sample'
    })
  })

  it('clamps an inconsistent interval to the schema CPU range', () => {
    const result = deriveWindowsTaskManagerCpuPercent(
      snapshot(100n, [['4:1', 0n]]),
      snapshot(200n, [['4:1', 500n]]),
      1
    )
    expect(result).toMatchObject({ available: true, totalPercent: 100 })
  })
})

describe('parseWindowsProcessTimes64', () => {
  it('reads identity and KernelTime + UserTime from the x64/arm64 stable prefix', () => {
    const buffer = Buffer.alloc(176)
    buffer.writeUInt32LE(88, 0)
    buffer.writeBigUInt64LE(11n, 32)
    buffer.writeBigUInt64LE(20n, 40)
    buffer.writeBigUInt64LE(30n, 48)
    buffer.writeBigUInt64LE(4n, 80)
    buffer.writeUInt32LE(0, 88)
    buffer.writeBigUInt64LE(22n, 88 + 32)
    buffer.writeBigUInt64LE(40n, 88 + 40)
    buffer.writeBigUInt64LE(60n, 88 + 48)
    buffer.writeBigUInt64LE(42n, 88 + 80)

    expect([...parseWindowsProcessTimes64(buffer)]).toEqual([
      ['4:11', 50n],
      ['42:22', 100n]
    ])
  })

  it('fails closed on a malformed linked-entry offset', () => {
    const buffer = Buffer.alloc(88)
    buffer.writeUInt32LE(16, 0)
    expect(() => parseWindowsProcessTimes64(buffer)).toThrow(
      'SYSTEM_PROCESS_INFORMATION chain is malformed'
    )
  })
})

describe('WindowsTaskManagerCpuSampler', () => {
  it('warms once and then exposes a standard process-time sample', () => {
    const snapshots = [
      snapshot(1_000n, [['4:1', 100n]]),
      snapshot(1_100n, [['4:1', 150n]])
    ]
    const sampler = new WindowsTaskManagerCpuSampler({
      platform: 'win32',
      arch: 'x64',
      coreCount: 2,
      querySnapshot: () => snapshots.shift()!
    })

    expect(sampler.sample()).toEqual({ available: false, reason: 'warming-up' })
    expect(sampler.sample()).toMatchObject({ available: true, totalPercent: 25 })
  })

  it('degrades without querying native APIs on unsupported platforms', () => {
    const sampler = new WindowsTaskManagerCpuSampler({
      platform: 'linux',
      arch: 'x64',
      coreCount: 2
    })
    expect(sampler.supported).toBe(false)
    expect(sampler.sample()).toEqual({ available: false, reason: 'native-unavailable' })
  })

  it('keeps the last valid baseline when a native query transiently fails', () => {
    let call = 0
    const sampler = new WindowsTaskManagerCpuSampler({
      platform: 'win32',
      arch: 'x64',
      coreCount: 1,
      querySnapshot: () => {
        call += 1
        if (call === 2) throw new Error('transient')
        return call === 1
          ? snapshot(1_000n, [['4:1', 100n]])
          : snapshot(1_200n, [['4:1', 180n]])
      }
    })

    expect(sampler.sample().reason).toBe('warming-up')
    expect(sampler.sample()).toEqual({ available: false, reason: 'query-failed' })
    expect(sampler.sample()).toMatchObject({ available: true, totalPercent: 40 })
  })
})

describe('currentTaskManagerCpuCounterSource', () => {
  it('uses the existing documented build/revision selector and exact override', () => {
    expect(currentTaskManagerCpuCounterSource({
      build: 26220,
      revision: 7859,
      installationType: 'Client'
    })).toBe('processor-time')
    expect(currentTaskManagerCpuCounterSource({
      build: 26100,
      revision: 5060,
      installationType: 'Client'
    })).toBe('processor-utility')
    expect(currentTaskManagerCpuCounterSource({
      build: 26220,
      revision: 7859,
      installationType: 'Client'
    }, 'processor-utility')).toBe('processor-utility')
  })
})
