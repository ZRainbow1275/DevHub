/* eslint-disable @typescript-eslint/no-explicit-any */
import os from 'os'
import { execFileSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

// Install before the scanner's static builtin binding is evaluated. Vite's
// transformed external module keeps that binding; a later spy does not replace it.
const { diagnosticWrite, restoreDiagnosticWriter } = await vi.hoisted(async () => {
  const nodeFs = (await import('node:fs')).default
  const { syncBuiltinESMExports } = await import('node:module')
  const write = vi.fn()
  const original = nodeFs.writeSync
  const replacement = ((...args: any[]) => {
    if (args[0] === 2 && typeof args[1] === 'string' && args[1].startsWith('{"schemaVersion":"process-self-lookup-diagnostic-v1"')) {
      return write(args[0], args[1])
    }
    return Reflect.apply(original, nodeFs, args)
  }) as typeof nodeFs.writeSync
  nodeFs.writeSync = replacement
  syncBuiltinESMExports()
  return { diagnosticWrite: write, restoreDiagnosticWriter: () => {
    nodeFs.writeSync = original
    syncBuiltinESMExports()
  } }
})
afterAll(restoreDiagnosticWriter)

// Mock electron's app module (required by AuditLogger via PortScanner import).
vi.mock('electron', () => ({
  app: { getPath: vi.fn().mockReturnValue('/tmp/test-devhub') }
}))

// ProcessHistorySampler needs ProcessTagStore's pure hash helper, not its persistence backend.
// electron-store is externalized CJS: its require('electron') bypasses the mock above in Host Node.
vi.mock('electron-store', () => ({
  default: class StoreMock {
    constructor() {
      throw new Error('electron-store persistence is outside the scanner fixture')
    }
  }
}))

import { SystemProcessScanner, type PerProcessRateProvider } from './SystemProcessScanner'
import { windowsSupplementalProbeLane } from './runtime/WindowsCimProbeLane'
import { PortScanner } from './PortScanner'
import { aggregatePerProcessRates, PDH_RATE_FAMILY } from './monitor/PdhSession'
import { NativeProcessDeepDetailStaleError, PowerShellGateway, PowerShellGatewayTimeoutError, type PowerShellExecutionDiagnostic } from './runtime/PowerShellGateway'
import type { ProcessInfo } from '@shared/types-extended'
import { DEFAULT_SETTINGS } from '@shared/types'
import { applyProcessVisibility } from '../../renderer/components/monitor/process/processViewPreferences'

// source: 02-spec §9 — representative framed PDH stdout sample (same shape the resident PdhSession
// emits), hand-authored not live-captured. The scanner consumes it through a stub provider that runs
// the real aggregatePerProcessRates parser over the sample (no fabricated rate map).
const REAL_RATE_BLOCK = [
  `#BEGIN ${PDH_RATE_FAMILY.idProcess}`,
  'node\t4242',
  'chrome\t5310',
  `#END ${PDH_RATE_FAMILY.idProcess}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioRead}`,
  'node\t1048576',
  'chrome\t2097152',
  `#END ${PDH_RATE_FAMILY.ioRead}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioWrite}`,
  'node\t524288',
  'chrome\t131072',
  `#END ${PDH_RATE_FAMILY.ioWrite}`,
  `#BEGIN ${PDH_RATE_FAMILY.gpu}`,
  'pid_4242_luid_0x0_0x0_phys_0_eng_0_engtype_3d\t12.0',
  'pid_4242_luid_0x0_0x0_phys_0_eng_1_engtype_copy\t3.0',
  `#END ${PDH_RATE_FAMILY.gpu}`
].join('\n')

// Sample WITHOUT a GPU frame (no dGPU / old driver). Disk present, gpu unavailable.
const REAL_RATE_BLOCK_NO_GPU = [
  `#BEGIN ${PDH_RATE_FAMILY.idProcess}`,
  'node\t4242',
  `#END ${PDH_RATE_FAMILY.idProcess}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioRead}`,
  'node\t1048576',
  `#END ${PDH_RATE_FAMILY.ioRead}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioWrite}`,
  'node\t524288',
  `#END ${PDH_RATE_FAMILY.ioWrite}`
].join('\n')

/**
 * Stub resident-session provider backed by a representative counter-block sample. `requestPerProcessRates`
 * records the sampled PID set (so we can assert the bounded/visible-rows scope), `getPerProcessRates`
 * aggregates the sample with the real parser exactly like the live session does.
 */
function makeRateProvider(block: string): PerProcessRateProvider & { lastWantedSizes: number[] } {
  const lastWantedSizes: number[] = []
  return {
    lastWantedSizes,
    requestPerProcessRates: () => true,
    getPerProcessRates: (pids?: Iterable<number>) => {
      const parsed = aggregatePerProcessRates(block)
      if (!pids) return parsed
      const wanted = new Set<number>()
      for (const pid of pids) wanted.add(pid)
      lastWantedSizes.push(wanted.size)
      const rates = new Map(Array.from(parsed.rates).filter(([pid]) => wanted.has(pid)))
      return { rates, availability: parsed.availability }
    }
  }
}

const DEEP_DETAIL_STUB = {
  pid: 4242, name: 'node.exe', executablePath: '', commandLine: '', workingDirectory: '',
  scriptPath: null, startTime: '2026-06-02T15:30:00Z', userName: 'alice', cpuPercent: 0,
  cpuHistory: [], memoryRSS: 256, memoryVMS: 512, threadCount: 18, handleCount: 410,
  ioReadBytes: 0, ioWriteBytes: 0, networkConnections: [], loadedModules: [],
  environmentVariables: {}, ancestorChain: [], children: [], relatedProcesses: [],
  requiresElevation: false
}

// source: 02-spec §9 — representative sampled fixtures (synthetic, not live captures). The CSV blocks
// below are hand-authored in the exact shape of `Get-CimInstance Win32_Process | Select ... |
// ConvertTo-Csv` and the batched GetOwner pass. The real parsers run against these samples; no
// fabricated value objects bypass the parser. A live-host bench (see SystemProcessScanner.taskmgr-bench
// gated to win32, opt-in) is what backs the Task-Manager-parity gate condition.

// Representative Win32_Process CSV sample with the extended deep-field Select
// (ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime,
//  ThreadCount,HandleCount,Priority,CreationDate). Mix of a dev process (node.exe) and a
// non-dev process (chrome.exe / explorer.exe).
//
// CreationDate is the invariant ISO-8601 UTC string the production Select now emits via the calculated
// property `@{N='CreationDate';E={ $_.CreationDate.ToUniversalTime().ToString('o') }}` — NOT the DMTF
// form. ConvertTo-Csv NEVER produces the DMTF date (idx06): a bare CIM DateTime serializes to a locale
// .NET DateTime string, so the previous DMTF fixtures encoded a format reality never produces. These
// fixtures therefore use the ISO('o') UTC string the real command emits (R7-NO-MOCK honesty).
const CIM_CSV_SAMPLE_1 = [
  '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime","UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"',
  '"4242","880","node.exe","node C:\\proj\\server.js","268435456","1200000000","3400000000","18","410","8","2026-06-02T15:30:00.1234560Z"',
  '"5310","1000","chrome.exe","chrome --type=renderer","536870912","800000000","2200000000","42","1180","8","2026-06-02T15:05:00.0000000Z"',
  '"1480","912","explorer.exe","C:\\Windows\\explorer.exe","104857600","500000000","900000000","65","2300","8","2026-06-02T09:00:00.0000000Z"'
].join('\n')

// Real Win32_Process command lines may contain literal newlines (for example, a CLI prompt argument).
// ConvertTo-Csv keeps those newlines inside the quoted CommandLine field, so one logical CSV record spans
// multiple physical lines. This is the exact shape that made the real P4.2-b Claude processes disappear.
const CIM_CSV_MULTILINE_COMMAND = [
  '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime","UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"',
  '"41568","46440","node.exe","""C:\\Program Files\\nodejs\\node.exe"" C:/Users/HP/AppData/Roaming/npm/node_modules/@cometix/claude-code/cli.js ""diagnostic line one',
  'diagnostic line two""","51380224","0","0","8","186","8","2026-07-11T00:00:00.0000000Z"'
].join('\r\n')

// Second sample 1 second later — CPU time has advanced for every PID.
const CIM_CSV_SAMPLE_2 = [
  '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime","UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"',
  '"4242","880","node.exe","node C:\\proj\\server.js","268435456","1300000000","3600000000","18","410","8","2026-06-02T15:30:00.1234560Z"',
  '"5310","1000","chrome.exe","chrome --type=renderer","536870912","900000000","2600000000","42","1180","8","2026-06-02T15:05:00.0000000Z"',
  '"1480","912","explorer.exe","C:\\Windows\\explorer.exe","104857600","550000000","1000000000","65","2300","8","2026-06-02T09:00:00.0000000Z"'
].join('\n')

// Representative batched GetOwner CSV sample (ProcessId,User,Domain).
const OWNER_CSV_SAMPLE = [
  '"ProcessId","User","Domain"',
  '"4242","alice","DESKTOP-DEV"',
  '"5310","alice","DESKTOP-DEV"',
  '"1480","alice","DESKTOP-DEV"'
].join('\n')

const TASKLIST_CSV_SAMPLE = [
  '"node.exe","4242","Console","1","262,144 K"',
  '"chrome.exe","5310","Console","1","524,288 K"',
  '"explorer.exe","1480","Console","1","102,400 K"'
].join('\n')

const GET_PROCESS_CSV_SAMPLE = [
  '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine"',
  '"4242","node","C:\\nodejs\\node.exe","268435456","12.5","node C:\\Users\\HP\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js --resume"',
  '"5310","chrome","C:\\Program Files\\Chrome\\chrome.exe","536870912","8.25",""',
  '"1480","explorer","C:\\Windows\\explorer.exe","104857600","2.5",""'
].join('\n')

function makeLargeProcessCsv(nonDevCount: number): string {
  const rows = [
    '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime","UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"',
    '"4242","880","node.exe","node C:\\proj\\server.js","268435456","1200000000","3400000000","18","410","8","2026-06-02T15:30:00.1234560Z"'
  ]
  for (let i = 0; i < nonDevCount; i += 1) {
    const pid = 10_000 + i
    rows.push(`"${pid}","4","svchost.exe","C:\\Windows\\System32\\svchost.exe -k netsvcs","104857600","1000000","2000000","12","240","8","2026-06-02T09:00:00.0000000Z"`)
  }
  return rows.join('\n')
}

function makeDevProcessCsv(count: number): string {
  const rows = [
    '"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize","KernelModeTime","UserModeTime","ThreadCount","HandleCount","Priority","CreationDate"',
  ]
  for (let i = 0; i < count; i += 1) {
    const pid = 20_000 + i
    rows.push(`"${pid}","880","node.exe","node C:\\proj\\worker-${i}.js","268435456","1200000000","3400000000","18","410","8","2026-06-02T15:30:${String(i).padStart(2, '0')}.0000000Z"`)
  }
  return rows.join('\n')
}

function makeScanner(): { scanner: SystemProcessScanner; port: PortScanner } {
  const port = { scanAll: vi.fn().mockResolvedValue([]) } as unknown as PortScanner
  return { scanner: new SystemProcessScanner(port), port }
}

describe('SystemProcessScanner — native self identity', () => {
  const creationTimeDescriptor = Object.getOwnPropertyDescriptor(process, 'getCreationTime')
  const nativeCreation = vi.fn<() => number | null>()
  const born = 1_793_895_348_605
  let scanner: SystemProcessScanner
  let raw: { getRawProcesses(): Promise<unknown[]>; parseCimProcessCsv(csv: string): unknown[] }

  beforeEach(() => {
    nativeCreation.mockReset().mockReturnValue(born + 0.4319)
    Object.defineProperty(process, 'getCreationTime', { configurable: true, value: nativeCreation })
    scanner = makeScanner().scanner
    raw = scanner as unknown as typeof raw
  })

  afterEach(() => {
    scanner.cleanup()
    vi.restoreAllMocks()
    if (creationTimeDescriptor) Object.defineProperty(process, 'getCreationTime', creationTimeDescriptor)
    else Reflect.deleteProperty(process, 'getCreationTime')
  })

  it('resolves exact self identity without spawning a provider when enumeration is unavailable', async () => {
    const enumerate = vi.spyOn(raw, 'getRawProcesses').mockRejectedValue(new Error('provider unavailable'))
    vi.spyOn(Date, 'now').mockReturnValue(born + 5_000)

    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toMatchObject({
      pid: process.pid,
      command: process.execPath,
      startTime: born + 5_000,
      startTimeReal: born,
      measurementAvailability: { cpu: false, memory: false }
    })
    expect(nativeCreation).toHaveBeenCalledTimes(1)
    expect(enumerate).not.toHaveBeenCalled()
    expect(scanner.getBasicInfo(process.pid)).toBeNull()
  })

  it('enriches only a missing cached self generation and retains its other observed fields', async () => {
    const cached: ProcessInfo = { pid: process.pid, name: 'DevHub.exe', command: 'cached-command',
      cpu: 12, memory: 34, status: 'running', startTime: 123, type: 'other',
      measurementAvailability: { cpu: true, memory: true } }
    ;(scanner as unknown as { processes: Map<number, ProcessInfo> }).processes.set(process.pid, cached)
    const enumerate = vi.spyOn(raw, 'getRawProcesses').mockRejectedValue(new Error('provider unavailable'))

    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toEqual({ ...cached, startTimeReal: born })
    expect(enumerate).not.toHaveBeenCalled()
    expect(scanner.getBasicInfo(process.pid)).toBe(cached)
  })

  it('retains an already-known cached generation without replacing its object or sampling again', async () => {
    const cached: ProcessInfo = { pid: process.pid, name: 'DevHub.exe', command: 'cached-command',
      cpu: 12, memory: 34, status: 'running', startTime: 123, startTimeReal: born, type: 'other' }
    ;(scanner as unknown as { processes: Map<number, ProcessInfo> }).processes.set(process.pid, cached)
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toBe(cached)
    expect(nativeCreation).not.toHaveBeenCalled()
  })

  it('does not resurrect native self identity after scanner cleanup', async () => {
    scanner.cleanup()

    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toBeNull()
    expect(nativeCreation).not.toHaveBeenCalled()
    expect(scanner.getBasicInfo(process.pid)).toBeNull()
    expect((scanner as unknown as { processFirstSeen: Map<number, number> }).processFirstSeen.size).toBe(0)
  })

  it.each([null, Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 0.4])('keeps the real provider route for unavailable native creation time %s', async value => {
    nativeCreation.mockReturnValue(value)
    const csv = CIM_CSV_SAMPLE_1.replace('"4242","880"', `"${process.pid}","880"`)
    const enumerate = vi.spyOn(raw, 'getRawProcesses').mockResolvedValue(raw.parseCimProcessCsv(csv))
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toMatchObject({
      startTimeReal: Date.parse('2026-06-02T15:30:00.1234560Z')
    })
    expect(enumerate).toHaveBeenCalledTimes(1)
  })

  it('keeps a non-Electron runtime on the existing provider route', async () => {
    Object.defineProperty(process, 'getCreationTime', { configurable: true, value: undefined })
    const csv = CIM_CSV_SAMPLE_1.replace('"4242","880"', `"${process.pid}","880"`)
    const enumerate = vi.spyOn(raw, 'getRawProcesses').mockResolvedValue(raw.parseCimProcessCsv(csv))
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toMatchObject({
      startTimeReal: Date.parse('2026-06-02T15:30:00.1234560Z')
    })
    expect(enumerate).toHaveBeenCalledTimes(1)
  })

  it('does not use the current process native timestamp for another PID', async () => {
    const otherPid = process.pid === 5310 ? 1480 : 5310
    const enumerate = vi.spyOn(raw, 'getRawProcesses').mockResolvedValue(raw.parseCimProcessCsv(CIM_CSV_SAMPLE_1))
    await expect(scanner.lookupProcessByPid(otherPid)).resolves.toMatchObject({ pid: otherPid })
    expect(enumerate).toHaveBeenCalledTimes(1)
    expect(nativeCreation).not.toHaveBeenCalled()
  })
})

// Run each selected case in a fresh serial Vitest process with the launch opt-in.
// Module reset would duplicate the scanner's full dependency graph and its launch-time flag.
describe.runIf(process.env.DEVHUB_SELF_PROCESS_LOOKUP_DIAGNOSTICS === '1')('SystemProcessScanner — opt-in self lookup diagnostics', () => {
  let scanner: SystemProcessScanner
  let rows: Array<Record<string, unknown>>

  beforeEach(() => {
    rows = []
    diagnosticWrite.mockReset()
    diagnosticWrite.mockImplementation((fd: number, line: string) => {
      expect(fd).toBe(2)
      rows.push(JSON.parse(line) as Record<string, unknown>)
      return Buffer.byteLength(line)
    })
    scanner = makeScanner().scanner
  })

  afterEach(() => {
    scanner.cleanup()
    vi.restoreAllMocks()
  })

  function selfCsv(): string {
    return CIM_CSV_SAMPLE_1.replace('"4242","880"', `"${process.pid}","880"`)
  }

  it('correlates joining self lookups with the exact queued raw flight and keeps completed age fixed', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    let release!: (stdout: string) => void
    let observe!: (event: PowerShellExecutionDiagnostic) => void
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      const options = args[1] as { diagnostic: (event: PowerShellExecutionDiagnostic) => void }
      observe = options.diagnostic
      observe({ phase: 'queued', elapsedMs: 0, queueMs: null })
      return new Promise<string>(resolve => { release = resolve })
    })
    const background = (scanner as any).getRawProcesses()
    now = 1000
    const first = scanner.lookupProcessByPid(process.pid)
    now = 1500
    const second = scanner.lookupProcessByPid(process.pid)
    const joins = rows.filter(row => row.stage === 'raw-join')
    expect(joins).toHaveLength(2)
    expect(joins.map(row => row.providerMs)).toEqual([1000, 1500])
    expect(joins[0].rawId).toBe(joins[1].rawId)
    expect(joins.every(row => row.phase === 'queued' && row.queueMs === null)).toBe(true)
    expect(rows.filter(row => row.request === 1 && row.stage === 'raw-join')).toHaveLength(1)
    now = 2000
    observe({ phase: 'started', elapsedMs: 2000, queueMs: 2000 })
    observe({ phase: 'resolved', elapsedMs: 2100, queueMs: 2000 })
    now = 4000
    const later = scanner.lookupProcessByPid(process.pid)
    expect(rows.at(-1)).toMatchObject({ stage: 'raw-join', phase: 'resolved', providerMs: 2100, queueMs: 2000 })
    release(selfCsv())
    const [, left, right, last] = await Promise.all([background, first, second, later])
    expect(left).toEqual(right)
    expect(last).toEqual(left)
    expect(left?.startTimeReal).toBe(Date.parse('2026-06-02T15:30:00.1234560Z'))
    expect(execute).toHaveBeenCalledTimes(1)
    expect((scanner as any).rawLookupDiagnostic).toBeNull()
    expect((scanner as any).rawProcessSnapshotTtlMs).toBe(0)
    expect(JSON.stringify(rows)).not.toMatch(/node\.exe|C:\\\\proj|commandLine|startTimeReal/)
  })

  it('keeps non-self lookups silent without removing the full-space fallback', async () => {
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    const otherPid = process.pid === 5310 ? 1480 : 5310
    await expect(scanner.lookupProcessByPid(otherPid)).resolves.toMatchObject({ pid: otherPid })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(diagnosticWrite).not.toHaveBeenCalled()
  })

  it('distinguishes filtered and opt-in raw cache but leaves default subsequent misses fresh', async () => {
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(selfCsv())
    const first = await scanner.lookupProcessByPid(process.pid)
    expect(rows.some(row => row.stage === 'raw-new')).toBe(true)
    execute.mockResolvedValue(selfCsv().replace('2026-06-02T15:30:00.1234560Z', ''))
    expect((await scanner.lookupProcessByPid(process.pid))?.startTimeReal).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(2)
    ;(scanner as any).processes.set(process.pid, first)
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toBe(first)
    expect(rows.some(row => row.stage === 'filtered-cache')).toBe(true)
    ;(scanner as any).processes.clear()
    scanner.setRawProcessSnapshotTtlMs(5000)
    execute.mockResolvedValue(selfCsv())
    await scanner.lookupProcessByPid(process.pid)
    await scanner.lookupProcessByPid(process.pid)
    expect(execute).toHaveBeenCalledTimes(3)
    expect(rows.some(row => row.stage === 'raw-cache')).toBe(true)
  })

  it('bounds self requests without leaking private values', async () => {
    const cached = { pid: process.pid, name: 'PRIVATE_CANARY', startTimeReal: 1234 }
    ;(scanner as any).processes.set(process.pid, cached)
    for (let i = 0; i < 12; i++) await expect(scanner.lookupProcessByPid(process.pid)).resolves.toBe(cached)
    expect(rows.filter(row => row.stage === 'lookup-start')).toHaveLength(8)
    expect(Math.max(...rows.map(row => Number(row.request)))).toBe(8)
    expect(JSON.stringify(rows)).not.toContain('PRIVATE_CANARY')

  })

  it('bounds provider lines with an explicit truncation record', async () => {
    let release!: (stdout: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      const options = args[1] as { diagnostic: (event: PowerShellExecutionDiagnostic) => void }
      for (let i = 0; i < 100; i++) options.diagnostic({ phase: 'queued', elapsedMs: i, queueMs: null })
      return new Promise<string>(resolve => { release = resolve })
    })
    const pending = scanner.lookupProcessByPid(process.pid)
    expect(rows).toHaveLength(64)
    expect(rows.at(-1)?.stage).toBe('truncated')
    expect(rows.every(row => Buffer.byteLength(JSON.stringify(row) + '\n') <= 512)).toBe(true)
    release(selfCsv())
    await pending
    scanner.cleanup()
    expect(rows).toHaveLength(64)
  })

  it.each(['throw', 'short'] as const)('keeps a %s fd2 write secondary to the public lookup result', async kind => {
    const cached = { pid: process.pid, name: 'PRIVATE_CANARY', startTimeReal: 1234 }
    ;(scanner as any).processes.set(process.pid, cached)
    diagnosticWrite.mockImplementation(() => {
      if (kind === 'throw') throw new Error('writer unavailable')
      return 0
    })
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toBe(cached)
    expect(diagnosticWrite).toHaveBeenCalledTimes(1)
  })

  it('releases raw-flight observers during actual cleanup and rejects late state repopulation', async () => {
    let release!: (stdout: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      const options = args[1] as { diagnostic: (event: PowerShellExecutionDiagnostic) => void }
      options.diagnostic({ phase: 'queued', elapsedMs: 0, queueMs: null })
      return new Promise<string>(resolve => { release = resolve })
    })
    const pending = scanner.lookupProcessByPid(process.pid)
    const trace = (scanner as any).rawLookupDiagnostic
    expect(trace.observers.size).toBe(1)
    scanner.cleanup()
    expect(trace.observers.size).toBe(0)
    expect((scanner as any).rawLookupDiagnostic).toBeNull()
    expect(rows.some(row => row.stage === 'raw-disposed' && row.phase === 'queued')).toBe(true)
    release(selfCsv())
    await expect(pending).resolves.toBeNull()
    expect((scanner as any).rawProcessSnapshotCache).toBeNull()
  })
})

describe('SystemProcessScanner F2 — scan mode', () => {
  let scanner: SystemProcessScanner

  beforeEach(() => {
    vi.clearAllMocks()
    scanner = makeScanner().scanner
  })

  afterEach(() => {
    scanner.stopAutoRefresh()
    vi.restoreAllMocks()
  })

  it('shares one CIM flight with recovery while keeping a parent without a creation timestamp', async () => {
    let finish: (csv: string) => void = () => { throw new Error('CIM fixture was not called') }
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(() =>
      new Promise<string>(resolve => { finish = resolve }))
    const processLookup = scanner.lookupProcessByPid(4242)
    const recovery = scanner.getRecoveryProcessSnapshot()
    finish(`${CIM_CSV_SAMPLE_1}\n"880","4","services.exe","","1048576","","","","","",""`)

    await expect(processLookup).resolves.toMatchObject({ pid: 4242 })
    const parents = await recovery
    expect(parents).toContainEqual({ pid: 880, parentPid: 4, name: 'services.exe', commandLine: null })
    expect(parents).toContainEqual({ pid: 4242, parentPid: 880, name: 'node.exe', commandLine: 'node C:\\proj\\server.js' })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('does not turn a Get-Process fallback without real parents into a recovery snapshot', async () => {
    const execute = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new Error('CIM unavailable'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)
    const recovery = scanner.getRecoveryProcessSnapshot()
    const processLookup = scanner.lookupProcessByPid(4242)

    await expect(recovery).rejects.toThrow('E_RECOVERY_PROCESS_SNAPSHOT_UNAVAILABLE')
    await expect(processLookup).resolves.toMatchObject({ pid: 4242 })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('bounds recovery waiting without cancelling the CIM flight needed by the process view', async () => {
    vi.useFakeTimers()
    try {
      let finish: (csv: string) => void = () => { throw new Error('CIM fixture was not called') }
      const execute = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(() =>
        new Promise<string>(resolve => { finish = resolve }))
      const recovery = expect(scanner.getRecoveryProcessSnapshot()).rejects.toThrow('E_RECOVERY_PROCESS_SNAPSHOT_TIMEOUT')
      const processLookup = scanner.lookupProcessByPid(4242)

      await vi.advanceTimersByTimeAsync(2_000)
      await recovery
      finish(CIM_CSV_SAMPLE_1)
      await expect(processLookup).resolves.toMatchObject({ pid: 4242 })
      expect(execute).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.skipIf(process.env.DEVHUB_SELF_PROCESS_LOOKUP_DIAGNOSTICS === '1')('keeps self lookup diagnostics off at the ordinary launch default', async () => {
    const csv = CIM_CSV_SAMPLE_1.replace('"4242","880"', `"${process.pid}","880"`)
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(csv)
    await expect(scanner.lookupProcessByPid(process.pid)).resolves.toMatchObject({ pid: process.pid })
    expect((execute.mock.calls[0][1] as { diagnostic?: unknown }).diagnostic).toBeUndefined()
    expect((scanner as any).rawLookupDiagnostic).toBeNull()
    expect((scanner as any).rawProcessSnapshotTtlMs).toBe(0)
  })

  it('defaults to dev mode and filters non-dev processes', async () => {
    expect(scanner.getScanMode()).toBe('dev')
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    const result = await scanner.scan()
    expect(result.success).toBe(true)
    const names = result.data!.map(p => p.name)
    expect(names).toContain('node.exe')
    expect(names).not.toContain('chrome.exe')
    expect(names).not.toContain('explorer.exe')

    const inventory = await scanner.getInventorySnapshot()
    const inventoryNames = inventory.map(process => process.name)
    expect(inventoryNames).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(scanner.getCachedInventorySnapshot()).toEqual(inventory)
    expect(scanner.getScanMode()).toBe('dev')
  })

  it('keeps a scoped all query private and preserves a concurrent persistent all intent', async () => {
    scanner.setDeepRowFields(false)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve }))
    const pending = scanner.getUnifiedViewModels('all')
    const modeDuringQuery = scanner.getScanMode()
    scanner.setScanMode('all')
    release(CIM_CSV_SAMPLE_1)
    const rows = await pending
    expect(modeDuringQuery).toBe('dev')
    expect(scanner.getScanMode()).toBe('all')
    expect(rows.map(row => row.name)).toContain('chrome.exe')
    expect((await scanner.getAll()).map(row => row.name)).toContain('chrome.exe')
  })

  it('returns independent scoped all/dev rows when enumeration overlaps without changing published dev rows', async () => {
    scanner.setDeepRowFields(false)
    const updates = vi.fn()
    scanner.onUpdate(updates)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve }))
    const all = scanner.getUnifiedViewModels('all')
    const dev = scanner.getUnifiedViewModels('dev')
    release(CIM_CSV_SAMPLE_1)
    const [allRows, devRows] = await Promise.all([all, dev])
    expect(allRows.map(row => row.name)).toContain('chrome.exe')
    expect(devRows.map(row => row.name)).toEqual(['node.exe'])
    expect(scanner.getScanMode()).toBe('dev')
    expect((await scanner.getAll()).map(row => row.name)).toEqual(['node.exe'])
    for (const [rows] of updates.mock.calls) expect(rows.map((row: { name: string }) => row.name)).toEqual(['node.exe'])
  })

  it('preserves all-to-dev-to-all intent while a scoped dev query is pending', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve }))
    const pending = scanner.getUnifiedViewModels('dev')
    scanner.setScanMode('dev')
    scanner.setScanMode('all')
    release(CIM_CSV_SAMPLE_1)
    expect((await pending).map(row => row.name)).toEqual(['node.exe'])
    expect(scanner.getScanMode()).toBe('all')
    expect((await scanner.getAll()).map(row => row.name)).toContain('chrome.exe')
  })

  it('does not restore an old mode over a newer intent when a scoped scan fails', async () => {
    let release!: (value: { success: false; data: []; error: string }) => void
    vi.spyOn(scanner, 'scan').mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const pending = scanner.getUnifiedViewModels('all')
    scanner.setScanMode('all')
    release({ success: false, data: [], error: 'provider unavailable' })
    expect(await pending).toEqual([])
    expect(scanner.getScanMode()).toBe('all')
  })

  it('uses the same published owner-enriched rows for explicit persistent mode and unscoped queries', async () => {
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      return options?.label === 'get-owner-map' ? OWNER_CSV_SAMPLE : CIM_CSV_SAMPLE_1
    })
    await scanner.scan()
    await (scanner as any).ownerMapRefreshInFlight
    const unscoped = await scanner.getUnifiedViewModels()
    expect(unscoped.find(row => row.pid === 4242)?.userName).toBe('DESKTOP-DEV\\alice')
    expect(await scanner.getUnifiedViewModels('dev')).toEqual(unscoped)
  })

  it('retains identical published-cache semantics for explicit same mode after a real soft scan failure', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    await scanner.scan()
    vi.spyOn(scanner as any, 'getRawProcesses').mockRejectedValueOnce(new Error('enumeration unavailable'))
    expect((await scanner.scan()).success).toBe(false)
    expect((scanner as any).inventoryProcesses.size).toBe(0)
    const unscoped = await scanner.getUnifiedViewModels()
    expect(unscoped.map(row => row.pid)).toEqual([4242])
    expect(await scanner.getUnifiedViewModels('dev')).toEqual(unscoped)
  })

  it.each(['dev', 'all'] as const)('keeps explicit %s query scope when an empty-cache scan sees a newer opposite persistent mode', async mode => {
    scanner.setScanMode(mode)
    scanner.setDeepRowFields(false)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve }))
    const pending = scanner.getUnifiedViewModels(mode)
    const newerMode = mode === 'dev' ? 'all' : 'dev'
    scanner.setScanMode(newerMode)
    release(CIM_CSV_SAMPLE_1)
    const names = (await pending).map(row => row.name)
    if (mode === 'dev') expect(names).toEqual(['node.exe'])
    else expect(names).toContain('chrome.exe')
    expect(scanner.getScanMode()).toBe(newerMode)
    const published = (await scanner.getAll()).map(row => row.name)
    if (newerMode === 'dev') expect(published).toEqual(['node.exe'])
    else expect(published).toContain('chrome.exe')
  })

  it('keeps a CIM process whose quoted CommandLine spans physical CSV lines', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_MULTILINE_COMMAND)

    const result = await scanner.scan()
    const claude = result.data!.find(process => process.pid === 41568)

    expect(result.success).toBe(true)
    expect(claude?.name).toBe('node.exe')
    expect(claude?.command).toContain('@cometix/claude-code/cli.js')
    expect(claude?.command).toMatch(/diagnostic line one\r?\ndiagnostic line two/)
    expect(claude?.type).toBe('ai-tool')
  })

  it('all mode bypasses the dev gate but keeps an isDev marker on each row', async () => {
    scanner.setScanMode('all')
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    const result = await scanner.scan()
    const names = result.data!.map(p => p.name)
    expect(names).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))

    const vms = await scanner.getUnifiedViewModels()
    const node = vms.find(v => v.name === 'node.exe')
    const chrome = vms.find(v => v.name === 'chrome.exe')
    expect(node?.isDev).toBe(true)
    expect(chrome?.isDev).toBe(false)
  })

  it('keeps AC8 display membership tied to the executable classifier, not whitelist or blacklist settings', async () => {
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    const configured = {
      ...DEFAULT_SETTINGS.process,
      showProtectedProcesses: true,
      whitelist: ['chrome.exe'],
      blacklist: ['node.exe']
    }
    const withoutLists = {
      ...configured,
      whitelist: [],
      blacklist: []
    }

    const dev = await scanner.scan()
    expect(dev.success).toBe(true)
    const devInventory = await scanner.getInventorySnapshot()
    expect(devInventory.map(process => process.name)).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(applyProcessVisibility(dev.data!, configured).map(process => process.name)).toEqual(['node.exe'])
    expect(applyProcessVisibility(dev.data!, configured).map(process => process.name)).toEqual(
      applyProcessVisibility(dev.data!, withoutLists).map(process => process.name)
    )

    scanner.setScanMode('all')
    const all = await scanner.scan()
    expect(all.success).toBe(true)
    expect(new Set(applyProcessVisibility(all.data!, configured).map(process => process.name))).toEqual(
      new Set(['node.exe', 'chrome.exe', 'explorer.exe'])
    )
    expect(new Set(applyProcessVisibility(all.data!, configured).map(process => process.name))).toEqual(
      new Set(applyProcessVisibility(all.data!, withoutLists).map(process => process.name))
    )
    expect(execute).toHaveBeenCalled()
  })

  it('does not leak all-mode rows into dev getAll/unified caches after switching back', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    scanner.setScanMode('all')
    const all = await scanner.scan()
    expect(all.data!.map(p => p.name)).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))

    scanner.setScanMode('dev')
    const dev = await scanner.scan()
    const getAllRows = await scanner.getAll()
    const unifiedRows = await scanner.getUnifiedViewModels()

    expect(dev.data!.map(p => p.name)).toEqual(['node.exe'])
    expect(getAllRows.map(p => p.name)).toEqual(['node.exe'])
    expect(unifiedRows.map(p => p.name)).toEqual(['node.exe'])
  })

  it('does not leave temporary all-mode unified queries in the default dev cache', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    expect(scanner.getScanMode()).toBe('dev')
    const allRows = await scanner.getUnifiedViewModels('all')
    const cachedRows = await scanner.getAll()
    const devRows = await scanner.getUnifiedViewModels()

    expect(allRows.map(p => p.name)).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(scanner.getScanMode()).toBe('dev')
    expect(cachedRows.map(p => p.name)).toEqual(['node.exe'])
    expect(devRows.map(p => p.name)).toEqual(['node.exe'])
  })

  it('can opt into short raw-process snapshot reuse for rapid all/dev parity comparisons', async () => {
    scanner.setDeepRowFields(false)
    scanner.setRawProcessSnapshotTtlMs(5000)
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    scanner.setScanMode('all')
    const all = await scanner.scan()
    scanner.setScanMode('dev')
    const dev = await scanner.scan()
    const labels = spy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)
    const sourceAfterDevScan = scanner.getRawProcessEnumerationSnapshot()

    expect(all.success).toBe(true)
    expect(dev.success).toBe(true)
    expect(labels.filter(label => label === 'get-raw-processes')).toHaveLength(1)
    expect(all.data!.map(p => p.name)).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(dev.data!.map(p => p.name)).toEqual(['node.exe'])
    expect(sourceAfterDevScan).toMatchObject({
      source: 'cache',
      cachedSource: 'cim',
      processCount: 3
    })
    expect(typeof sourceAfterDevScan?.cacheAgeMs).toBe('number')
  })

  it('falls back to Get-Process when CIM raw-process enumeration times out', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new PowerShellGatewayTimeoutError(30000, 'get-raw-processes'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)
    const tasklistSpy = vi.spyOn(scanner as any, 'executeTasklistCsv')

    const result = await scanner.scan()
    const names = result.data!.map(p => p.name)
    const labels = psSpy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)
    const nodeProcess = result.data!.find(process => process.pid === 4242)
    const fallbackCommand = psSpy.mock.calls[1]?.[0] as string

    expect(result.success).toBe(true)
    expect(names).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(nodeProcess?.command).toContain('@anthropic-ai\\claude-code')
    expect(fallbackCommand).toContain('Get-Process -ErrorAction Stop')
    expect(fallbackCommand).not.toContain('Get-CimInstance')
    expect(fallbackCommand).toContain("@{N='CommandLine'")
    expect(fallbackCommand).toContain("@{N='StartTime'")
    expect(labels).toEqual(['get-raw-processes', 'get-raw-processes-fallback'])
    expect(tasklistSpy).not.toHaveBeenCalled()
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'get-process',
      processCount: 3
    })
    expect(scanner.getRawProcessEnumerationSnapshot()?.fallbackReason).toContain('cim-timeout')
  })

  it('skips repeated CIM stalls during cooldown and probes CIM again after cooldown', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new PowerShellGatewayTimeoutError(30000, 'get-raw-processes'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)
      .mockResolvedValueOnce(CIM_CSV_SAMPLE_1)

    const first = await (scanner as any).getRawProcesses()
    const second = await (scanner as any).getRawProcesses()
    const cooldownSnapshot = scanner.getRawProcessEnumerationSnapshot()
    ;(scanner as any).cimRetryAfterMonotonic = 0
    const recovered = await (scanner as any).getRawProcesses()
    const labels = psSpy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)

    expect(first).toHaveLength(3)
    expect(second).toHaveLength(3)
    expect(recovered).toHaveLength(3)
    expect(labels).toEqual([
      'get-raw-processes',
      'get-raw-processes-fallback',
      'get-raw-processes-fallback',
      'get-raw-processes'
    ])
    expect(psSpy.mock.calls.map(call => (call[1] as { packagedProcessInventory?: true } | undefined)?.packagedProcessInventory))
      .toEqual([true, undefined, undefined, true])
    expect(cooldownSnapshot).toMatchObject({
      source: 'get-process',
      fallbackReason: 'cim-retry-cooldown',
      processCount: 3
    })
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'cim',
      processCount: 3
    })
    expect((scanner as any).cimFailureCount).toBe(0)
  })

  it('backs off repeated CIM failures exponentially while keeping fallback enumeration CIM-free', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    let now = 1000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new PowerShellGatewayTimeoutError(5000, 'get-raw-processes'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)
      .mockRejectedValueOnce(new PowerShellGatewayTimeoutError(5000, 'get-raw-processes'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)

    try {
      await (scanner as any).getRawProcesses()
      expect((scanner as any).cimRetryAfterMonotonic).toBe(61_000)
      now = 61_000
      await (scanner as any).getRawProcesses()
      expect((scanner as any).cimRetryAfterMonotonic).toBe(181_000)
      expect((scanner as any).cimFailureCount).toBe(2)
      const fallbackCommands = psSpy.mock.calls
        .filter(call => (call[1] as { label?: string } | undefined)?.label === 'get-raw-processes-fallback')
        .map(call => String(call[0]))
      expect(fallbackCommands).toHaveLength(2)
      expect(fallbackCommands.every(command => !command.includes('Get-CimInstance'))).toBe(true)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('falls back to tasklist when CIM times out and Get-Process also fails', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new PowerShellGatewayTimeoutError(30000, 'get-raw-processes'))
      .mockRejectedValueOnce(new Error('Get-Process unavailable'))
    const tasklistSpy = vi.spyOn(scanner as any, 'executeTasklistCsv').mockResolvedValue(TASKLIST_CSV_SAMPLE)

    const result = await scanner.scan()
    const names = result.data!.map(p => p.name)

    expect(result.success).toBe(true)
    expect(names).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(psSpy).toHaveBeenCalledTimes(2)
    expect(tasklistSpy).toHaveBeenCalledTimes(1)
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'tasklist',
      processCount: 3
    })
    expect(scanner.getRawProcessEnumerationSnapshot()?.fallbackReason).toContain('get-process-failed-after-cim-timeout')
  })

  it('falls back to Get-Process when CIM raw-process enumeration fails without timing out', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValueOnce(new Error('CIM provider unavailable'))
      .mockResolvedValueOnce(GET_PROCESS_CSV_SAMPLE)

    const result = await scanner.scan()
    const names = result.data!.map(p => p.name)
    const labels = psSpy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)

    expect(result.success).toBe(true)
    expect(names).toEqual(expect.arrayContaining(['node.exe', 'chrome.exe', 'explorer.exe']))
    expect(labels).toEqual(['get-raw-processes', 'get-raw-processes-fallback'])
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'get-process',
      fallbackReason: 'cim-failed: CIM provider unavailable',
      processCount: 3
    })
  })

  it('coalesces raw enumeration and rejects total provider failure instead of reviving an unbounded stale snapshot', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    let resolveCim!: (stdout: string) => void
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockImplementationOnce(() => new Promise(resolve => {
        resolveCim = resolve
      }))

    const first = (scanner as any).getRawProcesses() as Promise<Array<{ pid: number }>>
    const second = (scanner as any).getRawProcesses() as Promise<Array<{ pid: number }>>
    expect(psSpy).toHaveBeenCalledTimes(1)
    resolveCim(CIM_CSV_SAMPLE_1)

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.arrayContaining([expect.objectContaining({ pid: 4242 })]),
      expect.arrayContaining([expect.objectContaining({ pid: 4242 })])
    ])

    psSpy.mockReset()
      .mockRejectedValueOnce(new Error('CIM out of memory'))
      .mockRejectedValueOnce(new Error('Get-Process out of memory'))
    vi.spyOn(scanner as any, 'executeTasklistCsv').mockRejectedValueOnce(new Error('tasklist out of memory'))

    await expect((scanner as any).getRawProcesses()).rejects.toThrow('tasklist-failed')
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'tasklist',
      processCount: 0
    })
    expect(scanner.getRawProcessEnumerationSnapshot()?.fallbackReason).toContain('tasklist-failed')
  })

  it('clears exact identity after every process provider fails', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValueOnce(CIM_CSV_SAMPLE_1)
    const tasklistSpy = vi.spyOn(scanner as any, 'executeTasklistCsv')

    await expect(scanner.scan({ portSnapshot: [] })).resolves.toMatchObject({ success: true })
    expect(scanner.getCachedInventorySnapshot()).toContainEqual(expect.objectContaining({ pid: 4242 }))

    psSpy.mockReset()
      .mockRejectedValueOnce(new Error('CIM unavailable'))
      .mockRejectedValueOnce(new Error('Get-Process unavailable'))
    tasklistSpy.mockRejectedValueOnce(new Error('tasklist unavailable'))

    await expect(scanner.scan({ portSnapshot: [] })).resolves.toMatchObject({ success: false })
    expect(scanner.getCachedInventorySnapshot()).toEqual([])
  })

  it('treats blank or header-only provider output as invalid and continues the real fallback chain', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    const psSpy = vi.spyOn(scanner as any, 'executePowerShell')
      .mockResolvedValueOnce('"ProcessId","ParentProcessId","Name","CommandLine","WorkingSetSize"')
      .mockResolvedValueOnce('"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine"')
    const tasklistSpy = vi.spyOn(scanner as any, 'executeTasklistCsv').mockResolvedValue(TASKLIST_CSV_SAMPLE)

    const result = await scanner.scan({ portSnapshot: [] })

    expect(result.success).toBe(true)
    expect(result.data).toHaveLength(3)
    expect(psSpy).toHaveBeenCalledTimes(2)
    expect(tasklistSpy).toHaveBeenCalledTimes(1)
    expect(scanner.getRawProcessEnumerationSnapshot()).toMatchObject({
      source: 'tasklist',
      processCount: 3
    })
  })

  it('does not let an in-flight raw enumeration repopulate scanner state after cleanup', async () => {
    scanner.setScanMode('all')
    scanner.setDeepRowFields(false)
    let resolveCim!: (stdout: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementationOnce(() => new Promise(resolve => {
      resolveCim = resolve
    }))

    const pendingScan = scanner.scan({ portSnapshot: [] })
    scanner.cleanup()
    resolveCim(CIM_CSV_SAMPLE_1)

    await expect(pendingScan).resolves.toMatchObject({ success: false })
    expect((scanner as any).processes.size).toBe(0)
    expect((scanner as any).inventoryProcesses.size).toBe(0)
    expect((scanner as any).rawProcessSnapshotCache).toBeNull()
    expect((scanner as any).lastSuccessfulRawProcessSnapshot).toBeNull()
  })

  it('keeps raw-process snapshot reuse off by default', async () => {
    scanner.setDeepRowFields(false)
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    scanner.setScanMode('all')
    await scanner.scan()
    scanner.setScanMode('dev')
    await scanner.scan()
    const labels = spy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)

    expect(labels.filter(label => label === 'get-raw-processes')).toHaveLength(2)
  })

  it('samples CPU for non-dev PIDs so they get a real CPU% on the second sample (fix for dev-only sampling)', async () => {
    scanner.setScanMode('all')
    const spy = vi.spyOn(scanner as any, 'executePowerShell')
    spy.mockResolvedValueOnce(CIM_CSV_SAMPLE_1) // owner pass uses same gateway; route below

    // First scan (cold start): every PID cpu=0.
    spy.mockReset()
    spy.mockResolvedValue(CIM_CSV_SAMPLE_1)
    const first = await scanner.scan()
    const firstChrome = first.data!.find(p => p.name === 'chrome.exe')
    expect(firstChrome?.cpu).toBe(0)
    expect(scanner.getBasicRelationship(firstChrome!.pid)?.self.unavailableFields).toContain('cpuPercent')
    expect(scanner.getProcessHistory({
      pid: firstChrome!.pid,
      processStartedAt: firstChrome!.startTimeReal!
    })).toMatchObject({ available: false, cpuHistory: [] })

    // Second scan: CPU delta computed for the non-dev chrome.exe too.
    ;(scanner as any).lastCpuSampleTime -= 1_000
    spy.mockResolvedValue(CIM_CSV_SAMPLE_2)
    const second = await scanner.scan()
    const chrome = second.data!.find(p => p.name === 'chrome.exe')
    expect(chrome).toBeDefined()
    expect(chrome!.cpu).toBeGreaterThan(0)
    expect(scanner.getBasicRelationship(chrome!.pid)?.self.unavailableFields).not.toContain('cpuPercent')
    expect(scanner.getProcessHistory({
      pid: chrome!.pid,
      processStartedAt: chrome!.startTimeReal!
    })).toMatchObject({ available: true, cpuHistory: [chrome!.cpu] })
  })
})

describe('SystemProcessScanner F2 — deep row fields', () => {
  let scanner: SystemProcessScanner

  beforeEach(() => {
    vi.clearAllMocks()
    scanner = makeScanner().scanner
  })

  afterEach(() => {
    scanner.stopAutoRefresh()
    vi.restoreAllMocks()
  })

  it('parses thread/handle/priority/startTimeReal from the extended CIM Select', () => {
    const rows = (scanner as any).parseCimProcessCsv(CIM_CSV_SAMPLE_1) as Array<Record<string, unknown>>
    const node = rows.find(r => r.name === 'node.exe')!
    expect(node.threadCount).toBe(18)
    expect(node.handleCount).toBe(410)
    expect(node.priority).toBe(8)
    expect(typeof node.startTimeReal).toBe('number')
    // The production Select now emits an invariant ISO-8601 UTC string (.ToString('o')); Date.parse of
    // that string is locale-independent. 2026-06-02T15:30:00.123Z -> deterministic epoch (incl. ms).
    expect(node.startTimeReal).toBe(Date.parse('2026-06-02T15:30:00.1234560Z'))
  })

  it('leaves deep fields undefined when the fallback CSV lacks them (unavailable, not 0)', () => {
    const fallback = (scanner as any).parseFallbackProcessCsv([
      '"Id","ProcessName","Path","WorkingSet64","CPU"',
      '"4242","node","C:\\nodejs\\node.exe","268435456","12.5"'
    ].join('\n')) as Array<Record<string, unknown>>
    expect(fallback[0].commandLine).toBe('C:\\nodejs\\node.exe')
    expect(fallback[0].threadCount).toBeUndefined()
    expect(fallback[0].handleCount).toBeUndefined()
    expect(fallback[0].startTimeReal).toBeUndefined()
  })

  it('uses the fallback OS start time and never inherits identity across same-name PID reuse', async () => {
    let fallbackStartedAt = '2026-06-02T15:30:00.1234560Z'
    let forceFallback = false
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      if (options?.label === 'get-raw-processes') {
        if (forceFallback) throw new Error('CIM temporarily unavailable')
        return CIM_CSV_SAMPLE_1
      }
      if (options?.label === 'get-raw-processes-fallback') {
        return [
          '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"',
          `"4242","node","C:\\nodejs\\node.exe","268435456","13.0","C:\\nodejs\\node.exe","${fallbackStartedAt}"`
        ].join('\n')
      }
      return OWNER_CSV_SAMPLE
    })

    const full = await scanner.scan()
    const fullNode = full.data!.find(process => process.pid === 4242)
    expect(fullNode).toMatchObject({ threadCount: 18, handleCount: 410, priority: 8 })
    expect(fullNode?.startTimeReal).toBe(Date.parse('2026-06-02T15:30:00.1234560Z'))

    forceFallback = true
    const degraded = await scanner.scan()
    expect(degraded.data!.find(process => process.pid === 4242)).toMatchObject({
      threadCount: 18,
      handleCount: 410,
      priority: 8,
      startTimeReal: Date.parse('2026-06-02T15:30:00.1234560Z')
    })
    expect(scanner.getCachedInventorySnapshot().find(process => process.pid === 4242)).toMatchObject({
      startTime: Date.parse('2026-06-02T15:30:00.1234560Z'),
      startTimeReal: Date.parse('2026-06-02T15:30:00.1234560Z')
    })

    fallbackStartedAt = '2026-06-02T15:31:00.1234560Z'
    const reused = await scanner.scan()
    const reusedPid = reused.data!.find(process => process.pid === 4242)
    const reusedStartedAt = Date.parse(fallbackStartedAt)
    expect(reusedPid?.name).toBe('node.exe')
    expect(reusedPid?.threadCount).toBeUndefined()
    expect(reusedPid?.handleCount).toBeUndefined()
    expect(reusedPid?.priority).toBeUndefined()
    expect(reusedPid?.startTimeReal).toBe(reusedStartedAt)
    expect(scanner.getCachedInventorySnapshot().find(process => process.pid === 4242)).toMatchObject({
      startTime: reusedStartedAt,
      startTimeReal: reusedStartedAt
    })
  })

  it('does not expose a cold fallback first-seen timestamp as exact process identity', async () => {
    const executePowerShell = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      if (options?.label === 'get-raw-processes') throw new Error('CIM unavailable')
      if (options?.label === 'get-raw-processes-fallback') return GET_PROCESS_CSV_SAMPLE
      return OWNER_CSV_SAMPLE
    })

    const result = await scanner.scan()

    expect(result.success).toBe(true)
    expect(result.data!.find(process => process.pid === 4242)?.startTime).toEqual(expect.any(Number))
    expect(scanner.getCachedInventorySnapshot()).toEqual([])
    const callsAfterSuccessfulScan = executePowerShell.mock.calls.length
    await expect(scanner.getInventorySnapshot()).resolves.toEqual([])
    expect(executePowerShell).toHaveBeenCalledTimes(callsAfterSuccessfulScan)
  })

  it('keeps exact generation identity on the row and inventory when optional deep fields are disabled', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)

    const result = await scanner.scan()
    const exactStartedAt = Date.parse('2026-06-02T15:30:00.1234560Z')

    expect(result.data!.find(process => process.pid === 4242)?.startTimeReal).toBe(exactStartedAt)
    expect(scanner.getCachedInventorySnapshot().find(process => process.pid === 4242)).toMatchObject({
      startTime: exactStartedAt,
      startTimeReal: exactStartedAt
    })
  })

  it('preserves raw generation on exact-PID cache misses without substituting first-seen time', async () => {
    const observedAt = Date.parse('2026-10-23T08:00:00.000Z')
    vi.spyOn(Date, 'now').mockReturnValue(observedAt)
    scanner.setDeepRowFields(false)
    const gateway = scanner as unknown as { executePowerShell: (...args: unknown[]) => Promise<string> }
    const executePowerShell = vi.spyOn(gateway, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    await scanner.scan({ portSnapshot: [] })

    const cached = scanner.getBasicInfo(4242)
    expect(cached).not.toBeNull()
    const callsAfterScan = executePowerShell.mock.calls.length
    await expect(scanner.lookupProcessByPid(4242)).resolves.toBe(cached)
    expect(executePowerShell).toHaveBeenCalledTimes(callsAfterScan)

    expect(scanner.getBasicInfo(5310)).toBeNull()
    const exact = await scanner.lookupProcessByPid(5310)
    expect(exact?.startTimeReal).toBe(Date.parse('2026-06-02T15:05:00.0000000Z'))
    expect(exact?.startTime).toBe(observedAt)

    executePowerShell.mockResolvedValue(CIM_CSV_SAMPLE_1.replace('2026-06-02T15:05:00.0000000Z', ''))
    const unknown = await scanner.lookupProcessByPid(5310)
    expect(unknown?.startTimeReal).toBeUndefined()
    expect(unknown?.startTime).toBe(observedAt)
  })

  it.each([
    { label: 'reported zero working set', workingSet: '0', memoryAvailable: true },
    { label: 'missing working set', workingSet: '', memoryAvailable: false }
  ])('preserves measurement availability on an exact-PID cache miss: $label', async ({ workingSet, memoryAvailable }) => {
    scanner.setDeepRowFields(false)
    const csv = CIM_CSV_SAMPLE_1.replace('"536870912","800000000","2200000000"', `"${workingSet}","",""`)
    const gateway = scanner as unknown as { executePowerShell: (...args: unknown[]) => Promise<string> }
    vi.spyOn(gateway, 'executePowerShell').mockResolvedValue(csv)

    expect(scanner.getBasicInfo(5310)).toBeNull()
    await expect(scanner.lookupProcessByPid(5310)).resolves.toMatchObject({
      pid: 5310,
      cpu: 0,
      memory: 0,
      measurementAvailability: { cpu: false, memory: memoryAvailable }
    })
  })

  it('does not treat Get-Process CPU seconds as an instantaneous CPU percent', () => {
    const fallback = (scanner as any).parseFallbackProcessCsv([
      '"Id","ProcessName","Path","WorkingSet64","CPU"',
      '"4242","node","C:\\nodejs\\node.exe","268435456","12.5"'
    ].join('\n')) as Array<Record<string, unknown>>

    expect(fallback[0].cpuPercent).toBe(0)
  })

  it('derives fallback CPU percent from Get-Process cumulative CPU deltas on later samples', () => {
    const numCores = os.cpus().length

    const first = (scanner as any).parseFallbackProcessCsv([
      '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"',
      '"4242","node","C:\\nodejs\\node.exe","268435456","12.5","C:\\nodejs\\node.exe","2026-06-02T15:30:00.1234560Z"'
    ].join('\n')) as Array<Record<string, unknown>>
    expect(first[0].cpuPercent).toBe(0)

    // CPU delta elapsed time is monotonic; simulate a five-second interval without touching Date.now.
    ;(scanner as any).lastCpuSampleTime -= 5000

    const second = (scanner as any).parseFallbackProcessCsv([
      '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"',
      '"4242","node","C:\\nodejs\\node.exe","268435456","13.0","C:\\nodejs\\node.exe","2026-06-02T15:30:00.1234560Z"'
    ].join('\n')) as Array<Record<string, unknown>>
    const expectedCpu = Math.max(0, Math.round((0.5 / 5 / numCores) * 100 * 10) / 10)

    expect(second[0].cpuPercent).toBe(expectedCpu)
  })

  describe.each(['cim', 'get-process'] as const)('CPU counter validity (%s)', provider => {
    const startedAt = '2026-06-02T15:30:00.1234560Z'
    const generation = Date.parse(startedAt)
    let counter: string
    let userCounter: string
    let currentStartedAt: string
    let cpuState: {
      lastCpuSampleTime: number
      previousCpuTimes: Map<number, number>
      cpuSampledGenerations: Set<string>
    }

    beforeEach(() => {
      counter = ''
      userCounter = '0'
      currentStartedAt = startedAt
      cpuState = scanner as unknown as typeof cpuState
      scanner.setDeepRowFields(false)
      vi.spyOn(scanner as unknown as {
        executePowerShell(command: string, options?: { label?: string }): Promise<string>
      }, 'executePowerShell').mockImplementation(async (_command, options) => {
        if (options?.label === 'get-owner-map') return OWNER_CSV_SAMPLE
        if (provider === 'get-process') {
          if (options?.label === 'get-raw-processes') throw new Error('CIM unavailable')
          return [
            '"Id","ProcessName","Path","WorkingSet64","CPU","CommandLine","StartTime"',
            `"4242","node","C:/node.exe","268435456","${counter}","node server.js","${currentStartedAt}"`
          ].join('\n')
        }
        return [
          CIM_CSV_SAMPLE_1.split('\n')[0],
          `"4242","880","node.exe","node server.js","268435456","${counter}","${userCounter}","18","410","8","${currentStartedAt}"`
        ].join('\n')
      })
    })

    async function sampleCpu(value: string, startTime = startedAt, userTime = '0'): Promise<void> {
      counter = value
      userCounter = userTime
      currentStartedAt = startTime
      cpuState.lastCpuSampleTime -= 1000
      const result = await scanner.scan()
      expect(result.success).toBe(true)
      expect(result.data?.some(process => process.pid === 4242)).toBe(true)
    }

    it.each(['', ' ', 'not-a-counter', 'Infinity', '-1', '1seconds'])(
      'keeps missing or invalid CPU counters %j unavailable across two samples', async value => {
        await sampleCpu(value)
        await sampleCpu(value)

        expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
        expect(cpuState.previousCpuTimes.has(4242)).toBe(false)
        expect(cpuState.cpuSampledGenerations.has(`4242:${generation}`)).toBe(false)
      }
    )

    it('keeps genuine CPU counter zero available after two observed samples', async () => {
      await sampleCpu('0')
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
      await sampleCpu('0')

      expect(scanner.getBasicRelationship(4242)?.self.cpu).toBe(0)
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).not.toContain('cpuPercent')
      expect(cpuState.previousCpuTimes.get(4242)).toBe(0)
    })

    it.each(['', 'not-a-counter'])(
      'revokes CPU availability and restarts cold after a counter gap %j', async missingCounter => {
        await sampleCpu('100000000')
        await sampleCpu('200000000')
        expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).not.toContain('cpuPercent')

        await sampleCpu(missingCounter)
        expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
        expect(cpuState.previousCpuTimes.has(4242)).toBe(false)

        await sampleCpu('300000000')
        expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
        await sampleCpu('400000000')
        expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).not.toContain('cpuPercent')
      }
    )

    it('does not carry CPU sampling qualification across PID generation reuse', async () => {
      await sampleCpu('0')
      await sampleCpu('0')
      expect(cpuState.cpuSampledGenerations.has(`4242:${generation}`)).toBe(true)

      const replacementStartedAt = '2026-06-02T15:31:00.1234560Z'
      await sampleCpu('0', replacementStartedAt)
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
      expect(cpuState.cpuSampledGenerations.has(`4242:${generation}`)).toBe(false)

      await sampleCpu('0', replacementStartedAt)
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).not.toContain('cpuPercent')
    })

    it('starts CPU sampling cold when a previously unknown PID generation becomes exact', async () => {
      await sampleCpu('0', '')
      await sampleCpu('0', '')
      await sampleCpu('0')
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
      await sampleCpu('0')
      expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).not.toContain('cpuPercent')
    })

    if (provider === 'cim') {
      it.each(['', 'not-a-counter', 'Infinity', '-1'])(
        'requires a readable CIM user CPU counter as well as kernel counter %j', async value => {
          await sampleCpu('0', startedAt, value)
          await sampleCpu('0', startedAt, value)

          expect(scanner.getBasicRelationship(4242)?.self.unavailableFields).toContain('cpuPercent')
          expect(cpuState.previousCpuTimes.has(4242)).toBe(false)
        }
      )
    }
  })

  it('breaks CPU sample continuity when tasklist cannot provide CPU counters', () => {
    const cpuState = scanner as unknown as {
      parseCimProcessCsv(csv: string): unknown
      parseTasklistProcessCsv(csv: string): unknown
      lastCpuSampleTime: number
      previousCpuTimes: Map<number, number>
      cpuSampledGenerations: Set<string>
    }
    const key = `4242:${Date.parse('2026-06-02T15:30:00.1234560Z')}`
    cpuState.parseCimProcessCsv(CIM_CSV_SAMPLE_1)
    cpuState.lastCpuSampleTime -= 1000
    cpuState.parseCimProcessCsv(CIM_CSV_SAMPLE_2)
    expect(cpuState.cpuSampledGenerations.has(key)).toBe(true)

    cpuState.parseTasklistProcessCsv(TASKLIST_CSV_SAMPLE)
    expect(cpuState.cpuSampledGenerations.size).toBe(0)
    expect(cpuState.previousCpuTimes.size).toBe(0)
    cpuState.lastCpuSampleTime -= 1000
    cpuState.parseCimProcessCsv(CIM_CSV_SAMPLE_1)
    expect(cpuState.cpuSampledGenerations.has(key)).toBe(false)
  })

  it('parses the batched owner CSV into a PID -> domain\\user map', () => {
    const map = scanner.parseOwnerCsv(OWNER_CSV_SAMPLE)
    expect(map.get(4242)).toBe('DESKTOP-DEV\\alice')
    expect(map.get(5310)).toBe('DESKTOP-DEV\\alice')
    expect(map.size).toBe(3)
  })

  it('attaches userName via the batched owner pass during scan', async () => {
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      return options?.label === 'get-owner-map' ? OWNER_CSV_SAMPLE : CIM_CSV_SAMPLE_1
    })
    const first = await scanner.scan()
    expect(first.data!.find(p => p.name === 'node.exe')?.userName).toBeUndefined()
    const result = await scanner.scan()
    const node = result.data!.find(p => p.name === 'node.exe')
    expect(node?.userName).toBe('DESKTOP-DEV\\alice')
    expect(node?.elevatedFieldsAvailable).toBe(true)
    const ownerCall = spy.mock.calls.find(call => (call[1] as { label?: string } | undefined)?.label === 'get-owner-map')
    const ownerScript = String(ownerCall?.[0] ?? '')
    expect(ownerScript).toContain('Get-CimInstance Win32_Process -Filter "ProcessId=4242"')
    expect(ownerScript).not.toContain('ProcessId=5310')
  })

  it.runIf(process.platform === 'win32')('defers owner enrichment without blocking inventory or spending PID cooldown', async () => {
    const owner = vi.fn(async () => OWNER_CSV_SAMPLE)
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) =>
      (args[1] as { label?: string })?.label === 'get-owner-map' ? owner() : CIM_CSV_SAMPLE_1)
    const release = await windowsSupplementalProbeLane.acquire()
    try {
      const result = await scanner.scan()
      expect(result.success).toBe(true)
      expect(result.data!.find(p => p.name === 'node.exe')?.userName).toBeUndefined()
      expect(owner).not.toHaveBeenCalled()
    } finally {
      release()
    }
    await scanner.scan()
    await (scanner as any).ownerMapRefreshInFlight
    expect(owner).toHaveBeenCalledTimes(1)
    expect((await scanner.scan()).data!.find(p => p.name === 'node.exe')?.userName).toBe('DESKTOP-DEV\\alice')
  })

  it('resolves uncached owners in bounded batches instead of timing out on the full displayed set', async () => {
    const ownerScripts: string[] = []
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const script = String(args[0] ?? '')
      const options = args[1] as { label?: string } | undefined
      if (options?.label !== 'get-owner-map') return makeDevProcessCsv(8)
      ownerScripts.push(script)
      const pids = [...script.matchAll(/ProcessId=(\d+)/g)].map(match => Number(match[1]))
      return [
        '"ProcessId","User","Domain"',
        ...pids.map(pid => `"${pid}","alice","DESKTOP-DEV"`),
      ].join('\n')
    })

    await scanner.scan()
    await (scanner as any).ownerMapRefreshInFlight
    await scanner.scan()
    await (scanner as any).ownerMapRefreshInFlight
    const result = await scanner.scan()

    expect(ownerScripts).toHaveLength(2)
    expect(ownerScripts[0].match(/ProcessId=/g)).toHaveLength(6)
    expect(ownerScripts[1].match(/ProcessId=/g)).toHaveLength(2)
    expect(result.data).toHaveLength(8)
    expect(result.data?.every(process => process.userName === 'DESKTOP-DEV\\alice')).toBe(true)
  })

  it('U9: a timed-out owner-map reuses the cached mapping rather than blanking the user column', async () => {
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      return options?.label === 'get-owner-map' ? OWNER_CSV_SAMPLE : CIM_CSV_SAMPLE_1
    })
    await scanner.scan()
    const cached = await scanner.scan()
    expect(cached.data!.find(p => p.name === 'node.exe')?.userName).toBe('DESKTOP-DEV\\alice')

    // Second scan: CIM ok, but the owner pass TIMES OUT (rejects). The cached owner must be reused.
    spy.mockReset()
    spy.mockImplementation(async (..._args: unknown[]) => {
      const options = _args[1] as { label?: string } | undefined
      if (options?.label === 'get-owner-map') {
        throw new Error('PowerShell timed out after 20000ms')
      }
      return CIM_CSV_SAMPLE_1
    })
    const second = await scanner.scan()
    const node = second.data!.find(p => p.name === 'node.exe')
    // owner pass failed this round, but the last-known cache still supplies the owner (not blanked).
    expect(node?.userName).toBe('DESKTOP-DEV\\alice')
    await Promise.resolve()
    const ownerCallsAfterFailure = spy.mock.calls.filter(call => (call[1] as { label?: string } | undefined)?.label === 'get-owner-map').length
    await scanner.scan()
    expect(spy.mock.calls.filter(call => (call[1] as { label?: string } | undefined)?.label === 'get-owner-map')).toHaveLength(ownerCallsAfterFailure)
  })

  it('U9: a FIRST-EVER owner-map timeout (no cache) yields an undefined owner (honest, not fabricated)', async () => {
    const spy = vi.spyOn(scanner as any, 'executePowerShell')
    // CIM ok, owner pass times out on the very first scan -> nothing was ever cached.
    spy.mockImplementation(async (..._args: unknown[]) => {
      const options = _args[1] as { label?: string } | undefined
      if (options?.label === 'get-owner-map') {
        throw new Error('PowerShell timed out after 20000ms')
      }
      return CIM_CSV_SAMPLE_1
    })
    const result = await scanner.scan()
    const node = result.data!.find(p => p.name === 'node.exe')
    // never resolved -> undefined, NOT a fabricated owner string.
    expect(node?.userName).toBeUndefined()
  })

  it('returns the process snapshot without waiting for an unresolved owner-map refresh', async () => {
    let resolveOwner!: (value: string) => void
    const pendingOwner = new Promise<string>(resolve => { resolveOwner = resolve })
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (...args: unknown[]) => {
      const options = args[1] as { label?: string } | undefined
      return options?.label === 'get-owner-map' ? pendingOwner : CIM_CSV_SAMPLE_1
    })

    const result = await scanner.scan()

    expect(result.success).toBe(true)
    expect(result.data!.find(p => p.name === 'node.exe')?.userName).toBeUndefined()
    expect((scanner as any).ownerMapRefreshInFlight).toBeTruthy()
    resolveOwner(OWNER_CSV_SAMPLE)
    await (scanner as any).ownerMapRefreshInFlight
  })

  it('does not reuse or apply owner data across an unknown or reused PID generation', async () => {
    ;(scanner as any).ownerMapCache.set(4242, {
      name: 'node.exe',
      startTimeReal: 100,
      userName: 'DESKTOP-DEV\\old-owner'
    })
    const unknownGeneration: Array<{
      pid: number
      name: string
      startTimeReal?: number
      userName?: string
    }> = [{ pid: 4242, name: 'node.exe', startTimeReal: undefined }]
    ;(scanner as any).applyCachedOwnerMap(unknownGeneration)
    expect(unknownGeneration[0].userName).toBeUndefined()

    ;(scanner as any).processes = new Map([[4242, {
      pid: 4242,
      name: 'node.exe',
      command: '',
      cpu: 0,
      memory: 0,
      status: 'running',
      startTime: 200,
      startTimeReal: 200,
      type: 'node'
    }]])
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(OWNER_CSV_SAMPLE)
    await (scanner as any).refreshOwnerMap([{
      pid: 4242,
      name: 'node.exe',
      startTimeReal: 100
    }])

    expect((scanner as any).processes.get(4242).userName).toBeUndefined()
  })

  it('skips the slow owner-map pass for large all-process scans and leaves never-seen owners unavailable', async () => {
    scanner.setScanMode('all')
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(makeLargeProcessCsv(350))
    const result = await scanner.scan()
    const labels = spy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)

    expect(result.success).toBe(true)
    expect(result.data!.length).toBeGreaterThan(300)
    expect(labels).not.toContain('get-owner-map')
    expect(result.data!.find(p => p.pid === 10_000)?.userName).toBeUndefined()
  })

  it('still runs owner-map for the bounded displayed dev subset when the raw host process list is large', async () => {
    const spy = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(async (..._args: unknown[]) => {
      const options = _args[1] as { label?: string } | undefined
      if (options?.label === 'get-owner-map') return OWNER_CSV_SAMPLE
      return makeLargeProcessCsv(350)
    })
    const first = await scanner.scan()
    const result = await scanner.scan()
    const labels = spy.mock.calls.map(call => (call[1] as { label?: string } | undefined)?.label)

    expect(result.success).toBe(true)
    expect(first.data!.length).toBe(1)
    expect(result.data!.length).toBe(1)
    expect(labels).toContain('get-owner-map')
    expect(result.data![0].name).toBe('node.exe')
    expect(result.data![0].userName).toBe('DESKTOP-DEV\\alice')
  })

  it('omits deep fields when deepRowFields is disabled', async () => {
    scanner.setDeepRowFields(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    const result = await scanner.scan()
    const node = result.data!.find(p => p.name === 'node.exe')
    expect(node?.threadCount).toBeUndefined()
    expect(node?.handleCount).toBeUndefined()
    expect(node?.startTimeReal).toBe(Date.parse('2026-06-02T15:30:00.1234560Z'))
  })

  it('parses the invariant ISO CreationDate the production Select emits, and keeps DMTF as a defensive fallback', () => {
    // Primary production path: the Select projects CreationDate as .ToUniversalTime().ToString('o'),
    // an invariant ISO-8601 UTC string. Date.parse of ISO is locale-independent -> stable epoch.
    expect(scanner.parseCimDate('2026-06-02T07:30:00.0000000Z')).toBe(Date.parse('2026-06-02T07:30:00.0000000Z'))
    expect(scanner.parseCimDate('2026-06-02T15:30:00Z')).toBe(Date.parse('2026-06-02T15:30:00Z'))
    // DMTF retained only as a defensive fallback for any caller still supplying a raw DMTF date.
    expect(scanner.parseCimDate('20260602153000.000000+480')).toBe(Date.UTC(2026, 5, 2, 15, 30, 0))
    expect(scanner.parseCimDate('')).toBeUndefined()
    expect(scanner.parseCimDate(undefined)).toBeUndefined()
  })

  it('REGRESSION idx06: locale-invariant start time — the ISO("o") UTC string parses to the same epoch regardless of host locale, instead of the swapped/NaN result the locale .NET DateTime gave', () => {
    // What ConvertTo-Csv used to emit (locale .NET DateTime) and why it was wrong:
    //  - de-DE "02.06.2026 15:30:00" was misread by Date.parse as Feb 6 (day/month swap) on many hosts.
    //  - en-US "6/2/2026 3:30:00 PM" parsed as local time (TZ-dependent), not a stable invariant epoch.
    // These two strings are exactly the inputs the OLD bare `CreationDate` Select produced and the
    // DMTF regex could not match. We assert the NEW production format (ISO 'o' UTC) is stable instead.
    const isoUtc = '2026-06-02T07:30:00.0000000Z' // UTC equivalent of local 15:30 at +08:00
    const epoch = scanner.parseCimDate(isoUtc)
    expect(epoch).toBe(Date.UTC(2026, 5, 2, 7, 30, 0))
    // The same instant is locale-invariant: parsing the same ISO string never swaps day/month.
    expect(scanner.parseCimDate('2026-06-02T07:30:00.0000000Z')).toBe(epoch)
    // The two locale strings the fix eliminates are NOT reliably parseable as June 2 — documenting the
    // bug the projection change avoids (one yields NaN -> undefined, the other a wrong/locale-dependent
    // value). The production path no longer emits these, so startTimeReal is now stable.
    const deDe = scanner.parseCimDate('02.06.2026 15:30:00')
    const wrongJune2Utc = Date.UTC(2026, 5, 2, 15, 30, 0)
    expect(deDe).not.toBe(wrongJune2Utc) // never the correct June-2 epoch (NaN->undefined or Feb 6)
  })
})

describe('SystemProcessScanner F2 — unified VM + per-proc rates', () => {
  let scanner: SystemProcessScanner

  beforeEach(() => {
    vi.clearAllMocks()
    scanner = makeScanner().scanner
  })

  afterEach(() => {
    scanner.stopAutoRefresh()
    vi.restoreAllMocks()
  })

  it('exposes a Card/List parity unified VM with the same field set', async () => {
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    await scanner.scan()
    const vms = await scanner.getUnifiedViewModels()
    expect(vms.length).toBeGreaterThan(0)
    const expectedKeys = [
      'pid', 'name', 'command', 'cpu', 'memory', 'status', 'type', 'isDev', 'deepLoaded'
    ]
    for (const key of expectedKeys) {
      expect(vms[0]).toHaveProperty(key)
    }
  })

  it('keeps per-proc rate fields undefined when perProcDiskNetGpu is OFF (unavailable, not 0)', async () => {
    scanner.setPerProcRates(false)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    const getProcessDeepDetail = vi.spyOn(scanner, 'getProcessDeepDetail').mockResolvedValue(DEEP_DETAIL_STUB as any)
    await scanner.scan()
    const rows = await scanner.loadDeepUnified([4242])
    expect(rows[0].diskReadRate).toBeUndefined()
    expect(rows[0].netRate).toBeUndefined()
    expect(rows[0].gpuPercent).toBeUndefined()
    expect(rows[0].deepLoaded).toBe(true)
    expect(getProcessDeepDetail).not.toHaveBeenCalled()
    // Regression guard: no provider attached + flag OFF -> no degraded families recorded.
    expect(scanner.getRateDegraded()).toEqual([])
  })

  it('populates real disk/gpu rates from the resident PDH session when the flag is ON', async () => {
    scanner.setScanMode('all')
    scanner.setPerProcRates(true)
    scanner.setRateProvider(makeRateProvider(REAL_RATE_BLOCK))
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    vi.spyOn(scanner, 'getProcessDeepDetail').mockResolvedValue(DEEP_DETAIL_STUB as any)
    await scanner.scan()
    const rows = await scanner.loadDeepUnified([4242, 5310])
    const node = rows.find(r => r.pid === 4242)!
    const chrome = rows.find(r => r.pid === 5310)!
    // Sampled counter values surface verbatim; GPU summed across engine instances (12 + 3 = 15).
    expect(node.diskReadRate).toBe(1048576)
    expect(node.diskWriteRate).toBe(524288)
    expect(node.gpuPercent).toBe(15)
    expect(chrome.diskReadRate).toBe(2097152)
    // chrome has no GPU engine instance in the sample -> undefined, NOT fabricated 0.
    expect(chrome.gpuPercent).toBeUndefined()
    // netRate is honestly unavailable (no native per-process counter) -> degraded includes 'network'.
    expect(node.netRate).toBeUndefined()
    expect(scanner.getRateDegraded()).toContain('network')
    expect(scanner.getRateDegraded()).not.toContain('disk')
    expect(scanner.getRateDegraded()).not.toContain('gpu')
  })

  it('marks gpu degraded + leaves gpuPercent undefined when the host has no GPU counter (no fabricated 0)', async () => {
    scanner.setPerProcRates(true)
    scanner.setRateProvider(makeRateProvider(REAL_RATE_BLOCK_NO_GPU))
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    vi.spyOn(scanner, 'getProcessDeepDetail').mockResolvedValue(DEEP_DETAIL_STUB as any)
    await scanner.scan()
    const rows = await scanner.loadDeepUnified([4242])
    expect(rows[0].diskReadRate).toBe(1048576)
    expect(rows[0].gpuPercent).toBeUndefined()
    expect(scanner.getRateDegraded()).toEqual(expect.arrayContaining(['gpu', 'network']))
    expect(scanner.getRateDegraded()).not.toContain('disk')
  })

  it('populates per-proc rates via the live get-unified path too (not only on-demand load-deep)', async () => {
    scanner.setScanMode('all')
    scanner.setPerProcRates(true)
    scanner.setRateProvider(makeRateProvider(REAL_RATE_BLOCK))
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    await scanner.scan()
    // getUnifiedViewModels is the live process:get-unified path — rates must survive end to end here.
    const vms = await scanner.getUnifiedViewModels()
    const node = vms.find(v => v.pid === 4242)!
    expect(node.diskReadRate).toBe(1048576)
    expect(node.gpuPercent).toBe(15)
    // honest "unavailable" for the family with no native counter.
    expect(node.netRate).toBeUndefined()
    expect(scanner.getRateDegraded()).toContain('network')
  })

  it('only samples the bounded/visible PID set (rate-limit; no full-process per-PID sampling)', async () => {
    scanner.setScanMode('all')
    scanner.setPerProcRates(true)
    scanner.setMaxRateSamplePids(2)
    const provider = makeRateProvider(REAL_RATE_BLOCK)
    scanner.setRateProvider(provider)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(CIM_CSV_SAMPLE_1)
    vi.spyOn(scanner, 'getProcessDeepDetail').mockResolvedValue(DEEP_DETAIL_STUB as any)
    await scanner.scan()
    // Ask for 3 PIDs but the cap is 2 -> only 2 PIDs are sampled.
    await scanner.loadDeepUnified([4242, 5310, 1480])
    expect(provider.lastWantedSizes.at(-1)).toBe(2)
  })
})

describe('SystemProcessScanner — bounded selected-process probes', () => {
  function prime(scanner: SystemProcessScanner, generation = 1_700_000_000_000): void {
    const process: ProcessInfo = {
      pid: 4242,
      ppid: 4,
      name: 'node.exe',
      command: 'node server.js',
      cpu: 12,
      memory: 256,
      status: 'running',
      startTime: generation,
      startTimeReal: generation,
      type: 'dev-server',
      workingDir: 'C:/project'
    }
    ;(scanner as any).processes.set(process.pid, process)
    ;(scanner as any).inventoryProcesses.set(process.pid, process)
    ;(scanner as any).inventoryInitialized = true
    ;(scanner as any).cpuSampledGenerations.add(`${process.pid}:${generation}`)
  }

  function detailJson(
    generation = 1_700_000_000_000,
    overrides: Record<string, unknown> = {}
  ): string {
    return JSON.stringify({
      pid: 4242,
      name: 'node.exe',
      executablePath: 'C:/node.exe',
      commandLine: 'node server.js',
      workingDirectory: 'C:/project',
      startTime: new Date(generation).toISOString(),
      processStartedAt: generation,
      cimProcessStartedAt: generation,
      userName: 'alice',
      threadCount: 8,
      handleCount: 32,
      memoryRSS: 256 * 1024 * 1024,
      memoryVMS: 512 * 1024 * 1024,
      ioReadBytes: 100,
      ioWriteBytes: 200,
      requiresElevation: false,
      ...overrides
    })
  }

  function createNativeDetailFixture() {
    const gateway = new PowerShellGateway()
    const transport = gateway as unknown as {
      resolvePackagedInventoryHelper(): string | null
      run(script: string): Promise<string>
    }
    const helper = vi.spyOn(transport, 'resolvePackagedInventoryHelper').mockReturnValue('test-helper.exe')
    const run = vi.spyOn(transport, 'run')
    const scanner = new SystemProcessScanner(undefined, gateway)
    prime(scanner)
    return { scanner, run, helper }
  }

  it('publishes one verified native deep row for the exact generation without inventing a working directory', async () => {
    const { scanner, run } = createNativeDetailFixture()
    const generation = 1_700_000_000_000
    const startTime = '2023-11-14T22:13:20.0003460Z'
    const commandLine = 'node "D:\\project\\记录.js" --count=0'
    run.mockResolvedValue(detailJson(generation, {
      startTime, commandLine, services: [], workingDirectory: undefined, handleCount: 0, ioReadBytes: 0
    }))
    const exact = { processStartedAt: generation }
    const [detail, same] = await Promise.all([
      scanner.getProcessDeepDetail(4242, exact),
      scanner.getProcessDeepDetail(4242, exact)
    ])

    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('', expect.objectContaining({ timeoutMs: expect.any(Number) }), expect.objectContaining({
      kind: 'exact-detail', args: ['--process-deep-detail', '4242', String(generation)]
    }))
    expect(same).toEqual(detail)
    expect(detail).toMatchObject({
      pid: 4242, processStartedAt: generation, name: 'node.exe', startTime, commandLine, executablePath: 'C:/node.exe',
      userName: 'alice', workingDirectory: '', services: [], requiresElevation: false,
      memoryRSS: 256, memoryVMS: 512, threadCount: 8, handleCount: 0, ioReadBytes: 0, ioWriteBytes: 200,
      availability: { source: 'native', state: 'partial' }
    })
    expect(detail?.availability.unavailableFields).toEqual([
      'workingDirectory', 'networkConnections', 'loadedModules', 'environmentVariables'
    ])
    await expect(scanner.getProcessDeepDetail(4242, exact)).resolves.toMatchObject({ availability: { source: 'cache' } })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('uses the original PowerShell service attribution if the native row lacks a critical field', async () => {
    const { scanner, run } = createNativeDetailFixture()
    const generation = 1_700_000_000_000
    run.mockResolvedValueOnce(detailJson(generation, {
      workingDirectory: undefined, services: [], userName: '  '
    })).mockResolvedValueOnce(detailJson(generation, {
      workingDirectory: undefined, userName: '', requiresElevation: true, services: [{ name: 'ExampleService' }]
    }))

    await expect(scanner.getProcessDeepDetail(4242, { processStartedAt: generation })).resolves.toMatchObject({
      userName: '', services: [{ name: 'ExampleService' }],
      availability: { source: 'powershell', unavailableReason: 'permission-denied' }
    })
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[1]?.[0]).toContain('Get-CimInstance Win32_Service -Filter "ProcessId=4242"')
  })

  it('turns a known native generation mismatch into the existing typed scanner error without fallback', async () => {
    const { scanner, run } = createNativeDetailFixture()
    const generation = 1_700_000_000_000
    run.mockRejectedValueOnce(new NativeProcessDeepDetailStaleError(generation + 1_000))

    await expect(scanner.getProcessDeepDetail(4242, { processStartedAt: generation })).rejects.toMatchObject({
      code: 'PROCESS_GENERATION_MISMATCH', pid: 4242, expected: generation, actual: generation + 1_000
    })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps a PID-only deep query on PowerShell even if the current inventory has a generation', async () => {
    const { scanner, run, helper } = createNativeDetailFixture()
    run.mockResolvedValue(detailJson())

    await expect(scanner.getProcessDeepDetail(4242)).resolves.toMatchObject({ availability: { source: 'powershell' } })
    expect(helper).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledWith(expect.stringContaining('Get-Process -Id 4242'), expect.any(Object))
  })

  it('marks missing cached process fields unavailable instead of presenting zeros as observations', () => {
    const scanner = makeScanner().scanner
    prime(scanner)

    const relationship = scanner.getBasicRelationship(4242)

    expect(relationship?.self.ppid).toBe(4)
    expect(relationship?.self.unavailableFields).toEqual(expect.arrayContaining(['threadCount', 'handleCount']))
    expect(relationship?.self.unavailableFields).not.toContain('ppid')
  })

  it('resolves an inventory-only system port owner without rescanning or inventing a project', () => {
    const scanner = makeScanner().scanner
    const generation = 1_700_000_000_000
    const systemOwner: ProcessInfo = {
      pid: 7040,
      ppid: 1080,
      name: 'svchost.exe',
      command: 'C:/Windows/System32/svchost.exe -k netsvcs',
      cpu: 0.4,
      memory: 42,
      status: 'running',
      startTime: generation,
      startTimeReal: generation,
      type: 'other',
      workingDir: 'C:/Windows/System32',
      threadCount: 12,
      handleCount: 180
    }
    ;(scanner as any).inventoryProcesses.set(systemOwner.pid, systemOwner)
    ;(scanner as any).inventoryInitialized = true
    ;(scanner as any).cpuSampledGenerations.add(`${systemOwner.pid}:${generation}`)
    const scan = vi.spyOn(scanner, 'scan')

    const relationship = scanner.getBasicRelationship(systemOwner.pid)

    expect(relationship?.self).toMatchObject({
      pid: systemOwner.pid,
      startTimeReal: generation,
      name: 'svchost.exe',
      threadCount: 12,
      handleCount: 180
    })
    expect(relationship?.self.projectId).toBeUndefined()
    expect(scan).not.toHaveBeenCalled()

    ;(scanner as any).inventoryProcesses.set(systemOwner.pid, { ...systemOwner, startTimeReal: undefined })
    expect(scanner.getBasicRelationship(systemOwner.pid)).toBeNull()
  })

  it('does not substitute the executable directory for an unavailable process working directory', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(detailJson(
      1_700_000_000_000,
      { executablePath: 'C:/runtime/bin/node.exe', workingDirectory: undefined }
    ))

    const detail = await scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })

    expect(execute.mock.calls[0][0]).not.toMatch(/\$result\.workingDirectory\s*=/)
    expect(detail?.workingDirectory).toBe('')
    expect(detail?.executablePath).toBe('C:/runtime/bin/node.exe')
    expect(detail?.availability.state).toBe('partial')
    expect(detail?.availability.unavailableFields).toContain('workingDirectory')
  })

  it('single-flights same-generation detail calls at the shared main owner', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    let release!: (value: string) => void
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(() => new Promise(resolve => { release = resolve }))

    const first = scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    const second = scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    release(detailJson())

    const [left, right] = await Promise.all([first, second])
    expect(left).toEqual(right)
    expect(left?.availability.source).toBe('powershell')
  })

  it('does not reuse shared work or cache without an exact process generation', async () => {
    const scanner = makeScanner().scanner
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(detailJson())

    await scanner.getProcessDeepDetail(4242)
    await scanner.getProcessDeepDetail(4242)

    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('verifies an exact OS generation even before the resident inventory is ready', async () => {
    const scanner = makeScanner().scanner
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(detailJson())

    await expect(scanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({
      pid: 4242,
      processStartedAt: 1_700_000_000_000,
      availability: { source: 'powershell' }
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('does not stamp an exact generation onto a generation-less inventory row', async () => {
    const scanner = makeScanner().scanner
    const coldRow: ProcessInfo = {
      pid: 4242,
      ppid: 4,
      name: 'node.exe',
      command: 'node stale.js',
      cpu: 77,
      memory: 512,
      status: 'running',
      startTime: 123,
      type: 'dev-server',
      workingDir: 'D:/stale'
    }
    ;(scanner as any).processes.set(coldRow.pid, coldRow)
    ;(scanner as any).inventoryProcesses.set(coldRow.pid, coldRow)
    ;(scanner as any).inventoryInitialized = true
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(detailJson())

    const detail = await scanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })

    expect(detail?.availability.unavailableFields).toEqual(expect.arrayContaining([
      'cpuPercent', 'ancestorChain', 'children'
    ]))
    expect(detail?.cpuPercent).toBe(0)
    expect((scanner as any).inventoryProcesses.get(4242).startTimeReal).toBeUndefined()
    expect((scanner as any).processes.get(4242).startTimeReal).toBeUndefined()
    expect(scanner.getCachedInventorySnapshot()).toEqual([])
  })

  it('uses the CIM generation when Get-Process cannot read StartTime', async () => {
    const scanner = makeScanner().scanner
    const generation = 1_700_000_000_000
    const systemDetail = JSON.parse(detailJson(generation)) as Record<string, unknown>
    systemDetail.startTime = ''
    systemDetail.processStartedAt = null
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(JSON.stringify(systemDetail))

    await expect(scanner.getProcessDeepDetail(4242)).resolves.toMatchObject({
      pid: 4242,
      processStartedAt: generation,
      availability: {
        source: 'powershell',
        unavailableFields: expect.arrayContaining(['startTime'])
      }
    })
  })

  it('rejects a reused PID when the OS result generation differs from the exact target', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(detailJson(1_700_000_001_000))

    await expect(scanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })).rejects.toMatchObject({
      code: 'PROCESS_GENERATION_MISMATCH',
      expected: 1_700_000_000_000,
      actual: 1_700_000_001_000
    })
  })

  it('rejects mixed Get-Process and CIM records from different PID generations', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const mixed = JSON.parse(detailJson()) as Record<string, unknown>
    mixed.cimProcessStartedAt = 1_700_000_001_000
    vi.spyOn(scanner as any, 'executePowerShell').mockResolvedValue(JSON.stringify(mixed))

    await expect(scanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })).rejects.toMatchObject({
      code: 'PROCESS_GENERATION_MISMATCH',
      expected: 1_700_000_000_000,
      actual: 1_700_000_001_000
    })
  })

  it('keeps a shared probe alive when one renderer consumer cancels', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(() => new Promise(resolve => { release = resolve }))
    const firstController = new AbortController()

    const first = scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000, signal: firstController.signal })
    const second = scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    const firstAssertion = expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    firstController.abort()
    release(detailJson())

    await firstAssertion
    await expect(second).resolves.toMatchObject({ pid: 4242, processStartedAt: 1_700_000_000_000 })
  })

  it('rejects a late result after the same PID changes generation', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    let release!: (value: string) => void
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation(() => new Promise(resolve => { release = resolve }))

    const pending = scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    prime(scanner, 1_700_000_001_000)
    release(detailJson())

    await expect(pending).rejects.toMatchObject({ code: 'PROCESS_GENERATION_MISMATCH' })
  })

  it('uses monotonic failure cooldown and explicit unavailable detail instead of repeated PowerShell work', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockRejectedValue(new Error('provider unavailable'))

    const first = await scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    const second = await scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })

    expect(execute).toHaveBeenCalledTimes(1)
    expect(first?.availability.state).toBe('partial')
    expect(first?.availability.unavailableFields).toContain('executablePath')
    expect(first?.availability.unavailableFields).toEqual(expect.arrayContaining(['ancestorChain', 'children']))
    expect(first?.availability.unavailableFields).not.toContain('cpuPercent')
    expect(first?.requiresElevation).toBe(false)
    expect(first?.availability.unavailableReason).toBe('provider-error')
    expect(second?.availability.source).toBe('snapshot')
  })

  it('never reuses generation-less cached metrics or tree state for an exact unavailable detail', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const stale = { ...(scanner as any).inventoryProcesses.get(4242), startTimeReal: undefined }
    ;(scanner as any).inventoryProcesses.set(4242, stale)
    ;(scanner as any).processes.set(4242, stale)
    vi.spyOn(scanner as any, 'executePowerShell').mockRejectedValue(new Error('provider unavailable'))

    const detail = await scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })

    expect(detail).toMatchObject({
      availability: {
        state: 'unavailable',
        unavailableFields: expect.arrayContaining([
          'cpuPercent', 'memoryRSS', 'ancestorChain', 'children', 'workingDirectory'
        ])
      },
      cpuPercent: 0,
      memoryRSS: 0,
      ancestorChain: [],
      children: []
    })
  })

  it('preserves timeout and permission reasons for deep-detail availability', async () => {
    const timeoutScanner = makeScanner().scanner
    prime(timeoutScanner)
    vi.spyOn(timeoutScanner as any, 'executePowerShell').mockRejectedValue(
      new PowerShellGatewayTimeoutError(1_000, 'process-deep-detail')
    )

    await expect(timeoutScanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({
      availability: {
        unavailableReason: 'timeout',
        retryable: true
      },
      requiresElevation: false
    })

    const permissionScanner = makeScanner().scanner
    prime(permissionScanner)
    const permissionLimited = JSON.parse(detailJson()) as Record<string, unknown>
    permissionLimited.commandLine = ''
    permissionLimited.executablePath = ''
    permissionLimited.userName = ''
    permissionLimited.requiresElevation = true
    vi.spyOn(permissionScanner as any, 'executePowerShell').mockResolvedValue(JSON.stringify(permissionLimited))

    await expect(permissionScanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({
      availability: {
        state: 'partial',
        unavailableReason: 'permission-denied',
        retryable: true
      },
      requiresElevation: true
    })
  })

  it('keeps zero process memory unavailable and exposes targeted service metadata', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    let script = ''
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      script = String(args[0] ?? '')
      return Promise.resolve(detailJson(1_700_000_000_000, {
        memoryRSS: 0,
        memoryVMS: 0,
        services: [{
          name: 'VMAuthdService',
          displayName: 'VMware Authorization Service',
          state: 'Running',
          startMode: 'Auto',
          pathName: 'C:/Program Files/VMware/vmware-authd.exe'
        }]
      }))
    })

    const detail = await scanner.getProcessDeepDetail(4242, {
      processStartedAt: 1_700_000_000_000
    })

    expect(detail).toMatchObject({
      memoryRSS: 0,
      memoryVMS: 0,
      services: [{ name: 'VMAuthdService', state: 'Running', startMode: 'Auto' }]
    })
    expect(detail?.availability.unavailableFields).toEqual(expect.arrayContaining(['memoryRSS', 'memoryVMS']))
    expect(script).toContain('$directProcessFieldRestricted')
    expect(script).toContain('Get-CimInstance Win32_Service -Filter "ProcessId=4242"')
    expect(script).toContain('$services = @(if ($directProcessFieldRestricted)')
  })

  it.skipIf(process.platform !== 'win32')('keeps a single native CIM service as configuration, not runtime fields', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    let script = ''
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      script = String(args[0] ?? '')
      return Promise.resolve(detailJson())
    })
    await scanner.getProcessDeepDetail(4242, { processStartedAt: 1_700_000_000_000 })
    const fallbackScript = script.match(/ {2}\$directProcessFieldRestricted.*?(?= {2}\$result\.threadCount)/s)?.[0]
    expect(fallbackScript).toBeDefined()
    const command = `
$ProgressPreference = 'SilentlyContinue'
$result = @{ commandLine = ''; executablePath = ''; userName = '' }
$w = @{ CommandLine = ''; ExecutablePath = '' }
$p = @{ Path = '' }
$ownerResult = $null
function Get-CimInstance {
  New-CimInstance -ClientOnly -ClassName Win32_Service -Property @{
    Name = 'TestService'; DisplayName = 'Test service'; State = 'Running'; StartMode = 'Auto'
    PathName = '"C:\\Program Files\\Test\\test.exe"'; StartName = 'LocalSystem'
  }
}
${fallbackScript}
$result | ConvertTo-Json -Depth 3 -Compress`
    const stdout = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')
    ], { encoding: 'utf8', windowsHide: true, timeout: 5_000 })
    expect(JSON.parse(stdout.trim())).toMatchObject({
      commandLine: '',
      executablePath: '',
      userName: '',
      services: [{ name: 'TestService', pathName: '"C:\\Program Files\\Test\\test.exe"', startName: 'LocalSystem' }]
    })
  })

  it('distinguishes an unavailable connection probe from a successful empty result', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    vi.spyOn(scanner as any, 'executePowerShell').mockRejectedValue(new PowerShellGatewayTimeoutError(1000, 'process-connections'))

    const result = await scanner.getProcessConnections(4242, { processStartedAt: 1_700_000_000_000 })
    expect(result.connections).toEqual([])
    expect(result.available).toBe(false)
    expect(result.unavailableReason).toBe('timeout')

    const emptyScanner = makeScanner().scanner
    prime(emptyScanner)
    vi.spyOn(emptyScanner as any, 'executePowerShell').mockResolvedValue(JSON.stringify({
      providerOk: true,
      connections: []
    }))
    await expect(emptyScanner.getProcessConnections(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({ available: true, connections: [] })
  })

  it('does not promote explicit provider failures to authoritative empty probe results', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      const options = args[1] as { label: string }
      if (options.label === 'process-connections') {
        return Promise.resolve(JSON.stringify({ providerOk: false, connections: [] }))
      }
      return Promise.resolve(JSON.stringify({
        providerOk: false,
        requiresElevation: false,
        modules: []
      }))
    })

    await expect(scanner.getProcessConnections(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({
      available: false,
      connections: [],
      unavailableReason: 'provider-error'
    })
    await expect(scanner.getLoadedModules(4242, {
      processStartedAt: 1_700_000_000_000
    })).resolves.toMatchObject({
      available: false,
      requiresElevation: false,
      modules: [],
      unavailableReason: 'provider-error'
    })
  })

  it('does not expose the probe process environment as the target environment', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    vi.spyOn(scanner as any, 'executePowerShell')
      .mockRejectedValue(new PowerShellGatewayTimeoutError(1000, 'selected-process-probe'))

    const environment = await scanner.getProcessEnvironment(4242, {
      processStartedAt: 1_700_000_000_000
    })
    const modules = await scanner.getLoadedModules(4242, {
      processStartedAt: 1_700_000_000_000
    })

    expect(environment).toMatchObject({
      available: false,
      requiresElevation: false,
      variables: {},
      source: 'snapshot',
      unavailableReason: 'provider-unsupported',
      retryable: false,
      recommendation: 'inspect-launch-configuration'
    })
    expect(modules).toMatchObject({
      available: false,
      requiresElevation: false,
      unavailableReason: 'timeout'
    })
  })

  it('keeps unsupported environment reads out of PowerShell while module probes remain bounded', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const releases = new Map<string, (value: string) => void>()
    const execute = vi.spyOn(scanner as any, 'executePowerShell').mockImplementation((...args: unknown[]) => {
      const options = args[1] as { label: string }
      return new Promise<string>((resolve) => { releases.set(options.label, resolve) })
    })
    const environment = await scanner.getProcessEnvironment(4242, { processStartedAt: 1_700_000_000_000 })
    const modules = scanner.getLoadedModules(4242, { processStartedAt: 1_700_000_000_000 })

    await vi.waitFor(() => expect(releases.size).toBe(1))
    releases.get('process-modules')!(JSON.stringify({ providerOk: true, modules: [{ name: 'node.exe', path: 'C:/node.exe', sizeKB: 42 }], requiresElevation: false }))

    expect(environment).toMatchObject({
      available: false,
      variables: {},
      source: 'snapshot',
      unavailableReason: 'provider-unsupported',
      retryable: false,
      recommendation: 'inspect-launch-configuration',
      processStartedAt: 1_700_000_000_000
    })
    await expect(modules).resolves.toMatchObject({
      available: true,
      modules: [{ name: 'node.exe', path: 'C:/node.exe', sizeKB: 42 }],
      processStartedAt: 1_700_000_000_000
    })
    expect(execute.mock.calls.filter(call => (call[1] as { label?: string } | undefined)?.label === 'process-environment')).toHaveLength(0)
    expect(execute.mock.calls.filter(call => (call[1] as { label?: string } | undefined)?.label === 'process-modules')).toHaveLength(1)
  })

  it('does not start an OS probe for an already-aborted consumer', async () => {
    const scanner = makeScanner().scanner
    prime(scanner)
    const execute = vi.spyOn(scanner as any, 'executePowerShell')
    const controller = new AbortController()
    controller.abort()

    await expect(scanner.getProcessEnvironment(4242, {
      processStartedAt: 1_700_000_000_000,
      signal: controller.signal
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(execute).not.toHaveBeenCalled()
  })
})
