import { useState } from 'react'
import type { DiagnosticExplain, MisreportKind, TaskState } from '@shared/schemas/r8-runtime'
import { InfoIcon, CheckIcon, AlertIcon, LightningIcon } from '../../components/icons'
import { MisreportButton } from './MisreportButton'
import { useT } from '../../hooks/useT'

interface SignalDiagnosticPanelProps {
  instanceId: string
  initiallyOpen?: boolean
}

function incorrectKindForState(state: TaskState): MisreportKind {
  if (state === 'idle') return 'false-idle'
  if (state === 'thinking' || state === 'running' || state === 'awaiting-input') return 'false-thinking'
  if (state === 'completed') return 'false-completion'
  if (state === 'error') return 'false-error'
  return 'false-progress'
}

function expectedStateForIncorrect(state: TaskState): TaskState {
  if (state === 'idle') return 'running'
  if (state === 'completed' || state === 'error') return 'running'
  return 'idle'
}

export function SignalDiagnosticPanel({ instanceId, initiallyOpen = false }: SignalDiagnosticPanelProps) {
  const { t } = useT()
  const [open, setOpen] = useState(initiallyOpen)
  const [diagnostic, setDiagnostic] = useState<DiagnosticExplain | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function loadDiagnostic() {
    const nextOpen = !open
    setOpen(nextOpen)
    if (!nextOpen || diagnostic || loading) return
    const bridge = window.devhub?.r8?.ai
    if (!bridge?.diagnosticExplain) {
      setError(t('monitor.signalDiagnostic.unavailable'))
      return
    }
    setLoading(true)
    setError(null)
    try {
      setDiagnostic(await bridge.diagnosticExplain(instanceId))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('monitor.signalDiagnostic.loadFailed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mt-3 border border-surface-800 bg-surface-950/80 p-3 radius-sm" onClick={event => event.stopPropagation()}>
      <button type="button" onClick={loadDiagnostic} className="flex items-center gap-2 text-xs text-info hover:text-info/80">
        <InfoIcon size={14} />
        {t('monitor.signalDiagnostic.title')}
        <span className="text-text-muted">
          {open ? t('monitor.signalDiagnostic.collapse') : t('monitor.signalDiagnostic.expand')}
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-2 text-xs text-text-muted">
          {loading && <p>{t('monitor.signalDiagnostic.loading')}</p>}
          {error && <p className="text-error">{error}</p>}
          {diagnostic && (
            <>
              <div className="grid grid-cols-2 gap-2 font-mono">
                <span>task={diagnostic.currentTaskState}</span>
                <span>action={diagnostic.suggestedAction}</span>
              </div>
              <div className="space-y-1">
                {diagnostic.topReasons.map(reason => (
                  <div key={reason.sourceCitation} className="border-l-2 border-info/50 pl-2" data-source-citation={reason.sourceCitation}>
                    <div className="font-mono text-[10px] text-text-tertiary">
                      source={reason.sourceCitation} contribution={(reason.contributionPct * 100).toFixed(1)}%
                    </div>
                    <span className="text-text-secondary">{reason.reasonText}</span>
                  </div>
                ))}
              </div>
              {diagnostic.recentTransitions.length > 0 && (
                <div className="font-mono text-[10px] text-text-tertiary">
                  {t('monitor.signalDiagnostic.recentTransitions')}: {diagnostic.recentTransitions.map(item => `${item.layer}:${item.fromState}->${item.toState}`).join(' | ')}
                </div>
              )}
              {(diagnostic.contentSignal || diagnostic.everActive || diagnostic.terminationReason) && (
                <div className="border-t border-surface-800 pt-2 space-y-1">
                  <p className="mb-1 text-[10px] uppercase tracking-wide text-text-tertiary">{t('monitor.signalDiagnostic.signalSection')}</p>
                  {diagnostic.contentSignal && (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]" data-r9-content-signal>
                      <span className="inline-flex items-center gap-1">
                        <InfoIcon size={11} />
                        {t('monitor.signalDiagnostic.contentSignal')}: {diagnostic.contentSignal.available
                          ? t('monitor.signalDiagnostic.screenRead')
                          : t('monitor.signalDiagnostic.degraded')
                              .replace('{{mode}}', diagnostic.contentSignal.degradedTo ?? 'title-only')}
                      </span>
                      {diagnostic.contentSignal.spinnerPresent && (
                        <span className="inline-flex items-center gap-1 text-warning" data-r9-spinner>
                          <LightningIcon size={11} />
                          {t('monitor.signalDiagnostic.spinnerActive')}
                        </span>
                      )}
                      {typeof diagnostic.contentSignal.progress === 'number' && (
                        <span>
                          {t('monitor.signalDiagnostic.progress')
                            .replace('{{value}}', String(Math.round(diagnostic.contentSignal.progress * 100)))}
                        </span>
                      )}
                    </div>
                  )}
                  {diagnostic.everActive && (
                    <div className="flex items-center gap-1 font-mono text-[10px]" data-r9-ever-active>
                      {diagnostic.everActive.everActive
                        ? <CheckIcon size={11} className="text-accent-300" />
                        : <AlertIcon size={11} className="text-warning" />}
                      {t('monitor.signalDiagnostic.everActive')}: {diagnostic.everActive.everActive
                        ? t('monitor.signalDiagnostic.yesWithReason').replace('{{reason}}', diagnostic.everActive.reason)
                        : t('monitor.signalDiagnostic.noGated')}
                      {diagnostic.everActive.suppressedCompletion && <span className="text-warning">SUPPRESS_FALSE_COMPLETE</span>}
                    </div>
                  )}
                  {diagnostic.terminationReason && (
                    <div className="font-mono text-[10px] text-text-secondary" data-r9-termination>
                      {t('monitor.signalDiagnostic.terminationReason')}: {diagnostic.terminationReason}
                      {diagnostic.terminationEvidence && (
                        <span className="block text-text-tertiary">
                          {t('monitor.signalDiagnostic.evidence')}: {diagnostic.terminationEvidence.slice(0, 200)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="border-t border-surface-800 pt-2">
                <p className="mb-2 text-[10px] uppercase tracking-wide text-text-tertiary">{t('monitor.signalDiagnostic.localFeedback')}</p>
                <div className="flex flex-wrap gap-2">
                  <MisreportButton
                    ariaLabel={t('monitor.signalDiagnostic.correct.aria')}
                    armedLabel={t('monitor.signalDiagnostic.correct.armed')}
                    idleLabel={t('monitor.signalDiagnostic.correct.idle')}
                    instanceId={instanceId}
                    kind="correct-detection"
                    expectedTaskState={diagnostic.currentTaskState}
                    successMessage={t('monitor.signalDiagnostic.correct.success')}
                    title={t('monitor.signalDiagnostic.correct.title')}
                    userNote={`correct:${diagnostic.currentTaskState}`}
                  />
                  <MisreportButton
                    ariaLabel={t('monitor.signalDiagnostic.incorrect.aria')}
                    armedLabel={t('monitor.signalDiagnostic.incorrect.armed')}
                    idleLabel={t('monitor.signalDiagnostic.incorrect.idle')}
                    instanceId={instanceId}
                    kind={incorrectKindForState(diagnostic.currentTaskState)}
                    expectedTaskState={expectedStateForIncorrect(diagnostic.currentTaskState)}
                    successMessage={t('monitor.signalDiagnostic.incorrect.success')}
                    title={t('monitor.signalDiagnostic.incorrect.title')}
                    userNote={`incorrect:${diagnostic.currentTaskState}`}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
