import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  consoleInjectRequestSchema,
  consoleInjectResultSchema,
  consoleProbeResultSchema,
  consoleReadRequestSchema,
  consoleReadResultSchema,
  consoleTargetCapabilityRequestSchema,
  consoleTargetCapabilityResultSchema,
  type ConsoleInjectResult,
  type ConsoleProbeResult,
  type ConsoleReadResult,
  type ConsoleTargetCapabilityResult
} from '@shared/schemas/external-terminal'
import {
  consoleBridgeTargetCapabilityParamsSchema,
  consoleBridgeTitleResultSchema,
  consoleBridgeRpcResponseSchema,
  type ConsoleBridgeTitleResult,
  type ConsoleBridgeRpcRequest,
  type ConsoleBridgeRpcResponse
} from '@shared/schemas/console-bridge-rpc'

// source: 0602/03-spec §5.2 — main-process client for the ConsoleBridge utility process.
// Availability probe + per-op timeouts (read 5s / inject 8s) + restart-with-backoff +
// graceful degradation (koffi/attach/spawn failure -> available:false, never throws).

const DEFAULT_READ_TIMEOUT_MS = 5_000
const DEFAULT_INJECT_TIMEOUT_MS = 8_000
const DEFAULT_PROBE_TIMEOUT_MS = 4_000
const RESTART_BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000]
const MAX_RESTARTS = 20

// Minimal structural type for Electron's UtilityProcess (avoids hard dep in tests).
export interface UtilityProcessLike {
  postMessage: (message: unknown) => void
  on: (event: 'message' | 'exit' | 'spawn', listener: (...args: unknown[]) => void) => void
  kill: () => boolean
  pid?: number
}

export interface ConsoleBridgeSpawner {
  // Spawn the utility process and return a handle; null when spawning is unavailable.
  spawn: (entryFile: string) => UtilityProcessLike | null
}

export interface ConsoleBridgeClientOptions {
  // Feature flag gate; when false the client stays unavailable.
  isEnabled: () => boolean
  // Resolve the built utility-process entry (out/...); null when not built.
  resolveEntryFile?: () => string | null
  spawner?: ConsoleBridgeSpawner
  now?: () => number
  bridgeMode?: 'resident' | 'per-op-spawn'
  // Audit hook for observability.
  audit?: (event: string, detail: Record<string, unknown>) => void
  // Per-op timeouts (overridable for tests; defaults read 5s / inject 8s / probe 4s).
  timeoutsMs?: { read?: number; inject?: number; probe?: number }
}

interface PendingRpc {
  resolve: (response: ConsoleBridgeRpcResponse) => void
  timer: NodeJS.Timeout
  method: ConsoleBridgeRpcRequest['method']
}

export class ConsoleBridgeClient {
  private readonly options: ConsoleBridgeClientOptions
  private readonly now: () => number
  private readonly bridgeMode: 'resident' | 'per-op-spawn'
  private readonly readTimeoutMs: number
  private readonly injectTimeoutMs: number
  private readonly probeTimeoutMs: number
  private child: UtilityProcessLike | null = null
  private readonly pending = new Map<string, PendingRpc>()
  private restartCount = 0
  private disposed = false
  private lastUnavailableReason: string | null = null

  constructor(options: ConsoleBridgeClientOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
    this.bridgeMode = options.bridgeMode ?? 'resident'
    this.readTimeoutMs = options.timeoutsMs?.read ?? DEFAULT_READ_TIMEOUT_MS
    this.injectTimeoutMs = options.timeoutsMs?.inject ?? DEFAULT_INJECT_TIMEOUT_MS
    this.probeTimeoutMs = options.timeoutsMs?.probe ?? DEFAULT_PROBE_TIMEOUT_MS
  }

  // Spawn the resident utility process (no-op when flag OFF / not built / per-op mode).
  start(): void {
    if (this.disposed) return
    if (!this.options.isEnabled()) {
      this.lastUnavailableReason = 'E_FLAG_OFF:R9.console.bridge disabled'
      return
    }
    if (this.bridgeMode !== 'resident') return
    this.ensureChild()
  }

  async probe(): Promise<ConsoleProbeResult> {
    const checkedAt = this.now()
    if (!this.options.isEnabled()) {
      return consoleProbeResultSchema.parse({
        available: false, koffiLoaded: false, bridgeMode: this.bridgeMode,
        degradedTo: 'unavailable', reason: 'E_FLAG_OFF:R9.console.bridge disabled', checkedAt
      })
    }
    const child = this.ensureChild()
    if (!child) {
      return consoleProbeResultSchema.parse({
        available: false, koffiLoaded: false, bridgeMode: this.bridgeMode,
        degradedTo: 'unavailable', reason: this.lastUnavailableReason ?? 'E_BRIDGE_SPAWN:utility process unavailable', checkedAt
      })
    }
    const response = await this.send({ id: randomUUID(), method: 'probe' }, this.probeTimeoutMs)
    if (!response || !response.probe) {
      return consoleProbeResultSchema.parse({
        available: false, koffiLoaded: false, bridgeMode: this.bridgeMode,
        degradedTo: 'unavailable', reason: response?.error ?? 'E_BRIDGE_TIMEOUT:probe timed out', checkedAt
      })
    }
    return consoleProbeResultSchema.parse({
      available: response.probe.available,
      koffiLoaded: response.probe.koffiLoaded,
      bridgeMode: this.bridgeMode,
      degradedTo: response.probe.available ? undefined : 'title-only',
      reason: response.probe.reason,
      checkedAt
    })
  }

  async readTail(input: unknown): Promise<ConsoleReadResult> {
    const request = consoleReadRequestSchema.parse(input)
    if (!this.options.isEnabled()) {
      return consoleReadResultSchema.parse({ ok: false, pid: request.pid, attached: false, degradedTo: 'unavailable', error: 'E_FLAG_OFF:R9.console.bridge disabled' })
    }
    const child = this.ensureChild()
    if (!child) {
      return consoleReadResultSchema.parse({ ok: false, pid: request.pid, attached: false, degradedTo: 'unavailable', error: this.lastUnavailableReason ?? 'E_BRIDGE_SPAWN:utility process unavailable' })
    }
    const response = await this.send({ id: randomUUID(), method: 'read-tail', params: request }, this.readTimeoutMs)
    if (!response || !response.read) {
      return consoleReadResultSchema.parse({ ok: false, pid: request.pid, attached: false, degradedTo: 'title-only', error: response?.error ?? 'E_BRIDGE_TIMEOUT:read timed out' })
    }
    return consoleReadResultSchema.parse(response.read)
  }

  async readTitle(input: unknown): Promise<ConsoleBridgeTitleResult> {
    const request = consoleBridgeTargetCapabilityParamsSchema.parse(input)
    const unavailable = (error: string): ConsoleBridgeTitleResult =>
      consoleBridgeTitleResultSchema.parse({
        ok: false,
        pid: request.pid,
        attached: false,
        error
      })
    if (!this.options.isEnabled()) {
      return unavailable('E_FLAG_OFF:R9.console.bridge disabled')
    }
    const child = this.ensureChild()
    if (!child) {
      return unavailable(this.lastUnavailableReason ?? 'E_BRIDGE_SPAWN:utility process unavailable')
    }
    const response = await this.send(
      { id: randomUUID(), method: 'read-title', params: request },
      this.readTimeoutMs
    )
    if (!response?.titleRead) {
      return unavailable(response?.error ?? 'E_BRIDGE_TIMEOUT:title read timed out')
    }
    return consoleBridgeTitleResultSchema.parse(response.titleRead)
  }

  async targetCapability(input: unknown): Promise<ConsoleTargetCapabilityResult> {
    const request = consoleTargetCapabilityRequestSchema.parse(input)
    const checkedAt = this.now()
    const unavailable = (reason: string): ConsoleTargetCapabilityResult =>
      consoleTargetCapabilityResultSchema.parse({
        pid: request.pid,
        mode: 'unavailable',
        readable: false,
        writable: false,
        reason,
        checkedAt
      })

    if (!this.options.isEnabled()) {
      return unavailable('E_FLAG_OFF:R9.console.bridge disabled')
    }
    const child = this.ensureChild()
    if (!child) {
      return unavailable(this.lastUnavailableReason ?? 'E_BRIDGE_SPAWN:utility process unavailable')
    }
    const response = await this.send(
      { id: randomUUID(), method: 'target-capability', params: request },
      this.probeTimeoutMs
    )
    if (!response?.capability) {
      return unavailable(response?.error ?? 'E_BRIDGE_TIMEOUT:target capability timed out')
    }
    return consoleTargetCapabilityResultSchema.parse({
      ...response.capability,
      checkedAt
    })
  }

  async inject(input: unknown): Promise<ConsoleInjectResult> {
    const request = consoleInjectRequestSchema.parse(input)
    if (!this.options.isEnabled()) {
      return consoleInjectResultSchema.parse({ ok: false, pid: request.pid, errorKind: 'bridge_unavailable', error: 'E_FLAG_OFF:R9.console.bridge disabled' })
    }
    const child = this.ensureChild()
    if (!child) {
      return consoleInjectResultSchema.parse({ ok: false, pid: request.pid, errorKind: 'bridge_unavailable', error: this.lastUnavailableReason ?? 'E_BRIDGE_SPAWN:utility process unavailable' })
    }
    const response = await this.send({ id: randomUUID(), method: 'inject', params: request }, this.injectTimeoutMs)
    if (!response || !response.inject) {
      return consoleInjectResultSchema.parse({ ok: false, pid: request.pid, errorKind: 'bridge_unavailable', error: response?.error ?? 'E_BRIDGE_TIMEOUT:inject timed out' })
    }
    return consoleInjectResultSchema.parse(response.inject)
  }

  dispose(): void {
    this.disposed = true
    for (const [, pending] of this.pending) clearTimeout(pending.timer)
    this.pending.clear()
    if (this.child) {
      try { this.child.kill() } catch { /* best-effort */ }
      this.child = null
    }
  }

  async disposeAndWaitForExit(): Promise<boolean> {
    const child = this.child
    if (!child) { this.dispose(); return true }
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 1_500)
      child.on('exit', () => { clearTimeout(timer); resolve(true) })
      this.dispose()
    })
  }

  private ensureChild(): UtilityProcessLike | null {
    if (this.disposed) return null
    if (this.child) return this.child
    const resolveEntry = this.options.resolveEntryFile ?? defaultResolveEntryFile
    const entryFile = resolveEntry()
    if (!entryFile) {
      this.lastUnavailableReason = 'E_BRIDGE_ENTRY:console-bridge entry not built'
      return null
    }
    const spawner = this.options.spawner ?? defaultSpawner
    let child: UtilityProcessLike | null
    try {
      child = spawner.spawn(entryFile)
    } catch (error) {
      this.lastUnavailableReason = `E_BRIDGE_SPAWN:${error instanceof Error ? error.message : String(error)}`
      return null
    }
    if (!child) {
      this.lastUnavailableReason = 'E_BRIDGE_SPAWN:spawner returned null'
      return null
    }
    child.on('message', (...args: unknown[]) => this.onMessage(args[0]))
    child.on('exit', () => this.onExit())
    this.child = child
    return child
  }

  private onMessage(raw: unknown): void {
    const payload = (raw as { data?: unknown })?.data ?? raw
    const parsed = consoleBridgeRpcResponseSchema.safeParse(payload)
    if (!parsed.success) return
    const pending = this.pending.get(parsed.data.id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(parsed.data.id)
    // source: U3 — a successful response proves the (possibly just-restarted) child is alive and
    // serving RPCs again, so reset the crash-restart budget. Without this, occasional transient crashes
    // over a long session would accumulate toward MAX_RESTARTS and PERMANENTLY wedge the bridge
    // (E_BRIDGE_MAX_RESTART) even though it kept recovering. A recovered child must not be penalised for
    // a prior crash that it already healed from.
    this.restartCount = 0
    this.lastUnavailableReason = null
    pending.resolve(parsed.data)
  }

  // source: U3 — when the resident utility process crashes, EVERY in-flight RPC must surface as a
  // TRANSIENT failure (so request-continue's read-availability check treats it as a fail-safe SKIP, NOT
  // a hard wedge) and a backoff timer must reschedule ensureChild so the NEXT read succeeds after
  // restart. read-tail/inject responses deliberately carry NO `read`/`inject` field -> the callers map
  // them to `degradedTo:'title-only'` (transient) / `errorKind:'bridge_unavailable'` respectively, never
  // a permanent 'unavailable'. The scheduler therefore stays able to retry next cycle (it is never
  // wedged in RECOVERING by a crash; it simply vetoes that cycle on readAvailable=false).
  private onExit(): void {
    this.child = null
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.resolve(consoleBridgeRpcResponseSchema.parse({ id: 'exit', method: pending.method, ok: false, error: 'E_BRIDGE_EXIT:utility process exited' }))
    }
    this.pending.clear()
    if (this.disposed || this.bridgeMode !== 'resident') return
    if (this.restartCount >= MAX_RESTARTS) {
      this.lastUnavailableReason = 'E_BRIDGE_MAX_RESTART:console-bridge exceeded restart budget'
      return
    }
    const delay = RESTART_BACKOFF_MS[Math.min(this.restartCount, RESTART_BACKOFF_MS.length - 1)]
    this.restartCount += 1
    this.options.audit?.('console-bridge:restart', { restartCount: this.restartCount, delay })
    const timer = setTimeout(() => { if (!this.disposed) this.ensureChild() }, delay)
    timer.unref?.()
  }

  private send(request: ConsoleBridgeRpcRequest, timeoutMs: number): Promise<ConsoleBridgeRpcResponse | null> {
    const child = this.child
    if (!child) return Promise.resolve(null)
    return new Promise<ConsoleBridgeRpcResponse | null>(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(request.id)
        resolve(null)
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(request.id, { resolve, timer, method: request.method })
      try {
        child.postMessage(request)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(request.id)
        this.lastUnavailableReason = `E_BRIDGE_POST:${error instanceof Error ? error.message : String(error)}`
        resolve(null)
      }
    })
  }
}

function defaultResolveEntryFile(): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    join(process.cwd(), 'out', 'main', 'console-bridge-process', 'main.js'),
    resourcesPath ? join(resourcesPath, 'app.asar', 'out', 'main', 'console-bridge-process', 'main.js') : null,
    resourcesPath ? join(resourcesPath, 'app', 'out', 'main', 'console-bridge-process', 'main.js') : null
  ].filter((value): value is string => typeof value === 'string' && value.length > 0)
  return candidates.find(candidate => existsSync(candidate)) ?? null
}

const defaultSpawner: ConsoleBridgeSpawner = {
  spawn: (entryFile: string): UtilityProcessLike | null => {
    // Lazy-require electron so the client stays unit-testable outside Electron.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { utilityProcess?: { fork: (modulePath: string, args?: string[], options?: Record<string, unknown>) => UtilityProcessLike } }
    if (!electron.utilityProcess) return null
    return electron.utilityProcess.fork(entryFile, [], { serviceName: 'devhub-console-bridge', stdio: 'ignore' })
  }
}
