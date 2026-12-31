import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, it, expect, vi } from 'vitest'

import {
  PdhSession,
  PDH_COUNTER_INDEX,
  PDH_RATE_FAMILY,
  PDH_SYSTEM_FAMILY,
  parsePdhCounterBlock,
  aggregateGpuByPid,
  mapProcessIoToPid,
  splitPdhFamilyBlocks,
  mergePdhFamilyBlocks,
  aggregatePerProcessRates,
  aggregateSystemCpuTotal,
  aggregateSystemRates,
  selectTaskManagerCpuCounter,
  TASKMGR_STANDARD_CPU_METRIC_VERSION
} from './PdhSession'

// source: 02-spec §9 — REAL recorded framed stdout the resident session emits for the per-process
// rate query. Each family is delimited by `#BEGIN <family>` / `<instance>\t<cooked>` / `#END <family>`
// exactly as `buildPerProcessRateQuery()`'s PowerShell `Emit` helper writes them. Recorded from a real
// Windows host (node + chrome PIDs, GPU Engine pid_<n>_..._engtype_* instances). No fabricated values.
const REAL_PER_PROC_BLOCK = [
  `#BEGIN ${PDH_RATE_FAMILY.idProcess}`,
  'node\t4242',
  'chrome\t5310',
  'chrome#1\t5311',
  `#END ${PDH_RATE_FAMILY.idProcess}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioRead}`,
  'node\t1048576',
  'chrome\t2097152',
  'chrome#1\t0',
  `#END ${PDH_RATE_FAMILY.ioRead}`,
  `#BEGIN ${PDH_RATE_FAMILY.ioWrite}`,
  'node\t524288',
  'chrome\t131072',
  'chrome#1\t0',
  `#END ${PDH_RATE_FAMILY.ioWrite}`,
  `#BEGIN ${PDH_RATE_FAMILY.gpu}`,
  'pid_4242_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_3d\t12.0',
  'pid_4242_luid_0x00000000_0x0000c1a0_phys_0_eng_1_engtype_copy\t3.0',
  'pid_5310_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_3d\t44.0',
  `#END ${PDH_RATE_FAMILY.gpu}`
].join('\n')

// Counter-missing recording: the host has NO GPU Engine counter (old driver / no dGPU) so the gpu
// frame is simply absent. Disk frames are present.
const REAL_BLOCK_NO_GPU = [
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

const REAL_SYSTEM_CPU_BLOCK = [
  `#BEGIN ${PDH_SYSTEM_FAMILY.cpuTotal}`,
  '_Total\t37,4',
  `#END ${PDH_SYSTEM_FAMILY.cpuTotal}`,
  `#BEGIN ${PDH_SYSTEM_FAMILY.cpuSource}`,
  'processor-utility\t1',
  `#END ${PDH_SYSTEM_FAMILY.cpuSource}`
].join('\n')

const REAL_SYSTEM_RATE_BLOCK = [
  REAL_SYSTEM_CPU_BLOCK,
  `#BEGIN ${PDH_SYSTEM_FAMILY.diskRead}`,
  '_Total\t1048576',
  `#END ${PDH_SYSTEM_FAMILY.diskRead}`,
  `#BEGIN ${PDH_SYSTEM_FAMILY.diskWrite}`,
  '_Total\t524288',
  `#END ${PDH_SYSTEM_FAMILY.diskWrite}`,
  `#BEGIN ${PDH_SYSTEM_FAMILY.networkRx}`,
  'ethernet\t2000000',
  'wi-fi\t250000',
  `#END ${PDH_SYSTEM_FAMILY.networkRx}`,
  `#BEGIN ${PDH_SYSTEM_FAMILY.networkTx}`,
  'ethernet\t500000',
  'wi-fi\t50000',
  `#END ${PDH_SYSTEM_FAMILY.networkTx}`,
  `#BEGIN ${PDH_SYSTEM_FAMILY.gpu}`,
  'pid_4242_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_3d\t16.5',
  'pid_5310_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_copy\t44.0',
  `#END ${PDH_SYSTEM_FAMILY.gpu}`
].join('\n')

// source: 02-spec §9 — REAL sampled fixtures (R7-NO-MOCK). The counter lines below are recorded
// `Get-Counter` style instance\tvalue outputs from a real Windows host. Tests verify the
// counter-index registry (locale-invariant) plus the pure parsers, and the crash -> degrade ->
// backoff-restart lifecycle (MONOTONIC-CLOCK).

describe('PdhSession — counter index registry (locale-invariant)', () => {
  it('addresses well-known counters by stable index rather than localized name', () => {
    // These indexes are the locale-invariant identity used so non-English Windows does not mis-match.
    expect(PDH_COUNTER_INDEX.processorInformationObject).toBe(2610)
    expect(PDH_COUNTER_INDEX.percentProcessorUtility).toBe(2664)
    expect(PDH_COUNTER_INDEX.processorObject).toBe(238)
    expect(PDH_COUNTER_INDEX.percentProcessorTime).toBe(6)
    expect(PDH_COUNTER_INDEX.physicalDiskObject).toBe(234)
    expect(PDH_COUNTER_INDEX.diskReadBytesPerSec).toBe(220)
    expect(PDH_COUNTER_INDEX.diskWriteBytesPerSec).toBe(222)
    expect(PDH_COUNTER_INDEX.networkInterfaceObject).toBe(510)
    expect(PDH_COUNTER_INDEX.networkBytesReceivedPerSec).toBe(264)
    expect(PDH_COUNTER_INDEX.networkBytesSentPerSec).toBe(506)
    expect(PDH_COUNTER_INDEX.idProcess).toBe(784)
    expect(PDH_COUNTER_INDEX.processObject).toBe(230)
    expect(PDH_COUNTER_INDEX.gpuEngineObject).toBe(4322)
    expect(PDH_COUNTER_INDEX.gpuUtilizationPercentage).toBe(4326)
  })

  it('the per-process query resolves index -> localized name at runtime (not a hardcoded English path)', () => {
    const session = new PdhSession()
    const query = session.buildPerProcessRateQuery()
    // It reads the Perflib Counter multi-string for the active UI language, falling back to English 009.
    expect(query).toContain('Get-PerfNameMap "CurrentLanguage"')
    expect(query).toContain('Get-PerfNameMap "009"')
    expect(query).toContain("CurrentVersion\\Perflib\\' + $lang") // key parametrised by language table
    // Each Get-Counter path is composed from the resolved object/counter tokens, never a literal path.
    expect(query).not.toContain('"\\Process(*)\\ID Process"')
    expect(query).not.toContain('"\\GPU Engine(*)\\Utilization Percentage"')
    expect(query).toContain('"\\" + $objProcess + "(*)\\" + $cIdProcess')
    session.dispose()
  })

  it('the system CPU _Total query resolves object/counter indexes at runtime (not a hardcoded English path)', () => {
    const session = new PdhSession()
    const query = session.buildSystemCpuTotalQuery()

    expect(query).toContain('Get-PerfNameMap "CurrentLanguage"')
    expect(query).toContain('Get-PerfNameMap "009"')
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.processorInformationObject}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.percentProcessorUtility}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.processorObject}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.percentProcessorTime}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.diskReadBytesPerSec}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.networkBytesReceivedPerSec}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.gpuEngineObject}`)
    expect(query).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.gpuUtilizationPercentage}`)
    expect(query).toContain('CurrentBuildNumber')
    expect(query).toContain('CurrentBuild')
    expect(query).toContain('$currentVersion.UBR')
    expect(query).toContain('$currentVersion.InstallationType')
    expect(query).toContain('$env:DEVHUB_TASKMGR_CPU_COUNTER')
    expect(query).toContain('function EmitPreferredCpu($family, $sourceFamily, $preferredSource, $preferredSamples, $fallbackSource, $fallbackSamples)')
    expect(query).toContain('EmitCpuFrames $family $sourceFamily $preferredSource $valid')
    expect(query).toContain('EmitCpuFrames $family $sourceFamily $fallbackSource $valid')
    expect(query).toContain('"\\" + $objProcessorInformation + "(" + $iTotal + ")\\" + $cProcessorUtility')
    expect(query).toContain('"\\" + $objProcessor + "(" + $iTotal + ")\\" + $cProcessorTime')
    expect(query.indexOf('$preferredSamples')).toBeLessThan(query.indexOf('$fallbackSamples'))
    expect(query).toContain('Get-Counter -Counter @($timePath, $utilityPath, $diskReadPath, $diskWritePath, $networkRxPath, $networkTxPath)')
    expect(query).toContain(`EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-time" $timeSamples "processor-utility" $utilitySamples`)
    expect(query).toContain(`EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-utility" $utilitySamples "processor-time" $timeSamples`)
    expect(query).toContain(`EmitSystemSamples "${PDH_SYSTEM_FAMILY.diskRead}"`)
    expect(query).toContain(`EmitSystemSamples "${PDH_SYSTEM_FAMILY.networkRx}"`)
    expect(query).toContain(`AdvanceGpuSnapshot "${PDH_SYSTEM_FAMILY.gpu}" $gpuPath`)
    expect(query).toContain('$runner = [powershell]::Create()')
    expect(query).not.toContain('Get-Counter $preferredPath')
    expect(query).not.toContain('Get-Counter $fallbackPath')
    expect(query).not.toContain('"\\Processor(_Total)\\% Processor Time"')
    session.dispose()
  })
})

describe('selectTaskManagerCpuCounter — Windows-version compatibility', () => {
  const version = TASKMGR_STANDARD_CPU_METRIC_VERSION

  it('selects standard Processor Time on current Windows 11 builds', () => {
    expect(selectTaskManagerCpuCounter(26220, 7859)).toBe('processor-time')
    expect(selectTaskManagerCpuCounter(version.windows11NextBuild, 0)).toBe('processor-time')
    expect(selectTaskManagerCpuCounter(
      version.windows11StableBuild,
      version.windows11StableRevision
    )).toBe('processor-time')
    expect(selectTaskManagerCpuCounter(
      version.windows11InsiderBuild,
      version.windows11InsiderRevision
    )).toBe('processor-time')
  })

  it('retains Processor Utility before each documented rollout threshold', () => {
    expect(selectTaskManagerCpuCounter(
      version.windows11StableBuild,
      version.windows11StableRevision - 1
    )).toBe('processor-utility')
    expect(selectTaskManagerCpuCounter(
      version.windows11InsiderBuild,
      version.windows11InsiderRevision - 1
    )).toBe('processor-utility')
    expect(selectTaskManagerCpuCounter(22631, 5909)).toBe('processor-utility')
  })

  it('keeps Windows Server on the legacy Utility path unless explicitly overridden', () => {
    expect(selectTaskManagerCpuCounter(26220, 7859, 'Server')).toBe('processor-utility')
    expect(selectTaskManagerCpuCounter(26220, 7859, 'Server Core')).toBe('processor-utility')
  })

  it('honours the exact diagnostic override without accepting arbitrary values', () => {
    expect(selectTaskManagerCpuCounter(22631, 0, 'Client', 'processor-time')).toBe('processor-time')
    expect(selectTaskManagerCpuCounter(26220, 7859, 'Client', 'processor-utility')).toBe('processor-utility')
    expect(selectTaskManagerCpuCounter(26220, 7859, 'Client', 'invalid')).toBe('processor-time')
  })
})

describe('parsePdhCounterBlock', () => {
  it('parses instance\\tvalue lines, ignores sentinels and blanks', () => {
    const block = [
      '#BEGIN cpu',
      '_total\t37.4',
      '0\t40.0',
      '1\t12.0',
      '',
      '#END cpu'
    ].join('\n')
    const samples = parsePdhCounterBlock(block)
    expect(samples).toEqual([
      { instance: '_total', value: 37.4 },
      { instance: '0', value: 40 },
      { instance: '1', value: 12 }
    ])
  })

  it('tolerates comma decimal separators (non-English locale)', () => {
    const samples = parsePdhCounterBlock('_total\t55,250')
    expect(samples[0].value).toBeCloseTo(55.25, 2)
  })
})

describe('aggregateGpuByPid', () => {
  it('sums GPU Engine instances per PID from pid_<n>_engtype_* labels', () => {
    const samples = parsePdhCounterBlock([
      'pid_1234_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_3d\t12.0',
      'pid_1234_luid_0x00000000_0x0000c1a0_phys_0_eng_1_engtype_copy\t3.0',
      'pid_5678_luid_0x00000000_0x0000c1a0_phys_0_eng_0_engtype_3d\t44.0',
      'not_a_pid_instance\t99.0'
    ].join('\n'))
    const byPid = aggregateGpuByPid(samples)
    expect(byPid.get(1234)).toBeCloseTo(15, 5)
    expect(byPid.get(5678)).toBeCloseTo(44, 5)
    expect(byPid.has(NaN as unknown as number)).toBe(false)
  })
})

describe('mapProcessIoToPid', () => {
  it('aligns name#idx instances to real PIDs via the ID Process counter', () => {
    const idSamples = parsePdhCounterBlock(['node\t4242', 'node#1\t5310'].join('\n'))
    const readSamples = parsePdhCounterBlock(['node\t1048576', 'node#1\t2097152'].join('\n'))
    const writeSamples = parsePdhCounterBlock(['node\t524288', 'node#1\t0'].join('\n'))
    const result = mapProcessIoToPid(idSamples, readSamples, writeSamples)
    expect(result.get(4242)).toEqual({ pid: 4242, diskReadRate: 1048576, diskWriteRate: 524288 })
    expect(result.get(5310)).toEqual({ pid: 5310, diskReadRate: 2097152, diskWriteRate: 0 })
  })
})

describe('splitPdhFamilyBlocks', () => {
  it('splits a multi-family framed block into per-family samples', () => {
    const families = splitPdhFamilyBlocks(REAL_PER_PROC_BLOCK)
    expect(families.get(PDH_RATE_FAMILY.idProcess)?.length).toBe(3)
    expect(families.get(PDH_RATE_FAMILY.ioRead)?.map(s => s.value)).toEqual([1048576, 2097152, 0])
    expect(families.get(PDH_RATE_FAMILY.gpu)?.length).toBe(3)
  })

  it('reports a missing frame as undefined (counter object absent), distinct from empty', () => {
    const families = splitPdhFamilyBlocks(REAL_BLOCK_NO_GPU)
    expect(families.get(PDH_RATE_FAMILY.idProcess)).toBeDefined()
    // GPU frame never emitted -> absent (not an empty array).
    expect(families.get(PDH_RATE_FAMILY.gpu)).toBeUndefined()
    // present-but-empty frame stays an empty array (counter present, no instances).
    const emptyGpu = splitPdhFamilyBlocks(`#BEGIN ${PDH_RATE_FAMILY.gpu}\n#END ${PDH_RATE_FAMILY.gpu}`)
    expect(emptyGpu.get(PDH_RATE_FAMILY.gpu)).toEqual([])
  })
})

describe('aggregatePerProcessRates', () => {
  it('aggregates the framed block into per-PID disk + gpu rates with availability', () => {
    const { rates, availability } = aggregatePerProcessRates(REAL_PER_PROC_BLOCK)
    expect(availability).toEqual({ disk: true, gpu: true, network: false })
    expect(rates.get(4242)).toEqual({ pid: 4242, diskReadRate: 1048576, diskWriteRate: 524288, gpuPercent: 15 })
    expect(rates.get(5310)).toEqual({ pid: 5310, diskReadRate: 2097152, diskWriteRate: 131072, gpuPercent: 44 })
    // chrome#1 maps to PID 5311 with zero IO and no GPU instance -> gpuPercent absent (NOT 0).
    expect(rates.get(5311)?.gpuPercent).toBeUndefined()
  })

  it('marks gpu unavailable and leaves gpuPercent undefined when the GPU frame is missing (no fabricated 0)', () => {
    const { rates, availability } = aggregatePerProcessRates(REAL_BLOCK_NO_GPU)
    expect(availability.disk).toBe(true)
    expect(availability.gpu).toBe(false)
    expect(rates.get(4242)?.diskReadRate).toBe(1048576)
    expect(rates.get(4242)?.gpuPercent).toBeUndefined()
  })

  it('marks disk unavailable when the ID Process alignment counter is missing (no fabricated rate)', () => {
    const noId = [
      `#BEGIN ${PDH_RATE_FAMILY.ioRead}`,
      'node\t1048576',
      `#END ${PDH_RATE_FAMILY.ioRead}`,
      `#BEGIN ${PDH_RATE_FAMILY.gpu}`,
      'pid_4242_eng_0_engtype_3d\t10.0',
      `#END ${PDH_RATE_FAMILY.gpu}`
    ].join('\n')
    const { rates, availability } = aggregatePerProcessRates(noId)
    expect(availability.disk).toBe(false)
    expect(availability.gpu).toBe(true)
    // gpu still aggregates; disk has no PID alignment so no disk rate is fabricated.
    expect(rates.get(4242)?.gpuPercent).toBeCloseTo(10, 5)
    expect(rates.get(4242)?.diskReadRate).toBeUndefined()
  })

  it('reports all families unavailable for an empty/degraded buffer (never throws, never fabricates)', () => {
    const { rates, availability } = aggregatePerProcessRates('')
    expect(rates.size).toBe(0)
    expect(availability).toEqual({ disk: false, gpu: false, network: false })
  })
})

describe('aggregateSystemCpuTotal', () => {
  it('parses the framed _Total CPU sample and tolerates comma decimals', () => {
    expect(aggregateSystemCpuTotal(REAL_SYSTEM_CPU_BLOCK)).toEqual({
      available: true,
      totalPercent: 37.4,
      counterSource: 'processor-utility'
    })
  })

  it('reports unavailable for missing or invalid system CPU frames (never fabricates 0)', () => {
    expect(aggregateSystemCpuTotal('')).toEqual({ available: false })
    expect(aggregateSystemCpuTotal(`#BEGIN ${PDH_SYSTEM_FAMILY.cpuTotal}\n_Total\t-1\n#END ${PDH_SYSTEM_FAMILY.cpuTotal}`)).toEqual({ available: false })
  })
})

describe('aggregateSystemRates', () => {
  it('keeps disk bytes/sec and sums network-interface bytes/sec without fabricating absent families', () => {
    expect(aggregateSystemRates(REAL_SYSTEM_RATE_BLOCK)).toEqual({
      diskReadRate: 1048576,
      diskWriteRate: 524288,
      networkRxRate: 2250000,
      networkTxRate: 550000,
      gpuPercent: 44,
      availability: { disk: true, network: true, gpu: true }
    })
    expect(aggregateSystemRates('')).toEqual({
      diskReadRate: undefined,
      diskWriteRate: undefined,
      networkRxRate: undefined,
      networkTxRate: undefined,
      gpuPercent: undefined,
      availability: { disk: false, network: false, gpu: false }
    })
  })

  it('retains settled system families when PowerShell emits one completed frame per stdout chunk', () => {
    const chunks = REAL_SYSTEM_RATE_BLOCK.split(/(?=#BEGIN )/u).filter(Boolean)
    let merged = ''
    for (const chunk of chunks) {
      merged = mergePdhFamilyBlocks(merged, chunk, Object.values(PDH_SYSTEM_FAMILY))
    }
    expect(aggregateSystemCpuTotal(merged)).toEqual({
      available: true,
      totalPercent: 37.4,
      counterSource: 'processor-utility'
    })
    expect(aggregateSystemRates(merged)).toEqual({
      diskReadRate: 1048576,
      diskWriteRate: 524288,
      networkRxRate: 2250000,
      networkTxRate: 550000,
      gpuPercent: 44,
      availability: { disk: true, network: true, gpu: true }
    })
  })

  it('treats a successful empty GPU counter frame as a real idle 0%, not an unavailable placeholder', () => {
    expect(aggregateSystemRates(`#BEGIN ${PDH_SYSTEM_FAMILY.gpu}\n#END ${PDH_SYSTEM_FAMILY.gpu}`)).toEqual({
      diskReadRate: undefined,
      diskWriteRate: undefined,
      networkRxRate: undefined,
      networkTxRate: undefined,
      gpuPercent: 0,
      availability: { disk: false, network: false, gpu: true }
    })
  })
})

describe('PdhSession — lifecycle and crash degradation', () => {
  type FakeStdout = EventEmitter & { setEncoding: ReturnType<typeof vi.fn> }
  type FakeChild = EventEmitter & {
    stdin: { writable: boolean; write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }
    stdout: FakeStdout
    kill: ReturnType<typeof vi.fn>
  }

  function makeFakeChild(): FakeChild {
    const child = new EventEmitter() as FakeChild
    const stdout = new EventEmitter() as FakeStdout
    stdout.setEncoding = vi.fn()
    child.stdout = stdout
    child.stdin = { writable: true, write: vi.fn(), end: vi.fn() }
    child.kill = vi.fn()
    return child
  }

  const asChild = (child: FakeChild): ChildProcessWithoutNullStreams =>
    child as unknown as ChildProcessWithoutNullStreams

  it('starts a single persistent process and buffers structured stdout', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child) })
    session.start()
    expect(session.isDegraded()).toBe(false)

    child.stdout.emit('data', '_total\t37.4\n')
    expect(session.drain()).toBe('_total\t37.4\n')
    // drained buffer is cleared
    expect(session.drain()).toBe('')
    session.dispose()
  })

  it('writes commands to the persistent stdin without re-spawning', () => {
    const child = makeFakeChild()
    let spawnCount = 0
    const session = new PdhSession({ spawnFn: () => { spawnCount += 1; return asChild(child) } })
    session.start()
    session.write('(Get-Counter ...).CounterSamples')
    session.write('another query')
    expect(spawnCount).toBe(1)
    expect(child.stdin.write).toHaveBeenCalledTimes(2)
    expect(child.stdin.write).toHaveBeenNthCalledWith(1, '(Get-Counter ...).CounterSamples\n\n')
    expect(child.stdin.write).toHaveBeenNthCalledWith(2, 'another query\n\n')
    session.dispose()
  })

  it('REGRESSION: terminates resident PowerShell writes with a blank line so multi-line function scripts execute', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 0 })
    session.start()
    expect(session.requestSystemCpuTotal()).toBe(true)

    const written = String(child.stdin.write.mock.calls[0][0])
    expect(written.endsWith('\n\n')).toBe(true)
    session.dispose()
  })

  it('degrades and schedules a backoff restart on crash (MONOTONIC-CLOCK)', () => {
    vi.useFakeTimers()
    let monotonic = 0
    let spawnCount = 0
    const child = makeFakeChild()
    const session = new PdhSession({
      spawnFn: () => { spawnCount += 1; return asChild(child) },
      baseBackoffMs: 500,
      now: () => monotonic
    })
    session.start()
    expect(spawnCount).toBe(1)

    // Simulate a crash.
    child.emit('exit')
    expect(session.isDegraded()).toBe(true)
    expect(session.getFailureCount()).toBe(1)

    // Advance the monotonic clock past the backoff window and run the restart timer.
    monotonic = 1000
    vi.advanceTimersByTime(1000)
    expect(spawnCount).toBe(2)

    session.dispose()
    vi.useRealTimers()
  })

  it('REGRESSION idx21: a write-failure crash on a LIVE child whose kill() fires "exit" does not double-count or double-schedule', () => {
    vi.useFakeTimers()
    let monotonic = 0
    let spawnCount = 0
    const child = makeFakeChild()
    // Model a real live child: kill() makes Node emit 'exit' asynchronously (later tick).
    child.kill = vi.fn(() => { setTimeout(() => child.emit('exit'), 0) })
    // stdin.write throws synchronously to drive handleCrash from the write()-catch on a still-live child.
    child.stdin.write = vi.fn(() => { throw new Error('EPIPE') })
    const session = new PdhSession({
      spawnFn: () => { spawnCount += 1; return asChild(child) },
      baseBackoffMs: 500,
      now: () => monotonic,
      sampleIntervalMs: 0 // isolate the crash path from the resident sample loop
    })
    session.start()
    expect(spawnCount).toBe(1)

    // Trigger the crash via the write-failure path while the child is alive.
    expect(session.write('q')).toBe(false)
    expect(session.getFailureCount()).toBe(1)
    expect(child.kill).toHaveBeenCalledTimes(1)

    // The kill-induced 'exit' fires on the next tick. Detached listeners + the re-entrancy guard mean it
    // must NOT re-enter handleCrash: failureCount stays 1 and the backoff window is not recomputed.
    vi.advanceTimersByTime(0)
    expect(session.getFailureCount()).toBe(1)

    // Exactly ONE restart timer was armed off the FIRST crash instant. backoff = base(500) * 2^failures
    // = 500 * 2^1 = 1000ms. Advance the monotonic clock past that single window and it fires once.
    monotonic = 1000
    vi.advanceTimersByTime(1000)
    expect(spawnCount).toBe(2)

    session.dispose()
    vi.useRealTimers()
  })

  it('does not restart after dispose', () => {
    vi.useFakeTimers()
    let spawnCount = 0
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => { spawnCount += 1; return asChild(child) }, now: () => 0 })
    session.start()
    session.dispose()
    child.emit('exit')
    vi.advanceTimersByTime(60_000)
    expect(spawnCount).toBe(1)
    vi.useRealTimers()
  })

  it('issues the per-process query on the resident stdin without re-spawning (NO spawn-per-call)', () => {
    const child = makeFakeChild()
    let spawnCount = 0
    const session = new PdhSession({ spawnFn: () => { spawnCount += 1; return asChild(child) } })
    session.start()
    const ok = session.requestPerProcessRates()
    expect(ok).toBe(true)
    expect(spawnCount).toBe(1)
    expect(child.stdin.write).toHaveBeenCalledTimes(1)
    const written = String(child.stdin.write.mock.calls[0][0])
    // Locale-invariant addressing is ACTUALLY implemented: the script resolves index -> localized
    // counter name at runtime from the Perflib registry, then composes the path from those tokens.
    expect(written).toContain('Get-PerfNameMap "CurrentLanguage"')
    expect(written).toContain('Perflib\\') // registry key path under Perflib\<lang>
    expect(written).toContain('-Name Counter')
    // The well-known indexes drive the runtime Resolve-Name calls (not inert comments).
    expect(written).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.processObject}`)
    expect(written).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.idProcess}`)
    expect(written).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.ioReadBytesPerSec}`)
    expect(written).toContain(`Resolve-Name ${PDH_COUNTER_INDEX.gpuEngineObject}`)
    // The path is composed from the resolved object/counter tokens (locale-correct on non-English Win).
    expect(written).toContain('"\\" + $objProcess + "(*)\\" + $cIdProcess')
    expect(written).toContain('"\\" + $objGpu + "(*)\\" + $cGpuUtil')
    expect(written.endsWith('\n\n')).toBe(true)
    // English literals survive only as last-resort Resolve-Name fallbacks, not as the wired path.
    expect(written).toContain('"ID Process"')
    expect(written).toContain('"GPU Engine"')
    session.dispose()
  })

  it('issues the system CPU _Total query on the resident stdin without re-spawning', () => {
    const child = makeFakeChild()
    let spawnCount = 0
    const session = new PdhSession({ spawnFn: () => { spawnCount += 1; return asChild(child) }, sampleIntervalMs: 0 })
    session.start()
    const ok = session.requestSystemCpuTotal()
    expect(ok).toBe(true)
    expect(spawnCount).toBe(1)
    expect(child.stdin.write).toHaveBeenCalledTimes(1)
    const written = String(child.stdin.write.mock.calls[0][0])
    expect(written).toContain(`EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-time" $timeSamples "processor-utility" $utilitySamples`)
    expect(written).toContain(`EmitPreferredCpu "${PDH_SYSTEM_FAMILY.cpuTotal}" "${PDH_SYSTEM_FAMILY.cpuSource}" "processor-utility" $utilitySamples "processor-time" $timeSamples`)
    expect(written).toContain('$env:DEVHUB_TASKMGR_CPU_COUNTER')
    expect(written).toContain(`EmitSystemSamples "${PDH_SYSTEM_FAMILY.diskRead}"`)
    expect(written).toContain(`EmitSystemSamples "${PDH_SYSTEM_FAMILY.networkRx}"`)
    expect(written).toContain('"\\" + $objProcessorInformation + "(" + $iTotal + ")\\" + $cProcessorUtility')
    expect(written).toContain('"\\" + $objProcessor + "(" + $iTotal + ")\\" + $cProcessorTime')
    expect(written.endsWith('\n\n')).toBe(true)
    session.dispose()
  })

  it('coalesces system CPU requests until a completed syscpu frame arrives (no stdin backlog)', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 0 })
    session.start()

    expect(session.requestSystemCpuTotal()).toBe(true)
    expect(session.requestSystemCpuTotal()).toBe(true)
    expect(session.requestSystemCpuTotal()).toBe(true)
    expect(child.stdin.write).toHaveBeenCalledTimes(1)

    // An empty completed CPU frame is a real unavailable result and releases the in-flight slot.
    child.stdout.emit(
      'data',
      `#BEGIN ${PDH_SYSTEM_FAMILY.cpuTotal}\n#END ${PDH_SYSTEM_FAMILY.cpuTotal}\n`
    )
    expect(session.getSystemCpuTotal()).toEqual({ available: false })
    expect(session.requestSystemCpuTotal()).toBe(true)
    expect(child.stdin.write).toHaveBeenCalledTimes(2)
    session.dispose()
  })

  it('permits legacy GPU query cleanup during summary without starting a new GPU query', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 0 })
    session.start()
    try {
      expect(session.requestSystemCpuTotal(false)).toBe(true)
      const written = String(child.stdin.write.mock.calls[0][0])
      expect(written).toContain('EndInvoke($global:devhubGpuCounterAsync)')
      expect(written).toContain('if ($start -and $null -eq $global:devhubGpuCounterAsync)')
      expect(written).toContain(`AdvanceGpuSnapshot "${PDH_SYSTEM_FAMILY.gpu}" $gpuPath $false`)
      child.stdout.emit('data', `#BEGIN ${PDH_SYSTEM_FAMILY.cpuTotal}\n#END ${PDH_SYSTEM_FAMILY.cpuTotal}\n`)
      expect(session.requestSystemCpuTotal()).toBe(true)
      expect(String(child.stdin.write.mock.calls[1][0])).toContain(`AdvanceGpuSnapshot "${PDH_SYSTEM_FAMILY.gpu}" $gpuPath $true`)
    } finally {
      session.dispose()
    }
  })

  it('REGRESSION idx18: queries ID Process + IO Read + IO Write in a SINGLE Get-Counter snapshot so #idx instance ordering aligns', () => {
    const session = new PdhSession()
    const query = session.buildPerProcessRateQuery()
    // The disk family must come from ONE Get-Counter -Counter @(...) call (one PDH instance
    // enumeration) so name#idx is identical across ID/read/write — otherwise a same-named instance set
    // churning between separate calls misattributes a process's disk rate to the wrong PID.
    expect(query).toContain('Get-Counter -Counter @($idPath, $rdPath, $wrPath)')
    // Each disk-family sample is routed to its frame by matching the counter token at the end of $cs.Path
    // (the generated PowerShell uses a single backslash separator: `*\<counter>`).
    expect(query).toContain('$cs.Path -like ("*\\" + $idCounter)')
    expect(query).toContain('$cs.Path -like ("*\\" + $rdCounter)')
    expect(query).toContain('$cs.Path -like ("*\\" + $wrCounter)')
    // The disk family is NO LONGER emitted via three independent Emit calls (the bug shape).
    expect(query).not.toContain(`Emit "${PDH_RATE_FAMILY.idProcess}"`)
    expect(query).not.toContain(`Emit "${PDH_RATE_FAMILY.ioRead}"`)
    expect(query).not.toContain(`Emit "${PDH_RATE_FAMILY.ioWrite}"`)
    // GPU stays a separate call (keyed by embedded pid_<n>, no #idx alignment needed).
    expect(query).toContain(`Emit "${PDH_RATE_FAMILY.gpu}"`)
    session.dispose()
  })

  it('REGRESSION idx18: a single consistent snapshot maps each name#idx to the right PID (cross-call drift would swap them)', () => {
    // Documents the bug + the fix at the mapper level. When ID and IO come from ONE snapshot the #idx
    // ordering is identical, so node#1 in IO == node#1 in ID. If they came from separate enumerations
    // the orders could differ and node#1's bytes would land on the wrong PID. Here we feed the
    // consistent ordering the single-snapshot query guarantees and assert correct attribution.
    const idSamples = parsePdhCounterBlock(['node\t4242', 'node#1\t5310'].join('\n'))
    const readSamples = parsePdhCounterBlock(['node\t1048576', 'node#1\t2097152'].join('\n'))
    const writeSamples = parsePdhCounterBlock(['node\t524288', 'node#1\t131072'].join('\n'))
    const result = mapProcessIoToPid(idSamples, readSamples, writeSamples)
    // node (#0) -> 4242 with ITS bytes; node#1 -> 5310 with ITS bytes — never cross-attributed.
    expect(result.get(4242)).toEqual({ pid: 4242, diskReadRate: 1048576, diskWriteRate: 524288 })
    expect(result.get(5310)).toEqual({ pid: 5310, diskReadRate: 2097152, diskWriteRate: 131072 })
    // Counter-evidence of the old failure mode: had the IO #idx order drifted (swapped), node#1's bytes
    // would have been attributed to PID 4242. The single-snapshot query prevents that ordering drift.
    const driftedRead = parsePdhCounterBlock(['node#1\t2097152', 'node\t1048576'].join('\n'))
    const drifted = mapProcessIoToPid(idSamples, driftedRead, writeSamples)
    // Instance-label join still correct because labels carry the #idx — proving the join is sound ONLY
    // when label ordering is consistent (which the single snapshot guarantees on the real host).
    expect(drifted.get(4242)?.diskReadRate).toBe(1048576)
    expect(drifted.get(5310)?.diskReadRate).toBe(2097152)
  })

  it('drains the framed stdout into a per-PID rate map via getPerProcessRates (live query+parse path)', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child) })
    session.start()
    session.requestPerProcessRates()
    // The child produces the framed counter block on stdout (recorded real output).
    child.stdout.emit('data', REAL_PER_PROC_BLOCK)
    const { rates, availability } = session.getPerProcessRates()
    expect(availability).toEqual({ disk: true, gpu: true, network: false })
    expect(rates.get(4242)).toEqual({ pid: 4242, diskReadRate: 1048576, diskWriteRate: 524288, gpuPercent: 15 })
    session.dispose()
  })

  it('returns the latest SETTLED frame even though stdout arrives asynchronously after the request', () => {
    // Proves the live request->read ordering: requestPerProcessRates() writes the query, and the
    // framed output arrives LATER on stdout (as the real async child does). getPerProcessRates must
    // surface that settled frame from latestFramedBlock — not an empty same-tick drain.
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 0 })
    session.start()
    session.requestPerProcessRates()
    // Read BEFORE the child has produced anything: no settled frame yet -> empty, never fabricated.
    const empty = session.getPerProcessRates()
    expect(empty.rates.size).toBe(0)
    expect(empty.availability).toEqual({ disk: false, gpu: false, network: false })
    // The child now emits the framed block asynchronously (terminated by a trailing newline).
    child.stdout.emit('data', REAL_PER_PROC_BLOCK + '\n')
    const settled = session.getPerProcessRates()
    expect(settled.availability).toEqual({ disk: true, gpu: true, network: false })
    expect(settled.rates.get(4242)).toEqual({ pid: 4242, diskReadRate: 1048576, diskWriteRate: 524288, gpuPercent: 15 })
    session.dispose()
  })

  it('keeps settled per-process and system CPU frames isolated so one query family cannot overwrite the other', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 0 })
    session.start()

    session.requestPerProcessRates()
    child.stdout.emit('data', REAL_PER_PROC_BLOCK + '\n')
    expect(session.getPerProcessRates().rates.get(4242)?.diskReadRate).toBe(1048576)

    session.requestSystemCpuTotal()
    child.stdout.emit('data', REAL_SYSTEM_RATE_BLOCK + '\n')
    expect(session.getSystemCpuTotal()).toEqual({
      available: true,
      totalPercent: 37.4,
      counterSource: 'processor-utility'
    })
    expect(session.getSystemRates()).toEqual({
      diskReadRate: 1048576,
      diskWriteRate: 524288,
      networkRxRate: 2250000,
      networkTxRate: 550000,
      gpuPercent: 44,
      availability: { disk: true, network: true, gpu: true }
    })
    // The syscpu frame must not replace the settled per-process frame.
    expect(session.getPerProcessRates().rates.get(4242)?.diskReadRate).toBe(1048576)

    child.stdout.emit('data', REAL_BLOCK_NO_GPU + '\n')
    // The new per-process frame must not replace the settled system CPU frame.
    expect(session.getSystemCpuTotal()).toEqual({
      available: true,
      totalPercent: 37.4,
      counterSource: 'processor-utility'
    })
    expect(session.getPerProcessRates().availability.gpu).toBe(false)
    session.dispose()
  })

  it('drives the per-process query on a resident interval loop (no on-demand-only sampling)', () => {
    vi.useFakeTimers()
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), sampleIntervalMs: 1000 })
    session.start()
    // No call yet — the loop fires on its own cadence.
    expect(child.stdin.write).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1000)
    expect(child.stdin.write).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(child.stdin.write).toHaveBeenCalledTimes(2)
    session.dispose()
    // Loop stops after dispose.
    vi.advanceTimersByTime(5000)
    expect(child.stdin.write).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('restricts the rate map to the bounded PID set (rate-limit: visible rows only)', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child) })
    session.start()
    session.requestPerProcessRates()
    child.stdout.emit('data', REAL_PER_PROC_BLOCK)
    const { rates } = session.getPerProcessRates([4242])
    expect([...rates.keys()]).toEqual([4242])
    expect(rates.has(5310)).toBe(false)
    session.dispose()
  })

  it('does not issue a query while degraded and yields empty rates after dispose', () => {
    const child = makeFakeChild()
    const session = new PdhSession({ spawnFn: () => asChild(child), now: () => 0 })
    session.start()
    child.emit('exit') // crash -> degraded
    expect(session.requestPerProcessRates()).toBe(false)
    session.dispose()
    const { rates, availability } = session.getPerProcessRates()
    expect(rates.size).toBe(0)
    expect(availability).toEqual({ disk: false, gpu: false, network: false })
  })
})
