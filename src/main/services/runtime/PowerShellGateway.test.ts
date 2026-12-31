import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'child_process'
import { performance } from 'node:perf_hooks'
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { mockExecFile, mockKill } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
  mockKill: vi.fn((_pid: number, _signal: string, callback?: (error?: Error) => void) => callback?.())
}))

vi.mock('child_process', () => ({
  default: { execFile: mockExecFile },
  execFile: mockExecFile
}))

vi.mock('tree-kill', () => ({
  default: mockKill
}))

import { PowerShellGateway, PowerShellGatewayQueueFullError, PowerShellGatewayTimeoutError, getPowerShellFailureText, getPowerShellGateway, shutdownPowerShellGateway, type PowerShellExecutionDiagnostic } from './PowerShellGateway'

function createChild(pid: number): ChildProcess {
  return {
    pid,
    once: vi.fn()
  } as unknown as ChildProcess
}

describe('PowerShellGateway', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.spyOn(process, 'kill').mockImplementation(() => {
      const error = new Error('not found') as NodeJS.ErrnoException
      error.code = 'ESRCH'
      throw error
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('should execute and parse stdout', async () => {
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      callback?.(null, '{"ok":true}', '')
      return createChild(101)
    })

    const gateway = new PowerShellGateway({ concurrency: 1 })
    const result = await gateway.execute('Write-Output ok', {
      parser: (stdout) => JSON.parse(stdout) as { ok: boolean }
    })

    expect(result.ok).toBe(true)
    expect(gateway.getStats().completedCount).toBe(1)
  })

  it.each([
    ['Access is denied', 'Access is denied'],
    ['PROCESS_GENERATION_MISMATCH actual=1700000000001', 'PROCESS_GENERATION_MISMATCH actual=1700000000001'],
    ['\n', 'PowerShell failed (1)']
  ])('classifies command failures using their actual output: %j', async (stderr, expected) => {
    const failure = Object.assign(new Error("Command failed: if ($false) { throw 'PROCESS_GENERATION_MISMATCH' }"), { code: 1 })
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      callback?.(failure, '', stderr)
      return createChild(101)
    })

    const gateway = new PowerShellGateway({ concurrency: 1 })
    await expect(gateway.execute('Write-Output ok')).rejects.toBe(failure)
    expect(getPowerShellFailureText(failure)).toBe(expected)
    expect(gateway.getStats().runningPids).toEqual([])
  })

  it.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
    'serializes the fixed Windows console operations with CIM and preserves the legacy PowerShell paths', async () => {
      const root = mkdtempSync(join(tmpdir(), 'devhub-inventory-'))
      const dir = join(root, 'helpers')
      const helper = join(dir, 'devhub-process-inventory-win32-x64.exe')
      const fields = ['resourcesPath', 'type'] as const
      const original = fields.map(field => Object.getOwnPropertyDescriptor(process, field))
      mkdirSync(dir)
      writeFileSync(helper, '') // execFile is intercepted below; only packaged-path discovery uses this file.
      let helperExists = true
      try {
        Object.defineProperty(process, 'resourcesPath', { configurable: true, value: root })
        Object.defineProperty(process, 'type', { configurable: true, value: 'browser' })
        let pid = 940
        let finishInventory: (() => void) | undefined
        mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
          finishInventory = () => callback(null, 'inventory', '')
          return createChild(++pid)
        }).mockImplementation((_cmd, args, _opts, callback) => {
          callback(null, args[0] ?? '', '')
          return createChild(++pid)
        })
        const gateway = new PowerShellGateway({ concurrency: 1 })
        const options = { packagedProcessInventory: true as const, timeoutMs: 5000 }
        const startedAt = 1_795_879_000_123
        const inventory = gateway.execute('inventory-cim', options)
        const title = gateway.executeResidentConsole({ kind: 'title', pid: 42, startedAt })
        const tail = gateway.executeResidentConsole({ kind: 'tail', pid: 42, startedAt, lines: 80, maxChars: 20_000 })
        expect(gateway.getStats()).toMatchObject({ activeCount: 1, queuedCount: 2, runningPids: [941] })
        expect(mockExecFile).toHaveBeenCalledTimes(1)
        finishInventory?.()
        await expect(inventory).resolves.toBe('inventory')
        await expect(title).resolves.toBe('--console-read-title')
        await expect(tail).resolves.toBe('--console-read-tail')
        expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, runningPids: [] })
        await expect(gateway.execute('ordinary-probe')).resolves.toBe('-NoProfile')
        unlinkSync(helper)
        helperExists = false
        await expect(gateway.executeResidentConsole({ kind: 'title', pid: 42, startedAt }))
          .rejects.toMatchObject({ code: 'E_BRIDGE_SPAWN' })
        await expect(gateway.execute('inventory-cim', options)).resolves.toBe('-NoProfile')
        expect(mockExecFile.mock.calls.map(([binary, args]) => [binary, args])).toEqual([
          [helper, []],
          [helper, ['--console-read-title', '42', '1795879000123']],
          [helper, ['--console-read-tail', '42', '1795879000123', '80', '20000']],
          ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'ordinary-probe']],
          ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'inventory-cim']]
        ])
      } finally {
        fields.forEach((field, index) => {
          const descriptor = original[index]
          if (descriptor) Object.defineProperty(process, field, descriptor)
          else Reflect.deleteProperty(process, field)
        })
        if (helperExists) unlinkSync(helper)
        rmdirSync(dir)
        rmdirSync(root)
      }
    }
  )

  it.each([
    { kind: 'title', pid: 0, startedAt: 123 },
    { kind: 'title', pid: 42, startedAt: 0 },
    { kind: 'title', pid: 42, startedAt: 123.5 },
    { kind: 'tail', pid: 42, startedAt: 123, lines: 0, maxChars: 20_000 },
    { kind: 'tail', pid: 42, startedAt: 123, lines: 501, maxChars: 20_000 },
    { kind: 'tail', pid: 42, startedAt: 123, lines: 80, maxChars: 20_001 }
  ] as const)('rejects invalid resident console values before queuing: %j', async operation => {
    const gateway = new PowerShellGateway()
    await expect(gateway.executeResidentConsole(operation)).rejects.toThrow('E_RESIDENT_CONSOLE_ARGUMENTS')
    expect(mockExecFile).not.toHaveBeenCalled()
    expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, runningPids: [] })
  })

  describe('packaged exact process detail', () => {
    const target = { pid: 42, startedAt: 1_795_879_000_123 }
    const fields = ['platform', 'arch', 'type', 'resourcesPath', 'defaultApp'] as const
    const original = fields.map(field => Object.getOwnPropertyDescriptor(process, field))
    const options = { timeoutMs: 6_000, parseNative: (stdout: string) => stdout || null, assertCurrent: () => {} }
    const exit = (code: number | string) => Object.assign(new Error('helper exited'), { code })
    let root: string
    let dir: string
    let helper: string

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'devhub-deep-'))
      dir = join(root, 'helpers')
      helper = join(dir, 'devhub-process-inventory-win32-x64.exe')
      mkdirSync(dir)
      writeFileSync(helper, '') // execFile is intercepted, but helper discovery uses the real path.
      const values = ['win32', 'x64', 'browser', root, undefined]
      fields.forEach((field, index) => {
        Object.defineProperty(process, field, { configurable: true, value: values[index] })
      })
    })

    afterEach(() => {
      fields.forEach((field, index) => {
        const descriptor = original[index]
        if (descriptor) Object.defineProperty(process, field, descriptor)
        else Reflect.deleteProperty(process, field)
      })
      if (existsSync(helper)) unlinkSync(helper)
      rmdirSync(dir)
      rmdirSync(root)
    })

    it('attempts only a trusted packaged x64 helper and bounded exact target', async () => {
      const gateway = new PowerShellGateway()
      mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
        callback(null, 'complete-row', '')
        return createChild(501)
      })
      for (const candidate of [{ ...target, startedAt: undefined }, { ...target, startedAt: 1.5 }, { ...target, pid: 2 ** 31 }]) {
        expect(gateway.tryExecutePackagedProcessDeepDetail(candidate, 'legacy-detail', options)).toBeNull()
      }
      Object.defineProperty(process, 'defaultApp', { configurable: true, value: true })
      expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options)).toBeNull()
      Object.defineProperty(process, 'defaultApp', { configurable: true, value: undefined })
      Object.defineProperty(process, 'arch', { configurable: true, value: 'arm64' })
      expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options)).toBeNull()
      Object.defineProperty(process, 'arch', { configurable: true, value: 'x64' })

      await expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options))
        .resolves.toEqual({ source: 'native', info: 'complete-row' })
      expect(mockExecFile.mock.calls.map(([binary, argv]) => [binary, argv])).toEqual([
        [helper, ['--process-deep-detail', '42', '1795879000123']]
      ])
      unlinkSync(helper)
      expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options)).toBeNull()
      expect(mockExecFile).toHaveBeenCalledTimes(1)
    })

    it.each([
      [2, 'unsupported'], [20, 'access-denied'], [21, 'field-unavailable'], [22, 'unsupported'],
      [23, 'identity-unavailable'], ['ENOENT', 'helper-unavailable'], [null, 'field-unavailable']
    ] as const)('falls back after a settled native %s (%s)', async (code, fallbackReason) => {
      const gateway = new PowerShellGateway({ concurrency: 1 })
      mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
        callback(code === null ? null : exit(code), '', '')
        return createChild(502)
      }).mockImplementationOnce((_cmd, _args, _opts, callback) => {
        expect(gateway.getStats()).toMatchObject({ activeCount: 1, runningPids: [] })
        callback(null, 'legacy-row', '')
        return createChild(503)
      })

      await expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options))
        .resolves.toEqual({ source: 'powershell', stdout: 'legacy-row', fallbackReason })
      expect(mockExecFile.mock.calls.map(([binary]) => binary)).toEqual([helper, 'powershell.exe'])
      expect(mockExecFile.mock.calls[1]?.[1]).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', 'legacy-detail'])
    })

    it('fails stale or unexpected helper errors without starting PowerShell', async () => {
      const gateway = new PowerShellGateway({ concurrency: 1 })
      const unexpected = exit(1)
      mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
        callback(exit(31), '', 'E_TARGET_GENERATION actual=1795879000124\r\n')
        return createChild(504)
      }).mockImplementationOnce((_cmd, _args, _opts, callback) => {
        callback(unexpected, '', 'unexpected')
        return createChild(505)
      })
      await expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options))
        .rejects.toMatchObject({ name: 'NativeProcessDeepDetailStaleError', actual: target.startedAt + 1 })
      await expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options)).rejects.toBe(unexpected)
      expect(mockExecFile.mock.calls.map(([binary]) => binary)).toEqual([helper, helper])
    })

    it('honors a generation change learned while the helper was running before any fallback', async () => {
      const gateway = new PowerShellGateway({ concurrency: 1 })
      const changed = new Error('inventory indicates a wrong generation')
      let current = true
      mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
        current = false
        callback(exit(20), '', '')
        return createChild(507)
      })
      const pending = gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', {
        ...options,
        assertCurrent: () => { if (!current) throw changed }
      })
      await expect(pending).rejects.toBe(changed)
      expect(mockExecFile).toHaveBeenCalledTimes(1)
    })

    it('retains the gateway reservation through fallback and spends only the original remaining deadline', async () => {
      let now = 0
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      let finishNative: (() => void) | undefined
      mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
        finishNative = () => callback(exit(20), '', '')
        return createChild(510)
      }).mockImplementationOnce((_cmd, _args, opts, callback) => {
        opts.signal.addEventListener('abort', () => callback(new Error('aborted'), '', ''))
        return createChild(511)
      }).mockImplementationOnce((_cmd, _args, _opts, callback) => {
        callback(null, 'other-query', '')
        return createChild(512)
      })
      const gateway = new PowerShellGateway({ concurrency: 1 })
      const pending = gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options)
      const expired = expect(pending).rejects.toMatchObject({ code: 'POWERSHELL_TIMEOUT', timeoutMs: 2_000 })
      const other = gateway.execute('other-query')
      expect(gateway.getStats()).toMatchObject({ activeCount: 1, queuedCount: 1, runningPids: [510] })
      await vi.advanceTimersByTimeAsync(4_000)
      now = 4_000
      finishNative?.()
      await vi.advanceTimersByTimeAsync(1_999)
      expect(gateway.getStats()).toMatchObject({ activeCount: 1, queuedCount: 1, runningPids: [511] })
      await vi.advanceTimersByTimeAsync(1)
      await expired
      await expect(other).resolves.toBe('other-query')
      expect(mockKill).toHaveBeenCalledWith(511, 'SIGKILL', expect.any(Function))
    })

    it.each(['cancel', 'timeout', 'cleanup-blocked'] as const)(
      'does not start a fallback or publish during native %s', async reason => {
        let finishNative: (() => void) | undefined
        let finishKill: ((error?: Error) => void) | undefined
        mockKill.mockImplementationOnce((_pid, _signal, callback) => { finishKill = callback })
        mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
          finishNative = () => callback(exit(21), '', '')
          return createChild(515)
        })
        const gateway = new PowerShellGateway({ concurrency: 1 })
        const controller = new AbortController()
        const pending = gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', { ...options, signal: controller.signal })
        const killed = pending?.catch((error: unknown) => error)
        if (reason === 'timeout') await vi.advanceTimersByTimeAsync(6_000)
        else controller.abort()
        finishNative?.()
        await vi.advanceTimersByTimeAsync(0)
        expect(finishKill).toBeTypeOf('function')
        expect(gateway.getStats()).toMatchObject({ activeCount: 1, runningPids: [515] })
        const cleanupFailure = reason === 'cleanup-blocked' ? new Error('cleanup refused') : undefined
        finishKill?.(cleanupFailure)
        if (cleanupFailure) {
          expect(await killed).toBe(cleanupFailure)
          await expect(gateway.tryExecutePackagedProcessDeepDetail(target, 'legacy-detail', options))
            .rejects.toMatchObject({ code: 'POWERSHELL_CLEANUP_BLOCKED', cause: cleanupFailure })
        } else {
          expect(await killed).toMatchObject(reason === 'timeout' ? { code: 'POWERSHELL_TIMEOUT' } : { name: 'AbortError' })
          expect(gateway.getStats()).toMatchObject({ activeCount: 0, runningPids: [] })
        }
        expect(mockExecFile).toHaveBeenCalledTimes(1)
      }
    )
  })

  it('diagnoses the actual queued provider age separately from its execution without changing the result', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const callbacks = new Map<string, (error: Error | null, stdout: string, stderr: string) => void>()
    let nextPid = 900
    mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
      callbacks.set(String(args.at(-1)), callback)
      return createChild(++nextPid)
    })
    const gateway = new PowerShellGateway({ concurrency: 1 })
    const events: PowerShellExecutionDiagnostic[] = []
    const active = gateway.execute('held')
    const queued = gateway.execute('PRIVATE_SCRIPT', {
      label: 'PRIVATE_LABEL',
      diagnostic: event => events.push(event),
      parser: stdout => JSON.parse(stdout) as { ok: boolean }
    })
    expect(events).toEqual([
      { phase: 'admitted', elapsedMs: 0, queueMs: null },
      { phase: 'queued', elapsedMs: 0, queueMs: null }
    ])
    now = 2000
    callbacks.get('held')!(null, 'ok', '')
    await active
    expect(events.at(-1)).toEqual({ phase: 'started', elapsedMs: 2000, queueMs: 2000 })
    now = 2100
    callbacks.get('PRIVATE_SCRIPT')!(null, '{"ok":true}', '')
    await expect(queued).resolves.toEqual({ ok: true })
    expect(events.at(-1)).toEqual({ phase: 'resolved', elapsedMs: 2100, queueMs: 2000 })
    expect(JSON.stringify(events)).not.toContain('PRIVATE_')
    expect(mockExecFile).toHaveBeenCalledTimes(2)
    expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, completedCount: 2 })
  })

  it('keeps throwing diagnostic observers secondary to the exact provider error and parser result', async () => {
    const failure = new Error('PRIVATE_PROVIDER_ERROR')
    mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
      callback(failure, '', '')
      return createChild(902)
    }).mockImplementationOnce((_cmd, _args, _opts, callback) => {
      callback(null, '7', '')
      return createChild(903)
    })
    const phases: string[] = []
    const diagnostic = (event: PowerShellExecutionDiagnostic): void => {
      phases.push(event.phase)
      throw new Error('observer failure')
    }
    const gateway = new PowerShellGateway({ concurrency: 1 })
    await expect(gateway.execute('failed', { diagnostic })).rejects.toBe(failure)
    await expect(gateway.execute('parsed', { diagnostic, parser: Number })).resolves.toBe(7)
    expect(phases).toEqual(['admitted', 'started', 'rejected', 'admitted', 'started', 'resolved'])
    expect(gateway.getStats()).toMatchObject({ activeCount: 0, failedCount: 1, completedCount: 1 })
  })

  it('reports queued abort without a start and preserves pre-admission refusal', async () => {
    let finish!: (error: Error | null, stdout: string, stderr: string) => void
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      finish = callback
      return createChild(904)
    })
    const gateway = new PowerShellGateway({ concurrency: 1 })
    const active = gateway.execute('held')
    const events: PowerShellExecutionDiagnostic[] = []
    const controller = new AbortController()
    const queued = gateway.execute('never-start', { signal: controller.signal, diagnostic: event => events.push(event) })
    controller.abort()
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect(events.map(event => event.phase)).toEqual(['admitted', 'queued', 'rejected'])
    expect(events.every(event => event.queueMs === null)).toBe(true)
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    const refused: PowerShellExecutionDiagnostic[] = []
    await expect(gateway.execute('already-aborted', { signal: controller.signal, diagnostic: event => refused.push(event) }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(refused.map(event => event.phase)).toEqual(['admitted', 'rejected'])
    finish(null, 'ok', '')
    await active
    await gateway.shutdown()
  })

  it('writes sensitive input to stdin without adding it to the PowerShell command line', async () => {
    const end = vi.fn()
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      queueMicrotask(() => callback?.(null, 'ok', ''))
      return {
        ...createChild(102),
        stdin: { end, once: vi.fn() }
      } as unknown as ChildProcess
    })
    const marker = 'DEVHUB_SECRET_STDIN_MARKER'
    const gateway = new PowerShellGateway({ concurrency: 1 })

    await expect(gateway.execute('$text=[Console]::In.ReadToEnd()', { input: marker })).resolves.toBe('ok')

    expect(mockExecFile.mock.calls[0]?.[1].join(' ')).not.toContain(marker)
    expect(end).toHaveBeenCalledWith(marker, 'utf8')
  })

  it('should abort and kill the process tree on timeout', async () => {
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted')
        abortError.name = 'AbortError'
        callback?.(abortError, '', '')
      })
      return createChild(202)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 25 })
    const promise = gateway.execute('Start-Sleep 10', { label: 'timeout-case' })
    const rejection = expect(promise).rejects.toBeInstanceOf(PowerShellGatewayTimeoutError)

    await vi.advanceTimersByTimeAsync(30)

    await rejection
    expect(mockKill).toHaveBeenCalledWith(202, 'SIGKILL', expect.any(Function))
    expect(gateway.getStats().timedOutCount).toBe(1)
  })

  it('should keep a timed-out child tracked until tree cleanup settles', async () => {
    let settleKill: (() => void) | undefined
    let emitExit: (() => void) | undefined
    mockKill.mockImplementationOnce((_pid, _signal, callback) => {
      settleKill = callback
    })
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted')
        abortError.name = 'AbortError'
        callback?.(abortError, '', '')
      })
      return {
        pid: 203,
        once: vi.fn((_event, callback) => {
          emitExit = callback
        })
      } as unknown as ChildProcess
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 25 })
    const promise = gateway.execute('Start-Sleep 10', { label: 'tracked-timeout' })
    const rejection = expect(promise).rejects.toBeInstanceOf(PowerShellGatewayTimeoutError)

    await vi.advanceTimersByTimeAsync(30)
    emitExit?.()
    expect(gateway.getStats().runningPids).toEqual([203])
    expect(gateway.getStats().timedOutCount).toBe(1)

    settleKill?.()
    await rejection
    expect(gateway.getStats().runningPids).toEqual([])
    expect(gateway.getStats().timedOutCount).toBe(1)
  })

  it('removes an aborted queued request before it can spawn', async () => {
    const callbacks = new Map<string, (error: Error | null, stdout: string, stderr: string) => void>()
    mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
      callbacks.set(String(args.at(-1)), callback)
      return createChild(204)
    })
    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1_000 })
    const active = gateway.execute('active')
    const controller = new AbortController()
    const queued = gateway.execute('queued', { signal: controller.signal })

    controller.abort()
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    expect(gateway.getStats().queuedCount).toBe(0)
    callbacks.get('active')?.(null, 'ok', '')
    await active
    expect(mockExecFile).toHaveBeenCalledTimes(1)
  })

  it('awaits process-tree cleanup when the caller aborts an active request', async () => {
    let settleKill: (() => void) | undefined
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { settleKill = callback })
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        callback?.(error, '', '')
      })
      return createChild(205)
    })
    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1_000 })
    const controller = new AbortController()
    const promise = gateway.execute('active-abort', { signal: controller.signal })

    controller.abort()
    await vi.runAllTicks()
    expect(gateway.getStats().runningPids).toEqual([205])
    settleKill?.()
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(gateway.getStats().runningPids).toEqual([])
    expect(gateway.getStats().abortedCount).toBe(1)
  })

  it.each(['timeout', 'caller-abort'] as const)('blocks replacement children after %s cleanup fails', async (reason) => {
    const cleanupFailure = Object.assign(new Error('tree cleanup denied'), { code: 5 })
    let settleKill: ((error?: Error) => void) | undefined
    let emitExit: (() => void) | undefined
    let nextPid = 209
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { settleKill = callback })
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        callback?.(error, '', '')
      })
      return {
        pid: nextPid++,
        once: vi.fn((_event: string, listener: () => void) => { emitExit = listener })
      } as unknown as ChildProcess
    })
    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 25 })
    const controller = new AbortController()
    const active = gateway.execute('active', { signal: controller.signal }).catch((error: unknown) => error)
    const events: PowerShellExecutionDiagnostic[] = []
    const queued = gateway.execute('queued', { diagnostic: event => events.push(event) }).catch((error: unknown) => error)
    const interactive = gateway.execute('interactive', { priority: 'interactive' }).catch((error: unknown) => error)

    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(30)
    else controller.abort()
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    expect(gateway.getStats().runningPids).toEqual([209])
    settleKill?.(cleanupFailure)

    expect(await active).toBe(cleanupFailure)
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    const blocked = await queued
    expect(blocked).toMatchObject({ name: 'PowerShellGatewayCleanupBlockedError', code: 'POWERSHELL_CLEANUP_BLOCKED', cause: cleanupFailure })
    expect(await interactive).toBe(blocked)
    expect(events.map(event => event.phase)).toEqual(['admitted', 'queued', 'rejected'])
    expect(events.every(event => event.queueMs === null)).toBe(true)
    for (const priority of ['normal', 'interactive'] as const) {
      await expect(gateway.execute('later', { priority })).rejects.toBe(blocked)
    }
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await expect(gateway.execute('cancelled', { signal: alreadyAborted.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(gateway.getStats()).toMatchObject({
      activeCount: 1,
      queuedCount: 0,
      runningPids: [209],
      timedOutCount: reason === 'timeout' ? 1 : 0,
      abortedCount: reason === 'caller-abort' ? 1 : 0
    })
    emitExit?.()
    expect(gateway.getStats().runningPids).toEqual([209])

    await expect(gateway.shutdown()).resolves.toBe(1)
    expect(mockKill.mock.calls.map(call => call[0])).toEqual([209, 209])
    expect(mockExecFile).toHaveBeenCalledTimes(1)
    expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, runningPids: [] })
  })

  it.each([
    { reason: 'caller-abort', cleanup: 'success' },
    { reason: 'caller-abort', cleanup: 'error' },
    { reason: 'caller-abort', cleanup: 'timeout' },
    { reason: 'timeout', cleanup: 'success' },
    { reason: 'timeout', cleanup: 'error' },
    { reason: 'timeout', cleanup: 'timeout' }
  ] as const)('owns the success-callback race through cleanup ($reason, $cleanup)', async ({ reason, cleanup }) => {
    const cleanupFailure = Object.assign(new Error('original cleanup denied'), { code: 5 })
    let settleExec: (() => void) | undefined
    let settleKill: ((error?: Error) => void) | undefined
    let nextPid = 92000
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { settleKill = callback })
    mockExecFile.mockImplementationOnce((_cmd, _args, _opts, callback) => {
      // Node's natural-exit race can complete successfully without an AbortError.
      settleExec = () => callback(null, 'late-success', '')
      return createChild(++nextPid)
    }).mockImplementation((_cmd, _args, _opts, callback) => {
      callback(null, 'replacement', '')
      return createChild(++nextPid)
    })
    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 100_000 })
    const controller = new AbortController()
    const parser = vi.fn((stdout: string) => `parsed:${stdout}`)
    const active = gateway.execute('race', { signal: controller.signal, timeoutMs: reason === 'timeout' ? 25 : 100_000, parser }).catch((error: unknown) => error)
    const queued = gateway.execute('queued').catch((error: unknown) => error)
    const interactive = gateway.execute('interactive', { priority: 'interactive' }).catch((error: unknown) => error)
    let settled = false
    void active.then(() => { settled = true })

    try {
      if (reason === 'timeout') await vi.advanceTimersByTimeAsync(30)
      else controller.abort()
      settleExec?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      expect(parser).not.toHaveBeenCalled()
      expect(mockExecFile).toHaveBeenCalledTimes(1)
      expect(gateway.getStats()).toMatchObject({ activeCount: 1, queuedCount: 2, runningPids: [92001], completedCount: 0 })
      await vi.advanceTimersByTimeAsync(100)
      expect(settled).toBe(false)

      if (cleanup === 'timeout') await vi.advanceTimersByTimeAsync(5000)
      else settleKill?.(cleanup === 'error' ? cleanupFailure : undefined)
      const result = await active
      expect(parser).not.toHaveBeenCalled()
      if (cleanup === 'success') {
        expect(result).toMatchObject(reason === 'timeout' ? { code: 'POWERSHELL_TIMEOUT' } : { name: 'AbortError' })
        expect(await interactive).toBe('replacement')
        expect(await queued).toBe('replacement')
        await expect(gateway.execute('later')).resolves.toBe('replacement')
        expect(mockExecFile).toHaveBeenCalledTimes(4)
        expect(gateway.getStats()).toMatchObject({ activeCount: 0, queuedCount: 0, runningPids: [], completedCount: 3 })
      } else {
        if (cleanup === 'error') expect(result).toBe(cleanupFailure)
        else expect(result).toMatchObject({ message: expect.stringContaining('cleanup timed out') })
        const blocked = await queued
        expect(blocked).toMatchObject({ code: 'POWERSHELL_CLEANUP_BLOCKED', cause: result })
        expect(await interactive).toBe(blocked)
        for (const priority of ['normal', 'interactive'] as const) {
          await expect(gateway.execute('later', { priority })).rejects.toBe(blocked)
        }
        expect(mockExecFile).toHaveBeenCalledTimes(1)
        expect(gateway.getStats()).toMatchObject({ activeCount: 1, queuedCount: 0, runningPids: [92001], completedCount: 0 })
      }
      expect(gateway.getStats()).toMatchObject({ timedOutCount: reason === 'timeout' ? 1 : 0, abortedCount: reason === 'caller-abort' ? 1 : 0 })
    } finally {
      settleKill?.()
      await gateway.shutdown()
      await Promise.all([active, queued, interactive])
    }
  })

  it('retains the singleton and original cause after a success-callback race cleanup failure', async () => {
    const cleanupFailure = Object.assign(new Error('singleton cleanup denied'), { code: 5 })
    let settleExec: (() => void) | undefined
    let settleKill: ((error?: Error) => void) | undefined
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { settleKill = callback })
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      settleExec = () => callback(null, 'late-success', '')
      return createChild(92010)
    })
    const gateway = getPowerShellGateway()
    const controller = new AbortController()
    const active = gateway.execute('race-singleton', { signal: controller.signal, timeoutMs: 100_000 }).catch((error: unknown) => error)
    let settled = false
    void active.then(() => { settled = true })
    try {
      controller.abort()
      settleExec?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      settleKill?.(cleanupFailure)
      expect(await active).toBe(cleanupFailure)
      expect(getPowerShellGateway()).toBe(gateway)
      await expect(getPowerShellGateway().execute('later')).rejects.toMatchObject({ code: 'POWERSHELL_CLEANUP_BLOCKED', cause: cleanupFailure })
      expect(gateway.getStats()).toMatchObject({ activeCount: 1, runningPids: [92010], completedCount: 0 })
      expect(mockExecFile).toHaveBeenCalledTimes(1)
    } finally {
      settleKill?.()
      await shutdownPowerShellGateway()
      await active
    }
  })

  it('keeps shutdown ownership until an exited process tree is verified', async () => {
    let emitExit: (() => void) | undefined
    let settleKill: (() => void) | undefined
    const shutdownEvents: string[] = []
    mockKill.mockImplementationOnce((_pid, _signal, callback) => {
      shutdownEvents.push('tree-kill')
      settleKill = callback
    })
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        shutdownEvents.push('abort')
        const error = new Error('aborted')
        error.name = 'AbortError'
        callback?.(error, '', '')
      })
      return {
        pid: 206,
        once: vi.fn((_event, listener) => {
          emitExit = listener
        })
      } as unknown as ChildProcess
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1_000 })
    const activePromise = gateway.execute('Start-Sleep 10', { label: 'shutdown-exit-race' }).catch(() => undefined)

    const shutdownPromise = gateway.shutdown()
    expect(shutdownEvents).toEqual(['tree-kill'])
    emitExit?.()
    settleKill?.()

    await expect(shutdownPromise).resolves.toBe(1)
    expect(shutdownEvents).toEqual(['tree-kill', 'abort'])
    await activePromise
    expect(gateway.getStats().runningPids).toEqual([])
  })

  it('accepts taskkill missing-root only after the exact child exits', async () => {
    // This fixture exercises Windows taskkill code128 even when the unit runner is Linux.
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' })
    try {
      let emitExit: (() => void) | undefined
      let settleKill: ((error?: Error) => void) | undefined
      mockKill.mockImplementationOnce((_pid, _signal, callback) => {
        settleKill = callback
      })
      mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
        opts.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          callback?.(error, '', '')
        })
        return {
          pid: 208,
          once: vi.fn((_event, listener) => {
            emitExit = listener
          })
        } as unknown as ChildProcess
      })

      const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1_000 })
      const activePromise = gateway.execute('Write-Output done', { label: 'missing-root-race' }).catch(() => undefined)
      const shutdownPromise = gateway.shutdown()
      let shutdownSettled = false
      void shutdownPromise.then(
        () => { shutdownSettled = true },
        () => { shutdownSettled = true }
      )
      const missingRoot = Object.assign(new Error('process not found'), { code: 128 })

      settleKill?.(missingRoot)
      await vi.advanceTimersByTimeAsync(25)
      expect(shutdownSettled).toBe(false)
      emitExit?.()
      await vi.advanceTimersByTimeAsync(25)

      await expect(shutdownPromise).resolves.toBe(1)
      await activePromise
      expect(gateway.getStats().runningPids).toEqual([])
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('fails closed when tree-kill errors after the root process exits', async () => {
    let settleKill: ((error?: Error) => void) | undefined
    let settleExec: (() => void) | undefined
    mockKill.mockImplementationOnce((_pid, _signal, callback) => {
      settleKill = callback
    })
    mockExecFile.mockImplementation((_cmd, _args, _opts, callback) => {
      settleExec = () => callback?.(new Error('process exited'), '', '')
      return createChild(207)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1_000 })
    const activePromise = gateway.execute('Start-Sleep 10', { label: 'tree-kill-error' }).catch(() => undefined)
    const shutdownPromise = gateway.shutdown()

    settleKill?.(new Error('tree cleanup failed'))

    await expect(shutdownPromise).rejects.toThrow('tree cleanup failed')
    settleExec?.()
    await activePromise
    expect(gateway.getStats().runningPids).toEqual([207])
  })

  it('fails closed and retains ownership when tree-kill cannot prove process exit', async () => {
    mockKill.mockImplementationOnce(() => undefined)
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted')
        abortError.name = 'AbortError'
        callback?.(abortError, '', '')
      })
      return createChild(404)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1000 })
    const activePromise = gateway.execute('Start-Sleep 10', { label: 'shutdown-case' }).catch(() => undefined)

    const shutdownPromise = gateway.shutdown()
    const rejection = expect(shutdownPromise).rejects.toThrow('cleanup timed out')
    await vi.advanceTimersByTimeAsync(5_100)

    await rejection
    await activePromise
    expect(gateway.getStats().runningPids).toEqual([404])
  })

  it('retains the shared gateway until shutdown cleanup is verified', async () => {
    const cleanupFailure = Object.assign(new Error('tree cleanup denied'), { code: 5 })
    mockKill.mockImplementationOnce((_pid, _signal, callback) => { callback?.(cleanupFailure) })
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        callback?.(error, '', '')
      })
      return createChild(211)
    })
    const gateway = getPowerShellGateway()
    const active = gateway.execute('active').catch(() => undefined)

    try {
      await expect(shutdownPowerShellGateway()).rejects.toBe(cleanupFailure)
      expect(getPowerShellGateway()).toBe(gateway)
      await expect(getPowerShellGateway().execute('later')).rejects.toThrow('shutting down')
      expect(gateway.getStats().runningPids).toEqual([211])
      expect(mockExecFile).toHaveBeenCalledTimes(1)
    } finally {
      await gateway.shutdown()
      await active
      await shutdownPowerShellGateway()
    }
  })

  it('should reject when queue capacity is exhausted', async () => {
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted')
        abortError.name = 'AbortError'
        callback?.(abortError, '', '')
      })
      return createChild(303)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, maxQueue: 1, defaultTimeoutMs: 1000 })

    const activePromise = gateway.execute('first', { label: 'first' })
    const queuedPromise = gateway.execute('second', { label: 'second' })
    const activeRejection = expect(activePromise).rejects.toBeDefined()
    const queuedRejection = expect(queuedPromise).rejects.toBeDefined()

    await expect(gateway.execute('third', { label: 'third' })).rejects.toBeInstanceOf(PowerShellGatewayQueueFullError)

    await gateway.shutdown()
    await activeRejection
    await queuedRejection
  })

  it('should run an interactive request before already queued background work', async () => {
    const callbacks = new Map<string, (error: Error | null, stdout: string, stderr: string) => void>()
    const started: string[] = []
    let nextPid = 500
    mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
      const script = String(args.at(-1))
      started.push(script)
      callbacks.set(script, callback)
      nextPid += 1
      return createChild(nextPid)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, defaultTimeoutMs: 1000 })
    const active = gateway.execute('active')
    const background = gateway.execute('background')
    const interactive = gateway.execute('interactive', { priority: 'interactive' })

    expect(started).toEqual(['active'])
    callbacks.get('active')?.(null, 'active-ok', '')
    await active
    await vi.runAllTicks()
    expect(started).toEqual(['active', 'interactive'])

    callbacks.get('interactive')?.(null, 'interactive-ok', '')
    await interactive
    await vi.runAllTicks()
    expect(started).toEqual(['active', 'interactive', 'background'])

    callbacks.get('background')?.(null, 'background-ok', '')
    await expect(background).resolves.toBe('background-ok')
  })

  it('should reserve the final queue slot for interactive work', async () => {
    mockExecFile.mockImplementation((_cmd, _args, opts, callback) => {
      opts.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted')
        abortError.name = 'AbortError'
        callback?.(abortError, '', '')
      })
      return createChild(700)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, maxQueue: 2, defaultTimeoutMs: 1000 })
    const active = gateway.execute('active').catch(() => undefined)
    const background = gateway.execute('background').catch(() => undefined)

    await expect(gateway.execute('background-overflow')).rejects.toBeInstanceOf(PowerShellGatewayQueueFullError)
    const interactive = gateway.execute('interactive', { priority: 'interactive' }).catch(() => undefined)
    expect(gateway.getStats().queuedCount).toBe(2)

    await gateway.shutdown()
    await Promise.all([active, background, interactive])
  })

  it('should preempt queued background work when interactive capacity is full', async () => {
    const callbacks = new Map<string, (error: Error | null, stdout: string, stderr: string) => void>()
    const started: string[] = []
    let nextPid = 800
    mockExecFile.mockImplementation((_cmd, args, _opts, callback) => {
      const script = String(args.at(-1))
      started.push(script)
      callbacks.set(script, callback)
      nextPid += 1
      return createChild(nextPid)
    })

    const gateway = new PowerShellGateway({ concurrency: 1, maxQueue: 3, defaultTimeoutMs: 1000 })
    const active = gateway.execute('active')
    const backgroundOne = gateway.execute('background-one')
    const backgroundTwo = gateway.execute('background-two')
    const backgroundTwoRejection = expect(backgroundTwo).rejects.toBeInstanceOf(PowerShellGatewayQueueFullError)
    const interactiveOne = gateway.execute('interactive-one', { priority: 'interactive' })
    const interactiveTwo = gateway.execute('interactive-two', { priority: 'interactive' })

    expect(gateway.getStats().queuedCount).toBe(3)
    await backgroundTwoRejection
    expect(started).toEqual(['active'])

    callbacks.get('active')?.(null, 'active-ok', '')
    await active
    await vi.runAllTicks()
    expect(started).toEqual(['active', 'interactive-one'])

    callbacks.get('interactive-one')?.(null, 'interactive-one-ok', '')
    await interactiveOne
    await vi.runAllTicks()
    expect(started).toEqual(['active', 'interactive-one', 'interactive-two'])

    callbacks.get('interactive-two')?.(null, 'interactive-two-ok', '')
    await interactiveTwo
    await vi.runAllTicks()
    expect(started).toEqual(['active', 'interactive-one', 'interactive-two', 'background-one'])

    callbacks.get('background-one')?.(null, 'background-one-ok', '')
    await expect(backgroundOne).resolves.toBe('background-one-ok')
    expect(started).not.toContain('background-two')
  })
})
