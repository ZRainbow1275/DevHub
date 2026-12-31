import type { ProcessProbeRecommendation, ProcessProbeUnavailableReason } from '@shared/types-extended'
import { AlertIcon, RefreshIcon } from '../../icons'
import { useT } from '../../../hooks/useT'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import {
  mapProcessProbePresentation,
  type ProcessProbeResultLike,
} from './processProbePresentation'

const REASON_KEYS: Record<ProcessProbeUnavailableReason, Parameters<ReturnType<typeof useT>['t']>[0]> = {
  'permission-denied': 'monitor.process.detail.probe.reason.permissionDenied',
  'scanner-unavailable': 'monitor.process.detail.probe.reason.scannerUnavailable',
  'provider-unsupported': 'monitor.process.detail.probe.reason.providerUnsupported',
  'process-exited': 'monitor.process.detail.probe.reason.processExited',
  'process-generation-changed': 'monitor.process.detail.probe.reason.processGenerationChanged',
  timeout: 'monitor.process.detail.probe.reason.timeout',
  cancelled: 'monitor.process.detail.probe.reason.cancelled',
  'provider-error': 'monitor.process.detail.probe.reason.providerError',
}

const RECOMMENDATION_KEYS: Record<ProcessProbeRecommendation, Parameters<ReturnType<typeof useT>['t']>[0]> = {
  'relaunch-as-admin': 'monitor.process.detail.probe.recommendation.relaunchAsAdmin',
  retry: 'monitor.process.detail.probe.recommendation.retry',
  'refresh-processes': 'monitor.process.detail.probe.recommendation.refreshProcesses',
  'reselect-process': 'monitor.process.detail.probe.recommendation.reselectProcess',
  'inspect-launch-configuration': 'monitor.process.detail.probe.recommendation.inspectLaunchConfiguration',
}

export function ProcessProbeNotice({
  loading = false,
  result = null,
  error = null,
  code,
  onRetry,
}: {
  loading?: boolean
  result?: ProcessProbeResultLike | null
  error?: unknown
  code?: string
  onRetry?: () => void
}) {
  const { t, locale } = useT()
  const presentation = mapProcessProbePresentation({ loading, result, error })
  if (presentation.state === 'idle') return null

  const warning = presentation.state === 'unavailable' || presentation.state === 'error'
  const stateLabel = t(`monitor.process.detail.probe.state.${presentation.state}` as Parameters<typeof t>[0])

  return (
    <div
      data-testid="process-probe-notice"
      data-probe-state={presentation.state}
      data-probe-reason={presentation.reason ?? undefined}
      aria-busy={presentation.state === 'loading' || presentation.state === 'partial'}
      className={`space-y-1 border-l-2 px-3 py-2 radius-sm ${warning ? 'border-warning bg-warning/10' : 'border-info bg-info/10'}`}
    >
      <div className="flex items-center gap-2 text-xs text-text-secondary">
        {presentation.state === 'loading' || presentation.state === 'partial'
          ? <LoadingSpinner size="sm" />
          : <AlertIcon size={12} className={warning ? 'text-warning' : 'text-info'} />}
        <span>{stateLabel}</span>
        {onRetry && presentation.retryable && (
          <button
            type="button"
            onClick={onRetry}
            className="ml-auto inline-flex items-center gap-1 text-[10px] text-text-muted hover:text-text-primary"
          >
            <RefreshIcon size={11} />
            {t('monitor.process.detail.probe.retry')}
          </button>
        )}
      </div>
      {presentation.reason && (
        <div className="text-[10px] text-text-secondary">{t(REASON_KEYS[presentation.reason])}</div>
      )}
      {code && <div className="text-[10px] font-mono text-text-muted">{code}</div>}
      {presentation.recommendation && (
        <div className="text-[10px] text-text-muted">{t(RECOMMENDATION_KEYS[presentation.recommendation])}</div>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-text-muted font-mono">
        {presentation.source && <span>{t('monitor.process.detail.probe.source').replace('{{source}}', presentation.source)}</span>}
        {presentation.triedAt !== null && (
          <span>{t('monitor.process.detail.probe.triedAt').replace('{{time}}', new Date(presentation.triedAt).toLocaleString(locale))}</span>
        )}
        {presentation.processStartedAt !== null && (
          <span>{t('monitor.process.detail.probe.generation').replace('{{generation}}', String(presentation.processStartedAt))}</span>
        )}
      </div>
      {presentation.errorMessage && <div className="text-[10px] text-error break-all">{presentation.errorMessage}</div>}
    </div>
  )
}
