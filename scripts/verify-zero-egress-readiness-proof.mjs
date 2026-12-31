import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const PREFLIGHT_TIMEOUT_MS = 30_000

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
const reportDir = join(rootDir, 'artifacts', 'zero-egress-readiness')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-zero-egress-readiness.json`)
const childReportPath = join(dirname(reportPath), 'zero-egress-preflight-child.json')
const scriptPath = join(rootDir, 'scripts', 'verify-zero-egress-capture.mjs')

const startedAt = Date.now()
const result = spawnSync(process.execPath, [scriptPath, '--preflight', '--report', childReportPath], {
  cwd: rootDir,
  env: {
    ...process.env,
    DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: ''
  },
  encoding: 'utf8',
  timeout: PREFLIGHT_TIMEOUT_MS,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
})

const stdout = outputExcerpt(result.stdout)
const stderr = outputExcerpt(result.stderr)
let childReport = null
let childReportReadError = null
if (existsSync(childReportPath)) {
  try {
    childReport = readJson(childReportPath)
  } catch (error) {
    childReportReadError = error instanceof Error ? error.message : String(error)
  }
} else {
  childReportReadError = 'artifact-not-written'
}

const ready = childReport?.ready === true
const blocked = childReport?.blocked === true
const assertions = {
  preflightDidNotTimeOut: result.error?.code !== 'ETIMEDOUT',
  preflightExitedWithKnownStatus: result.status === 0 || result.status === 2,
  childReportWritten: childReportReadError === null,
  childSchemaValid: childReport?.schemaVersion === 'devhub-zero-egress-preflight-v1',
  childProofKindValid: childReport?.proofKind === 'zero-egress-capture-preflight',
  readyStatusMatchesExit: ready ? result.status === 0 : result.status === 2,
  blockedStatusMatchesReadiness: ready ? blocked === false : blocked === true,
  administratorStateRecorded: typeof childReport?.preflight?.administrator?.isAdministrator === 'boolean',
  pktmonStateRecorded: typeof childReport?.preflight?.pktmonAvailable === 'boolean'
}

const report = {
  schemaVersion: 'devhub-zero-egress-readiness-proof-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'zero-egress-readiness-proof',
  allPassed: Object.values(assertions).every(Boolean),
  durationMs: Date.now() - startedAt,
  environmentReadyForCapture: ready,
  captureGatePassed: null,
  child: {
    script: relative(rootDir, scriptPath),
    reportPath: relative(rootDir, childReportPath),
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === 'ETIMEDOUT',
    error: result.error
      ? {
          code: result.error.code ?? null,
          message: result.error.message
        }
      : null,
    timeoutMs: PREFLIGHT_TIMEOUT_MS,
    stdout,
    stderr,
    report: childReport
      ? {
          schemaVersion: childReport.schemaVersion,
          proofKind: childReport.proofKind,
          allPassed: childReport.allPassed === true,
          passed: childReport.passed === true,
          blocked,
          ready,
          windows: childReport.preflight?.windows === true,
          pktmonAvailable: childReport.preflight?.pktmonAvailable === true,
          administrator: childReport.preflight?.administrator ?? null
        }
      : null,
    reportReadError: childReportReadError
  },
  assertions,
  limitations: [
    'This proof records zero-egress capture readiness only and intentionally does not start pnpm dev.',
    'A non-Administrator preflight is a truthful blocked state, not a zero-telemetry pass.',
    'ASSERT_NO_TELEMETRY still requires the 60-second authoritative Security/WFP EventData-attributed non-loopback capture with positive and negative controls and verified audit-policy restoration from an Administrator shell.'
  ]
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

if (!report.allPassed) {
  console.error(`[DevHub][ZeroEgressReadiness] Proof failed: ${reportPath}`)
  console.error(JSON.stringify(assertions, null, 2))
  process.exit(1)
}

console.log(`[DevHub][ZeroEgressReadiness] Proof complete: ${reportPath}`)
