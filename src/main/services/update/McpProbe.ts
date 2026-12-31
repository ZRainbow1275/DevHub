import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import * as path from 'node:path'
import { check, record, strings, text, UpdateError, reasonOf, safeDisplay } from './common'
import type { UpdateCheck, UpdateReason } from '@shared/schemas/environment-update'
import { boundedFetch, type UpdateFetch, responseBytes } from './network'

const MODERN = '2026-07-28'
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const
const MAX_BYTES = 2 * 1024 * 1024
export interface McpProbeInput {
  transport: 'stdio' | 'http' | 'sse' | 'ws' | 'unknown'
  command?: string; args?: string[]; cwd?: string; env?: Record<string, string>
  url?: string; headers?: Record<string, string>; helper?: boolean
}
export interface McpProbeResult {
  check: UpdateCheck; protocolVersion: string | null; serverName: string | null; serverVersion: string | null
  inventory: Record<'tools' | 'resources' | 'prompts', { status: UpdateCheck['status']; count: number | null }>
  cleanup: UpdateCheck
}
class RpcError extends UpdateError {
  constructor(readonly rpc: Record<string, unknown>, readonly httpStatus?: number) { super('rpc-error') }
}
interface RpcTransport {
  pid?: number
  request: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>
  notify: (method: string, params?: Record<string, unknown>) => Promise<void>
  setVersion: (version: string) => void
  close: () => Promise<UpdateCheck>
}
function modernError(error: unknown): boolean {
  return error instanceof RpcError && ([-32020, -32021, -32022].includes(Number(error.rpc.code)) || error.httpStatus === 404 && error.rpc.code === -32601)
}
function completeResult(value: unknown): Record<string, unknown> {
  const result = record(value)
  if (result.resultType !== undefined && result.resultType !== 'complete') throw new UpdateError('permission-required')
  return result
}
function baseEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'ELECTRON_RUN_AS_NODE']) if (process.env[name] !== undefined) env[name] = process.env[name]
  return env
}
export function candidateEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv { return { ...baseEnvironment(), ...extra } }

export async function stdioTransport(input: McpProbeInput, signal: AbortSignal, wire: 'mcp' | 'codex' = 'mcp'): Promise<RpcTransport> {
  const command = input.command ?? ''
  const basename = path.basename(command.replace(/\\/g, '/')).replace(/\.(cmd|exe)$/i, '').toLowerCase()
  if (!command || /^(cmd|powershell|pwsh|bash|sh|npx|npm|pnpm|uvx|pipx)$/.test(basename) || /\.cmd$/i.test(command)) throw new UpdateError('wrapper-unsupported')
  if (signal.aborted) throw new UpdateError('cancelled')
  const child = spawn(command, input.args ?? [], { cwd: input.cwd, env: candidateEnvironment(input.env), stdio: 'pipe', windowsHide: true, timeout: 22000 })
  const header = wire === 'mcp' ? { jsonrpc: '2.0' } : {}
  const pending = new Map<string, { resolve: (value: Record<string, unknown>) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> }>()
  const abandoned = new Set<string>()
  let sequence = 0; let received = 0; let buffer = ''; let fault: UpdateError | null = null
  const decoder = new StringDecoder('utf8')
  function fail(reason: UpdateReason): void {
    fault = new UpdateError(reason)
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(fault) }
    pending.clear()
  }
  function accept(value: unknown): void {
    const rpc = record(value)
    if ((wire === 'mcp' || rpc.jsonrpc !== undefined) && rpc.jsonrpc !== '2.0') { fail('protocol-error'); return }
    if (typeof rpc.method === 'string') {
      if (rpc.id !== undefined) {
        // No sampling, elicitation, roots, business tools or model work is implemented by a diagnostic client.
        child.stdin.write(JSON.stringify({ ...header, id: rpc.id, error: { code: -32601, message: 'Diagnostic client does not support client requests' } }) + '\n')
      }
      return
    }
    const id = String(rpc.id)
    if (abandoned.has(id)) return
    const request = pending.get(id)
    if (!request) { fail('correlation-error'); return }
    pending.delete(id); clearTimeout(request.timer)
    if (rpc.error !== undefined) request.reject(new RpcError(record(rpc.error)))
    else if (rpc.result === undefined) request.reject(new UpdateError('protocol-error'))
    else { try { request.resolve(completeResult(rpc.result)) } catch (error) { request.reject(error) } }
  }
  child.stdout.on('data', (chunk: Buffer) => {
    received += chunk.length
    if (received > MAX_BYTES) { fail('limit-exceeded'); return }
    buffer += decoder.write(chunk)
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1)
      if (!line) continue
      try { accept(JSON.parse(line)) } catch (error) { fail(error instanceof UpdateError ? error.reason : 'protocol-error') }
    }
  })
  // Never persist stderr: it can contain config credentials even when the RPC stream is harmless.
  child.stderr.on('data', (chunk: Buffer) => { received += chunk.length; if (received > MAX_BYTES) fail('limit-exceeded') })
  child.on('error', () => fail('io-error'))
  child.on('exit', () => { if (pending.size) fail('protocol-error') })
  child.stdin.on('error', () => { if (pending.size) fail('protocol-error') })
  const abort = (): void => fail('cancelled')
  signal.addEventListener('abort', abort, { once: true })
  return {
    pid: child.pid,
    setVersion: () => undefined,
    request: (method, params, timeoutMs = 7000) => new Promise((resolve, reject) => {
      if (fault || signal.aborted || child.exitCode !== null || child.signalCode !== null) { reject(fault ?? new UpdateError('cancelled')); return }
      const id = `devhub-${++sequence}`
      const timer = setTimeout(() => {
        pending.delete(id); abandoned.add(id)
        if (wire === 'mcp') child.stdin.write(JSON.stringify({ ...header, method: 'notifications/cancelled', params: { requestId: id } }) + '\n')
        reject(new UpdateError('timeout'))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(JSON.stringify({ ...header, id, method, params }) + '\n')
    }),
    notify: async (method, params = {}) => { if (fault) throw fault; child.stdin.write(JSON.stringify({ ...header, method, params }) + '\n') },
    close: async () => {
      signal.removeEventListener('abort', abort)
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new UpdateError('cancelled')) }
      pending.clear(); child.stdin.end()
      return closeChild(child)
    }
  }
}
async function closeChild(child: ChildProcessWithoutNullStreams): Promise<UpdateCheck> {
  if (child.exitCode !== null || child.signalCode !== null) return check('passed')
  const waitExit = (ms: number): Promise<boolean> => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(true); return }
    const onExit = (): void => { clearTimeout(timer); resolve(true) }
    const timer = setTimeout(() => { child.removeListener('exit', onExit); resolve(false) }, ms)
    child.once('exit', onExit)
  })
  if (await waitExit(250)) return check('passed')
  // The still-live ChildProcess handle is the ownership proof. Never target observed external CLI PIDs.
  if (process.platform === 'win32' && child.pid && child.exitCode === null && child.signalCode === null) {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 1500 })
    await new Promise<void>(resolve => { killer.once('error', () => resolve()); killer.once('exit', () => resolve()) })
  } else child.kill('SIGTERM')
  if (await waitExit(500)) return check('passed')
  child.kill('SIGKILL')
  return await waitExit(500) ? check('passed') : check('partial', 'recovery-pending')
}

export async function* sseEvents(response: Response, maxBytes = MAX_BYTES): AsyncGenerator<{ event: string; data: string }> {
  if (!response.body) throw new UpdateError('protocol-error')
  const reader = response.body.getReader(); const decoder = new TextDecoder()
  let total = 0; let buffer = ''; let event = 'message'; let data: string[] = []
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break
      total += chunk.value.byteLength; if (total > maxBytes) throw new UpdateError('limit-exceeded')
      buffer += decoder.decode(chunk.value, { stream: true })
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, ''); buffer = buffer.slice(end + 1)
        if (!line) { if (data.length) yield { event, data: data.join('\n') }; data = []; event = 'message' }
        else if (line.startsWith('event:')) event = line.slice(6).trimStart()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (buffer || data.length) throw new UpdateError('protocol-error')
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
}
async function httpTransport(input: McpProbeInput, signal: AbortSignal, fetcher: UpdateFetch): Promise<RpcTransport> {
  const url = new URL(input.url ?? '')
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw new UpdateError('path-rejected')
  let version = MODERN; let session: string | null = null; let sequence = 0; let endpoint = url.toString()
  const legacy = input.transport === 'sse'
  const streamController = new AbortController()
  const abort = (): void => streamController.abort()
  signal.addEventListener('abort', abort, { once: true })
  const waiting = new Map<string, { resolve: (result: Record<string, unknown>) => void; reject: (error: unknown) => void }>()
  let stream: Promise<void> | null = null
  let legacyFailure: unknown
  async function handleRpc(value: unknown, id: string, allowNoId = false): Promise<Record<string, unknown> | null> {
    const rpc = record(value)
    if (rpc.jsonrpc !== '2.0') throw new UpdateError('protocol-error')
    if (rpc.method !== undefined) {
      if (rpc.id !== undefined) throw new UpdateError('permission-required')
      return null
    }
    if (rpc.id !== id && !(allowNoId && rpc.id === undefined && rpc.error !== undefined)) throw new UpdateError('correlation-error')
    if (rpc.error !== undefined) throw new RpcError(record(rpc.error))
    if (rpc.result === undefined) throw new UpdateError('protocol-error')
    return completeResult(rpc.result)
  }
  async function startLegacyStream(): Promise<void> {
    let readyResolve: () => void = () => undefined; let readyReject: (error: unknown) => void = () => undefined
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject })
    stream = (async () => {
      try {
        const response = await fetcher(url.toString(), { method: 'GET', signal: streamController.signal, redirect: 'manual', headers: { ...input.headers, Accept: 'text/event-stream' } })
        if (response.status === 401 || response.status === 403) throw new UpdateError('auth-required')
        if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) throw new UpdateError('protocol-error')
        for await (const event of sseEvents(response)) {
          if (event.event === 'endpoint') {
            const resolved = new URL(event.data, url)
            if (resolved.origin !== url.origin || resolved.username || resolved.password) throw new UpdateError('redirect-rejected')
            endpoint = resolved.toString(); readyResolve()
          } else if (event.event === 'message' && event.data) {
            const rpc = record(JSON.parse(event.data)); const id = String(rpc.id); const waiter = waiting.get(id)
            if (!waiter) { if (rpc.method && rpc.id === undefined) continue; throw new UpdateError('correlation-error') }
            try { const result = await handleRpc(rpc, id); if (result) { waiting.delete(id); waiter.resolve(result) } } catch (error) { waiting.delete(id); waiter.reject(error) }
          }
        }
        throw new UpdateError('protocol-error')
      } catch (error) { legacyFailure = error; readyReject(error); for (const item of waiting.values()) item.reject(error); waiting.clear() }
    })()
    await ready
  }
  if (legacy) {
    try { await startLegacyStream() }
    catch (error) { signal.removeEventListener('abort', abort); streamController.abort(); await stream; throw error }
  }
  async function post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (signal.aborted) throw new UpdateError('cancelled')
    const id = text(body.id)
    const headers: Record<string, string> = { ...input.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version }
    if (version === MODERN) headers['Mcp-Method'] = String(body.method)
    if (session) headers['Mcp-Session-Id'] = session
    if (legacyFailure) throw legacyFailure
    let legacyResult: Promise<Record<string, unknown>> | null = null
    if (legacy && id) {
      legacyResult = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }))
      // A stream can fail before the POST response arrives. Keep that rejection handled until it is awaited.
      void legacyResult.catch(() => undefined)
    }
    let response: Response
    try { response = await fetcher(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual' }) }
    catch (error) { waiting.delete(id ?? ''); throw error }
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new UpdateError('redirect-rejected') }
    if (response.status === 401 || response.status === 403) { await response.body?.cancel(); throw new UpdateError('auth-required') }
    if (version !== MODERN) {
      const issued = response.headers.get('Mcp-Session-Id')
      if (issued) { if (!/^[\x21-\x7e]{1,512}$/.test(issued)) throw new UpdateError('protocol-error'); session = issued }
    }
    if (legacyResult) { await response.body?.cancel(); if (!response.ok) { waiting.delete(id ?? ''); throw new RpcError({}, response.status) }; return legacyResult }
    if (!id) { await response.body?.cancel(); if (!response.ok) throw new UpdateError('protocol-error'); return {} }
    let result: Record<string, unknown> | null = null
    try {
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        for await (const event of sseEvents(response)) {
          if (!event.data) continue
          result = await handleRpc(JSON.parse(event.data), id)
          if (result) break
        }
      } else {
        const bytes = await responseBytes(response, MAX_BYTES)
        if (!bytes.length || !response.headers.get('content-type')?.includes('application/json')) throw new RpcError({}, response.status)
        result = await handleRpc(JSON.parse(bytes.toString('utf8')), id, !response.ok)
      }
    } catch (error) { if (error instanceof RpcError) throw new RpcError(error.rpc, response.status); throw error }
    if (!response.ok) throw new RpcError({}, response.status)
    if (!result) throw new UpdateError('protocol-error')
    return result
  }
  return {
    request: (method, params) => post({ jsonrpc: '2.0', id: `devhub-${++sequence}`, method, params }),
    notify: async (method, params = {}) => { await post({ jsonrpc: '2.0', method, params }) },
    setVersion: value => { version = value },
    close: async () => {
      signal.removeEventListener('abort', abort); streamController.abort()
      await stream
      if (session) {
        try { await boundedFetch(fetcher, endpoint, { method: 'DELETE', headers: { ...input.headers, 'Mcp-Session-Id': session, 'MCP-Protocol-Version': version } }, 4096, 1500) }
        catch { return check('partial', 'recovery-pending') }
      }
      return check('passed')
    }
  }
}

export async function probeMcp(input: McpProbeInput, options: { signal?: AbortSignal; fetch?: UpdateFetch; timeoutMs?: number } = {}): Promise<McpProbeResult> {
  const result: McpProbeResult = { check: check('pending'), protocolVersion: null, serverName: null, serverVersion: null,
    inventory: { tools: { status: 'not-applicable', count: null }, resources: { status: 'not-applicable', count: null }, prompts: { status: 'not-applicable', count: null } }, cleanup: check('pending') }
  if (input.helper || input.transport === 'ws' || input.transport === 'unknown') { result.check = check('failed', input.helper ? 'wrapper-unsupported' : 'unsupported-transport'); result.cleanup = check('not-applicable'); return result }
  const controller = new AbortController()
  const abort = (): void => controller.abort(new UpdateError('cancelled'))
  options.signal?.addEventListener('abort', abort, { once: true }); if (options.signal?.aborted) abort()
  const timer = setTimeout(() => controller.abort(new UpdateError('timeout')), options.timeoutMs ?? 20000)
  let transport: RpcTransport | null = null
  try {
    transport = input.transport === 'stdio' ? await stdioTransport(input, controller.signal) : await httpTransport(input, controller.signal, options.fetch ?? globalThis.fetch)
    const metadata = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: 'DevHubDiagnostic', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} }
    let capabilities: Record<string, unknown>; let server: Record<string, unknown>; let modern = input.transport !== 'sse'
    let discovered: Record<string, unknown> | null = null
    if (modern) {
      try { discovered = await transport.request('server/discover', { _meta: metadata }, 2500) }
      catch (error) {
        if (modernError(error)) throw new UpdateError(error instanceof RpcError && error.rpc.code === -32022 ? 'protocol-version-unsupported' : 'protocol-error')
        if ((input.transport === 'stdio' && (error instanceof RpcError || error instanceof UpdateError && error.reason === 'timeout')) || (error instanceof RpcError && [400, 404, 405].includes(error.httpStatus ?? 0))) modern = false
        else throw error
      }
    }
    if (modern && discovered) {
      if (!strings(discovered.supportedVersions).includes(MODERN)) throw new UpdateError('protocol-version-unsupported')
      result.protocolVersion = MODERN; capabilities = record(discovered.capabilities); server = record(record(discovered._meta)['io.modelcontextprotocol/serverInfo'])
    } else {
      transport.setVersion(LEGACY[0])
      const initParams = { protocolVersion: LEGACY[0], capabilities: {}, clientInfo: { name: 'DevHubDiagnostic', version: '1' } }
      let initialized: Record<string, unknown>
      try { initialized = await transport.request('initialize', initParams) }
      catch (error) {
        if (input.transport !== 'http' || modernError(error) || !(error instanceof RpcError) || ![404, 405].includes(error.httpStatus ?? 0)) throw error
        await transport.close()
        transport = null
        transport = await httpTransport({ ...input, transport: 'sse' }, controller.signal, options.fetch ?? globalThis.fetch)
        transport.setVersion(LEGACY[0])
        initialized = await transport.request('initialize', initParams)
      }
      const version = text(initialized.protocolVersion)
      if (!version || !LEGACY.some(value => value === version)) throw new UpdateError('protocol-version-unsupported')
      result.protocolVersion = version; transport.setVersion(version)
      await transport.notify('notifications/initialized')
      capabilities = record(initialized.capabilities); server = record(initialized.serverInfo)
    }
    result.serverName = safeDisplay(server.name); result.serverVersion = safeDisplay(server.version)
    for (const capability of ['tools', 'resources', 'prompts'] as const) {
      if (capabilities[capability] === undefined) continue
      let cursor: string | null = null; let count = 0; const seen = new Set<string>(); let done = false
      for (let page = 0; page < 10; page++) {
        const data = await transport.request(`${capability}/list`, { ...(cursor ? { cursor } : {}), ...(modern ? { _meta: metadata } : {}) })
        const list = data[capability]
        if (!Array.isArray(list) || list.some(item => !text(record(item).name) && !(capability === 'resources' && text(record(item).uri)))) throw new UpdateError('protocol-error')
        count += list.length
        if (count > 1000) throw new UpdateError('limit-exceeded')
        cursor = text(data.nextCursor)
        if (cursor && (cursor.length > 2048 || seen.has(cursor))) throw new UpdateError('protocol-error')
        result.inventory[capability] = { status: cursor ? 'partial' : count ? 'passed' : 'empty', count }
        if (!cursor) { done = true; break }
        seen.add(cursor)
      }
      if (!done) { result.check = check('partial', 'limit-exceeded'); return result }
    }
    result.check = check('passed', null, [`protocol:${result.protocolVersion}`, ...Object.entries(result.inventory).map(([name, data]) => `${name}:${data.status}:${data.count ?? 'not-applicable'}`)])
  } catch (error) {
    const abortReason = controller.signal.reason
    const original = record(error)
    const socket = original.syscall === 'connect' ? original : record(original.cause)
    const connectionDenied = (input.transport === 'http' || input.transport === 'sse') &&
      !(error instanceof UpdateError) && socket.syscall === 'connect' &&
      (socket.code === 'EACCES' || socket.code === 'EPERM')
    if (abortReason instanceof UpdateError) {
      result.check = check('failed', abortReason.reason)
    } else if (connectionDenied) {
      result.check = check('failed', 'offline', [`connect:${socket.code}`])
    } else {
      result.check = check('failed', reasonOf(error))
    }
  }
  finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); result.cleanup = transport ? await transport.close() : check('not-applicable'); if (result.cleanup.status === 'partial') result.check = check('partial', 'recovery-pending') }
  return result
}
