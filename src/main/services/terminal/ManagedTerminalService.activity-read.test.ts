import { afterEach, describe, expect, it, vi } from 'vitest'
import { managedTerminalActivitySchema, managedTerminalReadResultSchema } from '@shared/schemas/external-terminal'
import { MainWindowClosePolicy } from '../MainWindowClosePolicy'
import { ManagedTerminalService } from './ManagedTerminalService'

// Unit transport only. These fixtures do not establish native/PTY handtest evidence.
class FixturePty {
  readonly writes: string[] = []
  kills = 0
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number }) => void>()

  constructor(readonly pid = 4242) {}
  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener)
    return { dispose: () => { this.dataListeners.delete(listener) } }
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.add(listener)
    return { dispose: () => { this.exitListeners.delete(listener) } }
  }
  write(data: string) { this.writes.push(data) }
  resize() {}
  kill() { this.kills++; this.emitExit() }
  emitData(data: string) { for (const listener of [...this.dataListeners]) listener(data) }
  emitExit() { for (const listener of [...this.exitListeners]) listener({ exitCode: 0 }) }
}

const services: ManagedTerminalService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose()
  vi.useRealTimers()
})

async function fixture(profile: 'powershell' | 'cmd' = 'powershell') {
  const pty = new FixturePty()
  let spawnArgs: string[] = []
  const service = new ManagedTerminalService({
    loadPty: async () => ({ spawn: (_file, args) => { spawnArgs = args as string[]; return pty } }),
    resolveShellProfile: () => ({
      shell: profile, available: true, profileKind: profile,
      displayLabel: profile, command: `${profile}.exe`
    }),
    resolveProcessStartedAt: async () => 1_234_567
  })
  services.push(service)
  const created = await service.create({ cwd: process.cwd(), shell: profile, confirmedBy: 'vitest-owned-pty' })
  if (!created.session) throw new Error('owned session missing')
  const sessionId = created.session.id
  const script = profile === 'powershell' ? Buffer.from(spawnArgs[3], 'base64').toString('utf16le') : ''
  const nonce = script.match(/DevHub;([a-f0-9-]+);/)?.[1]
  if (profile === 'powershell' && !nonce) throw new Error('session marker missing')
  const marker = (state: string) => `\x1b]633;DevHub;${nonce};${state}\x07`
  return { service, pty, sessionId, created, marker, read: () => service.read({ sessionId }) }
}

const unavailable = { state: 'unknown', evidence: 'pty-activity-unavailable', generation: null, startedAt: null }

describe('managed read lifecycle wire compatibility', () => {
  it('keeps old replies without activity valid and does not default them to idle', () => {
    const old = { ok: true, sessionId: '11111111-1111-4111-8111-111111111111', text: '', sequence: 0 }
    expect(managedTerminalReadResultSchema.parse(old)).toEqual(old)
    expect(managedTerminalReadResultSchema.parse(old).activity).toBeUndefined()
  })

  it('rejects active zero-generation, unavailable timestamps and private marker fields', () => {
    expect(managedTerminalActivitySchema.safeParse({ state: 'active', evidence: 'pty-lifecycle', generation: 0, startedAt: 1 }).success).toBe(false)
    expect(managedTerminalActivitySchema.safeParse({ ...unavailable, generation: 1, startedAt: 1 }).success).toBe(false)
    expect(managedTerminalActivitySchema.safeParse({ ...unavailable, nonce: 'private' }).success).toBe(false)
    expect(managedTerminalActivitySchema.safeParse({ state: 'idle', evidence: 'pty-lifecycle', generation: 0, startedAt: null }).success).toBe(true)
  })
})

describe('same owned PTY lifecycle projection', () => {
  it('projects unknown -> idle -> accepted-input unknown -> actual active -> idle on the same session', async () => {
    const f = await fixture()
    expect(f.read().activity).toEqual(unavailable)
    expect(f.service.getOwnedWork()).toMatchObject([{ state: 'unknown' }])

    f.pty.emitData(f.marker('idle'))
    expect(f.read().activity).toEqual({ state: 'idle', evidence: 'pty-lifecycle', generation: 0, startedAt: null })
    expect(f.service.getOwnedWork()).toEqual([])

    expect(f.service.write({ sessionId: f.sessionId, data: 'Start-Sleep -Seconds 20\r' }).ok).toBe(true)
    expect(f.read().activity).toEqual(unavailable)
    f.pty.emitData(f.marker('active') + 'BEGIN\r\n')
    const running = f.read()
    expect(running.activity).toEqual({ state: 'active', evidence: 'pty-lifecycle', generation: 1, startedAt: expect.any(Number) })
    expect(running.text).toBe('BEGIN\r\n')
    expect(running.session).toMatchObject({ id: f.sessionId, pid: 4242, processStartedAt: 1_234_567, status: 'running' })
    expect(f.service.getOwnedWork()).toMatchObject([{
      id: `pty:${f.sessionId}:1`, state: 'active', evidence: 'pty-lifecycle', startedAt: running.activity?.startedAt
    }])

    f.pty.emitData('END\r\n' + f.marker('idle'))
    expect(f.read().activity).toEqual({ ...running.activity, state: 'idle' })
    expect(f.service.getOwnedWork()).toEqual([])
    expect(f.pty.writes).toEqual(['Start-Sleep -Seconds 20\r'])
    expect(f.pty.kills).toBe(0)
  })

  it('does not promote a prompt, echoed input, foreign nonce or incomplete marker to idle/active', async () => {
    const f = await fixture()
    f.pty.emitData('PS C:\\> Start-Sleep 20\r\n\x1b]633;DevHub;foreign;idle\x07')
    expect(f.read().activity).toEqual(unavailable)
    const idle = f.marker('idle')
    f.pty.emitData(idle.slice(0, -1))
    expect(f.read().activity).toEqual(unavailable)
    f.pty.emitData(idle.slice(-1))
    expect(f.read().activity?.state).toBe('idle')
    expect(f.read().text).not.toContain(idle)
  })

  it('keeps unsupported profiles and exited sessions unavailable, never stale-active', async () => {
    const cmd = await fixture('cmd')
    expect(cmd.read().activity).toEqual(unavailable)
    const f = await fixture()
    f.pty.emitData(f.marker('active'))
    expect(f.read().activity?.state).toBe('active')
    f.pty.emitExit()
    expect(f.read()).toMatchObject({ activity: unavailable, session: { status: 'exited' } })
    expect(f.service.getOwnedWork()).toEqual([])
  })

  it('does not attach metadata to a missing session or expose another owned session', async () => {
    const f = await fixture()
    const missing = f.service.read({ sessionId: '11111111-1111-4111-8111-111111111111' })
    expect(missing).toMatchObject({ ok: false, text: '', sequence: 0, error: 'E_MANAGED_TERMINAL_NOT_FOUND' })
    expect(missing.activity).toBeUndefined()
  })
})

describe('read DTO and existing close policy use the same owned lifecycle', () => {
  it('cancels active work, retains the same generation, then normal-quits only owned handles after idle', async () => {
    const f = await fixture()
    const external = new FixturePty(5151) // Never supplied to the service or its owned registry.
    const quit = vi.fn()
    const policy = new MainWindowClosePolicy({
      getPreference: () => 'quit', savePreference: vi.fn(),
      getOwnedWork: () => f.service.getOwnedWork(), prompt: vi.fn(),
      ensureTray: () => true, hide: vi.fn(), quit
    })
    f.pty.emitData(f.marker('idle'))
    f.service.write({ sessionId: f.sessionId, data: 'Start-Sleep -Seconds 20\r' })
    f.pty.emitData(f.marker('active'))
    const active = f.read().activity
    const pending = await policy.request('close')
    expect(pending).toMatchObject({ status: 'confirmation', request: { kind: 'owned-work', work: [{ id: `pty:${f.sessionId}:1`, state: 'active', startedAt: active?.startedAt }] } })
    if (!pending.request) throw new Error('owned confirmation missing')
    expect(pending.request.work).toHaveLength(1)
    expect(await policy.resolve({ requestId: pending.request.requestId, choice: 'cancel' })).toMatchObject({ status: 'cancelled', request: null })
    expect(f.read().activity).toEqual(active)
    expect(quit).not.toHaveBeenCalled()
    expect(f.pty.kills).toBe(0)
    f.pty.emitData(f.marker('idle'))
    expect(f.read().activity).toEqual({ ...active, state: 'idle' })
    expect(await policy.request('close')).toMatchObject({ status: 'quitting', request: null })
    expect(quit).toHaveBeenCalledOnce()
    await f.service.dispose()
    expect(f.pty.kills).toBe(1)
    expect(external.kills).toBe(0)
    expect(external.writes).toEqual([])
  })

  it('protects unavailable activity as unknown and re-reads new lifecycle generation at confirmation', async () => {
    const f = await fixture()
    const quit = vi.fn()
    const readWork = vi.fn(() => f.service.getOwnedWork())
    const policy = new MainWindowClosePolicy({
      getPreference: () => 'quit', savePreference: vi.fn(), getOwnedWork: readWork,
      prompt: vi.fn(), ensureTray: () => true, hide: vi.fn(), quit
    })
    const unknown = await policy.request()
    expect(unknown.request?.work).toMatchObject([{ state: 'unknown', evidence: 'pty-activity-unavailable' }])
    if (!unknown.request) throw new Error('unknown impact missing')
    await policy.resolve({ requestId: unknown.request.requestId, choice: 'cancel' })
    f.pty.emitData(f.marker('active'))
    const first = await policy.request()
    if (!first.request) throw new Error('active impact missing')
    f.pty.emitData(f.marker('idle') + f.marker('active'))
    const newer = f.read().activity
    expect(newer?.generation).toBe(2)
    const rechecked = await policy.resolve({ requestId: first.request.requestId, choice: 'quit', confirmOwned: true })
    expect(readWork).toHaveBeenCalledTimes(3)
    expect(rechecked).toMatchObject({ status: 'confirmation', request: { work: [{ id: `pty:${f.sessionId}:2`, startedAt: newer?.startedAt }] } })
    expect(rechecked.request?.requestId).not.toBe(first.request.requestId)
    expect(quit).not.toHaveBeenCalled()
    expect(f.pty.kills).toBe(0)
  })
})
