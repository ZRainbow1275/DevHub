import { useEffect, useMemo } from 'react'
import { useDashboardLayout } from '../../hooks/useDashboardLayout'
import { useT } from '../../hooks/useT'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { EmptyWidgetState, WidgetFrame } from './WidgetFrame'
import { WidgetHost } from './WidgetRegistry'

/**
 * Standalone single-widget view rendered inside a `dashboard-widget` popout (or
 * any embedded-full-view host). The focused widget instance id rides in the
 * detach target as `widgetId:<instanceId>`; the view re-fetches the dashboard
 * layout through the normal IPC bridge and renders just that widget, reusing the
 * same `WidgetHost` / `WidgetRegistry` render path as the in-grid dashboard. No
 * data is serialized across the window boundary — the widget self-subscribes.
 */
export function WidgetDetachView({ initialTarget, onContentReady }: DetachableViewProps): React.JSX.Element {
  const { t } = useT()
  const { layout, loading, error } = useDashboardLayout()
  const strictTarget = initialTarget?.targetIdentity?.kind === 'dashboard-widget'
    ? initialTarget.targetIdentity
    : null
  const widgetInstanceId = strictTarget?.instanceId
    ?? (initialTarget?.kind === 'widgetId' ? initialTarget.value : null)

  const item = useMemo(
    () => layout.layouts.md.find(candidate => (
      candidate.i === widgetInstanceId
      && (!strictTarget || candidate.widgetId === strictTarget.widgetId)
    )) ?? null,
    [layout.layouts.md, strictTarget, widgetInstanceId]
  )
  const identityMismatch = Boolean(
    strictTarget
    && layout.layouts.md.some(candidate => candidate.i === widgetInstanceId && candidate.widgetId !== strictTarget.widgetId)
  )

  useEffect(() => {
    if (!loading && !error && item && !identityMismatch) onContentReady?.()
  }, [error, identityMismatch, item, loading, onContentReady])

  if (error) {
    return (
      <div className="h-full bg-surface-950 p-4">
        <WidgetFrame title={t('common.widget', 'Widget')} subtitle={widgetInstanceId ?? ''}>
          <EmptyWidgetState message={error} />
        </WidgetFrame>
      </div>
    )
  }

  if (!widgetInstanceId) {
    return (
      <div className="h-full bg-surface-950 p-4">
        <WidgetFrame title={t('common.widget', 'Widget')}>
          <EmptyWidgetState message={t('dashboard.empty.widgetMissing')} />
        </WidgetFrame>
      </div>
    )
  }

  if (loading && !item) {
    return (
      <div className="h-full bg-surface-950 p-4">
        <WidgetFrame title={t('common.widget', 'Widget')} subtitle={widgetInstanceId}>
          <EmptyWidgetState message={t('dashboard.empty.widgetLoading')} />
        </WidgetFrame>
      </div>
    )
  }

  if (identityMismatch) {
    return (
      <div className="h-full bg-surface-950 p-4" data-testid="widget-detach-identity-pending">
        <WidgetFrame title={t('common.widget', 'Widget')} subtitle={widgetInstanceId ?? ''}>
          <EmptyWidgetState message={t('popout.identityRequired')} />
        </WidgetFrame>
      </div>
    )
  }

  if (!item) {
    return (
      <div className="h-full bg-surface-950 p-4">
        <WidgetFrame title={t('common.widget', 'Widget')} subtitle={widgetInstanceId}>
          <EmptyWidgetState message={t('dashboard.empty.widgetNotInLayout').replace('{{id}}', widgetInstanceId)} />
        </WidgetFrame>
      </div>
    )
  }

  return (
    <div className="h-full bg-surface-950 p-4" data-testid="widget-detach-view">
      <WidgetHost
        item={item}
        onConfigure={() => undefined}
        onMorphToDrawer={() => undefined}
        detachable={false}
      />
    </div>
  )
}

export default WidgetDetachView
