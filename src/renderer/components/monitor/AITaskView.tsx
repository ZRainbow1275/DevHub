import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAITasks } from '../../hooks/useAITasks'
import { useAliasStore } from '../../stores/aliasStore'
import { useToast } from '../ui/Toast'
import { useT } from '../../hooks/useT'
import { AITask, AITaskHistory, AIToolType, AIWindowAlias, isAIWorkingTask } from '@shared/types-extended'
import { assertProgressInvariant, deriveProgress, toDerivableProgressState, type DerivableProgressState, type DerivedProgress } from '@shared/detection/derive-progress'
import { AIWindowAliasEditor } from './AIWindowAlias'
import { AIProgressTimeline } from './AIProgressTimeline'
import { ProgressBar } from './ai-task/ProgressBar'
import { formatDuration, formatDurationCN } from '../../utils/formatDuration'
import { formatBytes } from '../../utils/formatNumber'
import { AIToolBrandLogo } from '../icons/AIToolBrandLogo'
import { AIIcon, RefreshIcon, LightningIcon, CheckIcon, AlertIcon, ClockIcon, CloseIcon } from '../icons'
import { Icon } from '../icon'
import { RequestContinueToggle } from '../inject/RequestContinueToggle'
import { useRequestContinue } from '../inject/useRequestContinue'
import { REQUEST_CONTINUE_ARM_EVENT, REQUEST_CONTINUE_DISARM_EVENT, type RequestContinueArmEventDetail } from '../inject/request-continue-events'
import { StatCard } from '../ui/StatCard'
import { PanelDetachButton } from '../popout/PanelDetachButton'
import { serializeDetachTarget, type DetachableViewProps } from '../popout/detachable-registry'
import { useTabSessionStore } from '../../stores/tabSessionStore'
import type { TranslationKey } from '../../i18n/keys'
import { ResizableDetailSurface } from './ResizableDetailSurface'
import type { PopoutTarget } from '@shared/schemas/r8-runtime'

const AITerminalPanel = lazy(() => import('./AITerminalPanel').then(module => ({
  default: module.AITerminalPanel
})))

const TOOL_INFO: Record<AIToolType, { name: string; accentClass: string }> = {
  'codex': { name: 'Codex', accentClass: 'text-green-400' },
  'claude-code': { name: 'Claude Code', accentClass: 'text-orange-400' },
  'gemini-cli': { name: 'Gemini CLI', accentClass: 'text-blue-400' },
  'antigravity': { name: 'Antigravity', accentClass: 'text-blue-400' },
  'cursor': { name: 'Cursor', accentClass: 'text-purple-400' },
  'opencode': { name: 'OpenCode', accentClass: 'text-cyan-400' },
  'aider': { name: 'Aider', accentClass: 'text-emerald-400' },
  'windsurf': { name: 'Windsurf', accentClass: 'text-teal-400' },
  'continue-dev': { name: 'Continue', accentClass: 'text-indigo-400' },
  'cline': { name: 'Cline', accentClass: 'text-rose-400' },
  'other': { name: 'Other', accentClass: 'text-gray-400' }
}

const STATE_INFO: Record<DerivableProgressState, { labelKey: TranslationKey; fallback: string; color: string; bgColor: string }> = {
  'initializing': { labelKey: 'monitor.aiTask.state.initializing', fallback: 'Initializing', color: 'text-info', bgColor: 'bg-info/10' },
  'thinking': { labelKey: 'monitor.aiTask.state.thinking', fallback: 'Thinking', color: 'text-blue-400', bgColor: 'bg-blue-500/10' },
  'receiving-input': { labelKey: 'monitor.aiTask.state.receivingInput', fallback: 'Receiving input', color: 'text-info', bgColor: 'bg-info/10' },
  'coding': { labelKey: 'monitor.aiTask.state.coding', fallback: 'Coding', color: 'text-green-400', bgColor: 'bg-green-500/10' },
  'compiling': { labelKey: 'monitor.aiTask.state.compiling', fallback: 'Compiling', color: 'text-orange-400', bgColor: 'bg-orange-500/10' },
  'validating': { labelKey: 'monitor.aiTask.state.validating', fallback: 'Validating', color: 'text-info', bgColor: 'bg-info/10' },
  'waiting-input': { labelKey: 'monitor.aiTask.state.waitingInput', fallback: 'Waiting for input', color: 'text-warning', bgColor: 'bg-warning/10' },
  'awaiting-human': { labelKey: 'monitor.aiTask.state.awaitingHuman', fallback: 'Awaiting human', color: 'text-warning', bgColor: 'bg-warning/10' },
  'stuck': { labelKey: 'monitor.aiTask.state.stuck', fallback: 'Possibly stalled', color: 'text-warning', bgColor: 'bg-warning/10' },
  'completed': { labelKey: 'monitor.aiTask.state.completed', fallback: 'Completed', color: 'text-accent-300', bgColor: 'bg-accent/10' },
  'error': { labelKey: 'monitor.aiTask.state.error', fallback: 'Error', color: 'text-error', bgColor: 'bg-error/10' },
  'idle': { labelKey: 'monitor.aiTask.state.idle', fallback: 'Idle', color: 'text-text-muted', bgColor: 'bg-surface-700' }
}

const UNCONFIRMED_STATE_INFO = {
  labelKey: 'monitor.aiTask.state.unconfirmed',
  fallback: 'Unconfirmed',
  color: 'text-warning',
  bgColor: 'bg-warning/10'
} satisfies { labelKey: TranslationKey; fallback: string; color: string; bgColor: string }

type AITaskActiveViewMode = 'cards' | 'list' | 'detail'

const ACTIVE_VIEW_MODES: Array<{ mode: AITaskActiveViewMode; labelKey: TranslationKey; fallback: string }> = [
  { mode: 'cards', labelKey: 'monitor.aiTask.view.cards', fallback: 'Cards' },
  { mode: 'list', labelKey: 'monitor.aiTask.view.list', fallback: 'List' },
  { mode: 'detail', labelKey: 'monitor.aiTask.view.detail', fallback: 'Detail' }
]

const RESOURCE_SAMPLE_MAX_AGE_MS = 5_000

function resolveProgressState(task: Pick<AITask, 'monitorState' | 'status'>): DerivableProgressState {
  return toDerivableProgressState(task.status.state, task.status.phase, task.monitorState)
}

function isExternallyUnconfirmedState(
  task: AITask,
  progressState: DerivableProgressState
): boolean {
  const settledPhase = task.contentSignal?.available === true && (
    task.contentSignal.phase === 'idle'
    || task.contentSignal.phase === 'waiting-input'
    || task.contentSignal.phase === 'completed'
    || task.contentSignal.phase === 'error'
  )
  return task.identitySource !== 'managed-terminal'
    && progressState === 'idle'
    && task.everActive !== true
    && !settledPhase
}

function isExternallyUnconfirmedTask(task: AITask): boolean {
  return isExternallyUnconfirmedState(task, resolveProgressState(task))
}

function stateInfoForTask(task: AITask, progressState = resolveProgressState(task)) {
  return isExternallyUnconfirmedState(task, progressState)
    ? UNCONFIRMED_STATE_INFO
    : STATE_INFO[progressState]
}

function currentTaskResources(task: AITask, now: number): { cpu: number | null; memoryMB: number | null; processCount: number | null } {
  const updatedAt = task.metrics.resourceUpdatedAt
  const age = updatedAt === undefined ? Number.POSITIVE_INFINITY : now - updatedAt
  const fresh = Number.isFinite(updatedAt) && age >= 0 && age <= RESOURCE_SAMPLE_MAX_AGE_MS
  const cpu = task.metrics.currentCpu
  const memory = task.metrics.currentMemoryMB
  const processCount = task.metrics.processCount
  return {
    cpu: fresh && cpu !== undefined && Number.isFinite(cpu) && cpu >= 0 ? cpu : null,
    memoryMB: fresh && memory !== undefined && Number.isFinite(memory) && memory >= 0 ? memory : null,
    processCount: fresh && processCount !== undefined && Number.isInteger(processCount) && processCount > 0 ? processCount : null
  }
}

function resourceLabel(task: AITask, now: number, unavailableLabel: string): string {
  const { cpu, memoryMB } = currentTaskResources(task, now)
  return `${cpu === null ? unavailableLabel : `${cpu.toFixed(1)}%`} / ${memoryMB === null ? unavailableLabel : formatBytes(memoryMB)}`
}

// source: 01-spec §3.2/§3.4 — compact R9 detection badges on the monitor card (icon tokens, no emoji).
// Surfaces ever-active gate state, the spinner BUSY veto, and content-read availability. Reads the
// additive AITask fields directly; renders nothing until any signal is present.
function R9DetectionBadges({ task }: { task: AITask }) {
  const { t } = useT()
  const everActive = task.everActive
  const content = task.contentSignal
  const suppressed = task.detectionSignals?.activeIndicators?.includes('SUPPRESS_FALSE_COMPLETE')
  const spinner = content?.spinnerPresent
  if (everActive === undefined && !content && !suppressed) return null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] font-mono" data-r9-detection-badges>
      {everActive === false && (
        <span className="inline-flex items-center gap-1 text-warning" title={t('monitor.aiTask.detection.noActivityTitle', 'No real activity observed; completion is gated to prevent startup false positives')} data-r9-launched-idle>
          <ClockIcon size={11} />{t('monitor.aiTask.detection.launched', 'Launched')}
        </span>
      )}
      {everActive === true && (
        <span className="inline-flex items-center gap-1 text-text-muted" title={`${t('monitor.aiTask.detection.everActiveTitle', 'Previously active')} (${task.everActiveReason ?? 'active'})`} data-r9-ever-active>
          <LightningIcon size={11} />{t('monitor.aiTask.detection.everActive', 'Previously active')}
        </span>
      )}
      {spinner && (
        <span className="inline-flex items-center gap-1 text-info" title={t('monitor.aiTask.detection.spinnerTitle', 'An active spinner suppresses completion')} data-r9-spinner>
          <RefreshIcon size={11} />{t('monitor.aiTask.detection.inProgress', 'In progress')}
        </span>
      )}
      {suppressed && (
        <span className="inline-flex items-center gap-1 text-warning" title={t('monitor.aiTask.detection.suppressedTitle', 'Startup false completion was suppressed')} data-r9-suppressed>
          <AlertIcon size={11} />{t('monitor.aiTask.detection.suppressed', 'False completion suppressed')}
        </span>
      )}
      {content && !content.available && (
        <span className="text-text-tertiary" title={t('monitor.aiTask.detection.screenUnavailableTitle', 'Screen content is unavailable; title and CPU evidence are used instead')}>{t('monitor.aiTask.detection.screenDegraded', 'Screen fallback')}</span>
      )}
    </div>
  )
}

function getExplicitProgressPercentage(task: AITask): number | undefined {
  const estimate = task.status.progressEstimate
  return estimate?.basis === 'explicit' ? estimate.percentage : undefined
}

function getDerivedProgress(
  state: DerivableProgressState,
  task: AITask,
): DerivedProgress {
  const derived = deriveProgress(state, {
    explicitPercentage: getExplicitProgressPercentage(task),
    confidence: task.status.progressEstimate?.confidence ?? task.detectionSignals?.phaseConfidence,
  })

  assertProgressInvariant(state, derived)
  return derived
}

function localizeDerivedProgress(
  derived: DerivedProgress,
  state: DerivableProgressState,
  t: ReturnType<typeof useT>['t'],
): DerivedProgress {
  const stateInfo = STATE_INFO[state]
  const confidenceRange = derived.confidenceRange
    ? {
        ...derived.confidenceRange,
        label: t('monitor.aiTask.progress.approxRange', 'Approx. {{min}}%-{{max}}%')
          .replace('{{min}}', String(derived.confidenceRange.min))
          .replace('{{max}}', String(derived.confidenceRange.max)),
      }
    : undefined

  return {
    ...derived,
    label: t(stateInfo.labelKey, stateInfo.fallback),
    ...(confidenceRange ? { confidenceRange } : {}),
  }
}

function taskDisplayName(task: AITask, existingAlias: AIWindowAlias | undefined, fallback: string): string {
  return task.alias || existingAlias?.alias || task.autoName || fallback
}

type AITaskPresentationIdentity = Extract<PopoutTarget, { kind: 'ai-task' }>

function taskPresentationIdentity(task: AITask): AITaskPresentationIdentity {
  return {
    kind: 'ai-task',
    taskId: task.id,
    taskStartedAt: task.startTime,
    ...(task.managedSessionId ? { managedSessionId: task.managedSessionId } : {})
  }
}

function taskDetachTarget(task: AITask): string {
  return serializeDetachTarget({
    kind: 'taskId',
    value: task.id,
    taskStartedAt: task.startTime
  })
}

function taskIdentityContextName(task: AITask): string | null {
  const normalized = task.workingDir?.trim().replace(/[\\/]+$/, '')
  if (normalized) return normalized.split(/[\\/]/).at(-1) || null
  if (!task.windowHwnd) return null
  const currentAction = task.status.currentAction?.trim()
  if (!currentAction || !/\bAction Required\s*\|/i.test(currentAction)) return null
  return currentAction
    .replace(/^\[[^\]]*\]\s*Action Required\s*\|\s*/i, '')
    .replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*/u, '')
    || null
}

function taskCurrentActivity(task: AITask): string | null {
  const activity = task.status.currentAction?.trim()
  if (!activity || /\bAction Required\s*\|/i.test(activity)) return null
  return activity
}

interface TaskListRowProps {
  task: AITask
  now: number
  isSelected: boolean
  onSelect: () => void
  onOpenWindow: () => void
  existingAlias?: AIWindowAlias
}

const TaskListRow = memo(function TaskListRow({ task, now, isSelected, onSelect, onOpenWindow, existingAlias }: TaskListRowProps) {
  const { t } = useT()
  const toolInfo = TOOL_INFO[task.toolType]
  const progressState = resolveProgressState(task)
  const stateInfo = stateInfoForTask(task, progressState)
  const displayAlias = taskDisplayName(task, existingAlias, toolInfo.name)
  const cwdName = taskIdentityContextName(task)
  const derivedProgress = localizeDerivedProgress(
    getDerivedProgress(progressState, task),
    progressState,
    t,
  )

  return (
    <button
      type="button"
      onClick={onSelect}
      onDoubleClick={onOpenWindow}
      aria-pressed={isSelected}
      data-testid={`ai-task-list-row-${task.id}`}
      data-view-kind="list"
      data-state={progressState}
      className={`
        grid w-full grid-cols-[minmax(0,1.4fr)_110px_90px_120px] items-center gap-3
        radius-md border px-3 py-2 text-left transition-colors
        ${isSelected
          ? 'border-accent/50 bg-surface-700'
          : 'border-surface-700 bg-surface-800 hover:border-surface-600'
        }
      `}
    >
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-text-primary">{displayAlias}</span>
        <span className="block truncate text-xs text-text-muted" title={task.workingDir ?? task.status.currentAction}>
          {toolInfo.name}{cwdName ? ` · ${cwdName}` : ''} · PID {task.pid}
        </span>
      </span>
      <span className={`justify-self-start rounded px-2 py-0.5 text-xs ${stateInfo.bgColor} ${stateInfo.color}`}>
        {t(stateInfo.labelKey, stateInfo.fallback)}
      </span>
      <span className="text-xs font-mono text-text-secondary">
        {derivedProgress.percentage == null ? '--' : `${Math.round(derivedProgress.percentage)}%`}
      </span>
      <span data-testid="ai-task-list-resource" className="text-xs font-mono text-text-muted" title={t('monitor.aiTask.resource.title', 'Current session process-tree CPU and memory')}>
        {resourceLabel(task, now, t('monitor.aiTask.resource.unavailable', 'Unavailable'))}
      </span>
    </button>
  )
})

interface TaskDetailPanelProps {
  task: AITask
  now: number
  onSaveAlias: (alias: AIWindowAlias) => void
  onClose: () => void
  existingAlias?: AIWindowAlias
}

const TaskDetailPanel = memo(function TaskDetailPanel({ task, now, onSaveAlias, onClose, existingAlias }: TaskDetailPanelProps) {
  const { t, locale } = useT()
  const toolInfo = TOOL_INFO[task.toolType]
  const progressState = resolveProgressState(task)
  const stateInfo = stateInfoForTask(task, progressState)
  const displayAlias = taskDisplayName(task, existingAlias, toolInfo.name)
  const derivedProgress = localizeDerivedProgress(
    getDerivedProgress(progressState, task),
    progressState,
    t,
  )
  const separator = locale === 'zh-CN' ? '：' : ': '
  const resources = currentTaskResources(task, now)

  return (
    <section
      className="h-full min-h-0 space-y-4 overflow-y-auto overscroll-contain bg-surface-800 p-4"
      data-testid="ai-task-detail-panel"
      data-detail-scroll-body="true"
      data-task-id={task.id}
      data-view-kind="detail"
      data-state={progressState}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <AIToolBrandLogo toolType={task.toolType} title={toolInfo.name} size={20} />
            <h3 className="truncate text-sm font-semibold text-text-primary">{displayAlias}</h3>
            <span className={`rounded px-2 py-0.5 text-xs ${stateInfo.bgColor} ${stateInfo.color}`}>
              {t(stateInfo.labelKey, stateInfo.fallback)}
            </span>
          </div>
          <div className="mt-2 grid gap-1 text-xs text-text-muted sm:grid-cols-2">
            <span>{t('monitor.aiTask.detail.tool', 'Tool')}{separator}{toolInfo.name}</span>
            <span>PID{separator}{task.pid}</span>
            <span>{t('monitor.aiTask.detail.window', 'Window')}{separator}{task.windowHwnd ?? t('monitor.aiTask.detail.unbound', 'Unbound')}</span>
            <span>{t('monitor.aiTask.detail.outputLines', 'Output lines')}{separator}{task.metrics.outputLineCount}</span>
            <span data-testid="ai-task-detail-cpu">{t('monitor.aiTask.resource.currentCpu', 'Current CPU')}{separator}{resources.cpu === null ? t('monitor.aiTask.resource.unavailable', 'Unavailable') : `${resources.cpu.toFixed(1)}%`}</span>
            <span data-testid="ai-task-detail-memory">{t('monitor.aiTask.resource.currentMemory', 'Current memory')}{separator}{resources.memoryMB === null ? t('monitor.aiTask.resource.unavailable', 'Unavailable') : formatBytes(resources.memoryMB)}</span>
            <span data-testid="ai-task-detail-process-count">{t('monitor.aiTask.resource.processTree', 'Process tree')}{separator}{resources.processCount === null ? t('monitor.aiTask.resource.unavailable', 'Unavailable') : t('monitor.aiTask.resource.processCount', '{{count}} processes').replace('{{count}}', String(resources.processCount))}</span>
            <span>{t('monitor.aiTask.detail.currentAction', 'Current action')}{separator}{taskCurrentActivity(task) ?? derivedProgress.label ?? t('monitor.aiTask.detail.notReported', 'Not reported')}</span>
            <span>{t('monitor.aiTask.detail.recentActivity', 'Recent activity')}{separator}{t('monitor.aiTask.detail.ago', '{{duration}} ago').replace('{{duration}}', formatDuration(Math.max(0, Date.now() - task.status.lastActivity)))}</span>
          </div>
        </div>
        <div className="flex flex-shrink-0 items-start gap-2">
          <AIWindowAliasEditor
            task={task}
            existingAlias={existingAlias}
            onSave={onSaveAlias}
            onCancel={() => undefined}
          />
          {task.identitySource === 'managed-terminal' && (
            <>
              <PanelDetachButton
                surface="ai-task-detail"
                target={taskDetachTarget(task)}
                targetIdentity={taskPresentationIdentity(task)}
                testId="ai-task-detail-panel-independent-window"
                className="btn-icon-sm text-text-muted hover:text-accent"
              />
            </>
          )}
          <button
            type="button"
            data-testid="ai-task-detail-close"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
            className="btn-icon-sm text-text-muted hover:text-text-primary"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      <ProgressBar
        derived={derivedProgress}
        state={progressState}
      />
      <R9DetectionBadges task={task} />

      <AIProgressTimeline
        taskId={task.id}
        taskAlias={displayAlias}
        cpuHistory={task.metrics.cpuHistory}
      />
    </section>
  )
})

interface TaskCardProps {
  task: AITask
  now: number
  isSelected: boolean
  onSelect: () => void
  onOpenWindow: () => void
  onSaveAlias: (alias: AIWindowAlias) => void
  onOpenTerminal: () => void
  existingAlias?: AIWindowAlias
}

const TaskCard = memo(function TaskCard({ task, now, isSelected, onSelect, onOpenWindow, onSaveAlias, onOpenTerminal, existingAlias }: TaskCardProps) {
  const { t } = useT()
  const { showToast } = useToast()
  // source: 0602/05-spec §6 — entry point #2: AITaskView "Save as tab" action -> tab:capture-current.
  const captureCurrent = useTabSessionStore(state => state.captureCurrent)
  const toolInfo = TOOL_INFO[task.toolType]
  const [isEditingAlias, setIsEditingAlias] = useState(false)
  const [showTimeline, setShowTimeline] = useState(false)

  const handleSaveAsTab = useCallback(async (event: React.MouseEvent) => {
    event.stopPropagation()
    // Prefer the tracker-verified live-session cwd. Older rows can still use their persisted alias cwd;
    // neither path fabricates a directory (R7-NO-MOCK).
    const cwd = task.workingDir ?? existingAlias?.matchCriteria.workingDir ?? ''
    if (cwd.length === 0) {
      showToast('warning', t('monitor.aiTask.action.saveTabMissingCwd', 'This task has no working directory and cannot be saved as a tab'))
      return
    }
    const session = await captureCurrent({
      toolType: task.toolType,
      cwd,
      launchArgs: [],
      extraArgs: [],
      launchTarget: 'managed-workspace',
      ...(task.profileId ? { profileId: task.profileId } : {})
    })
    showToast(
      session ? 'success' : 'error',
      session
        ? t('monitor.aiTask.action.savedAsTab', 'Saved as tab: {{name}}').replace('{{name}}', session.label)
        : t('monitor.aiTask.action.saveTabFailed', 'Failed to save as tab')
    )
  }, [existingAlias?.matchCriteria.workingDir, task.profileId, task.toolType, task.workingDir, captureCurrent, showToast, t])
  const progressState = resolveProgressState(task)
  const stateInfo = stateInfoForTask(task, progressState)

  const duration = Math.max(0, now - task.startTime)

  const persistedAlias = task.alias || existingAlias?.alias
  const displayAlias = taskDisplayName(task, existingAlias, toolInfo.name)
  const cwdName = taskIdentityContextName(task)
  const currentActivity = taskCurrentActivity(task)
  const aliasColor = task.aliasColor || existingAlias?.color
  const derivedProgress = localizeDerivedProgress(
    getDerivedProgress(progressState, task),
    progressState,
    t,
  )
  const shouldShowProgress = derivedProgress.mode === 'determinate'
  const isActiveState = progressState === 'initializing' || progressState === 'thinking' || progressState === 'receiving-input' || progressState === 'coding' || progressState === 'compiling' || progressState === 'validating'
  const opensManagedTerminal = task.identitySource === 'managed-terminal'
  const terminalActionLabel = opensManagedTerminal
    ? t('monitor.aiTerminal.connectShort', 'Terminal')
    : t('monitor.aiTerminal.focusExternal', 'Recall original window')
  const progressFillStyle = aliasColor && derivedProgress.accentColor === 'active'
    ? { backgroundColor: aliasColor }
    : undefined

  return (
    <div
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        onSelect()
      }}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button, input, textarea, select, [contenteditable="true"]')) return
        onOpenWindow()
      }}
      data-testid="ai-task-card"
      data-state={progressState}
      data-progress-mode={derivedProgress.mode}
      data-progress-pct={derivedProgress.percentage ?? ''}
      role="article"
      tabIndex={0}
      aria-label={t('monitor.aiTask.cardAriaLabel', '{{name}}, process {{pid}}')
        .replace('{{name}}', displayAlias)
        .replace('{{pid}}', String(task.pid))}
      className={`
        group monitor-card cursor-pointer border-l-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent
        ${isSelected
          ? 'border-l-accent bg-surface-750'
          : 'border-l-blue-500'
        }
      `}
    >
      <div className="ai-task-card-header flex min-w-0 items-start justify-between gap-4">
        <div className="ai-task-card-identity flex min-w-0 items-start gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center radius-sm border border-surface-600 bg-surface-800"
            title={toolInfo.name}
          >
            <AIToolBrandLogo toolType={task.toolType} title={toolInfo.name} size={20} />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              {displayAlias !== toolInfo.name ? (
                <>
                  <span
                    className="min-w-0 truncate text-sm font-semibold"
                    style={{ color: aliasColor ?? undefined }}
                  >
                    {displayAlias}
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-xs text-text-tertiary">
                    {toolInfo.name}
                  </span>
                </>
              ) : (
                <span className={`min-w-0 truncate text-sm font-semibold ${toolInfo.accentClass}`}>
                  {toolInfo.name}
                </span>
              )}
              <span className={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-xs ${stateInfo.bgColor} ${stateInfo.color}`}>
                {t(stateInfo.labelKey, stateInfo.fallback)}
              </span>
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs text-text-muted">
              <button
                type="button"
                className="font-mono hover:text-accent"
                onClick={(event) => {
                  event.stopPropagation()
                  onOpenTerminal()
                }}
                title={opensManagedTerminal
                  ? t('monitor.aiTerminal.connectPid', 'Connect this PID console')
                  : t('monitor.aiTerminal.focusExternal', 'Recall original window')}
              >
                PID: {task.pid}
              </button>
              {cwdName && (
                <span className="min-w-0 truncate" title={task.workingDir ?? task.status.currentAction}>{cwdName}</span>
              )}
              <span>{t('monitor.aiTask.runtime.duration', 'Runtime')}: {formatDuration(duration)}</span>
            </div>
          </div>
        </div>

        <div className="ai-task-card-actions flex min-w-0 shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="ai-progress-timeline-toggle"
            aria-label={showTimeline
              ? t('monitor.aiTask.hideTimeline', 'Hide Timeline')
              : t('monitor.aiTask.timeline', 'Timeline')}
            onClick={(e) => {
              e.stopPropagation()
              setShowTimeline(!showTimeline)
            }}
            className="ai-task-card-action whitespace-nowrap px-2 py-1 text-xs text-text-muted hover:text-text-primary
                       hover:bg-surface-600 rounded transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            title={t('monitor.aiTask.progressTimeline', 'Progress Timeline')}
          >
            {showTimeline ? t('monitor.aiTask.hideTimeline', 'Hide Timeline') : t('monitor.aiTask.timeline', 'Timeline')}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setIsEditingAlias(!isEditingAlias)
            }}
            className="ai-task-card-action whitespace-nowrap px-2 py-1 text-xs text-text-muted hover:text-text-primary
                       hover:bg-surface-600 rounded transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            title={persistedAlias
              ? t('monitor.aiTask.action.editAlias', 'Edit alias')
              : t('monitor.aiTask.action.setAlias', 'Set alias')}
          >
            {persistedAlias
              ? t('monitor.aiTask.action.edit', 'Edit')
              : t('monitor.aiTask.action.name', 'Name')}
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              onOpenTerminal()
            }}
            className="ai-task-card-action inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 text-xs text-text-muted hover:text-accent hover:bg-surface-600 rounded transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            title={terminalActionLabel}
          >
            <Icon token={opensManagedTerminal ? 'lucide:SquareTerminal' : 'lucide:ExternalLink'} decorative size={12} />
            <span>{terminalActionLabel}</span>
          </button>
          <button
            type="button"
            data-testid="ai-task-save-as-tab"
            onClick={(e) => { void handleSaveAsTab(e) }}
            className="ai-task-card-action inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 text-xs text-text-muted hover:text-accent
                       hover:bg-surface-600 rounded transition-colors opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            title={t('monitor.aiTask.action.saveAsTab', 'Save as tab')}
          >
            <Icon token="lucide:Bookmark" decorative size={12} />
            <span>{t('monitor.aiTask.action.saveAsTab', 'Save as tab')}</span>
          </button>
          {/* source: 0602/01-spec §3.8/§5 — entry point #1: arm/disarm 请继续 (default OFF, first-time consent). */}
          {task.identitySource === 'managed-terminal' && task.managedSessionId && (
            <span className="ai-task-card-action shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
              <RequestContinueToggle
                taskKey={task.id}
                targetAlias={task.alias || existingAlias?.alias || task.autoName || task.id}
                cwd={task.workingDir ?? existingAlias?.matchCriteria.workingDir ?? null}
              />
            </span>
          )}
          <div className="ai-task-card-resource shrink-0 whitespace-nowrap text-right">
            <div data-testid="ai-task-card-resource-value" className="text-xs text-text-tertiary">
              {t('monitor.aiTask.resource.cpuMemory', 'CPU / memory')}: {resourceLabel(task, now, t('monitor.aiTask.resource.unavailable', 'Unavailable'))}
            </div>
            {isActiveState && (
              <div className="flex items-center gap-1 mt-1">
                <span className="h-2 w-2 rounded-full bg-success"></span>
                <span className="text-xs text-success">{t('monitor.aiTask.runtime.active', 'Active')}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {currentActivity && (
        <div className="mt-2 flex min-w-0 items-center gap-2 border-l-2 border-surface-500 pl-2 text-xs text-text-secondary">
          <Icon token="lucide:Activity" decorative size={12} />
          <span className="min-w-0 truncate" title={currentActivity}>{currentActivity}</span>
        </div>
      )}

      {shouldShowProgress && (
        <ProgressBar
          derived={derivedProgress}
          fillStyle={progressFillStyle}
          showLabel={false}
          state={progressState}
        />
      )}

      {/* Alias color indicator bar (only when no progress bar) */}
      {aliasColor && !shouldShowProgress && (
        <div
          className="h-0.5 mt-2 rounded-full opacity-60"
          style={{ backgroundColor: aliasColor }}
        />
      )}

      {/* Inline alias editor */}
      {isEditingAlias && (
        <AIWindowAliasEditor
          task={task}
          existingAlias={existingAlias}
          onSave={(alias) => {
            onSaveAlias(alias)
            setIsEditingAlias(false)
          }}
          onCancel={() => setIsEditingAlias(false)}
        />
      )}

      {/* Progress Timeline */}
      {showTimeline && (
        <div className="mt-3">
          <AIProgressTimeline
            taskId={task.id}
            taskAlias={displayAlias}
          />
        </div>
      )}
    </div>
  )
})

interface HistoryItemProps {
  entry: AITaskHistory
  selected: boolean
}

const HistoryItem = memo(function HistoryItem({ entry, selected }: HistoryItemProps) {
  const { t, locale } = useT()
  const toolInfo = TOOL_INFO[entry.toolType]

  const statusColor = {
    'completed': 'text-success',
    'error': 'text-error',
    'cancelled': 'text-warning'
  }[entry.status] ?? 'text-text-muted'

  return (
    <div
      className={`p-3 bg-surface-800 radius-md border transition-colors ${selected ? 'border-accent' : 'border-transparent hover:border-surface-600'}`}
      data-ai-history-selected={selected ? 'true' : undefined}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center radius-sm border border-surface-600 bg-surface-800">
            <AIToolBrandLogo toolType={entry.toolType} title={toolInfo.name} size={16} />
          </div>
          <div>
            <span className={`text-sm font-medium ${toolInfo.accentClass}`}>
              {toolInfo.name}
            </span>
            <div className="text-xs text-text-muted mt-0.5">
              {new Date(entry.startTime).toLocaleString()}
            </div>
          </div>
        </div>
        <div className="text-right">
          <span className={`text-xs ${statusColor}`}>
            {entry.status === 'completed'
              ? t('monitor.aiTask.history.completed', 'Completed')
              : entry.status === 'error'
                ? t('monitor.aiTask.history.error', 'Error')
                : t('monitor.aiTask.history.cancelled', 'Cancelled')}
          </span>
          <div className="text-xs text-text-tertiary mt-0.5">
            {t('monitor.aiTask.history.duration', 'Duration')}: {locale === 'zh-CN' ? formatDurationCN(entry.duration) : formatDuration(entry.duration)}
          </div>
        </div>
      </div>
    </div>
  )
})

interface AITaskViewProps extends DetachableViewProps {
  openManagedSessionId?: string
  onManagedSessionConsumed?: () => void
  active?: boolean
}

export function AITaskView({
  initialTarget,
  onContentReady,
  onRequestClose,
  openManagedSessionId,
  onManagedSessionConsumed,
  active = true
}: AITaskViewProps = {}) {
  const { t, locale } = useT()
  const {
    activeTasks,
    history,
    statistics,
    selectedTaskId,
    selectedHistoryEventId,
    fetchActiveTasks,
    loadInitialTasks,
    fetchHistory,
    fetchStatistics,
    selectTask
  } = useAITasks(active)

  const { aliases, saveAlias } = useAliasStore()
  const { showToast } = useToast()
  const [viewTab, setViewTab] = useState<'active' | 'history' | 'stats'>('active')
  const [activeViewMode, setActiveViewMode] = useState<AITaskActiveViewMode>('cards')
  const [terminalTaskId, setTerminalTaskId] = useState<string | null>(null)
  const [terminalManagedSessionId, setTerminalManagedSessionId] = useState<string | null>(
    openManagedSessionId?.trim() || null
  )
  const handledInitialTargetRef = useRef<string | null>(null)
  const historyListRef = useRef<HTMLDivElement>(null)
  const [clockNow, setClockNow] = useState(Date.now())
  const [initialLoadReady, setInitialLoadReady] = useState(false)
  const initialLoadAttemptedRef = useRef(false)
  const initialTaskId = initialTarget?.kind === 'taskId' ? initialTarget.value : null
  const initialTaskStartedAt = initialTarget?.kind === 'taskId'
    ? initialTarget.taskStartedAt
    : undefined
  const initialManagedSessionId = initialTarget?.targetIdentity?.kind === 'ai-task'
    ? initialTarget.targetIdentity.managedSessionId
    : undefined
  const initialTargetTask = useMemo(() => (
    initialTaskId
      ? activeTasks.find(task => task.id === initialTaskId) ?? null
      : null
  ), [activeTasks, initialTaskId])
  const initialTaskGenerationMismatch = Boolean(
    initialTargetTask
    && (
      (initialTaskStartedAt !== undefined && initialTargetTask.startTime !== initialTaskStartedAt)
      || (initialTaskStartedAt === undefined && initialTargetTask.identitySource === 'managed-terminal')
      || (initialManagedSessionId !== undefined && initialTargetTask.managedSessionId !== initialManagedSessionId)
    )
  )
  const initialTargetKey = initialTaskId
    ? `${initialTaskId}:${initialTaskStartedAt ?? 'legacy'}:${initialManagedSessionId ?? 'no-session'}`
    : null
  const focusExternalTask = useCallback(async (task: AITask) => {
    const focus = window.devhub?.aiTask?.focus
    if (!focus) {
      showToast('error', t('monitor.aiTerminal.focusExternalFailed'))
      return
    }
    try {
      const result = await focus({ taskId: task.id, taskStartedAt: task.startTime })
      showToast(
        result.success ? 'success' : 'error',
        result.success
          ? t('monitor.aiTerminal.focusedExternal')
          : (result.error ?? t('monitor.aiTerminal.focusExternalFailed'))
      )
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [showToast, t])

  // Only an exact managed generation becomes an in-app terminal.
  // Legacy external targets recall their native HWND and never mount a duplicate terminal shell.
  useEffect(() => {
    if (!initialTaskId || !initialTargetKey) return
    if (initialTaskGenerationMismatch) {
      setTerminalManagedSessionId(null)
      setTerminalTaskId(null)
      handledInitialTargetRef.current = initialTargetKey
      return
    }
    if (!initialTargetTask || handledInitialTargetRef.current === initialTargetKey) return
    handledInitialTargetRef.current = initialTargetKey
    selectTask(initialTargetTask.id)
    setTerminalManagedSessionId(initialManagedSessionId ?? initialTargetTask.managedSessionId ?? null)
    if (initialTargetTask.identitySource !== 'managed-terminal') {
      setTerminalTaskId(null)
      void focusExternalTask(initialTargetTask)
      return
    }
    setTerminalTaskId(initialTargetTask.id)
  }, [focusExternalTask, initialManagedSessionId, initialTargetKey, initialTargetTask, initialTaskGenerationMismatch, initialTaskId, selectTask])

  useEffect(() => {
    const sessionId = openManagedSessionId?.trim()
    if (!sessionId) return
    setViewTab('active')
    setTerminalTaskId(null)
    setTerminalManagedSessionId(sessionId)
    onManagedSessionConsumed?.()
    void fetchActiveTasks()
  }, [fetchActiveTasks, onManagedSessionConsumed, openManagedSessionId])

  const findAliasForTask = useCallback((task: AITask) => {
    return aliases.find(
      (a) =>
        a.matchCriteria.toolType === task.toolType &&
        (a.matchCriteria.pid === task.pid ||
          (a.alias === task.alias))
    )
  }, [aliases])

  const handleSaveAlias = useCallback(async (alias: AIWindowAlias) => {
    const result = await saveAlias(alias)
    if (result) {
      showToast('success', t('monitor.aiTask.alias.saved', 'Alias "{{alias}}" saved').replace('{{alias}}', alias.alias))
    } else {
      showToast('error', t('monitor.aiTask.alias.saveFailed', 'Failed to save alias'))
    }
  }, [saveAlias, showToast, t])

  const selectedActiveTask = useMemo(() => (
    activeTasks.find((task) => task.id === selectedTaskId) ?? activeTasks[0] ?? null
  ), [activeTasks, selectedTaskId])
  const handleOpenTaskWindow = useCallback(async (task: AITask) => {
    selectTask(task.id)
    if (task.identitySource !== 'managed-terminal') {
      await focusExternalTask(task)
      return
    }
    setViewTab('active')
    setTerminalManagedSessionId(task.managedSessionId ?? null)
    setTerminalTaskId(task.id)
  }, [focusExternalTask, selectTask])

  const openTaskTerminal = useCallback((task: AITask) => {
    if (task.identitySource !== 'managed-terminal') {
      void handleOpenTaskWindow(task)
      return
    }
    selectTask(task.id)
    setViewTab('active')
    setTerminalManagedSessionId(task.managedSessionId ?? null)
    setTerminalTaskId(task.id)
  }, [handleOpenTaskWindow, selectTask])

  const terminalTask = useMemo(() => (
    activeTasks.find(task => task.id === terminalTaskId) ?? null
  ), [activeTasks, terminalTaskId])
  const terminalWorkspaceActive = Boolean(terminalTask || terminalManagedSessionId)
  const workingTaskCount = useMemo(() => activeTasks.filter(isAIWorkingTask).length, [activeTasks])
  const unconfirmedTaskCount = useMemo(() => activeTasks.filter(isExternallyUnconfirmedTask).length, [activeTasks])
  const idleTaskCount = activeTasks.length - workingTaskCount - unconfirmedTaskCount
  const displayNow = Math.max(clockNow, Date.now())
  const sessionResourceTotals = activeTasks.reduce((totals, task) => {
    const resources = currentTaskResources(task, displayNow)
    if (resources.cpu === null) {
      totals.cpuComplete = false
    } else {
      totals.cpu += resources.cpu
    }
    if (resources.memoryMB === null) {
      totals.memoryComplete = false
    } else {
      totals.memoryMB += resources.memoryMB
    }
    return totals
  }, { cpu: 0, cpuComplete: true, memoryMB: 0, memoryComplete: true })
  const currentTaskCountByTool = useMemo(() => activeTasks.reduce<Partial<Record<AIToolType, number>>>((counts, task) => {
    counts[task.toolType] = (counts[task.toolType] ?? 0) + 1
    return counts
  }, {}), [activeTasks])
  useEffect(() => {
    if (!terminalTask) return
    setTerminalManagedSessionId(
      terminalTask.identitySource === 'managed-terminal'
        ? terminalTask.managedSessionId ?? null
        : null
    )
  }, [terminalTask])

  useEffect(() => {
    if (!terminalManagedSessionId) return
    const matchedTask = activeTasks.find(task => task.managedSessionId === terminalManagedSessionId)
    if (!matchedTask) return
    selectTask(matchedTask.id)
    setTerminalTaskId(matchedTask.id)
  }, [activeTasks, selectTask, terminalManagedSessionId])

  const closeTerminalWorkspace = useCallback(() => {
    if (onRequestClose) {
      onRequestClose()
      return
    }
    setTerminalTaskId(null)
    setTerminalManagedSessionId(null)
  }, [onRequestClose])

  const closeTaskDetail = useCallback(() => {
    if (onRequestClose) {
      onRequestClose()
      return
    }
    setActiveViewMode('cards')
  }, [onRequestClose])

  // One shared clock replaces one setInterval per task card and expires stale resource samples.
  // Hidden residents, non-current tabs, empty inventories, and the terminal workspace keep it stopped.
  useEffect(() => {
    if (!active || viewTab !== 'active' || terminalWorkspaceActive || activeTasks.length === 0) return
    setClockNow(Date.now())
    const interval = window.setInterval(() => setClockNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [active, activeTasks.length, terminalWorkspaceActive, viewTab])

  // source: 0602/01-spec §3.8/§5 — entry point #3 sink: command-palette 请继续 arm/disarm DOM events.
  // arm selects the target task so the per-card toggle (which owns the first-time consent modal) is the
  // single consent surface (R8-REDUNDANCY-FIRST, no parallel consent); disarm is consent-free.
  const { disarm: disarmRequestContinue } = useRequestContinue()
  useEffect(() => {
    const onArm = (event: Event) => {
      const detail = (event as CustomEvent<RequestContinueArmEventDetail>).detail
      const taskId = detail?.taskKey ?? selectedActiveTask?.id ?? null
      if (taskId) selectTask(taskId)
    }
    const onDisarm = (event: Event) => {
      const detail = (event as CustomEvent<RequestContinueArmEventDetail>).detail
      const taskId = detail?.taskKey ?? selectedActiveTask?.id ?? null
      if (taskId) void disarmRequestContinue(taskId)
    }
    window.addEventListener(REQUEST_CONTINUE_ARM_EVENT, onArm)
    window.addEventListener(REQUEST_CONTINUE_DISARM_EVENT, onDisarm)
    return () => {
      window.removeEventListener(REQUEST_CONTINUE_ARM_EVENT, onArm)
      window.removeEventListener(REQUEST_CONTINUE_DISARM_EVENT, onDisarm)
    }
  }, [selectedActiveTask, selectTask, disarmRequestContinue])

  useEffect(() => {
    if (initialLoadAttemptedRef.current && !active) return
    initialLoadAttemptedRef.current = true
    let disposed = false
    void loadInitialTasks()
      .then(() => {
        if (!disposed) setInitialLoadReady(true)
      })
      .catch(() => undefined)
    return () => { disposed = true }
  }, [active, loadInitialTasks])

  useEffect(() => {
    if (!initialLoadReady || initialTaskGenerationMismatch) return
    if (!initialTaskId || initialTargetTask) onContentReady?.()
  }, [initialLoadReady, initialTargetTask, initialTaskGenerationMismatch, initialTaskId, onContentReady])

  useEffect(() => {
    if (viewTab === 'history') void fetchHistory(50)
    if (viewTab === 'stats') void fetchStatistics()
  }, [fetchHistory, fetchStatistics, viewTab])

  useEffect(() => {
    if (!selectedHistoryEventId) return
    setViewTab('history')
  }, [selectedHistoryEventId])

  useEffect(() => {
    if (viewTab !== 'history' || !selectedHistoryEventId) return
    const frame = window.requestAnimationFrame(() => {
      historyListRef.current
        ?.querySelector('[data-ai-history-selected="true"]')
        ?.scrollIntoView({ block: 'center' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [history, selectedHistoryEventId, viewTab])

  if (initialTaskGenerationMismatch) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-surface-950 p-6" data-testid="ai-task-view">
        <div
          className="max-w-lg border-l-3 border-warning bg-surface-900 p-5 text-text-secondary"
          data-testid="ai-task-stale-generation"
        >
          <div className="mb-2 flex items-center gap-2 font-semibold text-warning">
            <AlertIcon size={18} />
            {t('monitor.aiTask.staleGeneration.title', 'The original AI session has ended')}
          </div>
          <p className="text-sm">
            {t(
              'monitor.aiTask.staleGeneration.description',
              'A newer process generation reused this task id. This window will not attach to the new terminal; reopen it from the current session list.'
            )}
          </p>
        </div>
      </div>
    )
  }

  const content = (
    <div className="relative h-full min-h-0 overflow-hidden flex flex-col bg-surface-950" data-testid="ai-task-view">
      {!terminalWorkspaceActive && (
        <div className="flex-shrink-0 px-5 py-3 border-b-2 border-surface-700 bg-surface-900 relative">
          <div className="absolute inset-0 deco-diagonal opacity-20 pointer-events-none" />
          <div className="ai-task-header-row relative z-10 flex min-w-0 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <h2 className="shrink-0 whitespace-nowrap text-base font-semibold text-text-primary">{t('monitor.aiTask.title', 'AI task tracking')}</h2>
              {activeTasks.length > 0 && (
                <span className="ai-task-summary flex min-w-0 items-center gap-1 truncate whitespace-nowrap rounded bg-accent/10 px-2 py-0.5 text-xs text-accent-300">
                  {workingTaskCount > 0 && <span className="h-2 w-2 rounded-full bg-accent"></span>}
                  {t('monitor.aiTask.summary', '{{total}} sessions · {{working}} working · {{idle}} idle/waiting · {{unconfirmed}} unconfirmed')
                    .replace('{{total}}', String(activeTasks.length))
                    .replace('{{working}}', String(workingTaskCount))
                    .replace('{{idle}}', String(idleTaskCount))
                    .replace('{{unconfirmed}}', String(unconfirmedTaskCount))}
                </span>
              )}
            </div>

            <div className="ai-task-header-actions flex shrink-0 items-center gap-2">
              {/* Tabs */}
              <div className="flex items-center bg-surface-800 radius-md p-0.5" role="group" aria-label={t('monitor.aiTask.title', 'AI task tracking')}>
                <button
                  type="button"
                  aria-pressed={viewTab === 'active'}
                  data-testid="ai-task-section-active"
                  onClick={() => setViewTab('active')}
                  className={`whitespace-nowrap px-3 py-1 text-xs rounded content-tab-transition ${
                    viewTab === 'active'
                      ? 'bg-surface-700 text-text-primary'
                      : 'text-text-muted hover:text-text-secondary'
                  }`}
                >
                  {t('monitor.aiTask.tabs.sessions', 'Sessions ({{count}})').replace('{{count}}', String(activeTasks.length))}
                </button>
                <button
                  type="button"
                  aria-pressed={viewTab === 'history'}
                  data-testid="ai-task-section-history"
                  onClick={() => setViewTab('history')}
                  className={`whitespace-nowrap px-3 py-1 text-xs rounded content-tab-transition ${
                    viewTab === 'history'
                      ? 'bg-surface-700 text-text-primary'
                      : 'text-text-muted hover:text-text-secondary'
                  }`}
                >
                  {t('monitor.aiTask.tabs.history', 'History')}
                </button>
                <button
                  type="button"
                  aria-pressed={viewTab === 'stats'}
                  data-testid="ai-task-section-stats"
                  onClick={() => setViewTab('stats')}
                  className={`whitespace-nowrap px-3 py-1 text-xs rounded content-tab-transition ${
                    viewTab === 'stats'
                      ? 'bg-surface-700 text-text-primary'
                      : 'text-text-muted hover:text-text-secondary'
                  }`}
                >
                  {t('monitor.aiTask.tabs.statistics', 'Statistics')}
                </button>
              </div>

              <button
                onClick={() => {
                  void fetchActiveTasks(true)
                  void fetchHistory(50)
                  void fetchStatistics()
                }}
                className="btn-icon"
                title={t('common.refresh', 'Refresh')}
              >
                <RefreshIcon size={16} />
              </button>

              {selectedActiveTask && (
                <button
                  type="button"
                  onClick={() => {
                    openTaskTerminal(selectedActiveTask)
                  }}
                  className="inline-flex items-center gap-2 border border-surface-600 bg-surface-800 px-3 py-1.5 text-xs text-text-secondary transition-colors hover:border-accent/50 hover:text-accent"
                  title={selectedActiveTask.identitySource === 'managed-terminal'
                    ? t('monitor.aiTerminal.connectSelectedTask', 'Connect the selected AI session terminal')
                    : t('monitor.aiTerminal.focusExternal', 'Recall original window')}
                  data-testid="ai-task-open-terminal"
                >
                  <Icon token={selectedActiveTask.identitySource === 'managed-terminal' ? 'lucide:SquareTerminal' : 'lucide:ExternalLink'} decorative size={14} />
                  <span className="ai-task-connect-label hidden">
                    {selectedActiveTask.identitySource === 'managed-terminal'
                      ? t('monitor.aiTerminal.connectSelected', 'Connect terminal')
                      : t('monitor.aiTerminal.focusExternal', 'Recall original window')}
                  </span>
                </button>
              )}

              {activeViewMode !== 'detail' && selectedActiveTask?.identitySource === 'managed-terminal' && (
                <>
                  <PanelDetachButton
                    surface="ai-task-detail"
                    target={taskDetachTarget(selectedActiveTask)}
                    targetIdentity={taskPresentationIdentity(selectedActiveTask)}
                    testId="ai-task-detail-independent-window"
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {terminalWorkspaceActive ? (
        <div
          className="flex min-h-0 flex-1 flex-col bg-surface-950"
          data-testid="ai-terminal-workspace"
        >
          <nav
            className="flex shrink-0 items-center gap-2 border-b border-surface-700 bg-surface-900 px-3 py-1"
            aria-label={t('monitor.aiTask.tabs.sessions', 'Sessions ({{count}})').replace('{{count}}', String(activeTasks.length))}
          >
            <span className="inline-flex h-6 shrink-0 items-center gap-1 border-l-2 border-accent bg-surface-800 px-2 text-[10px] font-semibold text-accent">
              <Icon token="lucide:PanelsTopLeft" decorative size={13} />
              {activeTasks.length}
            </span>
            <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto" role="tablist">
              {activeTasks.map(task => {
                const selected = task.id === terminalTask?.id
                const alias = taskDisplayName(task, findAliasForTask(task), TOOL_INFO[task.toolType].name)
                const cwdName = taskIdentityContextName(task)
                return (
                  <button
                    key={task.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-testid={`ai-terminal-focus-session-${task.id}`}
                    onClick={() => openTaskTerminal(task)}
                    className={`flex min-w-[112px] max-w-[200px] items-center gap-2 border-l-2 px-2 py-1 text-left transition-colors ${
                      selected
                        ? 'border-accent bg-accent/10 text-text-primary'
                        : 'border-transparent bg-surface-850 text-text-muted hover:border-gold/60 hover:text-text-primary'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isAIWorkingTask(task)
                        ? 'bg-success'
                        : isExternallyUnconfirmedTask(task)
                          ? 'bg-warning'
                          : 'bg-surface-500'
                    }`} />
                    <span className="min-w-0">
                      <span className="block truncate text-[11px] font-semibold">{alias}</span>
                      <span
                        className="block truncate font-mono text-[10px] text-text-tertiary"
                        title={task.workingDir ?? task.status.currentAction}
                      >
                        {cwdName ? `${cwdName} · ` : ''}PID {task.pid}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </nav>
          <div className="min-h-0 flex-1">
            <Suspense fallback={(
              <div className="flex h-full items-center justify-center bg-surface-900 text-xs text-text-muted">
                {t('monitor.aiTerminal.status.connecting')}
              </div>
            )}>
              <AITerminalPanel
                task={terminalTask ?? undefined}
                managedSessionId={terminalManagedSessionId ?? terminalTask?.managedSessionId}
                active={active}
                cwd={terminalTask
                  ? terminalTask.workingDir ?? findAliasForTask(terminalTask)?.matchCriteria.workingDir
                  : undefined}
                onClose={closeTerminalWorkspace}
              />
            </Suspense>
          </div>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col" data-testid="ai-task-content" data-section={viewTab}>
          <div
            key={viewTab}
            data-testid="ai-task-switch-cue"
            className="resident-switch-cue pointer-events-none"
            aria-hidden="true"
          />
      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {viewTab === 'active' && (
          <div className="space-y-3">
            {activeTasks.length > 0 && (
              <div className="stat-grid ai-hero-stat-grid" data-testid="ai-task-current-overview">
                <StatCard
                  compact
                  testId="ai-task-hero-total"
                  icon={<AIIcon size={16} className="text-info" />}
                  label={t('monitor.aiTask.stats.totalTasks', 'Current sessions')}
                  value={activeTasks.length}
                  color="info"
                />
                <StatCard
                  compact
                  testId="ai-task-hero-working"
                  icon={<LightningIcon size={16} className="text-success" />}
                  label={t('monitor.aiTask.stats.currentWorking', 'Currently working')}
                  value={workingTaskCount}
                  color="success"
                />
                <StatCard
                  compact
                  testId="ai-task-hero-idle"
                  icon={<ClockIcon size={16} className="text-steel" />}
                  label={t('monitor.aiTask.stats.currentIdleWaiting', 'Currently idle / waiting')}
                  value={idleTaskCount}
                  color="steel"
                />
                <StatCard
                  compact
                  testId="ai-task-hero-cpu"
                  icon={<Icon token="lucide:Cpu" size={16} className="text-gold" />}
                  label={t('monitor.aiTask.stats.sessionCpu', 'Session CPU')}
                  value={sessionResourceTotals.cpuComplete
                    ? `${sessionResourceTotals.cpu.toFixed(1)}%`
                    : t('monitor.aiTask.resource.unavailable', 'Unavailable')}
                  color="gold"
                  unavailable={!sessionResourceTotals.cpuComplete}
                />
                <StatCard
                  compact
                  testId="ai-task-hero-memory"
                  icon={<Icon token="lucide:MemoryStick" size={16} className="text-info" />}
                  label={t('monitor.aiTask.stats.sessionMemory', 'Session memory')}
                  value={sessionResourceTotals.memoryComplete
                    ? formatBytes(sessionResourceTotals.memoryMB)
                    : t('monitor.aiTask.resource.unavailable', 'Unavailable')}
                  color="info"
                  unavailable={!sessionResourceTotals.memoryComplete}
                />
              </div>
            )}

            {activeTasks.length > 0 && (
              <div
                className="flex items-center justify-between radius-md border border-surface-700 bg-surface-900 px-3 py-2"
                data-testid="ai-task-active-view-switcher"
              >
                <span className="text-xs text-text-muted">{t('monitor.aiTask.view.label', 'Current session view')}</span>
                <div className="flex items-center gap-1">
                  {ACTIVE_VIEW_MODES.map(({ mode, labelKey, fallback }) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setActiveViewMode(mode)}
                      data-testid={`ai-task-view-mode-${mode}`}
                      aria-pressed={activeViewMode === mode}
                      className={`rounded px-2 py-1 text-xs transition-colors ${
                        activeViewMode === mode
                          ? 'bg-surface-700 text-text-primary'
                          : 'text-text-muted hover:text-text-secondary'
                      }`}
                    >
                      {t(labelKey, fallback)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeTasks.length > 0 && activeViewMode === 'cards' && activeTasks.map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  now={displayNow}
                  isSelected={selectedTaskId === task.id}
                  onSelect={() => selectTask(task.id)}
                  onOpenWindow={() => handleOpenTaskWindow(task)}
                  onSaveAlias={handleSaveAlias}
                  onOpenTerminal={() => openTaskTerminal(task)}
                  existingAlias={findAliasForTask(task)}
                />
              ))}

            {activeTasks.length > 0 && activeViewMode === 'list' && (
              <div className="space-y-2" data-testid="ai-task-list-view" data-view-kind="list">
                {activeTasks.map((task) => (
                  <TaskListRow
                    key={task.id}
                    task={task}
                    now={displayNow}
                    isSelected={selectedTaskId === task.id}
                    onSelect={() => selectTask(task.id)}
                    onOpenWindow={() => handleOpenTaskWindow(task)}
                    existingAlias={findAliasForTask(task)}
                  />
                ))}
              </div>
            )}

            {activeTasks.length > 0 && activeViewMode === 'detail' && selectedActiveTask && (
              <ResizableDetailSurface
                surface="ai-task-detail"
                testId="ai-task-detail-surface"
              >
                <TaskDetailPanel
                  task={selectedActiveTask}
                  now={displayNow}
                  onSaveAlias={handleSaveAlias}
                  onClose={closeTaskDetail}
                  existingAlias={findAliasForTask(selectedActiveTask)}
                />
              </ResizableDetailSurface>
            )}

            {activeTasks.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 text-center text-text-muted">
                <span className="mb-3 inline-flex h-12 w-12 items-center justify-center radius-sm border-l-3 border-accent bg-surface-800">
                  <AIIcon className="text-text-muted" size={24} />
                </span>
                <p>{t('monitor.aiTask.empty.sessions', 'No current AI tool sessions detected')}</p>
                <p className="text-xs mt-1">
                  {t('monitor.aiTask.empty.supportedTools', 'Supported: Codex, Claude Code, Gemini CLI, Cursor')}
                </p>
              </div>
            )}
          </div>
        )}

        {viewTab === 'history' && (
          <div ref={historyListRef} className="space-y-2">
            {history.map((entry) => (
              <HistoryItem
                key={entry.completionEventId ?? `${entry.id}:${entry.startTime}:${entry.endTime}`}
                entry={entry}
                selected={entry.notificationEventId === selectedHistoryEventId}
              />
            ))}
            {history.length === 0 && (
              <div className="text-center py-16 text-text-muted">
                <p>{t('monitor.aiTask.empty.history', 'No task history')}</p>
              </div>
            )}
          </div>
        )}

        {viewTab === 'stats' && statistics && (
          <div className="space-y-4">
            {/* Overview Cards */}
            <div className="stat-grid">
              <StatCard
                compact
                testId="ai-task-statistics-current-total"
                icon={<AIIcon size={16} className="text-info" />}
                label={t('monitor.aiTask.stats.totalTasks', 'Total tasks')}
                value={activeTasks.length}
                color="info"
              />
              <StatCard
                compact
                testId="ai-task-statistics-current-working"
                icon={<LightningIcon size={16} className="text-success" />}
                label={t('monitor.aiTask.stats.currentWorking', 'Currently working')}
                value={workingTaskCount}
                color="success"
              />
              <StatCard
                compact
                testId="ai-task-statistics-confirmed-idle"
                icon={<ClockIcon size={16} className="text-steel" />}
                label={t('monitor.aiTask.stats.currentIdleWaiting', 'Currently idle / waiting')}
                value={idleTaskCount}
                color="steel"
              />
              <StatCard
                compact
                icon={<CheckIcon size={16} className="text-success" />}
                label={t('monitor.aiTask.stats.completed', 'Completed')}
                value={statistics.completedTasks}
                color="success"
              />
              <StatCard
                compact
                icon={<AlertIcon size={16} className="text-error" />}
                label={t('monitor.aiTask.stats.errors', 'Errors')}
                value={statistics.errorTasks}
                color={statistics.errorTasks > 0 ? 'error' : 'default'}
              />
              <StatCard
                compact
                icon={<ClockIcon size={16} className="text-steel" />}
                label={t('monitor.aiTask.stats.averageDuration', 'Average duration')}
                value={locale === 'zh-CN' ? formatDurationCN(statistics.avgDuration) : formatDuration(statistics.avgDuration)}
                color="steel"
              />
            </div>

            {/* By Tool */}
            <div className="bg-surface-800 radius-md p-4">
              <h3 className="text-sm font-semibold text-text-primary mb-3">{t('monitor.aiTask.stats.byTool', 'By tool')}</h3>
              <div className="space-y-2">
                {Object.entries(currentTaskCountByTool)
                  .filter(([, count]) => count > 0)
                  .sort(([, a], [, b]) => b - a)
                  .map(([tool, count]) => {
                    const info = TOOL_INFO[tool as AIToolType]
                    const percentage = activeTasks.length > 0
                      ? (count / activeTasks.length) * 100
                      : 0
                    return (
                      <div key={tool} className="flex items-center gap-3" data-testid={`ai-task-statistics-tool-${tool}`}>
                        <div className="flex h-8 w-8 items-center justify-center radius-sm border border-surface-600 bg-surface-800">
                          <AIToolBrandLogo toolType={tool as AIToolType} title={info.name} size={16} />
                        </div>
                        <span className={`text-sm w-24 ${info.accentClass}`}>{info.name}</span>
                        <div className="flex-1 h-2 bg-surface-700 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-accent rounded-full"
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                        <span className="text-sm text-text-secondary w-12 text-right">
                          {count}
                        </span>
                      </div>
                    )
                  })}
              </div>
            </div>
          </div>
        )}

        {viewTab === 'stats' && !statistics && (
          <div className="text-center py-16 text-text-muted">
            <p>{t('monitor.aiTask.empty.statistics', 'No statistics available')}</p>
          </div>
        )}
      </div>
        </div>
      )}
    </div>
  )

  if (initialTarget) return content

  return (
    <ResizableDetailSurface
      dockedContents
      surface="ai-task-detail"
      testId="ai-task-source-surface"
    >
      {content}
    </ResizableDetailSurface>
  )
}
