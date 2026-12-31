import React, { useEffect, memo, useState, useCallback, useMemo, useRef, useId } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import type { DetachableViewProps } from '../popout/detachable-registry'
import { useSystemProcesses } from '../../hooks/useSystemProcesses'
import { useProcessSettings } from '../../hooks/useProcessSettings'
import { useVisibleRowDeepLoad } from '../../hooks/useVisibleRowDeepLoad'
import { useT } from '../../hooks/useT'
import i18n from '../../i18n'
import type { TranslationKey } from '../../i18n/keys'
import { PROCESS_COLUMN_VALUES, type ProcessColumn, type ProcessGroupBy } from '@shared/types'
import type { SystemMetricsDegraded } from '@shared/schemas/system-monitor'
import { ProcessInfo, ProcessGroup, SortColumn } from '@shared/types-extended'
import {
  PROCESS_BATCH_LIMITS,
  processBatchInjectTextArgsSchema,
  processBatchTagArgsSchema
} from '@shared/schemas/r8-runtime'
import type {
  ProcessBatchAction,
  ProcessBatchProgress as ProcessBatchProgressState,
  ProcessBatchRequest,
  ProcessHistory,
  PopoutTarget,
  ProcessShortHistoryResult,
  ProcessTag,
  ProcessTagColor,
  ProcessViewMode
} from '@shared/schemas/r8-runtime'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

function processTargetKey(target: ProcessTarget): string {
  return `${target.pid}:${target.processStartedAt}`
}
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ContextMenu } from '../ui/ContextMenu'
import { useToast } from '../ui/Toast'
import { ViewModeToggle } from '../ui/ViewModeToggle'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { LastScanTime } from '../ui/LastScanTime'
import { isInsidePanelPopout, navigateMonitorTab } from '../../utils/navigateMonitorTab'
import { processTargetFor, resolveProcessDetailNavigation } from '../../utils/processDetailNavigation'
import { createExactWindowTargetResolutionRequest } from '../../utils/windowExactTarget'
import { ProcessFilterBar, SortIndicator } from './ProcessFilterBar'
import { ProcessDetailDrawer } from './ProcessDetailDrawer'
import { MonitorPageHeader } from './MonitorPageHeader'
import { ProcessCardErrorBoundary } from './ProcessCardErrorBoundary'
import { ProcessModuleTour, PROCESS_MODULE_TOUR_STORAGE_KEY } from './process/ProcessModuleTour'
import { ProcessModuleHelp } from './process/ProcessModuleHelp'
import { getProcessModuleNewBadgeState, PROCESS_MODULE_NEW_BADGE_WINDOW_DAYS } from './process/processModuleRelease'
import { Sparkline } from './Sparkline'
import { TruncatedText } from '../ui/TruncatedText'
import { PROCESS_VM_FIELD_LIST } from './process-vm-contract'
import { ProcessTreeView } from './process/ProcessTreeView'
import { ProcessTreemapView } from './process/ProcessTreemapView'
import { ProcessScanModeToggle } from './ProcessScanModeToggle'
import { SystemMetricsHeader } from './SystemMetricsHeader'
import { useScanModeStore } from '../../stores/scanModeStore'
import { useProcessStore } from '../../stores/processStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { ProcessBatchProgress } from './process/ProcessBatchProgress'
import { ProcessBatchToolbar } from './process/ProcessBatchToolbar'
import { ProcessBatchTagDialog } from './process/ProcessBatchTagDialog'
import { ProcessTagBadge } from './process/ProcessTagBadge'
import { ProcessTagEditor } from './process/ProcessTagEditor'
import { ProcessSparkline } from './process/ProcessSparkline'
import { CardEdgeGraphBadge } from './CardEdgeGraphBadge'
import { Icon } from '../icon/Icon'
import {
  buildProcessBatchConfirmMessage,
  createProcessBatchRequest,
  getBlockedSystemKillPids,
  requiresProcessBatchConfirmation,
  runSequentialProcessBatch,
  summarizeProcessBatchProgress
} from './process/processBatchModel'
import { useProcessSelection, type ProcessSelectionGesture } from '../../hooks/useProcessSelection'
import { processIdentityForProcess, useProcessTagRegistry } from '../../hooks/useProcessTag'
import { useProcessHistory24h, type ProcessHistoryLoadStatus } from '../../hooks/useProcessHistory'
import { useGlobalShortcuts } from '../../hooks/useGlobalShortcuts'
import {
  applyProcessVisibility,
  buildConfiguredProcessGroups,
  processDensityStyle,
  processListColumnKeys,
  processListGridTemplate,
  processListMinWidth,
} from './process/processViewPreferences'
import {
  ProcessIcon,
  GearIcon,
  LightningIcon,
  RefreshIcon,
  CloseIcon,
  AlertIcon,
  ChevronDownIcon,
  GridIcon,
  ListIcon,
  GroupIcon,
  EyeIcon,
  FolderIcon,
  CopyIcon,
  TreeIcon,
  LayoutIcon,
  TagIcon,
  WindowIcon
} from '../icons'

const PROCESS_BATCH_ACTION_I18N_KEYS: Record<ProcessBatchAction, TranslationKey> = {
  kill: 'monitor.process.batch.actions.kill',
  focus: 'monitor.process.batch.actions.focus',
  'inject-text': 'monitor.process.batch.actions.inject-text',
  tag: 'monitor.process.batch.actions.tag',
  'add-watchdog': 'monitor.process.batch.actions.add-watchdog',
  'export-diag': 'monitor.process.batch.actions.export-diag'
}

// ============ Utility Functions ============

function getResourceColor(percent: number): { text: string; bg: string } {
  if (percent > 80) return { text: 'text-error', bg: 'bg-error' }
  if (percent > 50) return { text: 'text-warning', bg: 'bg-warning' }
  if (percent > 25) return { text: 'text-gold', bg: 'bg-gold' }
  return { text: 'text-accent', bg: 'bg-accent' }
}

export function runProcessBatchViaIpc(
  request: ProcessBatchRequest,
  onProgress: (progress: ProcessBatchProgressState) => void
): Promise<ProcessBatchProgressState> {
  return new Promise((resolve, reject) => {
    let jobId: string | null = null
    let settled = false
    let unsubscribe: (() => void) | null = null
    let timeout: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (unsubscribe) {
        unsubscribe()
        unsubscribe = null
      }
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
    }

    const acceptProgress = (progress: ProcessBatchProgressState) => {
      if (!jobId || progress.jobId !== jobId || settled) return
      onProgress(progress)
      if (progress.state === 'completed' || progress.state === 'cancelled') {
        settled = true
        cleanup()
        resolve(progress)
      }
    }

    timeout = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('E_TIMEOUT: process batch did not finish within 120 seconds'))
    }, 120_000)

    unsubscribe = window.devhub.systemProcess.onBatchProgress((progress) => {
      acceptProgress(progress)
    })

    window.devhub.systemProcess.batchOp(request)
      .then(async response => {
        jobId = response.jobId
        // The executor can publish its first (or even terminal) event before Electron resolves the
        // start invoke. Re-read the owner-bound job snapshot after learning jobId so that event cannot
        // be lost and leave a detached Process BrowserWindow stuck without visible progress.
        const progress = await window.devhub.systemProcess.batchStatus(jobId)
        acceptProgress(progress)
      })
      .catch((error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error instanceof Error ? error : new Error('process batch IPC failed'))
      })
  })
}

export async function executeExactProcessWindowAction(
  pid: number,
  request: ProcessBatchRequest
): Promise<unknown> {
  if (request.action !== 'focus' && request.action !== 'inject-text') {
    return { success: false, error: 'E_VALIDATION:exact Window action is required' }
  }
  const processTarget = request.targets?.find(target => target.pid === pid)
  if (!processTarget) return { success: false, error: 'E_STALE:exact process generation is missing' }

  const scanResult = await window.devhub.windowManager.scan(false)
  if (!scanResult.success) {
    return { success: false, error: scanResult.error ?? 'E_NOT_READY:window scan is unavailable' }
  }
  const targetWindows = scanResult.data?.filter(windowInfo => windowInfo.pid === pid && windowInfo.isVisible) ?? []
  if (targetWindows.length === 0) return { skipped: true, reason: 'no visible window for pid' }
  if (targetWindows.length > 1) {
    return { success: false, error: 'E_AMBIGUOUS:multiple visible windows match the selected process' }
  }
  const targetWindow = targetWindows[0]!

  const requestId = crypto.randomUUID()
  const resolutionRequest = createExactWindowTargetResolutionRequest(targetWindow, requestId)
  if (!resolutionRequest) return { success: false, error: 'E_NOT_READY:window exact lease is unavailable' }
  const resolution = await window.devhub.windowManager.resolveTarget(
    resolutionRequest
  )
  if (resolution.requestId !== requestId || resolution.status !== 'resolved') {
    return { success: false, error: 'E_STALE:window target could not be resolved' }
  }
  if (resolution.target.ownerProcessStartedAt !== processTarget.processStartedAt) {
    return { success: false, error: `E_STALE:process generation changed before window ${request.action}` }
  }

  if (request.action === 'inject-text') {
    const { text } = processBatchInjectTextArgsSchema.parse(request.args)
    if (!request.confirmedBy) return { success: false, error: 'E_VALIDATION:confirmedBy is required for exact text injection' }
    return window.devhub.windowManager.executeExact({
      target: resolution.target,
      operation: 'send-text',
      text,
      confirmedBy: request.confirmedBy
    })
  }

  return window.devhub.windowManager.executeExact({
    target: resolution.target,
    operation: 'focus',
    confirmedBy: request.confirmedBy ?? 'process-batch-window-focus'
  })
}

type ProcessToast = ReturnType<typeof useToast>['showToast']

async function openProcessBrowserPopout(input: { process: ProcessInfo; showToast: ProcessToast }) {
  try {
    const processStartedAt = input.process.startTimeReal
    if (!Number.isSafeInteger(processStartedAt) || (processStartedAt ?? 0) <= 0) {
      throw new Error('E_UNRESOLVED:process generation is unavailable')
    }
    await window.devhub.r8.popout.create({
      surface: 'process-detail',
      targetId: `pid:${input.process.pid}`,
      target: {
        kind: 'process',
        pid: input.process.pid,
        processStartedAt
      },
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: `Process ${input.process.name} (${input.process.pid})`
    })
    input.showToast('success', String(i18n.t('monitor.process.actions.popoutOpened')))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    input.showToast('error', String(i18n.t('monitor.process.actions.popoutFailed', { message })))
  }
}

function getMemoryResourceColor(percent: number): { text: string; bg: string } {
  if (percent > 80) return { text: 'text-error', bg: 'bg-error' }
  if (percent > 50) return { text: 'text-warning', bg: 'bg-warning' }
  if (percent > 25) return { text: 'text-gold', bg: 'bg-gold' }
  return { text: 'text-info', bg: 'bg-info' }
}

function calcMemoryPercent(memory: number, maxMemory: number): number {
  if (maxMemory <= 0) return 0
  return Math.min((memory / maxMemory) * 100, 100)
}

function formatStartTime(timestamp: number): string {
  if (!timestamp) return '-'
  const date = new Date(timestamp)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.floor(diffMs / 60000)
  if (diffMin < 1) return String(i18n.t('monitor.process.time.justStarted'))
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d`
}

// source: 02-spec §3.4/§6/§7 — deep-field / per-proc-rate list cells. A genuinely absent value renders
// "不可用" (the same UNAVAILABLE convention as ProcessDetailDrawer), NEVER a fabricated 0. A real 0
// (counter present, value 0) IS rendered, distinguished from undefined.
const ALL_PROCESS_COLUMNS: ReadonlySet<ProcessColumn> = new Set(PROCESS_COLUMN_VALUES)

function unavailableText(): string {
  return String(i18n.t('monitor.process.common.unavailable'))
}

/** Render a numeric deep field (threads/handles/priority), "不可用" when genuinely absent. */
function formatCountField(value: number | undefined): string {
  return value !== undefined ? String(value) : unavailableText()
}

/** Render a string deep field (user), "不可用" when absent or empty. */
function formatStringField(value: string | undefined): string {
  return value !== undefined && value.length > 0 ? value : unavailableText()
}

/** Render a B/s rate (disk/network) as a compact rate string, "不可用" when absent. */
function formatRateField(value: number | undefined): string {
  if (value === undefined) return unavailableText()
  if (value < 1024) return `${value} B/s`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB/s`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB/s`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB/s`
}

/** Combined disk read+write rate; undefined when neither read nor write rate is available. */
function combinedDiskRate(process: ProcessInfo): number | undefined {
  if (process.diskReadRate === undefined && process.diskWriteRate === undefined) return undefined
  return (process.diskReadRate ?? 0) + (process.diskWriteRate ?? 0)
}

/** Render a GPU utilization percent (0-100), "不可用" when absent. */
function formatGpuField(value: number | undefined): string {
  return value !== undefined ? `${value.toFixed(0)}%` : unavailableText()
}

/** Render the real start time (epoch ms) relative-ago, "不可用" when absent. */
function formatRealStartTime(value: number | undefined): string {
  if (value === undefined || value <= 0) return unavailableText()
  return formatStartTime(value)
}

function isInteractiveProcessSurfaceTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest('button, a, input, textarea, select, [role="button"]'))
}

function isProcessMultiSelectGesture(gesture: ProcessSelectionGesture): boolean {
  return Boolean(gesture.ctrlKey || gesture.metaKey || gesture.shiftKey)
}

function getProcessParentLabel(process: ProcessInfo): string {
  const parentPid = typeof process.ppid === 'number' && Number.isFinite(process.ppid) ? Math.trunc(process.ppid) : 0
  if (parentPid <= 0) return String(i18n.t('monitor.process.parent.none'))
  if (typeof process.parentName === 'string' && process.parentName.length > 0) {
    return String(i18n.t('monitor.process.parent.named', { name: process.parentName, pid: parentPid }))
  }
  return String(i18n.t('monitor.labels.ppid', { defaultValue: 'PPID: {{pid}}', pid: parentPid }))
}

// Process type icon config
const TYPE_ICONS: Record<string, { icon: React.ReactNode; borderColor: string }> = {
  'dev-server': {
    icon: <LightningIcon size={20} className="text-accent" />,
    borderColor: 'border-accent'
  },
  'ai-tool': {
    icon: <GearIcon size={20} className="text-steel" />,
    borderColor: 'border-steel'
  },
  'build': {
    icon: <ProcessIcon size={20} className="text-gold" />,
    borderColor: 'border-gold'
  },
  'database': {
    icon: <ProcessIcon size={20} className="text-info" />,
    borderColor: 'border-info'
  },
  'other': {
    icon: <GearIcon size={20} className="text-text-muted" />,
    borderColor: 'border-surface-500'
  }
}

// ============ Sortable Table Header ============

interface SortableHeaderProps {
  column: SortColumn
  label: string
  className?: string
  sortConfigs: import('@shared/types-extended').SortConfig[]
  onSort: (column: SortColumn, append: boolean) => void
  /** Optional lucide/tabler icon token (R7-NO-EMOJI) shown before the label. */
  iconToken?: string
  /** Optional data-testid (e.g. col-header-threads) so e2e/vitest can target the header. */
  testId?: string
  /** Honest unavailability marker (02-spec §3.3/§5.4 degraded family) — dims the header + adds title. */
  degraded?: boolean
}

// source: 02-spec §3.4/§6 — reflect the active sort direction for this column on the header element so
// e2e (`col-header-threads` -> data-sort=asc|desc) and assistive tech can read it.
function activeSortDirection(
  column: SortColumn,
  sortConfigs: import('@shared/types-extended').SortConfig[]
): 'asc' | 'desc' | undefined {
  return sortConfigs.find(config => config.column === column)?.direction
}

const SortableHeader = memo(function SortableHeader({ column, label, className = '', sortConfigs, onSort, iconToken, testId, degraded = false }: SortableHeaderProps) {
  const { t } = useT()
  const direction = activeSortDirection(column, sortConfigs)
  return (
    <button
      data-testid={testId}
      data-process-column={column}
      data-sort={direction ?? undefined}
      data-degraded={degraded ? 'true' : undefined}
      className={`flex items-center gap-0.5 text-[10px] uppercase tracking-wider transition-colors select-none ${degraded ? 'text-text-muted/60' : 'text-text-muted hover:text-text-primary'} ${className}`}
      onClick={(e) => onSort(column, e.shiftKey)}
      title={degraded
        ? t('monitor.process.degradedSortHint').replace('{{label}}', label)
        : t('monitor.process.sortHint')}
    >
      {iconToken && <Icon token={iconToken} size={11} className="opacity-80" />}
      {label}
      <SortIndicator column={column} sortConfigs={sortConfigs} />
    </button>
  )
})

// ============ Process Card (Card View with Sparklines) ============

interface ProcessCardProps {
  process: ProcessInfo
  index: number
  maxMemory: number
  cpuHistory?: number[]
  memoryHistory?: number[]
  processTag?: ProcessTag
  history24h?: ProcessHistory
  shortHistoryStatus?: ProcessHistoryLoadStatus
  history24hStatus?: ProcessHistoryLoadStatus
  visibleColumns?: ReadonlySet<ProcessColumn>
  onKill: (target: ProcessTarget) => void
  onShowDetail: (pid: number) => void
  onShowTree: (pid: number) => void
  onEditTag: (process: ProcessInfo) => void
  onRetryHistory?: () => void
  showOperationMenu?: boolean
}

interface BatchTagUndoItem {
  pid: number
  process: Pick<ProcessInfo, 'name' | 'workingDir'>
  previousTag?: ProcessTag
}

interface BatchTagUndoState {
  label: string
  expiresAt: number
  items: BatchTagUndoItem[]
}

interface PendingProcessBatchConfirm {
  request: ProcessBatchRequest
  tagUndoSnapshot: BatchTagUndoItem[]
  tagUndoLabel?: string
}

export const ProcessCard = memo(function ProcessCard({ process, index, maxMemory, cpuHistory, memoryHistory, processTag, history24h, shortHistoryStatus, history24hStatus, onKill, onShowDetail, onShowTree, onEditTag, onRetryHistory, showOperationMenu = false }: ProcessCardProps) {
  const [pendingKillTarget, setPendingKillTarget] = useState<ProcessTarget | null>(null)
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [commandExpanded, setCommandExpanded] = useState(false)
  const { locale, t } = useT()
  const { showToast } = useToast()

  // Defensive: safely access process fields with fallbacks
  const pName = process?.name ?? 'Unknown'
  const pPid = process?.pid ?? 0
  const cpuAvailable = process.measurementAvailability?.cpu === true && Number.isFinite(process.cpu) && process.cpu >= 0
  const memoryAvailable = process.measurementAvailability?.memory === true && Number.isFinite(process.memory) && process.memory >= 0
  const pCpu = cpuAvailable ? process.cpu : 0
  const pMemory = memoryAvailable ? process.memory : 0
  const pStatus = process?.status ?? 'running'
  const pType = process?.type ?? 'other'
  const pCommand = process?.command ?? ''
  const pPort = process?.port
  const pWorkingDir = process?.workingDir
  const pStartTime = process?.startTime ?? 0
  const pParentLabel = getProcessParentLabel(process)
  const historyStatus = [shortHistoryStatus, history24hStatus].find(status => status?.state === 'error')
    ?? [shortHistoryStatus, history24hStatus].find(status => status?.state === 'degraded')
    ?? [shortHistoryStatus, history24hStatus].find(status => status?.state === 'pending')

  const typeConfig = TYPE_ICONS[pType] || TYPE_ICONS['other']

  const statusConfig = {
    running: { color: 'bg-success', text: t('monitor.process.status.running'), textColor: 'text-success' },
    idle: { color: 'bg-warning', text: t('monitor.process.status.idle'), textColor: 'text-warning' },
    waiting: { color: 'bg-surface-400', text: t('monitor.process.status.waiting'), textColor: 'text-text-muted' },
    unknown: { color: 'bg-surface-400', text: t('monitor.process.status.unknown'), textColor: 'text-text-muted' }
  }[pStatus] ?? { color: 'bg-surface-400', text: pStatus || 'unknown', textColor: 'text-text-muted' }

  const cpuColor = getResourceColor(pCpu)
  const memPercent = calcMemoryPercent(pMemory, maxMemory)
  const memColor = getMemoryResourceColor(memPercent)

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    setContextMenuPos({ x: e.clientX, y: e.clientY })
  }

  useEffect(() => {
    if (!showOperationMenu) return
    setContextMenuPos({ x: 320, y: 180 })
  }, [showOperationMenu])

  const handleCopyCommand = async () => {
    if (pCommand) {
      await navigator.clipboard.writeText(pCommand)
      showToast('success', t('monitor.process.actions.commandCopied'))
    }
  }

  const handleCopyPid = async () => {
    await navigator.clipboard.writeText(String(pPid))
    showToast('success', t('monitor.process.actions.pidCopied'))
  }

  const handleOpenDir = () => {
    if (pWorkingDir) {
      window.devhub.shell.openPath(pWorkingDir)
    } else {
      showToast('warning', t('monitor.process.actions.directoryUnavailable'))
    }
  }

  const handleOpenProcessPopout = () => openProcessBrowserPopout({ process, showToast })
  const openKillConfirm = () => setPendingKillTarget(processTargetFor(process))
  const confirmKill = () => {
    const pending = pendingKillTarget
    const current = processTargetFor(process)
    setPendingKillTarget(null)
    if (!pending || !current || processTargetKey(pending) !== processTargetKey(current)) return
    onKill(pending)
  }

  const contextMenuItems = [
    { label: t('monitor.process.actions.details'), icon: <EyeIcon size={16} />, onClick: () => onShowDetail(pPid) },
    { label: t('monitor.process.actions.popout'), icon: <WindowIcon size={16} />, onClick: () => { void handleOpenProcessPopout() } },
    { label: t('monitor.process.actions.openDirectory'), icon: <FolderIcon size={16} />, onClick: handleOpenDir, disabled: !pWorkingDir },
    { label: t('monitor.process.actions.copyPid'), icon: <CopyIcon size={16} />, onClick: handleCopyPid },
    { label: t('monitor.process.actions.copyCommand'), icon: <CopyIcon size={16} />, onClick: handleCopyCommand, disabled: !pCommand },
    { label: t('monitor.process.actions.tree'), icon: <TreeIcon size={16} />, onClick: () => onShowTree(pPid) },
    { label: processTag ? t('monitor.process.actions.editTag') : t('monitor.process.actions.addTag'), icon: <TagIcon size={16} />, onClick: () => onEditTag(process) },
    { label: '', onClick: () => {}, divider: true },
    { label: t('monitor.process.actions.terminate'), icon: <CloseIcon size={16} />, onClick: openKillConfirm, danger: true }
  ]

  const openProcessCardGraph = () => {
    navigateMonitorTab('process', {
      detail: { pid: pPid, processStartedAt: process.startTimeReal, scope: { kind: 'process', targetId: pPid, depth: 2 } }
    })
  }

  const handleCardDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isInteractiveProcessSurfaceTarget(event.target)) return
    event.preventDefault()
    onShowDetail(pPid)
  }

  return (
    <>
      <div
        data-testid={`process-card-${pPid}`}
        data-detail-entry="process-card-double-click"
        data-vm-surface="card"
        data-vm-pid={pPid}
        data-vm-fields={PROCESS_VM_FIELD_LIST}
        className="monitor-card group relative overflow-hidden animate-card-stagger cursor-pointer"
        style={{ animationDelay: `${Math.min(index, 20) * 50}ms` }}
        onContextMenu={handleContextMenu}
        onDoubleClick={handleCardDoubleClick}
        title={t('monitor.process.actions.doubleClickDetails')}
      >
        <div className="absolute inset-0 deco-diagonal opacity-10 pointer-events-none" />
        <CardEdgeGraphBadge
          testId={`process-card-graph-badge-${pPid}`}
          graphEntry="process-card-attached-topology"
          scopeKind="process"
          targetId={pPid}
          ariaLabel={String(i18n.t('monitor.process.actions.graphAria', { lng: locale, pid: pPid }))}
          onClick={openProcessCardGraph}
        />

        {pStatus === 'running' && (
          <div className="absolute top-3 right-12">
            <span className="status-dot status-dot-running" />
          </div>
        )}

        <div className="relative z-10">
          {/* Header */}
          <div className="flex items-start gap-3 mb-3">
            <div
              data-vm-field="type"
              data-vm-status="ok"
              data-vm-source="ProcessInfo"
              className={`w-9 h-9 bg-surface-800 flex items-center justify-center border-l-3 ${typeConfig.borderColor} radius-sm`}
            >
              {typeConfig.icon}
            </div>
            <div className="flex-1 min-w-0">
              <span data-vm-field="name" data-vm-status="ok" data-vm-source="ProcessInfo">
                <TruncatedText text={pName} className="text-sm font-bold text-text-primary" />
              </span>
              <div className="flex items-center gap-2 mt-0.5">
                <span data-vm-field="status" data-vm-status="ok" data-vm-source="ProcessInfo" className={`status-badge ${pStatus === 'running' ? 'status-badge-running' : ''}`}>
                  <span className={`w-1.5 h-1.5 ${statusConfig.color} radius-sm`} />
                  {statusConfig.text}
                </span>
                <span data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessInfo" className="text-[10px] text-text-muted font-mono">PID: {pPid}</span>
                <span data-vm-field="ppid" data-vm-status={process.ppid ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className="text-[10px] text-text-muted font-mono">{pParentLabel}</span>
                <ProcessTagBadge compact onClick={() => onEditTag(process)} showEmpty tag={processTag} />
              </div>
            </div>
          </div>

          {/* Ports (multi-port display) */}
          <div className="flex items-center gap-1.5 mb-3 flex-wrap">
            {pPort ? (
              <span data-vm-field="port" data-vm-status="ok" data-vm-source="ProcessInfo" className="text-xs font-bold font-mono bg-gold/10 text-gold px-2 py-0.5 border-l-2 border-gold radius-sm">
                :{pPort}
              </span>
            ) : (
              <span data-vm-field="port" data-vm-status="data_missing" data-vm-source="ProcessInfo" className="text-xs text-text-muted font-mono px-2 py-0.5 bg-surface-900 radius-sm">
                {t('monitor.process.noPort')}
              </span>
            )}
            <span data-vm-field="startTime" data-vm-status="ok" data-vm-source="ProcessInfo" className="text-[10px] text-text-muted">{formatStartTime(pStartTime)}</span>
          </div>

          {/* Command Line Summary (expandable) */}
          <div
            data-vm-field="command"
            data-vm-status={pCommand ? 'ok' : 'data_missing'}
            data-vm-source="ProcessInfo"
            className="mb-2"
          >
            {pCommand ? (
              <button
                onClick={() => setCommandExpanded(!commandExpanded)}
                className="w-full text-left"
              >
                {commandExpanded ? (
                  <p className="text-[10px] font-mono text-text-muted bg-surface-900 px-2 py-1 hover:bg-surface-800 transition-colors break-all radius-sm">
                    $ {pCommand}
                  </p>
                ) : (
                  <div className="bg-surface-900 px-2 py-1 hover:bg-surface-800 transition-colors radius-sm">
                    <TruncatedText text={`$ ${pCommand}`} className="text-[10px] font-mono text-text-muted" />
                  </div>
                )}
              </button>
            ) : (
              <span className="sr-only">{t('monitor.process.noCommand')}</span>
            )}
          </div>

          {/* CPU/Memory with Sparklines */}
          <div className="space-y-2 mb-3">
            {historyStatus && historyStatus.state !== 'available' && historyStatus.state !== 'idle' && (
              <div
                data-testid={`process-card-history-status-${pPid}`}
                data-state={historyStatus.state}
                data-reason={historyStatus.reason}
                role="status"
                className="flex items-center gap-2 border-l-2 border-warning bg-warning/10 px-2 py-1 text-[10px] text-warning"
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
                {historyStatus.state !== 'pending' && onRetryHistory && (
                  <button type="button" className="ml-auto underline" onClick={onRetryHistory}>
                    {t('initialization.retry')}
                  </button>
                )}
              </div>
            )}
            <div>
              <div className="flex items-center justify-between text-[10px] mb-1">
                <span className="text-text-muted uppercase tracking-wider">CPU</span>
                <div className="flex items-center gap-2">
                  {cpuHistory && cpuHistory.length > 1 && (
                    <Sparkline data={cpuHistory} width={60} height={14} color="var(--accent)" threshold={80} />
                  )}
                  <span data-vm-field="cpu" data-vm-status={cpuAvailable ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`font-mono font-bold ${cpuColor.text}`}>{cpuAvailable ? pCpu.toFixed(1) + '%' : t('monitor.process.common.unavailable')}</span>
                </div>
              </div>
              <div className="h-1.5 bg-surface-800 radius-sm">
                <div
                  className={`h-full transition-all duration-500 ${cpuColor.bg}`}
                  style={{ width: `${Math.min(pCpu, 100)}%`, borderRadius: '1px' }}
                />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between text-[10px] mb-1">
                <span className="text-text-muted uppercase tracking-wider">{t('monitor.process.metrics.memory')}</span>
                <div className="flex items-center gap-2">
                  {memoryHistory && memoryHistory.length > 1 && (
                    <Sparkline data={memoryHistory} width={60} height={14} color="var(--info)" />
                  )}
                  <span data-vm-field="memory" data-vm-status={memoryAvailable ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`font-mono font-bold ${memColor.text}`}>{memoryAvailable ? pMemory + 'MB' : t('monitor.process.common.unavailable')}</span>
                </div>
              </div>
              <div className="h-1.5 bg-surface-800 radius-sm">
                <div
                  className={`h-full transition-all duration-500 ${memColor.bg}`}
                  style={{ width: `${memPercent}%`, borderRadius: '1px' }}
                />
              </div>
            </div>
          </div>

          <div className="mb-3 flex items-center justify-between border-t border-surface-800 pt-2 text-[10px]">
            <span className="text-text-muted uppercase tracking-wider">24h CPU</span>
            <ProcessSparkline history={history24h} metric="cpu" width={92} />
          </div>

          {/* Quick Actions -- always visible */}
          <div className="flex items-center gap-1.5 pt-2 border-t border-surface-700">
            <button
              onClick={openKillConfirm}
              className="btn-icon-sm text-error/60 hover:text-error hover:bg-error/20 transition-all"
              title={t('monitor.process.actions.terminate')}
            >
              <CloseIcon size={14} />
            </button>
            <button
              onClick={handleOpenDir}
              className="btn-icon-sm text-text-muted hover:text-text-primary hover:bg-surface-700 transition-all"
              title={t('monitor.process.actions.openDirectory')}
              disabled={!pWorkingDir}
            >
              <FolderIcon size={14} />
            </button>
            <button
              onClick={handleCopyCommand}
              className="btn-icon-sm text-text-muted hover:text-text-primary hover:bg-surface-700 transition-all"
              title={t('monitor.process.actions.copyCommand')}
              disabled={!pCommand}
            >
              <CopyIcon size={14} />
            </button>
            <button
              onClick={() => onShowDetail(pPid)}
              className="btn-icon-sm text-text-muted hover:text-accent hover:bg-accent/10 transition-all"
              title={t('monitor.process.actions.details')}
            >
              <EyeIcon size={14} />
            </button>
            <button
              onClick={() => onShowTree(pPid)}
              className="btn-icon-sm text-text-muted hover:text-accent hover:bg-accent/10 transition-all"
              title={t('monitor.process.actions.graph')}
            >
              <TreeIcon size={14} />
            </button>
          </div>
        </div>
      </div>

      <ContextMenu items={contextMenuItems} position={contextMenuPos} onClose={() => setContextMenuPos(null)} />
      <ConfirmDialog
        isOpen={pendingKillTarget !== null}
        title={t('monitor.process.terminateDialog.title')}
        message={String(i18n.t('monitor.process.terminateDialog.message', { lng: locale, name: pName, pid: pPid }))}
        confirmText={t('monitor.process.terminateDialog.confirm')}
        variant="danger"
        onConfirm={confirmKill}
        onCancel={() => setPendingKillTarget(null)}
      />
    </>
  )
})

// ============ Process Item (List View - used in virtual list) ============

interface ProcessItemProps {
  process: ProcessInfo
  maxMemory: number
  isSelected: boolean
  processTag?: ProcessTag
  history24h?: ProcessHistory
  visibleColumns?: ReadonlySet<ProcessColumn>
  onSelect: (event: React.MouseEvent<HTMLDivElement>) => void
  onKill: (target: ProcessTarget) => void
  onShowDetail: (pid: number) => void
  onShowTree: (pid: number) => void
  onEditTag: (process: ProcessInfo) => void
}

export const ProcessItem = memo(function ProcessItem({ process, maxMemory, isSelected, processTag, history24h, visibleColumns = ALL_PROCESS_COLUMNS, onSelect, onKill, onShowDetail, onShowTree, onEditTag }: ProcessItemProps) {
  const [pendingKillTarget, setPendingKillTarget] = useState<ProcessTarget | null>(null)
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null)
  const { locale, t } = useT()
  const { showToast } = useToast()
  const unavailable = t('monitor.process.common.unavailable')

  // Defensive: safely access process fields with fallbacks
  const pName = process?.name ?? 'Unknown'
  const pPid = process?.pid ?? 0
  const cpuAvailable = process.measurementAvailability?.cpu === true && Number.isFinite(process.cpu) && process.cpu >= 0
  const memoryAvailable = process.measurementAvailability?.memory === true && Number.isFinite(process.memory) && process.memory >= 0
  const pCpu = cpuAvailable ? process.cpu : 0
  const pMemory = memoryAvailable ? process.memory : 0
  const pStatus = process?.status ?? 'running'
  const pType = process?.type ?? 'other'
  const pCommand = process?.command ?? ''
  const pPort = process?.port
  const pWorkingDir = process?.workingDir
  const pStartTime = process?.startTime ?? 0
  const pParentLabel = getProcessParentLabel(process)
  const orderedVisibleColumns = useMemo(
    () => PROCESS_COLUMN_VALUES.filter(column => visibleColumns.has(column)),
    [visibleColumns]
  )
  const gridTemplateColumns = processListGridTemplate(orderedVisibleColumns)
  const processColumnKeys = processListColumnKeys(orderedVisibleColumns).join(' ')

  // source: 02-spec §3.4/§6/§7 — deep-field / per-proc-rate cells. Absent -> "不可用" (never a fake 0).
  const pThreadsText = formatCountField(process?.threadCount)
  const pHandlesText = formatCountField(process?.handleCount)
  const pPriorityText = formatCountField(process?.priority)
  const pUserText = formatStringField(process?.userName)
  const pStartTimeRealText = formatRealStartTime(process?.startTimeReal)
  const pDiskText = formatRateField(combinedDiskRate(process))
  const pNetworkText = formatRateField(process?.netRate)
  const pGpuText = formatGpuField(process?.gpuPercent)

  const typeConfig = TYPE_ICONS[pType] || TYPE_ICONS['other']
  const statusColor = {
    running: 'bg-success',
    idle: 'bg-warning',
    waiting: 'bg-surface-500',
    unknown: 'bg-surface-400'
  }[pStatus] ?? 'bg-surface-400'
  const cpuColor = getResourceColor(pCpu)
  const memPercent = calcMemoryPercent(pMemory, maxMemory)
  const memColor = getMemoryResourceColor(memPercent)

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenuPos({ x: e.clientX, y: e.clientY })
  }

  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
    onSelect(event)
    if (isProcessMultiSelectGesture(event) || isInteractiveProcessSurfaceTarget(event.target)) return
    onShowDetail(pPid)
  }

  const handleCopyCommand = async () => {
    if (pCommand) {
      await navigator.clipboard.writeText(pCommand)
      showToast('success', t('monitor.process.actions.commandCopied'))
    }
  }

  const handleCopyPid = async () => {
    await navigator.clipboard.writeText(String(pPid))
    showToast('success', t('monitor.process.actions.pidCopied'))
  }

  const handleOpenDir = () => {
    if (pWorkingDir) {
      window.devhub.shell.openPath(pWorkingDir)
    } else {
      showToast('warning', t('monitor.process.actions.directoryUnavailable'))
    }
  }

  const handleOpenProcessPopout = () => openProcessBrowserPopout({ process, showToast })
  const openKillConfirm = () => setPendingKillTarget(processTargetFor(process))
  const confirmKill = () => {
    const pending = pendingKillTarget
    const current = processTargetFor(process)
    setPendingKillTarget(null)
    if (!pending || !current || processTargetKey(pending) !== processTargetKey(current)) return
    onKill(pending)
  }

  const contextMenuItems = [
    { label: t('monitor.process.actions.details'), icon: <EyeIcon size={16} />, onClick: () => onShowDetail(pPid) },
    { label: t('monitor.process.actions.popout'), icon: <WindowIcon size={16} />, onClick: () => { void handleOpenProcessPopout() } },
    { label: t('monitor.process.actions.openDirectory'), icon: <FolderIcon size={16} />, onClick: handleOpenDir, disabled: !pWorkingDir },
    { label: t('monitor.process.actions.copyPid'), icon: <CopyIcon size={16} />, onClick: handleCopyPid },
    { label: t('monitor.process.actions.copyCommand'), icon: <CopyIcon size={16} />, onClick: handleCopyCommand, disabled: !pCommand },
    { label: t('monitor.process.actions.tree'), icon: <TreeIcon size={16} />, onClick: () => onShowTree(pPid) },
    { label: processTag ? t('monitor.process.actions.editTag') : t('monitor.process.actions.addTag'), icon: <TagIcon size={16} />, onClick: () => onEditTag(process) },
    { label: '', onClick: () => {}, divider: true },
    { label: t('monitor.process.actions.terminate'), icon: <CloseIcon size={16} />, onClick: openKillConfirm, danger: true }
  ]

  return (
    <>
      <div
        data-testid={`process-row-${pPid}`}
        data-detail-entry="process-row-click-drawer"
        data-vm-surface="list"
        data-vm-pid={pPid}
        data-vm-fields={PROCESS_VM_FIELD_LIST}
        data-process-columns={processColumnKeys}
        onClick={handleRowClick}
        onContextMenu={handleContextMenu}
        className={`
          group grid items-center gap-3 px-4 cursor-pointer transition-all duration-200
          border-l-3 bg-surface-800 radius-sm min-w-full
          ${isSelected
            ? 'border-accent bg-accent/10'
            : 'border-transparent hover:border-surface-500 hover:bg-surface-700'
          }
        `}
        style={{ gridTemplateColumns, minHeight: 'var(--process-row-height, 40px)', paddingBlock: 'var(--process-row-padding, 8px)' }}
      >
        {/* Status + Type Icon */}
        <div data-process-column="icon" data-vm-field="type" data-vm-status="ok" data-vm-source="ProcessInfo" className="relative min-w-0">
          <span data-vm-field="status" data-vm-status="ok" data-vm-source="ProcessInfo" className={`absolute -top-0.5 -right-0.5 w-2 h-2 ${statusColor} ${pStatus === 'running' ? 'status-dot-running' : ''} radius-sm`} />
          <div className={`w-6 h-6 bg-surface-700 flex items-center justify-center border-l-2 ${typeConfig.borderColor} radius-sm`}>
            {React.cloneElement(typeConfig.icon as React.ReactElement, { size: 14 })}
          </div>
        </div>

        {/* Name */}
        <span data-process-column="name" data-vm-field="name" data-vm-status="ok" data-vm-source="ProcessInfo" className="min-w-0">
          <TruncatedText text={pName} className="text-xs font-bold text-text-primary" maxWidth="180px" />
        </span>

        {visibleColumns.has('tag') && (
          <span data-process-column="tag" className="min-w-0">
            <ProcessTagBadge compact onClick={() => onEditTag(process)} showEmpty tag={processTag} />
          </span>
        )}

        {/* PID */}
        {visibleColumns.has('pid') && (
          <span data-process-column="pid" data-vm-field="pid" data-vm-status="ok" data-vm-source="ProcessInfo" className="min-w-0 text-[10px] text-text-muted font-mono">{pPid}</span>
        )}

        {/* Parent */}
        {visibleColumns.has('parent') && (
          <span data-process-column="parent" data-vm-field="ppid" data-vm-status={process.ppid ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className="min-w-0 text-[10px] text-text-muted font-mono">
            <TruncatedText text={pParentLabel} maxWidth="120px" />
          </span>
        )}

        {/* Port */}
        {visibleColumns.has('port') && (
          <span data-process-column="port" data-vm-field="port" data-vm-status={pPort ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pPort ? 'text-gold font-bold' : 'text-text-muted'}`}>
            {pPort ? `:${pPort}` : '-'}
          </span>
        )}

        {/* CPU */}
        {visibleColumns.has('cpu') && (
          <div data-process-column="cpu" className="flex min-w-0 items-center gap-1">
            <div className="w-[30px] h-1 bg-surface-700 radius-sm">
              <div className={`h-full ${cpuColor.bg}`} style={{ width: `${Math.min(pCpu, 100)}%`, borderRadius: '1px' }} />
            </div>
            <span data-vm-field="cpu" data-vm-status={cpuAvailable ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`text-[10px] font-mono font-bold ${cpuColor.text}`}>{cpuAvailable ? pCpu.toFixed(1) + '%' : t('monitor.process.common.unavailable')}</span>
          </div>
        )}

        {/* Memory */}
        {visibleColumns.has('memory') && (
          <div data-process-column="memory" className="flex min-w-0 items-center gap-1">
            <div className="w-[30px] h-1 bg-surface-700 radius-sm">
              <div className={`h-full ${memColor.bg}`} style={{ width: `${memPercent}%`, borderRadius: '1px' }} />
            </div>
            <span data-vm-field="memory" data-vm-status={memoryAvailable ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`text-[10px] font-mono font-bold ${memColor.text}`}>{memoryAvailable ? pMemory + 'MB' : t('monitor.process.common.unavailable')}</span>
          </div>
        )}

        {/* Start Time */}
        {visibleColumns.has('startTime') && (
          <span data-process-column="startTime" data-vm-field="startTime" data-vm-status="ok" data-vm-source="ProcessInfo" className="min-w-0 text-[10px] text-text-muted">{formatStartTime(pStartTime)}</span>
        )}

        {/* source: 02-spec §3.4/§6/§7 — deep-field + per-proc-rate cells. Absent -> "不可用" (灰字),
            NEVER a fabricated 0. A genuine 0 (e.g. gpu 0%) still renders. */}
        {/* Threads */}
        {visibleColumns.has('threads') && <span data-process-column="threads" data-vm-field="threads" data-vm-status={process?.threadCount !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pThreadsText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pThreadsText}</span>}
        {/* Handles */}
        {visibleColumns.has('handles') && <span data-process-column="handles" data-vm-field="handles" data-vm-status={process?.handleCount !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pHandlesText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pHandlesText}</span>}
        {/* Priority */}
        {visibleColumns.has('priority') && <span data-process-column="priority" data-vm-field="priority" data-vm-status={process?.priority !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pPriorityText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pPriorityText}</span>}
        {/* User */}
        {visibleColumns.has('user') && (
          <span data-process-column="user" data-vm-field="user" data-vm-status={process?.userName ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] ${pUserText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>
            <TruncatedText text={pUserText} maxWidth="120px" />
          </span>
        )}
        {/* Real Start Time */}
        {visibleColumns.has('startTimeReal') && <span data-process-column="startTimeReal" data-vm-field="startTimeReal" data-vm-status={process?.startTimeReal !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] ${pStartTimeRealText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pStartTimeRealText}</span>}
        {/* Disk (read+write rate) */}
        {visibleColumns.has('disk') && <span data-process-column="disk" data-vm-field="disk" data-vm-status={combinedDiskRate(process) !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pDiskText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pDiskText}</span>}
        {/* Network rate */}
        {visibleColumns.has('network') && <span data-process-column="network" data-vm-field="network" data-vm-status={process?.netRate !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pNetworkText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pNetworkText}</span>}
        {/* GPU */}
        {visibleColumns.has('gpu') && <span data-process-column="gpu" data-vm-field="gpu" data-vm-status={process?.gpuPercent !== undefined ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className={`min-w-0 text-[10px] font-mono ${pGpuText === unavailable ? 'text-text-muted/60' : 'text-text-muted'}`}>{pGpuText}</span>}

        {visibleColumns.has('history') && (
          <span data-process-column="history" className="min-w-0">
            <ProcessSparkline history={history24h} metric="cpu" width={96} />
          </span>
        )}
        <span data-vm-field="command" data-vm-status={pCommand ? 'ok' : 'data_missing'} data-vm-source="ProcessInfo" className="sr-only">{pCommand || t('monitor.process.noCommand')}</span>

        {/* Actions */}
        <div data-process-column="actions" className="flex min-w-0 items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            data-testid={`process-detail-button-${pPid}`}
            onClick={(e) => { e.stopPropagation(); onShowDetail(pPid) }}
            className="btn-icon-sm text-text-muted hover:text-accent"
            title={t('monitor.process.actions.details')}
          >
            <EyeIcon size={14} />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); openKillConfirm() }}
            className="btn-icon-sm text-error/60 hover:text-error"
            title={t('monitor.process.actions.terminateShort')}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      <ContextMenu items={contextMenuItems} position={contextMenuPos} onClose={() => setContextMenuPos(null)} />
      <ConfirmDialog
        isOpen={pendingKillTarget !== null}
        title={t('monitor.process.terminateDialog.title')}
        message={String(i18n.t('monitor.process.terminateDialog.message', { lng: locale, name: pName, pid: pPid }))}
        confirmText={t('monitor.process.terminateDialog.confirm')}
        variant="danger"
        onConfirm={confirmKill}
        onCancel={() => setPendingKillTarget(null)}
      />
    </>
  )
})

// ============ Process Group Card ============

interface ProcessGroupCardProps {
  group: ProcessGroup
  index: number
  maxMemory: number
  selectedPid: number | null
  selectedPids: ReadonlySet<number>
  visibleColumns: readonly ProcessColumn[]
  density: 'compact' | 'standard' | 'comfortable'
  getProcessTag: (process: ProcessInfo) => ProcessTag | undefined
  getProcessHistory: (process: ProcessInfo) => ProcessHistory | undefined
  onSelectProcess: (pid: number, gesture?: ProcessSelectionGesture) => void
  onKillProcess: (target: ProcessTarget) => void
  onShowDetail: (pid: number) => void
  onShowTree: (pid: number) => void
  onEditTag: (process: ProcessInfo) => void
}

const ProcessGroupCard = memo(function ProcessGroupCard({
  group, index, maxMemory, selectedPid, selectedPids, visibleColumns, density, getProcessTag, getProcessHistory, onSelectProcess, onKillProcess, onShowDetail, onShowTree, onEditTag
}: ProcessGroupCardProps) {
  const { locale, t } = useT()
  const [isExpanded, setIsExpanded] = useState(true)
  const visibleColumnSet = useMemo(() => new Set(visibleColumns), [visibleColumns])
  const rowGapClass = density === 'compact' ? 'space-y-0.5' : density === 'comfortable' ? 'space-y-2' : 'space-y-1'
  const processCount = new Intl.NumberFormat(locale).format(group.processes.length)
  const totalCpu = isFinite(group.totalCpu ?? 0) ? Math.max(0, group.totalCpu ?? 0) : 0
  const totalMemory = isFinite(group.totalMemory ?? 0) ? Math.max(0, group.totalMemory ?? 0) : 0

  return (
    <div
      className="animate-card-stagger relative overflow-hidden border border-l-4 border-surface-700 border-l-accent bg-surface-800"
      style={{ borderRadius: '4px', animationDelay: `${Math.min(index * 80, 240)}ms` }}
    >
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-200 hover:bg-surface-700/50"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-accent/40 bg-accent/10 font-mono text-xs font-bold text-accent">
            {String(index + 1).padStart(2, '0')}
          </div>
          <div className={`flex h-8 w-8 shrink-0 items-center justify-center bg-surface-900 transition-transform duration-300 ${isExpanded ? 'rotate-0' : '-rotate-90'}`}>
            <ChevronDownIcon size={17} className="text-accent" />
          </div>
          <div className="text-left min-w-0">
            <h3 className="text-base font-bold text-text-primary truncate">{group.projectName}</h3>
            <span className="whitespace-nowrap text-xs text-text-muted">
              {processCount} · {t('monitor.tab.process', 'Process')}
            </span>
          </div>
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-px border border-surface-700 bg-surface-700">
          <div className="min-w-20 bg-surface-900/80 px-3 py-1.5 text-right">
            <div className="font-mono text-sm font-bold text-text-primary">{totalCpu.toFixed(1)}%</div>
            <div className="text-[10px] uppercase tracking-wider text-text-muted">CPU</div>
          </div>
          <div className="min-w-20 bg-surface-900/80 px-3 py-1.5 text-right">
            <div className="font-mono text-sm font-bold text-text-primary">{Math.round(totalMemory)} MB</div>
            <div className="text-[10px] uppercase tracking-wider text-text-muted">RSS</div>
          </div>
        </div>
      </button>
      <div aria-hidden="true" className="h-0.5 bg-surface-700">
        <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${Math.max(3, Math.min(100, totalCpu))}%` }} />
      </div>

      <div className={`transition-all duration-300 ease-out overflow-hidden ${isExpanded ? 'max-h-[2000px] opacity-100' : 'max-h-0 opacity-0'}`}>
        <div className={`px-4 pb-4 ${rowGapClass}`}>
          {group.processes.map((process) => {
            const target = processTargetFor(process)
            return (
            <ProcessCardErrorBoundary key={target ? processTargetKey(target) : process.pid} pid={process.pid ?? 0} processName={process.name}>
              <ProcessItem
                process={process}
                maxMemory={maxMemory}
                isSelected={selectedPids.has(process.pid) || selectedPid === process.pid}
                processTag={getProcessTag(process)}
                history24h={getProcessHistory(process)}
                visibleColumns={visibleColumnSet}
                onSelect={(event) => onSelectProcess(process.pid, event)}
                onKill={onKillProcess}
                onShowDetail={onShowDetail}
                onShowTree={onShowTree}
                onEditTag={onEditTag}
              />
            </ProcessCardErrorBoundary>
            )
          })}
        </div>
      </div>
    </div>
  )
})

// ============ Virtual List View ============

interface VirtualListViewProps {
  processes: ProcessInfo[]
  maxMemory: number
  selectedPid: number | null
  selectedPids: ReadonlySet<number>
  visibleColumns?: readonly ProcessColumn[]
  density?: 'compact' | 'standard' | 'comfortable'
  sortConfigs: import('@shared/types-extended').SortConfig[]
  getProcessTag: (process: ProcessInfo) => ProcessTag | undefined
  getProcessHistory: (process: ProcessInfo) => ProcessHistory | undefined
  onSelectProcess: (pid: number, gesture?: ProcessSelectionGesture) => void
  onKillProcess: (target: ProcessTarget) => void
  onShowDetail: (pid: number) => void
  onShowTree: (pid: number) => void
  onSort: (column: SortColumn, append: boolean) => void
  onEditTag: (process: ProcessInfo) => void
  // source: 02-spec §3.3/§5.4 — per-proc rate families whose counters are unavailable (honest
  // "不可用" on the disk/network/gpu headers, not 0).
  degradedRateFamilies?: ReadonlySet<SystemMetricsDegraded>
  // source: 02-spec §5.4/§5.5 — report the currently virtualized/visible PIDs so the parent can run a
  // bounded, throttled deep-load merge for only those rows.
  onVisiblePidsChange?: (pids: number[]) => void
}

export const VirtualListView = memo(function VirtualListView({
  processes, maxMemory, selectedPid, selectedPids, visibleColumns = PROCESS_COLUMN_VALUES, density = 'standard', sortConfigs, getProcessTag, getProcessHistory, onSelectProcess, onKillProcess, onShowDetail, onShowTree, onSort, onEditTag, degradedRateFamilies, onVisiblePidsChange
}: VirtualListViewProps) {
  const { t } = useT()
  const parentRef = useRef<HTMLDivElement>(null)
  const visibleColumnSet = useMemo(() => new Set(visibleColumns), [visibleColumns])
  const gridTemplateColumns = useMemo(() => processListGridTemplate(visibleColumns), [visibleColumns])
  const processColumnKeys = useMemo(() => processListColumnKeys(visibleColumns).join(' '), [visibleColumns])
  const estimatedRowHeight = density === 'compact' ? 32 : density === 'comfortable' ? 52 : 40

  const virtualizer = useVirtualizer({
    count: processes.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 4
  })

  useEffect(() => virtualizer.measure(), [density, virtualizer])

  const virtualItems = virtualizer.getVirtualItems()

  // source: 02-spec §5.4/§5.5 — push the visible/virtualized PID set (visible window + overscan) up so
  // the deep-load merge stays bounded to what's on screen. Keyed by a stable string to avoid feedback.
  const visiblePidsKey = virtualItems.map(item => processes[item.index]?.pid ?? -1).join(',')
  useEffect(() => {
    if (!onVisiblePidsChange) return
    const pids = visiblePidsKey
      .split(',')
      .map(value => Number(value))
      .filter(pid => Number.isFinite(pid) && pid > 0)
    onVisiblePidsChange(pids)
  }, [visiblePidsKey, onVisiblePidsChange])

  const diskDegraded = Boolean(degradedRateFamilies?.has('disk') || degradedRateFamilies?.has('perProcDiskNetGpu'))
  const networkDegraded = Boolean(degradedRateFamilies?.has('network') || degradedRateFamilies?.has('perProcDiskNetGpu'))
  const gpuDegraded = Boolean(degradedRateFamilies?.has('gpu') || degradedRateFamilies?.has('perProcDiskNetGpu'))

  return (
    <div className="flex flex-col h-full min-w-0">
      {/* Keep the header and virtual rows in one horizontal scroll plane so deep columns stay aligned. */}
      <div data-testid="process-list-horizontal-scroll" className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden">
        <div
          data-process-columns={processColumnKeys}
          className="flex flex-col h-full"
          style={{ minWidth: `${processListMinWidth(visibleColumns)}px` }}
        >
          {/* Table Header */}
          <div
            data-testid="process-list-header"
            data-process-columns={processColumnKeys}
            className="grid items-center gap-3 px-4 bg-surface-900 border-b border-surface-700 flex-shrink-0 min-h-[2rem]"
            style={{ gridTemplateColumns, paddingBlock: 'var(--process-row-padding, 8px)' }}
          >
        <div data-process-column="icon" className="min-w-0" /> {/* icon spacer */}
        <SortableHeader column="name" label={t('monitor.process.columns.name')} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />
        {visibleColumnSet.has('tag') && <div data-process-column="tag" className="min-w-0 text-[10px] uppercase tracking-wider text-text-muted whitespace-nowrap">{t('monitor.process.columns.tag')}</div>}
        {visibleColumnSet.has('pid') && <SortableHeader column="pid" label={t('monitor.process.columns.pid')} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('parent') && <div data-process-column="parent" className="min-w-0 text-[10px] uppercase tracking-wider text-text-muted whitespace-nowrap">{t('monitor.process.columns.parent')}</div>}
        {visibleColumnSet.has('port') && <SortableHeader column="port" label={t('monitor.process.columns.port')} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('cpu') && <SortableHeader column="cpu" label={t('monitor.process.columns.cpu')} iconToken="lucide:Cpu" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('memory') && <SortableHeader column="memory" label={t('monitor.process.columns.memory')} iconToken="lucide:MemoryStick" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('startTime') && <SortableHeader column="startTime" label={t('monitor.process.columns.startTime')} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {/* source: 02-spec §3.4/§6 — appended deep-field + per-proc-rate columns (all sortable; missing
            values render "不可用", never 0). Icons via lucide/tabler tokens (R7-NO-EMOJI). */}
        {visibleColumnSet.has('threads') && <SortableHeader column="threads" label={t('monitor.process.columns.threads')} testId="col-header-threads" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('handles') && <SortableHeader column="handles" label={t('monitor.process.columns.handles')} testId="col-header-handles" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('priority') && <SortableHeader column="priority" label={t('monitor.process.columns.priority')} testId="col-header-priority" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('user') && <SortableHeader column="user" label={t('monitor.process.columns.user')} testId="col-header-user" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('startTimeReal') && <SortableHeader column="startTimeReal" label={t('monitor.process.columns.startTimeReal')} testId="col-header-starttimereal" iconToken="lucide:Clock" className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('disk') && <SortableHeader column="disk" label={t('monitor.process.columns.disk')} testId="col-header-disk" iconToken="lucide:HardDrive" degraded={diskDegraded} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('network') && <SortableHeader column="network" label={t('monitor.process.columns.network')} testId="col-header-network" iconToken="lucide:Network" degraded={networkDegraded} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('gpu') && <SortableHeader column="gpu" label={t('monitor.process.columns.gpu')} testId="col-header-gpu" iconToken="tabler:device-desktop-analytics" degraded={gpuDegraded} className="min-w-0 whitespace-nowrap" sortConfigs={sortConfigs} onSort={onSort} />}
        {visibleColumnSet.has('history') && <div data-process-column="history" className="min-w-0 text-[10px] uppercase tracking-wider text-text-muted whitespace-nowrap">24h</div>}
        <div data-process-column="actions" className="min-w-0" /> {/* actions spacer */}
          </div>

          {/* Vertical virtualization remains independent from the shared horizontal scroll. */}
          <div ref={parentRef} data-testid="process-list-scroll" className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative'
              }}
            >
              {virtualItems.map((virtualItem) => {
                const process = processes[virtualItem.index]
                if (!process) return null
                const target = processTargetFor(process)
                return (
                  <div
                    key={target ? processTargetKey(target) : process.pid ?? virtualItem.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${virtualItem.size}px`,
                      transform: `translateY(${virtualItem.start}px)`
                    }}
                  >
                    <ProcessCardErrorBoundary pid={process.pid ?? 0} processName={process.name}>
                      <ProcessItem
                        process={process}
                        maxMemory={maxMemory}
                        isSelected={selectedPids.has(process.pid) || selectedPid === process.pid}
                        processTag={getProcessTag(process)}
                        history24h={getProcessHistory(process)}
                        visibleColumns={visibleColumnSet}
                        onSelect={(event) => onSelectProcess(process.pid, event)}
                        onKill={onKillProcess}
                        onShowDetail={onShowDetail}
                        onShowTree={onShowTree}
                        onEditTag={onEditTag}
                      />
                    </ProcessCardErrorBoundary>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
})

// ============ Main ProcessView ============

export function ProcessView({
  initialTarget,
  onContentReady,
  active = true,
  helpShortcutPriority = 50,
  skipAutomaticTour = false
}: DetachableViewProps & { active?: boolean; helpShortcutPriority?: number; skipAutomaticTour?: boolean } = {}) {
  const { locale, t } = useT()
  const [hasPresented, setHasPresented] = useState(active)
  useEffect(() => {
    if (active) setHasPresented(true)
  }, [active])
  const processDetailDrawerOpen = useDrawerStore(state => (
    state.states.right.open && state.states.right.contentId === 'monitor.process-detail'
  ))
  const processHelpShortcutDescriptionId = useId()
  const processSettings = useProcessSettings()
  const {
    processes,
    groups,
    zombies,
    isScanning,
    lastScanTime,
    selectedPid,
    sortConfigs,
    searchQuery,
    statusFilters,
    typeFilters,
    scan,
    loadInitialProcesses,
    getGroups,
    killProcess,
    cleanupZombies,
    selectProcess,
    mergeDeepFields,
    getFullRelationship,
    getProcessHistory,
    getBasicInfo,
    getDeepDetail,
    probeAccess,
    getConnections,
    getEnvironment,
    killProcessTree,
    setProcessPriority,
    openFileLocation,
    getModules,
    relaunchAsAdmin,
    toggleSort,
    clearSort,
    setSearchQuery,
    toggleStatusFilter,
    toggleTypeFilter,
    clearFilters,
    getFilteredAndSortedProcesses
  } = useSystemProcesses(processSettings.enabled && active)

  const { showToast } = useToast()
  const { getTag, setTag, removeTag } = useProcessTagRegistry()
  const {
    getHistory: getProcessHistory24h,
    getHistoryStatus: getProcessHistory24hStatus,
    loadHistory: loadProcessHistory24h,
    loadHistories
  } = useProcessHistory24h()

  const [viewMode, setViewModeState] = useState<ProcessViewMode>(() => {
    const stored = localStorage.getItem('devhub:process-view-mode')
    return stored === 'card' || stored === 'list' || stored === 'grouped' || stored === 'tree' || stored === 'treemap' ? stored : 'list'
  })
  const strictInitialProcessTarget = initialTarget?.targetIdentity?.kind === 'process'
    ? initialTarget.targetIdentity
    : null
  const initialTargetPid = useMemo(() => {
    if (initialTarget?.kind !== 'pid') return null
    const pid = Number.parseInt(initialTarget.value, 10)
    return Number.isInteger(pid) && pid > 0 ? pid : null
  }, [initialTarget])
  const [initialHydrated, setInitialHydrated] = useState(!processSettings.enabled)
  const strictInitialTargetActivatedRef = useRef(false)
  const [drawerPid, setDrawerPid] = useState<number | null>(null)
  const [drawerBasicProcessInfo, setDrawerBasicProcessInfo] = useState<ProcessInfo | null>(null)
  const [drawerTarget, setDrawerTarget] = useState<ProcessTarget | null>(null)
  const navigationRequestRef = useRef(0)
  const navigateToDetail = useProcessStore(state => state.navigateToDetail)
  const [exactPidSearchResult, setExactPidSearchResult] = useState<ProcessInfo | null>(null)
  const [tagEditorProcess, setTagEditorProcess] = useState<ProcessInfo | null>(null)
  const [tagEditorSaving, setTagEditorSaving] = useState(false)
  const [pendingZombieCleanupTargets, setPendingZombieCleanupTargets] = useState<ProcessTarget[] | null>(null)
  const [isProcessTourOpen, setIsProcessTourOpen] = useState(false)
  useEffect(() => {
    // Resident inactive views keep their progress without presenting or consuming the first-use tour.
    if (!active || initialTarget || skipAutomaticTour || isInsidePanelPopout()) return
    if (localStorage.getItem(PROCESS_MODULE_TOUR_STORAGE_KEY) !== null) return
    localStorage.setItem(PROCESS_MODULE_TOUR_STORAGE_KEY, 'auto-shown')
    setIsProcessTourOpen(true)
  }, [active, initialTarget, skipAutomaticTour])
  const [processTourStep, setProcessTourStep] = useState(0)
  const [tourOperationMenuPid, setTourOperationMenuPid] = useState<number | null>(null)
  const [isProcessHelpOpen, setIsProcessHelpOpen] = useState(false)
  const helpClosedByDeactivationRef = useRef(false)
  const hydrateScanModeIntent = useScanModeStore(state => state.hydrateIntent)
  const strictInitialProcess = useMemo(() => (
    strictInitialProcessTarget
      ? processes.find(process => (
          process.pid === strictInitialProcessTarget.pid
          && process.startTimeReal === strictInitialProcessTarget.processStartedAt
        )) ?? null
      : null
  ), [processes, strictInitialProcessTarget])

  useEffect(() => {
    if (initialTargetPid === null || strictInitialTargetActivatedRef.current) return
    const process = strictInitialProcessTarget ? strictInitialProcess : processes.find(row => row.pid === initialTargetPid)
    const target = processTargetFor(process)
    if (!process || !target) return
    if (!navigateToDetail(process, 'overview', useProcessStore.getState().selectionRevision)) return
    strictInitialTargetActivatedRef.current = true
    setDrawerBasicProcessInfo(process)
    setDrawerTarget(target)
    setDrawerPid(target.pid)
  }, [initialTargetPid, navigateToDetail, processes, strictInitialProcess, strictInitialProcessTarget])

  useEffect(() => {
    if (!active) navigationRequestRef.current += 1
  }, [active])
  useEffect(() => () => { navigationRequestRef.current += 1 }, [])

  const setViewMode = useCallback((mode: ProcessViewMode) => {
    setViewModeState(mode)
    localStorage.setItem('devhub:process-view-mode', mode)
    void window.devhub?.r8?.processViews?.setViewMode?.(mode).catch(() => undefined)
  }, [])

  useEffect(() => {
    const stored = localStorage.getItem('devhub:process-view-mode')
    if (
      stored === 'card'
      || stored === 'list'
      || stored === 'grouped'
      || stored === 'tree'
      || stored === 'treemap'
      || viewMode === processSettings.defaultView
    ) return
    setViewMode(processSettings.defaultView as ProcessViewMode)
  }, [processSettings.defaultView, setViewMode, viewMode])

  useEffect(() => {
    const current = useProcessStore.getState().sortConfigs
    if (
      current.length === 1
      && current[0]?.column === processSettings.defaultSort
      && current[0]?.direction === processSettings.defaultSortDirection
    ) return
    useProcessStore.setState({
      sortConfigs: [{
        column: processSettings.defaultSort,
        direction: processSettings.defaultSortDirection,
      }],
    })
  }, [processSettings.defaultSort, processSettings.defaultSortDirection])

  useEffect(() => {
    const desiredMode = processSettings.showSystemProcesses ? 'all' : 'dev'
    hydrateScanModeIntent(desiredMode)
  }, [processSettings.showSystemProcesses, hydrateScanModeIntent])

  useEffect(() => {
    const handler = (event: Event) => {
      const mode = (event as CustomEvent<{ mode?: string }>).detail?.mode
      if (mode === 'card' || mode === 'list' || mode === 'grouped' || mode === 'tree' || mode === 'treemap') {
        setViewModeState(mode)
        localStorage.setItem('devhub:process-view-mode', mode)
      }
    }
    window.addEventListener('devhub:process-view-mode', handler)
    return () => window.removeEventListener('devhub:process-view-mode', handler)
  }, [])

  // CPU/Memory history cache for card view sparklines
  const [historyCache, setHistoryCache] = useState<Map<string, ProcessShortHistoryResult>>(new Map())
  const [shortHistoryStatuses, setShortHistoryStatuses] = useState<Map<string, ProcessHistoryLoadStatus>>(new Map())
  const [historyRetryRevision, setHistoryRetryRevision] = useState(0)

  // source: 02-spec §3.4/§5.4/§5.5 — bounded, throttled deep-load merge for visible/virtualized rows.
  // `visiblePids` is driven by VirtualListView; `degradedRateFamilies` is reported by the deep-load
  // payload so the disk/network/gpu columns can show honest "不可用" (never 0).
  const [visiblePids, setVisiblePids] = useState<number[]>([])
  const [degradedRateFamilies, setDegradedRateFamilies] = useState<Set<SystemMetricsDegraded>>(new Set())
  const handleVisiblePidsChange = useCallback((pids: number[]) => {
    setVisiblePids(prev => (prev.length === pids.length && prev.every((pid, i) => pid === pids[i]) ? prev : pids))
  }, [])
  const handleDeepDegraded = useCallback((degraded: SystemMetricsDegraded[]) => {
    setDegradedRateFamilies(prev => {
      const next = new Set(degraded)
      if (prev.size === next.size && [...next].every(family => prev.has(family))) return prev
      return next
    })
  }, [])

  const maxMemory = useMemo(() => {
    if (processes.length === 0) return 1
    const max = Math.max(...processes.map(p => p.memory))
    return Math.max(max, 100)
  }, [processes])

  // eslint-disable-next-line react-hooks/exhaustive-deps -- we intentionally depend on store state changes
  const filteredProcesses = useMemo(() => applyProcessVisibility(getFilteredAndSortedProcesses(), processSettings), [
    getFilteredAndSortedProcesses, processSettings, processes, sortConfigs, searchQuery, statusFilters, typeFilters
  ])

  const exactPidSearch = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase()
    if (!trimmed.startsWith('pid:')) {
      return null
    }

    const parsed = Number.parseInt(trimmed.slice(4).trim(), 10)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  }, [searchQuery])

  useEffect(() => {
    let cancelled = false

    if (exactPidSearch === null || filteredProcesses.length > 0) {
      setExactPidSearchResult(null)
      return () => { cancelled = true }
    }

    const loadExactPid = async () => {
      const result = await getBasicInfo(exactPidSearch)
      if (!cancelled) {
        setExactPidSearchResult(result && result.pid === exactPidSearch ? result : null)
      }
    }

    loadExactPid().catch(() => {
      if (!cancelled) {
        setExactPidSearchResult(null)
      }
    })

    return () => { cancelled = true }
  }, [exactPidSearch, filteredProcesses.length, getBasicInfo])

  const isShowingExactPidFallback = exactPidSearch !== null
    && filteredProcesses.length === 0
    && exactPidSearchResult?.pid === exactPidSearch

  // A lookup-only row lives outside the process store and cannot receive a deep-row merge.
  useVisibleRowDeepLoad({
    visiblePids,
    mergeDeepFields,
    enabled: active && processSettings.enabled && processSettings.loadDeepFields && viewMode === 'list' && !isShowingExactPidFallback,
    onDegraded: handleDeepDegraded
  })

  const displayProcesses = useMemo(() => {
    if (isShowingExactPidFallback && exactPidSearchResult) {
      return applyProcessVisibility([exactPidSearchResult], processSettings)
    }

    return filteredProcesses
  }, [exactPidSearchResult, filteredProcesses, isShowingExactPidFallback, processSettings])

  const configuredGroups = useMemo(() => buildConfiguredProcessGroups(
    displayProcesses,
    groups,
    processSettings.groupBy,
    (groupBy: ProcessGroupBy, key: string) => {
      if (key === '__all__') return i18n.t('monitor.process.groups.all', { lng: locale })
      if (key === '__unassigned__') return i18n.t('monitor.process.groups.unassigned', { lng: locale })
      if (key === '__unknown__') return i18n.t('monitor.process.groups.unknown', { lng: locale })
      if (groupBy === 'project' || groupBy === 'user') return key
      return i18n.t(`monitor.process.groups.${groupBy}.${key}`, { defaultValue: key, lng: locale })
    },
  ), [displayProcesses, groups, locale, processSettings.groupBy])

  const processByPid = useMemo(() => new Map(displayProcesses.map(process => [process.pid, process])), [displayProcesses])
  const killConfirmedProcess = useCallback((target: ProcessTarget): void => {
    void killProcess(target).then(result => {
      if (!result.success) showToast('error', `${result.code}: ${result.reason}`)
    }).catch(error => showToast('error', error instanceof Error ? error.message : String(error)))
  }, [killProcess, showToast])
  const historyProcesses = useMemo(() => displayProcesses.slice(0, 30), [displayProcesses])
  const historyProcessesRef = useRef(historyProcesses)
  historyProcessesRef.current = historyProcesses
  const historyProcessPidKey = useMemo(() => JSON.stringify(historyProcesses
    .map(process => {
      const target = processTargetFor(process)
      return target ? [target.pid, target.processStartedAt] : [process.pid, null]
    })), [historyProcesses])
  const historyProcessIdentityKey = useMemo(() => JSON.stringify(historyProcesses
    .map(processIdentityForProcess)), [historyProcesses])
  const cardHistoryFreshRef = useRef({ key: '', loadedAt: 0 })
  const cardHistoryRequestsRef = useRef(new Map<string, Promise<{
    histories: Map<string, ProcessShortHistoryResult>
    statuses: Map<string, ProcessHistoryLoadStatus>
  }>>())
  const retryProcessHistory = useCallback(() => {
    cardHistoryFreshRef.current.loadedAt = 0
    setHistoryRetryRevision(revision => revision + 1)
  }, [])
  const {
    selectedPids,
    selectedPidList,
    selectedTargets,
    selectedCount,
    clearSelection,
    pruneSelection,
    selectAll,
    selectPid
  } = useProcessSelection()
  const [processBatchProgress, setProcessBatchProgress] = useState<ProcessBatchProgressState | null>(null)
  const [processBatchBusy, setProcessBatchBusy] = useState(false)
  const [batchTagDialogOpen, setBatchTagDialogOpen] = useState(false)
  const [batchTagUndoState, setBatchTagUndoState] = useState<BatchTagUndoState | null>(null)
  const [pendingProcessBatchConfirm, setPendingProcessBatchConfirm] = useState<PendingProcessBatchConfirm | null>(null)
  const [lastProcessBatchRequest, setLastProcessBatchRequest] = useState<ProcessBatchRequest | null>(null)

  useEffect(() => {
    pruneSelection(displayProcesses)
  }, [displayProcesses, pruneSelection])

  useEffect(() => {
    if (!batchTagUndoState) return
    const remainingMs = Math.max(batchTagUndoState.expiresAt - Date.now(), 0)
    const timeout = setTimeout(() => setBatchTagUndoState(null), remainingMs)
    return () => clearTimeout(timeout)
  }, [batchTagUndoState])

  const refreshAll = useCallback(async () => {
    await Promise.all([scan(), getGroups(true)])
  }, [scan, getGroups])

  useEffect(() => {
    if (!processSettings.enabled) {
      setInitialHydrated(true)
      return
    }
    if (!active) return
    let disposed = false
    setInitialHydrated(false)
    void Promise.all([loadInitialProcesses(), getGroups()])
      .then(() => {
        if (!disposed) setInitialHydrated(true)
      })
      .catch(error => {
        console.error('Process view initial hydration failed:', error)
      })
    return () => { disposed = true }
  }, [active, getGroups, loadInitialProcesses, processSettings.enabled])

  useEffect(() => {
    if (!initialHydrated) return
    const targetReady = !initialTarget
      || Boolean(strictInitialProcess)
      || (!strictInitialProcessTarget && initialTargetPid !== null && processes.some(process => process.pid === initialTargetPid))
    if (targetReady) onContentReady?.()
  }, [initialHydrated, initialTarget, initialTargetPid, onContentReady, processes, strictInitialProcess, strictInitialProcessTarget])

  const handleSelectProcess = useCallback((pid: number, gesture: ProcessSelectionGesture = {}) => {
    selectPid(pid, displayProcesses, gesture)
    selectProcess(pid)
  }, [displayProcesses, selectPid, selectProcess])

  const handleSelectAllVisible = useCallback(() => {
    selectAll(displayProcesses)
    if (displayProcesses[0] !== undefined) {
      selectProcess(displayProcesses[0].pid)
    }
  }, [displayProcesses, selectAll, selectProcess])

  const processTourTarget = useMemo(() => {
    const selected = selectedPid === null ? undefined : processByPid.get(selectedPid) ?? processes.find(process => process.pid === selectedPid)
    return selected ?? displayProcesses[0] ?? processes[0] ?? null
  }, [displayProcesses, processByPid, processes, selectedPid])

  const dismissProcessTour = useCallback(() => {
    localStorage.setItem(PROCESS_MODULE_TOUR_STORAGE_KEY, 'dismissed')
    setIsProcessTourOpen(false)
  }, [])

  const openProcessHelp = useCallback(() => {
    setIsProcessHelpOpen(true)
  }, [])

  const closeProcessHelp = useCallback(() => {
    setIsProcessHelpOpen(false)
  }, [])

  useEffect(() => {
    if (active) {
      helpClosedByDeactivationRef.current = false
      return
    }
    if (!isProcessHelpOpen) return
    // Help owns focus while open.  When this view loses shortcut ownership,
    // close it first; the follow-up effect below moves focus only to a visible
    // active ProcessView instead of letting the dialog restore a hidden tab.
    helpClosedByDeactivationRef.current = true
    setIsProcessHelpOpen(false)
  }, [active, isProcessHelpOpen])

  useEffect(() => {
    if (active || isProcessHelpOpen || !helpClosedByDeactivationRef.current) return
    helpClosedByDeactivationRef.current = false
    const visibleProcessView = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="process-view"][data-process-active="true"]')
    ).find(element => !element.closest('[hidden]'))
    if (visibleProcessView) {
      visibleProcessView.focus()
      return
    }

    // No active ProcessView exists (for example while leaving the monitor
    // entirely).  Explicitly blur a hidden ProcessView origin so the Help
    // cleanup cannot leave keyboard focus trapped in an invisible tab.
    const focusedElement = document.activeElement as HTMLElement | null
    if (
      focusedElement?.closest('[hidden]')
      || focusedElement?.closest('[data-testid="process-view"][data-process-active="false"]')
    ) {
      focusedElement.blur()
    }
  }, [active, isProcessHelpOpen])

  useGlobalShortcuts([
    {
      id: 'process-module-help-f1',
      keys: ['F1'],
      handler: openProcessHelp,
      enabled: active,
      priority: helpShortcutPriority,
    },
  ])

  const switchTourCardList = useCallback(() => {
    if (!processTourTarget) return
    setTourOperationMenuPid(null)
    setViewMode(viewMode === 'card' ? 'list' : 'card')
    handleSelectProcess(processTourTarget.pid)
  }, [handleSelectProcess, processTourTarget, setViewMode, viewMode])

  const openTourRelationship = useCallback(() => {
    if (!processTourTarget) return
    setTourOperationMenuPid(null)
    handleSelectProcess(processTourTarget.pid)
    navigateMonitorTab('process', {
      detail: { pid: processTourTarget.pid, processStartedAt: processTourTarget.startTimeReal, scope: { kind: 'process', targetId: processTourTarget.pid, depth: 2 } }
    })
  }, [handleSelectProcess, processTourTarget])

  const openTourOperationMenu = useCallback(() => {
    if (!processTourTarget) return
    setViewMode('card')
    handleSelectProcess(processTourTarget.pid)
    setTourOperationMenuPid(processTourTarget.pid)
  }, [handleSelectProcess, processTourTarget, setViewMode])

  useEffect(() => {
    if (!active) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      event.preventDefault()
      handleSelectAllVisible()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [active, handleSelectAllVisible])

  useEffect(() => {
    if (!active) return
    const handleOpenBatchTag = () => {
      if (selectedCount === 0) {
        showToast('warning', t('monitor.process.batch.selectFirst'))
        return
      }
      setBatchTagDialogOpen(true)
    }

    window.addEventListener('devhub:process-batch-tag-open', handleOpenBatchTag)
    return () => window.removeEventListener('devhub:process-batch-tag-open', handleOpenBatchTag)
  }, [active, selectedCount, showToast, t])

  // Fetch history for card view (batch fetch for visible processes)
  useEffect(() => {
    if (!active || viewMode !== 'card') return
    let cancelled = false

    const fetchHistories = async (force = false) => {
      const now = Date.now()
      if (
        !force
        && cardHistoryFreshRef.current.key === historyProcessPidKey
        && now - cardHistoryFreshRef.current.loadedAt < 10_000
      ) return

      setShortHistoryStatuses(() => {
        const pending = new Map<string, ProcessHistoryLoadStatus>()
        for (const process of historyProcessesRef.current) {
          const target = processTargetFor(process)
          if (target) pending.set(processTargetKey(target), { state: 'pending' })
        }
        return pending
      })

      let request = cardHistoryRequestsRef.current.get(historyProcessPidKey)
      if (!request) {
        request = (async () => {
          const newCache = new Map<string, ProcessShortHistoryResult>()
          const statuses = new Map<string, ProcessHistoryLoadStatus>()
          // Only keep entries for currently visible processes (prevents unbounded growth).
          for (const proc of historyProcessesRef.current) {
            const target = processTargetFor(proc)
            if (!target) continue
            const key = processTargetKey(target)
            try {
              const hist = await getProcessHistory(target)
              if (hist.target.pid !== target.pid || hist.target.processStartedAt !== target.processStartedAt) {
                statuses.set(key, { state: 'error', reason: 'E_STALE: short history target generation mismatch' })
              } else if (hist.available) {
                newCache.set(key, hist)
                statuses.set(key, { state: 'available' })
              } else {
                statuses.set(key, { state: 'degraded', reason: hist.unavailableReason })
              }
            } catch (error) {
              statuses.set(key, { state: 'error', reason: error instanceof Error ? error.message : String(error) })
            }
          }
          return { histories: newCache, statuses }
        })()
        cardHistoryRequestsRef.current.set(historyProcessPidKey, request)
        void request.then(
          () => cardHistoryRequestsRef.current.delete(historyProcessPidKey),
          () => cardHistoryRequestsRef.current.delete(historyProcessPidKey)
        )
      }

      const loaded = await request
      if (cancelled) return
      cardHistoryFreshRef.current = { key: historyProcessPidKey, loadedAt: Date.now() }
      setShortHistoryStatuses(loaded.statuses)
      setHistoryCache(previous => {
        const next = new Map<string, ProcessShortHistoryResult>()
        for (const process of historyProcessesRef.current) {
          const target = processTargetFor(process)
          if (!target) continue
          const key = processTargetKey(target)
          const fresh = loaded.histories.get(key)
          const trusted = previous.get(key)
          const history = fresh && (!trusted || fresh.revision > trusted.revision) ? fresh : trusted
          if (history) next.set(key, history)
        }
        return next
      })
    }

    void fetchHistories()
    const interval = setInterval(() => { void fetchHistories(true) }, 10000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [active, getProcessHistory, historyProcessPidKey, historyRetryRevision, viewMode])

  useEffect(() => {
    if (!active || (viewMode !== 'list' && viewMode !== 'card' && viewMode !== 'grouped' && viewMode !== 'tree' && viewMode !== 'treemap')) return
    let cancelled = false
    const visible = historyProcessesRef.current

    const fetchHistories = async () => {
      if (visible.length === 0) return
      await loadHistories(visible)
      if (cancelled) return
    }

    fetchHistories().catch(() => undefined)
    const interval = setInterval(() => {
      fetchHistories().catch(() => undefined)
    }, 60000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [active, historyProcessIdentityKey, historyRetryRevision, loadHistories, viewMode])

  const openZombieCleanupConfirm = useCallback(() => {
    const targets = zombies.flatMap(zombie => {
      const target = processTargetFor(zombie)
      return target ? [target] : []
    })
    if (targets.length === 0 || targets.length !== zombies.length) {
      showToast('warning', t('monitor.process.batch.failed'))
      return
    }
    setPendingZombieCleanupTargets(targets)
  }, [showToast, t, zombies])

  const handleCleanupZombies = useCallback(async () => {
    const targets = pendingZombieCleanupTargets
    setPendingZombieCleanupTargets(null)
    if (!targets) return
    const liveZombieTargets = new Map(zombies.flatMap(zombie => {
      const target = processTargetFor(zombie)
      return target ? [[target.pid, target.processStartedAt] as const] : []
    }))
    if (!targets.every(target => liveZombieTargets.get(target.pid) === target.processStartedAt)) {
      showToast('warning', t('monitor.process.batch.failed'))
      return
    }
    try {
      const result = await cleanupZombies(targets)
      if (result.cleaned > 0) {
        showToast('success', String(i18n.t('monitor.process.batch.cleanupDone', { count: result.cleaned, lng: locale })))
      }
      if (result.failures.length > 0) {
        showToast('warning', `${result.failures[0]?.code ?? 'E_CLEANUP_FAILED'}: ${t('monitor.process.batch.failed')}`)
      }
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.failed'))
    }
  }, [cleanupZombies, locale, pendingZombieCleanupTargets, showToast, t, zombies])

  const executeProcessBatchAction = useCallback(async (pid: number, request: ProcessBatchRequest): Promise<unknown> => {
    if (request.action === 'kill') {
      const target = request.targets?.find(candidate => candidate.pid === pid)
      return target ? killProcess(target) : { success: false, error: 'E_STALE:exact process generation is missing' }
    }

    if (request.action === 'focus' || request.action === 'inject-text') {
      return executeExactProcessWindowAction(pid, request)
    }

    if (request.action === 'tag') {
      const args = processBatchTagArgsSchema.parse(request.args)
      const info = processByPid.get(pid) ?? await getBasicInfo(pid)
      if (!info) return { skipped: true, reason: 'process not found for tag operation' }
      return setTag(info, args.tag, args.color, args.pinned)
    }

    if (request.action === 'export-diag') {
      const info = processByPid.get(pid) ?? await getBasicInfo(pid)
      const exportDiagnostic = window.devhub.r8?.diagnostic?.export
      if (!exportDiagnostic) return { skipped: true, reason: 'diagnostic export bridge is unavailable' }
      const manifest = await exportDiagnostic({
        sectionsIncluded: ['system-info'],
        includeScreenshots: false
      })
      return {
        success: true,
        pid,
        name: info?.name ?? 'unknown',
        manifest
      }
    }

    return { skipped: true, reason: 'dedicated process service is not registered in this slice' }
  }, [getBasicInfo, killProcess, processByPid, setTag])

  const executeProcessBatchRequest = useCallback(async (
    request: ProcessBatchRequest,
    tagUndoSnapshot: BatchTagUndoItem[] = [],
    tagUndoLabel?: string
  ) => {
    setProcessBatchBusy(true)
    setLastProcessBatchRequest(request)
    try {
      const usesExactRendererPath = request.action === 'focus' || request.action === 'inject-text'
      const progress = usesExactRendererPath || typeof window.devhub.systemProcess.batchOp !== 'function'
        ? await runSequentialProcessBatch(
          request,
          executeProcessBatchAction,
          { delayMs: usesExactRendererPath ? 150 : 0 }
        )
        : await runProcessBatchViaIpc(request, setProcessBatchProgress)
      setProcessBatchProgress(progress)
      showToast(
        progress.failed === 0 ? 'success' : 'warning',
        summarizeProcessBatchProgress(progress, t(PROCESS_BATCH_ACTION_I18N_KEYS[request.action]))
      )
      if (request.action === 'tag') {
        const succeededPids = new Set(progress.results.filter(result => result.status === 'ok').map(result => result.pid))
        const undoItems = tagUndoSnapshot.filter(item => succeededPids.has(item.pid))
        setBatchTagUndoState(undoItems.length > 0 ? {
          label: tagUndoLabel ?? t('monitor.process.batch.actions.tag'),
          expiresAt: Date.now() + PROCESS_BATCH_LIMITS.UNDO_WINDOW_MS,
          items: undoItems,
        } : null)
      }
      if (request.action === 'kill' && progress.failed === 0) {
        clearSelection()
      }
    } finally {
      setProcessBatchBusy(false)
    }
  }, [clearSelection, executeProcessBatchAction, showToast, t])

  const runSelectedProcessBatch = useCallback(async (
    action: ProcessBatchAction,
    patch: Partial<Omit<ProcessBatchRequest, 'action' | 'pids'>> = {},
    tagUndoSnapshot: BatchTagUndoItem[] = [],
    tagUndoLabel?: string
  ) => {
    if (selectedPidList.length === 0 || processBatchBusy) return

    const requiresExactTargets = action === 'kill'
      || action === 'focus'
      || action === 'inject-text'
      || action === 'add-watchdog'
    const targets = requiresExactTargets ? selectedTargets : undefined
    const exactTargetsStillLive = targets?.every(target => processByPid.get(target.pid)?.startTimeReal === target.processStartedAt) ?? true
    if (requiresExactTargets && (targets?.length !== selectedPidList.length || !exactTargetsStillLive)) {
      setPendingProcessBatchConfirm(null)
      showToast('warning', t('monitor.process.batch.failed'))
      return
    }
    const request = createProcessBatchRequest(action, selectedPidList, {
      ...(action === 'focus'
        ? { confirmedBy: 'process-batch-window-focus' }
        : action === 'inject-text'
          ? { confirmedBy: 'process-batch-window-inject' }
          : {}),
      ...patch,
      ...(targets ? { targets } : {})
    })
    const blockedSystemPids = getBlockedSystemKillPids(request)
    if (blockedSystemPids.length > 0) {
      showToast('warning', buildProcessBatchConfirmMessage(request))
      return
    }

    if (requiresProcessBatchConfirmation(request)) {
      setPendingProcessBatchConfirm({ request, tagUndoSnapshot, tagUndoLabel })
      return
    }

    await executeProcessBatchRequest(request, tagUndoSnapshot, tagUndoLabel)
  }, [executeProcessBatchRequest, processBatchBusy, processByPid, selectedPidList, selectedTargets, showToast, t])

  const handleProcessBatchAction = useCallback((action: ProcessBatchAction) => {
    if (action === 'tag') {
      setBatchTagDialogOpen(true)
      return
    }
    if (action === 'inject-text') {
      const text = window.prompt(t('monitor.process.batch.inputPrompt'))
      if (text === null || text.length === 0) return
      runSelectedProcessBatch(action, { args: { text } }).catch((error: unknown) => {
        showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.failed'))
      })
      return
    }
    runSelectedProcessBatch(action).catch((error: unknown) => {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.failed'))
    })
  }, [runSelectedProcessBatch, showToast, t])

  const handleSaveBatchTag = useCallback(async (label: string, color: ProcessTagColor, pinned: boolean) => {
    const undoSnapshot = selectedPidList
      .map((pid): BatchTagUndoItem | null => {
        const process = processByPid.get(pid)
        if (!process) return null
        return {
          pid,
          process: { name: process.name, workingDir: process.workingDir },
          previousTag: getTag(process),
        }
      })
      .filter((item): item is BatchTagUndoItem => item !== null)

    setBatchTagDialogOpen(false)
    await runSelectedProcessBatch('tag', {
      args: { tag: label, color, pinned },
    }, undoSnapshot, label)
  }, [getTag, processByPid, runSelectedProcessBatch, selectedPidList])

  const handleUndoBatchTag = useCallback(async () => {
    if (!batchTagUndoState || processBatchBusy) return
    const undoState = batchTagUndoState
    setBatchTagUndoState(null)
    setProcessBatchBusy(true)
    let restored = 0
    let removed = 0
    let failed = 0
    try {
      for (const item of undoState.items) {
        try {
          if (item.previousTag) {
            await setTag(item.process, item.previousTag.tag, item.previousTag.color, item.previousTag.pinned)
            restored += 1
          } else {
            await removeTag(item.process)
            removed += 1
          }
        } catch {
          failed += 1
        }
      }
      showToast(
        failed === 0 ? 'success' : 'warning',
        failed === 0
          ? String(i18n.t('monitor.process.batch.undoSuccess', { restored, removed, lng: locale }))
          : String(i18n.t('monitor.process.batch.undoPartial', { restored, removed, failed, lng: locale }))
      )
    } finally {
      setProcessBatchBusy(false)
    }
  }, [batchTagUndoState, locale, processBatchBusy, removeTag, setTag, showToast])

  const handleConfirmProcessBatch = useCallback(() => {
    const pending = pendingProcessBatchConfirm
    if (!pending || processBatchBusy) return
    setPendingProcessBatchConfirm(null)
    const confirmedRequest = createProcessBatchRequest(pending.request.action, pending.request.pids, {
      args: pending.request.args,
      dryRun: pending.request.dryRun,
      targets: pending.request.targets,
      confirmed: true,
      confirmedBy: 'process-batch-confirm-dialog'
    })
    executeProcessBatchRequest(confirmedRequest, pending.tagUndoSnapshot, pending.tagUndoLabel).catch((error: unknown) => {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.failed'))
    })
  }, [executeProcessBatchRequest, pendingProcessBatchConfirm, processBatchBusy, showToast, t])

  const handleCancelProcessBatchConfirm = useCallback(() => {
    setPendingProcessBatchConfirm(null)
  }, [])

  const handleRetryFailedProcessBatch = useCallback(() => {
    if (!processBatchProgress || !lastProcessBatchRequest || processBatchBusy) return
    const failedPids = processBatchProgress.results
      .filter(result => result.status === 'failed')
      .map(result => result.pid)
    if (failedPids.length === 0) return
    const retryRequest = createProcessBatchRequest(lastProcessBatchRequest.action, failedPids, {
      args: lastProcessBatchRequest.args,
      dryRun: lastProcessBatchRequest.dryRun,
      targets: lastProcessBatchRequest.targets?.filter(target => failedPids.includes(target.pid)),
      confirmed: true,
      confirmedBy: 'process-batch-retry-confirmed'
    })
    executeProcessBatchRequest(retryRequest).catch((error: unknown) => {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.retryFailed'))
    })
  }, [executeProcessBatchRequest, lastProcessBatchRequest, processBatchBusy, processBatchProgress, showToast, t])

  const closeProcessDetail = useCallback(() => {
    navigationRequestRef.current += 1
    const state = useProcessStore.getState()
    const intent = state.detailNavigation
    if (intent && drawerTarget && intent.target.pid === drawerTarget.pid && intent.target.processStartedAt === drawerTarget.processStartedAt) {
      state.clearDetailNavigation(intent)
    }
    setDrawerPid(null)
    setDrawerBasicProcessInfo(null)
    setDrawerTarget(null)
  }, [drawerTarget])

  const handleShowDetail = useCallback((pid: number) => {
    if (drawerPid === pid && !processDetailDrawerOpen) {
      closeProcessDetail()
      return
    }
    navigationRequestRef.current += 1
    const process = processes.find(proc => proc.pid === pid)
      ?? (exactPidSearchResult?.pid === pid ? exactPidSearchResult : null)
    const target = processTargetFor(process)
    if (!process || !target) {
      if (selectedPid !== pid) selectProcess(pid)
      showToast('warning', t('popout.identityRequired'))
      return
    }
    if (!navigateToDetail(process, 'overview', useProcessStore.getState().selectionRevision)) return
    setDrawerBasicProcessInfo(process)
    setDrawerTarget(target)
    setDrawerPid(pid)
  }, [closeProcessDetail, drawerPid, exactPidSearchResult, navigateToDetail, processDetailDrawerOpen, processes, selectProcess, selectedPid, showToast, t])

  useEffect(() => {
    // MonitorPanel activates this resident view from this same one-shot event.
    // Receive its exact target before that commit; activation must not cancel it.
    const handleNavigate = (event: Event) => {
      const request = resolveProcessDetailNavigation((event as CustomEvent<unknown>).detail)
      if (!request) return
      const { pid, processStartedAt } = request
      const requestId = ++navigationRequestRef.current
      const selectionRevision = useProcessStore.getState().selectionRevision
      const open = async () => {
        const process = processes.find(candidate => candidate.pid === pid)
          ?? (exactPidSearchResult?.pid === pid ? exactPidSearchResult : null)
          ?? await getBasicInfo(pid)
        if (requestId !== navigationRequestRef.current || useProcessStore.getState().selectionRevision !== selectionRevision) return
        if (!process || (processStartedAt !== undefined && process.startTimeReal !== processStartedAt)) {
          showToast('warning', t('monitor.process.empty.pidUnavailable'))
          return
        }
        if (!navigateToDetail(process, request.tab, selectionRevision)) return
        selectPid(pid, displayProcesses)
        setDrawerBasicProcessInfo(process)
        setDrawerTarget(processTargetFor(process))
        setDrawerPid(pid)
      }
      void open().catch(error => {
        if (requestId !== navigationRequestRef.current || useProcessStore.getState().selectionRevision !== selectionRevision) return
        console.error('Process navigation failed:', error)
        showToast('error', t('monitor.process.empty.pidUnavailable'))
      })
    }

    window.addEventListener('devhub:monitor-navigate', handleNavigate)
    return () => window.removeEventListener('devhub:monitor-navigate', handleNavigate)
  }, [displayProcesses, exactPidSearchResult, getBasicInfo, navigateToDetail, processes, selectPid, showToast, t])

  const handleSaveProcessTag = useCallback(async (label: string, color: ProcessTagColor, pinned: boolean) => {
    if (!tagEditorProcess) return
    setTagEditorSaving(true)
    try {
      await setTag(tagEditorProcess, label, color, pinned)
      showToast('success', t('monitor.process.batch.tagSaved'))
      setTagEditorProcess(null)
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.tagSaveFailed'))
    } finally {
      setTagEditorSaving(false)
    }
  }, [setTag, showToast, t, tagEditorProcess])

  const handleRemoveProcessTag = useCallback(async () => {
    if (!tagEditorProcess) return
    setTagEditorSaving(true)
    try {
      await removeTag(tagEditorProcess)
      showToast('success', t('monitor.process.batch.tagRemoved'))
      setTagEditorProcess(null)
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('monitor.process.batch.tagRemoveFailed'))
    } finally {
      setTagEditorSaving(false)
    }
  }, [removeTag, showToast, t, tagEditorProcess])

  // Keep the one-shot navigation receiver live before mounting the first presentation.
  if (!active && !hasPresented) return null

  const processModuleNewBadge = getProcessModuleNewBadgeState()

  return (
    <div
      data-testid="process-view"
      data-process-active={active ? 'true' : 'false'}
      aria-keyshortcuts="F1"
      aria-describedby={processHelpShortcutDescriptionId}
      tabIndex={-1}
      data-process-density={processSettings.density}
      data-process-monitoring={processSettings.enabled ? 'active' : 'paused'}
      className="process-view-container h-full min-h-0 flex flex-col bg-surface-950 overflow-x-hidden overflow-y-auto"
      style={processDensityStyle(processSettings.density)}
    >
      <span id={processHelpShortcutDescriptionId} className="sr-only">
        {t('monitor.process.tour.helpMenu')}
      </span>
      <MonitorPageHeader
        testId="process-view-header"
        icon={<ProcessIcon size={20} className="text-accent" />}
        title={t('monitor.process.title')}
        metadata={<div className="flex min-w-0 items-center gap-3 whitespace-nowrap">
          <span className="font-mono">
            {String(i18n.t('monitor.process.count', { count: processes.length, lng: locale }))}
          </span>
          {!processSettings.enabled && <span className="status-badge border-warning/40 bg-warning/10 text-warning">{i18n.t('monitor.process.paused')}</span>}
          {processModuleNewBadge.isActive && (
            <span
              data-testid="process-module-new-badge"
              data-r8-release-window-status="active"
              data-release-window-days={PROCESS_MODULE_NEW_BADGE_WINDOW_DAYS}
              data-release-window-remaining-days={processModuleNewBadge.daysRemaining}
              className="status-badge bg-info/10 text-info border-info/30"
              title={String(i18n.t('monitor.process.releaseBadge', {
                lng: locale,
                remainingDays: processModuleNewBadge.daysRemaining,
                windowDays: PROCESS_MODULE_NEW_BADGE_WINDOW_DAYS
              }))}
            >
              NEW
            </span>
          )}
          <LastScanTime lastScanTime={lastScanTime} label={t('monitor.process.updatedAt')} />
        </div>}
        actions={<div data-testid="process-view-header-secondary" className="process-view-header-secondary flex items-center gap-2">
          <button
            data-testid="process-refresh-button"
            onClick={refreshAll}
            disabled={isScanning || !processSettings.enabled}
            className={`btn-icon bg-surface-800 border border-surface-700 ${isScanning ? 'opacity-50' : 'hover:bg-surface-700 hover:border-surface-600'}`}
            title={t('monitor.process.refresh')}
          >
            <RefreshIcon size={18} className={`text-text-secondary ${isScanning ? 'animate-spin' : ''}`} />
          </button>
          <PanelDetachButton surface="process" />
        </div>}
        tools={<div
          data-testid="process-view-header-controls"
          className="process-view-header-controls flex items-center gap-3"
        >
            <div
              data-testid="process-view-header-primary"
              className="process-view-header-primary flex items-center gap-3"
            >
              <ViewModeToggle
                modes={[
                  { key: 'list', icon: <ListIcon size={16} />, label: t('monitor.process.view.list') },
                  { key: 'card', icon: <GridIcon size={16} />, label: t('monitor.process.view.card') },
                  { key: 'tree', icon: <TreeIcon size={16} />, label: t('monitor.process.view.tree') },
                  { key: 'treemap', icon: <LayoutIcon size={16} />, label: t('monitor.process.view.treemap') },
                  { key: 'grouped', icon: <GroupIcon size={16} />, label: t('monitor.process.view.grouped') }
                ]}
                current={viewMode}
                onChange={(mode) => setViewMode(mode as ProcessViewMode)}
              />

              <div className="process-view-header-divider w-px self-stretch bg-surface-700" />

              {/* source: 02-spec §6 — show-all-processes toggle (entry point #1 of >=3). */}
              <ProcessScanModeToggle />
            </div>

            {zombies.length > 0 && processSettings.zombiePolicy !== 'report-only' && (
              <div className="process-view-zombie-action flex flex-shrink-0 items-center gap-3">
                <div className="process-view-header-divider w-px self-stretch bg-surface-700" />
                <button
                  onClick={openZombieCleanupConfirm}
                  className="btn-warning flex items-center gap-2 text-xs px-4 py-2 whitespace-nowrap"
                >
                  <AlertIcon size={16} />
                  {String(i18n.t('monitor.process.cleanupZombies', { count: zombies.length, lng: locale }))}
                </button>
              </div>
            )}

        </div>}
      />

      <ProcessModuleTour
        isOpen={active && isProcessTourOpen}
        stepIndex={processTourStep}
        processCount={displayProcesses.length}
        targetProcess={processTourTarget}
        currentViewMode={viewMode}
        onStepChange={setProcessTourStep}
        onDismiss={dismissProcessTour}
        onSwitchCardList={switchTourCardList}
        onOpenRelationship={openTourRelationship}
        onOpenOperationMenu={openTourOperationMenu}
      />

      <ProcessModuleHelp
        isOpen={isProcessHelpOpen}
        processCount={displayProcesses.length}
        targetProcess={processTourTarget}
        currentViewMode={viewMode}
        onClose={closeProcessHelp}
      />

      {/* Unified hero stats (0602 UI merge) — the two previously-stacked panels (the per-process-sum
          StatCard row + the true-OS SystemMetricsHeader) are merged into ONE row in the top StatCard
          design. CPU + 内存 are de-duplicated to the TRUE OS readings (task-manager-replacement
          contract); the per-process values still live in the table rows. 活跃进程 / 僵尸进程 come from
          the live process list. Best-effort 磁盘/网络/GPU show "不可用" honestly (never a fabricated 0).
          source: 02-spec §6 + 0602 prompt merge. Stays compact + height-aware via `monitor-stat-grid`. */}
      <SystemMetricsHeader active={active} activeProcessCount={displayProcesses.length} zombieCount={zombies.length} />

      {/* Filter Bar */}
      <div className="flex-shrink-0 px-5 py-3 border-b border-surface-700/30 bg-surface-900/30">
        <ProcessFilterBar
          totalCount={processes.length}
          filteredCount={displayProcesses.length}
          searchQuery={searchQuery}
          statusFilters={statusFilters}
          typeFilters={typeFilters}
          sortConfigs={sortConfigs}
          onSearchChange={setSearchQuery}
          onToggleStatus={toggleStatusFilter}
          onToggleType={toggleTypeFilter}
          onClearFilters={clearFilters}
          onClearSort={clearSort}
        />
      </div>

      <ProcessBatchToolbar
        selectedCount={selectedCount}
        totalCount={displayProcesses.length}
        disabled={processBatchBusy}
        onAction={handleProcessBatchAction}
        onSelectAll={handleSelectAllVisible}
        onClearSelection={clearSelection}
      />

      <ProcessBatchProgress
        progress={processBatchProgress}
        onDismiss={() => setProcessBatchProgress(null)}
        onRetryFailed={handleRetryFailedProcessBatch}
      />

      {batchTagUndoState && (
        <div
          data-testid="process-batch-tag-undo"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-5 py-2 text-xs text-text-secondary"
        >
          <span>
            {String(i18n.t('monitor.process.batch.undoMessage', {
              count: batchTagUndoState.items.length,
              label: batchTagUndoState.label,
              lng: locale
            }))}
          </span>
          <button
            className="btn-secondary px-2 py-1 text-[11px]"
            disabled={processBatchBusy}
            onClick={() => handleUndoBatchTag().catch(() => undefined)}
            type="button"
          >
            {t('monitor.process.batch.undo')}
          </button>
        </div>
      )}

      {isShowingExactPidFallback && exactPidSearchResult && (
        <div className="flex-shrink-0 px-5 py-3 border-b border-surface-700/30 bg-warning/5">
          <div
            data-testid="process-exact-pid-banner"
            className="flex items-start gap-2 border-l-2 border-warning bg-surface-900/70 px-3 py-2 radius-sm"
          >
            <AlertIcon size={14} className="text-warning mt-0.5 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold text-warning">{t('monitor.process.exactPid.title')}</div>
              <div className="mt-1 text-[11px] text-text-secondary leading-5">
                {String(i18n.t('monitor.process.exactPid.description', {
                  lng: locale,
                  pid: exactPidSearchResult.pid
                }))}
              </div>
            </div>
          </div>
        </div>
      )}

      {initialTargetPid !== null && !drawerTarget && !strictInitialTargetActivatedRef.current && (
        <div className="flex-shrink-0 px-5 py-3 max-h-[40%] overflow-y-auto">
            <div
              className="border-l-2 border-warning bg-surface-900 px-3 py-2 text-xs text-text-muted"
              data-testid="process-detail-identity-pending"
            >
              {t('popout.identityRequired')}
            </div>
        </div>
      )}

      {/* Content */}
      <div
        data-testid="process-content"
        className="flex-1 min-h-[12rem] overflow-hidden"
      >
        {viewMode === 'list' ? (
          <VirtualListView
            processes={displayProcesses}
            maxMemory={maxMemory}
            selectedPid={selectedPid}
            selectedPids={selectedPids}
            visibleColumns={processSettings.visibleColumns}
            density={processSettings.density}
            sortConfigs={sortConfigs}
            getProcessTag={getTag}
            getProcessHistory={getProcessHistory24h}
            onSelectProcess={handleSelectProcess}
            onKillProcess={killConfirmedProcess}
            onShowDetail={handleShowDetail}
            onShowTree={handleShowDetail}
            onSort={toggleSort}
            onEditTag={setTagEditorProcess}
            degradedRateFamilies={degradedRateFamilies}
            onVisiblePidsChange={handleVisiblePidsChange}
          />
        ) : viewMode === 'card' ? (
          <div className="h-full overflow-y-auto" style={{ padding: 'var(--responsive-padding, 20px)' }}>
            <div className="monitor-card-grid" style={{ gap: 'var(--process-grid-gap, 12px)' }}>
              {displayProcesses.map((process, index) => {
                const target = processTargetFor(process)
                const hist = target ? historyCache.get(processTargetKey(target)) : undefined
                return (
                  <ProcessCardErrorBoundary key={target ? processTargetKey(target) : process.pid} pid={process.pid} processName={process.name}>
                    <ProcessCard
                      process={process}
                      index={index}
                      maxMemory={maxMemory}
                      cpuHistory={hist?.cpuHistory}
                      memoryHistory={hist?.memoryHistory}
                      processTag={getTag(process)}
                      history24h={getProcessHistory24h(process)}
                      shortHistoryStatus={target
                        ? shortHistoryStatuses.get(processTargetKey(target))
                        : { state: 'error', reason: 'E_STALE: exact process generation is unavailable' }}
                      history24hStatus={getProcessHistory24hStatus(process)}
                      onKill={killConfirmedProcess}
                      onShowDetail={handleShowDetail}
                      onShowTree={handleShowDetail}
                      onEditTag={setTagEditorProcess}
                      onRetryHistory={retryProcessHistory}
                      showOperationMenu={tourOperationMenuPid === process.pid}
                    />
                  </ProcessCardErrorBoundary>
                )
              })}
            </div>
          </div>
        ) : viewMode === 'tree' ? (
          <ProcessTreeView
            processes={displayProcesses}
                selectedPid={selectedPid}
                onSelectProcess={selectProcess}
                onShowDetail={handleShowDetail}
                getProcessTag={getTag}
          />
        ) : viewMode === 'treemap' ? (
          <ProcessTreemapView
            processes={displayProcesses}
                selectedPid={selectedPid}
                onSelectProcess={selectProcess}
                onShowDetail={handleShowDetail}
                getProcessTag={getTag}
          />
        ) : (
          <div className="h-full overflow-y-auto space-y-4" style={{ padding: 'var(--responsive-padding, 20px)' }}>
            {configuredGroups.map((group, index) => (
              <ProcessGroupCard
                key={group.projectId}
                group={group}
                index={index}
                maxMemory={maxMemory}
                selectedPid={selectedPid}
                selectedPids={selectedPids}
                visibleColumns={processSettings.visibleColumns}
                density={processSettings.density}
                getProcessTag={getTag}
                getProcessHistory={getProcessHistory24h}
                onSelectProcess={handleSelectProcess}
                onKillProcess={killConfirmedProcess}
                onShowDetail={handleShowDetail}
                onShowTree={handleShowDetail}
                onEditTag={setTagEditorProcess}
              />
            ))}
          </div>
        )}

        {isScanning && displayProcesses.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <LoadingSpinner size="md" className="mb-4" />
            <p className="text-text-secondary">{t('monitor.process.empty.scanning')}</p>
          </div>
        )}

        {displayProcesses.length === 0 && processes.length === 0 && !isScanning && exactPidSearch === null && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <div className="w-20 h-20 bg-surface-800 flex items-center justify-center mb-6 border-l-3 border-accent radius-md">
              <ProcessIcon size={40} className="text-text-muted" />
            </div>
            <h3
              className="text-lg font-bold text-text-primary mb-2 uppercase tracking-wider"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {t('monitor.process.empty.noProcesses')}
            </h3>
            <p className="text-text-muted">{t('monitor.process.empty.noProcessesHint')}</p>
          </div>
        )}

        {displayProcesses.length === 0 && processes.length > 0 && !isScanning && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <div className="w-16 h-16 bg-surface-800 flex items-center justify-center mb-4 border-l-3 border-warning radius-md">
              <AlertIcon size={32} className="text-warning" />
            </div>
            <h3 className="text-base font-bold text-text-primary mb-2">
              {exactPidSearch !== null
                ? String(i18n.t('monitor.process.empty.notFoundPid', { lng: locale, pid: exactPidSearch }))
                : t('monitor.process.empty.noMatches')}
            </h3>
            <p className="text-text-muted text-sm">
              {exactPidSearch !== null
                ? t('monitor.process.empty.pidUnavailable')
                : t('monitor.process.empty.adjustFilters')}
            </p>
            <button onClick={clearFilters} className="btn-secondary mt-4 text-xs px-4 py-2">
              {t('monitor.process.empty.clearFilters')}
            </button>
          </div>
        )}
      </div>

      {tagEditorProcess && (
        <ProcessTagEditor
          process={tagEditorProcess}
          tag={getTag(tagEditorProcess)}
          saving={tagEditorSaving}
          onSave={handleSaveProcessTag}
          onRemove={handleRemoveProcessTag}
          onClose={() => setTagEditorProcess(null)}
        />
      )}

      {batchTagDialogOpen && (
        <ProcessBatchTagDialog
          selectedCount={selectedCount}
          saving={processBatchBusy}
          onSave={handleSaveBatchTag}
          onClose={() => setBatchTagDialogOpen(false)}
        />
      )}

      <ConfirmDialog
        isOpen={pendingProcessBatchConfirm !== null}
        title={t('monitor.process.batch.confirmTitle')}
        message={pendingProcessBatchConfirm ? buildProcessBatchConfirmMessage(pendingProcessBatchConfirm.request) : ''}
        confirmText={t('monitor.process.batch.confirm')}
        variant={pendingProcessBatchConfirm?.request.action === 'kill' ? 'danger' : 'warning'}
        onConfirm={handleConfirmProcessBatch}
        onCancel={handleCancelProcessBatchConfirm}
      />

      <ConfirmDialog
        isOpen={pendingZombieCleanupTargets !== null}
        title={String(i18n.t('monitor.process.cleanupZombies', {
          count: pendingZombieCleanupTargets?.length ?? 0,
          lng: locale
        }))}
        message={String(i18n.t('monitor.process.cleanupZombies', {
          count: pendingZombieCleanupTargets?.length ?? 0,
          lng: locale
        }))}
        confirmText={String(i18n.t('monitor.process.cleanupZombies', {
          count: pendingZombieCleanupTargets?.length ?? 0,
          lng: locale
        }))}
        variant="danger"
        onConfirm={() => { void handleCleanupZombies() }}
        onCancel={() => setPendingZombieCleanupTargets(null)}
      />

      {/* Process Detail Drawer */}
      {drawerPid !== null && drawerTarget !== null && !processDetailDrawerOpen && (
        <ProcessDetailDrawer
          pid={drawerPid}
          target={drawerTarget}
          basicProcessInfo={drawerBasicProcessInfo}
          onClose={closeProcessDetail}
          fetchDeepDetail={getDeepDetail}
          probeAccess={probeAccess}
          fetchConnections={getConnections}
          fetchEnvironment={getEnvironment}
          fetchRelationship={getFullRelationship}
          fetchHistory={getProcessHistory}
          fetchHistory24h={loadProcessHistory24h}
          fetchModules={getModules}
          onRelaunchAsAdmin={relaunchAsAdmin}
          onKillProcess={killProcess}
          onKillTree={killProcessTree}
          onSetPriority={setProcessPriority}
          onOpenFileLocation={openFileLocation}
        />
      )}
    </div>
  )
}
