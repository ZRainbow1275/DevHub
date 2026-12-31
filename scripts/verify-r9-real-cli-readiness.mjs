import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const artifactsDir = join(rootDir, 'artifacts')
const DEFAULT_TIMEOUT_MS = 15_000
const MAX_OUTPUT_BYTES = 64 * 1024

const TOOL_DEFS = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    aliases: ['claude'],
    expectedVersion: /\d+\.\d+\.\d+(?:\s+\(Claude Code\))?/i,
    credentialSignals: [
      { kind: 'env', name: 'ANTHROPIC_API_KEY' },
      { kind: 'env', name: 'CLAUDE_API_KEY' },
      { kind: 'env', name: 'CLAUDE_CONFIG_DIR' },
      { kind: 'dir', name: 'user-claude-dir', path: join(process.env.USERPROFILE ?? '', '.claude') }
    ]
  },
  {
    id: 'gemini',
    displayName: 'Gemini CLI',
    aliases: ['gemini'],
    expectedVersion: /\d+\.\d+\.\d+/,
    credentialSignals: [
      { kind: 'env', name: 'GEMINI_API_KEY' },
      { kind: 'env', name: 'GOOGLE_API_KEY' },
      { kind: 'env', name: 'GOOGLE_APPLICATION_CREDENTIALS' },
      { kind: 'dir', name: 'user-gemini-dir', path: join(process.env.USERPROFILE ?? '', '.gemini') }
    ]
  },
  {
    id: 'codex',
    displayName: 'Codex CLI',
    aliases: ['codex'],
    expectedVersion: /(?:codex-cli\s+)?\d+\.\d+\.\d+/i,
    credentialSignals: [
      { kind: 'env', name: 'OPENAI_API_KEY' },
      { kind: 'env', name: 'CODEX_HOME' },
      { kind: 'dir', name: 'user-codex-dir', path: join(process.env.USERPROFILE ?? '', '.codex') }
    ]
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity CLI',
    aliases: ['agy'],
    expectedVersion: /\d+\.\d+\.\d+/,
    credentialSignals: [
      { kind: 'env', name: 'GEMINI_API_KEY' },
      { kind: 'env', name: 'GOOGLE_API_KEY' },
      { kind: 'env', name: 'GOOGLE_APPLICATION_CREDENTIALS' },
      { kind: 'dir', name: 'user-antigravity-cli-dir', path: join(process.env.USERPROFILE ?? '', '.gemini', 'antigravity-cli') },
      { kind: 'dir', name: 'user-antigravity-dir', path: join(process.env.USERPROFILE ?? '', '.antigravity') },
      { kind: 'dir', name: 'roaming-antigravity-dir', path: join(process.env.APPDATA ?? '', 'Antigravity') },
      { kind: 'dir', name: 'antigravity-root', path: process.env.DEVHUB_ANTIGRAVITY_ROOT?.trim() }
    ]
  }
]

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  const timeoutIndex = argv.indexOf('--timeout-ms')
  const timeoutRaw = timeoutIndex >= 0 && argv[timeoutIndex + 1] && !argv[timeoutIndex + 1].startsWith('--')
    ? argv[timeoutIndex + 1]
    : String(DEFAULT_TIMEOUT_MS)
  const timeoutMs = Number(timeoutRaw)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 2_000 || timeoutMs > 60_000) {
    throw new Error('--timeout-ms must be an integer between 2000 and 60000')
  }
  return { reportPath, timeoutMs }
}

function redact(value) {
  return String(value)
    .replace(/(sk-ant-api03-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*API[_-]?KEY["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*TOKEN["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*SECRET["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*PASSWORD["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
}

function outputExcerpt(value) {
  const escapeChar = String.fromCharCode(27)
  return redact(String(value ?? '')
    .replace(new RegExp(`${escapeChar}\\[[0-9;]*m`, 'g'), '')
    .slice(-8000))
}

function commandBasename(value) {
  return String(value ?? '').split(/[\\/]/).at(-1) ?? String(value ?? '')
}

function pathExists(filePath) {
  return Boolean(filePath) && existsSync(filePath)
}

function runBounded(command, args, options = {}) {
  const startedAt = Date.now()
  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: {
      ...process.env,
      NO_COLOR: '1',
      CI: '1',
      DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: ''
    },
    encoding: 'utf8',
    shell: options.shell === true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs,
    windowsHide: true,
    maxBuffer: MAX_OUTPUT_BYTES
  })
  return {
    commandBasename: commandBasename(command),
    argBasenames: args.map(item => commandBasename(item)),
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    durationMs: Date.now() - startedAt,
    stdout: outputExcerpt(result.stdout),
    stderr: outputExcerpt(result.stderr),
    error: result.error ? {
      code: result.error.code ?? null,
      message: result.error.message
    } : null
  }
}

function quoteCmdArg(value) {
  return `"${String(value).replace(/"/g, '""')}"`
}

function runDescriptor(descriptor, trailingArgs, timeoutMs) {
  const args = [...(descriptor.prefixArgs ?? []), ...trailingArgs]
  if (descriptor.useShell === true && process.platform === 'win32') {
    const commandLine = [descriptor.command, ...args].map(quoteCmdArg).join(' ')
    return runBounded(commandLine, [], {
      shell: true,
      timeoutMs
    })
  }

  return runBounded(descriptor.command, args, {
    shell: descriptor.useShell,
    timeoutMs
  })
}

function runPathLookup(alias, timeoutMs) {
  const command = process.platform === 'win32' ? 'where.exe' : 'which'
  const result = runBounded(command, [alias], { timeoutMs: Math.min(timeoutMs, 5_000) })
  const combined = `${result.stdout}\n${result.stderr}`
  const paths = result.status === 0
    ? result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    : []
  return {
    alias,
    command,
    ok: result.status === 0 && paths.length > 0,
    paths,
    status: result.status,
    timedOut: result.timedOut,
    stdout: outputExcerpt(combined)
  }
}

function parseResolveOutput(stdout) {
  const marker = '{\n  "command"'
  const markerIndex = stdout.lastIndexOf(marker)
  if (markerIndex >= 0) return JSON.parse(stdout.slice(markerIndex))
  const fallbackIndex = stdout.lastIndexOf('{')
  if (fallbackIndex >= 0) return JSON.parse(stdout.slice(fallbackIndex))
  throw new Error('resolve-only output did not contain a JSON descriptor')
}

function resolveClaudeDescriptor(timeoutMs) {
  const scriptPath = join(rootDir, 'scripts', 'run-p4-ai-accuracy-acceptance.mjs')
  const result = runBounded(process.execPath, [scriptPath, '--resolve-only'], { timeoutMs: Math.min(timeoutMs, 20_000) })
  let descriptor = null
  let parseError = null
  if (result.status === 0) {
    try {
      descriptor = parseResolveOutput(result.stdout)
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error)
    }
  }
  return {
    ok: result.status === 0 && descriptor !== null && parseError === null,
    script: relative(rootDir, scriptPath).replace(/\\/g, '/'),
    status: result.status,
    timedOut: result.timedOut,
    descriptor,
    parseError,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: result.durationMs
  }
}

function commandDescriptorsForTool(tool, lookups) {
  const descriptors = []
  const seen = new Set()

  function add(descriptor) {
    if (!descriptor?.command) return
    const key = JSON.stringify({
      command: descriptor.command,
      prefixArgs: descriptor.prefixArgs ?? [],
      useShell: descriptor.useShell === true
    }).toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    descriptors.push({
      command: descriptor.command,
      prefixArgs: descriptor.prefixArgs ?? [],
      useShell: descriptor.useShell === true,
      source: descriptor.source
    })
  }

  const envCommandName = {
    claude: 'DEVHUB_CLAUDE_BIN',
    gemini: 'DEVHUB_GEMINI_BIN',
    codex: 'DEVHUB_CODEX_BIN',
    antigravity: 'DEVHUB_ANTIGRAVITY_BIN'
  }[tool.id]
  const envCommand = process.env[envCommandName]?.trim()
  if (envCommand) {
    add({
      command: envCommand,
      prefixArgs: [],
      useShell: /\.(cmd|bat)$/i.test(envCommand),
      source: `env:${envCommandName}`
    })
    return descriptors
  }

  if (tool.id === 'antigravity') {
    const root = process.env.DEVHUB_ANTIGRAVITY_ROOT?.trim()
    if (root) {
      const command = join(root, 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy')
      if (pathExists(command)) add({ command, prefixArgs: [], useShell: false, source: 'env:DEVHUB_ANTIGRAVITY_ROOT/bin/agy' })
      return descriptors
    }
  }

  for (const lookup of lookups) {
    for (const foundPath of lookup.paths) {
      const useShell = /\.(cmd|bat)$/i.test(foundPath)
      add({
        command: foundPath,
        prefixArgs: [],
        useShell,
        source: `${lookup.command} ${lookup.alias}`
      })
    }
  }

  return descriptors
}

function runVersionProbe(tool, descriptors, timeoutMs) {
  const attempts = []
  for (const descriptor of descriptors) {
    const result = runDescriptor(descriptor, ['--version'], timeoutMs)
    const combined = `${result.stdout}\n${result.stderr}`
    const versionMatched = tool.expectedVersion.test(combined)
    const ok = result.status === 0 && versionMatched
    const attempt = {
      ok,
      source: descriptor.source ?? null,
      commandBasename: commandBasename(descriptor.command),
      prefixArgBasenames: (descriptor.prefixArgs ?? []).map(item => commandBasename(item)),
      useShell: descriptor.useShell === true,
      status: result.status,
      signal: result.signal,
      timedOut: result.timedOut,
      error: result.error,
      durationMs: result.durationMs,
      versionMatched,
      stdout: result.stdout,
      stderr: result.stderr
    }
    attempts.push(attempt)
    if (ok) return { ok: true, selected: attempt, attempts }
  }
  return { ok: false, selected: attempts.find(item => item.status === 0) ?? attempts[0] ?? null, attempts }
}

function credentialSummary(signals) {
  return signals.map(signal => {
    if (signal.kind === 'env') {
      return { kind: 'env', name: signal.name, present: typeof process.env[signal.name] === 'string' && process.env[signal.name] !== '' }
    }
    return { kind: 'dir', name: signal.name, present: pathExists(signal.path) }
  })
}

function latestJsonArtifact(category, predicate = () => true) {
  const dir = join(artifactsDir, category)
  if (!existsSync(dir)) return null
  const candidates = readdirSync(dir)
    .filter(fileName => fileName.endsWith('.json') && predicate(fileName))
    .map(fileName => {
      const filePath = join(dir, fileName)
      return { fileName, filePath, mtimeMs: statSync(filePath).mtimeMs }
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs)
  const candidate = candidates[0]
  if (!candidate) return null
  const json = JSON.parse(readFileSync(candidate.filePath, 'utf8'))
  return {
    path: relative(rootDir, candidate.filePath).replace(/\\/g, '/'),
    schemaVersion: json.schemaVersion ?? null,
    proofKind: json.proofKind ?? null,
    allPassed: json.allPassed === true,
    completionReady: json.completionReady ?? null,
    blocked: json.blocked ?? null,
    sha256: createHash('sha256').update(readFileSync(candidate.filePath)).digest('hex')
  }
}

function noSecretLikeOutput(toolReports) {
  const combined = JSON.stringify(toolReports)
  return !/(sk-ant-api03-|[A-Za-z0-9_]*API[_-]?KEY["'=:\s]+[A-Za-z0-9_-]{12}|[A-Za-z0-9_]*TOKEN["'=:\s]+[A-Za-z0-9_-]{12}|[A-Za-z0-9_]*SECRET["'=:\s]+[A-Za-z0-9_-]{12})/i.test(combined)
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'r9-real-cli-readiness')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-r9-real-cli-readiness.json`)
const startedAt = Date.now()
const claudeResolve = resolveClaudeDescriptor(args.timeoutMs)

const tools = TOOL_DEFS.map(tool => {
  const pathLookups = tool.aliases.map(alias => runPathLookup(alias, args.timeoutMs))
  const commandDescriptors = commandDescriptorsForTool(tool, pathLookups)
  const versionProbe = runVersionProbe(tool, commandDescriptors, args.timeoutMs)
  const credentials = credentialSummary(tool.credentialSignals)
  const credentialHintPresent = credentials.some(item => item.present)
  const blockers = []
  if (commandDescriptors.length === 0) blockers.push('command-not-resolved')
  if (!versionProbe.ok) blockers.push('version-probe-not-ready')
  blockers.push('auth-backed-live-output-not-proven')
  blockers.push('120s-visible-terminal-readtail-not-run')

  return {
    id: tool.id,
    displayName: tool.displayName,
    aliases: tool.aliases,
    installed: commandDescriptors.length > 0,
    versionReady: versionProbe.ok,
    credentialHintPresent,
    authBackedCompletionReady: false,
    commandCandidateCount: commandDescriptors.length,
    commandCandidates: commandDescriptors.map(item => ({
      source: item.source ?? null,
      commandBasename: commandBasename(item.command),
      prefixArgBasenames: (item.prefixArgs ?? []).map(arg => commandBasename(arg)),
      useShell: item.useShell === true
    })),
    pathLookups,
    versionProbe,
    credentialSignals: credentials,
    blockers
  }
})

const claudeCompletionArtifact = latestJsonArtifact('claude-completion-readiness', fileName =>
  fileName.includes('claude-completion-readiness') && !fileName.includes('fast-check'))

const allInstalled = tools.every(tool => tool.installed)
const allVersionReady = tools.every(tool => tool.versionReady)
const allAuthBackedCompletionReady = tools.every(tool => tool.authBackedCompletionReady)

  const assertions = {
  claudeResolverRecorded: typeof claudeResolve.ok === 'boolean',
  allToolProbesRecorded: tools.length === TOOL_DEFS.length && tools.every(tool => Array.isArray(tool.pathLookups) && tool.versionProbe),
  versionProbesHaveBoundedOutcomes: tools.every(tool =>
    tool.versionProbe.attempts.every(attempt =>
      attempt.timedOut === true ||
      typeof attempt.status === 'number' ||
      attempt.signal !== null ||
      attempt.error?.code ||
      attempt.error?.message)),
  noSecretLikeOutput: noSecretLikeOutput(tools),
  noAuthCompletionMisclassified: allAuthBackedCompletionReady === false,
  noVisibleTerminalRequired: true
}

const report = {
  schemaVersion: 'devhub-r9-real-cli-readiness-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'r9-real-cli-readiness',
  allPassed: Object.values(assertions).every(Boolean),
  durationMs: Date.now() - startedAt,
  timeoutMs: args.timeoutMs,
  allInstalled,
  allVersionReady,
  readyForLiveVersionMatrix: allInstalled && allVersionReady,
  readyForAuthBackedLiveMatrix: allInstalled && allVersionReady && allAuthBackedCompletionReady,
  allAuthBackedCompletionReady,
  tools,
  claudeResolve,
  supportingArtifacts: {
    claudeCompletionReadiness: claudeCompletionArtifact
  },
  assertions,
  noWindowSafety: {
    thisVerifierStartsElectron: false,
    thisVerifierStartsWindowsTerminal: false,
    thisVerifierRunsPnpmDev: false,
    thisVerifierRunsModelPrompt: false,
    thisVerifierRunsVisibleTerminalBench: false
  },
  limitations: [
    'This verifier performs bounded no-window command resolution and --version probes only.',
    'It does not launch Windows Terminal, does not run pnpm dev, and does not exercise ConsoleBridge read-tail.',
    'It does not run auth-backed model prompts for Gemini, Codex, or Antigravity, and it reads Claude completion readiness from the existing artifact.',
    'A passing report is readiness evidence for the later live matrix, not completion evidence for the 120-second or auth-backed content-progress gates.'
  ]
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

if (!report.allPassed) {
  console.error(`[DevHub][R9RealCliReadiness] Proof failed: ${reportPath}`)
  console.error(JSON.stringify(assertions, null, 2))
  process.exit(1)
}

console.log(`[DevHub][R9RealCliReadiness] Proof complete: ${reportPath}`)
console.log(JSON.stringify({
  allInstalled: report.allInstalled,
  allVersionReady: report.allVersionReady,
  readyForLiveVersionMatrix: report.readyForLiveVersionMatrix,
  readyForAuthBackedLiveMatrix: report.readyForAuthBackedLiveMatrix,
  tools: report.tools.map(tool => ({
    id: tool.id,
    installed: tool.installed,
    versionReady: tool.versionReady,
    credentialHintPresent: tool.credentialHintPresent,
    blockers: tool.blockers
  }))
}, null, 2))
