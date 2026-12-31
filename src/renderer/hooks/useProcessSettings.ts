import { useEffect, useState } from 'react'

import { APP_SETTINGS_CHANGE_EVENT, DEFAULT_SETTINGS, type AppSettings, type ProcessSettings } from '@shared/types'
import { processSettingsSchema } from '@shared/schemas/process-settings'

type SettingsBridge = NonNullable<typeof window.devhub.settings>

let cachedSettingsBridge: SettingsBridge | null = null
let cachedProcessSettings: ProcessSettings | null = null
let settingsRequestBridge: SettingsBridge | null = null
let settingsRequest: Promise<ProcessSettings> | null = null

export function resolveProcessSettings(settings: AppSettings | null | undefined): ProcessSettings {
  const parsed = processSettingsSchema.safeParse(settings?.process)
  return parsed.success ? parsed.data : DEFAULT_SETTINGS.process
}

export function useProcessSettings(): ProcessSettings {
  const bridgeAtRender = window.devhub?.settings
  const [settings, setSettings] = useState<ProcessSettings>(
    cachedSettingsBridge === bridgeAtRender && cachedProcessSettings
      ? cachedProcessSettings
      : DEFAULT_SETTINGS.process
  )

  useEffect(() => {
    let cancelled = false
    const handleSettingsChange = (event: Event) => {
      const next = resolveProcessSettings((event as CustomEvent<AppSettings>).detail)
      cachedSettingsBridge = window.devhub?.settings ?? null
      cachedProcessSettings = next
      setSettings(next)
    }
    window.addEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)

    const bridge = window.devhub?.settings
    if (bridge) {
      if (cachedSettingsBridge === bridge && cachedProcessSettings) {
        setSettings(cachedProcessSettings)
      } else {
        if (!settingsRequest || settingsRequestBridge !== bridge) {
          settingsRequestBridge = bridge
          settingsRequest = bridge.get()
            .then(resolveProcessSettings)
        }
        const pending = settingsRequest
        void pending.then(next => {
          cachedSettingsBridge = bridge
          cachedProcessSettings = next
          if (!cancelled) setSettings(next)
        }).catch(() => undefined).finally(() => {
          if (settingsRequest === pending) {
            settingsRequest = null
            settingsRequestBridge = null
          }
        })
      }
    }

    return () => {
      cancelled = true
      window.removeEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
    }
  }, [])

  return settings
}
