import { describe, expect, it } from 'vitest'

import type { ProcessEnvironmentResult } from '@shared/types-extended'
import {
  isSensitiveProcessEnvironmentName,
  mapProcessProbePresentation,
} from './processProbePresentation'

const unavailable = (reason: ProcessEnvironmentResult['unavailableReason']): ProcessEnvironmentResult => ({
  pid: 42,
  processStartedAt: 1_000,
  variables: {},
  available: false,
  requiresElevation: reason === 'permission-denied',
  source: 'snapshot',
  triedAt: 2_000,
  unavailableReason: reason,
})

describe('process probe presentation mapper', () => {
  it.each([
    'permission-denied',
    'scanner-unavailable',
    'provider-unsupported',
    'process-exited',
    'process-generation-changed',
    'timeout',
    'cancelled',
    'provider-error',
  ] as const)('preserves typed reason %s with executable recovery metadata', (reason) => {
    const presentation = mapProcessProbePresentation({ result: unavailable(reason) })
    expect(presentation.state).toBe('unavailable')
    expect(presentation.reason).toBe(reason)
    expect(presentation.recommendation).toBeTruthy()
    expect(presentation.processStartedAt).toBe(1_000)
    expect(presentation.triedAt).toBe(2_000)
  })

  it('distinguishes cold loading from partial refresh', () => {
    expect(mapProcessProbePresentation({ loading: true }).state).toBe('loading')
    expect(mapProcessProbePresentation({ loading: true, result: unavailable('timeout') }).state).toBe('partial')
  })

  it('uses one sensitive-name policy for both process detail presentations', () => {
    expect(isSensitiveProcessEnvironmentName('OPENAI_API_KEY')).toBe(true)
    expect(isSensitiveProcessEnvironmentName('database-url')).toBe(true)
    expect(isSensitiveProcessEnvironmentName('PATH')).toBe(false)
  })
})
