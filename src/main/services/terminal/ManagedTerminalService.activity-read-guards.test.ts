import { describe, expect, it, vi } from 'vitest'
import { managedTerminalReadResultSchema } from '@shared/schemas/external-terminal'
import { MainWindowClosePolicy } from '../MainWindowClosePolicy'
import { ManagedTerminalService } from './ManagedTerminalService'

// Deliberately inconsistent in-memory ownership records exercise the two new read guards.
// They are unit counterexamples, not a real exited/native PTY receipt.
class GuardFixturePty {
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(event: { exitCode: number }) => void>()
  constructor(readonly pid: number) {}
  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener)
    return { dispose: () => { this.dataListeners.delete(listener) } }
  }
  onExit(listener: (event: { exitCode: number }) => void) {
    this.exitListeners.add(listener)
    return { dispose: () => { this.exitListeners.delete(listener) } }
  }
  write() {}
  resize() {}
  kill() { for (const listener of [...this.exitListeners]) listener({ exitCode: 0 }) }
  emitData(data: string) { for (const listener of [...this.dataListeners]) listener(data) }
}

type TestOwnedRecord = { process: GuardFixturePty; exitAcknowledged: boolean }
const unavailable = { state: 'unknown', evidence: 'pty-activity-unavailable', generation: null, startedAt: null }

async function fixture() {
  const pty = new GuardFixturePty(4242)
  let args: string[] = []
  const service = new ManagedTerminalService({
    loadPty: async () => ({ spawn: (_file, input) => { args = input as string[]; return pty } }),
    resolveShellProfile: () => ({ shell: 'powershell', available: true, profileKind: 'powershell', displayLabel: 'Windows PowerShell', command: 'powershell.exe' }),
    resolveProcessStartedAt: async () => 1_234_567
  })
  const created = await service.create({ cwd: process.cwd(), shell: 'powershell', confirmedBy: 'vitest-owned-pty-guards' })
  if (!created.session) throw new Error('owned session missing')
  const sessionId = created.session.id
  const nonce = Buffer.from(args[3], 'base64').toString('utf16le').match(/DevHub;([a-f0-9-]+);/)?.[1]
  if (!nonce) throw new Error('owned nonce missing')
  pty.emitData(`\x1b]633;DevHub;${nonce};active\x07`)
  const record = (service as unknown as { ownedPtyHandles: Map<string, TestOwnedRecord> }).ownedPtyHandles.get(sessionId)
  if (!record) throw new Error('held-owned record missing')
  const read = () => managedTerminalReadResultSchema.parse(service.read({ sessionId }))
  const quit = vi.fn()
  const policy = new MainWindowClosePolicy({
    getPreference: () => 'quit', savePreference: vi.fn(), getOwnedWork: () => service.getOwnedWork(),
    prompt: vi.fn(), ensureTray: () => true, hide: vi.fn(), quit
  })
  return { service, pty, record, read, policy, quit }
}

describe('managed read held-ownership guard counterexamples', () => {
  it('returns unavailable, not stale-active, when held process and snapshot process differ', async () => {
    const f = await fixture()
    const original = f.record.process
    try {
      const before = f.read()
      expect(before.activity?.state).toBe('active')
      f.record.process = new GuardFixturePty(5151)
      const inconsistent = f.read()
      expect(inconsistent.sequence).toBe(before.sequence) // No output change caused this metadata change.
      expect(inconsistent.session?.status).toBe('running')
      expect(inconsistent.activity).toEqual(unavailable)
      expect(await f.policy.request()).toMatchObject({ status: 'confirmation', request: { kind: 'owned-work' } })
      expect(f.quit).not.toHaveBeenCalled()
    } finally {
      f.record.process = original
      await f.service.dispose()
    }
  })

  it('returns unavailable after held-exit acknowledgement even while snapshot still says running', async () => {
    const f = await fixture()
    try {
      const before = f.read()
      expect(before.activity?.state).toBe('active')
      f.record.exitAcknowledged = true
      const acknowledged = f.read()
      expect(acknowledged.sequence).toBe(before.sequence)
      expect(acknowledged.session?.status).toBe('running')
      expect(acknowledged.activity).toEqual(unavailable)
      // Existing policy excludes a genuinely exit-acknowledged owned handle; it owns no live work.
      expect(f.service.getOwnedWork()).toEqual([])
      expect(await f.policy.request()).toMatchObject({ status: 'quitting', request: null })
      expect(f.quit).toHaveBeenCalledOnce()
    } finally {
      f.record.exitAcknowledged = false
      await f.service.dispose()
    }
  })
})
