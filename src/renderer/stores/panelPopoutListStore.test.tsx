import { act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPopout } from '@shared/schemas/r8-runtime'
import {
  __resetPanelPopoutListStoreForTests,
  acquirePanelPopoutPolling,
  refreshPanelPopoutList,
  refreshPanelPopoutListAfterMutation,
  usePanelPopoutListStore
} from './panelPopoutListStore'

const now = 1700000000000

function panelPopoutFixture(overrides: Partial<BrowserPopout> = {}): BrowserPopout {
  return {
    windowId: 'popout-panel-process',
    surface: 'process',
    targetId: 'r8-panel-process',
    mode: 'browserwindow',
    route: '/panel/process',
    title: 'DevHub process',
    pinned: false,
    bounds: null,
    createdAt: now,
    lastInteractedAt: now,
    lastHeartbeatAt: now,
    bridgeState: 'connected',
    ...overrides
  }
}

describe('panelPopoutListStore', () => {
  beforeEach(() => {
    __resetPanelPopoutListStoreForTests()
    delete (window.devhub as { r8?: unknown }).r8
  })

  afterEach(() => {
    __resetPanelPopoutListStoreForTests()
    vi.useRealTimers()
  })

  it('shares ONE poller across many legacy popout subscribers', async () => {
    vi.useFakeTimers()
    const listPopouts = vi.fn(async () => [] as BrowserPopout[])
    const openPopout = vi.fn(async () => panelPopoutFixture())
    const closePopout = vi.fn(async (windowId: string) => ({ success: true, windowId }))
    Object.assign(window.devhub, { r8: { panel: { openPopout, listPopouts, closePopout } } })

    const releases = Array.from({ length: 12 }, () => acquirePanelPopoutPolling())

    // Initial fetch fires once for the whole group, not once per button.
    await act(async () => { await Promise.resolve() })
    expect(listPopouts.mock.calls.length).toBe(1)

    // Advancing one poll interval adds exactly one more call regardless of count.
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(listPopouts.mock.calls.length).toBe(2)

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(listPopouts.mock.calls.length).toBe(3)

    // 12 buttons over 2 intervals would be 36 calls under per-button polling; the
    // shared poller keeps it at 3.
    expect(listPopouts.mock.calls.length).toBeLessThan(12)
    releases.forEach(release => release())
  })

  it('a failing list poll never emits a failure notification (silent recovery)', async () => {
    const listPopouts = vi.fn(async () => { throw new Error('RateLimitError: Rate limit exceeded') })
    const emit = vi.fn(async () => ({ success: true, id: 'n1', deduped: false, occurrenceCount: 1 }))
    Object.assign(window.devhub, { r8: { panel: { listPopouts }, notify: { emit } } })

    await act(async () => { await refreshPanelPopoutList() })

    expect(emit).not.toHaveBeenCalled()
    expect(usePanelPopoutListStore.getState().popouts).toEqual([])
  })

  it('queues one post-mutation read instead of reusing a stale in-flight snapshot', async () => {
    let resolveFirst!: (value: BrowserPopout[]) => void
    let resolveSecond!: (value: BrowserPopout[]) => void
    let resolveThird!: (value: BrowserPopout[]) => void
    const first = new Promise<BrowserPopout[]>(resolve => { resolveFirst = resolve })
    const second = new Promise<BrowserPopout[]>(resolve => { resolveSecond = resolve })
    const third = new Promise<BrowserPopout[]>(resolve => { resolveThird = resolve })
    const listPopouts = vi.fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second)
      .mockReturnValueOnce(third)
    Object.assign(window.devhub, { r8: { panel: { listPopouts } } })

    const staleRead = refreshPanelPopoutList()
    const afterMutationA = refreshPanelPopoutListAfterMutation()
    const afterMutationB = refreshPanelPopoutListAfterMutation()
    expect(afterMutationB).toBe(afterMutationA)
    expect(listPopouts).toHaveBeenCalledTimes(1)

    resolveFirst([])
    await staleRead
    await Promise.resolve()
    expect(listPopouts).toHaveBeenCalledTimes(2)

    const intermediate = panelPopoutFixture()
    const mutationDuringTrailingRead = refreshPanelPopoutListAfterMutation()
    expect(mutationDuringTrailingRead).toBe(afterMutationA)
    resolveSecond([intermediate])
    await waitFor(() => expect(listPopouts).toHaveBeenCalledTimes(3))

    const latest = panelPopoutFixture({ windowId: 'post-second-mutation' })
    resolveThird([latest])
    await afterMutationA
    expect(usePanelPopoutListStore.getState().popouts).toEqual([latest])
  })

  it('stops polling once the last subscriber releases (reference counting)', async () => {
    vi.useFakeTimers()
    const listPopouts = vi.fn(async () => [] as BrowserPopout[])
    Object.assign(window.devhub, { r8: { panel: { listPopouts } } })

    const releaseA = acquirePanelPopoutPolling()
    const releaseB = acquirePanelPopoutPolling()
    await act(async () => { await Promise.resolve() })
    const afterStart = listPopouts.mock.calls.length

    releaseA()
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    const stillPolling = listPopouts.mock.calls.length
    expect(stillPolling).toBeGreaterThan(afterStart)

    releaseB()
    const beforeIdle = listPopouts.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(listPopouts.mock.calls.length).toBe(beforeIdle)
  })
})
