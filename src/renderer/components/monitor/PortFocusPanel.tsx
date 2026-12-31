/**
 * PortFocusPanel — Detailed focus view for a single port.
 *
 * Features:
 * - Cache-first progressive rendering (instant basic data, then incremental detail)
 * - Skeleton loading (mimics final layout with placeholder blocks)
 * - Stale data warning badge when data comes from cache/timeout
 * - Common port auto-labeling (80=HTTP, 443=HTTPS, etc.)
 * - Port conflict detection highlighting
 */

import { memo, useEffect, useId, useMemo, useState, useCallback, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { PortFocusData, PortInfo, PortDetailFailure, PortDetailIncrementalResult } from '@shared/types-extended'
import {
  createPortDetailTargetKey,
  serializePopoutLegacyTargetId,
  type PortDetailRequest,
  type PortDetailTarget,
  type PortReleaseRequest,
  type PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'
import type { BlocklistEntry } from '@shared/port-security'
import { buildDefaultBlocklistEntries, classifyPortSecurity, isPortBlocklisted } from '@shared/port-security'
import { createPortTopologyScopeTargetId } from '@shared/topology/scope'
import { ChevronLeftIcon, ProcessIcon, PortIcon, GlobeIcon, RefreshIcon, AlertIcon, NetworkIcon, CloseIcon, WindowIcon } from '../icons'
import { getPortLabel, getPortSecurityInfo, type PortSecurityInfo } from '../../utils/portLabels'
import { openPortInGlobalTopology } from '../../utils/globalTopologyNavigation'
import { useT } from '../../hooks/useT'
import { motionAwareScrollBehavior } from '../../hooks/usePrefersReducedMotion'
import { AttachedGraphView } from './attached/AttachedGraphView'
import { AttachedFlowView } from './attached/AttachedFlowView'
import { SecurityTierBadge } from './port/SecurityTierBadge'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { mergePortFocusData, usePortStore } from '../../stores/portStore'
import { SideDetailScaffold } from './SideDetailScaffold'

function bindHost(port: Pick<PortInfo, 'localAddress' | 'port'>): string {
  const address = port.localAddress.trim().toLowerCase()
  if (address.startsWith('[')) {
    const end = address.indexOf(']')
    if (end > 0) return address.slice(1, end)
  }
  const suffix = `:${port.port}`
  return address.endsWith(suffix) ? address.slice(0, -suffix.length) : address
}

function bindScopesOverlap(leftPort: PortInfo, rightPort: PortInfo): boolean {
  const left = bindHost(leftPort)
  const right = bindHost(rightPort)
  if (left === right) return true
  if (left === '*' || left === 'any' || right === '*' || right === 'any') return true
  if (left === '0.0.0.0') return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(right)
  if (right === '0.0.0.0') return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(left)
  if (left === '::') return right.includes(':')
  if (right === '::') return left.includes(':')
  return false
}

export function getConflictingListenerProcesses(port: PortInfo, allPorts: readonly PortInfo[]): PortInfo[] {
  if (port.state !== 'LISTENING') return []
  const byPid = new Map<number, PortInfo>()
  for (const candidate of allPorts) {
    if (
      candidate.state !== 'LISTENING'
      || candidate.port !== port.port
      || candidate.protocol.toUpperCase() !== port.protocol.toUpperCase()
      || !bindScopesOverlap(port, candidate)
    ) continue
    byPid.set(candidate.pid, candidate)
  }
  return [...byPid.values()]
}

// ============ Sub-Components ============

function DetailRow({
  label,
  value,
  color,
  unavailableText,
  availabilityState,
  testId
}: {
  label: string
  value: string | number | undefined
  color?: string
  unavailableText?: string
  availabilityState?: 'ready' | 'stale' | 'unavailable'
  testId?: string
}) {
  const unavailable = value === undefined || value === ''
  if (unavailable && unavailableText === undefined) return null
  return (
    <div
      className="flex items-start justify-between py-1 border-b border-surface-700/50 last:border-0"
      data-testid={testId}
      data-availability-state={availabilityState ?? (unavailable ? 'unavailable' : 'ready')}
    >
      <span className="text-[10px] text-text-muted uppercase tracking-wider flex-shrink-0 mr-3">
        {label}
      </span>
      <span className={`text-[11px] font-mono text-right break-all ${color ?? 'text-text-primary'}`}>
        {unavailable ? unavailableText : value}
      </span>
    </div>
  )
}

/** Skeleton placeholder block that mimics a detail row. */
function SkeletonRow() {
  return (
    <div className="flex items-center justify-between py-1.5 border-b border-surface-700/50 last:border-0 animate-pulse">
      <span className="h-2.5 w-12 bg-surface-600 radius-sm" />
      <span className="h-2.5 w-20 bg-surface-600 radius-sm" />
    </div>
  )
}

/** Skeleton placeholder for a section. */
function SkeletonSection({ title, rows = 4 }: { title: string; rows?: number }) {
  return (
    <section>
      <h4
        className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
        style={{ fontFamily: 'var(--font-display)' }}
      >
        {title}
      </h4>
      <div className="bg-surface-800 p-2 border-l-2 border-surface-600 animate-pulse radius-sm">
        {Array.from({ length: rows }).map((_, i) => (
          <SkeletonRow key={i} />
        ))}
      </div>
    </section>
  )
}

function AvailabilityNotice({
  section,
  availability
}: {
  section: 'process' | 'sibling-ports' | 'connections' | 'process-children'
  availability: PortFocusData['availability'][keyof PortFocusData['availability']]
}) {
  const { t } = useT()
  if (availability.state === 'ready') return null
  const label = availability.state === 'empty'
    ? section === 'connections'
      ? t('monitor.process.detail.noNetwork')
      : t('common.noData')
    : availability.state === 'partial'
      ? t('dashboard.status.partial')
      : availability.state === 'stale'
        ? t('monitor.port.detail.staleCache')
        : t('monitor.port.detail.unavailable')
  const reasonKey = (() => {
    switch (availability.unavailableReason) {
      case 'permission-denied': return 'monitor.port.detail.permissionActionUnavailable'
      case 'scanner-unavailable':
      case 'provider-unsupported': return 'monitor.port.detail.scannerNotReadyActionUnavailable'
      case 'process-exited':
      case 'port-target-missing': return 'monitor.port.detail.ownerExitedActionUnavailable'
      case 'process-generation-changed':
      case 'port-target-reused': return 'monitor.port.detail.pidReusedActionUnavailable'
      case 'timeout': return 'monitor.port.detail.timeoutActionUnavailable'
      case 'cancelled': return 'monitor.port.detail.exactIdentityUnavailable'
      case 'provider-error': return 'monitor.port.detail.loadFailed'
      default: return null
    }
  })()
  const failureCode = availability.reason?.match(/\bE_[A-Z_]+\b/)?.[0]
  const localizedReason = reasonKey ? t(reasonKey) : null
  return (
    <div
      data-testid={`port-${section}-availability`}
      data-availability-state={availability.state}
      data-availability-provenance={availability.provenance}
      data-availability-retryable={String(availability.retryable)}
      data-unavailable-reason={availability.unavailableReason}
      data-requires-elevation={availability.requiresElevation === undefined ? undefined : String(availability.requiresElevation)}
      className="bg-surface-800 px-2 py-1.5 text-[10px] text-text-muted border-l-2 border-surface-600 radius-sm"
    >
      {localizedReason
        ? `${label}: ${failureCode ? `${failureCode} · ` : ''}${localizedReason}`
        : label}
    </div>
  )
}

function availabilityCountTitle(
  template: string,
  count: number,
  state: PortFocusData['availability']['process']['state']
): string {
  return state === 'ready' || state === 'empty'
    ? template.replace('{{count}}', String(count))
    : template.replace(/\s*[（(]\s*\{\{count\}\}\s*[)）]\s*$/, '')
}

/** Stale data warning badge. */
function StaleWarning({ source }: { source: 'cache' | 'timeout' }) {
  const { t } = useT()
  const message = source === 'timeout'
    ? t('monitor.port.detail.staleTimeout', 'Query timed out - showing cached data')
    : t('monitor.port.detail.staleCache', 'Showing cached data')
  return (
    <div
      data-testid="port-stale-warning"
      data-stale-source={source}
      data-stale-position="top"
      className="flex items-center gap-1.5 px-2 py-1 bg-warning/10 border-l-2 border-warning text-[10px] text-warning radius-sm"
    >
      <AlertIcon size={10} />
      <span>{message}</span>
    </div>
  )
}

function TimeoutBanner({
  ageSec,
  lightModeEnabled,
  onRetry,
  onToggleLightMode
}: {
  ageSec: number | null
  lightModeEnabled: boolean
  onRetry: () => void
  onToggleLightMode: (enabled: boolean) => void
}) {
  const { t } = useT()
  const description = lightModeEnabled
    ? t('monitor.port.detail.lightModeActive', 'Light mode is active - showing the latest scan snapshot only')
    : ageSec === null || ageSec < 1
      ? t('monitor.port.detail.timeoutCached', 'Query timed out - showing cached data')
      : t('monitor.port.detail.timeoutCachedAge', 'Query timed out - showing cached data from {{seconds}} seconds ago')
          .replace('{{seconds}}', String(ageSec))

  return (
    <div
      data-testid="port-timeout-banner"
      className="flex flex-col gap-2 px-2.5 py-2 bg-warning/10 border-l-2 border-warning text-[10px] text-warning radius-sm"
    >
      <div className="flex items-start gap-1.5">
        <AlertIcon size={10} className="mt-0.5 flex-shrink-0" />
        <span>{description}</span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          data-testid="port-timeout-retry-button"
          onClick={onRetry}
          className="px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-primary border border-surface-600 transition-colors radius-sm"
        >
          {t('monitor.port.detail.retry', 'Retry')}
        </button>
        <label className="flex items-center gap-1.5 text-text-secondary">
          <input
            data-testid="port-light-mode-toggle"
            aria-label={t('monitor.port.detail.lightMode', 'Use light mode')}
            type="checkbox"
            checked={lightModeEnabled}
            onChange={(event) => onToggleLightMode(event.target.checked)}
          />
          <span>{t('monitor.port.detail.lightMode', 'Use light mode')}</span>
        </label>
      </div>
    </div>
  )
}

const STATE_COLORS: Record<string, { text: string; bg: string }> = {
  LISTENING:    { text: 'text-success', bg: 'bg-success' },
  ESTABLISHED:  { text: 'text-accent', bg: 'bg-accent' },
  TIME_WAIT:    { text: 'text-warning', bg: 'bg-warning' },
  CLOSE_WAIT:   { text: 'text-error', bg: 'bg-error' }
}

const SECURITY_TIER_KEYS = {
  Local: 'monitor.port.securityTier.Local',
  LAN: 'monitor.port.securityTier.LAN',
  'WAN-Capable': 'monitor.port.securityTier.WAN-Capable',
  Suspicious: 'monitor.port.securityTier.Suspicious',
} as const

const PORT_DETAIL_TABS = [
  { key: 'basic', labelKey: 'monitor.port.detail.tabs.basic' },
  { key: 'process', labelKey: 'monitor.port.detail.tabs.process' },
  { key: 'network', labelKey: 'monitor.port.detail.tabs.network' },
  { key: 'relations', labelKey: 'monitor.port.detail.tabs.relations' },
  { key: 'security', labelKey: 'monitor.port.detail.tabs.security' },
] as const

type PortDetailTab = typeof PORT_DETAIL_TABS[number]['key']
type PortTargetResolutionState = Pick<PortTargetResolutionResult, 'status' | 'retryable'>

// ============ Main Component ============

interface PortFocusPanelProps {
  port: PortInfo
  target?: PortDetailTarget
  presentation?: 'focus' | 'embedded'
  onClose: () => void
  onFocusProcess?: (pid: number, processStartedAt?: number) => void
  onViewInGraph?: (port: number) => void
  /** Original full-scan focus data API (kept for compatibility). */
  getPortFocusData?: (port: number) => Promise<PortFocusData | null>
  /** Incremental cache-first API (preferred when available). */
  getPortDetailIncremental?: (request: PortDetailRequest) => Promise<PortDetailIncrementalResult>
  /** Release this panel's exact sender/request lease. */
  cancelPortQuery?: (request: PortDetailRequest) => Promise<boolean>
  /** Release only this panel's already-validated exact target. */
  releasePort?: (request: PortReleaseRequest) => Promise<boolean>
  /** Presentation owner state; stale/unresolved targets never expose destructive actions. */
  targetState?: 'resolved' | 'stale' | 'unresolved'
  /** Typed result from the existing exact-target resolver. */
  targetResolution?: PortTargetResolutionState
  /** Retries the existing resolver owner without issuing a second request path. */
  onRetryTargetResolution?: () => void
  /** All ports for conflict detection. */
  allPorts?: PortInfo[]
  /** Last successful port list scan time, used to explain stale cache age. */
  lastScanTime?: Date | null
  blocklistEntries?: readonly BlocklistEntry[]
  /** False when only the immutable target tuple is known and live scanner fields are unavailable. */
  basicSnapshotAvailable?: boolean
}

interface PendingPortRelease {
  target: PortDetailTarget
  targetKey: string
  port: number
  processName: string
  pid: number
}

export const PortFocusPanel = memo(function PortFocusPanel({
  port,
  target,
  presentation = 'focus',
  onClose,
  onFocusProcess,
  onViewInGraph,
  getPortDetailIncremental,
  cancelPortQuery,
  releasePort,
  targetState = target ? 'resolved' : 'unresolved',
  targetResolution,
  onRetryTargetResolution,
  allPorts,
  lastScanTime = null,
  blocklistEntries = buildDefaultBlocklistEntries(),
  basicSnapshotAvailable = true
}: PortFocusPanelProps) {
  const { t } = useT()
  const tabIdPrefix = useId()
  const tabPanelId = `${tabIdPrefix}-tabpanel`
  const [focusData, setFocusData] = useState<PortFocusData | null>(null)
  const [isLoadingFull, setIsLoadingFull] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dataSource, setDataSource] = useState<'cache' | 'incremental' | 'timeout' | null>(null)
  const [isStale, setIsStale] = useState(false)
  const [cachedAgeSec, setCachedAgeSec] = useState<number | null>(null)
  const [queryMode, setQueryMode] = useState<'full' | 'light'>('full')
  const [activeTab, setActiveTab] = useState<PortDetailTab>('basic')
  const [validatedTargetKey, setValidatedTargetKey] = useState<string | null>(null)
  const [identityInvalidatedTargetKey, setIdentityInvalidatedTargetKey] = useState<string | null>(null)
  const [pendingRelease, setPendingRelease] = useState<PendingPortRelease | null>(null)
  const [isReleasing, setIsReleasing] = useState(false)
  const [releaseError, setReleaseError] = useState<string | null>(null)
  const activeRequestRef = useRef<PortDetailRequest | null>(null)
  const attachedTopologySectionRef = useRef<HTMLElement | null>(null)
  const focusAttachedTopologyRef = useRef(false)
  const tabRefs = useRef(new Map<PortDetailTab, HTMLButtonElement>())
  const targetKey = target ? createPortDetailTargetKey(target) : null
  const canonicalPortDetail = usePortStore((state) => (
    targetKey ? state.portDetails.get(targetKey) : undefined
  ))
  const currentTargetKeyRef = useRef(targetKey)
  const releaseAttemptRevisionRef = useRef(0)
  const activeReleaseAttemptRef = useRef<{ revision: number; targetKey: string } | null>(null)
  currentTargetKeyRef.current = targetKey
  const canonicalIdentityInvalidated = canonicalPortDetail !== undefined
    && Object.values(canonicalPortDetail.data.availability).some(section => (
      section.unavailableReason === 'port-target-missing'
      || section.unavailableReason === 'port-target-reused'
      || section.unavailableReason === 'process-generation-changed'
    ))
  const identityInvalidated = targetKey !== null
    && (identityInvalidatedTargetKey === targetKey || canonicalIdentityInvalidated)
  const effectiveTargetState = identityInvalidated ? 'stale' as const : targetState
  const readyTargetKey = effectiveTargetState === 'resolved' && basicSnapshotAvailable ? targetKey : null
  const basicReady = readyTargetKey !== null
  const basicReadyAt = useMemo(() => readyTargetKey !== null
    ? (typeof performance === 'undefined' ? Date.now() : performance.now())
    : undefined, [readyTargetKey])
  const portTargetIdentity = effectiveTargetState === 'resolved' ? target : undefined
  const headerAvailabilityState = !basicSnapshotAvailable || effectiveTargetState === 'unresolved'
    ? 'unavailable' as const
    : effectiveTargetState === 'stale' || isStale
      ? 'stale' as const
      : 'ready' as const

  const conflictingProcesses = getConflictingListenerProcesses(port, allPorts ?? [])
  const hasConflict = conflictingProcesses.length > 1

  const buildLightweightFocusData = useCallback((lightMode = false): PortFocusData => {
    const observedAt = Date.now()
    const exactOwnerMatchesPort = targetState === 'resolved'
      && target?.owner.kind === 'process'
      && target.port === port.port
      && target.protocol === port.protocol
      && target.localAddress === port.localAddress
      && target.owner.pid === port.pid
    const siblingPorts: PortInfo[] = []
    const pendingState = exactOwnerMatchesPort && !lightMode ? 'partial' as const : 'unavailable' as const
    const pendingReason = !exactOwnerMatchesPort
      ? t('monitor.port.detail.exactIdentityUnavailable', 'Exact port identity is unavailable')
      : lightMode
        ? t('monitor.port.detail.lightModeActive', 'Light mode is active - showing the latest scan snapshot only')
        : t('monitor.port.detail.enrichmentPending', 'Detail enrichment is pending')
    return {
      port,
      process: null,
      siblingPorts,
      connections: [],
      processChildren: [],
      availability: {
        process: {
          state: pendingState,
          provenance: exactOwnerMatchesPort ? 'process-scanner' : 'none',
          observedAt,
          reason: pendingReason,
          retryable: true
        },
        siblingPorts: {
          state: pendingState,
          provenance: exactOwnerMatchesPort ? 'scanner-cache' : 'none',
          observedAt,
          reason: pendingReason,
          retryable: true
        },
        connections: {
          state: pendingState,
          provenance: exactOwnerMatchesPort ? 'scanner-cache' : 'none',
          observedAt,
          reason: pendingReason,
          retryable: true
        },
        processChildren: {
          state: pendingState,
          provenance: exactOwnerMatchesPort ? 'process-scanner' : 'none',
          observedAt,
          reason: pendingReason,
          retryable: true
        }
      }
    }
  }, [port, t, target, targetState])

  const buildUnavailableFocusData = useCallback((failure?: PortDetailFailure): PortFocusData => {
    const snapshot = buildLightweightFocusData()
    const observedAt = Date.now()
    const targetIsStale = failure?.code === 'E_STALE'
    const unavailable = {
      state: targetIsStale ? 'stale' as const : 'unavailable' as const,
      provenance: 'none' as const,
      observedAt,
      reason: failure ? `${failure.code}: ${failure.message}` : t('monitor.port.detail.loadFailed'),
      unavailableReason: failure?.unavailableReason ?? 'provider-error' as const,
      retryable: failure?.retryable ?? true,
    }
    return {
      ...snapshot,
      siblingPorts: [],
      availability: {
        ...snapshot.availability,
        process: unavailable,
        siblingPorts: unavailable,
        connections: unavailable,
        processChildren: unavailable,
      },
    }
  }, [buildLightweightFocusData, t])

  const loadData = useCallback(async () => {
    const previousRequest = activeRequestRef.current
    if (previousRequest && cancelPortQuery) void cancelPortQuery(previousRequest)
    activeRequestRef.current = null
    setError(null)
    setIsLoadingFull(true)
    const cachedEntry = targetKey ? usePortStore.getState().portDetails.get(targetKey) : undefined
    const cached = cachedEntry?.data
    const pending = buildLightweightFocusData()
    setFocusData(cached ? mergePortFocusData(cached, pending) : pending)
    setDataSource(null)
    setValidatedTargetKey(null)
    setPendingRelease(null)
    setReleaseError(null)
    setCachedAgeSec(lastScanTime ? Math.max(0, Math.floor((Date.now() - lastScanTime.getTime()) / 1000)) : null)

    if (queryMode === 'light') {
      setFocusData(buildLightweightFocusData(true))
      setDataSource('cache')
      setIsStale(true)
      setValidatedTargetKey(null)
      setIsLoadingFull(false)
      return
    }

    if (targetState !== 'resolved' || !target || !targetKey || !getPortDetailIncremental) {
      setDataSource('cache')
      setIsStale(true)
      setValidatedTargetKey(null)
      setError(t(
        'monitor.port.detail.exactIdentityUnavailableSnapshot',
        'Exact port identity is unavailable; showing the current scanner snapshot only.'
      ))
      setIsLoadingFull(false)
      return
    }

    const request: PortDetailRequest = {
      target,
      requestId: globalThis.crypto.randomUUID()
    }
    activeRequestRef.current = request
    try {
      const result = await getPortDetailIncremental(request)
      if (
        activeRequestRef.current?.requestId !== request.requestId
        || result.requestId !== request.requestId
        || createPortDetailTargetKey(result.target) !== targetKey
      ) return

      const newerCanonical = usePortStore.getState().portDetails.get(targetKey)
      if (newerCanonical && newerCanonical.revision > result.revision) {
        const canonicalIsStale = Object.values(newerCanonical.data.availability)
          .some(section => section.state === 'stale' || section.state === 'unavailable')
        const canonicalIdentityInvalidated = Object.values(newerCanonical.data.availability).some(section => (
          section.unavailableReason === 'port-target-missing'
          || section.unavailableReason === 'port-target-reused'
          || section.unavailableReason === 'process-generation-changed'
        ))
        setFocusData(newerCanonical.data)
        setDataSource('cache')
        setIsStale(canonicalIsStale)
        setIdentityInvalidatedTargetKey(canonicalIdentityInvalidated ? targetKey : null)
        setValidatedTargetKey(canonicalIsStale ? null : targetKey)
        return
      }

      if (result.data) {
        setFocusData(usePortStore.getState().updatePortDetail(target, result.data, result.revision))
      } else {
        const unavailable = buildUnavailableFocusData(result.failure)
        setFocusData(usePortStore.getState().updatePortDetail(target, unavailable, result.revision))
      }
      if (result.failure?.code === 'E_STALE') {
        setIdentityInvalidatedTargetKey(targetKey)
      } else if (result.data !== null && !result.isStale) {
        setIdentityInvalidatedTargetKey(null)
      }
      setDataSource(result.source)
      setIsStale(result.isStale)
      setValidatedTargetKey(result.data !== null && !result.isStale ? targetKey : null)
    } catch {
      if (activeRequestRef.current?.requestId !== request.requestId) return
      const reason = t('monitor.port.detail.loadFailed')
      const unavailable = buildUnavailableFocusData({
        code: 'E_PROVIDER',
        unavailableReason: 'provider-error',
        message: reason,
        retryable: true,
      })
      const cached = usePortStore.getState().portDetails.get(targetKey)?.data
      setFocusData(cached ? mergePortFocusData(cached, unavailable) : unavailable)
      setDataSource('cache')
      setIsStale(true)
      setError(reason)
    } finally {
      if (activeRequestRef.current?.requestId === request.requestId) {
        activeRequestRef.current = null
        setIsLoadingFull(false)
      }
    }
  }, [lastScanTime, queryMode, buildLightweightFocusData, buildUnavailableFocusData, cancelPortQuery, getPortDetailIncremental, t, target, targetKey, targetState])

  const loadDataRef = useRef(loadData)
  loadDataRef.current = loadData

  useEffect(() => {
    loadDataRef.current()
    return () => {
      const request = activeRequestRef.current
      activeRequestRef.current = null
      if (request && cancelPortQuery) void cancelPortQuery(request)
    }
  }, [targetKey, targetState, queryMode, getPortDetailIncremental, cancelPortQuery])

  const stateColor = STATE_COLORS[port.state] ?? { text: 'text-text-muted', bg: 'bg-surface-500' }
  const portLabel = getPortLabel(port.port)
  const serviceLabel = focusData?.process?.services?.map(service => {
    const identity = service.displayName && service.displayName !== service.name
      ? `${service.displayName} (${service.name})`
      : service.name
    return [identity, service.state, service.startMode].filter(Boolean).join(' · ')
  }).join('; ') || portLabel
  const showTimeoutBanner = dataSource === 'timeout' || queryMode === 'light'

  const handleRetry = useCallback(() => {
    if (queryMode === 'full') {
      void loadData()
      return
    }

    setQueryMode('full')
  }, [loadData, queryMode])

  const handleRefresh = useCallback(() => {
    void loadData()
  }, [loadData])

  const handleToggleLightMode = useCallback((enabled: boolean) => {
    setQueryMode(enabled ? 'light' : 'full')
  }, [])

  // Port security classification
  const isExternalFacing = port.localAddress
    ? !port.localAddress.startsWith('127.0.0.1') && !port.localAddress.startsWith('localhost') && !port.localAddress.startsWith('[::1]')
    : false
  const portSecurity: PortSecurityInfo = getPortSecurityInfo(port.port, isExternalFacing)
  const configuredBlocklistMatch = isPortBlocklisted(port.port, port.localAddress, blocklistEntries)
  const isPrivilegedPort = port.port < 1024
  const privilegedPortDescription = t(
    'monitor.port.securityInfo.privileged.description',
    'Ports below 1024 usually require administrator privileges'
  )
  const securityTier = classifyPortSecurity({
    port: port.port,
    address: port.localAddress,
    blocklisted: configuredBlocklistMatch
  })
  const matchesBlocklistRule = securityTier.reasons.some(reason => (
    reason === 'default-suspicious-port' || reason === 'user-blocklist'
  ))
  const localizedPortState = (state: string) => {
    if (state === 'LISTENING') return t('monitor.port.state.listening', 'Listening')
    if (state === 'ESTABLISHED') return t('monitor.port.state.established', 'Connected')
    if (state === 'TIME_WAIT') return t('monitor.port.state.timeWait', 'Time wait')
    if (state === 'CLOSE_WAIT') return t('monitor.port.state.closeWait', 'Close wait')
    return state
  }
  const localizedSecurityTier = t(SECURITY_TIER_KEYS[securityTier.tier])
  const unavailableText = t('monitor.port.detail.unavailable', 'Unavailable')
  const targetMatchesPort = Boolean(target
    && target.protocol === port.protocol
    && target.localAddress === port.localAddress
    && target.port === port.port
    && (target.owner.kind === 'process'
      ? target.owner.pid === port.pid
      : port.pid <= 0))
  const canRelease = Boolean(
    releasePort
    && target
    && target.owner.kind === 'process'
    && effectiveTargetState === 'resolved'
    && basicSnapshotAvailable
    && targetMatchesPort
    && validatedTargetKey === targetKey
    && !isLoadingFull
    && !isStale
    && queryMode === 'full'
    && !error
    && !isReleasing
    && !isPrivilegedPort
  )

  useEffect(() => {
    if (!canRelease || pendingRelease?.targetKey !== targetKey) setPendingRelease(null)
  }, [canRelease, pendingRelease?.targetKey, targetKey])

  useEffect(() => {
    const attempt = activeReleaseAttemptRef.current
    if (attempt && attempt.targetKey !== targetKey) {
      activeReleaseAttemptRef.current = null
      setIsReleasing(false)
    }
  }, [targetKey])

  useEffect(() => () => {
    activeReleaseAttemptRef.current = null
  }, [])

  const handleRelease = useCallback(async () => {
    if (!releasePort || !pendingRelease || !canRelease || pendingRelease.targetKey !== targetKey) {
      setPendingRelease(null)
      return
    }
    const releaseSnapshot = pendingRelease
    const attempt = {
      revision: releaseAttemptRevisionRef.current + 1,
      targetKey: releaseSnapshot.targetKey
    }
    releaseAttemptRevisionRef.current = attempt.revision
    activeReleaseAttemptRef.current = attempt
    const isCurrentAttempt = () => (
      activeReleaseAttemptRef.current?.revision === attempt.revision
      && currentTargetKeyRef.current === attempt.targetKey
    )
    setPendingRelease(null)
    setReleaseError(null)
    setIsReleasing(true)
    try {
      const released = await releasePort({
        target: releaseSnapshot.target,
        requestId: globalThis.crypto.randomUUID(),
        confirmedBy: 'port-detail-release-confirm-dialog'
      })
      if (!isCurrentAttempt()) return
      if (!released) throw new Error(t('monitor.port.detail.releaseFailed', 'Port release was not completed'))
      onClose()
    } catch {
      if (!isCurrentAttempt()) return
      setReleaseError(t('monitor.port.detail.releaseFailed', 'Port release was not completed'))
    } finally {
      if (isCurrentAttempt()) {
        activeReleaseAttemptRef.current = null
        setIsReleasing(false)
      }
    }
  }, [canRelease, onClose, pendingRelease, releasePort, t, targetKey])

  // Show skeleton for sections that need incremental data, but always show basic info from port prop
  const showProcessSkeleton = isLoadingFull && !focusData?.process
  const showConnectionsSkeleton = isLoadingFull && (!focusData || focusData.connections.length === 0)
  const exactTopologyAvailable = effectiveTargetState === 'resolved' && target !== undefined
  const topologyScopeTargetId = exactTopologyAvailable ? createPortTopologyScopeTargetId(target) : null
  const targetProcessOwner = effectiveTargetState === 'resolved' && target?.owner.kind === 'process' ? target.owner : null
  const exactActionUnavailableReason = exactTopologyAvailable
    ? undefined
    : t(
        'monitor.port.detail.exactActionUnavailable',
        'This action is unavailable until the exact current port target is verified'
      )
  const targetResolutionReason = useMemo(() => {
    switch (targetResolution?.status) {
      case 'ownerless':
        return t('monitor.port.detail.ownerlessActionUnavailable', 'This port has no process owner to release')
      case 'scanner-not-ready':
        return t('monitor.port.detail.scannerNotReadyActionUnavailable', 'The scanner is not ready to verify the exact port target')
      case 'permission-denied':
        return t('monitor.port.detail.permissionActionUnavailable', 'Permission was denied while verifying the exact port target')
      case 'owner-exited':
        return t('monitor.port.detail.ownerExitedActionUnavailable', 'The port owner exited before its identity could be verified')
      case 'pid-reused':
        return t('monitor.port.detail.pidReusedActionUnavailable', 'The port PID now belongs to a different process generation')
      case 'timeout':
        return t('monitor.port.detail.timeoutActionUnavailable', 'Exact port target verification timed out')
      case 'ambiguous':
        return t('monitor.port.detail.ambiguousActionUnavailable', 'More than one current port target matches this card')
      default:
        return undefined
    }
  }, [t, targetResolution?.status])
  const exactTargetStateLabel = effectiveTargetState === 'resolved'
    ? t('monitor.port.detail.exactTargetVerified', 'Exact target verified')
    : targetResolutionReason ?? (effectiveTargetState === 'stale'
        ? t('popout.port.stale')
        : t('popout.port.unresolved'))
  const releaseUnavailableText = isPrivilegedPort
    ? privilegedPortDescription
    : t('monitor.port.detail.releaseUnavailable', 'Release is unavailable until the exact current target is verified')
  const releaseAvailabilityText = canRelease
    ? t('monitor.port.detail.releaseAvailable', 'Available after confirmation')
    : releasePort
      ? releaseUnavailableText
      : t('monitor.port.detail.releaseNotSupported', 'Release is unavailable in this presentation')

  const openAttachedTopology = useCallback(() => {
    if (!exactTopologyAvailable) return
    focusAttachedTopologyRef.current = true
    setActiveTab('relations')
  }, [exactTopologyAvailable])

  useEffect(() => {
    if (activeTab !== 'relations' || !focusAttachedTopologyRef.current) return
    focusAttachedTopologyRef.current = false
    attachedTopologySectionRef.current?.scrollIntoView?.({ block: 'start', behavior: motionAwareScrollBehavior() })
    attachedTopologySectionRef.current?.focus({ preventScroll: true })
  }, [activeTab])

  useEffect(() => {
    if (activeTab === 'relations' && !exactTopologyAvailable) setActiveTab('basic')
  }, [activeTab, exactTopologyAvailable])

  const openInGlobalTopology = useCallback(() => {
    if (effectiveTargetState !== 'resolved' || !target) return
    openPortInGlobalTopology(port, target)
  }, [effectiveTargetState, port, target])

  const handleTabKeyDown = useCallback((
    event: ReactKeyboardEvent<HTMLButtonElement>,
    currentTab: PortDetailTab
  ) => {
    const enabledTabs = PORT_DETAIL_TABS.filter(tab => tab.key !== 'relations' || exactTopologyAvailable)
    const currentIndex = enabledTabs.findIndex(tab => tab.key === currentTab)
    if (currentIndex < 0) return

    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % enabledTabs.length
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + enabledTabs.length) % enabledTabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = enabledTabs.length - 1
    if (nextIndex === null) return

    event.preventDefault()
    const nextTab = enabledTabs[nextIndex]?.key
    if (!nextTab) return
    setActiveTab(nextTab)
    tabRefs.current.get(nextTab)?.focus()
  }, [exactTopologyAvailable])

  const sideDetailFooter = <>
    {presentation === 'embedded' ? (
      <button
        type="button"
        data-testid="port-embedded-topology-button"
        data-graph-entry="port-focus-embedded-topology"
        data-graph-kind="attached"
        disabled={!exactTopologyAvailable}
        aria-description={exactActionUnavailableReason}
        onClick={openAttachedTopology}
        className="btn-sm text-[10px] flex items-center gap-1 px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-secondary hover:text-text-primary border border-surface-600 disabled:cursor-not-allowed disabled:opacity-50 transition-colors radius-sm"
      >
        <NetworkIcon size={10} />
        {t('monitor.port.detail.relationshipView', 'Relationship view')}
      </button>
    ) : null}
    {onFocusProcess && targetProcessOwner && (
      <button
        type="button"
        data-testid="port-focus-process-button"
        onClick={() => onFocusProcess(
          targetProcessOwner.pid,
          targetProcessOwner.processStartedAt
        )}
        className="btn-sm text-[10px] flex items-center gap-1 px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-secondary hover:text-text-primary border border-surface-600 transition-colors radius-sm"
      >
        <ProcessIcon size={10} />
        {t('monitor.port.detail.focusProcess', 'Focus process')}
      </button>
    )}
    <button
      type="button"
      data-testid="port-view-in-graph-button"
      data-graph-entry="port-focus-action"
      data-graph-kind="attached"
      onClick={() => onViewInGraph ? onViewInGraph(port.port) : openAttachedTopology()}
      disabled={!exactTopologyAvailable}
      aria-description={exactActionUnavailableReason}
      className="btn-sm text-[10px] flex items-center gap-1 px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-secondary hover:text-text-primary border border-surface-600 disabled:cursor-not-allowed disabled:opacity-50 transition-colors radius-sm"
    >
      <GlobeIcon size={10} />
      {t('monitor.port.detail.viewInGraph', 'View in graph')}
    </button>
    <button
      type="button"
      data-testid="port-global-topology-action-button"
      data-graph-entry="port-focus-global-topology-action"
      data-graph-kind="global"
      onClick={openInGlobalTopology}
      disabled={effectiveTargetState !== 'resolved' || !target}
      aria-description={exactActionUnavailableReason}
      className="btn-sm text-[10px] flex items-center gap-1 px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-secondary hover:text-text-primary border border-surface-600 disabled:cursor-not-allowed disabled:opacity-50 transition-colors radius-sm"
    >
      <GlobeIcon size={10} />
      {t('monitor.port.detail.globalTopology', 'Global topology')}
    </button>
    {presentation === 'embedded' ? (
      <button
        type="button"
        onClick={handleRefresh}
        className="btn-sm text-[10px] flex items-center gap-1 px-2 py-1 bg-surface-800 hover:bg-surface-700 text-text-secondary hover:text-text-primary border border-surface-600 transition-colors radius-sm"
      >
        <RefreshIcon size={10} />
        {t('common.refresh', 'Refresh')}
      </button>
    ) : null}
    {releasePort ? (
      <button
        type="button"
        data-testid="port-detail-release-button"
        disabled={!canRelease}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => {
          if (!target || !targetKey || target.owner.kind !== 'process') return
          setPendingRelease({
            target,
            targetKey,
            port: port.port,
            processName: port.processName,
            pid: port.pid
          })
        }}
        className="btn-sm flex items-center gap-1 border border-error/50 bg-error/10 px-2 py-1 text-[10px] text-error transition-colors hover:bg-error/20 disabled:cursor-not-allowed disabled:opacity-50 radius-sm"
        aria-label={t('monitor.port.action.release', 'Release port')}
        title={canRelease
          ? t('monitor.port.action.release', 'Release port')
          : releaseUnavailableText}
        aria-description={!canRelease ? releaseUnavailableText : undefined}
      >
        <CloseIcon size={10} />
        {isReleasing
          ? t('monitor.port.detail.releasing', 'Releasing...')
          : t('monitor.port.action.release', 'Release port')}
      </button>
    ) : null}
    {releaseError ? (
      <span data-testid="port-detail-release-error" role="status" className="min-w-0 text-[10px] text-error">
        {releaseError}
      </span>
    ) : null}
  </>

  return (
    <div
      data-testid="port-focus-panel"
      data-port-focus-presentation={presentation}
      data-port-detail-basic-ready={String(basicReady)}
      data-port-detail-basic-ready-at={basicReadyAt}
      data-port-detail-target-key={targetKey ?? undefined}
      data-port-detail-target-state={effectiveTargetState}
      data-detach-capability="browserwindow-independent"
      className={`port-detail-responsive h-full min-h-0 w-full max-w-full bg-surface-900 flex flex-col overflow-hidden radius-none ${presentation === 'focus' ? 'border-l-2 border-surface-600' : ''}`}
    >
      <SideDetailScaffold
        header={presentation === 'focus' ? <>
          <div data-testid="port-detail-header-identity" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden whitespace-nowrap">
            <PortIcon size={14} className="port-detail-header-decorative-icon text-accent flex-shrink-0" />
            <span className="flex-shrink-0 text-sm font-bold text-accent font-mono">:{port.port}</span>
            {portLabel && (
              <span className="min-w-0 flex-1 truncate text-[10px] text-text-muted" title={portLabel}>
                {portLabel}
              </span>
            )}
            <span
              className={`flex-shrink-0 text-[10px] ${headerAvailabilityState === 'ready' ? stateColor.text : headerAvailabilityState === 'stale' ? 'text-warning' : 'text-text-muted'} uppercase`}
              data-availability-state={headerAvailabilityState}
              data-testid="port-detail-header-status"
            >
              {headerAvailabilityState === 'ready'
                ? localizedPortState(port.state)
                : headerAvailabilityState === 'stale'
                  ? t('monitor.port.detail.staleCache', 'Showing cached data')
                  : unavailableText}
            </span>
            <SecurityTierBadge tier={securityTier} />
          </div>
          <div data-testid="port-detail-header-actions" className="flex flex-shrink-0 items-center gap-1 whitespace-nowrap">
            {portTargetIdentity ? <PanelDetachButton
              surface="port-detail"
              target={serializePopoutLegacyTargetId(portTargetIdentity)}
              targetIdentity={portTargetIdentity}
              testId="port-focus-independent-window"
              ariaLabel={t('monitor.port.detail.detachAria', 'Open port focus panel in an independent window')}
              title={t('monitor.port.detail.detachTitle', 'Open independent window')}
              className="w-6 h-6 flex items-center justify-center text-text-muted hover:text-accent hover:bg-surface-700 disabled:opacity-60 transition-colors radius-sm"
            /> : (
              <button
                type="button"
                data-testid="port-focus-independent-window"
                data-exact-action-state="unavailable"
                aria-label={t('monitor.port.detail.detachAria', 'Open port focus panel in an independent window')}
                aria-description={exactActionUnavailableReason}
                title={exactActionUnavailableReason}
                disabled
                className="w-6 h-6 flex items-center justify-center text-text-muted disabled:cursor-not-allowed disabled:opacity-50 radius-sm"
              >
                <WindowIcon size={12} />
              </button>
            )}
            <button
              type="button"
              onClick={handleRefresh}
              className="w-6 h-6 flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-700 transition-colors radius-sm"
              aria-label={t('common.refresh', 'Refresh')}
              title={t('common.refresh', 'Refresh')}
            >
              <RefreshIcon size={12} />
            </button>
            <button
              type="button"
              data-testid="port-focus-close-button"
              aria-label={t('monitor.port.detail.closeAria', 'Close port details')}
              title={t('common.back', 'Back')}
              onClick={onClose}
              className="flex h-7 flex-shrink-0 items-center justify-center gap-1 px-2 text-text-muted transition-colors hover:bg-surface-700 hover:text-text-primary radius-sm"
            >
              <ChevronLeftIcon size={14} />
              <span className="port-detail-header-back-label text-[10px] whitespace-nowrap">{t('common.back', 'Back')}</span>
            </button>
          </div>
        </> : null}
        tabs={<>
          {PORT_DETAIL_TABS.map((tab) => {
            const label = t(tab.labelKey)
            const disabled = tab.key === 'relations' && !exactTopologyAvailable
            return (
              <button
                key={tab.key}
                id={`${tabIdPrefix}-tab-${tab.key}`}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                aria-controls={tabPanelId}
                aria-description={disabled ? exactActionUnavailableReason : undefined}
                disabled={disabled}
                tabIndex={!disabled && activeTab === tab.key ? 0 : -1}
                ref={(node) => {
                  if (node) tabRefs.current.set(tab.key, node)
                  else tabRefs.current.delete(tab.key)
                }}
                onClick={() => setActiveTab(tab.key)}
                onKeyDown={(event) => handleTabKeyDown(event, tab.key)}
                className={`min-w-max flex-shrink-0 whitespace-nowrap px-3 py-2 text-xs font-bold uppercase tracking-wider content-tab-transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  activeTab === tab.key
                    ? 'border-b-2 border-accent text-accent'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {label}
              </button>
            )
          })}
        </>}
        tabsAriaLabel={t('monitor.port.detail.tabs.label', 'Port detail sections')}
        tabsRole="tablist"
        footer={sideDetailFooter}
        scrollClassName={`space-y-3 ${presentation === 'embedded' ? 'p-2' : 'p-3'}`}
        scrollTestId="port-focus-scroll-body"
      >
        {effectiveTargetState !== 'resolved' ? (
          <div
            data-testid="port-detail-target-warning"
            data-availability-state={effectiveTargetState}
            data-target-resolution-status={targetResolution?.status}
            data-target-resolution-retryable={targetResolution ? String(targetResolution.retryable) : undefined}
            className="flex items-center justify-between gap-2 border-l-2 border-warning bg-warning/10 px-2 py-1 text-[10px] text-warning radius-sm"
          >
            <span role="status">
              {targetResolutionReason ?? (effectiveTargetState === 'stale' ? t('popout.port.stale') : t('popout.port.unresolved'))}
            </span>
            {targetResolution?.retryable && onRetryTargetResolution ? (
              <button
                type="button"
                data-testid="port-detail-target-retry-button"
                onClick={onRetryTargetResolution}
                className="flex-shrink-0 border border-warning/50 bg-surface-800 px-2 py-1 text-[10px] text-warning transition-colors hover:bg-surface-700 radius-sm"
              >
                {t('monitor.port.detail.retryExactAction', 'Retry exact verification')}
              </button>
            ) : null}
          </div>
        ) : null}
        {/* Stale data warning */}
        {isLoadingFull && focusData ? (
          <div data-testid="port-detail-refreshing" role="status" className="flex items-center gap-1.5 border-l-2 border-accent bg-accent/10 px-2 py-1 text-[10px] text-accent radius-sm">
            <span className="inline-flex animate-spin"><RefreshIcon size={10} /></span>
            <span>{t('dashboard.status.loading')}</span>
          </div>
        ) : null}
        {showTimeoutBanner ? (
          <TimeoutBanner
            ageSec={cachedAgeSec}
            lightModeEnabled={queryMode === 'light'}
            onRetry={handleRetry}
            onToggleLightMode={handleToggleLightMode}
          />
        ) : isStale && dataSource ? (
          <StaleWarning source="cache" />
        ) : null}

        {error && (
          <div className="flex flex-col items-center justify-center py-8">
            <p className="text-xs text-error mb-2">{error}</p>
            <button type="button" onClick={handleRefresh} className="btn-primary text-xs px-3 py-1">
              {t('monitor.port.detail.retry', 'Retry')}
            </button>
          </div>
        )}
        <div
          id={tabPanelId}
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-tab-${activeTab}`}
          className="space-y-3 content-switch-enter"
        >
            {/* Basic Info — always visible immediately from port prop */}
            {activeTab === 'basic' ? (
              <section data-testid="port-basic-information" data-port-detail-basic-ready={String(basicReady)}>
              <h4
                className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                {t('monitor.port.detail.basicInfo', 'Basic information')}
              </h4>
              <div className="bg-surface-800 p-2 border-l-2 border-surface-600 radius-sm">
                <DetailRow label={t('monitor.port.detail.port', 'Port')} value={port.port} />
                <DetailRow label={t('monitor.port.detail.protocol', 'Protocol')} value={port.protocol} />
                <DetailRow testId="port-detail-status" label={t('monitor.port.detail.status', 'Status')} value={basicSnapshotAvailable ? localizedPortState(port.state) : undefined} unavailableText={unavailableText} color={stateColor.text} />
                <DetailRow label={t('monitor.port.detail.localAddress', 'Local address')} value={port.localAddress} />
                <DetailRow testId="port-detail-foreign-address" label={t('monitor.port.detail.foreignAddress', 'Foreign address')} value={port.foreignAddress} unavailableText={unavailableText} />
                <DetailRow testId="port-detail-process" label={t('monitor.port.detail.process', 'Process')} value={basicSnapshotAvailable ? port.processName : undefined} unavailableText={unavailableText} />
                <DetailRow label={t('monitor.port.detail.processId', 'Process ID')} value={port.pid} />
                <DetailRow testId="port-detail-project-id" label={t('monitor.port.detail.projectId', 'Project ID')} value={port.projectId} unavailableText={unavailableText} />
                <DetailRow testId="port-detail-source" label={t('monitor.port.detail.source', 'Source')} value={port.source} unavailableText={unavailableText} />
                <DetailRow testId="port-detail-service" label={t('monitor.port.detail.service', 'Service')} value={serviceLabel ?? undefined} unavailableText={unavailableText} color={serviceLabel ? 'text-info' : undefined} />
                <DetailRow label={t('monitor.port.detail.securityTier', 'Security tier')} value={`${localizedSecurityTier} / ${securityTier.tier}`} color={securityTier.tier === 'Suspicious' ? 'text-error' : securityTier.tier === 'WAN-Capable' ? 'text-warning' : 'text-success'} />
                {portSecurity.category !== 'normal' && (
                  <DetailRow
                    label={t('monitor.port.detail.security', 'Security')}
                    value={portSecurity.label}
                    color={portSecurity.category === 'external' ? 'text-error' : portSecurity.category === 'privileged' ? 'text-warning' : 'text-text-muted'}
                  />
                )}
              </div>
              </section>
            ) : null}

            {/* Process Details — skeleton while loading, then real data */}
            {activeTab === 'process' && (showProcessSkeleton ? (
              <SkeletonSection title={t('monitor.port.detail.processDetails', 'Process details')} rows={5} />
            ) : focusData?.process ? (
              <section>
                <h4
                  className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('monitor.port.detail.processDetails', 'Process details')}
                </h4>
                <AvailabilityNotice section="process" availability={focusData.availability.process} />
                <div className="bg-surface-800 p-2 border-l-2 border-gold/50 radius-sm">
                  <DetailRow label="CPU" value={focusData.process.unavailableFields?.includes('cpuPercent') ? undefined : `${focusData.process.cpu.toFixed(1)}%`} unavailableText={unavailableText} />
                  <DetailRow label={t('monitor.port.detail.memory', 'Memory')} value={focusData.process.unavailableFields?.includes('memoryRSS') ? undefined : `${focusData.process.memory.toFixed(1)} MB`} unavailableText={unavailableText} />
                  <DetailRow label={t('monitor.port.detail.threads', 'Threads')} value={focusData.process.unavailableFields?.includes('threadCount') ? undefined : focusData.process.threadCount} unavailableText={unavailableText} />
                  <DetailRow label={t('monitor.port.detail.handles', 'Handles')} value={focusData.process.unavailableFields?.includes('handleCount') ? undefined : focusData.process.handleCount} unavailableText={unavailableText} />
                  <DetailRow
                    testId="port-detail-process-user"
                    label={t('monitor.port.detail.user', 'User')}
                    value={focusData.process.unavailableFields?.includes('userName') ? undefined : focusData.process.userName}
                    unavailableText={unavailableText}
                  />
                  <DetailRow
                    testId="port-detail-process-command"
                    label={t('monitor.port.detail.command', 'Command')}
                    value={focusData.process.unavailableFields?.includes('commandLine') ? undefined : focusData.process.commandLine}
                    unavailableText={unavailableText}
                  />
                  <DetailRow
                    testId="port-detail-process-parent"
                    label={t('monitor.process.columns.parent', 'Parent')}
                    value={focusData.process.unavailableFields?.includes('ppid')
                      || !Number.isInteger(focusData.process.ppid)
                      || focusData.process.ppid <= 0
                      ? undefined
                      : `${focusData.process.parentName || 'PID'} (${focusData.process.ppid})`}
                    unavailableText={unavailableText}
                  />
                  <DetailRow
                    testId="port-detail-process-executable"
                    label={t('monitor.process.detail.drawer.executablePath', 'Executable path')}
                    value={focusData.process.unavailableFields?.includes('executablePath') ? undefined : focusData.process.executablePath}
                    unavailableText={unavailableText}
                  />
                </div>
                {focusData.process.services?.length ? (
                  <div className="mt-3" data-testid="port-detail-service-configuration" data-source="service-configuration">
                    <h4 className="mb-1.5 text-[10px] font-bold text-text-muted">
                      {t('monitor.port.detail.service', 'Service')} / {t('project.detail.tabs.config', 'Configuration')}
                    </h4>
                    {focusData.process.services.map(service => (
                      <div key={service.name} className="mb-2 bg-surface-800 p-2 border-l-2 border-gold/50 radius-sm">
                        <div className="mb-1 break-all text-xs text-text-secondary">{service.displayName || service.name}</div>
                        <DetailRow label={t('monitor.port.detail.command', 'Command')} value={service.pathName || undefined} unavailableText={unavailableText} />
                        <DetailRow label={t('monitor.port.detail.user', 'User')} value={service.startName || undefined} unavailableText={unavailableText} />
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : focusData ? (
              <section>
                <h4 className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5">
                  {t('monitor.port.detail.processDetails', 'Process details')}
                </h4>
                <AvailabilityNotice section="process" availability={focusData.availability.process} />
              </section>
            ) : null)}

            {/* Sibling Ports */}
            {activeTab === 'network' && focusData && (
              <section>
                <h4
                  className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {availabilityCountTitle(
                    t('monitor.port.detail.siblingPorts', 'Related ports ({{count}})'),
                    focusData.siblingPorts.length,
                    focusData.availability.siblingPorts.state
                  )}
                </h4>
                <AvailabilityNotice section="sibling-ports" availability={focusData.availability.siblingPorts} />
                <div className="space-y-1">
                  {focusData.siblingPorts.map((sp) => {
                    const sc = STATE_COLORS[sp.state] ?? { text: 'text-text-muted', bg: 'bg-surface-500' }
                    const spLabel = getPortLabel(sp.port)
                    return (
                      <div
                        key={`${sp.port}-${sp.pid}`}
                        className="flex items-center gap-2 bg-surface-800 px-2 py-1.5 border-l-2 border-surface-600 radius-sm"
                      >
                        <span className={`w-1.5 h-1.5 ${sc.bg} radius-sm`} />
                        <span className="text-xs font-bold text-accent font-mono">:{sp.port}</span>
                        {spLabel && <span className="text-[9px] text-text-muted">{spLabel}</span>}
                        <span className={`text-[10px] ${sc.text} uppercase`}>{localizedPortState(sp.state)}</span>
                        <span className="text-[10px] text-text-muted ml-auto font-mono">{sp.protocol}</span>
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Connections — skeleton while loading */}
            {activeTab === 'network' && (showConnectionsSkeleton ? (
              <SkeletonSection title={t('monitor.port.detail.connections', 'Network connections')} rows={3} />
            ) : focusData ? (
              <section>
                <h4
                  className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {availabilityCountTitle(
                    t('monitor.port.detail.connectionsCount', 'Network connections ({{count}})'),
                    focusData.connections.length,
                    focusData.availability.connections.state
                  )}
                </h4>
                <AvailabilityNotice section="connections" availability={focusData.availability.connections} />
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {focusData.connections.map((conn, i) => {
                    const cs = STATE_COLORS[conn.state] ?? { text: 'text-text-muted', bg: 'bg-surface-500' }
                    return (
                      <div
                        key={i}
                        className="flex items-center gap-2 bg-surface-800 px-2 py-1 border-l-2 border-surface-600 text-[10px] radius-sm"
                      >
                        <span className={`w-1.5 h-1.5 ${cs.bg} radius-sm`} />
                        <span className={cs.text}>{localizedPortState(conn.state)}</span>
                        <span className="text-text-muted font-mono truncate flex-1" title={conn.foreignAddress}>
                          {conn.direction === 'inbound' ? '<-' : '->'} {conn.foreignAddress}
                        </span>
                        {conn.foreignProcessName && (
                          <span className="text-text-secondary">{conn.foreignProcessName}</span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            ) : null)}

            {/* Child Processes */}
            {activeTab === 'process' && focusData && (
              <section>
                <h4
                  className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {availabilityCountTitle(
                    t('monitor.port.detail.childProcesses', 'Child processes ({{count}})'),
                    focusData.processChildren.length,
                    focusData.availability.processChildren.state
                  )}
                </h4>
                <AvailabilityNotice section="process-children" availability={focusData.availability.processChildren} />
                <div className="space-y-1">
                  {focusData.processChildren.map((child) => (
                    <div
                      key={child.pid}
                      className="flex items-center gap-2 bg-surface-800 px-2 py-1 border-l-2 border-surface-600 text-[10px] radius-sm"
                    >
                      <ProcessIcon size={10} className="text-text-muted" />
                      <span className="text-text-primary font-mono">{child.name}</span>
                      <span className="text-text-muted">PID:{child.pid}</span>
                      <span className="text-text-muted ml-auto">{child.cpu.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Conflict detail when multiple processes listen on same port */}
            {activeTab === 'network' && hasConflict && (
              <section data-availability-state={basicReady ? 'ready' : 'stale'}>
                <h4
                  className="text-[10px] font-bold text-error uppercase tracking-wider mb-1.5"
                  style={{ fontFamily: 'var(--font-display)' }}
                >
                  {t('monitor.port.detail.conflictingProcesses', 'Conflicting processes ({{count}})').replace('{{count}}', String(conflictingProcesses.length))}
                </h4>
                <div className="space-y-1">
                  {conflictingProcesses.map((cp) => (
                    <div
                      key={cp.pid}
                      className="flex items-center gap-2 bg-error/5 px-2 py-1.5 border-l-2 border-error radius-sm"
                    >
                      <ProcessIcon size={10} className="text-error" />
                      <span className="text-xs text-text-primary font-mono">{cp.processName}</span>
                      <span className="text-[10px] text-text-muted">PID:{cp.pid}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}
        {activeTab === 'relations' && topologyScopeTargetId ? <section
          ref={attachedTopologySectionRef}
          data-testid="port-attached-topology-section"
          data-graph-entry="port-focus-attached-panel"
          data-graph-kind="attached"
          tabIndex={-1}
          className="space-y-2 outline-none"
        >
          <h4
            className="text-[10px] font-bold text-text-muted uppercase tracking-wider mb-1.5"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {t('monitor.port.detail.relationshipView', 'Relationship view')}
          </h4>
          <AttachedGraphView key={`port-graph-${topologyScopeTargetId}`} scope={{ kind: 'port', targetId: topologyScopeTargetId, depth: 2 }} minHeight={320} />
          <AttachedFlowView key={`port-flow-${topologyScopeTargetId}`} scope={{ kind: 'port', targetId: topologyScopeTargetId, depth: 2 }} />
        </section> : null}
        {activeTab === 'security' ? (
          <section data-testid="port-security-details" className="space-y-2">
            <h4
              className="text-[10px] font-bold text-text-muted uppercase tracking-wider"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {t('monitor.port.detail.security', 'Security')}
            </h4>
            {portSecurity.category === 'external' ? (
              <div className="flex items-center gap-1.5 px-2 py-1 bg-error/10 border-l-2 border-error text-[10px] text-error radius-sm">
                <AlertIcon size={10} />
                <span>{t('monitor.port.detail.externalWarning', 'Externally accessible port - non-local binding may pose a security risk')}</span>
              </div>
            ) : null}
            {hasConflict ? (
              <div
                className="flex items-center gap-1.5 px-2 py-1 bg-error/10 border-l-2 border-error text-[10px] text-error radius-sm"
                data-availability-state={basicReady ? 'ready' : 'stale'}
              >
                <AlertIcon size={10} />
                <span>
                  {t('monitor.port.detail.conflictWarning', 'Port conflict: {{count}} processes are listening on :{{port}}')
                    .replace('{{count}}', String(conflictingProcesses.length))
                    .replace('{{port}}', String(port.port))}
                </span>
              </div>
            ) : null}
            <div className="bg-surface-800 p-2 border-l-2 border-surface-600 radius-sm">
              <DetailRow
                label={t('monitor.port.detail.securityTier', 'Security tier')}
                value={`${localizedSecurityTier} / ${securityTier.tier}`}
                color={securityTier.tier === 'Suspicious' ? 'text-error' : securityTier.tier === 'WAN-Capable' ? 'text-warning' : 'text-success'}
              />
              <DetailRow
                testId="port-detail-exposure-state"
                label={t('monitor.port.detail.exposure', 'Exposure')}
                value={isExternalFacing
                  ? portSecurity.description
                  : t('monitor.port.detail.localExposure', 'Local-only binding')}
                color={isExternalFacing ? 'text-error' : 'text-success'}
              />
              <DetailRow
                testId="port-detail-conflict-state"
                label={t('monitor.port.detail.conflictState', 'Port conflict')}
                value={hasConflict
                  ? t('monitor.port.detail.conflictDetected', '{{count}} listeners detected').replace('{{count}}', String(conflictingProcesses.length))
                  : basicReady
                    ? t('monitor.port.detail.noConflict', 'No conflicting listener detected')
                    : undefined}
                unavailableText={unavailableText}
                availabilityState={basicReady ? 'ready' : hasConflict ? 'stale' : 'unavailable'}
                color={hasConflict ? 'text-error' : basicReady ? 'text-success' : undefined}
              />
              <DetailRow
                testId="port-detail-privileged-state"
                label={t('monitor.port.securityInfo.privileged.label', 'Privileged port')}
                value={isPrivilegedPort
                  ? t('monitor.port.securityInfo.privileged.description', 'Ports below 1024 usually require administrator privileges')
                  : t('monitor.port.detail.privilegedRuleClear', 'Outside the privileged port range (1-1023)')}
                color={isPrivilegedPort ? 'text-warning' : 'text-success'}
              />
              <DetailRow
                testId="port-detail-blocklist-state"
                label={t('monitor.port.detail.blocklistRule', 'Blocklist rule')}
                value={matchesBlocklistRule
                  ? t('monitor.port.detail.blocklistMatched', 'Matches a port security blocklist rule')
                  : t('monitor.port.detail.blocklistClear', 'No port security blocklist rule matched')}
                color={matchesBlocklistRule ? 'text-error' : 'text-success'}
              />
              <DetailRow
                testId="port-detail-exact-target-state"
                label={t('monitor.port.detail.exactTargetState', 'Exact target')}
                value={exactTargetStateLabel}
                color={effectiveTargetState === 'resolved' ? 'text-success' : 'text-warning'}
              />
              <DetailRow
                testId="port-detail-release-state"
                label={t('monitor.port.detail.releaseState', 'Release port')}
                value={releaseAvailabilityText}
                color={canRelease ? 'text-success' : 'text-warning'}
              />
            </div>
          </section>
        ) : null}
        </div>
      </SideDetailScaffold>
      <ConfirmDialog
        isOpen={pendingRelease !== null && pendingRelease.targetKey === targetKey}
        title={t('monitor.port.release.title', 'Release port')}
        message={t('monitor.port.release.message', 'Release port {{port}}? This will terminate process "{{process}}" (PID: {{pid}}).')
          .replace('{{port}}', String(pendingRelease?.port ?? port.port))
          .replace('{{process}}', pendingRelease?.processName ?? port.processName)
          .replace('{{pid}}', String(pendingRelease?.pid ?? port.pid))}
        confirmText={t('monitor.port.release.confirm', 'Release')}
        variant="danger"
        onConfirm={() => void handleRelease()}
        onCancel={() => setPendingRelease(null)}
      />
    </div>
  )
})
