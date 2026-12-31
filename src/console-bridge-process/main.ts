// source: 0602/03-spec §5.2 — ConsoleBridge utility process entry (mirrors watchdog-process build).
// Hosts the koffi Win32 console attach/inject behind a global serialization mutex; speaks the
// console-bridge RPC protocol with the main process over the utilityProcess parentPort.

import {
  consoleBridgeRpcRequestSchema,
  consoleBridgeRpcResponseSchema,
  type ConsoleBridgeRpcRequest,
  type ConsoleBridgeRpcResponse
} from '../shared/schemas/console-bridge-rpc.ts'
import { loadConsoleNative, type NativeBridge } from '../main/services/console-bridge/consoleNative.ts'

// utilityProcess exposes a parentPort on process; type it loosely (Electron injects it).
interface ParentPortLike {
  postMessage: (message: unknown) => void
  on: (event: 'message', listener: (message: { data?: unknown } | unknown) => void) => void
  start?: () => void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort

// Global mutex: serialize every attach op so concurrent FreeConsole/AttachConsole never cross-talk.
let chain: Promise<void> = Promise.resolve()

function serialize<T>(op: () => T): Promise<T> {
  const run = chain.then(() => op())
  chain = run.then(() => undefined, () => undefined)
  return run
}

function handleRequest(native: NativeBridge, request: ConsoleBridgeRpcRequest): Promise<ConsoleBridgeRpcResponse> {
  if (request.method === 'probe') {
    return Promise.resolve(consoleBridgeRpcResponseSchema.parse({
      id: request.id,
      method: 'probe',
      ok: native.available,
      probe: {
        available: native.available,
        koffiLoaded: native.koffiLoaded,
        reason: native.available ? undefined : native.reason
      }
    }))
  }

  if (!native.available) {
    if (request.method === 'target-capability') {
      return Promise.resolve(consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'target-capability',
        ok: false,
        capability: {
          pid: request.params.pid,
          mode: 'unavailable',
          readable: false,
          writable: false,
          reason: native.reason
        }
      }))
    }
    if (request.method === 'read-title') {
      return Promise.resolve(consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'read-title',
        ok: false,
        titleRead: {
          ok: false,
          pid: request.params.pid,
          attached: false,
          error: native.reason
        }
      }))
    }
    if (request.method === 'read-tail') {
      return Promise.resolve(consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'read-tail',
        ok: false,
        read: { ok: false, pid: request.params.pid, attached: false, degradedTo: 'unavailable', error: native.reason }
      }))
    }
    return Promise.resolve(consoleBridgeRpcResponseSchema.parse({
      id: request.id,
      method: 'inject',
      ok: false,
      inject: { ok: false, pid: request.params.pid, errorKind: 'bridge_unavailable', error: native.reason }
    }))
  }

  if (request.method === 'target-capability') {
    const { pid } = request.params
    return serialize(() => native.targetCapability(pid)).then(result =>
      consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'target-capability',
        ok: result.mode !== 'unavailable',
        capability: {
          pid,
          mode: result.mode,
          readable: result.readable,
          writable: result.writable,
          reason: result.reason
        }
      })
    )
  }

  if (request.method === 'read-title') {
    const { pid } = request.params
    return serialize(() => native.readTitle(pid)).then(result =>
      consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'read-title',
        ok: result.ok,
        titleRead: {
          ok: result.ok,
          pid,
          title: result.title,
          attached: result.attached,
          error: result.error
        }
      })
    )
  }

  if (request.method === 'read-tail') {
    const { pid, lines, maxChars } = request.params
    return serialize(() => native.readTail(pid, lines, maxChars)).then(result =>
      consoleBridgeRpcResponseSchema.parse({
        id: request.id,
        method: 'read-tail',
        ok: result.ok,
        read: {
          ok: result.ok,
          pid,
          text: result.text,
          title: result.title,
          lineCount: result.lineCount,
          attached: result.attached,
          degradedTo: result.ok ? undefined : 'title-only',
          error: result.error
        }
      })
    )
  }

  const { pid, text, appendEnter, charDelayMs } = request.params
  return serialize(() => native.inject(pid, text, appendEnter, charDelayMs)).then(result =>
    consoleBridgeRpcResponseSchema.parse({
      id: request.id,
      method: 'inject',
      ok: result.ok,
      inject: {
        ok: result.ok,
        pid,
        charsWritten: result.charsWritten,
        error: result.error,
        errorKind: result.errorKind
      }
    })
  )
}

function start(): void {
  if (!parentPort) {
    process.stderr.write('[console-bridge] no parentPort; utility process cannot communicate\n')
    return
  }
  const native = loadConsoleNative()
  parentPort.on('message', rawMessage => {
    const payload = (rawMessage as { data?: unknown }).data ?? rawMessage
    void Promise.resolve()
      .then(() => consoleBridgeRpcRequestSchema.parse(payload))
      .then(request => handleRequest(native, request))
      .then(response => parentPort.postMessage(response))
      .catch(error => {
        const id = typeof payload === 'object' && payload !== null && 'id' in payload ? String((payload as { id: unknown }).id) : 'unknown'
        const method = typeof payload === 'object' && payload !== null && 'method' in payload ? (payload as { method: unknown }).method : 'probe'
        parentPort.postMessage(consoleBridgeRpcResponseSchema.parse({
          id,
          method: method === 'target-capability' || method === 'read-title' || method === 'read-tail' || method === 'inject' ? method : 'probe',
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }))
      })
  })
  parentPort.start?.()
}

start()
