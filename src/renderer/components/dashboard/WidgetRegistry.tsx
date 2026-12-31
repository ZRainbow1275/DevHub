import { lazy, Suspense, type ComponentType } from 'react'
import type { DashboardGridItem, DashboardWidgetId } from '@shared/schemas/r8-runtime'
import type { TranslationKey } from '../../i18n/keys'
import { EmptyWidgetState, WidgetFrame } from './WidgetFrame'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { serializeDetachTarget } from '../popout/detachable-registry'
import { ChevronDownIcon, ChevronRightIcon, EyeIcon, SettingsIcon } from '../icons'
import { navigateMonitorTab, type MonitorTab } from '../../utils/navigateMonitorTab'
import { useT } from '../../hooks/useT'
import { ResizableDetailSurface } from '../monitor/ResizableDetailSurface'

export interface DashboardWidgetProps {
  item: DashboardGridItem
}

interface WidgetEntry {
  titleKey: TranslationKey
  Component: ComponentType<DashboardWidgetProps>
  morphable?: boolean
  detachable?: boolean
}

const ProcessSummaryWidget = lazy(() => import('./widgets/ProcessSummaryWidget'))
const PortSummaryWidget = lazy(() => import('./widgets/PortSummaryWidget'))
const WindowSummaryWidget = lazy(() => import('./widgets/WindowSummaryWidget'))
const AiTaskQueueWidget = lazy(() => import('./widgets/AiTaskQueueWidget'))
const SystemResourceWidget = lazy(() => import('./widgets/SystemResourceWidget'))
const NotificationsWidget = lazy(() => import('./widgets/NotificationsWidget'))
const TopologyMiniWidget = lazy(() => import('./widgets/TopologyMiniWidget'))
const TreemapMiniWidget = lazy(() => import('./widgets/TreemapMiniWidget'))
const RecentWorkWidget = lazy(() => import('./widgets/RecentWorkWidget'))

export const WIDGET_REGISTRY: Record<DashboardWidgetId, WidgetEntry | undefined> = {
  'process-summary': { titleKey: 'monitor.tab.process', Component: ProcessSummaryWidget },
  'port-summary': { titleKey: 'monitor.tab.port', Component: PortSummaryWidget },
  'window-summary': { titleKey: 'monitor.tab.window', Component: WindowSummaryWidget },
  'ai-task-queue': { titleKey: 'monitor.tab.aiTask', Component: AiTaskQueueWidget },
  'system-resource': { titleKey: 'dashboard.widgets.resources', Component: SystemResourceWidget },
  notifications: { titleKey: 'notify.center.title', Component: NotificationsWidget },
  'topology-mini': { titleKey: 'monitor.tab.topology', Component: TopologyMiniWidget },
  'treemap-mini': { titleKey: 'dashboard.widgets.pressure', Component: TreemapMiniWidget },
  'sparkline-cpu': undefined,
  'sparkline-rss': undefined,
  'recent-uri': { titleKey: 'dashboard.widgets.recent', Component: RecentWorkWidget, morphable: false, detachable: false },
  favorites: undefined,
  custom: undefined
}

const WIDGET_MONITOR_TAB: Partial<Record<DashboardWidgetId, MonitorTab>> = {
  'process-summary': 'process',
  'port-summary': 'port',
  'window-summary': 'window',
  'ai-task-queue': 'ai-task',
  'system-resource': 'process',
  'topology-mini': 'topology',
  'treemap-mini': 'process'
}

export function WidgetHost({
  item,
  onConfigure,
  onMorphToDrawer,
  detachable = true
}: {
  item: DashboardGridItem
  onConfigure: (widgetInstanceId: string) => void
  onMorphToDrawer: (widgetInstanceId: string, slot: 'right' | 'bottom') => void
  /** Hide the detach affordance when this host is itself rendered inside a popout. */
  detachable?: boolean
}) {
  const { t } = useT()
  const entry = WIDGET_REGISTRY[item.widgetId]
  if (!entry) {
    return (
      <WidgetFrame title={`${t('dashboard.widgets.unknown')} · ${item.widgetId}`} testId={`widget-${item.widgetId}`}>
        <EmptyWidgetState message={t('common.noData')} />
      </WidgetFrame>
    )
  }
  const { Component } = entry
  const monitorTab = WIDGET_MONITOR_TAB[item.widgetId]
  const opensNotificationCenter = item.widgetId === 'notifications'
  const actionClassName = 'inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded border border-surface-600 bg-surface-900/80 px-1.5 text-text-muted transition-colors hover:border-accent hover:text-accent'
  const targetIdentity = { kind: 'dashboard-widget' as const, instanceId: item.i, widgetId: item.widgetId }
  const frame = (
    <WidgetFrame
      action={
        <div className="flex shrink-0 items-center gap-1">
          {monitorTab || opensNotificationCenter ? (
            <button
              aria-label={t('dashboard.actions.openDetails')}
              className={actionClassName}
              data-testid={`widget-open-${item.i}`}
              onClick={() => {
                if (monitorTab) navigateMonitorTab(monitorTab)
                else window.dispatchEvent(new CustomEvent('devhub:open-notification-center'))
              }}
              title={t('dashboard.actions.openDetails')}
              type="button"
            >
              <EyeIcon size={13} />
            </button>
          ) : null}
          {detachable && entry.detachable !== false ? (
            <>
              <PanelDetachButton
                surface="dashboard-widget"
                target={serializeDetachTarget({ kind: 'widgetId', value: item.i })}
                targetIdentity={targetIdentity}
                testId={`widget-independent-${item.i}`}
                className={actionClassName}
              />
            </>
          ) : null}
          <button
            aria-label={t('dashboard.actions.configure')}
            className={actionClassName}
            data-testid={`widget-configure-${item.i}`}
            onClick={() => onConfigure(item.i)}
            title={t('dashboard.actions.configure')}
            type="button"
          >
            <SettingsIcon size={13} />
          </button>
          {entry.morphable !== false ? (
            <>
              <button
                aria-label={t('dashboard.actions.moveRight')}
                className={actionClassName}
                data-testid={`widget-morph-right-${item.i}`}
                onClick={() => onMorphToDrawer(item.i, 'right')}
                title={t('dashboard.actions.moveRight')}
                type="button"
              >
                <ChevronRightIcon size={13} />
              </button>
              <button
                aria-label={t('dashboard.actions.moveBottom')}
                className={actionClassName}
                data-testid={`widget-morph-bottom-${item.i}`}
                onClick={() => onMorphToDrawer(item.i, 'bottom')}
                title={t('dashboard.actions.moveBottom')}
                type="button"
              >
                <ChevronDownIcon size={13} />
              </button>
            </>
          ) : null}
        </div>
      }
      testId={`widget-${item.widgetId}`}
      title={t(entry.titleKey)}
    >
      <Suspense fallback={<EmptyWidgetState message={t('common.loading')} />}>
        <Component item={item} />
      </Suspense>
    </WidgetFrame>
  )
  if (!detachable || entry.detachable === false) return frame
  return (
    <ResizableDetailSurface
      surface="dashboard-widget"
      dockedContents
    >
      {frame}
    </ResizableDetailSurface>
  )
}
