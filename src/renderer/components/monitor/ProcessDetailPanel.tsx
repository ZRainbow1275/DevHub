import { memo, useState, useEffect, useCallback, useRef } from 'react'
import { ProcessRelationship, ProcessInfo, PortInfo, ProcessConnectionsResult, ProcessEnvironmentResult, ProcessModulesResult } from '@shared/types-extended'
import { Sparkline } from './Sparkline'
import { formatPID, formatBytes } from '../../utils/formatNumber'
import {
  CloseIcon,
  TreeIcon,
  FolderIcon,
  CopyIcon,
  EyeIcon,
  ProcessIcon,
  PortIcon,
  WindowIcon,
  AlertIcon,
  NetworkIcon,
  CodeIcon,
  PackageIcon,
  SearchIcon
} from '../icons'
import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { AttachedGraphView } from './attached/AttachedGraphView'
import { AttachedFlowView } from './attached/AttachedFlowView'
import { PROCESS_VM_FIELD_LIST } from './process-vm-contract'
import { openProcessInGlobalTopology } from '../../utils/globalTopologyNavigation'
import { useT } from '../../hooks/useT'
import i18n from '../../i18n'
import { ProcessProbeNotice } from './process/ProcessProbeNotice'
import { ProcessEnvironmentVariableRow } from './process/ProcessEnvironmentVariableRow'
import type { PopoutTarget, ProcessRelationshipResult, ProcessShortHistoryResult, ProcessTerminationResult } from '@shared/schemas/r8-runtime'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

function exactProcessTarget(pid: number, processStartedAt?: number): ProcessTarget | null {
  return Number.isSafeInteger(processStartedAt) && Number(processStartedAt) > 0
    ? { kind: 'process', pid, processStartedAt: Number(processStartedAt) }
    : null
}

function terminationErrorText(error: unknown): string {
  return `E_FAILED: ${error instanceof Error ? error.message : String(error)}`
}

// ============ Utility Functions ============

function getResourceColor(percent: number): { text: string; bg: string } {
  if (percent > 80) return { text: 'text-error', bg: 'bg-error' }
  if (percent > 50) return { text: 'text-warning', bg: 'bg-warning' }
  if (percent > 25) return { text: 'text-gold', bg: 'bg-gold' }
  return { text: 'text-accent', bg: 'bg-accent' }
}

function getMemoryResourceColor(percent: number): { text: string; bg: string } {
  if (percent > 80) return { text: 'text-error', bg: 'bg-error' }
  if (percent > 50) return { text: 'text-warning', bg: 'bg-warning' }
  if (percent > 25) return { text: 'text-gold', bg: 'bg-gold' }
  return { text: 'text-info', bg: 'bg-info' }
}

function formatStartTime(timestamp: number, locale: string): string {
  if (!timestamp) return '-'
  const date = new Date(timestamp)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.floor(diffMs / 60000)
  if (diffMin < 1) return String(i18n.t('monitor.process.time.justStarted', { lng: locale }))
  if (diffMin < 60) return String(i18n.t('monitor.process.detail.time.minutesAgo', { lng: locale, count: diffMin }))
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return String(i18n.t('monitor.process.detail.time.hoursAgo', { lng: locale, count: diffHr }))
  const diffDay = Math.floor(diffHr / 24)
  return String(i18n.t('monitor.process.detail.time.daysAgo', { lng: locale, count: diffDay }))
}

const TYPE_LABEL_KEYS = {
  'dev-server': 'monitor.process.types.dev-server',
  'ai-tool': 'monitor.process.types.ai-tool',
  'build': 'monitor.process.types.build',
  'database': 'monitor.process.types.database',
  'other': 'monitor.process.types.other'
} as const

const STATUS_LABEL_KEYS = {
  running: 'monitor.process.status.running',
  idle: 'monitor.process.status.idle',
  waiting: 'monitor.process.status.waiting',
  unknown: 'monitor.process.status.unknown',
} as const

const PRIORITY_LABEL_KEYS: Record<number, string> = {
  4: 'monitor.process.detail.priority.idle',
  6: 'monitor.process.detail.priority.belowNormal',
  8: 'monitor.process.detail.priority.normal',
  10: 'monitor.process.detail.priority.aboveNormal',
  13: 'monitor.process.detail.priority.high',
  24: 'monitor.process.detail.priority.realtime'
}

function translateType(type: string, locale: string): string {
  const key = TYPE_LABEL_KEYS[type as keyof typeof TYPE_LABEL_KEYS]
  return key ? String(i18n.t(key, { lng: locale })) : type
}

function translateStatus(status: string, locale: string): string {
  const key = STATUS_LABEL_KEYS[status as keyof typeof STATUS_LABEL_KEYS]
  return key ? String(i18n.t(key, { lng: locale })) : status
}

function translatePriority(priority: number, locale: string): string {
  const key = PRIORITY_LABEL_KEYS[priority]
  return key ? String(i18n.t(key, { lng: locale })) : String(priority)
}

// ============ Detail Field ============

function DetailField({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="bg-surface-900 px-3 py-2 border-l-2 border-surface-700 radius-sm">
      <span className="text-[10px] text-text-muted uppercase tracking-wider block">{label}</span>
      <span className={`text-sm font-bold text-text-primary ${mono ? 'font-mono' : ''}`}>{value}</span>
    </div>
  )
}

// ============ Compact Process Row ============

function CompactProcessRow({ proc, onClick }: { proc: ProcessInfo; onClick?: () => void }) {
  return (
    <div
      className={`flex items-center justify-between bg-surface-900 px-3 py-1.5 border-l-2 border-surface-600 ${onClick ? 'cursor-pointer hover:bg-surface-800' : ''} radius-sm`}
      onClick={onClick}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="text-xs font-mono text-text-muted bg-surface-800 px-1.5 py-0.5 radius-sm">
          {proc.pid}
        </span>
        <span className="text-xs text-text-primary truncate" title={proc.name}>
          {proc.name}
        </span>
      </div>
      <div className="flex items-center gap-3 text-[10px] flex-shrink-0">
        <span className="font-mono text-text-secondary">{(Number.isFinite(proc.cpu) ? proc.cpu : 0).toFixed(1)}%</span>
        <span className="font-mono text-text-secondary">{proc.memory}MB</span>
      </div>
    </div>
  )
}

// ============ Port Row ============

function PortRow({ port }: { port: PortInfo }) {
  return (
    <div className="flex items-center justify-between bg-surface-900 px-3 py-1.5 border-l-2 border-gold/30 radius-sm">
      <div className="flex items-center gap-2">
        <span className="text-xs font-mono font-bold text-gold">:{port.port}</span>
        <span className="text-[10px] text-text-muted">{port.protocol}</span>
      </div>
      <span className={`text-[10px] px-1.5 py-0.5 ${
        port.state === 'LISTENING' ? 'text-success bg-success/10' :
        port.state === 'ESTABLISHED' ? 'text-info bg-info/10' :
        'text-text-muted bg-surface-800'
      } radius-sm`}>
        {port.state}
      </span>
    </div>
  )
}

// ============ Main ProcessDetailPanel ============

interface ProcessDetailPanelProps {
  pid: number
  /** Optional basic process info from the process list (avoids full re-fetch) */
  basicProcessInfo?: ProcessInfo
  onClose: () => void
  onKillProcess: (target: ProcessTarget) => Promise<ProcessTerminationResult>
  onKillTree: (target: ProcessTarget) => Promise<ProcessTerminationResult>
  fetchRelationship: (target: ProcessTarget) => Promise<ProcessRelationshipResult>
  fetchHistory: (target: ProcessTarget) => Promise<ProcessShortHistoryResult>
  onNavigateToNeuralGraph?: (pid: number) => void
}

interface TabState<T> {
  data: T | null
  loading: boolean
  error: string | null
  loaded: boolean
}

interface ShortHistoryStatus {
  state: 'idle' | 'pending' | 'available' | 'degraded' | 'error'
  reason?: string
}

/** Active tab for multi-tab design */
type DetailTab = 'info' | 'resources' | 'network' | 'env' | 'modules' | 'relations' | 'relation-view'

export const ProcessDetailPanel = memo(function ProcessDetailPanel({
  pid,
  basicProcessInfo,
  onClose,
  onKillProcess,
  onKillTree,
  fetchRelationship,
  fetchHistory,
  onNavigateToNeuralGraph
}: ProcessDetailPanelProps) {
  const { showToast } = useToast()
  const { t, locale } = useT()
  const [relationship, setRelationship] = useState<ProcessRelationship | null>(null)
  const [history, setHistory] = useState<{ cpuHistory: number[]; memoryHistory: number[] } | null>(null)
  const [historyStatus, setHistoryStatus] = useState<ShortHistoryStatus>({ state: 'idle' })
  const historyRevisionRef = useRef(-1)
  const historyRequestRef = useRef(0)
  const [isLoading, setIsLoading] = useState(true)
  const [fetchError, setFetchError] = useState(false)
  const [killConfirmTarget, setKillConfirmTarget] = useState<ProcessTarget | null>(null)
  const [killTreeConfirmTarget, setKillTreeConfirmTarget] = useState<ProcessTarget | null>(null)
  const [activeTab, setActiveTab] = useState<DetailTab>('info')
  // Legacy: keep expandedSection for backward-compatible rendering
  const expandedSection = activeTab

  // Per-tab lazy-loaded data states
  const [networkState, setNetworkState] = useState<TabState<ProcessConnectionsResult>>({ data: null, loading: false, error: null, loaded: false })
  const [envState, setEnvState] = useState<TabState<ProcessEnvironmentResult>>({ data: null, loading: false, error: null, loaded: false })
  const [modulesState, setModulesState] = useState<TabState<ProcessModulesResult>>({ data: null, loading: false, error: null, loaded: false })
  const [envSearch, setEnvSearch] = useState('')
  const processStartedAt = basicProcessInfo?.startTimeReal
  const probeMatchesTarget = useCallback((result: { pid: number; processStartedAt?: number }): boolean => (
    result.pid === pid
    && processStartedAt !== undefined
    && result.processStartedAt === processStartedAt
  ), [pid, processStartedAt])
  const commitHistory = useCallback((result: ProcessShortHistoryResult): void => {
    if (result.target.pid !== pid || result.target.processStartedAt !== processStartedAt) {
      setHistoryStatus({ state: 'error', reason: 'E_STALE: short history target generation mismatch' })
      return
    }
    if (!result.available) {
      setHistoryStatus({ state: 'degraded', reason: result.unavailableReason })
      return
    }
    setHistoryStatus({ state: 'available' })
    if (result.revision <= historyRevisionRef.current) return
    historyRevisionRef.current = result.revision
    setHistory({ cpuHistory: result.cpuHistory, memoryHistory: result.memoryHistory })
  }, [pid, processStartedAt])
  const refreshHistory = useCallback(async (): Promise<void> => {
    const historyTarget = exactProcessTarget(pid, processStartedAt)
    const requestId = ++historyRequestRef.current
    if (!historyTarget) {
      setHistoryStatus({ state: 'error', reason: 'E_STALE: exact process generation is unavailable' })
      return
    }
    setHistoryStatus({ state: 'pending' })
    try {
      const result = await fetchHistory(historyTarget)
      if (requestId === historyRequestRef.current) commitHistory(result)
    } catch (error) {
      if (requestId === historyRequestRef.current) {
        setHistoryStatus({ state: 'error', reason: error instanceof Error ? error.message : String(error) })
      }
    }
  }, [commitHistory, fetchHistory, pid, processStartedAt])

  useEffect(() => {
    setNetworkState({ data: null, loading: false, error: null, loaded: false })
    setEnvState({ data: null, loading: false, error: null, loaded: false })
    setModulesState({ data: null, loading: false, error: null, loaded: false })
    setEnvSearch('')
    setRelationship(null)
    setFetchError(false)
    setHistory(null)
    setHistoryStatus({ state: 'idle' })
    historyRevisionRef.current = -1
    historyRequestRef.current += 1
  }, [pid, processStartedAt])

  useEffect(() => {
    let cancelled = false
    const relationshipTarget = exactProcessTarget(pid, processStartedAt)
    setIsLoading(true)
    setFetchError(false)
    if (!relationshipTarget) {
      setRelationship(null)
      setFetchError(true)
      setIsLoading(false)
      return () => { cancelled = true }
    }
    Promise.all([
      fetchRelationship(relationshipTarget),
      refreshHistory()
    ]).then(([result]) => {
      if (cancelled) return
      if (
        result.target.pid !== relationshipTarget.pid
        || result.target.processStartedAt !== relationshipTarget.processStartedAt
      ) {
        setRelationship(null)
        setFetchError(true)
      } else if (result.available) {
        setRelationship(result.relationship)
      } else {
        setFetchError(true)
      }
      setIsLoading(false)
    }).catch(() => {
      if (cancelled) return
      setFetchError(true)
      setIsLoading(false)
    })
    return () => { cancelled = true }
  }, [pid, processStartedAt, fetchRelationship, refreshHistory])

  // Refresh history periodically
  useEffect(() => {
    if (!exactProcessTarget(pid, processStartedAt)) return
    const interval = setInterval(() => { void refreshHistory() }, 5000)
    return () => clearInterval(interval)
  }, [pid, processStartedAt, refreshHistory])

  // Lazy load network tab data on first visit
  useEffect(() => {
    if (activeTab !== 'network' || networkState.loaded) return
    let cancelled = false
    const target = exactProcessTarget(pid, processStartedAt)
    if (!target) {
      setNetworkState({ data: null, loading: false, error: 'E_STALE: exact process generation is unavailable', loaded: true })
      return
    }
    setNetworkState(s => ({ ...s, loading: true, error: null }))
    const requestId = globalThis.crypto.randomUUID()
    window.devhub.systemProcess.getConnections({ pid: target.pid, processStartedAt: target.processStartedAt, requestId, force: false })
      .then(result => {
        if (cancelled) return
        if (!probeMatchesTarget(result)) {
          setNetworkState({ data: null, loading: false, error: 'E_STALE: process connection generation mismatch', loaded: true })
          return
        }
        setNetworkState({
          data: result,
          loading: false,
          error: null,
          loaded: true
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setNetworkState({ data: null, loading: false, error: err instanceof Error ? err.message : t('monitor.process.detail.fetchFailed'), loaded: true })
      })
    return () => {
      cancelled = true
      void window.devhub.systemProcess.cancelProbe(requestId)
    }
  }, [activeTab, pid, processStartedAt, networkState.loaded, probeMatchesTarget, t])

  // Lazy load environment tab data on first visit
  useEffect(() => {
    if (activeTab !== 'env' || envState.loaded) return
    let cancelled = false
    const target = exactProcessTarget(pid, processStartedAt)
    if (!target) {
      setEnvState({ data: null, loading: false, error: 'E_STALE: exact process generation is unavailable', loaded: true })
      return
    }
    setEnvState(s => ({ ...s, loading: true, error: null }))
    const requestId = globalThis.crypto.randomUUID()
    window.devhub.systemProcess.getEnvironment({ pid: target.pid, processStartedAt: target.processStartedAt, requestId, force: false })
      .then(data => {
        if (cancelled) return
        if (!probeMatchesTarget(data)) {
          setEnvState({ data: null, loading: false, error: 'E_STALE: process environment generation mismatch', loaded: true })
          return
        }
        setEnvState({ data, loading: false, error: null, loaded: true })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setEnvState({ data: null, loading: false, error: err instanceof Error ? err.message : t('monitor.process.detail.fetchFailed'), loaded: true })
      })
    return () => {
      cancelled = true
      void window.devhub.systemProcess.cancelProbe(requestId)
    }
  }, [activeTab, pid, processStartedAt, envState.loaded, probeMatchesTarget, t])

  // Lazy load modules tab data on first visit
  useEffect(() => {
    if (activeTab !== 'modules' || modulesState.loaded) return
    let cancelled = false
    const target = exactProcessTarget(pid, processStartedAt)
    if (!target) {
      setModulesState({ data: null, loading: false, error: 'E_STALE: exact process generation is unavailable', loaded: true })
      return
    }
    setModulesState(s => ({ ...s, loading: true, error: null }))
    const requestId = globalThis.crypto.randomUUID()
    window.devhub.systemProcess.getModules({ pid: target.pid, processStartedAt: target.processStartedAt, requestId, force: false })
      .then(data => {
        if (cancelled) return
        if (!probeMatchesTarget(data)) {
          setModulesState({ data: null, loading: false, error: 'E_STALE: process modules generation mismatch', loaded: true })
          return
        }
        setModulesState({ data, loading: false, error: null, loaded: true })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setModulesState({ data: null, loading: false, error: err instanceof Error ? err.message : t('monitor.process.detail.fetchFailed'), loaded: true })
      })
    return () => {
      cancelled = true
      void window.devhub.systemProcess.cancelProbe(requestId)
    }
  }, [activeTab, pid, processStartedAt, modulesState.loaded, probeMatchesTarget, t])

  const handleCopyCommand = useCallback(async () => {
    const cmd = relationship?.self?.commandLine || basicProcessInfo?.command
    if (cmd) {
      await navigator.clipboard.writeText(cmd)
      showToast('success', t('monitor.process.actions.commandCopied'))
    }
  }, [relationship, basicProcessInfo, showToast, t])

  const handleOpenDir = useCallback(() => {
    const dir = relationship?.self?.workingDir || basicProcessInfo?.workingDir
    if (dir) {
      window.devhub.shell.openPath(dir)
    } else {
      showToast('warning', t('monitor.process.actions.directoryUnavailable'))
    }
  }, [relationship, basicProcessInfo, showToast, t])

  const openInGlobalTopology = useCallback(() => {
    openProcessInGlobalTopology(pid)
  }, [pid])

  const openAttachedTopology = useCallback(() => {
    setActiveTab('relation-view')
  }, [])

  const handleKill = useCallback(async () => {
    const confirmedTarget = killConfirmTarget
    setKillConfirmTarget(null)
    const liveTarget = exactProcessTarget(pid, processStartedAt)
    if (
      !confirmedTarget
      || !liveTarget
      || confirmedTarget.pid !== liveTarget.pid
      || confirmedTarget.processStartedAt !== liveTarget.processStartedAt
    ) {
      showToast('error', t('monitor.process.detail.probe.state.unavailable'))
      return
    }
    try {
      const result = await onKillProcess(confirmedTarget)
      if (result.success) {
        showToast('success', t('monitor.process.detail.terminated'))
        onClose()
      } else {
        showToast('error', `${result.code}: ${result.reason}`)
      }
    } catch (error) {
      showToast('error', terminationErrorText(error))
    }
  }, [killConfirmTarget, pid, processStartedAt, onKillProcess, showToast, onClose, t])

  const handleKillTree = useCallback(async () => {
    const confirmedTarget = killTreeConfirmTarget
    setKillTreeConfirmTarget(null)
    const liveTarget = exactProcessTarget(pid, processStartedAt)
    if (
      !confirmedTarget
      || !liveTarget
      || confirmedTarget.pid !== liveTarget.pid
      || confirmedTarget.processStartedAt !== liveTarget.processStartedAt
    ) {
      showToast('error', t('monitor.process.detail.probe.state.unavailable'))
      return
    }
    try {
      const result = await onKillTree(confirmedTarget)
      if (result.success) {
        showToast('success', t('monitor.process.detail.treeTerminated'))
        onClose()
      } else {
        showToast('error', `${result.code}: ${result.reason}`)
      }
    } catch (error) {
      showToast('error', terminationErrorText(error))
    }
  }, [killTreeConfirmTarget, pid, processStartedAt, onKillTree, showToast, onClose, t])

  if (isLoading) {
    return (
      <div
        data-vm-surface="detail-panel"
        data-vm-pid={pid}
        data-vm-fields={PROCESS_VM_FIELD_LIST}
        aria-busy="true"
        className="relative bg-surface-800 border-2 border-surface-600 border-l-3 border-l-accent overflow-hidden animate-fade-in radius-md"
      >
        <div className="flex items-center justify-center py-12">
          <LoadingSpinner size="sm" className="mr-2" />
          <span className="text-text-muted text-sm">{t('monitor.process.detail.loading')}</span>
        </div>
      </div>
    )
  }

  // If no relationship data but we have basic process info, show partial view
  if (!relationship && !basicProcessInfo) {
    return (
      <div className="relative bg-surface-800 border-2 border-surface-600 border-l-3 border-l-error overflow-hidden animate-fade-in radius-md">
        <div className="flex items-center justify-center py-8 gap-2">
          <AlertIcon size={16} className="text-error" />
          <span className="text-text-muted text-sm">
            {String(i18n.t('monitor.process.detail.unavailable', { lng: locale, pid }))}
          </span>
          <button onClick={onClose} className="btn-icon-sm text-text-muted hover:text-text-primary ml-4">
            <CloseIcon size={14} />
          </button>
        </div>
      </div>
    )
  }

  // Build self from relationship or from basicProcessInfo fallback
  const self = relationship ? relationship.self : (() => {
    const bp = basicProcessInfo!
    return {
      pid: bp.pid,
      name: bp.name,
      command: bp.command,
      port: bp.port,
      cpu: bp.cpu,
      memory: bp.memory,
      status: bp.status,
      startTime: bp.startTime,
      type: bp.type,
      workingDir: bp.workingDir,
      projectId: bp.projectId,
      ppid: 0,
      parentName: undefined,
      childPids: [] as number[],
      siblingPids: [] as number[],
      threadCount: 0,
      handleCount: 0,
      ports: bp.port ? [bp.port] : [] as number[],
      relatedWindowHwnds: [] as number[],
      cpuHistory: [] as number[],
      memoryHistory: [] as number[],
      commandLine: bp.command || '',
      userName: undefined,
      priority: undefined
    }
  })()
  const cpuColor = getResourceColor(self.cpu)
  const memPercent = self.memory > 0 ? Math.min((self.memory / 1024) * 100, 100) : 0
  const memColor = getMemoryResourceColor(memPercent)

  const isPartialData = !relationship && !!basicProcessInfo

  return (
    <>
      <div
        data-vm-surface="detail-panel"
        data-vm-pid={self.pid}
        data-vm-fields={PROCESS_VM_FIELD_LIST}
        aria-busy={networkState.loading || envState.loading || modulesState.loading}
        className="relative bg-surface-800 border-2 border-surface-600 border-l-3 border-l-accent overflow-hidden animate-fade-in radius-md"
      >
        {/* Diagonal decoration */}
        <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-surface-700 relative z-10">
          <div className="flex items-center gap-3">
            <ProcessIcon size={16} className="text-accent" />
            <h4 data-vm-field="name" data-vm-status="ok" data-vm-source="ProcessDetail" className="text-sm font-bold text-text-primary uppercase tracking-wider" style={{ fontFamily: 'var(--font-display)' }}>
              {self.name}
            </h4>
            <span data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessDetail" className="text-xs text-text-muted font-mono bg-surface-700 px-2 py-0.5 radius-sm">
              PID: {formatPID(self.pid)}
            </span>
            {self.parentName && (
              <span className="text-[10px] text-text-muted">
                &larr; {self.parentName} ({self.ppid})
              </span>
            )}
            <button
              type="button"
              data-testid="process-attached-topology-button"
              data-graph-entry="process-detail-attached-topology"
              data-graph-kind="attached"
              title={t('monitor.process.detail.viewRelationsTitle')}
              onClick={openAttachedTopology}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <TreeIcon size={12} />
              {t('monitor.process.detail.viewRelations')}
            </button>
            <button
              type="button"
              data-testid="process-global-topology-button"
              data-graph-entry="process-detail-global-topology"
              data-graph-kind="global"
              title={t('monitor.process.detail.openGlobalTopology')}
              onClick={openInGlobalTopology}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <NetworkIcon size={12} />
              {t('monitor.process.detail.globalTopology')}
            </button>
          </div>
          <button onClick={onClose} className="btn-icon-sm text-text-muted hover:text-text-primary">
            <CloseIcon size={14} />
          </button>
        </div>

        {/* Partial data warning */}
        {isPartialData && (
          <div className="flex items-center gap-2 px-4 py-2 bg-warning/10 border-b border-warning/20 relative z-10">
            <AlertIcon size={12} className="text-warning flex-shrink-0" />
            <span className="text-[10px] text-warning">{t('monitor.process.detail.partialData')}</span>
          </div>
        )}
        {fetchError && !isPartialData && (
          <div className="flex items-center gap-2 px-4 py-2 bg-warning/10 border-b border-warning/20 relative z-10">
            <AlertIcon size={12} className="text-warning flex-shrink-0" />
            <span className="text-[10px] text-warning">{t('monitor.process.detail.fetchTimeout')}</span>
          </div>
        )}

        {/* Tab navigation */}
        <div className="flex items-center gap-0 px-4 pt-2 border-b border-surface-700 relative z-10 overflow-x-auto">
          {([
            { key: 'info' as DetailTab, label: t('monitor.process.detail.tabs.info') },
            { key: 'resources' as DetailTab, label: t('monitor.process.detail.tabs.resources') },
            { key: 'network' as DetailTab, label: t('monitor.process.detail.tabs.network') },
            { key: 'env' as DetailTab, label: t('monitor.process.detail.tabs.env') },
            { key: 'modules' as DetailTab, label: t('monitor.process.detail.tabs.modules') },
            { key: 'relations' as DetailTab, label: t('monitor.process.detail.tabs.relations') },
            { key: 'relation-view' as DetailTab, label: t('monitor.process.detail.tabs.relationView') },
          ]).map(tab => (
            <button
              key={tab.key}
              data-graph-entry={tab.key === 'relation-view' ? 'process-detail-tab' : undefined}
              data-graph-kind={tab.key === 'relation-view' ? 'attached' : undefined}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold border-b-2 content-tab-transition whitespace-nowrap ${
                activeTab === tab.key
                  ? 'text-accent border-accent'
                  : 'text-text-muted border-transparent hover:text-text-secondary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="p-4 space-y-3 relative z-10 max-h-[500px] overflow-y-auto">
          {/* Basic Info Grid */}
          <SectionHeader title={t('monitor.process.detail.sections.basic')} icon={<EyeIcon size={14} />} isOpen={expandedSection === 'info'} onToggle={() => setActiveTab('info')} />
          {expandedSection === 'info' && (
            <div className="space-y-2 content-switch-enter">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <span data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label="PID" value={formatPID(self.pid)} mono /></span>
                <DetailField label="PPID" value={self.ppid > 0 ? formatPID(self.ppid) : '-'} mono />
                <span data-vm-field="status" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.columns.status')} value={translateStatus(self.status, locale)} /></span>
                <span data-vm-field="type" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.columns.type')} value={translateType(self.type, locale)} /></span>
                <span data-vm-field="startTime" data-vm-status="ok" data-vm-source="ProcessDetail"><DetailField label={t('monitor.process.detail.startTime')} value={formatStartTime(self.startTime, locale)} /></span>
                {self.userName && <DetailField label={t('monitor.process.columns.user')} value={self.userName} />}
                {self.priority !== undefined && (
                  <DetailField label={t('monitor.process.columns.priority')} value={translatePriority(self.priority, locale)} />
                )}
                <DetailField label={t('monitor.process.detail.threadCount')} value={`${self.threadCount}`} mono />
                <DetailField label={t('monitor.process.detail.handleCount')} value={`${self.handleCount}`} mono />
              </div>

              {/* Command Line */}
              {self.commandLine && (
                <div data-vm-field="command" data-vm-status="ok" data-vm-source="ProcessDetail" className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                  <span className="text-[10px] text-text-muted uppercase tracking-wider block mb-1">{t('monitor.process.detail.fullCommand')}</span>
                  <p className="text-xs text-text-secondary font-mono break-all">$ {self.commandLine}</p>
                </div>
              )}

              {/* Working Directory */}
              {self.workingDir && (
                <div className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                  <span className="text-[10px] text-text-muted uppercase tracking-wider block mb-1">{t('monitor.process.detail.workingDirectory')}</span>
                  <p className="text-xs text-text-secondary font-mono break-all">{self.workingDir}</p>
                </div>
              )}
            </div>
          )}

          {/* Resource Monitoring */}
          <SectionHeader title={t('monitor.process.detail.sections.resources')} icon={<ProcessIcon size={14} />} isOpen={expandedSection === 'resources'} onToggle={() => setActiveTab('resources')} />
          {expandedSection === 'resources' && (
            <div className="space-y-2 content-switch-enter">
              {historyStatus.state !== 'idle' && historyStatus.state !== 'available' && (
                <div
                  data-testid="process-short-history-status"
                  data-state={historyStatus.state}
                  data-reason={historyStatus.reason}
                  role="status"
                  className="flex items-center gap-2 border-l-2 border-warning bg-warning/10 px-3 py-2 text-[10px] text-warning"
                >
                  <span>
                    {historyStatus.state === 'pending'
                      ? t('monitor.process.detail.loading')
                      : t('statusbar.history.unavailable')}
                  </span>
                  {historyStatus.reason && (
                    <span className="min-w-0 truncate font-mono" title={historyStatus.reason}>
                      {historyStatus.reason}
                    </span>
                  )}
                  {historyStatus.state !== 'pending' && (
                    <button
                      type="button"
                      className="btn-secondary ml-auto px-2 py-1 text-[10px]"
                      onClick={() => { void refreshHistory() }}
                    >
                      {t('initialization.retry')}
                    </button>
                  )}
                </div>
              )}
              {/* CPU */}
              <div data-vm-field="cpu" data-vm-status="ok" data-vm-source="ProcessDetail" className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.cpuUsage')}</span>
                  <div className="flex items-center gap-2">
                    {history && history.cpuHistory.length > 1 && (
                      <Sparkline
                        data={history.cpuHistory}
                        width={80}
                        height={16}
                        color="var(--accent)"
                        threshold={80}
                      />
                    )}
                    <span className={`font-mono font-bold text-sm ${cpuColor.text}`}>{self.cpu.toFixed(1)}%</span>
                  </div>
                </div>
                <div className="h-2 bg-surface-800 radius-sm">
                  <div
                    className={`h-full transition-all duration-500 ${cpuColor.bg}`}
                    style={{ width: `${Math.min(self.cpu, 100)}%`, borderRadius: '1px' }}
                  />
                </div>
              </div>

              {/* Memory */}
              <div data-vm-field="memory" data-vm-status="ok" data-vm-source="ProcessDetail" className="bg-surface-900 px-3 py-2 border-l-2 border-surface-600 radius-sm">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.memoryUsage')}</span>
                  <div className="flex items-center gap-2">
                    {history && history.memoryHistory.length > 1 && (
                      <Sparkline
                        data={history.memoryHistory}
                        width={80}
                        height={16}
                        color="var(--info)"
                      />
                    )}
                    <span className={`font-mono font-bold text-sm ${memColor.text}`}>{formatBytes(self.memory)}</span>
                  </div>
                </div>
                <div className="h-2 bg-surface-800 radius-sm">
                  <div
                    className={`h-full transition-all duration-500 ${memColor.bg}`}
                    style={{ width: `${memPercent}%`, borderRadius: '1px' }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Network Tab */}
          {expandedSection === 'network' && (
            <div className="space-y-2 content-switch-enter">
              <div className="flex items-center gap-1 mb-2">
                <NetworkIcon size={12} className="text-info" />
                <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.networkConnections')}</span>
              </div>
              {networkState.loading && (
                <div className="flex items-center justify-center py-6 gap-2">
                  <LoadingSpinner size="sm" />
                  <span className="text-xs text-text-muted">{t('monitor.process.detail.loadingNetwork')}</span>
                </div>
              )}
              {(networkState.loaded || networkState.error) && (
                <ProcessProbeNotice
                  loading={networkState.loading}
                  result={networkState.data}
                  error={networkState.error}
                  onRetry={() => setNetworkState({ data: networkState.data, loading: false, error: null, loaded: false })}
                />
              )}
              {networkState.loaded && !networkState.error && networkState.data?.available && (
                networkState.data.connections.length > 0 ? (
                  <div className="space-y-1">
                    {networkState.data.connections.map((conn, i) => (
                      <div key={i} className="bg-surface-900 px-3 py-2 border-l-2 border-info/30 radius-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-mono text-text-primary">
                            {conn.localAddress}:{conn.localPort}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 bg-info/10 text-info radius-sm">{conn.protocol}</span>
                        </div>
                        {conn.remoteAddress && conn.remotePort > 0 && (
                          <div className="text-[10px] text-text-muted font-mono mt-0.5">
                            → {conn.remoteAddress}:{conn.remotePort}
                          </div>
                        )}
                        <div className="text-[10px] text-text-muted mt-0.5">{conn.state}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10px] text-text-muted py-4 text-center">{t('monitor.process.detail.noNetwork')}</div>
                )
              )}
            </div>
          )}

          {/* Environment Tab */}
          {expandedSection === 'env' && (
            <div className="space-y-2 content-switch-enter">
              <div className="flex items-center gap-2 mb-2">
                <CodeIcon size={12} className="text-gold" />
                <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.environment')}</span>
                <div className="ml-auto flex items-center gap-1 bg-surface-900 px-2 py-1 radius-sm">
                  <SearchIcon size={10} className="text-text-muted" />
                  <input
                    type="text"
                    value={envSearch}
                    onChange={e => setEnvSearch(e.target.value)}
                    placeholder={t('monitor.process.detail.search')}
                    className="bg-transparent text-[10px] text-text-primary outline-none w-24"
                  />
                </div>
              </div>
              {envState.loading && (
                <div className="flex items-center justify-center py-6 gap-2">
                  <LoadingSpinner size="sm" />
                  <span className="text-xs text-text-muted">{t('monitor.process.detail.loadingEnvironment')}</span>
                </div>
              )}
              {(envState.loaded || envState.error) && (
                <ProcessProbeNotice
                  loading={envState.loading}
                  result={envState.data}
                  error={envState.error}
                  onRetry={() => setEnvState({ data: envState.data, loading: false, error: null, loaded: false })}
                />
              )}
              {envState.loaded && !envState.error && envState.data?.available && (
                <>
                  <div className="space-y-1 max-h-[240px] overflow-y-auto">
                    {Object.entries(envState.data.variables)
                      .filter(([k, v]) => !envSearch || k.toLowerCase().includes(envSearch.toLowerCase()) || v.toLowerCase().includes(envSearch.toLowerCase()))
                      .map(([key, value]) => (
                        <ProcessEnvironmentVariableRow key={key} name={key} value={value} />
                      ))}
                    {Object.keys(envState.data.variables).length === 0 && (
                      <div className="text-[10px] text-text-muted py-4 text-center">{t('monitor.process.detail.noEnvironment')}</div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Modules Tab */}
          {expandedSection === 'modules' && (
            <div className="space-y-2 content-switch-enter">
              <div className="flex items-center gap-1 mb-2">
                <PackageIcon size={12} className="text-steel" />
                <span className="text-[10px] text-text-muted uppercase tracking-wider">{t('monitor.process.detail.loadedModules')}</span>
              </div>
              {modulesState.loading && (
                <div className="flex items-center justify-center py-6 gap-2">
                  <LoadingSpinner size="sm" />
                  <span className="text-xs text-text-muted">{t('monitor.process.detail.loadingModules')}</span>
                </div>
              )}
              {(modulesState.loaded || modulesState.error) && (
                <ProcessProbeNotice
                  loading={modulesState.loading}
                  result={modulesState.data}
                  error={modulesState.error}
                  onRetry={() => setModulesState({ data: modulesState.data, loading: false, error: null, loaded: false })}
                />
              )}
              {modulesState.loaded && !modulesState.error && modulesState.data?.available && (
                <>
                  <div className="space-y-1 max-h-[240px] overflow-y-auto">
                    {modulesState.data.modules.map((mod, i) => (
                      <div key={i} className="bg-surface-900 px-3 py-1.5 border-l-2 border-surface-600 radius-sm">
                        <div className="flex items-center justify-between">
                          <div className="text-[10px] text-text-primary font-mono truncate">{mod.name}</div>
                          {mod.sizeKB > 0 && <div className="text-[10px] text-text-muted ml-2 flex-shrink-0">{mod.sizeKB} KB</div>}
                        </div>
                        {mod.path && <div className="text-[10px] text-text-muted font-mono truncate">{mod.path}</div>}
                      </div>
                    ))}
                    {modulesState.data.modules.length === 0 && (
                      <div className="text-[10px] text-text-muted py-4 text-center">{t('monitor.process.detail.noModules')}</div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Relationships */}
          <SectionHeader
            title={String(i18n.t('monitor.process.detail.relationshipSummary', {
              lng: locale,
              ports: relationship?.relatedPorts?.length ?? 0,
              children: relationship?.children?.length ?? 0,
              windows: relationship?.relatedWindows?.length ?? 0,
            }))}
            icon={<TreeIcon size={14} />}
            isOpen={expandedSection === 'relations'}
            onToggle={() => setActiveTab('relations')}
          />
          {expandedSection === 'relations' && (
            <div className="space-y-2 content-switch-enter">
              {isPartialData && (
                <div className="bg-surface-900 px-3 py-2 border-l-2 border-warning/50 radius-sm">
                  <span className="text-[10px] text-warning">{t('monitor.process.detail.relationshipUnavailable')}</span>
                </div>
              )}

              {/* Ports */}
              {(self.ports?.length ?? 0) > 0 && (
                <div data-vm-field="port" data-vm-status="ok" data-vm-source="ProcessDetail">
                  <div className="flex items-center gap-1 mb-1">
                    <PortIcon size={12} className="text-gold" />
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      {String(i18n.t('monitor.process.detail.boundPorts', { lng: locale, count: self.ports.length }))}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {(relationship?.relatedPorts ?? []).filter(p => p.pid === pid).map(port => (
                      <PortRow key={`${port.port}-${port.state}`} port={port} />
                    ))}
                  </div>
                </div>
              )}

              {/* Children */}
              {(relationship?.children?.length ?? 0) > 0 && (
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <TreeIcon size={12} className="text-accent" />
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      {String(i18n.t('monitor.process.detail.children', { lng: locale, count: relationship!.children.length }))}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {relationship!.children.map(child => (
                      <CompactProcessRow key={child.pid} proc={child} />
                    ))}
                  </div>
                </div>
              )}

              {/* Ancestors */}
              {(relationship?.ancestors?.length ?? 0) > 0 && (
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <TreeIcon size={12} className="text-info" />
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      {String(i18n.t('monitor.process.detail.ancestors', { lng: locale, count: relationship!.ancestors.length }))}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {relationship!.ancestors.map(anc => (
                      <CompactProcessRow key={anc.pid} proc={anc} />
                    ))}
                  </div>
                </div>
              )}

              {/* Siblings */}
              {(relationship?.siblings?.length ?? 0) > 0 && (
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <ProcessIcon size={12} className="text-steel" />
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      {String(i18n.t('monitor.process.detail.siblings', { lng: locale, count: relationship!.siblings.length }))}
                    </span>
                  </div>
                  <div className="space-y-1 max-h-[120px] overflow-y-auto">
                    {relationship!.siblings.slice(0, 10).map(sib => (
                      <CompactProcessRow key={sib.pid} proc={sib} />
                    ))}
                    {relationship!.siblings.length > 10 && (
                      <span className="text-[10px] text-text-muted px-3">
                        {String(i18n.t('monitor.process.detail.more', { lng: locale, count: relationship!.siblings.length - 10 }))}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Windows */}
              {(relationship?.relatedWindows?.length ?? 0) > 0 && (
                <div>
                  <div className="flex items-center gap-1 mb-1">
                    <WindowIcon size={12} className="text-success" />
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      {String(i18n.t('monitor.process.detail.relatedWindows', { lng: locale, count: relationship!.relatedWindows.length }))}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {relationship!.relatedWindows.map(win => (
                      <div key={win.hwnd} className="flex items-center justify-between bg-surface-900 px-3 py-1.5 border-l-2 border-success/30 radius-sm">
                        <span className="text-xs text-text-primary truncate">{win.title || win.className}</span>
                        <span className="text-[10px] font-mono text-text-muted">{win.processName}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Attached Relationship Graph */}
          {expandedSection === 'relation-view' && (
            <div className="space-y-3">
              <AttachedGraphView key={`process-graph-${pid}`} scope={{ kind: 'process', targetId: pid, depth: 2 }} minHeight={360} />
              <AttachedFlowView key={`process-flow-${pid}`} scope={{ kind: 'process', targetId: pid, depth: 2 }} />
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center gap-2 pt-2 border-t border-surface-700">
            <button
              onClick={() => setKillConfirmTarget(exactProcessTarget(pid, processStartedAt))}
              className="btn-danger flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <CloseIcon size={12} />
              {t('monitor.process.detail.actions.terminate')}
            </button>
            {(relationship?.children?.length ?? 0) > 0 && (
              <button
                onClick={() => setKillTreeConfirmTarget(exactProcessTarget(pid, processStartedAt))}
                className="btn-danger flex items-center gap-1.5 text-xs px-3 py-1.5"
              >
                <TreeIcon size={12} />
                {t('monitor.process.detail.actions.terminateTree')}
              </button>
            )}
            <button
              onClick={handleOpenDir}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
              disabled={!self.workingDir}
            >
              <FolderIcon size={12} />
              {t('monitor.process.actions.openDirectory')}
            </button>
            <button
              onClick={handleCopyCommand}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
              disabled={!self.commandLine}
            >
              <CopyIcon size={12} />
              {t('monitor.process.actions.copyCommand')}
            </button>
            {onNavigateToNeuralGraph && (
              <button
                data-graph-entry="process-detail-action"
                data-graph-kind="neural"
                onClick={() => onNavigateToNeuralGraph(pid)}
                className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
              >
                <TreeIcon size={12} />
                {t('monitor.process.actions.graph')}
              </button>
            )}
            <button
              data-testid="process-global-topology-action-button"
              data-graph-entry="process-detail-global-topology-action"
              data-graph-kind="global"
              onClick={openInGlobalTopology}
              className="btn-secondary flex items-center gap-1.5 text-xs px-3 py-1.5"
            >
              <NetworkIcon size={12} />
              {t('monitor.process.detail.actions.globalTopology')}
            </button>
          </div>
        </div>
      </div>

      {/* Kill Confirm Dialogs */}
      <ConfirmDialog
        isOpen={killConfirmTarget !== null}
        title={t('monitor.process.terminateDialog.title')}
        message={String(i18n.t('monitor.process.terminateDialog.message', {
          lng: locale,
          name: self.name,
          pid: self.pid,
        }))}
        confirmText={t('monitor.process.terminateDialog.confirm')}
        variant="danger"
        onConfirm={handleKill}
        onCancel={() => setKillConfirmTarget(null)}
      />
      <ConfirmDialog
        isOpen={killTreeConfirmTarget !== null}
        title={t('monitor.process.detail.terminateTreeDialog.title')}
        message={String(i18n.t('monitor.process.detail.terminateTreeDialog.message', {
          lng: locale,
          name: self.name,
          count: relationship?.children?.length ?? 0,
        }))}
        confirmText={t('monitor.process.detail.terminateTreeDialog.confirm')}
        variant="danger"
        onConfirm={handleKillTree}
        onCancel={() => setKillTreeConfirmTarget(null)}
      />
    </>
  )
})

// ============ Section Header ============

function SectionHeader({ title, icon, isOpen, onToggle }: { title: string; icon: React.ReactNode; isOpen: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      className="w-full flex items-center gap-2 py-1.5 text-left hover:bg-surface-700/30 transition-colors"
    >
      <span className={`transform transition-transform duration-200 ${isOpen ? 'rotate-90' : 'rotate-0'}`}>
        {icon}
      </span>
      <span className="text-[10px] text-text-muted uppercase tracking-wider font-bold">{title}</span>
    </button>
  )
}
