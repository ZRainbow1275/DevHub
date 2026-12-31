import { execFile, ChildProcess } from 'child_process'
import kill from 'tree-kill'
import { performance } from 'node:perf_hooks'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

export interface PowerShellGatewayStats {
  activeCount: number
  queuedCount: number
  completedCount: number
  failedCount: number
  timedOutCount: number
  abortedCount: number
  maxObservedQueue: number
  lastDurationMs: number
  runningPids: number[]
}

export type PowerShellQueuePriority = 'normal' | 'interactive'

export type ResidentConsoleOperation = { pid: number; startedAt: number } & (
  | { kind: 'title' }
  | { kind: 'tail'; lines: number; maxChars: number }
)

export interface PowerShellExecutionDiagnostic {
  phase: 'admitted' | 'queued' | 'started' | 'resolved' | 'rejected'
  elapsedMs: number
  queueMs: number | null
}

export interface PowerShellExecuteOptions<T = string> {
  /** Optional observation only; exceptions cannot affect admission, scheduling or results. */
  diagnostic?: (event: PowerShellExecutionDiagnostic) => void
  encoding?: BufferEncoding
  executionPolicyBypass?: boolean
  input?: string
  killOnTimeout?: boolean
  label?: string
  maxBuffer?: number
  nonInteractive?: boolean
  /** Only the main process's fixed Win32_Process inventory query opts into the packaged transport. */
  packagedProcessInventory?: true
  parser?: (stdout: string) => T
  priority?: PowerShellQueuePriority
  signal?: AbortSignal
  timeoutMs?: number
  windowsHide?: boolean
}

interface QueueItem<T> {
  label: string
  priority: PowerShellQueuePriority
  run: () => Promise<T>
  reject: (error: Error) => void
  resolve: (value: T) => void
  signal?: AbortSignal
}

type ProcessHelperCommand =
  | { kind: 'console'; args: string[] }
  | { kind: 'exact-detail'; args: string[]; path: string }

type NativeDetailFallbackReason = 'helper-unavailable' | 'unsupported' | 'access-denied' | 'field-unavailable' | 'identity-unavailable'

type ProcessDeepDetailExecution<T> =
  | { source: 'native'; info: T }
  | { source: 'powershell'; stdout: string; fallbackReason: NativeDetailFallbackReason }

const powerShellFailureOutput = new WeakMap<Error, string>()

export function getPowerShellFailureText(error: unknown): string {
  return error instanceof Error ? powerShellFailureOutput.get(error) ?? error.message : String(error)
}

function nativeDetailFallbackReason(error: unknown): NativeDetailFallbackReason | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined
  switch (error.code) {
    case 'ENOENT': return 'helper-unavailable'
    case 2:
    case 22: return 'unsupported'
    case 20: return 'access-denied'
    case 21: return 'field-unavailable'
    case 23: return 'identity-unavailable'
    default: return undefined
  }
}

function abortError(label?: string): Error {
  const error = new Error(label ? `PowerShell command aborted (${label})` : 'PowerShell command aborted')
  error.name = 'AbortError'
  return error
}

function isBoundedPositiveInteger(value: number, max: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= max
}

export class ResidentConsoleHelperUnavailableError extends Error {
  readonly code = 'E_BRIDGE_SPAWN'

  constructor() {
    super('E_BRIDGE_SPAWN:resident console helper unavailable')
    this.name = 'ResidentConsoleHelperUnavailableError'
  }
}

export class NativeProcessDeepDetailStaleError extends Error {
  constructor(readonly actual?: number) {
    super('The native process detail target is no longer current')
    this.name = 'NativeProcessDeepDetailStaleError'
  }
}

export class PowerShellGatewayTimeoutError extends Error {
  readonly code = 'POWERSHELL_TIMEOUT'

  constructor(readonly timeoutMs: number, readonly label?: string) {
    super(label
      ? `PowerShell command timed out after ${timeoutMs}ms (${label})`
      : `PowerShell command timed out after ${timeoutMs}ms`)
    this.name = 'PowerShellGatewayTimeoutError'
  }
}

export class PowerShellGatewayQueueFullError extends Error {
  readonly code = 'POWERSHELL_QUEUE_FULL'

  constructor(readonly maxQueue: number, readonly label?: string) {
    super(label
      ? `PowerShell queue is full (max ${maxQueue}) while scheduling ${label}`
      : `PowerShell queue is full (max ${maxQueue})`)
    this.name = 'PowerShellGatewayQueueFullError'
  }
}

export class PowerShellGatewayCleanupBlockedError extends Error {
  readonly code = 'POWERSHELL_CLEANUP_BLOCKED'

  constructor(cause: unknown) {
    super('PowerShell gateway is blocked by unverified process-tree cleanup', { cause })
    this.name = 'PowerShellGatewayCleanupBlockedError'
  }
}

export class PowerShellGateway {
  private readonly activeChildren = new Map<number, ChildProcess>()
  private readonly activeControllers = new Map<number, AbortController>()
  private readonly activeKillPromises = new Map<number, { child: ChildProcess; promise: Promise<void> }>()
  private readonly exitedChildren = new WeakSet<ChildProcess>()
  private activeCount = 0
  private cleanupBlockedError: PowerShellGatewayCleanupBlockedError | null = null
  private readonly binary: string
  private readonly concurrency: number
  private readonly defaultTimeoutMs: number
  private readonly maxQueue: number
  private readonly queue: Array<QueueItem<unknown>> = []
  private shuttingDown = false
  private readonly stats: PowerShellGatewayStats = {
    activeCount: 0,
    queuedCount: 0,
    completedCount: 0,
    failedCount: 0,
    timedOutCount: 0,
    abortedCount: 0,
    maxObservedQueue: 0,
    lastDurationMs: 0,
    runningPids: []
  }

  constructor(options?: {
    binary?: string
    concurrency?: number
    defaultTimeoutMs?: number
    maxQueue?: number
  }) {
    this.binary = options?.binary ?? 'powershell.exe'
    this.concurrency = options?.concurrency ?? 2
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? 3000
    this.maxQueue = options?.maxQueue ?? 16
  }

  execute<T = string>(
    script: string,
    options?: PowerShellExecuteOptions<T>
  ): Promise<T> {
    return this.enqueue(() => this.run(script, options), options)
  }

  async executeResidentConsole(operation: ResidentConsoleOperation): Promise<string> {
    const { kind, pid, startedAt } = operation
    if ((kind !== 'title' && kind !== 'tail') ||
        !isBoundedPositiveInteger(pid, 0x7fff_ffff) ||
        !isBoundedPositiveInteger(startedAt, 253_402_300_799_999)) {
      throw new RangeError('E_RESIDENT_CONSOLE_ARGUMENTS')
    }
    const args = [kind === 'title' ? '--console-read-title' : '--console-read-tail', String(pid), String(startedAt)]
    if (operation.kind === 'tail') {
      if (!isBoundedPositiveInteger(operation.lines, 500) || !isBoundedPositiveInteger(operation.maxChars, 20_000)) {
        throw new RangeError('E_RESIDENT_CONSOLE_ARGUMENTS')
      }
      args.push(String(operation.lines), String(operation.maxChars))
    }
    const options = {
      label: 'resident-console',
      timeoutMs: 5_000,
      // A 20,000-character tail and 1,024-character title may need six bytes per UTF-16 code unit.
      maxBuffer: 128 * 1024
    }
    return this.enqueue(() => this.run('', options, { kind: 'console', args }), options)
  }

  tryExecutePackagedProcessDeepDetail<T>(
    target: { pid: number; startedAt: number | undefined },
    script: string,
    options: Pick<PowerShellExecuteOptions, 'label' | 'maxBuffer' | 'priority' | 'signal'> & {
      timeoutMs: number
      parseNative: (stdout: string) => T | null
      assertCurrent: () => void
    }
  ): Promise<ProcessDeepDetailExecution<T>> | null {
    const { pid, startedAt } = target
    if (process.defaultApp === true || !isBoundedPositiveInteger(pid, 0x7fff_ffff) || startedAt === undefined ||
        !isBoundedPositiveInteger(startedAt, 253_402_300_799_999)) return null
    const path = this.resolvePackagedInventoryHelper()
    if (!path) return null

    return this.enqueue(async () => {
      const deadline = performance.now() + options.timeoutMs
      const remaining = (): number => {
        options.signal?.throwIfAborted()
        if (this.shuttingDown) throw abortError(options.label)
        if (this.cleanupBlockedError) throw this.cleanupBlockedError
        const timeoutMs = Math.ceil(deadline - performance.now())
        if (timeoutMs <= 0) throw new PowerShellGatewayTimeoutError(options.timeoutMs, options.label)
        options.assertCurrent()
        return timeoutMs
      }

      let fallbackReason: NativeDetailFallbackReason = 'field-unavailable'
      const nativeTimeoutMs = remaining()
      try {
        const stdout = await this.run<string>('', { ...options, timeoutMs: nativeTimeoutMs }, {
          kind: 'exact-detail',
          path,
          args: ['--process-deep-detail', String(pid), String(startedAt)]
        })
        remaining()
        const info = options.parseNative(stdout)
        if (info !== null) {
          remaining()
          return { source: 'native', info }
        }
      } catch (error) {
        const reason = nativeDetailFallbackReason(error)
        if (!reason) throw error
        fallbackReason = reason
      }

      // The first child has settled; keep the original queue reservation and spend only the remaining budget.
      const stdout = await this.run<string>(script, { ...options, timeoutMs: remaining() })
      remaining()
      return { source: 'powershell', stdout, fallbackReason }
    }, options)
  }

  private async enqueue<T>(
    run: () => Promise<T>,
    options?: PowerShellExecuteOptions<T>
  ): Promise<T> {
    const diagnostic = options?.diagnostic
    const admittedAt = diagnostic ? performance.now() : 0
    let runAt: number | null = null
    const report = (phase: PowerShellExecutionDiagnostic['phase']): void => {
      if (!diagnostic) return
      const now = performance.now()
      if (phase === 'started') runAt = now
      try { diagnostic({ phase, elapsedMs: Math.max(0, now - admittedAt), queueMs: runAt === null ? null : Math.max(0, runAt - admittedAt) }) } catch { /* Observation remains secondary. */ }
    }
    report('admitted')
    if (this.shuttingDown) {
      report('rejected')
      throw new Error('PowerShell gateway is shutting down')
    }

    const label = options?.label ?? 'powershell'
    if (options?.signal?.aborted) { report('rejected'); throw abortError(label) }
    if (this.cleanupBlockedError) {
      report('rejected')
      throw this.cleanupBlockedError
    }
    const priority = options?.priority ?? 'normal'
    const queueLimit = priority === 'interactive' || this.maxQueue <= 1
      ? this.maxQueue
      : this.maxQueue - 1
    if (this.activeCount >= this.concurrency && this.queue.length >= queueLimit) {
      if (priority !== 'interactive') {
        report('rejected')
        throw new PowerShellGatewayQueueFullError(queueLimit, label)
      }

      let preemptIndex = -1
      for (let index = this.queue.length - 1; index >= 0; index -= 1) {
        if (this.queue[index]?.priority === 'normal') {
          preemptIndex = index
          break
        }
      }
      if (preemptIndex < 0) {
        report('rejected')
        throw new PowerShellGatewayQueueFullError(queueLimit, label)
      }

      const [preempted] = this.queue.splice(preemptIndex, 1)
      if (!preempted) {
        report('rejected')
        throw new PowerShellGatewayQueueFullError(queueLimit, label)
      }
      preempted.reject(new PowerShellGatewayQueueFullError(this.maxQueue, preempted.label))
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false
      let abortListener: (() => void) | null = null
      const cleanup = (): void => {
        if (abortListener && options?.signal) {
          options.signal.removeEventListener('abort', abortListener)
          abortListener = null
        }
      }
      const settleResolve = (value: T): void => {
        if (settled) return
        settled = true
        cleanup()
        report('resolved')
        resolve(value)
      }
      const settleReject = (error: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        report('rejected')
        reject(error)
      }
      const item: QueueItem<T> = {
        label,
        priority,
        resolve: settleResolve,
        reject: settleReject,
        signal: options?.signal,
        run: () => { report('started'); return run() }
      }

      abortListener = () => {
        const queuedItem = item as QueueItem<unknown>
        const index = this.queue.indexOf(queuedItem)
        if (index >= 0) {
          this.queue.splice(index, 1)
          this.stats.queuedCount = this.queue.length
          settleReject(abortError(label))
        }
      }
      options?.signal?.addEventListener('abort', abortListener, { once: true })

      if (this.activeCount < this.concurrency) {
        void this.startItem(item)
        return
      }

      const queuedItem = item as QueueItem<unknown>
      if (queuedItem.priority === 'interactive') {
        const firstNormalIndex = this.queue.findIndex(candidate => candidate.priority === 'normal')
        if (firstNormalIndex === -1) {
          this.queue.push(queuedItem)
        } else {
          this.queue.splice(firstNormalIndex, 0, queuedItem)
        }
      } else {
        this.queue.push(queuedItem)
      }
      this.stats.queuedCount = this.queue.length
      this.stats.maxObservedQueue = Math.max(this.stats.maxObservedQueue, this.queue.length)
      report('queued')
    })
  }

  getStats(): PowerShellGatewayStats {
    return {
      ...this.stats,
      activeCount: this.activeCount,
      queuedCount: this.queue.length,
      runningPids: Array.from(this.activeChildren.keys())
    }
  }

  async shutdown(): Promise<number> {
    this.shuttingDown = true

    while (this.queue.length > 0) {
      const item = this.queue.shift()
      item?.reject(new Error('PowerShell gateway shut down before task started'))
    }
    this.stats.queuedCount = 0

    const activeEntries = Array.from(this.activeChildren.entries())
    const pids = activeEntries.map(([pid]) => pid)
    await Promise.all(activeEntries.map(([pid, child]) => this.killProcessTree(pid, child)))
    for (const pid of pids) {
      this.activeControllers.get(pid)?.abort()
    }
    for (const [pid, child] of activeEntries) {
      if (this.activeChildren.get(pid) === child) this.activeChildren.delete(pid)
      this.activeControllers.delete(pid)
    }
    this.activeCount = 0
    this.stats.activeCount = 0
    this.stats.runningPids = []
    return pids.length
  }

  private async startItem<T>(item: QueueItem<T>): Promise<void> {
    if (item.signal?.aborted) {
      item.reject(abortError(item.label))
      this.dequeue()
      return
    }
    this.activeCount += 1
    this.stats.activeCount = this.activeCount

    try {
      const result = await item.run()
      item.resolve(result)
    } catch (error) {
      item.reject(error instanceof Error ? error : new Error(String(error)))
    } finally {
      // Retained children still occupy capacity after an unverified cleanup.
      this.activeCount = Math.max(this.activeChildren.size, this.activeCount - 1)
      this.stats.activeCount = this.activeCount
      this.dequeue()
    }
  }

  private dequeue(): void {
    if (this.shuttingDown || this.cleanupBlockedError) return
    if (this.activeCount >= this.concurrency) return

    const next = this.queue.shift()
    this.stats.queuedCount = this.queue.length
    if (next) {
      void this.startItem(next)
    }
  }

  private resolvePackagedInventoryHelper(): string | null {
    const host = process as NodeJS.Process & { type?: string; resourcesPath?: string }
    if (host.platform !== 'win32' || host.arch !== 'x64' || host.type !== 'browser' ||
        !host.resourcesPath || !isAbsolute(host.resourcesPath)) return null
    const path = join(host.resourcesPath, 'helpers', 'devhub-process-inventory-win32-x64.exe')
    return existsSync(path) ? path : null
  }

  private async run<T>(
    script: string,
    options?: PowerShellExecuteOptions<T>,
    helperCommand?: ProcessHelperCommand
  ): Promise<T> {
    const startedAt = Date.now()
    const label = options?.label ?? 'powershell'
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs
    const controller = new AbortController()
    let timedOut = false
    let externallyAborted = false
    let childRef: ChildProcess | null = null
    let childPid: number | null = null
    let timeoutHandle: NodeJS.Timeout | null = null
    let timeoutKillPromise: Promise<void> | null = null
    let abortKillPromise: Promise<void> | null = null
    let cleanupVerified = false
    const onExternalAbort = (): void => {
      externallyAborted = true
      controller.abort()
      if (childPid && childRef) abortKillPromise = this.killProcessTree(childPid, childRef)
    }
    options?.signal?.addEventListener('abort', onExternalAbort, { once: true })

    if (timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true
        controller.abort()
        if (options?.killOnTimeout !== false && childPid && childRef) {
          timeoutKillPromise = this.killProcessTree(childPid, childRef)
        }
      }, timeoutMs)
      timeoutHandle.unref?.()
    }

    try {
      const stdout = await new Promise<string>((resolve, reject) => {
        const usePackagedHelper = helperCommand?.kind === 'console' ||
          (options?.packagedProcessInventory === true && options.input === undefined)
        const helper = helperCommand?.kind === 'exact-detail' ? helperCommand.path
          : usePackagedHelper ? this.resolvePackagedInventoryHelper() : null
        if (helperCommand?.kind === 'console' && !helper) {
          reject(new ResidentConsoleHelperUnavailableError())
          return
        }
        const args = helperCommand?.args ?? (helper ? [] : [
          '-NoProfile',
          ...(options?.nonInteractive === false ? [] : ['-NonInteractive']),
          ...(options?.executionPolicyBypass === false ? [] : ['-ExecutionPolicy', 'Bypass']),
          '-Command',
          script
        ])

        childRef = execFile(
          helper ?? this.binary,
          args,
          {
            encoding: options?.encoding ?? 'utf8',
            maxBuffer: options?.maxBuffer ?? 10 * 1024 * 1024,
            signal: controller.signal,
            windowsHide: options?.windowsHide ?? true
          },
          (error, stdoutBuffer, stderrBuffer) => {
            if (error) {
              if (helperCommand?.kind === 'exact-detail' && error.code === 31) {
                const stale = /^E_TARGET_(?:DEAD|GENERATION(?: actual=(\d+))?)$/.exec(this.toText(stderrBuffer).trim())
                if (stale) {
                  const actual = Number(stale[1])
                  reject(new NativeProcessDeepDetailStaleError(
                    isBoundedPositiveInteger(actual, 253_402_300_799_999) ? actual : undefined
                  ))
                  return
                }
              }
              // execFile's message also contains the full command, including guards that might not have run.
              powerShellFailureOutput.set(error, this.toText(stderrBuffer).trim()
                || (error.code === undefined ? error.name : `PowerShell failed (${error.code})`))
              reject(error)
              return
            }
            resolve(this.toText(stdoutBuffer))
          }
        )

        if (options?.input !== undefined) {
          if (!childRef.stdin) {
            reject(new Error(`${label} stdin is unavailable`))
            return
          }
          childRef.stdin.once('error', reject)
          childRef.stdin.end(options.input, options.encoding ?? 'utf8')
        }

        if (childRef.pid) {
          childPid = childRef.pid
          this.activeChildren.set(childRef.pid, childRef)
          this.activeControllers.set(childRef.pid, controller)
          this.stats.runningPids = Array.from(this.activeChildren.keys())
        }

        childRef.once('exit', () => {
          if (childRef) this.exitedChildren.add(childRef)
          if (childPid && !timedOut && !externallyAborted && !this.shuttingDown) {
            this.activeChildren.delete(childPid)
            this.activeControllers.delete(childPid)
            this.stats.runningPids = Array.from(this.activeChildren.keys())
          }
        })
      })

      // A successful natural-exit race still owes cancellation's original tree cleanup.
      if (timedOut || externallyAborted) throw abortError(options?.label)
      this.stats.completedCount += 1
      this.stats.lastDurationMs = Date.now() - startedAt
      return options?.parser ? options.parser(stdout) : stdout as T
    } catch (error) {
      if (timedOut) {
        this.stats.timedOutCount += 1
        await timeoutKillPromise
        cleanupVerified = true
        throw new PowerShellGatewayTimeoutError(timeoutMs, options?.label)
      }
      if (externallyAborted) {
        this.stats.abortedCount += 1
        await abortKillPromise
        cleanupVerified = true
        throw abortError(options?.label)
      }
      if (this.isAbortError(error)) {
        this.stats.abortedCount += 1
      } else {
        this.stats.failedCount += 1
      }
      throw error instanceof Error ? error : new Error(String(error))
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
      }
      options?.signal?.removeEventListener('abort', onExternalAbort)
      const shutdownOwnsCleanup = Boolean(
        childPid
        && childRef
        && this.shuttingDown
        && this.activeChildren.get(childPid) === childRef
      )
      if (childPid && ((!timedOut && !externallyAborted && !shutdownOwnsCleanup) || cleanupVerified)) {
        this.activeChildren.delete(childPid)
        this.activeControllers.delete(childPid)
        this.stats.runningPids = Array.from(this.activeChildren.keys())
      }
    }
  }

  private killProcessTree(pid: number, child: ChildProcess): Promise<void> {
    const existing = this.activeKillPromises.get(pid)
    if (existing) {
      if (existing.child === child) return existing.promise
      const error = new Error(`PowerShell process identity changed before cleanup (${pid})`)
      this.blockAfterCleanupFailure(error)
      return Promise.reject(error)
    }
    if (this.activeChildren.get(pid) !== child) {
      const error = new Error(`PowerShell process is no longer owned by this gateway (${pid})`)
      this.blockAfterCleanupFailure(error)
      return Promise.reject(error)
    }

    const killWaitMs = 5_000
    const promise = new Promise<void>((resolve, reject) => {
      let settled = false
      let pollTimer: NodeJS.Timeout | null = null
      const deadline = Date.now() + killWaitMs
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        if (pollTimer) clearTimeout(pollTimer)
        if (error) reject(error)
        else resolve()
      }
      const verifyExited = (killError?: Error): void => {
        if (this.activeChildren.get(pid) !== child) {
          finish(new Error(`PowerShell process identity changed during cleanup (${pid})`))
          return
        }
        // ponytail: this closes the exact-child natural-exit race; use a Windows Job Object
        // if this gateway ever owns commands that intentionally detach descendants.
        const missingRoot = process.platform === 'win32'
          && (killError as (Error & { code?: string | number }) | undefined)?.code === 128
        if (killError && !missingRoot) {
          finish(killError)
          return
        }
        const processAlive = this.isProcessAlive(pid)
        if (killError && processAlive) {
          finish(killError)
          return
        }
        if (!processAlive && (!killError || this.exitedChildren.has(child))) {
          finish()
          return
        }
        if (Date.now() >= deadline) {
          finish(killError ?? new Error(`PowerShell process tree did not exit within ${killWaitMs}ms (${pid})`))
          return
        }
        pollTimer = setTimeout(() => verifyExited(killError), 25)
        pollTimer.unref?.()
      }
      const timeout = setTimeout(() => {
        finish(new Error(`PowerShell process tree cleanup timed out after ${killWaitMs}ms (${pid})`))
      }, killWaitMs)
      timeout.unref?.()

      kill(pid, 'SIGKILL', error => verifyExited(error ?? undefined))
    })
    this.activeKillPromises.set(pid, { child, promise })
    void promise.then(
      () => this.activeKillPromises.delete(pid),
      error => {
        this.activeKillPromises.delete(pid)
        this.blockAfterCleanupFailure(error)
      }
    )
    return promise
  }

  private blockAfterCleanupFailure(error: unknown): void {
    this.cleanupBlockedError ??= new PowerShellGatewayCleanupBlockedError(error)
    for (const item of this.queue.splice(0)) item.reject(this.cleanupBlockedError)
    this.stats.queuedCount = 0
  }

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
  }

  private isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError'
  }

  private toText(output: string | Buffer | undefined | null): string {
    if (typeof output === 'string') {
      return output
    }
    if (Buffer.isBuffer(output)) {
      return output.toString('utf8')
    }
    return ''
  }
}

let powerShellGateway: PowerShellGateway | null = null

export function getPowerShellGateway(): PowerShellGateway {
  if (!powerShellGateway) {
    powerShellGateway = new PowerShellGateway()
  }
  return powerShellGateway
}

export async function shutdownPowerShellGateway(): Promise<number> {
  if (!powerShellGateway) {
    return 0
  }
  const active = powerShellGateway
  const killedChildren = await active.shutdown()
  if (powerShellGateway === active) powerShellGateway = null
  return killedChildren
}
