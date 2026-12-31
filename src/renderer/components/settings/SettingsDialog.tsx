import { useState, useEffect, useLayoutEffect, useCallback, useRef, useId, type CSSProperties } from 'react'
import { CLOSE_PREFERENCE_WRITE_ERROR, closePreferenceSchema, type ClosePreference } from '@shared/schemas/window-close'
import type { OsNotificationTestResult } from '@shared/schemas/notification'
import type {
  AppSettings,
  AppSettingsUpdate,
  AppearanceSettings,
  ScanSettings,
  ProcessSettings,
  ProcessColumn,
  ProcessDefaultSort,
  ProcessDensity,
  ProcessGroupBy,
  ProcessSortDirection,
  ProcessViewPreference,
  ProcessZombiePolicy,
  NotificationSettings,
  PortPopoutSettings,
  PortPopoutSyncDirection,
  WindowSettings,
  AdvancedSettings,
  FontSize,
  SidebarPosition,
  LayoutMode,
  InformationDensity,
  LogLevel,
  ThemeDecorationConfig,
  ThemeDecorationKind,
  ThemeDecorationPosition,
} from '@shared/types'
import type { FeatureFlagName } from '@shared/feature-flags'
import type {
  A11yPrefs,
  A11ySelfCheckResult,
  BackupBundle,
  CommandRegisterOsProtocolResult,
  CustomCommand,
  CustomSvgEntry,
  DataOwnershipListEntriesResponse,
  DataOwnershipListPathsResponse,
  DataOwnershipPathSummary,
  StatusbarConfig,
  StatusTile,
  ThemeSoundConfig
} from '@shared/schemas/r8-runtime'
import { statusbarConfigSchema } from '@shared/schemas/r8-runtime'
import { THEME_DECORATION_I18N_KEYS, THEME_DECORATION_POSITION_I18N_KEYS } from '@shared/theme-decorations'
import {
  APP_SETTINGS_CHANGE_EVENT,
  DEFAULT_SETTINGS,
  LAYOUT_MODE_CHANGE_EVENT,
  LAYOUT_MODE_STORAGE_KEY,
  PROCESS_COLUMN_VALUES,
  PROCESS_DEFAULT_SORT_VALUES,
  PROCESS_DENSITY_VALUES,
  PROCESS_GROUP_BY_VALUES,
  PROCESS_SORT_DIRECTION_VALUES,
  PROCESS_VIEW_VALUES,
  PROCESS_ZOMBIE_POLICY_VALUES,
  THEME_DECORATION_KIND_VALUES,
  THEME_DECORATION_POSITION_VALUES,
  deepMergeSettings
} from '@shared/types'
import {
  CloseIcon,
  SettingsIcon,
  FolderIcon,
  CheckIcon,
  PaletteIcon,
  ScanIcon,
  ProcessIcon,
  BellIcon,
  LayoutIcon,
  WrenchIcon,
  DownloadIcon,
  UploadIcon,
  PlusIcon,
  TrashIcon,
  CopyIcon,
  ExternalLinkIcon,
} from '../icons'
import { useTheme, type MotionLevel, type RadiusFamily, type ThemeName, type ThemeState } from '../../hooks/useTheme'
import { HOLIDAY_THEME_DEFINITIONS, THEME_DECORATION_CHANGE_EVENT, normalizeThemeDecorationConfig } from '../../theme/theme-language'
import { svgSanitizer } from '../../services/SvgSanitizer'
import { defaultThemeSoundConfig } from '../../services/ThemeSounds'
import { buildThemePack, serializeThemePack, type ThemePackTokens } from '../../theme/theme-pack'
import { SignalWeightPanel } from '../../views/settings/SignalWeightPanel'
import { ToolDetectPanel } from '../../views/settings/ToolDetectPanel'
import { BlocklistEditor } from './BlocklistEditor'
import { LocaleSwitcher } from '../i18n/LocaleSwitcher'
import { useA11yRuntime } from '../../hooks/useA11yRuntime'
import { useAnnounce } from '../../hooks/useAnnounce'
import { useT } from '../../hooks/useT'
import { retainWorkbench } from '../../utils/workbenchRetention'
import type { TranslationKey } from '../../i18n/keys'
import { STATUSBAR_CONFIG_CHANGE_EVENT } from '../statusbar/statusbar-model'
import { localizeStatusTileLabel } from '../statusbar/statusTileI18n'
import { DevHubBrandMark } from '../brand/DevHubBrandMark'
import { useScanModeStore } from '../../stores/scanModeStore'
import { PALETTE_CARDS, PaletteGrid } from './PaletteGrid'

// ============ Types ============

type SettingsCategory = 'appearance' | 'scan' | 'process' | 'notification' | 'window' | 'signal' | 'data' | 'advanced'

const DASHBOARD_GRID_FLAG: FeatureFlagName = 'R8.B.dashboard.grid'

interface CategoryDef {
  key: SettingsCategory
  labelKey: TranslationKey
  sublabelKey: TranslationKey
  icon: React.ComponentType<{ size?: number; className?: string }>
}

function isPlainSettingsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergePendingSettingsUpdates(
  base: AppSettingsUpdate,
  updates: AppSettingsUpdate
): AppSettingsUpdate {
  const merge = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    const result = { ...target }
    for (const key of Object.keys(source)) {
      const sourceValue = source[key]
      const targetValue = result[key]
      result[key] = isPlainSettingsObject(sourceValue) && isPlainSettingsObject(targetValue)
        ? merge(targetValue, sourceValue)
        : sourceValue
    }
    return result
  }

  return merge(
    base as Record<string, unknown>,
    updates as Record<string, unknown>
  ) as AppSettingsUpdate
}

function withoutProcessModeIntent(updates: AppSettingsUpdate): AppSettingsUpdate {
  const process = updates.process as Partial<ProcessSettings> | undefined
  if (!process || !Object.prototype.hasOwnProperty.call(process, 'showSystemProcesses')) return updates
  const { showSystemProcesses: _modeIntent, ...otherProcessFields } = process
  const next = { ...updates }
  if (Object.keys(otherProcessFields).length > 0) {
    next.process = otherProcessFields as ProcessSettings
  } else {
    delete next.process
  }
  return next
}

const CATEGORIES: CategoryDef[] = [
  { key: 'appearance', labelKey: 'settings.categories.appearance.label', sublabelKey: 'settings.categories.appearance.sublabel', icon: PaletteIcon },
  { key: 'scan', labelKey: 'settings.categories.scan.label', sublabelKey: 'settings.categories.scan.sublabel', icon: ScanIcon },
  { key: 'process', labelKey: 'settings.categories.process.label', sublabelKey: 'settings.categories.process.sublabel', icon: ProcessIcon },
  { key: 'notification', labelKey: 'settings.categories.notification.label', sublabelKey: 'settings.categories.notification.sublabel', icon: BellIcon },
  { key: 'window', labelKey: 'settings.categories.window.label', sublabelKey: 'settings.categories.window.sublabel', icon: LayoutIcon },
  { key: 'signal', labelKey: 'settings.categories.signal.label', sublabelKey: 'settings.categories.signal.sublabel', icon: ProcessIcon },
  { key: 'data', labelKey: 'settings.categories.data.label', sublabelKey: 'settings.categories.data.sublabel', icon: FolderIcon },
  { key: 'advanced', labelKey: 'settings.categories.advanced.label', sublabelKey: 'settings.categories.advanced.sublabel', icon: WrenchIcon },
]

const DECORATION_LABELS: Record<ThemeDecorationKind, string> = {
  none: '无装饰',
  'soviet-geo': '苏维埃几何',
  diagonals: '对角线',
  paper: '纸纹',
  scanline: '扫描线',
  grid: '网格',
  golden: '黄金分割',
  noise: '噪点',
  blocks: '色块',
  'custom-svg': '自定义 SVG',
}

const DECORATION_POSITION_LABELS: Record<ThemeDecorationPosition, string> = {
  'card-background': '卡片背景',
  'detail-panel-background': '详情面板',
  'global-background': '全局背景',
  'statusbar-background': '状态栏',
  'empty-state': '空状态',
  header: '头部',
}

const STATUSBAR_TILE_IDS = new Set<StatusTile['id']>([
  'cpu',
  'mem',
  'net',
  'battery',
  'projects',
  'ai-tasks',
  'public-ports',
  'listening-ports',
  'notifications',
  'popouts',
  'theme',
  'cmdk',
  'time'
])

function isStatusbarTileId(value: string): value is StatusTile['id'] {
  return STATUSBAR_TILE_IDS.has(value as StatusTile['id'])
}

// ============ Props ============

interface SettingsDialogProps {
  isOpen: boolean
  onClose: () => void
  // When true, render the settings body inline (no full-screen modal overlay or
  // backdrop) so it can be hosted inside a drawer slot. The close affordance
  // simply closes the host (drawer) instead of dismissing a modal.
  embedded?: boolean
}

// ============ Main Component ============

export function SettingsDialog({ isOpen, onClose, embedded = false }: SettingsDialogProps) {
  const { t } = useT()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('appearance')
  const [statusbarConfig, setStatusbarConfig] = useState<StatusbarConfig | null>(null)
  const [statusbarConfigError, setStatusbarConfigError] = useState<string | null>(null)
  const { theme, themeState, setTheme, previewThemeState } = useTheme()
  const navRef = useRef<HTMLDivElement>(null)
  const panelScrollRef = useRef<HTMLDivElement>(null)
  const emitSettingsChange = useCallback((nextSettings: AppSettings) => {
    window.dispatchEvent(new CustomEvent<AppSettings>(APP_SETTINGS_CHANGE_EVENT, { detail: nextSettings }))
  }, [])

  useEffect(() => {
    if (!isOpen || embedded) return
    const previous = document.activeElement
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [isOpen, embedded])

  useLayoutEffect(() => {
    if (panelScrollRef.current) panelScrollRef.current.scrollTop = 0
  }, [activeCategory])

  useEffect(() => {
    if (isOpen) {
      const devhub = window.devhub
      const loadSettings = devhub?.settings?.get?.() || Promise.resolve(null)
      const loadStatusbarConfig = devhub?.r8?.statusbar?.getConfig?.() || Promise.resolve(null)

      Promise.all([loadSettings, loadStatusbarConfig])
        .then(([s, config]) => {
          if (s) setSettings(s)
          if (config) setStatusbarConfig(statusbarConfigSchema.parse(config))
          setStatusbarConfigError(null)
        })
        .catch((e: Error) => {
          console.error('[SettingsDialog] Error fetching data:', e)
          setStatusbarConfigError(e.message)
        })
    }
  }, [isOpen])

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingUpdatesRef = useRef<AppSettingsUpdate>({})
  const writesInFlight = useRef(0)
  useLayoutEffect(() => retainWorkbench(() => (
    Object.keys(pendingUpdatesRef.current).length > 0 || writesInFlight.current > 0
  )), [])
  const appearanceRevisionRef = useRef(0)
  const handleSave = useCallback(async (updates: AppSettingsUpdate): Promise<void> => {
    const devhub = window.devhub
    if (!devhub?.settings?.update) return
    const sparseUpdates = withoutProcessModeIntent(updates)
    if (Object.keys(sparseUpdates).length === 0) return
    if (sparseUpdates.appearance) appearanceRevisionRef.current += 1
    pendingUpdatesRef.current = mergePendingSettingsUpdates(pendingUpdatesRef.current, sparseUpdates)
    setSettings((current) => (current ? deepMergeSettings(current, sparseUpdates) : current))
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    return new Promise<void>((resolve) => {
      saveTimerRef.current = setTimeout(async () => {
        const merged = pendingUpdatesRef.current
        pendingUpdatesRef.current = {}
        const appearanceRevision = appearanceRevisionRef.current
        const superseded = () => merged.appearance && appearanceRevision !== appearanceRevisionRef.current
        writesInFlight.current += 1
        try {
          const updated = await devhub.settings.update(merged)
          if (superseded()) return
          setSettings(updated)
          emitSettingsChange(updated)
        } catch (error) {
          console.error('Failed to save settings:', error)
          try {
            const restored = await devhub.settings.get?.()
            if (restored && !superseded()) {
              setSettings(restored)
              if (merged.appearance) {
                emitSettingsChange(restored)
                localStorage.setItem('devhub:density', restored.appearance.informationDensity)
              }
            }
          } catch (restoreError) {
            console.error('Failed to restore settings after save error:', restoreError)
          }
        } finally {
          writesInFlight.current -= 1
          resolve()
        }
      }, 300)
    })
  }, [emitSettingsChange])

  const saveStatusbarConfig = useCallback(async (config: StatusbarConfig): Promise<void> => {
    const api = window.devhub?.r8?.statusbar
    if (!api?.setConfig) {
      setStatusbarConfigError('Statusbar config bridge unavailable')
      return
    }
    try {
      const saved = statusbarConfigSchema.parse(await api.setConfig(config))
      setStatusbarConfig(saved)
      setStatusbarConfigError(null)
      window.dispatchEvent(new CustomEvent<StatusbarConfig>(STATUSBAR_CONFIG_CHANGE_EVENT, { detail: saved }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('Failed to save statusbar config:', error)
      setStatusbarConfigError(message)
      throw error
    }
  }, [])

  const saveClosePreference = useCallback(async (preference: ClosePreference): Promise<void> => {
    const bridge = window.devhub?.window?.setClosePreference
    if (!bridge) throw new Error('E_UNAVAILABLE:close preference bridge')
    const updated = await bridge(closePreferenceSchema.parse(preference))
    if (updated.advanced.closePreference !== preference) throw new Error(CLOSE_PREFERENCE_WRITE_ERROR)
    setSettings(updated)
    emitSettingsChange(updated)
  }, [emitSettingsChange])

  const saveLowMemoryRendering = useCallback(async (enabled: boolean): Promise<void> => {
    const bridge = window.devhub?.settings
    if (!bridge?.lowMemoryRenderingSupported) throw new Error('E_UNAVAILABLE:low-memory rendering')
    const updated = await bridge.update({ advanced: { lowMemoryRendering: enabled } })
    if (updated.advanced.lowMemoryRendering !== enabled) throw new Error('E_SETTINGS_WRITE:low-memory rendering')
    setSettings(updated)
    emitSettingsChange(updated)
  }, [emitSettingsChange])

  const resetStatusbarConfig = useCallback(async (): Promise<void> => {
    const api = window.devhub?.r8?.statusbar
    if (!api?.reset) {
      setStatusbarConfigError('Statusbar reset bridge unavailable')
      return
    }
    try {
      const reset = statusbarConfigSchema.parse(await api.reset('settings-dialog'))
      setStatusbarConfig(reset)
      setStatusbarConfigError(null)
      window.dispatchEvent(new CustomEvent<StatusbarConfig>(STATUSBAR_CONFIG_CHANGE_EVENT, { detail: reset }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('Failed to reset statusbar config:', error)
      setStatusbarConfigError(message)
      throw error
    }
  }, [])

  const handleResetDefaults = useCallback(async () => {
    const devhub = window.devhub
    if (!devhub?.settings?.update) return
    try {
      // Reset all categories but preserve firstLaunchDone
      const resetSettings: Partial<AppSettings> = {
        appearance: { ...DEFAULT_SETTINGS.appearance },
        scan: { ...DEFAULT_SETTINGS.scan },
        process: { ...DEFAULT_SETTINGS.process },
        notification: { ...DEFAULT_SETTINGS.notification },
        window: { ...DEFAULT_SETTINGS.window },
        advanced: { ...DEFAULT_SETTINGS.advanced },
      }
      const updated = await devhub.settings.update(resetSettings)
      setSettings(updated)
      emitSettingsChange(updated)
      // Also reset theme in DOM
      setTheme(DEFAULT_SETTINGS.appearance.theme as ThemeName)
    } catch (error) {
      console.error('Failed to reset settings:', error)
    }
  }, [emitSettingsChange, setTheme])

  const handleExportSettings = useCallback(() => {
    if (!settings) return
    const json = JSON.stringify(settings, null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `devhub-settings-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [settings])

  const handleImportSettings = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const imported = JSON.parse(text)
        if (typeof imported !== 'object' || imported === null) {
          throw new Error('Invalid settings file')
        }
        // Apply imported settings
        const devhub = window.devhub
        if (!devhub?.settings?.update) return
        const updated = await devhub.settings.update(imported)
        setSettings(updated)
        emitSettingsChange(updated)
        // Apply theme
        if (updated?.appearance?.theme) {
          setTheme(updated.appearance.theme as ThemeName)
        }
      } catch (error) {
        console.error('Failed to import settings:', error)
      }
    }
    input.click()
  }, [emitSettingsChange, setTheme])

  // Keyboard navigation. Only the full-screen modal variant installs the global
  // Escape / arrow-key handler; the embedded (drawer) variant is non-modal and
  // shares the document with the rest of the app, so it must not hijack Escape
  // or arrow keys from other surfaces. The drawer header/footer close affordance
  // and explicit category clicks cover navigation there.
  useEffect(() => {
    if (!isOpen || embedded) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      // Arrow keys for category navigation
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const currentIndex = CATEGORIES.findIndex((c) => c.key === activeCategory)
        if (currentIndex === -1) return
        e.preventDefault()
        const nextIndex =
          e.key === 'ArrowDown'
            ? (currentIndex + 1) % CATEGORIES.length
            : (currentIndex - 1 + CATEGORIES.length) % CATEGORIES.length
        setActiveCategory(CATEGORIES[nextIndex].key)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, embedded, onClose, activeCategory])

  if (!isOpen) return null

  const dialog = (
    <div
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-labelledby="settings-dialog-title"
      className={
        embedded
          ? 'bg-surface-900 w-full h-full shadow-none flex flex-col relative radius-sm'
          : 'bg-surface-900 border-2 border-surface-600 w-full max-w-4xl mx-4 shadow-elevated flex flex-col relative radius-md h-[min(85vh,56rem)] max-h-[92vh] min-h-[min(480px,92vh)]'
      }
    >
      {/* Diagonal decoration */}
      <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none radius-md" />

      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b-2 border-surface-700 relative z-10 flex-shrink-0">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 bg-gold/20 flex items-center justify-center border-l-3 border-gold radius-sm"
          >
            <SettingsIcon size={20} className="text-gold" />
          </div>
          <div>
            <h2
              id="settings-dialog-title"
              className="text-gold font-bold uppercase tracking-wider text-sm"
              style={{
                fontFamily: 'var(--font-display)',
                transform: 'rotate(-1deg)',
                transformOrigin: 'left center',
              }}
            >
              {t('settings.title', 'Application Settings')}
            </h2>
            <p className="text-xs text-text-muted">{t('settings.eyebrow', 'APPLICATION SETTINGS')}</p>
          </div>
        </div>
        {!embedded && (
          <button
            aria-label={t('settings.close', 'Close settings')}
            onClick={onClose}
            className="btn-icon-sm text-text-muted hover:text-text-primary"
            data-testid="settings-close-button"
          >
            <CloseIcon size={20} />
          </button>
        )}
      </div>

      {/* Body: Left Nav + Right Panel. Embedded variant stacks the nav above the
          panel so it fits a narrow drawer; modal variant keeps the side rail. */}
      <div className={`flex flex-1 overflow-hidden relative z-10 ${embedded ? 'flex-col' : ''}`}>
        {/* Navigation */}
        <nav
          ref={navRef}
          className={
            embedded
              ? 'flex flex-row gap-1 overflow-x-auto border-b-2 border-surface-700 px-2 py-2 flex-shrink-0'
              : 'w-44 lg:w-52 xl:w-56 flex-shrink-0 border-r-2 border-surface-700 overflow-y-auto py-2'
          }
          aria-label={t('settings.nav', 'Settings categories')}
        >
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon
            const isActive = activeCategory === cat.key
            const label = t(cat.labelKey)
            return (
              <button
                key={cat.key}
                onClick={() => setActiveCategory(cat.key)}
                className={`nav-item content-tab-transition ${isActive ? 'nav-item-active' : ''} ${embedded ? 'flex-shrink-0' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                title={embedded ? label : undefined}
              >
                <Icon size={16} className="flex-shrink-0" />
                {embedded ? (
                  <span className="text-xs font-medium truncate">{label}</span>
                ) : (
                  <div className="flex flex-col min-w-0 flex-1">
                    <span className="text-sm font-medium truncate">{label}</span>
                    <span className="text-[10px] text-text-muted tracking-wider truncate">{t(cat.sublabelKey)}</span>
                  </div>
                )}
              </button>
            )
          })}
        </nav>

        {/* Active Panel */}
        <div ref={panelScrollRef} className={`flex-1 overflow-y-auto ${embedded ? 'p-4' : 'p-6'}`}>
          {!settings ? (
            <div className="text-text-muted text-center py-8">{t('settings.loading', 'Loading...')}</div>
          ) : (
            <div key={activeCategory} className="content-switch-enter">
              {activeCategory === 'appearance' && (
                <AppearancePanel
                  settings={settings}
                  onSave={handleSave}
                  theme={theme}
                  themeState={themeState}
                  previewThemeState={previewThemeState}
                  statusbarConfig={statusbarConfig}
                  statusbarConfigError={statusbarConfigError}
                  onStatusbarConfigChange={saveStatusbarConfig}
                  onStatusbarConfigReset={resetStatusbarConfig}
                />
              )}
              {activeCategory === 'scan' && (
                <ScanPanel settings={settings} onSave={handleSave} />
              )}
              {activeCategory === 'process' && (
                <ProcessPanel settings={settings} onSave={handleSave} />
              )}
              {activeCategory === 'notification' && (
                <NotificationPanel settings={settings} onSave={handleSave} />
              )}
              {activeCategory === 'window' && (
                <WindowPanel settings={settings} onSave={handleSave} />
              )}
              {activeCategory === 'signal' && (
                <SignalWeightPanel />
              )}
              {activeCategory === 'data' && (
                <DataOwnershipPanel />
              )}
              {activeCategory === 'advanced' && (
                <AdvancedPanel
                  settings={settings}
                  onSave={handleSave}
                  onSaveClosePreference={saveClosePreference}
                  onSaveLowMemoryRendering={saveLowMemoryRendering}
                  onExport={handleExportSettings}
                  onImport={handleImportSettings}
                  onReset={handleResetDefaults}
                />
              )}
            </div>
          )}
        </div>
      </div>

    </div>
  )

  if (embedded) {
    return dialog
  }

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center animate-fade-in" style={{ zIndex: 'var(--z-tier-modal, 3000)' }}>
      {dialog}
    </div>
  )
}

// ============ Section Header ============

function SectionHeader({ title, borderColor = 'border-accent' }: { title: string; borderColor?: string }) {
  return (
    <h3
      className={`text-sm font-bold text-text-secondary mb-4 uppercase tracking-wider border-l-3 ${borderColor} pl-3`}
      style={{ fontFamily: 'var(--font-display)' }}
    >
      {title}
    </h3>
  )
}

// ============ Toggle ============

function SettingToggle({
  label,
  description,
  checked,
  onChange,
  testId,
  disabled = false,
  ariaBusy = false,
  ariaDescribedBy,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
  testId?: string
  disabled?: boolean
  ariaBusy?: boolean
  ariaDescribedBy?: string
}) {
  return (
    <div
      className={`flex items-center justify-between p-3 bg-surface-800 hover:bg-surface-700 transition-colors border-l-3 border-surface-600 radius-sm ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
      data-testid={testId}
      aria-busy={ariaBusy || undefined}
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onChange(!checked) }}
    >
      <div className="flex flex-col min-w-0 flex-1 mr-3">
        <span className="text-text-secondary text-sm truncate">{label}</span>
        {description && <span className="text-text-muted text-xs mt-0.5 line-clamp-2">{description}</span>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        aria-disabled={disabled || undefined}
        aria-busy={ariaBusy || undefined}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onChange(!checked)
          }
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (disabled) return
          onChange(!checked)
        }}
        className={`relative w-10 h-5 transition-colors cursor-pointer flex-shrink-0 ${checked ? 'bg-accent' : 'bg-surface-600'} radius-sm`}
      >
        <div
          className={`absolute top-0.5 w-4 h-4 bg-white transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'} radius-sm`}
        />
      </button>
    </div>
  )
}

// ============ Slider ============

function SettingSlider({
  label,
  value,
  min,
  max,
  step,
  unit,
  displayValue,
  minDisplayValue,
  maxDisplayValue,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string
  displayValue?: string
  minDisplayValue?: string | number
  maxDisplayValue?: string | number
  onChange: (value: number) => void
}) {
  return (
    <div
      className="p-3 bg-surface-800 border-l-3 border-surface-600 radius-sm"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-text-secondary text-sm">{label}</span>
        <span className="text-accent text-sm font-mono">
          {displayValue ?? value}{unit && ` ${unit}`}
        </span>
      </div>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 bg-surface-600 appearance-none cursor-pointer accent-accent radius-none"
      />
      <div className="flex justify-between text-[10px] text-text-muted mt-1">
        <span>{minDisplayValue ?? min}{unit && ` ${unit}`}</span>
        <span>{maxDisplayValue ?? max}{unit && ` ${unit}`}</span>
      </div>
    </div>
  )
}

// ============ Select ============

function SettingSelect<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return (
    <div
      className="flex items-center justify-between gap-3 p-3 bg-surface-800 border-l-3 border-surface-600 radius-sm"
    >
      <span className="text-text-secondary text-sm truncate min-w-0 flex-1">{label}</span>
      <select
        aria-label={label}
        data-testid={`setting-select-${label}`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as T)}
        className="px-3 py-1.5 bg-surface-700 border border-surface-600 text-text-primary text-sm focus:outline-none focus:border-accent radius-sm max-w-[60%] flex-shrink-0"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  )
}

// ============ String List Editor ============

function StringListEditor({
  items,
  onAdd,
  onRemove,
  placeholder,
  allowBrowse,
}: {
  items: string[]
  onAdd: (item: string) => void
  onRemove: (item: string) => void
  placeholder?: string
  allowBrowse?: boolean
}) {
  const { t } = useT()
  const [newItem, setNewItem] = useState('')

  const handleAdd = () => {
    if (!newItem.trim()) return
    onAdd(newItem.trim())
    setNewItem('')
  }

  const handleBrowse = async () => {
    const devhub = window.devhub
    if (!devhub?.dialog?.openDirectory) return
    const selectedPath = await devhub.dialog.openDirectory()
    if (selectedPath) {
      setNewItem(selectedPath)
    }
  }

  return (
    <div className="space-y-2">
      <div className="space-y-1.5">
        {items.length === 0 ? (
          <p className="text-text-muted text-sm italic px-1">{t('settings.listEditor.empty')}</p>
        ) : (
          items.map((item) => (
            <div
              key={item}
              className="flex items-center justify-between gap-2 bg-surface-800 px-4 py-2 group border-l-3 border-surface-600 radius-sm"
            >
              <span className="text-text-secondary text-sm font-mono truncate flex-1 min-w-0" title={item}>
                {item}
              </span>
              <button
                type="button"
                aria-label={t('settings.listEditor.removeItem').replace('{{item}}', item)}
                onClick={() => onRemove(item)}
                className="btn-icon-sm text-text-muted hover:text-error ml-2 opacity-0 group-hover:opacity-100 transition-opacity"
                title={t('settings.listEditor.remove')}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ))
        )}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={newItem}
          onChange={(e) => setNewItem(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAdd()
          }}
          placeholder={placeholder ?? t('settings.listEditor.placeholder')}
          className="flex-1 px-4 py-2 bg-surface-800 border-2 border-surface-600 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent radius-sm"
        />
        {allowBrowse && (
          <button
            type="button"
            aria-label={t('settings.listEditor.browseFolder')}
            onClick={handleBrowse}
            className="px-3 py-2 bg-surface-800 text-text-secondary hover:bg-surface-700 text-sm transition-colors border-l-2 border-surface-600 radius-sm"
            title={t('settings.listEditor.browseFolder')}
          >
            <FolderIcon size={16} />
          </button>
        )}
        <button
          type="button"
          aria-label={t('settings.listEditor.add')}
          onClick={handleAdd}
          disabled={!newItem.trim()}
          className="px-3 py-2 bg-accent text-white text-sm hover:bg-accent-600 disabled:opacity-50 transition-colors radius-sm"
        >
          <PlusIcon size={16} />
        </button>
      </div>
    </div>
  )
}

function StatusbarTilesSettings({
  config,
  error,
  onChange,
  onReset,
}: {
  config: StatusbarConfig | null
  error: string | null
  onChange: (config: StatusbarConfig) => Promise<void>
  onReset: () => Promise<void>
}) {
  const { t } = useT()
  const [savingTileId, setSavingTileId] = useState<StatusTile['id'] | null>(null)
  const [draggingTileId, setDraggingTileId] = useState<StatusTile['id'] | null>(null)
  const sortedTiles = config ? [...config.tiles].sort((left, right) => left.order - right.order) : []

  const persistConfig = (nextConfig: StatusbarConfig, tileId: StatusTile['id']) => {
    setSavingTileId(tileId)
    void onChange(nextConfig).finally(() => setSavingTileId(null))
  }

  const updateTileVisibility = (tileId: StatusTile['id'], visible: boolean) => {
    if (!config) return
    const nextConfig = statusbarConfigSchema.parse({
      ...config,
      tiles: config.tiles.map((tile) => tile.id === tileId ? { ...tile, visible } : tile),
      updatedAt: Date.now()
    })
    persistConfig(nextConfig, tileId)
  }

  const updateTileOrder = (sourceTileId: StatusTile['id'], targetTileId: StatusTile['id']) => {
    if (!config || sourceTileId === targetTileId) return
    const ordered = [...config.tiles].sort((left, right) => left.order - right.order)
    const sourceIndex = ordered.findIndex(tile => tile.id === sourceTileId)
    const targetIndex = ordered.findIndex(tile => tile.id === targetTileId)
    if (sourceIndex < 0 || targetIndex < 0) return
    const [movedTile] = ordered.splice(sourceIndex, 1)
    if (!movedTile) return
    ordered.splice(targetIndex, 0, movedTile)
    const nextConfig = statusbarConfigSchema.parse({
      ...config,
      tiles: ordered.map((tile, index) => ({ ...tile, order: index })),
      updatedAt: Date.now()
    })
    persistConfig(nextConfig, sourceTileId)
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-4">
        <SectionHeader title={t('settings.statusbar.section')} borderColor="border-success" />
        <button
          type="button"
          data-testid="statusbar-config-reset"
          onClick={() => { void onReset() }}
          className="px-3 py-1.5 text-xs bg-surface-800 border border-surface-600 text-text-muted hover:text-text-primary hover:border-accent transition-colors radius-sm"
        >
          {t('settings.statusbar.reset')}
        </button>
      </div>
      <p className="text-xs text-text-muted mb-3">
        {t('settings.statusbar.description')}
      </p>
      {error && (
        <div className="mb-3 text-xs text-error bg-error/10 border border-error/30 p-2 radius-sm" data-testid="statusbar-config-error">
          {error}
        </div>
      )}
      {!config ? (
        <div className="text-xs text-text-muted bg-surface-800/50 border border-surface-700 p-3 radius-sm">
          {t('settings.statusbar.loading')}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2" data-testid="statusbar-tile-settings">
          {sortedTiles.map((tile) => (
            <div
              key={tile.id}
              data-testid={`statusbar-setting-tile-${tile.id}`}
              draggable
              data-statusbar-dragging={draggingTileId === tile.id ? 'true' : 'false'}
              onDragStart={(event) => {
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', tile.id)
                }
                setDraggingTileId(tile.id)
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault()
                const sourceTileId = event.dataTransfer?.getData('text/plain') ?? ''
                if (isStatusbarTileId(sourceTileId)) {
                  updateTileOrder(sourceTileId, tile.id)
                } else if (draggingTileId) {
                  updateTileOrder(draggingTileId, tile.id)
                }
                setDraggingTileId(null)
              }}
              onDragEnd={() => setDraggingTileId(null)}
            >
              <SettingToggle
                label={localizeStatusTileLabel(tile, t)}
                description={`${t('settings.statusbar.tileOrder', 'Order {{order}} · drag to reorder')
                  .replace('{{order}}', String(tile.order + 1))}${savingTileId === tile.id
                    ? ` · ${t('settings.statusbar.saving', 'Saving')}`
                    : ''}`}
                checked={tile.visible}
                onChange={(visible) => updateTileVisibility(tile.id, visible)}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

// ============ Appearance Panel ============

function AppearancePanel({
  settings,
  onSave,
  theme,
  themeState,
  previewThemeState,
  statusbarConfig,
  statusbarConfigError,
  onStatusbarConfigChange,
  onStatusbarConfigReset,
}: {
  settings: AppSettings
  onSave: (updates: Partial<AppSettings>) => Promise<void>
  theme: ThemeName
  themeState: ThemeState
  previewThemeState: (state: ThemeState) => Promise<void>
  statusbarConfig: StatusbarConfig | null
  statusbarConfigError: string | null
  onStatusbarConfigChange: (config: StatusbarConfig) => Promise<void>
  onStatusbarConfigReset: () => Promise<void>
}) {
  const { t } = useT()
  const appearance = settings.appearance
  const activeDensity = appearance.informationDensity ?? themeState.density
  const activeLayoutMode = appearance.layoutMode ?? 'auto'
  const activeRadiusFamily = appearance.radiusFamily ?? themeState.radiusFamily
  const activeMotionLevel = appearance.motionLevel ?? themeState.motionLevel
  const activeDecoration = normalizeThemeDecorationConfig(appearance.decoration, theme)
  const svgInputRef = useRef<HTMLInputElement | null>(null)
  const [customSvgs, setCustomSvgs] = useState<CustomSvgEntry[]>([])
  const [customSvgStatus, setCustomSvgStatus] = useState<string | null>(null)
  const [customSvgError, setCustomSvgError] = useState<string | null>(null)
  const [themeSoundConfig, setThemeSoundConfig] = useState<ThemeSoundConfig>(() => defaultThemeSoundConfig(theme))
  const [themeSoundError, setThemeSoundError] = useState<string | null>(null)
  const activeThemeDefinition = PALETTE_CARDS.find(item => item.key === theme) ?? PALETTE_CARDS[0]
  const [editorAccentColor, setEditorAccentColor] = useState(activeThemeDefinition.colors[1])
  const [editorCardRadiusPx, setEditorCardRadiusPx] = useState(Number.parseInt(activeThemeDefinition.previewRadius, 10) || 8)
  const [editorSpacingBasePx, setEditorSpacingBasePx] = useState(activeDensity === 'compact' ? 4 : activeDensity === 'comfortable' ? 10 : 6)
  const [editorMotionNormalMs, setEditorMotionNormalMs] = useState(activeMotionLevel === 'reduced' ? 0 : activeMotionLevel === 'expressive' ? 240 : 200)
  const editorTokensTouchedRef = useRef(false)

  useEffect(() => {
    if (editorTokensTouchedRef.current) return
    setEditorAccentColor(activeThemeDefinition.colors[1])
    setEditorCardRadiusPx(Number.parseInt(activeThemeDefinition.previewRadius, 10) || 8)
    setEditorSpacingBasePx(activeDensity === 'compact' ? 4 : activeDensity === 'comfortable' ? 10 : 6)
    setEditorMotionNormalMs(activeMotionLevel === 'reduced' ? 0 : activeMotionLevel === 'expressive' ? 240 : 200)
  }, [activeDensity, activeMotionLevel, activeThemeDefinition])

  const loadCustomSvgs = useCallback(async () => {
    const response = await window.devhub?.r8?.themeDecoration?.listCustomSvg?.()
    setCustomSvgs(response?.items ?? [])
  }, [])

  useEffect(() => {
    void loadCustomSvgs().catch(error => {
      setCustomSvgError(error instanceof Error ? error.message : String(error))
    })
  }, [loadCustomSvgs])

  useEffect(() => {
    let cancelled = false
    const fallback = defaultThemeSoundConfig(theme)
    const soundConfigPromise = window.devhub?.r8?.themeDecoration?.getSoundConfig?.(theme)
    if (!soundConfigPromise) {
      setThemeSoundConfig(fallback)
      return () => {
        cancelled = true
      }
    }

    void soundConfigPromise.then(config => {
        if (cancelled) return
        setThemeSoundConfig({
          ...fallback,
          ...config,
          themeId: theme,
          events: { ...fallback.events, ...config.events }
        })
        setThemeSoundError(null)
      })
      .catch(error => {
        if (cancelled) return
        setThemeSoundConfig(fallback)
        setThemeSoundError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
    }
  }, [theme])

  const updateAppearance = (updates: Partial<AppearanceSettings>) => {
    void onSave({ appearance: { ...appearance, ...updates } })
  }

  const updateLayoutMode = (layoutMode: LayoutMode) => {
    updateAppearance({ layoutMode })
    localStorage.setItem(LAYOUT_MODE_STORAGE_KEY, layoutMode)
    window.dispatchEvent(new CustomEvent<LayoutMode>(LAYOUT_MODE_CHANGE_EVENT, { detail: layoutMode }))
  }

  const updateDecoration = (updates: Partial<ThemeDecorationConfig>) => {
    const next = normalizeThemeDecorationConfig({ ...activeDecoration, ...updates }, theme)
    updateAppearance({ decoration: next })
    window.dispatchEvent(new CustomEvent<ThemeDecorationConfig>(THEME_DECORATION_CHANGE_EVENT, { detail: next }))
    const decorationSetPromise = window.devhub?.r8?.themeDecoration?.set?.(next)
    if (decorationSetPromise) {
      void decorationSetPromise.catch(error => {
        setCustomSvgError(error instanceof Error ? error.message : String(error))
      })
    }
  }

  const handleSvgUpload = async (file: File | undefined) => {
    if (!file) return
    setCustomSvgError(null)
    setCustomSvgStatus(t('settings.appearance.decoration.validatingSvg'))

    try {
      const raw = await file.text()
      const sanitized = svgSanitizer.sanitize(raw)
      const result = await window.devhub?.r8?.themeDecoration?.uploadCustomSvg?.(file.name, sanitized.sanitizedContent, 'theme-decoration-upload')
      if (!result) throw new Error('E_INTERNAL:theme decoration bridge unavailable')
      await loadCustomSvgs()
      const positions = activeDecoration.positions.length > 0 ? activeDecoration.positions : ['global-background' as const]
      updateDecoration({ kind: 'custom-svg', customSvgId: result.id, positions })
      setCustomSvgStatus(t('settings.appearance.decoration.savedSvg').replace('{{name}}', result.entry.name))
    } catch (error) {
      setCustomSvgStatus(null)
      setCustomSvgError(error instanceof Error ? error.message : String(error))
    } finally {
      if (svgInputRef.current) svgInputRef.current.value = ''
    }
  }

  const removeCustomSvg = async (entry: CustomSvgEntry) => {
    setCustomSvgError(null)
    try {
      await window.devhub?.r8?.themeDecoration?.removeCustomSvg?.(entry.id, 'theme-decoration-remove')
      await loadCustomSvgs()
      if (activeDecoration.customSvgId === entry.id) {
        updateDecoration({ kind: 'none', customSvgId: undefined })
      }
      setCustomSvgStatus(t('settings.appearance.decoration.deletedSvg').replace('{{name}}', entry.name))
    } catch (error) {
      setCustomSvgError(error instanceof Error ? error.message : String(error))
    }
  }

  const updateThemeSound = async (updates: Partial<ThemeSoundConfig>) => {
    const fallback = defaultThemeSoundConfig(theme)
    const next: ThemeSoundConfig = {
      ...fallback,
      ...themeSoundConfig,
      ...updates,
      themeId: theme,
      events: {
        ...fallback.events,
        ...themeSoundConfig.events,
        ...updates.events
      }
    }
    setThemeSoundConfig(next)
    try {
      await window.devhub?.r8?.themeDecoration?.setSoundConfig?.(next)
      setThemeSoundError(null)
    } catch (error) {
      setThemeSoundError(error instanceof Error ? error.message : String(error))
    }
  }

  const editorTokens: ThemePackTokens = {
    accentColor: editorAccentColor,
    cardRadiusPx: editorCardRadiusPx,
    spacingBasePx: editorSpacingBasePx,
    motionNormalMs: editorMotionNormalMs
  }

  const exportThemePack = () => {
    const pack = buildThemePack({
      name: `${theme}-theme-pack`,
      exportedAt: new Date().toISOString(),
      themeState,
      tokens: editorTokens,
      decoration: activeDecoration
    })
    const blob = new Blob([serializeThemePack(pack)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${theme}-${new Date().toISOString().slice(0, 10)}.devhub-theme.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-6">
      <section>
        <SectionHeader title={t('settings.appearance.designLanguage', 'Design language')} />
        <p className="mb-3 text-xs leading-5 text-text-muted">
          {t('settings.appearance.designLanguageDescription', 'Choose one visual language card. Its recommended density, geometry, and motion are applied together and remain adjustable below.')}
        </p>
        <SettingToggle
          label={t('settings.appearance.followSystemTheme')}
          description={t('settings.appearance.followSystemThemeDescription')}
          checked={appearance.followSystemTheme}
          onChange={(v) => updateAppearance({ followSystemTheme: v })}
        />
        <PaletteGrid
          theme={theme}
          themeState={themeState}
          activeDensity={activeDensity}
          activeRadiusFamily={activeRadiusFamily}
          activeMotionLevel={activeMotionLevel}
          onSelect={(designState) => {
            editorTokensTouchedRef.current = false
            const nextDecoration = normalizeThemeDecorationConfig(undefined, designState.palette)
            void previewThemeState(designState)
            updateAppearance({
              theme: designState.palette,
              followSystemTheme: false,
              informationDensity: designState.density,
              radiusFamily: designState.radiusFamily,
              motionLevel: designState.motionLevel,
              decoration: nextDecoration
            })
            localStorage.setItem('devhub:density', designState.density)
            window.dispatchEvent(new CustomEvent<ThemeDecorationConfig>(THEME_DECORATION_CHANGE_EVENT, { detail: nextDecoration }))
          }}
        />
      </section>

      <section data-testid="theme-preview-editor">
        <SectionHeader title={t('settings.themeEditor.section')} borderColor="border-info" />
        <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_0.75fr] gap-4">
          <div
            className="p-4 bg-surface-850 border border-surface-700 radius-md min-w-0"
            data-testid="theme-live-preview"
            data-accent-color={editorAccentColor}
            style={{
              '--theme-editor-accent': editorAccentColor,
              '--theme-editor-radius': `${editorCardRadiusPx}px`,
              '--theme-editor-spacing': `${editorSpacingBasePx}px`,
              '--theme-editor-motion': `${editorMotionNormalMs}ms`
            } as CSSProperties}
          >
            <div
              data-testid="theme-preview-card"
              className="bg-surface-900 border border-surface-700"
              style={{
                borderRadius: 'var(--theme-editor-radius)',
                padding: 'calc(var(--theme-editor-spacing) * 2)',
                transitionDuration: 'var(--theme-editor-motion)'
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-text-primary">{t('settings.themeEditor.previewCard', 'Preview card')}</div>
                  <div className="text-xs text-text-muted">{t('settings.themeEditor.previewCardDesc', 'Real button, card, table, and chart tokens')}</div>
                </div>
                <button
                  type="button"
                  data-testid="theme-preview-button"
                  className="px-3 py-1.5 text-xs text-white"
                  style={{ background: 'var(--theme-editor-accent)', borderRadius: 'var(--theme-editor-radius)' }}
                >
                  {t('settings.themeEditor.action', 'Action')}
                </button>
              </div>
              <div className="mt-4 overflow-hidden border border-surface-700" style={{ borderRadius: 'var(--theme-editor-radius)' }}>
                <table className="w-full text-xs" data-testid="theme-preview-table">
                  <tbody>
                    {[
                      [t('settings.themeEditor.processLabel', 'Process'), t('settings.themeEditor.processStatus', 'running'), '42%'],
                      [t('settings.themeEditor.portLabel', 'Port'), t('settings.themeEditor.portStatus', 'listening'), '5173']
                    ].map(([label, status, value]) => (
                      <tr key={label} className="border-b border-surface-700 last:border-b-0">
                        <td className="px-3 py-2 text-text-secondary">{label}</td>
                        <td className="px-3 py-2 text-text-muted">{status}</td>
                        <td className="px-3 py-2 text-right font-mono text-text-primary">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-4 flex items-end gap-2 h-20" data-testid="theme-preview-chart">
                {[36, 58, 44, 72, 64].map((height, index) => (
                  <div
                    key={height}
                    className="flex-1"
                    style={{
                      height,
                      background: index % 2 === 0 ? 'var(--theme-editor-accent)' : activeThemeDefinition.colors[2],
                      borderRadius: 'var(--theme-editor-radius)',
                      opacity: 0.75 + index * 0.04
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="space-y-3 min-w-0">
            <label className="block p-3 bg-surface-800 border border-surface-700 radius-sm">
              <span className="block text-xs text-text-muted mb-2">{t('settings.themeEditor.accentToken', 'Accent token')}</span>
              <input
                data-testid="theme-editor-accent"
                type="color"
                value={editorAccentColor}
                onChange={(event) => {
                  editorTokensTouchedRef.current = true
                  setEditorAccentColor(event.currentTarget.value)
                }}
                className="w-full h-9 bg-transparent"
              />
            </label>
            <SettingSlider label={t('settings.themeEditor.cardRadiusToken', 'Card radius token')} value={editorCardRadiusPx} min={0} max={32} step={1} unit="px" onChange={(value) => { editorTokensTouchedRef.current = true; setEditorCardRadiusPx(value) }} />
            <SettingSlider label={t('settings.themeEditor.spacingBaseToken', 'Spacing base token')} value={editorSpacingBasePx} min={2} max={16} step={1} unit="px" onChange={(value) => { editorTokensTouchedRef.current = true; setEditorSpacingBasePx(value) }} />
            <SettingSlider label={t('settings.themeEditor.motionNormalToken', 'Motion normal token')} value={editorMotionNormalMs} min={0} max={500} step={10} unit="ms" onChange={(value) => { editorTokensTouchedRef.current = true; setEditorMotionNormalMs(value) }} />
            <button
              type="button"
              data-testid="theme-pack-export"
              onClick={exportThemePack}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 bg-accent text-white text-sm hover:bg-accent-600 transition-colors radius-sm whitespace-nowrap"
            >
              <DownloadIcon size={14} />
              {t('settings.themeEditor.exportPack')}
            </button>
          </div>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.appearance.decoration.section')} borderColor="border-accent" />
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <SettingSelect<ThemeDecorationKind>
              label={t('settings.appearance.decoration.geometry')}
              value={activeDecoration.kind}
              options={THEME_DECORATION_KIND_VALUES.map((kind) => ({
                value: kind,
                label: t(THEME_DECORATION_I18N_KEYS[kind], DECORATION_LABELS[kind]),
              }))}
              onChange={(kind) => updateDecoration({ kind })}
            />
            <SettingSelect<ThemeDecorationConfig['blendMode']>
              label={t('settings.appearance.decoration.blendMode')}
              value={activeDecoration.blendMode}
              options={[
                { value: 'normal', label: t('settings.appearance.decoration.blend.normal') },
                { value: 'multiply', label: t('settings.appearance.decoration.blend.multiply') },
                { value: 'overlay', label: t('settings.appearance.decoration.blend.overlay') },
                { value: 'screen', label: t('settings.appearance.decoration.blend.screen') },
              ]}
              onChange={(blendMode) => updateDecoration({ blendMode })}
            />
          </div>
          <SettingSlider
            label={t('settings.appearance.decoration.opacity')}
            value={Math.round(activeDecoration.opacity * 100)}
            min={0}
            max={50}
            step={1}
            unit="%"
            onChange={(value) => updateDecoration({ opacity: value / 100 })}
          />
          <SettingSlider
            label={t('settings.appearance.decoration.scale')}
            value={activeDecoration.scale}
            min={0.5}
            max={4}
            step={0.1}
            displayValue={`${activeDecoration.scale.toFixed(1)}x`}
            onChange={(scale) => updateDecoration({ scale })}
          />
          <div className="grid grid-cols-2 gap-2">
            {THEME_DECORATION_POSITION_VALUES.map((position) => {
              const checked = activeDecoration.positions.includes(position)
              return (
                <SettingToggle
                  key={position}
                  label={t(THEME_DECORATION_POSITION_I18N_KEYS[position], DECORATION_POSITION_LABELS[position])}
                  checked={checked}
                  onChange={(nextChecked) => {
                    const positions = nextChecked
                      ? [...activeDecoration.positions, position]
                      : activeDecoration.positions.filter((item) => item !== position)
                    updateDecoration({ positions })
                  }}
                />
              )
            })}
          </div>
          <div className="p-3 bg-surface-800 border-l-3 border-accent radius-sm" data-testid="custom-svg-uploader">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm text-text-secondary">{t('settings.appearance.decoration.customSvgTitle')}</div>
                <div className="mt-1 text-xs text-text-muted">
                  {t('settings.appearance.decoration.customSvgSecurity')}
                </div>
              </div>
              <button
                type="button"
                className="flex items-center gap-2 px-3 py-1.5 bg-surface-700 text-xs text-text-secondary hover:bg-surface-600 hover:text-text-primary transition-colors radius-sm flex-shrink-0 whitespace-nowrap"
                onClick={() => svgInputRef.current?.click()}
              >
                <UploadIcon size={14} />
                {t('settings.appearance.decoration.uploadSvg')}
              </button>
              <input
                ref={svgInputRef}
                data-testid="svg-upload"
                type="file"
                accept=".svg,image/svg+xml"
                className="hidden"
                onChange={(event) => {
                  void handleSvgUpload(event.currentTarget.files?.[0])
                }}
              />
            </div>
            {customSvgs.length > 0 && (
              <div className="mt-3 grid grid-cols-1 gap-2">
                {customSvgs.map(entry => (
                  <div key={entry.id} className="flex items-center justify-between gap-3 border border-surface-700 bg-surface-900/70 px-3 py-2 radius-sm">
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => updateDecoration({ kind: 'custom-svg', customSvgId: entry.id })}
                      data-testid={`decoration-option-custom-svg-${entry.id}`}
                    >
                      <div className="truncate text-xs font-medium text-text-secondary">{entry.name}</div>
                      <div className="text-[10px] text-text-muted font-mono">{Math.round(entry.size / 1024)}KB / {entry.hash.slice(0, 8)}</div>
                    </button>
                    <button
                      type="button"
                      aria-label={t('settings.appearance.decoration.deleteSvg').replace('{{name}}', entry.name)}
                      className="btn-icon-sm text-text-muted hover:text-error"
                      onClick={() => { void removeCustomSvg(entry) }}
                    >
                      <TrashIcon size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {customSvgStatus && <div className="mt-2 text-xs text-success">{customSvgStatus}</div>}
            {customSvgError && <div className="mt-2 text-xs text-error">{customSvgError}</div>}
          </div>
          <div className="p-3 bg-surface-800 border-l-3 border-gold radius-sm" data-testid="theme-sound-settings">
            <div className="space-y-2">
              <SettingToggle
                label={t('settings.appearance.sound.enable')}
                description={t('settings.appearance.sound.currentTheme').replace('{{theme}}', t(activeThemeDefinition.nameKey))}
                checked={themeSoundConfig.enabled}
                onChange={(enabled) => { void updateThemeSound({ enabled }) }}
              />
              <SettingSlider
                label={t('settings.appearance.sound.volume')}
                value={Math.round(themeSoundConfig.volume * 100)}
                min={0}
                max={100}
                step={1}
                unit="%"
                onChange={(volume) => { void updateThemeSound({ volume: volume / 100 }) }}
              />
              {themeSoundError && <div className="text-xs text-error">{themeSoundError}</div>}
            </div>
          </div>
        </div>
      </section>

      <section data-testid="holiday-theme-settings">
        <SectionHeader title={t('settings.holiday.section', 'Holiday Themes')} borderColor="border-gold" />
        <div className="space-y-3">
          <SettingToggle
            label={t('settings.holiday.enable', 'Enable seasonal themes')}
            description={t('settings.holiday.enableDesc', 'Applies Spring Festival, Christmas, and Halloween decoration packs during their local date windows.')}
            checked={appearance.holidayDecorationsEnabled ?? true}
            onChange={(holidayDecorationsEnabled) => updateAppearance({ holidayDecorationsEnabled })}
          />
          <SettingToggle
            label={t('settings.holiday.ask', 'Ask before seasonal themes')}
            description={t('settings.holiday.askDesc', 'Before each holiday date, DevHub asks once per year before enabling the seasonal pack.')}
            checked={appearance.holidayAutoPromptEnabled ?? true}
            onChange={(holidayAutoPromptEnabled) => updateAppearance({ holidayAutoPromptEnabled })}
          />
          <SettingToggle
            label={t('settings.holiday.focus', 'Focus work mode')}
            description={t('settings.holiday.focusDesc', 'Suppresses all seasonal decoration layers without changing the saved theme palette.')}
            checked={appearance.holidayFocusMode ?? false}
            onChange={(holidayFocusMode) => updateAppearance({ holidayFocusMode })}
          />
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2" data-testid="holiday-theme-list">
            {HOLIDAY_THEME_DEFINITIONS.map(holiday => (
              <div key={holiday.id} className="border border-surface-700 bg-surface-850 px-3 py-2 radius-sm min-w-0">
                <div className="truncate text-xs font-bold tracking-wide text-text-primary">
                  {t(`settings.holiday.names.${holiday.id}`, holiday.name)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <StatusbarTilesSettings
        config={statusbarConfig}
        error={statusbarConfigError}
        onChange={onStatusbarConfigChange}
        onReset={onStatusbarConfigReset}
      />

      <section>
        <SectionHeader title={t('settings.display.section')} borderColor="border-info" />
        <div className="space-y-2">
          <SettingSelect<FontSize>
            label={t('settings.display.fontSize.label')}
            value={appearance.fontSize}
            options={[
              { value: 'small', label: t('settings.display.fontSize.small') },
              { value: 'medium', label: t('settings.display.fontSize.medium') },
              { value: 'large', label: t('settings.display.fontSize.large') },
            ]}
            onChange={(v) => updateAppearance({ fontSize: v })}
          />
          <SettingSelect<SidebarPosition>
            label={t('settings.display.sidebarPosition.label')}
            value={appearance.sidebarPosition}
            options={[
              { value: 'left', label: t('settings.display.sidebarPosition.left') },
              { value: 'right', label: t('settings.display.sidebarPosition.right') },
            ]}
            onChange={(v) => updateAppearance({ sidebarPosition: v })}
          />
          <SettingSelect<LayoutMode>
            label={t('settings.display.layoutMode.label')}
            value={activeLayoutMode}
            options={[
              { value: 'auto', label: t('settings.display.layoutMode.auto') },
              { value: 'split', label: t('settings.display.layoutMode.split') },
              { value: 'stacked', label: t('settings.display.layoutMode.stacked') },
            ]}
            onChange={updateLayoutMode}
          />
          <SettingSelect<InformationDensity>
            label={t('settings.display.density.label')}
            value={activeDensity}
            options={[
              { value: 'compact', label: t('settings.display.density.compact') },
              { value: 'standard', label: t('settings.display.density.standard') },
              { value: 'comfortable', label: t('settings.display.density.comfortable') },
            ]}
            onChange={(v) => {
              void previewThemeState({ ...themeState, density: v })
              updateAppearance({ informationDensity: v })
              localStorage.setItem('devhub:density', v)
            }}
          />
          <SettingSelect<RadiusFamily>
            label={t('settings.display.radius.label')}
            value={activeRadiusFamily}
            options={[
              { value: 'sharp', label: t('settings.display.radius.sharp') },
              { value: 'soft', label: t('settings.display.radius.soft') },
              { value: 'round', label: t('settings.display.radius.round') },
            ]}
            onChange={(v) => {
              void previewThemeState({ ...themeState, radiusFamily: v })
              updateAppearance({ radiusFamily: v })
            }}
          />
          <SettingSelect<MotionLevel>
            label={t('settings.display.motion.label')}
            value={activeMotionLevel}
            options={[
              { value: 'reduced', label: t('settings.display.motion.reduced') },
              { value: 'balanced', label: t('settings.display.motion.balanced') },
              { value: 'expressive', label: t('settings.display.motion.expressive') },
            ]}
            onChange={(v) => {
              void previewThemeState({ ...themeState, motionLevel: v })
              updateAppearance({ motionLevel: v })
            }}
          />
          <SettingToggle
            label={t('settings.display.compactMode.label')}
            description={t('settings.display.compactMode.description')}
            checked={appearance.compactMode}
            onChange={(v) => updateAppearance({ compactMode: v })}
          />
          <SettingToggle
            label={t('settings.display.animations.label')}
            description={t('settings.display.animations.description')}
            checked={appearance.enableAnimations}
            onChange={(enabled) => {
              const enabledMotion = activeMotionLevel === 'reduced' ? 'balanced' : activeMotionLevel
              const motionLevel = enabled ? enabledMotion : 'reduced'
              void previewThemeState({ ...themeState, motionLevel })
              updateAppearance({ enableAnimations: enabled, motionLevel })
            }}
          />
        </div>
      </section>
    </div>
  )
}

// ============ Scan Panel ============

function ScanPanel({
  settings,
  onSave,
}: {
  settings: AppSettings
  onSave: (updates: Partial<AppSettings>) => Promise<void>
}) {
  const { t } = useT()
  const scan = settings.scan
  const [availableDrives, setAvailableDrives] = useState<string[] | 'unavailable' | null>(null)

  useEffect(() => {
    let active = true
    const request = window.devhub?.system?.getDrives?.() ?? Promise.resolve('unavailable' as const)
    void request.then(drives => {
      if (active) setAvailableDrives(drives)
    }, () => {
      if (active) setAvailableDrives('unavailable')
    })
    return () => { active = false }
  }, [])

  const updateScan = (updates: Partial<ScanSettings>) => {
    onSave({ scan: { ...scan, ...updates } })
  }

  const handleToggleDrive = (drive: string) => {
    const currentDrives = scan.scanDrives || []
    if (currentDrives.includes(drive)) {
      if (currentDrives.length > 1) {
        updateScan({ scanDrives: currentDrives.filter((d) => d !== drive) })
      }
    } else {
      updateScan({ scanDrives: [...currentDrives, drive].sort() })
    }
  }

  return (
    <div className="space-y-6">
      {/* Drive Scanning */}
      <section>
        <SectionHeader title={t('settings.scan.drivesTitle')} borderColor="border-info" />
        <p className="text-xs text-text-muted mb-4">
          {t('settings.scan.drivesDescription')}
        </p>
        <div className="flex flex-wrap gap-2">
          {!Array.isArray(availableDrives) || availableDrives.length === 0 ? (
            <p role="status" className="text-text-muted text-sm italic">
              {t(availableDrives === null ? 'settings.scan.detectingDrives'
                : availableDrives === 'unavailable' ? 'settings.scan.driveDetectionFailed' : 'settings.scan.noDrives')}
            </p>
          ) : (
            availableDrives.map((drive) => {
              const isSelected = (scan.scanDrives || []).includes(drive)
              const isOnlyOne = (scan.scanDrives || []).length === 1 && isSelected
              return (
                <button
                  key={drive}
                  onClick={() => handleToggleDrive(drive)}
                  disabled={isOnlyOne}
                  className={`px-4 py-2 border-2 text-sm font-medium transition-all border-l-3 ${
                    isSelected
                      ? 'bg-accent/20 border-accent text-accent'
                      : 'bg-surface-800 border-surface-600 text-text-muted hover:border-surface-500 hover:text-text-secondary'
                  } ${isOnlyOne ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} radius-sm`}
                  title={isOnlyOne
                    ? t('settings.scan.keepOneDrive')
                    : isSelected
                      ? t('settings.scan.deselectDrive')
                      : t('settings.scan.selectDrive')}
                >
                  {drive}:
                  {isSelected && <CheckIcon size={14} className="ml-1.5 inline-block" />}
                </button>
              )
            })
          )}
        </div>
      </section>

      {/* Check interval */}
      <section>
        <SectionHeader title={t('settings.scan.detectionTitle')} borderColor="border-gold" />
        <div className="space-y-2">
          <SettingSlider
            label={t('settings.scan.checkInterval')}
            value={scan.checkInterval}
            min={1000}
            max={30000}
            step={500}
            displayValue={`${(scan.checkInterval / 1000).toFixed(1)}`}
            minDisplayValue={1}
            maxDisplayValue={30}
            unit={t('settings.scan.seconds')}
            onChange={(v) => updateScan({ checkInterval: v })}
          />
          <SettingSlider
            label={t('settings.scan.maxDepth')}
            value={scan.maxScanDepth}
            min={1}
            max={15}
            step={1}
            unit={t('settings.scan.levels')}
            onChange={(v) => updateScan({ maxScanDepth: v })}
          />
        </div>
      </section>

      {/* Configured scan roots */}
      <section>
        <SectionHeader title={t('settings.scan.rootsTitle')} borderColor="border-success" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.scan.rootsDescription')}
        </p>
        <StringListEditor
          items={scan.scanRoots}
          onAdd={(rootPath) => updateScan({ scanRoots: [...scan.scanRoots, rootPath] })}
          onRemove={(rootPath) => updateScan({ scanRoots: scan.scanRoots.filter((entry) => entry !== rootPath) })}
          placeholder={t('settings.scan.rootPlaceholder')}
          allowBrowse
        />
      </section>

      {/* Allowed Paths */}
      <section>
        <SectionHeader title={t('settings.scan.allowedTitle')} borderColor="border-success" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.scan.allowedDescription')}
        </p>
        <StringListEditor
          items={scan.allowedPaths}
          onAdd={(path) => updateScan({ allowedPaths: [...scan.allowedPaths, path] })}
          onRemove={(path) => updateScan({ allowedPaths: scan.allowedPaths.filter((p) => p !== path) })}
          placeholder={t('settings.scan.allowedPlaceholder')}
          allowBrowse
        />
      </section>

      {/* Exclude Paths */}
      <section>
        <SectionHeader title={t('settings.scan.excludeTitle')} borderColor="border-error" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.scan.excludeDescription')}
        </p>
        <StringListEditor
          items={scan.excludePaths}
          onAdd={(path) => updateScan({ excludePaths: [...scan.excludePaths, path] })}
          onRemove={(path) => updateScan({ excludePaths: scan.excludePaths.filter((p) => p !== path) })}
          placeholder={t('settings.scan.excludePlaceholder')}
          allowBrowse
        />
      </section>

      {/* Default paths info */}
      <section>
        <SectionHeader title={t('settings.scan.defaultsTitle')} borderColor="border-gold" />
        <div
          className="text-xs text-text-muted space-y-1.5 font-mono bg-surface-800/50 p-4 border-2 border-surface-700 radius-sm"
        >
          <p className="text-text-tertiary mb-2">{t('settings.scan.userDirectory')}</p>
          <p>- {t('settings.scan.userHome')}/Desktop</p>
          <p>- {t('settings.scan.userHome')}/Documents</p>
          <p>- {t('settings.scan.userHome')}/Projects</p>
          <p>- {t('settings.scan.userHome')}/workspace</p>
          <p>- {t('settings.scan.userHome')}/dev</p>
          <p>- {t('settings.scan.userHome')}/code</p>
          <p className="text-text-tertiary mt-3 mb-2">{t('settings.scan.selectedDriveDirectories')}</p>
          {(scan.scanDrives || ['C', 'D']).map((drive) => (
            <p key={drive} className="break-all">
              - {drive}:\Projects, {drive}:\Desktop, {drive}:\workspace, {drive}:\dev, {drive}:\code, {drive}:\work
            </p>
          ))}
        </div>
      </section>
    </div>
  )
}

// ============ Process Panel ============

export function ProcessPanel({
  settings,
  onSave,
}: {
  settings: AppSettings
  onSave: (updates: Partial<AppSettings>) => Promise<void>
}) {
  const { t } = useT()
  const proc = settings.process
  const requestedScanMode = useScanModeStore(state => state.requestedMode)
  const effectiveScanMode = useScanModeStore(state => state.effectiveMode)
  const inventoryScanMode = useScanModeStore(state => state.inventoryMode)
  const scanModeRevision = useScanModeStore(state => state.revision)
  const scanModeScanRevision = useScanModeStore(state => state.scanRevision)
  const scanModePending = useScanModeStore(state => state.pending)
  const scanModeStale = useScanModeStore(state => state.stale)
  const scanModeFailureCode = useScanModeStore(state => state.failureCode)
  const scanModeFailureReason = useScanModeStore(state => state.failureReason)
  const setScanMode = useScanModeStore(state => state.setMode)
  const hydrateScanModeIntent = useScanModeStore(state => state.hydrateIntent)
  const processModeStatusId = `settings-process-mode-status-${useId()}`
  const processModeStatusText = [
    `requested=${requestedScanMode}`,
    `effective=${effectiveScanMode}`,
    `inventory=${inventoryScanMode}`,
    `pending=${String(scanModePending)}`,
    `stale=${String(scanModeStale)}`,
    `revision=${scanModeRevision}`,
    `scanRevision=${scanModeScanRevision}`,
    scanModeFailureCode
      ? `${scanModeFailureCode}${scanModeFailureReason ? `: ${scanModeFailureReason}` : ''}`
      : null
  ].filter(Boolean).join(' ')

  useEffect(() => {
    hydrateScanModeIntent(proc.showSystemProcesses ? 'all' : 'dev')
  }, [hydrateScanModeIntent, proc.showSystemProcesses])

  const updateProcess = (updates: Partial<ProcessSettings>) => {
    void onSave({ process: updates as ProcessSettings })
  }

  const restoreProcessDefaults = () => {
    const { showSystemProcesses, ...otherDefaults } = DEFAULT_SETTINGS.process
    updateProcess({ ...otherDefaults, visibleColumns: [...otherDefaults.visibleColumns] })
    void setScanMode(showSystemProcesses ? 'all' : 'dev')
  }

  const setZombiePolicy = (zombiePolicy: ProcessZombiePolicy) => {
    updateProcess({ zombiePolicy, autoCleanZombies: zombiePolicy === 'auto-safe' })
  }

  const toggleColumn = (column: ProcessColumn) => {
    updateProcess({
      visibleColumns: proc.visibleColumns.includes(column)
        ? proc.visibleColumns.filter(item => item !== column)
        : [...proc.visibleColumns, column],
    })
  }

  return (
    <div className="space-y-6">
      <section className="relative overflow-hidden border-2 border-accent/35 bg-surface-900 p-4 radius-sm">
        <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-15" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <div className="text-[10px] font-bold uppercase tracking-[0.24em] text-accent">{t('settings.process.eyebrow')}</div>
            <h3 className="mt-1 text-lg font-bold text-text-primary">{t('settings.process.title')}</h3>
            <p className="mt-1 text-xs leading-5 text-text-muted">{t('settings.process.description')}</p>
          </div>
          <button
            type="button"
            className="btn-secondary px-3 py-2 text-xs"
            onClick={restoreProcessDefaults}
          >
            {t('settings.process.restoreDefaults')}
          </button>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.monitoring.section')} />
        <div className="grid gap-2 xl:grid-cols-2">
          <SettingToggle
            label={t('settings.process.monitoring.enabled')}
            description={t('settings.process.monitoring.enabledDescription')}
            checked={proc.enabled}
            onChange={(v) => updateProcess({ enabled: v })}
          />
          <SettingSlider
            label={t('settings.process.monitoring.scanInterval')}
            value={proc.scanInterval}
            min={1_000}
            max={120_000}
            step={1000}
            displayValue={`${(proc.scanInterval / 1000).toFixed(0)}`}
            minDisplayValue={1}
            maxDisplayValue={120}
            unit={t('settings.process.units.seconds')}
            onChange={(v) => updateProcess({ scanInterval: v })}
          />
          <SettingSelect<ProcessViewPreference>
            label={t('settings.process.monitoring.defaultView')}
            value={proc.defaultView}
            options={PROCESS_VIEW_VALUES.map(value => ({
              value,
              label: t(`settings.process.views.${value}`),
            }))}
            onChange={(defaultView) => updateProcess({ defaultView })}
          />
          <SettingSelect<ProcessDensity>
            label={t('settings.process.monitoring.density')}
            value={proc.density}
            options={PROCESS_DENSITY_VALUES.map(value => ({
              value,
              label: t(`settings.process.densities.${value}`),
            }))}
            onChange={(density) => updateProcess({ density })}
          />
          <SettingToggle
            label={t('settings.process.monitoring.deepFields')}
            description={t('settings.process.monitoring.deepFieldsDescription')}
            checked={proc.loadDeepFields}
            onChange={(loadDeepFields) => updateProcess({ loadDeepFields })}
          />
          <div
            data-testid="settings-process-mode-entry"
            data-requested-mode={requestedScanMode}
            data-effective-mode={effectiveScanMode}
            data-inventory-mode={inventoryScanMode}
            data-pending={String(scanModePending)}
            data-stale={String(scanModeStale)}
            data-revision={scanModeRevision}
            data-scan-revision={scanModeScanRevision}
            data-failure-code={scanModeFailureCode ?? undefined}
            aria-busy={scanModePending}
            aria-disabled={scanModePending || undefined}
            aria-describedby={processModeStatusId}
            className="space-y-1"
          >
            <SettingToggle
              label={t('settings.process.monitoring.systemProcesses')}
              description={t('settings.process.monitoring.systemProcessesDescription')}
              checked={requestedScanMode === 'all'}
              onChange={(showSystemProcesses) => { void setScanMode(showSystemProcesses ? 'all' : 'dev') }}
              testId="settings-process-mode-toggle"
              disabled={scanModePending}
              ariaBusy={scanModePending}
              ariaDescribedBy={processModeStatusId}
            />
            <span
              id={processModeStatusId}
              role="status"
              aria-live="polite"
              data-testid="settings-process-mode-status"
              className="block px-3 text-[11px] font-mono text-text-muted"
            >
              {processModeStatusText}
            </span>
          </div>
          <SettingToggle
            label={t('settings.process.monitoring.protectedProcesses')}
            description={t('settings.process.monitoring.protectedProcessesDescription')}
            checked={proc.showProtectedProcesses}
            onChange={(showProtectedProcesses) => updateProcess({ showProtectedProcesses })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.layout.section')} borderColor="border-info" />
        <div className="grid gap-2 xl:grid-cols-3">
          <SettingSelect<ProcessDefaultSort>
            label={t('settings.process.layout.defaultSort')}
            value={proc.defaultSort}
            options={PROCESS_DEFAULT_SORT_VALUES.map(value => ({
              value,
              label: t(`settings.process.sort.${value}`),
            }))}
            onChange={(defaultSort) => updateProcess({ defaultSort })}
          />
          <SettingSelect<ProcessSortDirection>
            label={t('settings.process.layout.sortDirection')}
            value={proc.defaultSortDirection}
            options={PROCESS_SORT_DIRECTION_VALUES.map(value => ({
              value,
              label: t(`settings.process.sortDirection.${value}`),
            }))}
            onChange={(defaultSortDirection) => updateProcess({ defaultSortDirection })}
          />
          <SettingSelect<ProcessGroupBy>
            label={t('settings.process.layout.groupBy')}
            value={proc.groupBy}
            options={PROCESS_GROUP_BY_VALUES.map(value => ({
              value,
              label: t(`settings.process.groups.${value}`),
            }))}
            onChange={(groupBy) => updateProcess({ groupBy })}
          />
        </div>
        <div className="mt-3 border-l-3 border-info/50 bg-surface-800 p-3 radius-sm">
          <div className="mb-2 flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-text-secondary">{t('settings.process.layout.columns')}</div>
              <div className="text-[11px] text-text-muted">{t('settings.process.layout.columnsDescription')}</div>
            </div>
            <span className="font-mono text-[11px] text-info">{proc.visibleColumns.length}/{PROCESS_COLUMN_VALUES.length}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {PROCESS_COLUMN_VALUES.map(column => (
              <label key={column} className="flex min-h-9 cursor-pointer items-center gap-2 border border-surface-700 bg-surface-900 px-3 py-2 text-xs text-text-secondary radius-sm hover:border-info/50">
                <input
                  type="checkbox"
                  checked={proc.visibleColumns.includes(column)}
                  onChange={() => toggleColumn(column)}
                  className="accent-accent"
                />
                <span>{t(`settings.process.columns.${column}`)}</span>
              </label>
            ))}
          </div>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.history.section')} borderColor="border-accent" />
        <div className="grid gap-2 xl:grid-cols-2">
          <SettingSlider
            label={t('settings.process.history.retention')}
            value={proc.historyRetentionDays}
            min={1}
            max={30}
            step={1}
            unit={t('settings.process.units.days')}
            onChange={(historyRetentionDays) => updateProcess({ historyRetentionDays })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.zombie.section')} borderColor="border-error" />
        <div className="grid gap-2 xl:grid-cols-2">
          <SettingSelect<ProcessZombiePolicy>
            label={t('settings.process.zombie.policy')}
            value={proc.zombiePolicy}
            options={PROCESS_ZOMBIE_POLICY_VALUES.map(value => ({
              value,
              label: t(`settings.process.zombie.policies.${value}`),
            }))}
            onChange={setZombiePolicy}
          />
          <SettingSlider
            label={t('settings.process.zombie.threshold')}
            value={proc.zombieThresholdMinutes}
            min={5}
            max={1_440}
            step={5}
            unit={t('settings.process.units.minutes')}
            onChange={(v) => updateProcess({ zombieThresholdMinutes: v })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.alerts.section')} borderColor="border-gold" />
        <div className="grid gap-2 xl:grid-cols-2">
          <SettingSlider
            label={t('settings.process.alerts.cpuThreshold')}
            value={proc.cpuWarningThreshold}
            min={10}
            max={100}
            step={5}
            unit="%"
            onChange={(v) => updateProcess({ cpuWarningThreshold: v })}
          />
          <SettingSlider
            label={t('settings.process.alerts.memoryThreshold')}
            value={proc.memoryWarningThresholdMB}
            min={64}
            max={32_768}
            step={64}
            unit="MB"
            onChange={(v) => updateProcess({ memoryWarningThresholdMB: v })}
          />
          <SettingSlider
            label={t('settings.process.alerts.duration')}
            value={proc.alertDurationSeconds}
            min={0}
            max={300}
            step={5}
            unit={t('settings.process.units.seconds')}
            onChange={(alertDurationSeconds) => updateProcess({ alertDurationSeconds })}
          />
          <SettingSlider
            label={t('settings.process.alerts.cooldown')}
            value={proc.alertCooldownMinutes}
            min={1}
            max={1_440}
            step={1}
            unit={t('settings.process.units.minutes')}
            onChange={(alertCooldownMinutes) => updateProcess({ alertCooldownMinutes })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.process.whitelist.section')} borderColor="border-success" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.process.whitelist.description')}
        </p>
        <StringListEditor
          items={proc.whitelist}
          onAdd={(item) => updateProcess({ whitelist: [...proc.whitelist, item] })}
          onRemove={(item) => updateProcess({ whitelist: proc.whitelist.filter((i) => i !== item) })}
          placeholder={t('settings.process.whitelist.placeholder')}
        />
      </section>

      <section>
        <SectionHeader title={t('settings.process.blacklist.section')} borderColor="border-error" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.process.blacklist.description')}
        </p>
        <StringListEditor
          items={proc.blacklist}
          onAdd={(item) => updateProcess({ blacklist: [...proc.blacklist, item] })}
          onRemove={(item) => updateProcess({ blacklist: proc.blacklist.filter((i) => i !== item) })}
          placeholder={t('settings.process.blacklist.placeholder')}
        />
      </section>
    </div>
  )
}

// ============ Notification Panel ============

function NotificationPanel({
  settings,
  onSave,
}: {
  settings: AppSettings
  onSave: (updates: Partial<AppSettings>) => Promise<void>
}) {
  const { t } = useT()
  const notif = settings.notification
  const [osBusy, setOsBusy] = useState(false)
  const [osResult, setOsResult] = useState<OsNotificationTestResult | null>(null)
  const [osError, setOsError] = useState<string | null>(null)
  const testOs = async () => {
    if (osBusy) return
    setOsBusy(true)
    setOsResult(null)
    setOsError(null)
    try {
      const bridge = window.devhub?.r8?.notify?.testOs
      if (!bridge) throw new Error('E_UNAVAILABLE:Windows notification diagnostic')
      setOsResult(await bridge({ confirm: true }))
    } catch (error) { setOsError(error instanceof Error ? error.message : String(error)) }
    finally { setOsBusy(false) }
  }

  const updateNotification = (updates: Partial<NotificationSettings>) => {
    onSave({ notification: { ...notif, ...updates } })
  }

  const NOTIFICATION_TYPES: { key: string; label: string }[] = [
    { key: 'task-complete', label: t('settings.notificationPanel.types.taskComplete') },
    { key: 'port-conflict', label: t('settings.notificationPanel.types.portConflict') },
    { key: 'zombie-process', label: t('settings.notificationPanel.types.zombieProcess') },
    { key: 'high-resource', label: t('settings.notificationPanel.types.highResource') },
    { key: 'project-error', label: t('settings.notificationPanel.types.projectError') },
  ]

  return (
    <div className="space-y-6">
      <section>
        <SectionHeader title={t('settings.notificationPanel.section')} />
        <div className="space-y-2">
          <SettingToggle
            label={t('settings.notificationPanel.enabled')}
            description={t('settings.notificationPanel.enabledDescription')}
            checked={notif.enabled}
            onChange={(v) => updateNotification({ enabled: v })}
          />
          <SettingToggle
            label={t('settings.notificationPanel.sound')}
            description={t('settings.notificationPanel.soundDescription')}
            checked={notif.sound}
            onChange={(v) => updateNotification({ sound: v })}
          />
          <SettingToggle
            label={t('settings.notificationPanel.persistent')}
            description={t('settings.notificationPanel.persistentDescription')}
            checked={notif.persistent}
            onChange={(v) => updateNotification({ persistent: v })}
          />
          <div className="p-3 bg-surface-800 border-l-3 border-surface-600 radius-sm space-y-2">
            <p className="text-xs text-text-muted">{t('settings.notificationPanel.osTestDescription')}</p>
            <button type="button" disabled={osBusy} onClick={() => { void testOs() }} className="px-3 py-2 border border-surface-600 text-text-primary disabled:opacity-50 radius-sm">
              {osBusy ? t('common.loading') : t('settings.notificationPanel.testOs')}
            </button>
            {osResult && <div role="status" className="space-y-1 text-xs break-words" data-testid="os-notification-diagnostic">
              <div className="font-mono">{osResult.apiOutcome} · {osResult.reason ?? '—'}</div>
              <div className="text-text-muted">{t('settings.notificationPanel.apiShowOnly')}</div>
              <div className="text-text-muted">{t('settings.notificationPanel.visibilityUnverified')}</div>
              <div className="text-text-muted">{t('settings.notificationPanel.identityUnverified')}</div>
              <div className="font-mono text-text-muted">{osResult.build} · {osResult.appId} · {osResult.executable}</div>
            </div>}
            {osError && <p role="alert" className="text-warning text-xs break-words">{osError}</p>}
          </div>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.notificationPanel.typesSection')} borderColor="border-info" />
        <p className="text-xs text-text-muted mb-3">
          {t('settings.notificationPanel.typesDescription')}
        </p>
        <div className="space-y-2">
          {NOTIFICATION_TYPES.map((type) => (
            <SettingToggle
              key={type.key}
              label={type.label}
              checked={notif.typeToggles[type.key] ?? true}
              onChange={(v) =>
                updateNotification({
                  typeToggles: { ...notif.typeToggles, [type.key]: v },
                })
              }
            />
          ))}
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.notificationPanel.quietSection')} borderColor="border-gold" />
        <div className="space-y-2">
          <SettingToggle
            label={t('settings.notificationPanel.quietEnabled')}
            description={t('settings.notificationPanel.quietDescription')}
            checked={notif.quietHoursEnabled}
            onChange={(v) => updateNotification({ quietHoursEnabled: v })}
          />
          {notif.quietHoursEnabled && (
            <div
              className="flex flex-wrap items-center gap-3 p-3 bg-surface-800 border-l-3 border-surface-600 radius-sm"
            >
              <span className="text-text-secondary text-sm">{t('settings.notificationPanel.timeRange')}</span>
              <input
                type="time"
                value={notif.quietHoursStart}
                onChange={(e) => updateNotification({ quietHoursStart: e.target.value })}
                className="px-2 py-1 bg-surface-700 border border-surface-600 text-text-primary text-sm focus:outline-none focus:border-accent radius-sm min-w-[110px] flex-shrink"
              />
              <span className="text-text-muted text-sm">{t('settings.notificationPanel.to')}</span>
              <input
                type="time"
                value={notif.quietHoursEnd}
                onChange={(e) => updateNotification({ quietHoursEnd: e.target.value })}
                className="px-2 py-1 bg-surface-700 border border-surface-600 text-text-primary text-sm focus:outline-none focus:border-accent radius-sm min-w-[110px] flex-shrink"
              />
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

// ============ Window Panel ============

function WindowPanel({
  settings,
  onSave,
}: {
  settings: AppSettings
  onSave: (updates: Partial<AppSettings>) => Promise<void>
}) {
  const { t } = useT()
  const win = settings.window
  const portPopout = win.portPopout ?? DEFAULT_SETTINGS.window.portPopout

  const updateWindow = (updates: Partial<WindowSettings>) => {
    onSave({ window: { ...win, ...updates } })
  }

  const updatePortPopout = (updates: Partial<PortPopoutSettings>) => {
    updateWindow({
      portPopout: {
        ...portPopout,
        ...updates,
        triggerEnabled: {
          ...portPopout.triggerEnabled,
          ...updates.triggerEnabled,
        },
        syncPolicyDefault: {
          ...portPopout.syncPolicyDefault,
          ...updates.syncPolicyDefault,
        },
      },
    })
  }

  return (
    <div className="space-y-6">
      <section>
        <SectionHeader title={t('settings.windowPanel.managementSection')} />
        <div className="space-y-2">
          <SettingToggle
            label={t('settings.windowPanel.enabled')}
            description={t('settings.windowPanel.enabledDescription')}
            checked={win.enabled}
            onChange={(v) => updateWindow({ enabled: v })}
          />
          <SettingSelect<'none' | 'by-project' | 'by-type'>
            label={t('settings.windowPanel.groupStrategy')}
            value={win.autoGroupStrategy}
            options={[
              { value: 'none', label: t('settings.windowPanel.groups.none') },
              { value: 'by-project', label: t('settings.windowPanel.groups.byProject') },
              { value: 'by-type', label: t('settings.windowPanel.groups.byType') },
            ]}
            onChange={(v) => updateWindow({ autoGroupStrategy: v })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.windowPanel.layoutSection')} borderColor="border-info" />
        <div className="space-y-2">
          <SettingToggle
            label={t('settings.windowPanel.saveLayout')}
            description={t('settings.windowPanel.saveLayoutDescription')}
            checked={win.saveLayoutOnExit}
            onChange={(v) => updateWindow({ saveLayoutOnExit: v })}
          />
          <SettingToggle
            label={t('settings.windowPanel.snapToEdges')}
            description={t('settings.windowPanel.snapToEdgesDescription')}
            checked={win.snapToEdges}
            onChange={(v) => updateWindow({ snapToEdges: v })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.windowPanel.portPopout')} borderColor="border-warning" />
        <div className="space-y-2">
          <SettingSelect<PortPopoutSyncDirection>
            label={t('settings.windowPanel.syncDirection')}
            value={portPopout.syncPolicyDefault.direction}
            options={[
              { value: 'both', label: t('settings.windowPanel.sync.both') },
              { value: 'main-to-popout', label: t('settings.windowPanel.sync.mainToPopout') },
              { value: 'popout-to-main', label: t('settings.windowPanel.sync.popoutToMain') },
              { value: 'isolated', label: t('settings.windowPanel.sync.isolated') },
            ]}
            onChange={(value) => updatePortPopout({
              syncPolicyDefault: { ...portPopout.syncPolicyDefault, direction: value },
            })}
          />
        </div>
      </section>
    </div>
  )
}

// ============ A11y Settings Panel ============

function A11ySettingsPanel() {
  const { t } = useT()
  const { prefs, osPrefs, savePrefs } = useA11yRuntime()
  const announce = useAnnounce()
  const [selfCheck, setSelfCheck] = useState<A11ySelfCheckResult | null>(null)
  const [checking, setChecking] = useState(false)

  const updateA11yPrefs = (updates: Partial<A11yPrefs>) => {
    const nextPrefs: A11yPrefs = { ...prefs, ...updates }
    void savePrefs(nextPrefs)
      .then(() => announce(t('settings.a11yPanel.saved')))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : t('settings.a11yPanel.saveFailed')
        announce(message, 'assertive')
      })
  }

  const runSelfCheck = async () => {
    const api = window.devhub?.r8?.a11y
    if (!api) {
      announce(t('settings.a11yPanel.channelUnavailable'), 'assertive')
      return
    }

    setChecking(true)
    try {
      const result = await api.runSelfCheck()
      setSelfCheck(result)
      announce(result.passed
        ? t('settings.a11yPanel.checkPassedAnnouncement')
        : t('settings.a11yPanel.checkNeedsReviewAnnouncement'))
    } catch (error) {
      const message = error instanceof Error ? error.message : t('settings.a11yPanel.checkFailed')
      announce(message, 'assertive')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <SettingToggle
          label={t('settings.a11yPanel.followSystem')}
          description={t('settings.a11yPanel.followSystemDescription')}
          checked={prefs.followOsSettings}
          onChange={(value) => updateA11yPrefs({ followOsSettings: value })}
        />
        <SettingToggle
          label={t('settings.a11yPanel.reducedMotion')}
          description={t('settings.a11yPanel.reducedMotionDescription')}
          checked={prefs.reducedMotion}
          onChange={(value) => updateA11yPrefs({ reducedMotion: value })}
        />
        <SettingToggle
          label={t('settings.a11yPanel.highContrast')}
          description={t('settings.a11yPanel.highContrastDescription')}
          checked={prefs.highContrast}
          onChange={(value) => updateA11yPrefs({ highContrast: value })}
        />
        <SettingToggle
          label={t('settings.a11yPanel.largeText')}
          description={t('settings.a11yPanel.largeTextDescription')}
          checked={prefs.largeText}
          onChange={(value) => updateA11yPrefs({ largeText: value })}
        />
        <SettingToggle
          label={t('settings.a11yPanel.screenReader')}
          description={t('settings.a11yPanel.screenReaderDescription')}
          checked={prefs.screenReaderOptimized}
          onChange={(value) => updateA11yPrefs({ screenReaderOptimized: value })}
        />
        <SettingToggle
          label={t('settings.a11yPanel.forcedColors')}
          description={t('settings.a11yPanel.forcedColorsDescription')}
          checked={prefs.forcedColors}
          onChange={(value) => updateA11yPrefs({ forcedColors: value })}
        />
      </div>

      <SettingSelect<A11yPrefs['focusRingThickness']>
        label={t('settings.a11yPanel.focusRing')}
        value={prefs.focusRingThickness}
        options={[
          { value: 'thin', label: t('settings.a11yPanel.focusRingOptions.thin') },
          { value: 'normal', label: t('settings.a11yPanel.focusRingOptions.normal') },
          { value: 'thick', label: t('settings.a11yPanel.focusRingOptions.thick') },
        ]}
        onChange={(value) => updateA11yPrefs({ focusRingThickness: value })}
      />

      <div className="p-3 bg-surface-800 border-l-3 border-surface-600 text-xs text-text-muted radius-sm">
        {t('settings.a11yPanel.osPreferences')}: {t('settings.a11yPanel.reducedMotion')}=
        {osPrefs.reducedMotion ? t('settings.a11yPanel.yes') : t('settings.a11yPanel.no')} / {t('settings.a11yPanel.highContrast')}=
        {osPrefs.highContrast ? t('settings.a11yPanel.yes') : t('settings.a11yPanel.no')} / {t('settings.a11yPanel.forcedColors')}=
        {osPrefs.forcedColors ? t('settings.a11yPanel.yes') : t('settings.a11yPanel.no')}
      </div>

      <div className="space-y-2">
        <button
          type="button"
          onClick={() => { void runSelfCheck() }}
          disabled={checking}
          className="px-4 py-2.5 bg-surface-800 border-2 border-surface-600 text-text-secondary hover:border-surface-500 hover:text-text-primary disabled:opacity-50 transition-all text-sm radius-sm"
        >
          {checking ? t('settings.a11yPanel.checking') : t('settings.a11yPanel.runCheck')}
        </button>

        {selfCheck && (
          <div className="p-3 bg-surface-800 border-l-3 border-warning radius-sm" role="status" aria-live="polite">
            <div className="text-sm text-text-primary">
              {t('settings.a11yPanel.statusSummary')
                .replace(
                  '{{status}}',
                  selfCheck.passed
                    ? t('settings.a11yPanel.passed')
                    : t('settings.a11yPanel.needsReview'),
                )
                .replace(
                  '{{axe}}',
                  selfCheck.axeExecuted
                    ? t('settings.a11yPanel.executed')
                    : t('settings.a11yPanel.notExecuted'),
                )}
            </div>
            <div className="text-xs text-text-muted mt-1">
              {t('settings.a11yPanel.issueSummary')
                .replace('{{critical}}', String(selfCheck.axeViolations.length))
                .replace('{{contrast}}', String(selfCheck.contrastFailures.length))
                .replace('{{keyboard}}', String(selfCheck.keyboardUnreachable.length))}
            </div>
            {selfCheck.warnings.length > 0 && (
              <ul className="mt-2 list-disc list-inside text-xs text-text-muted space-y-1">
                {selfCheck.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function parseShortcutInput(input: string): string[] {
  return input
    .split('+')
    .map(part => part.trim())
    .filter(Boolean)
}

function CustomCommandManager() {
  const { t } = useT()
  const [commands, setCommands] = useState<CustomCommand[]>([])
  const [form, setForm] = useState({
    id: 'custom.open-settings',
    label: t('settings.customCommand.defaultOpenSettings'),
    handlerScript: 'command:settings.open',
    shortcut: '',
    enabled: true
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const loadCommands = useCallback(async () => {
    const bridge = window.devhub?.r8?.command
    if (!bridge?.listCustom) {
      setError(t('settings.customCommand.listBridgeUnavailable'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.listCustom()
      setCommands(result.commands)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      setBusy(false)
    }
  }, [t])

  useEffect(() => {
    void loadCommands()
  }, [loadCommands])

  const saveCommand = async (nextEnabled = form.enabled, source = form) => {
    const bridge = window.devhub?.r8?.command
    if (!bridge?.saveCustom) {
      setError(t('settings.customCommand.saveBridgeUnavailable'))
      return
    }
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      const result = await bridge.saveCustom({
        id: source.id.trim(),
        label: source.label.trim(),
        handlerScript: source.handlerScript.trim(),
        shortcut: parseShortcutInput(source.shortcut),
        enabled: nextEnabled,
        confirmedBy: 'settings-dialog'
      })
      setStatus((result.command.enabled
        ? t('settings.customCommand.saved')
        : t('settings.customCommand.disabled'))
        .replace('{{id}}', result.command.id))
      await loadCommands()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setBusy(false)
    }
  }

  const editCommand = (command: CustomCommand) => {
    setForm({
      id: command.id,
      label: command.label,
      handlerScript: command.handlerScript,
      shortcut: command.shortcut.join('+'),
      enabled: command.enabled
    })
    setStatus(t('settings.customCommand.editing').replace('{{id}}', command.id))
  }

  const disableCommand = async (command: CustomCommand) => {
    setForm({
      id: command.id,
      label: command.label,
      handlerScript: command.handlerScript,
      shortcut: command.shortcut.join('+'),
      enabled: false
    })
    await saveCommand(false, {
      id: command.id,
      label: command.label,
      handlerScript: command.handlerScript,
      shortcut: command.shortcut.join('+'),
      enabled: false
    })
  }

  return (
    <div className="space-y-4 p-4 bg-surface-800 border-l-3 border-surface-600 radius-sm" data-testid="custom-command-manager">
      <div>
        <div className="text-sm text-text-secondary">{t('settings.customCommand.title')}</div>
        <div className="mt-1 text-xs text-text-muted">
          {t('settings.customCommand.securityDescription')}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="space-y-1 text-xs text-text-muted">
          {t('settings.customCommand.commandId')}
          <input
            data-testid="custom-command-id"
            className="w-full bg-surface-900 border border-surface-600 px-3 py-2 text-sm text-text-primary radius-sm"
            value={form.id}
            onChange={(event) => setForm(prev => ({ ...prev, id: event.target.value }))}
          />
        </label>
        <label className="space-y-1 text-xs text-text-muted">
          {t('settings.customCommand.displayName')}
          <input
            data-testid="custom-command-label"
            className="w-full bg-surface-900 border border-surface-600 px-3 py-2 text-sm text-text-primary radius-sm"
            value={form.label}
            onChange={(event) => setForm(prev => ({ ...prev, label: event.target.value }))}
          />
        </label>
        <label className="space-y-1 text-xs text-text-muted md:col-span-2">
          {t('settings.customCommand.handler')}
          <input
            data-testid="custom-command-handler"
            className="w-full bg-surface-900 border border-surface-600 px-3 py-2 text-sm text-text-primary radius-sm"
            value={form.handlerScript}
            onChange={(event) => setForm(prev => ({ ...prev, handlerScript: event.target.value }))}
          />
        </label>
        <label className="space-y-1 text-xs text-text-muted">
          {t('settings.customCommand.shortcut')}
          <input
            data-testid="custom-command-shortcut"
            className="w-full bg-surface-900 border border-surface-600 px-3 py-2 text-sm text-text-primary radius-sm"
            placeholder="Ctrl+Shift+P"
            value={form.shortcut}
            onChange={(event) => setForm(prev => ({ ...prev, shortcut: event.target.value }))}
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-text-muted">
          <input
            data-testid="custom-command-enabled"
            type="checkbox"
            checked={form.enabled}
            onChange={(event) => setForm(prev => ({ ...prev, enabled: event.target.checked }))}
          />
          {t('settings.customCommand.enabled')}
        </label>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="custom-command-save"
          disabled={busy}
          onClick={() => { void saveCommand() }}
          className="flex items-center gap-2 px-4 py-2 bg-accent text-surface-950 text-sm hover:bg-accent/80 disabled:opacity-60 transition-colors radius-sm"
        >
          <CheckIcon size={16} />
          {t('settings.customCommand.save')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => { void loadCommands() }}
          className="px-4 py-2 bg-surface-700 text-text-secondary text-sm hover:bg-surface-600 disabled:opacity-60 transition-colors radius-sm"
        >
          {t('settings.customCommand.reload')}
        </button>
      </div>

      {status && <div className="text-xs text-success" data-testid="custom-command-status">{status}</div>}
      {error && <div className="text-xs text-warning" data-testid="custom-command-error">{error}</div>}

      <div className="space-y-2" data-testid="custom-command-list">
        {commands.length === 0 ? (
          <div className="text-xs text-text-muted">{t('settings.customCommand.empty')}</div>
        ) : commands.map(command => (
          <div
            key={command.id}
            className="flex flex-wrap items-center justify-between gap-3 border border-surface-700 bg-surface-900 p-3 radius-sm"
            data-testid={`custom-command-row-${command.id}`}
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm text-text-primary truncate">{command.label}</div>
              <div className="mt-1 text-[11px] text-text-muted break-all">{command.id} · {command.handlerScript}</div>
              <div className="mt-1 text-[11px] text-text-muted truncate">
                {t('settings.customCommand.statusSummary')
                  .replace(
                    '{{status}}',
                    command.enabled
                      ? t('settings.customCommand.enabled')
                      : t('settings.customCommand.disabledStatus'),
                  )
                  .replace('{{shortcut}}', command.shortcut.join('+') || t('settings.customCommand.unset'))}
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => editCommand(command)}
                className="px-3 py-1.5 bg-surface-700 text-text-secondary text-xs hover:bg-surface-600 radius-sm"
              >
                {t('settings.customCommand.edit')}
              </button>
              <button
                type="button"
                onClick={() => { void disableCommand(command) }}
                className="px-3 py-1.5 border border-warning/50 text-warning text-xs hover:bg-warning/10 radius-sm"
              >
                {t('settings.customCommand.disable')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ============ Advanced Panel ============

function DashboardFeatureFlagControl() {
  const { t } = useT()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    const bridge = window.devhub?.r8?.integrations
    if (!bridge?.getFlag) {
      setEnabled(true)
      return
    }
    void bridge.getFlag(DASHBOARD_GRID_FLAG)
      .then(value => {
        if (!disposed) setEnabled(value)
      })
      .catch(reason => {
        if (!disposed) {
          setError(reason instanceof Error ? reason.message : String(reason))
          setEnabled(true)
        }
      })
    return () => {
      disposed = true
    }
  }, [])

  const updateFlag = async (value: boolean) => {
    const bridge = window.devhub?.r8?.integrations
    if (!bridge?.setFlag) {
      setEnabled(value)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.setFlag(DASHBOARD_GRID_FLAG, value, 'settings-dialog')
      setEnabled(result.value)
      window.dispatchEvent(new CustomEvent('devhub:dashboard-feature-flag-change', { detail: { enabled: result.value } }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <SettingToggle
        checked={enabled ?? false}
        description={t('settings.dashboardGrid.description')}
        label={t('settings.dashboardGrid.label')}
        onChange={(value) => { void updateFlag(value) }}
        testId="settings-dashboard-grid-flag"
      />
      <div className="text-xs text-text-muted">
        {t('settings.dashboardGrid.status')
          .replace('{{flag}}', DASHBOARD_GRID_FLAG)
          .replace(
            '{{status}}',
            enabled === null
              ? t('settings.dashboardGrid.reading')
              : enabled
                ? t('settings.dashboardGrid.enabled')
                : t('settings.dashboardGrid.disabled')
          )}
        {busy ? t('settings.dashboardGrid.saving') : ''}
      </div>
      {error ? <div className="text-xs text-warning" data-testid="settings-dashboard-grid-flag-error">{error}</div> : null}
    </div>
  )
}

const DATA_OWNERSHIP_CATEGORY_LABELS: Record<DataOwnershipPathSummary['category'], string> = {
  audit: 'Audit',
  backup: 'Backup',
  core: 'Core',
  diagnostics: 'Diagnostics',
  recording: 'Recording',
  recovery: 'Recovery',
  runtime: 'Runtime',
  settings: 'Settings',
  skills: 'Skills',
  tasks: 'Tasks'
}

function formatDataOwnershipBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`
}

function formatDataOwnershipTimestamp(value: number | null): string {
  if (value === null) return 'Never'
  return new Date(value).toLocaleString()
}

function DataOwnershipPanel() {
  const { t } = useT()
  const [paths, setPaths] = useState<DataOwnershipListPathsResponse | null>(null)
  const [selectedRootId, setSelectedRootId] = useState<string | null>(null)
  const [entries, setEntries] = useState<DataOwnershipListEntriesResponse | null>(null)
  const [loadingPaths, setLoadingPaths] = useState(false)
  const [loadingEntries, setLoadingEntries] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportBundle, setExportBundle] = useState<BackupBundle | null>(null)

  const loadEntries = useCallback(async (rootId: string, relativePath = '') => {
    const bridge = window.devhub?.r8?.dataOwnership
    if (!bridge?.listEntries) {
      setError('Data ownership entry bridge unavailable')
      return
    }
    setLoadingEntries(true)
    setError(null)
    try {
      const nextEntries = await bridge.listEntries({ rootId, relativePath })
      setSelectedRootId(rootId)
      setEntries(nextEntries)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoadingEntries(false)
    }
  }, [])

  const loadPaths = useCallback(async () => {
    const bridge = window.devhub?.r8?.dataOwnership
    if (!bridge?.listPaths) {
      setError('Data ownership path bridge unavailable')
      return
    }
    setLoadingPaths(true)
    setError(null)
    try {
      const response = await bridge.listPaths()
      setPaths(response)
      const firstRoot = response.roots.find(root => root.exists) ?? response.roots[0]
      if (firstRoot) {
        await loadEntries(firstRoot.rootId)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoadingPaths(false)
    }
  }, [loadEntries])

  useEffect(() => {
    void loadPaths()
  }, [loadPaths])

  const openPath = async (path: string) => {
    const bridge = window.devhub?.shell?.openPath
    if (!bridge) {
      setError('Shell open bridge unavailable')
      return
    }
    try {
      const result = await bridge(path)
      if (result) setError(result)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const exportAll = async () => {
    const bridge = window.devhub?.r8?.dataOwnership
    if (!bridge?.exportAll) {
      setError('Data ownership export bridge unavailable')
      return
    }
    setExporting(true)
    setError(null)
    try {
      const bundle = await bridge.exportAll({ confirmedBy: 'data-ownership-panel' })
      setExportBundle(bundle)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setExporting(false)
    }
  }

  const selectedRoot = paths?.roots.find(root => root.rootId === selectedRootId) ?? null

  return (
    <div className="space-y-6" data-testid="data-ownership-panel">
      <section>
        <SectionHeader title={t('settings.dataOwnership.section', 'Data Ownership')} borderColor="border-gold" />
        <div className="space-y-3 p-4 bg-surface-800 border-l-3 border-gold radius-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-text-secondary">
                {t('settings.dataOwnership.intro', 'Local data inventory is generated from the live Electron userData directory and related runtime stores.')}
              </p>
              <p className="mt-1 text-xs text-text-muted">
                {t('settings.dataOwnership.introHint', 'Sensitive paths are listed for transparency; export uses the classified backup pipeline with redaction.')}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => { void loadPaths() }}
                disabled={loadingPaths}
                className="px-3 py-2 bg-surface-700 text-text-secondary text-xs hover:bg-surface-600 disabled:opacity-60 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
                data-testid="data-ownership-refresh"
              >
                {loadingPaths ? t('settings.dataOwnership.refreshing', 'Refreshing') : t('settings.dataOwnership.refresh', 'Refresh')}
              </button>
              <button
                type="button"
                onClick={() => { void exportAll() }}
                disabled={exporting}
                className="flex items-center gap-2 px-3 py-2 bg-accent text-surface-950 text-xs hover:bg-accent/80 disabled:opacity-60 transition-colors radius-sm whitespace-nowrap flex-shrink-0"
                data-testid="data-ownership-export"
              >
                <DownloadIcon size={14} />
                {exporting ? t('settings.dataOwnership.exporting', 'Exporting') : t('settings.dataOwnership.exportAll', 'Export all local data')}
              </button>
            </div>
          </div>

          {error ? (
            <div className="text-xs text-warning" data-testid="data-ownership-error">{error}</div>
          ) : null}

          {exportBundle ? (
            <div className="p-3 bg-surface-900 border border-surface-600 radius-sm" data-testid="data-ownership-export-result">
              <div className="text-sm text-text-secondary">{t('settings.dataOwnership.exportCompleted', 'Export completed')}</div>
              <div className="mt-1 text-xs text-text-muted break-all">{exportBundle.zipPath ?? exportBundle.path}</div>
              <button
                type="button"
                onClick={() => { void openPath(exportBundle.zipPath ?? exportBundle.path) }}
                className="mt-2 px-3 py-1.5 bg-surface-700 text-text-secondary text-xs hover:bg-surface-600 transition-colors radius-sm"
              >
                {t('settings.dataOwnership.openExport', 'Open export')}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.dataOwnership.localStoragePaths', 'Local Storage Paths')} borderColor="border-info" />
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {(paths?.roots ?? []).map(root => {
            const active = root.rootId === selectedRootId
            return (
              <button
                type="button"
                key={root.rootId}
                onClick={() => { void loadEntries(root.rootId) }}
                className={`text-left p-3 bg-surface-800 border-l-3 transition-colors radius-sm ${active ? 'border-accent' : 'border-surface-600 hover:border-surface-500'}`}
                data-testid={`data-ownership-root-${root.rootId}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-text-secondary truncate">{root.label}</div>
                    <div className="mt-1 text-[11px] text-text-muted truncate">{DATA_OWNERSHIP_CATEGORY_LABELS[root.category]} · {root.kind} · {root.exists ? t('settings.dataOwnership.exists', 'exists') : t('settings.dataOwnership.missing', 'missing')}</div>
                  </div>
                  <div className={`text-[10px] uppercase tracking-wider whitespace-nowrap flex-shrink-0 ${root.exportable ? 'text-accent' : 'text-text-muted'}`}>
                    {root.exportable ? t('settings.dataOwnership.exportable', 'exportable') : t('settings.dataOwnership.inspectOnly', 'inspect only')}
                  </div>
                </div>
                <div className="mt-2 text-xs text-text-muted break-all">{root.path}</div>
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-text-muted">
                  <span>{root.fileCount} {t('settings.dataOwnership.filesUnit', 'files')}</span>
                  <span>{formatDataOwnershipBytes(root.sizeBytes)}</span>
                  <span>{formatDataOwnershipTimestamp(root.updatedAt)}</span>
                  {root.truncated ? <span className="text-warning">{t('settings.dataOwnership.truncated', 'truncated')}</span> : null}
                  {root.sensitive ? <span className="text-warning">{t('settings.dataOwnership.sensitive', 'sensitive')}</span> : null}
                </div>
              </button>
            )
          })}
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.dataViewer.section', 'Data Viewer')} borderColor="border-accent" />
        <div className="space-y-3 p-4 bg-surface-800 border-l-3 border-surface-600 radius-sm" data-testid="data-ownership-viewer">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm text-text-secondary">{selectedRoot?.label ?? t('settings.dataViewer.noRootSelected', 'No root selected')}</div>
              <div className="mt-1 text-xs text-text-muted break-all">{entries?.absolutePath ?? selectedRoot?.path ?? t('settings.dataViewer.selectRootHint', 'Select a storage root to inspect entries.')}</div>
            </div>
            {entries?.absolutePath ? (
              <button
                type="button"
                onClick={() => { void openPath(entries.absolutePath) }}
                className="flex items-center gap-2 px-3 py-2 bg-surface-700 text-text-secondary text-xs hover:bg-surface-600 transition-colors radius-sm"
              >
                <FolderIcon size={14} />
                {t('settings.dataViewer.openPath', 'Open path')}
              </button>
            ) : null}
          </div>

          {loadingEntries ? <div className="text-xs text-text-muted">{t('settings.dataViewer.loadingEntries', 'Loading entries')}</div> : null}
          {entries?.entriesTruncated ? <div className="text-xs text-warning">{t('settings.dataViewer.entryListTruncated', 'Entry list is truncated to keep the UI responsive.')}</div> : null}

          <div className="space-y-2">
            {(entries?.entries ?? []).map(entry => (
              <div
                key={entry.relativePath}
                className="flex items-center justify-between gap-3 p-2 bg-surface-900 border border-surface-700 radius-sm"
                data-testid={`data-ownership-entry-${entry.name}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-text-secondary truncate">{entry.name}</div>
                  <div className="text-[11px] text-text-muted truncate">{entry.relativePath} · {entry.kind} · {formatDataOwnershipBytes(entry.sizeBytes)} · {formatDataOwnershipTimestamp(entry.updatedAt)}</div>
                </div>
                {entry.kind === 'directory' && selectedRootId ? (
                  <button
                    type="button"
                    onClick={() => { void loadEntries(selectedRootId, entry.relativePath) }}
                    className="px-2 py-1 bg-surface-700 text-text-secondary text-[11px] hover:bg-surface-600 transition-colors radius-sm flex-shrink-0 whitespace-nowrap"
                  >
                    {t('settings.dataViewer.inspect', 'Inspect')}
                  </button>
                ) : null}
              </div>
            ))}
            {entries && entries.entries.length === 0 ? (
              <div className="text-xs text-text-muted">{t('settings.dataViewer.noEntries', 'No entries in this path.')}</div>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  )
}

function AdvancedPanel({
  settings,
  onSave,
  onSaveClosePreference,
  onSaveLowMemoryRendering,
  onExport,
  onImport,
  onReset,
}: {
  settings: AppSettings
  onSave: (updates: AppSettingsUpdate) => Promise<void>
  onSaveClosePreference: (preference: ClosePreference) => Promise<void>
  onSaveLowMemoryRendering: (enabled: boolean) => Promise<void>
  onExport: () => void
  onImport: () => void
  onReset: () => void
}) {
  const { t } = useT()
  const adv = settings.advanced
  const [showResetConfirm, setShowResetConfirm] = useState(false)
  const [protocolBusy, setProtocolBusy] = useState(false)
  const [protocolResult, setProtocolResult] = useState<CommandRegisterOsProtocolResult | null>(null)
  const [protocolError, setProtocolError] = useState<string | null>(null)
  const [copiedContact, setCopiedContact] = useState<string | null>(null)
  const [closeBusy, setCloseBusy] = useState(false)
  const [closeError, setCloseError] = useState(false)
  const [lowMemorySave, setLowMemorySave] = useState<'idle' | 'saving' | 'error'>('idle')
  const lowMemoryHintId = useId()
  const changeClosePreference = async (preference: ClosePreference) => {
    if (closeBusy) return
    setCloseBusy(true)
    setCloseError(false)
    try { await onSaveClosePreference(closePreferenceSchema.parse(preference)) }
    catch (error) {
      console.error('Failed to save the close preference:', error)
      setCloseError(true)
    }
    finally { setCloseBusy(false) }
  }

  const updateAdvanced = (updates: Partial<AdvancedSettings>) => {
    onSave({ advanced: updates })
  }

  const changeLowMemoryRendering = async (enabled: boolean) => {
    if (lowMemorySave === 'saving') return
    setLowMemorySave('saving')
    try {
      await onSaveLowMemoryRendering(enabled)
      setLowMemorySave('idle')
    } catch {
      setLowMemorySave('error')
    }
  }

  const updateOsProtocolRegistration = async (register: boolean) => {
    const bridge = window.devhub?.r8?.command?.registerOsProtocol
    if (!bridge) {
      setProtocolError(t('settings.advancedPanel.protocolBridgeUnavailable'))
      return
    }
    setProtocolBusy(true)
    setProtocolError(null)
    try {
      const result = await bridge(register, 'settings-dialog')
      setProtocolResult(result)
      if (!result.success) setProtocolError(result.message)
    } catch (error) {
      setProtocolError(error instanceof Error ? error.message : String(error))
    } finally {
      setProtocolBusy(false)
    }
  }

  const copyAboutContact = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedContact(value)
    } catch {
      setCopiedContact('error')
    }
  }

  return (
    <div className="space-y-6">
      <section>
        <SectionHeader title={t('settings.advancedPanel.startupSection')} />
        <div className="space-y-2">
          <SettingToggle
            label={t('settings.advancedPanel.autoStart')}
            description={t('settings.advancedPanel.autoStartDescription')}
            checked={adv.autoStartOnBoot}
            onChange={(v) => updateAdvanced({ autoStartOnBoot: v })}
          />
          <SettingToggle
            label={t('settings.advancedPanel.minimizeToTray')}
            description={t('settings.advancedPanel.minimizeToTrayDescription')}
            checked={adv.minimizeToTray}
            onChange={(v) => updateAdvanced({ minimizeToTray: v })}
          />
          <SettingSelect<ClosePreference>
            label={t('closeDialog.chooseTitle')}
            value={adv.closePreference}
            options={[
              { value: 'unset', label: t('closeDialog.askAgain') },
              { value: 'tray', label: t('closeDialog.tray') },
              { value: 'quit', label: t('closeDialog.quit') }
            ]}
            disabled={closeBusy}
            onChange={preference => { void changeClosePreference(preference) }}
          />
          {closeError && <p role="alert" className="text-xs text-warning break-words">{t('closeDialog.saveFailed')}</p>}
          {window.devhub?.settings?.lowMemoryRenderingSupported && (
            <div>
              <SettingToggle
                label={t('settings.advancedPanel.lowMemoryRendering')}
                checked={adv.lowMemoryRendering === true}
                onChange={value => { void changeLowMemoryRendering(value) }}
                testId="settings-low-memory-rendering"
                disabled={lowMemorySave === 'saving'}
                ariaBusy={lowMemorySave === 'saving'}
                ariaDescribedBy={lowMemoryHintId}
              />
              <p id={lowMemoryHintId} className="mt-1 px-3 text-xs text-text-muted">
                {t('settings.advancedPanel.lowMemoryRenderingDescription')}
              </p>
              {lowMemorySave === 'error' && (
                <p role="alert" className="mt-1 px-3 text-xs text-warning">
                  {t('settings.advancedPanel.lowMemoryRenderingSaveFailed')}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.r8FlagsSection')} borderColor="border-warning" />
        <DashboardFeatureFlagControl />
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.protocolSection')} borderColor="border-info" />
        <div className="space-y-3 p-4 bg-surface-800 border-l-3 border-surface-600 radius-sm">
          <div>
            <div className="text-sm text-text-secondary">{t('settings.advancedPanel.protocolTitle')}</div>
            <div className="mt-1 text-xs text-text-muted">
              {t('settings.advancedPanel.protocolDescription')}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={protocolBusy}
              onClick={() => { void updateOsProtocolRegistration(true) }}
              className="px-4 py-2 bg-accent text-surface-950 text-sm hover:bg-accent/80 disabled:opacity-60 transition-colors radius-sm"
            >
              {t('settings.advancedPanel.registerProtocol')}
            </button>
            <button
              type="button"
              disabled={protocolBusy}
              onClick={() => { void updateOsProtocolRegistration(false) }}
              className="px-4 py-2 bg-surface-700 text-text-secondary text-sm hover:bg-surface-600 disabled:opacity-60 transition-colors radius-sm"
            >
              {t('settings.advancedPanel.unregisterProtocol')}
            </button>
          </div>
          {protocolResult && (
            <div className="text-xs text-text-muted" data-testid="os-protocol-status">
              {t('settings.advancedPanel.protocolStatus')
                .replace(
                  '{{status}}',
                  protocolResult.registered
                    ? t('settings.advancedPanel.registered')
                    : t('settings.advancedPanel.unregistered'),
                )
                .replace('{{platform}}', protocolResult.platform)
                .replace(
                  '{{handler}}',
                  protocolResult.handlerPath ?? t('settings.advancedPanel.packagedApp'),
                )}
            </div>
          )}
          {protocolError && <div className="text-xs text-warning" data-testid="os-protocol-error">{protocolError}</div>}
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.customCommandsSection')} borderColor="border-accent" />
        <CustomCommandManager />
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.loggingSection')} borderColor="border-info" />
        <div className="space-y-2">
          <SettingSelect<LogLevel>
            label={t('settings.advancedPanel.logLevel')}
            value={adv.logLevel}
            options={[
              { value: 'debug', label: t('settings.advancedPanel.debug') },
              { value: 'info', label: t('notify.level.info') },
              { value: 'warn', label: t('notify.level.warn') },
              { value: 'error', label: t('notify.level.error') },
            ]}
            onChange={(v) => updateAdvanced({ logLevel: v })}
          />
          <SettingToggle
            label={t('settings.advancedPanel.developerMode')}
            description={t('settings.advancedPanel.developerModeDescription')}
            checked={adv.developerMode}
            onChange={(v) => updateAdvanced({ developerMode: v })}
          />
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.toolDetectionSection')} borderColor="border-info" />
        <ToolDetectPanel />
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.localeSection')} borderColor="border-accent" />
        <LocaleSwitcher />
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.a11ySection')} borderColor="border-warning" />
        <A11ySettingsPanel />
      </section>

      <section data-testid="settings-about-fair-use">
        <SectionHeader title={t('settings.advancedPanel.aboutSection')} borderColor="border-info" />
        <div className="space-y-4 p-4 bg-surface-800 border-l-3 border-surface-600 radius-sm">
          <div className="flex items-center gap-4">
            <DevHubBrandMark size={56} className="shrink-0" />
            <div className="min-w-0">
              <div className="text-lg font-semibold text-text-primary">{t('common.appName', 'DevHub')}</div>
              <div className="mt-1 text-sm text-text-secondary">
                {t('settings.advancedPanel.aboutTagline')}
              </div>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {[
              t('settings.advancedPanel.aboutFocusWorkspace'),
              t('settings.advancedPanel.aboutFocusWindowTasks'),
              t('settings.advancedPanel.aboutFocusDiagnostics')
            ].map((focus) => (
              <div
                key={focus}
                data-testid="settings-about-focus"
                className="p-3 bg-surface-900/60 border-l-2 border-accent text-xs text-text-secondary radius-sm"
              >
                {focus}
              </div>
            ))}
          </div>

          <div className="text-xs text-text-muted leading-relaxed">
            {t('settings.advancedPanel.aboutPurpose')}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://github.com/ZRainbow1275/DevHub"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface-700 text-text-secondary hover:text-text-primary radius-sm"
            >
              <ExternalLinkIcon size={14} />
              GitHub
            </a>
            <a
              href="https://x.com/zrainbo"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface-700 text-text-secondary hover:text-text-primary radius-sm"
            >
              <ExternalLinkIcon size={14} />
              X @zrainbo
            </a>
            {[
              { label: t('settings.advancedPanel.aboutWechat'), display: 'niceday1257', copyValue: 'niceday1257' },
              {
                label: t('settings.advancedPanel.aboutPublicAccount'),
                display: t('settings.advancedPanel.aboutPublicAccountDisplay'),
                copyValue: '高天方寒'
              }
            ].map((contact) => (
              <button
                key={contact.copyValue}
                type="button"
                onClick={() => { void copyAboutContact(contact.copyValue) }}
                aria-label={`${t('settings.advancedPanel.aboutCopy')} ${contact.label} ${contact.display}`}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface-700 text-text-secondary hover:text-text-primary radius-sm"
              >
                <CopyIcon size={14} />
                {contact.label}: {contact.display}
              </button>
            ))}
          </div>

          {copiedContact && (
            <div role="status" className={copiedContact === 'error' ? 'text-xs text-warning' : 'text-xs text-success'}>
              {copiedContact === 'error'
                ? t('settings.advancedPanel.aboutCopyFailed')
                : t('settings.advancedPanel.aboutCopied').replace('{{value}}', copiedContact)}
            </div>
          )}

          <div className="text-xs text-text-muted leading-relaxed">
            {t('settings.advancedPanel.aboutTrademark')}
          </div>
          <div className="text-xs text-text-muted leading-relaxed">
            {t('settings.advancedPanel.aboutReadme')}
          </div>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.dataSection')} borderColor="border-gold" />
        <div className="space-y-3">
          {/* Export / Import */}
          <div className="flex gap-3">
            <button
              onClick={onExport}
              className="flex items-center gap-2 px-4 py-2.5 bg-surface-800 border-2 border-surface-600 text-text-secondary hover:border-surface-500 hover:text-text-primary transition-all text-sm radius-sm"
            >
              <DownloadIcon size={16} />
              {t('settings.advancedPanel.exportSettings')}
            </button>
            <button
              onClick={onImport}
              className="flex items-center gap-2 px-4 py-2.5 bg-surface-800 border-2 border-surface-600 text-text-secondary hover:border-surface-500 hover:text-text-primary transition-all text-sm radius-sm"
            >
              <UploadIcon size={16} />
              {t('settings.advancedPanel.importSettings')}
            </button>
          </div>

          {/* Reset */}
          <div>
            {!showResetConfirm ? (
              <button
                onClick={() => setShowResetConfirm(true)}
                className="flex items-center gap-2 px-4 py-2.5 text-error border-2 border-error/30 hover:bg-error hover:text-white transition-all text-sm radius-sm"
              >
                <TrashIcon size={16} />
                {t('settings.advancedPanel.resetSettings')}
              </button>
            ) : (
              <div
                className="p-4 bg-error/10 border-2 border-error/30 radius-sm"
              >
                <p className="text-sm text-text-secondary mb-3">
                  {t('settings.advancedPanel.resetConfirm')}
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      onReset()
                      setShowResetConfirm(false)
                    }}
                    className="px-4 py-2 bg-error text-white text-sm hover:bg-error/80 transition-colors radius-sm"
                  >
                    {t('settings.advancedPanel.confirmReset')}
                  </button>
                  <button
                    onClick={() => setShowResetConfirm(false)}
                    className="px-4 py-2 bg-surface-700 text-text-secondary text-sm hover:bg-surface-600 transition-colors radius-sm"
                  >
                    {t('settings.advancedPanel.cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section>
        <SectionHeader title={t('settings.advancedPanel.portSecuritySection')} borderColor="border-warning" />
        <BlocklistEditor />
      </section>
    </div>
  )
}
