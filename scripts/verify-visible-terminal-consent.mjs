import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')

const CONSENT_ENV = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH'
const BENCH_ENVS = [
  'DEVHUB_WT_CONSOLE_BRIDGE_BENCH',
  'DEVHUB_REAL_CLI_READ_TAIL_BENCH',
  'DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH',
  'DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_BENCH'
]
const LIVE_EVIDENCE_BENCH_FILE = 'src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts'
const REAL_CLI_READINESS_FILE = 'scripts/verify-r9-real-cli-readiness.mjs'
const BENCH_FILES = [
  'src/main/services/detection/RequestContinueFreshLaunch.console-bridge-bench.test.ts',
  'src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts',
  LIVE_EVIDENCE_BENCH_FILE
]
const EXPECTED_SKIPPED_TESTS = 7
const PROOF_TIMEOUT_MS = 60_000
const liveEvidenceBenchSource = readFileSync(join(rootDir, LIVE_EVIDENCE_BENCH_FILE), 'utf8')
const realCliReadinessSource = readFileSync(join(rootDir, REAL_CLI_READINESS_FILE), 'utf8')

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  return { reportPath }
}

function outputExcerpt(value) {
  const escapeChar = String.fromCharCode(27)
  return String(value ?? '').replace(new RegExp(`${escapeChar}\\[[0-9;]*m`, 'g'), '').slice(-4000)
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'visible-terminal-consent')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-visible-terminal-consent.json`)

const vitestEntry = join(rootDir, 'node_modules', 'vitest', 'vitest.mjs')
if (!existsSync(vitestEntry)) {
  console.error(`[DevHub][VisibleTerminalConsent] Missing local Vitest entry: ${vitestEntry}`)
  process.exit(1)
}

const env = {
  ...process.env,
  CI: '1',
  NO_COLOR: '1'
}
for (const name of BENCH_ENVS) env[name] = '1'
delete env[CONSENT_ENV]

const vitestArgs = [
  vitestEntry,
  'run',
  ...BENCH_FILES,
  '--pool=forks',
  '--maxWorkers=1'
]
const result = spawnSync(process.execPath, vitestArgs, {
  cwd: rootDir,
  env,
  encoding: 'utf8',
  timeout: PROOF_TIMEOUT_MS,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
})

const stdout = outputExcerpt(result.stdout)
const stderr = outputExcerpt(result.stderr)
const combined = `${stdout}\n${stderr}`
const skippedFiles = Number(combined.match(/Test Files\s+(\d+)\s+skipped/)?.[1] ?? 0)
const skippedTests = Number(combined.match(/Tests\s+(\d+)\s+skipped/)?.[1] ?? 0)
const passedTests = Number(combined.match(/Tests\s+(\d+)\s+passed/)?.[1] ?? 0)
const failedFiles = Number(combined.match(/Test Files\s+(\d+)\s+failed/)?.[1] ?? 0)
const failedTests = Number(combined.match(/Tests\s+(\d+)\s+failed/)?.[1] ?? 0)

const assertions = {
  commonConsentUnset: env[CONSENT_ENV] === undefined,
  featureBenchEnvsSet: BENCH_ENVS.every(name => env[name] === '1'),
  liveCliCommandResolutionPortable:
    ['DEVHUB_CLAUDE_BIN', 'DEVHUB_GEMINI_BIN', 'DEVHUB_CODEX_BIN', 'DEVHUB_ANTIGRAVITY_BIN', 'DEVHUB_ANTIGRAVITY_ROOT']
      .every(name => liveEvidenceBenchSource.includes(name) && realCliReadinessSource.includes(name)) &&
    liveEvidenceBenchSource.includes('bin: CLAUDE_BIN') &&
    liveEvidenceBenchSource.includes('bin: GEMINI_BIN') &&
    liveEvidenceBenchSource.includes('bin: CODEX_BIN') &&
    liveEvidenceBenchSource.includes('bin: ANTIGRAVITY_BIN') &&
    realCliReadinessSource.includes('if (envCommand) {') &&
    realCliReadinessSource.includes('source: `env:${envCommandName}`') &&
    realCliReadinessSource.includes("source: 'env:DEVHUB_ANTIGRAVITY_ROOT/bin/agy'") &&
    realCliReadinessSource
      .slice(
        realCliReadinessSource.indexOf('if (envCommand) {'),
        realCliReadinessSource.indexOf("if (tool.id === 'antigravity')")
      )
      .includes('return descriptors') &&
    realCliReadinessSource
      .slice(
        realCliReadinessSource.indexOf("if (tool.id === 'antigravity')"),
        realCliReadinessSource.indexOf('for (const lookup of lookups)')
      )
      .includes('return descriptors') &&
    realCliReadinessSource.includes('for (const lookup of lookups)') &&
    realCliReadinessSource.includes('for (const foundPath of lookup.paths)') &&
    !`${liveEvidenceBenchSource}\n${realCliReadinessSource}`.includes('C:/Users/HP') &&
    !`${liveEvidenceBenchSource}\n${realCliReadinessSource}`.includes("?? 'D:/Antigravity'") &&
    !realCliReadinessSource.includes('@google/gemini-cli') &&
    !realCliReadinessSource.includes('@openai/codex') &&
    !realCliReadinessSource.includes('APPDATA npm shim') &&
    !realCliReadinessSource.includes("aliases: ['antigravity', 'agy']") &&
    !realCliReadinessSource.includes('add(claudeResolve.descriptor)'),
  vitestExitZero: result.status === 0,
  allBenchFilesSkipped: skippedFiles === BENCH_FILES.length,
  allBenchTestsSkipped: skippedTests === EXPECTED_SKIPPED_TESTS,
  noBenchTestsPassed: passedTests === 0,
  noFailures: failedFiles === 0 && failedTests === 0,
  proofDidNotTimeOut: result.error?.code !== 'ETIMEDOUT'
}

const report = {
  schemaVersion: 'devhub-visible-terminal-consent-proof-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'no-visible-terminal-consent-gate-proof',
  allPassed: Object.values(assertions).every(Boolean),
  consentEnv: {
    name: CONSENT_ENV,
    present: env[CONSENT_ENV] !== undefined
  },
  featureBenchEnvs: BENCH_ENVS,
  benchFiles: BENCH_FILES,
  vitest: {
    status: result.status,
    signal: result.signal,
    skippedFiles,
    skippedTests,
    passedTests,
    failedFiles,
    failedTests,
    timedOut: result.error?.code === 'ETIMEDOUT',
    error: result.error
      ? {
          code: result.error.code ?? null,
          message: result.error.message
        }
      : null,
    timeoutMs: PROOF_TIMEOUT_MS,
    stdout,
    stderr
  },
  assertions,
  limitations: [
    'This proof intentionally does not set DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH and must not open Windows Terminal.',
    'This proof verifies all known feature-gated cases across the three visible-terminal live bench files, including the R9 AI live evidence collector; it does not replace opt-in physical ConsoleBridge proofs.',
    'Future live bench files that open a visible terminal must be added to this proof.'
  ]
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

const written = readJson(reportPath)
if (written?.allPassed !== true) {
  console.error(`[DevHub][VisibleTerminalConsent] Proof failed: ${reportPath}`)
  console.error(JSON.stringify(written?.assertions ?? {}, null, 2))
  process.exit(1)
}

console.log(`[DevHub][VisibleTerminalConsent] Proof complete: ${reportPath}`)
