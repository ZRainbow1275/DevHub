import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const notificationMockState = vi.hoisted(() => ({
  supported: false,
  autoShow: true,
  constructError: undefined as Error | undefined,
  show: vi.fn(),
  close: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => void>(),
  options: [] as unknown[],
  checkSupport: vi.fn(),
  activationHandler: undefined as ((details: unknown) => void) | undefined
}))

vi.mock('electron', () => {
  class MockNotification {
    constructor(options: unknown) {
      if (notificationMockState.constructError) throw notificationMockState.constructError
      notificationMockState.options.push(options)
    }

    static handleActivation(callback: (details: unknown) => void): void {
      notificationMockState.activationHandler = callback
    }

    static isSupported(): boolean {
      notificationMockState.checkSupport()
      return notificationMockState.supported
    }

    on(event: string, handler: (...args: unknown[]) => void): void {
      notificationMockState.handlers.set(event, handler)
    }

    removeListener(event: string, handler: (...args: unknown[]) => void): void {
      if (notificationMockState.handlers.get(event) === handler) notificationMockState.handlers.delete(event)
    }

    show(): void {
      notificationMockState.show()
      if (notificationMockState.autoShow) notificationMockState.handlers.get('show')?.()
    }

    close(): void {
      notificationMockState.close()
    }
  }

  return { app: { getLocale: () => 'zh-CN' }, Notification: MockNotification }
})
vi.mock('../AuditLogger', () => ({ auditLogger: { log: vi.fn() } }))

import { getUnifiedNotificationService, resetUnifiedNotificationService, UnifiedNotificationService } from './NotificationService'
import { NotificationService as LegacyNotificationService } from '../NotificationService'
import { DEFAULT_SETTINGS } from '@shared/types'
import { IPC_CHANNELS_EXT } from '@shared/types-extended'

function createWindow() {
  return {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => true), restore: vi.fn(), show: vi.fn(), focus: vi.fn(),
    webContents: {
      isDestroyed: vi.fn(() => false),
      send: vi.fn()
    }
  }
}

describe('UnifiedNotificationService', () => {
  let now = 1_000_000

  beforeEach(() => {
    now = 1_000_000
    vi.clearAllMocks()
    notificationMockState.supported = false
    notificationMockState.autoShow = true
    notificationMockState.constructError = undefined
    notificationMockState.handlers.clear()
    notificationMockState.options.length = 0
    notificationMockState.checkSupport.mockReset()
    notificationMockState.activationHandler = undefined
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it.each([
    [9, 0, '08:00', '10:00', 'quiet-hours'],
    [8, 0, '08:00', '10:00', 'quiet-hours'],
    [10, 0, '08:00', '10:00', null],
    [22, 0, '22:00', '08:00', 'quiet-hours'],
    [7, 59, '22:00', '08:00', 'quiet-hours'],
    [8, 0, '22:00', '08:00', null],
    [9, 0, '09:00', '09:00', null],
    [9, 0, '00:00', '24:00', 'quiet-hours-invalid'],
  ] as const)('applies local quiet hours at %s:%s for %s–%s (%s)', async (hour, minute, quietHoursStart, quietHoursEnd, reason) => {
    now = new Date(2026, 9, 5, hour, minute).getTime()
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({
      mainWindow: mainWindow as never, now: () => now,
      getNotificationSettings: () => ({ ...DEFAULT_SETTINGS.notification, quietHoursEnabled: true, quietHoursStart, quietHoursEnd })
    })
    const response = await service.emit({ level: 'WARN', source: 'system', title: 'Resource alert', body: 'Threshold', channels: ['os-notification', 'statusbar'] })
    expect(service.list()).toHaveLength(1)
    expect(service.list()[0]?.deliveryState).toBe('settled')
    if (reason) {
      expect(response.deliveries).toHaveLength(2)
      expect(response.deliveries.every(item => item.suppressed && item.reason === reason)).toBe(true)
      expect(notificationMockState.show).not.toHaveBeenCalled()
      expect(mainWindow.webContents.send).not.toHaveBeenCalled()
    } else {
      expect(response.deliveries.every(item => item.delivered)).toBe(true)
      expect(notificationMockState.show).toHaveBeenCalledOnce()
    }
  })

  it('reads current notification policy without consuming delivery limits or bypassing it via fallback', async () => {
    now = new Date(2026, 9, 5, 9, 30).getTime()
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const settings = { ...DEFAULT_SETTINGS.notification, enabled: false, quietHoursStart: '08:00', quietHoursEnd: '10:00' }
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now, getNotificationSettings: () => settings })
    service.configureChannel({ channel: 'os-notification', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 1 })
    const input = { level: 'WARN', source: 'system', title: 'Resource alert', body: 'Threshold', channels: ['os-notification'] }
    expect((await service.emit(input)).deliveries).toEqual([{ channel: 'os-notification', delivered: false, suppressed: true, reason: 'global-disabled' }])
    settings.enabled = true
    settings.quietHoursEnabled = true
    expect((await service.emit(input)).deliveries).toEqual([{ channel: 'os-notification', delivered: false, suppressed: true, reason: 'quiet-hours' }])
    expect(mainWindow.webContents.send).not.toHaveBeenCalled()
    expect(notificationMockState.show).not.toHaveBeenCalled()
    expect(service.list()[0]?.occurrenceCount).toBe(2)
    settings.quietHoursEnabled = false
    expect((await service.emit(input)).deliveries[0]?.delivered).toBe(true)
    expect(notificationMockState.show).toHaveBeenCalledOnce()
    expect(service.list()[0]?.occurrenceCount).toBe(3)
    expect((await service.emit(input)).deliveries[0]?.reason).toBe('E_RATE_LIMITED')
  })

  it('does not let an older runtime detach the current notification policy reader', async () => {
    const service = new UnifiedNotificationService({ now: () => now })
    const detachOld = service.setNotificationSettingsReader(() => DEFAULT_SETTINGS.notification)
    const currentSettings = { ...DEFAULT_SETTINGS.notification, enabled: false }
    const detachCurrent = service.setNotificationSettingsReader(() => currentSettings)
    detachOld()
    const input = { level: 'WARN', source: 'system', title: 'Resource alert', body: 'Threshold', channels: ['statusbar'] }
    expect((await service.emit(input)).deliveries[0]?.reason).toBe('global-disabled')
    detachCurrent()
    expect((await service.emit(input)).deliveries[0]?.reason).not.toBe('global-disabled')
  })

  it('rechecks notification policy before a later channel after native delivery was pending', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const mainWindow = createWindow()
    const settings = { ...DEFAULT_SETTINGS.notification, enabled: true, quietHoursEnabled: false }
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now, getNotificationSettings: () => settings })
    service.configureChannel({ channel: 'statusbar', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 1 })
    const input = { level: 'WARN', source: 'system', title: 'Resource alert', body: 'Threshold' }
    const pending = service.emit({ ...input, channels: ['os-notification', 'statusbar'] })
    await vi.waitFor(() => expect(notificationMockState.show).toHaveBeenCalledOnce())
    expect(service.list()[0]?.deliveryState).toBe('pending')
    settings.enabled = false
    notificationMockState.handlers.get('show')!()
    const response = await pending

    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: true }),
      { channel: 'statusbar', delivered: false, suppressed: true, reason: 'global-disabled' }
    ])
    expect(mainWindow.webContents.send).not.toHaveBeenCalled()
    expect(service.list()[0]?.deliveryState).toBe('settled')
    settings.enabled = true
    expect((await service.emit({ ...input, channels: ['statusbar'], aggregationKey: 'statusbar-rate-recheck' })).deliveries[0]?.delivered).toBe(true)
  })

  it('rechecks notification policy before toast fallback after native delivery was pending', async () => {
    now = new Date(2026, 9, 5, 9, 30).getTime()
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const mainWindow = createWindow()
    const settings = { ...DEFAULT_SETTINGS.notification, enabled: true, quietHoursEnabled: false, quietHoursStart: '08:00', quietHoursEnd: '10:00' }
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now, getNotificationSettings: () => settings })
    service.configureChannel({ channel: 'toast', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 1 })
    const input = { level: 'WARN', source: 'system', title: 'Resource alert', body: 'Threshold' }
    const pending = service.emit({ ...input, channels: ['os-notification'] })
    await vi.waitFor(() => expect(notificationMockState.show).toHaveBeenCalledOnce())
    settings.quietHoursEnabled = true
    notificationMockState.handlers.get('failed')!({}, 'native-delivery-failed')
    const response = await pending

    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: false, reason: 'native-delivery-failed' }),
      { channel: 'toast', delivered: false, suppressed: true, reason: 'quiet-hours' }
    ])
    expect(mainWindow.webContents.send).not.toHaveBeenCalledWith('notify:stream', expect.anything())
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('notify:channel-failed', expect.objectContaining({ channel: 'os-notification' }))
    expect(service.list()[0]?.deliveryState).toBe('settled')
    settings.quietHoursEnabled = false
    expect((await service.emit({ ...input, channels: ['toast'], aggregationKey: 'toast-rate-recheck' })).deliveries[0]?.delivered).toBe(true)
  })

  it('restores the real main window when an OS notification has no action, without treating show as visible proof', async () => {
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const result = await service.emit({
      level: 'WARN', source: 'system', title: 'Resource alert', body: 'A sustained threshold',
      channels: ['os-notification'],
    })
    expect(result.deliveries).toContainEqual(expect.objectContaining({ delivered: true }))
    notificationMockState.handlers.get('click')?.()
    expect(mainWindow.restore).toHaveBeenCalledOnce()
    expect(mainWindow.show).toHaveBeenCalledOnce()
    expect(mainWindow.focus).toHaveBeenCalledOnce()
  })

  it('publishes an exact history id and escaped body launch payload for retained Windows notifications', async () => {
    notificationMockState.supported = true
    const service = new UnifiedNotificationService({ now: () => now })
    const response = await service.emit({
      level: 'WARN', source: 'system', title: '<Resource & "alert">', body: "CPU < 90 & owner's process",
      channels: ['os-notification']
    })
    expect(notificationMockState.options[0]).toEqual(expect.objectContaining({
      id: response.id,
      toastXml: expect.stringContaining(`launch="type=click&amp;tag=${response.id}"`)
    }))
    const xml = (notificationMockState.options[0] as { toastXml: string }).toastXml
    expect(xml).toContain('&lt;Resource &amp; &quot;alert&quot;&gt;')
    expect(xml).toContain('CPU &lt; 90 &amp; owner&apos;s process')
    expect(xml).toContain('<audio silent="true"/>')
    expect(xml).not.toContain('activationType="protocol"')
  })

  it('initializes the Windows COM presenter at startup after binding activation, without showing or replaying notifications', () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    notificationMockState.checkSupport.mockImplementationOnce(() => {
      notificationMockState.activationHandler!({ type: 'click', arguments: 'type=click&tag=02d5b6be-d1ad-49e5-920a-67983d5afbd8' })
    })
    service.installWindowsActivationHandler(true)
    expect(notificationMockState.checkSupport).toHaveBeenCalledOnce()
    expect(notificationMockState.show).not.toHaveBeenCalled()
    expect(notificationMockState.options).toHaveLength(0)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
  })

  it('keeps a cold Windows fallback until the owning drawer is subscribed, then delivers it once', () => {
    const window = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: window as never, now: () => now })
    const click = { type: 'click', arguments: 'type=click&tag=02d5b6be-d1ad-49e5-920a-67983d5afbd8' }
    notificationMockState.checkSupport.mockImplementationOnce(() => notificationMockState.activationHandler?.(click))
    service.installWindowsActivationHandler(true, undefined, { waitForStartupRenderer: true })
    expect(notificationMockState.checkSupport).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(window.webContents.send).not.toHaveBeenCalled()
    service.markStartupRendererReady(createWindow() as never)
    expect(window.webContents.send).not.toHaveBeenCalled()
    service.markStartupRendererReady(window as never)
    service.markStartupRendererReady(window as never)
    notificationMockState.activationHandler?.(click)
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' }
    )
    expect(notificationMockState.show).not.toHaveBeenCalled()
  })

  it('does not re-arm a startup wait if the drawer subscribes before the presenter initializes', () => {
    const window = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: window as never, now: () => now })
    service.markStartupRendererReady(window as never)
    notificationMockState.checkSupport.mockImplementationOnce(() => {
      notificationMockState.activationHandler?.({ type: 'click', arguments: 'type=click&tag=02d5b6be-d1ad-49e5-920a-67983d5afbd8' })
    })
    service.installWindowsActivationHandler(true, undefined, { waitForStartupRenderer: true })
    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(
      'r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' }
    )
  })

  it('does not carry a queued native drawer request to a replacement window', () => {
    const previous = createWindow(), replacement = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: previous as never, now: () => now })
    service.installWindowsActivationHandler(true, undefined, { waitForStartupRenderer: true })
    notificationMockState.activationHandler?.({ type: 'click', arguments: 'type=click&tag=02d5b6be-d1ad-49e5-920a-67983d5afbd8' })
    service.setMainWindow(replacement as never)
    service.markStartupRendererReady(previous as never)
    service.markStartupRendererReady(replacement as never)
    expect(previous.webContents.send).not.toHaveBeenCalled()
    expect(replacement.webContents.send).not.toHaveBeenCalled()
  })

  it('does not warm up the presenter or implicitly register generic Electron identity in development startup', () => {
    const service = new UnifiedNotificationService()
    service.installWindowsActivationHandler()
    expect(notificationMockState.activationHandler).toBeTypeOf('function')
    expect(notificationMockState.checkSupport).not.toHaveBeenCalled()
    expect(notificationMockState.show).not.toHaveBeenCalled()
  })

  it('retries a live resource handoff after failed preparation and deduplicates global and instance clicks', async () => {
    notificationMockState.supported = true
    const service = new UnifiedNotificationService({ now: () => now })
    const open = vi.fn<(receipt?: string) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true)
    service.installWindowsActivationHandler(true, open)
    const { id } = await service.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold',
      channels: ['os-notification'], actions: [{ label: 'Monitor', actionId: 'process-resource:open' }],
      context: { navigationExpiresAt: now + 15_000 } })
    const click = { type: 'click', arguments: `type=click&tag=${id}` }
    const activate = notificationMockState.activationHandler
    const instanceClick = notificationMockState.handlers.get('click')
    if (!activate || !instanceClick) throw new Error('Expected both native activation callbacks')
    activate({ ...click, arguments: `${click.arguments}&action=resume` })
    instanceClick()
    expect(open).not.toHaveBeenCalled()
    activate(click)
    instanceClick()
    expect(open.mock.calls).toEqual([[`${id}:${now + 15_000}`]])
    await Promise.resolve()
    activate(click)
    await Promise.resolve()
    activate(click)
    expect(open.mock.calls).toEqual([[`${id}:${now + 15_000}`], [`${id}:${now + 15_000}`]])

    const window = createWindow(), action = vi.fn(() => false)
    const successor = new UnifiedNotificationService({ mainWindow: window as never, now: () => now })
    successor.hydrate(service.list())
    successor.registerAction('process-resource:open', action)
    await expect(successor.resumeResidentNotificationActivation(open.mock.lastCall?.[0])).resolves.toEqual({ target: null })
    expect(action).not.toHaveBeenCalled()
    expect(window.webContents.send).not.toHaveBeenCalled()
  })

  it.each(['exact', 'old-record', 'invalid-time'] as const)(
    'resumes an AI completion without its HWND and restores only exact ended-task data (%s)', async recordKind => {
      notificationMockState.supported = true
      vi.useFakeTimers()
      vi.setSystemTime(now)
      resetUnifiedNotificationService()
      const legacy = new LegacyNotificationService()
      const source = getUnifiedNotificationService()
      const open = vi.fn<(receipt?: string) => Promise<boolean>>().mockResolvedValue(true)
      source.installWindowsActivationHandler(true, open)
      await legacy.notifyTaskComplete('Codex', 2_000, 'task', 'task-native', 999, undefined, {
        transitionId: 'ai-task-complete:codex:task-native:998000', taskStartedAt: 998_000, toolType: 'codex'
      })
      const rows = source.list()
      const [completion] = rows
      if (!completion) throw new Error('Expected a persisted AI completion')
      const { id } = completion
      notificationMockState.activationHandler?.({ type: 'click', arguments: `type=click&tag=${id}` })
      expect(open.mock.calls).toEqual([[`${id}:${now + 30_000}`]])
      legacy.destroy()

      resetUnifiedNotificationService()
      const window = createWindow()
      const successor = getUnifiedNotificationService(window as never)
      const stored = recordKind === 'exact' ? rows : rows.map(row => ({
        ...row, taskCompletedAt: recordKind === 'old-record' ? undefined : 997_999
      }))
      successor.hydrate(JSON.parse(JSON.stringify(stored)))
      const restored = new LegacyNotificationService(window as never)
      const restoreCompletion = vi.fn()
      try {
        await expect(successor.resumeResidentNotificationActivation(open.mock.lastCall?.[0], restoreCompletion)).resolves.toBeNull()
        if (recordKind === 'exact') {
          expect(restoreCompletion).toHaveBeenCalledExactlyOnceWith({
            id: 'task-native', notificationEventId: id, toolType: 'codex',
            startTime: 998_000, endTime: 1_000_000, duration: 2_000, status: 'completed'
          })
          expect(restoreCompletion).toHaveBeenCalledBefore(window.webContents.send)
        } else {
          expect(restoreCompletion).not.toHaveBeenCalled()
        }
        expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith(IPC_CHANNELS_EXT.NAVIGATE_TO_TASK, {
          taskId: 'task-native', taskStartedAt: 998_000, toolType: 'codex', eventId: id
        })
        expect(successor.list()[0]?.context?.navigationRequestedAt).toBe(now)
      } finally {
        restored.destroy()
        resetUnifiedNotificationService()
      }
    }
  )

  it.each(['unknown', 'hydrated', 'hydrated-retry', 'undelivered', 'dismissed', 'expired', 'unsafe', 'raw-hwnd'] as const)(
    'opens the neutral drawer without a headless receipt for a %s click', async reason => {
      notificationMockState.supported = reason !== 'undelivered'
      const id = '02d5b6be-d1ad-49e5-920a-67983d5afbd8'
      const service = new UnifiedNotificationService({ now: () => now })
      const actionId = reason === 'unsafe' ? 'restart:command' : reason === 'raw-hwnd' ? `legacy-focus:${id}` : 'process-resource:open'
      const input = { id, level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold',
        channels: ['os-notification'], actions: [{ label: 'Open', actionId }], context: reason === 'expired'
          ? { navigationExpiresAt: now } : reason === 'raw-hwnd' ? { windowHwnd: 999 } : undefined }
      if (reason !== 'unknown') {
        await service.emit(input)
        if (reason === 'dismissed') service.dismiss({ id })
        if (reason === 'hydrated' || reason === 'hydrated-retry') {
          service.hydrate(service.list().map(row => reason === 'hydrated-retry' ? { ...row, deliveryState: 'pending' } : row))
          if (reason === 'hydrated-retry') expect((await service.emit(input)).deliveries[0]?.delivered).toBe(true)
        }
      }

      const open = vi.fn<(receipt?: string) => Promise<boolean>>().mockResolvedValue(true)
      service.installWindowsActivationHandler(true, open)
      notificationMockState.activationHandler?.({ type: 'click', arguments: `type=click&tag=${id}` })
      expect(open.mock.calls).toEqual([[undefined]])
    }
  )

  it.each(['no-receipt', 'malformed', 'stale-receipt', 'future-receipt', 'missing-record', 'not-loaded', 'not-native',
    'pending', 'dismissed', 'expired-context', 'beyond-context', 'unsafe-action', 'missing-handler', 'handler-failed', 'isolated'] as const)(
    'keeps a %s successor activation in the neutral drawer', async reason => {
      const id = '02d5b6be-d1ad-49e5-920a-67983d5afbd8'
      const window = createWindow()
      const service = new UnifiedNotificationService({ mainWindow: window as never, now: () => now })
      const actionId = reason === 'unsafe-action' ? 'restart:command' : reason === 'handler-failed' ? `legacy-focus:${id}` : 'process-resource:open'
      const navigationExpiresAt = reason === 'expired-context' ? now : reason === 'beyond-context' ? now + 1 : undefined
      const context = reason === 'handler-failed' ? { taskId: 'task-native', taskStartedAt: 998_000, toolType: 'codex', eventId: id }
        : navigationExpiresAt === undefined ? undefined : { navigationExpiresAt }
      if (reason !== 'missing-record') {
        await service.emit({ id, level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold',
          channels: [reason === 'not-native' ? 'toast' : 'os-notification'], actions: [{ label: 'Open', actionId }],
          context })
        if (reason === 'dismissed') service.dismiss({ id })
        if (reason !== 'not-loaded') {
          service.hydrate(service.list({ includeDismissed: true }).map(row => reason === 'pending' ? { ...row, deliveryState: 'pending' } : row))
        }
      }
      const action = vi.fn(() => {
        if (reason === 'handler-failed') throw new Error('navigation failed')
        return false
      })
      if (reason !== 'missing-handler') service.registerAction(actionId, action)
      if (reason === 'isolated') {
        vi.stubEnv('DEVHUB_USER_DATA_DIR', 'isolated-profile')
        vi.stubEnv('DEVHUB_DISABLE_NATIVE_NOTIFICATIONS', '1')
      }
      const expiresAt = reason === 'stale-receipt' ? now : reason === 'future-receipt' ? now + 30_001 : now + 30_000
      const receipt = reason === 'no-receipt' ? undefined : `${id}:${expiresAt}${reason === 'malformed' ? '\n' : ''}`
      const restoreCompletion = vi.fn()
      await expect(service.resumeResidentNotificationActivation(receipt, restoreCompletion)).resolves.toBeNull()
      expect(restoreCompletion).not.toHaveBeenCalled()
      expect(action).toHaveBeenCalledTimes(reason === 'handler-failed' ? 1 : 0)
      expect(window.webContents.send).toHaveBeenCalledWith('r8:command-event', {
        type: 'drawer-open', slot: 'top', contentId: 'notifications.top'
      })
    }
  )

  it('keeps isolated QA notices in the app without touching the Windows presenter', async () => {
    vi.stubEnv('DEVHUB_USER_DATA_DIR', 'test-only-profile')
    vi.stubEnv('DEVHUB_DISABLE_NATIVE_NOTIFICATIONS', '1')
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    service.installWindowsActivationHandler(true)
    const response = await service.emit({ level: 'WARN', source: 'system', title: 'Isolated notice', body: 'Test only',
      channels: ['os-notification', 'toast'] })

    expect(notificationMockState.activationHandler).toBeUndefined()
    expect(notificationMockState.checkSupport).not.toHaveBeenCalled()
    expect(notificationMockState.show).not.toHaveBeenCalled()
    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: false, reason: 'isolated-native-notifications-disabled' }),
      expect.objectContaining({ channel: 'toast', delivered: true })
    ])
  })

  it.each([
    ['test-only-profile', undefined], [undefined, '1']
  ])('retains native startup without the complete QA opt-out (%s, %s)', (profile, optOut) => {
    vi.stubEnv('DEVHUB_USER_DATA_DIR', profile)
    vi.stubEnv('DEVHUB_DISABLE_NATIVE_NOTIFICATIONS', optOut)
    const service = new UnifiedNotificationService()
    service.installWindowsActivationHandler(true)
    expect(notificationMockState.activationHandler).toBeTypeOf('function')
    expect(notificationMockState.checkSupport).toHaveBeenCalledOnce()
  })

  it.each(['instance-first', 'global-first'] as const)('handles native body click once across instance and global callbacks (%s)', async order => {
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    service.installWindowsActivationHandler()
    const action = vi.fn(() => false)
    service.registerAction('process-resource:open', action)
    const response = await service.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold',
      channels: ['os-notification'], actions: [{ label: 'Monitor', actionId: 'process-resource:open' }] })
    const click = notificationMockState.handlers.get('click')!
    const activation = () => notificationMockState.activationHandler!({ type: 'click', arguments: `type=click&tag=${response.id}`, userInputs: {} })
    if (order === 'instance-first') { click(); activation() } else { activation(); click() }
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ id: response.id }), 'os-notification')
    expect(mainWindow.restore).toHaveBeenCalledOnce()
    expect(mainWindow.webContents.send).not.toHaveBeenCalledWith('r8:command-event', expect.anything())
  })

  it('uses the current main window, not the window captured when a retained notification was delivered', async () => {
    notificationMockState.supported = true
    const oldWindow = createWindow(), currentWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: oldWindow as never, now: () => now })
    await service.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['os-notification'] })
    service.setMainWindow(currentWindow as never)
    notificationMockState.handlers.get('click')!()
    expect(oldWindow.show).not.toHaveBeenCalled()
    expect(currentWindow.restore).toHaveBeenCalledOnce()
    expect(currentWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
  })

  it('keeps hydrated retained notifications neutral even when their historical action has been re-registered', async () => {
    notificationMockState.supported = true
    const previous = new UnifiedNotificationService({ now: () => now })
    const response = await previous.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold',
      channels: ['os-notification'], actions: [{ label: 'Monitor', actionId: 'process-resource:open' }] })
    const mainWindow = createWindow(), action = vi.fn()
    const restarted = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    restarted.hydrate(previous.list({ includeDismissed: true }))
    restarted.registerAction('process-resource:open', action)
    restarted.installWindowsActivationHandler()
    notificationMockState.activationHandler!({ type: 'click', arguments: `type=click&tag=${response.id}` })
    await Promise.resolve()
    expect(action).not.toHaveBeenCalled()
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
    expect(notificationMockState.show).toHaveBeenCalledOnce()
  })

  it('keeps a hydrated pending id neutral even when its interrupted OS delivery is retried after restart', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const previous = new UnifiedNotificationService({ now: () => now })
    const pending = previous.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['os-notification'],
      actions: [{ label: 'Monitor', actionId: 'process-resource:open' }] })
    const stored = previous.list({ includeDismissed: true })
    expect(stored[0]?.deliveryState).toBe('pending')
    notificationMockState.handlers.get('show')!()
    await pending
    notificationMockState.autoShow = true
    const mainWindow = createWindow(), action = vi.fn()
    const restarted = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    restarted.hydrate(stored)
    restarted.registerAction('process-resource:open', action)
    const retried = await restarted.emit(stored[0])
    expect(retried.deliveries[0]?.delivered).toBe(true)
    restarted.installWindowsActivationHandler()
    notificationMockState.activationHandler!({ type: 'click', arguments: `type=click&tag=${retried.id}` })
    expect(action).not.toHaveBeenCalled()
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
  })

  it('invalidates a settled-park witness for a new native delivery even after that delivery finishes', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const service = new UnifiedNotificationService({ now: () => now })
    const persist = vi.fn()
    service.setHistoryChangeHandler(persist)
    const initial = service.captureSettledDeliveryCheck()
    expect(initial?.()).toBe(true)
    const input = { level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['os-notification'] }
    const pending = service.emit(input)
    expect(initial?.()).toBe(false)
    expect(service.captureSettledDeliveryCheck()).toBeNull()
    notificationMockState.handlers.get('show')!()
    const result = await pending
    expect(initial?.()).toBe(false)
    expect(persist.mock.lastCall?.[0][0]).toMatchObject({ id: result.id, deliveryState: 'settled' })
    const settled = service.captureSettledDeliveryCheck()
    expect(settled?.()).toBe(true)
    await service.emit({ ...input, id: result.id })
    expect(settled?.()).toBe(true)
  })

  it.each(['missing', 'dismissed', 'expired', 'command', 'raw-hwnd'] as const)('keeps native %s activation neutral without executing targets or commands', async reason => {
    notificationMockState.supported = true
    const mainWindow = createWindow(), action = vi.fn()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const id = '02d5b6be-d1ad-49e5-920a-67983d5afbd8'
    const actionId = reason === 'command' ? 'restart:command' : reason === 'raw-hwnd' ? `legacy-focus:${id}` : 'process-resource:open'
    service.registerAction(actionId, action)
    if (reason !== 'missing') {
      await service.emit({ id, level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['os-notification'],
        actions: [{ label: 'Open', actionId }], context: reason === 'expired' ? { navigationExpiresAt: now } : reason === 'raw-hwnd' ? { windowHwnd: 999 } : undefined })
      if (reason === 'dismissed') service.dismiss({ id })
    }
    service.installWindowsActivationHandler()
    notificationMockState.activationHandler!({ type: 'click', arguments: `type=click&tag=${id}` })
    await Promise.resolve()
    expect(action).not.toHaveBeenCalled()
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
    expect(mainWindow.webContents.send).not.toHaveBeenCalledWith('notification:focus-window', expect.anything())
  })

  it('rejects malformed, command, reply and extra native activation fields before any window or action operation', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    service.installWindowsActivationHandler()
    const id = '02d5b6be-d1ad-49e5-920a-67983d5afbd8'
    const valid = { type: 'click', arguments: `type=click&tag=${id}` }
    for (const input of [null, 'devhub://process/123', {}, { ...valid, type: 'action', actionIndex: 0 },
      { ...valid, type: 'reply', reply: 'command' }, { ...valid, arguments: `${valid.arguments}&tag=${id}` },
      { ...valid, arguments: `${valid.arguments}&uri=https://example.invalid` }, { ...valid, arguments: 'type=click&tag=123' },
      { ...valid, arguments: `type=click&tag=%30${id.slice(1)}` }, { ...valid, userInputs: { command: 'restart' } },
      { ...valid, actionIndex: 0 }, { ...valid, extra: true }]) {
      notificationMockState.activationHandler!(input)
    }
    expect(mainWindow.show).not.toHaveBeenCalled()
    expect(mainWindow.webContents.send).not.toHaveBeenCalled()
  })

  it.each(['extra-arguments', 'invalid-uuid'] as const)('does not let a rejected global native payload fall through to the same-turn instance click (%s)', async reason => {
    notificationMockState.supported = true
    const mainWindow = createWindow(), action = vi.fn(() => false)
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    service.registerAction('process-resource:open', action)
    const response = await service.emit({ level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['os-notification'],
      actions: [{ label: 'Monitor', actionId: 'process-resource:open' }] })
    service.installWindowsActivationHandler()
    notificationMockState.activationHandler!({ type: 'click', arguments: reason === 'extra-arguments'
      ? `type=click&tag=${response.id}&command=restart` : `type=click&tag=${'-'.repeat(36)}` })
    notificationMockState.handlers.get('click')!()
    expect(mainWindow.show).not.toHaveBeenCalled()
    expect(action).not.toHaveBeenCalled()
    await new Promise<void>(resolve => setImmediate(resolve))
    notificationMockState.handlers.get('click')!()
    await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
    expect(mainWindow.show).toHaveBeenCalledOnce()
  })

  it.each([true, false])('allows only exact valid task-generation navigation for native legacy body clicks (valid=%s)', async valid => {
    notificationMockState.supported = true
    const mainWindow = createWindow(), action = vi.fn(() => false)
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const id = '02d5b6be-d1ad-49e5-920a-67983d5afbd8', actionId = `legacy-focus:${id}`
    service.registerAction(actionId, action)
    await service.emit({ id, level: 'INFO', source: 'ai-task', title: 'Task complete', body: 'Complete', channels: ['os-notification'],
      actions: [{ label: 'Task', actionId }], context: { taskId: 'task-native', taskStartedAt: 1_000, toolType: 'codex',
        eventId: valid ? id : '03d5b6be-d1ad-49e5-920a-67983d5afbd8', windowHwnd: 999 } })
    service.installWindowsActivationHandler()
    notificationMockState.activationHandler!({ type: 'click', arguments: `type=click&tag=${id}` })
    await Promise.resolve()
    if (valid) expect(action).toHaveBeenCalledWith(expect.objectContaining({ id }), 'os-notification')
    else {
      expect(action).not.toHaveBeenCalled()
      expect(mainWindow.webContents.send).toHaveBeenCalledWith('r8:command-event', { type: 'drawer-open', slot: 'top', contentId: 'notifications.top' })
    }
  })

  it('preserves critical reminder and silent Windows XML semantics without native command buttons', async () => {
    notificationMockState.supported = true
    const service = new UnifiedNotificationService({ now: () => now })
    await service.emit({ level: 'FATAL', source: 'system', title: 'Critical', body: 'Threshold', channels: ['os-notification'] })
    expect(notificationMockState.options[0]).toEqual(expect.objectContaining({ urgency: 'critical', timeoutType: 'never', silent: false,
      toastXml: expect.stringContaining('scenario="reminder"') }))
    const xml = (notificationMockState.options[0] as { toastXml: string }).toastXml
    expect(xml).not.toContain('<audio silent="true"/>')
    expect(xml).toContain('activationType="system"')
    expect(xml).not.toContain('activationType="foreground"')
  })

  it('keeps a shared neutral action while a newer notification still references it after eviction', async () => {
    const service = new UnifiedNotificationService({ now: () => now })
    const action = vi.fn(() => false)
    service.registerAction('shared-neutral', action)
    const payload = { level: 'WARN', source: 'system', title: 'Resource', body: 'Threshold', channels: ['statusbar'],
      actions: [{ label: 'Monitor', actionId: 'shared-neutral' }] }
    await service.emit({ ...payload, instanceId: 'first' })
    const second = await service.emit({ ...payload, instanceId: 'second' })
    for (let index = 0; index < 199; index++) {
      await service.emit({ ...payload, instanceId: `other-${index}`, actions: [] })
    }
    expect(service.list()).toHaveLength(200)
    await service.invokeAction({ id: second.id, actionId: 'shared-neutral' })
    expect(action).toHaveBeenCalledOnce()
  })

  it('routes ERROR notifications to toast and statusbar while email and webhook remain off by default', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const response = await service.emit({
      level: 'ERROR',
      source: 'ai-task',
      instanceId: 'codex-1',
      title: 'Task failed',
      body: 'The real command failed'
    })

    expect(response.deliveries.map(item => item.channel)).toEqual(['toast', 'statusbar', 'os-notification'])
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('notify:stream', expect.objectContaining({ level: 'ERROR' }))
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('notify:statusbar', expect.objectContaining({ level: 'ERROR' }))
    expect(service.getChannelConfigs().find(item => item.channel === 'email')?.enabled).toBe(false)
    expect(service.getChannelConfigs().find(item => item.channel === 'webhook')?.enabled).toBe(false)
  })

  it('delivers distinct toast notifications emitted inside the same 100ms window', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    await service.emit({
      level: 'FATAL',
      source: 'system',
      title: 'First fatal notification',
      body: 'first',
      channels: ['toast'],
      aggregationKey: 'first-fatal-notification'
    })
    await service.emit({
      level: 'FATAL',
      source: 'system',
      title: 'Second fatal notification',
      body: 'second',
      channels: ['toast'],
      aggregationKey: 'second-fatal-notification'
    })

    const toastDeliveries = mainWindow.webContents.send.mock.calls
      .filter(([channel]) => channel === 'notify:stream')
      .map(([, notification]) => notification)
    expect(toastDeliveries).toEqual([
      expect.objectContaining({ title: 'First fatal notification' }),
      expect.objectContaining({ title: 'Second fatal notification' })
    ])
  })

  it('delivers an explicit INFO completion through the OS and statusbar without a duplicate toast', async () => {
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const response = await service.emit({
      id: '00000000-0000-4000-8000-000000000010',
      level: 'INFO',
      source: 'ai-task',
      instanceId: 'task-1:1000000',
      title: '[Codex CLI-1] 任务完成',
      body: 'Codex CLI\n持续时间: 2分0秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000010'
    })

    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: true }),
      expect.objectContaining({ channel: 'statusbar', delivered: true })
    ])
    expect(notificationMockState.show).toHaveBeenCalledTimes(1)
    expect(notificationMockState.options).toEqual([
      expect.objectContaining({
        title: '[Codex CLI-1] 任务完成',
        body: 'Codex CLI\n持续时间: 2分0秒'
      })
    ])
    expect(mainWindow.webContents.send).not.toHaveBeenCalledWith(
      'notify:stream',
      expect.anything()
    )
  })

  it('suppresses an exact event replay without incrementing occurrence count or delivering twice', async () => {
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const completion = {
      id: '00000000-0000-4000-8000-000000000011',
      level: 'INFO',
      source: 'ai-task',
      instanceId: 'task-1:1000000',
      title: '[Codex CLI-1] 任务完成',
      body: 'Codex CLI\n持续时间: 2分0秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000011'
    }

    const first = await service.emit(completion)
    const replay = await service.emit(completion)

    expect(first.suppressed).toBe(false)
    expect(replay).toEqual(expect.objectContaining({
      id: completion.id,
      suppressed: true,
      aggregated: false,
      occurrenceCount: 1,
      deliveries: []
    }))
    expect(service.list({ includeDismissed: true })).toEqual([
      expect.objectContaining({ id: completion.id, occurrenceCount: 1 })
    ])
    expect(notificationMockState.show).toHaveBeenCalledTimes(1)
  })

  it('suppresses an exact event replay while the first native delivery is pending', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const completion = {
      id: '00000000-0000-4000-8000-000000000020',
      level: 'INFO', source: 'ai-task', title: 'Task complete', body: 'One transition',
      channels: ['os-notification', 'statusbar'], aggregationKey: 'task-complete-event-000000000020',
    }

    const first = service.emit(completion)
    const firstShow = notificationMockState.handlers.get('show')!
    const replay = service.emit(completion)
    const lastShow = notificationMockState.handlers.get('show')!
    const historyBeforeShow = service.list()
    firstShow()
    if (lastShow !== firstShow) lastShow()
    const [firstReceipt, replayReceipt] = await Promise.all([first, replay])

    expect(notificationMockState.show).toHaveBeenCalledOnce()
    expect(historyBeforeShow).toEqual([expect.objectContaining({ id: completion.id, deliveryState: 'pending' })])
    expect(firstReceipt.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: true }),
      expect.objectContaining({ channel: 'statusbar', delivered: true }),
    ])
    expect(replayReceipt).toEqual({ id: completion.id, suppressed: true, aggregated: false, occurrenceCount: 1, deliveries: [] })
    expect(mainWindow.webContents.send).toHaveBeenCalledExactlyOnceWith('notify:statusbar', expect.objectContaining({ id: completion.id }))
    expect(service.list()).toEqual([expect.objectContaining({ id: completion.id, deliveryState: 'settled', occurrenceCount: 1 })])
  })

  it('keeps distinct originals deliverable through aggregation without retrying their live history row', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const service = new UnifiedNotificationService({ now: () => now })
    const original = {
      id: '00000000-0000-4000-8000-000000000021',
      level: 'WARN', source: 'system', title: 'Resource alert', body: 'First occurrence',
      channels: ['os-notification'], aggregationKey: 'same-resource-alert-000000000021',
    }
    const next = { ...original, id: '00000000-0000-4000-8000-000000000022', body: 'Second occurrence' }

    const first = service.emit(original)
    const firstShow = notificationMockState.handlers.get('show')!
    const second = service.emit(next)
    const secondShow = notificationMockState.handlers.get('show')!
    firstShow()
    expect((await first).deliveries[0]?.delivered).toBe(true)

    const replayFirst = service.emit(original)
    const replayFirstShow = notificationMockState.handlers.get('show')!
    const replaySecond = service.emit(next)
    const replaySecondShow = notificationMockState.handlers.get('show')!
    for (const show of new Set([secondShow, replayFirstShow, replaySecondShow])) show()
    const [secondReceipt, ...replays] = await Promise.all([second, replayFirst, replaySecond])

    expect(notificationMockState.show).toHaveBeenCalledTimes(2)
    expect(secondReceipt).toMatchObject({ id: original.id, aggregated: true, occurrenceCount: 2,
      deliveries: [expect.objectContaining({ channel: 'os-notification', delivered: true })] })
    for (const receipt of replays) {
      expect(receipt).toEqual({ id: original.id, suppressed: true, aggregated: false, occurrenceCount: 2, deliveries: [] })
    }
    expect(service.list()).toEqual([expect.objectContaining({ id: original.id, body: next.body, deliveryState: 'settled', occurrenceCount: 2 })])
  })

  it('persists pending delivery before external delivery and settles it afterwards', async () => {
    notificationMockState.supported = true
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    const order: string[] = []
    notificationMockState.show.mockImplementationOnce(() => order.push('deliver'))
    service.setHistoryChangeHandler(notifications => {
      expect(notifications).toContainEqual(expect.objectContaining({
        id: '00000000-0000-4000-8000-000000000015'
      }))
      order.push(`persist:${notifications[0]?.deliveryState}`)
    })

    await service.emit({
      id: '00000000-0000-4000-8000-000000000015',
      level: 'INFO',
      source: 'ai-task',
      title: 'Durable completion',
      body: 'persist before show',
      channels: ['os-notification'],
      aggregationKey: 'task-complete-event-000000000015'
    })

    expect(order).toEqual(['persist:pending', 'deliver', 'persist:settled'])
  })

  it('retries a persisted pending event after restart instead of suppressing it as delivered', async () => {
    notificationMockState.supported = true
    const completion = {
      id: '00000000-0000-4000-8000-000000000019',
      level: 'INFO',
      source: 'ai-task',
      title: 'Crash-safe completion',
      body: 'retry pending delivery',
      channels: ['os-notification'],
      aggregationKey: 'task-complete-event-000000000019'
    }
    const first = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    let persisted: ReturnType<typeof first.list> = []
    first.setHistoryChangeHandler(notifications => {
      persisted = [...notifications]
      throw new Error('simulated-crash-after-persist')
    })

    await expect(first.emit(completion)).rejects.toThrow('simulated-crash-after-persist')
    expect(notificationMockState.show).not.toHaveBeenCalled()
    expect(persisted[0]?.deliveryState).toBe('pending')

    const restarted = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    restarted.hydrate(persisted)
    const replay = await restarted.emit(completion)

    expect(replay.suppressed).toBe(false)
    expect(notificationMockState.show).toHaveBeenCalledTimes(1)
    expect(restarted.list({ includeDismissed: true })[0]?.deliveryState).toBe('settled')
  })

  it('hydrates persisted AI completions without replaying OS or renderer delivery', () => {
    notificationMockState.supported = true
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    service.hydrate([{
      id: '00000000-0000-4000-8000-000000000014',
      level: 'INFO',
      ts: now - 1,
      source: 'ai-task',
      instanceId: 'gemini-session-1',
      title: '[Gemini CLI-1] 任务完成',
      body: 'Gemini CLI\n持续时间: 1分0秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000014',
      actions: [],
      occurrenceCount: 1,
      dismissedAt: null
    }])

    expect(service.list({ includeDismissed: true })).toHaveLength(1)
    expect(notificationMockState.show).not.toHaveBeenCalled()
    expect(mainWindow.webContents.send).not.toHaveBeenCalled()
  })

  it('falls back to one in-app toast when the OS notification channel is unavailable', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const response = await service.emit({
      id: '00000000-0000-4000-8000-000000000012',
      level: 'INFO',
      source: 'ai-task',
      instanceId: 'task-2:1000000',
      title: '[Codex CLI-2] 任务完成',
      body: 'Codex CLI\n持续时间: 1分0秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000012'
    })

    expect(response.deliveries).toEqual([
      expect.objectContaining({
        channel: 'os-notification',
        delivered: false,
        reason: 'os-notification-unsupported'
      }),
      expect.objectContaining({ channel: 'toast', delivered: true }),
      expect.objectContaining({ channel: 'statusbar', delivered: true })
    ])
    expect(mainWindow.webContents.send).toHaveBeenCalledTimes(2)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith(
      'notify:stream',
      expect.objectContaining({ id: '00000000-0000-4000-8000-000000000012' })
    )
  })

  it('falls back to one in-app toast when Electron reports an asynchronous OS delivery failure', async () => {
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const pending = service.emit({
      id: '00000000-0000-4000-8000-000000000013',
      level: 'INFO',
      source: 'ai-task',
      instanceId: 'task-3:1000000',
      title: '[Codex CLI-3] 任务完成',
      body: 'Codex CLI\n持续时间: 3分0秒',
      channels: ['os-notification', 'statusbar'],
      aggregationKey: 'task-complete-event-000000000013'
    })
    await vi.waitFor(() => expect(notificationMockState.show).toHaveBeenCalledTimes(1))
    const fail = notificationMockState.handlers.get('failed')!
    fail({}, 'native-delivery-failed')
    fail({}, 'native-delivery-failed')
    const response = await pending

    expect(response.deliveries).toContainEqual(expect.objectContaining({
      channel: 'os-notification',
      delivered: false,
      reason: 'native-delivery-failed'
    }))
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:channel-failed')).toEqual([[
      'notify:channel-failed',
      expect.objectContaining({
        id: '00000000-0000-4000-8000-000000000013',
        channel: 'os-notification'
      })
    ]])
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:stream')).toEqual([
      [
        'notify:stream',
        expect.objectContaining({
          id: '00000000-0000-4000-8000-000000000013',
          channels: ['toast']
        })
      ]
    ])
  })

  it('reports a native constructor failure once and uses one unified toast fallback', async () => {
    notificationMockState.supported = true
    notificationMockState.constructError = new Error('native-constructor-failed')
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const response = await service.emit({
      id: '00000000-0000-4000-8000-000000000018',
      level: 'INFO',
      source: 'ai-task',
      title: 'Constructor failure',
      body: 'constructor failure',
      channels: ['os-notification'],
      aggregationKey: 'task-complete-event-000000000018'
    })

    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: false, reason: 'native-constructor-failed' }),
      expect.objectContaining({ channel: 'toast', delivered: true })
    ])
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:channel-failed')).toHaveLength(1)
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:stream')).toHaveLength(1)
  })

  it('times out an OS delivery without a show event and uses one unified toast fallback', async () => {
    vi.useFakeTimers()
    notificationMockState.supported = true
    notificationMockState.autoShow = false
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    const pending = service.emit({
      id: '00000000-0000-4000-8000-000000000017',
      level: 'INFO',
      source: 'ai-task',
      title: 'Timed delivery',
      body: 'timeout',
      channels: ['os-notification'],
      aggregationKey: 'task-complete-event-000000000017'
    })
    const lateShow = notificationMockState.handlers.get('show')
    await vi.advanceTimersByTimeAsync(5_000)
    const response = await pending
    lateShow?.()

    expect(response.deliveries).toEqual([
      expect.objectContaining({ channel: 'os-notification', delivered: false, reason: 'os-notification-timeout' }),
      expect.objectContaining({ channel: 'toast', delivered: true })
    ])
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:channel-failed')).toHaveLength(1)
    expect(mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'notify:stream')).toHaveLength(1)
    expect(notificationMockState.close).toHaveBeenCalledTimes(1)
  })

  it('aggregates matching notifications within the default 60s window', async () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })

    for (let index = 0; index < 5; index++) {
      now += 1000
      await service.emit({
        level: 'ERROR',
        source: 'ai-task',
        instanceId: 'same-instance',
        title: 'Repeated failure',
        body: `failure ${index + 1}`
      })
    }

    const list = service.list({ level: 'ERROR' })
    expect(list).toHaveLength(1)
    expect(list[0]?.occurrenceCount).toBe(5)
    expect(list[0]?.body).toBe('failure 5')
    expect(list[0]?.aggregationKey).toHaveLength(64)
  })

  it('migrates persisted legacy aggregation prose without changing ordinary notification bodies', () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    service.hydrate([
      {
        id: '00000000-0000-4000-8000-000000000001',
        level: 'WARN',
        ts: now,
        source: 'system',
        title: 'Legacy aggregate',
        body: 'first body\n\n2 occurrences within 60s window. Latest: latest body',
        channels: ['toast'],
        aggregationKey: 'legacy-aggregate-key',
        actions: [],
        occurrenceCount: 2,
        dismissedAt: null
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        level: 'INFO',
        ts: now - 1,
        source: 'system',
        title: 'Ordinary body',
        body: 'Keep this ordinary body unchanged.',
        channels: ['toast'],
        aggregationKey: 'ordinary-body-key',
        actions: [],
        occurrenceCount: 2,
        dismissedAt: null
      }
    ])

    expect(service.list({ includeDismissed: true })).toEqual([
      expect.objectContaining({ body: 'latest body', occurrenceCount: 2 }),
      expect.objectContaining({ body: 'Keep this ordinary body unchanged.', occurrenceCount: 2 })
    ])
  })

  it('applies user configured aggregation windows immediately', async () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    const config = service.configureAggregation({ windowMs: 120000 })

    expect(config.windowMs).toBe(120000)
    await service.emit({ level: 'WARN', source: 'system', instanceId: 'slow', title: 'Warn', body: 'first' })
    now += 90_000
    await service.emit({ level: 'WARN', source: 'system', instanceId: 'slow', title: 'Warn', body: 'second' })

    expect(service.list({ level: 'WARN' })).toHaveLength(1)
    expect(service.list({ level: 'WARN' })[0]?.occurrenceCount).toBe(2)
  })

  it('does not aggregate FATAL notifications and triggers desktop bell delivery', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })

    await service.emit({ level: 'FATAL', source: 'watchdog', instanceId: 'dead', title: 'Fatal', body: 'first' })
    await service.emit({ level: 'FATAL', source: 'watchdog', instanceId: 'dead', title: 'Fatal', body: 'second' })

    expect(service.list({ level: 'FATAL' })).toHaveLength(2)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('notify:desktop-bell', expect.objectContaining({ level: 'FATAL' }))
  })

  it('invokes registered actions and dismisses the notification', async () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    const handler = vi.fn()
    service.registerAction('restart', handler)
    await service.emit({
      level: 'ERROR',
      source: 'watchdog',
      instanceId: 'svc',
      title: 'Restart required',
      body: 'watchdog failed',
      actions: [{ label: 'restart', actionId: 'restart' }]
    })
    const [notification] = service.list({ level: 'ERROR' })

    await service.invokeAction({ id: notification.id, actionId: 'restart' })

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ id: notification.id }))
    expect(service.list({ level: 'ERROR' })).toHaveLength(0)
    expect(service.list({ level: 'ERROR', includeDismissed: true })[0]?.dismissedAt).toBe(now)
  })

  it('enforces per-channel rate limits but keeps notifications in list', async () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })
    service.configureChannel({ channel: 'toast', enabled: true, minLevel: 'INFO', rateLimitPerMinute: 1 })

    await service.emit({ level: 'INFO', source: 'system', instanceId: 'one', title: 'One', body: 'one' })
    const response = await service.emit({ level: 'INFO', source: 'system', instanceId: 'two', title: 'Two', body: 'two' })

    expect(response.suppressed).toBe(true)
    expect(response.deliveries).toContainEqual(expect.objectContaining({ channel: 'toast', reason: 'E_RATE_LIMITED' }))
    expect(service.list({ level: 'INFO' })).toHaveLength(2)
  })

  it('suspends repeatedly failing webhooks and falls back to toast', async () => {
    const mainWindow = createWindow()
    const service = new UnifiedNotificationService({ mainWindow: mainWindow as never, now: () => now })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 500 } as Response)
    service.configureChannel({
      channel: 'webhook',
      enabled: true,
      minLevel: 'ERROR',
      rateLimitPerMinute: 30,
      webhookConfig: { url: 'https://example.test/hook', method: 'POST', headers: {} }
    })

    for (let index = 0; index < 5; index++) {
      now += 1000
      await service.emit({
        level: 'ERROR',
        source: 'system',
        instanceId: `webhook-${index}`,
        title: 'Webhook failure',
        body: 'webhook failed',
        channels: ['webhook']
      })
    }

    expect(fetchSpy).toHaveBeenCalled()
    expect(service.getChannelConfigs().find(item => item.channel === 'webhook')?.enabled).toBe(false)
    expect(mainWindow.webContents.send).toHaveBeenCalledWith('notify:stream', expect.objectContaining({ title: 'Webhook failure' }))
    fetchSpy.mockRestore()
  })

  it('rejects enabled webhook configs that are not HTTPS', () => {
    const service = new UnifiedNotificationService({ mainWindow: createWindow() as never, now: () => now })

    expect(() => service.configureChannel({
      channel: 'webhook',
      enabled: true,
      minLevel: 'ERROR',
      rateLimitPerMinute: 5,
      webhookConfig: { url: 'http://example.test/hook', method: 'POST', headers: {} }
    })).toThrow('webhook URL must be HTTPS')
  })
})
