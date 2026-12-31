import type {
  ProcessProbeRecommendation,
  ProcessProbeSource,
  ProcessProbeUnavailableReason,
} from '@shared/types-extended'

export type ProcessProbeUiState = 'idle' | 'loading' | 'ready' | 'partial' | 'unavailable' | 'error'

export interface ProcessProbeResultLike {
  available: boolean
  processStartedAt?: number
  requiresElevation?: boolean
  retryable?: boolean
  recommendation?: ProcessProbeRecommendation
  source: ProcessProbeSource
  triedAt: number
  unavailableReason?: ProcessProbeUnavailableReason
}

export interface ProcessProbePresentation {
  state: ProcessProbeUiState
  reason: ProcessProbeUnavailableReason | null
  recommendation: ProcessProbeRecommendation | null
  retryable: boolean
  requiresElevation: boolean
  source: ProcessProbeSource | null
  triedAt: number | null
  processStartedAt: number | null
  errorMessage: string | null
}

const RECOMMENDATION_BY_REASON: Record<ProcessProbeUnavailableReason, ProcessProbeRecommendation> = {
  'permission-denied': 'relaunch-as-admin',
  'scanner-unavailable': 'refresh-processes',
  'provider-unsupported': 'inspect-launch-configuration',
  'process-exited': 'reselect-process',
  'process-generation-changed': 'reselect-process',
  timeout: 'refresh-processes',
  cancelled: 'reselect-process',
  'provider-error': 'retry',
}

function reasonFromError(error: unknown): ProcessProbeUnavailableReason {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '')
  if (/generation|pid reuse|reused|mismatch/i.test(text)) return 'process-generation-changed'
  if (/access.denied|permission|elevation|unauthorized/i.test(text)) return 'permission-denied'
  if (/not.found|no such process|process exited|has exited/i.test(text)) return 'process-exited'
  if (/scanner.*unavailable|inventory.*unavailable/i.test(text)) return 'scanner-unavailable'
  if (/unsupported|not supported/i.test(text)) return 'provider-unsupported'
  if (/timeout|timed out/i.test(text)) return 'timeout'
  if (/abort|cancel/i.test(text)) return 'cancelled'
  return 'provider-error'
}

export function mapProcessProbePresentation({
  loading = false,
  result = null,
  error = null,
}: {
  loading?: boolean
  result?: ProcessProbeResultLike | null
  error?: unknown
}): ProcessProbePresentation {
  const reason = result?.unavailableReason
    ?? (result?.requiresElevation ? 'permission-denied' : null)
    ?? (error ? reasonFromError(error) : null)
  const state: ProcessProbeUiState = loading
    ? result ? 'partial' : 'loading'
    : error
      ? result ? 'partial' : 'error'
      : result
        ? result.available ? 'ready' : 'unavailable'
        : 'idle'
  const recommendation = result?.recommendation
    ?? (reason ? RECOMMENDATION_BY_REASON[reason] : null)
  const retryable = result?.retryable
    ?? (reason !== null && reason !== 'provider-unsupported')

  return {
    state,
    reason,
    recommendation,
    retryable,
    requiresElevation: result?.requiresElevation === true || reason === 'permission-denied',
    source: result?.source ?? null,
    triedAt: result?.triedAt ?? null,
    processStartedAt: result?.processStartedAt ?? null,
    errorMessage: error instanceof Error ? error.message : error ? String(error) : null,
  }
}

const SENSITIVE_ENV_PATTERNS = [
  /key/i, /secret/i, /token/i, /password/i, /passwd/i, /credential/i,
  /auth/i, /api[_-]?key/i, /private/i, /access/i, /jwt/i, /bearer/i,
  /connection[_-]?string/i, /database[_-]?url/i, /smtp/i,
]

export function isSensitiveProcessEnvironmentName(name: string): boolean {
  return SENSITIVE_ENV_PATTERNS.some(pattern => pattern.test(name))
}
