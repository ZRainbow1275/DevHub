import { describe, expect, it } from 'vitest'
import { resolveProcessDetailNavigation } from './processDetailNavigation'

describe('Process detail navigation input', () => {
  it('preserves the legacy top-level PID contract and defaults to Overview', () => {
    expect(resolveProcessDetailNavigation({ tab: 'process', pid: 77 })).toEqual({ pid: 77, processStartedAt: undefined, tab: 'overview' })
  })
  it('accepts the existing process-scope graph entry and exact-generation payload', () => {
    expect(resolveProcessDetailNavigation({ tab: 'process', processStartedAt: 1000, scope: { kind: 'process', targetId: 77, depth: 2 } }))
      .toEqual({ pid: 77, processStartedAt: 1000, tab: 'relation-view' })
    expect(resolveProcessDetailNavigation({ tab: 'process', pid: 77, detailTab: 'relations' })?.tab).toBe('relations')
  })
  it.each([
    null, {}, { tab: 'port', pid: 77 }, { tab: 'process', pid: '77' },
    { tab: 'process', pid: 77, processStartedAt: 0 }, { tab: 'process', pid: 77, processStartedAt: '1000' },
    { tab: 'process', pid: 77, scope: { kind: 'process', targetId: 88 } },
    { tab: 'process', scope: { kind: 'process', targetId: '77' } },
    { tab: 'process', pid: 77, detailTab: 'global-topology' },
  ])('rejects malformed or conflicting navigation %j', value => {
    expect(resolveProcessDetailNavigation(value)).toBeNull()
  })
})
