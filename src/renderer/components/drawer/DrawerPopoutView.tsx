import { useMemo } from 'react'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { BUILTIN_DRAWER_CONTENTS, getDrawerContentDefinition, type ActiveDrawerSlot } from './drawer-model'
import { DrawerContentRegistry } from './DrawerContentRegistry'
import { useT } from '../../hooks/useT'

/**
 * Renders a single drawer content source as a standalone full-window view inside a
 * detached BrowserWindow. This is what a drawer "morph to popout" tears out into:
 * the morph creates a real `surface: 'drawer'` BrowserWindow whose target carries
 * `contentId:<id>`, and this view re-renders that content with the same
 * {@link DrawerContentRegistry} the in-app drawer uses (so notifications.top and
 * friends show their real content in the independent window — no blank,
 * invisible BrowserWindow record).
 *
 * The `contentId` arrives through the shared detach-target channel
 * (`initialTarget.kind === 'contentId'`). A transactional morph also carries the
 * exact drawer state so a non-default slot is not silently replaced on detach.
 */
export function DrawerPopoutView({
  initialTarget,
  initialHandoffState,
  onContentReady
}: DetachableViewProps): React.JSX.Element {
  const { t } = useT()
  const contentId = initialTarget?.kind === 'contentId' ? initialTarget.value : null
  const definition = useMemo(() => getDrawerContentDefinition(contentId), [contentId])
  const handoffState = initialHandoffState?.kind === 'drawer'
    && initialHandoffState.state.contentId === contentId
    && initialHandoffState.state.slot !== 'floating'
    ? initialHandoffState.state
    : null
  const handoffSlot = handoffState?.slot !== 'floating' ? handoffState?.slot : null
  const slot: ActiveDrawerSlot = handoffSlot ?? definition?.defaultSlot ?? 'right'
  const title = definition
    ? t(definition.titleKey ?? 'drawer.content.unknown.title', definition.title)
    : null
  const terminalContent = contentId === BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL

  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-surface-900 text-text-primary"
      data-r8c-drawer-popout={contentId ?? 'unknown'}
      data-r8c-drawer-popout-slot={slot}
      data-r8c-drawer-popout-pinned={String(handoffState?.pinned ?? false)}
      data-r8c-drawer-popout-scope={handoffState?.scope ?? definition?.scope ?? 'global'}
    >
      {definition && (
        <header className="flex items-center justify-between gap-3 border-b border-surface-700 bg-surface-800 px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-[10px] uppercase tracking-[0.2em] text-text-muted">{t('drawer.popout.eyebrow')}</div>
            <h1 className="truncate text-base font-bold text-text-primary">{title}</h1>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[10px] uppercase tracking-wider text-text-muted">
            {contentId && <span className="font-mono">{contentId}</span>}
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent" />
            <span>{t('drawer.popout.eyebrow')}</span>
          </div>
        </header>
      )}
      <div
        className={terminalContent
          ? 'min-h-0 flex-1 overflow-hidden'
          : 'min-h-0 flex-1 overflow-y-auto overscroll-contain'}
        data-testid="drawer-popout-scroll-owner"
      >
        {contentId
          ? (
              <div
                className={terminalContent
                  ? 'h-full min-h-0 w-full'
                  : 'mx-auto min-h-full w-full max-w-4xl space-y-3 px-4 py-4'}
                data-testid="drawer-popout-content-frame"
              >
        <DrawerContentRegistry
          slot={slot}
          contentId={contentId}
          handoffState={handoffState && initialHandoffState?.kind === 'drawer'
            ? initialHandoffState
            : null}
          onReady={onContentReady}
        />
              </div>
            )
          : (
              <div className="flex h-full items-center justify-center p-8">
                <div className="max-w-sm border-l-2 border-surface-600 bg-surface-950 p-4 radius-sm">
                  <div className="text-[10px] uppercase tracking-wider text-text-muted">{t('drawer.popout.eyebrow')}</div>
                  <div className="mt-1 text-sm font-bold text-text-primary">{t('drawer.popout.missingTitle')}</div>
                  <p className="mt-2 text-xs leading-5 text-text-secondary">{t('drawer.popout.missingDescription')}</p>
                </div>
              </div>
            )}
      </div>
      <footer className="flex items-center justify-between border-t border-surface-700 bg-surface-900 px-3 py-1.5 text-[10px] uppercase tracking-wider text-text-muted">
        <span className="font-mono">{contentId ?? t('common.unknown')}</span>
        <span>{slot}</span>
      </footer>
    </div>
  )
}
