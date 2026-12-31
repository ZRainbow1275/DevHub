import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConsoleBridgeClient, type ConsoleBridgeSpawner, type UtilityProcessLike } from './ConsoleBridgeClient'

function makeClient(overrides: Partial<ConstructorParameters<typeof ConsoleBridgeClient>[0]> = {}): ConsoleBridgeClient {
  return new ConsoleBridgeClient({
    isEnabled: () => true,
    resolveEntryFile: () => 'C:/out/main/console-bridge-process/main.js',
    spawner: { spawn: () => null },
    ...overrides
  })
}

describe('ConsoleBridgeClient degradation (never throws)', () => {
  it('waits for the exact reader exit after requesting shutdown', async () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn(() => true) })
    const client = makeClient({ spawner: { spawn: () => child } })
    client.start()
    const settled = vi.fn()
    const stopped = client.disposeAndWaitForExit().then(settled)
    expect(child.kill).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    child.emit('exit', 0)
    await stopped
    expect(settled).toHaveBeenCalledWith(true)
  })

  it('reports unavailable when the feature flag is OFF', async () => {
    const client = makeClient({ isEnabled: () => false })
    const probe = await client.probe()
    expect(probe.available).toBe(false)
    expect(probe.degradedTo).toBe('unavailable')
    const read = await client.readTail({ pid: 1234 })
    expect(read.ok).toBe(false)
    expect(read.degradedTo).toBe('unavailable')
    const title = await client.readTitle({ pid: 1234 })
    expect(title.ok).toBe(false)
    expect(title.error).toContain('E_FLAG_OFF')
    const capability = await client.targetCapability({ pid: 1234 })
    expect(capability.mode).toBe('unavailable')
    expect(capability.readable).toBe(false)
    expect(capability.writable).toBe(false)
    const inject = await client.inject({ pid: 1234, text: '请继续' })
    expect(inject.ok).toBe(false)
    expect(inject.errorKind).toBe('bridge_unavailable')
    client.dispose()
  })

  it('reports unavailable when the entry file is not built', async () => {
    const client = makeClient({ resolveEntryFile: () => null })
    const probe = await client.probe()
    expect(probe.available).toBe(false)
    expect(probe.reason).toContain('E_BRIDGE_ENTRY')
    client.dispose()
  })

  it('reports unavailable when the spawner returns null (koffi/spawn failure surrogate)', async () => {
    const client = makeClient({ spawner: { spawn: () => null } })
    const read = await client.readTail({ pid: 999 })
    expect(read.ok).toBe(false)
    expect(read.error).toContain('E_BRIDGE_SPAWN')
    const capability = await client.targetCapability({ pid: 999 })
    expect(capability.mode).toBe('unavailable')
    expect(capability.reason).toContain('E_BRIDGE_SPAWN')
    const inject = await client.inject({ pid: 999, text: 'hi' })
    expect(inject.ok).toBe(false)
    expect(inject.errorKind).toBe('bridge_unavailable')
    client.dispose()
  })

  it('degrades to title-only on read timeout when the bridge never responds', async () => {
    const silentChild: UtilityProcessLike = {
      postMessage: () => undefined,
      on: () => undefined,
      kill: () => true
    }
    const spawner: ConsoleBridgeSpawner = { spawn: () => silentChild }
    const client = makeClient({ spawner, timeoutsMs: { read: 20, inject: 20, probe: 20 } })
    const read = await client.readTail({ pid: 4321 })
    expect(read.ok).toBe(false)
    expect(read.degradedTo).toBe('title-only')
    const inject = await client.inject({ pid: 4321, text: 'x' })
    expect(inject.ok).toBe(false)
    expect(inject.errorKind).toBe('bridge_unavailable')
    client.dispose()
  })

  // source: U3 (deep-review hardening) — a crash mid-RPC must surface as a TRANSIENT read-unavailable
  // (so request-continue treats it as a fail-safe SKIP, NOT a permanent wedge) and the bridge must
  // restart so the NEXT read succeeds. A controllable child captures both 'message' and 'exit' handlers;
  // fake timers fast-forward the restart backoff.
  describe('U3: crash mid-RPC surfaces transient + restarts', () => {
    afterEach(() => { vi.useRealTimers() })

    interface ControllableChild extends UtilityProcessLike {
      emitMessage: (msg: unknown) => void
      emitExit: () => void
      sent: unknown[]
    }

    function makeControllableChild(): ControllableChild {
      let messageHandler: ((msg: unknown) => void) | null = null
      let exitHandler: (() => void) | null = null
      const sent: unknown[] = []
      return {
        sent,
        postMessage: (msg: unknown) => { sent.push(msg) },
        on: (event: string, listener: (...args: unknown[]) => void) => {
          if (event === 'message') messageHandler = (m: unknown) => listener(m)
          if (event === 'exit') exitHandler = () => listener()
        },
        kill: () => true,
        emitMessage: (msg: unknown) => messageHandler?.(msg),
        emitExit: () => exitHandler?.()
      }
    }

    it('an in-flight read during a crash resolves transient (title-only) and a read after restart succeeds', async () => {
      vi.useFakeTimers()
      const children: ControllableChild[] = []
      const spawner: ConsoleBridgeSpawner = {
        spawn: () => { const c = makeControllableChild(); children.push(c); return c }
      }
      const client = makeClient({ spawner, timeoutsMs: { read: 100_000 } })

      // 1) start an in-flight read on the first child, then crash the child MID-RPC (no response).
      const readPromise = client.readTail({ pid: 4321 })
      expect(children).toHaveLength(1)
      expect(children[0].sent).toHaveLength(1) // the read-tail RPC was posted
      children[0].emitExit() // crash mid-RPC -> onExit resolves pending with E_BRIDGE_EXIT

      const crashedRead = await readPromise
      // TRANSIENT, not a hard wedge: degradedTo 'title-only' (retryable) and the exit error surfaced.
      expect(crashedRead.ok).toBe(false)
      expect(crashedRead.degradedTo).toBe('title-only')
      expect(crashedRead.error).toContain('E_BRIDGE_EXIT')

      // 2) the backoff restart timer (500ms) reschedules ensureChild -> a fresh child spawns.
      await vi.advanceTimersByTimeAsync(500)
      expect(children).toHaveLength(2)

      // 3) the NEXT read goes to the restarted child and succeeds (no permanent wedge).
      const nextReadPromise = client.readTail({ pid: 4321 })
      // drain the microtask that registers the pending RPC before responding.
      await Promise.resolve()
      const sent = children[1].sent[0] as { id: string; method: string }
      children[1].emitMessage({
        id: sent.id, method: sent.method, ok: true,
        read: { ok: true, pid: 4321, attached: true, text: 'task completed successfully', lineCount: 1 }
      })
      const nextRead = await nextReadPromise
      expect(nextRead.ok).toBe(true)
      expect(nextRead.attached).toBe(true)
      expect(nextRead.text).toContain('task completed successfully')

      client.dispose()
    })

    it('an in-flight inject during a crash resolves transient (bridge_unavailable), not a permanent error', async () => {
      vi.useFakeTimers()
      const children: ControllableChild[] = []
      const spawner: ConsoleBridgeSpawner = {
        spawn: () => { const c = makeControllableChild(); children.push(c); return c }
      }
      const client = makeClient({ spawner, timeoutsMs: { inject: 100_000 } })
      const injectPromise = client.inject({ pid: 4321, text: '请继续' })
      children[0].emitExit()
      const crashedInject = await injectPromise
      expect(crashedInject.ok).toBe(false)
      expect(crashedInject.errorKind).toBe('bridge_unavailable')
      expect(crashedInject.error).toContain('E_BRIDGE_EXIT')
      client.dispose()
    })
  })

  it('resolves a real RPC round-trip through a stub child', async () => {
    let messageHandler: ((msg: unknown) => void) | null = null
    const child: UtilityProcessLike = {
      postMessage: (msg: unknown) => {
        const request = msg as { id: string; method: string; params?: { pid: number } }
        // Echo a well-formed response asynchronously.
        queueMicrotask(() => messageHandler?.({
          id: request.id,
          method: request.method,
          ok: true,
          inject: { ok: true, pid: request.params?.pid ?? 0, charsWritten: 3 }
        }))
      },
      on: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === 'message') messageHandler = (m: unknown) => listener(m)
      },
      kill: () => true
    }
    const client = makeClient({ spawner: { spawn: () => child } })
    const result = await client.inject({ pid: 555, text: '请' })
    expect(result.ok).toBe(true)
    expect(result.charsWritten).toBe(3)
    client.dispose()
  })

  it('reads only a console title through the dedicated RPC', async () => {
    let messageHandler: ((msg: unknown) => void) | null = null
    const sent: unknown[] = []
    const child: UtilityProcessLike = {
      postMessage: (msg: unknown) => {
        sent.push(msg)
        const request = msg as { id: string; method: string; params: { pid: number } }
        queueMicrotask(() => messageHandler?.({
          id: request.id,
          method: request.method,
          ok: true,
          titleRead: {
            ok: true,
            pid: request.params.pid,
            attached: true,
            title: '⠹ CREATOR FOUR'
          }
        }))
      },
      on: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === 'message') messageHandler = (message: unknown) => listener(message)
      },
      kill: () => true
    }
    const client = makeClient({ spawner: { spawn: () => child } })

    await expect(client.readTitle({ pid: 555 })).resolves.toEqual({
      ok: true,
      pid: 555,
      attached: true,
      title: '⠹ CREATOR FOUR'
    })
    expect(sent).toEqual([
      expect.objectContaining({
        method: 'read-title',
        params: { pid: 555 }
      })
    ])
    client.dispose()
  })

  it('reports a target as writable only when the utility process proves both read and write handles', async () => {
    let messageHandler: ((msg: unknown) => void) | null = null
    const child: UtilityProcessLike = {
      postMessage: (msg: unknown) => {
        const request = msg as { id: string; method: string; params?: { pid: number } }
        queueMicrotask(() => messageHandler?.({
          id: request.id,
          method: request.method,
          ok: true,
          capability: {
            pid: request.params?.pid ?? 0,
            mode: 'console-bridge-rw',
            readable: true,
            writable: true,
          },
        }))
      },
      on: (event: string, listener: (...args: unknown[]) => void) => {
        if (event === 'message') messageHandler = (message: unknown) => listener(message)
      },
      kill: () => true,
    }
    const client = makeClient({ spawner: { spawn: () => child }, now: () => 123 })

    await expect(client.targetCapability({ pid: 555 })).resolves.toEqual({
      pid: 555,
      mode: 'console-bridge-rw',
      readable: true,
      writable: true,
      checkedAt: 123,
    })
    client.dispose()
  })
})
