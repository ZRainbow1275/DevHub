import { useEffect, useState } from 'react'
import type { MisreportKind, TaskState } from '@shared/schemas/r8-runtime'
import { AlertIcon } from '../../components/icons'
import { useT } from '../../hooks/useT'

interface MisreportButtonProps {
  ariaLabel?: string
  armedLabel?: string
  idleLabel?: string
  instanceId: string
  kind?: MisreportKind
  expectedTaskState?: TaskState
  successMessage?: string
  title?: string
  userNote?: string
  onReported?: (id: string) => void
}

export function MisreportButton({
  ariaLabel,
  armedLabel,
  idleLabel,
  instanceId,
  kind = 'false-idle',
  expectedTaskState = 'running',
  successMessage,
  title,
  userNote,
  onReported
}: MisreportButtonProps) {
  const { t } = useT()
  const resolvedAriaLabel = ariaLabel ?? t('monitor.misreport.aria')
  const resolvedArmedLabel = armedLabel ?? t('monitor.misreport.armed')
  const resolvedIdleLabel = idleLabel ?? t('monitor.misreport.idle')
  const resolvedSuccessMessage = successMessage ?? t('monitor.misreport.success')
  const resolvedTitle = title ?? t('monitor.misreport.title')
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [armed, setArmed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (remainingSeconds <= 0) return undefined
    const timer = window.setTimeout(() => {
      setRemainingSeconds(value => {
        const next = value - 1
        if (next <= 0) setArmed(true)
        return Math.max(0, next)
      })
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [remainingSeconds])

  async function submit() {
    if (!armed) {
      setMessage(null)
      setRemainingSeconds(3)
      return
    }
    const bridge = window.devhub?.r8?.ai
    if (!bridge?.reportMisreport) {
      setMessage(t('monitor.misreport.unavailable'))
      return
    }
    setSubmitting(true)
    try {
      const result = await bridge.reportMisreport({
        instanceId,
        kind,
        expectedTaskState,
        userNote,
        reportedBy: 'self',
        confirmedBy: 'misreport-button'
      })
      setMessage(resolvedSuccessMessage)
      onReported?.(result.id)
      setArmed(false)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('monitor.misreport.failed'))
    } finally {
      setSubmitting(false)
    }
  }

  const label = submitting
    ? t('monitor.misreport.submitting')
    : remainingSeconds > 0
      ? t('monitor.misreport.countdown').replace('{{seconds}}', String(remainingSeconds))
      : armed
        ? resolvedArmedLabel
        : resolvedIdleLabel

  return (
    <div className="flex items-center gap-2" onClick={event => event.stopPropagation()}>
      <button
        type="button"
        onClick={submit}
        disabled={submitting || remainingSeconds > 0}
        className="btn-icon-sm bg-warning/10 text-warning/80 hover:bg-warning hover:text-surface-950 disabled:opacity-60 disabled:cursor-not-allowed"
        title={resolvedTitle}
        aria-label={resolvedAriaLabel}
      >
        <AlertIcon size={14} />
      </button>
      <span className="text-[10px] text-text-muted font-mono">{label}</span>
      {message && <span className="text-[10px] text-text-muted">{message}</span>}
    </div>
  )
}
