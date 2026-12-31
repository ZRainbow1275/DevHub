import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildPopoutContentReadyMessage, schedulePopoutContentReadyAfterPaint } from './popoutContentReady'

const transactionId = '11111111-1111-4111-8111-111111111111'
const nonce = '22222222-2222-4222-8222-222222222222'
const handoffHash = 'a'.repeat(64)
const search = `?r8Popout=popout-1&r8HandoffTransaction=${transactionId}&r8HandoffNonce=${nonce}&r8HandoffRevision=7&r8HandoffHash=${handoffHash}`

describe('popoutContentReady', () => {
  afterEach(() => vi.restoreAllMocks())

  it('validates the handoff query and acknowledges only after two animation frames', async () => {
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      callbacks.push(callback)
      return callbacks.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    const bridgeMessage = vi.fn(async () => ({ success: true }))

    schedulePopoutContentReadyAfterPaint(bridgeMessage, search)
    expect(bridgeMessage).not.toHaveBeenCalled()

    callbacks.shift()?.(10)
    expect(bridgeMessage).not.toHaveBeenCalled()
    callbacks.shift()?.(20)
    await Promise.resolve()

    expect(bridgeMessage).toHaveBeenCalledWith({
      windowId: 'popout-1',
      type: 'content-ready',
      transactionId,
      nonce,
      handoffRevision: 7,
      handoffHash,
      paintedAt: expect.any(Number)
    })
  })

  it('does not acknowledge an absent or malformed transaction', () => {
    expect(buildPopoutContentReadyMessage('?r8Popout=popout-1')).toBeNull()
    expect(buildPopoutContentReadyMessage(search.replace(handoffHash, 'not-a-hash'))).toBeNull()
    expect(buildPopoutContentReadyMessage(search.replace(transactionId, 'not-a-uuid'))).toBeNull()
    expect(buildPopoutContentReadyMessage(search.replace('r8HandoffRevision=7', 'r8HandoffRevision=0'))).toBeNull()
    expect(buildPopoutContentReadyMessage(search, -1)).toBeNull()

    const requestAnimationFrame = vi.spyOn(window, 'requestAnimationFrame')
    const bridgeMessage = vi.fn(async () => ({ success: true }))
    schedulePopoutContentReadyAfterPaint(bridgeMessage, '?r8Popout=popout-1')

    expect(requestAnimationFrame).not.toHaveBeenCalled()
    expect(bridgeMessage).not.toHaveBeenCalled()
  })
})
