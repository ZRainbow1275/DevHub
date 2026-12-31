import { useCallback, useEffect, useState } from 'react'
import { APP_SETTINGS_CHANGE_EVENT, type AppSettings, type ThemeDecorationConfig, type ThemeOption } from '@shared/types'
import {
  THEME_DECORATION_CHANGE_EVENT,
  applyHolidayThemeToDocument,
  applyThemeDecorationToDocument,
  getPaletteDecorationConfig,
  normalizePalette,
  normalizeThemeDecorationConfig,
  promptHolidayThemeIfNeeded,
  resolveEffectiveThemeDecoration,
  resolveHolidayTheme,
} from '../theme/theme-language'

function getFallbackDecoration(): ThemeDecorationConfig {
  return getPaletteDecorationConfig('constructivism')
}

function getThemeFromSettings(settings: AppSettings | null): ThemeOption {
  return normalizePalette(settings?.appearance?.theme)
}

export function useDecoration() {
  const [config, setConfig] = useState<ThemeDecorationConfig>(() => getFallbackDecoration())
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let ignoreInitialRead = false

    const applyConfig = (next: ThemeDecorationConfig) => {
      setConfig(next)
      applyThemeDecorationToDocument(next)
      setLoaded(true)
    }

    void window.devhub?.settings?.get?.()
      .then((settings: AppSettings | null) => {
        if (ignoreInitialRead) return
        const holiday = promptHolidayThemeIfNeeded(settings?.appearance)
        applyHolidayThemeToDocument(holiday)
        applyConfig(resolveEffectiveThemeDecoration(settings))
      })
      .catch(() => {
        if (ignoreInitialRead) return
        applyHolidayThemeToDocument(resolveHolidayTheme(null))
        applyConfig(getFallbackDecoration())
      })

    const handleDecorationChange = (event: Event) => {
      const next = normalizeThemeDecorationConfig((event as CustomEvent<unknown>).detail)
      ignoreInitialRead = true
      applyConfig(next)
    }

    const handleSettingsChange = (event: Event) => {
      const settings = (event as CustomEvent<AppSettings>).detail
      if (!settings?.appearance) return
      ignoreInitialRead = true
      applyConfig(resolveEffectiveThemeDecoration(settings))
    }

    window.addEventListener(THEME_DECORATION_CHANGE_EVENT, handleDecorationChange)
    window.addEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
    return () => {
      ignoreInitialRead = true
      window.removeEventListener(THEME_DECORATION_CHANGE_EVENT, handleDecorationChange)
      window.removeEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
    }
  }, [])

  const setDecoration = useCallback(async (updates: Partial<ThemeDecorationConfig>) => {
    const settings = await window.devhub?.settings?.get?.()
    const palette = getThemeFromSettings(settings ?? null)
    const current = normalizeThemeDecorationConfig(settings?.appearance?.decoration ?? config, palette)
    const next = normalizeThemeDecorationConfig({ ...current, ...updates }, palette)
    setConfig(next)
    applyThemeDecorationToDocument(next)
    window.dispatchEvent(new CustomEvent<ThemeDecorationConfig>(THEME_DECORATION_CHANGE_EVENT, { detail: next }))

    if (settings?.appearance && window.devhub?.settings?.update) {
      await window.devhub.settings.update({
        appearance: {
          ...settings.appearance,
          decoration: next,
        },
      })
    }

    return next
  }, [config])

  return {
    config,
    loaded,
    setDecoration,
  } as const
}
