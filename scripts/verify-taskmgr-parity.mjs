import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const PROOF_TIMEOUT_MS = 120_000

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

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'taskmgr-parity')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-taskmgr-parity.json`)

const vitestEntry = join(rootDir, 'node_modules', 'vitest', 'vitest.mjs')
if (!existsSync(vitestEntry)) {
  console.error(`[DevHub][TaskmgrParity] Missing local Vitest entry: ${vitestEntry}`)
  process.exit(1)
}

const vitestArgs = [
  vitestEntry,
  'run',
  'src/main/services/monitor/SystemMonitorTaskmgrParityProof.test.ts',
  '--pool=forks',
  '--maxWorkers=1'
]

const result = spawnSync(process.execPath, vitestArgs, {
  cwd: rootDir,
  env: {
    ...process.env,
    DEVHUB_TASKMGR_PARITY_PROOF: '1',
    DEVHUB_TASKMGR_PARITY_REPORT: reportPath
  },
  stdio: 'inherit',
  timeout: PROOF_TIMEOUT_MS,
  windowsHide: true
})

if (result.error) {
  console.error(`[DevHub][TaskmgrParity] Failed to run vitest proof: ${result.error.message}`)
  process.exit(1)
}

if (result.status !== 0) {
  console.error(`[DevHub][TaskmgrParity] Proof test failed with exit code ${result.status ?? 'unknown'}`)
  process.exit(result.status ?? 1)
}

if (!existsSync(reportPath)) {
  console.error(`[DevHub][TaskmgrParity] Proof did not write report: ${reportPath}`)
  process.exit(1)
}

const report = readJson(reportPath)
if (report?.allPassed !== true) {
  console.error(`[DevHub][TaskmgrParity] Proof report is not passing: ${reportPath}`)
  process.exit(1)
}

console.log(`[DevHub][TaskmgrParity] Proof complete: ${reportPath}`)
