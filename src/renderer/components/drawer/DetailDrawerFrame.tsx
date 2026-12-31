import { Suspense, type ReactNode } from 'react'
import { useT } from '../../hooks/useT'
import { useDrawerStore } from '../../stores/drawerStore'
import { isInsidePanelPopout, navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { ErrorBoundary } from '../ErrorBoundary'

export function DetailDrawerFrame({ contentId, children }: { contentId: string; children: ReactNode }) {
  const { t } = useT()
  return (
    <div className="h-full min-h-0" data-r8b-drawer-lazy-content={contentId}>
      <ErrorBoundary fallback={<div className="text-xs text-warning">{t('drawer.detail.unavailable')}</div>}>
        <Suspense fallback={<div className="text-xs text-text-muted">{t('drawer.detail.loading')}</div>}>
          {children}
        </Suspense>
      </ErrorBoundary>
    </div>
  )
}

export function DetailSelectionEmpty({ testId }: { testId?: string }) {
  const { t } = useT()
  const setOpen = useDrawerStore(store => store.setOpen)
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-3 text-center text-sm text-text-muted" data-testid={testId ?? 'detail-drawer-empty'}>
      <p>{t('drawer.detail.noSelection')}</p>
      <div className="flex max-w-full gap-2 overflow-x-auto">
        {(['process', 'port', 'window'] as const).map(tab => <button
          key={tab}
          type="button"
          className="btn-secondary shrink-0 whitespace-nowrap px-3 py-1 text-xs"
          data-testid={`drawer-select-${tab}`}
          onClick={() => {
            if (!isInsidePanelPopout()) void setOpen('right', false)
            navigateMonitorTab(tab)
          }}
        >{t(`monitor.tab.${tab}`)}</button>)}
      </div>
    </div>
  )
}
