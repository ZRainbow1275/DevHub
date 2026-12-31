import { describe, expect, it, vi } from 'vitest'

import type { ProcessInfo } from '@shared/types-extended'
import type { AppSettings } from '@shared/types'
import { DEFAULT_SETTINGS, deepMergeSettings } from '@shared/types'
import { ScannerCache } from './ScannerCache'
import { ProcessScanModeCoordinator } from './ProcessScanModeCoordinator'

const oldRow = { pid: 1, name: 'node.exe', command: 'node', cpu: 1, memory: 10 } as ProcessInfo
const allRow = { pid: 2, name: 'explorer.exe', command: 'explorer', cpu: 1, memory: 10 } as ProcessInfo

function createHarness() {
  let settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  let effectiveMode: 'dev' | 'all' = 'dev'
  const cache = new ScannerCache()
  cache.updateProcesses([oldRow], { inventoryMode: 'dev', scanRevision: 0 })
  const appStore = {
    getSettings: vi.fn(() => settings),
    updateSettings: vi.fn((patch: Partial<AppSettings>) => {
      settings = deepMergeSettings(settings, patch)
    })
  }
  const scanner = {
    getScanMode: vi.fn(() => effectiveMode),
    setScanMode: vi.fn((mode: 'dev' | 'all') => { effectiveMode = mode })
  }
  const retryScanner = vi.fn(async (_type: 'processes', options?: {
    processScan?: { inventoryMode: 'dev' | 'all'; scanRevision: number; shouldCommit: () => boolean }
  }) => {
    const commit = options?.processScan
    if (!commit?.shouldCommit()) return { success: false, error: 'E_STALE_INTENT' }
    cache.updateProcesses(commit.inventoryMode === 'all' ? [oldRow, allRow] : [oldRow], commit)
    return { success: true }
  })
  const scannerManager = { retryScanner, getCache: () => cache }
  const applySettings = vi.fn((next: AppSettings['process']) => {
    scanner.setScanMode(next.showSystemProcesses ? 'all' : 'dev')
  })
  const coordinator = new ProcessScanModeCoordinator({
    appStore,
    scanner,
    scannerManager,
    featureEnabled: () => true,
    applySettings
  })

  return {
    appStore,
    applySettings,
    cache,
    coordinator,
    retryScanner,
    scanner,
    scannerManager,
    getSettings: () => settings
  }
}

describe('ProcessScanModeCoordinator', () => {
  it('persists, applies, centrally scans once, and publishes the matching revision', async () => {
    const h = createHarness()
    const transition = await h.coordinator.request('all')

    expect(h.getSettings().process.showSystemProcesses).toBe(true)
    expect(h.applySettings).toHaveBeenCalledTimes(1)
    expect(h.retryScanner).toHaveBeenCalledTimes(1)
    expect(h.cache.getProcesses()).toEqual([oldRow, allRow])
    expect(transition).toMatchObject({
      ok: true,
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'all',
      revision: 1,
      scanRevision: 1,
      stale: false
    })
  })

  it('keeps the persisted intent but restores old effective/inventory/rows after apply failure', async () => {
    const h = createHarness()
    h.applySettings.mockImplementationOnce(() => { throw new Error('apply exploded') })

    const transition = await h.coordinator.request('all')

    expect(h.getSettings().process.showSystemProcesses).toBe(true)
    expect(h.scanner.setScanMode).toHaveBeenLastCalledWith('dev')
    expect(h.cache.getProcesses()).toEqual([oldRow])
    expect(h.retryScanner).not.toHaveBeenCalled()
    expect(transition).toMatchObject({
      ok: false,
      requestedMode: 'all',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      code: 'E_APPLY_FAILED',
      retryable: true,
      stale: true
    })
  })

  it('prevents an old revision from committing and converges to the latest cross-sender intent', async () => {
    const h = createHarness()
    let releaseFirst!: () => void
    h.retryScanner.mockImplementationOnce(async (_type, options) => {
      await new Promise<void>(resolve => { releaseFirst = resolve })
      if (!options?.processScan?.shouldCommit()) return { success: false, error: 'E_STALE_INTENT' }
      throw new Error('old revision unexpectedly remained current')
    })

    const first = h.coordinator.request('all')
    await vi.waitFor(() => expect(h.retryScanner).toHaveBeenCalledTimes(1))
    const latest = h.coordinator.request('dev')
    releaseFirst()
    const [oldResult, latestResult] = await Promise.all([first, latest])

    expect(oldResult).toMatchObject({ ok: false, code: 'E_STALE_INTENT', revision: 1 })
    expect(latestResult).toMatchObject({ ok: true, requestedMode: 'dev', inventoryMode: 'dev', revision: 2, scanRevision: 2 })
    expect(h.getSettings().process.showSystemProcesses).toBe(false)
    expect(h.cache.getProcesses()).toEqual([oldRow])
  })

  it('fails closed before persistence when the registered manager is unavailable', async () => {
    const h = createHarness()
    const coordinator = new ProcessScanModeCoordinator({
      appStore: h.appStore,
      scanner: h.scanner,
      scannerManager: null,
      featureEnabled: () => true,
      applySettings: h.applySettings
    })

    await expect(coordinator.request('all')).resolves.toMatchObject({
      ok: false,
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      code: 'E_NOT_READY'
    })
    expect(h.appStore.updateSettings).not.toHaveBeenCalled()
  })

  it('keeps every old state owner unchanged when persistence fails', async () => {
    const h = createHarness()
    h.appStore.updateSettings.mockImplementationOnce(() => { throw new Error('disk read-only') })

    await expect(h.coordinator.request('all')).resolves.toMatchObject({
      ok: false,
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      scanRevision: 0,
      code: 'E_PERSIST_FAILED'
    })
    expect(h.retryScanner).not.toHaveBeenCalled()
    expect(h.cache.getProcesses()).toEqual([oldRow])
  })

  it('keeps new intent/effective but old inventory and rows after a scan soft failure', async () => {
    const h = createHarness()
    h.retryScanner.mockResolvedValueOnce({ success: false, error: 'providers unavailable' })

    await expect(h.coordinator.request('all')).resolves.toMatchObject({
      ok: false,
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      scanRevision: 0,
      code: 'E_SCAN_FAILED',
      retryable: true,
      stale: true
    })
    expect(h.getSettings().process.showSystemProcesses).toBe(true)
    expect(h.cache.getProcesses()).toEqual([oldRow])
  })

  it('preserves the scanner-not-ready failure code after persistence and apply', async () => {
    const h = createHarness()
    h.retryScanner.mockResolvedValueOnce({ success: false, error: 'E_NOT_READY' })

    await expect(h.coordinator.request('all')).resolves.toMatchObject({
      ok: false,
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      scanRevision: 0,
      code: 'E_NOT_READY',
      retryable: true,
      stale: true
    })
    expect(h.getSettings().process.showSystemProcesses).toBe(true)
    expect(h.cache.getProcesses()).toEqual([oldRow])
  })

  it('rejects all mode before persistence when the feature gate is off', async () => {
    const h = createHarness()
    const coordinator = new ProcessScanModeCoordinator({
      appStore: h.appStore,
      scanner: h.scanner,
      scannerManager: h.scannerManager,
      featureEnabled: () => false,
      applySettings: h.applySettings
    })

    await expect(coordinator.request('all')).resolves.toMatchObject({
      ok: false,
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      code: 'E_FEATURE_DISABLED',
      rejected: true
    })
    expect(h.appStore.updateSettings).not.toHaveBeenCalled()
  })

  it('rebases a new intent on a newer shared cache revision', async () => {
    const h = createHarness()
    h.cache.updateProcessScanState({
      requestedMode: 'dev',
      effectiveMode: 'dev',
      inventoryMode: 'dev',
      revision: 7,
      scanRevision: 7,
      pending: false,
      stale: false,
      retryable: false
    })

    const result = await h.coordinator.request('all')

    expect(result).toMatchObject({ ok: true, requestedMode: 'all', revision: 8, scanRevision: 8 })
    expect(h.retryScanner).toHaveBeenCalledWith('processes', expect.objectContaining({
      processScan: expect.objectContaining({ scanRevision: 8 })
    }))
  })
})
