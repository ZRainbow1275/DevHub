import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ProcessView } from './ProcessView'
import type { AIWorkspaceSection } from './AIWorkspaceView'
import { ErrorBoundary } from '../ErrorBoundary'
import { ViewErrorFallback } from '../ui/ViewErrorFallback'
import { ProcessIcon, PortIcon, WindowIcon, AIIcon, MonitorIcon, TopologyIcon } from '../icons'
import { useT } from '../../hooks/useT'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { readPanelPopoutSurface } from '../popout/PanelPopoutShell'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { ResizableDetailSurface } from './ResizableDetailSurface'

const PortView = lazy(() =>
  import('./PortView').then(module => ({ default: module.PortView })))
const WindowView = lazy(() =>
  import('./WindowView').then(module => ({ default: module.WindowView })))
const AIWorkspaceView = lazy(() =>
  import('./AIWorkspaceView').then(module => ({ default: module.AIWorkspaceView })))
const FullScreenTopologyView = lazy(() =>
  import('../topology/FullScreenTopologyView').then(module => ({ default: module.FullScreenTopologyView })))

type MonitorTab = 'process' | 'port' | 'window' | 'ai' | 'topology'
type ResidentMonitorTab = MonitorTab
type LegacyAIMonitorTab = 'ai-task' | 'r8-ops' | 'tabs' | 'profile'
type NavigableMonitorTab = MonitorTab | LegacyAIMonitorTab

const TABS = [
  {
    id: 'process',
    labelKey: 'monitor.tab.process',
    label: '进程',
    icon: <ProcessIcon size={16} />
  },
  {
    id: 'port',
    labelKey: 'monitor.tab.port',
    label: '端口',
    icon: <PortIcon size={16} />
  },
  {
    id: 'window',
    labelKey: 'monitor.tab.window',
    label: '窗口',
    icon: <WindowIcon size={16} />
  },
  {
    id: 'ai',
    labelKey: 'monitor.tab.ai',
    label: 'AI',
    icon: <AIIcon size={16} />
  },
  {
    id: 'topology',
    labelKey: 'monitor.tab.topology',
    label: '拓扑',
    icon: <TopologyIcon size={16} />
  }
] as const satisfies ReadonlyArray<{
  id: MonitorTab
  labelKey: 'monitor.tab.process' | 'monitor.tab.port' | 'monitor.tab.window' | 'monitor.tab.ai' | 'monitor.tab.topology'
  label: string
  icon: React.ReactNode
}>

const LEGACY_AI_SECTIONS: Record<LegacyAIMonitorTab, AIWorkspaceSection> = {
  'ai-task': 'sessions',
  'tabs': 'worksets',
  'profile': 'profiles',
  'r8-ops': 'advanced',
}

function isMonitorTab(value: string): value is MonitorTab {
  return TABS.some(tab => tab.id === value)
}

function isLegacyAIMonitorTab(value: string): value is LegacyAIMonitorTab {
  return value in LEGACY_AI_SECTIONS
}

function initialMonitorNavigation(requestedTab?: string | null): { tab: MonitorTab; aiSection: AIWorkspaceSection } {
  if (requestedTab && isLegacyAIMonitorTab(requestedTab)) {
    return { tab: 'ai', aiSection: LEGACY_AI_SECTIONS[requestedTab] }
  }
  if (requestedTab && isMonitorTab(requestedTab)) {
    return { tab: requestedTab, aiSection: 'sessions' }
  }
  const params = new URLSearchParams(window.location.search)
  return params.get('surface') === 'monitor'
    ? { tab: 'ai', aiSection: 'advanced' }
    : { tab: 'process', aiSection: 'sessions' }
}

interface MonitorPanelProps extends DetachableViewProps {
  initialTab?: string | null
  active?: boolean
  skipAutomaticProcessTour?: boolean
}

export function MonitorPanel({ initialTab, onContentReady, onRequestClose, active = true, skipAutomaticProcessTour }: MonitorPanelProps = {}) {
  const { t } = useT()
  const [initialNavigation] = useState(() => initialMonitorNavigation(initialTab))
  const [activeTab, setActiveTab] = useState<MonitorTab>(initialNavigation.tab)
  const [aiSection, setAISection] = useState<AIWorkspaceSection>(initialNavigation.aiSection)
  const [residentTabs, setResidentTabs] = useState<ReadonlySet<ResidentMonitorTab>>(() => new Set([initialNavigation.tab]))
  const lastFocusedElement = useRef<Partial<Record<ResidentMonitorTab, HTMLElement>>>({})
  // Hide the toolbar detach affordance when the panel itself is already a popout.
  const isInsidePopout = readPanelPopoutSurface() !== null

  const activateTab = useCallback((tab: MonitorTab) => {
    setResidentTabs(current => {
      if (current.has(tab)) return current
      const next = new Set(current)
      next.add(tab)
      return next
    })
    setActiveTab(tab)
  }, [])

  const rememberResidentFocus = useCallback((tab: ResidentMonitorTab, event: React.FocusEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement) lastFocusedElement.current[tab] = event.target
  }, [])

  useLayoutEffect(() => {
    const element = lastFocusedElement.current[activeTab]
    if (element?.isConnected) element.focus({ preventScroll: true })
  }, [activeTab])

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: NavigableMonitorTab; aiSection?: AIWorkspaceSection }>).detail
      if (!detail?.tab) return
      if (isLegacyAIMonitorTab(detail.tab)) {
        setAISection(LEGACY_AI_SECTIONS[detail.tab])
        activateTab('ai')
        return
      }
      if (!isMonitorTab(detail.tab)) return
      if (detail.tab === 'ai' && detail.aiSection) setAISection(detail.aiSection)
      activateTab(detail.tab)
    }
    window.addEventListener('devhub:monitor-navigate', handler)
    return () => window.removeEventListener('devhub:monitor-navigate', handler)
  }, [activateTab])

  const content = (
    <div className="h-full min-h-0 flex flex-col bg-surface-950" data-testid="monitor-panel">
      {/* Header */}
      <div className="monitor-panel-header flex-shrink-0 px-5 py-3 border-b-2 border-surface-700 bg-surface-900 relative">
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-20 pointer-events-none" />

        <div className="monitor-panel-header-layout flex items-center justify-between gap-3 relative z-10">
          {/* Title */}
          <div className="monitor-panel-header-title flex items-center gap-3 min-w-0 max-w-[30%]">
            <div className="w-8 h-8 bg-surface-700 flex items-center justify-center border-l-2 border-gold radius-sm flex-shrink-0">
              <MonitorIcon size={16} className="text-gold" />
            </div>
            <div className="min-w-0">
              <h2
                className="text-gold font-bold uppercase tracking-wider truncate whitespace-nowrap text-sm"
                style={{
                  fontFamily: 'var(--font-display)',
                  transform: 'rotate(-2deg)',
                  transformOrigin: 'left center'
                }}
              >
                {t('monitor.system.title', '系统监控')}
              </h2>
              <p className="text-xs text-text-muted hidden md:block truncate">{t('monitor.system.subtitle', 'SYSTEM MONITOR')}</p>
            </div>
          </div>

          {/* Tab Navigation */}
          <div
            className="monitor-panel-header-tabs flex flex-nowrap items-center gap-1 overflow-x-auto min-w-0 flex-1"
            data-testid="monitor-tab-list"
            style={{ scrollbarWidth: 'none' }}
          >
            {TABS.map((tab) => {
              const label = t(tab.labelKey, tab.label)
              return <button
                key={tab.id}
                onClick={() => activateTab(tab.id)}
                title={label}
                aria-label={label}
                data-testid={`monitor-tab-${tab.id}`}
                data-active={activeTab === tab.id}
                className={`
                  flex items-center gap-2 px-3 md:px-4 py-2 text-sm font-medium content-tab-transition
                  whitespace-nowrap min-w-max flex-shrink-0
                  ${activeTab === tab.id
                    ? 'bg-accent/15 text-accent border-l-2 border-accent'
                    : 'text-text-secondary hover:bg-surface-800 hover:text-text-primary border-l-2 border-transparent'
                  }
                `}
                style={{ borderRadius: '2px' }}
              >
                <span className="inline-flex min-[960px]:hidden">{tab.icon}</span>
                <span className="hidden min-[960px]:inline min-[1280px]:hidden">{label}</span>
                <span className="hidden min-[1280px]:inline-flex min-[1280px]:items-center min-[1280px]:gap-2">
                  {tab.icon}
                  <span>{label}</span>
                </span>
              </button>
            })}
          </div>

          {!isInsidePopout ? (
            <div className="monitor-panel-header-actions flex shrink-0 items-center gap-1.5">
              <PanelDetachButton
                surface="monitor-full"
                testId="monitor-full-independent-window"
                label={t('popout.independentWindow')}
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* Tab Content */}
      <div className="relative flex-1 min-h-0 overflow-hidden monitor-content panel-container">
        <div
          key={activeTab}
          data-testid="monitor-switch-cue"
          data-active-view={activeTab}
          className="resident-switch-cue pointer-events-none"
          aria-hidden="true"
        />
        <Suspense
          fallback={(
            <div
              className="flex h-full min-h-32 items-center justify-center text-xs text-text-muted"
              role="status"
            >
              {t('common.loading', '正在加载...')}
            </div>
          )}
        >
          {residentTabs.has('process') && (
            <div
              className={activeTab === 'process' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
              hidden={activeTab !== 'process'}
              onFocusCapture={event => rememberResidentFocus('process', event)}
            >
              <ErrorBoundary fallbackRender={({ error, resetErrorBoundary }) => (
                <ViewErrorFallback viewName="进程监控" error={error} onRetry={resetErrorBoundary} />
              )}>
                <ProcessView
                  active={active && activeTab === 'process'}
                  helpShortcutPriority={100}
                  skipAutomaticTour={skipAutomaticProcessTour}
                  onContentReady={activeTab === 'process' ? onContentReady : undefined}
                />
              </ErrorBoundary>
            </div>
          )}
          {residentTabs.has('port') && (
            <div
              className={activeTab === 'port' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
              hidden={activeTab !== 'port'}
              onFocusCapture={event => rememberResidentFocus('port', event)}
            >
              <ErrorBoundary fallbackRender={({ error, resetErrorBoundary }) => (
                <ViewErrorFallback viewName="端口监控" error={error} onRetry={resetErrorBoundary} />
              )}>
                <PortView
                  active={active && activeTab === 'port'}
                  onContentReady={activeTab === 'port' ? onContentReady : undefined}
                />
              </ErrorBoundary>
            </div>
          )}
          {residentTabs.has('window') && (
            <div
              className={activeTab === 'window' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
              hidden={activeTab !== 'window'}
              onFocusCapture={event => rememberResidentFocus('window', event)}
            >
              <ErrorBoundary fallbackRender={({ error, resetErrorBoundary }) => (
                <ViewErrorFallback viewName="窗口管理" error={error} onRetry={resetErrorBoundary} />
              )}>
                <ResizableDetailSurface
                  surface="window"
                >
                  <WindowView
                    active={active && activeTab === 'window'}
                    onContentReady={activeTab === 'window' ? onContentReady : undefined}
                  />
                </ResizableDetailSurface>
              </ErrorBoundary>
            </div>
          )}
          {residentTabs.has('ai') && (
            <div
              className={activeTab === 'ai' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
              hidden={activeTab !== 'ai'}
              onFocusCapture={event => rememberResidentFocus('ai', event)}
            >
              <ErrorBoundary fallbackRender={({ error, resetErrorBoundary }) => (
                <ViewErrorFallback viewName={t('monitor.aiWorkspace.title', 'AI 工作区')} error={error} onRetry={resetErrorBoundary} />
              )}>
                <AIWorkspaceView
                  section={aiSection}
                  onSectionChange={setAISection}
                  active={active && activeTab === 'ai'}
                />
              </ErrorBoundary>
            </div>
          )}
          {residentTabs.has('topology') && (
            <div
              className={activeTab === 'topology' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
              hidden={activeTab !== 'topology'}
              onFocusCapture={event => rememberResidentFocus('topology', event)}
            >
              <ErrorBoundary fallbackRender={({ error, resetErrorBoundary }) => (
                <ViewErrorFallback viewName="全局拓扑" error={error} onRetry={resetErrorBoundary} />
              )}>
                <FullScreenTopologyView onContentReady={activeTab === 'topology' ? onContentReady : undefined} />
              </ErrorBoundary>
            </div>
          )}
        </Suspense>
      </div>
    </div>
  )

  if (onRequestClose) return content
  return (
    <ResizableDetailSurface
      surface="monitor-full"
    >
      {content}
    </ResizableDetailSurface>
  )
}
