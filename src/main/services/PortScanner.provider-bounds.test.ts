import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'child_process'
import { EventEmitter } from 'node:events'
import { performance } from 'node:perf_hooks'
import type { PortInfo } from '@shared/types-extended'
import { PortScanner } from './PortScanner'
import { auditLogger } from './AuditLogger'
import { SystemInformationAdapter } from './integrations/SystemInformationAdapter'
import { PowerShellGateway, type PowerShellExecuteOptions } from './runtime/PowerShellGateway'

const { mockExecFile, mockKill } = vi.hoisted(() => ({ mockExecFile: vi.fn(), mockKill: vi.fn() }))
vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('child_process')>()
  return { ...actual, default: { ...actual, execFile: mockExecFile }, execFile: mockExecFile }
})
vi.mock('tree-kill', () => ({ default: mockKill }))
vi.mock('./integrations/Win32ProcessNames', () => ({ readWin32ProcessNames: async () => new Map() }))

function unknownPort(pid = 4321): PortInfo {
  return { port: 5173, pid, processName: `PID:${pid}`, protocol: 'TCP', state: 'LISTENING', localAddress: '127.0.0.1:5173', foreignAddress: '*:*', source: 'systeminformation' }
}

function netstat(pid = 4321): string {
  return ['Active Connections', '', 'Proto Local Address Foreign Address State PID', '', `TCP 127.0.0.1:5173 0.0.0.0:0 LISTENING ${pid}`].join('\n')
}

function child(pid: number): ChildProcess {
  return Object.assign(new EventEmitter(), { pid }) as unknown as ChildProcess
}

describe('Port provider bounds', () => {
  let monotonic = 0

  beforeEach(() => {
    vi.useFakeTimers()
    monotonic = 0
    vi.spyOn(performance, 'now').mockImplementation(() => monotonic)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mockExecFile.mockReset().mockImplementation(() => { throw new Error('Unexpected child execution') })
    mockKill.mockReset().mockImplementation(() => { throw new Error('Unexpected process control') })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses live native names for display and invokes CIM only for unresolved PIDs', async () => {
    const execute = vi.fn(async () => '"ProcessId","Name"\n"5678","python.exe"')
    const readNative = vi.fn(async () => new Map([[4321, 'node.exe']]))
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: true, data: [unknownPort(), unknownPort(5678)] })
    }, undefined, readNative)

    await expect(scanner.scanAllWithCoverage()).resolves.toMatchObject({
      ports: [{ processName: 'node.exe' }, { processName: 'python.exe' }], coverage: { TCP: true, UDP: true }
    })
    expect(readNative).toHaveBeenCalledExactlyOnceWith(new Set([4321, 5678]))
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("-Filter 'ProcessId = 5678'"), expect.anything())
  })

  it('uses a fresh native name for each TCP fallback scan without launching CIM', async () => {
    const execute = vi.fn()
    const readNative = vi.fn().mockResolvedValueOnce(new Map([[4321, 'node.exe']]))
      .mockResolvedValueOnce(new Map([[4321, 'new.exe']]))
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: false })
    }, async () => netstat(), readNative)

    await expect(scanner.scanAllWithCoverage()).resolves.toMatchObject({
      ports: [{ processName: 'node.exe' }], coverage: { TCP: true, UDP: false }
    })
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'new.exe' }])
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    ['node.exe', true], ['python.exe', false], ['svchost.exe', false], ['', false]
  ])('does not trust a native display name for legacy release (CIM name %s)', async (confirmed, mayRelease) => {
    vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const execute = vi.fn(async () => '"ProcessId","Name"\n' + (confirmed ? `"4321","${confirmed}"` : ''))
    mockKill.mockImplementation((_pid, _signal, done) => done())
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: false })
    }, async () => netstat(), async () => new Map([[4321, 'node.exe']]))

    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'node.exe' }])
    expect(execute).not.toHaveBeenCalled()
    await expect(scanner.releasePort(5173)).resolves.toBe(mayRelease)
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("-Filter 'ProcessId = 4321'"), expect.anything())
    expect(mockKill).toHaveBeenCalledTimes(mayRelease ? 1 : 0)
  })

  it('refuses legacy release if the socket changes during native-name confirmation', async () => {
    vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    const execute = vi.fn(async () => '"ProcessId","Name"\n"4321","node.exe"')
    const executeNetstat = vi.fn().mockResolvedValueOnce(netstat()).mockResolvedValueOnce(netstat())
      .mockResolvedValueOnce(netstat(5678))
    mockKill.mockImplementation((_pid, _signal, done) => done())
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: false })
    }, executeNetstat, async () => new Map([[4321, 'node.exe']]))

    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'node.exe' }])
    await expect(scanner.releasePort(5173)).resolves.toBe(false)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(executeNetstat).toHaveBeenCalledTimes(3)
    expect(mockKill).not.toHaveBeenCalled()
  })

  it('preserves a scan failure cooldown when an earlier confirmation settles successfully', async () => {
    vi.spyOn(auditLogger, 'log').mockImplementation(() => undefined)
    let finishConfirmation!: (value: string) => void
    const confirmation = new Promise<string>(resolve => { finishConfirmation = resolve })
    let confirmStarted!: () => void
    const started = new Promise<void>(resolve => { confirmStarted = resolve })
    const execute = vi.fn(async (script: string) => {
      if (!script.includes('ProcessId = 4321')) throw new Error('CIM unavailable for the scan')
      confirmStarted()
      return confirmation
    })
    let pid = 4321
    mockKill.mockImplementation((_pid, _signal, done) => done())
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: true, data: [unknownPort(pid)] })
    }, async () => netstat(), async pids => pids.has(4321) ? new Map([[4321, 'node.exe']]) : new Map())

    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'node.exe' }])
    const pendingRelease = scanner.releasePort(5173)
    await started
    pid = 5678
    monotonic = 100
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:5678' }])
    finishConfirmation('"ProcessId","Name"\n"4321","node.exe"')
    await expect(pendingRelease).resolves.toBe(true)
    monotonic = 200
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:5678' }])
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('uses finite filtered CIM and an admission-time cancellation signal, clearing its timer on success', async () => {
    const execute = vi.fn(async (_script: string, _options?: PowerShellExecuteOptions) => '"ProcessId","Name"\n"4321","node.exe"')
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: true, data: [unknownPort()] })
    })

    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'node.exe' }])
    expect(execute.mock.calls[0]?.[0]).toContain("-Filter 'ProcessId = 4321' -OperationTimeoutSec 3 -ErrorAction Stop")
    expect(execute.mock.calls[0]?.[1]).toMatchObject({ timeoutMs: 5000, killOnTimeout: true, label: 'port-scanner:enrich-process-names', signal: expect.any(AbortSignal) })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips failed enrichment for one monotonic minute and recovers without reusing a previous PID name', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce('"ProcessId","Name"\n"4321","old.exe"')
      .mockRejectedValueOnce(new Error('CIM unavailable'))
      .mockResolvedValueOnce('"ProcessId","Name"\n"4321","new.exe"')
      .mockResolvedValueOnce('"ProcessId","Name"\n"4321","next.exe"')
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: true, data: [unknownPort()] })
    })

    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'old.exe' }])
    monotonic = 1
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:4321' }])
    vi.setSystemTime(new Date('2200-01-01T00:00:00Z'))
    monotonic = 60_000
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:4321' }])
    expect(execute).toHaveBeenCalledTimes(2)
    vi.setSystemTime(new Date('2000-01-01T00:00:00Z'))
    monotonic = 60_001
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'new.exe' }])
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'next.exe' }])
    expect(execute).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps fresh TCP fallback rows and honest unresolved names during the same cooldown', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('CIM unavailable'))
    const fallback = vi.fn().mockResolvedValueOnce(netstat()).mockResolvedValueOnce(netstat(5678))
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, {
      listNetworkPorts: async () => ({ success: false, error: 'SYSTEMINFORMATION_UNAVAILABLE' })
    }, fallback)

    await expect(scanner.scanAllWithCoverage()).resolves.toMatchObject({ ports: [{ pid: 4321, processName: 'PID:4321' }], coverage: { TCP: true, UDP: false } })
    monotonic = 5000
    await expect(scanner.scanAllWithCoverage()).resolves.toMatchObject({ ports: [{ pid: 5678, processName: 'PID:5678' }], coverage: { TCP: true, UDP: false } })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(fallback).toHaveBeenCalledTimes(2)
  })

  it('cancels an enrichment still queued at 5000ms without spawning or cancelling the unrelated active request', async () => {
    const heldChild = child(91001)
    let finishHeld: (error: Error | null, stdout: string, stderr: string) => void = () => { throw new Error('Held callback missing') }
    mockExecFile.mockImplementation((_command, _args, _options, callback) => {
      finishHeld = callback
      return heldChild
    })
    const gateway = new PowerShellGateway({ concurrency: 1 })
    const held = gateway.execute('held', { timeoutMs: 60_000 })
    const scanner = new PortScanner(gateway, { listNetworkPorts: async () => ({ success: true, data: [unknownPort()] }) })
    const scan = scanner.scanAll()
    try {
      await vi.advanceTimersByTimeAsync(4999)
      expect(gateway.getStats().queuedCount).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(gateway.getStats().queuedCount).toBe(0)
      await expect(scan).resolves.toMatchObject([{ processName: 'PID:4321' }])
      expect(mockExecFile).toHaveBeenCalledTimes(1)
      expect(mockKill).not.toHaveBeenCalled()
      expect(gateway.getStats().runningPids).toEqual([91001])
    } finally {
      heldChild.emit('exit')
      finishHeld(null, 'held', '')
      await held
      // Settle the baseline's incorrectly admitted request too, keeping RED finite.
      heldChild.emit('exit')
      finishHeld(null, '', '')
      await scan
    }
    expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('awaits original gateway cleanup after active cancellation (cleanup fails: %s)', async cleanupFails => {
    const ownedChild = child(91002)
    let finishKill: (error?: Error) => void = () => { throw new Error('Kill callback missing') }
    mockExecFile.mockImplementation((_command, _args, options, callback) => {
      options.signal.addEventListener('abort', () => callback(Object.assign(new Error('aborted'), { name: 'AbortError' }), '', ''), { once: true })
      return ownedChild
    })
    mockKill.mockImplementation((_pid, _signal, callback) => { finishKill = callback })
    const liveness = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('not found'), { code: 'ESRCH' }) })
    const gateway = new PowerShellGateway({ concurrency: 1 })
    const scanner = new PortScanner(gateway, { listNetworkPorts: async () => ({ success: true, data: [unknownPort()] }) })
    const first = scanner.scanAll()
    const joined = scanner.scanAll()
    let settled = false
    void first.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockKill).toHaveBeenCalledTimes(1)
    expect(settled).toBe(false)
    expect(gateway.getStats().runningPids).toEqual([91002])
    const duringCleanup = scanner.scanAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(settled).toBe(false)
    monotonic = 5250
    ownedChild.emit('exit')
    finishKill(cleanupFails ? Object.assign(new Error('cleanup denied'), { code: 5 }) : undefined)
    await expect(Promise.all([first, joined, duringCleanup])).resolves.toMatchObject([
      [{ processName: 'PID:4321' }], [{ processName: 'PID:4321' }], [{ processName: 'PID:4321' }]
    ])
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    expect(gateway.getStats().runningPids).toEqual(cleanupFails ? [91002] : [])
    if (cleanupFails) {
      monotonic = 65_250
      await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:4321' }])
      expect(mockExecFile).toHaveBeenCalledTimes(1)
      await expect(gateway.execute('must-stay-blocked')).rejects.toMatchObject({ code: 'POWERSHELL_CLEANUP_BLOCKED' })
      mockKill.mockImplementation((_pid, _signal, callback) => callback())
      await expect(gateway.shutdown()).resolves.toBe(1)
    }
    expect(liveness).toHaveBeenCalledWith(91002, 0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('retains PortScanner shared-flight through a success-callback race (cleanup fails: %s)', async cleanupFails => {
    const cleanupFailure = Object.assign(new Error('original cleanup denied'), { code: 5 })
    const ownedChild = child(92020)
    let finishExec: (() => void) | undefined
    let finishKill: ((error?: Error) => void) | undefined
    mockExecFile.mockImplementationOnce((_command, _args, _options, callback) => {
      finishExec = () => callback(null, '"ProcessId","Name"\n"4321","late-old.exe"', '')
      return ownedChild
    }).mockImplementation((_command, _args, _options, callback) => {
      callback(null, '"ProcessId","Name"\n"4321","fresh-after-cleanup.exe"', '')
      return child(92021)
    })
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { finishKill = callback })
      .mockImplementation((_pid, _signal, callback) => callback())
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('not found'), { code: 'ESRCH' }) })
    const gateway = new PowerShellGateway({ concurrency: 1 })
    const primary = vi.fn(async () => ({ success: true, data: [unknownPort()] }))
    const scanner = new PortScanner(gateway, { listNetworkPorts: primary })
    const first = scanner.scanAll()
    let settled = false
    void first.then(() => { settled = true })
    try {
      await vi.advanceTimersByTimeAsync(5000)
      ownedChild.emit('exit')
      finishExec?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      expect(gateway.getStats()).toMatchObject({ activeCount: 1, runningPids: [92020] })
      const joined = scanner.scanAll()
      expect(primary).toHaveBeenCalledTimes(1)
      expect(mockExecFile).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(250)
      monotonic = 5250
      finishKill?.(cleanupFails ? cleanupFailure : undefined)
      await expect(Promise.all([first, joined])).resolves.toMatchObject([[{ processName: 'PID:4321' }], [{ processName: 'PID:4321' }]])
      monotonic = 65_250
      if (cleanupFails) {
        await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:4321' }])
        await expect(gateway.execute('later')).rejects.toMatchObject({ code: 'POWERSHELL_CLEANUP_BLOCKED', cause: cleanupFailure })
        expect(gateway.getStats()).toMatchObject({ activeCount: 1, runningPids: [92020] })
        expect(mockExecFile).toHaveBeenCalledTimes(1)
      } else {
        await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'fresh-after-cleanup.exe' }])
        expect(mockExecFile).toHaveBeenCalledTimes(2)
        expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, runningPids: [] })
      }
      expect(primary).toHaveBeenCalledTimes(2)
    } finally {
      finishKill?.()
      await gateway.shutdown()
      await first
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retains the shared enrichment until late settlement and discards names returned after its deadline', async () => {
    let finish: (stdout: string) => void = () => { throw new Error('Enrichment missing') }
    const execute = vi.fn((_script: string, _options: { signal?: AbortSignal }) => new Promise<string>(resolve => { finish = resolve }))
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, { listNetworkPorts: async () => ({ success: true, data: [unknownPort()] }) })
    const first = scanner.scanAll()
    await vi.advanceTimersByTimeAsync(5000)
    expect(execute.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    const joined = scanner.scanAll()
    expect(execute).toHaveBeenCalledTimes(1)
    monotonic = 5000
    finish('"ProcessId","Name"\n"4321","late-old.exe"')
    await expect(Promise.all([first, joined])).resolves.toMatchObject([[{ processName: 'PID:4321' }], [{ processName: 'PID:4321' }]])
    await expect(scanner.scanAll()).resolves.toMatchObject([{ processName: 'PID:4321' }])
    expect(execute).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reaches truthful fallback after SI expiry, shares the hidden pending operation and recovers only through a fresh query', async () => {
    let finish: (rows: unknown) => void = () => { throw new Error('Primary missing') }
    const networkConnections = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([{ protocol: 'udp4', localAddress: '0.0.0.0', localPort: 5353, pid: 5678, process: 'fresh.exe' }])
    const adapter = new SystemInformationAdapter(async () => ({ networkConnections, processes: async () => ({ list: [] }) }))
    const execute = vi.fn().mockRejectedValue(new Error('No CIM names'))
    const fallback = vi.fn().mockResolvedValueOnce(netstat()).mockRejectedValueOnce(new Error('fallback failed')).mockResolvedValueOnce(netstat(6789))
    const scanner = new PortScanner({ execute } as unknown as PowerShellGateway, adapter, fallback)
    const first = scanner.scanAllWithCoverage()
    const joined = scanner.scanAllWithCoverage()
    await vi.advanceTimersByTimeAsync(2500)
    expect(fallback).toHaveBeenCalledTimes(1)
    await expect(Promise.all([first, joined])).resolves.toMatchObject([
      { ports: [{ processName: 'PID:4321', source: 'netstat' }], coverage: { TCP: true, UDP: false } },
      { ports: [{ processName: 'PID:4321', source: 'netstat' }], coverage: { TCP: true, UDP: false } }
    ])
    await expect(scanner.scanAll()).rejects.toThrow('fallback failed')
    await expect(scanner.scanAll()).resolves.toMatchObject([{ pid: 6789, processName: 'PID:6789', source: 'netstat' }])
    expect(networkConnections).toHaveBeenCalledTimes(1)
    finish([{ protocol: 'tcp4', localPort: 1, pid: 1, process: 'late-old.exe', state: 'LISTEN' }])
    await vi.advanceTimersByTimeAsync(0)
    await expect(scanner.scanAllWithCoverage()).resolves.toMatchObject({ ports: [{ pid: 5678, processName: 'fresh.exe', protocol: 'UDP' }], coverage: { TCP: true, UDP: true } })
    expect(networkConnections).toHaveBeenCalledTimes(2)
    expect(fallback).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })
})
