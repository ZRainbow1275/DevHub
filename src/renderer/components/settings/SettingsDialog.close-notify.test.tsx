import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, deepMergeSettings, type AppSettingsUpdate } from '@shared/types'
import type { ClosePreference } from '@shared/schemas/window-close'
import { SettingsDialog } from './SettingsDialog'
import { AnnouncementProvider } from '../a11y/AnnouncementProvider'
import { LocaleProvider } from '../i18n/LocaleProvider'
import { A11yRuntimeProvider } from '../../hooks/useA11yRuntime'
import { canReleaseWorkbench } from '../../utils/workbenchRetention'

vi.mock('../../hooks/useT', () => ({ useT: () => ({ t: (key: string) => key }) }))

function install(lowMemoryRenderingSupported = true) {
  let settings = structuredClone(DEFAULT_SETTINGS)
  const update = vi.fn(async (patch: AppSettingsUpdate) => {
    settings = deepMergeSettings(settings, patch)
    return settings
  })
  const preference = vi.fn(async (value: ClosePreference) => {
    settings = { ...settings, advanced: { ...settings.advanced, closePreference: value } }
    return settings
  })
  const testOs = vi.fn(async () => ({
    checkedAt: 1000, platform: 'win32', build: 'development', appId: 'com.devhub.app', executable: 'electron.exe',
    supported: true, enabled: true, apiOutcome: 'show', reason: null, delivery: null,
    identity: { configured: true, shortcut: 'unverified', permissions: 'unverified' },
    visibility: { banner: 'unverified', actionCenter: 'unverified', click: 'unverified' }
  }))
  Object.defineProperty(window, 'devhub', { configurable: true, writable: true, value: {
    settings: { lowMemoryRenderingSupported, get: vi.fn(async () => settings), update },
    system: { getDrives: vi.fn(async () => []) },
    window: { setClosePreference: preference },
    i18n: { getLocale: vi.fn(async () => ({ locale: 'zh-CN' })), listLocales: vi.fn(async () => ({ manifest: [] })) },
    r8: { notify: { testOs }, statusbar: { getConfig: vi.fn(async () => null) },
      cli: { detectAll: vi.fn(async () => ({ results: [], lastFullScanAt: null, scanDurationMs: 0 })) },
      integrations: { getFlag: vi.fn(async () => true) },
      command: { listCustom: vi.fn(async () => ({ commands: [] })) } }
  } })
  return { update, preference, testOs }
}

function dialog(isOpen = true) {
  return (
    <LocaleProvider>
      <AnnouncementProvider>
        <A11yRuntimeProvider>
          <SettingsDialog isOpen={isOpen} onClose={vi.fn()} />
        </A11yRuntimeProvider>
      </AnnouncementProvider>
    </LocaleProvider>
  )
}

describe('close preference and Windows notification settings', () => {
  beforeEach(() => vi.clearAllMocks())
  it('retains debounced and in-flight settings writes when the dialog is closed', async () => {
    const bridge = install()
    let finishWrite!: (value: typeof DEFAULT_SETTINGS) => void
    bridge.update.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve }))
    const view = render(dialog())
    fireEvent.click(await screen.findByText('settings.categories.advanced.label'))
    fireEvent.click(await screen.findByRole('switch', { name: 'settings.advancedPanel.minimizeToTray' }))
    view.rerender(dialog(false))
    expect(bridge.update).not.toHaveBeenCalled()
    expect(canReleaseWorkbench()).toBe(false)
    await waitFor(() => expect(bridge.update).toHaveBeenCalledOnce())
    expect(canReleaseWorkbench()).toBe(false)
    await act(async () => finishWrite(DEFAULT_SETTINGS))
    expect(canReleaseWorkbench()).toBe(true)
  })

  it('saves only the low-memory rendering preference and leaves it unchanged on a save error', async () => {
    const bridge = install()
    render(dialog())
    fireEvent.click(await screen.findByText('settings.categories.advanced.label'))
    const toggle = await screen.findByRole('switch', { name: 'settings.advancedPanel.lowMemoryRendering' })
    expect(toggle).toHaveAccessibleDescription('settings.advancedPanel.lowMemoryRenderingDescription')
    bridge.update.mockRejectedValueOnce(new Error('disk full'))
    fireEvent.click(toggle)
    await screen.findByText('settings.advancedPanel.lowMemoryRenderingSaveFailed')
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(bridge.update).toHaveBeenLastCalledWith({ advanced: { lowMemoryRendering: true } })
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(bridge.update).toHaveBeenLastCalledWith({ advanced: { lowMemoryRendering: false } })
    expect(bridge.preference).not.toHaveBeenCalled()
  })

  it('does not offer the low-memory rendering preference on unsupported hosts', async () => {
    install(false)
    render(dialog())
    fireEvent.click(await screen.findByText('settings.categories.advanced.label'))
    expect(await screen.findByLabelText('closeDialog.chooseTitle')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'settings.advancedPanel.lowMemoryRendering' })).not.toBeInTheDocument()
  })
  it('persists and resets the close preference immediately through its owned bridge, not the generic debounce', async () => {
    const bridge = install()
    render(dialog())
    fireEvent.click(await screen.findByText('settings.categories.advanced.label'))
    const select = await screen.findByLabelText('closeDialog.chooseTitle')
    fireEvent.change(select, { target: { value: 'tray' } })
    await waitFor(() => expect(bridge.preference).toHaveBeenCalledWith('tray'))
    await waitFor(() => expect(select).toHaveValue('tray'))
    expect(bridge.update).not.toHaveBeenCalled()
    bridge.preference.mockRejectedValueOnce(new Error('EPERM: rename C:\\private\\devhub-config.json.tmp'))
    fireEvent.change(select, { target: { value: 'quit' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('closeDialog.saveFailed')
    expect(screen.getByRole('alert')).not.toHaveTextContent('devhub-config.json')
    expect(select).toHaveValue('tray')
    fireEvent.change(select, { target: { value: 'unset' } })
    await waitFor(() => expect(bridge.preference).toHaveBeenCalledWith('unset'))
    await waitFor(() => expect(select).toHaveValue('unset'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
  it('offers an explicit diagnostic and never labels API show as observed Windows visibility', async () => {
    const bridge = install()
    render(dialog())
    fireEvent.click(await screen.findByText('settings.categories.notification.label'))
    fireEvent.click(await screen.findByRole('button', { name: 'settings.notificationPanel.testOs' }))
    expect(bridge.testOs).toHaveBeenCalledWith({ confirm: true })
    const result = await screen.findByTestId('os-notification-diagnostic')
    expect(result).toHaveTextContent('show')
    expect(result).toHaveTextContent('settings.notificationPanel.apiShowOnly')
    expect(result).toHaveTextContent('settings.notificationPanel.visibilityUnverified')
    expect(result).toHaveTextContent('settings.notificationPanel.identityUnverified')
    bridge.testOs.mockRejectedValueOnce(new Error('E_UNAVAILABLE:diagnostic bridge'))
    fireEvent.click(screen.getByRole('button', { name: 'settings.notificationPanel.testOs' }))
    await screen.findByText('E_UNAVAILABLE:diagnostic bridge')
    expect(screen.queryByTestId('os-notification-diagnostic')).not.toBeInTheDocument()
  })
})
