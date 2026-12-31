import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProcessSetModeResult } from '@shared/schemas/system-monitor'
import { useScanModeStore } from './scanModeStore'

function result(overrides: Partial<ProcessSetModeResult> = {}): ProcessSetModeResult {
  return {
    ok: true,
    mode: 'all',
    requestedMode: 'all',
    effectiveMode: 'all',
    inventoryMode: 'all',
    revision: 1,
    scanRevision: 1,
    pending: false,
    stale: false,
    retryable: false,
    rejected: false,
    ...overrides
  }
}

afterEach(() => {
  useScanModeStore.getState().resetForTests()
})

describe('scanModeStore authoritative transition mirror', () => {
  it('mirrors requested/effective/inventory state from the strict transition result', async () => {
    const setMode = vi.fn().mockResolvedValue(result())
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })

    await expect(useScanModeStore.getState().setMode('all')).resolves.toBe('all')
    expect(setMode).toHaveBeenCalledWith('all')
    expect(useScanModeStore.getState()).toMatchObject({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'all',
      pending: false,
      stale: false,
      failureCode: null
    })
  })

  it('ignores a late response from an older local request', async () => {
    let resolveAll!: (value: ProcessSetModeResult) => void
    const setMode = vi.fn()
      .mockImplementationOnce(() => new Promise<ProcessSetModeResult>(resolve => { resolveAll = resolve }))
      .mockResolvedValueOnce(result({ mode: 'dev', requestedMode: 'dev', effectiveMode: 'dev', inventoryMode: 'dev', revision: 2, scanRevision: 2 }))
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })

    const older = useScanModeStore.getState().setMode('all')
    const latest = useScanModeStore.getState().setMode('dev')
    await latest
    resolveAll(result({ revision: 1, scanRevision: 1 }))
    await older

    expect(useScanModeStore.getState()).toMatchObject({
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2
    })
  })

  it('does not let an older cross-window response overwrite a newer published revision', async () => {
    let resolveOlder!: (value: ProcessSetModeResult) => void
    const setMode = vi.fn(() => new Promise<ProcessSetModeResult>(resolve => { resolveOlder = resolve }))
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })

    const pending = useScanModeStore.getState().setMode('all')
    const { ok: _ok, mode: _mode, rejected: _rejected, ...newerState } = result({
      mode: 'dev',
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2,
      scanRevision: 2
    })
    useScanModeStore.getState().hydrate(newerState)
    resolveOlder(result({ revision: 1, scanRevision: 1 }))
    await pending

    expect(useScanModeStore.getState()).toMatchObject({
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2,
      stale: false
    })
  })

  it('does not replace a newer published revision with an older transport failure', async () => {
    let rejectOlder!: (reason: Error) => void
    const setMode = vi.fn(() => new Promise<ProcessSetModeResult>((_resolve, reject) => { rejectOlder = reject }))
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })

    const pending = useScanModeStore.getState().setMode('all')
    const { ok: _ok, mode: _mode, rejected: _rejected, ...newerState } = result({
      mode: 'dev',
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2,
      scanRevision: 2
    })
    useScanModeStore.getState().hydrate(newerState)
    rejectOlder(new Error('late bridge failure'))
    await pending

    expect(useScanModeStore.getState()).toMatchObject({
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 2,
      stale: false,
      failureCode: null
    })
  })

  it('hydrates durable intent without sending another transition', () => {
    const setMode = vi.fn()
    Object.assign(window.devhub, { systemProcess: { ...window.devhub.systemProcess, setMode } })
    useScanModeStore.getState().hydrateIntent('all')
    expect(useScanModeStore.getState().requestedMode).toBe('all')
    expect(setMode).not.toHaveBeenCalled()
  })

  it('retries the persisted intent instead of toggling away from a degraded inventory', async () => {
    const setMode = vi.fn().mockResolvedValue('all')
    useScanModeStore.setState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      stale: true,
      retryable: true,
      setMode
    })

    await useScanModeStore.getState().toggle()
    expect(setMode).toHaveBeenCalledWith('all')
  })
})
