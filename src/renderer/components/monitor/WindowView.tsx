import { useEffect, useLayoutEffect, memo, useState, useCallback, useMemo, useRef, type MouseEvent, type Ref } from 'react'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { resolveExactWindowTarget, useWindows } from '../../hooks/useWindows'
import { useAITasks } from '../../hooks/useAITasks'
import { useBatchSelection, type WindowSelectionGesture } from '../../hooks/useBatchSelection'
import { useAliasStore } from '../../stores/aliasStore'
import { usePortStore } from '../../stores/portStore'
import { useScannerStore } from '../../stores/scannerStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { WindowInfo, WindowGroup, WindowLayout, AITask, AIToolType, AIWindowAlias, AIMonitorState, AI_MONITOR_STATE_INFO, WindowFavoriteRecord, WindowOperationKind } from '@shared/types-extended'
import { WINDOW_OPERATION_CATALOG } from '@shared/window-operations-catalog'
import { WINDOW_BATCH_LIMITS, windowExactOperationSchema, windowExactTargetSchema, type WindowBatchAction, type WindowBatchProgress, type WindowBatchRequest, type WindowExactOperationRequest, type WindowExactTarget, type WindowTargetResolutionResult } from '@shared/schemas/r8-runtime'
import { AIWindowAliasBadge } from './AIWindowAlias'
import { ProcessCardErrorBoundary } from './ProcessCardErrorBoundary'
import { useToast } from '../ui/Toast'
import { LayoutPreview } from './LayoutPreview'
import { AttachedGraphView } from './attached/AttachedGraphView'
import { AttachedFlowView } from './attached/AttachedFlowView'
import { ThumbnailWall } from './window/ThumbnailWall'
import { LassoSelect } from './window/LassoSelect'
import { createWindowBatchRequest, runSequentialWindowBatch, summarizeWindowBatchProgress } from './window/windowBatchModel'
import { BatchProgressToast } from './window/BatchProgressToast'
import { BatchConfirmDialog } from './window/BatchConfirmDialog'
import { WindowModuleTour, WINDOW_MODULE_TOUR_STORAGE_KEY } from './window/WindowModuleTour'
import { useModuleTour } from './useModuleTour'
import { redactWindowTitle } from './window/windowTitleRedaction'
import { MisreportButton } from '../../views/monitor/MisreportButton'
import { SignalDiagnosticPanel } from '../../views/monitor/SignalDiagnosticPanel'
import { CardEdgeGraphBadge } from './CardEdgeGraphBadge'
import { MonitorPageHeader } from './MonitorPageHeader'
import { RightSlideDetailHost } from './RightSlideDetailHost'
import { SideDetailScaffold } from './SideDetailScaffold'
import { openWindowInGlobalTopology } from '../../utils/globalTopologyNavigation'
import { isInsidePanelPopout, navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { useT } from '../../hooks/useT'
import { motionAwareScrollBehavior } from '../../hooks/usePrefersReducedMotion'
import { getWindowExactTargetLease, windowInfoMatchesExactTarget } from '../../utils/windowExactTarget'
import i18n from '../../i18n'
import type { TranslationKey } from '../../i18n/keys'

import { ConfirmDialog } from '../ui/ConfirmDialog'
import { StatCard } from '../ui/StatCard'
import { ViewModeToggle } from '../ui/ViewModeToggle'
import { TruncatedText } from '../ui/TruncatedText'
import {
  WindowIcon,
  FolderIcon,
  GridIcon,
  ListIcon,
  SearchIcon,
  RefreshIcon,
  PlusIcon,
  CloseIcon,
  EyeIcon,
  TrashIcon,
  CopyIcon,
  ExternalLinkIcon,
  InfoIcon,
  KillIcon,
  PencilIcon,
  ChevronIcon,
  CheckIcon,
  CodeIcon,
  GlobeIcon,
  TerminalIcon,
  AlertIcon,
  ProcessIcon,
  AIIcon,
  MinimizeIcon,
  MaximizeIcon,
  LayoutIcon,
  DownloadIcon,
  GearIcon
} from '../icons'

const AI_TOOL_DISPLAY_NAMES: Record<AIToolType, string> = {
  'codex': 'Codex CLI',
  'claude-code': 'Claude Code',
  'gemini-cli': 'Gemini CLI',
  'antigravity': 'Antigravity',
  'cursor': 'Cursor',
  'opencode': 'OpenCode',
  'aider': 'Aider',
  'windsurf': 'Windsurf',
  'continue-dev': 'Continue',
  'cline': 'Cline',
  'other': 'AI Tool',
}

const EXACT_WINDOW_OPERATION_KINDS = new Set<string>(windowExactOperationSchema.options)
let sharedWindowHydrationInFlight: Promise<WindowInfo[]> | null = null
const sharedWindowResolutionInFlight = new Map<string, Promise<WindowTargetResolutionResult>>()

function getAIToolDisplayName(toolType: AIToolType): string {
  return AI_TOOL_DISPLAY_NAMES[toolType] ?? 'AI Tool'
}

function translateWindowText(
  locale: string,
  key: TranslationKey,
  values: Record<string, string | number> = {},
): string {
  return String(i18n.t(key, { lng: locale, ...values }))
}

function getWindowOperationText(
  locale: string,
  kind: WindowOperationKind,
  field: 'label' | 'description',
): string {
  return translateWindowText(locale, `monitor.window.operations.${kind}.${field}` as TranslationKey)
}

function toWindowSelectionGesture(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>, toggle = true): WindowSelectionGesture {
  return {
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    toggle
  }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tagName = target.tagName.toLowerCase()
  return target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select'
}

function formatWindowInjectionTarget(win: WindowInfo): string {
  return `HWND ${win.hwnd} / ${redactWindowTitle(win.title || win.processName)}`
}

function parseWindowRectInput(input: string): WindowInfo['rect'] | null {
  const parts = input.split(',').map(part => Number.parseInt(part.trim(), 10))
  if (parts.length !== 4 || parts.some(part => !Number.isFinite(part))) return null
  const [x, y, width, height] = parts
  if (width < 100 || height < 80) return null
  return { x, y, width, height }
}

function getWindowOperationIcon(kind: WindowOperationKind): React.ReactNode {
  const iconClass = kind === 'close' || kind === 'kill-process' ? 'text-error' : 'text-current'
  switch (kind) {
    case 'focus':
      return <EyeIcon size={14} className={iconClass} />
    case 'minimize':
      return <MinimizeIcon size={14} className={iconClass} />
    case 'maximize':
      return <MaximizeIcon size={14} className={iconClass} />
    case 'restore':
      return <RefreshIcon size={14} className={iconClass} />
    case 'move-resize':
      return <LayoutIcon size={14} className={iconClass} />
    case 'toggle-always-on-top':
      return <GearIcon size={14} className={iconClass} />
    case 'set-opacity':
      return <GearIcon size={14} className={iconClass} />
    case 'screenshot':
      return <DownloadIcon size={14} className={iconClass} />
    case 'copy-title':
      return <CopyIcon size={14} className={iconClass} />
    case 'jump-process':
      return <ProcessIcon size={14} className={iconClass} />
    case 'jump-port':
      return <GlobeIcon size={14} className={iconClass} />
    case 'jump-ai-task':
      return <AIIcon size={14} className={iconClass} />
    case 'open-working-dir':
      return <FolderIcon size={14} className={iconClass} />
    case 'open-project':
      return <ExternalLinkIcon size={14} className={iconClass} />
    case 'toggle-favorite':
      return <InfoIcon size={14} className={iconClass} />
    case 'set-title':
      return <PencilIcon size={14} className={iconClass} />
    case 'send-safe-keys':
      return <TerminalIcon size={14} className={iconClass} />
    case 'close':
      return <CloseIcon size={14} className={iconClass} />
    case 'kill-process':
      return <KillIcon size={14} className={iconClass} />
  }
}

interface WindowOperationContext {
  hasPort: boolean
  hasAITask: boolean
  hasProject: boolean
  isFavorite: boolean
}

interface WindowExactActionUiState {
  exactTargetAvailable: boolean
  exactActionUnavailableReason: string
}

interface WindowOperationPanelProps {
  windowInfo: WindowInfo
  context: WindowOperationContext
  compact?: boolean
  snapshotOnly?: boolean
  exactTargetAvailable?: boolean
  exactActionUnavailableReason?: string
  testId?: string
  operationTestIdPrefix?: string
  onRun: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
}

const WindowOperationPanel = memo(function WindowOperationPanel({
  windowInfo,
  context,
  compact = false,
  snapshotOnly = false,
  exactTargetAvailable = false,
  exactActionUnavailableReason,
  testId,
  operationTestIdPrefix = 'window-op',
  onRun
}: WindowOperationPanelProps) {
  const { t, locale } = useT()
  const canRun = useCallback((kind: WindowOperationKind): boolean => {
    if (kind === 'jump-port') return context.hasPort
    if (kind === 'jump-ai-task') return context.hasAITask
    if (kind === 'open-project') return context.hasProject
    return true
  }, [context.hasAITask, context.hasPort, context.hasProject])

  return (
    <div
      className={`grid gap-1 ${compact ? 'grid-cols-[repeat(auto-fit,minmax(6rem,1fr))]' : 'grid-cols-[repeat(auto-fit,minmax(7rem,1fr))]'}`}
      onClick={(event) => event.stopPropagation()}
      data-testid={testId ?? `window-operation-panel-${windowInfo.hwnd}`}
    >
      {WINDOW_OPERATION_CATALOG.map((operation) => {
        const relationAvailable = canRun(operation.kind)
        const exactTargetRequired = EXACT_WINDOW_OPERATION_KINDS.has(operation.kind)
          || (snapshotOnly && operation.kind !== 'copy-title')
        const exactTargetSatisfied = !exactTargetRequired || exactTargetAvailable
        const enabled = relationAvailable && exactTargetSatisfied
        const isFavorite = operation.kind === 'toggle-favorite' && context.isFavorite
        const description = getWindowOperationText(locale, operation.kind, 'description')
        const label = getWindowOperationText(locale, operation.kind, 'label')
        return (
          <button
            key={operation.kind}
            type="button"
            disabled={!enabled}
            title={enabled
              ? description
              : exactTargetRequired && !exactTargetSatisfied
                ? exactActionUnavailableReason ?? t('monitor.window.detail.target.exactActionUnavailable')
                : translateWindowText(locale, 'monitor.window.operations.missingRelation', { description })}
            data-testid={`${operationTestIdPrefix}-${operation.kind}`}
            data-exact-action-state={exactTargetRequired ? (exactTargetSatisfied ? 'available' : 'unavailable') : 'not-required'}
            onClick={() => enabled && onRun(operation.kind, windowInfo)}
            className={`
              flex items-center gap-2 min-w-0 px-2 py-1.5 text-xs font-medium text-left transition-all border-l-2 radius-sm
              ${operation.danger
                ? 'bg-error/10 text-error border-error/50 hover:bg-error hover:text-white'
                : isFavorite
                  ? 'bg-warning/15 text-warning border-warning/50 hover:bg-warning/25'
                  : 'bg-surface-800/60 text-text-secondary border-surface-600 hover:bg-surface-700 hover:text-text-primary hover:border-accent'
              }
              ${enabled ? '' : 'opacity-45 cursor-not-allowed hover:bg-surface-800/60'}
            `}
          >
            <span className="flex-shrink-0">{getWindowOperationIcon(operation.kind)}</span>
            <span className="truncate">{isFavorite ? t('monitor.window.operations.toggle-favorite.removeLabel') : label}</span>
          </button>
        )
      })}
    </div>
  )
})

type WindowDetailResolutionStatus = WindowTargetResolutionResult['status'] | 'resolving' | 'window-missing'
type WindowDetailTab = 'basic' | 'operations' | 'relationships'

interface WindowDetailContentProps {
  windowInfo: WindowInfo
  targetIdentity?: WindowExactTarget
  resolutionStatus: WindowDetailResolutionStatus
  resolutionRetryable: boolean
  operationContext: WindowOperationContext
  isTopmost: boolean | null
  isRefreshing: boolean
  panelRef: Ref<HTMLDivElement>
  onRetryResolution: () => void
  onRefresh: () => void
  onRunOperation: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
  onOpenGlobalTopology: () => void
  onClose: () => void
}

function getWindowResolutionMessage(status: WindowDetailResolutionStatus, t: ReturnType<typeof useT>['t']): string {
  switch (status) {
    case 'resolved': return t('monitor.window.detail.target.resolved')
    case 'resolving': return t('monitor.window.detail.target.resolving')
    case 'scanner-not-ready': return t('monitor.window.detail.target.scannerNotReady')
    case 'permission-denied': return t('monitor.window.detail.target.permissionDenied')
    case 'owner-exited': return t('monitor.window.detail.target.ownerExited')
    case 'window-missing': return t('monitor.window.detail.target.windowMissing')
    case 'pid-reused': return t('monitor.window.detail.target.pidReused')
    case 'timeout': return t('monitor.window.detail.target.timeout')
    case 'ambiguous': return t('monitor.window.detail.target.ambiguous')
  }
  return t('monitor.window.detail.target.scannerNotReady')
}

export const WindowDetailContent = memo(function WindowDetailContent({
  windowInfo,
  targetIdentity,
  resolutionStatus,
  resolutionRetryable,
  operationContext,
  isTopmost,
  isRefreshing,
  panelRef,
  onRetryResolution,
  onRefresh,
  onRunOperation,
  onOpenGlobalTopology,
  onClose
}: WindowDetailContentProps) {
  const { t } = useT()
  const [activeTab, setActiveTab] = useState<WindowDetailTab>('basic')
  const exactTargetAvailable = resolutionStatus === 'resolved' && targetIdentity !== undefined
  const snapshotOnly = resolutionStatus === 'window-missing' || resolutionStatus === 'pid-reused' || resolutionStatus === 'owner-exited'
  const resolutionMessage = getWindowResolutionMessage(resolutionStatus, t)
  const detachReason = snapshotOnly ? resolutionMessage : windowInfo.isSystemWindow ? t('monitor.window.detail.target.systemLocal') : undefined
  const tabs = [
    { key: 'basic', label: t('monitor.window.detail.sections.properties') },
    { key: 'operations', label: t('monitor.window.detail.sections.operations') },
    { key: 'relationships', label: t('monitor.window.detail.sections.topology') }
  ] as const

  const fields = [
    { key: 'title', label: t('monitor.window.detail.fields.title'), value: redactWindowTitle(windowInfo.title) },
    { key: 'process', label: t('monitor.window.detail.fields.process'), value: windowInfo.processName },
    { key: 'pid', label: 'PID', value: String(windowInfo.pid) },
    { key: 'hwnd', label: 'HWND', value: String(windowInfo.hwnd) },
    { key: 'class', label: t('monitor.window.detail.fields.className'), value: windowInfo.className },
    {
      key: 'rect',
      label: t('monitor.window.detail.fields.rect'),
      value: `${windowInfo.rect.x}, ${windowInfo.rect.y} · ${windowInfo.rect.width} × ${windowInfo.rect.height}`
    },
    { key: 'visible', label: t('monitor.window.detail.fields.visible'), value: snapshotOnly ? t('monitor.process.common.unavailable') : t(windowInfo.isVisible ? 'common.yes' : 'common.no') },
    { key: 'minimized', label: t('monitor.window.detail.fields.minimized'), value: snapshotOnly ? t('monitor.process.common.unavailable') : t(windowInfo.isMinimized ? 'common.yes' : 'common.no') },
    { key: 'system', label: t('monitor.window.detail.fields.system'), value: t(windowInfo.isSystemWindow ? 'common.yes' : 'common.no') },
    {
      key: 'topmost',
      label: t('monitor.window.detail.fields.topmost'),
      value: snapshotOnly || isTopmost === null
        ? t('monitor.process.common.unavailable')
        : t(isTopmost ? 'common.yes' : 'common.no')
    }
  ] as const

  return (
    <div
      ref={panelRef}
      data-testid="window-relationship-panel"
      data-graph-entry="window-detail-panel"
      data-graph-kind="attached"
      data-window-detail-active-tab={activeTab}
      data-window-exact-target-state={exactTargetAvailable ? 'resolved' : 'unresolved'}
      data-window-target-resolution-status={resolutionStatus}
      tabIndex={-1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setActiveTab('relationships')
      }}
      className="flex h-full min-h-0 flex-col bg-surface-950 outline-none"
    >
      <div
        data-testid="window-detail-content"
        data-window-detail-kind="canonical"
        data-window-detail-capabilities="identity,properties,operations,attachedGraph,attachedFlow,globalTopology"
        className="flex min-h-0 flex-1 flex-col"
      >
        <SideDetailScaffold
          header={<>
            <div className="flex min-w-0 flex-1 items-center gap-2 border-l-3 border-l-accent pl-2">
              <WindowIcon size={14} className="shrink-0 text-accent" />
              <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-accent" style={{ fontFamily: 'var(--font-display)' }}>
                {t('monitor.window.detail.title')}
              </span>
              <span className="min-w-0 flex-1 truncate text-[10px] text-text-muted">
                {redactWindowTitle(windowInfo.title || windowInfo.processName)} - HWND {windowInfo.hwnd}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="window-detail-global-topology-button"
                data-graph-entry="window-detail-global-topology"
                data-graph-kind="global"
                disabled={!exactTargetAvailable}
                title={exactTargetAvailable ? t('monitor.window.actions.viewGlobalTopology') : resolutionMessage}
                onClick={onOpenGlobalTopology}
                className="flex items-center gap-1 border border-surface-600 bg-surface-800 px-2 py-1 text-[10px] font-medium text-text-secondary transition-colors hover:bg-surface-700 hover:text-accent disabled:cursor-not-allowed disabled:opacity-45 radius-sm"
              >
                <GlobeIcon size={10} />
                {t('monitor.window.actions.globalTopology')}
              </button>
              <button
                type="button"
                data-testid="window-detail-refresh"
                title={t('common.refresh')}
                aria-label={t('common.refresh')}
                disabled={isRefreshing || snapshotOnly}
                onClick={onRefresh}
                className="btn-icon-sm text-text-muted hover:text-accent disabled:opacity-45"
              >
                <RefreshIcon size={14} className={isRefreshing ? 'animate-spin' : ''} />
              </button>
              <PanelDetachButton
                surface="window-detail"
                target={`hwnd:${windowInfo.hwnd}`}
                targetIdentity={targetIdentity}
                testId="window-detail-independent-window"
                disabled={Boolean(detachReason)}
                ariaLabel={snapshotOnly ? t('popout.identityRequired') : detachReason}
                title={detachReason}
                className="btn-icon-sm text-text-muted hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
              />
              <button
                type="button"
                data-testid="window-detail-close"
                aria-label={t('common.close')}
                title={t('common.close')}
                onClick={onClose}
                className="btn-icon-sm text-text-muted hover:text-text-primary"
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </>}
          tabs={tabs.map(tab => (
            <button
              key={tab.key}
              id={`window-detail-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-controls={`window-detail-panel-${tab.key}`}
              aria-selected={activeTab === tab.key}
              data-testid={`window-detail-tab-${tab.key}`}
              onClick={() => setActiveTab(tab.key)}
              className={`shrink-0 border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === tab.key
                  ? 'border-accent text-accent'
                  : 'border-transparent text-text-muted hover:text-text-primary'
              }`}
            >
              {tab.label}
            </button>
          ))}
          tabsAriaLabel={t('monitor.window.detail.title')}
          tabsRole="tablist"
          scrollClassName="p-4"
          scrollTestId="window-detail-scroll-body"
        >
          <div
            data-testid="window-detail-resolution-status"
            data-resolution-status={resolutionStatus}
            aria-live="polite"
            className={`mb-3 flex flex-wrap items-center justify-between gap-2 border-l-3 px-3 py-2 text-xs radius-sm ${
              exactTargetAvailable
                ? 'border-success bg-success/10 text-success'
                : 'border-warning bg-warning/10 text-warning'
            }`}
          >
            <span>{resolutionMessage}</span>
            {!exactTargetAvailable && resolutionRetryable && (
              <button
                type="button"
                data-testid="window-detail-resolution-retry"
                onClick={onRetryResolution}
                className="border border-warning/50 bg-surface-900 px-2 py-1 text-warning hover:bg-warning/15 radius-sm"
              >
                {t('monitor.window.detail.target.retry')}
              </button>
            )}
          </div>

          {activeTab === 'basic' && (
          <section
            id="window-detail-panel-basic"
            role="tabpanel"
            aria-labelledby="window-detail-tab-basic"
            data-testid="window-detail-properties"
            data-window-detail-section="properties"
          >
            <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-muted">
              {t('monitor.window.detail.sections.properties')}
            </h3>
            <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {fields.map(field => (
                <div key={field.key} data-testid={`window-detail-field-${field.key}`} className="min-w-0 border-l-2 border-surface-600 bg-surface-900/70 px-3 py-2 radius-sm">
                  <dt className="text-[10px] uppercase tracking-wide text-text-muted">{field.label}</dt>
                  <dd className="mt-1 break-words font-mono text-xs text-text-primary">{field.value}</dd>
                </div>
              ))}
            </dl>
          </section>
          )}

          {activeTab === 'operations' && (
          <section
            id="window-detail-panel-operations"
            role="tabpanel"
            aria-labelledby="window-detail-tab-operations"
            data-testid="window-detail-operations"
            data-window-detail-section="operations"
          >
            <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-muted">
              {t('monitor.window.detail.sections.operations')}
            </h3>
            <WindowOperationPanel
              windowInfo={windowInfo}
              context={operationContext}
              snapshotOnly={snapshotOnly}
              exactTargetAvailable={exactTargetAvailable}
              exactActionUnavailableReason={resolutionMessage}
              testId={`window-detail-operation-panel-${windowInfo.hwnd}`}
              operationTestIdPrefix="window-detail-op"
              onRun={onRunOperation}
            />
          </section>
          )}

          {activeTab === 'relationships' && (
          <section
            id="window-detail-panel-relationships"
            role="tabpanel"
            aria-labelledby="window-detail-tab-relationships"
            data-testid="window-detail-topology"
            data-window-detail-section="topology"
          >
            <h3 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-text-muted">
              {t('monitor.window.detail.sections.topology')}
            </h3>
            {exactTargetAvailable ? (
              <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
                <AttachedGraphView key={`window-graph-${windowInfo.hwnd}`} scope={{ kind: 'window', targetId: windowInfo.hwnd, depth: 2 }} minHeight={420} />
                <AttachedFlowView key={`window-flow-${windowInfo.hwnd}`} scope={{ kind: 'window', targetId: windowInfo.hwnd, depth: 2 }} />
              </div>
            ) : (
              <div data-testid="window-detail-topology-unavailable" className="border-l-2 border-warning bg-warning/10 px-3 py-2 text-xs text-warning radius-sm">
                {resolutionMessage}
              </div>
            )}
          </section>
          )}
        </SideDetailScaffold>
      </div>
    </div>
  )
})

// ============================================
// Process Group data structure for "group by process" view
// ============================================
interface ProcessGroupData {
  pid: number
  processName: string
  windows: WindowInfo[]
}

// ============================================
// Process Group Card - collapsible group header + child windows
// ============================================
interface ProcessGroupCardProps extends WindowExactActionUiState {
  group: ProcessGroupData
  isExpanded: boolean
  onToggleExpand: () => void
  selectedHwnd: number | null
  selectedWindows: Set<number>
  getOperationContext: (windowInfo: WindowInfo) => WindowOperationContext
  onSelectWindow: (hwnd: number) => void
  onFocusWindow: (hwnd: number) => void
  onToggleCheck: (hwnd: number, gesture?: WindowSelectionGesture) => void
  onRunOperation: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
  index: number
}

const ProcessGroupCard = memo(function ProcessGroupCard({
  group,
  isExpanded,
  onToggleExpand,
  selectedHwnd,
  selectedWindows,
  getOperationContext,
  onSelectWindow,
  onFocusWindow,
  onToggleCheck,
  onRunOperation,
  exactTargetAvailable,
  exactActionUnavailableReason,
  index
}: ProcessGroupCardProps) {
  const { t, locale } = useT()
  return (
    <div
      className="monitor-card relative overflow-hidden animate-card-stagger border-l-info"
      style={{ animationDelay: `${Math.min(index * 40, 240)}ms` }}
    >
      {/* Diagonal decoration */}
      <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />

      {/* Group Header */}
      <div
        onClick={onToggleExpand}
        className="w-full px-4 py-3 flex items-center justify-between hover:bg-surface-800/30 transition-colors cursor-pointer relative z-10"
      >
        <div className="flex items-center gap-3">
          <button
            onClick={(e) => {
              e.stopPropagation()
              onToggleExpand()
            }}
            className="p-1 hover:bg-surface-700/50 transition-colors radius-sm"
          >
            <ChevronIcon
              size={16}
              className={`text-text-muted transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
            />
          </button>

          <div
            className="w-10 h-10 bg-info/20 flex items-center justify-center border-l-3 border-info radius-sm"
          >
            <ProcessIcon size={20} className="text-info" />
          </div>

          <div>
            <span className="text-sm font-semibold text-text-primary">{group.processName}</span>
            <div className="flex items-center gap-2 mt-0.5">
              <span
                className="text-xs text-text-muted bg-surface-800 px-2 py-0.5 border-l-2 border-info radius-sm"
              >
                PID: {group.pid}
              </span>
              <span
                className="text-xs text-text-muted bg-surface-800 px-2 py-0.5 border-l-2 border-surface-600 radius-sm"
              >
                {translateWindowText(locale, 'monitor.window.count.windows', { count: group.windows.length })}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Child Windows */}
      {isExpanded && group.windows.length > 0 && (
        <div className="px-4 pb-3 space-y-1">
          {group.windows.map((w) => {
            const typeInfo = getWindowTypeInfo(w.processName)
            const isSelected = selectedHwnd === w.hwnd
            const isChecked = selectedWindows.has(w.hwnd)

            return (
              <div
                key={w.hwnd}
                data-window-selection-hwnd={w.hwnd}
                onClick={() => onSelectWindow(w.hwnd)}
                onDoubleClick={() => onFocusWindow(w.hwnd)}
                className={`
                  group flex items-center gap-3 p-2.5 cursor-pointer
                  border-l-2 transition-all duration-200
                  ${isSelected
                    ? 'bg-surface-800 border-l-accent'
                    : 'border-surface-600 hover:bg-surface-800/50 hover:border-l-surface-500'
                  }
                 radius-sm`}
              >
                {/* Checkbox */}
                <div onClick={(e) => e.stopPropagation()}>
                  <div
                    onClick={(event) => onToggleCheck(w.hwnd, toWindowSelectionGesture(event))}
                    className={`
                      w-4 h-4 flex items-center justify-center border-2 transition-all cursor-pointer
                      ${isChecked
                        ? 'bg-accent border-accent'
                        : 'border-surface-500 hover:border-accent'
                      }
                     radius-sm`}
                  >
                    {isChecked && <CheckIcon size={10} className="text-white" />}
                  </div>
                </div>

                {/* Status */}
                <span
                  className={`w-2 h-2 flex-shrink-0 ${
                    w.isMinimized ? 'bg-warning' : 'bg-success'
                  } radius-sm`}
                />

                {/* Icon */}
                <div className={`w-7 h-7 bg-surface-700 flex items-center justify-center border-l-2 ${typeInfo.borderColor} radius-sm`}>
                  {typeInfo.icon}
                </div>

                {/* Title */}
                <div className="flex-1 min-w-0">
                  <TruncatedText
                    text={w.title}
                    className="text-xs text-text-secondary"
                    maxChars={40}
                    enableMarquee
                  />
                </div>

                {/* Size */}
                <span className="text-xs text-text-tertiary font-mono flex-shrink-0">
                  {w.rect?.width ?? 0}x{w.rect?.height ?? 0}
                </span>

                {w.isMinimized && (
                  <span className="status-badge bg-warning/10 text-warning text-xs flex-shrink-0">
                    {t('monitor.window.state.minimized')}
                  </span>
                )}

                {w.isSystemWindow && (
                  <span className="status-badge bg-surface-600 text-text-muted text-xs flex-shrink-0">
                    {t('monitor.window.state.system')}
                  </span>
                )}

                {/* Focus button */}
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onFocusWindow(w.hwnd)
                  }}
                  className="btn-icon-sm opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                  title={t('monitor.window.actions.focusWindow')}
                >
                  <EyeIcon size={14} />
                </button>
                {isSelected && (
                  <div className="basis-full pt-2 pl-14">
                    <WindowOperationPanel
                      windowInfo={w}
                      context={getOperationContext(w)}
                      compact
                      exactTargetAvailable={exactTargetAvailable}
                      exactActionUnavailableReason={exactActionUnavailableReason}
                      onRun={onRunOperation}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})

// ============================================
// Window Type Icon Mapping
// ============================================
const getWindowTypeInfo = (processName: string): { icon: React.ReactNode; borderColor: string } => {
  const name = processName.toLowerCase()
  if (name.includes('code') || name.includes('ide')) {
    return { icon: <CodeIcon size={20} className="text-info" />, borderColor: 'border-info' }
  }
  if (name.includes('chrome') || name.includes('firefox') || name.includes('edge')) {
    return { icon: <GlobeIcon size={20} className="text-gold" />, borderColor: 'border-gold' }
  }
  if (name.includes('terminal') || name.includes('cmd') || name.includes('powershell')) {
    return { icon: <TerminalIcon size={20} className="text-success" />, borderColor: 'border-success' }
  }
  if (name.includes('explorer')) {
    return { icon: <FolderIcon size={20} className="text-warning" />, borderColor: 'border-warning' }
  }
  return { icon: <WindowIcon size={20} className="text-text-secondary" />, borderColor: 'border-surface-600' }
}

// ============================================
// Window Card - Cards View (Soviet Style)
// ============================================
interface WindowCardProps extends WindowExactActionUiState {
  window: WindowInfo
  graphAriaLabel: string
  isSelected: boolean
  isChecked: boolean
  isTopmost: boolean
  operationContext: WindowOperationContext
  onSelect: () => void
  onShowGraph: () => void
  onFocus: () => void
  onToggleCheck: (gesture?: WindowSelectionGesture) => void
  onRunOperation: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
  index: number
}

const WindowCard = memo(function WindowCard({
  window,
  graphAriaLabel,
  isSelected,
  isChecked,
  isTopmost,
  operationContext,
  onSelect,
  onShowGraph,
  onFocus,
  onToggleCheck,
  onRunOperation,
  exactTargetAvailable,
  exactActionUnavailableReason,
  index
}: WindowCardProps) {
  const { t } = useT()
  const [isHovered, setIsHovered] = useState(false)
  const typeInfo = getWindowTypeInfo(window.processName)

  return (
    <div
      data-testid={`window-card-${window.hwnd}`}
      data-window-instance-key={`${window.processName}:${window.pid}:${window.hwnd}`}
      data-window-selection-hwnd={window.hwnd}
      data-window-topmost={String(isTopmost)}
      onClick={onSelect}
      onDoubleClick={onFocus}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`
        monitor-card group relative p-4 pr-14 cursor-pointer animate-card-stagger
        ${isSelected
          ? 'ring-1 ring-accent/50 border-l-accent'
          : ''
        }
      `}
      style={{ animationDelay: `${Math.min(index * 30, 240)}ms`, minHeight: '88px' }}
    >
      {/* Diagonal decoration */}
      <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none radius-sm" />
      <CardEdgeGraphBadge
        testId={`window-card-graph-badge-${window.hwnd}`}
        graphEntry="window-card-attached-topology"
        scopeKind="window"
        targetId={window.hwnd}
        ariaLabel={graphAriaLabel}
        onClick={onShowGraph}
      />

      {/* Checkbox */}
      <div
        className="absolute top-3 left-3 z-10"
        data-testid={`window-card-checkbox-${window.hwnd}`}
        onClick={(e) => {
          e.stopPropagation()
          onToggleCheck(toWindowSelectionGesture(e))
        }}
      >
        <div
          className={`
            w-5 h-5 flex items-center justify-center border-2 transition-all cursor-pointer
            ${isChecked
              ? 'bg-accent border-accent'
              : 'border-surface-500 hover:border-accent'
            }
           radius-sm`}
        >
          {isChecked && <CheckIcon size={12} className="text-white" />}
        </div>
      </div>

      <div className="flex items-start gap-4 ml-6">
        {/* Icon */}
        <div
          className={`flex-shrink-0 w-12 h-12 bg-surface-700 flex items-center justify-center border-l-3 ${typeInfo.borderColor} radius-sm`}
        >
          {typeInfo.icon}
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span
              className={`w-2 h-2 flex-shrink-0 ${
                window.isMinimized ? 'bg-warning' : 'bg-success'
              } radius-sm`}
            />
            <TruncatedText
              text={redactWindowTitle(window.title)}
              className="text-sm font-semibold text-text-primary"
              maxChars={40}
              enableMarquee
              testId="window-title-cell"
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted min-w-0">
            <span
              data-window-field="processName"
              className="font-mono bg-surface-800 px-2 py-0.5 border-l-2 border-surface-600 radius-sm min-w-0 truncate"
            >
              {window.processName}
            </span>
            <span data-window-field="pid" className="text-text-tertiary font-mono whitespace-nowrap">PID: {window.pid}</span>
            <span data-window-field="hwnd" className="text-text-tertiary font-mono whitespace-nowrap">HWND: {window.hwnd}</span>
          </div>

          {/* Size Info */}
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <span
              className="text-xs text-text-tertiary font-mono bg-surface-800/50 px-2 py-0.5 border-l-2 border-surface-600 radius-sm"
            >
              {window.rect?.width ?? 0} × {window.rect?.height ?? 0}
            </span>
            {window.isMinimized && (
              <span className="status-badge bg-warning/20 text-warning border-warning/30">
                {t('monitor.window.state.minimized')}
              </span>
            )}
            {window.isSystemWindow && (
              <span className="status-badge bg-surface-600/50 text-text-muted border-surface-500/30">
                {t('monitor.window.state.systemWindow')}
              </span>
            )}
            <span
              data-testid={`window-card-topmost-${window.hwnd}`}
              data-window-field="alwaysOnTop"
              data-window-topmost={String(isTopmost)}
              className={`status-badge ${isTopmost ? 'bg-warning/20 text-warning border-warning/30' : 'bg-surface-600/40 text-text-muted border-surface-500/30'}`}
            >
              {isTopmost ? t('monitor.window.state.topmost') : t('monitor.window.state.notTopmost')}
            </span>
          </div>
        </div>

        {/* Actions */}
        <div className={`
          flex items-center gap-1 transition-all duration-200
          ${isHovered ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-2'}
        `}>
          <button
            onClick={(e) => {
              e.stopPropagation()
              onFocus()
            }}
            className="btn-icon-sm bg-accent/20 text-accent hover:bg-accent hover:text-white"
            title={t('monitor.window.actions.focusWindow')}
          >
            <EyeIcon size={16} />
          </button>
        </div>
      </div>

      {isSelected && (
        <div className="mt-4 relative z-10">
          <WindowOperationPanel
            windowInfo={window}
            context={operationContext}
            exactTargetAvailable={exactTargetAvailable}
            exactActionUnavailableReason={exactActionUnavailableReason}
            onRun={onRunOperation}
          />
        </div>
      )}
    </div>
  )
})

// ============================================
// Window Item - List View (Soviet Style)
// ============================================
interface WindowItemProps extends WindowExactActionUiState {
  window: WindowInfo
  isSelected: boolean
  isChecked: boolean
  isTopmost: boolean
  operationContext: WindowOperationContext
  onSelect: () => void
  onFocus: () => void
  onToggleCheck: (gesture?: WindowSelectionGesture) => void
  onRunOperation: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
  index: number
}

const WindowItem = memo(function WindowItem({
  window,
  isSelected,
  isChecked,
  isTopmost,
  operationContext,
  onSelect,
  onFocus,
  onToggleCheck,
  onRunOperation,
  exactTargetAvailable,
  exactActionUnavailableReason,
  index
}: WindowItemProps) {
  const { t } = useT()
  const typeInfo = getWindowTypeInfo(window.processName)

  return (
    <div
      data-testid={`window-list-row-${window.hwnd}`}
      data-window-instance-key={`${window.processName}:${window.pid}:${window.hwnd}`}
      data-window-selection-hwnd={window.hwnd}
      data-window-topmost={String(isTopmost)}
      onClick={onSelect}
      onDoubleClick={onFocus}
      className={`
        group flex items-center gap-3 p-3 cursor-pointer
        border-l-3 transition-all duration-200 animate-card-stagger
        ${isSelected
          ? 'bg-surface-800 border-l-accent'
          : 'border-transparent hover:bg-surface-800/50 hover:border-l-surface-600'
        }
      `}
      style={{ borderRadius: '2px', animationDelay: `${Math.min(index * 20, 240)}ms` }}
    >
      {/* Checkbox */}
      <div data-testid={`window-list-checkbox-${window.hwnd}`} onClick={(e) => e.stopPropagation()}>
        <div
          onClick={(event) => onToggleCheck(toWindowSelectionGesture(event))}
          className={`
            w-4 h-4 flex items-center justify-center border-2 transition-all cursor-pointer
            ${isChecked
              ? 'bg-accent border-accent'
              : 'border-surface-500 hover:border-accent'
            }
           radius-sm`}
        >
          {isChecked && <CheckIcon size={10} className="text-white" />}
        </div>
      </div>

      {/* Status */}
      <span
        className={`w-2 h-2 flex-shrink-0 ${
          window.isMinimized ? 'bg-warning' : 'bg-success'
        } radius-sm`}
      />

      {/* Icon */}
      <div className={`w-8 h-8 bg-surface-700 flex items-center justify-center border-l-2 ${typeInfo.borderColor} radius-sm`}>
        {typeInfo.icon}
      </div>

      {/* Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <TruncatedText
            text={redactWindowTitle(window.title)}
            className="text-sm font-medium text-text-primary"
            maxChars={40}
            enableMarquee
          />
        </div>
        <div className="flex items-center gap-2 mt-0.5">
          <span data-window-field="processName" className="text-xs text-text-muted">{window.processName}</span>
          <span data-window-field="pid" className="text-xs text-text-tertiary font-mono">PID: {window.pid}</span>
          <span data-window-field="hwnd" className="text-xs text-text-tertiary font-mono">HWND: {window.hwnd}</span>
        </div>
      </div>

      {/* Size & Status */}
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-xs text-text-tertiary font-mono">
          {window.rect?.width ?? 0}×{window.rect?.height ?? 0}
        </span>
        {window.isMinimized && (
          <span className="status-badge bg-warning/10 text-warning text-xs">
            {t('monitor.window.state.minimized')}
          </span>
        )}
        {window.isSystemWindow && (
          <span className="status-badge bg-surface-600/50 text-text-muted text-xs">
            {t('monitor.window.state.system')}
          </span>
        )}
        <span
          data-testid={`window-list-topmost-${window.hwnd}`}
          data-window-field="alwaysOnTop"
          data-window-topmost={String(isTopmost)}
          className={`status-badge text-xs ${isTopmost ? 'bg-warning/20 text-warning border-warning/30' : 'bg-surface-600/40 text-text-muted border-surface-500/30'}`}
        >
          {isTopmost ? t('monitor.window.state.topmost') : t('monitor.window.state.notTopmost')}
        </span>
      </div>

      {/* Focus Button */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          onFocus()
        }}
        className="btn-icon-sm opacity-0 group-hover:opacity-100 transition-opacity"
        title={t('monitor.window.actions.focusWindow')}
      >
        <EyeIcon size={16} />
      </button>

      {isSelected && (
        <div className="basis-full pt-2">
          <WindowOperationPanel
            windowInfo={window}
            context={operationContext}
            compact
            exactTargetAvailable={exactTargetAvailable}
            exactActionUnavailableReason={exactActionUnavailableReason}
            onRun={onRunOperation}
          />
        </div>
      )}
    </div>
  )
})

// ============================================
// Window Group Card (Soviet Style)
// ============================================
interface WindowGroupCardProps {
  group: WindowGroup
  isSelected: boolean
  onSelect: () => void
  onFocusGroup: () => void
  onMinimizeGroup: () => void
  onCloseGroup: () => void
  onRename: (newName: string) => unknown
  onRemove: () => void
  index: number
}

const WindowGroupCard = memo(function WindowGroupCard({
  group,
  isSelected,
  onSelect,
  onFocusGroup,
  onMinimizeGroup,
  onCloseGroup,
  onRename,
  onRemove,
  index
}: WindowGroupCardProps) {
  const { t, locale } = useT()
  const [isExpanded, setIsExpanded] = useState(true)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState(group.name)

  useEffect(() => {
    if (!isRenaming) setRenameDraft(group.name)
  }, [group.name, isRenaming])

  return (
    <>
      <div
        className={`
          monitor-card relative overflow-hidden animate-card-stagger
          ${isSelected ? 'ring-1 ring-accent/50 border-l-accent' : 'border-l-purple-500'}
        `}
        style={{ animationDelay: `${Math.min(index * 50, 240)}ms` }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />

        {/* Header */}
        <div
          onClick={onSelect}
          className="w-full px-4 py-3 flex items-center justify-between hover:bg-surface-800/30 transition-colors cursor-pointer relative z-10"
        >
          <div className="flex items-center gap-3">
            <button
              onClick={(e) => {
                e.stopPropagation()
                setIsExpanded(!isExpanded)
              }}
              className="p-1 hover:bg-surface-700/50 transition-colors radius-sm"
            >
              <ChevronIcon
                size={16}
                className={`text-text-muted transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
              />
            </button>

            <div
              className="w-10 h-10 bg-purple-500/20 flex items-center justify-center border-l-3 border-purple-500 radius-sm"
            >
              <FolderIcon size={20} className="text-purple-400" />
            </div>

            <div className="min-w-0">
              {isRenaming ? (
                <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  <input
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    className="w-40 px-2 py-1 bg-surface-800 border border-surface-600 text-sm text-text-primary focus:outline-none focus:border-accent radius-sm"
                    autoFocus
                  />
                  <button
                    className="btn-icon-sm bg-success/10 text-success hover:bg-success hover:text-white"
                    title={t('monitor.window.groups.saveName')}
                    onClick={(e) => {
                      e.stopPropagation()
                      const nextName = renameDraft.trim()
                      if (nextName && nextName !== group.name) onRename(nextName)
                      setIsRenaming(false)
                    }}
                  >
                    <CheckIcon size={14} />
                  </button>
                  <button
                    className="btn-icon-sm bg-surface-700 text-text-muted hover:bg-surface-600"
                    title={t('monitor.window.groups.cancelRename')}
                    onClick={(e) => {
                      e.stopPropagation()
                      setRenameDraft(group.name)
                      setIsRenaming(false)
                    }}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              ) : (
                <span className="text-sm font-semibold text-text-primary">{group.name}</span>
              )}
              <div className="flex items-center gap-2 mt-0.5">
                <span
                  className="text-xs text-text-muted bg-surface-800 px-2 py-0.5 border-l-2 border-purple-500 radius-sm"
                >
                  {translateWindowText(locale, 'monitor.window.count.windows', { count: group.windows.length })}
                </span>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className={`
            flex items-center gap-2 transition-all duration-200
            ${isHovered ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-2'}
          `}>
            <button
              onClick={(e) => {
                e.stopPropagation()
                onFocusGroup()
              }}
              className="btn-icon-sm bg-accent/20 text-accent hover:bg-accent hover:text-white"
              title={t('monitor.window.groups.focusAll')}
            >
              <GridIcon size={16} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                onMinimizeGroup()
              }}
              className="btn-icon-sm bg-warning/10 text-warning/70 hover:bg-warning hover:text-white"
              title={t('monitor.window.groups.minimizeAll')}
            >
              <WindowIcon size={16} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                onCloseGroup()
              }}
              className="btn-icon-sm bg-orange-500/10 text-orange-400/70 hover:bg-orange-500 hover:text-white"
              title={t('monitor.window.groups.closeAll')}
            >
              <CloseIcon size={16} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                setRenameDraft(group.name)
                setIsRenaming(true)
              }}
              className="btn-icon-sm bg-info/10 text-info/70 hover:bg-info hover:text-white"
              title={t('monitor.window.groups.rename')}
            >
              <GearIcon size={16} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation()
                setShowDeleteConfirm(true)
              }}
              className="btn-icon-sm bg-error/10 text-error/70 hover:bg-error hover:text-white"
              title={t('monitor.window.groups.delete')}
            >
              <TrashIcon size={16} />
            </button>
          </div>
        </div>

        {/* Windows List */}
        {isExpanded && group.windows.length > 0 && (
          <div className="px-4 pb-4 space-y-1.5">
            {group.windows.map((window) => (
              <div
                key={window.hwnd}
                className="flex items-center gap-2 p-2 bg-surface-800/30 hover:bg-surface-800/50 transition-colors border-l-2 border-surface-600 radius-sm"
              >
                <span className="w-1.5 h-1.5 bg-success radius-sm" />
                <TruncatedText
                  text={redactWindowTitle(window.title)}
                  className="text-xs text-text-secondary flex-1"
                  maxChars={40}
                  enableMarquee
                />
                <span className="text-xs text-text-muted font-mono">
                  {window.processName}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title={t('monitor.window.groups.delete')}
        message={translateWindowText(locale, 'monitor.window.groups.deleteConfirm', { name: group.name })}
        confirmText={t('common.delete')}
        variant="danger"
        onConfirm={() => {
          setShowDeleteConfirm(false)
          onRemove()
        }}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </>
  )
})

// ============================================
// Layout Card (Soviet Style)
// ============================================
interface LayoutCardProps {
  layout: WindowLayout
  onRestore: () => void
  onRemove: () => void
  index: number
  showPreview?: boolean
}

const LayoutCard = memo(function LayoutCard({ layout, onRestore, onRemove, index, showPreview = true }: LayoutCardProps) {
  const { t, locale } = useT()
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isHovered, setIsHovered] = useState(false)

  return (
    <>
      <div
        className="monitor-card group p-4 border-l-cyan-500 animate-card-stagger"
        style={{ animationDelay: `${Math.min(index * 50, 240)}ms` }}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none radius-sm" />

        <div className="flex items-start justify-between relative z-10">
          <div className="flex items-start gap-3">
            <div
              className="w-12 h-12 bg-cyan-500/20 flex items-center justify-center border-l-3 border-cyan-500 radius-sm"
            >
              <GridIcon size={24} className="text-cyan-400" />
            </div>
            <div>
              <h4 className="text-sm font-semibold text-text-primary">{layout.name}</h4>
              {layout.description && (
                <p className="text-xs text-text-muted mt-0.5 max-w-xs">{layout.description}</p>
              )}
              <div className="flex items-center gap-2 mt-2">
                <span
                  className="text-xs bg-surface-800 text-text-tertiary px-2 py-0.5 border-l-2 border-cyan-500 radius-sm"
                >
                  {translateWindowText(locale, 'monitor.window.count.groups', { count: layout.groups.length })}
                </span>
                <span className="text-xs text-text-muted">
                  {translateWindowText(locale, 'monitor.window.layouts.createdAt', {
                    date: new Date(layout.createdAt).toLocaleDateString(locale),
                  })}
                </span>
              </div>
            </div>
          </div>

          {/* Layout preview thumbnail */}
          {showPreview && layout.groups.length > 0 && (
            <LayoutPreview
              windows={layout.groups.flatMap(g =>
                g.windows.map(w => ({
                  title: w.titlePattern,
                  processName: w.processName,
                  rect: w.rect
                }))
              )}
            />
          )}

          {/* Actions */}
          <div className={`
            flex items-center gap-2 transition-all duration-200
            ${isHovered ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-2'}
          `}>
            <button
              onClick={onRestore}
              className="px-3 py-1.5 text-xs font-medium bg-success/20 text-success hover:bg-success hover:text-white transition-all duration-200 radius-sm"
            >
              {t('monitor.window.layouts.restore')}
            </button>
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="btn-icon-sm bg-error/10 text-error/70 hover:bg-error hover:text-white"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title={t('monitor.window.layouts.delete')}
        message={translateWindowText(locale, 'monitor.window.layouts.deleteConfirm', { name: layout.name })}
        confirmText={t('common.delete')}
        variant="danger"
        onConfirm={() => {
          setShowDeleteConfirm(false)
          onRemove()
        }}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </>
  )
})

// ============================================
// Empty State (Soviet Style)
// ============================================
const EmptyState = memo(function EmptyState({
  icon,
  title,
  description
}: {
  icon: React.ReactNode
  title: string
  description: string
}) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center relative">
      {/* Diagonal decoration */}
      <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />

      <div
        className="w-20 h-20 bg-surface-800 flex items-center justify-center mb-4 border-l-3 border-surface-600 radius-md"
      >
        {icon}
      </div>
      <p
        className="text-text-secondary font-bold uppercase tracking-wider"
        style={{ fontFamily: 'var(--font-display)', fontSize: '14px' }}
      >
        {title}
      </p>
      <p className="text-xs text-text-muted mt-1">{description}</p>
    </div>
  )
})

// ============================================
// AI Window Card - Pinned section for AI tools
// ============================================
interface AIWindowCardProps extends WindowExactActionUiState {
  window: WindowInfo
  graphAriaLabel: string
  task?: AITask
  displayName: string
  monitorState: AIMonitorState
  isSelected: boolean
  isChecked: boolean
  operationContext: WindowOperationContext
  onSelect: () => void
  onShowGraph: () => void
  onFocus: () => void
  onToggleCheck: (gesture?: WindowSelectionGesture) => void
  onRename: (newName: string) => void
  onMinimize: () => void
  onMaximize: () => void
  onRestore: () => void
  onClose: () => void
  onSetTopmost?: (hwnd: number, topmost: boolean) => void
  onSetOpacity?: (hwnd: number, opacity: number) => void
  onRunOperation: (kind: WindowOperationKind, windowInfo: WindowInfo) => void
  index: number
}

const AIWindowCard = memo(function AIWindowCard({
  window: win,
  graphAriaLabel,
  task,
  displayName,
  monitorState,
  isSelected,
  isChecked,
  operationContext,
  onSelect,
  onShowGraph,
  onFocus,
  onToggleCheck,
  onRename,
  onMinimize,
  onMaximize,
  onRestore,
  onClose,
  onSetTopmost,
  onSetOpacity,
  onRunOperation,
  exactTargetAvailable,
  exactActionUnavailableReason,
  index
}: AIWindowCardProps) {
  const { t, locale } = useT()
  const [isHovered, setIsHovered] = useState(false)
  const [isTopmost, setIsTopmost] = useState(false)
  const [opacity, setOpacity] = useState(100)
  const [showOpacitySlider, setShowOpacitySlider] = useState(false)

  const stateInfo = AI_MONITOR_STATE_INFO[monitorState] || AI_MONITOR_STATE_INFO.idle
  const stateColorMap: Record<string, string> = {
    gray: 'bg-gray-500',
    blue: 'bg-blue-500',
    green: 'bg-green-500',
    orange: 'bg-orange-500',
    yellow: 'bg-yellow-500',
    red: 'bg-red-500',
  }
  const dotColor = stateColorMap[stateInfo.color] || 'bg-gray-500'

  const { aliases } = useAliasStore()
  const hasAlias = aliases.some(a => a.alias === displayName && !a.autoGenerated)

  const avgCpu = task?.metrics.cpuHistory.length
    ? (task.metrics.cpuHistory.reduce((a, b) => a + b, 0) / task.metrics.cpuHistory.length)
    : 0
  const feedbackKind = monitorState === 'idle' ? 'false-idle' : 'false-thinking'
  const feedbackExpectedState = monitorState === 'idle' ? 'running' : 'idle'

  const handleTopmostToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !isTopmost
    setIsTopmost(next)
    onSetTopmost?.(win.hwnd, next)
  }, [isTopmost, onSetTopmost, win.hwnd])

  const handleOpacityChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value)
    setOpacity(val)
    onSetOpacity?.(win.hwnd, val)
  }, [onSetOpacity, win.hwnd])

  return (
    <div
      data-testid={`window-card-${win.hwnd}`}
      data-window-selection-hwnd={win.hwnd}
      onClick={onSelect}
      onDoubleClick={onFocus}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => { setIsHovered(false); setShowOpacitySlider(false) }}
      className={`
        monitor-card group relative p-4 pr-14 cursor-pointer animate-card-stagger
        border-l-3
        ${isSelected
          ? 'ring-1 ring-accent/50 border-l-accent'
          : 'border-l-blue-500'
        }
      `}
      style={{ animationDelay: `${Math.min(index * 30, 240)}ms` }}
    >
      <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none radius-sm" />
      <CardEdgeGraphBadge
        testId={`window-card-graph-badge-${win.hwnd}`}
        graphEntry="window-card-attached-topology"
        scopeKind="window"
        targetId={win.hwnd}
        ariaLabel={graphAriaLabel}
        onClick={onShowGraph}
      />

      <div
        className="absolute left-3 top-3 z-10"
        data-testid={`window-card-checkbox-${win.hwnd}`}
        onClick={(event) => {
          event.stopPropagation()
          onToggleCheck(toWindowSelectionGesture(event))
        }}
      >
        <div
          className={`flex h-5 w-5 cursor-pointer items-center justify-center border-2 transition-all radius-sm ${
            isChecked ? 'bg-accent border-accent' : 'border-surface-500 bg-surface-950/80 hover:border-accent'
          }`}
        >
          {isChecked && <CheckIcon size={12} className="text-white" />}
        </div>
      </div>

      <div
        className="relative z-10 ml-6 flex items-start gap-4"
        data-testid={`window-card-content-${win.hwnd}`}
      >
        {/* AI Icon with status indicator */}
        <div className="relative flex-shrink-0">
          <div
            className="w-12 h-12 bg-blue-500/20 flex items-center justify-center border-l-3 border-blue-500 radius-sm"
          >
            <AIIcon size={20} className="text-blue-400" />
          </div>
          <span
            className={`absolute -bottom-1 -right-1 h-3 w-3 ${dotColor} border-2 border-surface-900`}
            style={{ borderRadius: '50%' }}
          />
        </div>

        {/* Info */}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1 min-w-0">
            {/* Inline alias badge with edit */}
            <AIWindowAliasBadge
              displayName={displayName}
              hasAlias={hasAlias}
              task={task}
              hwnd={win.hwnd}
              workingDir={task?.projectId}
              windowTitle={redactWindowTitle(win.title)}
              onRename={onRename}
            />

            {/* AI badge */}
            <span className="text-xs px-1.5 py-0.5 bg-blue-500/20 text-blue-400 font-medium radius-sm flex-shrink-0">
              AI
            </span>

            {/* Monitor state badge */}
            <span
              className="text-xs px-1.5 py-0.5 font-medium flex-shrink-0 whitespace-nowrap"
              style={{
                borderRadius: '2px',
                color: `var(--color-${stateInfo.color === 'gray' ? 'text-muted' : stateInfo.color === 'green' ? 'success' : stateInfo.color === 'red' ? 'error' : stateInfo.color === 'orange' ? 'warning' : stateInfo.color === 'yellow' ? 'warning' : 'info'}, currentColor)`,
                backgroundColor: `${stateColorMap[stateInfo.color]?.replace('bg-', 'rgba(') || 'rgba(128,128,128,'}0.15)`
              }}
            >
              {translateWindowText(
                locale,
                `monitor.window.aiState.${monitorState}` as TranslationKey,
              )}
            </span>
            {task && (
              <MisreportButton
                instanceId={task.id}
                kind={feedbackKind}
                expectedTaskState={feedbackExpectedState}
              />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted min-w-0">
            <span className="font-mono bg-surface-800 px-2 py-0.5 border-l-2 border-blue-500 radius-sm min-w-0 truncate">
              {win.processName}
            </span>
            <span className="text-text-tertiary font-mono whitespace-nowrap">PID: {win.pid}</span>
            {task && (
              <span className="text-text-tertiary font-mono whitespace-nowrap">CPU: {avgCpu.toFixed(1)}%</span>
            )}
          </div>

          {/* Window title */}
          <div className="mt-1">
            <TruncatedText
              text={redactWindowTitle(win.title)}
              className="text-xs text-text-tertiary"
              maxChars={40}
              enableMarquee
            />
          </div>

          {/* Opacity slider (shown on demand) */}
          {showOpacitySlider && (
            <div
              className="flex items-center gap-2 mt-2"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-[10px] text-text-muted w-10 flex-shrink-0">{t('monitor.window.opacity.label')}</span>
              <input
                type="range"
                min={20}
                max={100}
                step={5}
                value={opacity}
                onChange={handleOpacityChange}
                className="flex-1 h-1 accent-blue-400"
                title={translateWindowText(locale, 'monitor.window.opacity.value', { opacity })}
              />
              <span className="text-[10px] font-mono text-text-muted w-8 text-right">{opacity}%</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className={`
          flex flex-col items-end gap-1 transition-all duration-200 flex-shrink-0
          ${isHovered ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-2'}
        `}>
          <div className="flex items-center gap-1">
            <button
              onClick={(e) => { e.stopPropagation(); onFocus() }}
              className="btn-icon-sm bg-accent/20 text-accent hover:bg-accent hover:text-white"
              title={t('monitor.window.actions.focus')}
            >
              <EyeIcon size={14} />
            </button>
            <button
              onClick={handleTopmostToggle}
              className={`btn-icon-sm transition-colors ${isTopmost ? 'bg-warning/30 text-warning' : 'bg-surface-700 text-text-muted hover:text-warning'}`}
              title={isTopmost ? t('monitor.window.actions.unpin') : t('monitor.window.actions.pin')}
            >
              <LayoutIcon size={14} />
            </button>
            <button
              onClick={(e) => { e.stopPropagation(); setShowOpacitySlider(v => !v) }}
              className={`btn-icon-sm transition-colors ${showOpacitySlider ? 'bg-info/30 text-info' : 'bg-surface-700 text-text-muted hover:text-info'}`}
              title={t('monitor.window.opacity.adjust')}
            >
              <GearIcon size={14} />
            </button>
          </div>
          <div className="flex items-center gap-1">
            {win.isMinimized ? (
              <button
                onClick={(e) => { e.stopPropagation(); onRestore() }}
                className="btn-icon-sm bg-success/10 text-success/70 hover:bg-success hover:text-white"
                title={t('monitor.window.actions.restore')}
              >
                <MaximizeIcon size={14} />
              </button>
            ) : (
              <>
                <button
                  onClick={(e) => { e.stopPropagation(); onMinimize() }}
                  className="btn-icon-sm bg-warning/10 text-warning/70 hover:bg-warning hover:text-white"
                  title={t('monitor.window.actions.minimize')}
                >
                  <MinimizeIcon size={14} />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); onMaximize() }}
                  className="btn-icon-sm bg-info/10 text-info/70 hover:bg-info hover:text-white"
                  title={t('monitor.window.actions.maximize')}
                >
                  <MaximizeIcon size={14} />
                </button>
              </>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); onClose() }}
              disabled={!exactTargetAvailable}
              className="btn-icon-sm bg-error/10 text-error/70 hover:bg-error hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
              title={exactTargetAvailable ? t('common.close') : exactActionUnavailableReason}
              data-exact-action-state={exactTargetAvailable ? 'available' : 'unavailable'}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>
      </div>

      {isSelected && (
        <div className="mt-4 relative z-10">
          <WindowOperationPanel
            windowInfo={win}
            context={operationContext}
            exactTargetAvailable={exactTargetAvailable}
            exactActionUnavailableReason={exactActionUnavailableReason}
            onRun={onRunOperation}
          />
          {task && <SignalDiagnosticPanel instanceId={task.id} />}
        </div>
      )}
    </div>
  )
})

// ============================================
// Batch Operations Toolbar
// ============================================
interface BatchToolbarProps {
  selectedCount: number
  totalCount: number
  onSelectAll: () => void
  onFocusAll: () => void
  onTile: () => void
  onCascade: () => void
  onStack: () => void
  onRestorePrevious: () => void
  onToggleTopmostAll: () => void
  onScreenshotAll: () => void
  onMinimizeAll: () => void
  onRestoreAll: () => void
  onCloseAll: () => void
  onClearSelection: () => void
}

interface PendingWindowBatchConfirm {
  confirmText: string
  kind: 'close' | 'inject'
  message: string
  targetSummary: string
  title: string
  variant: 'danger' | 'warning'
  onCancel?: () => void
  onConfirm: () => Promise<void> | void
}

type WindowBatchHandler = (hwnd: number, request: WindowBatchRequest) => Promise<unknown> | unknown
type WindowBatchPatch = Partial<Pick<WindowBatchRequest, 'args' | 'confirmed' | 'dryRun'>>
type WindowBatchOptions = { delayMs?: number }

interface WindowBatchRetryContext {
  action: WindowBatchAction
  actionLabel: string
  handler: WindowBatchHandler
  options: WindowBatchOptions
  patch: WindowBatchPatch
}

const BatchToolbar = memo(function BatchToolbar({
  selectedCount,
  totalCount,
  onSelectAll,
  onFocusAll,
  onTile,
  onCascade,
  onStack,
  onRestorePrevious,
  onToggleTopmostAll,
  onScreenshotAll,
  onMinimizeAll,
  onRestoreAll,
  onCloseAll,
  onClearSelection
}: BatchToolbarProps) {
  const { t, locale } = useT()
  if (selectedCount === 0) return null

  return (
    <div
      className="flex flex-wrap items-center gap-2 gap-y-2 px-4 py-2 bg-surface-800 border-b border-surface-700 animate-fade-in"
    >
      <span className="text-xs text-text-muted whitespace-nowrap">
        {translateWindowText(locale, 'monitor.window.batch.selected', { count: selectedCount })}
      </span>
      {selectedCount < totalCount && (
      <button
        onClick={onSelectAll}
        data-testid="window-batch-select-all"
        className="text-xs text-accent hover:text-accent/80 transition-colors whitespace-nowrap"
      >
          {t('monitor.window.batch.selectAll')}
        </button>
      )}
      <div className="h-4 w-px bg-surface-600" />
      <button
        onClick={onFocusAll}
        data-testid="window-batch-action-focus"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-accent/10 text-accent hover:bg-accent hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.focusTitle')}
      >
        <EyeIcon size={12} />
        {t('monitor.window.batch.focus')}
      </button>
      <button
        onClick={onTile}
        data-testid="window-batch-action-tile"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-info/10 text-info hover:bg-info hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.tileTitle')}
      >
        <GridIcon size={12} />
        {t('monitor.window.batch.tile')}
      </button>
      <button
        onClick={onCascade}
        data-testid="window-batch-action-cascade"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-info/10 text-info hover:bg-info hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.cascadeTitle')}
      >
        <LayoutIcon size={12} />
        {t('monitor.window.batch.cascade')}
      </button>
      <button
        onClick={onStack}
        data-testid="window-batch-action-stack"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-purple-500/10 text-purple-400 hover:bg-purple-500 hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.stackTitle')}
      >
        <WindowIcon size={12} />
        {t('monitor.window.batch.stack')}
      </button>
      <button
        onClick={onRestorePrevious}
        data-testid="window-batch-action-restore-previous"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-success/10 text-success hover:bg-success hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.restorePreviousTitle')}
      >
        <RefreshIcon size={12} />
        {t('monitor.window.batch.restorePrevious')}
      </button>
      <button
        onClick={onToggleTopmostAll}
        data-testid="window-batch-action-topmost"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-accent/10 text-accent hover:bg-accent hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.topmostTitle')}
      >
        <GearIcon size={12} />
        {t('monitor.window.batch.topmost')}
      </button>
      <button
        onClick={onScreenshotAll}
        data-testid="window-batch-action-screenshot"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-info/10 text-info hover:bg-info hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.screenshotTitle')}
      >
        <DownloadIcon size={12} />
        {t('monitor.window.batch.screenshot')}
      </button>
      <button
        onClick={onMinimizeAll}
        data-testid="window-batch-action-minimize"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-warning/10 text-warning hover:bg-warning hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.minimizeTitle')}
      >
        <MinimizeIcon size={12} />
        {t('monitor.window.batch.minimize')}
      </button>
      <button
        onClick={onRestoreAll}
        data-testid="window-batch-action-restore"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-success/10 text-success hover:bg-success hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.restoreTitle')}
      >
        <MaximizeIcon size={12} />
        {t('monitor.window.batch.restore')}
      </button>
      <button
        onClick={onCloseAll}
        data-testid="window-batch-action-close"
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium whitespace-nowrap bg-error/10 text-error hover:bg-error hover:text-white transition-all radius-sm"
        title={t('monitor.window.batch.closeTitle')}
      >
        <CloseIcon size={12} />
        {t('monitor.window.batch.close')}
      </button>
      <button
        onClick={onClearSelection}
        data-testid="window-batch-clear-selection"
        className="text-xs text-text-muted hover:text-text-primary transition-colors whitespace-nowrap ml-auto"
      >
        {t('monitor.window.batch.clearSelection')}
      </button>
    </div>
  )
})

// ============================================
// Main WindowView Component
// ============================================
function findAITaskForWindow(
  tasks: readonly AITask[],
  windowInfo: Pick<WindowInfo, 'hwnd' | 'pid'>
): AITask | undefined {
  return tasks.find(task => task.windowHwnd === windowInfo.hwnd)
    ?? tasks.find(task => task.pid === windowInfo.pid)
}

function createWindowInfoIdentity(windowInfo: WindowInfo): string {
  return [
    windowInfo.hwnd,
    windowInfo.pid,
    windowInfo.ownerProcessStartedAt ?? 'generation-missing',
    windowInfo.fingerprintHash ?? 'fingerprint-missing',
    windowInfo.windowLeaseId ?? 'incarnation-missing',
    windowInfo.className,
    windowInfo.processName.toLocaleLowerCase()
  ].join(':')
}

function isTopmostWindow(topmostWindows: ReadonlyMap<number, number>, windowInfo: WindowInfo | null | undefined): boolean {
  return Boolean(windowInfo?.windowLeaseId && topmostWindows.get(windowInfo.hwnd) === windowInfo.windowLeaseId)
}

function updateTopmostWindow(
  topmostWindows: Map<number, number>,
  windowInfo: WindowInfo | null | undefined,
  topmost: boolean
): void {
  if (topmost && windowInfo?.windowLeaseId) topmostWindows.set(windowInfo.hwnd, windowInfo.windowLeaseId)
  else if (windowInfo) topmostWindows.delete(windowInfo.hwnd)
}

type WindowViewProps = DetachableViewProps & { active?: boolean; detailOnly?: boolean }

export function WindowView({ initialTarget, onContentReady, onRequestClose, active = true, detailOnly = false }: WindowViewProps = {}) {
  const { t, locale } = useT()
  const windowDetailDrawerOpen = useDrawerStore(state => (
    state.states.right.open && state.states.right.contentId === 'monitor.window-detail'
  ))
  const rendersOnlyDetail = detailOnly || initialTarget?.kind === 'hwnd'
  const tx = useCallback(
    (key: TranslationKey, values: Record<string, string | number> = {}) =>
      translateWindowText(locale, key, values),
    [locale],
  )
  const {
    windows,
    groups,
    layouts,
    isScanning,
    refreshState,
    selectedHwnd,
    selectedWindowSnapshot = null,
    rejectedWindow,
    rejectWindow,
    showSystemWindows = false,
    selectionRevision = 0,
    selectedGroupId,
    scan,
    loadInitialWindows,
    focusGroup,
    createGroup,
    fetchGroups,
    removeGroup,
    renameGroup,
    minimizeGroup,
    saveLayout,
    saveSnapshot,
    restoreLayout,
    fetchLayouts,
    removeLayout,
    restorePreviousLayout,
    getFavoriteWindows,
    selectWindow,
    selectGroup,
    listTopmostWindows,
    tileWindows,
    cascadeWindows,
    stackWindows,
    resolveWindowTarget,
    executeExactWindowOperation
  } = useWindows()
  const strictInitialWindowTarget = useMemo(() => {
    const result = windowExactTargetSchema.safeParse(initialTarget?.targetIdentity)
    return result.success ? result.data : null
  }, [initialTarget?.targetIdentity])
  const strictInitialWindow = useMemo(() => {
    if (!strictInitialWindowTarget) return null
    const windowInfo = windows.find(candidate => candidate.hwnd === strictInitialWindowTarget.hwnd)
    if (!windowInfo || !windowInfoMatchesExactTarget(windowInfo, strictInitialWindowTarget)) return null
    return windowInfo
  }, [strictInitialWindowTarget, windows])
  const [initialHydrated, setInitialHydrated] = useState(false)
  const scannerWindowsReady = useScannerStore(state => state.scannerStatus.windows.ready)

  // Hydrate the focused window from a detach target (window-detail popout / drawer)
  // once on mount, reusing the existing windowStore selection. Canonical targets
  // show the basic current snapshot while main resolves the exact owner generation.
  useEffect(() => {
    if (initialTarget?.kind !== 'hwnd' || initialTarget.targetIdentity) return
    const hwnd = Number.parseInt(initialTarget.value, 10)
    if (Number.isInteger(hwnd) && hwnd > 0) selectWindow(hwnd)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!strictInitialWindowTarget || !strictInitialWindow) return
    if (selectedHwnd !== strictInitialWindowTarget.hwnd) selectWindow(strictInitialWindowTarget.hwnd)
  }, [selectWindow, selectedHwnd, strictInitialWindow, strictInitialWindowTarget])

  const { activeTasks } = useAITasks()
  const { aliases, fetchAliases, renameAndApply } = useAliasStore()
  const ports = usePortStore((state) => state.ports)

  const { showToast } = useToast()

  // Unified feedback wrapper for async operations
  const withFeedback = useCallback(async (
    operation: () => Promise<unknown>,
    successMsg: string,
    errorMsg: string
  ): Promise<unknown> => {
    try {
      const result = await operation()
      if (result !== false && result !== null && result !== undefined) {
        showToast('success', successMsg)
      } else {
        showToast('error', errorMsg)
      }
      return result
    } catch (err) {
      showToast('error', tx('monitor.window.messages.operationFailedWithReason', {
        message: errorMsg,
        reason: err instanceof Error ? err.message : t('monitor.window.messages.unknownError'),
      }))
      return null
    }
  }, [showToast, t, tx])

  const [viewTab, setViewTab] = useState<'windows' | 'groups' | 'layouts'>('windows')
  const [viewMode, setViewMode] = useState<'cards' | 'list' | 'process' | 'wall'>('cards')
  const [showCreateGroup, setShowCreateGroup] = useState(false)
  const [showSaveLayout, setShowSaveLayout] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [newLayoutName, setNewLayoutName] = useState('')
  const [newLayoutDesc, setNewLayoutDesc] = useState('')
  const {
    selectedWindows,
    selectedHwnds,
    clearSelection: clearWindowSelection,
    removeWindows: removeSelectedWindows,
    selectAll: selectAllWindows,
    selectRectangle: selectWindowRectangle,
    selectWindow: selectBatchWindow
  } = useBatchSelection()
  const [windowBatchActionLabel, setWindowBatchActionLabel] = useState(() => t('monitor.window.batch.generic'))
  const [windowBatchConfirm, setWindowBatchConfirm] = useState<PendingWindowBatchConfirm | null>(null)
  const [windowBatchCancelRequested, setWindowBatchCancelRequested] = useState(false)
  const [windowBatchProgress, setWindowBatchProgress] = useState<WindowBatchProgress | null>(null)
  const windowBatchCancelRequestedRef = useRef(false)
  const windowBatchRetryContextRef = useRef<WindowBatchRetryContext | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [expandedPids, setExpandedPids] = useState<Set<number>>(new Set())
  const [favorites, setFavorites] = useState<WindowFavoriteRecord[]>([])
  const [topmostWindows, setTopmostWindows] = useState<Map<number, number>>(new Map())
  const [topmostSnapshotReady, setTopmostSnapshotReady] = useState(false)
  const scannerProcesses = useScannerStore(state => state.processes)
  const scannerProcessGenerationByPid = useMemo(() => new Map(
    scannerProcesses
      .filter(process => Number.isSafeInteger(process.startTimeReal) && Number(process.startTimeReal) > 0)
      .map(process => [process.pid, Number(process.startTimeReal)])
  ), [scannerProcesses])
  const batchSelectionOwnersRef = useRef(new Map<number, {
    identity: string
    processStartedAt?: number
  }>())
  const [isWindowTourOpen, dismissWindowTour] = useModuleTour(WINDOW_MODULE_TOUR_STORAGE_KEY, !initialTarget && !detailOnly, active)
  const [windowTourStep, setWindowTourStep] = useState(0)
  const windowRelationshipPanelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let disposed = false
    const existingHydration = sharedWindowHydrationInFlight
    const hydration = existingHydration ?? loadInitialWindows()
    if (!existingHydration) {
      sharedWindowHydrationInFlight = hydration
      void hydration.then(
        () => {
          if (sharedWindowHydrationInFlight === hydration) sharedWindowHydrationInFlight = null
        },
        () => {
          if (sharedWindowHydrationInFlight === hydration) sharedWindowHydrationInFlight = null
        }
      )
    }
    void hydration
      .then(() => {
        if (!disposed) setInitialHydrated(true)
      })
      .catch(() => undefined)
    if (!rendersOnlyDetail) {
      void fetchGroups()
      void fetchLayouts()
      void fetchAliases()
      void getFavoriteWindows().then(setFavorites).catch(() => setFavorites([]))
      void listTopmostWindows().then(windowLeases => {
        setTopmostWindows(windowLeases)
        setTopmostSnapshotReady(true)
      }).catch(() => {
        setTopmostWindows(new Map())
        setTopmostSnapshotReady(false)
      })
    }
    return () => { disposed = true }
  }, [fetchAliases, fetchGroups, fetchLayouts, getFavoriteWindows, listTopmostWindows, loadInitialWindows, rendersOnlyDetail])

  useEffect(() => {
    if (!initialHydrated) return
    const legacyHwnd = initialTarget?.kind === 'hwnd' && !initialTarget.targetIdentity
      ? Number.parseInt(initialTarget.value, 10)
      : null
    const targetReady = !initialTarget
      || Boolean(strictInitialWindow)
      || (legacyHwnd !== null && windows.some(windowInfo => windowInfo.hwnd === legacyHwnd))
    if (targetReady) onContentReady?.()
  }, [initialHydrated, initialTarget, onContentReady, strictInitialWindow, windows])

  const handleCreateGroup = useCallback(async () => {
    if (!newGroupName.trim()) {
      showToast('warning', t('monitor.window.groups.nameRequired'))
      return
    }

    // Filter out stale hwnds that no longer exist in current window list
    const validHwnds = Array.from(selectedWindows).filter(hwnd =>
      windows.some(w => w.hwnd === hwnd)
    )

    if (validHwnds.length === 0) {
      showToast('error', t('monitor.window.groups.selectionStale'))
      clearWindowSelection()
      return
    }

    try {
      const result = await createGroup(newGroupName.trim(), validHwnds)
      if (result) {
        showToast('success', tx('monitor.window.groups.created', {
          name: newGroupName.trim(),
          count: validHwnds.length,
        }))
        setNewGroupName('')
        clearWindowSelection()
        setShowCreateGroup(false)
        await fetchGroups()
      } else {
        showToast('error', t('monitor.window.groups.createFailed'))
      }
    } catch (err) {
      showToast('error', tx('monitor.window.groups.createFailedWithReason', {
        reason: err instanceof Error ? err.message : t('monitor.window.messages.unknownError'),
      }))
    }
  }, [newGroupName, selectedWindows, windows, createGroup, fetchGroups, showToast, clearWindowSelection, t, tx])

  const handleSaveLayout = useCallback(async () => {
    if (!newLayoutName.trim()) {
      showToast('warning', t('monitor.window.layouts.nameRequired'))
      return
    }

    try {
      const validSelectedHwnds = Array.from(selectedWindows).filter(hwnd => windows.some(windowInfo => windowInfo.hwnd === hwnd))
      const snapshotHwnds = validSelectedHwnds.length > 0
        ? validSelectedHwnds
        : windows.filter(windowInfo => !windowInfo.isSystemWindow).map(windowInfo => windowInfo.hwnd)
      if (snapshotHwnds.length === 0) {
        showToast('error', t('monitor.window.layouts.noRealWindows'))
        return
      }

      const snapshot = await saveSnapshot(newLayoutName.trim(), newLayoutDesc || undefined, snapshotHwnds)
      const result = await saveLayout(newLayoutName.trim(), newLayoutDesc || undefined)
      if (snapshot && result) {
        const windowCount = result.groups.reduce((sum, g) => sum + g.windows.length, 0)
        showToast('success', tx('monitor.window.layouts.saved', {
          name: newLayoutName.trim(),
          snapshots: snapshot.items.length,
          compatible: windowCount,
        }))
        setNewLayoutName('')
        setNewLayoutDesc('')
        setShowSaveLayout(false)
      } else {
        showToast('error', t('monitor.window.layouts.saveFailed'))
      }    } catch (err) {
      showToast('error', tx('monitor.window.layouts.saveFailedWithReason', {
        reason: err instanceof Error ? err.message : t('monitor.window.messages.unknownError'),
      }))
    }
  }, [newLayoutName, newLayoutDesc, selectedWindows, windows, saveLayout, saveSnapshot, showToast, t, tx])

  // ==================== AI Window Identification ====================
  // Windows Terminal owns every tab under one host PID. The scanner's HWND
  // binding is the stable instance identity; PID remains a fallback for tools
  // whose own process directly owns the window.
  const getAITaskForWindow = useCallback(
    (windowInfo: WindowInfo) => findAITaskForWindow(activeTasks, windowInfo),
    [activeTasks]
  )

  // Split windows into AI windows (pinned) and regular windows
  const { aiWindows, regularWindows } = useMemo(() => {
    const ai: WindowInfo[] = []
    const regular: WindowInfo[] = []
    for (const w of windows) {
      if (getAITaskForWindow(w)) {
        ai.push(w)
      } else {
        regular.push(w)
      }
    }
    return { aiWindows: ai, regularWindows: regular }
  }, [windows, getAITaskForWindow])

  // Get display name for an AI window (alias > autoName > processName)
  // Multi-level alias lookup: task.alias -> toolType+workingDir -> titlePrefix -> pid fallback
  const getAIWindowDisplayName = useCallback((win: WindowInfo): string => {
    const task = getAITaskForWindow(win)
    if (task?.alias) return task.alias
    if (task?.autoName) return task.autoName
    // Check stored aliases with multi-level fallback strategy
    // Strategy 1: Match by toolType + workingDir (most reliable for persisted aliases)
    const byWorkingDir = task && aliases.find(a =>
      a.matchCriteria.toolType === task.toolType &&
      a.matchCriteria.workingDir &&
      a.matchCriteria.workingDir === task.projectId
    )
    if (byWorkingDir) return byWorkingDir.alias
    // Strategy 2: Match by titlePrefix (survives process restarts if title is stable)
    const byTitle = aliases.find(a =>
      a.matchCriteria.titlePrefix && win.title.startsWith(a.matchCriteria.titlePrefix)
    )
    if (byTitle) return byTitle.alias
    // Strategy 3: Match by pid (least reliable - pid changes on restart)
    const byPid = aliases.find(a => a.matchCriteria.pid === (task?.pid ?? win.pid))
    if (byPid) return byPid.alias
    return win.processName
  }, [aliases, getAITaskForWindow])

  // Get monitor state for an AI window
  const getAIWindowMonitorState = useCallback((win: WindowInfo): AIMonitorState => {
    const task = getAITaskForWindow(win)
    return task?.monitorState ?? 'idle'
  }, [getAITaskForWindow])

  const favoriteKeySet = useMemo(() => new Set(
    favorites.map(favorite => `${favorite.processName.toLowerCase()}|${favorite.title.toLowerCase()}|${favorite.className ?? ''}`)
  ), [favorites])

  const getOperationContext = useCallback((win: WindowInfo): WindowOperationContext => {
    const matchingTask = activeTasks.find(task => task.pid === win.pid || task.windowHwnd === win.hwnd)
    const matchingPort = ports.find(port => port.pid === win.pid)
    const favoriteKey = `${win.processName.toLowerCase()}|${win.title.toLowerCase()}|${win.className ?? ''}`
    return {
      hasPort: Boolean(matchingPort),
      hasAITask: Boolean(matchingTask),
      hasProject: Boolean(matchingTask?.projectId),
      isFavorite: favoriteKeySet.has(favoriteKey)
    }
  }, [activeTasks, favoriteKeySet, ports])

  // Handle AI window rename
  // Multi-level alias lookup: toolType+workingDir -> titlePrefix -> pid fallback.
  // Persistence and external title mutation are delegated to the main process so
  // renderer state, electron-store, and Win32 SetWindowText stay transactionally aligned.
  const handleAIWindowRename = useCallback(async (win: WindowInfo, newName: string) => {
    const trimmedName = newName.trim()
    if (!trimmedName) {
      showToast('warning', t('monitor.window.messages.aliasRequired'))
      return
    }

    const task = getAITaskForWindow(win)
    const toolType = task?.toolType ?? ('other' as const)
    // Find existing alias with multi-level fallback (same order as getAIWindowDisplayName)
    const existingAlias =
      (task && aliases.find(a =>
        a.matchCriteria.toolType === task.toolType &&
        a.matchCriteria.workingDir &&
        a.matchCriteria.workingDir === task.projectId
      )) ||
      aliases.find(a =>
        a.matchCriteria.titlePrefix && win.title.startsWith(a.matchCriteria.titlePrefix)
      ) ||
      aliases.find(a => a.matchCriteria.pid === (task?.pid ?? win.pid))

    const alias: AIWindowAlias = existingAlias ?? {
      id: `alias_${Date.now()}`,
      alias: trimmedName,
      matchCriteria: {
        pid: task?.pid ?? win.pid,
        toolType,
        titlePrefix: win.title.substring(0, 30),
        ...(task?.projectId ? { workingDir: task.projectId } : {}),
      },
      createdAt: Date.now(),
      lastMatchedAt: Date.now(),
      autoGenerated: false,
    }

    const exactTarget = await resolveExactWindowTarget(win)
    if (!exactTarget) {
      showToast('error', getWindowResolutionMessage('scanner-not-ready', t))
      return
    }
    const result = await renameAndApply({
      alias,
      newName: trimmedName,
      hwnd: win.hwnd,
      pid: win.pid,
      toolType,
      toolDisplayName: getAIToolDisplayName(toolType),
      originalTitle: win.title,
      target: exactTarget,
      confirmedBy: 'window-alias-rename',
      applyToExternalWindow: true,
      requestedAt: Date.now(),
    })

    if (result.success) {
      showToast('success', result.titleApplied
        ? tx('monitor.window.messages.renamedAndApplied', { name: trimmedName })
        : tx('monitor.window.messages.renamed', { name: trimmedName }))
      await fetchAliases()
      await scan(showSystemWindows)
    } else {
      showToast(
        'error',
        result.error
          ? tx('monitor.window.messages.renameFailedWithReason', { reason: result.error })
          : t('monitor.window.messages.renameFailed'),
      )
    }
  }, [aliases, fetchAliases, getAITaskForWindow, renameAndApply, scan, showSystemWindows, showToast, t, tx])

  // ==================== Batch Operations ====================
  const handleBatchTile = useCallback(async () => {
    const hwnds = selectedHwnds
    if (hwnds.length === 0) return
    const success = await tileWindows(hwnds)
    if (success) showToast('success', tx('monitor.window.messages.tiled', { count: hwnds.length }))
    else showToast('error', t('monitor.window.messages.tileFailed'))
  }, [selectedHwnds, tileWindows, showToast, t, tx])

  const handleBatchCascade = useCallback(async () => {
    const hwnds = selectedHwnds
    if (hwnds.length === 0) return
    const success = await cascadeWindows(hwnds)
    if (success) showToast('success', tx('monitor.window.messages.cascaded', { count: hwnds.length }))
    else showToast('error', t('monitor.window.messages.cascadeFailed'))
  }, [selectedHwnds, cascadeWindows, showToast, t, tx])

  const handleBatchStack = useCallback(async () => {
    const hwnds = selectedHwnds
    if (hwnds.length === 0) return
    const success = await stackWindows(hwnds)
    if (success) showToast('success', tx('monitor.window.messages.stacked', { count: hwnds.length }))
    else showToast('error', t('monitor.window.messages.stackFailed'))
  }, [selectedHwnds, stackWindows, showToast, t, tx])

  const handleRestorePreviousLayout = useCallback(async () => {
    const success = await restorePreviousLayout()
    if (success) showToast('success', t('monitor.window.messages.previousLayoutRestored'))
    else showToast('error', t('monitor.window.messages.noPreviousLayout'))
  }, [restorePreviousLayout, showToast, t])

  const resolveExactTargetForWindow = useCallback(async (
    windowInfo: WindowInfo
  ): Promise<WindowExactTarget | null> => {
    const expectedTarget = strictInitialWindowTarget?.hwnd === windowInfo.hwnd
      && strictInitialWindowTarget.ownerPid === windowInfo.pid
      ? strictInitialWindowTarget
      : undefined
    try {
      const target = await resolveExactWindowTarget(windowInfo, expectedTarget)
      if (target) return target
      showToast('error', `${getWindowResolutionMessage('scanner-not-ready', t)} (HWND ${windowInfo.hwnd})`)
    } catch {
      showToast('error', `${getWindowResolutionMessage('scanner-not-ready', t)} (HWND ${windowInfo.hwnd})`)
    }
    return null
  }, [showToast, strictInitialWindowTarget, t])

  const executeExactForHwnd = useCallback(async (
    hwnd: number,
    request: Omit<WindowExactOperationRequest, 'target'>
  ): Promise<boolean> => {
    const windowInfo = windows.find(candidate => candidate.hwnd === hwnd)
    if (!windowInfo) return false
    const target = await resolveExactTargetForWindow(windowInfo)
    if (!target) return false
    return (await executeExactWindowOperation({
      target,
      ...request,
      confirmedBy: request.confirmedBy ?? 'window-ui'
    })).success
  }, [executeExactWindowOperation, resolveExactTargetForWindow, windows])

  const handleSetWindowTopmost = useCallback(async (hwnd: number, topmost: boolean) => {
    const windowInfo = windows.find(candidate => candidate.hwnd === hwnd)
    const ok = await executeExactForHwnd(hwnd, { operation: 'toggle-always-on-top', topmost })
    if (ok) {
      setTopmostSnapshotReady(true)
      setTopmostWindows(prev => {
        const updated = new Map(prev)
        updateTopmostWindow(updated, windowInfo, topmost)
        return updated
      })
    }
    showToast(
      ok ? 'success' : 'error',
      ok
        ? (topmost ? t('monitor.window.messages.pinned') : t('monitor.window.messages.unpinned'))
        : t('monitor.window.messages.topmostFailed'),
    )
  }, [executeExactForHwnd, showToast, t, windows])

  const handleSetWindowOpacity = useCallback(async (hwnd: number, opacity: number) => {
    await executeExactForHwnd(hwnd, { operation: 'set-opacity', opacity })
  }, [executeExactForHwnd])

  const requestWindowBatchConfirmation = useCallback((request: PendingWindowBatchConfirm) => {
    setWindowBatchConfirm(request)
  }, [])

  const handleCancelWindowBatchConfirmation = useCallback(() => {
    setWindowBatchConfirm(current => {
      current?.onCancel?.()
      return null
    })
  }, [])

  const handleConfirmWindowBatchConfirmation = useCallback(() => {
    const current = windowBatchConfirm
    if (!current) return
    setWindowBatchConfirm(null)
    void current.onConfirm()
  }, [windowBatchConfirm])

  const handleWindowOperation = useCallback(async (
    kind: WindowOperationKind,
    win: WindowInfo,
    exactTarget?: WindowExactTarget
  ) => {
    const resolvedTarget = exactTarget
      ?? (EXACT_WINDOW_OPERATION_KINDS.has(kind) ? await resolveExactTargetForWindow(win) : null)
    if (EXACT_WINDOW_OPERATION_KINDS.has(kind) && !resolvedTarget) {
      showToast('error', t('monitor.window.detail.target.exactActionUnavailable'))
      return
    }
    const executeExact = (request: Omit<WindowExactOperationRequest, 'target'>) =>
      executeExactWindowOperation({
        target: resolvedTarget!,
        ...request,
        confirmedBy: request.confirmedBy ?? 'window-operation-panel'
      })
    switch (kind) {
      case 'focus': {
        const ok = (await executeExact({ operation: 'focus' })).success
        showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.focused') : t('monitor.window.messages.focusFailed'))
        return
      }
      case 'minimize': {
        const ok = (await executeExact({ operation: 'minimize' })).success
        showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.minimized') : t('monitor.window.messages.minimizeFailed'))
        return
      }
      case 'maximize': {
        const ok = (await executeExact({ operation: 'maximize' })).success
        showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.maximized') : t('monitor.window.messages.maximizeFailed'))
        return
      }
      case 'restore': {
        const ok = (await executeExact({ operation: 'restore' })).success
        showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.restored') : t('monitor.window.messages.restoreFailed'))
        return
      }
      case 'move-resize': {
        const current = win.rect ?? { x: 0, y: 0, width: 800, height: 600 }
        const input = window.prompt(
          t('monitor.window.prompts.moveResize'),
          `${current.x},${current.y},${current.width},${current.height}`,
        )?.trim()
        if (!input) {
          showToast('warning', t('monitor.window.messages.moveCancelled'))
          return
        }
        const rect = parseWindowRectInput(input)
        if (!rect) {
          showToast('error', t('monitor.window.messages.invalidRect'))
          return
        }
        const target = formatWindowInjectionTarget(win)
        const confirmed = window.confirm(t('monitor.labels.moveWindowConfirm', 'Move window {{target}} to x={{x}}, y={{y}}, width={{width}}, height={{height}}.')
          .replace('{{target}}', target)
          .replace('{{x}}', String(rect.x))
          .replace('{{y}}', String(rect.y))
          .replace('{{width}}', String(rect.width))
          .replace('{{height}}', String(rect.height)))
        if (!confirmed) {
          showToast('warning', tx('monitor.window.messages.moveTargetCancelled', { target }))
          return
        }
        const ok = (await executeExact({ operation: 'move-resize', rect, confirmedBy: 'window-detail' })).success
        if (ok) await scan(showSystemWindows)
        showToast(
          ok ? 'success' : 'error',
          tx(ok ? 'monitor.window.messages.moved' : 'monitor.window.messages.moveFailed', { target }),
        )
        return
      }
      case 'toggle-always-on-top': {
        const next = !isTopmostWindow(topmostWindows, win)
        const ok = (await executeExact({ operation: 'toggle-always-on-top', topmost: next })).success
        if (ok) {
          setTopmostSnapshotReady(true)
          setTopmostWindows(prev => {
            const updated = new Map(prev)
            updateTopmostWindow(updated, win, next)
            return updated
          })
        }
        showToast(
          ok ? 'success' : 'error',
          ok
            ? (next ? t('monitor.window.messages.pinned') : t('monitor.window.messages.unpinned'))
            : t('monitor.window.messages.topmostFailed'),
        )
        return
      }
      case 'set-opacity': {
        const input = window.prompt(t('monitor.window.prompts.opacity'), '100')?.trim()
        if (!input) {
          showToast('warning', t('monitor.window.messages.opacityCancelled'))
          return
        }
        const opacity = Number.parseInt(input, 10)
        if (!Number.isInteger(opacity) || opacity < 30 || opacity > 100) {
          showToast('error', t('monitor.window.messages.opacityInvalid'))
          return
        }
        const ok = (await executeExact({ operation: 'set-opacity', opacity })).success
        showToast(
          ok ? 'success' : 'error',
          ok
            ? tx('monitor.window.messages.opacitySet', { opacity })
            : tx('monitor.window.messages.opacityFailed', { hwnd: win.hwnd }),
        )
        return
      }
      case 'screenshot': {
        const result = await executeExact({ operation: 'screenshot' })
        showToast(
          result.success ? 'success' : 'error',
          result.success
            ? tx('monitor.window.messages.screenshotSaved', { path: result.data?.path ?? '-' })
            : tx('monitor.window.messages.screenshotFailed', {
                reason: result.error ?? t('monitor.window.messages.unknownError'),
              }),
        )
        return
      }
      case 'copy-title': {
        try {
          await navigator.clipboard.writeText(win.title)
          showToast('success', t('monitor.window.messages.titleCopied'))
        } catch (error) {
          showToast('error', tx('monitor.window.messages.copyFailed', {
            reason: error instanceof Error ? error.message : t('monitor.window.messages.unknownError'),
          }))
        }
        return
      }
      case 'jump-process':
        navigateMonitorTab('process', { detail: { pid: win.pid } })
        showToast('success', tx('monitor.window.messages.processLocated', { pid: win.pid }))
        return
      case 'jump-port': {
        const port = ports.find(candidate => candidate.pid === win.pid)
        if (!port) {
          showToast('warning', t('monitor.window.messages.noPortRelation'))
          return
        }
        navigateMonitorTab('port', { detail: { port: port.port, pid: win.pid } })
        showToast('success', tx('monitor.window.messages.portLocated', { port: port.port }))
        return
      }
      case 'jump-ai-task': {
        const task = activeTasks.find(candidate => candidate.pid === win.pid || candidate.windowHwnd === win.hwnd)
        if (!task) {
          showToast('warning', t('monitor.window.messages.noAiTaskRelation'))
          return
        }
        navigateMonitorTab('ai-task', { detail: { taskId: task.id, pid: win.pid } })
        showToast('success', tx('monitor.window.messages.aiTaskLocated', {
          task: task.alias ?? getAIToolDisplayName(task.toolType),
        }))
        return
      }
      case 'open-working-dir': {
        const result = await executeExact({ operation: 'open-working-dir' })
        showToast(
          result.success ? 'success' : 'error',
          result.success
            ? tx('monitor.window.messages.directoryOpened', { directory: result.data?.directory ?? '-' })
            : tx('monitor.window.messages.directoryOpenFailed', {
                reason: result.error ?? t('monitor.window.messages.unknownError'),
              }),
        )
        return
      }
      case 'open-project': {
        const task = activeTasks.find(candidate => candidate.pid === win.pid || candidate.windowHwnd === win.hwnd)
        if (!task?.projectId) {
          showToast('warning', t('monitor.window.messages.noProjectRelation'))
          return
        }
        if (isInsidePanelPopout()) {
          // Project navigation is a main-window route; a detached popout cannot
          // host it. Surface an honest notice instead of mutating only the
          // popout's own URL and silently going nowhere.
          showToast('info', t('monitor.window.messages.projectMainWindowOnly'))
          return
        }
        window.location.hash = `project/${encodeURIComponent(task.projectId)}`
        showToast('success', tx('monitor.window.messages.projectLocated', { project: task.projectId }))
        return
      }
      case 'toggle-favorite': {
        const result = await executeExact({ operation: 'toggle-favorite' })
        if (result.success) {
          const refreshed = await getFavoriteWindows()
          setFavorites(refreshed)
        }
        showToast(
          result.success ? 'success' : 'error',
          result.success
            ? (result.data?.favorite ? t('monitor.window.messages.favorited') : t('monitor.window.messages.unfavorited'))
            : tx('monitor.window.messages.favoriteFailed', {
                reason: result.error ?? t('monitor.window.messages.unknownError'),
              }),
        )
        return
      }
      case 'set-title': {
        const nextTitle = window.prompt(t('monitor.window.prompts.title'), win.title)?.trim()
        if (!nextTitle) return
        const ok = (await executeExact({ operation: 'set-title', title: nextTitle })).success
        if (ok) await scan(showSystemWindows)
        showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.titleUpdated') : t('monitor.window.messages.titleUpdateFailed'))
        return
      }
      case 'send-safe-keys': {
        const keys = window.prompt(t('monitor.window.prompts.safeKeys'), 'Escape')?.trim()
        if (!keys) {
          showToast('warning', t('monitor.window.messages.keyInjectionCancelled'))
          return
        }
        const target = formatWindowInjectionTarget(win)
        requestWindowBatchConfirmation({
          confirmText: t('monitor.window.keyboard.confirm'),
          kind: 'inject',
          message: t('monitor.window.keyboard.message'),
          targetSummary: `${target} / ${keys}`,
          title: t('monitor.window.keyboard.title'),
          variant: 'warning',
          onCancel: () => showToast('warning', tx('monitor.window.keyboard.cancelled', { target })),
          onConfirm: async () => {
            showToast('info', tx('monitor.window.keyboard.sending', { target, keys }))
            const ok = (await executeExact({
              operation: 'send-safe-keys',
              keys,
              confirmedBy: 'window-operation-confirm-dialog'
            })).success
            showToast(
              ok ? 'success' : 'error',
              tx(ok ? 'monitor.window.keyboard.sent' : 'monitor.window.keyboard.failed', { target, keys }),
            )
          }
        })
        return
      }
      case 'close': {
        requestWindowBatchConfirmation({
          confirmText: t('monitor.window.detail.danger.confirmClose'),
          kind: 'close',
          message: translateWindowText(locale, 'monitor.window.detail.danger.closeConfirmMessage', { hwnd: win.hwnd }),
          targetSummary: formatWindowInjectionTarget(win),
          title: t('monitor.window.detail.danger.closeConfirmTitle'),
          variant: 'danger',
          onConfirm: async () => {
            const ok = (await executeExact({
              operation: 'close',
              confirmedBy: 'window-operation-confirm-dialog'
            })).success
            showToast(ok ? 'success' : 'error', ok ? t('monitor.window.messages.closeSent') : t('monitor.window.messages.closeFailed'))
          }
        })
        return
      }
      case 'kill-process': {
        requestWindowBatchConfirmation({
          confirmText: t('monitor.window.detail.danger.confirmKill'),
          kind: 'close',
          message: translateWindowText(locale, 'monitor.window.detail.danger.killConfirmMessage', { pid: win.pid }),
          targetSummary: formatWindowInjectionTarget(win),
          title: t('monitor.window.detail.danger.killConfirmTitle'),
          variant: 'danger',
          onConfirm: async () => {
            const ok = (await executeExact({
              operation: 'kill-process',
              confirmedBy: 'window-operation-confirm-dialog'
            })).success
            showToast(
              ok ? 'success' : 'error',
              ok ? tx('monitor.window.messages.processTerminated', { pid: win.pid }) : t('monitor.process.detail.terminateFailed'),
            )
          }
        })
        return
      }
    }
  }, [activeTasks, executeExactWindowOperation, getFavoriteWindows, locale, ports, requestWindowBatchConfirmation, resolveExactTargetForWindow, scan, showSystemWindows, showToast, t, topmostWindows, tx])

  const runWindowBatchForHwnds = useCallback(async (
    hwnds: number[],
    action: WindowBatchAction,
    actionLabel: string,
    handler: WindowBatchHandler,
    patch: WindowBatchPatch = {},
    options: WindowBatchOptions = {}
  ) => {
    const currentHwnds = hwnds.filter(hwnd => windows.some(windowInfo => windowInfo.hwnd === hwnd))
    if (currentHwnds.length === 0) {
      showToast('warning', t('monitor.window.batch.noOperableSelection'))
      return null
    }
    const request = createWindowBatchRequest(action, currentHwnds, patch)
    windowBatchRetryContextRef.current = { action, actionLabel, handler, options, patch }
    windowBatchCancelRequestedRef.current = false
    setWindowBatchActionLabel(actionLabel)
    setWindowBatchCancelRequested(false)
    const progress = await runSequentialWindowBatch(request, handler, {
      ...options,
      isCancelled: () => windowBatchCancelRequestedRef.current,
      onProgress: nextProgress => {
        setWindowBatchProgress(nextProgress)
        if (nextProgress.state !== 'running') {
          setWindowBatchCancelRequested(false)
        }
      }
    })
    const toastType = progress.state === 'cancelled'
      ? 'warning'
      : progress.failed === 0 ? 'success' : 'warning'
    showToast(toastType, progress.state === 'cancelled'
      ? tx('monitor.window.batch.cancelledProgress', {
          action: actionLabel,
          completed: progress.completed,
          total: progress.total,
        })
      : summarizeWindowBatchProgress(progress, actionLabel))
    return progress
  }, [showToast, t, tx, windows])

  const handleCancelWindowBatch = useCallback(() => {
    windowBatchCancelRequestedRef.current = true
    setWindowBatchCancelRequested(true)
  }, [])

  const handleDismissWindowBatchProgress = useCallback(() => {
    setWindowBatchProgress(current => current?.state === 'running' ? current : null)
  }, [])

  const handleRetryFailedWindowBatch = useCallback(async () => {
    const retryContext = windowBatchRetryContextRef.current
    if (!windowBatchProgress || windowBatchProgress.state === 'running' || !retryContext) {
      showToast('warning', t('monitor.window.batch.noRetryableFailures'))
      return
    }
    const failedHwnds = Array.from(new Set(
      windowBatchProgress.results
        .filter(result => result.status === 'failed')
        .map(result => result.hwnd)
    ))
    if (failedHwnds.length === 0) {
      showToast('warning', t('monitor.window.batch.noRetryableFailures'))
      return
    }
    await runWindowBatchForHwnds(
      failedHwnds,
      retryContext.action,
      tx('monitor.window.batch.retryAction', { action: retryContext.actionLabel }),
      retryContext.handler,
      retryContext.patch,
      retryContext.options
    )
  }, [runWindowBatchForHwnds, showToast, t, tx, windowBatchProgress])

  const runSelectedWindowBatch = useCallback((
    action: WindowBatchAction,
    actionLabel: string,
    handler: WindowBatchHandler,
    patch: WindowBatchPatch = {},
    options: WindowBatchOptions = {}
  ) => runWindowBatchForHwnds(
    selectedHwnds,
    action,
    actionLabel,
    handler,
    patch,
    options
  ), [runWindowBatchForHwnds, selectedHwnds])

  const handleBatchFocus = useCallback(async () => {
    await runSelectedWindowBatch(
      'focus',
      t('monitor.window.batch.focus'),
      (hwnd) => executeExactForHwnd(hwnd, { operation: 'focus' }),
      {},
      { delayMs: WINDOW_BATCH_LIMITS.FOCUS_INTERVAL_MS }
    )
  }, [executeExactForHwnd, runSelectedWindowBatch, t])

  const handleBatchToggleTopmost = useCallback(async () => {
    const currentHwnds = selectedHwnds.filter(hwnd => windows.some(windowInfo => windowInfo.hwnd === hwnd))
    const shouldPin = currentHwnds.some(hwnd => !isTopmostWindow(
      topmostWindows,
      windows.find(windowInfo => windowInfo.hwnd === hwnd)
    ))
    const progress = await runSelectedWindowBatch(
      'aot-toggle',
      shouldPin ? t('monitor.window.batch.topmost') : t('monitor.window.batch.unpin'),
      (hwnd) => executeExactForHwnd(hwnd, { operation: 'toggle-always-on-top', topmost: shouldPin })
    )
    if (!progress) return
    const okHwnds = progress.results.filter(result => result.status === 'ok').map(result => result.hwnd)
    if (okHwnds.length > 0) setTopmostSnapshotReady(true)
    setTopmostWindows(prev => {
      const updated = new Map(prev)
      for (const hwnd of okHwnds) {
        updateTopmostWindow(updated, windows.find(windowInfo => windowInfo.hwnd === hwnd), shouldPin)
      }
      return updated
    })
  }, [executeExactForHwnd, runSelectedWindowBatch, selectedHwnds, t, topmostWindows, windows])

  const handleBatchScreenshot = useCallback(async () => {
    await runSelectedWindowBatch(
      'screenshot',
      t('monitor.window.batch.screenshot'),
      (hwnd) => executeExactForHwnd(hwnd, { operation: 'screenshot' })
    )
  }, [executeExactForHwnd, runSelectedWindowBatch, t])

  const handleBatchMinimize = useCallback(async () => {
    await runSelectedWindowBatch(
      'minimize',
      t('monitor.window.batch.minimize'),
      (hwnd) => executeExactForHwnd(hwnd, { operation: 'minimize' })
    )
  }, [executeExactForHwnd, runSelectedWindowBatch, t])

  const handleBatchRestore = useCallback(async () => {
    await runSelectedWindowBatch(
      'restore',
      t('monitor.window.batch.restore'),
      (hwnd) => executeExactForHwnd(hwnd, { operation: 'restore' })
    )
  }, [executeExactForHwnd, runSelectedWindowBatch, t])

  const resolveExactWindowTargets = useCallback(async (hwnds: number[]) => {
    const currentWindows = hwnds
      .map(hwnd => windows.find(windowInfo => windowInfo.hwnd === hwnd) ?? null)
      .filter((windowInfo): windowInfo is WindowInfo => windowInfo !== null)
    if (currentWindows.length === 0 || currentWindows.length !== new Set(hwnds).size) {
      showToast('error', t('monitor.window.batch.noOperableSelection'))
      return null
    }
    const resolvedTargets: Array<{
      windowInfo: WindowInfo
      target: WindowExactTarget
    }> = []
    for (const windowInfo of currentWindows) {
      const target = await resolveExactTargetForWindow(windowInfo)
      if (!target) return null
      resolvedTargets.push({ windowInfo, target })
    }
    return resolvedTargets
  }, [resolveExactTargetForWindow, showToast, t, windows])

  const executeBatchClose = useCallback(async (
    targets: Array<{ windowInfo: WindowInfo; target: WindowExactTarget }>
  ) => {
    const targetByHwnd = new Map(targets.map(entry => [entry.windowInfo.hwnd, entry.target]))
    const hwnds = targets.map(entry => entry.windowInfo.hwnd)
    const progress = await runWindowBatchForHwnds(
      hwnds,
      'close',
      t('monitor.window.batch.close'),
      async (hwnd) => {
        const target = targetByHwnd.get(hwnd)
        if (!target) return false
        const result = await executeExactWindowOperation({
          target,
          operation: 'close',
          confirmedBy: 'window-batch-confirm-dialog'
        })
        return result.success
      },
      { confirmed: true }
    )
    if (progress?.failed === 0) {
      removeSelectedWindows(hwnds)
    }
    return progress
  }, [executeExactWindowOperation, removeSelectedWindows, runWindowBatchForHwnds, t])

  const requestExactBatchClose = useCallback(async (hwnds: number[]) => {
    const targets = await resolveExactWindowTargets(hwnds)
    if (!targets) return
    const currentHwnds = targets.map(entry => entry.windowInfo.hwnd)
    requestWindowBatchConfirmation({
      confirmText: t('monitor.window.batch.closeTitle'),
      kind: 'close',
      message: tx('monitor.window.batch.closeConfirmMessage', { count: currentHwnds.length }),
      targetSummary: tx('monitor.window.batch.targetHwnds', { hwnds: currentHwnds.join(', ') }),
      title: t('monitor.window.batch.closeConfirmTitle'),
      variant: 'danger',
      onCancel: () => showToast('info', t('monitor.window.batch.closeCancelled')),
      onConfirm: async () => { await executeBatchClose(targets) }
    })
  }, [executeBatchClose, requestWindowBatchConfirmation, resolveExactWindowTargets, showToast, t, tx])

  const handleBatchClose = useCallback(async () => {
    const currentHwnds = selectedHwnds.filter(hwnd => windows.some(windowInfo => windowInfo.hwnd === hwnd))
    await requestExactBatchClose(currentHwnds)
  }, [requestExactBatchClose, selectedHwnds, windows])

  // Filter windows
  const filteredWindows = windows.filter(w =>
    searchQuery === '' ||
    w.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    w.processName.toLowerCase().includes(searchQuery.toLowerCase())
  )

  // Filtered AI and regular windows for display
  const filteredAIWindows = aiWindows.filter(w =>
    searchQuery === '' ||
    w.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    w.processName.toLowerCase().includes(searchQuery.toLowerCase()) ||
    getAIWindowDisplayName(w).toLowerCase().includes(searchQuery.toLowerCase())
  )

  const filteredRegularWindows = regularWindows.filter(w =>
    searchQuery === '' ||
    w.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    w.processName.toLowerCase().includes(searchQuery.toLowerCase())
  )

  const filteredWindowHwnds = filteredWindows.map(windowInfo => windowInfo.hwnd)

  const rememberBatchSelectionOwners = useCallback((hwnds: readonly number[]) => {
    const requested = new Set(hwnds)
    for (const windowInfo of windows) {
      if (!requested.has(windowInfo.hwnd)) continue
      batchSelectionOwnersRef.current.set(windowInfo.hwnd, {
        identity: createWindowInfoIdentity(windowInfo),
        processStartedAt: scannerProcessGenerationByPid.get(windowInfo.pid)
      })
    }
  }, [scannerProcessGenerationByPid, windows])

  useLayoutEffect(() => {
    const currentByHwnd = new Map(windows.map(windowInfo => [windowInfo.hwnd, windowInfo]))
    const staleHwnds: number[] = []
    for (const hwnd of selectedWindows) {
      const current = currentByHwnd.get(hwnd)
      const remembered = batchSelectionOwnersRef.current.get(hwnd)
      if (!current) {
        staleHwnds.push(hwnd)
        continue
      }
      const currentIdentity = createWindowInfoIdentity(current)
      const currentProcessStartedAt = scannerProcessGenerationByPid.get(current.pid)
      if (
        remembered
        && (
          remembered.identity !== currentIdentity
          || (
            remembered.processStartedAt !== undefined
            && remembered.processStartedAt !== currentProcessStartedAt
          )
        )
      ) {
        staleHwnds.push(hwnd)
        continue
      }
      if (!remembered || (remembered.processStartedAt === undefined && currentProcessStartedAt !== undefined)) {
        batchSelectionOwnersRef.current.set(hwnd, {
          identity: currentIdentity,
          processStartedAt: currentProcessStartedAt
        })
      }
    }
    for (const hwnd of batchSelectionOwnersRef.current.keys()) {
      if (!selectedWindows.has(hwnd) || staleHwnds.includes(hwnd)) {
        batchSelectionOwnersRef.current.delete(hwnd)
      }
    }
    if (staleHwnds.length > 0) removeSelectedWindows(staleHwnds)
  }, [removeSelectedWindows, scannerProcessGenerationByPid, selectedWindows, windows])

  const toggleWindowSelection = useCallback((hwnd: number, gesture: WindowSelectionGesture = { toggle: true }) => {
    rememberBatchSelectionOwners(filteredWindowHwnds)
    selectBatchWindow(hwnd, filteredWindowHwnds, gesture)
  }, [filteredWindowHwnds, rememberBatchSelectionOwners, selectBatchWindow])

  const handleLassoWindowSelection = useCallback((hwnds: number[], gesture: WindowSelectionGesture) => {
    rememberBatchSelectionOwners(hwnds)
    selectWindowRectangle(hwnds, gesture)
  }, [rememberBatchSelectionOwners, selectWindowRectangle])

  const handleSelectAll = useCallback(() => {
    rememberBatchSelectionOwners(filteredWindowHwnds)
    selectAllWindows(filteredWindowHwnds)
  }, [filteredWindowHwnds, rememberBatchSelectionOwners, selectAllWindows])

  useEffect(() => {
    if (!active || rendersOnlyDetail || viewTab !== 'windows') return undefined
    const handler = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return
      if (isEditableKeyboardTarget(event.target)) return
      event.preventDefault()
      handleSelectAll()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [active, handleSelectAll, rendersOnlyDetail, viewTab])

  useEffect(() => {
    if (!active || rendersOnlyDetail) return
    const handler = () => {
      void runWindowBatchForHwnds(
        filteredWindows.map(windowInfo => windowInfo.hwnd),
        'focus',
        t('monitor.window.batch.commandPaletteFocus'),
        (hwnd) => executeExactForHwnd(hwnd, { operation: 'focus' }),
        {},
        { delayMs: WINDOW_BATCH_LIMITS.FOCUS_INTERVAL_MS }
      )
    }
    window.addEventListener('devhub:window-batch-focus-filtered', handler)
    return () => window.removeEventListener('devhub:window-batch-focus-filtered', handler)
  }, [active, executeExactForHwnd, filteredWindows, rendersOnlyDetail, runWindowBatchForHwnds, t])

  // Process groups: group filteredWindows by PID
  const processGroups = useMemo((): ProcessGroupData[] => {
    const groupMap = new Map<number, ProcessGroupData>()
    for (const w of filteredWindows) {
      let group = groupMap.get(w.pid)
      if (!group) {
        group = { pid: w.pid, processName: w.processName, windows: [] }
        groupMap.set(w.pid, group)
      }
      group.windows.push(w)
    }
    // Sort by window count descending, then by process name
    return Array.from(groupMap.values()).sort((a, b) => {
      if (b.windows.length !== a.windows.length) return b.windows.length - a.windows.length
      return a.processName.localeCompare(b.processName)
    })
  }, [filteredWindows])

  const togglePidExpanded = useCallback((pid: number) => {
    setExpandedPids(prev => {
      const next = new Set(prev)
      if (next.has(pid)) {
        next.delete(pid)
      } else {
        next.add(pid)
      }
      return next
    })
  }, [])

  const trustedResolvedWindowTargetRef = useRef<{
    selectionRevision: number
    target: WindowExactTarget
    windowInfo: WindowInfo
  } | null>(null)
  // Retain only a confirmed, same-target snapshot. Never treat it as live for
  // selection, handoff readiness, or operations after the inventory changes.
  useLayoutEffect(() => {
    const trusted = trustedResolvedWindowTargetRef.current
    if (!trusted || !strictInitialWindowTarget) return
    if (!windowInfoMatchesExactTarget(trusted.windowInfo, strictInitialWindowTarget)) {
      trustedResolvedWindowTargetRef.current = null
    } else if (strictInitialWindow) {
      trusted.windowInfo = strictInitialWindow
    }
  }, [strictInitialWindow, strictInitialWindowTarget])
  const selectedWindowState = useMemo(() => {
    if (strictInitialWindowTarget) {
      const previous = trustedResolvedWindowTargetRef.current?.windowInfo
      const retained = previous && windowInfoMatchesExactTarget(previous, strictInitialWindowTarget) ? previous : null
      return {
        windowInfo: strictInitialWindow ?? retained,
        replacementLocked: !strictInitialWindow && Boolean(retained)
      }
    }
    const currentWindow = windows.find(windowInfo => windowInfo.hwnd === selectedHwnd) ?? null
    if (selectedWindowSnapshot?.hwnd !== selectedHwnd) {
      return { windowInfo: currentWindow, replacementLocked: false }
    }
    const sameNumericOwner = currentWindow?.pid === selectedWindowSnapshot.pid
    const trustedTarget = trustedResolvedWindowTargetRef.current
    const currentOwnerGeneration = sameNumericOwner
      ? scannerProcessGenerationByPid.get(currentWindow.pid) ?? getWindowExactTargetLease(currentWindow)?.ownerProcessStartedAt
      : undefined
    const trustedGenerationChanged = sameNumericOwner
      && trustedTarget?.selectionRevision === selectionRevision
      && trustedTarget.target.hwnd === selectedWindowSnapshot.hwnd
      && trustedTarget.target.ownerPid === selectedWindowSnapshot.pid
      && currentOwnerGeneration !== trustedTarget.target.ownerProcessStartedAt
    const ownerIdentityChanged = sameNumericOwner
      && createWindowInfoIdentity(currentWindow) !== createWindowInfoIdentity(selectedWindowSnapshot)
    const replacementLocked = !sameNumericOwner || ownerIdentityChanged || trustedGenerationChanged
    return {
      windowInfo: replacementLocked ? selectedWindowSnapshot : currentWindow ?? selectedWindowSnapshot,
      replacementLocked
    }
  }, [scannerProcessGenerationByPid, selectedHwnd, selectedWindowSnapshot, selectionRevision, strictInitialWindow, strictInitialWindowTarget, windows])
  const selectedWindow = selectedWindowState.windowInfo
  const selectedWindowOwnerGeneration = selectedWindow
    ? scannerProcessGenerationByPid.get(selectedWindow.pid) ?? getWindowExactTargetLease(selectedWindow)?.ownerProcessStartedAt
    : undefined
  const selectedWindowOwnerResolutionKey = Number.isSafeInteger(selectedWindowOwnerGeneration)
    && Number(selectedWindowOwnerGeneration) > 0
    ? `generation:${Number(selectedWindowOwnerGeneration)}`
    : 'generation:missing'
  const selectedWindowKey = selectedWindow && !(strictInitialWindowTarget && selectedWindowState.replacementLocked)
    ? `${createWindowInfoIdentity(selectedWindow)}:${selectedWindowOwnerResolutionKey}:selection:${selectionRevision}`
    : null
  const activeWindowResolutionKeyRef = useRef(selectedWindowKey)
  activeWindowResolutionKeyRef.current = selectedWindowKey
  const selectedWindowPhysicalResolutionKey = selectedWindow
    ? `${createWindowInfoIdentity(selectedWindow)}:${selectedWindowOwnerResolutionKey}`
    : null
  const [resolvedWindowTarget, setResolvedWindowTarget] = useState<{
    windowKey: string
    target: WindowExactTarget
  } | null>(null)
  const [windowResolutionState, setWindowResolutionState] = useState<{
    windowKey: string
    status: WindowDetailResolutionStatus
    retryable: boolean
  } | null>(null)
  const windowResolutionAttemptsRef = useRef(new Map<string, number>())
  const windowResolutionInFlightRef = useRef(new Set<string>())
  const windowResolutionPendingRetryRef = useRef(new Set<string>())
  const windowResolutionRevisionRef = useRef(0)
  const lastWindowResolutionSelectionRef = useRef<string | null>(null)
  const [windowResolutionRetryRevision, setWindowResolutionRetryRevision] = useState(0)
  const rejectedReason = selectedWindow && rejectedWindow && windowInfoMatchesExactTarget(selectedWindow, rejectedWindow.target)
    ? rejectedWindow.reason : undefined
  const generationMismatch = selectedWindow?.ownerProcessStartedAt !== undefined && selectedWindowOwnerGeneration !== undefined
    && selectedWindow.ownerProcessStartedAt !== selectedWindowOwnerGeneration
  const selectedWindowResolutionStatus: WindowDetailResolutionStatus = selectedWindowState.replacementLocked
    ? windows.some(row => row.hwnd === selectedWindow?.hwnd) ? 'pid-reused' : 'window-missing'
    : generationMismatch ? 'pid-reused' : rejectedReason ?? (windowResolutionState?.windowKey === selectedWindowKey ? windowResolutionState.status : 'resolving')
  const selectedSnapshotOnly = selectedWindowResolutionStatus === 'pid-reused' || selectedWindowResolutionStatus === 'owner-exited'
    || selectedWindowResolutionStatus === 'window-missing'
  const selectedWindowTargetIdentity = selectedWindowResolutionStatus === 'resolved' && resolvedWindowTarget?.windowKey === selectedWindowKey
    ? resolvedWindowTarget.target
    : undefined
  const selectedWindowResolutionRetryable = !selectedSnapshotOnly && windowResolutionState?.windowKey === selectedWindowKey
    ? windowResolutionState.retryable
    : false
  useLayoutEffect(() => {
    if (!selectedWindow || rejectedReason || (selectedWindowResolutionStatus !== 'pid-reused' && selectedWindowResolutionStatus !== 'owner-exited')) return
    const target = getWindowExactTargetLease(selectedWindow)
    if (target) rejectWindow(target, selectionRevision, selectedWindowResolutionStatus)
  }, [rejectWindow, rejectedReason, selectedWindow, selectedWindowResolutionStatus, selectionRevision])

  useEffect(() => {
    if (!selectedWindow || !selectedWindowKey) {
      lastWindowResolutionSelectionRef.current = null
      setResolvedWindowTarget(null)
      setWindowResolutionState(null)
      return
    }
    if (windowDetailDrawerOpen && !rendersOnlyDetail) return
    const sourceTarget = getWindowExactTargetLease(selectedWindow)
    if (!sourceTarget) {
      setResolvedWindowTarget(current => current?.windowKey === selectedWindowKey ? null : current)
      setWindowResolutionState({ windowKey: selectedWindowKey, status: 'scanner-not-ready', retryable: true })
      return
    }
    if (lastWindowResolutionSelectionRef.current !== selectedWindowKey) {
      windowResolutionAttemptsRef.current.delete(selectedWindowKey)
      lastWindowResolutionSelectionRef.current = selectedWindowKey
    }
    if (resolvedWindowTarget?.windowKey === selectedWindowKey) return
    if (windowResolutionInFlightRef.current.has(selectedWindowKey)) {
      windowResolutionPendingRetryRef.current.add(selectedWindowKey)
      return
    }
    const attempts = windowResolutionAttemptsRef.current.get(selectedWindowKey) ?? 0
    if (attempts >= 3) return
    windowResolutionAttemptsRef.current.set(selectedWindowKey, attempts + 1)
    windowResolutionInFlightRef.current.add(selectedWindowKey)
    setWindowResolutionState({ windowKey: selectedWindowKey, status: 'resolving', retryable: false })
    const revision = ++windowResolutionRevisionRef.current
    const strictExpectedTarget = strictInitialWindowTarget?.hwnd === selectedWindow.hwnd
      && strictInitialWindowTarget.ownerPid === selectedWindow.pid
      ? strictInitialWindowTarget
      : undefined
    const trustedTarget = trustedResolvedWindowTargetRef.current
    const expectedTarget = strictExpectedTarget ?? (
      trustedTarget?.selectionRevision === selectionRevision
      && trustedTarget.target.hwnd === selectedWindow.hwnd
      && trustedTarget.target.ownerPid === selectedWindow.pid
        ? trustedTarget.target
        : sourceTarget
    )
    const existingResolution = selectedWindowPhysicalResolutionKey
      ? sharedWindowResolutionInFlight.get(selectedWindowPhysicalResolutionKey)
      : undefined
    const resolution = existingResolution ?? resolveWindowTarget(selectedWindow, expectedTarget)
    if (!existingResolution && selectedWindowPhysicalResolutionKey) {
      sharedWindowResolutionInFlight.set(selectedWindowPhysicalResolutionKey, resolution)
      void resolution.then(
        () => {
          if (sharedWindowResolutionInFlight.get(selectedWindowPhysicalResolutionKey) === resolution) {
            sharedWindowResolutionInFlight.delete(selectedWindowPhysicalResolutionKey)
          }
        },
        () => {
          if (sharedWindowResolutionInFlight.get(selectedWindowPhysicalResolutionKey) === resolution) {
            sharedWindowResolutionInFlight.delete(selectedWindowPhysicalResolutionKey)
          }
        }
      )
    }
    void resolution.then(result => {
      if (activeWindowResolutionKeyRef.current !== selectedWindowKey || windowResolutionRevisionRef.current !== revision) return
      const matchesObservedOwnerGeneration = selectedWindowOwnerGeneration === undefined
        || result.status !== 'resolved'
        || result.target.ownerProcessStartedAt === selectedWindowOwnerGeneration
      const matchesExpectedTarget = expectedTarget === undefined
        || result.status !== 'resolved'
        || (
          result.target.hwnd === expectedTarget.hwnd
          && result.target.ownerPid === expectedTarget.ownerPid
          && result.target.ownerProcessStartedAt === expectedTarget.ownerProcessStartedAt
          && result.target.fingerprintHash === expectedTarget.fingerprintHash
          && result.target.windowLeaseId === expectedTarget.windowLeaseId
        )
      if (
        result.status === 'resolved'
        && windowInfoMatchesExactTarget(selectedWindow, result.target)
        && matchesObservedOwnerGeneration
        && matchesExpectedTarget
      ) {
        trustedResolvedWindowTargetRef.current = { selectionRevision, target: result.target, windowInfo: selectedWindow }
        setResolvedWindowTarget({ windowKey: selectedWindowKey, target: result.target })
        setWindowResolutionState({ windowKey: selectedWindowKey, status: 'resolved', retryable: false })
      } else {
        setResolvedWindowTarget(current => current?.windowKey === selectedWindowKey ? null : current)
        setWindowResolutionState({
          windowKey: selectedWindowKey,
          status: result.status === 'resolved' ? 'pid-reused' : result.status,
          retryable: result.status === 'resolved' ? false : result.retryable
        })
      }
    }).catch(() => {
      if (activeWindowResolutionKeyRef.current === selectedWindowKey && windowResolutionRevisionRef.current === revision) {
        setResolvedWindowTarget(current => current?.windowKey === selectedWindowKey ? null : current)
        setWindowResolutionState({ windowKey: selectedWindowKey, status: 'scanner-not-ready', retryable: true })
      }
    }).finally(() => {
      windowResolutionInFlightRef.current.delete(selectedWindowKey)
      if (windowResolutionPendingRetryRef.current.delete(selectedWindowKey)) {
        setWindowResolutionRetryRevision(current => current + 1)
      }
    })
  }, [rendersOnlyDetail, resolveWindowTarget, resolvedWindowTarget, selectedWindow, selectedWindowKey, selectedWindowOwnerGeneration, selectedWindowPhysicalResolutionKey, selectionRevision, strictInitialWindowTarget, windowDetailDrawerOpen, windowResolutionRetryRevision, windows])
  const closeSelectedWindow = useCallback(() => {
    if (initialTarget?.kind === 'hwnd' && onRequestClose) {
      onRequestClose()
      return
    }
    selectWindow(null)
  }, [initialTarget?.kind, onRequestClose, selectWindow])

  const retrySelectedWindowResolution = useCallback(() => {
    if (!selectedWindowKey) return
    if (windowResolutionInFlightRef.current.has(selectedWindowKey)) return
    windowResolutionAttemptsRef.current.delete(selectedWindowKey)
    windowResolutionPendingRetryRef.current.delete(selectedWindowKey)
    setResolvedWindowTarget(current => current?.windowKey === selectedWindowKey ? null : current)
    setWindowResolutionState({ windowKey: selectedWindowKey, status: 'resolving', retryable: false })
    setWindowResolutionRetryRevision(current => current + 1)
  }, [selectedWindowKey])

  const refreshSelectedWindowDetail = useCallback(() => {
    retrySelectedWindowResolution()
  }, [retrySelectedWindowResolution])

  const selectedWindowExactActionAvailable = !selectedWindowState.replacementLocked
    && selectedWindowResolutionStatus === 'resolved'
    && selectedWindowTargetIdentity !== undefined
  const selectedRenderedHwnd = selectedWindowState.replacementLocked
    ? null
    : selectedWindowSnapshot
    ? windows.some(windowInfo => (
        windowInfo.hwnd === selectedWindowSnapshot.hwnd
        && windowInfo.pid === selectedWindowSnapshot.pid
      ))
      ? selectedHwnd
      : null
    : selectedHwnd
  const selectedWindowExactActionUnavailableReason = getWindowResolutionMessage(selectedWindowResolutionStatus, t)
  const exactTargetForRenderedWindow = useCallback((windowInfo: WindowInfo) => {
    const expectedTarget = selectedWindowTargetIdentity
    return expectedTarget && windowInfoMatchesExactTarget(windowInfo, expectedTarget)
      ? expectedTarget
      : undefined
  }, [selectedWindowTargetIdentity])
  const handleRenderedWindowOperation = useCallback(async (kind: WindowOperationKind, windowInfo: WindowInfo) => {
    await handleWindowOperation(kind, windowInfo, exactTargetForRenderedWindow(windowInfo))
  }, [exactTargetForRenderedWindow, handleWindowOperation])
  const handleWindowDetailOperation = handleRenderedWindowOperation

  const focusWindowRelationshipPanel = useCallback(() => {
    windowRelationshipPanelRef.current?.scrollIntoView?.({ block: 'start', behavior: motionAwareScrollBehavior() })
    windowRelationshipPanelRef.current?.focus({ preventScroll: true })
  }, [])

  const openSelectedWindowGlobalTopology = useCallback(() => {
    if (!selectedWindow) return
    openWindowInGlobalTopology(selectedWindow.hwnd)
  }, [selectedWindow])

  const openWindowAttachedTopology = useCallback((hwnd: number) => {
    selectWindow(hwnd)
    window.setTimeout(focusWindowRelationshipPanel, 0)
  }, [focusWindowRelationshipPanel, selectWindow])

  const windowTourTarget = selectedSnapshotOnly
    ? null
    : selectedWindow ?? filteredWindows[0] ?? windows[0] ?? null

  const openTourRelationshipView = useCallback(() => {
    if (!windowTourTarget) return
    setViewTab('windows')
    openWindowAttachedTopology(windowTourTarget.hwnd)
  }, [openWindowAttachedTopology, windowTourTarget])

  const showTourOperationMatrix = useCallback(() => {
    if (!windowTourTarget) return
    setViewTab('windows')
    setViewMode('cards')
    selectWindow(windowTourTarget.hwnd)
  }, [selectWindow, windowTourTarget])

  const toggleTourTopmost = useCallback(() => {
    if (!windowTourTarget) return
    void handleRenderedWindowOperation('toggle-always-on-top', windowTourTarget)
  }, [handleRenderedWindowOperation, windowTourTarget])

  const scanFailure = refreshState.retryable && !refreshState.pending
    ? `${refreshState.stale ? t('monitor.window.retainedSnapshot') : tx('initialization.scannerState.failed', { label: t('initialization.scanners.windows') })} (${refreshState.code ?? 'E_SCAN_FAILED'})`
    : undefined
  const firstPullPending = !initialHydrated && !scannerWindowsReady && refreshState.revision === 0
  const inventoryUnavailable = windows.length === 0 && (firstPullPending || refreshState.pending || Boolean(scanFailure))
  const stats = {
    total: windows.length,
    minimized: windows.filter(w => w.isMinimized).length,
    active: windows.filter(w => !w.isMinimized).length,
    groups: groups.length,
    systemCount: windows.filter(w => w.isSystemWindow).length,
    processCount: new Set(windows.map(w => w.pid)).size,
    aiToolCount: aiWindows.length
  }

  // Tab items
  const tabItems: { key: 'windows' | 'groups' | 'layouts'; label: string; icon: React.ReactNode; count: number }[] = [
    { key: 'windows', label: t('monitor.tab.window'), icon: <WindowIcon size={16} />, count: windows.length },
    { key: 'groups', label: t('sidebar.groups'), icon: <FolderIcon size={16} />, count: groups.length },
    { key: 'layouts', label: t('monitor.window.tabs.layouts'), icon: <GridIcon size={16} />, count: layouts.length }
  ]

  if (rendersOnlyDetail) {
    return (
      <div className="h-full min-h-0 bg-surface-950" data-testid="window-detail-only-root">
        {selectedWindow ? (
          <RightSlideDetailHost
            embedded
            label={t('monitor.window.detail.title')}
            onClose={closeSelectedWindow}
            resizeLabel={t('drawer.resize', 'Resize {{slot}} drawer').replace('{{slot}}', t('monitor.window.detail.title'))}
            testId="window-detail"
          >
            <WindowDetailContent
              windowInfo={selectedWindow}
              targetIdentity={selectedWindowTargetIdentity}
              resolutionStatus={selectedWindowResolutionStatus}
              resolutionRetryable={selectedWindowResolutionRetryable}
              operationContext={getOperationContext(selectedWindow)}
              isTopmost={topmostSnapshotReady ? isTopmostWindow(topmostWindows, selectedWindow) : null}
              isRefreshing={isScanning}
              panelRef={windowRelationshipPanelRef}
              onRetryResolution={retrySelectedWindowResolution}
              onRefresh={refreshSelectedWindowDetail}
              onRunOperation={handleWindowDetailOperation}
              onOpenGlobalTopology={openSelectedWindowGlobalTopology}
              onClose={closeSelectedWindow}
            />
          </RightSlideDetailHost>
        ) : (
          <div data-testid="window-detail-empty" className="flex h-full min-h-[12rem] items-center justify-center p-6 text-center text-sm text-text-muted">
            {initialHydrated ? t('monitor.window.detail.empty') : t('common.loading')}
          </div>
        )}
        {windowBatchConfirm && (
          <BatchConfirmDialog
            confirmText={windowBatchConfirm.confirmText}
            isOpen
            kind={windowBatchConfirm.kind}
            message={windowBatchConfirm.message}
            targetSummary={windowBatchConfirm.targetSummary}
            title={windowBatchConfirm.title}
            variant={windowBatchConfirm.variant}
            onCancel={handleCancelWindowBatchConfirmation}
            onConfirm={handleConfirmWindowBatchConfirmation}
          />
        )}
      </div>
    )
  }

  return (
    <div
      className="relative h-full min-h-0 overflow-hidden flex flex-col bg-surface-950"
      data-testid="window-monitor-root"
      data-window-monitor-capabilities="cards,list,process,wall,groups,layouts,batch,scanner-live"
      data-window-refresh-revision={refreshState.revision}
      data-window-refresh-pending={refreshState.pending}
      data-window-refresh-stale={refreshState.stale}
      data-window-refresh-retryable={refreshState.retryable}
      data-window-refresh-code={refreshState.code ?? ''}
    >
      {(inventoryUnavailable || refreshState.pending || scanFailure) && (
        <span className={scanFailure || inventoryUnavailable ? 'shrink-0 px-5 py-2 text-xs text-warning' : 'sr-only'} role="status" aria-live="polite">
          {scanFailure ?? t('common.loading')}
        </span>
      )}
      <MonitorPageHeader
        testId="window-view-header"
        icon={<WindowIcon size={20} className="text-accent" />}
        title={t('monitor.window.title')}
        metadata={<div className="flex items-center gap-3 whitespace-nowrap">
          <span className="font-mono">{tx('monitor.window.count.windows', { count: windows.length })}</span>
          <span>{isScanning ? t('common.loading') : t('monitor.window.subtitle', 'WINDOW MANAGER')}</span>
        </div>}
        actions={<>
          <button
            type="button"
            onClick={() => scan(showSystemWindows)}
            disabled={isScanning}
            className={`
              btn-icon bg-surface-800 border border-surface-700 transition-all duration-200
              ${isScanning
                ? 'opacity-50 text-accent'
                : 'text-text-secondary hover:bg-surface-700 hover:border-surface-600 hover:text-text-primary'
              }
            `}
            title={t('common.refresh')}
          >
            <RefreshIcon size={18} className={isScanning ? 'animate-spin' : ''} />
          </button>
          <PanelDetachButton surface="window" />
        </>}
        tools={<>
          <div className="window-view-tabs flex items-center gap-1" role="group" aria-label={t('monitor.window.title')}>
            {tabItems.map((tab) => (
              <button
                type="button"
                key={tab.key}
                data-window-tab={tab.key}
                aria-pressed={viewTab === tab.key}
                onClick={() => setViewTab(tab.key)}
                className={`
                  flex items-center gap-2 px-4 py-2 text-sm font-medium content-tab-transition
                  whitespace-nowrap flex-shrink-0
                  ${viewTab === tab.key
                    ? 'bg-accent/15 text-accent border-l-2 border-accent'
                    : 'text-text-secondary hover:bg-surface-800 hover:text-text-primary border-l-2 border-transparent'
                  }
                `}
                style={{ borderRadius: '2px' }}
              >
                {tab.icon}
                <span>{tab.label}</span>
                <span
                  className={`
                    text-xs px-1.5 py-0.5 font-mono
                    ${viewTab === tab.key ? 'bg-accent/20' : 'bg-surface-700'}
                   radius-sm`}
                >
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {viewTab === 'windows' && (
            <div className="window-view-search relative">
              <SearchIcon
                size={16}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
              />
              <input
                type="text"
                aria-label={t('monitor.window.search')}
                placeholder={t('monitor.window.search')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="window-view-search-input pl-10 pr-4 py-2 w-56 max-w-full bg-surface-800 border border-surface-700 text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent/50 radius-sm"
              />
            </div>
          )}

          {viewTab === 'windows' && (
            <ViewModeToggle
              modes={[
                { key: 'cards', icon: <GridIcon size={16} />, label: t('monitor.window.view.cards') },
                { key: 'list', icon: <ListIcon size={16} />, label: t('monitor.window.view.list') },
                { key: 'process', icon: <ProcessIcon size={16} />, label: t('monitor.window.view.process') },
                { key: 'wall', icon: <WindowIcon size={16} />, label: t('monitor.window.view.wall') }
              ]}
              current={viewMode}
              onChange={(mode) => setViewMode(mode as typeof viewMode)}
            />
          )}

          {viewTab === 'windows' && (
            <button
              type="button"
              onClick={() => { void scan(!showSystemWindows) }}
              disabled={isScanning}
              aria-pressed={showSystemWindows}
              className={`
                flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-all duration-200 border-l-2 whitespace-nowrap
                ${showSystemWindows
                  ? 'bg-warning/20 text-warning border-warning'
                  : 'bg-surface-800 text-text-muted border-surface-600 hover:bg-surface-700 hover:text-text-secondary'
                }
               radius-sm`}
              title={showSystemWindows
                ? t('monitor.window.system.hide')
                : t('monitor.window.system.show')}
            >
              <EyeIcon size={14} />
              {showSystemWindows
                ? t('monitor.window.system.hide')
                : t('monitor.window.system.label')}
            </button>
          )}

          {viewTab === 'windows' && selectedWindows.size > 0 && (
            <button
              type="button"
              onClick={() => setShowCreateGroup(true)}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium whitespace-nowrap bg-accent/20 text-accent hover:bg-accent hover:text-white transition-all duration-200 border-l-2 border-accent radius-sm"
            >
              <PlusIcon size={14} />
              {t('sidebar.createGroup')} ({selectedWindows.size})
            </button>
          )}

          {(viewTab === 'groups' || viewTab === 'windows') && windows.length > 0 && (
            <button
              type="button"
              onClick={() => setShowSaveLayout(true)}
              className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium whitespace-nowrap bg-success/20 text-success hover:bg-success hover:text-white transition-all duration-200 border-l-2 border-success radius-sm"
            >
              <FolderIcon size={14} />
              {t('monitor.window.actions.saveLayout')}
            </button>
          )}
        </>}
      />

      {viewTab === 'windows' && (
        <WindowModuleTour
          isOpen={isWindowTourOpen}
          stepIndex={windowTourStep}
          windowCount={windows.length}
          operationCount={WINDOW_OPERATION_CATALOG.length}
          targetWindow={windowTourTarget}
          unavailableReason={selectedSnapshotOnly ? selectedWindowExactActionUnavailableReason : !windowTourTarget ? scanFailure : undefined}
          isTargetTopmost={isTopmostWindow(topmostWindows, windowTourTarget)}
          onStepChange={setWindowTourStep}
          onDismiss={dismissWindowTour}
          onOpenRelationshipView={openTourRelationshipView}
          onShowOperationMatrix={showTourOperationMatrix}
          onToggleTopmost={toggleTourTopmost}
        />
      )}

      {/* Statistics (only for windows tab) */}
      {viewTab === 'windows' && (
        <div className="flex-shrink-0 px-5 py-3 border-b border-surface-700/50">
          <div className="stat-grid">
            <StatCard
              compact
              icon={<WindowIcon size={16} className="text-info" />}
              label={t('monitor.window.stats.total')}
              value={stats.total}
              color="info"
            />
            <StatCard
              compact
              icon={<CheckIcon size={16} className="text-success" />}
              label={t('monitor.window.stats.active')}
              value={stats.active}
              color="success"
            />
            <StatCard
              compact
              icon={<AlertIcon size={16} className="text-warning" />}
              label={t('drawer.popoutManager.state.minimized')}
              value={stats.minimized}
              color="warning"
            />
            <StatCard
              compact
              icon={<AIIcon size={16} className="text-blue-400" />}
              label={t('heroStats.aiTools')}
              value={stats.aiToolCount}
              color="info"
            />
          </div>
        </div>
      )}

      {/* Batch Operations Toolbar */}
      {viewTab === 'windows' && (
        <BatchToolbar
          selectedCount={selectedWindows.size}
          totalCount={filteredWindows.length}
          onSelectAll={handleSelectAll}
          onFocusAll={handleBatchFocus}
          onTile={handleBatchTile}
          onCascade={handleBatchCascade}
          onStack={handleBatchStack}
          onRestorePrevious={handleRestorePreviousLayout}
          onToggleTopmostAll={handleBatchToggleTopmost}
          onScreenshotAll={handleBatchScreenshot}
          onMinimizeAll={handleBatchMinimize}
          onRestoreAll={handleBatchRestore}
          onCloseAll={handleBatchClose}
          onClearSelection={clearWindowSelection}
        />
      )}

      {viewTab === 'windows' && (
        <BatchProgressToast
          actionLabel={windowBatchActionLabel}
          cancelRequested={windowBatchCancelRequested}
          progress={windowBatchProgress}
          onCancel={handleCancelWindowBatch}
          onDismiss={handleDismissWindowBatchProgress}
          onRetryFailed={handleRetryFailedWindowBatch}
        />
      )}

      {windowBatchConfirm && (
        <BatchConfirmDialog
          confirmText={windowBatchConfirm.confirmText}
          isOpen
          kind={windowBatchConfirm.kind}
          message={windowBatchConfirm.message}
          targetSummary={windowBatchConfirm.targetSummary}
          title={windowBatchConfirm.title}
          variant={windowBatchConfirm.variant}
          onCancel={handleCancelWindowBatchConfirmation}
          onConfirm={handleConfirmWindowBatchConfirmation}
        />
      )}

      {/* Selected Window Relationship */}
      {viewTab === 'windows' && selectedWindow && !windowDetailDrawerOpen && (
        <RightSlideDetailHost
          label={t('monitor.window.detail.title')}
          onClose={closeSelectedWindow}
          resizeLabel={t('drawer.resize', 'Resize {{slot}} drawer').replace('{{slot}}', t('monitor.window.detail.title'))}
          testId="window-detail"
        >
          <WindowDetailContent
            windowInfo={selectedWindow}
            targetIdentity={selectedWindowTargetIdentity}
            resolutionStatus={selectedWindowResolutionStatus}
            resolutionRetryable={selectedWindowResolutionRetryable}
            operationContext={getOperationContext(selectedWindow)}
            isTopmost={topmostSnapshotReady ? isTopmostWindow(topmostWindows, selectedWindow) : null}
            isRefreshing={isScanning}
            panelRef={windowRelationshipPanelRef}
            onRetryResolution={retrySelectedWindowResolution}
            onRefresh={refreshSelectedWindowDetail}
            onRunOperation={handleWindowDetailOperation}
            onOpenGlobalTopology={openSelectedWindowGlobalTopology}
            onClose={closeSelectedWindow}
          />
        </RightSlideDetailHost>
      )}

      {/* Content */}
      <div className="relative flex min-h-0 flex-1 flex-col" data-window-content={viewTab}>
        <div
          key={viewTab}
          data-testid="window-view-switch-cue"
          data-active-view={viewTab}
          className="resident-switch-cue pointer-events-none"
          aria-hidden="true"
        />
      <LassoSelect
        className="flex-1 overflow-y-auto p-5"
        enabled={viewTab === 'windows'}
        onSelect={handleLassoWindowSelection}
      >
        {viewTab === 'windows' && viewMode === 'cards' && (
          <div className="space-y-6">
            {/* AI Windows Pinned Section */}
            {filteredAIWindows.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <AIIcon size={16} className="text-blue-400" />
                  <span
                    className="text-xs font-bold uppercase tracking-wider text-blue-400"
                    style={{ fontFamily: 'var(--font-display)' }}
                  >
                    {t('monitor.labels.aiTools', 'AI Tools')} ({filteredAIWindows.length})
                  </span>
                  <div className="flex-1 h-px bg-blue-500/20" />
                </div>
                <div className="monitor-card-grid" style={{ display: 'grid', gap: 'var(--density-grid-gap, 8px)' }}>
                  {filteredAIWindows.map((win, index) => (
                    <ProcessCardErrorBoundary key={win.hwnd} pid={win.pid} processName={win.processName}>
                      <AIWindowCard
                        window={win}
                        graphAriaLabel={t('monitor.window.actions.relationshipGraphAria').replace('{{hwnd}}', String(win.hwnd))}
                        task={getAITaskForWindow(win)}
                        displayName={getAIWindowDisplayName(win)}
                        monitorState={getAIWindowMonitorState(win)}
                        isSelected={selectedRenderedHwnd === win.hwnd}
                        isChecked={selectedWindows.has(win.hwnd)}
                        operationContext={getOperationContext(win)}
                        exactTargetAvailable={exactTargetForRenderedWindow(win) !== undefined}
                        exactActionUnavailableReason={selectedWindowExactActionUnavailableReason}
                        onSelect={() => selectWindow(win.hwnd)}
                        onShowGraph={() => openWindowAttachedTopology(win.hwnd)}
                        onFocus={() => { void handleRenderedWindowOperation('focus', win) }}
                        onToggleCheck={(gesture) => toggleWindowSelection(win.hwnd, gesture)}
                        onRename={(name) => handleAIWindowRename(win, name)}
                        onMinimize={() => { void handleRenderedWindowOperation('minimize', win) }}
                        onMaximize={() => { void handleRenderedWindowOperation('maximize', win) }}
                        onRestore={() => { void handleRenderedWindowOperation('restore', win) }}
                        onClose={() => { void handleRenderedWindowOperation('close', win) }}
                        onSetTopmost={handleSetWindowTopmost}
                        onSetOpacity={handleSetWindowOpacity}
                        onRunOperation={handleRenderedWindowOperation}
                        index={index}
                      />
                    </ProcessCardErrorBoundary>
                  ))}
                </div>
              </div>
            )}

            {/* Regular Windows */}
            {(filteredAIWindows.length > 0 && filteredRegularWindows.length > 0) && (
              <div className="flex items-center gap-2">
                <WindowIcon size={16} className="text-text-muted" />
                <span
                  className="text-xs font-bold uppercase tracking-wider text-text-muted"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('monitor.window.otherWindows')} ({filteredRegularWindows.length})
                </span>
                <div className="flex-1 h-px bg-surface-700" />
              </div>
            )}

            <div className="monitor-card-grid" style={{ display: 'grid', gap: 'var(--density-grid-gap, 8px)' }}>
              {filteredRegularWindows.map((window, index) => (
                <ProcessCardErrorBoundary key={window.hwnd} pid={window.pid} processName={window.processName}>
                    <WindowCard
                      window={window}
                      graphAriaLabel={t('monitor.window.actions.relationshipGraphAria').replace('{{hwnd}}', String(window.hwnd))}
                      isSelected={selectedRenderedHwnd === window.hwnd}
                      isChecked={selectedWindows.has(window.hwnd)}
                      isTopmost={isTopmostWindow(topmostWindows, window)}
                      operationContext={getOperationContext(window)}
                    exactTargetAvailable={exactTargetForRenderedWindow(window) !== undefined}
                    exactActionUnavailableReason={selectedWindowExactActionUnavailableReason}
                    onSelect={() => selectWindow(window.hwnd)}
                    onShowGraph={() => openWindowAttachedTopology(window.hwnd)}
                    onFocus={() => { void handleRenderedWindowOperation('focus', window) }}
                    onToggleCheck={(gesture) => toggleWindowSelection(window.hwnd, gesture)}
                    onRunOperation={handleRenderedWindowOperation}
                    index={index}
                  />
                </ProcessCardErrorBoundary>
              ))}
              {filteredWindows.length === 0 && !inventoryUnavailable && (
                <div className="col-span-full">
                  <EmptyState
                    icon={<SearchIcon size={40} className="text-text-muted" />}
                    title={t('monitor.window.empty.title')}
                    description={searchQuery
                      ? t('monitor.port.empty.trySearch')
                      : t('monitor.window.empty.description')}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {viewTab === 'windows' && viewMode === 'list' && (
          <div className="space-y-4">
            {/* AI Windows Pinned Section (List) */}
            {filteredAIWindows.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <AIIcon size={16} className="text-blue-400" />
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-400" style={{ fontFamily: 'var(--font-display)' }}>
                    {t('monitor.labels.aiTools', 'AI Tools')} ({filteredAIWindows.length})
                  </span>
                  <div className="flex-1 h-px bg-blue-500/20" />
                </div>
                <div className="space-y-1">
                  {filteredAIWindows.map((win, index) => (
                    <ProcessCardErrorBoundary key={win.hwnd} pid={win.pid} processName={win.processName}>
                      <AIWindowCard
                        window={win}
                        graphAriaLabel={t('monitor.window.actions.relationshipGraphAria').replace('{{hwnd}}', String(win.hwnd))}
                        task={getAITaskForWindow(win)}
                        displayName={getAIWindowDisplayName(win)}
                        monitorState={getAIWindowMonitorState(win)}
                        isSelected={selectedRenderedHwnd === win.hwnd}
                        isChecked={selectedWindows.has(win.hwnd)}
                        operationContext={getOperationContext(win)}
                        exactTargetAvailable={exactTargetForRenderedWindow(win) !== undefined}
                        exactActionUnavailableReason={selectedWindowExactActionUnavailableReason}
                        onSelect={() => selectWindow(win.hwnd)}
                        onShowGraph={() => openWindowAttachedTopology(win.hwnd)}
                        onFocus={() => { void handleRenderedWindowOperation('focus', win) }}
                        onToggleCheck={(gesture) => toggleWindowSelection(win.hwnd, gesture)}
                        onRename={(name) => handleAIWindowRename(win, name)}
                        onMinimize={() => { void handleRenderedWindowOperation('minimize', win) }}
                        onMaximize={() => { void handleRenderedWindowOperation('maximize', win) }}
                        onRestore={() => { void handleRenderedWindowOperation('restore', win) }}
                        onClose={() => { void handleRenderedWindowOperation('close', win) }}
                        onSetTopmost={handleSetWindowTopmost}
                        onSetOpacity={handleSetWindowOpacity}
                        onRunOperation={handleRenderedWindowOperation}
                        index={index}
                      />
                    </ProcessCardErrorBoundary>
                  ))}
                </div>
              </div>
            )}

            {/* Regular Windows (List) */}
            {(filteredAIWindows.length > 0 && filteredRegularWindows.length > 0) && (
              <div className="flex items-center gap-2 mt-2">
                <WindowIcon size={16} className="text-text-muted" />
                <span className="text-xs font-bold uppercase tracking-wider text-text-muted" style={{ fontFamily: 'var(--font-display)' }}>
                  {t('monitor.window.otherWindows')} ({filteredRegularWindows.length})
                </span>
                <div className="flex-1 h-px bg-surface-700" />
              </div>
            )}

            <div className="space-y-1">
              {filteredRegularWindows.map((window, index) => (
                <ProcessCardErrorBoundary key={window.hwnd} pid={window.pid} processName={window.processName}>
                    <WindowItem
                      window={window}
                      isSelected={selectedRenderedHwnd === window.hwnd}
                      isChecked={selectedWindows.has(window.hwnd)}
                      isTopmost={isTopmostWindow(topmostWindows, window)}
                      operationContext={getOperationContext(window)}
                    exactTargetAvailable={exactTargetForRenderedWindow(window) !== undefined}
                    exactActionUnavailableReason={selectedWindowExactActionUnavailableReason}
                    onSelect={() => selectWindow(window.hwnd)}
                    onFocus={() => { void handleRenderedWindowOperation('focus', window) }}
                    onToggleCheck={(gesture) => toggleWindowSelection(window.hwnd, gesture)}
                    onRunOperation={handleRenderedWindowOperation}
                    index={index}
                  />
                </ProcessCardErrorBoundary>
              ))}
              {filteredWindows.length === 0 && !inventoryUnavailable && (
                <EmptyState
                  icon={<SearchIcon size={40} className="text-text-muted" />}
                  title={t('monitor.window.empty.title')}
                  description={searchQuery
                    ? t('monitor.port.empty.trySearch')
                    : t('monitor.window.empty.description')}
                />
              )}
            </div>
          </div>
        )}

        {viewTab === 'windows' && viewMode === 'process' && (
          <div className="space-y-3">
            {processGroups.map((group, index) => (
              <ProcessGroupCard
                key={group.pid}
                group={group}
                isExpanded={expandedPids.has(group.pid)}
                onToggleExpand={() => togglePidExpanded(group.pid)}
                selectedHwnd={selectedRenderedHwnd}
                selectedWindows={selectedWindows}
                getOperationContext={getOperationContext}
                exactTargetAvailable={selectedWindowExactActionAvailable}
                exactActionUnavailableReason={selectedWindowExactActionUnavailableReason}
                onSelectWindow={(hwnd) => selectWindow(hwnd)}
                onFocusWindow={(hwnd) => executeExactForHwnd(hwnd, { operation: 'focus' })}
                onToggleCheck={(hwnd, gesture) => toggleWindowSelection(hwnd, gesture)}
                onRunOperation={handleRenderedWindowOperation}
                index={index}
              />
            ))}
            {processGroups.length === 0 && !inventoryUnavailable && (
              <EmptyState
                icon={<SearchIcon size={40} className="text-text-muted" />}
                title={t('monitor.window.empty.title')}
                description={searchQuery
                  ? t('monitor.port.empty.trySearch')
                  : t('monitor.window.empty.description')}
              />
            )}
          </div>
        )}

        {active && viewTab === 'windows' && viewMode === 'wall' && !inventoryUnavailable && (
          <ThumbnailWall
            windows={filteredWindows}
            selectedHwnd={selectedRenderedHwnd}
            selectedWindows={selectedWindows}
            getDisplayName={getAIWindowDisplayName}
            onSelectWindow={(hwnd) => selectWindow(hwnd)}
            onToggleWindowSelection={(hwnd, gesture) => toggleWindowSelection(hwnd, gesture)}
            getExactActionState={(windowInfo) => ({
              available: exactTargetForRenderedWindow(windowInfo) !== undefined,
              reason: selectedWindowExactActionUnavailableReason
            })}
            onRunOperation={handleRenderedWindowOperation}
          />
        )}

        {viewTab === 'groups' && (
          <div className="space-y-4">
            {groups.map((group, index) => (
              <WindowGroupCard
                key={group.id}
                group={group}
                isSelected={selectedGroupId === group.id}
                onSelect={() => selectGroup(group.id)}
                onFocusGroup={() => withFeedback(
                  () => focusGroup(group.id),
                  tx('monitor.window.groups.focused', { name: group.name }),
                  t('monitor.window.groups.focusFailed')
                )}
                onMinimizeGroup={() => withFeedback(
                  () => minimizeGroup(group.id),
                  tx('monitor.window.groups.minimized', { name: group.name }),
                  t('monitor.window.groups.minimizeFailed')
                )}
                onCloseGroup={() => { void requestExactBatchClose(group.windows.map(windowInfo => windowInfo.hwnd)) }}
                onRename={(newName) => withFeedback(
                  () => renameGroup(group.id, newName),
                  tx('monitor.window.groups.renamed', { name: newName }),
                  t('monitor.window.groups.renameFailed')
                )}
                onRemove={() => withFeedback(
                  () => removeGroup(group.id),
                  tx('monitor.window.groups.deleted', { name: group.name }),
                  t('monitor.window.groups.deleteFailed')
                )}
                index={index}
              />
            ))}
            {groups.length === 0 && (
              <EmptyState
                icon={<FolderIcon size={40} className="text-text-muted" />}
                title={t('monitor.window.groups.emptyTitle')}
                description={t('monitor.window.groups.emptyDescription')}
              />
            )}
          </div>
        )}

        {viewTab === 'layouts' && (
          <div className="space-y-4">
            {layouts.map((layout, index) => (
              <LayoutCard
                key={layout.id}
                layout={layout}
                onRestore={() => withFeedback(
                  () => restoreLayout(layout.id),
                  tx('monitor.window.layouts.restored', { name: layout.name }),
                  t('monitor.window.layouts.restoreFailed')
                )}
                onRemove={() => withFeedback(
                  () => removeLayout(layout.id),
                  tx('monitor.window.layouts.deleted', { name: layout.name }),
                  t('monitor.window.layouts.deleteFailed')
                )}
                index={index}
              />
            ))}
            {layouts.length === 0 && (
              <EmptyState
                icon={<GridIcon size={40} className="text-text-muted" />}
                title={t('monitor.window.layouts.emptyTitle')}
                description={t('monitor.window.layouts.emptyDescription')}
              />
            )}
          </div>
        )}
      </LassoSelect>
      </div>

      {/* Create Group Dialog */}
      {showCreateGroup && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 animate-fade-in">
          <div
            className="bg-surface-900 p-6 w-[min(420px,calc(100vw-2rem))] mx-4 border-2 border-surface-700 shadow-2xl relative radius-md"
          >
            {/* Diagonal decoration */}
            <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none radius-md" />

            <div className="flex items-center gap-3 mb-6 relative z-10">
              <div
                className="w-10 h-10 bg-accent/20 flex items-center justify-center border-l-3 border-accent radius-sm"
              >
                <FolderIcon size={20} className="text-accent" />
              </div>
              <div>
                <h3
                  className="text-gold font-bold uppercase tracking-wider whitespace-nowrap"
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: '14px',
                    transform: 'rotate(-1deg)',
                    transformOrigin: 'left center'
                  }}
                >
                  {t('monitor.window.groups.createTitle')}
                </h3>
                <p className="text-xs text-text-muted">{t('monitor.window.groups.createDescription')}</p>
              </div>
            </div>

            <input
              type="text"
              placeholder={t('monitor.window.groups.namePlaceholder')}
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              autoFocus
              className="w-full px-4 py-3 bg-surface-800 border-2 border-surface-600 text-text-primary placeholder-text-muted focus:outline-none focus:border-accent relative z-10 radius-sm"
            />

            <div
              className="flex items-center gap-2 mt-3 p-3 bg-surface-800/50 border-l-3 border-success relative z-10 radius-sm"
            >
              <CheckIcon size={18} className="text-success" />
              <span className="text-sm text-text-secondary">
                {translateWindowText(locale, 'monitor.window.groups.selectedCount', {
                  count: selectedWindows.size,
                })}
              </span>
            </div>

            <div className="flex justify-end gap-3 mt-6 relative z-10">
              <button
                onClick={() => setShowCreateGroup(false)}
                className="px-5 py-2.5 text-text-secondary hover:bg-surface-800 transition-colors radius-sm"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleCreateGroup}
                disabled={!newGroupName.trim()}
                className="px-5 py-2.5 bg-accent text-white font-medium hover:bg-accent-600 disabled:opacity-50 disabled:cursor-not-allowed transition-all border-l-2 border-accent-400 radius-sm"
              >
                {t('sidebar.createGroup')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Layout Dialog */}
      {showSaveLayout && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 animate-fade-in">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="save-window-layout-title"
            data-testid="save-window-layout-dialog"
            className="relative flex max-h-[calc(100vh-2rem)] w-[min(32rem,calc(100vw-2rem))] flex-col overflow-hidden border-2 border-surface-700 bg-surface-900 shadow-2xl radius-md"
          >
            {/* Diagonal decoration */}
            <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none radius-md" />

            <div className="relative z-10 flex shrink-0 items-center gap-3 border-b border-surface-700 px-5 py-4 pr-14 sm:px-6">
              <div
                className="w-10 h-10 bg-success/20 flex items-center justify-center border-l-3 border-success radius-sm"
              >
                <GridIcon size={20} className="text-success" />
              </div>
              <div>
                <h3
                  id="save-window-layout-title"
                  className="text-gold font-bold uppercase tracking-wider whitespace-nowrap"
                  style={{
                    fontFamily: 'var(--font-display)',
                    fontSize: '14px',
                    transform: 'rotate(-1deg)',
                    transformOrigin: 'left center'
                  }}
                >
                  {t('monitor.window.layouts.saveTitle')}
                </h3>
                <p className="text-xs text-text-muted">{t('monitor.window.layouts.saveDescription')}</p>
              </div>
              <button
                type="button"
                aria-label={t('monitor.window.layouts.closeSaveDialog')}
                onClick={() => setShowSaveLayout(false)}
                className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center text-text-muted hover:bg-surface-800 hover:text-text-primary radius-sm"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <div data-testid="save-window-layout-scroll-body" className="relative z-10 min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6">
              <input
                type="text"
                placeholder={t('monitor.window.layouts.namePlaceholder')}
                value={newLayoutName}
                onChange={(e) => setNewLayoutName(e.target.value)}
                autoFocus
                className="mb-3 w-full border-2 border-surface-600 bg-surface-800 px-4 py-3 text-text-primary placeholder-text-muted focus:border-accent focus:outline-none radius-sm"
              />

              <textarea
                placeholder={t('monitor.window.layouts.descriptionPlaceholder')}
                value={newLayoutDesc}
                onChange={(e) => setNewLayoutDesc(e.target.value)}
                rows={3}
                className="w-full resize-none border-2 border-surface-600 bg-surface-800 px-4 py-3 text-text-primary placeholder-text-muted focus:border-accent focus:outline-none radius-sm"
              />

              <div className="mt-3 flex items-center gap-2 border-l-3 border-info bg-surface-800/50 p-3 radius-sm">
                <AlertIcon size={18} className="text-info" />
                <span className="text-sm text-text-secondary">
                  {translateWindowText(locale, 'monitor.window.layouts.saveSummary', {
                    groups: groups.length,
                    windows: windows.length,
                  })}
                </span>
              </div>

              {/* Layout mini-map preview */}
              <LayoutPreview
                windows={windows.map(w => ({
                  title: w.title,
                  processName: w.processName,
                  rect: w.rect
                }))}
              />
            </div>

            <div className="relative z-10 flex shrink-0 flex-wrap justify-end gap-3 border-t border-surface-700 bg-surface-900/95 px-5 py-3 backdrop-blur sm:px-6">
              <button
                onClick={() => setShowSaveLayout(false)}
                className="px-5 py-2.5 text-text-secondary hover:bg-surface-800 transition-colors radius-sm"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleSaveLayout}
                disabled={!newLayoutName.trim()}
                className="px-5 py-2.5 bg-success text-white font-medium hover:bg-success/80 disabled:opacity-50 disabled:cursor-not-allowed transition-all border-l-2 border-success radius-sm"
              >
                {t('monitor.window.actions.saveLayout')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
