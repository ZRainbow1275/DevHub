// source: 0602/03-spec §5.1 / research/05 — terminal command assembly + argv safety (pure, testable).
// Mirrors cc-launcher build_terminal_command + is_arg_safe. No spawning / no fs here.

import type { TerminalKind } from '@shared/schemas/external-terminal'

export interface TerminalCommandPlan {
  command: string
  args: string[]
  // cmd composites are already fully quoted for cmd.exe; Node must not apply C-runtime escaping again.
  windowsVerbatimArguments?: boolean
}

export interface ManagedTerminalCommandInput {
  bin: string
  args: string[]
  platform?: NodeJS.Platform
  comSpec?: string
}

export interface ManagedTerminalCommandPlan {
  command: string
  args: string[] | string
}

// Shell control metacharacters that must never appear in untrusted free-text argv. Backslash is a
// legitimate Windows path separator, not a cmd/PowerShell control character; every accepted arg is
// still quoted by buildTerminalCommand. Double quotes remain rejected before composite assembly.
const SHELL_METACHARACTERS = /[;&|<>`$(){}[\]!\n\r^"]/

// Danger flags that may ONLY arrive through the double-gated trusted path (spec.args), never from
// untrusted free-text. Matched case-insensitively against whole tokens.
const DANGER_FLAG_PATTERNS = [
  /^--dangerously/i,
  /^--yolo$/i,
  /^--full-auto$/i,
  /^--bypass-/i,
  /^--dangerously-bypass-/i
]

export function isDangerFlag(arg: string): boolean {
  return DANGER_FLAG_PATTERNS.some(pattern => pattern.test(arg.trim()))
}

// True when an arg contains a shell metacharacter (used to vet even the trusted danger channel).
export function hasShellMetacharacter(arg: string): boolean {
  return SHELL_METACHARACTERS.test(arg)
}

// cwd/path-breaking metacharacters. Used to vet the renderer-controlled cwd before it is interpolated into
// the cmd /K composite or PowerShell -Command string. Rejects ; & | < > ` $ ( ) { } [ ] ! ^ "
// and CR/LF, while still allowing Windows path backslashes, drive ':' and spaces (03-spec §5.1 backstop).
const PATH_BREAKING_METACHARACTERS = /[;&|<>`$(){}[\]!\n\r^"']/

// True when a Windows path (e.g. cwd) contains a metacharacter that would break out of the cmd composite
// or PowerShell -Command string. Backslash is intentionally allowed (legitimate path separator).
export function hasPathBreakingMetacharacter(value: string): boolean {
  return PATH_BREAKING_METACHARACTERS.test(value)
}

export interface ArgSafetyResult {
  ok: boolean
  rejected?: string
  reason?: 'shell-metacharacter' | 'danger-flag' | 'empty'
}

// Validate a single untrusted argument. Trusted danger flags arrive pre-validated in spec.args and
// are checked separately by the caller (they are allowed there, rejected here).
export function isArgSafe(arg: string): ArgSafetyResult {
  if (typeof arg !== 'string' || arg.length === 0) {
    return { ok: false, rejected: arg, reason: 'empty' }
  }
  if (SHELL_METACHARACTERS.test(arg)) {
    return { ok: false, rejected: arg, reason: 'shell-metacharacter' }
  }
  if (isDangerFlag(arg)) {
    return { ok: false, rejected: arg, reason: 'danger-flag' }
  }
  return { ok: true }
}

// Validate the full untrusted-args list; first failure wins.
export function validateUntrustedArgs(args: readonly string[]): ArgSafetyResult {
  for (const arg of args) {
    const verdict = isArgSafe(arg)
    if (!verdict.ok) return verdict
  }
  return { ok: true }
}

function escapeForPowerShellSingleQuote(value: string): string {
  return value.replace(/'/g, "''")
}

function escapeForDoubleQuote(value: string): string {
  // For wt/conhost argv we pass discrete tokens; double-quote escaping only used for the
  // PowerShell -Command and cmd /K composite strings.
  return value.replace(/"/g, '\\"')
}

// PowerShell argument quoting for `& '<bin>' <args>`: each arg single-quoted, embedded quotes doubled.
function powerShellArg(value: string): string {
  return `'${escapeForPowerShellSingleQuote(value)}'`
}

// cmd quoting for the composite /K string: double-quote each token, escape inner quotes.
function cmdArg(value: string): string {
  return `"${escapeForDoubleQuote(value)}"`
}

export interface BuildTerminalCommandInput {
  terminalKind: TerminalKind
  // Path to the terminal executable (resolved by detection).
  terminalPath: string
  // The AI-CLI executable to run.
  bin: string
  // Pre-assembled argv for the CLI (may include trusted danger flags).
  args: string[]
  cwd: string
  title?: string
  // Windows Terminal does not return the tab shell pid. When present, wt launches a stable cmd.exe
  // tab-shell carrying this marker in its command line so ExternalTerminalLauncher can resolve it via WMI.
  launchMarker?: string
  // For pwsh/powershell/conhost which shell binary to host (defaults to powershell.exe).
  shellPath?: string
}

// Assemble the spawn command + argv for a given terminal kind (spec §5.1).
export function buildTerminalCommand(input: BuildTerminalCommandInput): TerminalCommandPlan {
  const { terminalKind, terminalPath, bin, args, cwd, title } = input
  const shellPath = input.shellPath ?? 'powershell.exe'

  switch (terminalKind) {
    case 'wt': {
      // wt.exe new-tab --title "<title>" --startingDirectory "<cwd>" -- <bin> <args...>
      const wtArgs = ['new-tab']
      if (title) wtArgs.push('--title', title)
      if (input.launchMarker) {
        // wt.exe itself is only a wrapper. Launch a persistent cmd.exe tab-shell with a unique marker in
        // its command line; the resolver can then return cmd's attachable pid instead of the wrapper pid.
        const cmdPath = input.shellPath ?? 'cmd.exe'
        const composite = [
          `set ${cmdArg(`DEVHUB_LAUNCH_ID=${input.launchMarker}`)}`,
          `cd /D ${cmdArg(cwd)}`,
          `${cmdArg(bin)}${args.length > 0 ? ' ' + args.map(cmdArg).join(' ') : ''}`
        ].join(' && ')
        wtArgs.push('--startingDirectory', cwd, '--', cmdPath, '/K', composite)
        return { command: terminalPath, args: wtArgs }
      }
      wtArgs.push('--startingDirectory', cwd, '--', bin, ...args)
      return { command: terminalPath, args: wtArgs }
    }
    case 'pwsh':
    case 'powershell': {
      // <ps> -NoLogo -NoExit -Command "Set-Location -LiteralPath '<cwd>'; & '<bin>' <args>"
      const inner = [
        `Set-Location -LiteralPath ${powerShellArg(cwd)}`,
        `& ${powerShellArg(bin)}${args.length > 0 ? ' ' + args.map(powerShellArg).join(' ') : ''}`
      ].join('; ')
      return { command: terminalPath, args: ['-NoLogo', '-NoExit', '-Command', inner] }
    }
    case 'cmd': {
      // cmd.exe /K "cd /D "<cwd>" && "<bin>" <args>"
      const composite = `cd /D ${cmdArg(cwd)} && ${cmdArg(bin)}${args.length > 0 ? ' ' + args.map(cmdArg).join(' ') : ''}`
      return { command: terminalPath, args: ['/K', composite], windowsVerbatimArguments: true }
    }
    case 'conhost': {
      // conhost.exe <ps> -NoLogo -NoExit -Command "Set-Location ...; & '<bin>' <args>"
      const inner = [
        `Set-Location -LiteralPath ${powerShellArg(cwd)}`,
        `& ${powerShellArg(bin)}${args.length > 0 ? ' ' + args.map(powerShellArg).join(' ') : ''}`
      ].join('; ')
      return { command: terminalPath, args: [shellPath, '-NoLogo', '-NoExit', '-Command', inner] }
    }
    default: {
      const exhaustive: never = terminalKind
      throw new Error(`E_VALIDATION:unsupported terminal kind ${String(exhaustive)}`)
    }
  }
}

export function buildManagedTerminalCommand(input: ManagedTerminalCommandInput): ManagedTerminalCommandPlan {
  if ((input.platform ?? process.platform) !== 'win32') {
    return { command: input.bin, args: input.args }
  }
  const isSimpleCommand = /^[A-Za-z0-9._-]+$/.test(input.bin)
  const command = isSimpleCommand
    ? input.bin
    : /\.(?:bat|cmd)$/i.test(input.bin)
      ? `call ${cmdArg(input.bin)}`
      : cmdArg(input.bin)
  const composite = `${command}${input.args.length > 0 ? ' ' + input.args.map(cmdArg).join(' ') : ''}`
  return {
    command: input.comSpec ?? process.env.ComSpec ?? 'cmd.exe',
    // node-pty accepts a pre-escaped Windows command line. Passing this composite as argv[]
    // makes its C-runtime escaping literal inside cmd.exe (`\"codex\"`), so cmd cannot launch it.
    // A bare command name must remain unwrapped so cmd can invoke PATH-resolved .bat/.cmd shims
    // with a valid %~dp0; absolute executable/batch paths still need the outer cmd quote pair.
    args: `/D /S /K ${isSimpleCommand ? composite : `"${composite}"`}`
  }
}

// SAFE_ENV_KEYS — reused/extended from ProcessManager (spec §2). Launch env =
// {...filtered process.env, FORCE_COLOR:1, ...spec.env} (spec.env overrides).
export const SAFE_ENV_KEYS = [
  'PATH', 'PATHEXT', 'SystemRoot', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec',
  'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME',
  'JAVA_HOME', 'MAVEN_HOME', 'GRADLE_HOME',
  'CONDA_PREFIX', 'VIRTUAL_ENV',
  // Windows path/identity vars the launched CLIs commonly need.
  'USERNAME', 'USERDOMAIN', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'ProgramFiles', 'ProgramW6432', 'ProgramData', 'windir'
] as const

export function buildLaunchEnv(
  processEnv: NodeJS.ProcessEnv,
  specEnv: Record<string, string>
): Record<string, string> {
  const filtered: Record<string, string> = {}
  for (const key of SAFE_ENV_KEYS) {
    const value = processEnv[key]
    if (typeof value === 'string' && value.length > 0) filtered[key] = value
  }
  filtered.FORCE_COLOR = '1'
  // spec.env (profile injected env, e.g. CLAUDE_CONFIG_DIR) overrides the filtered base.
  for (const [key, value] of Object.entries(specEnv)) {
    filtered[key] = value
  }
  return filtered
}
