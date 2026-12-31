import { StrictMode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StartupProcessActivation } from '@shared/schemas/system-monitor'
import { useStartupProcessActivation } from './useStartupProcessActivation'

const target = { pid: 59164, processStartedAt: 1795841294559 }
const originalDevhub = window.devhub
const receive = vi.fn()

function setup(response: StartupProcessActivation) {
  const take = vi.fn().mockResolvedValue(response)
  window.devhub = { ...originalDevhub, window: { ...originalDevhub?.window, takeStartupProcess: take } }
  window.addEventListener('devhub:open-monitor', receive)
  return take
}

afterEach(() => {
  window.devhub = originalDevhub
  window.removeEventListener('devhub:open-monitor', receive)
  receive.mockClear()
})

describe('the cold target enters the existing navigation only after App initialization', () => {
  it('does not request or dispatch while the workspace receiver is absent', async () => {
    const take = setup({ target })
    const view = renderHook(({ ready }) => useStartupProcessActivation(ready), { initialProps: { ready: false } })
    expect(view.result.current).toBe(false)
    expect(take).not.toHaveBeenCalled()
    expect(receive).not.toHaveBeenCalled()
    view.rerender({ ready: true })
    await waitFor(() => expect(receive).toHaveBeenCalledTimes(1))
    expect((receive.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: 'process', ...target })
    expect(view.result.current).toBe(true)
  })

  it('holds one request through StrictMode remount and routes expired generations to the process list', async () => {
    const take = setup({ target: null })
    const view = renderHook(() => useStartupProcessActivation(true), { wrapper: StrictMode })
    await waitFor(() => expect(receive).toHaveBeenCalledTimes(1))
    expect(take).toHaveBeenCalledTimes(1)
    expect((receive.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: 'process' })
    expect(view.result.current).toBe(true)
  })

  it('leaves normal startup navigation alone', async () => {
    const take = setup(null)
    const view = renderHook(() => useStartupProcessActivation(true), { wrapper: StrictMode })
    await take.mock.results[0].value
    expect(receive).not.toHaveBeenCalled()
    expect(view.result.current).toBe(false)
  })
})
