import { describe, expect, it, vi } from 'vitest'
import type Store from 'electron-store'
import type { ServiceResult, WindowInfo } from '@shared/types-extended'
import type { WindowLayoutPreset } from '@shared/schemas/r8-runtime'
import { WindowGroupResolver } from './WindowGroupResolver'
import { WindowLayoutPresetStore } from './WindowLayoutPresetStore'

class MemoryPresetStore {
  private presets: WindowLayoutPreset[] = []

  get(key: 'presets', fallback: WindowLayoutPreset[]): WindowLayoutPreset[] {
    return key === 'presets' ? this.presets : fallback
  }

  set(key: 'presets', value: WindowLayoutPreset[]): void {
    if (key === 'presets') this.presets = value
  }
}

function createWindow(): WindowInfo {
  return {
    hwnd: 501,
    title: 'DevHub Main',
    processName: 'DevHub.exe',
    pid: 9001,
    className: 'Chrome_WidgetWin_1',
    rect: { x: 0, y: 0, width: 1200, height: 800 },
    isVisible: true,
    isMinimized: false,
    isSystemWindow: false
  }
}

describe('WindowLayoutPresetStore', () => {
  it('saves, lists, and applies real window move operations by group key', async () => {
    const windowInfo = createWindow()
    const groupKey = new WindowGroupResolver().resolveFingerprint(windowInfo, 0).fingerprintHash
    const moveWindow = vi.fn(async (): Promise<ServiceResult> => ({ success: true }))
    const runtime = {
      scanWindows: vi.fn(async (): Promise<ServiceResult<WindowInfo[]>> => ({ success: true, data: [windowInfo] })),
      moveWindow
    }
    const store = new WindowLayoutPresetStore(runtime, {}, new MemoryPresetStore() as unknown as Store<{ presets: WindowLayoutPreset[] }>)

    const saved = store.save({
      name: 'debug layout',
      windows: [{
        groupKey,
        desktopId: null,
        monitorId: 0,
        bounds: { x: 10, y: 20, width: 640, height: 480 },
        alwaysOnTop: false
      }],
      popouts: [],
      createdAt: 1
    })
    const applied = await store.apply('debug layout')

    expect(saved.preset.name).toBe('debug layout')
    expect(store.list()).toEqual({ presets: ['debug layout'] })
    expect(applied).toMatchObject({ ok: true, applied: [{ groupKey, hwnd: 501 }], failed: [] })
    expect(moveWindow).toHaveBeenCalledWith(501, 10, 20, 640, 480)
  })

  it('fails closed without moving when the authoritative window scan fails', async () => {
    const windowInfo = createWindow()
    const groupKey = new WindowGroupResolver().resolveFingerprint(windowInfo, 0).fingerprintHash
    const moveWindow = vi.fn(async (): Promise<ServiceResult> => ({ success: true }))
    const store = new WindowLayoutPresetStore({
      scanWindows: vi.fn(async () => ({ success: false, error: 'E_SCAN_TIMEOUT' })),
      moveWindow
    }, {}, new MemoryPresetStore() as unknown as Store<{ presets: WindowLayoutPreset[] }>)
    store.save({
      name: 'scan failure',
      windows: [{ groupKey, desktopId: null, monitorId: 0, bounds: windowInfo.rect, alwaysOnTop: false }],
      popouts: [],
      createdAt: 1
    })

    await expect(store.apply('scan failure')).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [{ groupKey: 'scan failure', error: 'E_SCAN_TIMEOUT' }]
    })
    expect(moveWindow).not.toHaveBeenCalled()
  })

  it('preflights every saved target and moves none when one target is missing', async () => {
    const first = createWindow()
    const second = { ...createWindow(), hwnd: 502, pid: 9002, title: 'Sibling', processName: 'sibling.exe' }
    const resolver = new WindowGroupResolver()
    const firstKey = resolver.resolveFingerprint(first, 0).fingerprintHash
    const secondKey = resolver.resolveFingerprint(second, 1).fingerprintHash
    const moveWindow = vi.fn(async (): Promise<ServiceResult> => ({ success: true }))
    const store = new WindowLayoutPresetStore({
      scanWindows: vi.fn(async () => ({ success: true, data: [first] })),
      moveWindow
    }, {}, new MemoryPresetStore() as unknown as Store<{ presets: WindowLayoutPreset[] }>)
    store.save({
      name: 'missing target',
      windows: [
        { groupKey: firstKey, desktopId: null, monitorId: 0, bounds: first.rect, alwaysOnTop: false },
        { groupKey: secondKey, desktopId: null, monitorId: 0, bounds: second.rect, alwaysOnTop: false }
      ],
      popouts: [],
      createdAt: 1
    })

    await expect(store.apply('missing target')).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [{ groupKey: secondKey, error: 'E_WINDOW_NOT_FOUND' }]
    })
    expect(moveWindow).not.toHaveBeenCalled()
  })

  it('stops the layout at the first failed move', async () => {
    const first = createWindow()
    const second = { ...createWindow(), hwnd: 502, pid: 9002, title: 'Sibling', processName: 'sibling.exe' }
    const resolver = new WindowGroupResolver()
    const firstKey = resolver.resolveFingerprint(first, 0).fingerprintHash
    const secondKey = resolver.resolveFingerprint(second, 1).fingerprintHash
    const moveWindow = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'E_MOVE_DENIED' })
      .mockResolvedValue({ success: true })
    const store = new WindowLayoutPresetStore({
      scanWindows: vi.fn(async () => ({ success: true, data: [first, second] })),
      moveWindow
    }, {}, new MemoryPresetStore() as unknown as Store<{ presets: WindowLayoutPreset[] }>)
    store.save({
      name: 'move failure',
      windows: [
        { groupKey: firstKey, desktopId: null, monitorId: 0, bounds: first.rect, alwaysOnTop: false },
        { groupKey: secondKey, desktopId: null, monitorId: 0, bounds: second.rect, alwaysOnTop: false }
      ],
      popouts: [],
      createdAt: 1
    })

    await expect(store.apply('move failure')).resolves.toMatchObject({
      ok: false,
      applied: [],
      failed: [{ groupKey: firstKey, hwnd: first.hwnd, error: 'E_MOVE_DENIED' }]
    })
    expect(moveWindow).toHaveBeenCalledTimes(1)
  })
})
