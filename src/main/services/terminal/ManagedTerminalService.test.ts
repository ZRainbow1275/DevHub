import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManagedTerminalService } from './ManagedTerminalService'

class FakePty {
  readonly pid = 4242
  readonly writes: string[] = []
  readonly resizes: Array<{ cols: number; rows: number }> = []
  killed = false
  deferKillUntilReady = false
  private killPending = false
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()

  get dataListenerCount(): number {
    return this.dataListeners.size
  }

  get exitListenerCount(): number {
    return this.exitListeners.size
  }

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener)
    return { dispose: () => this.dataListeners.delete(listener) }
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
    this.exitListeners.add(listener)
    return { dispose: () => this.exitListeners.delete(listener) }
  }

  write(data: string): void {
    this.writes.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows })
  }

  kill(): void {
    if (this.deferKillUntilReady) {
      this.killPending = true
      return
    }
    this.completeKill()
  }

  markReady(): void {
    this.deferKillUntilReady = false
    if (this.killPending) this.completeKill()
  }

  private completeKill(): void {
    this.killPending = false
    this.killed = true
    queueMicrotask(() => this.emitExit(0))
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) listener(data)
  }

  emitExit(exitCode: number, signal?: number): void {
    for (const listener of this.exitListeners) listener({ exitCode, signal })
  }
}

describe('ManagedTerminalService', () => {
  const tempPaths: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(tempPaths.splice(0).map(path => rm(path, { recursive: true, force: true })))
  })

  it('owns a real PTY lifecycle contract with output, input, resize, read-tail, and exit', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const outputEvents = vi.fn()
    const exitEvents = vi.fn()
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt: async pid => pid === pty.pid ? 1_234_567 : null,
      onOutput: outputEvents,
      onExit: exitEvents
    })

    const created = await service.create({ cwd, confirmedBy: 'vitest', cols: 90, rows: 24 })
    expect(created).toMatchObject({
      ok: true,
      available: true,
      session: {
        pid: 4242,
        cwd,
        status: 'running',
        cols: 90,
        rows: 24,
        processStartedAt: 1_234_567
      }
    })
    const sessionId = created.session?.id
    expect(sessionId).toEqual(expect.any(String))
    if (!sessionId) throw new Error('managed terminal session was not created')

    pty.emitData('ready\r\n')
    await vi.runAllTimersAsync()
    expect(outputEvents).toHaveBeenCalledWith(expect.objectContaining({ sessionId, data: 'ready\r\n', sequence: 1 }))
    expect(service.read({ sessionId, maxChars: 100 })).toMatchObject({ ok: true, text: 'ready\r\n' })

    expect(service.write({ sessionId, data: 'echo hello\r' }).ok).toBe(true)
    expect(pty.writes).toEqual(['echo hello\r'])
    expect(service.resize({ sessionId, cols: 120, rows: 40 })).toMatchObject({
      ok: true,
      session: { cols: 120, rows: 40 }
    })
    expect(pty.resizes).toEqual([{ cols: 120, rows: 40 }])

    pty.emitExit(0)
    expect(exitEvents).toHaveBeenCalledWith(expect.objectContaining({ sessionId, exitCode: 0 }))
    expect(service.list().sessions[0]).toMatchObject({ id: sessionId, status: 'exited', exitCode: 0 })
    expect(service.write({ sessionId, data: 'late' })).toMatchObject({ ok: false, error: 'E_MANAGED_TERMINAL_NOT_RUNNING' })
  })

  it('distinguishes accepted PowerShell commands from an idle owned PTY without counting input as execution', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-activity-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn(() => pty)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn }),
      resolveShellProfile: () => ({ shell: 'powershell', available: true, profileKind: 'powershell', displayLabel: 'Windows PowerShell', command: 'powershell.exe' })
    })
    try {
      const created = await service.create({ cwd, shell: 'powershell', confirmedBy: 'vitest' })
      if (!created.session) throw new Error('owned terminal missing')
      const args = (spawn.mock.calls as unknown as Array<[string, string[]]>)[0][1]
      const script = Buffer.from(args[3], 'base64').toString('utf16le')
      const nonce = script.match(/DevHub;([a-f0-9-]+);/)?.[1]
      if (!nonce) throw new Error('session-scoped marker missing')
      const marker = (state: string) => `\x1b]633;DevHub;${nonce};${state}\x07`
      expect(service.getOwnedWork()).toMatchObject([{ state: 'unknown' }])
      pty.emitData(marker('idle'))
      expect(service.getOwnedWork()).toEqual([])
      expect(service.hasOwnedTerminalResources()).toBe(true)
      expect(service.holdDrainedTerminal()).toBeNull()
      service.write({ sessionId: created.session.id, data: 'Start-Sleep 4\r' })
      expect(service.getOwnedWork()).toMatchObject([{ state: 'unknown' }])
      pty.emitData(marker('active'))
      expect(service.getOwnedWork()).toMatchObject([{ state: 'active', evidence: 'pty-lifecycle' }])
      pty.emitData(marker('idle'))
      expect(service.getOwnedWork()).toEqual([])
      expect(service.read({ sessionId: created.session.id })).toMatchObject({ text: '' })
      pty.emitExit(0)
      expect(service.getOwnedWork()).toEqual([])
      expect(service.hasOwnedTerminalResources()).toBe(false)
    } finally { await service.dispose() }
  })

  it('tracks an ordinary pending shell and fences new PTY creation during workbench handoff', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-fence-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn(() => pty)
    let ready: () => void = () => { throw new Error('PTY load not started') }
    const loaded = new Promise<void>(resolve => { ready = resolve })
    const service = new ManagedTerminalService({
      loadPty: async () => { await loaded; return { spawn } },
      resolveShellProfile: () => ({ shell: 'cmd', available: true, profileKind: 'cmd', displayLabel: 'Command Prompt', command: 'cmd.exe' })
    })
    try {
      const input = { cwd, shell: 'cmd' as const, confirmedBy: 'vitest' }
      const pending = service.create(input)
      expect(service.hasOwnedTerminalResources()).toBe(true)
      expect(service.holdDrainedTerminal()).toBeNull()
      expect(spawn).not.toHaveBeenCalled()
      ready()
      expect(await pending).toMatchObject({ ok: true })
      expect(spawn).toHaveBeenCalledOnce()
      pty.emitExit(0)

      const release = service.holdDrainedTerminal()
      if (!release) throw new Error('drained terminal must admit the fence')
      expect(service.holdDrainedTerminal()).toBeNull()
      expect(await service.create(input)).toMatchObject({ ok: false, error: 'E_WORKBENCH_RESIDENT_HANDOFF' })
      release()
      const nextRelease = service.holdDrainedTerminal()
      if (!nextRelease) throw new Error('fence must be reusable after release')
      release()
      expect(await service.create(input)).toMatchObject({ ok: false, error: 'E_WORKBENCH_RESIDENT_HANDOFF' })
      expect(spawn).toHaveBeenCalledOnce()
      nextRelease()
      expect(await service.create(input)).toMatchObject({ ok: true })
      expect(spawn).toHaveBeenCalledTimes(2)
      pty.emitExit(0)
    } finally { ready(); await service.dispose() }
  })

  it('reports exact shell profiles and echoes the resolved Git Bash identity on the session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-profile-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn(() => pty)
    const resolveShellProfile = vi.fn((shell: 'default' | 'pwsh' | 'powershell' | 'cmd' | 'bash') => {
      if (shell === 'bash') {
        return {
          shell,
          available: true,
          profileKind: 'git-bash' as const,
          displayLabel: 'Git Bash',
          command: 'C:/Program Files/Git/bin/bash.exe'
        }
      }
      return {
        shell,
        available: shell === 'default' || shell === 'cmd',
        profileKind: shell === 'default' || shell === 'cmd' ? 'cmd' as const : shell,
        displayLabel: shell === 'default' || shell === 'cmd' ? 'Command Prompt' : shell,
        command: shell === 'default' || shell === 'cmd' ? 'C:/Windows/System32/cmd.exe' : null,
        ...(shell === 'default' || shell === 'cmd' ? {} : { reason: 'not found' })
      }
    })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn }),
      resolveShellProfile
    })

    await expect(service.capabilities()).resolves.toMatchObject({
      available: true,
      profiles: expect.arrayContaining([
        { shell: 'bash', available: true, profileKind: 'git-bash', displayLabel: 'Git Bash' },
        expect.objectContaining({ shell: 'pwsh', available: false, reason: 'not found' })
      ])
    })
    const created = await service.create({ cwd, shell: 'bash', confirmedBy: 'vitest' })

    expect(spawn).toHaveBeenCalledWith(
      'C:/Program Files/Git/bin/bash.exe',
      [],
      expect.objectContaining({ cwd })
    )
    expect(created).toMatchObject({
      ok: true,
      session: {
        shell: 'bash',
        resolvedProfileKind: 'git-bash',
        displayLabel: 'Git Bash'
      }
    })
    await service.dispose()
  })

  it('refuses an unavailable selected shell before spawning a PTY', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-profile-unavailable-'))
    tempPaths.push(cwd)
    const spawn = vi.fn(() => new FakePty())
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn }),
      resolveShellProfile: shell => ({
        shell,
        available: false,
        profileKind: shell === 'bash' ? 'bash' : 'system-default',
        displayLabel: shell === 'bash' ? 'Bash' : 'System Default',
        command: null,
        reason: `not found:${shell}`
      })
    })

    await expect(service.create({ cwd, shell: 'bash', confirmedBy: 'vitest' })).resolves.toMatchObject({
      ok: false,
      available: false,
      error: 'not found:bash'
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports an exited session when the managed-session limit evicts it', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-prune-'))
    tempPaths.push(cwd)
    const ptys: FakePty[] = []
    const onSessionPruned = vi.fn()
    const service = new ManagedTerminalService({
      loadPty: async () => ({
        spawn: () => {
          const pty = new FakePty()
          ptys.push(pty)
          return pty
        }
      }),
      onSessionPruned
    })

    const first = await service.create({ cwd, confirmedBy: 'vitest' })
    const firstSessionId = first.session?.id
    if (!firstSessionId) throw new Error('first managed terminal session was not created')
    ptys[0].emitExit(0)

    for (let index = 1; index < 20; index += 1) {
      expect((await service.create({ cwd, confirmedBy: 'vitest' })).ok).toBe(true)
    }
    expect(service.list().sessions).toHaveLength(20)

    expect((await service.create({ cwd, confirmedBy: 'vitest' })).ok).toBe(true)
    expect(onSessionPruned).toHaveBeenCalledOnce()
    expect(onSessionPruned).toHaveBeenCalledWith(firstSessionId)
    expect(service.getSession(firstSessionId)).toBeNull()
    expect(service.list().sessions).toHaveLength(20)
    await service.dispose()
  })

  it('enforces the managed-session limit across concurrent creates', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-concurrent-limit-'))
    tempPaths.push(cwd)
    const ptys: FakePty[] = []
    const service = new ManagedTerminalService({
      loadPty: async () => ({
        spawn: () => {
          const pty = new FakePty()
          ptys.push(pty)
          return pty
        }
      })
    })

    const results = await Promise.all(Array.from(
      { length: 25 },
      () => service.create({ cwd, confirmedBy: 'vitest' })
    ))

    expect(results.filter(result => result.ok)).toHaveLength(20)
    expect(results.filter(result => result.error === 'E_MANAGED_TERMINAL_LIMIT')).toHaveLength(5)
    expect(ptys).toHaveLength(20)
    await service.dispose()
  })

  it('retries a transient process-generation lookup without polling the terminal body', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-generation-retry-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const resolveProcessStartedAt = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(1_234_567)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt
    })

    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')
    expect(created.session?.processStartedAt).toBeUndefined()

    await vi.advanceTimersByTimeAsync(250)

    expect(resolveProcessStartedAt).toHaveBeenCalledTimes(2)
    expect(service.getSession(sessionId)?.processStartedAt).toBe(1_234_567)
    await service.dispose()
  })

  it('stops process-generation lookup after the initial attempt and two bounded retries', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-generation-retry-bound-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const resolveProcessStartedAt = vi.fn(async () => null)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt
    })

    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    await vi.advanceTimersByTimeAsync(1_250)
    expect(resolveProcessStartedAt).toHaveBeenCalledTimes(3)
    expect(service.getSession(sessionId)?.processStartedAt).toBeUndefined()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(resolveProcessStartedAt).toHaveBeenCalledTimes(3)
    await service.dispose()
  })

  it('does not bind a late process-generation result to an exited session or a new same-PID session', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-generation-late-'))
    tempPaths.push(cwd)
    const firstPty = new FakePty()
    const secondPty = new FakePty()
    let spawnCount = 0
    let resolveLateLookup!: (value: number | null) => void
    let lookupCount = 0
    const resolveProcessStartedAt = vi.fn(async () => {
      lookupCount += 1
      if (lookupCount === 1) return null
      if (lookupCount === 2) {
        return await new Promise<number | null>(resolve => {
          resolveLateLookup = resolve
        })
      }
      return 2_345_678
    })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => spawnCount++ === 0 ? firstPty : secondPty }),
      resolveProcessStartedAt
    })

    const first = await service.create({ cwd, confirmedBy: 'vitest' })
    const firstSessionId = first.session?.id
    if (!firstSessionId) throw new Error('first managed terminal session was not created')
    await vi.advanceTimersByTimeAsync(250)
    expect(resolveProcessStartedAt).toHaveBeenCalledTimes(2)

    firstPty.emitExit(0)
    const second = await service.create({ cwd, confirmedBy: 'vitest' })
    const secondSessionId = second.session?.id
    if (!secondSessionId) throw new Error('second managed terminal session was not created')
    expect(second.session?.pid).toBe(first.session?.pid)
    expect(second.session?.processStartedAt).toBe(2_345_678)

    resolveLateLookup(1_234_567)
    await Promise.resolve()
    await Promise.resolve()

    expect(service.getSession(firstSessionId)).toMatchObject({ status: 'exited' })
    expect(service.getSession(firstSessionId)?.processStartedAt).toBeUndefined()
    expect(service.getSession(secondSessionId)).toMatchObject({
      status: 'running',
      processStartedAt: 2_345_678
    })
    await service.dispose()
  })

  it('bounds retained output and coalesces a one-megabyte tiny-chunk burst', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-burst-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const outputEvents = vi.fn()
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      onOutput: outputEvents
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    const chunks = Array.from({ length: 10_240 }, (_, index) => (
      `${String(index).padStart(5, '0')}:${'x'.repeat(122)}`
    ))
    const expected = chunks.join('')
    expect(expected.length).toBeGreaterThan(1024 * 1024)

    for (const chunk of chunks) pty.emitData(chunk)
    await vi.runAllTimersAsync()

    const events = outputEvents.mock.calls.map(([event]) => event)
    expect(events.length).toBeLessThanOrEqual(20)
    expect(events.map(event => event.data).join('')).toBe(expected)
    expect(events.at(-1)?.sequence).toBe(chunks.length)
    expect(service.read({ sessionId, maxChars: 200_000 })).toMatchObject({
      ok: true,
      text: expected.slice(-200_000),
      sequence: chunks.length,
      truncated: true
    })
    expect(service.read({ sessionId, maxChars: 200_000, afterSequence: chunks.length - 1 })).toMatchObject({
      text: chunks.at(-1),
      sequence: chunks.length,
      truncated: false
    })
    expect(service.read({ sessionId, maxChars: 200_000, afterSequence: 0 })).toMatchObject({
      text: expected.slice(-200_000),
      sequence: chunks.length,
      truncated: true
    })
  })

  it('splits one oversized PTY chunk before renderer delivery', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-large-chunk-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const outputEvents = vi.fn()
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      onOutput: outputEvents
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')
    const output = 'x'.repeat(1024 * 1024)

    pty.emitData(output)
    await vi.runAllTimersAsync()

    const events = outputEvents.mock.calls.map(([event]) => event)
    expect(events).toHaveLength(16)
    expect(events.every(event => event.data.length <= 64 * 1024)).toBe(true)
    expect(events.map(event => event.data).join('')).toBe(output)
    expect(service.read({ sessionId, maxChars: 200_000 })).toMatchObject({
      text: output.slice(-200_000),
      sequence: 16
    })
  })

  it('flushes pending output before read and exit without duplicating the sequence', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-flush-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const order: string[] = []
    const outputStatuses: string[] = []
    const outputEvents = vi.fn((event: { data: string }) => {
      order.push(`output:${event.data}`)
      outputStatuses.push(service.list().sessions[0]?.status ?? 'missing')
    })
    const exitEvents = vi.fn(() => order.push('exit'))
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      onOutput: outputEvents,
      onExit: exitEvents
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    pty.emitData('before-read')
    expect(service.read({ sessionId, maxChars: 100 })).toMatchObject({
      text: 'before-read',
      sequence: 1
    })
    expect(outputEvents).toHaveBeenCalledTimes(1)

    pty.emitData('before-exit')
    pty.emitExit(0)
    expect(order).toEqual(['output:before-read', 'output:before-exit', 'exit'])
    expect(outputStatuses).toEqual(['running', 'exited'])
    expect(outputEvents.mock.calls.map(([event]) => event.data).join('')).toBe('before-readbefore-exit')
    await vi.runAllTimersAsync()
    expect(outputEvents).toHaveBeenCalledTimes(2)
  })

  it('does not synchronously audit successful terminal input batches or duplicate identical resizes', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-input-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const audit = vi.fn()
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      audit
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest', cols: 90, rows: 24 })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')
    audit.mockClear()

    for (let index = 0; index < 100; index += 1) {
      expect(service.write({ sessionId, data: 'x' }).ok).toBe(true)
    }
    expect(audit).not.toHaveBeenCalled()

    expect(service.resize({ sessionId, cols: 90, rows: 24 }).ok).toBe(true)
    expect(service.resize({ sessionId, cols: 120, rows: 40 }).ok).toBe(true)
    expect(service.resize({ sessionId, cols: 120, rows: 40 }).ok).toBe(true)
    expect(pty.resizes).toEqual([{ cols: 120, rows: 40 }])
  })

  it('closes the owned ConPTY through the node-pty handle without a raw PID kill', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-close-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const onExit = vi.fn()
    const outputStatuses: string[] = []
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt: async () => 1_234_567,
      onOutput: () => outputStatuses.push(service.list().sessions[0]?.status ?? 'missing'),
      onExit
    })
    const created = await service.create({ cwd, toolType: 'codex', confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    pty.emitData('final close tail')
    await expect(service.close({ sessionId, confirmedBy: 'vitest-close' })).resolves.toMatchObject({
      ok: true,
      sessionId,
      session: {
        status: 'exited',
        exitCode: 0,
        signal: null
      }
    })
    expect(outputStatuses).toEqual(['exited'])
    expect(onExit).toHaveBeenCalledWith(expect.objectContaining({
      sessionId,
      exitCode: 0,
      signal: null
    }))
    expect(pty.killed).toBe(true)
    expect(pty.dataListenerCount).toBe(0)
    expect(pty.exitListenerCount).toBe(0)
    expect(service.list().sessions[0]).toMatchObject({
      id: sessionId,
      status: 'exited',
      exitCode: 0,
      signal: null
    })
    expect(service.write({ sessionId, data: 'late' })).toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_NOT_RUNNING'
    })
    expect(service.resize({ sessionId, cols: 120, rows: 40 })).toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_NOT_RUNNING'
    })
  })

  it('reports a failed owned-handle cleanup and retries the same ConPTY handle', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-close-fallback-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const ptyKill = vi.spyOn(pty, 'kill')
      .mockImplementation(() => { throw new Error('pty kill failed') })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })
    const created = await service.create({ cwd, toolType: 'codex', confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    await expect(service.close({ sessionId, confirmedBy: 'vitest-close' })).resolves.toMatchObject({
      ok: false,
      error: 'pty kill failed'
    })
    expect(pty.killed).toBe(false)
    expect(ptyKill).toHaveBeenCalledTimes(3)
    expect(service.getSession(sessionId)).toMatchObject({ status: 'running' })

    ptyKill.mockImplementation(() => {
      pty.killed = true
      queueMicrotask(() => pty.emitExit(0))
    })
    await expect(service.close({ sessionId, confirmedBy: 'vitest-close-retry' })).resolves.toMatchObject({
      ok: true,
      session: { status: 'exited' }
    })
    expect(ptyKill).toHaveBeenCalledTimes(4)
  })

  it('keeps a deferred Windows kill owned until the PTY acknowledges exit', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-deferred-kill-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    pty.deferKillUntilReady = true
    const ptyKill = vi.spyOn(pty, 'kill')
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    const close = service.close({ sessionId, confirmedBy: 'vitest-close' })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(close).resolves.toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_PTY_EXIT_TIMEOUT'
    })
    const owned = (service as unknown as {
      ownedPtyHandles: Map<string, { process: FakePty }>
    }).ownedPtyHandles
    expect(pty.killed).toBe(false)
    expect(ptyKill).toHaveBeenCalledOnce()
    expect(owned.get(sessionId)?.process).toBe(pty)

    const disposal = service.dispose()
    const disposalRejection = expect(disposal).rejects.toThrow('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
    await vi.advanceTimersByTimeAsync(1_000)
    await disposalRejection
    expect(ptyKill).toHaveBeenCalledOnce()
    expect(owned.get(sessionId)?.process).toBe(pty)

    pty.markReady()
    await vi.runAllTimersAsync()
    await expect(service.dispose()).resolves.toBeUndefined()
    expect(pty.killed).toBe(true)
    expect(owned.size).toBe(0)
  })

  it('does not re-resolve or kill by PID while closing the owned ConPTY handle', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-pid-reuse-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const ptyKill = vi.spyOn(pty, 'kill')
    const resolveProcessStartedAt = vi.fn(async () => 1_234_567)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    await expect(service.close({ sessionId, confirmedBy: 'vitest-close' })).resolves.toMatchObject({
      ok: true,
      session: { status: 'exited' }
    })
    expect(resolveProcessStartedAt).toHaveBeenCalledOnce()
    expect(ptyKill).toHaveBeenCalledOnce()
  })

  it('closes through the owned handle when optional PID metadata is unavailable', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-generation-unavailable-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const resolveProcessStartedAt = vi.fn(async () => null)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')

    await expect(service.close({ sessionId, confirmedBy: 'vitest-close' })).resolves.toMatchObject({
      ok: true,
      session: { status: 'exited' }
    })
    expect(resolveProcessStartedAt).toHaveBeenCalledOnce()
    expect(pty.killed).toBe(true)
    expect(service.getSession(sessionId)).toMatchObject({ status: 'exited' })
  })

  it('reports an unavailable native backend without fabricating a session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-unavailable-'))
    tempPaths.push(cwd)
    const service = new ManagedTerminalService({
      loadPty: async () => { throw new Error('native backend unavailable') }
    })

    await expect(service.capabilities()).resolves.toMatchObject({
      available: false,
      backend: 'node-pty',
      reason: 'native backend unavailable'
    })
    await expect(service.create({ cwd, confirmedBy: 'vitest' })).resolves.toMatchObject({
      ok: false,
      available: false,
      error: 'native backend unavailable'
    })
    expect(service.list().sessions).toHaveLength(0)
  })

  it('starts the requested AI CLI inside the owned PTY instead of an empty shell', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-ai-terminal-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => pty)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn })
    })

    const created = await service.create({
      cwd,
      toolType: 'codex',
      ownerTaskId: 'task-codex-1',
      confirmedBy: 'vitest'
    })

    expect(created).toMatchObject({
      ok: true,
      session: {
        pid: 4242,
        launchMode: 'ai-tool',
        toolType: 'codex',
        ownerTaskId: 'task-codex-1'
      }
    })
    if (process.platform === 'win32') {
      expect(spawn).toHaveBeenCalledWith(
        process.env.ComSpec ?? 'cmd.exe',
        expect.any(String),
        expect.objectContaining({
          cwd,
          env: expect.objectContaining({ FORCE_COLOR: '1' })
        })
      )
      expect(spawn.mock.calls[0]?.[1]).toContain('/K codex "--cd"')
    } else {
      expect(spawn).toHaveBeenCalledWith(
        'codex',
        ['--cd', cwd],
        expect.objectContaining({
          cwd,
          env: expect.objectContaining({ FORCE_COLOR: '1' })
        })
      )
    }
  })

  it('resumes one exact Codex session instead of selecting the last session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-codex-resume-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => pty)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn })
    })
    const codexSessionId = '019fa56b-4a24-7932-a83b-111111111111'
    const codexHome = join(cwd, 'codex-home')
    const ownerTaskStartedAt = 1_000

    const resumed = await service.resumeCodex({
      sessionId: codexSessionId,
      cwd,
      ownerTaskId: 'task-codex-resume',
      ownerTaskStartedAt,
      title: 'Resume Codex',
      cols: 120,
      rows: 40,
      confirmedBy: 'vitest-resume',
      codexHome
    })
    expect(resumed).toMatchObject({
      ok: true,
      session: {
        ownerTaskId: 'task-codex-resume',
        toolType: 'codex',
        launchMode: 'ai-tool'
      }
    })
    expect(service.isOwnedByTaskGeneration(
      resumed.session?.id ?? '',
      'task-codex-resume',
      ownerTaskStartedAt
    )).toBe(true)
    expect(service.isOwnedByTaskGeneration(
      resumed.session?.id ?? '',
      'task-codex-resume',
      ownerTaskStartedAt + 1
    )).toBe(false)

    const args = spawn.mock.calls[0]?.[1]
    if (process.platform === 'win32') {
      expect(args).toContain(`codex "resume" "--cd" "${cwd}" "${codexSessionId}"`)
    } else {
      expect(args).toEqual(['resume', '--cd', cwd, codexSessionId])
    }
    expect(String(args)).not.toContain('--last')
    expect(spawn.mock.calls[0]?.[2]).toEqual(expect.objectContaining({
      env: expect.objectContaining({ CODEX_HOME: codexHome })
    }))
  })

  it('fails closed when one task is concurrently resolved to a different Codex source session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-codex-source-mismatch-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    let releasePty = (): void => { throw new Error('PTY loader was not started') }
    const ptyReady = new Promise<void>(resolve => { releasePty = resolve })
    const spawn = vi.fn(() => pty)
    const service = new ManagedTerminalService({
      loadPty: async () => {
        await ptyReady
        return { spawn }
      }
    })
    const base = {
      cwd,
      ownerTaskId: 'task-codex-source',
      ownerTaskStartedAt: 1_000,
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest-source'
    }
    const first = service.resumeCodex({
      ...base,
      sessionId: '019fa56b-4a24-7932-a83b-111111111111'
    })
    await expect(service.resumeCodex({
      ...base,
      sessionId: '019fa56b-4a24-7932-a83b-222222222222'
    })).resolves.toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_SOURCE_MISMATCH'
    })
    releasePty()
    await expect(first).resolves.toMatchObject({ ok: true })
    await expect(service.resumeCodex({
      ...base,
      sessionId: '019fa56b-4a24-7932-a83b-222222222222'
    })).resolves.toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_SOURCE_MISMATCH'
    })
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('creates a fresh PTY when the same task id belongs to a newer process generation', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-codex-generation-'))
    tempPaths.push(cwd)
    const spawn = vi.fn(() => new FakePty())
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn })
    })
    const base = {
      sessionId: '019fa56b-4a24-7932-a83b-111111111111',
      cwd,
      ownerTaskId: 'task-codex-generation',
      cols: 100,
      rows: 30,
      confirmedBy: 'vitest-generation'
    }

    const first = await service.resumeCodex({ ...base, ownerTaskStartedAt: 1_000 })
    const second = await service.resumeCodex({ ...base, ownerTaskStartedAt: 2_000 })

    expect(first.session?.id).not.toBe(second.session?.id)
    expect(first.session?.ownerTaskStartedAt).toBe(1_000)
    expect(second.session?.ownerTaskStartedAt).toBe(2_000)
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('refuses task types without an interactive CLI instead of fabricating a shell session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-ai-terminal-unsupported-'))
    tempPaths.push(cwd)
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => new FakePty())
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn })
    })

    await expect(service.create({
      cwd,
      toolType: 'cursor',
      confirmedBy: 'vitest'
    })).resolves.toMatchObject({
      ok: false,
      available: true,
      error: 'E_MANAGED_AI_TOOL_UNSUPPORTED'
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('launches a trusted Profile/Tab launch spec with injected env and recoverable identity metadata', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-launch-spec-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => pty)
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn })
    })
    const profileId = 'profile-codex-managed'
    const tabId = randomUUID()

    const created = await service.createFromLaunchSpec({
      id: randomUUID(),
      toolType: 'codex',
      bin: 'codex',
      args: ['--cd', cwd],
      cwd,
      env: { CODEX_HOME: 'D:/profiles/codex-writing' },
      terminalKind: 'wt',
      title: 'Writing workset',
      trustedDangerArgs: [],
      audit: { profileId, tabId, confirmedBy: 'vitest-spec' }
    }, {
      launchMode: 'tab',
      stableKey: 'stable-writing-workset'
    })

    expect(created).toMatchObject({
      ok: true,
      session: {
        title: 'Writing workset',
        launchMode: 'tab',
        toolType: 'codex',
        profileId,
        tabId,
        stableKey: 'stable-writing-workset'
      }
    })
    expect(spawn).toHaveBeenCalledWith(
      expect.any(String),
      process.platform === 'win32' ? expect.any(String) : expect.any(Array),
      expect.objectContaining({
        cwd,
        env: expect.objectContaining({
          FORCE_COLOR: '1',
          CODEX_HOME: 'D:/profiles/codex-writing'
        })
      })
    )
  })

  it('atomically reuses matching pending and running managed tab sessions', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-dedup-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => pty)
    let releasePty = (): void => { throw new Error('PTY loader was not started') }
    const ptyReady = new Promise<void>(resolve => { releasePty = resolve })
    const service = new ManagedTerminalService({
      loadPty: async () => {
        await ptyReady
        return { spawn }
      }
    })
    const tabId = randomUUID()
    const spec = {
      id: randomUUID(),
      toolType: 'codex' as const,
      bin: 'codex',
      args: ['--cd', cwd],
      cwd,
      env: {},
      terminalKind: 'wt' as const,
      trustedDangerArgs: [],
      audit: { profileId: 'profile-managed-dedup', tabId, confirmedBy: 'vitest-dedup' }
    }
    const metadata = {
      launchMode: 'tab' as const,
      stableKey: 'stable-managed-dedup'
    }

    const first = service.createFromLaunchSpec(spec, metadata)
    const second = service.createFromLaunchSpec(spec, metadata)
    expect(spawn).not.toHaveBeenCalled()
    releasePty()

    const [firstCreated, secondCreated] = await Promise.all([first, second])
    const sessionId = firstCreated.session?.id
    expect(sessionId).toEqual(expect.any(String))
    expect(secondCreated.session?.id).toBe(sessionId)
    expect(spawn).toHaveBeenCalledOnce()

    const reused = await service.createFromLaunchSpec(spec, metadata)
    expect(reused.session?.id).toBe(sessionId)
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('atomically reuses a direct task-owned create before list can observe it', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-task-dedup-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const spawn = vi.fn((_file: string, _args: string[] | string, _options: unknown) => pty)
    let releasePty = (): void => { throw new Error('PTY loader was not started') }
    const ptyReady = new Promise<void>(resolve => { releasePty = resolve })
    const service = new ManagedTerminalService({
      loadPty: async () => {
        await ptyReady
        return { spawn }
      }
    })
    const request = {
      cwd,
      ownerTaskId: 'task-managed-dedup',
      toolType: 'codex' as const,
      confirmedBy: 'vitest-dedup'
    }

    const first = service.create(request)
    const second = service.create(request)
    expect(spawn).not.toHaveBeenCalled()
    releasePty()

    const [firstCreated, secondCreated] = await Promise.all([first, second])
    expect(secondCreated.session?.id).toBe(firstCreated.session?.id)
    expect(spawn).toHaveBeenCalledOnce()

    const reused = await service.create(request)
    expect(reused.session?.id).toBe(firstCreated.session?.id)
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('fails a post-spawn create that races with dispose instead of returning a dead running session', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-create-dispose-race-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const audit = vi.fn()
    let releaseGeneration!: (value: number | null) => void
    let generationLookupStarted!: () => void
    const lookupStarted = new Promise<void>(resolve => { generationLookupStarted = resolve })
    const resolveProcessStartedAt = vi.fn(() => {
      generationLookupStarted()
      return new Promise<number | null>(resolve => { releaseGeneration = resolve })
    })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      resolveProcessStartedAt,
      audit
    })

    const creation = service.create({ cwd, confirmedBy: 'vitest' })
    await lookupStarted
    const disposal = service.dispose()
    releaseGeneration(1_234_567)

    await expect(creation).resolves.toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_DISPOSED'
    })
    await disposal
    expect(pty.killed).toBe(true)
    expect(service.list().sessions).toEqual([])
    expect(audit).not.toHaveBeenCalledWith(
      'terminal:managed-create',
      expect.anything(),
      'success'
    )
  })

  it('cleans up listeners, session state, and the owned PTY after a post-spawn failure', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-post-spawn-failure-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    vi.spyOn(pty, 'onData').mockImplementation(() => {
      throw new Error('data listener registration failed')
    })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })

    await expect(service.create({ cwd, confirmedBy: 'vitest' })).resolves.toMatchObject({
      ok: false,
      available: true,
      error: 'data listener registration failed'
    })
    expect(pty.killed).toBe(true)
    expect(pty.dataListenerCount).toBe(0)
    expect(pty.exitListenerCount).toBe(0)
    expect(service.list().sessions).toEqual([])
  })

  it('still releases state when owned PTY cleanup throws after a post-spawn failure', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-cleanup-fallback-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    vi.spyOn(pty, 'onData').mockImplementation(() => {
      throw new Error('data listener registration failed')
    })
    const ptyKill = vi.spyOn(pty, 'kill').mockImplementation(() => { throw new Error('pty kill failed') })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })

    await expect(service.create({ cwd, confirmedBy: 'vitest' })).resolves.toMatchObject({
      ok: false,
      error: 'data listener registration failed'
    })
    expect(pty.killed).toBe(false)
    expect(ptyKill).toHaveBeenCalledTimes(3)
    expect(pty.dataListenerCount).toBe(0)
    expect(pty.exitListenerCount).toBe(1)
    expect(service.list().sessions).toEqual([])
    const pendingCleanup = (service as unknown as {
      ownedPtyHandles: Map<string, { process: FakePty }>
    }).ownedPtyHandles
    expect(pendingCleanup.size).toBe(1)

    ptyKill.mockImplementation(() => {
      pty.killed = true
      queueMicrotask(() => pty.emitExit(0))
    })
    await expect(service.dispose()).resolves.toBeUndefined()
    expect(ptyKill).toHaveBeenCalledTimes(4)
    expect(pendingCleanup.size).toBe(0)
    expect(pty.exitListenerCount).toBe(0)
  })

  it('counts unresolved post-spawn PTY handles against the managed-session limit', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-retained-limit-'))
    tempPaths.push(cwd)
    const ptys: FakePty[] = []
    const service = new ManagedTerminalService({
      loadPty: async () => ({
        spawn: () => {
          const pty = new FakePty()
          vi.spyOn(pty, 'onData').mockImplementation(() => {
            throw new Error('data listener registration failed')
          })
          vi.spyOn(pty, 'kill').mockImplementation(() => {
            throw new Error('pty kill failed')
          })
          ptys.push(pty)
          return pty
        }
      })
    })

    for (let index = 0; index < 20; index += 1) {
      const creation = service.create({ cwd, confirmedBy: 'vitest' })
      await vi.runAllTimersAsync()
      await expect(creation).resolves.toMatchObject({ ok: false, error: 'data listener registration failed' })
    }
    expect(ptys).toHaveLength(20)
    expect((service as unknown as { ownedPtyHandles: Map<string, unknown> }).ownedPtyHandles.size).toBe(20)
    await expect(service.create({ cwd, confirmedBy: 'vitest' })).resolves.toMatchObject({
      ok: false,
      error: 'E_MANAGED_TERMINAL_LIMIT'
    })
    expect(ptys).toHaveLength(20)

    for (const pty of ptys) pty.emitExit(0)
    await expect(service.dispose()).resolves.toBeUndefined()
  })

  it('prunes an exited session when an unresolved PTY handle fills the remaining capacity', async () => {
    vi.useFakeTimers()
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-mixed-limit-'))
    tempPaths.push(cwd)
    const ptys: FakePty[] = []
    let failNextSpawn = false
    const service = new ManagedTerminalService({
      loadPty: async () => ({
        spawn: () => {
          const pty = new FakePty()
          if (failNextSpawn) {
            vi.spyOn(pty, 'onData').mockImplementation(() => {
              throw new Error('data listener registration failed')
            })
            vi.spyOn(pty, 'kill').mockImplementation(() => {
              throw new Error('pty kill failed')
            })
          }
          ptys.push(pty)
          return pty
        }
      })
    })

    for (let index = 0; index < 19; index += 1) {
      const created = await service.create({ cwd, confirmedBy: 'vitest' })
      expect(created.ok).toBe(true)
      ptys[index].emitExit(0)
    }
    failNextSpawn = true
    const failedCreation = service.create({ cwd, confirmedBy: 'vitest' })
    await vi.runAllTimersAsync()
    await expect(failedCreation).resolves.toMatchObject({ ok: false, error: 'data listener registration failed' })

    failNextSpawn = false
    await expect(service.create({ cwd, confirmedBy: 'vitest' })).resolves.toMatchObject({ ok: true })
    expect(service.list().sessions).toHaveLength(19)

    const retainedPty = ptys[19]
    vi.mocked(retainedPty.kill).mockImplementation(() => {
      retainedPty.killed = true
      queueMicrotask(() => retainedPty.emitExit(0))
    })
    await expect(service.dispose()).resolves.toBeUndefined()
  })

  it('shares one cleanup flight between a post-spawn failure and concurrent disposal', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-cleanup-flight-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    vi.spyOn(pty, 'onData').mockImplementation(() => {
      throw new Error('data listener registration failed')
    })
    let signalFirstKill!: () => void
    const firstKill = new Promise<void>(resolve => { signalFirstKill = resolve })
    const ptyKill = vi.spyOn(pty, 'kill').mockImplementation(() => {
      signalFirstKill()
      throw new Error('pty kill failed')
    })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })

    const creation = service.create({ cwd, confirmedBy: 'vitest' })
    await firstKill
    const disposal = service.dispose()

    await expect(creation).resolves.toMatchObject({
      ok: false,
      error: 'data listener registration failed'
    })
    await expect(disposal).rejects.toThrow('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
    expect(ptyKill).toHaveBeenCalledTimes(3)

    ptyKill.mockImplementation(() => {
      pty.killed = true
      queueMicrotask(() => pty.emitExit(0))
    })
    await expect(service.dispose()).resolves.toBeUndefined()
    expect(ptyKill).toHaveBeenCalledTimes(4)
    expect((service as unknown as { ownedPtyHandles: Map<string, { process: FakePty }> }).ownedPtyHandles.size).toBe(0)
  })

  it('reports unresolved dispose cleanup, retains the handle, and permits a later retry', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-dispose-unresolved-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const ptyKill = vi.spyOn(pty, 'kill')
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')
    ptyKill.mockImplementation(() => { throw new Error('pty kill failed') })

    await expect(service.dispose()).rejects.toThrow('E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
    const pendingCleanup = (service as unknown as {
      ownedPtyHandles: Map<string, { process: FakePty }>
    }).ownedPtyHandles
    expect(ptyKill).toHaveBeenCalledTimes(3)
    expect(pendingCleanup.get(sessionId)?.process).toBe(pty)
    expect(service.getSession(sessionId)).toMatchObject({ status: 'running' })

    ptyKill.mockImplementation(() => {
      pty.killed = true
      queueMicrotask(() => pty.emitExit(0))
    })
    await expect(service.dispose()).resolves.toBeUndefined()
    expect(ptyKill).toHaveBeenCalledTimes(4)
    expect(pty.killed).toBe(true)
    expect(pendingCleanup.size).toBe(0)
    expect(service.list().sessions).toEqual([])
  })

  it('disposes every owned PTY handle once and keeps disposal idempotent', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-dispose-fallback-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const ptyKill = vi.spyOn(pty, 'kill')
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty })
    })
    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    expect(created.ok).toBe(true)

    const disposal = service.dispose()
    await disposal

    expect(ptyKill).toHaveBeenCalledOnce()
    expect(pty.killed).toBe(true)
    expect(pty.dataListenerCount).toBe(0)
    expect(pty.exitListenerCount).toBe(0)
    expect(service.list().sessions).toEqual([])
    expect(disposal).toBe(service.dispose())
  })

  it('isolates output, exit, and audit callback failures from flushing and exit cleanup', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'devhub-managed-terminal-callback-failure-'))
    tempPaths.push(cwd)
    const pty = new FakePty()
    const onOutput = vi.fn(() => { throw new Error('output callback failed') })
    const onExit = vi.fn(() => { throw new Error('exit callback failed') })
    const audit = vi.fn(() => { throw new Error('audit callback failed') })
    const service = new ManagedTerminalService({
      loadPty: async () => ({ spawn: () => pty }),
      onOutput,
      onExit,
      audit
    })

    const created = await service.create({ cwd, confirmedBy: 'vitest' })
    const sessionId = created.session?.id
    if (!sessionId) throw new Error('managed terminal session was not created')
    pty.emitData('pending output')
    expect(() => pty.emitExit(0)).not.toThrow()

    expect(onOutput).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalled()
    expect(service.read({ sessionId, maxChars: 100 })).toMatchObject({
      ok: true,
      text: 'pending output',
      session: { status: 'exited', exitCode: 0 }
    })
    expect(pty.dataListenerCount).toBe(0)
    expect(pty.exitListenerCount).toBe(0)
  })
})
