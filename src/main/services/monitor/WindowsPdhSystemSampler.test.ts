import { performance } from 'node:perf_hooks'
import { describe, expect, it, vi } from 'vitest'

import { WindowsPdhSystemSampler } from './WindowsPdhSystemSampler'

type Query = ConstructorParameters<typeof WindowsPdhSystemSampler>[0]
type Values = Awaited<ReturnType<Query['sample']>>

function query(sample: Query['sample'] = async () => ({})) {
  return { sample: vi.fn(sample), close: vi.fn(async () => {}) }
}

async function settle(): Promise<void> {
  await new Promise<void>(resolve => setImmediate(resolve))
}

describe('Windows native system PDH', () => {
  it('starts GPU counters only for a full request', async () => {
    const system = query(async () => ({ 'processor-time': 9 }))
    const gpu = query(async () => ({ gpuPercent: 24 }))
    const sampler = new WindowsPdhSystemSampler(system, gpu, 'processor-time')
    try {
      expect(sampler.requestSystemCpuTotal(false)).toBe(true)
      await settle()
      expect(sampler.getSystemCpuTotal()).toMatchObject({ available: true, totalPercent: 9 })
      expect(gpu.sample).not.toHaveBeenCalled()
      expect(sampler.requestSystemCpuTotal()).toBe(true)
      await settle()
      expect(gpu.sample).toHaveBeenCalledTimes(1)
    } finally {
      await sampler.dispose()
    }
  })

  it('keeps the core counters live while the GPU query is pending, including genuine zero rates', async () => {
    let now = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => now)
    let settleGpu: (value: Values) => void = () => {}
    const system = query(async () => ({ 'processor-time': 0, 'processor-utility': 27, networkRxRate: 0 }))
    const gpu = query(() => new Promise(resolve => { settleGpu = resolve }))
    const sampler = new WindowsPdhSystemSampler(system, gpu, 'processor-time')
    try {
      expect(sampler.getSystemCpuTotal()).toEqual({ available: false })
      expect(sampler.requestSystemCpuTotal()).toBe(true)
      expect(sampler.requestSystemCpuTotal()).toBe(true)
      await settle()
      expect(system.sample).toHaveBeenCalledTimes(1)
      expect(sampler.getSystemCpuTotal()).toEqual({
        available: true, totalPercent: 0, counterSource: 'processor-time'
      })
      expect(sampler.getSystemRates()).toMatchObject({
        networkRxRate: 0, networkTxRate: undefined,
        availability: { disk: false, network: true, gpu: false }
      })
      now = 999
      sampler.requestSystemCpuTotal()
      await settle()
      expect(system.sample).toHaveBeenCalledTimes(1)
      now = 1000
      sampler.requestSystemCpuTotal()
      await settle()
      expect(system.sample).toHaveBeenCalledTimes(2)
      expect(gpu.sample).toHaveBeenCalledTimes(1)
      settleGpu({ gpuPercent: 0 })
      await settle()
      expect(sampler.getSystemRates()).toMatchObject({ gpuPercent: 0, availability: { gpu: true } })
    } finally {
      settleGpu({})
      await sampler.dispose()
      time.mockRestore()
    }
  })

  it('uses the other valid CPU definition and clears a failed system snapshot without inventing zero', async () => {
    let now = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const system = query()
    system.sample.mockResolvedValueOnce({ 'processor-utility': -1, 'processor-time': 112, diskWriteRate: 300 })
      .mockRejectedValueOnce(new Error('provider stopped'))
    const sampler = new WindowsPdhSystemSampler(system, null, 'processor-utility')
    try {
      sampler.requestSystemCpuTotal()
      await settle()
      expect(sampler.getSystemCpuTotal()).toEqual({ available: true, totalPercent: 100, counterSource: 'processor-time' })
      expect(sampler.getSystemRates()).toMatchObject({ diskWriteRate: 300, availability: { disk: true } })
      now = 1000
      sampler.requestSystemCpuTotal()
      await settle()
      expect(sampler.getSystemCpuTotal()).toEqual({ available: false })
      expect(sampler.getSystemRates()).toMatchObject({
        diskWriteRate: undefined, availability: { disk: false, network: false, gpu: false }
      })
    } finally {
      await sampler.dispose()
      time.mockRestore()
    }
  })

  it('aborts an active sampling interval, waits for its native work, and closes each handle once', async () => {
    let complete: (value: Values) => void = () => { throw new Error('sample never started') }
    const system = query(() => new Promise(resolve => { complete = resolve }))
    const gpu = query()
    const sampler = new WindowsPdhSystemSampler(system, gpu, 'processor-time')
    sampler.requestSystemCpuTotal()
    await settle()
    const closing = sampler.dispose()
    expect(sampler.dispose()).toBe(closing)
    expect(sampler.requestSystemCpuTotal()).toBe(false)
    expect(system.sample.mock.calls[0][0].aborted).toBe(true)
    expect(system.close).not.toHaveBeenCalled()
    complete({ 'processor-time': 20 })
    await closing
    expect(system.close).toHaveBeenCalledTimes(1)
    expect(gpu.close).toHaveBeenCalledTimes(1)
    expect(sampler.getSystemCpuTotal()).toEqual({ available: false })
  })
})
