import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings, type MotionLevel } from '@shared/types'
import type { PopoutBridgeMessage } from '@shared/schemas/r8-runtime'
import { DEFAULT_A11Y_PREFS } from '../utils/a11y-checks'
import { A11yRuntimeProvider, useA11yRuntime } from './useA11yRuntime'
import { usePopoutThemeBridge } from './usePopoutThemeBridge'
import { useTheme } from './useTheme'

function installMotionQuery(initial: boolean) {
  const name = '(prefers-reduced-motion: reduce)'
  const motion = Object.assign(new EventTarget(), { matches: initial, media: name })
  vi.stubGlobal('matchMedia', vi.fn((query: string) => query === name
    ? motion
    : Object.assign(new EventTarget(), { matches: false, media: query })))
  return (matches: boolean) => {
    motion.matches = matches
    motion.dispatchEvent(Object.assign(new Event('change'), { matches }))
  }
}

function themeSettings(motionLevel: MotionLevel) {
  return { ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, motionLevel } }
}

function installSettings(initial: AppSettings) {
  let stored = initial
  const get = vi.fn(async () => stored)
  const update = vi.fn(async (next: Partial<AppSettings>) => {
    stored = { ...stored, ...next, appearance: { ...stored.appearance, ...next.appearance } }
    return stored
  })
  vi.stubGlobal('devhub', { settings: { get, update } })
  return { update }
}

describe('Windows motion override in the renderer', () => {
  const root = document.documentElement

  afterEach(() => {
    vi.unstubAllGlobals()
    delete root.dataset.motionLevel
    delete root.dataset.a11yReducedMotion
  })

  it('keeps an explicit motion choice while the system override controls the screen', async () => {
    const changeMotion = installMotionQuery(true)
    const { update } = installSettings(themeSettings('balanced'))
    const { result } = renderHook(useTheme)
    await waitFor(() => expect(root.dataset.motionLevel).toBe('reduced'))

    await act(async () => { await result.current.setMotionLevel('expressive') })
    expect(root.dataset.motionLevel).toBe('reduced')
    expect(update.mock.calls[0]?.[0].appearance?.motionLevel).toBe('expressive')

    act(() => changeMotion(false))
    await waitFor(() => expect(root.dataset.motionLevel).toBe('expressive'))
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('does not save a system motion override when adjusting density', async () => {
    installMotionQuery(true)
    const { update } = installSettings(themeSettings('expressive'))
    const { result } = renderHook(useTheme)
    await waitFor(() => expect(root.dataset.motionLevel).toBe('reduced'))

    await act(async () => { await result.current.setDensity('comfortable') })
    expect(update.mock.calls[0]?.[0].appearance).toMatchObject({
      informationDensity: 'comfortable', motionLevel: 'expressive'
    })
    expect(root.dataset.motionLevel).toBe('reduced')
  })

  it.each(['workbench', 'popout'])('changes only the effective motion in the %s', async owner => {
    const changeMotion = installMotionQuery(false)
    const settings = themeSettings('expressive')
    settings.appearance.decoration = {
      kind: 'scanline', positions: ['header'], opacity: 0.16, blendMode: 'screen', scale: 1, motionRespect: true
    }
    const { update } = installSettings(settings)
    const useOwner = owner === 'workbench' ? useTheme : usePopoutThemeBridge
    renderHook(useOwner)
    await waitFor(() => expect(root.dataset.motionLevel).toBe('expressive'))
    expect(root.dataset.decorationKind).toBe('scanline')

    const changes: (string | null)[] = []
    const observer = new MutationObserver(records => changes.push(...records.map(record => record.attributeName)))
    observer.observe(root, { attributes: true })
    try {
      for (const [reduced, expected] of [[true, 'reduced'], [false, 'expressive']] as const) {
        await act(async () => { changeMotion(reduced) })
        changes.push(...observer.takeRecords().map(record => record.attributeName))
        expect(root.dataset.motionLevel).toBe(expected)
        expect(root.dataset.decorationKind).toBe('scanline')
        expect(changes.splice(0)).toEqual(['data-motion-level'])
      }
      expect(update).not.toHaveBeenCalled()
    } finally {
      observer.disconnect()
    }
  })

  it('releases a stale native snapshot when the browser observes the system restoring motion', async () => {
    const changeMotion = installMotionQuery(true)
    const osPrefs = vi.fn(async () => ({ reducedMotion: true, highContrast: false, forcedColors: false }))
    vi.stubGlobal('devhub', { r8: { a11y: {
      osPrefs, getPrefs: vi.fn(async () => ({ ...DEFAULT_A11Y_PREFS, followOsSettings: true }))
    } } })
    const { result } = renderHook(useA11yRuntime, { wrapper: A11yRuntimeProvider })
    await act(async () => { await Promise.resolve() })
    expect(osPrefs).toHaveBeenCalledOnce()
    expect(root.dataset.a11yReducedMotion).toBe('true')

    act(() => changeMotion(false))
    expect(result.current.osPrefs.reducedMotion).toBe(false)
    expect(root.dataset.a11yReducedMotion).toBe('false')
  })

  it('uses native motion when the browser media API is missing', async () => {
    vi.stubGlobal('matchMedia', undefined)
    vi.stubGlobal('devhub', { r8: { a11y: {
      osPrefs: vi.fn(async () => ({ reducedMotion: true, highContrast: false, forcedColors: false })),
      getPrefs: vi.fn(async () => ({ ...DEFAULT_A11Y_PREFS, followOsSettings: true }))
    } } })
    renderHook(useA11yRuntime, { wrapper: A11yRuntimeProvider })
    await waitFor(() => expect(root.dataset.a11yReducedMotion).toBe('true'))
  })

  it('keeps an open popout in sync, including a preference received while motion is reduced', async () => {
    const changeMotion = installMotionQuery(false)
    const get = vi.fn(async () => themeSettings('expressive'))
    const onBridgeMessage = vi.fn((_listener: (message: PopoutBridgeMessage) => void) => () => undefined)
    vi.stubGlobal('devhub', { settings: { get }, r8: { popout: { onBridgeMessage } } })
    const { unmount } = renderHook(() => usePopoutThemeBridge())
    await waitFor(() => expect(root.dataset.motionLevel).toBe('expressive'))

    act(() => changeMotion(true))
    expect(root.dataset.motionLevel).toBe('reduced')
    act(() => onBridgeMessage.mock.calls[0]?.[0]({
      windowId: 'detached-detail', type: 'sync', key: 'theme-settings',
      value: { emittedAt: 10, settings: themeSettings('balanced') }
    }))
    expect(root.dataset.motionLevel).toBe('reduced')

    act(() => changeMotion(false))
    expect(root.dataset.motionLevel).toBe('balanced')
    expect(get).toHaveBeenCalledOnce()

    unmount()
    act(() => changeMotion(true))
    expect(root.dataset.motionLevel).toBe('balanced')
  })

  it('does not let an older popout boot read replace the latest bridged preference', async () => {
    const changeMotion = installMotionQuery(true)
    let finishBoot!: (settings: AppSettings) => void
    const boot = new Promise<AppSettings>((resolve) => { finishBoot = resolve })
    const subscribe = vi.fn((_listener: (message: PopoutBridgeMessage) => void) => () => undefined)
    vi.stubGlobal('devhub', { settings: { get: () => boot }, r8: { popout: { onBridgeMessage: subscribe } } })
    renderHook(() => usePopoutThemeBridge())
    act(() => subscribe.mock.calls[0]?.[0]({
      windowId: 'detached-detail', type: 'sync', key: 'theme-settings',
      value: { emittedAt: 10, settings: themeSettings('expressive') }
    }))
    await act(async () => { finishBoot(themeSettings('balanced')); await boot })
    expect(root.dataset.motionLevel).toBe('reduced')
    act(() => changeMotion(false))
    expect(root.dataset.motionLevel).toBe('expressive')
  })
})
