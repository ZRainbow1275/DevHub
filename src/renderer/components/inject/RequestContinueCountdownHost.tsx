import { useEffect, useState } from 'react'
import type { RequestContinueSchedulerStreamPayload } from '@shared/schemas/inject'
import { AlertIcon, CloseIcon, RefreshIcon } from '../icons'
import { useT } from '../../hooks/useT'
import { REQUEST_CONTINUE_CONFIRMED_BY } from './useRequestContinue'

// source: 0602/01-spec §3.8 / §5 — request-continue cancellable countdown surface. When the scheduler
// enters INJECTING it emits a countdown (default injectDelayMs, 3s); show a visible, ESC/cancellable
// indicator BEFORE injection. Cancel is wired to inject:request-continue-disarm so the user can abort
// (SAFETY-FIRST: a user-cancellable countdown precedes every injection).

const SCHEDULER_STATE_LABELS: Record<RequestContinueSchedulerStreamPayload['schedulerState'], string> = {
  normal: 'NORMAL',
  armed: 'ARMED',
  recovering: 'RECOVERING',
  injecting: 'INJECTING',
  cooling: 'COOLING'
}

export function RequestContinueCountdownHost() {
  const { t } = useT()
  const [payload, setPayload] = useState<RequestContinueSchedulerStreamPayload | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const bridge = window.devhub?.r8?.inject?.requestContinue
    if (!bridge?.onCountdown) return
    return bridge.onCountdown((next) => {
      // Only render the countdown while the scheduler is in the INJECTING window; clear otherwise.
      if (next.schedulerState === 'injecting') {
        setPayload(next)
      } else {
        setPayload(prev => (prev && prev.taskKey === next.taskKey ? null : prev))
      }
    })
  }, [])

  useEffect(() => {
    if (!payload) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && payload.canCancel) void cancel()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload])

  if (!payload) return null

  const cancel = async () => {
    if (!payload.canCancel) return
    setBusy(true)
    try {
      // Cancelling the countdown disarms the task -> aborts the nudge (SAFETY-FIRST abort path).
      await window.devhub?.r8?.inject?.requestContinue?.disarm({
        taskKey: payload.taskKey,
        confirmedBy: REQUEST_CONTINUE_CONFIRMED_BY,
        reason: 'countdown-cancelled'
      })
    } finally {
      setBusy(false)
      setPayload(null)
    }
  }

  const total = payload.countdownTotalMs
  const remaining = payload.countdownRemainingMs
  const progressPercent = total <= 0 ? 100 : Math.max(0, Math.min(100, Math.round(((total - remaining) / total) * 100)))

  return (
    <div className="fixed bottom-4 right-4 z-[122] w-[min(380px,calc(100vw-32px))] animate-fade-in" data-testid="request-continue-countdown">
      <section
        aria-labelledby="request-continue-countdown-title"
        aria-modal="false"
        className="relative border-2 border-warning/70 bg-surface-900 shadow-elevated radius-md"
        role="alertdialog"
      >
        <div className="relative z-10 flex items-center gap-3 border-b-2 border-surface-700 px-4 py-3">
          <div className="flex h-9 w-9 items-center justify-center border-l-3 border-warning bg-warning/15 radius-sm">
            <RefreshIcon size={18} className="text-warning" />
          </div>
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">
              <AlertIcon size={11} />
              {t('monitor.aiTask.requestContinue.countdown.title', 'Auto-continue · injection countdown')}
            </div>
            <h2
              className="truncate text-sm font-semibold text-text-primary"
              id="request-continue-countdown-title"
            >
              {payload.taskKey}
            </h2>
          </div>
          <span className="ml-auto font-mono text-[10px] text-text-tertiary" data-testid="request-continue-countdown-state">
            {SCHEDULER_STATE_LABELS[payload.schedulerState]}
          </span>
        </div>

        <div className="relative z-10 space-y-3 p-4">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-text-muted">{t('monitor.aiTask.requestContinue.countdown.remaining', 'Remaining')}</span>
            <span className="font-mono text-warning" data-testid="request-continue-countdown-remaining">{remaining}ms</span>
          </div>
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-text-muted">{t('monitor.aiTask.requestContinue.countdown.nudges', 'Continuation attempts')}</span>
            <span className="font-mono text-text-secondary" data-testid="request-continue-countdown-nudge">{payload.nudgeCount}/{payload.maxNudges}</span>
          </div>
          <div className="h-2 overflow-hidden border border-surface-700 bg-surface-950 radius-sm" aria-label={t('monitor.aiTask.requestContinue.countdown.progress', 'Auto-continue countdown progress')}>
            <div className="h-full bg-warning transition-[width] duration-100" data-testid="request-continue-countdown-progress" style={{ width: `${progressPercent}%` }} />
          </div>
        </div>

        <div className="relative z-10 flex justify-end gap-2 border-t-2 border-surface-700 px-4 py-3">
          <button
            className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-800 disabled:opacity-60 radius-sm"
            data-testid="request-continue-cancel"
            disabled={busy || !payload.canCancel}
            onClick={() => { void cancel() }}
            type="button"
          >
            <CloseIcon size={14} />
            {t('monitor.aiTask.requestContinue.countdown.cancel', 'Cancel (ESC)')}
          </button>
        </div>
      </section>
    </div>
  )
}
