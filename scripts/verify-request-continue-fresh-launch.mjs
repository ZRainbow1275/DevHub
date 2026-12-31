import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const LIVE_PROOF_TIMEOUT_MS = 120_000

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const normalized = argv[0] === '--' ? argv.slice(1) : argv
  const reportIndex = normalized.indexOf('--report')
  const reportPath = reportIndex >= 0 && normalized[reportIndex + 1] && !normalized[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), normalized[reportIndex + 1])
    : null
  return {
    openTerminalOk: normalized.includes('--open-terminal-ok'),
    reportPath
  }
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

const args = parseArguments(process.argv.slice(2))
if (!args.openTerminalOk && process.env.DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH !== '1') {
  console.error([
    '[DevHub][RequestContinueFreshLaunch] Refusing to open a visible Windows Terminal without explicit consent.',
    'This proof launches a real wt.exe tab and injects text into a controlled cmd.exe shell.',
    'Rerun with: pnpm verify:request-continue-fresh-launch -- --open-terminal-ok'
  ].join('\n'))
  process.exit(2)
}

const reportDir = join(rootDir, 'artifacts', 'request-continue-fresh-launch')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-request-continue-fresh-launch.json`)
const vitestEntry = join(rootDir, 'node_modules', 'vitest', 'vitest.mjs')
if (!existsSync(vitestEntry)) {
  console.error(`[DevHub][RequestContinueFreshLaunch] Missing local Vitest entry: ${vitestEntry}`)
  process.exit(1)
}

const vitestArgs = [
  vitestEntry,
  'run',
  'src/main/services/detection/RequestContinueFreshLaunch.console-bridge-bench.test.ts',
  '--pool=forks',
  '--maxWorkers=1'
]

const result = spawnSync(process.execPath, vitestArgs, {
  cwd: rootDir,
  env: {
    ...process.env,
    DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '1',
    DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_BENCH: '1',
    DEVHUB_REQUEST_CONTINUE_FRESH_LAUNCH_REPORT: reportPath
  },
  stdio: 'inherit',
  timeout: LIVE_PROOF_TIMEOUT_MS,
  windowsHide: true
})

if (result.error) {
  console.error(`[DevHub][RequestContinueFreshLaunch] Failed to run live proof: ${result.error.message}`)
  process.exit(1)
}

if (result.status !== 0) {
  console.error(`[DevHub][RequestContinueFreshLaunch] Live proof failed with exit code ${result.status ?? 'unknown'}`)
  process.exit(result.status ?? 1)
}

if (!existsSync(reportPath)) {
  console.error(`[DevHub][RequestContinueFreshLaunch] Live proof did not write report: ${reportPath}`)
  process.exit(1)
}

const report = readJson(reportPath)
if (report?.allPassed !== true) {
  console.error(`[DevHub][RequestContinueFreshLaunch] Live proof report is not passing: ${reportPath}`)
  process.exit(1)
}

console.log(`[DevHub][RequestContinueFreshLaunch] Live proof complete: ${reportPath}`)
