import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const artifactRoot = resolve(rootDir, 'artifacts', 'r9-wt-conpty-cross-version-matrix')
const HOST_SCHEMA_VERSION = 'devhub-r9-wt-console-bridge-host-v1'
const MATRIX_SCHEMA_VERSION = 'devhub-r9-wt-conpty-cross-version-matrix-v1'
const HOST_COMMAND = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1'
const BUILD_COMMAND = 'pnpm build:r9-wt-conpty-matrix -- --host <host-report-1.json> --host <host-report-2.json> --report <matrix-report.json>'
const SHA256_RE = /^[a-f0-9]{64}$/u

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isIsoTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function unique(values) {
  return [...new Set(values)]
}

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/gu, '-')
}

function relativeRepoPath(filePath) {
  const relativePath = relative(rootDir, filePath)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`host report must be inside the DevHub repository: ${filePath}`)
  }
  return relativePath.replace(/\\/gu, '/')
}

function hostReportErrors(report) {
  const errors = []
  const host = isRecord(report?.host) ? report.host : null
  const windowsTerminal = isRecord(report?.windowsTerminal) ? report.windowsTerminal : null
  const conpty = isRecord(report?.conpty) ? report.conpty : null
  const launch = isRecord(report?.launch) ? report.launch : null
  const readWrite = isRecord(report?.readWrite) ? report.readWrite : null
  const cleanup = isRecord(report?.cleanup) ? report.cleanup : null

  if (
    report?.schemaVersion !== HOST_SCHEMA_VERSION ||
    report?.proofKind !== 'r9-wt-console-bridge-host' ||
    report?.gateId !== 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION' ||
    report?.ownerActionId !== 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX' ||
    report?.command !== HOST_COMMAND ||
    !isIsoTimestamp(report?.capturedAt)
  ) {
    errors.push('host report identity or command is invalid')
  }
  if (
    host?.platform !== 'win32' ||
    !SHA256_RE.test(host?.stableHostReference ?? '') ||
    !isNonEmptyString(host?.windowsBuild) ||
    !isNonEmptyString(windowsTerminal?.version)
  ) {
    errors.push('host report must identify a real win32 host, Windows build, and Windows Terminal version')
  }
  if (
    conpty?.apiAvailable !== true ||
    launch?.attachablePidResolved !== true ||
    launch?.terminalPidDistinctFromAttachablePid !== true ||
    !isPositiveInteger(launch?.terminalPid) ||
    !isPositiveInteger(launch?.attachablePid) ||
    launch?.terminalPid === launch?.attachablePid
  ) {
    errors.push('host report must prove ConPTY availability and distinct terminal/attachable pids')
  }
  if (
    readWrite?.readyTokenObserved !== true ||
    readWrite?.injectedTokenObserved !== true ||
    readWrite?.passed !== true ||
    !isNonEmptyString(readWrite?.readyToken) ||
    !isNonEmptyString(readWrite?.injectedToken) ||
    !isPositiveInteger(readWrite?.charsWritten)
  ) {
    errors.push('host report must prove real console read and inject token round trips')
  }
  if (
    cleanup?.shellExitRequested !== true ||
    cleanup?.markedShellCleanupCompleted !== true ||
    cleanup?.terminalProcessCleanupCompleted !== true ||
    cleanup?.passed !== true
  ) {
    errors.push('host report cleanup must pass')
  }
  if (
    report?.outcome !== 'qualifies-for-matrix-row' ||
    report?.hostProofPassed !== true ||
    report?.productGateClosed !== false ||
    report?.readyToClaimR9Complete !== false ||
    report?.error !== null
  ) {
    errors.push('host report must be a passing non-closure matrix row')
  }
  return errors
}

function matrixRow(entry) {
  const { report, sourcePath, sourceSha256, sourceSizeBytes } = entry
  return {
    sourceReportPath: relativeRepoPath(sourcePath),
    sourceReportSha256: sourceSha256,
    sourceReportSizeBytes: sourceSizeBytes,
    capturedAt: report.capturedAt,
    stableHostReference: report.host.stableHostReference,
    platform: report.host.platform,
    windowsBuild: report.host.windowsBuild,
    windowsVersion: report.host.windowsVersion,
    windowsTerminalVersion: report.windowsTerminal.version,
    conptyApiAvailable: report.conpty.apiAvailable,
    terminalPid: report.launch.terminalPid,
    attachablePid: report.launch.attachablePid,
    attachablePidResolved: report.launch.attachablePidResolved,
    terminalPidDistinctFromAttachablePid: report.launch.terminalPidDistinctFromAttachablePid,
    readyToken: report.readWrite.readyToken,
    injectedToken: report.readWrite.injectedToken,
    readyTokenObserved: report.readWrite.readyTokenObserved,
    injectedTokenObserved: report.readWrite.injectedTokenObserved,
    charsWritten: report.readWrite.charsWritten,
    conptyReadWritePassed: report.readWrite.passed,
    cleanupPassed: report.cleanup.passed,
    passed: report.hostProofPassed
  }
}

function buildMatrixReport(entries, generatedAt = new Date().toISOString()) {
  const rows = entries.map(matrixRow)
  const hosts = unique(rows.map(row => row.stableHostReference))
  const windowsBuilds = unique(rows.map(row => row.windowsBuild))
  const windowsTerminalVersions = unique(rows.map(row => row.windowsTerminalVersion))

  if (hosts.length < 2) throw new Error('matrix requires at least two distinct stable host references')
  if (windowsBuilds.length < 2) throw new Error('matrix requires at least two distinct Windows builds')
  if (windowsTerminalVersions.length < 2) throw new Error('matrix requires at least two distinct Windows Terminal versions')

  return {
    schemaVersion: MATRIX_SCHEMA_VERSION,
    proofKind: 'r9-wt-conpty-cross-version-matrix',
    generatedAt,
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    hostCommand: HOST_COMMAND,
    buildCommand: BUILD_COMMAND,
    sourceHostReports: entries.map(entry => ({
      path: relativeRepoPath(entry.sourcePath),
      sha256: entry.sourceSha256,
      sizeBytes: entry.sourceSizeBytes,
      capturedAt: entry.report.capturedAt,
      stableHostReference: entry.report.host.stableHostReference
    })),
    matrix: {
      rows,
      hosts,
      windowsBuilds,
      windowsTerminalVersions,
      conptyApiAvailable: rows.every(row => row.conptyApiAvailable),
      attachablePidResolved: rows.every(row => row.attachablePidResolved),
      terminalPidDistinctFromAttachablePid: rows.every(row => row.terminalPidDistinctFromAttachablePid),
      conptyReadWritePassed: rows.every(row => row.conptyReadWritePassed),
      passed: rows.every(row => row.passed && row.cleanupPassed)
    },
    productGateClosed: false,
    readyToClaimR9Complete: false,
    independentClosureReviewRequired: true,
    limitations: [
      'This matrix is owner-evidence input and does not close the product gate by itself.',
      'Every row must come from the exact opt-in live host command on a distinct real Windows host.',
      'Strict owner-evidence intake and an independent closure-review decision are still required.'
    ]
  }
}

function hostFixture(stableHostReference, windowsBuild, windowsTerminalVersion) {
  return {
    schemaVersion: HOST_SCHEMA_VERSION,
    proofKind: 'r9-wt-console-bridge-host',
    capturedAt: '2026-06-08T00:00:00.000Z',
    gateId: 'WINDOWS_TERMINAL_CONPTY_CROSS_VERSION',
    ownerActionId: 'R9-ACTION-WT-CONPTY-CROSS-VERSION-MATRIX',
    command: HOST_COMMAND,
    reportPath: 'artifacts/r9-wt-console-bridge-host/self-test.json',
    host: {
      platform: 'win32',
      arch: 'x64',
      windowsBuild,
      windowsVersion: `Windows ${windowsBuild}`,
      nodeVersion: process.version,
      stableHostReference
    },
    windowsTerminal: { version: windowsTerminalVersion, versionOutput: `Windows Terminal ${windowsTerminalVersion}` },
    conpty: { apiAvailable: true },
    launch: {
      terminalPid: 100,
      attachablePid: 200,
      attachablePidResolved: true,
      terminalPidDistinctFromAttachablePid: true
    },
    readWrite: {
      readyToken: 'DEVHUB_WT_READY_SELFTEST',
      injectedToken: 'DEVHUB_WT_INJECT_SELFTEST',
      readyTokenObserved: true,
      injectedTokenObserved: true,
      charsWritten: 31,
      passed: true
    },
    cleanup: {
      shellExitRequested: true,
      markedShellCleanupCompleted: true,
      terminalProcessCleanupCompleted: true,
      passed: true
    },
    outcome: 'qualifies-for-matrix-row',
    hostProofPassed: true,
    productGateClosed: false,
    readyToClaimR9Complete: false,
    error: null
  }
}

function runSelfTest() {
  const reports = [
    hostFixture('a'.repeat(64), '10.0.19045', '1.18.0.0'),
    hostFixture('b'.repeat(64), '10.0.26100', '1.22.0.0')
  ]
  reports.forEach(report => assert.deepEqual(hostReportErrors(report), []))
  const entries = reports.map((report, index) => ({
    report,
    sourcePath: resolve(rootDir, 'artifacts', 'r9-wt-console-bridge-host', `self-test-${index + 1}.json`),
    sourceSha256: String(index + 1).repeat(64),
    sourceSizeBytes: 1_000 + index
  }))
  const matrix = buildMatrixReport(entries, '2026-06-08T00:01:00.000Z')
  assert.equal(matrix.matrix.passed, true)
  assert.equal(matrix.matrix.rows.length, 2)
  assert.equal(matrix.matrix.windowsBuilds.length, 2)
  assert.equal(matrix.matrix.windowsTerminalVersions.length, 2)
  const corrupted = structuredClone(reports[0])
  corrupted.launch.attachablePid = corrupted.launch.terminalPid
  corrupted.launch.terminalPidDistinctFromAttachablePid = false
  assert(hostReportErrors(corrupted).some(error => error.includes('distinct terminal/attachable pids')))
  assert.throws(() => buildMatrixReport([entries[0], { ...entries[1], report: reports[0] }]), /distinct stable host references/u)
  process.stdout.write(`${JSON.stringify({ allPassed: true, caseCount: 6, failedCaseCount: 0 }, null, 2)}\n`)
}

function parseArgs(argv) {
  const hostPaths = []
  let reportPath = null
  let selfTest = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      continue
    } else if (arg === '--host' && argv[index + 1]) {
      hostPaths.push(resolve(process.cwd(), argv[index + 1]))
      index += 1
    } else if (arg === '--report' && argv[index + 1]) {
      reportPath = resolve(process.cwd(), argv[index + 1])
      index += 1
    } else if (arg === '--self-test') {
      selfTest = true
    } else {
      throw new Error(`unknown or incomplete argument: ${arg}`)
    }
  }
  return { hostPaths, reportPath, selfTest }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.selfTest) {
    runSelfTest()
    return
  }
  if (args.hostPaths.length < 2) throw new Error('provide at least two --host report paths')

  const entries = args.hostPaths.map(sourcePath => {
    const report = JSON.parse(readFileSync(sourcePath, 'utf8'))
    const errors = hostReportErrors(report)
    if (errors.length > 0) throw new Error(`${relativeRepoPath(sourcePath)}: ${errors.join('; ')}`)
    const stat = statSync(sourcePath)
    return {
      report,
      sourcePath,
      sourceSha256: sha256File(sourcePath),
      sourceSizeBytes: stat.size
    }
  })
  const outputPath = args.reportPath ?? resolve(artifactRoot, `${timestampForFile()}-r9-wt-conpty-cross-version-matrix.json`)
  const outputRelative = relative(artifactRoot, outputPath)
  if (!outputRelative || outputRelative.startsWith('..') || isAbsolute(outputRelative) || !outputRelative.endsWith('.json')) {
    throw new Error('--report must resolve to a JSON file under artifacts/r9-wt-conpty-cross-version-matrix')
  }
  const report = buildMatrixReport(entries)
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  process.stdout.write(`${JSON.stringify({ allPassed: true, reportPath: relativeRepoPath(outputPath), rowCount: report.matrix.rows.length }, null, 2)}\n`)
}

main()
