import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VirtualDesktopListResponse } from '@shared/schemas/r8-runtime'
import { useVirtualDesktop } from './useVirtualDesktop'

const desktopA = { id: '2439fd36-4943-43b0-aa9a-61dbf165add0', index: 0, name: null, current: true }
const desktopB = { id: 'c396b8bd-90bb-468f-979d-65f367f1a03f', index: 1, name: null, current: true }

describe('useVirtualDesktop refresh continuity', () => {
  const originalWindowManager = window.devhub.windowManager

  function installList(listVirtualDesktops: () => Promise<VirtualDesktopListResponse>): void {
    Object.assign(window.devhub, {
      windowManager: { ...window.devhub.windowManager, listVirtualDesktops }
    })
  }

  afterEach(() => {
    Object.assign(window.devhub, { windowManager: originalWindowManager })
  })

  it('keeps the latest completed desktop list when an older request finishes last', async () => {
    let resolveFirst!: (value: VirtualDesktopListResponse) => void
    let resolveSecond!: (value: VirtualDesktopListResponse) => void
    const listVirtualDesktops = vi.fn()
      .mockImplementationOnce(() => new Promise<VirtualDesktopListResponse>(resolve => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise<VirtualDesktopListResponse>(resolve => { resolveSecond = resolve }))
    installList(listVirtualDesktops)
    const { result } = renderHook(() => useVirtualDesktop())
    expect(listVirtualDesktops).toHaveBeenCalledTimes(1)

    let second!: Promise<void>
    act(() => { second = result.current.refresh() })
    expect(listVirtualDesktops).toHaveBeenCalledTimes(2)
    resolveSecond({ desktops: [desktopB] })
    await act(async () => { await second })
    expect(result.current.desktops).toEqual([desktopB])

    resolveFirst({ desktops: [desktopA] })
    await act(async () => { await Promise.resolve() })
    expect(result.current.desktops).toEqual([desktopB])
  })

  it('publishes a trusted nonempty body from a degraded first response', async () => {
    installList(vi.fn().mockResolvedValue({
      desktops: [desktopA],
      unavailableReason: 'E_TIMEOUT:virtual desktop provider'
    }))

    const { result } = renderHook(() => useVirtualDesktop())
    await waitFor(() => expect(result.current.unavailableReason).toBe('E_TIMEOUT:virtual desktop provider'))

    expect(result.current.desktops).toEqual([desktopA])
  })

  it('preserves the trusted desktop list when a refresh becomes unavailable', async () => {
    const listVirtualDesktops = vi.fn()
      .mockResolvedValueOnce({ desktops: [desktopA] })
      .mockRejectedValueOnce(new Error('E_TIMEOUT:virtual desktop provider'))
    installList(listVirtualDesktops)
    const { result } = renderHook(() => useVirtualDesktop())
    await waitFor(() => expect(result.current.desktops).toEqual([desktopA]))

    await act(async () => { await result.current.refresh() })

    expect(result.current.desktops).toEqual([desktopA])
    expect(result.current.unavailableReason).toBe('E_TIMEOUT:virtual desktop provider')
  })
})
