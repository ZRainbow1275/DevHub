import { describe, expect, it, vi } from 'vitest'
import { migrateSettings } from '@shared/types'
import type { ClosePreference, OwnedWork } from '@shared/schemas/window-close'
import { MainWindowClosePolicy } from './MainWindowClosePolicy'

const active = (id = 'task-1'): OwnedWork => ({
  id, title: id, state: 'active', evidence: 'owned-executor', startedAt: 100
})

function readyRenderer() {
  const lease = { isCurrent: vi.fn(() => true), release: vi.fn() }
  return { lease, checkoutWorkbench: vi.fn(async () => lease) }
}

type Handoff = NonNullable<ConstructorParameters<typeof MainWindowClosePolicy>[0]['nativeResidentHandoff']>
function fixture(initial: ClosePreference = 'unset',
  handoff?: Omit<Handoff, 'prepareMonitoring'> & Partial<Pick<Handoff, 'prepareMonitoring'>>) {
  let preference = initial
  let work: OwnedWork[] = []
  const nativeResidentHandoff = handoff && {
    ...handoff,
    prepareMonitoring: handoff.prepareMonitoring ?? (async () => ({ isCurrent: () => true, release: vi.fn() }))
  }
  const options = {
    getPreference: () => preference,
    savePreference: vi.fn((choice: Exclude<ClosePreference, 'unset'>) => { preference = choice }),
    getOwnedWork: vi.fn(() => work),
    prompt: vi.fn(), ensureTray: vi.fn(() => true), hide: vi.fn(), quit: vi.fn(), nativeResidentHandoff
  }
  return { policy: new MainWindowClosePolicy(options), options, setWork: (next: OwnedWork[]) => { work = next } }
}

describe('main close preference migration', () => {
  it.each([true, false])('does not infer a close choice from minimizeToTray=%s', minimizeToTray => {
    const settings = migrateSettings({ advanced: { minimizeToTray } })
    expect(settings.advanced.minimizeToTray).toBe(minimizeToTray)
    expect(settings.advanced.closePreference).toBe('unset')
  })
  it('preserves an explicit choice but normalizes malformed persisted values to unset', () => {
    expect(migrateSettings({ advanced: { closePreference: 'tray' } }).advanced.closePreference).toBe('tray')
    expect(migrateSettings({ advanced: { closePreference: 'false' } }).advanced.closePreference).toBe('unset')
  })
})

describe('MainWindowClosePolicy', () => {
  it('hands a drained workbench to a recoverable native tray without changing the saved close choice', async () => {
    const release = vi.fn()
    const isAvailable = vi.fn(() => true)
    const holdDrainedWorkbench = vi.fn(() => release)
    const renderer = readyRenderer()
    const f = fixture('unset', { waitForTray: async () => ({ isAvailable }), holdDrainedWorkbench, checkoutWorkbench: renderer.checkoutWorkbench })
    const { request } = await f.policy.request()
    if (!request) throw new Error('first preference missing')
    expect(await f.policy.resolve({ requestId: request.requestId, choice: 'tray' })).toMatchObject({ status: 'quitting' })
    expect(f.options.getPreference()).toBe('tray')
    expect(holdDrainedWorkbench).toHaveBeenCalledOnce()
    expect(isAvailable).toHaveBeenCalledTimes(2)
    expect(f.options.quit).toHaveBeenCalledExactlyOnceWith('park')
    expect(f.options.hide).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
    expect(renderer.lease.release).not.toHaveBeenCalled()
  })

  it.each(['active', 'unknown'] as const)('leaves %s owned work running when closing to tray', async state => {
    const waitForTray = vi.fn(async () => ({ isAvailable: () => true }))
    const { checkoutWorkbench } = readyRenderer()
    const f = fixture('tray', { waitForTray, holdDrainedWorkbench: () => vi.fn(), checkoutWorkbench })
    f.setWork([{ ...active(), state }])
    expect(await f.policy.request()).toMatchObject({ status: 'hidden' })
    expect(f.options.hide).toHaveBeenCalledOnce()
    expect(waitForTray).not.toHaveBeenCalled()
    expect(checkoutWorkbench).not.toHaveBeenCalled()
    expect(f.options.quit).not.toHaveBeenCalled()
    expect(await f.policy.request('quit')).toMatchObject({ status: 'confirmation', request: { kind: 'owned-work' } })
  })

  it('keeps hiding if a native tray is unavailable or work arrives while checking it', async () => {
    const holdDrainedWorkbench = vi.fn(() => vi.fn())
    const renderer = readyRenderer()
    const notReady = fixture('tray', { waitForTray: async () => null, holdDrainedWorkbench, checkoutWorkbench: renderer.checkoutWorkbench })
    expect(await notReady.policy.request()).toMatchObject({ status: 'hidden' })
    expect(holdDrainedWorkbench).not.toHaveBeenCalled()
    expect(notReady.options.quit).not.toHaveBeenCalled()

    let drained = true
    let ready: (value: { isAvailable: () => boolean }) => void = () => { throw new Error('not waiting') }
    const trayReady = new Promise<{ isAvailable: () => boolean }>(resolve => { ready = resolve })
    const waitForTray = vi.fn(() => trayReady)
    const busy = fixture('tray', { waitForTray, holdDrainedWorkbench: () => drained ? vi.fn() : null, checkoutWorkbench: renderer.checkoutWorkbench })
    const decision = busy.policy.request()
    await vi.waitFor(() => expect(waitForTray).toHaveBeenCalledOnce())
    drained = false
    ready({ isAvailable: () => true })
    expect(await decision).toMatchObject({ status: 'hidden' })
    expect(busy.options.hide).toHaveBeenCalledOnce()
    expect(busy.options.quit).not.toHaveBeenCalled()
    expect(renderer.lease.release).toHaveBeenCalledOnce()
  })

  it('requires an affirmative checkout; a stale renderer returns to Electron tray', async () => {
    const release = vi.fn()
    const holdDrainedWorkbench = vi.fn(() => release)
    const waitForTray = async () => ({ isAvailable: () => true })
    const dirty = fixture('tray', { waitForTray, holdDrainedWorkbench, checkoutWorkbench: async () => null })
    expect(await dirty.policy.request()).toMatchObject({ status: 'hidden' })
    expect(holdDrainedWorkbench).not.toHaveBeenCalled()
    expect(dirty.options.quit).not.toHaveBeenCalled()

    const renderer = readyRenderer()
    renderer.lease.isCurrent.mockReturnValue(false)
    const stale = fixture('tray', { waitForTray, holdDrainedWorkbench, checkoutWorkbench: renderer.checkoutWorkbench })
    expect(await stale.policy.request()).toMatchObject({ status: 'hidden' })
    expect(stale.options.quit).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
    expect(renderer.lease.release).toHaveBeenCalledOnce()
  })

  it('releases the workbench fence if tray liveness is lost or normal quit throws', async () => {
    const release = vi.fn()
    const isAvailable = vi.fn(() => false)
    const renderer = readyRenderer()
    const f = fixture('tray', { waitForTray: async () => ({ isAvailable }), holdDrainedWorkbench: () => release, checkoutWorkbench: renderer.checkoutWorkbench })
    expect(await f.policy.request()).toMatchObject({ status: 'hidden' })
    expect(release).toHaveBeenCalledOnce()
    expect(f.options.quit).not.toHaveBeenCalled()
    isAvailable.mockReturnValue(true)
    f.options.quit.mockImplementationOnce(() => { throw new Error('quit rejected') })
    expect(await f.policy.request()).toMatchObject({ status: 'failed', error: 'quit rejected' })
    expect(release).toHaveBeenCalledTimes(2)
    expect(renderer.lease.release).toHaveBeenCalledTimes(2)
    expect(f.policy.quitApproved).toBe(false)
  })

  it('waits for monitoring to settle while holding the workbench and renderer fences', async () => {
    const renderer = readyRenderer()
    const releaseWorkbench = vi.fn()
    const monitor = { isCurrent: vi.fn(() => true), release: vi.fn() }
    let ready!: (lease: typeof monitor) => void
    const monitoring = new Promise<typeof monitor>(resolve => { ready = resolve })
    const handoff = {
      waitForTray: async () => ({ isAvailable: () => true }),
      checkoutWorkbench: renderer.checkoutWorkbench,
      holdDrainedWorkbench: vi.fn(() => releaseWorkbench),
      prepareMonitoring: vi.fn(() => monitoring)
    }
    const f = fixture('tray', handoff)
    const result = f.policy.request()
    await vi.waitFor(() => expect(handoff.prepareMonitoring).toHaveBeenCalledOnce())
    expect(handoff.holdDrainedWorkbench).toHaveBeenCalledOnce()
    expect(f.options.quit).not.toHaveBeenCalled()
    ready(monitor)
    expect(await result).toMatchObject({ status: 'quitting' })
    expect(f.options.quit).toHaveBeenCalledExactlyOnceWith('park')
    expect(monitor.isCurrent).toHaveBeenCalledOnce()
    expect(monitor.release).not.toHaveBeenCalled()
    expect(releaseWorkbench).not.toHaveBeenCalled()
    expect(renderer.lease.release).not.toHaveBeenCalled()
  })

  it.each(['busy', 'invalidated', 'renderer-moved'] as const)('keeps the workbench recoverable when monitoring preparation is %s', async state => {
    const renderer = readyRenderer()
    const releaseWorkbench = vi.fn()
    const monitor = { isCurrent: vi.fn(() => state !== 'invalidated'), release: vi.fn() }
    const handoff = {
      waitForTray: async () => ({ isAvailable: () => true }),
      checkoutWorkbench: renderer.checkoutWorkbench,
      holdDrainedWorkbench: () => releaseWorkbench,
      prepareMonitoring: async () => {
        if (state === 'renderer-moved') renderer.lease.isCurrent.mockReturnValue(false)
        return state === 'busy' ? null : monitor
      }
    }
    const f = fixture('tray', handoff)
    expect(await f.policy.request()).toMatchObject({ status: 'hidden' })
    expect(f.options.hide).toHaveBeenCalledOnce()
    expect(f.options.quit).not.toHaveBeenCalled()
    expect(monitor.release).toHaveBeenCalledTimes(state === 'busy' ? 0 : 1)
    expect(releaseWorkbench).toHaveBeenCalledOnce()
    expect(renderer.lease.release).toHaveBeenCalledOnce()
    expect(f.policy.quitApproved).toBe(false)
  })

  it('cancels the first choice without saving, and a tray choice applies to three later closes', async () => {
    const f = fixture()
    const first = await f.policy.request()
    if (!first.request) throw new Error('first preference missing')
    await f.policy.resolve({ requestId: first.request.requestId, choice: 'cancel' })
    expect(f.options.savePreference).not.toHaveBeenCalled()
    const second = await f.policy.request()
    if (!second.request) throw new Error('second preference missing')
    expect(await f.policy.resolve({ requestId: second.request.requestId, choice: 'tray' })).toMatchObject({ status: 'hidden' })
    for (let i = 0; i < 3; i++) expect(await f.policy.request()).toMatchObject({ status: 'hidden' })
    expect(f.options.prompt).toHaveBeenCalledTimes(2)
    expect(f.options.savePreference).toHaveBeenCalledOnce()
    expect(f.options.ensureTray).toHaveBeenCalledTimes(4)
    expect(f.options.quit).not.toHaveBeenCalled()
  })

  it('leaves the window alive and request retryable on persistence failure', async () => {
    const f = fixture()
    const failure = new Error('EPERM: rename C:\\private\\devhub-config.json.tmp')
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.options.savePreference.mockImplementationOnce(() => { throw failure })
    const first = await f.policy.request()
    if (!first.request) throw new Error('preference missing')
    const input = { requestId: first.request.requestId, choice: 'quit' }
    try {
      expect(await f.policy.resolve(input)).toEqual({
        status: 'failed', request: first.request, error: 'E_SETTINGS_WRITE:close preference'
      })
      expect(log).toHaveBeenCalledWith('Failed to save the close preference:', failure)
      expect(f.options.hide).not.toHaveBeenCalled()
      expect(f.options.quit).not.toHaveBeenCalled()
      expect(await f.policy.resolve(input)).toMatchObject({ status: 'quitting' })
    } finally {
      log.mockRestore()
    }
  })

  it('requires a recoverable tray before hiding and explicit Quit ignores a tray preference', async () => {
    const f = fixture('tray')
    f.options.ensureTray.mockReturnValue(false)
    expect(await f.policy.request()).toMatchObject({ status: 'failed', error: 'E_TRAY_UNAVAILABLE' })
    expect(f.options.hide).not.toHaveBeenCalled()
    expect(await f.policy.request('quit')).toMatchObject({ status: 'quitting' })
    expect(f.options.quit).toHaveBeenCalledExactlyOnceWith('quit')
  })

  it('separates the saved preference from owned-work confirmation, preserving work on cancel', async () => {
    const f = fixture()
    f.setWork([active()])
    const first = await f.policy.request()
    if (!first.request) throw new Error('preference missing')
    const next = await f.policy.resolve({ requestId: first.request.requestId, choice: 'quit' })
    expect(next).toMatchObject({ status: 'confirmation', request: { kind: 'owned-work', work: [active()] } })
    if (!next.request) throw new Error('impact missing')
    await f.policy.resolve({ requestId: next.request.requestId, choice: 'cancel' })
    expect(f.options.getPreference()).toBe('quit')
    expect(f.options.quit).not.toHaveBeenCalled()
    expect(await f.policy.request()).toMatchObject({ request: { kind: 'owned-work' } })
    expect(f.options.savePreference).toHaveBeenCalledOnce()
  })

  it('rechecks exact owned identities before quit and does not use a stale confirmation for new work', async () => {
    const f = fixture('quit')
    f.setWork([active()])
    const first = await f.policy.request()
    if (!first.request) throw new Error('impact missing')
    f.setWork([active(), active('task-2')])
    const next = await f.policy.resolve({ requestId: first.request.requestId, choice: 'quit', confirmOwned: true })
    expect(next.status).toBe('confirmation')
    expect(f.options.quit).not.toHaveBeenCalled()
    if (!next.request) throw new Error('updated impact missing')
    expect(await f.policy.resolve({ requestId: first.request.requestId, choice: 'quit', confirmOwned: true })).toMatchObject({ status: 'failed' })
    f.setWork([])
    expect(await f.policy.resolve({ requestId: next.request.requestId, choice: 'quit', confirmOwned: true })).toMatchObject({ status: 'quitting' })
    expect(f.policy.quitApproved).toBe(true)
  })

  it('does not invent activity from external counts or empty owned work, and exposes unknown evidence', async () => {
    const idle = fixture('quit')
    expect(await idle.policy.request()).toMatchObject({ status: 'quitting' })
    expect(idle.options.prompt).not.toHaveBeenCalled()
    const unknown = fixture('quit')
    unknown.setWork([{ ...active('shell'), state: 'unknown', evidence: 'pty-activity-unavailable' }])
    expect(await unknown.policy.request()).toMatchObject({ request: { work: [{ state: 'unknown' }] } })
    expect(unknown.options.quit).not.toHaveBeenCalled()
  })

  it.each([
    { initial: 'unset' as const, origin: 'close' as const, kind: 'preference' },
    { initial: 'quit' as const, origin: 'quit' as const, kind: 'owned-work' },
  ])('replays the same $kind request after the renderer loses its prompt on reload', async ({ initial, origin, kind }) => {
    const f = fixture(initial)
    if (kind === 'owned-work') f.setWork([active()])
    const first = await f.policy.request(origin)
    expect(first.request?.kind).toBe(kind)
    f.options.prompt.mockClear()
    const retried = await f.policy.request(origin)
    expect(retried).toEqual(first)
    expect(f.options.prompt).toHaveBeenCalledOnce()
    expect(f.options.prompt).toHaveBeenCalledWith(first.request)
    expect(f.options.getPreference()).toBe(initial)
    expect(f.options.savePreference).not.toHaveBeenCalled()
    expect(f.options.hide).not.toHaveBeenCalled()
    expect(f.options.quit).not.toHaveBeenCalled()
  })

  it('emits only one effective confirmation for repeated native/titlebar close requests', async () => {
    const f = fixture('quit')
    f.setWork([active()])
    await Promise.all([f.policy.request(), f.policy.request(), f.policy.request()])
    expect(f.options.prompt).toHaveBeenCalledOnce()
    expect(f.options.quit).not.toHaveBeenCalled()
  })
})
