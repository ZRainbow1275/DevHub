import type { PopoutBridgeMessage } from '@shared/schemas/r8-runtime'

type BridgeMessage = (message: PopoutBridgeMessage) => Promise<unknown>

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SHA256_PATTERN = /^[a-f0-9]{64}$/u

export function buildPopoutContentReadyMessage(
  search: string,
  paintedAt = Date.now()
): Extract<PopoutBridgeMessage, { type: 'content-ready' }> | null {
  const params = new URLSearchParams(search)
  const windowId = params.get('r8Popout')
  const transactionId = params.get('r8HandoffTransaction')
  const nonce = params.get('r8HandoffNonce')
  const handoffRevision = Number(params.get('r8HandoffRevision'))
  const handoffHash = params.get('r8HandoffHash')
  if (
    !windowId
    || !transactionId
    || !UUID_V4_PATTERN.test(transactionId)
    || !nonce
    || !UUID_V4_PATTERN.test(nonce)
    || !Number.isSafeInteger(handoffRevision)
    || handoffRevision <= 0
    || !handoffHash
    || !SHA256_PATTERN.test(handoffHash)
    || !Number.isSafeInteger(paintedAt)
    || paintedAt < 0
  ) return null
  return { windowId, type: 'content-ready', transactionId, nonce, handoffRevision, handoffHash, paintedAt }
}

export function schedulePopoutContentReadyAfterPaint(
  bridgeMessage: BridgeMessage | undefined = window.devhub?.r8?.popout?.bridgeMessage,
  searchOrMessage: string | Omit<Extract<PopoutBridgeMessage, { type: 'content-ready' }>, 'paintedAt'> = window.location.search
): () => void {
  if (!bridgeMessage || typeof window.requestAnimationFrame !== 'function') return () => undefined
  const buildMessage = (paintedAt = Date.now()) => typeof searchOrMessage === 'string'
    ? buildPopoutContentReadyMessage(searchOrMessage, paintedAt) : { ...searchOrMessage, paintedAt }
  if (!buildMessage(0)) return () => undefined

  let cancelled = false
  let firstFrame = 0
  let secondFrame = 0
  firstFrame = window.requestAnimationFrame(() => {
    secondFrame = window.requestAnimationFrame(() => {
      if (cancelled) return
      const message = buildMessage()
      if (!message) return
      void bridgeMessage(message).catch(error => {
        console.error('[popout] content-ready acknowledgement failed', error)
      })
    })
  })

  return () => {
    cancelled = true
    window.cancelAnimationFrame(firstFrame)
    if (secondFrame) window.cancelAnimationFrame(secondFrame)
  }
}
