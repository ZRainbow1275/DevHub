import type { InformationDensity, MotionLevel, RadiusFamily, ThemeOption } from '@shared/types'
import { useT } from '../../hooks/useT'
import type { TranslationKey } from '../../i18n/keys'
import { THEME_PRESETS, getPaletteDesignState, type ThemeState } from '../../theme/theme-language'
import { CheckIcon } from '../icons'

interface ThemeDef {
  key: ThemeOption
  nameKey: TranslationKey
  descKey: TranslationKey
  colors: [string, string, string]
  previewBg: string
  previewBorder: string
  previewRadius: string
  previewFont: string
}

export const PALETTE_CARDS: ThemeDef[] = [
  {
    key: 'constructivism',
    nameKey: 'settings.appearance.themes.constructivism.name',
    descKey: 'settings.appearance.themes.constructivism.description',
    colors: ['#fff9ef', '#bd2d2a', '#875500'],
    previewBg: '#fff9ef',
    previewBorder: '2px solid #bd2d2a',
    previewRadius: '2px',
    previewFont: 'uppercase',
  },
  {
    key: 'cyberpunk',
    nameKey: 'settings.appearance.themes.cyberpunk.name',
    descKey: 'settings.appearance.themes.cyberpunk.description',
    colors: ['#0a0a12', '#00ffff', '#ff00aa'],
    previewBg: '#0a0a12',
    previewBorder: '1px solid rgba(0, 255, 255, 0.4)',
    previewRadius: '8px',
    previewFont: 'uppercase',
  },
  {
    key: 'swiss',
    nameKey: 'settings.appearance.themes.swiss.name',
    descKey: 'settings.appearance.themes.swiss.description',
    colors: ['#ffffff', '#1a1a1a', '#ff0000'],
    previewBg: '#ffffff',
    previewBorder: '1px solid #e8e8e8',
    previewRadius: '0px',
    previewFont: 'none',
  },
  {
    key: 'modern-light',
    nameKey: 'settings.appearance.themes.modernLight.name',
    descKey: 'settings.appearance.themes.modernLight.description',
    colors: ['#f8f9fa', '#3b82f6', '#f59e0b'],
    previewBg: '#f8f9fa',
    previewBorder: 'none',
    previewRadius: '16px',
    previewFont: 'none',
  },
  {
    key: 'warm-light',
    nameKey: 'settings.appearance.themes.warmLight.name',
    descKey: 'settings.appearance.themes.warmLight.description',
    colors: ['#faf8f5', '#b85c38', '#c9a227'],
    previewBg: '#faf8f5',
    previewBorder: '1px dashed #b85c38',
    previewRadius: '6px',
    previewFont: 'none',
  },
  {
    key: 'dark',
    nameKey: 'settings.appearance.themes.dark.name',
    descKey: 'settings.appearance.themes.dark.description',
    colors: ['#0b1120', '#3b82f6', '#8b5cf6'],
    previewBg: '#0b1120',
    previewBorder: '1px solid rgba(255,255,255,0.08)',
    previewRadius: '10px',
    previewFont: 'none',
  },
  {
    key: 'light',
    nameKey: 'settings.appearance.themes.light.name',
    descKey: 'settings.appearance.themes.light.description',
    colors: ['#f8fafc', '#6366f1', '#10b981'],
    previewBg: '#f8fafc',
    previewBorder: '1px solid rgba(79,70,229,0.14)',
    previewRadius: '14px',
    previewFont: 'none',
  },
]

interface PaletteGridProps {
  theme: ThemeOption
  themeState: ThemeState
  activeDensity: InformationDensity
  activeRadiusFamily: RadiusFamily
  activeMotionLevel: MotionLevel
  onSelect: (state: ThemeState) => void
  disabled?: boolean
}

export function PaletteGrid({
  theme,
  themeState,
  activeDensity,
  activeRadiusFamily,
  activeMotionLevel,
  onSelect,
  disabled,
}: PaletteGridProps) {
  const { t } = useT()
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 settings-theme-grid" data-testid="design-language-grid">
      {PALETTE_CARDS.map((themeDefinition) => {
        const preset = THEME_PRESETS.find(candidate => candidate.state.palette === themeDefinition.key)
        const designState = preset?.state ?? getPaletteDesignState(themeDefinition.key, activeDensity)
        const isActive = theme === themeDefinition.key
        const isRecommendedStateActive = themeState.palette === designState.palette
          && activeDensity === designState.density
          && activeRadiusFamily === designState.radiusFamily
          && activeMotionLevel === designState.motionLevel
        return (
          <button
            key={themeDefinition.key}
            data-testid={`palette-option-${themeDefinition.key}`}
            data-preset-id={preset?.id ?? 'palette-default'}
            data-recommended-state-active={isRecommendedStateActive ? 'true' : 'false'}
            disabled={disabled}
            onClick={() => onSelect(designState)}
            className={`relative p-3 border-2 transition-all text-left ${
              isActive ? 'border-accent bg-surface-800' : 'border-surface-600 bg-surface-800/50 hover:border-surface-500'
            } radius-md`}
          >
            {isActive && (
              <div className="absolute top-1.5 right-1.5">
                <CheckIcon size={14} className="text-accent" />
              </div>
            )}
            <div
              style={{
                width: '100%',
                height: '3.25rem',
                marginBottom: '0.5rem',
                background: themeDefinition.previewBg,
                border: themeDefinition.previewBorder,
                borderRadius: themeDefinition.previewRadius,
                boxShadow: isActive ? '0 0 0 2px var(--accent)' : 'none',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.25rem',
                padding: '0.375rem 0.5rem',
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              <div style={{
                height: '0.4375rem',
                width: '60%',
                background: themeDefinition.colors[1],
                borderRadius: themeDefinition.previewRadius,
                opacity: 0.9,
              }} />
              <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
                <div style={{
                  height: '0.3125rem',
                  width: '30%',
                  background: themeDefinition.colors[2],
                  borderRadius: themeDefinition.previewRadius,
                  opacity: 0.7,
                }} />
                <div style={{
                  height: '0.3125rem',
                  width: '20%',
                  background: themeDefinition.colors[1],
                  borderRadius: themeDefinition.previewRadius,
                  opacity: 0.4,
                }} />
              </div>
              <div style={{ display: 'flex', gap: '0.1875rem', marginTop: 'auto' }}>
                {themeDefinition.colors.map((color, index) => (
                  <div
                    key={index}
                    style={{
                      width: '0.75rem',
                      height: '0.75rem',
                      background: color,
                      borderRadius: themeDefinition.previewRadius,
                      border: '1px solid rgba(128,128,128,0.2)',
                    }}
                  />
                ))}
              </div>
            </div>
            <div className="text-sm font-medium text-text-primary truncate">{t(themeDefinition.nameKey)}</div>
            <div className="text-xs text-text-muted truncate">{t(themeDefinition.descKey)}</div>
            <div className={`mt-2 border-t pt-2 text-[10px] ${isRecommendedStateActive ? 'border-accent/35 text-accent' : 'border-surface-700 text-text-muted'}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold uppercase tracking-[0.12em]">
                  {t('settings.appearance.recommendedCombination', 'Recommended combination')}
                </span>
                {isRecommendedStateActive && <CheckIcon size={11} className="shrink-0" />}
              </div>
              <div className="mt-1 truncate font-mono uppercase">
                {t(`settings.appearance.recommendedValues.${designState.density}`, designState.density)}
                {' / '}
                {t(`settings.appearance.recommendedValues.${designState.radiusFamily}`, designState.radiusFamily)}
                {' / '}
                {t(`settings.appearance.recommendedValues.${designState.motionLevel}`, designState.motionLevel)}
              </div>
            </div>
          </button>
        )
      })}
    </div>
  )
}
