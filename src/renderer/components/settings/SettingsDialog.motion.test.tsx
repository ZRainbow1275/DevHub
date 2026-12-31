import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { AnnouncementProvider } from '../a11y/AnnouncementProvider'
import { LocaleProvider } from '../i18n/LocaleProvider'
import { A11yRuntimeProvider } from '../../hooks/useA11yRuntime'
import { DEFAULT_A11Y_OS_PREFS, DEFAULT_A11Y_PREFS } from '../../utils/a11y-checks'
import { SettingsDialog } from './SettingsDialog'

function installSettingsBridge() {
  let current = structuredClone(DEFAULT_SETTINGS)
  const getDrives = vi.fn(async () => ['C'])
  const update = vi.fn(async (updates: Partial<AppSettings>) => {
    current = {
      ...current,
      ...updates,
      appearance: updates.appearance
        ? { ...current.appearance, ...updates.appearance }
        : current.appearance,
    }
    return current
  })

  Object.defineProperty(window, 'devhub', {
    configurable: true,
    writable: true,
    value: {
      settings: {
        get: vi.fn(async () => current),
        update,
      },
      system: {
        getDrives,
      },
      i18n: {
        getLocale: vi.fn(async () => ({ locale: 'zh-CN' })),
        setLocale: vi.fn(async (locale: 'zh-CN' | 'en-US') => ({ success: true, locale })),
        listLocales: vi.fn(async () => ({ manifest: [] })),
      },
      r8: {
        cli: { detectAll: vi.fn(async () => ({ results: [], lastFullScanAt: null, scanDurationMs: 0, errors: [] })) },
        themeDecoration: {
          listCustomSvg: vi.fn(async () => ({ items: [] })),
          getSoundConfig: vi.fn(async () => null),
          setSoundConfig: vi.fn(async () => undefined),
          set: vi.fn(async () => undefined),
        },
      },
    } as unknown as Window['devhub'],
  })

  return { update, getDrives }
}

describe('SettingsDialog content motion', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([false, true])('keeps stored reduced motion active when Advanced remounts (embedded=%s)', async (embedded) => {
    installSettingsBridge()
    const prefs = { ...DEFAULT_A11Y_PREFS, reducedMotion: true }
    const getPrefs = vi.fn(async () => prefs)
    const setPrefs = vi.fn(async () => { throw new Error('Remount must not save preferences') })
    const runSelfCheck = vi.fn(async () => { throw new Error('Remount must not start a self-check') })
    window.devhub.r8.a11y = { getPrefs, setPrefs, osPrefs: vi.fn(async () => DEFAULT_A11Y_OS_PREFS), runSelfCheck }
    render(<LocaleProvider><AnnouncementProvider><A11yRuntimeProvider>
      <SettingsDialog isOpen embedded={embedded} onClose={vi.fn()} />
    </A11yRuntimeProvider></AnnouncementProvider></LocaleProvider>)

    await screen.findByTestId('design-language-grid')
    const categories = screen.getByRole('navigation', { name: /设置/ })
    const advanced = within(categories).getByRole('button', { name: /^高级/ })
    fireEvent.click(advanced)
    await waitFor(() => expect(document.documentElement.dataset.a11yReducedMotion).toBe('true'))
    fireEvent.click(within(categories).getByRole('button', { name: /^外观/ }))
    fireEvent.click(advanced)

    expect(document.documentElement.dataset.a11yReducedMotion).toBe('true')
    expect(screen.getByRole('switch', { name: '减弱动效' })).toHaveAttribute('aria-checked', 'true')
    expect(getPrefs).toHaveBeenCalledOnce()
    expect(setPrefs).not.toHaveBeenCalled()
    expect(runSelfCheck).not.toHaveBeenCalled()
  })

  it.each(['button', 'Escape'])('returns modal focus to its opener after %s dismissal', async (dismissal) => {
    installSettingsBridge()
    const onClose = vi.fn()
    const view = (isOpen: boolean) => (
      <LocaleProvider>
        <AnnouncementProvider>
          <button data-testid="settings-opener">Settings</button>
          <SettingsDialog isOpen={isOpen} onClose={onClose} />
        </AnnouncementProvider>
      </LocaleProvider>
    )
    const { rerender } = render(view(false))
    const opener = screen.getByTestId('settings-opener')
    opener.focus()
    rerender(view(true))
    const close = await screen.findByTestId('settings-close-button')
    close.focus()
    if (dismissal === 'button') fireEvent.click(close)
    else fireEvent.keyDown(close, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    rerender(view(false))
    expect(opener).toHaveFocus()
  })

  it('does not restore modal focus when embedded settings close', async () => {
    installSettingsBridge()
    const view = (isOpen: boolean) => (
      <LocaleProvider>
        <AnnouncementProvider>
          <button data-testid="settings-opener">Settings</button>
          <button data-testid="other-control">Other control</button>
          <SettingsDialog embedded isOpen={isOpen} onClose={vi.fn()} />
        </AnnouncementProvider>
      </LocaleProvider>
    )
    const { rerender } = render(view(false))
    screen.getByTestId('settings-opener').focus()
    rerender(view(true))
    await screen.findByTestId('design-language-grid')
    const other = screen.getByTestId('other-control')
    other.focus()
    rerender(view(false))
    expect(other).toHaveFocus()
  })

  it.each([false, true])('loads drives only when opening the scan category (embedded=%s)', async (embedded) => {
    const { getDrives } = installSettingsBridge()
    render(
      <LocaleProvider>
        <AnnouncementProvider>
          <SettingsDialog isOpen embedded={embedded} onClose={vi.fn()} />
        </AnnouncementProvider>
      </LocaleProvider>,
    )

    await screen.findByTestId('design-language-grid')
    expect(getDrives).not.toHaveBeenCalled()

    const categories = screen.getByRole('navigation', { name: /设置/ })
    fireEvent.click(within(categories).getByRole('button', { name: /^扫描/ }))

    expect(await screen.findByRole('button', { name: 'C:' })).toBeInTheDocument()
    expect(getDrives).toHaveBeenCalledOnce()
  })

  it('reports a failed drive read on the scan panel without blocking appearance', async () => {
    const { getDrives } = installSettingsBridge()
    getDrives.mockRejectedValueOnce(new Error('disk query timed out'))
    render(
      <LocaleProvider>
        <AnnouncementProvider>
          <SettingsDialog isOpen onClose={vi.fn()} />
        </AnnouncementProvider>
      </LocaleProvider>,
    )

    await screen.findByTestId('design-language-grid')
    const categories = screen.getByRole('navigation', { name: /设置/ })
    fireEvent.click(within(categories).getByRole('button', { name: /^扫描/ }))
    expect(await screen.findByText('无法读取可用盘符')).toHaveAttribute('role', 'status')

    fireEvent.click(within(categories).getByRole('button', { name: /^外观/ }))
    expect(await screen.findByTestId('design-language-grid')).toBeVisible()
  })

  it('keeps modal settings minimum height within its viewport and normal palette restore path', async () => {
    const { update } = installSettingsBridge()
    const onClose = vi.fn()
    render(
      <LocaleProvider>
        <AnnouncementProvider>
          <SettingsDialog isOpen onClose={onClose} />
        </AnnouncementProvider>
      </LocaleProvider>,
    )
    const originalPalette = await screen.findByTestId('palette-option-constructivism')
    expect(screen.getByRole('dialog')).toHaveClass('min-h-[min(480px,92vh)]', 'max-h-[92vh]')
    expect(screen.getByRole('dialog')).not.toHaveClass('min-h-[480px]')
    const nav = screen.getByRole('navigation', { name: /设置/ })
    expect(nav.nextElementSibling).toHaveClass('overflow-y-auto')
    fireEvent.click(screen.getByTestId('palette-option-light'))
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ theme: 'light' }),
    })))
    originalPalette.focus()
    expect(originalPalette).toHaveFocus()
    fireEvent.click(originalPalette)
    await waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ theme: 'constructivism' }),
    })))
    fireEvent.click(screen.getByTestId('settings-close-button'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps one active category keyboard focus and form state across content motion', async () => {
    installSettingsBridge()
    render(
      <LocaleProvider>
        <AnnouncementProvider>
          <SettingsDialog isOpen onClose={vi.fn()} />
        </AnnouncementProvider>
      </LocaleProvider>,
    )

    const followSystem = await screen.findByRole('switch', { name: /跟随系统/ })
    const nav = screen.getByRole('navigation', { name: /设置/ })
    const categories = within(nav).getAllByRole('button')
    const appearanceTab = categories[0]
    const scanTab = categories[1]
    const scrollOwner = nav.nextElementSibling as HTMLElement
    const appearanceContent = scrollOwner.firstElementChild
    const nextFollowSystemState = followSystem.getAttribute('aria-checked') !== 'true'

    expect(categories.every(category => category.classList.contains('content-tab-transition'))).toBe(true)
    expect(appearanceContent).toHaveClass('content-switch-enter')
    fireEvent.keyDown(followSystem, { key: 'Enter' })
    expect(followSystem).toHaveAttribute('aria-checked', String(nextFollowSystemState))
    scrollOwner.scrollTop = 88
    fireEvent.click(appearanceTab)
    expect(scrollOwner.scrollTop).toBe(88)

    scanTab.focus()
    fireEvent.click(scanTab)
    expect(scanTab).toHaveFocus()
    expect(scanTab).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getAllByRole('button').filter(button => button.getAttribute('aria-current') === 'page')).toHaveLength(1)
    expect(nav.nextElementSibling).toBe(scrollOwner)
    expect(scrollOwner.scrollTop).toBe(0)
    expect(scrollOwner.firstElementChild).toHaveClass('content-switch-enter')
    expect(scrollOwner.firstElementChild).not.toBe(appearanceContent)

    appearanceTab.focus()
    fireEvent.click(appearanceTab)
    expect(appearanceTab).toHaveFocus()
    expect(await screen.findByRole('switch', { name: /跟随系统/ })).toHaveAttribute(
      'aria-checked',
      String(nextFollowSystemState),
    )
    await waitFor(() => expect(scrollOwner.firstElementChild).toHaveClass('content-switch-enter'))
  })
})
