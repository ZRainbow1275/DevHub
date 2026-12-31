import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePopoutHeartbeat } from './usePopoutHeartbeat'

describe('usePopoutHeartbeat', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('retries after a transient bridge rejection and stops on unmount', async () => {
    vi.useFakeTimers()
    const bridgeMessage = vi.fn()
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockResolvedValue({ success: true })
    Object.assign(window.devhub, { r8: { popout: { bridgeMessage } } })

    const { unmount } = renderHook(() => usePopoutHeartbeat('monitor-codex'))
    await act(async () => {
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(bridgeMessage).toHaveBeenCalledTimes(3)
    expect(bridgeMessage).toHaveBeenCalledWith(expect.objectContaining({
      windowId: 'monitor-codex',
      type: 'heartbeat'
    }))

    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(bridgeMessage).toHaveBeenCalledTimes(3)
  })
})
