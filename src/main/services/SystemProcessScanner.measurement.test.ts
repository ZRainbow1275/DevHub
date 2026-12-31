import { describe, expect, it, vi } from 'vitest'
import { processUnifiedViewModelSchema } from '@shared/schemas/system-monitor'
import type { ProcessInfo } from '@shared/types-extended'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/test-devhub' } }))
import { SystemProcessScanner } from './SystemProcessScanner'

describe('basic measurement proof', () => {
  it('CIM and tasklist distinguish readable zero RSS from missing/invalid RSS', () => {
    const scanner = new SystemProcessScanner()
    for (const provider of ['parseCimProcessCsv', 'parseTasklistProcessCsv']) {
      const parse = Reflect.get(scanner, provider)
      if (typeof parse !== 'function') throw new Error('Parser missing')
      for (const [rss, available] of [['0', true], ['', false], ['bad', false], ['-1', false]] as const) {
        const csv = provider === 'parseCimProcessCsv'
          ? `"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize"\n"4242","1","node.exe","","${rss}"`
          : `"node.exe","4242","Console","1","${rss ? rss + ' K' : ''}"`
        expect(parse.call(scanner, csv)[0].measurementAvailability).toEqual({ cpu: false, memory: available })
      }
    }
  })
  it('keeps cold/missing/unknown-generation CPU unavailable and preserves real zero RSS', () => {
    const scanner = new SystemProcessScanner()
    const parse = Reflect.get(scanner, 'parseFallbackProcessCsv')
    if (typeof parse !== 'function') throw new Error('Parser missing')
    const csv = (rss: string, cpu: string, creation = '2026-10-01T00:00:00Z') =>
      '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"\n' +
      `"4242","node","","${rss}","${cpu}","","${creation}"`
    const raw = (text: string) => parse.call(scanner, text)[0]
    expect(raw(csv('0', '1')).measurementAvailability).toEqual({ cpu: false, memory: true })
    Reflect.set(scanner, 'lastCpuSampleTime', Number(process.hrtime.bigint() / 1_000_000n) - 1000)
    const warm = raw(csv('0', '1'))
    expect(warm.cpuPercent).toBe(0)
    expect(warm.measurementAvailability).toEqual({ cpu: true, memory: true })
    for (const rss of ['', 'NaN', '-1', 'Infinity', '12bad']) {
      expect(raw(csv(rss, '')).measurementAvailability).toEqual({ cpu: false, memory: false })
    }
    raw(csv('0', '1', ''))
    Reflect.set(scanner, 'lastCpuSampleTime', Number(process.hrtime.bigint() / 1_000_000n) - 1000)
    expect(raw(csv('0', '1', '')).measurementAvailability.cpu).toBe(false)
    const info: ProcessInfo = { pid: 4242, name: 'node', command: '', cpu: warm.cpuPercent,
      memory: warm.memoryMB, measurementAvailability: warm.measurementAvailability,
      status: 'idle', type: 'other', startTime: 1 }
    expect(processUnifiedViewModelSchema.parse(scanner.toUnifiedViewModel(info)).measurementAvailability)
      .toEqual({ cpu: true, memory: true })
    expect(processUnifiedViewModelSchema.safeParse({ ...scanner.toUnifiedViewModel(info),
      measurementAvailability: { cpu: true, memory: true, invented: true } }).success).toBe(false)
  })
})
