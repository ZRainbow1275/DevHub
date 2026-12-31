import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, deepMergeSettings, type AppSettings } from '@shared/types'
import type { StatusbarConfig } from '@shared/schemas/r8-runtime'
import { AnnouncementProvider } from '../a11y/AnnouncementProvider'
import { LocaleProvider } from '../i18n/LocaleProvider'
import { createEmptyStatusAggregate } from '../statusbar/statusbar-model'
import { ThemeDecoration } from '../ui/ThemeDecoration'
import { SettingsDialog } from './SettingsDialog'

function buildStatusbarConfig(): StatusbarConfig {
  const aggregate = createEmptyStatusAggregate(1000)
  return {
    updatedAt: 1000,
    tiles: aggregate.tiles
  }
}

function installThemeEditorMock() {
  let saved = DEFAULT_SETTINGS
  const settingsUpdate = vi.fn(async (updates: Partial<AppSettings>) => {
    saved = deepMergeSettings(saved, updates)
    return saved
  })
  const settingsGet = vi.fn(async () => saved)
  Object.defineProperty(window, 'devhub', {
    value: {
      settings: {
        get: settingsGet,
        update: settingsUpdate
      },
      system: {
        getDrives: vi.fn(async () => ['C'])
      },
      i18n: {
        getLocale: vi.fn(async () => ({ locale: 'zh-CN' })),
        setLocale: vi.fn(async (locale: 'zh-CN' | 'en-US') => ({ success: true, locale })),
        listLocales: vi.fn(async () => ({ manifest: [] }))
      },
      r8: {
        statusbar: {
          getConfig: vi.fn(async () => buildStatusbarConfig()),
          setConfig: vi.fn(async (config: StatusbarConfig) => config),
          reset: vi.fn(async () => buildStatusbarConfig())
        },
        themeDecoration: {
          listCustomSvg: vi.fn(async () => ({ items: [] })),
          getSoundConfig: vi.fn(async () => null),
          setSoundConfig: vi.fn(async () => undefined),
          set: vi.fn(async () => undefined)
        }
      }
    } as unknown as Window['devhub'],
    writable: true,
    configurable: true
  })
  return { settingsGet, settingsUpdate }
}

function renderSettings(withDecoration = false) {
  render(
    <LocaleProvider>
      <AnnouncementProvider>
        <SettingsDialog isOpen onClose={vi.fn()} />
        {withDecoration && (
          <div data-testid="theme-decoration-layer"><ThemeDecoration /></div>
        )}
      </AnnouncementProvider>
    </LocaleProvider>
  )
}

describe('SettingsDialog theme preview and editor', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders real preview examples and exports a .devhub-theme.json theme pack', async () => {
    const { settingsGet } = installThemeEditorMock()
    settingsGet.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 150))
      return DEFAULT_SETTINGS
    })
    const clickAnchor = vi.fn()
    let exportedAnchor: HTMLAnchorElement | undefined
    const createObjectURL = vi.fn(() => 'blob:theme-pack')
    const revokeObjectURL = vi.fn()
    const realCreateElement = document.createElement.bind(document)
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL)
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      const element = realCreateElement(tagName, options)
      if (tagName === 'a') {
        exportedAnchor = element as HTMLAnchorElement
        Object.defineProperty(element, 'click', { configurable: true, value: clickAnchor })
      }
      return element
    }) as typeof document.createElement)

    renderSettings()

    await screen.findByTestId('theme-preview-editor')
    expect(screen.getByTestId('theme-preview-card')).toBeTruthy()
    expect(screen.getByTestId('theme-preview-button')).toBeTruthy()
    expect(screen.getByTestId('theme-preview-table')).toBeTruthy()
    expect(screen.getByTestId('theme-preview-chart')).toBeTruthy()
    expect(screen.getByTestId('holiday-theme-settings')).toBeTruthy()
    expect(screen.getByTestId('holiday-theme-list')).toHaveTextContent('春节')
    expect(screen.getByTestId('holiday-theme-list')).toHaveTextContent('圣诞节')
    expect(screen.getByTestId('holiday-theme-list')).toHaveTextContent('万圣节')

    fireEvent.change(screen.getByTestId('theme-editor-accent'), { target: { value: '#112233' } })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200))
    })
    expect(screen.getByTestId('theme-live-preview').getAttribute('data-accent-color')).toBe('#112233')

    fireEvent.click(screen.getByTestId('theme-pack-export'))

    await waitFor(() => expect(clickAnchor).toHaveBeenCalledTimes(1))
    expect(exportedAnchor).toBeDefined()
    expect((exportedAnchor as HTMLAnchorElement).download.endsWith('.devhub-theme.json')).toBe(true)
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:theme-pack')
  })

  it('uses design language cards as the only preset selector and applies the recommended axes', async () => {
    const { settingsUpdate } = installThemeEditorMock()

    renderSettings()

    const designLanguageGrid = await screen.findByTestId('design-language-grid')
    expect(designLanguageGrid).toBeTruthy()
    expect(screen.queryByText('预设组合')).toBeNull()
    expect(screen.getByTestId('palette-option-constructivism')).toHaveTextContent('紧凑 / 锐利 / 均衡')
    expect(screen.queryByText(/COMPACT\s*\/\s*SHARP\s*\/\s*BALANCED/)).toBeNull()
    expect(screen.getByTestId('holiday-theme-list')).toHaveTextContent('春节')
    expect(screen.getByTestId('holiday-theme-list')).not.toHaveTextContent('SPRING FESTIVAL')
    expect(screen.getByTestId('statusbar-setting-tile-cpu')).toHaveTextContent('顺序 1/拖动排序')
    expect(screen.queryByText(/HOWLER ENABLED|ASSERT_THEME_DECORATION|HOLIDAY THEMES 3/)).toBeNull()

    const modernLightOption = screen.getByTestId('palette-option-modern-light')
    expect(modernLightOption).toHaveTextContent('标准 / 柔和 / 均衡')
    expect(modernLightOption.getAttribute('data-preset-id')).toBe('modern-light-balanced')
    fireEvent.click(modernLightOption)

    await waitFor(() => {
      expect(settingsUpdate).toHaveBeenCalledWith(expect.objectContaining({
        appearance: expect.objectContaining({
          theme: 'modern-light',
          informationDensity: 'standard',
          radiusFamily: 'soft',
          motionLevel: 'balanced',
          followSystemTheme: false,
          decoration: expect.objectContaining({ kind: 'diagonals' })
        })
      }))
    })
    expect(settingsUpdate).toHaveBeenCalledTimes(1)
  })

  it('previews the three manual axes and persists their combined change once', async () => {
    const { settingsUpdate } = installThemeEditorMock()
    renderSettings()

    fireEvent.change(await screen.findByRole('combobox', { name: '信息密度' }), { target: { value: 'comfortable' } })
    fireEvent.change(screen.getByRole('combobox', { name: '圆角风格' }), { target: { value: 'round' } })
    fireEvent.change(screen.getByRole('combobox', { name: '动效水平' }), { target: { value: 'expressive' } })

    expect(document.documentElement.dataset).toMatchObject({ density: 'comfortable', radiusFamily: 'round', motionLevel: 'expressive' })
    expect(settingsUpdate).not.toHaveBeenCalled()
    await waitFor(() => expect(settingsUpdate).toHaveBeenCalledOnce())
    expect(settingsUpdate).toHaveBeenCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ informationDensity: 'comfortable', radiusFamily: 'round', motionLevel: 'expressive' })
    }))
  })

  it('previews and saves reduced motion when disabled and balanced motion when re-enabled', async () => {
    const { settingsUpdate } = installThemeEditorMock()
    renderSettings()

    const toggle = await screen.findByRole('switch', { name: '动画效果' })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(document.documentElement.dataset.motionLevel).toBe('reduced')
    expect(settingsUpdate).not.toHaveBeenCalled()
    await waitFor(() => expect(settingsUpdate).toHaveBeenCalledOnce())
    expect(settingsUpdate).toHaveBeenCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ enableAnimations: false, motionLevel: 'reduced' })
    }))

    fireEvent.click(toggle)
    expect(toggle).toBeChecked()
    expect(document.documentElement.dataset.motionLevel).toBe('balanced')
    await waitFor(() => expect(settingsUpdate).toHaveBeenCalledTimes(2))
    expect(settingsUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ enableAnimations: true, motionLevel: 'balanced' })
    }))
  })

  it('restores the saved palette and density after a rejected appearance save', async () => {
    const { settingsUpdate } = installThemeEditorMock()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    settingsUpdate.mockRejectedValueOnce(new Error('settings write rejected'))
    renderSettings()

    fireEvent.click(await screen.findByTestId('palette-option-light'))
    expect(document.documentElement.dataset).toMatchObject({ palette: 'light', density: 'comfortable' })
    expect(localStorage.getItem('devhub:density')).toBe('comfortable')

    await waitFor(() => expect(document.documentElement.dataset).toMatchObject({ palette: 'constructivism', density: 'standard' }))
    expect(localStorage.getItem('devhub:density')).toBe('standard')
    expect(settingsUpdate).toHaveBeenCalledOnce()
  })

  it('keeps a newer palette preview while an earlier failed save is reloaded', async () => {
    const { settingsGet, settingsUpdate } = installThemeEditorMock()
    let resolveRecovery!: (settings: AppSettings) => void
    const recovery = new Promise<AppSettings>(resolve => { resolveRecovery = resolve })
    const reload = vi.fn(() => recovery)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    settingsUpdate.mockRejectedValueOnce(new Error('settings write rejected'))
    renderSettings()

    const light = await screen.findByTestId('palette-option-light')
    settingsGet.mockImplementationOnce(reload)
    fireEvent.click(light)
    await waitFor(() => expect(reload).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByTestId('palette-option-cyberpunk'))
    await act(async () => { resolveRecovery(DEFAULT_SETTINGS) })
    expect(document.documentElement.dataset.palette).toBe('cyberpunk')

    await waitFor(() => expect(settingsUpdate).toHaveBeenCalledTimes(2))
    expect(settingsUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      appearance: expect.objectContaining({ theme: 'cyberpunk' })
    }))
  })

  it('keeps the real decoration layer in preview until a rejected save restores it', async () => {
    const { settingsUpdate } = installThemeEditorMock()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    settingsUpdate.mockRejectedValueOnce(new Error('settings write rejected'))
    renderSettings(true)

    const layer = screen.getByTestId('theme-decoration-layer')
    const card = await screen.findByTestId('palette-option-modern-light')
    await act(async () => { fireEvent.click(card) })
    expect(layer.firstElementChild).toHaveAttribute('data-decoration-kind', 'diagonals')
    expect(settingsUpdate).not.toHaveBeenCalled()

    await waitFor(() => expect(layer).toBeEmptyDOMElement())
    expect(settingsUpdate).toHaveBeenCalledOnce()
  })
})
