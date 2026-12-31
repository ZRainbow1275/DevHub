import { useSyncExternalStore } from 'react'
import { CloseIcon, PinIcon, PopoutIcon } from '../icons'
import { BUILTIN_DRAWER_CONTENTS, getDrawerContentDefinition, type ActiveDrawerSlot } from './drawer-model'
import { useDrawer } from '../../hooks/useDrawer'
import { useT } from '../../hooks/useT'
import { usePortStore } from '../../stores/portStore'
import { getLiveWindowSelection, useWindowStore } from '../../stores/windowStore'

const noSelectionSubscription = () => () => undefined

interface DrawerHeaderProps {
  slot: ActiveDrawerSlot
}

export function DrawerHeader({ slot }: DrawerHeaderProps) {
  const { t } = useT()
  const { state, setOpen, setPinned, morphToPopout } = useDrawer(slot)
  const needsPortTarget = state.contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT
  const needsWindowTarget = state.contentId === BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW
  const unavailable = useSyncExternalStore(
    needsPortTarget ? usePortStore.subscribe : needsWindowTarget ? useWindowStore.subscribe : noSelectionSubscription,
    () => {
      if (needsPortTarget && !usePortStore.getState().selectedPortTarget) return 'monitor.port.detail.exactActionUnavailable' as const
      if (!needsWindowTarget) return null
      const selection = useWindowStore.getState()
      if (selection.selectedWindowSnapshot?.isSystemWindow) return 'monitor.window.detail.target.systemLocal' as const
      return getLiveWindowSelection(selection) ? null : 'monitor.window.detail.target.exactActionUnavailable' as const
    }
  )
  const disabledReason = unavailable ? t(unavailable) : undefined
  const definition = getDrawerContentDefinition(state.contentId)
  const title = definition
    ? t(definition.titleKey ?? 'drawer.content.unknown.title', definition.title)
    : state.contentId ?? slot
  const compactAxis = slot === 'top' || slot === 'bottom'
  const slotLabel = t(`drawer.axis.${slot}`)
  const eyebrow = t('drawer.label').replace('{{slot}}', slotLabel)

  return (
    <header
      data-testid={`drawer-${slot}-header`}
      data-drawer-header-layout={compactAxis ? 'compact-axis' : 'stacked'}
      className={`flex shrink-0 items-center justify-between gap-3 border-b border-surface-700 bg-surface-900 px-3 ${compactAxis ? 'h-10 py-1' : 'py-2'}`}
    >
      <div className={compactAxis ? 'flex min-w-0 items-baseline gap-2' : 'min-w-0'}>
        <div className="shrink-0 truncate whitespace-nowrap text-[10px] uppercase tracking-[0.2em] text-text-muted">{eyebrow}</div>
        <h2 className="truncate text-sm font-bold text-text-primary">{title}</h2>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className={`btn-icon-sm ${state.pinned ? 'bg-accent/10 text-accent' : 'text-text-muted hover:text-text-primary'}`}
          data-testid={`drawer-${slot}-pin`}
          onClick={() => { void setPinned(!state.pinned) }}
          title={t('drawer.pinLock')}
          aria-label={t('drawer.pinLock')}
          aria-pressed={state.pinned}
        >
          <PinIcon size={13} />
        </button>
        {slot !== 'statusbar' && (
          <button
            type="button"
            className="btn-icon-sm text-text-muted hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="morph-to-popout"
            disabled={Boolean(unavailable)}
            onClick={() => { void morphToPopout() }}
            title={disabledReason ?? t('drawer.morphToPopout')}
            aria-label={t('drawer.morphToPopout')}
            aria-description={disabledReason}
          >
            <PopoutIcon size={13} />
          </button>
        )}
        <button
          type="button"
          className="btn-icon-sm text-error/70 hover:text-error"
          data-testid={`drawer-${slot}-close`}
          onClick={() => { void setOpen(false) }}
          title={t('drawer.close')}
          aria-label={t('drawer.close')}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    </header>
  )
}
