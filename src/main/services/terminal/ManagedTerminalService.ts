import { randomUUID } from 'node:crypto'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { PowerShellActivity } from './PowerShellActivity'
import {
  launchSpecSchema,
  managedTerminalCapabilitiesSchema,
  managedTerminalCloseRequestSchema,
  managedTerminalCreateRequestSchema,
  managedTerminalCreateResultSchema,
  managedTerminalExitEventSchema,
  managedTerminalListResultSchema,
  managedTerminalOperationResultSchema,
  managedTerminalOutputEventSchema,
  managedTerminalReadRequestSchema,
  managedTerminalReadResultSchema,
  managedTerminalResizeRequestSchema,
  managedTerminalSessionRequestSchema,
  managedTerminalSessionSchema,
  managedTerminalWriteRequestSchema,
  type ManagedTerminalCreateResult,
  type ManagedTerminalExitEvent,
  type ManagedTerminalLaunchMode,
  type ManagedTerminalOutputEvent,
  type ManagedTerminalProfileKind,
  type ManagedTerminalSession,
  type ManagedTerminalShell
} from '@shared/schemas/external-terminal'
import { resolveAiToolLaunchDefaults } from '../launcher/aiToolLaunch'
import {
  buildLaunchEnv,
  buildManagedTerminalCommand,
  hasShellMetacharacter,
  isDangerFlag,
  validateUntrustedArgs
} from '../launcher/terminalCommand'

interface PtyDisposable {
  dispose(): void
}

interface ManagedPtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): PtyDisposable
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

interface ManagedPtySpawnOptions {
  name: string
  cols: number
  rows: number
  cwd: string
  env: Record<string, string | undefined>
  useConpty?: boolean
}

interface ManagedPtyModule {
  spawn(file: string, args: string[] | string, options: ManagedPtySpawnOptions): ManagedPtyProcess
}

interface OwnedPtyRecord {
  process: ManagedPtyProcess
  startedAt: number
  exitAcknowledged: boolean
  exitPromise: Promise<void>
  acknowledgeExit: () => void
  exitDisposable: PtyDisposable | null
  killRequested: boolean
}

export interface ManagedTerminalResolvedProfile {
  shell: ManagedTerminalShell
  available: boolean
  profileKind: ManagedTerminalProfileKind
  displayLabel: string
  command: string | null
  reason?: string
}

interface ManagedTerminalServiceOptions {
  loadPty?: () => Promise<ManagedPtyModule>
  resolveShellProfile?: (shell: ManagedTerminalShell) => ManagedTerminalResolvedProfile
  resolveProcessStartedAt?: (pid: number) => Promise<number | null>
  onOutput?: (event: ManagedTerminalOutputEvent) => void
  onExit?: (event: ManagedTerminalExitEvent) => void
  onSessionPruned?: (sessionId: string) => void
  audit?: (event: string, detail: Record<string, unknown>, result: 'success' | 'refused' | 'error', reason?: string) => void
}

interface ManagedTerminalRuntimeSession {
  process: ManagedPtyProcess
  activity: PowerShellActivity | null
  snapshot: ManagedTerminalSession
  sourceSessionId: string | null
  outputChunks: Array<{ data: string; sequence: number; headTruncated: boolean }>
  outputHead: number
  outputChars: number
  pendingOutputChunks: string[]
  pendingOutputChars: number
  flushTimer: ReturnType<typeof setTimeout> | null
  sequence: number
  dataDisposable: PtyDisposable | null
  exitDisposable: PtyDisposable | null
}

export interface ManagedTerminalLaunchMetadata {
  launchMode: Exclude<ManagedTerminalLaunchMode, 'shell'>
  ownerTaskId?: string
  ownerTaskStartedAt?: number
  stableKey?: string
  cols?: number
  rows?: number
}

export interface ManagedTerminalResumeCodexInput {
  sessionId: string
  cwd: string
  ownerTaskId: string
  ownerTaskStartedAt: number
  title?: string
  cols: number
  rows: number
  confirmedBy: string
  codexHome?: string
}

interface ManagedTerminalSpawnInput {
  command: string
  args: string[] | string
  cwd: string
  title?: string
  ownerTaskId?: string
  ownerTaskStartedAt?: number
  shell: ManagedTerminalShell
  resolvedProfileKind?: ManagedTerminalProfileKind
  displayLabel?: string
  launchMode: ManagedTerminalLaunchMode
  toolType?: ManagedTerminalSession['toolType']
  profileId?: string
  tabId?: string
  stableKey?: string
  sourceSessionId?: string
  cols: number
  rows: number
  env: Record<string, string | undefined>
  confirmedBy: string
}

const MAX_SESSIONS = 20
const MAX_OUTPUT_CHARS = 200_000
const MAX_OUTPUT_BATCH_CHARS = 64 * 1024
const OUTPUT_FLUSH_INTERVAL_MS = 16
const PROCESS_START_TIME_RETRY_DELAYS_MS = [250, 1_000] as const
const PTY_CLEANUP_RETRY_DELAYS_MS = [0, 25, 100] as const
const PTY_EXIT_ACK_TIMEOUT_MS = 1_000
const MANAGED_TERMINAL_SHELLS: readonly ManagedTerminalShell[] = ['default', 'pwsh', 'powershell', 'cmd', 'bash']

async function loadNodePty(): Promise<ManagedPtyModule> {
  const nodePty = await import('node-pty')
  return {
    spawn: (file, args, options) => nodePty.spawn(file, args, options)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function resolveExecutable(command: string): string | null {
  if (isAbsolute(command)) return existsSync(command) ? command : null
  if (/[\\/]/.test(command)) return existsSync(command) ? command : null
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const entry of pathEntries) {
    const candidate = join(entry, command)
    if (existsSync(candidate)) return candidate
    if (process.platform === 'win32' && !command.toLowerCase().endsWith('.exe')) {
      const executableCandidate = `${candidate}.exe`
      if (existsSync(executableCandidate)) return executableCandidate
    }
  }
  return null
}

function isGitBashExecutable(command: string): boolean {
  const normalized = command.replace(/\\/g, '/').toLowerCase()
  return /\/git\/(?:usr\/)?bin\/bash\.exe$/.test(normalized)
}

function profileKindForCommand(
  shell: ManagedTerminalShell,
  command: string
): ManagedTerminalProfileKind {
  const executableName = basename(command).toLowerCase()
  if (shell === 'bash' || executableName === 'bash' || executableName === 'bash.exe') {
    return isGitBashExecutable(command) ? 'git-bash' : 'bash'
  }
  if (shell === 'pwsh' || executableName === 'pwsh' || executableName === 'pwsh.exe') return 'pwsh'
  if (shell === 'powershell' || executableName === 'powershell.exe') return 'powershell'
  if (shell === 'cmd' || executableName === 'cmd.exe') return 'cmd'
  if (/^(?:ba|z|fi)?sh(?:\.exe)?$/.test(executableName)) return 'sh'
  return 'system-default'
}

function profileDisplayLabel(kind: ManagedTerminalProfileKind): string {
  if (kind === 'git-bash') return 'Git Bash'
  if (kind === 'bash') return 'Bash'
  if (kind === 'pwsh') return 'PowerShell'
  if (kind === 'powershell') return 'Windows PowerShell'
  if (kind === 'cmd') return 'Command Prompt'
  if (kind === 'sh') return 'System Shell'
  return 'System Default'
}

function resolveManagedShellProfile(shell: ManagedTerminalShell): ManagedTerminalResolvedProfile {
  const requestedCommand = process.platform === 'win32'
    ? shell === 'default' || shell === 'cmd'
      ? (process.env.ComSpec ?? 'cmd.exe')
      : shell === 'powershell'
        ? 'powershell.exe'
        : shell === 'pwsh'
          ? 'pwsh.exe'
          : 'bash.exe'
    : shell === 'default' || shell === 'cmd'
      ? (process.env.SHELL ?? '/bin/sh')
      : shell === 'powershell' || shell === 'pwsh'
        ? 'pwsh'
        : 'bash'
  let command = resolveExecutable(requestedCommand)
  if (!command && process.platform === 'win32' && shell === 'bash') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((root): root is string => Boolean(root))
    command = roots
      .map(root => join(root, 'Git', 'bin', 'bash.exe'))
      .find(candidate => existsSync(candidate)) ?? null
  }
  const profileKind = profileKindForCommand(shell, command ?? requestedCommand)
  return {
    shell,
    available: command !== null,
    profileKind,
    displayLabel: profileDisplayLabel(profileKind),
    command,
    ...(command ? {} : { reason: `E_MANAGED_TERMINAL_PROFILE_NOT_FOUND:${shell}` })
  }
}

function validDirectory(path: string): boolean {
  if (!existsSync(path)) return false
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export class ManagedTerminalService {
  private readonly sessions = new Map<string, ManagedTerminalRuntimeSession>()
  private readonly pendingPtyCleanup = new Set<string>()
  private readonly ownedPtyHandles = new Map<string, OwnedPtyRecord>()
  private readonly ptyCleanupPromises = new Map<string, Promise<Error | null>>()
  private readonly pendingCreates = new Map<string, {
    sourceSessionId: string | null
    creation: Promise<ManagedTerminalCreateResult>
  }>()
  private spawnsInFlight = 0
  private workbenchReleaseFence: symbol | null = null
  private readonly loadPty: () => Promise<ManagedPtyModule>
  private readonly resolveShellProfile: (shell: ManagedTerminalShell) => ManagedTerminalResolvedProfile
  private ptyModulePromise: Promise<ManagedPtyModule> | null = null
  private disposed = false
  private disposePromise: Promise<void> | null = null

  constructor(private readonly options: ManagedTerminalServiceOptions = {}) {
    this.loadPty = options.loadPty ?? loadNodePty
    this.resolveShellProfile = options.resolveShellProfile ?? resolveManagedShellProfile
  }

  async capabilities() {
    const resolvedProfiles = MANAGED_TERMINAL_SHELLS.map(shell => this.resolveShellProfile(shell))
    try {
      await this.getPtyModule()
      return managedTerminalCapabilitiesSchema.parse({
        available: true,
        backend: 'node-pty',
        profiles: resolvedProfiles.map(({ command: _command, ...profile }) => profile),
        checkedAt: Date.now()
      })
    } catch (error) {
      const reason = errorMessage(error)
      return managedTerminalCapabilitiesSchema.parse({
        available: false,
        backend: 'node-pty',
        profiles: resolvedProfiles.map(({ command: _command, ...profile }) => ({
          ...profile,
          available: false,
          reason
        })),
        reason,
        checkedAt: Date.now()
      })
    }
  }

  async create(input: unknown, metadata: { ownerTaskStartedAt?: number } = {}) {
    const request = managedTerminalCreateRequestSchema.parse(input)
    const aiToolLaunch = request.toolType
      ? resolveAiToolLaunchDefaults(request.toolType, request.cwd)
      : null
    if (request.toolType && !aiToolLaunch) {
      this.audit('terminal:managed-create', {
        cwd: request.cwd,
        toolType: request.toolType
      }, 'refused', 'E_MANAGED_AI_TOOL_UNSUPPORTED')
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: true,
        error: 'E_MANAGED_AI_TOOL_UNSUPPORTED'
      })
    }
    const resolvedProfile = aiToolLaunch ? null : this.resolveShellProfile(request.shell)
    if (resolvedProfile && (!resolvedProfile.available || !resolvedProfile.command)) {
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: false,
        error: resolvedProfile.reason ?? `E_MANAGED_TERMINAL_PROFILE_NOT_FOUND:${request.shell}`
      })
    }
    const launchPlan = aiToolLaunch
      ? buildManagedTerminalCommand({
          bin: aiToolLaunch.bin,
          args: aiToolLaunch.args,
          comSpec: process.env.ComSpec
      })
      : { command: resolvedProfile!.command!, args: [] }
    return this.spawnManagedTerminal({
      command: launchPlan.command,
      args: launchPlan.args,
      cwd: request.cwd,
      title: request.title,
      ownerTaskId: request.ownerTaskId,
      ownerTaskStartedAt: metadata.ownerTaskStartedAt,
      shell: request.shell,
      resolvedProfileKind: resolvedProfile?.profileKind,
      displayLabel: resolvedProfile?.displayLabel,
      launchMode: request.toolType ? 'ai-tool' : 'shell',
      toolType: request.toolType ?? null,
      cols: request.cols,
      rows: request.rows,
      env: buildLaunchEnv(process.env, {}),
      confirmedBy: request.confirmedBy
    })
  }

  async resumeCodex(input: ManagedTerminalResumeCodexInput) {
    const sessionId = managedTerminalSessionRequestSchema.parse({ sessionId: input.sessionId }).sessionId
    const launch = resolveAiToolLaunchDefaults('codex', input.cwd)
    if (!launch) {
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: true,
        error: 'E_MANAGED_AI_TOOL_UNSUPPORTED'
      })
    }
    const launchPlan = buildManagedTerminalCommand({
      bin: launch.bin,
      args: ['resume', '--cd', input.cwd, sessionId],
      comSpec: process.env.ComSpec
    })
    return this.spawnManagedTerminal({
      command: launchPlan.command,
      args: launchPlan.args,
      cwd: input.cwd,
      title: input.title,
      ownerTaskId: input.ownerTaskId,
      ownerTaskStartedAt: input.ownerTaskStartedAt,
      shell: 'default',
      launchMode: 'ai-tool',
      toolType: 'codex',
      sourceSessionId: sessionId,
      cols: input.cols,
      rows: input.rows,
      env: buildLaunchEnv(process.env, input.codexHome ? { CODEX_HOME: input.codexHome } : {}),
      confirmedBy: input.confirmedBy
    })
  }

  async createFromLaunchSpec(input: unknown, metadata: ManagedTerminalLaunchMetadata) {
    const spec = launchSpecSchema.parse(input)
    if (!resolveAiToolLaunchDefaults(spec.toolType, spec.cwd)) {
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: true,
        error: 'E_MANAGED_AI_TOOL_UNSUPPORTED'
      })
    }
    const untrustedVerdict = validateUntrustedArgs(spec.args)
    if (!untrustedVerdict.ok) {
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: true,
        error: `E_MANAGED_TERMINAL_ARG_REJECTED:${untrustedVerdict.reason ?? 'invalid'}`
      })
    }
    const invalidTrustedDanger = spec.trustedDangerArgs.find(arg => !isDangerFlag(arg) || hasShellMetacharacter(arg))
    if (invalidTrustedDanger) {
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: true,
        error: 'E_MANAGED_TERMINAL_TRUSTED_ARG_REJECTED'
      })
    }
    const launchPlan = buildManagedTerminalCommand({
      bin: spec.bin,
      args: [...spec.args, ...spec.trustedDangerArgs],
      comSpec: process.env.ComSpec
    })
    return this.spawnManagedTerminal({
      command: launchPlan.command,
      args: launchPlan.args,
      cwd: spec.cwd,
      title: spec.title,
      ownerTaskId: metadata.ownerTaskId,
      ownerTaskStartedAt: metadata.ownerTaskStartedAt,
      shell: 'default',
      launchMode: metadata.launchMode,
      toolType: spec.toolType,
      profileId: spec.audit.profileId,
      tabId: spec.audit.tabId,
      stableKey: metadata.stableKey,
      cols: metadata.cols ?? 100,
      rows: metadata.rows ?? 30,
      env: buildLaunchEnv(process.env, spec.env),
      confirmedBy: spec.audit.confirmedBy
    })
  }

  private spawnManagedTerminal(input: ManagedTerminalSpawnInput): Promise<ManagedTerminalCreateResult> {
    if (this.workbenchReleaseFence) {
      return Promise.resolve(managedTerminalCreateResultSchema.parse({
        ok: false, available: true, error: 'E_WORKBENCH_RESIDENT_HANDOFF'
      }))
    }
    const deduplicationKey = this.managedCreateKey(input)
    if (!deduplicationKey) return this.spawnTrackedTerminal(input)

    const running = this.findRunningSession(deduplicationKey)
    if (running) {
      if (running.sourceSessionId !== (input.sourceSessionId ?? null)) {
        return Promise.resolve(managedTerminalCreateResultSchema.parse({
          ok: false,
          available: true,
          error: 'E_MANAGED_TERMINAL_SOURCE_MISMATCH'
        }))
      }
      return Promise.resolve(managedTerminalCreateResultSchema.parse({
        ok: true,
        available: true,
        session: running.snapshot
      }))
    }

    const pending = this.pendingCreates.get(deduplicationKey)
    if (pending) {
      return pending.sourceSessionId === (input.sourceSessionId ?? null)
        ? pending.creation
        : Promise.resolve(managedTerminalCreateResultSchema.parse({
            ok: false,
            available: true,
            error: 'E_MANAGED_TERMINAL_SOURCE_MISMATCH'
          }))
    }

    const creation = this.spawnTrackedTerminal(input)
    this.pendingCreates.set(deduplicationKey, {
      sourceSessionId: input.sourceSessionId ?? null,
      creation
    })
    void creation.then(
      () => this.clearPendingCreate(deduplicationKey, creation),
      () => this.clearPendingCreate(deduplicationKey, creation)
    )
    return creation
  }

  private spawnTrackedTerminal(input: ManagedTerminalSpawnInput): Promise<ManagedTerminalCreateResult> {
    this.spawnsInFlight++
    return this.spawnManagedTerminalOnce(input).finally(() => { this.spawnsInFlight-- })
  }

  private async spawnManagedTerminalOnce(input: ManagedTerminalSpawnInput): Promise<ManagedTerminalCreateResult> {
    const capabilities = await this.capabilities()
    if (!capabilities.available) {
      this.audit('terminal:managed-create', {
        cwd: input.cwd,
        shell: input.shell,
        resolvedProfileKind: input.resolvedProfileKind,
        displayLabel: input.displayLabel,
        launchMode: input.launchMode
      }, 'refused', capabilities.reason)
      return managedTerminalCreateResultSchema.parse({
        ok: false,
        available: false,
        error: capabilities.reason ?? 'E_MANAGED_TERMINAL_UNAVAILABLE'
      })
    }
    if (this.disposed) {
      return managedTerminalCreateResultSchema.parse({ ok: false, available: true, error: 'E_MANAGED_TERMINAL_DISPOSED' })
    }
    if (!validDirectory(input.cwd)) {
      this.audit('terminal:managed-create', { cwd: input.cwd, shell: input.shell }, 'refused', 'E_INVALID_CWD')
      return managedTerminalCreateResultSchema.parse({ ok: false, available: true, error: 'E_INVALID_CWD' })
    }

    const id = randomUUID()
    let processHandle: ManagedPtyProcess | null = null
    let runtimeSession: ManagedTerminalRuntimeSession | null = null
    const createdAt = Date.now()
    try {
      const module = await this.getPtyModule()
      if (this.disposed) {
        return managedTerminalCreateResultSchema.parse({ ok: false, available: true, error: 'E_MANAGED_TERMINAL_DISPOSED' })
      }
      this.pruneExitedSessions()
      if (this.managedSessionCapacityUsage() >= MAX_SESSIONS) {
        return managedTerminalCreateResultSchema.parse({ ok: false, available: true, error: 'E_MANAGED_TERMINAL_LIMIT' })
      }
      const activity = input.launchMode === 'shell' && ['pwsh', 'powershell'].includes(input.resolvedProfileKind ?? '')
        ? new PowerShellActivity(randomUUID()) : null
      processHandle = module.spawn(input.command, activity?.launchArgs() ?? input.args, {
        name: 'xterm-256color',
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env: input.env,
        ...(process.platform === 'win32' ? { useConpty: true } : {})
      })
      this.registerOwnedPty(id, processHandle)
      const snapshot = managedTerminalSessionSchema.parse({
        id,
        pid: processHandle.pid,
        title: input.title ?? `${basename(input.cwd) || input.cwd} · ${input.toolType ?? input.shell}`,
        cwd: input.cwd,
        ownerTaskId: input.ownerTaskId ?? null,
        ownerTaskStartedAt: input.ownerTaskStartedAt,
        shell: input.shell,
        resolvedProfileKind: input.resolvedProfileKind,
        displayLabel: input.displayLabel,
        launchMode: input.launchMode,
        toolType: input.toolType ?? null,
        profileId: input.profileId ?? null,
        tabId: input.tabId ?? null,
        stableKey: input.stableKey ?? null,
        cols: input.cols,
        rows: input.rows,
        status: 'running',
        createdAt,
        exitedAt: null,
        exitCode: null,
        signal: null
      })
      runtimeSession = {
        process: processHandle,
        activity,
        snapshot,
        sourceSessionId: input.sourceSessionId ?? null,
        outputChunks: [],
        outputHead: 0,
        outputChars: 0,
        pendingOutputChunks: [],
        pendingOutputChars: 0,
        flushTimer: null,
        sequence: 0,
        dataDisposable: null,
        exitDisposable: null
      }
      this.sessions.set(id, runtimeSession)
      runtimeSession.dataDisposable = processHandle.onData(data => this.handleOutput(id, data))
      runtimeSession.exitDisposable = processHandle.onExit(event => this.handleExit(id, event))
      const processStartedAt = await this.options.resolveProcessStartedAt?.(processHandle.pid)
        .catch(() => null)
      if (this.disposed || this.sessions.get(id) !== runtimeSession) {
        await this.disposePromise?.catch(() => undefined)
        return managedTerminalCreateResultSchema.parse({
          ok: false,
          available: true,
          error: 'E_MANAGED_TERMINAL_DISPOSED'
        })
      }
      if (!this.bindProcessStartedAt(id, processHandle.pid, processStartedAt)) {
        void this.retryProcessStartedAt(id, processHandle.pid)
      }
      this.audit('terminal:managed-create', {
        sessionId: id,
        pid: processHandle.pid,
        cwd: input.cwd,
        shell: input.shell,
        resolvedProfileKind: input.resolvedProfileKind,
        displayLabel: input.displayLabel,
        launchMode: input.launchMode,
        toolType: input.toolType ?? null,
        confirmedBy: input.confirmedBy
      }, 'success')
      return managedTerminalCreateResultSchema.parse({
        ok: true,
        available: true,
        session: runtimeSession.snapshot
      })
    } catch (error) {
      await this.cleanupFailedSpawn(id, runtimeSession, processHandle)
      const message = errorMessage(error)
      this.audit('terminal:managed-create', {
        cwd: input.cwd,
        shell: input.shell,
        launchMode: input.launchMode
      }, 'error', message)
      return managedTerminalCreateResultSchema.parse({ ok: false, available: true, error: message })
    }
  }

  private bindProcessStartedAt(sessionId: string, pid: number, processStartedAt: number | null | undefined): boolean {
    const session = this.sessions.get(sessionId)
    if (
      !session
      || session.snapshot.status !== 'running'
      || session.snapshot.pid !== pid
      || !Number.isSafeInteger(processStartedAt)
      || (processStartedAt as number) <= 0
    ) return false
    session.snapshot = managedTerminalSessionSchema.parse({
      ...session.snapshot,
      processStartedAt
    })
    return true
  }

  private async retryProcessStartedAt(sessionId: string, pid: number): Promise<void> {
    const resolver = this.options.resolveProcessStartedAt
    if (!resolver) return
    for (const delay of PROCESS_START_TIME_RETRY_DELAYS_MS) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, delay)
        timer.unref?.()
      })
      if (this.disposed) return
      const session = this.sessions.get(sessionId)
      if (
        !session
        || session.snapshot.status !== 'running'
        || session.snapshot.pid !== pid
        || session.snapshot.processStartedAt !== undefined
      ) return
      const processStartedAt = await resolver(pid).catch(() => null)
      if (this.bindProcessStartedAt(sessionId, pid, processStartedAt)) return
    }
  }

  getOwnedWork(): import('@shared/schemas/window-close').OwnedWork[] {
    const work: import('@shared/schemas/window-close').OwnedWork[] = []
    for (const [id, record] of this.ownedPtyHandles) {
      if (record.exitAcknowledged) continue
      const session = this.sessions.get(id)
      const activity = session?.activity
      if (activity?.state === 'idle') continue
      const active = activity?.state === 'active'
      work.push({
        id: `pty:${id}:${activity?.generation ?? 0}`,
        title: session?.snapshot.title ?? `Terminal · PID ${record.process.pid}`,
        state: active ? 'active' : 'unknown',
        evidence: active ? 'pty-lifecycle' : 'pty-activity-unavailable',
        startedAt: active ? activity.startedAt : record.startedAt
      })
    }
    return work
  }

  hasOwnedTerminalResources(): boolean {
    // An idle shell can carry live session state even though it has no foreground work to confirm.
    return this.spawnsInFlight > 0 || this.ownedPtyHandles.size > 0 || this.pendingPtyCleanup.size > 0
  }

  holdDrainedTerminal(): (() => void) | null {
    if (this.disposed || this.workbenchReleaseFence || this.hasOwnedTerminalResources()) return null
    const fence = Symbol()
    this.workbenchReleaseFence = fence
    return () => {
      if (this.workbenchReleaseFence === fence) this.workbenchReleaseFence = null
    }
  }

  list() {
    const sessions = [...this.sessions.values()]
      .map(session => session.snapshot)
      .sort((left, right) => {
        if (left.status !== right.status) return left.status === 'running' ? -1 : 1
        return right.createdAt - left.createdAt
      })
    return managedTerminalListResultSchema.parse({ sessions, listedAt: Date.now() })
  }

  getSession(sessionId: string): ManagedTerminalSession | null {
    return this.sessions.get(sessionId)?.snapshot ?? null
  }

  getSourceSessionId(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.sourceSessionId ?? null
  }

  isOwnedByTaskGeneration(sessionId: string, ownerTaskId: string, ownerTaskStartedAt: number): boolean {
    const session = this.sessions.get(sessionId)
    return session?.snapshot.ownerTaskId === ownerTaskId
      && session.snapshot.ownerTaskStartedAt === ownerTaskStartedAt
  }

  read(input: unknown) {
    const request = managedTerminalReadRequestSchema.parse(input)
    const session = this.sessions.get(request.sessionId)
    if (!session) {
      return managedTerminalReadResultSchema.parse({
        ok: false,
        sessionId: request.sessionId,
        text: '',
        sequence: 0,
        truncated: false,
        error: 'E_MANAGED_TERMINAL_NOT_FOUND'
      })
    }
    this.flushOutput(request.sessionId, session)
    const replay = this.readOutput(session, request.maxChars, request.afterSequence)
    const owned = this.ownedPtyHandles.get(request.sessionId)
    const activity = session.snapshot.status === 'running'
      && owned?.process === session.process && !owned.exitAcknowledged
      ? session.activity : null
    return managedTerminalReadResultSchema.parse({
      ok: true,
      sessionId: request.sessionId,
      text: replay.text,
      sequence: session.sequence,
      truncated: replay.truncated,
      session: session.snapshot,
      activity: activity && activity.state !== 'unknown'
        ? {
            state: activity.state,
            evidence: 'pty-lifecycle',
            generation: activity.generation,
            startedAt: activity.startedAt > 0 ? activity.startedAt : null
          }
        : { state: 'unknown', evidence: 'pty-activity-unavailable', generation: null, startedAt: null }
    })
  }

  write(input: unknown) {
    const request = managedTerminalWriteRequestSchema.parse(input)
    const session = this.runningSession(request.sessionId)
    if (!session) return this.failedOperation(request.sessionId, 'E_MANAGED_TERMINAL_NOT_RUNNING')
    try {
      session.activity?.invalidateInput(request.data)
      session.process.write(request.data)
      return managedTerminalOperationResultSchema.parse({ ok: true, sessionId: request.sessionId, session: session.snapshot })
    } catch (error) {
      return this.failedOperation(request.sessionId, errorMessage(error))
    }
  }

  resize(input: unknown) {
    const request = managedTerminalResizeRequestSchema.parse(input)
    const session = this.runningSession(request.sessionId)
    if (!session) return this.failedOperation(request.sessionId, 'E_MANAGED_TERMINAL_NOT_RUNNING')
    if (session.snapshot.cols === request.cols && session.snapshot.rows === request.rows) {
      return managedTerminalOperationResultSchema.parse({ ok: true, sessionId: request.sessionId, session: session.snapshot })
    }
    try {
      session.process.resize(request.cols, request.rows)
      session.snapshot = managedTerminalSessionSchema.parse({
        ...session.snapshot,
        cols: request.cols,
        rows: request.rows
      })
      return managedTerminalOperationResultSchema.parse({ ok: true, sessionId: request.sessionId, session: session.snapshot })
    } catch (error) {
      return this.failedOperation(request.sessionId, errorMessage(error))
    }
  }

  async close(input: unknown) {
    const request = managedTerminalCloseRequestSchema.parse(input)
    const session = this.sessions.get(request.sessionId)
    if (!session) return this.failedOperation(request.sessionId, 'E_MANAGED_TERMINAL_NOT_FOUND')
    const retryingPtyCleanup = this.pendingPtyCleanup.has(request.sessionId)
    if (session.snapshot.status === 'exited' && !retryingPtyCleanup) {
      return managedTerminalOperationResultSchema.parse({ ok: true, sessionId: request.sessionId, session: session.snapshot })
    }
    this.pendingPtyCleanup.add(request.sessionId)
    // node-pty owns the ConPTY handles and tears down its console process list. Do not bridge
    // through a raw PID: a generation check followed by taskkill still has a PID-reuse race.
    const failure = await this.releaseOwnedPty(request.sessionId, session.process)
    if (failure) {
      this.audit(
        'terminal:managed-close-pty-release',
        { sessionId: request.sessionId, pid: session.process.pid },
        'error',
        errorMessage(failure)
      )
      return this.failedOperation(request.sessionId, errorMessage(failure))
    }
    this.finalizeClosedSession(request.sessionId, session)
    this.audit(
      'terminal:managed-close',
      {
        sessionId: request.sessionId,
        confirmedBy: request.confirmedBy,
        retriedPtyCleanup: retryingPtyCleanup
      },
      'success'
    )
    return managedTerminalOperationResultSchema.parse({ ok: true, sessionId: request.sessionId, session: session.snapshot })
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    this.pendingCreates.clear()
    const handles = new Map([...this.ownedPtyHandles].map(([sessionId, record]) => [sessionId, record.process]))
    for (const session of this.sessions.values()) {
      const releasePty = session.snapshot.status === 'running'
      if (releasePty || this.pendingPtyCleanup.has(session.snapshot.id)) {
        handles.set(session.snapshot.id, session.process)
      }
    }
    const cleanup = Promise.all([...handles].map(async ([sessionId, processHandle]) => {
      const failure = await this.releaseOwnedPty(sessionId, processHandle)
      if (!failure) {
        const session = this.sessions.get(sessionId)
        if (session) this.disposeSessionListeners(session)
        this.sessions.delete(sessionId)
        this.pendingPtyCleanup.delete(sessionId)
        return null
      }
      this.audit(
        'terminal:managed-dispose',
        { sessionId, pid: processHandle.pid },
        'error',
        errorMessage(failure)
      )
      return failure
    })).then(failures => {
      const unresolved = failures.filter((failure): failure is Error => failure !== null)
      if (unresolved.length > 0 || this.ownedPtyHandles.size > 0) {
        throw new AggregateError(unresolved, 'E_MANAGED_TERMINAL_DISPOSE_UNRESOLVED')
      }
      for (const session of this.sessions.values()) this.disposeSessionListeners(session)
      this.sessions.clear()
      this.pendingPtyCleanup.clear()
    })
    this.disposePromise = cleanup.catch(error => {
      this.disposePromise = null
      throw error
    })
    return this.disposePromise
  }

  private getPtyModule(): Promise<ManagedPtyModule> {
    this.ptyModulePromise ??= this.loadPty()
    return this.ptyModulePromise
  }

  private managedCreateKey(input: {
    ownerTaskId?: string | null
    ownerTaskStartedAt?: number | null
    stableKey?: string | null
    tabId?: string | null
  }): string | null {
    if (input.ownerTaskId) {
      return JSON.stringify([
        'task',
        input.ownerTaskId,
        Number.isFinite(input.ownerTaskStartedAt) ? input.ownerTaskStartedAt : 'unbound'
      ])
    }
    if (input.stableKey && input.tabId) return JSON.stringify(['tab', input.stableKey, input.tabId])
    return null
  }

  private findRunningSession(deduplicationKey: string): ManagedTerminalRuntimeSession | null {
    for (const session of this.sessions.values()) {
      if (session.snapshot.status === 'running' && this.managedCreateKey(session.snapshot) === deduplicationKey) {
        return session
      }
    }
    return null
  }

  private clearPendingCreate(deduplicationKey: string, creation: Promise<ManagedTerminalCreateResult>): void {
    if (this.pendingCreates.get(deduplicationKey)?.creation === creation) this.pendingCreates.delete(deduplicationKey)
  }

  private async cleanupFailedSpawn(
    sessionId: string,
    session: ManagedTerminalRuntimeSession | null,
    processHandle: ManagedPtyProcess | null
  ): Promise<void> {
    if (processHandle) {
      const failure = await this.releaseOwnedPty(sessionId, processHandle)
      if (failure) {
        this.audit('terminal:managed-create-cleanup', { sessionId, pid: processHandle.pid }, 'error', errorMessage(failure))
      }
    }
    if (session) this.disposeSessionListeners(session)
    this.sessions.delete(sessionId)
  }

  private async releaseOwnedPty(sessionId: string, processHandle: ManagedPtyProcess): Promise<Error | null> {
    const existing = this.ptyCleanupPromises.get(sessionId)
    if (existing) return existing
    const record = this.ownedPtyHandles.get(sessionId)
    if (!record) return null
    if (record.process !== processHandle) return new Error('E_MANAGED_TERMINAL_PTY_HANDLE_MISMATCH')
    this.pendingPtyCleanup.add(sessionId)
    const cleanup = Promise.resolve().then(async () => {
      if (record.exitAcknowledged) return null
      if (record.killRequested) {
        return await this.waitForOwnedPtyExit(record)
          ? null
          : new Error('E_MANAGED_TERMINAL_PTY_EXIT_TIMEOUT')
      }
      let lastFailure: Error | null = null
      for (const delayMs of PTY_CLEANUP_RETRY_DELAYS_MS) {
        if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
        if (record.exitAcknowledged || this.ownedPtyHandles.get(sessionId) !== record) return null
        try {
          processHandle.kill()
          record.killRequested = true
          return await this.waitForOwnedPtyExit(record)
            ? null
            : new Error('E_MANAGED_TERMINAL_PTY_EXIT_TIMEOUT')
        } catch (error) {
          if (record.exitAcknowledged) return null
          lastFailure = error instanceof Error ? error : new Error(errorMessage(error))
        }
      }
      return lastFailure ?? new Error('E_MANAGED_TERMINAL_PTY_CLEANUP_FAILED')
    }).finally(() => { this.ptyCleanupPromises.delete(sessionId) })
    this.ptyCleanupPromises.set(sessionId, cleanup)
    return cleanup
  }

  private registerOwnedPty(sessionId: string, processHandle: ManagedPtyProcess): void {
    let acknowledgeExit!: () => void
    const exitPromise = new Promise<void>(resolve => { acknowledgeExit = resolve })
    const record: OwnedPtyRecord = {
      process: processHandle,
      startedAt: Date.now(),
      exitAcknowledged: false,
      exitPromise,
      acknowledgeExit,
      exitDisposable: null,
      killRequested: false
    }
    this.ownedPtyHandles.set(sessionId, record)
    try {
      record.exitDisposable = processHandle.onExit(() => {
        this.acknowledgeOwnedPtyExit(sessionId, processHandle)
      })
    } catch (error) {
      this.audit(
        'terminal:managed-exit-ack-listener',
        { sessionId, pid: processHandle.pid },
        'error',
        errorMessage(error)
      )
    }
  }

  private acknowledgeOwnedPtyExit(sessionId: string, processHandle: ManagedPtyProcess): void {
    const record = this.ownedPtyHandles.get(sessionId)
    if (!record || record.process !== processHandle || record.exitAcknowledged) return
    record.exitAcknowledged = true
    record.acknowledgeExit()
    try {
      record.exitDisposable?.dispose()
    } catch (error) {
      this.audit('terminal:managed-exit-ack-dispose', { sessionId }, 'error', errorMessage(error))
    }
    record.exitDisposable = null
    this.ownedPtyHandles.delete(sessionId)
    this.pendingPtyCleanup.delete(sessionId)
  }

  private waitForOwnedPtyExit(record: OwnedPtyRecord): Promise<boolean> {
    if (record.exitAcknowledged) return Promise.resolve(true)
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), PTY_EXIT_ACK_TIMEOUT_MS)
      timer.unref?.()
      void record.exitPromise.then(() => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  private handleOutput(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || this.disposed || !data) return
    data = session.activity?.consume(data) ?? data
    if (!data) return
    for (let offset = 0; offset < data.length; offset += MAX_OUTPUT_BATCH_CHARS) {
      const chunk = data.slice(offset, offset + MAX_OUTPUT_BATCH_CHARS)
      if (session.pendingOutputChars > 0 && session.pendingOutputChars + chunk.length > MAX_OUTPUT_BATCH_CHARS) {
        this.flushOutput(sessionId, session)
      }
      session.sequence += 1
      this.appendOutputTail(session, chunk, session.sequence)
      session.pendingOutputChunks.push(chunk)
      session.pendingOutputChars += chunk.length
      if (session.pendingOutputChars >= MAX_OUTPUT_BATCH_CHARS) {
        this.flushOutput(sessionId, session)
      }
    }
    if (session.pendingOutputChars === 0) return
    session.flushTimer ??= setTimeout(() => {
      const current = this.sessions.get(sessionId)
      if (current && !this.disposed) this.flushOutput(sessionId, current)
    }, OUTPUT_FLUSH_INTERVAL_MS)
  }

  private flushOutput(sessionId: string, session: ManagedTerminalRuntimeSession): void {
    this.clearOutputTimer(session)
    if (session.pendingOutputChars === 0) return
    const data = session.pendingOutputChunks.join('')
    session.pendingOutputChunks = []
    session.pendingOutputChars = 0
    const event = managedTerminalOutputEventSchema.parse({
      sessionId,
      data,
      sequence: session.sequence,
      emittedAt: Date.now()
    })
    try {
      this.options.onOutput?.(event)
    } catch (error) {
      this.audit('terminal:managed-output-callback', { sessionId, sequence: event.sequence }, 'error', errorMessage(error))
    }
  }

  private handleExit(sessionId: string, event: { exitCode: number; signal?: number }): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    this.acknowledgeOwnedPtyExit(sessionId, session.process)
    if (this.disposed) return
    const exitedAt = Date.now()
    session.snapshot = managedTerminalSessionSchema.parse({
      ...session.snapshot,
      status: 'exited',
      exitedAt,
      exitCode: event.exitCode,
      signal: event.signal ?? null
    })
    this.flushOutput(sessionId, session)
    this.emitExit(sessionId, event.exitCode, event.signal ?? null, exitedAt)
    this.disposeSessionListeners(session)
  }

  private runningSession(sessionId: string): ManagedTerminalRuntimeSession | null {
    if (this.disposed) return null
    const session = this.sessions.get(managedTerminalSessionRequestSchema.parse({ sessionId }).sessionId)
    return session?.snapshot.status === 'running' ? session : null
  }

  private failedOperation(sessionId: string, error: string) {
    this.audit('terminal:managed-operation', { sessionId }, 'refused', error)
    return managedTerminalOperationResultSchema.parse({ ok: false, sessionId, error })
  }

  private pruneExitedSessions(): void {
    if (this.managedSessionCapacityUsage() < MAX_SESSIONS) return
    const exited = [...this.sessions.values()]
      .filter(session =>
        session.snapshot.status === 'exited'
        && !this.pendingPtyCleanup.has(session.snapshot.id))
      .sort((left, right) => left.snapshot.createdAt - right.snapshot.createdAt)
    for (const session of exited) {
      if (this.managedSessionCapacityUsage() < MAX_SESSIONS) break
      this.disposeSessionListeners(session)
      this.sessions.delete(session.snapshot.id)
      this.options.onSessionPruned?.(session.snapshot.id)
    }
  }

  private managedSessionCapacityUsage(): number {
    return new Set([...this.sessions.keys(), ...this.ownedPtyHandles.keys()]).size
  }

  private finalizeClosedSession(sessionId: string, session: ManagedTerminalRuntimeSession): void {
    if (session.snapshot.status === 'exited') {
      this.flushOutput(sessionId, session)
      this.disposeSessionListeners(session)
      return
    }
    const exitedAt = Date.now()
    session.snapshot = managedTerminalSessionSchema.parse({
      ...session.snapshot,
      status: 'exited',
      exitedAt,
      exitCode: null,
      signal: null
    })
    this.flushOutput(sessionId, session)
    this.disposeSessionListeners(session)
    this.emitExit(sessionId, null, null, exitedAt)
  }

  private emitExit(
    sessionId: string,
    exitCode: number | null,
    signal: number | null,
    exitedAt: number
  ): void {
    const output = managedTerminalExitEventSchema.parse({ sessionId, exitCode, signal, exitedAt })
    try {
      this.options.onExit?.(output)
    } catch (error) {
      this.audit('terminal:managed-exit-callback', { sessionId, exitCode }, 'error', errorMessage(error))
    }
  }

  private disposeSessionListeners(session: ManagedTerminalRuntimeSession): void {
    this.clearOutputTimer(session)
    const dataDisposable = session.dataDisposable
    const exitDisposable = session.exitDisposable
    session.dataDisposable = null
    session.exitDisposable = null
    for (const disposable of [dataDisposable, exitDisposable]) {
      try {
        disposable?.dispose()
      } catch (error) {
        this.audit('terminal:managed-listener-dispose', { sessionId: session.snapshot.id }, 'error', errorMessage(error))
      }
    }
  }

  private appendOutputTail(session: ManagedTerminalRuntimeSession, data: string, sequence: number): void {
    session.outputChunks.push({ data, sequence, headTruncated: false })
    session.outputChars += data.length
    let overflow = session.outputChars - MAX_OUTPUT_CHARS
    while (overflow > 0 && session.outputHead < session.outputChunks.length) {
      const first = session.outputChunks[session.outputHead]
      if (first.data.length <= overflow) {
        session.outputHead += 1
        session.outputChars -= first.data.length
        overflow -= first.data.length
        continue
      }
      session.outputChunks[session.outputHead] = {
        ...first,
        data: first.data.slice(overflow),
        headTruncated: true
      }
      session.outputChars -= overflow
      overflow = 0
    }
    if (session.outputHead >= 1024 && session.outputHead * 2 >= session.outputChunks.length) {
      session.outputChunks = session.outputChunks.slice(session.outputHead)
      session.outputHead = 0
    }
  }

  private readOutput(
    session: ManagedTerminalRuntimeSession,
    maxChars: number,
    afterSequence?: number
  ): { text: string; truncated: boolean } {
    const chunks = session.outputChunks.slice(session.outputHead)
    const fullTail = () => chunks.map(chunk => chunk.data).join('').slice(-maxChars)
    if (afterSequence === undefined) {
      const first = chunks[0]
      return {
        text: fullTail(),
        truncated: session.outputChars > maxChars
          || Boolean(first && (first.sequence > 1 || first.headTruncated))
      }
    }
    if (afterSequence > session.sequence) {
      return { text: fullTail(), truncated: true }
    }
    const first = chunks[0]
    const cursorWasTrimmed = Boolean(first) && (
      afterSequence < first.sequence - 1
      || (first.headTruncated && afterSequence < first.sequence)
    )
    if (cursorWasTrimmed) return { text: fullTail(), truncated: true }

    const delta = chunks
      .filter(chunk => chunk.sequence > afterSequence)
      .map(chunk => chunk.data)
      .join('')
    return delta.length > maxChars
      ? { text: delta.slice(-maxChars), truncated: true }
      : { text: delta, truncated: false }
  }

  private clearOutputTimer(session: ManagedTerminalRuntimeSession): void {
    if (session.flushTimer === null) return
    clearTimeout(session.flushTimer)
    session.flushTimer = null
  }

  private audit(event: string, detail: Record<string, unknown>, result: 'success' | 'refused' | 'error', reason?: string): void {
    try {
      this.options.audit?.(event, detail, result, reason)
    } catch {
      return
    }
  }
}
