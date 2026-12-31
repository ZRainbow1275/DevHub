import { useCallback, useEffect, useMemo, useState, type LegacyRef, type ReactNode } from 'react'
import { Responsive, useContainerWidth, type ResponsiveLayouts } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'
import { useDashboardLayout } from '../../hooks/useDashboardLayout'
import { useT } from '../../hooks/useT'
import { useWorkbenchRetention } from '../../utils/workbenchRetention'
import type { DashboardBreakpoint, DashboardGridItem, DashboardLayout } from '@shared/schemas/r8-runtime'
import type { FeatureFlagName } from '@shared/feature-flags'
import type { TranslationKey } from '../../i18n/keys'
import {
  clampLayoutsForBreakpoint,
  DASHBOARD_BREAKPOINT_WIDTHS,
  DASHBOARD_COLS,
  toReactGridLayouts
} from './dashboard-model'
import {
  getDashboardWidgetConfigDefinition,
  parseDashboardWidgetConfig,
  type DashboardWidgetConfig,
  type DashboardWidgetConfigValue
} from './dashboard-widget-config'
import { WidgetHost } from './WidgetRegistry'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { ResizableDetailSurface } from '../monitor/ResizableDetailSurface'
import { AIIcon, GridIcon, PortIcon, ProcessIcon, WindowIcon } from '../icons'
import { useScannerStore } from '../../stores/scannerStore'
import { navigateMonitorTab, type MonitorTab } from '../../utils/navigateMonitorTab'
import type { DetachableViewProps } from '../popout/detachable-registry'

const DASHBOARD_GRID_FLAG: FeatureFlagName = 'R8.B.dashboard.grid'
const DASHBOARD_PRESET_ORDER = ['default', 'minimal', 'monitor-focus', 'ai-focus']
const DASHBOARD_PRESET_LABEL_KEYS: Record<string, TranslationKey> = {
  default: 'dashboard.presets.default',
  minimal: 'dashboard.presets.minimal',
  'monitor-focus': 'dashboard.presets.monitorFocus',
  'ai-focus': 'dashboard.presets.aiFocus'
}

function DashboardMetric({
  label,
  value,
  delta,
  icon,
  monitorTab
}: {
  label: string
  value: number
  delta: number
  icon: ReactNode
  monitorTab: MonitorTab
}) {
  const deltaLabel = delta === 0 ? '–' : `${delta > 0 ? '+' : ''}${delta}`
  return (
    <button
      aria-label={label}
      className="group relative min-w-0 overflow-hidden rounded-lg border border-surface-700 bg-surface-950/55 px-3 py-2.5 text-left transition-colors hover:border-accent/70 hover:bg-surface-950/80"
      onClick={() => navigateMonitorTab(monitorTab)}
      type="button"
    >
      <span className="absolute inset-y-0 left-0 w-1 bg-accent/75" />
      <span className="flex items-center justify-between gap-2 text-[10px] font-semibold tracking-[0.12em] text-text-muted">
        <span className="truncate">{label}</span><span className="shrink-0 text-accent/80">{icon}</span>
      </span>
      <span className="mt-1.5 flex min-h-7 items-baseline gap-2">
        <span className="truncate text-xl font-bold tabular-nums text-text-primary">{value}</span>
        <span className={`min-w-[3ch] shrink-0 text-right text-[11px] font-semibold tabular-nums ${delta > 0 ? 'text-accent' : delta < 0 ? 'text-warning' : 'text-text-muted'}`}>{deltaLabel}</span>
      </span>
    </button>
  )
}

function normalizeConfigDraft(item: DashboardGridItem): DashboardWidgetConfig {
  return parseDashboardWidgetConfig(item.widgetId, item.config)
}

function DashboardDisabledPanel({
  busy,
  error,
  onEnable
}: {
  busy: boolean
  error: string | null
  onEnable: () => void
}) {
  const { t } = useT()

  return (
    <div className="h-full overflow-auto bg-surface-950 p-4" data-testid="dashboard-disabled-page">
      <div className="relative overflow-hidden rounded-xl border border-warning/40 bg-surface-900 p-6 shadow-lg shadow-black/10">
        <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-10" />
        <div className="relative">
          <GridIcon className="mb-4 text-warning" size={24} />
          <h2 className="text-base font-semibold tracking-[0.04em] text-text-primary">{t('dashboard.paused.title')}</h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-text-secondary">{t('dashboard.paused.description')}</p>
        <button
          className="mt-5 rounded border border-warning/60 bg-warning/10 px-4 py-2 text-sm font-semibold text-warning hover:bg-warning/15 disabled:opacity-60"
          data-testid="dashboard-feature-enable"
          disabled={busy}
          onClick={onEnable}
          type="button"
        >
          {t('dashboard.paused.restore')}
        </button>
        {error ? <div className="mt-3 text-xs text-danger" data-testid="dashboard-feature-error">{error}</div> : null}
        </div>
      </div>
    </div>
  )
}

function DashboardWidgetConfigEditor({
  item,
  saving,
  onClose,
  onSave
}: {
  item: DashboardGridItem
  saving: boolean
  onClose: () => void
  onSave: (widgetInstanceId: string, config: DashboardWidgetConfig) => void
}) {
  const { t } = useT()
  const definition = getDashboardWidgetConfigDefinition(item.widgetId)
  const [draft, setDraft] = useState<DashboardWidgetConfig>(() => normalizeConfigDraft(item))

  useEffect(() => {
    setDraft(normalizeConfigDraft(item))
  }, [item])

  const setDraftValue = (key: string, value: DashboardWidgetConfigValue) => {
    setDraft(current => ({ ...current, [key]: value }))
  }

  return (
    <div className="mb-4 rounded-lg border border-accent/50 bg-surface-900 p-4" data-testid="dashboard-widget-config-editor">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold tracking-[0.05em] text-text-primary">{definition.titleKey ? t(definition.titleKey, definition.title) : definition.title}</h3>
          <p className="mt-1 text-xs text-text-muted">{t('dashboard.config.hint')}</p>
        </div>
        <button className="rounded border border-surface-600 px-3 py-1.5 text-xs text-text-muted hover:border-accent hover:text-accent" onClick={onClose} type="button">
          {t('common.close')}
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {definition.fields.map(field => (
          <label className="flex flex-col gap-1.5 rounded border border-surface-700 bg-surface-950/60 p-3" key={field.key}>
            <span className="block text-xs font-semibold tracking-[0.05em] text-text-secondary">{field.labelKey ? t(field.labelKey, field.label) : field.label}</span>
            <span className="block text-[11px] text-text-muted">{field.descriptionKey ? t(field.descriptionKey, field.description) : field.description}</span>
            {field.kind === 'number' ? (
              <input
                className="w-full rounded border border-surface-600 bg-surface-900 px-2 py-1.5 text-sm text-text-primary"
                data-testid={`dashboard-config-${field.key}`}
                max={field.max}
                min={field.min}
                onChange={event => setDraftValue(field.key, Number(event.target.value))}
                step={field.step}
                type="number"
                value={Number(draft[field.key] ?? field.defaultValue)}
              />
            ) : field.kind === 'boolean' ? (
              <input
                checked={Boolean(draft[field.key] ?? field.defaultValue)}
                className="h-4 w-4 accent-accent"
                data-testid={`dashboard-config-${field.key}`}
                onChange={event => setDraftValue(field.key, event.target.checked)}
                type="checkbox"
              />
            ) : (
              <select
                className="w-full rounded border border-surface-600 bg-surface-900 px-2 py-1.5 text-sm text-text-primary"
                data-testid={`dashboard-config-${field.key}`}
                onChange={event => setDraftValue(field.key, event.target.value)}
                value={String(draft[field.key] ?? field.defaultValue)}
              >
                {(field.options ?? []).map(option => (
                  <option key={option.value} value={option.value}>{option.labelKey ? t(option.labelKey, option.label) : option.label}</option>
                ))}
              </select>
            )}
          </label>
        ))}
      </div>

      <div className="mt-4 flex justify-end">
        <button
          className="rounded border border-accent px-4 py-2 text-sm text-accent hover:bg-accent/10 disabled:opacity-60"
          data-testid="dashboard-config-save"
          disabled={saving}
          onClick={() => onSave(item.i, parseDashboardWidgetConfig(item.widgetId, draft))}
          type="button"
        >
          {t('common.save')}
        </button>
      </div>
    </div>
  )
}

function DashboardResponsiveGrid({
  layout,
  widgetItems,
  updateFromGrid,
  onConfigure,
  onMorphToDrawer
}: {
  layout: DashboardLayout
  widgetItems: DashboardGridItem[]
  updateFromGrid: (layouts: ResponsiveLayouts<DashboardBreakpoint>) => Promise<void>
  onConfigure: (widgetInstanceId: string) => void
  onMorphToDrawer: (widgetInstanceId: string, slot: 'right' | 'bottom') => Promise<void>
}) {
  const [activeBreakpoint, setActiveBreakpoint] = useState<DashboardBreakpoint>('md')
  const gridLayouts = useMemo(() => toReactGridLayouts(layout), [layout])
  const displayLayouts = useMemo(
    () => clampLayoutsForBreakpoint(gridLayouts, activeBreakpoint),
    [gridLayouts, activeBreakpoint]
  )
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true })

  const handleLayoutChange = useCallback((_current: unknown, allLayouts: ResponsiveLayouts<DashboardBreakpoint>) => {
    void updateFromGrid(allLayouts)
  }, [updateFromGrid])

  const handleBreakpointChange = useCallback((breakpoint: DashboardBreakpoint, _cols: number) => {
    setActiveBreakpoint(breakpoint)
  }, [])

  return (
    <div
      className="min-w-0 w-full max-w-full overflow-hidden"
      data-testid="dashboard-grid-container"
      ref={containerRef as unknown as LegacyRef<HTMLDivElement>}
    >
      {mounted ? (
        <Responsive
          breakpoints={DASHBOARD_BREAKPOINT_WIDTHS}
          className="dashboard-grid"
          cols={DASHBOARD_COLS}
          containerPadding={layout.containerPadding}
          dragConfig={{ enabled: true, bounded: false, handle: '.widget-drag-handle', cancel: 'button', threshold: 3 }}
          layouts={displayLayouts}
          margin={layout.margin}
          onBreakpointChange={handleBreakpointChange}
          onLayoutChange={handleLayoutChange}
          resizeConfig={{ enabled: true, handles: ['se'] }}
          rowHeight={layout.rowHeight}
          width={width}
        >
          {widgetItems.map(item => (
            <div className="min-h-0 min-w-0 overflow-hidden" data-testid={`dashboard-grid-item-${item.i}`} key={item.i}>
              <WidgetHost
                item={item}
                onConfigure={onConfigure}
                onMorphToDrawer={(widgetInstanceId, slot) => { void onMorphToDrawer(widgetInstanceId, slot) }}
              />
            </div>
          ))}
        </Responsive>
      ) : null}
    </div>
  )
}

export function Dashboard({ onContentReady, onRequestClose }: DetachableViewProps = {}) {
  const { t } = useT()
  const {
    layout,
    presets,
    loading,
    error,
    updateFromGrid,
    updateWidgetConfig,
    applyPreset,
    morphWidgetToDrawer
  } = useDashboardLayout()

  const [featureEnabled, setFeatureEnabled] = useState<boolean | null>(null)
  const [featureBusy, setFeatureBusy] = useState(false)
  const [featureError, setFeatureError] = useState<string | null>(null)
  const [editingWidgetId, setEditingWidgetId] = useState<string | null>(null)
  const [configSaving, setConfigSaving] = useState(false)
  useWorkbenchRetention(editingWidgetId !== null || configSaving)
  const summary = useScannerStore(state => state.summary)
  const summaryDelta = useScannerStore(state => state.summaryDelta)
  const scannerInitStatus = useScannerStore(state => state.initStatus)
  const widgetItems = layout.layouts.md
  const editingItem = useMemo(
    () => widgetItems.find(item => item.i === editingWidgetId) ?? null,
    [editingWidgetId, widgetItems]
  )
  const orderedPresets = useMemo(
    () => DASHBOARD_PRESET_ORDER.filter(preset => presets.includes(preset)),
    [presets]
  )
  const scannerStatusKey: TranslationKey = scannerInitStatus === 'ready'
    ? 'dashboard.status.ready'
    : scannerInitStatus === 'partial'
      ? 'dashboard.status.partial'
      : scannerInitStatus === 'error'
        ? 'dashboard.status.error'
        : 'dashboard.status.loading'
  const refreshFeatureFlag = useCallback(async () => {
    const bridge = window.devhub?.r8?.integrations
    if (!bridge?.getFlag) {
      setFeatureEnabled(true)
      return
    }
    try {
      setFeatureError(null)
      setFeatureEnabled(await bridge.getFlag(DASHBOARD_GRID_FLAG))
    } catch (error) {
      setFeatureError(error instanceof Error ? error.message : String(error))
      setFeatureEnabled(true)
    }
  }, [])

  const setDashboardFeatureFlag = useCallback(async (enabled: boolean) => {
    const bridge = window.devhub?.r8?.integrations
    if (!bridge?.setFlag) {
      setFeatureEnabled(enabled)
      return
    }
    setFeatureBusy(true)
    setFeatureError(null)
    try {
      const result = await bridge.setFlag(DASHBOARD_GRID_FLAG, enabled, 'dashboard-ui')
      setFeatureEnabled(result.value)
    } catch (error) {
      setFeatureError(error instanceof Error ? error.message : String(error))
    } finally {
      setFeatureBusy(false)
    }
  }, [])

  const saveWidgetConfig = useCallback(async (widgetInstanceId: string, config: DashboardWidgetConfig) => {
    setConfigSaving(true)
    try {
      await updateWidgetConfig(widgetInstanceId, config)
      setEditingWidgetId(null)
    } finally {
      setConfigSaving(false)
    }
  }, [updateWidgetConfig])

  useEffect(() => {
    void refreshFeatureFlag()
  }, [refreshFeatureFlag])

  useEffect(() => {
    const handler = (event: Event) => {
      const enabled = (event as CustomEvent<{ enabled?: boolean }>).detail?.enabled
      if (typeof enabled === 'boolean') setFeatureEnabled(enabled)
    }
    window.addEventListener('devhub:dashboard-feature-flag-change', handler)
    return () => window.removeEventListener('devhub:dashboard-feature-flag-change', handler)
  }, [])

  useEffect(() => {
    const handler = (event: Event) => {
      const layoutName = (event as CustomEvent<{ layoutName?: string }>).detail?.layoutName
      if (layoutName) void applyPreset(layoutName)
    }
    window.addEventListener('devhub:dashboard-apply-layout', handler)
    return () => window.removeEventListener('devhub:dashboard-apply-layout', handler)
  }, [applyPreset])

  useEffect(() => {
    const scannerReady = scannerInitStatus === 'ready' || scannerInitStatus === 'partial'
    if (featureEnabled === false || (featureEnabled === true && scannerReady && !loading && !error)) {
      onContentReady?.()
    }
  }, [error, featureEnabled, loading, onContentReady, scannerInitStatus])

  if (featureEnabled === false) {
    return (
      <DashboardDisabledPanel
        busy={featureBusy}
        error={featureError}
        onEnable={() => { void setDashboardFeatureFlag(true) }}
      />
    )
  }

  if (featureEnabled === null) {
    return (
      <div className="h-full overflow-auto bg-surface-950 p-4" data-testid="dashboard-feature-loading">
        <div className="relative overflow-hidden rounded-xl border border-surface-700 bg-surface-900 px-4 py-5 text-sm text-text-muted">
          <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-10" />
          <span className="relative inline-flex items-center gap-2"><span className="h-2 w-2 animate-pulse rounded-full bg-accent" />{t('dashboard.preparing')}</span>
        </div>
      </div>
    )
  }

  const content = (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-surface-950 p-3 sm:p-4" data-dashboard-preset={layout.name} data-testid="dashboard-page">
      <section className="relative mb-4 overflow-hidden rounded-xl border border-accent/30 bg-surface-900/95 shadow-lg shadow-black/15" data-testid="dashboard-overview">
        <div className="pointer-events-none absolute inset-0 deco-diagonal opacity-10" />
        <div className="pointer-events-none absolute -right-12 -top-20 h-48 w-48 rotate-12 border-l-[18px] border-accent/15" />
        <div className="relative p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold uppercase tracking-[0.22em] text-accent">{t('dashboard.eyebrow')}</p>
              <h2 className="mt-1 text-xl font-bold tracking-[-0.02em] text-text-primary sm:text-2xl">{t('dashboard.title')}</h2>
              <p className="mt-1 max-w-2xl text-xs leading-5 text-text-muted sm:text-sm">{t('dashboard.subtitle')}</p>
            </div>
            <div className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${scannerInitStatus === 'error' ? 'border-danger/50 bg-danger/10 text-danger' : scannerInitStatus === 'partial' ? 'border-warning/50 bg-warning/10 text-warning' : 'border-accent/40 bg-accent/10 text-accent'}`} data-testid="dashboard-live-status">
              <span className={`h-2 w-2 rounded-full ${scannerInitStatus === 'ready' ? 'bg-accent' : scannerInitStatus === 'error' ? 'bg-danger' : 'bg-warning'}`} />
              {t(scannerStatusKey)}
            </div>
          </div>

          <div
            className="mt-4 grid gap-2"
            data-testid="dashboard-overview-metrics"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(16rem, 100%), 1fr))' }}
          >
            <DashboardMetric delta={summaryDelta.processCount} icon={<ProcessIcon size={14} />} label={t('monitor.tab.process')} monitorTab="process" value={summary.processCount} />
            <DashboardMetric delta={summaryDelta.activePortCount} icon={<PortIcon size={14} />} label={t('monitor.tab.port')} monitorTab="port" value={summary.activePortCount} />
            <DashboardMetric delta={summaryDelta.windowCount} icon={<WindowIcon size={14} />} label={t('monitor.tab.window')} monitorTab="window" value={summary.windowCount} />
            <DashboardMetric delta={summaryDelta.aiToolCount} icon={<AIIcon size={14} />} label={t('monitor.tab.ai')} monitorTab="ai-task" value={summary.aiToolCount} />
          </div>

          <div className="mt-4 grid gap-3 border-t border-surface-700/80 pt-3" data-testid="dashboard-layout-controls">
            <div className="grid gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-text-muted">{t('dashboard.layout')}</span>
              <div
                className="grid min-w-0 grid-cols-2 gap-2"
                data-testid="dashboard-layout-presets"
              >
                {orderedPresets.map(preset => (
                  <button
                    aria-pressed={layout.name === preset}
                    className={`min-h-11 w-full rounded-md border px-3 py-2 text-center text-xs font-semibold transition-colors ${layout.name === preset ? 'border-accent bg-accent/10 text-accent shadow-sm' : 'border-surface-600 bg-surface-950/40 text-text-secondary hover:border-accent/70 hover:bg-surface-800 hover:text-text-primary'}`}
                    data-testid={`dashboard-preset-${preset}`}
                    key={preset}
                    onClick={() => { void applyPreset(preset) }}
                    type="button"
                  >
                    {DASHBOARD_PRESET_LABEL_KEYS[preset] ? t(DASHBOARD_PRESET_LABEL_KEYS[preset]) : preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid min-w-0" data-testid="dashboard-layout-actions">
              <PanelDetachButton
                ariaLabel={t('dashboard.actions.detach')}
                className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-md border border-surface-600 bg-surface-900 px-3 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent hover:bg-accent/10 hover:text-accent"
                label={t('dashboard.actions.detach')}
                surface="dashboard"
                title={t('dashboard.actions.detach')}
              />
            </div>
          </div>
        </div>
      </section>

      {featureError ? (
        <div className="mb-3 rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning" data-testid="dashboard-feature-error">
          {featureError}
        </div>
      ) : null}

      {error ? (
        <div className="mb-3 rounded border border-danger/50 bg-danger/10 px-3 py-2 text-xs text-danger" data-testid="dashboard-error">
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="mb-3 rounded border border-surface-700 bg-surface-900 px-3 py-2 text-xs text-text-muted">
          {t('dashboard.preparing')}
        </div>
      ) : null}

      {editingItem ? (
        <DashboardWidgetConfigEditor
          item={editingItem}
          onClose={() => setEditingWidgetId(null)}
          onSave={(widgetInstanceId, config) => { void saveWidgetConfig(widgetInstanceId, config) }}
          saving={configSaving}
        />
      ) : null}

      <DashboardResponsiveGrid
        layout={layout}
        onConfigure={setEditingWidgetId}
        onMorphToDrawer={morphWidgetToDrawer}
        updateFromGrid={updateFromGrid}
        widgetItems={widgetItems}
      />
    </div>
  )

  if (onRequestClose) return content

  return (
    <ResizableDetailSurface
      dockedContents
      surface="dashboard"
    >
      {content}
    </ResizableDetailSurface>
  )
}
