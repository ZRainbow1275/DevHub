import { useMemo, useState } from 'react'
import type { InjectFirstTimeRequiredPayload, RequestContinueArmState, RequestContinueSchedulerStreamPayload } from '@shared/schemas/inject'
import { RefreshIcon } from '../icons'
import { useT } from '../../hooks/useT'
import { InjectFirstTimeModal } from './InjectFirstTimeModal'
import { useRequestContinue } from './useRequestContinue'

// source: 0602/01-spec §3.8 / §5 — request-continue arm/disarm toggle (entry point #1 on the AITaskView
// card; also reused inside the Watchdog panel). DEFAULT OFF. Opening it REQUIRES the first-time
// confirmation modal (REUSE InjectFirstTimeModal — no parallel consent). Icon token lucide:RefreshCw.

interface RequestContinueToggleProps {
  // The per-task/tab key the scheduler arms (AITaskTracker task id / alias / tab session id).
  taskKey: string
  // Display alias for the consent modal + cwd/tool hints (never fabricated).
  targetAlias: string
  cwd?: string | null
  armState?: RequestContinueArmState
  compact?: boolean
}

const SCHEDULER_STATE_LABELS: Record<RequestContinueSchedulerStreamPayload['schedulerState'], string> = {
  normal: 'NORMAL',
  armed: 'ARMED',
  recovering: 'RECOVERING',
  injecting: 'INJECTING',
  cooling: 'COOLING'
}

export function RequestContinueToggle({ taskKey, targetAlias, cwd, armState = 'stalled', compact = false }: RequestContinueToggleProps) {
  const { t } = useT()
  const { config, entries, streamByTask, arm, disarm, error } = useRequestContinue()
  const [consentPayload, setConsentPayload] = useState<InjectFirstTimeRequiredPayload | null>(null)
  const [busy, setBusy] = useState(false)

  const entry = useMemo(() => entries.find(e => e.taskKey === taskKey) ?? null, [entries, taskKey])
  const stream = streamByTask[taskKey] ?? null
  const armed = entry !== null && entry.schedulerState !== 'normal'
  const schedulerState = stream?.schedulerState ?? entry?.schedulerState ?? 'normal'

  const consentRequired = config?.whitelistRequired !== false

  const buildConsentPayload = (): InjectFirstTimeRequiredPayload => ({
    requestId: crypto.randomUUID(),
    selector: 'alias',
    aliasOrId: targetAlias,
    pid: null,
    hwnd: null,
    cwd: cwd ?? null,
    taskId: taskKey,
    scenario: 'watchdog-restart-resume',
    targetAlias,
    resolvedTool: null,
    reason: t('monitor.aiTask.requestContinue.reason', 'Auto-continue requires target authorization (allowlist + first confirmation)'),
    emittedAt: Date.now()
  })

  const doArm = async () => {
    setBusy(true)
    try {
      await arm(taskKey, armState)
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async () => {
    if (armed) {
      setBusy(true)
      try {
        await disarm(taskKey)
      } finally {
        setBusy(false)
      }
      return
    }
    // DEFAULT OFF + consent: surface the first-time confirmation modal before arming. Once the user
    // confirms (writes the whitelist entry) we arm. If consent is not required (whitelistRequired=false)
    // arm directly.
    if (consentRequired) {
      setConsentPayload(buildConsentPayload())
      return
    }
    await doArm()
  }

  return (
    <>
      <button
        type="button"
        data-testid="request-continue-toggle"
        data-armed={armed ? 'true' : 'false'}
        data-task-key={taskKey}
        aria-pressed={armed}
        disabled={busy}
        onClick={(event) => { event.stopPropagation(); void handleToggle() }}
        title={armed
          ? t('monitor.aiTask.requestContinue.disableTitle', 'Disable auto-continue')
          : t('monitor.aiTask.requestContinue.enableTitle', 'Enable auto-continue (first confirmation required)')}
        className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors disabled:opacity-60 ${
          armed
            ? 'border border-warning/50 bg-warning/10 text-warning'
            : 'text-text-muted hover:text-text-primary hover:bg-surface-600'
        } ${compact ? '' : ''}`}
      >
        <RefreshIcon size={12} />
        <span>{armed
          ? t('monitor.aiTask.requestContinue.enabled', 'Continue: enabled')
          : t('monitor.aiTask.requestContinue.label', 'Continue')}</span>
        {armed && (
          <span className="ml-1 font-mono text-[10px] text-text-tertiary" data-testid="request-continue-arm-state">
            {SCHEDULER_STATE_LABELS[schedulerState]}
          </span>
        )}
      </button>

      {error && (
        <span className="ml-2 text-[10px] text-warning" data-testid="request-continue-error">{error}</span>
      )}

      {consentPayload && (
        <div data-testid="request-continue-first-confirm">
          <InjectFirstTimeModal
            payload={consentPayload}
            onClose={() => setConsentPayload(null)}
            onConfirmed={() => { void doArm() }}
          />
        </div>
      )}
    </>
  )
}
