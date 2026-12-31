import { UpdateError, record } from './common'

export type UpdateFetch = (url: string, options?: RequestInit) => Promise<Response>
export async function responseBytes(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []; let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new UpdateError('limit-exceeded')
      chunks.push(Buffer.from(value))
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  return Buffer.concat(chunks)
}
export async function boundedFetch(fetcher: UpdateFetch, url: string, options: RequestInit = {}, maxBytes = 4 * 1024 * 1024, timeoutMs = 10000): Promise<{ response: Response; bytes: Buffer }> {
  const controller = new AbortController()
  const abort = (): void => controller.abort(options.signal?.reason)
  if (options.signal?.aborted) abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new UpdateError('timeout')), timeoutMs)
  try {
    const response = await fetcher(url, { ...options, signal: controller.signal, redirect: 'manual' })
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new UpdateError('redirect-rejected') }
    if (response.status === 401 || response.status === 403) { await response.body?.cancel(); throw new UpdateError('auth-required') }
    const bytes = await responseBytes(response, maxBytes)
    return { response, bytes }
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason instanceof UpdateError ? controller.signal.reason : new UpdateError('cancelled')
    throw error
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort) }
}
export async function fetchMetadata(fetcher: UpdateFetch, url: string, signal: AbortSignal, accept = 'application/json'): Promise<Record<string, unknown>> {
  const { response, bytes } = await boundedFetch(fetcher, url, { signal, headers: { Accept: accept } }, 8 * 1024 * 1024)
  if (!response.ok) throw new UpdateError('offline')
  try { return record(JSON.parse(bytes.toString('utf8'))) } catch { throw new UpdateError('parse-error') }
}
