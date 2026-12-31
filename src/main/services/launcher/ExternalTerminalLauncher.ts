import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync } from 'node:fs'
import { delimiter, dirname, extname, join } from 'node:path'
import { shell } from 'electron'
import {
  launchResultSchema,
  launchSpecSchema,
  terminalDetectResultSchema,
  terminalInfoSchema,
  type LaunchResult,
  type LaunchSpec,
  type TerminalDetectResult,
  type TerminalInfo,
  type TerminalKind
} from '@shared/schemas/external-terminal'
import {
  buildLaunchEnv,
  buildTerminalCommand,
  hasPathBreakingMetacharacter,
  hasShellMetacharacter,
  isDangerFlag,
  validateUntrustedArgs
} from './terminalCommand'

// source: 0602/03-spec §5.1 — external terminal detection + launch (reuses launchDetachedProcess
// pattern from projectLauncher; SAFE_ENV_KEYS from ProcessManager; NDJSON audit per launch).

// Windows process creation flags: a fresh console the child owns so it can later be AttachConsole'd.
//   CREATE_NEW_CONSOLE      — the child gets its OWN console window (conhost) rather than inheriting the
//                             parent's (DevHub's main process has no console). This is the prerequisite for
//                             ConsoleBridge.AttachConsole(pid) to succeed against the launched terminal host.
//   CREATE_NEW_PROCESS_GROUP — the child is the root of a new process group, so a console-control signal
//                             (and AttachConsole targeting) addresses the launched tree, not DevHub's.
const CREATE_NEW_CONSOLE = 0x00000010
const CREATE_NEW_PROCESS_GROUP = 0x00000200
const WT_ATTACHABLE_PID_RESOLVE_TIMEOUT_MS = 15_000

// Node's child_process.spawn does NOT expose the raw Win32 CreateProcess `dwCreationFlags`. The two flags
// DevHub needs are instead expressed through the spawn options Node DOES support, per the Node win32 docs:
//   - `detached: true`        — on win32 Node passes DETACHED_PROCESS|CREATE_NEW_PROCESS_GROUP semantics so
//                               the child is the root of its own process group (covers CREATE_NEW_PROCESS_GROUP).
//   - `windowsHide: false`    — Node only adds CREATE_NO_WINDOW when windowsHide is true; keeping it FALSE
//                               lets the launched terminal host (wt/cmd/pwsh/powershell/conhost) create and
//                               show its own console window (covers CREATE_NEW_CONSOLE — the attachable console).
// This is why we map the requested creationFlags onto {detached, windowsHide} rather than silently dropping
// them: the flags are load-bearing for the console-input inject path, not decorative.
//
// Per-terminalKind note on the attachable console produced (all rely on the above mapping):
//   - cmd        : `cmd.exe /K ...` spawned detached + not-hidden gets a fresh conhost console it owns;
//                  AttachConsole(cmdPid) attaches to that conhost buffer.
//   - powershell : `powershell.exe -NoExit ...` (Windows PowerShell 5.1) — same conhost-backed console.
//   - pwsh       : `pwsh.exe -NoExit ...` (PowerShell 7) — same; its host process owns the new console.
//   - conhost    : `conhost.exe <shell> ...` explicitly launches the console host process whose console the
//                  hosted shell uses; AttachConsole targets the conhost pid (codex-watchdog 04-spec §5.2).
//   - wt         : `wt.exe new-tab ...` — Windows Terminal is a ConPTY frontend. wt.exe itself is a thin
//                  launcher that may hand off to an existing WindowsTerminal.exe; the per-tab shell still runs
//                  under a ConPTY pseudoconsole. The spawn pid is NOT treated as attachable until a real
//                  tab-shell pid resolver proves the marked cmd.exe shell pid; resolver failure leaves
//                  launchResult.pid omitted for wt rather than substituting the wrapper pid.
export interface Win32SpawnOptions {
  detached: boolean
  windowsHide: boolean
}

// Pure, testable mapping from requested Win32 creationFlags -> the Node spawn options that express them on
// win32. Exported so the launcher's spawn intent can be asserted without spawning a real process.
//   CREATE_NEW_CONSOLE       -> windowsHide:false (let the host create+show its own attachable console)
//   CREATE_NEW_PROCESS_GROUP -> detached:true     (child is root of its own process group)
// On non-win32 the console flags are meaningless; we still honour detached so the child outlives DevHub.
export function resolveWin32SpawnOptions(creationFlags: number, platform: NodeJS.Platform): Win32SpawnOptions {
  const wantsNewConsole = (creationFlags & CREATE_NEW_CONSOLE) !== 0
  const wantsNewGroup = (creationFlags & CREATE_NEW_PROCESS_GROUP) !== 0
  if (platform === 'win32') {
    return {
      // detached carries CREATE_NEW_PROCESS_GROUP semantics on win32; also fall back to detached when only a
      // new console was requested so the host process can own its console independently of DevHub.
      detached: wantsNewGroup || wantsNewConsole,
      // windowsHide MUST stay false when a new console is requested, or Node adds CREATE_NO_WINDOW and the
      // launched terminal would have no attachable console (breaking ConsoleBridge.AttachConsole).
      windowsHide: !wantsNewConsole
    }
  }
  // POSIX: no console concept; detach the child so it survives DevHub exit (windowsHide is a no-op).
  return { detached: wantsNewGroup || wantsNewConsole, windowsHide: false }
}

export function isDirectAttachableTerminalKind(kind: TerminalKind): boolean {
  return kind !== 'wt'
}

// Probe order: wt -> pwsh -> powershell -> cmd -> conhost (first available isDefault).
const TERMINAL_PROBE_ORDER: TerminalKind[] = ['wt', 'pwsh', 'powershell', 'cmd', 'conhost']

const TERMINAL_EXECUTABLE: Record<TerminalKind, string> = {
  wt: 'wt.exe',
  pwsh: 'pwsh.exe',
  powershell: 'powershell.exe',
  cmd: 'cmd.exe',
  conhost: 'conhost.exe'
}

export interface ExternalTerminalLauncherOptions {
  // Directory for NDJSON audit lines (reuses the existing logs/audit dir).
  auditDir: string
  // Injectable for tests; defaults to process.env.
  processEnv?: NodeJS.ProcessEnv
  now?: () => number
  // Injectable spawner for tests (returns the spawned child pid or null).
  spawner?: (command: string, args: string[], options: { cwd: string; env: Record<string, string>; creationFlags: number; windowsVerbatimArguments: boolean }) => Promise<{ pid: number | null }>
  // Injectable wt resolver for tests and future native resolvers. Returns the tab shell/CLI pid that
  // ConsoleBridge can AttachConsole to, never the wt.exe wrapper pid.
  wtPidResolver?: (input: WtAttachablePidResolverInput) => Promise<number | null>
  // Injectable existence check for tests.
  fileExists?: (path: string) => boolean
  // Injectable PATH dirs for detection (defaults to process.env.PATH split).
  pathDirs?: () => string[]
  // Injectable platform for deterministic command-resolution tests.
  platform?: NodeJS.Platform
}

interface TerminalPathStatLike {
  isFile: () => boolean
  isSymbolicLink: () => boolean
}

interface TerminalPathProbe {
  exists: (path: string) => boolean
  lstat: (path: string) => TerminalPathStatLike
}

export function isTerminalPathPresent(
  candidate: string,
  probe: TerminalPathProbe = { exists: existsSync, lstat: lstatSync }
): boolean {
  if (probe.exists(candidate)) return true
  try {
    const stat = probe.lstat(candidate)
    return stat.isFile() || stat.isSymbolicLink()
  } catch {
    return false
  }
}

export interface WtAttachablePidResolverInput {
  launchMarker: string
  terminalPid: number
  launchedAt: number
  timeoutMs: number
}

export class ExternalTerminalLauncher {
  private readonly auditFile: string
  private readonly processEnv: NodeJS.ProcessEnv
  private readonly now: () => number
  private readonly spawner: NonNullable<ExternalTerminalLauncherOptions['spawner']>
  private readonly wtPidResolver: NonNullable<ExternalTerminalLauncherOptions['wtPidResolver']>
  private readonly fileExists: (path: string) => boolean
  private readonly pathDirs: () => string[]
  private readonly platform: NodeJS.Platform

  constructor(options: ExternalTerminalLauncherOptions) {
    this.auditFile = join(options.auditDir, 'terminal-launch.ndjson')
    this.processEnv = options.processEnv ?? process.env
    this.now = options.now ?? (() => Date.now())
    this.fileExists = options.fileExists ?? isTerminalPathPresent
    this.pathDirs = options.pathDirs ?? (() => (this.processEnv.PATH ?? '').split(delimiter).filter(Boolean))
    this.platform = options.platform ?? process.platform
    this.spawner = options.spawner ?? this.defaultSpawner.bind(this)
    this.wtPidResolver = options.wtPidResolver ?? this.defaultWtPidResolver.bind(this)
  }

  detectTerminals(): TerminalDetectResult {
    const terminals: TerminalInfo[] = []
    let defaultKind: TerminalKind | undefined
    for (const kind of TERMINAL_PROBE_ORDER) {
      const resolvedPath = this.resolveTerminalPath(kind)
      const available = resolvedPath !== null
      const isDefault = available && defaultKind === undefined
      if (isDefault) defaultKind = kind
      terminals.push(terminalInfoSchema.parse({
        kind,
        path: resolvedPath ?? TERMINAL_EXECUTABLE[kind],
        available,
        isDefault
      }))
    }
    return terminalDetectResultSchema.parse({
      terminals,
      defaultKind,
      detectedAt: this.now()
    })
  }

  async launch(rawSpec: unknown): Promise<LaunchResult> {
    let spec: LaunchSpec
    try {
      spec = launchSpecSchema.parse(rawSpec)
    } catch (error) {
      return launchResultSchema.parse({
        ok: false,
        error: error instanceof Error ? error.message : 'invalid launch spec',
        errorKind: 'unknown'
      })
    }

    // argv-safety backstop (03-spec §5.1 / 05-spec §5.4): spec.args is UNTRUSTED free-text (profile/tab
    // base args + user extraArgs). Validate the FULL list — shell metacharacters AND danger flags are
    // rejected here, so a danger flag smuggled in via extraArgs (or a raw renderer terminal:launch call)
    // never reaches a spawned process. Danger flags may ONLY arrive via spec.trustedDangerArgs, which the
    // double-gated trusted path (resolveDangerArgs / ProfileService.buildLaunchPlan) populates and which is
    // appended AFTER this validation. The renderer-facing IPC handler strips trustedDangerArgs so it is
    // server-only. trustedDangerArgs must themselves be recognised danger flags (defence in depth).
    const verdict = validateUntrustedArgs(spec.args)
    if (!verdict.ok) {
      this.appendAudit({ spec, pid: null, ok: false, rejected: verdict.rejected, reason: verdict.reason })
      return launchResultSchema.parse({
        ok: false,
        error: `E_ARG_REJECTED:${verdict.reason}:${verdict.rejected ?? ''}`,
        errorKind: 'arg-rejected'
      })
    }
    // trustedDangerArgs: each must be a real danger flag (never a smuggled metacharacter arg). A
    // non-danger / metacharacter token here is rejected (the trusted channel is danger-flags-only).
    const smuggled = spec.trustedDangerArgs.find(arg => !isDangerFlag(arg) || hasShellMetacharacter(arg))
    if (smuggled !== undefined) {
      this.appendAudit({ spec, pid: null, ok: false, rejected: smuggled, reason: 'danger-flag' })
      return launchResultSchema.parse({
        ok: false,
        error: `E_ARG_REJECTED:trusted-danger-not-a-danger-flag:${smuggled}`,
        errorKind: 'arg-rejected'
      })
    }
    // bin/cwd safety backstop (03-spec §5.1): spec.bin and spec.cwd are renderer-controlled and flow
    // into the SAME shell-hosted string as args (the cmd /K composite or the PowerShell -Command string),
    // so they must be vetted with the same rigor. The launchSpecSchema types them as bare strings with no
    // metacharacter rejection; without this gate a token like bin = `x" & calc & "` or cwd = `x" & calc & "`
    // would close the quote and run an arbitrary command separator -> command injection AND danger-flag
    // double-gate bypass (a smuggled --dangerously-* riding in via bin reaches the composite unvalidated).
    // bin is passed as one quoted argv[0], so it rejects BOTH the shell-control set AND the path-breaking
    // set (which adds the quote/apostrophe that cmd/PowerShell use to break out — e.g.
    // bin = `claude" --dangerously-skip-permissions "` carries no &/;/| but the quote alone defeats the
    // gate). Windows path separators, drive ':' and spaces remain valid argv content. cwd is a Windows
    // path, so backslash/':'/spaces are allowed but the cmd/PowerShell-breaking set (incl. quotes) is
    // rejected. Either rejection appends an audit line and
    // never spawns.
    if (hasShellMetacharacter(spec.bin) || hasPathBreakingMetacharacter(spec.bin) || isDangerFlag(spec.bin)) {
      this.appendAudit({ spec, pid: null, ok: false, rejected: spec.bin, reason: 'shell-metacharacter' })
      return launchResultSchema.parse({
        ok: false,
        error: `E_ARG_REJECTED:bin:${spec.bin}`,
        errorKind: 'arg-rejected'
      })
    }
    if (hasPathBreakingMetacharacter(spec.cwd) || isDangerFlag(spec.cwd)) {
      this.appendAudit({ spec, pid: null, ok: false, rejected: spec.cwd, reason: 'shell-metacharacter' })
      return launchResultSchema.parse({
        ok: false,
        error: `E_ARG_REJECTED:cwd:${spec.cwd}`,
        errorKind: 'arg-rejected'
      })
    }

    // Final argv = validated untrusted args + appended trusted danger flags.
    const finalArgs = [...spec.args, ...spec.trustedDangerArgs]

    const terminalPath = this.resolveTerminalPath(spec.terminalKind)
    if (!terminalPath) {
      this.appendAudit({ spec, pid: null, ok: false, reason: 'terminal-not-found' })
      return launchResultSchema.parse({
        ok: false,
        error: `E_TERMINAL_NOT_FOUND:${spec.terminalKind}`,
        errorKind: 'terminal-not-found'
      })
    }

    const launchMarker = spec.terminalKind === 'wt' ? spec.id : undefined
    const plan = buildTerminalCommand({
      terminalKind: spec.terminalKind,
      terminalPath,
      bin: this.resolveLaunchBin(spec.bin),
      args: finalArgs,
      cwd: spec.cwd,
      title: spec.title,
      launchMarker,
      shellPath: spec.terminalKind === 'wt'
        ? this.resolveTerminalPath('cmd') ?? 'cmd.exe'
        : this.resolveTerminalPath('powershell') ?? 'powershell.exe'
    })
    const env = buildLaunchEnv(this.processEnv, spec.env)

    try {
      const launchedAt = this.now()
      const { pid } = await this.spawner(plan.command, plan.args, {
        cwd: spec.cwd,
        env,
        creationFlags: CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP,
        windowsVerbatimArguments: plan.windowsVerbatimArguments === true
      })
      const attachablePid = await this.resolveAttachablePid(spec, pid, launchMarker, launchedAt)
      this.appendAudit({
        spec,
        pid,
        terminalPid: pid,
        attachablePid: attachablePid ?? null,
        ok: true,
        finalArgs
      })
      return launchResultSchema.parse({
        ok: true,
        pid: attachablePid,
        terminalPid: pid ?? undefined
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.appendAudit({ spec, pid: null, ok: false, reason: 'spawn-failed' })
      return launchResultSchema.parse({
        ok: false,
        error: `E_SPAWN_FAILED:${message}`,
        errorKind: 'spawn-failed'
      })
    }
  }

  async openWorkdir(cwd: string): Promise<{ ok: boolean; error?: string }> {
    if (typeof cwd !== 'string' || cwd.length === 0) {
      return { ok: false, error: 'E_VALIDATION:cwd required' }
    }
    const error = await shell.openPath(cwd)
    return error ? { ok: false, error } : { ok: true }
  }

  private resolveTerminalPath(kind: TerminalKind): string | null {
    const executable = TERMINAL_EXECUTABLE[kind]
    // 1. PATH lookup.
    for (const dir of this.pathDirs()) {
      const candidate = join(dir, executable)
      if (this.fileExists(candidate)) return candidate
    }
    // 2. Well-known WindowsApps / System32 locations.
    for (const candidate of this.wellKnownCandidates(kind)) {
      if (this.fileExists(candidate)) return candidate
    }
    return null
  }

  private resolveLaunchBin(bin: string): string {
    if (this.platform !== 'win32' || /[\\/]/.test(bin) || extname(bin).length > 0) return bin

    const extensions = (this.processEnv.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
      .split(';')
      .map(extension => extension.trim())
      .filter(Boolean)
      .map(extension => extension.startsWith('.') ? extension : `.${extension}`)

    for (const dir of this.pathDirs()) {
      for (const extension of extensions) {
        const candidate = join(dir, `${bin}${extension}`)
        if (this.fileExists(candidate)) return candidate
      }
    }
    return bin
  }

  private wellKnownCandidates(kind: TerminalKind): string[] {
    const localAppData = this.processEnv.LOCALAPPDATA
    const systemRoot = this.processEnv.SystemRoot ?? this.processEnv.windir
    const programFiles = this.processEnv.ProgramFiles
    const candidates: (string | null)[] = []
    if (kind === 'wt' && localAppData) {
      candidates.push(join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe'))
    }
    if (kind === 'pwsh' && programFiles) {
      candidates.push(join(programFiles, 'PowerShell', '7', 'pwsh.exe'))
    }
    if ((kind === 'powershell' || kind === 'conhost' || kind === 'cmd') && systemRoot) {
      const subdir = kind === 'powershell'
        ? join('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : join('System32', TERMINAL_EXECUTABLE[kind])
      candidates.push(join(systemRoot, subdir))
    }
    return candidates.filter((value): value is string => typeof value === 'string')
  }

  private appendAudit(input: {
    spec: LaunchSpec
    pid: number | null
    terminalPid?: number | null
    attachablePid?: number | null
    ok: boolean
    rejected?: string
    reason?: string
    finalArgs?: string[]
  }): void {
    const line = {
      event: 'terminal_launch',
      toolType: input.spec.toolType,
      profileId: input.spec.audit.profileId ?? null,
      tabId: input.spec.audit.tabId ?? null,
      terminalKind: input.spec.terminalKind,
      cwd: input.spec.cwd,
      // flags reflect what actually ran: validated untrusted args + appended trusted danger flags.
      flags: input.finalArgs ?? input.spec.args,
      // Backward-compatible raw spawn pid. New consumers must prefer attachablePid for ConsoleBridge.
      pid: input.pid,
      terminalPid: input.terminalPid ?? input.pid,
      attachablePid: input.attachablePid ?? null,
      ok: input.ok,
      rejected: input.rejected ?? null,
      reason: input.reason ?? null,
      confirmedBy: input.spec.audit.confirmedBy,
      ts: this.now()
    }
    try {
      mkdirSync(dirname(this.auditFile), { recursive: true })
      appendFileSync(this.auditFile, `${JSON.stringify(line)}\n`, 'utf8')
    } catch {
      // Audit write must never break a launch (compatibility-first).
    }
  }

  private async resolveAttachablePid(
    spec: LaunchSpec,
    terminalPid: number | null,
    launchMarker: string | undefined,
    launchedAt: number
  ): Promise<number | undefined> {
    if (!terminalPid) return undefined
    if (isDirectAttachableTerminalKind(spec.terminalKind)) return terminalPid
    if (spec.terminalKind !== 'wt' || !launchMarker) return undefined
    try {
      const resolved = await this.wtPidResolver({
        launchMarker,
        terminalPid,
        launchedAt,
        timeoutMs: WT_ATTACHABLE_PID_RESOLVE_TIMEOUT_MS
      })
      return typeof resolved === 'number' && Number.isInteger(resolved) && resolved > 0 ? resolved : undefined
    } catch {
      // Never substitute the wt.exe wrapper pid. Resolver failures keep the launch usable but non-attachable.
      return undefined
    }
  }

  private async defaultWtPidResolver(input: WtAttachablePidResolverInput): Promise<number | null> {
    if (process.platform !== 'win32') return null
    const script = buildWtPidResolverScript(input)

    const stdout = await new Promise<string>((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        timeout: Math.max(1000, Math.trunc(input.timeoutMs) + 1000),
        windowsHide: true
      }, (error, output) => {
        if (error) {
          reject(error)
          return
        }
        resolve(String(output))
      })
    })
    return parseWtResolverPid(stdout)
  }

  private async defaultSpawner(
    command: string,
    args: string[],
    options: { cwd: string; env: Record<string, string>; creationFlags: number; windowsVerbatimArguments: boolean }
  ): Promise<{ pid: number | null }> {
    // Honour the requested CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP intent: Node cannot pass raw Win32
    // dwCreationFlags, so we map them onto the {detached, windowsHide} spawn options that express the same
    // behaviour on win32 (see resolveWin32SpawnOptions + the flag mapping comment above). The flags are NOT
    // discarded — they drive the spawn so the launched terminal owns an attachable console for ConsoleBridge.
    const { detached, windowsHide } = resolveWin32SpawnOptions(options.creationFlags, process.platform)
    return new Promise<{ pid: number | null }>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        detached,
        stdio: 'ignore',
        windowsHide,
        ...(process.platform === 'win32' ? { windowsVerbatimArguments: options.windowsVerbatimArguments } : {})
      })
      child.once('error', reject)
      child.once('spawn', () => {
        const pid = child.pid ?? null
        child.unref()
        resolve({ pid })
      })
    })
  }
}

function escapePowerShellSingleQuotedString(value: string): string {
  return value.replace(/'/g, "''")
}

export function buildWtPidResolverScript(input: WtAttachablePidResolverInput): string {
  const escapedMarker = escapePowerShellSingleQuotedString(input.launchMarker)
  const timeoutMs = Math.max(500, Math.trunc(input.timeoutMs))
  const launchedAt = Math.max(0, Math.trunc(input.launchedAt))
  const terminalPid = Math.max(0, Math.trunc(input.terminalPid))
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$marker = '${escapedMarker}'`,
    `$wrapperPid = [Int64]${terminalPid}`,
    `$earliestUtc = [DateTimeOffset]::FromUnixTimeMilliseconds([Int64]${launchedAt}).UtcDateTime.AddMilliseconds(-2000)`,
    `$deadline = [DateTime]::UtcNow.AddMilliseconds(${timeoutMs})`,
    '$match = $null',
    'while ([DateTime]::UtcNow -lt $deadline -and -not $match) {',
    "  $candidates = @(Get-CimInstance -Query \"SELECT ProcessId, ParentProcessId, Name, CreationDate, CommandLine FROM Win32_Process WHERE Name = 'cmd.exe'\" |",
    '    Where-Object {',
    '      $createdUtc = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime() } else { $null }',
    '      $_.ProcessId -ne $wrapperPid -and',
    '        $_.Name -ieq "cmd.exe" -and',
    '        $null -ne $_.CommandLine -and',
    '        $_.CommandLine -like "*$marker*" -and',
    '        $null -ne $createdUtc -and',
    '        $createdUtc -ge $earliestUtc',
    '    } |',
    '    Sort-Object CreationDate -Descending |',
    '    Select-Object -First 2 ProcessId,ParentProcessId,Name,CommandLine,@{N="CreationDateUtc";E={ if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { "" } }})',
    '  if ($candidates.Count -eq 1) { $match = $candidates[0] }',
    '  elseif ($candidates.Count -gt 1) { break }',
    '  else { Start-Sleep -Milliseconds 150 }',
    '}',
    'if ($match) { $match | ConvertTo-Json -Compress }'
  ].join('\n')
}

export function parseWtResolverPid(stdout: string): number | null {
  const trimmed = stdout.trim()
  if (!trimmed || trimmed === 'null') return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const row = Array.isArray(parsed) ? (parsed.length === 1 ? parsed[0] : null) : parsed
    if (typeof row !== 'object' || row === null) return null
    const pid = Number((row as Record<string, unknown>).ProcessId)
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}
