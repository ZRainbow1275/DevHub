import type { ThemeDecorationConfig } from '@shared/types'
import { GlobeIcon, MinimizeIcon, MaximizeIcon, CloseIcon } from '../icons'
import { DevHubBrandMark } from '../brand/DevHubBrandMark'
import { ThemeDecoration } from '../ui/ThemeDecoration'
import { NotificationCenter } from '../notify/NotificationCenter'
import { useLocale } from '../i18n/LocaleProvider'
import { useT } from '../../hooks/useT'

interface TitleBarProps {
  decorationConfig?: ThemeDecorationConfig
}

export function TitleBar({ decorationConfig }: TitleBarProps) {
  const { locale, changeLocale } = useLocale()
  const { t } = useT()
  const handleMinimize = () => {
    const devhub = window.devhub
    if (devhub?.window?.minimize) {
      devhub.window.minimize()
    }
  }
  const handleMaximize = () => {
    const devhub = window.devhub
    if (devhub?.window?.maximize) {
      devhub.window.maximize()
    }
  }
  const handleClose = () => {
    const devhub = window.devhub
    if (devhub?.window?.close) {
      devhub.window.close()
    }
  }

  return (
    <header className="h-[clamp(2.25rem,2.75rem,3rem)] bg-surface-950 flex items-center justify-between drag-region relative">
      {/* Bottom accent line */}
      <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent" />

      {/* Diagonal stripe decoration */}
      <div className="absolute inset-0 deco-diagonal pointer-events-none" />
      <ThemeDecoration config={decorationConfig} position="header" />

      {/* Logo and Title */}
      <div className="flex items-center gap-3 pl-4 no-drag relative z-10 flex-shrink-0 min-w-0">
        <DevHubBrandMark size={24} className="h-6 w-6 flex-shrink-0" />

        {/* Tilted Title - Constructivist Style */}
        <div className="flex items-baseline gap-2 overflow-visible">
          <span
            className="text-accent font-bold tracking-wider uppercase whitespace-nowrap"
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'clamp(0.875rem, 1.1vw + 0.5rem, 1.125rem)',
              transform: 'rotate(-8deg)',
              transformOrigin: 'left center'
            }}
          >
            DEVHUB
          </span>
          <span className="text-text-muted text-xs font-mono whitespace-nowrap">
            v1.0
          </span>
        </div>
      </div>

      {/* Decorative Center Element */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 hidden min-[820px]:flex items-center gap-1 pointer-events-none">
        <div className="w-8 h-[2px] bg-surface-600 transform -rotate-12" />
        <div className="w-2 h-2 border border-surface-600 transform rotate-45" />
        <div className="w-8 h-[2px] bg-surface-600 transform rotate-12" />
      </div>

      {/* Window Controls */}
      <div className="flex items-center no-drag relative z-10 flex-shrink-0" data-testid="titlebar-actions">
        <button
          type="button"
          data-testid="titlebar-locale-toggle"
          onClick={() => { void changeLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN') }}
          className="flex h-[2.25rem] min-w-[2.75rem] flex-shrink-0 items-center justify-center gap-1 px-2 text-text-tertiary transition-colors hover:bg-surface-800 hover:text-text-primary"
          title={t('titlebar.switchLanguage').replace('{{language}}', locale === 'zh-CN' ? 'English' : '简体中文')}
          aria-label={t('titlebar.switchLanguage').replace('{{language}}', locale === 'zh-CN' ? 'English' : '简体中文')}
        >
          <GlobeIcon size={13} />
          <span className="text-[10px] font-bold tracking-wide">{locale === 'zh-CN' ? '中' : 'EN'}</span>
        </button>
        <NotificationCenter />
        <div className="mx-0.5 h-4 w-px bg-surface-700" aria-hidden="true" />
        <button
          onClick={handleMinimize}
          className="w-[2.25rem] h-[2.25rem] flex-shrink-0 flex items-center justify-center text-text-tertiary hover:bg-surface-800 hover:text-text-primary transition-colors"
          title={t('titlebar.window.minimize')}
          aria-label={t('titlebar.window.minimize')}
        >
          <MinimizeIcon size={13} />
        </button>
        <button
          onClick={handleMaximize}
          className="w-[2.25rem] h-[2.25rem] flex-shrink-0 flex items-center justify-center text-text-tertiary hover:bg-surface-800 hover:text-text-primary transition-colors"
          title={t('titlebar.window.maximizeOrRestore')}
          aria-label={t('titlebar.window.maximizeOrRestore')}
        >
          <MaximizeIcon size={13} />
        </button>
        <button
          onClick={handleClose}
          className="w-[2.25rem] h-[2.25rem] flex-shrink-0 flex items-center justify-center text-text-tertiary hover:bg-accent hover:text-white transition-colors"
          title={t('titlebar.window.close')}
          aria-label={t('titlebar.window.close')}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    </header>
  )
}
