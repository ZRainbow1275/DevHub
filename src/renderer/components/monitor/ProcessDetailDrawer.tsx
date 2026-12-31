import { lazy, memo, Suspense, useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, useId } from 'react'
import {
  ProcessDeepDetail,
  ProcessConnectionsResult,
  ProcessEnvironmentResult,
  ProcessModulesResult,
  ProcessInfo,
  ProcessRelationship,
  AccessReport,
  NetworkConnectionInfo,
  LoadedModuleInfo,
  LegacyProcessTreeNode,
  ProcessPriority,
  isProtectedProcess,
} from '@shared/types-extended'
import type { PopoutTarget, ProcessHistory, ProcessRelationshipResult, ProcessShortHistoryResult, ProcessTerminationResult } from '@shared/schemas/r8-runtime'
import {
  CloseIcon,
  TreeIcon,
  FolderIcon,
  CopyIcon,
  EyeIcon,
  ProcessIcon,
  PortIcon,
  AlertIcon,
  SearchIcon,
  RefreshIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GearIcon,
} from '../icons'
import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { PROCESS_VM_FIELD_LIST } from './process-vm-contract'
import { ProcessSparkline, type ProcessSparklineMetric } from './process/ProcessSparkline'
import { navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { useT } from '../../hooks/useT'
import { ProcessProbeNotice } from './process/ProcessProbeNotice'
import { ProcessEnvironmentVariableRow } from './process/ProcessEnvironmentVariableRow'
import i18n from '../../i18n'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { useScannerStore } from '../../stores/scannerStore'
import { useProcessStore } from '../../stores/processStore'
import { RightSlideDetailHost } from './RightSlideDetailHost'
import { SideDetailScaffold } from './SideDetailScaffold'
import { ProcessRelationshipSections } from './process/ProcessRelationshipSections'

const AttachedGraphView = lazy(() => import('./attached/AttachedGraphView').then(module => ({ default: module.AttachedGraphView })))
const AttachedFlowView = lazy(() => import('./attached/AttachedFlowView').then(module => ({ default: module.AttachedFlowView })))

// ============ Constants ============

const PRIORITY_OPTIONS = [
  { value: 'RealTime', labelKey: 'monitor.process.detail.priority.realtime' },
  { value: 'High', labelKey: 'monitor.process.detail.priority.high' },
  { value: 'AboveNormal', labelKey: 'monitor.process.detail.priority.aboveNormal' },
  { value: 'Normal', labelKey: 'monitor.process.detail.priority.normal' },
  { value: 'BelowNormal', labelKey: 'monitor.process.detail.priority.belowNormal' },
  { value: 'Idle', labelKey: 'monitor.process.detail.priority.idle' },
] as const satisfies ReadonlyArray<{ value: ProcessPriority; labelKey: string }>

const TAB_CONFIG = [
  { key: 'overview', labelKey: 'monitor.process.detail.tabs.info' },
  { key: 'resource', labelKey: 'monitor.process.detail.tabs.resources' },
  { key: 'network', labelKey: 'monitor.process.detail.tabs.network' },
  { key: 'env', labelKey: 'monitor.process.detail.tabs.env' },
  { key: 'modules', labelKey: 'monitor.process.detail.tabs.modules' },
  { key: 'relations', labelKey: 'monitor.process.detail.tabs.relations' },
  { key: 'relation-view', labelKey: 'monitor.process.detail.tabs.relationView' },
] as const

type TabKey = typeof TAB_CONFIG[number]['key']

type TypedRefreshFailure = { code: string; reason: string }

function typedRefreshFailure(error: unknown, fallbackCode: string): TypedRefreshFailure {
  const reason = error instanceof Error ? error.message : String(error)
  return {
    code: reason.match(/\bE_[A-Z0-9_]+\b/)?.[0] ?? fallbackCode,
    reason
  }
}

function unavailableRefreshFailure(code: string, reason?: string): TypedRefreshFailure {
  return { code, reason: reason ? `${code}:${reason}` : code }
}

function terminationErrorText(error: unknown): string {
  return `E_FAILED: ${error instanceof Error ? error.message : String(error)}`
}

type ProcessHistoryIdentity = Pick<ProcessInfo, 'name' | 'workingDir'>

const PROCESS_HISTORY_METRIC_OPTIONS: Array<{
  key: ProcessSparklineMetric
  labelKey: 'monitor.process.columns.cpu' | 'monitor.process.detail.drawer.metrics.rss' | 'monitor.process.columns.handles' | 'monitor.process.columns.threads'
  color: string
}> = [
  { key: 'cpu', labelKey: 'monitor.process.columns.cpu', color: 'var(--accent)' },
  { key: 'rssMb', labelKey: 'monitor.process.detail.drawer.metrics.rss', color: 'var(--info)' },
  { key: 'handles', labelKey: 'monitor.process.columns.handles', color: 'var(--warning)' },
  { key: 'threads', labelKey: 'monitor.process.columns.threads', color: 'var(--success)' },
]

// ============ Utility Functions ============

// source: 02-spec §6/§8 — missing per-process deep/disk fields must render "不可用", NEVER a
// fabricated 0. Distinguish a genuine 0 (counter present, value 0) from absent (undefined).
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** Render a numeric deep field as text, showing "不可用" when the value is genuinely absent. */
function formatCountField(value: number | undefined, unavailable: string): string {
  return value !== undefined ? String(value) : unavailable
}

/** Render a byte field, showing "不可用" when absent (never a fabricated 0 B). */
function formatBytesField(value: number | undefined, unavailable: string): string {
  return value !== undefined ? formatBytes(value) : unavailable
}

function formatStartTime(isoString: string, locale: string): string {
  if (!isoString) return '-'
  try {
    const date = new Date(isoString)
    if (isNaN(date.getTime())) return '-'
    return date.toLocaleString(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return '-'
  }
}

function formatTimestamp(timestamp: number | undefined, locale: string): string {
  if (!timestamp) return '-'
  try {
    const date = new Date(timestamp)
    if (isNaN(date.getTime())) return '-'
    return date.toLocaleString(locale, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return '-'
  }
}

function getResourceColor(percent: number): { text: string; bg: string } {
  if (percent > 80) return { text: 'text-error', bg: 'bg-error' }
  if (percent > 50) return { text: 'text-warning', bg: 'bg-warning' }
  if (percent > 25) return { text: 'text-gold', bg: 'bg-gold' }
  return { text: 'text-accent', bg: 'bg-accent' }
}

// ============ CPU Chart Component ============

const CpuChart = memo(function CpuChart({ data }: { data: number[] }) {
  const { t } = useT()
  const width = 320
  const height = 60
  const padding = 2

  const { linePath, areaPath, maxVal } = useMemo(() => {
    if (!data || data.length < 2) return { linePath: '', areaPath: '', maxVal: 0 }

    const effectiveWidth = width - padding * 2
    const effectiveHeight = height - padding * 2
    const maxVal = Math.max(...data, 10) // at least 10% scale

    const points = data.map((value, i) => ({
      x: padding + (i / Math.max(data.length - 1, 1)) * effectiveWidth,
      y: padding + effectiveHeight - (value / maxVal) * effectiveHeight,
    }))

    const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
    const lastPoint = points[points.length - 1]
    const firstPoint = points[0]
    const areaPath = `${linePath} L ${lastPoint.x.toFixed(1)} ${(height - padding).toFixed(1)} L ${firstPoint.x.toFixed(1)} ${(height - padding).toFixed(1)} Z`

    return { linePath, areaPath, maxVal }
  }, [data])

  if (!data || data.length < 2) {
    return (
      <div className="bg-surface-900 px-3 py-2 radius-sm">
        <span className="text-[10px] text-text-muted">{t('monitor.process.detail.drawer.cpuDataInsufficient')}</span>
      </div>
    )
  }

  const currentCpu = data[data.length - 1]
  const isHigh = currentCpu > 80
  const lineColor = isHigh ? 'var(--error)' : 'var(--accent)'

  return (
    <div className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
      <div className="flex items-center justify-between mb-1">
        <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.drawer.cpuTrend60s')}</span>
        <span className={`font-mono font-bold text-sm ${getResourceColor(currentCpu).text}`}>
          {currentCpu.toFixed(1)}%
        </span>
      </div>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="w-full">
        {/* Area fill */}
        <path d={areaPath} fill={lineColor} opacity={0.1} className="transition-all duration-500" />
        {/* 80% threshold line */}
        <line
          x1={0}
          y1={padding + (height - padding * 2) - (80 / maxVal) * (height - padding * 2)}
          x2={width}
          y2={padding + (height - padding * 2) - (80 / maxVal) * (height - padding * 2)}
          stroke="var(--error)"
          strokeWidth={0.5}
          strokeDasharray="3 2"
          opacity={0.4}
        />
        {/* Main line */}
        <path
          d={linePath}
          fill="none"
          stroke={lineColor}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="transition-all duration-500"
        />
        {/* Current value dot */}
        <circle
          cx={width - padding}
          cy={padding + (height - padding * 2) - (currentCpu / maxVal) * (height - padding * 2)}
          r={2.5}
          fill={lineColor}
        />
      </svg>
    </div>
  )
})

// ============ Detail Field ============

function DetailField({ label, value, mono = false, copyable = false, testId }: {
  label: string
  value: string
  mono?: boolean
  copyable?: boolean
  testId?: string
}) {
  const { showToast } = useToast()
  const { t } = useT()

  const handleCopy = async () => {
    if (copyable && value) {
      await navigator.clipboard.writeText(value)
      showToast('success', t('monitor.process.detail.drawer.copied'))
    }
  }

  return (
    <div
      data-testid={testId}
      className={`bg-surface-900 px-3 py-2 border-l-2 border-surface-700 ${copyable ? 'cursor-pointer hover:bg-surface-800' : ''} radius-sm`}
      onClick={copyable ? handleCopy : undefined}
      title={copyable ? t('monitor.process.detail.drawer.clickToCopy') : undefined}
    >
      <span className="text-[10px] text-text-muted uppercase tracking-wider block">{label}</span>
      <span className={`text-sm font-bold text-text-primary break-all ${mono ? 'font-mono text-xs' : ''}`}>
        {value || '-'}
      </span>
    </div>
  )
}

function PermissionNotice({
  report,
  onRetry,
  onRelaunch,
  isRelaunching
}: {
  report: AccessReport
  onRetry: () => void
  onRelaunch?: () => void
  isRelaunching?: boolean
}) {
  const { t, locale } = useT()
  const isNotFound = report.scanResult === 'not-found'
  const title = isNotFound
    ? t('monitor.process.detail.drawer.permission.notFoundTitle')
    : t('monitor.process.detail.drawer.permission.elevationTitle')
  const description = isNotFound
    ? t('monitor.process.detail.drawer.permission.notFoundDescription')
    : report.suggestion === 'relaunch-as-admin'
      ? t('monitor.process.detail.drawer.permission.relaunchDescription')
      : t('monitor.process.detail.drawer.permission.retryDescription')

  return (
    <div
      data-testid="permission-notice"
      className={`mx-4 mt-4 flex flex-col gap-3 border-l-2 px-3 py-3 radius-sm ${
        isNotFound ? 'bg-info/10 border-info' : 'bg-warning/10 border-warning'
      }`}
    >
      <div className="flex items-start gap-2">
        <AlertIcon size={14} className={isNotFound ? 'text-info mt-0.5 flex-shrink-0' : 'text-warning mt-0.5 flex-shrink-0'} />
        <div className="min-w-0">
          <div className={`text-xs font-bold ${isNotFound ? 'text-info' : 'text-warning'}`}>{title}</div>
          <div className="mt-1 text-[11px] text-text-secondary leading-5">
            {description}
          </div>
          <div className="mt-2 text-[10px] text-text-muted">
            {String(i18n.t('monitor.process.detail.drawer.permission.currentUser', {
              lng: locale,
              user: report.currentUser || 'unknown',
            }))}
            {report.targetProcessUser
              ? ` | ${String(i18n.t('monitor.process.detail.drawer.permission.targetUser', {
                  lng: locale,
                  user: report.targetProcessUser,
                }))}`
              : ''}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={onRetry} className="btn-secondary text-xs px-3 py-1.5">
          {t('initialization.retry')}
        </button>
        {onRelaunch && report.suggestion === 'relaunch-as-admin' && (
          <button
            onClick={onRelaunch}
            className="btn-secondary text-xs px-3 py-1.5"
            disabled={isRelaunching}
          >
            {isRelaunching
              ? t('monitor.process.detail.drawer.permission.requestingElevation')
              : t('monitor.process.detail.drawer.permission.relaunchAsAdmin')}
          </button>
        )}
      </div>
    </div>
  )
}

// ============ Connection Row ============

function ConnectionRow({ conn }: { conn: NetworkConnectionInfo }) {
  const stateColor: Record<string, string> = {
    'LISTENING': 'text-success bg-success/10',
    'Listen': 'text-success bg-success/10',
    'ESTABLISHED': 'text-info bg-info/10',
    'Established': 'text-info bg-info/10',
    'CLOSE_WAIT': 'text-warning bg-warning/10',
    'CloseWait': 'text-warning bg-warning/10',
    'TIME_WAIT': 'text-text-muted bg-surface-800',
    'TimeWait': 'text-text-muted bg-surface-800',
  }
  const colorClass = stateColor[conn.state] || 'text-text-muted bg-surface-800'

  return (
    <div className="flex items-center gap-2 bg-surface-900 px-3 py-1.5 border-l-2 border-surface-600 text-xs radius-sm">
      <span className="text-[10px] font-mono text-text-muted w-8 flex-shrink-0">{conn.protocol}</span>
      <span className="font-mono text-text-secondary flex-1 truncate" title={`${conn.localAddress}:${conn.localPort}`}>
        {conn.localAddress}:{conn.localPort}
      </span>
      <span className="text-text-muted flex-shrink-0">-&gt;</span>
      <span className="font-mono text-text-secondary flex-1 truncate" title={`${conn.remoteAddress}:${conn.remotePort}`}>
        {conn.remoteAddress}:{conn.remotePort}
      </span>
      <span className={`text-[10px] px-1.5 py-0.5 flex-shrink-0 ${colorClass} radius-sm`}>
        {conn.state}
      </span>
    </div>
  )
}

// ============ Tree Node ============

function TreeNodeRow({ node, depth = 0, isTarget = false }: {
  node: LegacyProcessTreeNode
  depth?: number
  isTarget?: boolean
}) {
  const [expanded, setExpanded] = useState(depth < 2)
  const hasChildren = node.children && node.children.length > 0

  return (
    <div>
      <div
        className={`flex items-center gap-2 px-3 py-1 ${isTarget ? 'bg-accent/10 border-l-2 border-accent' : 'bg-surface-900 border-l-2 border-surface-600'}`}
        style={{ paddingLeft: `${12 + depth * 16}px`, borderRadius: '2px' }}
      >
        {hasChildren ? (
          <button onClick={() => setExpanded(!expanded)} className="flex-shrink-0 text-text-muted hover:text-text-primary">
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </button>
        ) : (
          <span className="w-3 flex-shrink-0" />
        )}
        <span className="text-xs font-mono text-text-muted bg-surface-800 px-1.5 py-0.5 radius-sm">
          {node.pid}
        </span>
        <span className={`text-xs truncate ${isTarget ? 'text-accent font-bold' : 'text-text-primary'}`}>
          {node.name}
        </span>
        <span className="text-[10px] font-mono text-text-muted ml-auto flex-shrink-0">
          {node.cpuPercent.toFixed(1)}% / {node.memoryMB}MB
        </span>
      </div>
      {expanded && hasChildren && (
        <div className="animate-fade-in">
          {node.children!.map(child => (
            <TreeNodeRow key={child.pid} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

// ============ Main ProcessDetailDrawer ============

interface ProcessDetailDrawerProps {
  pid: number
  target: Extract<PopoutTarget, { kind: 'process' }>
  basicProcessInfo?: ProcessInfo | null
  embedded?: boolean
  onClose: () => void
  fetchDeepDetail: (pid: number, force?: boolean, processStartedAt?: number, signal?: AbortSignal) => Promise<ProcessDeepDetail | null>
  probeAccess: (pid: number, processStartedAt?: number, signal?: AbortSignal) => Promise<AccessReport>
  fetchConnections: (pid: number, processStartedAt?: number, signal?: AbortSignal) => Promise<ProcessConnectionsResult>
  fetchEnvironment: (pid: number, processStartedAt?: number, signal?: AbortSignal) => Promise<ProcessEnvironmentResult>
  fetchRelationship: (target: Extract<PopoutTarget, { kind: 'process' }>) => Promise<ProcessRelationshipResult>
  fetchHistory: (target: Extract<PopoutTarget, { kind: 'process' }>) => Promise<ProcessShortHistoryResult>
  fetchHistory24h: (process: ProcessHistoryIdentity) => Promise<ProcessHistory>
  fetchModules: (pid: number, processStartedAt?: number, signal?: AbortSignal) => Promise<ProcessModulesResult>
  onRelaunchAsAdmin: () => Promise<{ ok: boolean; reason?: string }>
  onKillProcess: (target: Extract<PopoutTarget, { kind: 'process' }>) => Promise<ProcessTerminationResult>
  onKillTree: (target: Extract<PopoutTarget, { kind: 'process' }>) => Promise<ProcessTerminationResult>
  onSetPriority: (target: Extract<PopoutTarget, { kind: 'process' }>, priority: ProcessPriority) => Promise<boolean>
  onOpenFileLocation: (filePath: string) => Promise<void>
}

export const ProcessDetailDrawer = memo(function ProcessDetailDrawer({
  pid,
  target,
  basicProcessInfo,
  embedded = false,
  onClose,
  fetchDeepDetail,
  probeAccess,
  fetchConnections,
  fetchEnvironment,
  fetchRelationship,
  fetchHistory,
  fetchHistory24h,
  fetchModules,
  onRelaunchAsAdmin,
  onKillProcess,
  onKillTree,
  onSetPriority,
  onOpenFileLocation,
}: ProcessDetailDrawerProps) {
  const { showToast } = useToast()
  const { t, locale } = useT()
  const tabsId = useId()

  // State
  const [detail, setDetail] = useState<ProcessDeepDetail | null>(null)
  const scannerProcessesReady = useScannerStore(state => state.scannerStatus.processes.ready)
  const scannerHasGenerationInventory = useScannerStore(state => state.processGenerations !== null)
  const scannerProcessStartedAt = useScannerStore(state => state.processGenerations === null
    ? state.processes.find(process => process.pid === pid)?.startTimeReal
    : state.processGenerations.find(process => process.pid === pid)?.processStartedAt)
  const [accessReport, setAccessReport] = useState<AccessReport | null>(null)
  const [connections, setConnections] = useState<NetworkConnectionInfo[]>([])
  const [connectionsAvailable, setConnectionsAvailable] = useState<boolean | null>(null)
  const [envResult, setEnvResult] = useState<ProcessEnvironmentResult | null>(null)
  const [trustedEnvResult, setTrustedEnvResult] = useState<ProcessEnvironmentResult | null>(null)
  const [envLoading, setEnvLoading] = useState(false)
  const [envError, setEnvError] = useState<string | null>(null)
  const [modules, setModules] = useState<LoadedModuleInfo[]>([])
  const [modulesAvailable, setModulesAvailable] = useState<boolean | null>(null)
  const [modulesRequiresElevation, setModulesRequiresElevation] = useState(false)
  const [refreshFailure, setRefreshFailure] = useState<TypedRefreshFailure | null>(null)
  const [moduleSearch, setModuleSearch] = useState('')
  const [cpuHistory, setCpuHistory] = useState<number[]>([])
  const [history24h, setHistory24h] = useState<ProcessHistory | null>(null)
  const [history24hLoading, setHistory24hLoading] = useState(false)
  const [history24hError, setHistory24hError] = useState<string | null>(null)
  const [historyMetric, setHistoryMetric] = useState<ProcessSparklineMetric>('cpu')
  const [isLoading, setIsLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<TabKey>('overview')
  const [relationship, setRelationship] = useState<ProcessRelationship | null>(null)
  const [relationshipLoading, setRelationshipLoading] = useState(false)
  const [relationshipFailure, setRelationshipFailure] = useState<TypedRefreshFailure | null>(null)
  const relationshipRequestRef = useRef(0)
  const detailNavigation = useProcessStore(state => state.detailNavigation)
  const selectionRevision = useProcessStore(state => state.selectionRevision)
  const [killConfirmTarget, setKillConfirmTarget] = useState<Extract<PopoutTarget, { kind: 'process' }> | null>(null)
  const [killTreeConfirmTarget, setKillTreeConfirmTarget] = useState<Extract<PopoutTarget, { kind: 'process' }> | null>(null)
  const [showPriorityMenu, setShowPriorityMenu] = useState(false)
  const [envSearch, setEnvSearch] = useState('')
  const [isRelaunching, setIsRelaunching] = useState(false)
  const [connSortCol, setConnSortCol] = useState<'protocol' | 'localPort' | 'remotePort' | 'state' | null>(null)
  const [connSortAsc, setConnSortAsc] = useState(true)

  const refreshControllerRef = useRef<AbortController | null>(null)
  const shortHistoryRevisionRef = useRef(-1)
  const basicInfo = basicProcessInfo ?? null
  const processStartedAt = target.pid === pid ? target.processStartedAt : undefined
  const processTargetIdentity = processStartedAt === undefined ? undefined : target
  const basicInfoMatchesTarget = processStartedAt !== undefined
    && basicInfo?.pid === pid
    && basicInfo.startTimeReal === processStartedAt
  const processIdentityReady = scannerHasGenerationInventory || scannerProcessesReady
  const exactTargetLive = processStartedAt !== undefined && (
    processIdentityReady
      ? scannerProcessStartedAt === processStartedAt
      : basicInfoMatchesTarget
  )
  const exactBasicInfo = exactTargetLive && basicInfoMatchesTarget ? basicInfo : null
  const processIdentityStale = processIdentityReady && !exactTargetLive
  const attachedScope = useMemo(() => ({ kind: 'process' as const, targetId: pid, depth: 2 }), [pid])
  const matchingNavigation = detailNavigation
    && detailNavigation.target.pid === pid
    && detailNavigation.target.processStartedAt === processStartedAt
    && detailNavigation.selectionRevision === selectionRevision
      ? detailNavigation : null
  useLayoutEffect(() => {
    setActiveTab('overview')
  }, [pid, processStartedAt])
  useLayoutEffect(() => {
    if (matchingNavigation) setActiveTab(matchingNavigation.tab)
  }, [matchingNavigation])
  const probeMatchesTarget = useCallback((result: { pid: number; processStartedAt?: number }): boolean => (
    exactTargetLive
    && result.pid === pid
    && result.processStartedAt === processStartedAt
  ), [exactTargetLive, pid, processStartedAt])
  const commitEnvironmentResult = useCallback((result: ProcessEnvironmentResult): void => {
    if (!probeMatchesTarget(result)) {
      setRefreshFailure(unavailableRefreshFailure('E_STALE', 'environment probe generation mismatch'))
      return
    }
    setEnvResult(result)
    setEnvError(null)
    if (result.available) {
      setTrustedEnvResult(result)
      setRefreshFailure(previous => previous?.code === 'E_ENVIRONMENT_UNAVAILABLE' ? null : previous)
      return
    }
    if (result.unavailableReason === 'provider-unsupported' && result.retryable === false) {
      setRefreshFailure(previous => previous?.code === 'E_ENVIRONMENT_UNAVAILABLE' ? null : previous)
      return
    }
    setRefreshFailure(unavailableRefreshFailure('E_ENVIRONMENT_UNAVAILABLE', result.unavailableReason))
  }, [probeMatchesTarget])
  const commitShortHistory = useCallback((result: ProcessShortHistoryResult): void => {
    if (result.target.pid !== pid || result.target.processStartedAt !== processStartedAt) {
      setRefreshFailure(unavailableRefreshFailure('E_STALE', 'short history target generation mismatch'))
      return
    }
    if (!result.available) {
      setRefreshFailure(unavailableRefreshFailure('E_HISTORY_UNAVAILABLE', result.unavailableReason))
      return
    }
    if (result.revision <= shortHistoryRevisionRef.current) return
    shortHistoryRevisionRef.current = result.revision
    setCpuHistory(result.cpuHistory)
  }, [pid, processStartedAt])
  const closeDrawer = useCallback(() => {
    refreshControllerRef.current?.abort()
    relationshipRequestRef.current += 1
    if (matchingNavigation) useProcessStore.getState().clearDetailNavigation(matchingNavigation)
    onClose()
  }, [matchingNavigation, onClose])

  useEffect(() => () => refreshControllerRef.current?.abort(), [])

  useEffect(() => {
    if (!processIdentityStale) return
    setKillConfirmTarget(null)
    setKillTreeConfirmTarget(null)
    setShowPriorityMenu(false)
  }, [processIdentityStale])

  // A drawer can switch directly from one PID to another before the previous deep request settles.
  // Clear every PID-bound payload before repaint so stale details are never attributed to the new PID.
  useLayoutEffect(() => {
    refreshControllerRef.current?.abort()
    refreshControllerRef.current = null
    setDetail(null)
    setAccessReport(null)
    setConnections([])
    setEnvResult(null)
    setTrustedEnvResult(null)
    setEnvLoading(false)
    setEnvError(null)
    setModules([])
    setModulesAvailable(null)
    setModulesRequiresElevation(false)
    setRefreshFailure(null)
    shortHistoryRevisionRef.current = -1
    setCpuHistory([])
    setHistory24h(null)
    setHistory24hLoading(false)
    setHistory24hError(null)
    setIsLoading(true)
    setConnectionsAvailable(null)
    relationshipRequestRef.current += 1
    setRelationship(null)
    setRelationshipFailure(null)
    setRelationshipLoading(false)
  }, [pid, processStartedAt])

  const loadRelationship = useCallback(async () => {
    const request = ++relationshipRequestRef.current
    if (!exactTargetLive || !processTargetIdentity) {
      setRelationshipFailure(unavailableRefreshFailure('E_STALE', 'exact process generation is unavailable'))
      setRelationshipLoading(false)
      return
    }
    setRelationshipLoading(true)
    try {
      const result = await fetchRelationship(processTargetIdentity)
      if (request !== relationshipRequestRef.current) return
      if (result.target.pid !== pid || result.target.processStartedAt !== processStartedAt) {
        setRelationshipFailure(unavailableRefreshFailure('E_STALE', 'relationship target generation mismatch'))
      } else if (result.available) {
        setRelationship(result.relationship)
        setRelationshipFailure(null)
      } else {
        setRelationshipFailure(result.failure)
      }
    } catch (error) {
      if (request === relationshipRequestRef.current) setRelationshipFailure(typedRefreshFailure(error, 'E_RELATIONSHIP_UNAVAILABLE'))
    } finally {
      if (request === relationshipRequestRef.current) setRelationshipLoading(false)
    }
  }, [exactTargetLive, fetchRelationship, pid, processStartedAt, processTargetIdentity])

  useEffect(() => {
    if (activeTab !== 'relations') return
    void loadRelationship()
    return () => { relationshipRequestRef.current += 1 }
  }, [activeTab, loadRelationship])

  const processHistoryIdentity = useMemo<ProcessHistoryIdentity | null>(() => {
    const name = detail?.name || basicInfo?.name
    if (!name) return null
    const workingDir = basicInfo?.workingDir || detail?.workingDirectory
    return {
      name,
      workingDir: workingDir || undefined,
    }
  }, [basicInfo?.name, basicInfo?.workingDir, detail?.name, detail?.workingDirectory])

  const processHistoryName = processHistoryIdentity?.name
  const processHistoryWorkingDir = processHistoryIdentity?.workingDir

  const history24hPointCount = history24h?.points.length ?? 0
  const history24hGapCount = history24h?.points.filter(point => point.missing).length ?? 0
  const selectedHistoryMetric = PROCESS_HISTORY_METRIC_OPTIONS.find(option => option.key === historyMetric) ?? PROCESS_HISTORY_METRIC_OPTIONS[0]

  // Load initial data
  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setIsLoading(true)
    const loadData = async () => {
      const [detailData, histData] = await Promise.all([
        fetchDeepDetail(pid, false, processStartedAt, controller.signal),
        processTargetIdentity
          ? fetchHistory(processTargetIdentity)
          : Promise.resolve(null),
      ])
      if (cancelled) return
      setDetail(detailData)
      if (histData) commitShortHistory(histData)
      setIsLoading(false)
      if (detailData?.requiresElevation || !detailData) {
        try {
          const report = await probeAccess(pid, processStartedAt, controller.signal)
          if (!cancelled) {
            if (probeMatchesTarget(report)) {
              setAccessReport(report)
            } else {
              setRefreshFailure(unavailableRefreshFailure('E_STALE', 'access probe generation mismatch'))
            }
          }
        } catch (error: unknown) {
          if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) {
            setRefreshFailure(typedRefreshFailure(error, 'E_ACCESS_PROBE_FAILED'))
          }
        }
      }
    }

    loadData().catch((error: unknown) => {
      if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) setIsLoading(false)
    })

    return () => { cancelled = true; controller.abort() }
  }, [pid, processStartedAt, processTargetIdentity, commitShortHistory, fetchDeepDetail, fetchHistory, probeAccess, probeMatchesTarget])

  // Load connections when network tab is opened
  useEffect(() => {
    if (activeTab !== 'network') return
    let cancelled = false
    const controller = new AbortController()

    fetchConnections(pid, processStartedAt, controller.signal).then(result => {
      if (!cancelled) {
        if (result.available && probeMatchesTarget(result)) {
          setConnections(result.connections)
          setConnectionsAvailable(true)
        } else {
          setConnectionsAvailable(previous => previous ?? false)
          setRefreshFailure(result.available
            ? unavailableRefreshFailure('E_STALE', 'connection probe generation mismatch')
            : unavailableRefreshFailure('E_CONNECTIONS_UNAVAILABLE', result.unavailableReason))
        }
      }
    }).catch((error: unknown) => {
      if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) {
        setConnectionsAvailable(previous => previous ?? false)
        setRefreshFailure(typedRefreshFailure(error, 'E_CONNECTIONS_UNAVAILABLE'))
      }
    })

    return () => { cancelled = true; controller.abort() }
  }, [activeTab, pid, processStartedAt, fetchConnections, probeMatchesTarget])

  // Load environment when env tab is opened
  useEffect(() => {
    if (activeTab !== 'env') {
      setEnvLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setEnvLoading(true)
    setEnvError(null)

    fetchEnvironment(pid, processStartedAt, controller.signal).then(result => {
      if (!cancelled) {
        commitEnvironmentResult(result)
      }
    }).catch((error: unknown) => {
      if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) {
        setEnvError(error instanceof Error ? error.message : String(error))
        setRefreshFailure(typedRefreshFailure(error, 'E_ENVIRONMENT_UNAVAILABLE'))
      }
    }).finally(() => {
      if (!cancelled) setEnvLoading(false)
    })

    return () => { cancelled = true; controller.abort() }
  }, [activeTab, pid, processStartedAt, fetchEnvironment, commitEnvironmentResult])

  // Load modules when modules tab is opened
  useEffect(() => {
    if (activeTab !== 'modules') return
    let cancelled = false
    const controller = new AbortController()

    fetchModules(pid, processStartedAt, controller.signal).then(result => {
      if (!cancelled) {
        if (result.available && probeMatchesTarget(result)) {
          setModules(result.modules)
          setModulesAvailable(true)
          setModulesRequiresElevation(result.requiresElevation)
        } else {
          setModulesAvailable(previous => previous ?? false)
          setRefreshFailure(result.available
            ? unavailableRefreshFailure('E_STALE', 'module probe generation mismatch')
            : unavailableRefreshFailure('E_MODULES_UNAVAILABLE', result.unavailableReason))
        }
      }
    }).catch((error: unknown) => {
      if (!cancelled && !(error instanceof Error && error.name === 'AbortError')) {
        setModulesAvailable(previous => previous ?? false)
        setRefreshFailure(typedRefreshFailure(error, 'E_MODULES_UNAVAILABLE'))
      }
    })

    return () => { cancelled = true; controller.abort() }
  }, [activeTab, pid, processStartedAt, fetchModules, probeMatchesTarget])

  // Refresh CPU history periodically
  useEffect(() => {
    if (!processTargetIdentity || !exactTargetLive) return
    let cancelled = false
    const interval = setInterval(async () => {
      try {
        const hist = await fetchHistory(processTargetIdentity)
        if (!cancelled) commitShortHistory(hist)
      } catch {
        // Process may have been terminated — ignore
      }
    }, 3000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [commitShortHistory, exactTargetLive, fetchHistory, processTargetIdentity])

  useEffect(() => {
    if (activeTab !== 'resource') return
    let cancelled = false

    const loadHistory24h = async (silent: boolean) => {
      if (!processHistoryName) {
        if (!cancelled) {
          setHistory24hError(t('monitor.process.detail.drawer.history.missingIdentity'))
          setRefreshFailure(unavailableRefreshFailure('E_HISTORY_IDENTITY_UNAVAILABLE'))
        }
        return
      }

      if (!silent) setHistory24hLoading(true)
      setHistory24hError(null)
      try {
        const nextHistory = await fetchHistory24h({
          name: processHistoryName,
          workingDir: processHistoryWorkingDir,
        })
        if (!cancelled && exactTargetLive) {
          setHistory24h(nextHistory)
        }
      } catch (error) {
        if (!cancelled) {
          const failure = typedRefreshFailure(error, 'E_HISTORY_UNAVAILABLE')
          setHistory24hError(failure.reason || t('monitor.process.detail.drawer.history.loadFailed'))
          setRefreshFailure(failure)
        }
      } finally {
        if (!cancelled && !silent) {
          setHistory24hLoading(false)
        }
      }
    }

    loadHistory24h(false).catch(() => undefined)
    const interval = setInterval(() => {
      loadHistory24h(true).catch(() => undefined)
    }, 60000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [activeTab, exactTargetLive, fetchHistory24h, processHistoryName, processHistoryWorkingDir, t])

  // Actions
  const handleKill = useCallback(async () => {
    const confirmedTarget = killConfirmTarget
    setKillConfirmTarget(null)
    if (
      !confirmedTarget
      || !exactTargetLive
      || !processTargetIdentity
      || confirmedTarget.pid !== processTargetIdentity.pid
      || confirmedTarget.processStartedAt !== processTargetIdentity.processStartedAt
    ) {
      showToast('error', t('monitor.process.detail.probe.state.unavailable'))
      return
    }
    try {
      const result = await onKillProcess(confirmedTarget)
      if (result.success) {
        showToast('success', t('monitor.process.detail.terminated'))
        closeDrawer()
      } else {
        showToast('error', `${result.code}: ${result.reason}`)
      }
    } catch (error) {
      showToast('error', terminationErrorText(error))
    }
  }, [killConfirmTarget, exactTargetLive, processTargetIdentity, onKillProcess, showToast, closeDrawer, t])

  const handleKillTree = useCallback(async () => {
    const confirmedTarget = killTreeConfirmTarget
    setKillTreeConfirmTarget(null)
    if (
      !confirmedTarget
      || !exactTargetLive
      || !processTargetIdentity
      || confirmedTarget.pid !== processTargetIdentity.pid
      || confirmedTarget.processStartedAt !== processTargetIdentity.processStartedAt
    ) {
      showToast('error', t('monitor.process.detail.probe.state.unavailable'))
      return
    }
    try {
      const result = await onKillTree(confirmedTarget)
      if (result.success) {
        showToast('success', t('monitor.process.detail.treeTerminated'))
        closeDrawer()
      } else {
        showToast('error', `${result.code}: ${result.reason}`)
      }
    } catch (error) {
      showToast('error', terminationErrorText(error))
    }
  }, [killTreeConfirmTarget, exactTargetLive, processTargetIdentity, onKillTree, showToast, closeDrawer, t])

  const handleSetPriority = useCallback(async (priority: ProcessPriority) => {
    setShowPriorityMenu(false)
    if (!exactTargetLive || !processTargetIdentity) return
    const success = await onSetPriority(processTargetIdentity, priority)
    if (success) {
      const option = PRIORITY_OPTIONS.find(item => item.value === priority)
      const translatedPriority = option ? t(option.labelKey) : priority
      showToast('success', String(i18n.t('monitor.process.detail.drawer.messages.prioritySet', {
        lng: locale,
        priority: translatedPriority,
      })))
    } else {
      showToast('error', t('monitor.process.detail.drawer.messages.priorityFailed'))
    }
  }, [exactTargetLive, locale, processTargetIdentity, onSetPriority, showToast, t])

  const handleOpenFile = useCallback(async () => {
    if (detail?.executablePath) {
      await onOpenFileLocation(detail.executablePath)
    } else {
      showToast('warning', t('monitor.process.detail.drawer.messages.filePathUnavailable'))
    }
  }, [detail, onOpenFileLocation, showToast, t])

  const handleCopyCommand = useCallback(async () => {
    const commandLine = detail?.commandLine ?? basicInfo?.command
    if (commandLine) {
      await navigator.clipboard.writeText(commandLine)
      showToast('success', t('monitor.process.actions.commandCopied'))
    }
  }, [basicInfo, detail, showToast, t])

  const handleRefresh = useCallback(async () => {
    refreshControllerRef.current?.abort()
    const controller = new AbortController()
    refreshControllerRef.current = controller
    const isCurrentRefresh = () => refreshControllerRef.current === controller && !controller.signal.aborted
    setIsLoading(true)
    try {
      const [detailData, histData] = await Promise.all([
        fetchDeepDetail(pid, true, processStartedAt, controller.signal),
        processTargetIdentity
          ? fetchHistory(processTargetIdentity)
          : Promise.resolve(null),
      ])
      if (!isCurrentRefresh()) return
      if (detailData) {
        setDetail(detailData)
        setRefreshFailure(null)
      } else {
        setRefreshFailure({
          code: 'E_REFRESH_DEGRADED',
          reason: 'The live process detail refresh returned no trusted payload; the previous snapshot is retained.'
        })
      }
      if (exactTargetLive && histData) commitShortHistory(histData)
      setIsLoading(false)

      if (activeTab === 'network') {
        const result = await fetchConnections(pid, processStartedAt, controller.signal)
        if (!isCurrentRefresh()) return
        if (result.available && probeMatchesTarget(result)) {
          setConnections(result.connections)
          setConnectionsAvailable(true)
        } else {
          setConnectionsAvailable(previous => previous ?? false)
          setRefreshFailure(result.available
            ? unavailableRefreshFailure('E_STALE', 'connection probe generation mismatch')
            : unavailableRefreshFailure('E_CONNECTIONS_UNAVAILABLE', result.unavailableReason))
        }
      }
      if (activeTab === 'env') {
        setEnvLoading(true)
        try {
          const result = await fetchEnvironment(pid, processStartedAt, controller.signal)
          if (!isCurrentRefresh()) return
          commitEnvironmentResult(result)
        } finally {
          if (isCurrentRefresh()) setEnvLoading(false)
        }
      }
      if (activeTab === 'modules') {
        const result = await fetchModules(pid, processStartedAt, controller.signal)
        if (!isCurrentRefresh()) return
        if (result.available && probeMatchesTarget(result)) {
          setModules(result.modules)
          setModulesAvailable(true)
          setModulesRequiresElevation(result.requiresElevation)
        } else {
          setModulesAvailable(previous => previous ?? false)
          setRefreshFailure(result.available
            ? unavailableRefreshFailure('E_STALE', 'module probe generation mismatch')
            : unavailableRefreshFailure('E_MODULES_UNAVAILABLE', result.unavailableReason))
        }
      }
      if (activeTab === 'relations') await loadRelationship()
      if (detailData?.requiresElevation || !detailData) {
        try {
          const report = await probeAccess(pid, processStartedAt, controller.signal)
          if (!isCurrentRefresh()) return
          if (probeMatchesTarget(report)) {
            setAccessReport(report)
          } else {
            setRefreshFailure(unavailableRefreshFailure('E_STALE', 'access probe generation mismatch'))
          }
        } catch (error: unknown) {
          if (isCurrentRefresh() && !(error instanceof Error && error.name === 'AbortError')) {
            setRefreshFailure(typedRefreshFailure(error, 'E_ACCESS_PROBE_FAILED'))
          }
        }
      }
    } catch (error: unknown) {
      if (isCurrentRefresh() && !(error instanceof Error && error.name === 'AbortError')) {
        const failure = typedRefreshFailure(error, 'E_REFRESH_FAILED')
        setRefreshFailure(failure)
        if (activeTab === 'env') {
          setEnvError(failure.reason)
        }
      }
    } finally {
      if (refreshControllerRef.current === controller) {
        refreshControllerRef.current = null
        if (!controller.signal.aborted) setIsLoading(false)
      }
    }
  }, [pid, processStartedAt, processTargetIdentity, activeTab, commitShortHistory, commitEnvironmentResult, exactTargetLive, fetchDeepDetail, fetchHistory, fetchConnections, fetchEnvironment, fetchModules, loadRelationship, probeAccess, probeMatchesTarget])

  const handleRelaunchAsAdmin = useCallback(async () => {
    setIsRelaunching(true)
    try {
      const result = await onRelaunchAsAdmin()
      if (result.ok) {
        showToast('info', t('monitor.process.detail.drawer.messages.relaunchRequested'))
        return
      }

      if (result.reason === 'user-cancelled') {
        showToast('warning', t('monitor.process.detail.drawer.messages.relaunchCancelled'))
        return
      }

      showToast(
        'error',
        result.reason
          ? String(i18n.t('monitor.process.detail.drawer.messages.relaunchFailedWithReason', {
              lng: locale,
              reason: result.reason,
            }))
          : t('monitor.process.detail.drawer.messages.relaunchFailed'),
      )
    } finally {
      setIsRelaunching(false)
    }
  }, [locale, onRelaunchAsAdmin, showToast, t])

  // Filtered environment variables
  const envVars = useMemo(
    () => envResult?.available ? envResult.variables : trustedEnvResult?.variables ?? {},
    [envResult, trustedEnvResult]
  )
  const filteredEnvVars = useMemo(() => {
    const entries = Object.entries(envVars)
    if (!envSearch) return entries
    const lower = envSearch.toLowerCase()
    return entries.filter(([k, v]) =>
      k.toLowerCase().includes(lower) || v.toLowerCase().includes(lower)
    )
  }, [envVars, envSearch])

  // Filtered modules
  const filteredModules = useMemo(() => {
    if (!moduleSearch) return modules
    const lower = moduleSearch.toLowerCase()
    return modules.filter(m =>
      m.name.toLowerCase().includes(lower) || m.path.toLowerCase().includes(lower)
    )
  }, [modules, moduleSearch])

  // Check if process is protected (for UI-level kill prevention)
  const isProcessProtected = useMemo(() => {
    const candidateName = detail?.name ?? basicInfo?.name
    if (!candidateName) return false
    return isProtectedProcess(candidateName) || pid < 100
  }, [basicInfo, detail, pid])

  // Count children recursively
  const countChildren = (nodes: LegacyProcessTreeNode[]): number => {
    let count = nodes.length
    for (const n of nodes) {
      if (n.children) count += countChildren(n.children)
    }
    return count
  }

  const totalChildren = detail?.children ? countChildren(detail.children) : 0

  // Connection stats
  const connectionStats = useMemo(() => {
    const listening = connections.filter(c => c.state === 'Listen' || c.state === 'LISTENING').length
    const established = connections.filter(c => c.state === 'Established' || c.state === 'ESTABLISHED').length
    const other = connections.length - listening - established
    return { listening, established, other, total: connections.length }
  }, [connections])

  // Sorted connections
  const sortedConnections = useMemo(() => {
    if (!connSortCol) return connections
    const sorted = [...connections].sort((a, b) => {
      let cmp = 0
      switch (connSortCol) {
        case 'protocol': cmp = (a.protocol ?? '').localeCompare(b.protocol ?? ''); break
        case 'localPort': cmp = (a.localPort ?? 0) - (b.localPort ?? 0); break
        case 'remotePort': cmp = (a.remotePort ?? 0) - (b.remotePort ?? 0); break
        case 'state': cmp = (a.state ?? '').localeCompare(b.state ?? ''); break
      }
      return connSortAsc ? cmp : -cmp
    })
    return sorted
  }, [connections, connSortCol, connSortAsc])

  const handleConnSort = useCallback((col: typeof connSortCol) => {
    if (connSortCol === col) {
      setConnSortAsc(prev => !prev)
    } else {
      setConnSortCol(col)
      setConnSortAsc(true)
    }
  }, [connSortCol])

  const displayName = detail?.name ?? basicInfo?.name ?? t('monitor.labels.pid', 'PID {{pid}}').replace('{{pid}}', String(pid))
  const displayPid = String(detail?.pid ?? basicInfo?.pid ?? pid)
  const displayPpid =
    detail?.ancestorChain?.length
      ? String(detail.ancestorChain[detail.ancestorChain.length - 1]?.pid ?? '-')
      : '-'
  const unavailableValue = t('monitor.process.common.unavailable')
  const unavailableFields = new Set(detail?.availability.unavailableFields ?? [])
  const isDetailFieldAvailable = (field: string): boolean => !unavailableFields.has(field)
  const displayUserName = isDetailFieldAvailable('userName')
    ? detail?.userName || accessReport?.targetProcessUser || '-'
    : unavailableValue
  const displayStartTime = isDetailFieldAvailable('startTime') && detail?.startTime
    ? formatStartTime(detail.startTime, locale)
    : detail && !isDetailFieldAvailable('startTime')
      ? unavailableValue
      : formatTimestamp(basicInfo?.startTime, locale)
  const displayCommandLine = isDetailFieldAvailable('commandLine')
    ? detail?.commandLine ?? exactBasicInfo?.command ?? '-'
    : exactBasicInfo?.command ?? unavailableValue
  const displayWorkingDirectory = isDetailFieldAvailable('workingDirectory')
    ? detail?.workingDirectory ?? exactBasicInfo?.workingDir ?? '-'
    : exactBasicInfo?.workingDir ?? unavailableValue
  // Basic snapshots use zero before a CPU delta exists or when RSS is restricted. Only a
  // verified deep metric may confirm zero; a positive finite basic observation can fill a gap.
  const basicCpuPercent = exactBasicInfo && Number.isFinite(exactBasicInfo.cpu) && exactBasicInfo.cpu > 0
    ? exactBasicInfo.cpu : undefined
  const basicMemoryRss = exactBasicInfo && Number.isFinite(exactBasicInfo.memory) && exactBasicInfo.memory > 0
    ? exactBasicInfo.memory : undefined
  const displayCpuPercent = isDetailFieldAvailable('cpuPercent')
    ? detail?.cpuPercent ?? basicCpuPercent
    : basicCpuPercent
  const displayMemoryRss = isDetailFieldAvailable('memoryRSS')
    ? detail?.memoryRSS ?? basicMemoryRss
    : basicMemoryRss
  const displayMemoryVms = isDetailFieldAvailable('memoryVMS') ? detail?.memoryVMS : undefined
  // source: 02-spec §6/§8 — use an exact cached basic snapshot when present; otherwise show
  // "不可用" and never coerce a missing count to 0 (that would fabricate a per-process number).
  const displayThreadCount = formatCountField(
    isDetailFieldAvailable('threadCount')
      ? detail?.threadCount ?? exactBasicInfo?.threadCount
      : exactBasicInfo?.threadCount,
    unavailableValue
  )
  const displayHandleCount = formatCountField(
    isDetailFieldAvailable('handleCount')
      ? detail?.handleCount ?? exactBasicInfo?.handleCount
      : exactBasicInfo?.handleCount,
    unavailableValue
  )
  const displayMemoryVmsValue = displayMemoryVms === undefined ? unavailableValue : `${displayMemoryVms} MB`
  const displayIoRead = formatBytesField(isDetailFieldAvailable('ioReadBytes') ? detail?.ioReadBytes : undefined, unavailableValue)
  const displayIoWrite = formatBytesField(isDetailFieldAvailable('ioWriteBytes') ? detail?.ioWriteBytes : undefined, unavailableValue)
  const currentHistoryMetricValues: Record<ProcessSparklineMetric, string> = {
    cpu: displayCpuPercent === undefined ? unavailableValue : `${displayCpuPercent.toFixed(1)}%`,
    rssMb: displayMemoryRss === undefined ? unavailableValue : `${displayMemoryRss} MB`,
    handles: displayHandleCount,
    threads: displayThreadCount,
  }
  const terminalEnvironmentUnavailable = envResult?.available === false
    && envResult.unavailableReason === 'provider-unsupported'
    && envResult.retryable === false
  const hasRetainedEnvSnapshot = envResult?.available === false && trustedEnvResult !== null
  const detailBusy = isLoading || (activeTab === 'relations' && relationshipLoading)
  const displayConnectionCount = connectionsAvailable === null
    ? detail?.networkConnections?.length ?? 0
    : connections.length
  const hasRenderableFallback = Boolean(detail || basicInfo)
  const sideDetailFooter = detail && !detail.requiresElevation ? (
    <>
      {processIdentityStale ? (
        <div className="flex items-center gap-2 bg-warning/10 px-3 py-1.5 border-l-2 border-warning radius-sm" data-testid="process-detail-identity-stale">
          <AlertIcon size={12} className="text-warning flex-shrink-0" />
          <span className="text-xs text-warning">{t('popout.identityRequired')}</span>
        </div>
      ) : isProcessProtected ? (
        <div className="flex items-center gap-2 bg-warning/10 px-3 py-1.5 border-l-2 border-warning radius-sm">
          <AlertIcon size={12} className="text-warning flex-shrink-0" />
          <span className="text-xs text-warning">{t('monitor.process.detail.drawer.protectedProcess')}</span>
        </div>
      ) : (
        <>
          <button
            onClick={() => {
              if (exactTargetLive && processTargetIdentity) setKillConfirmTarget({ ...processTargetIdentity })
            }}
            className="btn-danger flex items-center gap-1.5 text-xs px-3 py-1.5"
          >
            <CloseIcon size={12} />
            {t('monitor.process.detail.actions.terminate')}
          </button>
          {totalChildren > 0 && (
            <button
              onClick={() => {
                if (exactTargetLive && processTargetIdentity) setKillTreeConfirmTarget({ ...processTargetIdentity })
              }}
              className="btn-danger flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <TreeIcon size={12} />
              {t('monitor.process.detail.actions.terminateTree')}
            </button>
          )}
          <button
            onClick={handleOpenFile}
            className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
            disabled={!detail.executablePath}
          >
            <FolderIcon size={12} />
            {t('monitor.process.detail.drawer.fileLocation')}
          </button>
          <div className="relative">
            <button
              onClick={() => setShowPriorityMenu(!showPriorityMenu)}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <EyeIcon size={12} />
              {t('monitor.process.columns.priority')}
              <ChevronDownIcon size={10} />
            </button>
            {showPriorityMenu && (
              <div className="absolute bottom-full left-0 mb-1 bg-surface-800 border border-surface-600 py-1 z-20 min-w-[120px] radius-sm">
                {PRIORITY_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => handleSetPriority(opt.value)}
                    className="w-full text-left px-3 py-1.5 text-xs text-text-secondary hover:bg-surface-700 hover:text-text-primary"
                  >
                    {t(opt.labelKey)}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </>
  ) : null
  return (
    <>
      <RightSlideDetailHost
        ariaBusy={detailBusy}
        detailMode={embedded ? 'popout' : 'drawer'}
        embedded={embedded}
        label={t('drawer.content.processDetail.title')}
        onClose={closeDrawer}
        resizeLabel={t('drawer.resize', 'Resize {{slot}} drawer').replace('{{slot}}', t('drawer.content.processDetail.title'))}
        testId="process-detail"
      >
        <div
          className="contents"
          data-testid="process-detail-business-body"
          data-vm-fields={PROCESS_VM_FIELD_LIST}
          data-vm-pid={pid}
          data-vm-surface="detail-drawer"
        >
          <SideDetailScaffold
          decoration={<div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />}
          header={<>
            <div className="flex min-w-0 items-center gap-3">
              <ProcessIcon size={16} className="text-accent flex-shrink-0" />
              <div className="min-w-0">
                <h4
                  data-vm-field="name"
                  data-vm-status="ok"
                  data-vm-source="ProcessDetail"
                  className="text-sm font-bold text-text-primary uppercase tracking-wider truncate"
                  style={{ fontFamily: 'var(--font-display)' }}
                  title={displayName}
                >
                  {displayName}
                </h4>
                <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                  <span data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessDetail" className="flex-shrink-0 text-[10px] text-text-muted font-mono">PID: {displayPid}</span>
                  {detail?.scriptPath && (
                    <span className="min-w-0 truncate text-[10px] text-accent font-mono" title={detail?.scriptPath}>
                      {detail?.scriptPath}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex flex-shrink-0 items-center gap-1 whitespace-nowrap">
              {!embedded && (
                <PanelDetachButton
                  surface="process-detail"
                  target={`pid:${pid}`}
                  targetIdentity={processTargetIdentity}
                  testId="process-detail-independent-window"
                  className="btn-icon-sm text-text-muted hover:text-accent"
                />
              )}
              <button
                type="button"
                data-graph-entry="process-drawer-action"
                data-graph-kind="attached"
                onClick={() => setActiveTab('relation-view')}
                aria-label={t('monitor.process.detail.viewRelationsTitle')}
                className="btn-icon-sm text-text-muted hover:text-accent"
                title={t('monitor.process.detail.viewRelationsTitle')}
              >
                <TreeIcon size={14} />
              </button>
              <button
                type="button"
                data-testid="process-detail-refresh"
                onClick={handleRefresh}
                aria-label={t('common.refresh')}
                aria-busy={detailBusy}
                className={`btn-icon-sm ${detailBusy ? 'bg-surface-700 text-accent hover:text-accent' : 'text-text-muted hover:text-text-primary'}`}
                title={t('common.refresh')}
              >
                <RefreshIcon size={14} className={detailBusy ? 'animate-spin motion-reduce:animate-none' : undefined} />
              </button>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label={t('common.close')}
                className="btn-icon-sm text-text-muted hover:text-text-primary"
                title={t('common.close')}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          </>}
          scrollClassName="[scrollbar-gutter:stable]"
          tabsRole="tablist"
          tabsAriaLabel={t('drawer.content.processDetail.title')}
          tabs={<>
            {TAB_CONFIG.map(tab => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`${tabsId}-${tab.key}`}
                aria-controls={`${tabsId}-panel-${tab.key}`}
                aria-selected={activeTab === tab.key}
                tabIndex={activeTab === tab.key ? 0 : -1}
                data-process-detail-tab={tab.key}
                onClick={() => setActiveTab(tab.key)}
                onKeyDown={event => {
                  const index = TAB_CONFIG.findIndex(option => option.key === tab.key)
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? TAB_CONFIG.length - 1
                    : event.key === 'ArrowRight' ? (index + 1) % TAB_CONFIG.length
                      : event.key === 'ArrowLeft' ? (index + TAB_CONFIG.length - 1) % TAB_CONFIG.length : null
                  if (next === null) return
                  event.preventDefault()
                  setActiveTab(TAB_CONFIG[next].key)
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[data-process-detail-tab]')[next]?.focus()
                }}
                className={`min-w-max flex-shrink-0 whitespace-nowrap px-3 py-2 text-xs font-bold uppercase tracking-wider content-tab-transition ${
                  activeTab === tab.key
                    ? 'text-accent border-b-2 border-accent'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {t(tab.labelKey)}
                {tab.key === 'network' && connectionStats.total > 0 && (
                  <span className="ml-1 text-[10px] text-text-muted">({connectionStats.total})</span>
                )}
                {tab.key === 'modules' && modules.length > 0 && (
                  <span className="ml-1 text-[10px] text-text-muted">({modules.length})</span>
                )}
              </button>
            ))}
          </>}
          footer={sideDetailFooter}
        >
          {isLoading && !hasRenderableFallback ? (
            <div className="flex items-center justify-center py-20">
              <LoadingSpinner size="sm" className="mr-2" />
              <span className="text-text-muted text-sm">{t('monitor.process.detail.loading')}</span>
            </div>
          ) : !hasRenderableFallback ? (
            <div className="flex flex-col items-center justify-center py-20 gap-2">
              <div data-testid="detail-error-only" className="contents">
                <AlertIcon size={24} className="text-error" />
                <span className="text-text-muted text-sm">
                  {String(i18n.t('monitor.process.detail.unavailable', { lng: locale, pid }))}
                </span>
                <span className="text-[10px] text-text-muted">
                  {t('monitor.process.detail.drawer.noFallbackData')}
                </span>
              </div>
            </div>
          ) : (
            <>
              {detailBusy && (
                <div
                  role="status"
                  aria-label={t('monitor.process.detail.loading')}
                  className="sr-only"
                >
                  <span>{t('monitor.process.detail.loading')}</span>
                </div>
              )}
              {refreshFailure && !(
                refreshFailure.code === 'E_ENVIRONMENT_UNAVAILABLE'
                && terminalEnvironmentUnavailable
              ) && (
                <div
                  data-testid="process-detail-refresh-degraded"
                  data-code={refreshFailure.code}
                  role="status"
                  className="mx-4 mt-3 border-l-2 border-warning bg-warning/10 px-3 py-2 text-xs text-text-secondary radius-sm"
                >
                  {/* Changing probe prefixes must not reflow the retained reason's first line. */}
                  <span className="block h-8">{t(detailBusy
                    ? 'monitor.process.detail.probe.state.partial'
                    : refreshFailure.reason === 'E_HISTORY_UNAVAILABLE:generation-not-sampled'
                      ? 'monitor.process.detail.probe.state.unsampled'
                      : 'monitor.process.detail.probe.state.unavailable')}</span>
                  <span id={`${tabsId}-refresh-failure-code`} className="block h-4 font-mono text-[10px] text-text-muted">
                    {refreshFailure.code}
                  </span>
                  <span
                    role="region"
                    aria-labelledby={`${tabsId}-refresh-failure-code`}
                    tabIndex={0}
                    className="block h-8 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[10px] text-text-muted [scrollbar-gutter:stable]"
                  >
                    {refreshFailure.reason}
                  </span>
                </div>
              )}
              {accessReport && (
                <PermissionNotice
                  report={accessReport}
                  onRetry={handleRefresh}
                  onRelaunch={handleRelaunchAsAdmin}
                  isRelaunching={isRelaunching}
                />
              )}
              <div className="p-4 space-y-3" data-testid="process-detail-panel" role="tabpanel" id={`${tabsId}-panel-${activeTab}`} aria-labelledby={`${tabsId}-${activeTab}`}>
                {!detail && (
                  <div className="bg-surface-900 px-3 py-2 border-l-2 border-warning radius-sm">
                    <span className="text-xs text-text-secondary">
                      {t('monitor.process.detail.drawer.snapshotOnly')}
                    </span>
                  </div>
                )}
                {/* Overview Tab — Basic Info */}
              {activeTab === 'overview' && (
                <div className="space-y-3 content-switch-enter">
                  {/* Basic Info Grid */}
                  <div className="grid grid-cols-2 gap-2">
                    <span data-vm-field="name" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.columns.name')} value={displayName} testId="detail-field-name" /></span>
                    <span data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label="PID" value={displayPid} mono testId="detail-field-pid" /></span>
                    <DetailField label="PPID" value={displayPpid} mono />
                    <DetailField label={t('monitor.process.columns.user')} value={displayUserName} />
                    <span data-vm-field="startTime" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.detail.startTime')} value={displayStartTime} /></span>
                    {detail?.scriptPath && (
                      <DetailField label={t('monitor.process.detail.drawer.scriptPath')} value={detail.scriptPath ?? ''} mono copyable />
                    )}
                  </div>

                  {/* Executable Path */}
                  {detail?.executablePath && (
                    <DetailField label={t('monitor.process.detail.drawer.executablePath')} value={detail.executablePath ?? ''} mono copyable />
                  )}

                  {/* Command Line */}
                  <span data-vm-field="status" data-vm-status="data_missing" data-vm-source="ProcessDetail" className="sr-only">
                    {t('monitor.process.detail.drawer.statusInherited')}
                  </span>
                  <span data-vm-field="type" data-vm-status="data_missing" data-vm-source="ProcessDetail" className="sr-only">
                    {t('monitor.process.detail.drawer.typeInherited')}
                  </span>
                  <span data-vm-field="port" data-vm-status={displayConnectionCount > 0 ? 'ok' : 'data_missing'} data-vm-source="ProcessDetail" className="sr-only">
                    {String(i18n.t('monitor.process.detail.drawer.networkConnectionCount', {
                      lng: locale,
                      count: displayConnectionCount,
                    }))}
                  </span>

                  {displayCommandLine !== '-' && (
                    <div data-vm-field="command" data-vm-status="ok" data-vm-source="ProcessDetail" className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.fullCommand')}</span>
                        <button
                          onClick={handleCopyCommand}
                          className="text-text-muted hover:text-text-primary"
                          title={t('monitor.process.actions.copyCommand')}
                        >
                          <CopyIcon size={12} />
                        </button>
                      </div>
                      <p className="text-xs text-text-secondary font-mono break-all">$ {displayCommandLine}</p>
                    </div>
                  )}

                  {/* Working Directory */}
                  {displayWorkingDirectory !== '-' && (
                    <DetailField label={t('monitor.process.detail.workingDirectory')} value={displayWorkingDirectory} mono copyable />
                  )}

                  {/* Quick stats links to other tabs */}
                  <div className="flex flex-wrap gap-2 text-[10px]">
                    {displayConnectionCount > 0 && (
                      <button onClick={() => setActiveTab('network')} className="flex items-center gap-1.5 bg-surface-800 px-2 py-1 hover:bg-surface-700 transition-colors radius-sm">
                        <PortIcon size={12} className="text-gold" />
                        <span className="text-text-muted">
                          {String(i18n.t('monitor.process.detail.drawer.networkConnectionCount', {
                            lng: locale,
                            count: displayConnectionCount,
                          }))}
                        </span>
                      </button>
                    )}
                    {(detail?.relatedProcesses?.length ?? 0) > 0 && (
                      <button onClick={() => setActiveTab('network')} className="flex items-center gap-1.5 bg-surface-800 px-2 py-1 hover:bg-surface-700 transition-colors radius-sm">
                        <ProcessIcon size={12} className="text-steel" />
                        <span className="text-text-muted">
                          {String(i18n.t('monitor.process.detail.drawer.relatedProcessCount', {
                            lng: locale,
                            count: detail?.relatedProcesses?.length ?? 0,
                          }))}
                        </span>
                      </button>
                    )}
                    {totalChildren > 0 && (
                      <span className="flex items-center gap-1.5 bg-surface-800 px-2 py-1 radius-sm">
                        <TreeIcon size={12} className="text-accent" />
                        <span className="text-text-muted">
                          {String(i18n.t('monitor.process.detail.drawer.childProcessCount', {
                            lng: locale,
                            count: totalChildren,
                          }))}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Process Tree (inline collapsible) */}
                  {detail && (detail.ancestorChain.length > 0 || detail.children.length > 0) && (
                    <div className="border-t border-surface-700 pt-3">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider block mb-2">
                        <TreeIcon size={12} className="inline mr-1 text-info" />
                        {t('monitor.process.actions.tree')}
                      </span>
                      {/* Ancestor Chain */}
                      {detail.ancestorChain.length > 0 && (
                        <div className="space-y-0.5 mb-1">
                          {detail.ancestorChain.map((anc, i) => (
                            <div
                              key={anc.pid}
                              className="flex items-center gap-2 bg-surface-900 px-3 py-1 border-l-2 border-info/30"
                              style={{ paddingLeft: `${12 + i * 12}px`, borderRadius: '2px' }}
                            >
                              <span className="text-[10px] text-text-muted">{'>'}</span>
                              <span className="text-xs font-mono text-text-muted">{anc.pid}</span>
                              <span className="text-xs text-text-secondary truncate">{anc.name}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {/* Current process */}
                      <div
                        className="flex items-center gap-2 bg-accent/10 px-3 py-1 border-l-2 border-accent mb-1"
                        style={{ paddingLeft: `${12 + detail.ancestorChain.length * 12}px`, borderRadius: '2px' }}
                      >
                        <span className="text-[10px] text-accent font-bold">*</span>
                        <span className="text-xs font-mono text-accent">{detail.pid}</span>
                        <span className="text-xs text-accent font-bold truncate">{detail.name}</span>
                      </div>
                      {/* Children */}
                      {detail.children.length > 0 && (
                        <div className="space-y-0.5">
                          {detail.children.map(child => (
                            <TreeNodeRow key={child.pid} node={child} />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Resource Tab — CPU/Memory/IO */}
              {activeTab === 'resource' && (
                <div data-vm-field="cpu" data-vm-status="ok" data-vm-source="ProcessDetail" className="space-y-3 content-switch-enter">
                  {/* CPU Chart */}
                  <CpuChart data={cpuHistory} />

                  <div
                    data-testid="process-detail-history-24h"
                    className="min-w-0 bg-surface-900 px-3 py-3 border-l-2 border-accent/70 radius-sm"
                  >
                    <div className="grid min-w-0 gap-2 mb-2">
                      <div className="min-w-0">
                        <span className="text-[10px] text-text-muted uppercase tracking-wider block">
                          {t('monitor.process.detail.drawer.history.title')}
                        </span>
                        <span tabIndex={0} className="block h-8 min-w-0 max-w-full overflow-x-auto whitespace-nowrap text-[10px] text-text-secondary font-mono">
                          {processHistoryName ?? t('common.unknown')}{processHistoryWorkingDir ? ` · ${processHistoryWorkingDir}` : ''}
                        </span>
                      </div>
                      <div
                        className="flex h-10 min-w-0 max-w-full flex-nowrap items-start gap-1 overflow-x-auto"
                        role="group"
                        aria-label={t('monitor.process.detail.drawer.history.metricSelector')}
                      >
                        {PROCESS_HISTORY_METRIC_OPTIONS.map(option => (
                          <button
                            key={option.key}
                            type="button"
                            aria-pressed={historyMetric === option.key}
                            className={`shrink-0 whitespace-nowrap px-2 py-1 text-[10px] font-bold border transition-colors radius-sm ${
                              historyMetric === option.key
                                ? 'border-accent text-accent bg-accent/10'
                                : 'border-surface-700 text-text-muted hover:text-text-primary hover:border-surface-500'
                            }`}
                            onClick={() => setHistoryMetric(option.key)}
                          >
                            {t(option.labelKey)}
                            <span className="ml-1 font-mono font-normal">
                              {currentHistoryMetricValues[option.key]}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      data-testid="process-detail-history-24h-state"
                      role="region"
                      aria-label={t('monitor.process.detail.drawer.history.title')}
                      tabIndex={0}
                      className="h-[108px] min-h-[108px] max-h-[108px] overflow-y-auto break-words [scrollbar-gutter:stable]"
                    >
                      {history24hLoading && !history24h && (
                        <div className="flex items-center gap-2 py-3 text-xs text-text-muted">
                          <LoadingSpinner size="sm" />
                          <span>{t('monitor.process.detail.drawer.history.loading')}</span>
                        </div>
                      )}
                      {history24hError && (
                        <div className="border-l-2 border-warning bg-warning/10 px-2 py-2 text-[11px] text-warning radius-sm">
                          {history24hError}
                        </div>
                      )}
                      {(!history24hError || history24h) && (!history24hLoading || history24h) && (
                        <ProcessSparkline
                          className="w-full"
                          color={selectedHistoryMetric.color}
                          height={108}
                          history={history24h ?? undefined}
                          metric={historyMetric}
                          testId="process-detail-history-24h-chart"
                          width={420}
                        />
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10px] text-text-muted">
                      <span>
                        {String(i18n.t('monitor.process.detail.drawer.history.sampleCount', {
                          lng: locale,
                          count: history24hPointCount,
                        }))}
                      </span>
                      <span>
                        {String(i18n.t('monitor.process.detail.drawer.history.gapCount', {
                          lng: locale,
                          count: history24hGapCount,
                        }))}
                      </span>
                    </div>
                  </div>

                  {/* Memory Usage */}
                  <div className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.memoryUsage')}</span>
                      <span className="font-mono font-bold text-sm text-info">{displayMemoryRss === undefined ? unavailableValue : `${displayMemoryRss} MB`}</span>
                    </div>
                    <div className="h-2 bg-surface-800 radius-sm">
                      <div
                        className="h-full transition-all duration-500 bg-info"
                          style={{ width: displayMemoryRss === undefined ? '0%' : `${Math.min((displayMemoryRss / Math.max(displayMemoryRss, 500)) * 100, 100)}%`, borderRadius: '1px' }}
                      />
                    </div>
                  </div>

                  {/* Resource Details Grid */}
                  <div className="grid grid-cols-2 gap-2">
                    <DetailField label="CPU" value={displayCpuPercent === undefined ? unavailableValue : `${displayCpuPercent.toFixed(1)}%`} mono />
                    <span data-vm-field="memory" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.detail.drawer.memoryRss')} value={displayMemoryRss === undefined ? unavailableValue : `${displayMemoryRss} MB`} mono /></span>
                    <DetailField label={t('monitor.process.detail.drawer.memoryVms')} value={displayMemoryVmsValue} mono />
                    <DetailField label={t('monitor.process.detail.threadCount')} value={displayThreadCount} mono />
                    <DetailField label={t('monitor.process.detail.handleCount')} value={displayHandleCount} mono />
                    <DetailField label={t('monitor.process.detail.drawer.ioRead')} value={displayIoRead} mono />
                    <DetailField label={t('monitor.process.detail.drawer.ioWrite')} value={displayIoWrite} mono />
                  </div>
                </div>
              )}

              {/* Network Tab */}
              {activeTab === 'network' && (
                <div className="space-y-3 content-switch-enter">
                  {/* Connection Stats */}
                  <div className="grid grid-cols-3 gap-2">
                    <div className="bg-surface-900 px-3 py-2 border-l-2 border-success radius-sm">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider block">
                        {t('monitor.process.detail.drawer.network.listening')}
                      </span>
                      <span className="text-sm font-bold font-mono text-success">{connectionStats.listening}</span>
                    </div>
                    <div className="bg-surface-900 px-3 py-2 border-l-2 border-info radius-sm">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider block">
                        {t('monitor.process.detail.drawer.network.established')}
                      </span>
                      <span className="text-sm font-bold font-mono text-info">{connectionStats.established}</span>
                    </div>
                    <div className="bg-surface-900 px-3 py-2 border-l-2 border-surface-500 radius-sm">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider block">
                        {t('monitor.process.detail.drawer.network.other')}
                      </span>
                      <span className="text-sm font-bold font-mono text-text-muted">{connectionStats.other}</span>
                    </div>
                  </div>

                  {/* Connection List — sortable */}
                  {connectionsAvailable === false ? (
                    <div className="flex items-center justify-center py-12">
                      <span className="text-text-muted text-sm">{unavailableValue}</span>
                    </div>
                  ) : connections.length > 0 ? (
                    <div className="space-y-1">
                      {/* Column Headers */}
                      <div className="flex items-center gap-2 px-3 py-1 text-[10px] text-text-muted uppercase tracking-wider">
                        <button onClick={() => handleConnSort('protocol')} className="w-8 flex-shrink-0 hover:text-text-primary cursor-pointer select-none">
                          {t('monitor.process.detail.drawer.network.protocol')}{connSortCol === 'protocol' ? (connSortAsc ? ' ^' : ' v') : ''}
                        </button>
                        <button onClick={() => handleConnSort('localPort')} className="flex-1 text-left hover:text-text-primary cursor-pointer select-none">
                          {t('monitor.process.detail.drawer.network.localAddress')}{connSortCol === 'localPort' ? (connSortAsc ? ' ^' : ' v') : ''}
                        </button>
                        <span className="flex-shrink-0 w-4" />
                        <button onClick={() => handleConnSort('remotePort')} className="flex-1 text-left hover:text-text-primary cursor-pointer select-none">
                          {t('monitor.process.detail.drawer.network.remoteAddress')}{connSortCol === 'remotePort' ? (connSortAsc ? ' ^' : ' v') : ''}
                        </button>
                        <button onClick={() => handleConnSort('state')} className="flex-shrink-0 hover:text-text-primary cursor-pointer select-none">
                          {t('monitor.process.columns.status')}{connSortCol === 'state' ? (connSortAsc ? ' ^' : ' v') : ''}
                        </button>
                      </div>
                      <span className="text-[10px] text-text-muted block mb-1">
                        {String(i18n.t('monitor.process.detail.drawer.connectionCount', {
                          lng: locale,
                          count: connections.length,
                        }))}
                      </span>
                      {sortedConnections.map((conn, i) => (
                        <ConnectionRow key={`${conn.protocol}-${conn.localPort}-${conn.remotePort}-${i}`} conn={conn} />
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center py-8">
                      <PortIcon size={24} className="text-text-muted mb-2" />
                      <span className="text-text-muted text-sm">{t('monitor.process.detail.noNetwork')}</span>
                    </div>
                  )}

                  {/* Related processes */}
                  {(detail?.relatedProcesses?.length ?? 0) > 0 && (
                    <div className="space-y-1">
                      <span className="text-[10px] text-text-muted uppercase tracking-wider block mb-1">
                        {String(i18n.t('monitor.process.detail.drawer.relatedProcesses', {
                          lng: locale,
                          count: detail?.relatedProcesses?.length ?? 0,
                        }))}
                      </span>
                      {detail?.relatedProcesses.map(rp => (
                        <div
                          key={rp.pid}
                          className="flex items-center justify-between bg-surface-900 px-3 py-1.5 border-l-2 border-steel/30 radius-sm"
                        >
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-mono text-text-muted">{rp.pid}</span>
                            <span className="text-xs text-text-primary">{rp.name}</span>
                          </div>
                          <span className="text-[10px] text-text-muted">{rp.detail}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Environment Tab */}
              {activeTab === 'env' && (
                <div className="space-y-3 content-switch-enter">
                  <ProcessProbeNotice
                    loading={envLoading}
                    result={envResult}
                    error={envError}
                    code={envResult?.available === false
                      ? `E_ENVIRONMENT_UNAVAILABLE · ${envResult.unavailableReason ?? 'provider-error'}`
                      : undefined}
                    onRetry={() => { void handleRefresh() }}
                  />

                  {hasRetainedEnvSnapshot && (
                    <div
                      data-testid="process-environment-retained-snapshot"
                      className="border-l-2 border-warning bg-warning/10 px-3 py-2 text-[10px] text-text-secondary radius-sm"
                    >
                      {t('monitor.process.detail.drawer.environment.retainedSnapshot')}
                    </div>
                  )}

                  {/* Search */}
                  <div className="relative">
                    <SearchIcon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      placeholder={t('monitor.process.detail.drawer.environment.search')}
                      value={envSearch}
                      onChange={(e) => setEnvSearch(e.target.value)}
                      className="w-full bg-surface-800 border border-surface-600 px-9 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent radius-sm"
                    />
                    {envSearch && (
                      <button
                        onClick={() => setEnvSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                      >
                        <CloseIcon size={12} />
                      </button>
                    )}
                  </div>

                  {(envResult?.available || hasRetainedEnvSnapshot) && (
                    <span className="text-[10px] text-text-muted block">
                      {String(i18n.t('monitor.process.detail.drawer.environment.resultCount', {
                        lng: locale,
                        filtered: filteredEnvVars.length,
                        total: Object.keys(envVars).length,
                      }))}
                    </span>
                  )}

                  {/* Variables List */}
                  <div className="space-y-0.5 max-h-[400px] overflow-y-auto">
                    {filteredEnvVars.map(([key, value]) => (
                      <ProcessEnvironmentVariableRow key={key} name={key} value={value} />
                    ))}
                    {filteredEnvVars.length === 0 && Object.keys(envVars).length > 0 && (
                      <span className="text-text-muted text-xs block py-4 text-center">
                        {t('monitor.process.detail.drawer.environment.noMatches')}
                      </span>
                    )}
                    {Object.keys(envVars).length === 0 && (envResult?.available || hasRetainedEnvSnapshot) && (
                      <span className="text-text-muted text-xs block py-4 text-center">
                        {t('monitor.process.detail.noEnvironment')}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Modules/DLL Tab */}
              {activeTab === 'modules' && (
                <div className="space-y-3 content-switch-enter">
                  {modulesRequiresElevation && (
                    <div className="flex items-center gap-2 bg-warning/10 px-3 py-2 border-l-2 border-warning radius-sm">
                      <AlertIcon size={14} className="text-warning flex-shrink-0" />
                      <span className="text-xs text-warning">
                        {t('monitor.process.detail.drawer.modules.elevationRequired')}
                      </span>
                    </div>
                  )}

                  {/* Search */}
                  <div className="relative">
                    <SearchIcon size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                    <input
                      type="text"
                      placeholder={t('monitor.process.detail.drawer.modules.search')}
                      value={moduleSearch}
                      onChange={(e) => setModuleSearch(e.target.value)}
                      className="w-full bg-surface-800 border border-surface-600 px-9 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent radius-sm"
                    />
                    {moduleSearch && (
                      <button
                        onClick={() => setModuleSearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
                      >
                        <CloseIcon size={12} />
                      </button>
                    )}
                  </div>

                  <span className="text-[10px] text-text-muted block">
                    {String(i18n.t('monitor.process.detail.drawer.modules.resultCount', {
                      lng: locale,
                      filtered: filteredModules.length,
                      total: modules.length,
                    }))}
                  </span>

                  {/* Module List */}
                  <div className="space-y-0.5 max-h-[400px] overflow-y-auto">
                    {filteredModules.map((mod) => (
                      <div
                        key={mod.path || mod.name}
                        className="flex items-center gap-2 bg-surface-900 px-3 py-1.5 border-l-2 border-surface-600 hover:bg-surface-800 radius-sm"
                        title={mod.path}
                      >
                        <GearIcon size={12} className="text-text-muted flex-shrink-0" />
                        <span className="text-xs font-mono font-bold text-text-primary truncate flex-1" title={mod.name}>
                          {mod.name}
                        </span>
                        <span className="text-[10px] font-mono text-text-muted flex-shrink-0">
                          {mod.sizeKB > 0 ? `${mod.sizeKB} KB` : '-'}
                        </span>
                      </div>
                    ))}
                    {filteredModules.length === 0 && modules.length > 0 && (
                      <span className="text-text-muted text-xs block py-4 text-center">
                        {t('monitor.process.detail.drawer.modules.noMatches')}
                      </span>
                    )}
                    {modules.length === 0 && !modulesRequiresElevation && modulesAvailable !== null && (
                      <div className="flex flex-col items-center justify-center py-8">
                        <GearIcon size={24} className="text-text-muted mb-2" />
                        <span className="text-text-muted text-sm">
                          {modulesAvailable ? t('monitor.process.detail.noModules') : unavailableValue}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {activeTab === 'relations' && (
                <div className="space-y-3 content-switch-enter" data-testid="process-relations-body" aria-busy={relationshipLoading}>
                  {relationshipLoading && !relationship && <div role="status" className="text-xs text-text-muted">{t('common.loading')}</div>}
                  {relationshipFailure && (
                    <div role="status" data-testid="process-relationship-unavailable" data-code={relationshipFailure.code} className="border-l-2 border-warning bg-surface-900 px-3 py-2 text-xs text-text-secondary radius-sm">
                      <span>{t('monitor.process.common.unavailable')} · {relationshipFailure.code}: {relationshipFailure.reason}</span>
                      <button type="button" className="btn-secondary ml-2 px-2 py-1 text-xs" onClick={() => { void loadRelationship() }}>{t('initialization.retry')}</button>
                    </div>
                  )}
                  {relationship && <ProcessRelationshipSections relationship={relationship} canNavigate={exactTargetLive} onOpenProcess={target => navigateMonitorTab('process', { detail: { pid: target.pid, processStartedAt: target.processStartedAt } })} />}
                </div>
              )}
              {activeTab === 'relation-view' && (
                exactTargetLive ? (
                  <div className="space-y-3" data-testid="process-attached-relationship-view">
                    <Suspense fallback={<div role="status" className="text-xs text-text-muted">{t('common.loading')}</div>}>
                      <AttachedGraphView key={`process-graph-${pid}:${processStartedAt}`} scope={attachedScope} minHeight={360} />
                      <AttachedFlowView key={`process-flow-${pid}:${processStartedAt}`} scope={attachedScope} />
                    </Suspense>
                  </div>
                ) : <div role="status" data-testid="process-relationship-identity-stale" data-code="E_STALE" className="text-xs text-text-muted">{t('popout.identityRequired')} · E_STALE</div>
              )}
              </div>
            </>
          )}
          </SideDetailScaffold>
        </div>
      </RightSlideDetailHost>

      {/* Dialogs */}
      <ConfirmDialog
        isOpen={killConfirmTarget !== null}
        title={t('monitor.process.terminateDialog.title')}
        message={String(i18n.t('monitor.process.terminateDialog.message', {
          lng: locale,
          name: displayName,
          pid,
        }))}
        confirmText={t('monitor.process.terminateDialog.confirm')}
        variant="danger"
        onConfirm={handleKill}
        onCancel={() => setKillConfirmTarget(null)}
      />
      <ConfirmDialog
        isOpen={killTreeConfirmTarget !== null}
        title={t('monitor.process.detail.terminateTreeDialog.title')}
        message={String(i18n.t('monitor.process.detail.drawer.terminateTreeDialogMessage', {
          lng: locale,
          name: displayName,
          count: totalChildren,
        }))}
        confirmText={t('monitor.process.detail.terminateTreeDialog.confirm')}
        variant="danger"
        onConfirm={handleKillTree}
        onCancel={() => setKillTreeConfirmTarget(null)}
      />
    </>
  )
})
