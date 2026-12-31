import { useEffect, memo, useState, useMemo, useCallback, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { usePorts } from '../../hooks/usePorts'
import { useContainerSize } from '../../hooks/useContainerSize'
import { useT } from '../../hooks/useT'
import {
  PortInfo,
  createPortInfoIdentity,
  COMMON_DEV_PORTS,
  PORT_POPOUT_FILTER_VALUES,
  PORT_POPOUT_VIEW_MODE_VALUES,
  type PortPopoutFilter,
  type PortPopoutViewMode
} from '@shared/types-extended'
import { APP_SETTINGS_CHANGE_EVENT, DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { ProcessCardErrorBoundary } from './ProcessCardErrorBoundary'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { StatCard } from '../ui/StatCard'
import { ViewModeToggle } from '../ui/ViewModeToggle'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { LastScanTime } from '../ui/LastScanTime'
import {
  PortIcon,
  ProcessIcon,
  CloseIcon,
  RefreshIcon,
  SearchIcon,
  GridIcon,
  ListIcon,
  AlertIcon,
  NetworkIcon
} from '../icons'
import { PortRelationshipGraph } from './PortRelationshipGraph'
import { getConflictingListenerProcesses, PortFocusPanel } from './PortFocusPanel'
import { MonitorPageHeader } from './MonitorPageHeader'
import { RightSlideDetailHost } from './RightSlideDetailHost'
import { getPortLabel } from '../../utils/portLabels'
import { TruncatedText } from '../ui/TruncatedText'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import type { BlocklistEntry, SecurityTierClassification } from '@shared/port-security'
import { classifyPortSecurity, isPortBlocklisted } from '@shared/port-security'
import { useBlocklist } from '../../hooks/useBlocklist'
import { usePopoutSync } from '../../hooks/usePopoutSync'
import { usePortStore } from '../../stores/portStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { PublicPortBanner } from './port/PublicPortBanner'
import { SecurityTierBadge } from './port/SecurityTierBadge'
import { PortModuleTour, PORT_MODULE_TOUR_STORAGE_KEY, type PortModuleTourSecuritySummary } from './port/PortModuleTour'
import { useModuleTour } from './useModuleTour'
import { CardEdgeGraphBadge } from './CardEdgeGraphBadge'
import { navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { useScannerStore } from '../../stores/scannerStore'
import {
  createPortDetailTargetKey,
  serializePopoutLegacyTargetId,
  type PortDetailTarget,
  type PortReleaseRequest,
  type PortDetailViewSyncState,
  type PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'

// ============ Conflict detection helper ============

type PortViewMode = PortPopoutViewMode
type PortFilterMode = PortPopoutFilter
type PortTargetResolutionState = Pick<PortTargetResolutionResult, 'status' | 'retryable'> & {
  sourcePortFingerprint?: string
}
type PortPopoutSettings = AppSettings['window']['portPopout']

const PORT_VIEW_MODE_STORAGE_KEY = 'devhub:port-view-mode'
const PORT_VIEW_MODES: readonly PortViewMode[] = PORT_POPOUT_VIEW_MODE_VALUES
const PORT_FILTER_MODES: readonly PortFilterMode[] = PORT_POPOUT_FILTER_VALUES
export const PORT_VIEW_TRANSIENT_STATE_LIMIT = 64
const sharedPortTupleResolutionInFlight = new Map<string, Promise<PortTargetResolutionResult>>()

function createPortResolutionSourceFingerprint(port: PortInfo): string {
  return JSON.stringify([
    createPortInfoIdentity(port),
    port.processName,
    port.projectId ?? null,
    port.source ?? null,
  ])
}

export function rememberBoundedPortViewState<V>(
  current: ReadonlyMap<string, V>,
  key: string,
  value: V,
  protectedKeys: ReadonlySet<string> = new Set()
): Map<string, V> {
  const next = new Map(current)
  next.delete(key)
  next.set(key, value)
  while (next.size > PORT_VIEW_TRANSIENT_STATE_LIMIT) {
    const oldest = [...next.keys()].find(candidate => !protectedKeys.has(candidate))
    if (oldest === undefined) break
    next.delete(oldest)
  }
  return next
}

function resolvePortTupleSingleFlight(
  port: PortInfo,
  resolvePortTarget: (port: PortInfo) => Promise<PortTargetResolutionResult>
): Promise<PortTargetResolutionResult> {
  const key = createPortInfoIdentity(port)
  const existingResolution = sharedPortTupleResolutionInFlight.get(key)
  if (existingResolution) return existingResolution

  const resolution = resolvePortTarget(port)
  sharedPortTupleResolutionInFlight.set(key, resolution)
  void resolution.then(
    () => {
      if (sharedPortTupleResolutionInFlight.get(key) === resolution) {
        sharedPortTupleResolutionInFlight.delete(key)
      }
    },
    () => {
      if (sharedPortTupleResolutionInFlight.get(key) === resolution) {
        sharedPortTupleResolutionInFlight.delete(key)
      }
    }
  )
  return resolution
}

function mergePortPopoutSettings(settings: AppSettings | null | undefined): PortPopoutSettings {
  const defaults = DEFAULT_SETTINGS.window.portPopout
  return {
    ...defaults,
    ...settings?.window?.portPopout,
    triggerEnabled: { ...defaults.triggerEnabled, ...settings?.window?.portPopout?.triggerEnabled },
    syncPolicyDefault: { ...defaults.syncPolicyDefault, ...settings?.window?.portPopout?.syncPolicyDefault },
  }
}

function normalizePortViewMode(value: string | null | undefined): PortViewMode {
  return PORT_VIEW_MODES.includes(value as PortViewMode) ? value as PortViewMode : 'cards'
}

function normalizePortFilterMode(value: string | null | undefined): PortFilterMode {
  return PORT_FILTER_MODES.includes(value as PortFilterMode) ? value as PortFilterMode : 'all'
}

// 端口卡片组件
interface PortCardProps {
  port: PortInfo
  index: number
  isCommon: boolean
  isSelected: boolean
  hasConflict: boolean
  blocklistEntries: readonly BlocklistEntry[]
  releaseUnavailableReason?: string
  releaseRetryable?: boolean
  onSelect: (port: PortInfo) => void
  onViewInGraph: (port: PortInfo) => void
  onRelease: (port: PortInfo) => void
}

function classifyPortForView(port: PortInfo, blocklistEntries: readonly BlocklistEntry[]): SecurityTierClassification {
  return classifyPortSecurity({
    port: port.port,
    address: port.localAddress,
    blocklisted: isPortBlocklisted(port.port, port.localAddress, blocklistEntries)
  })
}

const PortCard = memo(function PortCard({ port, index, isCommon, isSelected, hasConflict, blocklistEntries, releaseUnavailableReason, releaseRetryable = false, onSelect, onViewInGraph, onRelease }: PortCardProps) {
  const { t } = useT()
  const portLabel = getPortLabel(port.port)
  const securityTier = classifyPortForView(port, blocklistEntries)

  const stateConfig = {
    LISTENING: { color: 'bg-success', text: t('monitor.port.state.listening', 'Listening'), textColor: 'text-success', borderColor: 'border-success' },
    ESTABLISHED: { color: 'bg-accent', text: t('monitor.port.state.established', 'Connected'), textColor: 'text-accent', borderColor: 'border-accent' },
    TIME_WAIT: { color: 'bg-warning', text: t('monitor.port.state.waitingClose', 'Waiting to close'), textColor: 'text-warning', borderColor: 'border-warning' },
    CLOSE_WAIT: { color: 'bg-error', text: t('monitor.port.state.waitingClose', 'Waiting to close'), textColor: 'text-error', borderColor: 'border-error' }
  }[port.state] ?? { color: 'bg-surface-400', text: port.state || 'UNKNOWN', textColor: 'text-text-muted', borderColor: 'border-surface-500' }

  return (
    <div
      data-testid={`port-card-${port.port}-${port.pid}`}
      data-r8a-port-card="true"
      data-r8a-density="breathing-room"
      data-r8a-min-height="96"
      data-r8a-fields="port,protocol,pid,state,securityTier"
      data-port-number={port.port}
      data-port-pid={port.pid}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onClick={() => onSelect(port)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        if (event.target instanceof Element && event.target !== event.currentTarget && event.target.closest('button, a, input, textarea, select, [role="button"], [role="menuitem"]')) return
        event.preventDefault()
        onSelect(port)
      }}
      className={`monitor-card group cursor-pointer relative overflow-hidden animate-card-stagger ${
        isSelected ? 'monitor-card-selected' : ''
      } ${port.state === 'LISTENING' ? 'card-running' : ''}`}
      style={{ animationDelay: `${Math.min(index, 6) * 40}ms`, minHeight: 'var(--r8a-port-card-min-height, 96px)' }}
    >
            {/* Diagonal decoration */}
            <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />
            <CardEdgeGraphBadge
              testId={`port-card-graph-badge-${port.port}-${port.pid}`}
              graphEntry="port-card-attached-topology"
              scopeKind="port"
              targetId={port.port}
              ariaLabel={t('monitor.port.graphAria', 'View relationship graph for port {{port}}').replace('{{port}}', String(port.port))}
              onClick={() => onViewInGraph(port)}
            />

        {/* Status indicator */}
        {port.state === 'LISTENING' && (
          <div className="absolute top-3 right-12">
            <span className="status-dot status-dot-running" />
          </div>
        )}

        <div className="relative z-10">
          {/* Port Number */}
          <div data-r8a-field-row="port-header" className="flex items-start justify-between mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className={`min-w-[max(4.5rem,5ch)] min-h-[3.5rem] h-auto py-1 px-2 bg-surface-700 flex items-center justify-center border-l-3 flex-shrink-0 ${hasConflict ? 'border-error' : stateConfig.borderColor} radius-sm`}>
                <span data-port-field="port" className="text-[clamp(1.1rem,0.9rem+0.4vw,1.5rem)] font-bold text-accent font-mono whitespace-nowrap">:{port.port}</span>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 mb-1 min-w-0">
                  <span data-port-field="state" className={`status-badge ${port.state === 'LISTENING' ? 'status-badge-running' : ''}`}>
                    <span className={`w-1.5 h-1.5 ${stateConfig.color} radius-sm`} />
                    {stateConfig.text}
                  </span>
                  {isCommon && (
                    <span className="text-[10px] bg-info/10 text-info px-2 py-0.5 border-l-2 border-info whitespace-nowrap radius-sm">
                      {t('monitor.port.badge.common', 'Common')}
                    </span>
                  )}
                  {hasConflict && (
                    <span className="text-[10px] bg-error/10 text-error px-2 py-0.5 border-l-2 border-error whitespace-nowrap radius-sm">
                      {t('monitor.port.badge.conflict', 'Conflict')}
                    </span>
                  )}
                  <span data-port-field="securityTier">
                    <SecurityTierBadge tier={securityTier} />
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span data-port-field="protocol" className="text-xs text-text-muted font-mono uppercase whitespace-nowrap">{port.protocol}</span>
                  {portLabel && <span className="text-[9px] text-text-muted whitespace-nowrap">{portLabel}</span>}
                </div>
              </div>
            </div>
          </div>

          {/* Process Info */}
          <div data-r8a-field-row="process" className="bg-surface-900 p-3 mb-4 border-l-2 border-surface-600 radius-sm">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-surface-700 flex items-center justify-center radius-sm">
                <ProcessIcon size={16} className="text-text-muted" />
              </div>
              <div className="flex-1 min-w-0">
                <TruncatedText text={port.processName} className="text-sm font-bold text-text-primary" />
                <span data-port-field="pid" className="text-xs text-text-muted font-mono">PID: {port.pid}</span>
              </div>
            </div>
          </div>

          {/* Address */}
          <div data-r8a-field-row="local-address" className="mb-4">
            <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">{t('monitor.port.address.local', 'Local address')}</div>
            <div className="bg-surface-800 px-2 py-1 border-l-2 border-surface-600 radius-sm">
              <TruncatedText text={port.localAddress} className="text-xs text-text-secondary font-mono" />
            </div>
          </div>

          {/* Foreign Address - show for ESTABLISHED connections */}
          {port.foreignAddress && port.foreignAddress !== '*:*' && port.foreignAddress !== '0.0.0.0:0' && (
            <div data-r8a-field-row="foreign-address" className="mb-4">
              <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">{t('monitor.port.address.remote', 'Remote address')}</div>
              <div className="bg-surface-800 px-2 py-1 border-l-2 border-warning/40 radius-sm">
                <TruncatedText text={port.foreignAddress} className="text-xs text-warning/80 font-mono" />
              </div>
            </div>
          )}

          {(port.projectId || port.source) && (
            <div data-r8a-field-row="provenance" className="mb-3 flex min-w-0 flex-wrap items-center gap-2 text-[10px] text-text-muted">
              {port.projectId ? (
                <span data-port-field="project" className="max-w-full truncate bg-surface-800 px-2 py-1 font-mono radius-sm">
                  {port.projectId}
                </span>
              ) : null}
              {port.source ? (
                <span data-port-field="source" className="whitespace-nowrap bg-surface-800 px-2 py-1 font-mono radius-sm">
                  {port.source}
                </span>
              ) : null}
            </div>
          )}

          {/* Action Button */}
          <div
            data-testid={`port-card-actions-${port.port}-${port.pid}`}
            className="flex items-center justify-end gap-2"
          >
            <button
              data-testid={`port-card-release-${port.port}-${port.pid}`}
              disabled={Boolean(releaseUnavailableReason)}
              title={releaseUnavailableReason ?? t('monitor.port.action.release', 'Release port')}
              onClick={(e) => {
                e.stopPropagation()
                if (releaseUnavailableReason) return
                onRelease(port)
              }}
              className="btn-danger flex items-center gap-1.5 text-xs px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CloseIcon size={14} />
              {t('monitor.port.action.release', 'Release port')}
            </button>
          </div>
          {releaseUnavailableReason ? (
            <div
              data-testid={`port-card-action-status-${port.port}-${port.pid}`}
              role="status"
              className="mt-2 flex items-center justify-end gap-2 text-[10px] text-warning"
            >
              <span>{releaseUnavailableReason}</span>
              {releaseRetryable ? (
                <button
                  type="button"
                  data-testid={`port-card-release-retry-${port.port}-${port.pid}`}
                  className="border border-warning/50 px-2 py-1 text-warning hover:bg-warning/10 radius-sm"
                  onClick={(event) => {
                    event.stopPropagation()
                    onRelease(port)
                  }}
                >
                  {t('monitor.port.detail.retryExactAction', 'Retry verification')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
    </div>
  )
})

// 端口列表项组件
interface PortItemProps {
  port: PortInfo
  index: number
  isSelected: boolean
  isCommon: boolean
  hasConflict: boolean
  blocklistEntries: readonly BlocklistEntry[]
  releaseUnavailableReason?: string
  releaseRetryable?: boolean
  onSelect: (port: PortInfo) => void
  onRelease: (port: PortInfo) => void
}

const PortItem = memo(function PortItem({ port, index, isSelected, isCommon, hasConflict, blocklistEntries, releaseUnavailableReason, releaseRetryable = false, onSelect, onRelease }: PortItemProps) {
  const { t } = useT()
  const portLabel = getPortLabel(port.port)
  const securityTier = classifyPortForView(port, blocklistEntries)

  const stateConfig = {
    LISTENING: { color: 'bg-success', text: t('monitor.port.state.listening', 'Listening'), textColor: 'text-success' },
    ESTABLISHED: { color: 'bg-accent', text: t('monitor.port.state.established', 'Connected'), textColor: 'text-accent' },
    TIME_WAIT: { color: 'bg-warning', text: t('monitor.port.state.waitingClose', 'Waiting to close'), textColor: 'text-warning' },
    CLOSE_WAIT: { color: 'bg-error', text: t('monitor.port.state.waitingClose', 'Waiting to close'), textColor: 'text-error' }
  }[port.state] ?? { color: 'bg-surface-400', text: port.state || 'UNKNOWN', textColor: 'text-text-muted' }

  return (
    <>
      <div
        data-testid={`port-list-item-${port.port}-${port.pid}`}
        data-port-number={port.port}
        data-port-pid={port.pid}
        onClick={() => onSelect(port)}
        className={`
          animate-card-stagger group p-4 cursor-pointer transition-all duration-200
          border-l-3 bg-surface-800
          ${isSelected
            ? 'border-accent bg-accent/10'
            : hasConflict
              ? 'border-error bg-error/5'
              : 'border-transparent hover:border-surface-500 hover:bg-surface-700'
          }
        `}
        style={{ borderRadius: '2px', animationDelay: `${Math.min(index, 6) * 40}ms` }}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0 flex-1">
            <div className="relative">
              <span className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 ${hasConflict ? 'bg-error' : stateConfig.color} ${port.state === 'LISTENING' && !hasConflict ? 'status-dot-running' : ''} radius-sm`} />
              <div className={`min-w-[3.5rem] h-12 px-1 bg-surface-700 flex items-center justify-center border-l-2 ${hasConflict ? 'border-error' : 'border-accent'} radius-sm`}>
                <span className="text-lg font-bold text-accent font-mono whitespace-nowrap">:{port.port}</span>
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-1 min-w-0">
                <TruncatedText text={port.processName} className="text-sm font-bold text-text-primary" maxWidth="12rem" />
                <span className="text-xs text-text-muted font-mono bg-surface-700 px-2 py-0.5 whitespace-nowrap radius-sm">
                  PID: {port.pid}
                </span>
                {portLabel && (
                  <span className="text-[9px] text-text-muted bg-surface-700 px-1.5 py-0.5 whitespace-nowrap radius-sm">
                    {portLabel}
                  </span>
                )}
                {isCommon && !portLabel && (
                  <span className="text-[10px] bg-info/10 text-info px-1.5 py-0.5 border-l-2 border-info whitespace-nowrap radius-sm">
                    {t('monitor.port.badge.common', 'Common')}
                  </span>
                )}
                {hasConflict && (
                  <span className="text-[10px] bg-error/10 text-error px-1.5 py-0.5 border-l-2 border-error font-bold uppercase tracking-wider whitespace-nowrap radius-sm">
                    {t('monitor.port.badge.conflict', 'Conflict')}
                  </span>
                )}
                <SecurityTierBadge tier={securityTier} />
              </div>
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <p className="text-xs text-text-tertiary font-mono truncate min-w-0">{port.localAddress}</p>
                {port.foreignAddress && port.foreignAddress !== '*:*' && port.foreignAddress !== '0.0.0.0:0' && (
                  <>
                    <span className="text-[10px] text-text-muted whitespace-nowrap">&rarr;</span>
                    <TruncatedText text={port.foreignAddress} className="text-xs text-warning/70 font-mono" maxWidth="12rem" />
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-4 flex-shrink-0">
            <span className={`status-badge ${port.state === 'LISTENING' ? 'status-badge-running' : ''}`}>
              <span className={`w-1.5 h-1.5 ${stateConfig.color} radius-sm`} />
              {stateConfig.text}
            </span>
            <span className="text-xs text-text-muted font-mono uppercase">{port.protocol}</span>
            <button
              data-testid={`port-list-release-${port.port}-${port.pid}`}
              disabled={Boolean(releaseUnavailableReason)}
              onClick={(e) => {
                e.stopPropagation()
                if (releaseUnavailableReason) return
                onRelease(port)
              }}
              className="btn-icon-sm text-error/60 hover:text-error hover:bg-error/20 disabled:cursor-not-allowed disabled:opacity-50 transition-all duration-200"
              title={releaseUnavailableReason ?? t('monitor.port.action.release', 'Release port')}
            >
              <CloseIcon size={16} />
            </button>
            {releaseUnavailableReason && releaseRetryable ? (
              <button
                type="button"
                data-testid={`port-list-release-retry-${port.port}-${port.pid}`}
                className="text-[10px] text-warning underline"
                onClick={(event) => {
                  event.stopPropagation()
                  onRelease(port)
                }}
              >
                {t('monitor.port.detail.retryExactAction', 'Retry verification')}
              </button>
            ) : null}
          </div>
        </div>
      </div>

    </>
  )
})

// 快速端口状态指示器
interface QuickPortIndicatorProps {
  portNum: number
  processNames: string[]
  onSelect: () => void
}

const QuickPortIndicator = memo(function QuickPortIndicator({ portNum, processNames, onSelect }: QuickPortIndicatorProps) {
  const { t } = useT()
  const occupiedCount = processNames.length
  const isInUse = occupiedCount > 0
  const label = getPortLabel(portNum)
  const labelPrefix = label ? `${label} - ` : ''

  return (
    <button
      onClick={onSelect}
      disabled={!isInUse}
      className={`
        relative shrink-0 px-3 py-2 font-mono text-sm font-bold transition-all duration-200
        ${isInUse
          ? 'bg-error/10 text-error border-l-2 border-error hover:bg-error/20 cursor-pointer'
          : 'bg-success/5 text-success/60 border-l-2 border-success/30 cursor-default'
        }
       radius-sm`}
      title={isInUse
        ? t('monitor.port.indicator.occupied', '{{label}}Used by {{process}}')
          .replace('{{label}}', labelPrefix)
          .replace('{{process}}', processNames.join(', ') || 'unknown')
        : t('monitor.port.indicator.available', '{{label}}Available').replace('{{label}}', labelPrefix)}
    >
      <span>:{portNum}</span>
      {label && <span className="text-[8px] ml-1 opacity-60 font-normal">{label}</span>}
      {isInUse && (
        <span className="absolute -top-1 -right-1 w-2 h-2 bg-error status-dot-running radius-sm" />
      )}
    </button>
  )
})

interface PortViewProps extends DetachableViewProps {
  active?: boolean
  detailOnly?: boolean
}

interface PendingPortRelease {
  target: PortDetailTarget
  portIdentity: string
  port: number
  processName: string
  pid: number
}

function portMatchesTargetTuple(port: PortInfo, target: PortDetailTarget): boolean {
  return port.port === target.port
    && port.protocol === target.protocol
    && port.localAddress === target.localAddress
    && (target.owner.kind === 'process' ? port.pid === target.owner.pid : port.pid <= 0)
}

function portMatchesDetailTarget(port: PortInfo, target: PortDetailTarget): boolean {
  return portMatchesTargetTuple(port, target)
}

function portFallbackFromTarget(target: PortDetailTarget): PortInfo {
  return {
    port: target.port,
    pid: target.owner.kind === 'process' ? target.owner.pid : 0,
    processName: '',
    state: 'LISTENING',
    protocol: target.protocol,
    localAddress: target.localAddress,
    foreignAddress: ''
  }
}

function resolveExactTargetState(
  target: PortDetailTarget,
  _port: PortInfo | null,
  observedPorts: readonly PortInfo[],
  scannerReady: boolean,
  authoritativeStatus?: PortTargetResolutionResult['status']
): 'resolved' | 'stale' | 'unresolved' {
  if (!scannerReady) return 'unresolved'
  if (!observedPorts.some(candidate => portMatchesDetailTarget(candidate, target))) return 'stale'
  if (authoritativeStatus === 'resolved' || authoritativeStatus === 'ownerless') return 'resolved'
  if (authoritativeStatus === 'owner-exited' || authoritativeStatus === 'pid-reused' || authoritativeStatus === 'ambiguous') return 'stale'
  return 'unresolved'
}

export function PortDetailPopoutView(props: DetachableViewProps = {}) {
  return <PortView {...props} detailOnly />
}

export function PortView({ initialTarget, active = true, detailOnly = false, onContentReady, onRequestClose }: PortViewProps = {}) {
  const { t } = useT()
  const {
    ports,
    isScanning,
    lastScanTime,
    selectedPort,
    selectedPortTarget,
    selectionRevision,
    scan,
    releasePort,
    resolvePortTarget,
    selectPort,
    selectPortTarget,
    getPortFocusData,
    getPortDetailIncremental,
    cancelPortQuery
  } = usePorts()
  const selectedPortHint = usePortStore(state => state.selectedPortHint)
  const selectPortHint = usePortStore(state => state.selectPortHint)
  const scannerProcesses = useScannerStore(state => state.processes)
  const scannerPortsReady = useScannerStore(state => state.scannerStatus.ports.ready)
  const scannerProcessesReady = useScannerStore(state => state.scannerStatus.processes?.ready ?? false)
  const portDetailDrawerOpen = useDrawerStore(state => (
    state.states.right.open && state.states.right.contentId === 'monitor.port-detail'
  ))
  const strictInitialPortTarget = initialTarget?.targetIdentity?.kind === 'port'
    ? initialTarget.targetIdentity
    : null
  const strictInitialPort = useMemo(() => {
    if (!strictInitialPortTarget) return null
    return ports.find(port => portMatchesTargetTuple(port, strictInitialPortTarget)) ?? null
  }, [ports, strictInitialPortTarget])
  const resolvedHintRef = useRef<{ target: PortDetailTarget; row: PortInfo; skipProbe: boolean } | null>(null)
  const selectedExactPort = useMemo(() => {
    if (!selectedPortTarget) return null
    // A listener and an established connection can share the same exact owner and local tuple.
    const hint = resolvedHintRef.current
    if (hint?.target === selectedPortTarget) {
      const identity = createPortInfoIdentity(hint.row)
      const clicked = ports.find(port => portMatchesTargetTuple(port, selectedPortTarget) && createPortInfoIdentity(port) === identity)
      if (clicked) return clicked
    }
    return ports.find(port => portMatchesTargetTuple(port, selectedPortTarget)) ?? null
  }, [ports, selectedPortTarget])
  const selectedBasicPort = useMemo(() => selectedPort === null
    ? null
    : ports.find(port => port.port === selectedPort) ?? null, [ports, selectedPort])

  // Hydrate the focused port from a detach target (port-detail popout / drawer)
  // once on mount, reusing the existing selection store rather than a new prop.
  useEffect(() => {
    if (detailOnly || initialTarget?.kind !== 'port' || initialTarget.targetIdentity) return
    const port = Number.parseInt(initialTarget.value, 10)
    if (Number.isInteger(port) && port > 0) selectPort(port)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [viewMode, setViewModeState] = useState<PortViewMode>(() => normalizePortViewMode(window.localStorage.getItem(PORT_VIEW_MODE_STORAGE_KEY)))
  const [filter, setFilter] = useState<PortFilterMode>('all')
  const [searchPort, setSearchPort] = useState('')
  const [focusedPort, setFocusedPort] = useState<PortInfo | null>(null)
  const [focusedPortTarget, setFocusedPortTarget] = useState<PortDetailTarget | null>(null)
  const focusedExactPort = useMemo(() => focusedPortTarget
    ? ports.find(port => portMatchesTargetTuple(port, focusedPortTarget)) ?? null
    : null, [focusedPortTarget, ports])
  const [selectionResolutionRetryRevision, setSelectionResolutionRetryRevision] = useState(0)
  const [detailTargetResolutionRetryRevision, setDetailTargetResolutionRetryRevision] = useState(0)
  const [targetResolutionStates, setTargetResolutionStates] = useState<Map<string, PortTargetResolutionState>>(() => new Map())
  const [portHintResolution, setPortHintResolution] = useState<{
    hint: PortInfo
    status: PortTargetResolutionResult['status']
    retryable: boolean
  } | null>(null)
  const [focusedPortResolution, setFocusedPortResolution] = useState<(PortTargetResolutionState & {
    portIdentity: string
  }) | null>(null)
  const [portActionFailures, setPortActionFailures] = useState<Map<string, PortTargetResolutionState>>(() => new Map())
  const [pendingPortRelease, setPendingPortRelease] = useState<PendingPortRelease | null>(null)
  const focusedPortTargetIdentity = focusedPortTarget ?? undefined
  const detailTargetCandidate = strictInitialPortTarget ?? focusedPortTargetIdentity ?? selectedPortTarget
  const detailLiveCandidate = strictInitialPortTarget
    ? strictInitialPort
    : focusedPortTargetIdentity
      ? focusedExactPort
      : focusedPort ?? selectedExactPort ?? selectedPortHint ?? selectedBasicPort
  const detailResolutionCandidate = useMemo(() => (
    detailLiveCandidate ?? (detailTargetCandidate ? portFallbackFromTarget(detailTargetCandidate) : null)
  ), [detailLiveCandidate, detailTargetCandidate])
  const detailTargetCandidateKey = detailTargetCandidate ? createPortDetailTargetKey(detailTargetCandidate) : null
  const detailResolutionCandidateFingerprint = detailResolutionCandidate
    ? createPortResolutionSourceFingerprint(detailResolutionCandidate)
    : null
  const detailTargetCandidateRef = useRef(detailTargetCandidate)
  const detailResolutionCandidateRef = useRef(detailResolutionCandidate)
  detailTargetCandidateRef.current = detailTargetCandidate
  detailResolutionCandidateRef.current = detailResolutionCandidate
  const detailTargetOwner = detailTargetCandidate?.owner
  const detailObservedProcessStartedAt = detailTargetOwner?.kind === 'process'
    ? scannerProcesses.find(process => process.pid === detailTargetOwner.pid)?.startTimeReal ?? null
    : null
  const targetGenerationIsCurrent = useCallback((target: PortDetailTarget): boolean => {
    const owner = target.owner
    if (owner.kind !== 'process') return true
    const process = scannerProcesses.find(candidate => candidate.pid === owner.pid)
    const observedStartTime = process?.startTimeReal
    if (!Number.isSafeInteger(observedStartTime) || Number(observedStartTime) <= 0) return true
    return observedStartTime === owner.processStartedAt
  }, [scannerProcesses])
  const resolutionCanPublish = useCallback((
    resolution: PortTargetResolutionState,
    target: PortDetailTarget
  ): boolean => (
    resolution.status !== 'resolved'
    && resolution.status !== 'ownerless'
  ) || targetGenerationIsCurrent(target), [targetGenerationIsCurrent])
  const cachedDetailTargetResolution = detailTargetCandidateKey
    ? targetResolutionStates.get(detailTargetCandidateKey)
    : undefined
  const detailTargetResolution = detailTargetCandidateKey
    ? cachedDetailTargetResolution !== undefined
      && detailTargetCandidate !== null
      && resolutionCanPublish(cachedDetailTargetResolution, detailTargetCandidate)
      && cachedDetailTargetResolution.sourcePortFingerprint === (detailResolutionCandidate
        ? createPortResolutionSourceFingerprint(detailResolutionCandidate)
        : undefined)
      ? cachedDetailTargetResolution
      : undefined
    : selectedPortHint && portHintResolution?.hint === selectedPortHint
      ? portHintResolution
      : undefined
  const detailTargetCandidateState = detailTargetCandidate
    ? resolveExactTargetState(
        detailTargetCandidate,
        detailLiveCandidate,
        ports,
        scannerPortsReady,
        detailTargetResolution?.status
      )
    : 'unresolved'
  const [detailPortSnapshot, setDetailPortSnapshot] = useState<{ targetKey: string; port: PortInfo } | null>(null)
  const [popoutSettings, setPopoutSettings] = useState<PortPopoutSettings>(() => mergePortPopoutSettings(undefined))
  const [isPortTourOpen, dismissPortTour] = useModuleTour(PORT_MODULE_TOUR_STORAGE_KEY, !initialTarget && !detailOnly, active)
  const [portTourStep, setPortTourStep] = useState(0)
  const portListScrollRef = useRef<HTMLDivElement>(null)
  const selectionResolutionRevisionRef = useRef(0)
  const selectionResolutionInFlightRef = useRef(new Set<string>())
  const selectionResolutionPendingRef = useRef(new Map<string, { port: PortInfo; revision: number }>())
  const runSelectionResolutionRef = useRef<(portIdentity: string) => void>(() => undefined)
  const selectionResolutionAttemptsRef = useRef(new Map<string, number>())
  const portDetailDrawerOpenRef = useRef(portDetailDrawerOpen)
  portDetailDrawerOpenRef.current = portDetailDrawerOpen
  const portListSize = useContainerSize(portListScrollRef)
  const { entries: blocklistEntries } = useBlocklist(true)
  const contentReadyAcknowledgedRef = useRef(false)

  const rememberTargetResolution = useCallback((
    target: PortDetailTarget,
    resolution: PortTargetResolutionState,
    sourcePort: PortInfo
  ) => {
    const key = createPortDetailTargetKey(target)
    const nextResolution = {
      status: resolution.status,
      retryable: resolution.retryable,
      sourcePortFingerprint: createPortResolutionSourceFingerprint(sourcePort),
    }
    setTargetResolutionStates(current => {
      const previous = current.get(key)
      if (
        previous?.status === nextResolution.status
        && previous.retryable === nextResolution.retryable
        && previous.sourcePortFingerprint === nextResolution.sourcePortFingerprint
      ) return current
      const protectedKeys = detailTargetCandidateKey ? new Set([detailTargetCandidateKey]) : undefined
      return rememberBoundedPortViewState(current, key, nextResolution, protectedKeys)
    })
  }, [detailTargetCandidateKey])

  useEffect(() => {
    if (!portDetailDrawerOpen) return
    selectionResolutionRevisionRef.current += 1
    selectionResolutionPendingRef.current.clear()
    if (focusedPort && !selectedPortTarget) selectPortHint(focusedPort)
    setFocusedPort(null)
    setFocusedPortTarget(null)
  }, [focusedPort, portDetailDrawerOpen, selectPortHint, selectedPortTarget])

  const describePortActionFailure = useCallback((failure: PortTargetResolutionState): string => {
    const descriptions: Record<PortTargetResolutionResult['status'], string> = {
      resolved: t('monitor.port.detail.exactActionUnavailable', 'Exact port identity must be verified again'),
      ownerless: t('monitor.port.detail.ownerlessActionUnavailable', 'This port has no process owner to release'),
      'scanner-not-ready': t('monitor.port.detail.scannerNotReadyActionUnavailable', 'The scanner is not ready to verify the exact port target'),
      'permission-denied': t('monitor.port.detail.permissionActionUnavailable', 'Permission was denied while verifying the exact port target'),
      'owner-exited': t('monitor.port.detail.ownerExitedActionUnavailable', 'The port owner exited before its identity could be verified'),
      'pid-reused': t('monitor.port.detail.pidReusedActionUnavailable', 'The port PID now belongs to a different process generation'),
      timeout: t('monitor.port.detail.timeoutActionUnavailable', 'Exact port target verification timed out'),
      ambiguous: t('monitor.port.detail.ambiguousActionUnavailable', 'More than one current port target matches this card')
    }
    return descriptions[failure.status]
  }, [t])

  useEffect(() => {
    if (
      !detailOnly
      || strictInitialPortTarget
      || selectedPortTarget
      || !selectedPortHint
    ) return
    let cancelled = false
    const ownsHint = () => !cancelled && usePortStore.getState().selectedPortHint === selectedPortHint
    void resolvePortTupleSingleFlight(selectedPortHint, resolvePortTarget).then(result => {
      if (!ownsHint()) return
      if (
        (result.status === 'resolved' || result.status === 'ownerless')
        && result.target
        && portMatchesTargetTuple(selectedPortHint, result.target)
      ) {
        rememberTargetResolution(result.target, result, selectedPortHint)
        resolvedHintRef.current = { target: result.target, row: selectedPortHint, skipProbe: true }
        selectPortTarget(result.target)
        return
      }
      setPortHintResolution({
        hint: selectedPortHint,
        status: result.status === 'resolved' || result.status === 'ownerless' ? 'ambiguous' : result.status,
        retryable: result.status === 'resolved' || result.status === 'ownerless' ? false : result.retryable
      })
    }).catch(() => {
      if (ownsHint()) {
        setPortHintResolution({ hint: selectedPortHint, status: 'scanner-not-ready', retryable: true })
      }
    })
    return () => { cancelled = true }
  }, [
    detailOnly,
    detailTargetResolutionRetryRevision,
    rememberTargetResolution,
    resolvePortTarget,
    scannerPortsReady,
    scannerProcessesReady,
    selectedPortHint,
    selectedPortTarget,
    selectPortTarget,
    strictInitialPortTarget,
  ])

  useEffect(() => {
    if (portDetailDrawerOpen && !detailOnly) return
    const target = detailTargetCandidateRef.current
    const candidate = detailResolutionCandidateRef.current
    if (!target || !candidate) return
    const hint = resolvedHintRef.current
    if (hint?.skipProbe && hint.target === target) {
      hint.skipProbe = false
      if (createPortResolutionSourceFingerprint(hint.row) === detailResolutionCandidateFingerprint) return
    }
    let cancelled = false
    void resolvePortTarget(candidate, target).then(result => {
      if (!cancelled) rememberTargetResolution(target, result, candidate)
    }).catch(() => {
      if (!cancelled) rememberTargetResolution(
        target,
        { status: 'scanner-not-ready', retryable: true },
        candidate
      )
    })
    return () => { cancelled = true }
  }, [detailOnly, detailObservedProcessStartedAt, detailResolutionCandidateFingerprint, detailTargetCandidateKey, detailTargetResolutionRetryRevision, portDetailDrawerOpen, rememberTargetResolution, resolvePortTarget, scannerPortsReady, scannerProcessesReady])

  useEffect(() => {
    if (!detailTargetCandidateKey || !detailLiveCandidate || detailTargetCandidateState !== 'resolved') return
    setDetailPortSnapshot(current => (
      current?.targetKey === detailTargetCandidateKey && current.port === detailLiveCandidate
        ? current
        : { targetKey: detailTargetCandidateKey, port: detailLiveCandidate }
    ))
  }, [detailLiveCandidate, detailTargetCandidateKey, detailTargetCandidateState])

  const focusedPortIdentity = focusedPort ? createPortInfoIdentity(focusedPort) : null
  const cachedFocusedTargetResolution = focusedPortTarget
    ? targetResolutionStates.get(createPortDetailTargetKey(focusedPortTarget))
    : undefined
  const focusedResolutionCandidate = focusedExactPort ?? focusedPort
  const focusedTargetResolution = focusedPortTarget
    ? cachedFocusedTargetResolution !== undefined
      && resolutionCanPublish(cachedFocusedTargetResolution, focusedPortTarget)
      && cachedFocusedTargetResolution.sourcePortFingerprint === (focusedResolutionCandidate
        ? createPortResolutionSourceFingerprint(focusedResolutionCandidate)
        : undefined)
      ? cachedFocusedTargetResolution
      : undefined
    : focusedPortIdentity && focusedPortResolution?.portIdentity === focusedPortIdentity
      ? focusedPortResolution
      : undefined
  const focusedTargetState = focusedPortTarget
    ? resolveExactTargetState(
        focusedPortTarget,
        focusedPort,
        ports,
        scannerPortsReady,
        focusedTargetResolution?.status
      )
    : 'unresolved'
  const focusedPanelPort = focusedPortTarget && focusedTargetState === 'resolved' && focusedExactPort
    ? focusedExactPort
    : focusedPort
  const focusedBasicSnapshotAvailable = Boolean(focusedPort && ports.some(candidate => (
    candidate.port === focusedPort.port
    && candidate.pid === focusedPort.pid
    && candidate.protocol === focusedPort.protocol
    && candidate.localAddress === focusedPort.localAddress
  )))

  useEffect(() => {
    if (!strictInitialPortTarget) return
    const nextPort = strictInitialPort ?? portFallbackFromTarget(strictInitialPortTarget)
    setFocusedPort(current => current === nextPort ? current : nextPort)
    setFocusedPortTarget(strictInitialPortTarget)
    if (
      !selectedPortTarget
      || createPortDetailTargetKey(selectedPortTarget) !== createPortDetailTargetKey(strictInitialPortTarget)
    ) selectPortTarget(strictInitialPortTarget)
  }, [selectPortTarget, selectedPortTarget, strictInitialPort, strictInitialPortTarget])

  useEffect(() => {
    if (contentReadyAcknowledgedRef.current || !onContentReady) return
    if (strictInitialPortTarget) {
      if (detailTargetCandidateState !== 'resolved' || !detailLiveCandidate) return
      contentReadyAcknowledgedRef.current = true
      onContentReady()
      return
    }
    if (!scannerPortsReady) return
    const legacyPort = !detailOnly && initialTarget?.kind === 'port' && !initialTarget.targetIdentity
      ? Number.parseInt(initialTarget.value, 10)
      : null
    const targetReady = !initialTarget
      || (legacyPort !== null && ports.some(port => port.port === legacyPort))
    if (targetReady) {
      contentReadyAcknowledgedRef.current = true
      onContentReady()
    }
  }, [detailLiveCandidate, detailOnly, detailTargetCandidateState, initialTarget, onContentReady, ports, scannerPortsReady, strictInitialPortTarget])

  const setViewMode = useCallback((mode: PortViewMode) => {
    setViewModeState(mode)
    window.localStorage.setItem(PORT_VIEW_MODE_STORAGE_KEY, mode)
  }, [])

  const handlePopoutSyncStateChange = useCallback((next: PortDetailViewSyncState) => {
    const currentTargetKey = selectedPortTarget ? createPortDetailTargetKey(selectedPortTarget) : null
    const nextTargetKey = next.selectedPortTarget ? createPortDetailTargetKey(next.selectedPortTarget) : null
    if (next.selectionRevision >= selectionRevision && (
      nextTargetKey !== currentTargetKey || next.selectionRevision !== selectionRevision
    )) {
      const targetIsCurrent = next.selectedPortTarget === null
        || ports.some(port => portMatchesDetailTarget(port, next.selectedPortTarget as PortDetailTarget))
      if (targetIsCurrent) {
        usePortStore.getState().applySelectionSnapshot(next.selectedPortTarget, next.selectionRevision)
      }
    }

    const nextFilter = normalizePortFilterMode(next.filter)
    if (nextFilter !== filter) setFilter(nextFilter)

    if (next.searchPort !== searchPort) setSearchPort(next.searchPort)

    const nextViewMode = normalizePortViewMode(next.viewMode)
    if (nextViewMode !== viewMode) setViewMode(nextViewMode)
  }, [filter, ports, searchPort, selectedPortTarget, selectionRevision, setViewMode, viewMode])

  const viewSyncPolicy = useMemo(() => strictInitialPortTarget
    ? { ...popoutSettings.syncPolicyDefault, direction: 'isolated' as const, selection: false }
    : popoutSettings.syncPolicyDefault, [popoutSettings.syncPolicyDefault, strictInitialPortTarget])

  usePopoutSync({
    state: {
      selectedPortTarget,
      selectionRevision,
      filter,
      searchPort,
      viewMode
    },
    policy: viewSyncPolicy,
    onStateChange: handlePopoutSyncStateChange,
  })

  const applyPopoutSettings = useCallback((settings: AppSettings | null | undefined) => {
    const merged = mergePortPopoutSettings(settings)
    setPopoutSettings(merged)
  }, [])

  useEffect(() => {
    let cancelled = false
    const loadSettings = window.devhub?.settings?.get?.()
    const handleSettingsChange = (event: Event) => {
      const detail = (event as CustomEvent<AppSettings | null | undefined>).detail
      applyPopoutSettings(detail)
    }
    window.addEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
    if (!loadSettings) {
      applyPopoutSettings(undefined)
      return () => {
        cancelled = true
        window.removeEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
      }
    }

    void loadSettings
      .then((settings) => {
        if (!cancelled) {
          applyPopoutSettings(settings)
        }
      })
      .catch(() => {
        if (!cancelled) {
          applyPopoutSettings(undefined)
        }
      })

    return () => {
      cancelled = true
      window.removeEventListener(APP_SETTINGS_CHANGE_EVENT, handleSettingsChange)
    }
  }, [applyPopoutSettings])

  // Close the selected detail without changing any modeless float.
  const closeFocusPanel = useCallback(() => {
    selectionResolutionRevisionRef.current += 1
    selectionResolutionPendingRef.current.clear()
    if (detailOnly && onRequestClose) {
      onRequestClose()
      return
    }
    setFocusedPort(null)
    setFocusedPortTarget(null)
    selectPortTarget(null)
  }, [detailOnly, onRequestClose, selectPortTarget])

  const runSelectionResolution = useCallback((portIdentity: string) => {
    if (selectionResolutionInFlightRef.current.has(portIdentity)) return
    const intent = selectionResolutionPendingRef.current.get(portIdentity)
    if (!intent) return
    if (selectionResolutionRevisionRef.current !== intent.revision) {
      selectionResolutionPendingRef.current.delete(portIdentity)
      return
    }
    const attempts = selectionResolutionAttemptsRef.current.get(portIdentity) ?? 0
    if (attempts >= 3) {
      selectionResolutionPendingRef.current.delete(portIdentity)
      return
    }
    selectionResolutionPendingRef.current.delete(portIdentity)
    selectionResolutionAttemptsRef.current = rememberBoundedPortViewState(
      selectionResolutionAttemptsRef.current,
      portIdentity,
      attempts + 1
    )
    selectionResolutionInFlightRef.current.add(portIdentity)
    const { port, revision } = intent

    void resolvePortTupleSingleFlight(port, resolvePortTarget).then(result => {
      if (selectionResolutionRevisionRef.current !== revision) return
      if (result.status !== 'resolved' && result.status !== 'ownerless') {
        setFocusedPortResolution({
          portIdentity,
          status: result.status,
          retryable: result.retryable
        })
        if (result.retryable && attempts + 1 < 3) {
          window.setTimeout(() => {
            if (selectionResolutionRevisionRef.current === revision) {
              setSelectionResolutionRetryRevision(current => current + 1)
            }
          }, 250)
        }
        return
      }
      setFocusedPortResolution(current => current?.portIdentity === portIdentity ? null : current)
      setPortActionFailures(current => {
        if (current.get(portIdentity)?.status !== 'pid-reused') return current
        const next = new Map(current)
        next.delete(portIdentity)
        return next
      })
      rememberTargetResolution(result.target, result, port)
      const drawerStillOpen = portDetailDrawerOpenRef.current
      setFocusedPort(drawerStillOpen ? null : port)
      setFocusedPortTarget(drawerStillOpen ? null : result.target)
      selectPortTarget(result.target)
    }).catch(() => {
      if (selectionResolutionRevisionRef.current !== revision) return
      setFocusedPortResolution({ portIdentity, status: 'scanner-not-ready', retryable: true })
      if (attempts + 1 < 3) {
        window.setTimeout(() => {
          if (selectionResolutionRevisionRef.current === revision) {
            setSelectionResolutionRetryRevision(current => current + 1)
          }
        }, 250)
      }
    }).finally(() => {
      selectionResolutionInFlightRef.current.delete(portIdentity)
      const pendingIntent = selectionResolutionPendingRef.current.get(portIdentity)
      if (pendingIntent?.revision === selectionResolutionRevisionRef.current) {
        runSelectionResolutionRef.current(portIdentity)
      } else if (pendingIntent) {
        selectionResolutionPendingRef.current.delete(portIdentity)
      }
    })
  }, [rememberTargetResolution, resolvePortTarget, selectPortTarget])
  runSelectionResolutionRef.current = runSelectionResolution

  const resolveSelectedPort = useCallback((port: PortInfo, resetAttempts = false) => {
    const portIdentity = createPortInfoIdentity(port)
    const revision = ++selectionResolutionRevisionRef.current
    if (resetAttempts) {
      selectionResolutionAttemptsRef.current = rememberBoundedPortViewState(
        selectionResolutionAttemptsRef.current,
        portIdentity,
        0
      )
      setFocusedPortResolution(current => current?.portIdentity === portIdentity ? null : current)
    }
    selectionResolutionPendingRef.current.set(portIdentity, { port, revision })

    const drawerStillOpen = portDetailDrawerOpenRef.current
    if (drawerStillOpen && !detailOnly) {
      selectionResolutionPendingRef.current.delete(portIdentity)
      setFocusedPort(null)
      setFocusedPortTarget(null)
      selectPortHint(port)
      return
    }
    setFocusedPort(drawerStillOpen ? null : port)
    setFocusedPortTarget(null)
    // A numeric-only global selection lets another PortView bind the first same-number row.
    // Keep the exact tuple local until main resolves the owner generation.
    selectPort(null)
    runSelectionResolutionRef.current(portIdentity)
  }, [detailOnly, selectPort, selectPortHint])

  const handleSelectPort = useCallback((port: PortInfo) => {
    // Only an explicit new selection supersedes a flight. Moving that same intent to RIGHT still shares it.
    sharedPortTupleResolutionInFlight.delete(createPortInfoIdentity(port))
    resolveSelectedPort(port, true)
  }, [resolveSelectedPort])

  const retryDetailTargetResolution = useCallback(() => {
    if (!detailTargetCandidate && focusedPort) {
      resolveSelectedPort(focusedPort, true)
      return
    }
    setDetailTargetResolutionRetryRevision(current => current + 1)
  }, [detailTargetCandidate, focusedPort, resolveSelectedPort])

  useEffect(() => {
    if (selectedPortTarget || !focusedPort || !scannerPortsReady) return
    if (selectionResolutionInFlightRef.current.has(createPortInfoIdentity(focusedPort))) return
    resolveSelectedPort(focusedPort)
  }, [focusedPort, ports, resolveSelectedPort, scannerPortsReady, selectedPortTarget, selectionResolutionRetryRevision])

  useEffect(() => {
    if (!scannerProcessesReady || selectedPortTarget || !focusedPort) return
    if (selectionResolutionInFlightRef.current.has(createPortInfoIdentity(focusedPort))) return
    resolveSelectedPort(focusedPort, true)
  }, [focusedPort, resolveSelectedPort, scannerProcessesReady, selectedPortTarget])

  // Handle graph node click -> resolve the same strict target as card/list selection.
  const handleGraphNodeClick = useCallback((nodeData: {
    type: string
    port?: number
    pid?: number
    hwnd?: number
    protocol?: string
    localAddress?: string
  }) => {
    if ((nodeData.type === 'flowPort' || nodeData.type.startsWith('port')) && nodeData.port !== undefined) {
      const portInfo = ports.find(p => (
        p.port === nodeData.port
        && p.pid === nodeData.pid
        && p.protocol === nodeData.protocol
        && p.localAddress === nodeData.localAddress
      ))
      if (portInfo) handleSelectPort(portInfo)
    }
  }, [handleSelectPort, ports])

  const handleViewPortInGraph = useCallback((port: PortInfo) => {
    handleSelectPort(port)
    setViewMode('relationship')
  }, [handleSelectPort, setViewMode])

  const handleReleasePort = useCallback((port: PortInfo) => {
    if (port.port < 1024) return
    const portIdentity = createPortInfoIdentity(port)
    const expectedTarget = selectedPortTarget && portMatchesDetailTarget(port, selectedPortTarget)
      ? selectedPortTarget
      : undefined
    void resolvePortTarget(port, expectedTarget).then(result => {
      if (result.status !== 'resolved' || result.target.owner.kind !== 'process') {
        setPortActionFailures(current => rememberBoundedPortViewState(
          current,
          portIdentity,
          { status: result.status, retryable: result.retryable }
        ))
        return
      }
      setPortActionFailures(current => {
        if (!current.has(portIdentity)) return current
        const next = new Map(current)
        next.delete(portIdentity)
        return next
      })
      rememberTargetResolution(result.target, result, port)
      setPendingPortRelease({
        target: result.target,
        portIdentity,
        port: port.port,
        processName: port.processName,
        pid: port.pid
      })
    }).catch(() => {
      setPortActionFailures(current => rememberBoundedPortViewState(
        current,
        portIdentity,
        { status: 'scanner-not-ready', retryable: true }
      ))
    })
  }, [rememberTargetResolution, resolvePortTarget, selectedPortTarget])

  useEffect(() => {
    if (!pendingPortRelease) return
    if (ports.some(port => portMatchesDetailTarget(port, pendingPortRelease.target))) return
    setPendingPortRelease(null)
  }, [pendingPortRelease, ports])

  const confirmReleasePort = useCallback(() => {
    if (!pendingPortRelease) return
    const releaseSnapshot = pendingPortRelease
    const request: PortReleaseRequest = {
      target: releaseSnapshot.target,
      requestId: globalThis.crypto.randomUUID(),
      confirmedBy: 'port-release-confirm-dialog'
    }
    setPendingPortRelease(null)
    void releasePort(request).then(released => {
      if (released) return
      setPortActionFailures(current => rememberBoundedPortViewState(
        current,
        releaseSnapshot.portIdentity,
        { status: 'scanner-not-ready', retryable: true }
      ))
    }).catch((reason: unknown) => {
      const code = reason instanceof Error ? reason.message.match(/\bE_[A-Z_]+\b/)?.[0] : undefined
      const failure: PortTargetResolutionState = code === 'E_STALE'
        ? { status: 'pid-reused', retryable: false }
        : code === 'E_PERMISSION'
          ? { status: 'permission-denied', retryable: true }
          : { status: 'scanner-not-ready', retryable: true }
      setPortActionFailures(current => rememberBoundedPortViewState(current, releaseSnapshot.portIdentity, failure))
    })
  }, [pendingPortRelease, releasePort])

  const isPortSelected = useCallback((port: PortInfo) => selectedPortTarget
    ? portMatchesDetailTarget(port, selectedPortTarget)
    : focusedPort
      ? createPortInfoIdentity(port) === createPortInfoIdentity(focusedPort)
      : selectedPortHint
        ? createPortInfoIdentity(port) === createPortInfoIdentity(selectedPortHint)
        : selectedPort === port.port, [focusedPort, selectedPort, selectedPortHint, selectedPortTarget])

  const filteredPorts = useMemo(() => ports.filter((port) => {
    const query = searchPort.trim().toLocaleLowerCase()
    if (query) {
      const searchable = [
        port.port,
        port.pid,
        port.protocol,
        port.state,
        port.processName,
        port.localAddress,
        port.foreignAddress,
        port.projectId,
        port.source,
        getPortLabel(port.port)
      ].filter(value => value !== undefined).join(' ').toLocaleLowerCase()
      if (!searchable.includes(query)) return false
    }
    switch (filter) {
      case 'common':
        return COMMON_DEV_PORTS.includes(port.port as typeof COMMON_DEV_PORTS[number])
      case 'listening':
        return port.state === 'LISTENING'
      case 'exposed': {
        const tier = classifyPortForView(port, blocklistEntries).tier
        return tier === 'WAN-Capable' || tier === 'Suspicious'
      }
      default:
        return true
    }
  }), [blocklistEntries, filter, ports, searchPort])

  const portColumnCount = viewMode === 'cards'
    ? portListSize.width >= 1040
      ? 3
      : portListSize.width >= 680
        ? 2
        : 1
    : 1
  const portRowCount = Math.ceil(filteredPorts.length / portColumnCount)
  const portRowVirtualizer = useVirtualizer({
    count: detailOnly || viewMode === 'relationship' ? 0 : portRowCount,
    getScrollElement: () => portListScrollRef.current,
    estimateSize: () => viewMode === 'cards' ? 500 : 80,
    getItemKey: (rowIndex) => {
      const port = filteredPorts[rowIndex * portColumnCount]
      return port
        ? `${viewMode}-${portColumnCount}-${port.port}-${port.pid}-${port.protocol}-${port.localAddress}-${port.foreignAddress}-${port.state}`
        : `${viewMode}-${portColumnCount}-${rowIndex}`
    },
    gap: viewMode === 'cards' ? 16 : 8,
    overscan: viewMode === 'cards' ? 1 : 4,
    initialRect: {
      width: portListSize.width || 1024,
      height: portListSize.height || 600
    }
  })

  useEffect(() => {
    portListScrollRef.current?.scrollTo({ top: 0 })
  }, [filter, portColumnCount, searchPort, viewMode])

  const conflictingPortIdentities = useMemo(() => new Set(
    ports
      .filter(port => getConflictingListenerProcesses(port, ports).length > 1)
      .map(createPortInfoIdentity)
  ), [ports])

  const portSecuritySummary = useMemo<PortModuleTourSecuritySummary>(() => {
    const summary: PortModuleTourSecuritySummary = {
      total: ports.length,
      local: 0,
      lan: 0,
      wanCapable: 0,
      suspicious: 0,
    }

    for (const port of ports) {
      const tier = classifyPortForView(port, blocklistEntries).tier
      if (tier === 'Local') summary.local += 1
      if (tier === 'LAN') summary.lan += 1
      if (tier === 'WAN-Capable') summary.wanCapable += 1
      if (tier === 'Suspicious') summary.suspicious += 1
    }

    return summary
  }, [blocklistEntries, ports])

  const portsByState = useMemo(() => ({
    listening: ports.filter(p => p.state === 'LISTENING').length,
    established: ports.filter(p => p.state === 'ESTABLISHED').length,
    other: ports.filter(p => !['LISTENING', 'ESTABLISHED'].includes(p.state)).length
  }), [ports])

  const tourTargetPort = useMemo(() => {
    const selected = selectedExactPort
      ?? selectedPortHint
      ?? (selectedPort === null ? undefined : ports.find(port => port.port === selectedPort))
    return selected ?? focusedPort ?? filteredPorts[0] ?? ports[0] ?? null
  }, [filteredPorts, focusedPort, ports, selectedExactPort, selectedPort, selectedPortHint])

  const openTourPopout = useCallback(() => {
    if (!tourTargetPort) return
    handleSelectPort(tourTargetPort)
    const expectedTarget = selectedPortTarget && portMatchesDetailTarget(tourTargetPort, selectedPortTarget)
      ? selectedPortTarget
      : undefined
    void resolvePortTarget(tourTargetPort, expectedTarget).then(result => {
      if (!result.target) return
      rememberTargetResolution(result.target, result, tourTargetPort)
      return window.devhub?.r8?.panel?.openPopout?.(
        'port-detail',
        serializePopoutLegacyTargetId(result.target),
        result.target
      )
    }).catch(() => undefined)
  }, [handleSelectPort, rememberTargetResolution, resolvePortTarget, selectedPortTarget, tourTargetPort])

  const reviewTourSecurity = useCallback(() => {
    setFilter('all')
    setSearchPort('')
    if (viewMode === 'relationship') {
      setViewMode('cards')
    }
  }, [setViewMode, viewMode])

  const openTourRelationshipGraph = useCallback(() => {
    if (tourTargetPort) {
      handleSelectPort(tourTargetPort)
    }
    setViewMode('relationship')
  }, [handleSelectPort, setViewMode, tourTargetPort])

  const renderPortCollection = () => {
    const virtualRows = portRowVirtualizer.getVirtualItems()

    return (
      <>
        {filteredPorts.length > 0 && (
          <div
            data-testid="port-virtual-canvas"
            data-total-port-count={filteredPorts.length}
            style={{
              height: `${portRowVirtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%'
            }}
          >
            {virtualRows.map((virtualRow) => {
              const firstIndex = virtualRow.index * portColumnCount
              const rowPorts = filteredPorts.slice(firstIndex, firstIndex + portColumnCount)
              return (
                <div
                  key={virtualRow.key}
                  ref={portRowVirtualizer.measureElement}
                  data-index={virtualRow.index}
                  className={viewMode === 'cards' ? 'grid gap-4' : undefined}
                  style={{
                    gridTemplateColumns: viewMode === 'cards'
                      ? `repeat(${portColumnCount}, minmax(0, 1fr))`
                      : undefined,
                    left: 0,
                    position: 'absolute',
                    top: 0,
                    transform: `translateY(${virtualRow.start}px)`,
                    width: '100%'
                  }}
                >
                  {rowPorts.map((port, rowOffset) => {
                    const index = firstIndex + rowOffset
                    const key = `${port.port}-${port.pid}-${port.protocol}-${port.localAddress}-${port.foreignAddress}-${port.state}-${index}`
                    const actionFailure = portActionFailures.get(createPortInfoIdentity(port))
                    const privilegedPort = port.port < 1024
                    const releaseUnavailableReason = privilegedPort
                      ? t('monitor.port.securityInfo.privileged.description', 'Ports below 1024 usually require administrator privileges')
                      : actionFailure
                        ? describePortActionFailure(actionFailure)
                        : undefined
                    return (
                      <ProcessCardErrorBoundary key={key} pid={port.pid} processName={port.processName}>
                        {viewMode === 'cards' ? (
                          <PortCard
                            port={port}
                            index={index}
                            isCommon={COMMON_DEV_PORTS.includes(port.port as typeof COMMON_DEV_PORTS[number])}
                            isSelected={isPortSelected(port)}
                            hasConflict={conflictingPortIdentities.has(createPortInfoIdentity(port))}
                            blocklistEntries={blocklistEntries}
                            releaseUnavailableReason={releaseUnavailableReason}
                            releaseRetryable={privilegedPort ? false : actionFailure?.retryable}
                            onSelect={handleSelectPort}
                            onViewInGraph={handleViewPortInGraph}
                            onRelease={handleReleasePort}
                          />
                        ) : (
                          <PortItem
                            port={port}
                            index={index}
                            isSelected={isPortSelected(port)}
                            isCommon={COMMON_DEV_PORTS.includes(port.port as typeof COMMON_DEV_PORTS[number])}
                            hasConflict={conflictingPortIdentities.has(createPortInfoIdentity(port))}
                            blocklistEntries={blocklistEntries}
                            releaseUnavailableReason={releaseUnavailableReason}
                            releaseRetryable={privilegedPort ? false : actionFailure?.retryable}
                            onSelect={handleSelectPort}
                            onRelease={handleReleasePort}
                          />
                        )}
                      </ProcessCardErrorBoundary>
                    )
                  })}
                </div>
              )
            })}
          </div>
        )}

        {isScanning && filteredPorts.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <LoadingSpinner size="md" className="mb-4" />
            <p className="text-text-secondary">{t('monitor.port.loading', 'Scanning ports...')}</p>
          </div>
        )}

        {filteredPorts.length === 0 && !isScanning && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <div className="w-20 h-20 bg-surface-800 flex items-center justify-center mb-6 border-l-3 border-accent radius-md">
              <PortIcon size={40} className="text-text-muted" />
            </div>
            <h3
              className="text-lg font-bold text-text-primary mb-2 uppercase tracking-wider"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {searchPort
                ? t('monitor.port.empty.noMatch', 'No matching ports found')
                : t('monitor.port.empty.noPorts', 'No active ports detected')}
            </h3>
            <p className="text-text-muted">
              {searchPort
                ? t('monitor.port.empty.trySearch', 'Try another search term')
                : t('monitor.port.empty.startServer', 'Ports appear here after you start a development server')}
            </p>
          </div>
        )}
      </>
    )
  }

  if (detailOnly) {
    const detailTarget = detailTargetCandidate ?? undefined
    const matchingSnapshot = detailTargetCandidateKey && detailPortSnapshot?.targetKey === detailTargetCandidateKey
      ? detailPortSnapshot.port
      : null
    const verifiedLiveCandidate = detailTargetCandidateState === 'resolved' ? detailLiveCandidate : null
    const provisionalHint = detailTarget ? null : detailLiveCandidate
    const detailPort = matchingSnapshot
      ?? verifiedLiveCandidate
      ?? provisionalHint
      ?? (detailTarget ? portFallbackFromTarget(detailTarget) : null)
    const basicSnapshotAvailable = matchingSnapshot !== null
      || verifiedLiveCandidate !== null
      || provisionalHint !== null
    if (!detailPort) {
      return (
        <div className="flex h-full min-h-[14rem] flex-col items-center justify-center px-5 text-center" data-testid="port-detail-drawer-empty">
          <PortIcon size={28} className="text-text-muted" />
          <h3 className="mt-3 text-sm font-semibold text-text-primary">{t('monitor.port.detailEmpty.title', 'No port selected')}</h3>
          <p className="mt-1 max-w-xs text-xs leading-5 text-text-muted">{t('monitor.port.detailEmpty.description', 'Select a real port in Monitor / Ports to synchronize its details here.')}</p>
        </div>
      )
    }
    const detailLabel = t('monitor.port.detail.dialogAria', 'Port {{port}} details')
      .replace('{{port}}', String(detailPort.port))
    return (
      <div className="h-full min-h-0" data-testid="port-detail-drawer-view">
        <RightSlideDetailHost
          embedded
          label={detailLabel}
          onClose={closeFocusPanel}
          resizeLabel={t('drawer.resize', 'Resize {{slot}} drawer').replace('{{slot}}', detailLabel)}
          testId="port-detail"
        >
          <PortFocusPanel
            key={detailTargetCandidateKey ?? createPortInfoIdentity(detailPort)}
            port={detailPort}
            target={detailTarget}
            targetState={detailTargetCandidateState}
            targetResolution={detailTargetResolution}
            onRetryTargetResolution={retryDetailTargetResolution}
            basicSnapshotAvailable={basicSnapshotAvailable}
            onClose={closeFocusPanel}
            getPortFocusData={getPortFocusData}
            getPortDetailIncremental={getPortDetailIncremental}
            cancelPortQuery={cancelPortQuery}
            releasePort={releasePort}
            allPorts={ports}
            lastScanTime={lastScanTime}
            blocklistEntries={blocklistEntries}
            onFocusProcess={(pid, processStartedAt) => {
              navigateMonitorTab('process', {
                detail: { pid, processStartedAt, scope: { kind: 'process', targetId: pid, depth: 2 } }
              })
            }}
          />
        </RightSlideDetailHost>
      </div>
    )
  }

  return (
    <div
      data-testid="port-view-root"
      data-port-view-mode={viewMode}
      data-port-view-modes={PORT_VIEW_MODES.join(',')}
      className="h-full min-h-0 flex flex-col bg-surface-950"
    >
      <MonitorPageHeader
        testId="port-view-header"
        icon={<PortIcon size={20} className="text-accent" />}
        title={t('monitor.port.title', 'Port monitor')}
        metadata={<div className="flex min-w-0 items-center gap-3 whitespace-nowrap">
          <span className="font-mono">
            {t('monitor.port.count', '{{count}} ports').replace('{{count}}', String(ports.length))}
          </span>
          <LastScanTime lastScanTime={lastScanTime} label={t('monitor.port.updatedAt')} />
        </div>}
        actions={<>
          <button
            onClick={scan}
            disabled={isScanning}
            className={`
              btn-icon bg-surface-800 border border-surface-700
              ${isScanning ? 'opacity-50' : 'hover:bg-surface-700 hover:border-surface-600'}
            `}
            title={t('common.refresh', 'Refresh')}
          >
            <RefreshIcon size={18} className={`text-text-secondary ${isScanning ? 'animate-spin' : ''}`} />
          </button>
          <PanelDetachButton
            surface="port-full"
            testId="port-full-independent-window"
          />
        </>}
        tools={<>
            {/* Search */}
            <div className="port-search-field">
              <span
                aria-hidden="true"
                className="port-search-field__icon text-text-muted"
                data-port-search-slot="icon"
              >
                <SearchIcon size={14} />
              </span>
              <input
                type="search"
                aria-label={t('monitor.port.search.label', 'Search ports')}
                placeholder={t('monitor.port.search.placeholder', 'Search port, process, PID, or address...')}
                value={searchPort}
                onChange={(e) => setSearchPort(e.target.value)}
                className="input-sm port-search-field__input w-56 max-w-full lg:w-72"
              />
              {searchPort && (
                <button
                  type="button"
                  aria-label={t('monitor.port.search.clear', 'Clear port search')}
                  onClick={() => setSearchPort('')}
                  className="port-search-field__clear flex h-5 w-5 items-center justify-center text-text-muted hover:text-text-primary"
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {/* Filter */}
              <div className="flex items-center bg-surface-800 p-1 border border-surface-700 radius-sm">
                {[
                  { key: 'all', label: t('monitor.port.filter.all', 'All') },
                  { key: 'common', label: t('monitor.port.filter.common', 'Common') },
                  { key: 'listening', label: t('monitor.port.filter.listening', 'Listening') },
                  { key: 'exposed', label: t('monitor.port.filter.risk', 'Risk') }
                ].map(({ key, label }) => (
                  <button
                    key={key}
                    onClick={() => setFilter(key as typeof filter)}
                    className={`
                      px-2.5 py-1.5 text-xs transition-all duration-200
                      ${filter === key
                        ? 'bg-accent text-white'
                        : 'text-text-muted hover:text-text-primary hover:bg-surface-700'
                      }
                     radius-sm`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* View Toggle */}
              <ViewModeToggle
                modes={[
                  { key: 'cards', icon: <GridIcon size={16} />, label: t('monitor.port.view.cards', 'Cards') },
                  { key: 'list', icon: <ListIcon size={16} />, label: t('monitor.port.view.list', 'List') },
                  { key: 'relationship', icon: <NetworkIcon size={16} />, label: t('monitor.port.view.relationship', 'Relationship graph') }
                ]}
                current={viewMode}
                onChange={(mode) => setViewMode(normalizePortViewMode(mode))}
              />
            </div>

        </>}
      />

      <PublicPortBanner
        ports={ports}
        blocklistEntries={blocklistEntries}
        onReview={() => {
          setFilter('exposed')
          setSearchPort('')
        }}
      />

      <PortModuleTour
        isOpen={isPortTourOpen}
        stepIndex={portTourStep}
        portCount={ports.length}
        targetPort={tourTargetPort}
        securitySummary={portSecuritySummary}
        onStepChange={setPortTourStep}
        onDismiss={dismissPortTour}
        onOpenPopout={openTourPopout}
        onReviewSecurity={reviewTourSecurity}
        onOpenRelationshipGraph={openTourRelationshipGraph}
      />

      {/* Hero Stats */}
      <div className="flex-shrink-0 px-5 py-2 stat-grid port-stat-grid border-b border-surface-700/50 bg-surface-900/50">
        <StatCard
          compact
          testId="port-active-stat"
          icon={<PortIcon size={16} className="text-accent" />}
          label={t('monitor.port.stats.active', 'Active ports')}
          value={scannerPortsReady ? ports.length : t('monitor.port.detail.unavailable', 'Unavailable')}
          color="accent"
          unavailable={!scannerPortsReady}
        />
        <StatCard
          compact
          testId="port-listening-stat"
          icon={<PortIcon size={16} className="text-success" />}
          label={t('monitor.port.stats.listening', 'Listening')}
          value={scannerPortsReady ? portsByState.listening : t('monitor.port.detail.unavailable', 'Unavailable')}
          color="success"
          unavailable={!scannerPortsReady}
        />
        <StatCard
          compact
          testId="port-connected-stat"
          icon={<PortIcon size={16} className="text-info" />}
          label={t('monitor.port.stats.connected', 'Connected')}
          value={scannerPortsReady ? portsByState.established : t('monitor.port.detail.unavailable', 'Unavailable')}
          color="default"
          unavailable={!scannerPortsReady}
        />
        <StatCard
          compact
          testId="port-conflict-stat"
          icon={<AlertIcon size={16} className="text-error" />}
          label={t('monitor.port.stats.conflicts', 'Port conflicts')}
          value={scannerPortsReady ? conflictingPortIdentities.size : t('monitor.port.detail.unavailable', 'Unavailable')}
          color={scannerPortsReady && conflictingPortIdentities.size > 0 ? 'error' : 'default'}
          unavailable={!scannerPortsReady}
        />
      </div>

      {/* Quick Port View */}
      <div className="flex-shrink-0 px-5 py-2 border-b border-surface-700/30 bg-surface-900/30">
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-xs text-text-muted font-medium uppercase tracking-wider">{t('monitor.port.commonPorts', 'Common ports')}:</span>
          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto pb-1 pr-1">
            {COMMON_DEV_PORTS.map((portNum) => {
              const matches = ports.filter(p => p.port === portNum)
              const portInfo = matches[0]
              return (
                <QuickPortIndicator
                  key={portNum}
                  portNum={portNum}
                  processNames={matches.map(match => match.processName)}
                  onSelect={() => {
                    if (matches.length === 1 && portInfo) {
                      handleSelectPort(portInfo)
                      return
                    }
                    if (matches.length > 1) {
                      setSearchPort(String(portNum))
                      setViewMode('cards')
                    }
                  }}
                />
              )
            })}
          </div>
        </div>
      </div>

      {/* Content */}
      {viewMode === 'relationship' ? (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div className="h-full min-h-[24rem] min-w-0">
            <PortRelationshipGraph
              focusTarget={selectedPortTarget}
              onNodeClick={handleGraphNodeClick}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-hidden">
          <div
            ref={portListScrollRef}
            data-testid="port-list-scroll"
            role="region"
            aria-label={t('monitor.port.listScrollAria', 'Port list scroll region')}
            tabIndex={0}
            className="h-full min-h-0 overflow-y-scroll p-5 pr-3 outline-none"
            style={{ scrollbarGutter: 'stable both-edges' }}
          >
            {renderPortCollection()}
          </div>
        </div>
      )}
      {focusedPanelPort && !portDetailDrawerOpen && (
        <RightSlideDetailHost
          label={t('monitor.port.detail.dialogAria', 'Port {{port}} details').replace('{{port}}', String(focusedPanelPort.port))}
          onClose={closeFocusPanel}
          resizeLabel={t('drawer.resize', 'Resize {{slot}} drawer')
            .replace('{{slot}}', t('monitor.port.detail.dialogAria', 'Port {{port}} details').replace('{{port}}', String(focusedPanelPort.port)))}
          testId="port-detail"
        >
          <PortFocusPanel
            key={focusedPortTargetIdentity
              ? createPortDetailTargetKey(focusedPortTargetIdentity)
              : createPortInfoIdentity(focusedPanelPort)}
            port={focusedPanelPort}
            target={focusedPortTargetIdentity}
            targetState={focusedTargetState}
            targetResolution={focusedTargetResolution}
            onRetryTargetResolution={retryDetailTargetResolution}
            basicSnapshotAvailable={focusedBasicSnapshotAvailable}
            onClose={closeFocusPanel}
            getPortFocusData={getPortFocusData}
            getPortDetailIncremental={getPortDetailIncremental}
            cancelPortQuery={cancelPortQuery}
            releasePort={releasePort}
            allPorts={ports}
            lastScanTime={lastScanTime}
            blocklistEntries={blocklistEntries}
            onFocusProcess={(pid, processStartedAt) => {
              navigateMonitorTab('process', {
                detail: { pid, processStartedAt, scope: { kind: 'process', targetId: pid, depth: 2 } }
              })
            }}
            onViewInGraph={() => {
              setViewMode('relationship')
              if (focusedPortTargetIdentity) selectPortTarget(focusedPortTargetIdentity)
            }}
          />
        </RightSlideDetailHost>
      )}
      <ConfirmDialog
        isOpen={pendingPortRelease !== null}
        title={t('monitor.port.release.title', 'Release port')}
        message={t('monitor.port.release.message', 'Release port {{port}}? This will terminate process "{{process}}" (PID: {{pid}}).')
          .replace('{{port}}', String(pendingPortRelease?.port ?? ''))
          .replace('{{process}}', pendingPortRelease?.processName ?? '')
          .replace('{{pid}}', String(pendingPortRelease?.pid ?? ''))}
        confirmText={t('monitor.port.release.confirm', 'Release')}
        variant="danger"
        onConfirm={confirmReleasePort}
        onCancel={() => setPendingPortRelease(null)}
      />
    </div>
  )
}
