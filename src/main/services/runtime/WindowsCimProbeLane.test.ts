import { expect, it, vi } from 'vitest'
import { WindowsCimProbeLane } from './WindowsCimProbeLane'

it('cancels a queued probe without releasing the active holder or the next active waiter', async () => {
  const lane = new WindowsCimProbeLane()
  const owner = await lane.acquire()
  const controller = new AbortController()
  const removed = lane.acquire(controller.signal)
  const nextStarted = vi.fn()
  const next = lane.acquire().then(release => { nextStarted(); return release })
  const lastStarted = vi.fn()
  const last = lane.acquire().then(release => { lastStarted(); return release })

  const cancelled = new Error('cancelled before admission')
  controller.abort(cancelled)
  await expect(removed).rejects.toBe(cancelled)
  expect(nextStarted).not.toHaveBeenCalled()
  owner()
  const releaseNext = await next
  expect(nextStarted).toHaveBeenCalledTimes(1)
  expect(lastStarted).not.toHaveBeenCalled()
  releaseNext()
  const releaseLast = await last
  expect(lastStarted).toHaveBeenCalledTimes(1)
  releaseLast()
})
