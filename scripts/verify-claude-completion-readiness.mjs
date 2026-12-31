import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_PRINT_DIAGNOSTIC_TIMEOUT_MS = 15_000
const DEFAULT_MAX_BUDGET_USD = '0.10'
const EXPECTED_TOKEN = 'DEVHUB_CLAUDE_DIRECT_OK'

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
  if (!Number.isInteger(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 300_000) {
    throw new Error('--timeout-ms must be an integer between 5000 and 300000')
  }
  const maxBudgetIndex = argv.indexOf('--max-budget-usd')
  const maxBudgetUsd = maxBudgetIndex >= 0 && argv[maxBudgetIndex + 1] && !argv[maxBudgetIndex + 1].startsWith('--')
    ? argv[maxBudgetIndex + 1]
    : DEFAULT_MAX_BUDGET_USD
  const printDiagnosticsTimeoutIndex = argv.indexOf('--print-diagnostics-timeout-ms')
  const printDiagnosticsTimeoutRaw = printDiagnosticsTimeoutIndex >= 0 &&
    argv[printDiagnosticsTimeoutIndex + 1] &&
    !argv[printDiagnosticsTimeoutIndex + 1].startsWith('--')
    ? argv[printDiagnosticsTimeoutIndex + 1]
    : String(DEFAULT_PRINT_DIAGNOSTIC_TIMEOUT_MS)
  const printDiagnosticsTimeoutMs = Number(printDiagnosticsTimeoutRaw)
  if (!Number.isInteger(printDiagnosticsTimeoutMs) || printDiagnosticsTimeoutMs < 5_000 || printDiagnosticsTimeoutMs > 60_000) {
    throw new Error('--print-diagnostics-timeout-ms must be an integer between 5000 and 60000')
  }
  const preflightOnly = argv.includes('--preflight-only')
  const includePrintDiagnostics = argv.includes('--include-print-diagnostics')
  if (preflightOnly && includePrintDiagnostics) {
    throw new Error('--preflight-only cannot be combined with --include-print-diagnostics')
  }
  return {
    includePrintDiagnostics,
    maxBudgetUsd,
    preflightOnly,
    printDiagnosticsTimeoutMs,
    reportPath,
    timeoutMs
  }
}

function outputExcerpt(value) {
  const escapeChar = String.fromCharCode(27)
  return redact(String(value ?? '').replace(new RegExp(`${escapeChar}\\[[0-9;]*m`, 'g'), '').slice(-8000))
}

function redact(value) {
  return String(value)
    .replace(/(sk-ant-api03-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*API[_-]?KEY["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*TOKEN["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
    .replace(/([A-Za-z0-9_]*SECRET["'=:\s]+)[^"',\s]+/gi, '$1<redacted>')
}

function hasSecretLikeOutput(value) {
  const withoutRedactionMarkers = String(value).replaceAll('<redacted>', '')
  return /(?:sk-ant-api03-[A-Za-z0-9_-]{12,}|(?:ANTHROPIC_API_KEY|CLAUDE_API_KEY|api[_-]?key|auth[_-]?token|authorization|bearer)["'=:\s]+[A-Za-z0-9_-]{12,})/i
    .test(withoutRedactionMarkers)
}

function writeJsonReport(reportPath, report) {
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

function parseResolveOutput(stdout) {
  const marker = '{\n  "command"'
  const markerIndex = stdout.lastIndexOf(marker)
  if (markerIndex >= 0) return JSON.parse(stdout.slice(markerIndex))
  const fallbackIndex = stdout.lastIndexOf('{')
  if (fallbackIndex >= 0) return JSON.parse(stdout.slice(fallbackIndex))
  throw new Error('resolve-only output did not contain a JSON descriptor')
}

function resolveClaudeCommand() {
  const scriptPath = join(rootDir, 'scripts', 'run-p4-ai-accuracy-acceptance.mjs')
  const startedAt = Date.now()
  const result = spawnSync(process.execPath, [scriptPath, '--resolve-only'], {
    cwd: rootDir,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000
  })
  const stdout = outputExcerpt(result.stdout)
  const stderr = outputExcerpt(result.stderr)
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
    durationMs: Date.now() - startedAt,
    script: relative(rootDir, scriptPath),
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    stdout,
    stderr,
    descriptor,
    parseError
  }
}

async function probeAnthropicEndpoint(timeoutMs) {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.min(timeoutMs, 20_000))
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'HEAD',
      signal: controller.signal
    })
    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      status: response.status,
      statusText: response.statusText,
      server: response.headers.get('server'),
      reachable: response.status > 0
    }
  } catch (error) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      reachable: false
    }
  } finally {
    clearTimeout(timeout)
  }
}

function runDirectClaudeSmoke(descriptor, options) {
  if (!descriptor?.command) {
    return {
      attempted: false,
      ok: false,
      reason: 'claude command was not resolved'
    }
  }

  const prompt = `Reply exactly ${EXPECTED_TOKEN}`
  const args = [
    ...(Array.isArray(descriptor.prefixArgs) ? descriptor.prefixArgs : []),
    '-p',
    '--max-budget-usd',
    options.maxBudgetUsd,
    '--output-format',
    'json',
    prompt
  ]
  const env = { ...process.env }
  delete env.SSL_CERT_FILE
  delete env.NODE_EXTRA_CA_CERTS
  env.NO_COLOR = '1'
  env.CI = '1'

  const startedAt = Date.now()
  const result = spawnSync(descriptor.command, args, {
    cwd: rootDir,
    env,
    encoding: 'utf8',
    shell: descriptor.useShell === true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs,
    windowsHide: true
  })
  const stdout = outputExcerpt(result.stdout)
  const stderr = outputExcerpt(result.stderr)
  const combined = `${stdout}\n${stderr}`
  const tokenObserved = combined.includes(EXPECTED_TOKEN)
  const timedOut = result.error?.code === 'ETIMEDOUT'
  return {
    attempted: true,
    ok: result.status === 0 && tokenObserved,
    durationMs: Date.now() - startedAt,
    status: result.status,
    signal: result.signal,
    timedOut,
    tokenObserved,
    expectedToken: EXPECTED_TOKEN,
    commandSource: descriptor.source ?? null,
    commandBasename: String(descriptor.command).split(/[\\/]/).at(-1) ?? descriptor.command,
    prefixArgBasenames: Array.isArray(descriptor.prefixArgs)
      ? descriptor.prefixArgs.map(item => String(item).split(/[\\/]/).at(-1) ?? item)
      : [],
    stdout,
    stderr,
    envOverrides: {
      SSL_CERT_FILE: 'unset-for-smoke',
      NODE_EXTRA_CA_CERTS: 'unset-for-smoke'
    }
  }
}

function runClaudeCliProbe(descriptor) {
  if (!descriptor?.command) {
    return {
      attempted: false,
      ok: false,
      reason: 'claude command was not resolved'
    }
  }

  const startedAt = Date.now()
  const result = spawnSync(descriptor.command, [
    ...(Array.isArray(descriptor.prefixArgs) ? descriptor.prefixArgs : []),
    '--help'
  ], {
    cwd: rootDir,
    env: { ...process.env, CI: '1', NO_COLOR: '1' },
    encoding: 'utf8',
    shell: descriptor.useShell === true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10_000,
    windowsHide: true
  })
  const rawCombined = `${String(result.stdout ?? '')}\n${String(result.stderr ?? '')}`
  const stdout = outputExcerpt(result.stdout)
  const stderr = outputExcerpt(result.stderr)
  const optionNeedles = ['--print', '--output-format', '--max-budget-usd', '--settings', '--permission-mode', '--allowedTools']
  const supportedOptions = Object.fromEntries(
    optionNeedles.map(needle => [needle, rawCombined.includes(needle)])
  )
  return {
    attempted: true,
    ok: result.status === 0 && Object.values(supportedOptions).every(Boolean),
    durationMs: Date.now() - startedAt,
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    supportedOptions,
    stdout,
    stderr
  }
}

function runPrintVariantDiagnostics(descriptor, options) {
  if (!options.includePrintDiagnostics) {
    return {
      attempted: false,
      reason: 'diagnostics not requested'
    }
  }
  if (!descriptor?.command) {
    return {
      attempted: false,
      reason: 'claude command was not resolved'
    }
  }

  const prompt = `Reply exactly ${EXPECTED_TOKEN}`
  const variants = [
    { id: 'print-plain', args: ['-p', prompt] },
    { id: 'print-json-no-budget', args: ['-p', '--output-format', 'json', prompt] },
    { id: 'print-text-budget', args: ['-p', '--max-budget-usd', options.maxBudgetUsd, prompt] },
    { id: 'print-json-budget', args: ['-p', '--max-budget-usd', options.maxBudgetUsd, '--output-format', 'json', prompt] }
  ]
  const env = { ...process.env }
  delete env.SSL_CERT_FILE
  delete env.NODE_EXTRA_CA_CERTS
  env.NO_COLOR = '1'
  env.CI = '1'

  const results = variants.map(variant => {
    const startedAt = Date.now()
    const result = spawnSync(descriptor.command, [
      ...(Array.isArray(descriptor.prefixArgs) ? descriptor.prefixArgs : []),
      ...variant.args
    ], {
      cwd: rootDir,
      env,
      encoding: 'utf8',
      shell: descriptor.useShell === true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: options.printDiagnosticsTimeoutMs,
      windowsHide: true
    })
    const stdout = outputExcerpt(result.stdout)
    const stderr = outputExcerpt(result.stderr)
    const combined = `${stdout}\n${stderr}`
    return {
      id: variant.id,
      durationMs: Date.now() - startedAt,
      status: result.status,
      signal: result.signal,
      timedOut: result.error?.code === 'ETIMEDOUT',
      tokenObserved: combined.includes(EXPECTED_TOKEN),
      stdout,
      stderr
    }
  })

  return {
    attempted: true,
    timeoutMs: options.printDiagnosticsTimeoutMs,
    results,
    summary: {
      variantCount: results.length,
      anyVariantOk: results.some(result => result.status === 0 && result.tokenObserved),
      anyTokenObserved: results.some(result => result.tokenObserved),
      allVariantsBounded: results.every(result =>
        result.timedOut === true || typeof result.status === 'number' || result.signal !== null
      ),
      allTimedOutWithoutOutput: results.every(result =>
        result.timedOut === true &&
        result.tokenObserved === false &&
        result.stdout === '' &&
        result.stderr === ''
      )
    }
  }
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'claude-completion-readiness')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-claude-completion-readiness.json`)
const startedAt = Date.now()
const resolveProbe = resolveClaudeCommand()
const endpointProbe = await probeAnthropicEndpoint(args.timeoutMs)
const cliProbe = runClaudeCliProbe(resolveProbe.descriptor)
const directSmoke = args.preflightOnly
  ? { attempted: false, ok: false, reason: 'preflight-only' }
  : runDirectClaudeSmoke(resolveProbe.descriptor, args)
const printDiagnostics = args.preflightOnly
  ? { attempted: false, reason: 'preflight-only' }
  : runPrintVariantDiagnostics(resolveProbe.descriptor, args)

const completionReady = resolveProbe.ok && endpointProbe.reachable === true && directSmoke.ok === true
const assertions = {
  resolveProbeRecorded: resolveProbe.status === 0 && Boolean(resolveProbe.descriptor?.command),
  endpointProbeRecorded: typeof endpointProbe.reachable === 'boolean',
  claudeCliProbeRecorded: cliProbe.attempted === true && cliProbe.timedOut !== true,
  claudeCliPrintOptionsSupported: cliProbe.ok === true,
  directSmokeRecorded: args.preflightOnly
    ? directSmoke.attempted === false && directSmoke.reason === 'preflight-only'
    : directSmoke.attempted === true,
  directSmokeHasBoundedOutcome: args.preflightOnly
    ? directSmoke.attempted === false
    : directSmoke.ok === true || directSmoke.timedOut === true || typeof directSmoke.status === 'number' || directSmoke.signal !== null,
  printDiagnosticsRecorded: args.preflightOnly
    ? printDiagnostics.attempted === false && printDiagnostics.reason === 'preflight-only'
    : printDiagnostics.attempted !== true || printDiagnostics.summary?.allVariantsBounded === true,
  noSecretLikeOutput: !hasSecretLikeOutput(`${directSmoke.stdout ?? ''}\n${directSmoke.stderr ?? ''}`)
}

const report = {
  schemaVersion: 'devhub-claude-completion-readiness-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'claude-completion-readiness',
  allPassed: Object.values(assertions).every(Boolean),
  completionReady,
  blocked: !completionReady,
  durationMs: Date.now() - startedAt,
  includePrintDiagnostics: args.includePrintDiagnostics,
  printDiagnosticsTimeoutMs: args.printDiagnosticsTimeoutMs,
  timeoutMs: args.timeoutMs,
  maxBudgetUsd: args.maxBudgetUsd,
  resolveProbe,
  endpointProbe,
  cliProbe,
  directSmoke,
  printDiagnostics,
  assertions,
  limitations: [
    args.preflightOnly
      ? 'Preflight-only mode resolves the Claude command, probes endpoint reachability, and checks local CLI options without invoking an auth-backed completion.'
      : 'This proof is a bounded direct readiness smoke and does not run the 30-minute P4.2-b acceptance bench.',
    args.preflightOnly
      ? 'Preflight-only success is operator readiness evidence only and cannot satisfy direct completion or P4.2-b acceptance.'
      : 'A failed or timed-out direct smoke is blocker evidence, not product pass evidence.',
    args.preflightOnly
      ? 'Use the separately authorized direct readiness command before the 30-minute oracle.'
      : 'Print diagnostics are optional and diagnose CLI argument support versus auth-backed completion health; they do not replace the 30-minute oracle.',
    'The full bench:p4.2-b:acceptance gate remains required after direct Claude CLI completion is healthy.'
  ]
}

writeJsonReport(reportPath, report)

if (!report.allPassed) {
  console.error(`[DevHub][ClaudeCompletionReadiness] Proof failed: ${reportPath}`)
  console.error(JSON.stringify(assertions, null, 2))
  process.exit(1)
}

console.log(`[DevHub][ClaudeCompletionReadiness] Proof complete: ${reportPath}`)
console.log(JSON.stringify({
  completionReady: report.completionReady,
  blocked: report.blocked,
  directSmoke: {
    ok: report.directSmoke.ok,
    status: report.directSmoke.status,
    timedOut: report.directSmoke.timedOut,
    tokenObserved: report.directSmoke.tokenObserved
  },
  endpoint: {
    reachable: report.endpointProbe.reachable,
    status: report.endpointProbe.status
  }
}, null, 2))
