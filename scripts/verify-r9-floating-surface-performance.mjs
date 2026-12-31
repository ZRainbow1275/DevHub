/* global document, window */

import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const APP_MAIN = 'out/main/index.js'
const BUILD_ROOTS = ['out/main', 'out/preload', 'out/renderer']
const RUNNER_PATH = fileURLToPath(import.meta.url)
const SCHEMA_VERSION = 'devhub-r9-floating-surface-performance-v87'
const CONFIRMATORY_EXPERIMENT_ID = 'v87-deferred-renderer-destroy-20260813'
const CONFIRMATORY_DIAGNOSTIC_RUN_ID = `${CONFIRMATORY_EXPERIMENT_ID}-diagnostic`
const CLEANUP_SMOKE_RUN_ID = `${CONFIRMATORY_EXPERIMENT_ID}-cleanup-smoke`
const CANDIDATE_ONLY_SOAK_RUN_ID = `${CONFIRMATORY_EXPERIMENT_ID}-candidate-only-soak`
const FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID = `${CONFIRMATORY_EXPERIMENT_ID}-integration-smoke`
const FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL = 'finalization-response-loss-integration'
const FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT = 3
const FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS = 100
const FIXED_ATTEMPT_COUNT = 5
const EXPERIMENT_SCHEMA_VERSION = `${SCHEMA_VERSION}-experiment-v1`
const REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET = 3
const SOAK_MAIN_CONTEXT_RECOVERY_BUDGET = 6
const REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET = 3
const SOAK_BENCHMARK_WINDOW_CORRECTION_BUDGET = 6
const DEFAULT_SEED = 602082
const DEFAULT_SETTLE_MS = 800
const PRE_WORKLOAD_MIN_APP_AGE_MS = 60_000
const RESIZE_DRAG_STEPS = 72
const TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT = 5
const INDEPENDENT_ACTION_SAMPLE_COUNT = 20
const DEFAULT_SAMPLE_INTERVAL_MS = 1_000
const DEFAULT_RSS_WARMUP_SAMPLE_COUNT = 600
const DEFAULT_SAMPLE_COUNT = 300
const DEFAULT_INDEPENDENT_WINDOWS = 3
const MEMORY_SAMPLER_MODE = 'main-process-batched-compact-v9-renderer-birth-proof'
const MEMORY_SAMPLER_TRANSPORT_MODE = 'acknowledged-idempotent-drain-v6-renderer-birth-proof'
const FINALIZATION_RESPONSE_LOSS_TRANSPORT = 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
const MEMORY_SAMPLER_USED_TOKEN_LIMIT = 8
const RUNNER_HEARTBEAT_MODE = 'runner-fixed-deadline-v1'
const MAIN_PROCESS_GC_ENTRY_LIMIT = 4_096
const MEMORY_SAMPLER_DRAIN_INTERVAL_MS = 15_000
const SYSTEM_METRICS_SAMPLE_COUNT = 10
const SYSTEM_METRICS_SAMPLE_INTERVAL_MS = 500
const SYSTEM_METRICS_MAX_P95_MS = 500
const SAMPLE_LATE_TOLERANCE_MS = 100
const SAMPLE_LATE_HARD_LIMIT_MS = 500
const SAMPLE_LATE_OUTLIER_RATIO = 0.005
const SOAK_ACTION_LATE_TOLERANCE_MS = 1_000
const PROCESS_EXIT_TIMEOUT_MS = 15_000
const PROCESS_BIRTH_TOLERANCE_MS = 5
const WINDOWS_POWERSHELL_EXE = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)
const SOAK_WARMUP_MS = 10 * 60_000
const SOAK_MIXED_MS = 20 * 60_000
const SOAK_SAMPLE_INTERVAL_MS = 1_000
const SOAK_ACTION_INTERVAL_MS = 15_000
const SOAK_RECYCLE_EVERY = 4
const TOPOLOGY_CYCLE_RESOURCE_BASELINE_TIMEOUT_MS = 5_000
const TOPOLOGY_CYCLE_RESOURCE_STABLE_MS = 500
const SOAK_SMOKE_PROTOCOL = {
  warmupMs: 1_000,
  mixedMs: 7_000,
  sampleIntervalMs: 250,
  actionIntervalMs: 3_000,
  recycleEvery: 2,
}
const INDEPENDENT_WINDOW_TOOLS = ['codex', 'claude', 'gemini', 'cursor', 'copilot']
const SOURCE_ROOTS = ['src/main', 'src/preload', 'src/renderer', 'src/shared']
const SOURCE_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'electron.vite.config.ts',
  'tsconfig.json',
  'tsconfig.node.json',
]
const SCOPED_PATHS = [...SOURCE_FILES, ...SOURCE_ROOTS]
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const V87_FRESH_ROOT = 'C:/Users/HP/.codex/state/devhub-floating-surface/20260813T212000+0800-v87'
const V87_FRESH_ROOT_CONTRACTS = {
  baseline: {
    root: `${V87_FRESH_ROOT}/baseline`,
    head: '4f2797f9d1c6815ca9afd79b683c6d7d25464aca',
    source: {
      fileCount: 974,
      manifestSha256: '0ecfda6d40f80b2134dcf1103fb3676bccc473134f512b3f12a9436f625dfb80',
    },
    build: {
      fileCount: 191,
      manifestSha256: '601eb36874e10937b344600a092160330f55e828ce00facc9b558740ff27cbf9',
    },
    scopedDirty: {
      stagedSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      unstagedSha256: 'e44913b1c889d1a9fe53624ed26f88b6d36ff456d0d85f8085eed70d644d74ca',
      untrackedCount: 87,
      untrackedManifestSha256: '9cc64fcf77c552a4fb14cba7d1102bcfd84dce1fb1fa31df1433e958f4bfa30d',
    },
  },
  candidate: {
    root: `${V87_FRESH_ROOT}/candidate`,
    head: '4f2797f9d1c6815ca9afd79b683c6d7d25464aca',
    source: {
      fileCount: 977,
      manifestSha256: '4a15bf557f197ac1285be2011e849a938e3c453d1819bfaa697ed33a19c4c496',
    },
    build: {
      fileCount: 200,
      manifestSha256: 'd75dfef23892e33519a0bc5b649dfd679dd3af078d631f6b2865117fb1b282b0',
    },
    scopedDirty: {
      stagedSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      unstagedSha256: 'ae1c39b8e7ece2ec1e95069e4952e0e42f09f1b841f863e91339c141222624f6',
      untrackedCount: 90,
      untrackedManifestSha256: '1fb76faec287aa2230b8b2f740297db4ff2c2e9192e6f0f85463154ac7ffbd0f',
    },
  },
}

const TOPOLOGY_DETACH_BUTTON_SELECTOR = '[data-testid="topology-independent-window-button"]'
const TOPOLOGY_DETAIL_SURFACE_SELECTOR = '[data-testid="topology-detail-surface"]'
const TOPOLOGY_CONTENT_SELECTOR = '[data-testid="full-screen-topology-view"]'
const PANEL_POPOUT_ROOT_SELECTOR = '[data-r8c-panel-popout]'
const PANEL_POPOUT_CONTENT_SENTINEL_SELECTOR = '[data-testid="panel-popout-content-ready"]'
const MONITOR_POPOUT_ROOT_SELECTOR = '[data-r8c-monitor-popout="true"]'
const MONITOR_POPOUT_CONTENT_SENTINEL_SELECTOR = '[data-r8c-monitor-window="true"]'
const PERFORMANCE_COMPARISON_CHECK_IDS = [
  'discrete:local.openMs',
  'discrete:local.recallMs',
  'discrete:local.closeMs',
  'discrete:local.resizeToPaintP95Ms',
  'discrete:independent.openP95Ms',
  'discrete:independent.closeP95Ms',
  'discrete:independent.minimizeMs',
  'discrete:independent.restoreMs',
  'discrete:independent.resizeMs',
  'discrete:systemMetrics.sampleP95Ms',
  'system-metrics:p95-hard-limit',
  'system-metrics:p95-relative',
  'system-metrics:schema-and-honest-degradation',
  'system-metrics:no-window-or-renderer-topology-growth',
  'benchmark:main-window-stayed-interactive',
  'system-metrics:capability-retained:cpu',
  'system-metrics:capability-retained:disk',
  'system-metrics:capability-retained:network',
  'system-metrics:capability-retained:gpu',
  'system-metrics:capability-retained:gpuMetadata',
  'frame:p95',
  'frame:missed-ratio',
  'rss:median',
  'rss:p95',
  'rss:slope-ci95-upper',
  'resources:return-to-baseline',
  'interaction:no-new-over-100ms-long-task',
]

function hasExactPerformanceComparisonCheckIds(checks) {
  if (!Array.isArray(checks) || checks.length !== PERFORMANCE_COMPARISON_CHECK_IDS.length) return false
  const ids = checks.map(check => check?.id)
  return ids.every(id => typeof id === 'string')
    && new Set(ids).size === ids.length
    && PERFORMANCE_COMPARISON_CHECK_IDS.every(id => ids.includes(id))
}

export function buildRepresentativePerformanceComparisonReport() {
  return {
    schemaVersion: `${SCHEMA_VERSION}-comparison-v1`,
    complete: true,
    allPassed: true,
    checks: PERFORMANCE_COMPARISON_CHECK_IDS.map(id => ({ id, passed: true })),
  }
}

function parseArgs(argv) {
  const result = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) continue
    const [rawKey, inline] = token.slice(2).split('=', 2)
    if (inline !== undefined) {
      result[rawKey] = inline
      continue
    }
    const next = argv[index + 1]
    if (next && !next.startsWith('--')) {
      result[rawKey] = next
      index += 1
    } else {
      result[rawKey] = true
    }
  }
  return result
}

function finalizationResponseLossSmokeRequested(argv) {
  const flag = '--finalization-response-loss-smoke'
  const requested = argv.includes(flag)
  if (requested && (argv.length !== 1 || argv[0] !== flag)) {
    throw new Error(`${flag} is a fixed one-shot command and accepts no other flags`)
  }
  return requested
}

function repositoryEvidenceRequest(argv) {
  const flag = '--repository-evidence'
  const requested = argv.includes(flag)
  if (!requested) return null
  if (argv.length !== 7
    || argv[0] !== flag
    || argv[1] !== '--root'
    || argv[3] !== '--role'
    || argv[5] !== '--expected-runner-sha') {
    throw new Error(`${flag} requires exactly --root <repository-path> --role <baseline|candidate> --expected-runner-sha <sha256>`)
  }
  const root = String(argv[2] ?? '').trim()
  if (!root || root.startsWith('--')) throw new Error(`${flag} requires a non-empty repository path`)
  const role = String(argv[4] ?? '')
  if (!Object.hasOwn(V87_FRESH_ROOT_CONTRACTS, role)) throw new Error(`${flag} requires role baseline or candidate`)
  const expectedRunnerSha256 = String(argv[6] ?? '')
  if (!/^[0-9a-f]{64}$/u.test(expectedRunnerSha256)) throw new Error(`${flag} requires a lowercase SHA-256 runner identity`)
  return { root: resolve(root), role, expectedRunnerSha256 }
}

function fixedPositiveInteger(value, expected, flag) {
  if (value === undefined) return expected
  const parsed = Number.parseInt(String(value), 10)
  if (!Number.isSafeInteger(parsed) || parsed !== expected) throw new Error(`${flag} is frozen at ${expected}`)
  return parsed
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function benchmarkTitlePrefix(runId, nonce = randomUUID()) {
  return `FLOATING-SURFACE-${sha256(runId).slice(0, 16)}-${nonce}-`
}

function errorRecord(error) {
  const value = error instanceof Error ? error : new Error(String(error))
  return {
    name: value.name,
    message: value.message,
    stack: typeof value.stack === 'string' ? value.stack.split(/\r?\n/u).slice(0, 12).join('\n') : null,
  }
}

function removeRunDirectory(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
}

function writeImmutableJson(path, report) {
  const output = { ...report, reportSha256Basis: 'all fields except reportSha256' }
  output.reportSha256 = sha256(JSON.stringify(output))
  mkdirSync(dirname(path), { recursive: true })
  const descriptor = openSync(path, 'wx')
  try {
    writeFileSync(descriptor, `${JSON.stringify(output, null, 2)}\n`, 'utf8')
  } finally {
    closeSync(descriptor)
  }
  return output
}

function fileManifest(root, baseRoot = process.cwd()) {
  const absoluteRoot = resolve(baseRoot, root)
  const files = []
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = join(directory, name)
      const stats = statSync(absolutePath)
      if (stats.isDirectory()) {
        visit(absolutePath)
        continue
      }
      if (!stats.isFile()) continue
      const path = absolutePath.slice(absoluteRoot.length + 1).replaceAll('\\', '/')
      const bytes = readFileSync(absolutePath)
      files.push({ path, size: bytes.length, sha256: sha256(bytes) })
    }
  }
  visit(absoluteRoot)
  return {
    root,
    fileCount: files.length,
    files,
    manifestSha256: sha256(JSON.stringify(files)),
  }
}

function runtimeBuildManifest(baseRoot = process.cwd()) {
  const roots = BUILD_ROOTS.map(root => fileManifest(root, baseRoot))
  return {
    roots,
    fileCount: roots.reduce((sum, root) => sum + root.fileCount, 0),
    manifestSha256: sha256(JSON.stringify(roots.map(root => ({
      root: root.root,
      fileCount: root.fileCount,
      manifestSha256: root.manifestSha256,
    })))),
  }
}

function sourceManifest(baseRoot = process.cwd()) {
  const roots = SOURCE_ROOTS.map(root => fileManifest(root, baseRoot))
  const files = SOURCE_FILES.map((path) => {
    const bytes = readFileSync(resolve(baseRoot, path))
    return { path, size: bytes.length, sha256: sha256(bytes) }
  })
  return {
    roots,
    files,
    fileCount: files.length + roots.reduce((sum, root) => sum + root.fileCount, 0),
    manifestSha256: sha256(JSON.stringify({
      roots: roots.map(root => ({ root: root.root, fileCount: root.fileCount, manifestSha256: root.manifestSha256 })),
      files,
    })),
  }
}

function runnerEvidence() {
  const bytes = readFileSync(RUNNER_PATH)
  return { schemaVersion: SCHEMA_VERSION, size: bytes.length, sha256: sha256(bytes) }
}

function fixedWorkloadContract() {
  return {
    seed: DEFAULT_SEED,
    independentWindowCount: DEFAULT_INDEPENDENT_WINDOWS,
    rssWarmupSampleCount: DEFAULT_RSS_WARMUP_SAMPLE_COUNT,
    sampleCount: DEFAULT_SAMPLE_COUNT,
    sampleIntervalMs: DEFAULT_SAMPLE_INTERVAL_MS,
    memorySamplerMode: MEMORY_SAMPLER_MODE,
    memorySamplerTransportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
    runnerHeartbeatMode: RUNNER_HEARTBEAT_MODE,
    mainProcessGcEntryLimit: MAIN_PROCESS_GC_ENTRY_LIMIT,
    memorySamplerDrainIntervalMs: MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
    memorySamplerUsedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
    sampleLateToleranceMs: SAMPLE_LATE_TOLERANCE_MS,
    sampleLateHardLimitMs: SAMPLE_LATE_HARD_LIMIT_MS,
    sampleLateOutlierRatio: SAMPLE_LATE_OUTLIER_RATIO,
    preWorkloadMinAppAgeMs: PRE_WORKLOAD_MIN_APP_AGE_MS,
    resizeDragSteps: RESIZE_DRAG_STEPS,
    topologyBrowserWindowActionSampleCount: TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT,
    independentActionSampleCount: INDEPENDENT_ACTION_SAMPLE_COUNT,
    systemMetricsSampleCount: SYSTEM_METRICS_SAMPLE_COUNT,
    systemMetricsSampleIntervalMs: SYSTEM_METRICS_SAMPLE_INTERVAL_MS,
    soakWarmupMs: SOAK_WARMUP_MS,
    soakMixedMs: SOAK_MIXED_MS,
    soakSampleIntervalMs: SOAK_SAMPLE_INTERVAL_MS,
    soakActionIntervalMs: SOAK_ACTION_INTERVAL_MS,
    soakActionLateToleranceMs: SOAK_ACTION_LATE_TOLERANCE_MS,
    soakRecycleEvery: SOAK_RECYCLE_EVERY,
    topologyCycleResourceBaselineTimeoutMs: TOPOLOGY_CYCLE_RESOURCE_BASELINE_TIMEOUT_MS,
    topologyCycleResourceStableMs: TOPOLOGY_CYCLE_RESOURCE_STABLE_MS,
  }
}

function fixedAttemptSlots(experimentId, artifactDirectory) {
  return Array.from({ length: FIXED_ATTEMPT_COUNT }, (_, offset) => ['baseline', 'changed'].map((phase, phaseOffset) => {
    const index = offset + 1
    const runId = `${experimentId}-${phase}-${index}`
    return {
      sequence: offset * 2 + phaseOffset + 1,
      phase,
      index,
      runId,
      reportPath: resolve(artifactDirectory, `${runId}.json`),
    }
  })).flat()
}

function attemptContract(args, phase) {
  const experimentId = String(args['experiment-id'] ?? '').trim()
  if (experimentId !== CONFIRMATORY_EXPERIMENT_ID) {
    throw new Error(`--experiment-id must equal the pre-registered ${CONFIRMATORY_EXPERIMENT_ID}`)
  }
  const index = Number.parseInt(String(args['attempt-index'] ?? ''), 10)
  if (!Number.isSafeInteger(index) || index < 1 || index > FIXED_ATTEMPT_COUNT) {
    throw new Error(`--attempt-index must be between 1 and ${FIXED_ATTEMPT_COUNT}`)
  }
  const runId = `${experimentId}-${phase}-${index}`
  if (args['run-id'] !== undefined && String(args['run-id']) !== runId) {
    throw new Error(`--run-id must equal the fixed attempt id ${runId}`)
  }
  return { experimentId, phase, index, count: FIXED_ATTEMPT_COUNT, runId }
}

function runGit(args, cwd = process.cwd()) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
  return result.stdout
}

function scopedDirtyEvidence(baseRoot = process.cwd()) {
  const separator = SCOPED_PATHS.length > 0 ? ['--', ...SCOPED_PATHS] : []
  const unstaged = runGit(['diff', '--binary', ...separator], baseRoot)
  const staged = runGit(['diff', '--cached', '--binary', ...separator], baseRoot)
  const untrackedPaths = runGit(['ls-files', '--others', '--exclude-standard', ...separator], baseRoot)
    .split(/\r?\n/u)
    .filter(Boolean)
    .sort()
  const untracked = untrackedPaths.map((path) => {
    const bytes = readFileSync(resolve(baseRoot, path))
    return { path, size: bytes.length, sha256: sha256(bytes) }
  })
  return {
    stagedSha256: sha256(staged),
    unstagedSha256: sha256(unstaged),
    untracked,
    untrackedManifestSha256: sha256(JSON.stringify(untracked)),
  }
}

function canonicalRepositoryRoot(rawRoot, flag) {
  const candidate = resolve(String(rawRoot ?? ''))
  if (!rawRoot || !existsSync(candidate)) throw new Error(`${flag} must point to an existing repository`)
  return resolve(runGit(['rev-parse', '--show-toplevel'], candidate).trim())
}

function repositoryEvidence(baseRoot = process.cwd()) {
  const root = canonicalRepositoryRoot(baseRoot, 'repository root')
  return {
    git: {
      root: root.replaceAll('\\', '/'),
      branch: runGit(['branch', '--show-current'], root).trim(),
      head: runGit(['rev-parse', 'HEAD'], root).trim(),
      scopedDirty: scopedDirtyEvidence(root),
    },
    source: sourceManifest(root),
    build: runtimeBuildManifest(root),
  }
}

function frozenPhaseIdentity(evidence) {
  return {
    git: evidence.git,
    source: {
      fileCount: evidence.source.fileCount,
      manifestSha256: evidence.source.manifestSha256,
    },
    build: {
      fileCount: evidence.build.fileCount,
      manifestSha256: evidence.build.manifestSha256,
    },
  }
}

function runnerEvidenceAtRoot(root) {
  const bytes = readFileSync(resolve(root, 'scripts/verify-r9-floating-surface-performance.mjs'))
  return { schemaVersion: SCHEMA_VERSION, size: bytes.length, sha256: sha256(bytes) }
}

function registeredRepositoryEvidenceGate(request, evidence, rootRunner, executingRunner) {
  const contract = V87_FRESH_ROOT_CONTRACTS[request?.role]
  const requestedRoot = resolve(String(request?.root ?? '')).replaceAll('\\', '/')
  const observed = {
    root: evidence?.git?.root,
    branch: evidence?.git?.branch,
    head: evidence?.git?.head,
    source: {
      fileCount: evidence?.source?.fileCount,
      manifestSha256: evidence?.source?.manifestSha256,
    },
    build: {
      fileCount: evidence?.build?.fileCount,
      manifestSha256: evidence?.build?.manifestSha256,
    },
    scopedDirty: {
      stagedSha256: evidence?.git?.scopedDirty?.stagedSha256,
      unstagedSha256: evidence?.git?.scopedDirty?.unstagedSha256,
      untrackedCount: evidence?.git?.scopedDirty?.untracked?.length,
      untrackedManifestSha256: evidence?.git?.scopedDirty?.untrackedManifestSha256,
    },
    runner: rootRunner,
  }
  const allPassed = Boolean(contract)
    && requestedRoot === contract.root
    && observed.root === contract.root
    && observed.branch === ''
    && observed.head === contract.head
    && JSON.stringify(observed.source) === JSON.stringify(contract.source)
    && JSON.stringify(observed.build) === JSON.stringify(contract.build)
    && JSON.stringify(observed.scopedDirty) === JSON.stringify(contract.scopedDirty)
    && rootRunner?.schemaVersion === SCHEMA_VERSION
    && rootRunner.sha256 === request.expectedRunnerSha256
    && rootRunner.sha256 === executingRunner?.sha256
    && rootRunner.size === executingRunner?.size
  if (!allPassed) {
    throw new Error(`E_BENCH_REGISTERED_REPOSITORY_EVIDENCE:${JSON.stringify({
      role: request?.role ?? null,
      requestedRoot,
      expectedRunnerSha256: request?.expectedRunnerSha256 ?? null,
      contract: contract ?? null,
      observed,
      executingRunner,
    })}`)
  }
  return {
    schemaVersion: `${SCHEMA_VERSION}-registered-repository-evidence-v1`,
    allPassed: true,
    role: request.role,
    requestedRoot,
    expectedRunnerSha256: request.expectedRunnerSha256,
    contract: structuredClone(contract),
    observed,
  }
}

function registeredRepositoryEvidenceRecordIsProven(record, runner, role) {
  const contract = V87_FRESH_ROOT_CONTRACTS[role]
  return record?.schemaVersion === `${SCHEMA_VERSION}-registered-repository-evidence-v1`
    && record.allPassed === true
    && record.role === role
    && record.requestedRoot === contract?.root
    && record.expectedRunnerSha256 === runner?.sha256
    && JSON.stringify(record.contract) === JSON.stringify(contract)
    && record.observed?.root === contract?.root
    && record.observed?.branch === ''
    && record.observed?.head === contract?.head
    && JSON.stringify(record.observed?.source) === JSON.stringify(contract?.source)
    && JSON.stringify(record.observed?.build) === JSON.stringify(contract?.build)
    && JSON.stringify(record.observed?.scopedDirty) === JSON.stringify(contract?.scopedDirty)
    && record.observed?.runner?.schemaVersion === SCHEMA_VERSION
    && record.observed.runner.sha256 === runner?.sha256
    && record.observed.runner.size === runner?.size
}

function registeredRepositoryEvidenceMatchesReport(record, report) {
  return record?.observed?.root === report?.git?.root
    && record.observed.branch === report.git.branch
    && record.observed.head === report.git.head
    && record.observed.source?.fileCount === report.source?.fileCount
    && record.observed.source?.manifestSha256 === report.source?.manifestSha256
    && record.observed.build?.fileCount === report.build?.fileCount
    && record.observed.build?.manifestSha256 === report.build?.manifestSha256
    && record.observed.scopedDirty?.stagedSha256 === report.git.scopedDirty?.stagedSha256
    && record.observed.scopedDirty?.unstagedSha256 === report.git.scopedDirty?.unstagedSha256
    && record.observed.scopedDirty?.untrackedCount === report.git.scopedDirty?.untracked?.length
    && record.observed.scopedDirty?.untrackedManifestSha256 === report.git.scopedDirty?.untrackedManifestSha256
}

function responseLossHarnessCommitAudit(harness, firstAttempt) {
  const events = Array.isArray(harness?.events) ? harness.events : []
  const eventNames = [
    'handler-invoked',
    'payload-validated',
    'finalization-committed',
    'active-state-absent',
    'window-destroy-scheduled',
    'window-destroy-dispatched',
    'renderer-destruction-observed',
    'handler-returned',
  ]
  const loadedAt = Date.parse(harness?.loadedAt ?? '')
  const firstStartedAt = Date.parse(firstAttempt?.startedAt ?? '')
  const firstFinishedAt = Date.parse(firstAttempt?.finishedAt ?? '')
  const eventTimes = events.map(event => Date.parse(event?.at ?? ''))
  const url = typeof harness?.url === 'string' ? harness.url : ''
  const clauses = {
    schemaVersionMatched: harness?.schemaVersion === 'devhub-r9-renderer-response-loss-harness-v4',
    transportMatched: harness?.transport === FINALIZATION_RESPONSE_LOSS_TRANSPORT,
    harnessTokenCanonical: UUID_V4_PATTERN.test(harness?.harnessToken ?? ''),
    samplerTokenCanonical: UUID_V4_PATTERN.test(harness?.samplerToken ?? ''),
    harnessTokenBound: harness?.harnessToken === firstAttempt?.harnessToken,
    samplerTokenBound: harness?.samplerToken === firstAttempt?.samplerToken,
    channelBound: harness?.channel === firstAttempt?.channel,
    channelCanonical: harness?.channel === `devhub-r9-finalization-response-loss:${harness?.harnessToken}`,
    rendererUrlBound: url !== '' && url === firstAttempt?.rendererUrl,
    rendererUrlSchemeMatched: url.startsWith('data:text/html'),
    rendererUrlTokenMatched: url.endsWith(`#${harness?.harnessToken}`),
    acknowledgedSequenceBound: harness?.acknowledgedSequence === firstAttempt?.acknowledgedSequence,
    browserWindowIdValid: Number.isInteger(harness?.browserWindowId) && harness.browserWindowId > 0,
    webContentsIdValid: Number.isInteger(harness?.webContentsId) && harness.webContentsId > 0,
    rendererPidValid: Number.isInteger(harness?.rendererPid) && harness.rendererPid > 0,
    rendererCreationTimeValid: Number.isFinite(harness?.rendererCreationTime),
    rendererPidBound: harness?.rendererPid === firstAttempt?.rendererElectronProcessIdentity?.pid,
    rendererCreationTimeBound: harness?.rendererCreationTime === firstAttempt?.rendererElectronProcessIdentity?.creationTime,
    invocationRendererPidBound: harness?.invocationRendererIdentity?.pid === harness?.rendererPid,
    invocationRendererCreationTimeBound: harness?.invocationRendererIdentity?.creationTime === harness?.rendererCreationTime,
    rendererProcessBirthMatched: processBirthMatches(
      firstAttempt?.rendererElectronProcessIdentity,
      firstAttempt?.rendererProcessIdentity
    ),
    hiddenWindowConfirmed: harness?.windowVisible === false,
    loadedAtValid: Number.isFinite(loadedAt),
    firstStartedAtValid: Number.isFinite(firstStartedAt),
    firstFinishedAtValid: Number.isFinite(firstFinishedAt),
    loadedBeforeAttempt: loadedAt <= firstStartedAt,
    attemptTimeOrdered: firstStartedAt <= firstFinishedAt,
    invocationCountExact: harness?.invocationCount === 1,
    payloadValidated: harness?.payloadValidated === true,
    senderMatched: harness?.senderMatched === true,
    senderProcessMatched: harness?.senderProcessMatched === true,
    activeStateAbsentAfterCommit: harness?.activeStateAbsentAfterCommit === true,
    receiptObservedAfterCommit: harness?.receiptObservedAfterCommit === true,
    windowClosedObserved: harness?.windowClosedObserved === true,
    senderDestroyedObserved: harness?.senderDestroyedObserved === true,
    windowDestroyDeferred: harness?.windowDestroyDeferred === true,
    windowDestroyDispatched: harness?.windowDestroyDispatched === true,
    rendererDestructionObservedBeforeHandlerReturn:
      harness?.rendererDestructionObservedBeforeHandlerReturn === true,
    handlerSettlementBound: harness?.handlerSettled === true
      && firstAttempt?.handlerSettlementFailure === null
      && JSON.stringify(firstAttempt?.handlerSettlementObservation) === JSON.stringify(harness),
    handlerReturned: harness?.handlerReturned === true,
    handlerRegistered: harness?.handlerRegistered === true,
    harnessFailureAbsent: harness?.failure === null,
    eventCountExact: events.length === eventNames.length,
    eventTypesExact: JSON.stringify(events.map(event => event?.type)) === JSON.stringify(eventNames),
    eventSequencesExact: events.every((event, index) => event?.sequence === index + 1),
    eventTimesFinite: eventTimes.length === eventNames.length && eventTimes.every(Number.isFinite),
    eventTimesMonotonic: eventTimes.every((value, index) => index === 0 || value >= eventTimes[index - 1]),
    eventTimesWithinAttempt: eventTimes.length === eventNames.length
      && eventTimes.every(value => value >= firstStartedAt && value <= firstFinishedAt),
  }
  return {
    allPassed: Object.values(clauses).every(Boolean),
    clauses,
    observed: {
      loadedAt: harness?.loadedAt ?? null,
      firstStartedAt: firstAttempt?.startedAt ?? null,
      firstFinishedAt: firstAttempt?.finishedAt ?? null,
      events: events.map(event => ({
        sequence: event?.sequence ?? null,
        type: event?.type ?? null,
        at: event?.at ?? null,
      })),
    },
  }
}

function responseLossHarnessCommitIsProven(harness, firstAttempt) {
  return responseLossHarnessCommitAudit(harness, firstAttempt).allPassed
}

function responseLossReplayForensicIsBound(forensic, finalization) {
  const harness = finalization?.responseLossHarness
  return forensic?.schemaVersion === 'devhub-r9-response-loss-replay-forensic-v1'
    && forensic.expectedHarnessToken === harness?.harnessToken
    && forensic.activeStatePresent === false
    && forensic.receiptPresent === true
    && forensic.receipt?.token === finalization?.token
    && forensic.receipt?.acknowledgedSequence === finalization?.acknowledgedSequence
    && forensic.receipt?.responseLossInjected === finalization?.responseLossInjected
    && forensic.receipt?.responseLossTransport === finalization?.responseLossTransport
    && forensic.receipt?.responseLossHarnessToken === finalization?.responseLossHarnessToken
    && forensic.matchingHarnessCount === 1
    && JSON.stringify(forensic.matchingHarnessTokens) === JSON.stringify([harness?.harnessToken])
    && JSON.stringify(forensic.responseLossHarness) === JSON.stringify(harness)
}

function responseLossReplayProof(
  finalization,
  firstAttempt,
  secondAttempt,
  runtimeMainIdentity,
  harnessCommitAudit,
  forensic
) {
  const harness = finalization?.responseLossHarness
  return {
    mainProcessStable: sameProcessIdentity(firstAttempt?.expectedMainProcessIdentity, runtimeMainIdentity),
    finalized: finalization?.finalized === true,
    alreadyAbsent: finalization?.alreadyAbsent === true,
    responseLossInjected: finalization?.responseLossInjected === true,
    transportMatched: finalization?.responseLossTransport === FINALIZATION_RESPONSE_LOSS_TRANSPORT,
    harnessTokenMatched: finalization?.responseLossHarnessToken === harness?.harnessToken
      && harness?.harnessToken === firstAttempt?.harnessToken
      && firstAttempt?.harnessToken === secondAttempt?.harnessToken,
    samplerTokenMatched: finalization?.token === harness?.samplerToken
      && harness?.samplerToken === firstAttempt?.samplerToken
      && firstAttempt?.samplerToken === secondAttempt?.samplerToken,
    acknowledgedSequenceMatched: finalization?.acknowledgedSequence === harness?.acknowledgedSequence
      && harness?.acknowledgedSequence === firstAttempt?.acknowledgedSequence
      && firstAttempt?.acknowledgedSequence === secondAttempt?.acknowledgedSequence,
    forensicBound: responseLossReplayForensicIsBound(forensic, finalization),
    harnessCommitProven: harnessCommitAudit?.allPassed === true,
  }
}

function responseLossTransportFailureEnvelope(transportFailure, probeEnvelope, probeFailure) {
  const probeAccepted = probeEnvelope?.schemaVersion === 'devhub-r9-response-loss-replay-envelope-v1'
    && probeEnvelope.ok === true
    && probeEnvelope.failure === null
  const failure = probeFailure ?? (!probeAccepted
    ? probeEnvelope?.failure
      ? structuredClone(probeEnvelope.failure)
      : {
          name: 'Error',
          message: 'E_BENCH_RESPONSE_LOSS_HARNESS:forensic probe returned a malformed envelope',
          stack: null,
        }
    : null)
  return {
    schemaVersion: 'devhub-r9-response-loss-replay-envelope-v1',
    ok: false,
    value: null,
    failure: structuredClone(transportFailure),
    forensic: probeEnvelope?.forensic && typeof probeEnvelope.forensic === 'object'
      ? structuredClone(probeEnvelope.forensic)
      : null,
    forensicFinalization: probeAccepted ? structuredClone(probeEnvelope.value) : null,
    transportRejected: true,
    forensicProbe: {
      attempted: true,
      accepted: probeAccepted,
      envelopeSchemaVersion: probeEnvelope?.schemaVersion ?? null,
      failure,
    },
  }
}

async function responseLossReplayEnvelopeWithForensicProbe(
  electronApp,
  input,
  harnessToken,
  onTransport
) {
  const replayInput = {
    ...input,
    forensicReplay: true,
    forensicHarnessToken: harnessToken,
  }
  onTransport()
  try {
    return await withTimeout(
      electronApp.evaluate(finalizeBatchedMemorySampler, replayInput),
      5_000,
      'E_BENCH_RESPONSE_LOSS_HARNESS:idempotent replay timed out after renderer response loss'
    )
  } catch (error) {
    const transportFailure = errorRecord(error)
    let probeEnvelope = null
    let probeFailure = null
    onTransport()
    try {
      probeEnvelope = await withTimeout(
        electronApp.evaluate(finalizeBatchedMemorySampler, replayInput),
        5_000,
        'E_BENCH_RESPONSE_LOSS_HARNESS:forensic probe timed out after replay transport rejection'
      )
    } catch (probeError) {
      probeFailure = errorRecord(probeError)
    }
    return responseLossTransportFailureEnvelope(transportFailure, probeEnvelope, probeFailure)
  }
}

function responseLossMainProcessObservation(expectedIdentity) {
  try {
    const identity = exactLiveProcessIdentities([expectedIdentity])[0] ?? null
    return {
      identity,
      failure: identity === null
        ? {
            name: 'Error',
            message: 'E_PROCESS_BIRTH_IDENTITY:expected main process is not live',
            stack: null,
          }
        : null,
    }
  } catch (error) {
    return { identity: null, failure: errorRecord(error) }
  }
}

function settleResponseLossReplayAttempt({
  firstAttempt,
  secondAttempt,
  replayEnvelope,
  runtimeMainIdentity,
  mainProcessIdentityFailure = null,
  finishedAt,
}) {
  const replayEnvelopeAccepted = replayEnvelope?.schemaVersion === 'devhub-r9-response-loss-replay-envelope-v1'
    && replayEnvelope.ok === true
    && replayEnvelope.failure === null
  const finalization = replayEnvelopeAccepted
    ? replayEnvelope.value
    : replayEnvelope?.forensicFinalization && typeof replayEnvelope.forensicFinalization === 'object'
      ? replayEnvelope.forensicFinalization
      : null
  const forensic = replayEnvelope?.forensic && typeof replayEnvelope.forensic === 'object'
    ? structuredClone(replayEnvelope.forensic)
    : null
  const harness = finalization?.responseLossHarness ?? forensic?.responseLossHarness ?? null
  const harnessCommitAudit = responseLossHarnessCommitAudit(harness, firstAttempt)
  const replayProof = responseLossReplayProof(
    finalization,
    firstAttempt,
    secondAttempt,
    runtimeMainIdentity,
    harnessCommitAudit,
    forensic
  )
  const replayPassed = replayEnvelopeAccepted && Object.values(replayProof).every(Boolean)
  Object.assign(secondAttempt, {
    finishedAt,
    status: replayPassed
      ? 'passed-after-renderer-response-loss'
      : replayEnvelope?.transportRejected === true
        ? 'replay-transport-rejected-after-renderer-response-loss'
        : 'proof-rejected-after-renderer-response-loss',
    mainProcessIdentity: runtimeMainIdentity,
    replayEnvelopeSchemaVersion: replayEnvelope?.schemaVersion ?? null,
    replayEnvelopeAccepted,
    replayFailure: replayEnvelope?.failure ? structuredClone(replayEnvelope.failure) : null,
    forensicProbe: replayEnvelope?.forensicProbe
      ? structuredClone(replayEnvelope.forensicProbe)
      : null,
    mainProcessIdentityFailure: mainProcessIdentityFailure
      ? structuredClone(mainProcessIdentityFailure)
      : null,
    responseLossForensic: forensic,
    responseLossHarness: harness ? structuredClone(harness) : null,
    responseLossFinalization: finalization ? structuredClone(finalization) : null,
    responseLossHarnessCommitAudit: structuredClone(harnessCommitAudit),
    replayProof: structuredClone(replayProof),
  })
  return { finalization, harnessCommitAudit, replayPassed, replayProof }
}

function responseLossHarnessIsProven(harness, release, firstAttempt) {
  return responseLossHarnessCommitIsProven(harness, firstAttempt)
    && release?.responseLossHarness?.harnessToken === harness.harnessToken
    && release.responseLossHarness.handlerRemoved === true
    && release.responseLossHarness.harnessReleased === true
    && release.responseLossHarness.windowDestroyed === true
    && release.responseLossHarness.remainingHarnessCount === 0
}

function rendererResponseLossRecoveryPairIsProven(first, second, runtimeMainIdentity, finalization, release) {
  const firstStartedAt = Date.parse(first?.startedAt ?? '')
  const firstFinishedAt = Date.parse(first?.finishedAt ?? '')
  const secondStartedAt = Date.parse(second?.startedAt ?? '')
  const secondFinishedAt = Date.parse(second?.finishedAt ?? '')
  const harness = finalization?.responseLossHarness
  const expectedHarnessCommitAudit = responseLossHarnessCommitAudit(harness, first)
  const expectedReplayProof = responseLossReplayProof(
    finalization,
    first,
    second,
    runtimeMainIdentity,
    expectedHarnessCommitAudit,
    second?.responseLossForensic
  )
  return first?.attempt === 1
    && first.status === 'response-lost-after-renderer-context-destroyed'
    && first.source === 'playwright-page-evaluate'
    && first.transport === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && first.responseDelivered === false
    && first.pageClosed === true
    && first.pageCloseEventObserved === true
    && first.sameLiveMainProcess === true
    && Number.isInteger(first.rendererProcessIdentity?.pid)
    && first.rendererProcessIdentity.pid > 0
    && Number.isFinite(first.rendererProcessIdentity.creationTime)
    && second?.attempt === 2
    && second.status === 'passed-after-renderer-response-loss'
    && second.source === 'electron-main-idempotent-replay'
    && second.transport === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && second.replayEnvelopeSchemaVersion === 'devhub-r9-response-loss-replay-envelope-v1'
    && second.replayEnvelopeAccepted === true
    && second.replayFailure === null
    && JSON.stringify(second.responseLossFinalization) === JSON.stringify(finalization)
    && JSON.stringify(second.responseLossHarness) === JSON.stringify(harness)
    && JSON.stringify(second.responseLossHarnessCommitAudit) === JSON.stringify(expectedHarnessCommitAudit)
    && JSON.stringify(second.replayProof) === JSON.stringify(expectedReplayProof)
    && Object.values(expectedReplayProof).every(Boolean)
    && first.label === second.label
    && first.harnessToken === second.harnessToken
    && first.samplerToken === second.samplerToken
    && first.channel === second.channel
    && first.acknowledgedSequence === second.acknowledgedSequence
    && sameProcessIdentity(first.expectedMainProcessIdentity, second.mainProcessIdentity)
    && sameProcessIdentity(first.expectedMainProcessIdentity, runtimeMainIdentity)
    && [firstStartedAt, firstFinishedAt, secondStartedAt, secondFinishedAt].every(Number.isFinite)
    && firstStartedAt <= firstFinishedAt
    && firstFinishedAt < secondStartedAt
    && secondStartedAt <= secondFinishedAt
    && responseLossHarnessIsProven(harness, release, first)
}

function samplerFinalizationIsProven(report, audit) {
  const finalization = audit?.finalization
  const release = finalization?.release
  const runtimeMainIdentity = report.runtimeMainIdentity?.browser
  const runtimeMainIdentityIsExact = report.runtimeMainIdentity?.allPassed === true
    && Number.isInteger(runtimeMainIdentity?.pid)
    && runtimeMainIdentity.pid > 0
    && Number.isFinite(runtimeMainIdentity.creationTime)
  if (finalization?.finalized !== true
    || typeof finalization.token !== 'string'
    || finalization.token.length === 0
    || typeof finalization.responseLossInjected !== 'boolean'
    || (finalization.responseLossInjected
      ? finalization.responseLossTransport !== FINALIZATION_RESPONSE_LOSS_TRANSPORT
        || typeof finalization.responseLossHarnessToken !== 'string'
        || finalization.responseLossHarnessToken.length === 0
        || !finalization.responseLossHarness
        || finalization.responseLossHarness.acknowledgedSequence !== audit.acknowledgedBatchSequence
      : finalization.responseLossTransport !== null
        || finalization.responseLossHarnessToken !== null
        || finalization.responseLossHarness !== null)
    || finalization.acknowledgedSequence !== audit.acknowledgedBatchSequence
    || release?.released !== true
    || release.token !== finalization.token
    || release.acknowledgedSequence !== audit.acknowledgedBatchSequence
    || release.responseLossInjected !== finalization.responseLossInjected
    || release.responseLossTransport !== finalization.responseLossTransport
    || release.responseLossHarnessToken !== finalization.responseLossHarnessToken
    || (finalization.responseLossInjected
      ? !release.responseLossHarness
      : release.responseLossHarness !== null)
    || release.remainingReceiptCount !== 0
    || !runtimeMainIdentityIsExact) return false
  if (finalization.alreadyAbsent === false) return finalization.responseLossInjected === false
  if (finalization.alreadyAbsent !== true) return false
  const label = `memory-sampler:${audit.label}:finalize-${audit.acknowledgedBatchSequence}`
  const attempts = Array.isArray(report.snapshotAttempts) ? report.snapshotAttempts : []
  const matchingAttempts = attempts.filter(row => row?.label === label)
  const [first, second] = matchingAttempts
  if (matchingAttempts.length !== 2) return false
  if (finalization.responseLossInjected) {
    return rendererResponseLossRecoveryPairIsProven(
      first,
      second,
      runtimeMainIdentity,
      finalization,
      release
    )
  }
  const firstStartedAt = Date.parse(first?.startedAt ?? '')
  const firstFinishedAt = Date.parse(first?.finishedAt ?? '')
  const secondStartedAt = Date.parse(second?.startedAt ?? '')
  const secondFinishedAt = Date.parse(second?.finishedAt ?? '')
  return finalization.responseLossTransport === null
    && first.attempt === 1
    && first.status === 'retryable-context-reset'
    && first.sameLiveMainProcess === true
    && isRetryableSnapshotError(new Error(first.error?.message ?? ''))
    && second.attempt === 2
    && second.status === 'passed-after-context-reset'
    && sameProcessIdentity(first.expectedMainProcessIdentity, second.mainProcessIdentity)
    && sameProcessIdentity(first.expectedMainProcessIdentity, runtimeMainIdentity)
    && [firstStartedAt, firstFinishedAt, secondStartedAt, secondFinishedAt].every(Number.isFinite)
    && firstStartedAt <= firstFinishedAt
    && firstFinishedAt < secondStartedAt
    && secondStartedAt <= secondFinishedAt
}

function memorySamplerMaxTransportRoundTrips(
  sampleCount,
  sampleIntervalMs,
  transportRecoveryCount,
  responseLossRequested
) {
  return 4
    + Math.ceil(sampleCount * sampleIntervalMs / MEMORY_SAMPLER_DRAIN_INTERVAL_MS)
    + transportRecoveryCount
    + (responseLossRequested ? 2 : 0)
}

function runnerHeartbeatStopReasonIsProven(heartbeat) {
  return heartbeat?.complete === true
    && (heartbeat.stopReason === 'complete'
      || heartbeat.stopReason === 'main-sampler-completed')
}

function memorySamplerAuditsPass(report, expectedAudits, expectedSampleIntervalMs) {
  const launch = report.launch
  const runtimeMainIdentity = report.runtimeMainIdentity?.browser
  const runtimeMainIdentityIsExact = report.runtimeMainIdentity?.allPassed === true
    && Number.isInteger(runtimeMainIdentity?.pid)
    && runtimeMainIdentity.pid > 0
    && Number.isFinite(runtimeMainIdentity.creationTime)
  const contractSampleIntervalMs = launch?.soakProtocol
    ? launch.soakProtocol.sampleIntervalMs
    : launch?.sampleIntervalMs
  const snapshotAttempts = Array.isArray(report.snapshotAttempts) ? report.snapshotAttempts : []
  const expectedLabels = expectedAudits.map(([label]) => label)
  const memoryTransportAttempts = snapshotAttempts.filter(row => (
    typeof row?.label === 'string' && row.label.startsWith('memory-sampler:')
  ))
  const finalizationTokens = Array.isArray(report.memorySamplerAudits)
    ? report.memorySamplerAudits.map(audit => audit?.finalization?.token)
    : []
  return contractSampleIntervalMs === expectedSampleIntervalMs
    && runtimeMainIdentityIsExact
    && launch.memorySamplerMode === MEMORY_SAMPLER_MODE
    && launch.memorySamplerTransportMode === MEMORY_SAMPLER_TRANSPORT_MODE
    && launch.runnerHeartbeatMode === RUNNER_HEARTBEAT_MODE
    && launch.mainProcessGcEntryLimit === MAIN_PROCESS_GC_ENTRY_LIMIT
    && launch.memorySamplerDrainIntervalMs === MEMORY_SAMPLER_DRAIN_INTERVAL_MS
    && launch.memorySamplerUsedTokenLimit === MEMORY_SAMPLER_USED_TOKEN_LIMIT
    && report.memorySamplerAuditsPassed === true
    && Array.isArray(report.memorySamplerAudits)
    && report.memorySamplerAudits.length === expectedAudits.length
    && finalizationTokens.every(token => typeof token === 'string' && token.length > 0)
    && new Set(finalizationTokens).size === finalizationTokens.length
    && Array.isArray(report.captureFailureAudits)
    && report.captureFailureAudits.length === 0
    && Array.isArray(report.memorySamplerCleanupAudits)
    && report.memorySamplerCleanupAudits.length === 0
    && memoryTransportAttempts.every(row => expectedLabels.some(label => (
      row.label.startsWith(`memory-sampler:${label}:`)
    )))
    && memoryTransportAttempts.length === report.memorySamplerAudits.reduce((count, audit) => (
      count + 2 * audit.transportRecoveryCount
    ), 0)
    && expectedAudits.every(([label, sampleCount, allowControlledTopologyTransitions], index) => {
      const audit = report.memorySamplerAudits[index]
      const transportAttempts = snapshotAttempts.filter(row => (
        typeof row?.label === 'string' && row.label.startsWith(`memory-sampler:${label}:`)
      ))
      const transportPrefix = `memory-sampler:${label}:`
      const recoveredOperations = new Set()
      let recoveryPairCount = 0
      let recoveryPairsPassed = true
      for (let attemptIndex = 0; attemptIndex < transportAttempts.length; attemptIndex += 2) {
        const first = transportAttempts[attemptIndex]
        const second = transportAttempts[attemptIndex + 1]
        const operationMatch = /^(drain|finalize|release)-([1-9]\d*)$/u.exec(
          typeof first?.label === 'string' ? first.label.slice(transportPrefix.length) : ''
        )
        const operationSequence = Number(operationMatch?.[2])
        const operationIsBound = operationMatch?.[1] === 'drain'
          ? operationSequence <= audit?.batchCount
          : (operationMatch?.[1] === 'finalize' || operationMatch?.[1] === 'release')
            && operationSequence === audit?.acknowledgedBatchSequence
        const firstStartedAt = Date.parse(first?.startedAt ?? '')
        const firstFinishedAt = Date.parse(first?.finishedAt ?? '')
        const secondStartedAt = Date.parse(second?.startedAt ?? '')
        const secondFinishedAt = Date.parse(second?.finishedAt ?? '')
        const genericRecoveryIsProven = first?.attempt === 1
          && first.status === 'retryable-context-reset'
          && first.sameLiveMainProcess === true
          && isRetryableSnapshotError(new Error(first.error?.message ?? ''))
          && second?.label === first.label
          && second.attempt === 2
          && second.status === 'passed-after-context-reset'
          && runtimeMainIdentityIsExact
          && sameProcessIdentity(first.expectedMainProcessIdentity, second.mainProcessIdentity)
          && sameProcessIdentity(first.expectedMainProcessIdentity, runtimeMainIdentity)
          && [firstStartedAt, firstFinishedAt, secondStartedAt, secondFinishedAt].every(Number.isFinite)
          && firstStartedAt <= firstFinishedAt
          && firstFinishedAt < secondStartedAt
          && secondStartedAt <= secondFinishedAt
        const rendererResponseLossIsProven = rendererResponseLossRecoveryPairIsProven(
          first,
          second,
          runtimeMainIdentity,
          audit?.finalization,
          audit?.finalization?.release
        )
        if (!operationIsBound
          || recoveredOperations.has(first?.label)
          || (!genericRecoveryIsProven && !rendererResponseLossIsProven)) {
          recoveryPairsPassed = false
          break
        }
        recoveredOperations.add(first.label)
        recoveryPairCount += 1
      }
      return audit?.allPassed === true
        && audit.label === label
        && audit.mode === MEMORY_SAMPLER_MODE
        && audit.transportMode === MEMORY_SAMPLER_TRANSPORT_MODE
        && audit.sampleCount === sampleCount
        && audit.expectedSampleCount === sampleCount
        && audit.sampleIntervalMs === expectedSampleIntervalMs
        && audit.allowControlledTopologyTransitions === allowControlledTopologyTransitions
        && audit.runnerHeartbeat?.mode === RUNNER_HEARTBEAT_MODE
        && audit.runnerHeartbeat?.label === label
        && runnerHeartbeatStopReasonIsProven(audit.runnerHeartbeat)
        && audit.runnerHeartbeat?.sampleCount === sampleCount
        && audit.runnerHeartbeat?.expectedSampleCount === sampleCount
        && audit.runnerHeartbeat?.sampleIntervalMs === expectedSampleIntervalMs
        && audit.runnerHeartbeat?.cadence?.allPassed === true
        && audit.gcObservation?.supported === true
        && audit.gcObservation?.entryCount === audit.gcObservation?.entries?.length
        && audit.gcObservation?.droppedEntryCount === 0
        && audit.attribution?.classification === 'not-applicable'
        && audit.maxBufferedDurationMs === Math.min(
          MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
          sampleCount * expectedSampleIntervalMs
        )
        && Number.isSafeInteger(audit.transportRecoveryCount)
        && audit.transportRecoveryCount >= 0
        && recoveryPairsPassed
        && audit.transportRecoveryCount === recoveryPairCount
        && Number.isSafeInteger(audit.batchCount)
        && audit.batchCount > 0
        && Number.isSafeInteger(audit.replayedBatchCount)
        && audit.replayedBatchCount >= 0
        && audit.replayedBatchCount <= audit.transportRecoveryCount
        && audit.acknowledgedBatchSequence === audit.batchCount
        && samplerFinalizationIsProven(report, audit)
        && audit.transportRoundTrips === audit.batchCount + audit.transportRecoveryCount
          + (audit.finalization?.responseLossInjected ? 5 : 3)
        && audit.maxTransportRoundTrips === memorySamplerMaxTransportRoundTrips(
          sampleCount,
          expectedSampleIntervalMs,
          audit.transportRecoveryCount,
          audit.finalization?.responseLossInjected === true
        )
        && audit.transportRoundTrips <= audit.maxTransportRoundTrips
    })
}

function regularMemorySamplerAuditsPass(report) {
  return report.launch?.rssWarmupSampleCount === DEFAULT_RSS_WARMUP_SAMPLE_COUNT
    && report.launch?.sampleCount === DEFAULT_SAMPLE_COUNT
    && report.launch?.soakProtocol === null
    && memorySamplerAuditsPass(report, [
      ['independent-rss-warmup', DEFAULT_RSS_WARMUP_SAMPLE_COUNT, false],
      ['independent-rss-steady', DEFAULT_SAMPLE_COUNT, false],
    ], DEFAULT_SAMPLE_INTERVAL_MS)
}

function soakMemorySamplerAuditsPass(report) {
  const protocol = report.launch?.soakProtocol
  if (!protocol || report.launch?.sampleIntervalMs !== null) return false
  const expectedAudits = [
    ['soak-warmup', Math.ceil(protocol.warmupMs / protocol.sampleIntervalMs), false],
    ['soak-mixed', Math.ceil(protocol.mixedMs / protocol.sampleIntervalMs), true],
  ]
  return memorySamplerAuditsPass(report, expectedAudits, protocol.sampleIntervalMs)
}

function diagnosticCleanupIsProven(report) {
  const cleanup = report.cleanup
  const electron = cleanup?.electron
  const attempts = cleanup?.electronAttempts
  const exitState = electron?.exitState
  const ownedProcesses = electron?.ownedProcesses
  const runtime = report.runtime
  const runtimeMainIdentity = report.runtimeMainIdentity
  const launcherIdentity = electron?.launcherIdentity
  if (!electron || !exitState || !Array.isArray(attempts) || !Array.isArray(ownedProcesses)
    || !runtime || !runtimeMainIdentity || !launcherIdentity) return false
  const exitRowMatches = (row, expected) => {
    if (!sameProcessIdentity(row?.expected, expected) || row?.expected?.type !== expected?.type) return false
    try {
      const reconstructed = classifyExpectedProcessIdentity(expected, {
        pid: row.observed?.pid ?? expected.pid,
        status: row.queryStatus,
        creationTime: row.observed?.creationTime ?? null,
        error: row.queryError,
      }, row.aliveAfterQuery)
      return ['gone', 'different-birth'].includes(row.status)
        && JSON.stringify(reconstructed) === JSON.stringify(row)
    } catch {
      return false
    }
  }
  const ownedExitRowsPassed = Array.isArray(exitState.owned)
    && exitState.owned.length === ownedProcesses.length
    && exitState.owned.every((row, index) => exitRowMatches(row, ownedProcesses[index]))
  const launcherExitRowsPassed = Array.isArray(exitState.launcher)
    && exitState.launcher.length === 1
    && exitRowMatches(exitState.launcher[0], launcherIdentity)
  const expectedExitRows = ownedExitRowsPassed && launcherExitRowsPassed
    ? [...exitState.owned, ...exitState.launcher]
    : []
  const expectedDifferentBirthRows = expectedExitRows.filter(row => row.status === 'different-birth')
  const expectedGoneRows = expectedExitRows.filter(row => row.status === 'gone')
  const browserProcesses = ownedProcesses.filter(row => row?.type === 'Browser')
  const ownedIdentitiesValid = ownedProcesses.every(row => (
    Number.isInteger(row?.pid)
    && row.pid > 0
    && Number.isFinite(row.creationTime)
    && typeof row.type === 'string'
    && row.type.length > 0
  ))
  const uniqueOwnedIdentities = new Set(ownedProcesses.map(row => `${row?.pid}:${row?.creationTime}`))
  const uniqueOwnedPids = new Set(ownedProcesses.map(row => row?.pid))
  const launcherIdentityValid = Number.isInteger(launcherIdentity.pid)
    && launcherIdentity.pid > 0
    && Number.isFinite(launcherIdentity.creationTime)
  return report.launch?.isolatedUserData === true
    && cleanup.allPassed === true
    && cleanup.userDataRemoved === true
    && attempts.length === 1
    && JSON.stringify(attempts[0]) === JSON.stringify(electron)
    && electron.allPassed === true
    && electron.mainPid === runtime.mainPid
    && electron.launcherPid === runtime.launcherPid
    && electron.launcherExitCode === 0
    && electron.launcherSignalCode === null
    && ownedProcesses.length > 0
    && ownedIdentitiesValid
    && uniqueOwnedIdentities.size === ownedProcesses.length
    && uniqueOwnedPids.size === ownedProcesses.length
    && browserProcesses.length === 1
    && launcherIdentityValid
    && !uniqueOwnedPids.has(launcherIdentity.pid)
    && sameProcessIdentity(browserProcesses[0], runtimeMainIdentity.browser)
    && sameProcessIdentity(runtimeMainIdentity.browser, {
      pid: runtime.mainPid,
      creationTime: runtime.mainCreationTime,
    })
    && processBirthMatches(runtimeMainIdentity.browser, runtimeMainIdentity.browserOs)
    && sameProcessIdentity(launcherIdentity, runtimeMainIdentity.launcher)
    && sameProcessIdentity(launcherIdentity, {
      pid: runtime.launcherPid,
      creationTime: runtime.launcherCreationTime,
    })
    && electron.snapshotFailure === null
    && electron.quitFailure === null
    && electron.closeFailure === null
    && electron.identityInspectionFailure === null
    && Array.isArray(electron.forcedTerminations)
    && electron.forcedTerminations.length === 0
    && electron.terminationPolicy === 'graceful-close-only; fail closed instead of PID-only tree termination'
    && ownedExitRowsPassed
    && launcherExitRowsPassed
    && Array.isArray(exitState.sameBirth)
    && exitState.sameBirth.length === 0
    && Array.isArray(exitState.differentBirth)
    && JSON.stringify(exitState.differentBirth) === JSON.stringify(expectedDifferentBirthRows)
    && Array.isArray(exitState.unproven)
    && exitState.unproven.length === 0
    && Array.isArray(exitState.gone)
    && JSON.stringify(exitState.gone) === JSON.stringify(expectedGoneRows)
    && exitState.rawLauncherUnproven === false
    && exitState.allOriginalProcessesAbsent === true
    && electron.pidReuseObserved === (expectedDifferentBirthRows.length > 0)
}

function diagnosticSourceIntegrityIsProven(report, runner) {
  const integrity = report.sourceIntegrity
  const runnerStable = JSON.stringify(integrity?.observedAfterRunner) === JSON.stringify(runner)
  const sourceStable = Number.isSafeInteger(report.source?.fileCount)
    && report.source.fileCount > 0
    && report.source.verifiedAfterManifestSha256 === report.source.manifestSha256
  const buildStable = Number.isSafeInteger(report.build?.fileCount)
    && report.build.fileCount > 0
    && report.build.verifiedAfterManifestSha256 === report.build.manifestSha256
  const gitStable = JSON.stringify(integrity?.observedAfterGit) === JSON.stringify(report.git)
  const beforeReportRunnerStable = JSON.stringify(integrity?.observedBeforeReportRunner) === JSON.stringify(runner)
  const beforeReportSourceStable = report.source?.verifiedBeforeReportManifestSha256 === report.source?.manifestSha256
  const beforeReportBuildStable = report.build?.verifiedBeforeReportManifestSha256 === report.build?.manifestSha256
  const beforeReportGitStable = JSON.stringify(integrity?.observedBeforeReportGit) === JSON.stringify(report.git)
  return JSON.stringify(report.runner) === JSON.stringify(runner)
    && integrity?.verified === true
    && integrity.runnerStable === runnerStable
    && runnerStable
    && integrity.sourceStable === sourceStable
    && sourceStable
    && integrity.buildStable === buildStable
    && buildStable
    && integrity.gitStable === gitStable
    && gitStable
    && integrity.beforeReportRunnerStable === beforeReportRunnerStable
    && beforeReportRunnerStable
    && integrity.beforeReportSourceStable === beforeReportSourceStable
    && beforeReportSourceStable
    && integrity.beforeReportBuildStable === beforeReportBuildStable
    && beforeReportBuildStable
    && integrity.beforeReportGitStable === beforeReportGitStable
    && beforeReportGitStable
    && integrity.allPassed === true
}

function finalizationResponseLossSmokePaths(baseRoot = process.cwd()) {
  const artifactDirectory = resolve(baseRoot, 'artifacts/r9-floating-surface-performance')
  return {
    reportPath: resolve(artifactDirectory, `${FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID}.json`),
    claimPath: resolve(artifactDirectory, `${FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID}-claim.json`),
  }
}

function finalizationResponseLossSmokeIsProven(report, runner) {
  const audit = report.memorySamplerAudits?.[0]
  const expectedRecoveryLabel = `memory-sampler:${FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL}:finalize-${audit?.acknowledgedBatchSequence}`
  const claim = report.smokeClaim?.record
  const registeredEvidence = report.registeredRepositoryEvidence
  const expectedClaimPath = relative(
    process.cwd(),
    finalizationResponseLossSmokePaths().claimPath
  ).replaceAll('\\', '/')
  return report.schemaVersion === `${SCHEMA_VERSION}-finalization-response-loss-smoke-v1`
    && report.runId === FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID
    && report.mode === 'finalization-response-loss-integration-smoke'
    && report.proofEligible === false
    && report.complete === true
    && report.allPassed === true
    && report.launch?.isolatedUserData === true
    && report.launch?.finalizationResponseLossInjection === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && report.launch?.memorySamplerMode === MEMORY_SAMPLER_MODE
    && report.launch?.memorySamplerTransportMode === MEMORY_SAMPLER_TRANSPORT_MODE
    && report.launch?.runnerHeartbeatMode === RUNNER_HEARTBEAT_MODE
    && report.launch?.mainProcessGcEntryLimit === MAIN_PROCESS_GC_ENTRY_LIMIT
    && report.launch?.memorySamplerDrainIntervalMs === MEMORY_SAMPLER_DRAIN_INTERVAL_MS
    && report.launch?.memorySamplerUsedTokenLimit === MEMORY_SAMPLER_USED_TOKEN_LIMIT
    && report.launch?.sampleCount === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && report.launch?.sampleIntervalMs === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS
    && report.launch?.soakProtocol === null
    && report.launch?.maxMainContextRecoveriesPerRun === 0
    && report.launch?.maxRendererResponseLossRecoveriesPerRun === 1
    && report.launch?.maxBenchmarkWindowStateCorrectionsPerRun === 0
    && report.runtimeMainIdentity?.allPassed === true
    && diagnosticCleanupIsProven(report)
    && diagnosticSourceIntegrityIsProven(report, runner)
    && report.smokeClaim?.path === expectedClaimPath
    && report.smokeClaim?.stableBeforeReport === true
    && report.smokeClaim?.fileSha256 === sha256(`${JSON.stringify(claim, null, 2)}\n`)
    && claim?.schemaVersion === `${SCHEMA_VERSION}-finalization-response-loss-claim-v1`
    && claim.runId === FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID
    && claim.status === 'claimed'
    && claim.oneShot === true
    && claim.proofEligible === false
    && JSON.stringify(claim.command) === JSON.stringify([
      'node',
      'scripts/verify-r9-floating-surface-performance.mjs',
      '--finalization-response-loss-smoke',
    ])
    && JSON.stringify(claim.runner) === JSON.stringify(runner)
    && JSON.stringify(claim.identity) === JSON.stringify(frozenPhaseIdentity(report))
    && registeredRepositoryEvidenceRecordIsProven(claim.registeredRepositoryEvidence, runner, 'candidate')
    && registeredRepositoryEvidenceRecordIsProven(registeredEvidence?.start, runner, 'candidate')
    && registeredRepositoryEvidenceRecordIsProven(registeredEvidence?.beforeReport, runner, 'candidate')
    && registeredRepositoryEvidenceMatchesReport(registeredEvidence.start, report)
    && registeredRepositoryEvidenceMatchesReport(registeredEvidence.beforeReport, report)
    && registeredEvidence.stableBeforeReport === true
    && JSON.stringify(claim.registeredRepositoryEvidence) === JSON.stringify(registeredEvidence.start)
    && JSON.stringify(registeredEvidence.start) === JSON.stringify(registeredEvidence.beforeReport)
    && reportHashMatches(claim)
    && report.finalizationResponseLoss?.allPassed === true
    && report.finalizationResponseLoss.label === FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL
    && report.finalizationResponseLoss.sampleCount === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && report.finalizationResponseLoss.expectedSampleCount === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && report.finalizationResponseLoss.sampleIntervalMs === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS
    && report.finalizationResponseLoss.recoveryLabel === expectedRecoveryLabel
    && report.finalizationResponseLoss.recoveryAttemptCount === 2
    && report.finalizationResponseLoss.transportRecoveryCount === 1
    && report.finalizationResponseLoss.acknowledgedBatchSequence === audit?.acknowledgedBatchSequence
    && report.finalizationResponseLoss.finalizationToken === audit?.finalization?.token
    && report.finalizationResponseLoss.responseLossInjected === true
    && report.finalizationResponseLoss.responseLossTransport === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && report.finalizationResponseLoss.responseLossHarnessToken === audit?.finalization?.responseLossHarnessToken
    && report.finalizationResponseLoss.rendererResponseLossRecoveryCount === 1
    && report.finalizationResponseLoss.receiptReleased === true
    && report.finalizationResponseLoss.remainingReceiptCount === 0
    && report.memorySamplerAuditsPassed === true
    && Array.isArray(report.memorySamplerAudits)
    && report.memorySamplerAudits.length === 1
    && Array.isArray(report.memorySamplerCleanupAudits)
    && report.memorySamplerCleanupAudits.length === 0
    && Array.isArray(report.captureFailureAudits)
    && report.captureFailureAudits.length === 0
    && audit?.allPassed === true
    && audit.label === FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL
    && audit.sampleCount === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && audit.expectedSampleCount === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && audit.sampleIntervalMs === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS
    && audit.transportRecoveryCount === 1
    && audit.transportRoundTrips === audit.batchCount + audit.transportRecoveryCount + 5
    && audit.finalization?.alreadyAbsent === true
    && audit.finalization?.responseLossInjected === true
    && audit.finalization?.responseLossTransport === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && audit.finalization?.release?.responseLossInjected === true
    && samplerFinalizationIsProven(report, audit)
    && memorySamplerAuditsPass(report, [[
      FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL,
      FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
      false,
    ]], FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS)
    && report.snapshotTransport?.allPassed === true
    && report.snapshotTransport.recoveryCount === 1
    && report.snapshotTransport.mainContextRecoveryCount === 0
    && report.snapshotTransport.rendererResponseLossRecoveryCount === 1
    && report.snapshotTransport.maxRecoveryCount === 0
    && report.snapshotTransport.maxRendererResponseLossRecoveryCount === 1
    && JSON.stringify(report.snapshotTransport.recoveredLabels) === JSON.stringify([expectedRecoveryLabel])
    && JSON.stringify(report.snapshotTransport.rendererResponseLossRecoveredLabels) === JSON.stringify([expectedRecoveryLabel])
    && JSON.stringify(report.snapshotTransport) === JSON.stringify(summarizeSnapshotTransport(
      report.snapshotAttempts,
      0,
      1
    ))
    && report.benchmarkWindowStateAudit?.allPassed === true
    && report.benchmarkWindowStateAudit.correctionCount === 0
    && report.benchmarkWindowStateAudit.excursionCount === 0
}

function loadAuthorizingDiagnostic(rawPath, changedIdentity, runner) {
  const path = resolve(String(rawPath ?? ''))
  if (!rawPath || !existsSync(path)) {
    throw new Error('--diagnostic-report must point to the unique passing strict candidate diagnostic')
  }
  const bytes = readFileSync(path)
  const report = JSON.parse(bytes.toString('utf8'))
  const reportIdentity = {
    git: report.git,
    source: {
      fileCount: report.source?.fileCount,
      manifestSha256: report.source?.manifestSha256,
    },
    build: {
      fileCount: report.build?.fileCount,
      manifestSha256: report.build?.manifestSha256,
    },
  }
  if (report.schemaVersion !== `${SCHEMA_VERSION}-diagnostic-v1`
    || report.runId !== CONFIRMATORY_DIAGNOSTIC_RUN_ID
    || basename(path) !== `${CONFIRMATORY_DIAGNOSTIC_RUN_ID}.json`
    || report.phase !== 'changed'
    || report.mode !== 'diagnostic'
    || report.proofEligible !== false
    || report.complete !== true
    || report.allPassed !== true
    || !diagnosticSourceIntegrityIsProven(report, runner)
    || report.runtimeMainIdentity?.allPassed !== true
    || !diagnosticCleanupIsProven(report)
    || report.snapshotTransport?.allPassed !== true
    || JSON.stringify(report.snapshotTransport) !== JSON.stringify(summarizeSnapshotTransport(
      report.snapshotAttempts,
      REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET
    ))
    || report.benchmarkWindowStateAudit?.allPassed !== true
    || JSON.stringify(report.benchmarkWindowStateAudit) !== JSON.stringify(summarizeBenchmarkWindowStateAudit(
      report.benchmarkWindowStateAudit,
      REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET
    ))
    || !regularMemorySamplerAuditsPass(report)
    || !memoryEvidenceIsAdmissible('changed', summarizeIndependentMemoryEvidence(
      report.independent?.rssWarmupTimeline ?? [],
      report.independent?.rssTimeline ?? [],
      DEFAULT_RSS_WARMUP_SAMPLE_COUNT,
      DEFAULT_SAMPLE_COUNT,
      DEFAULT_SAMPLE_INTERVAL_MS
    ))
    || JSON.stringify(report.independent?.memoryEvidence) !== JSON.stringify(summarizeIndependentMemoryEvidence(
      report.independent?.rssWarmupTimeline ?? [],
      report.independent?.rssTimeline ?? [],
      DEFAULT_RSS_WARMUP_SAMPLE_COUNT,
      DEFAULT_SAMPLE_COUNT,
      DEFAULT_SAMPLE_INTERVAL_MS
    ))
    || report.independent?.mainInteractionCompleted !== true
    || report.independent?.mainInteractionPassed !== true
    || report.independent?.resourcesReturned !== true
    || !reportHashMatches(report)
    || JSON.stringify(reportIdentity) !== JSON.stringify(changedIdentity)) {
    throw new Error('Authorizing diagnostic is incomplete, failing, wrong-runner, wrong-source, or hash-invalid')
  }
  return {
    path,
    runId: report.runId,
    reportSha256: report.reportSha256,
    fileSha256: sha256(bytes),
    finishedAt: report.finishedAt,
  }
}

function freezeExperiment(args) {
  const experimentId = String(args['experiment-id'] ?? '').trim()
  if (experimentId !== CONFIRMATORY_EXPERIMENT_ID) {
    throw new Error(`--experiment-id must equal the pre-registered ${CONFIRMATORY_EXPERIMENT_ID}`)
  }
  const baselineRoot = canonicalRepositoryRoot(args['baseline-root'], '--baseline-root')
  const changedRoot = canonicalRepositoryRoot(args['changed-root'], '--changed-root')
  if (baselineRoot === changedRoot) throw new Error('Frozen baseline and changed roots must be distinct')
  const manifestPath = resolve(String(args.report ?? `artifacts/r9-floating-surface-performance/${experimentId}-experiment.json`))
  if (basename(manifestPath) !== `${experimentId}-experiment.json`) {
    throw new Error(`--report filename must equal ${experimentId}-experiment.json`)
  }
  const artifactDirectory = dirname(manifestPath)
  const ledgerPath = resolve(artifactDirectory, `${experimentId}-attempts.jsonl`)
  const lockPath = resolve(artifactDirectory, `${experimentId}.lock`)
  for (const path of [manifestPath, ledgerPath, lockPath]) {
    if (existsSync(path)) throw new Error(`Refusing to overwrite frozen experiment state: ${path}`)
  }
  const runner = runnerEvidence()
  const rootRunners = {
    baseline: runnerEvidenceAtRoot(baselineRoot),
    changed: runnerEvidenceAtRoot(changedRoot),
  }
  if (rootRunners.baseline.sha256 !== runner.sha256 || rootRunners.changed.sha256 !== runner.sha256) {
    throw new Error('Both frozen roots must contain the exact runner used to freeze the experiment')
  }
  for (const root of [baselineRoot, changedRoot]) {
    if (!existsSync(resolve(root, APP_MAIN))) throw new Error(`Missing ${APP_MAIN} in frozen root ${root}`)
  }
  const phases = {
    baseline: frozenPhaseIdentity(repositoryEvidence(baselineRoot)),
    changed: frozenPhaseIdentity(repositoryEvidence(changedRoot)),
  }
  const authorizingDiagnostic = loadAuthorizingDiagnostic(args['diagnostic-report'], phases.changed, runner)
  const manifest = writeImmutableJson(manifestPath, {
    schemaVersion: EXPERIMENT_SCHEMA_VERSION,
    experimentId,
    createdAt: new Date().toISOString(),
    complete: true,
    artifactDirectory,
    ledgerPath,
    lockPath,
    runner,
    rootRunners,
    authorizingDiagnostic,
    phases,
    workload: fixedWorkloadContract(),
    slots: fixedAttemptSlots(experimentId, artifactDirectory),
  })
  mkdirSync(artifactDirectory, { recursive: true })
  closeSync(openSync(ledgerPath, 'wx'))
  console.log(JSON.stringify({
    allPassed: true,
    experimentId,
    manifest: manifestPath,
    manifestSha256: manifest.reportSha256,
    ledger: ledgerPath,
    slotCount: manifest.slots.length,
  }, null, 2))
}

function loadFrozenExperiment(rawPath) {
  const path = resolve(String(rawPath ?? ''))
  if (!rawPath || !existsSync(path)) throw new Error('--experiment-manifest must point to the frozen experiment manifest')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (manifest.schemaVersion !== EXPERIMENT_SCHEMA_VERSION
    || manifest.experimentId !== CONFIRMATORY_EXPERIMENT_ID
    || manifest.complete !== true
    || !reportHashMatches(manifest)) {
    throw new Error('Frozen experiment manifest is incomplete, stale-schema, wrong-experiment, or hash-invalid')
  }
  const artifactDirectory = dirname(path)
  if (manifest.artifactDirectory !== artifactDirectory
    || manifest.ledgerPath !== resolve(artifactDirectory, `${manifest.experimentId}-attempts.jsonl`)
    || manifest.lockPath !== resolve(artifactDirectory, `${manifest.experimentId}.lock`)
    || JSON.stringify(manifest.slots) !== JSON.stringify(fixedAttemptSlots(manifest.experimentId, artifactDirectory))
    || JSON.stringify(manifest.workload) !== JSON.stringify(fixedWorkloadContract())) {
    throw new Error('Frozen experiment manifest paths, slots, or workload were not canonical')
  }
  if (!existsSync(manifest.ledgerPath)) throw new Error('Frozen attempt ledger is missing')
  const authorizingDiagnostic = loadAuthorizingDiagnostic(
    manifest.authorizingDiagnostic?.path,
    manifest.phases?.changed,
    manifest.runner
  )
  if (JSON.stringify(manifest.authorizingDiagnostic) !== JSON.stringify(authorizingDiagnostic)) {
    throw new Error('Frozen experiment is not bound to its exact passing strict candidate diagnostic')
  }
  return { path, manifest }
}

function verifyFrozenPhase(manifest, phase, evidence, runner) {
  const frozen = manifest.phases?.[phase]
  if (!frozen || JSON.stringify(frozen) !== JSON.stringify(frozenPhaseIdentity(evidence))) {
    throw new Error(`E_FROZEN_PHASE_DRIFT:${phase} source, build, git, or root differs from the pre-first-run manifest`)
  }
  if (manifest.runner?.sha256 !== runner.sha256) throw new Error('E_FROZEN_RUNNER_DRIFT:runner differs from the experiment manifest')
}

function acquireExperimentLock(manifest, runId) {
  const descriptor = openSync(manifest.lockPath, 'wx')
  writeFileSync(descriptor, `${JSON.stringify({ runId, pid: process.pid, acquiredAt: new Date().toISOString() })}\n`, 'utf8')
  return descriptor
}

function releaseExperimentLock(manifest, descriptor) {
  if (descriptor !== null) closeSync(descriptor)
  rmSync(manifest.lockPath, { force: true })
}

function readAttemptLedger(manifest) {
  return readFileSync(manifest.ledgerPath, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line)
      } catch {
        throw new Error(`Frozen attempt ledger contains invalid JSON at line ${index + 1}`)
      }
    })
}

function claimAttemptSlot(manifest, attempt) {
  const rows = readAttemptLedger(manifest)
  const claims = rows.filter(row => row.event === 'claimed')
  if (new Set(claims.map(row => row.runId)).size !== claims.length) throw new Error('Frozen attempt ledger contains duplicate slot claims')
  for (const claim of claims) {
    const outcomes = rows.filter(row => (row.event === 'completed' || row.event === 'failed')
      && row.runId === claim.runId)
    if (outcomes.length !== 1
      || outcomes[0].sequence !== claim.sequence
      || outcomes[0].manifestSha256 !== manifest.reportSha256
      || !/^[a-f0-9]{64}$/u.test(outcomes[0].reportSha256)) {
      throw new Error(`Frozen attempt ledger has no exact terminal outcome for ${claim.runId}`)
    }
    if (outcomes[0].event !== 'completed') {
      throw new Error(`Frozen experiment stopped after failed slot ${claim.runId}`)
    }
  }
  const expected = manifest.slots[claims.length]
  if (!expected || expected.runId !== attempt.runId || expected.phase !== attempt.phase || expected.index !== attempt.index) {
    throw new Error(`Attempt slot is not the next frozen serial slot; expected ${expected?.runId ?? 'none'}`)
  }
  const claim = {
    event: 'claimed',
    sequence: expected.sequence,
    runId: attempt.runId,
    phase: attempt.phase,
    index: attempt.index,
    manifestSha256: manifest.reportSha256,
    pid: process.pid,
    at: new Date().toISOString(),
  }
  appendFileSync(manifest.ledgerPath, `${JSON.stringify(claim)}\n`, 'utf8')
  return claim
}

function recordAttemptOutcome(manifest, claim, status, reportPath, reportSha256, failure = null) {
  if (!/^[a-f0-9]{64}$/u.test(reportSha256)) throw new Error('Attempt outcome requires the immutable report SHA-256')
  appendFileSync(manifest.ledgerPath, `${JSON.stringify({
    event: status,
    sequence: claim.sequence,
    runId: claim.runId,
    manifestSha256: manifest.reportSha256,
    reportPath,
    reportSha256,
    failure,
    at: new Date().toISOString(),
  })}\n`, 'utf8')
}

function sleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms)
  })
}

function monotonicNowMs() {
  return Number(process.hrtime.bigint()) / 1_000_000
}

async function waitForMonotonicDeadline(deadlineMs, signal) {
  while (true) {
    if (signal?.aborted) throw new Error('E_BENCH_SAMPLE_ABORTED:fixed sampler was aborted')
    const remainingMs = deadlineMs - monotonicNowMs()
    if (remainingMs <= 0) return
    await sleep(Math.min(remainingMs, 25))
  }
}

function round(value, digits = 3) {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function percentile(values, percentileValue) {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(percentileValue * sorted.length) - 1))
  return round(sorted[index])
}

function summarizeDurations(values) {
  const finite = values.filter(Number.isFinite)
  return {
    count: finite.length,
    minMs: finite.length ? round(Math.min(...finite)) : null,
    medianMs: percentile(finite, 0.5),
    p95Ms: percentile(finite, 0.95),
    maxMs: finite.length ? round(Math.max(...finite)) : null,
  }
}

function summarizeFixedDeadlineSchedule(rows, {
  expectedIntervalMs,
  firstScheduledOffsetMs = expectedIntervalMs,
  warningToleranceMs = SAMPLE_LATE_TOLERANCE_MS,
  hardLimitMs = SAMPLE_LATE_HARD_LIMIT_MS,
  outlierRatio = SAMPLE_LATE_OUTLIER_RATIO,
} = {}) {
  const lateness = rows.map(row => row.schedule?.latenessMs)
  const finiteLateness = lateness.filter(Number.isFinite)
  const maxOutlierCount = Math.max(1, Math.floor(rows.length * outlierRatio))
  const outlierCount = finiteLateness.filter(value => value > warningToleranceMs).length
  const latenessSummary = {
    ...summarizeDurations(finiteLateness),
    p99Ms: percentile(finiteLateness, 0.99),
  }
  const shapePassed = rows.length > 0 && rows.every((row, index) => (
    row.schedule?.index === index
    && row.schedule?.scheduledOffsetMs === firstScheduledOffsetMs + index * expectedIntervalMs
    && Number.isFinite(row.schedule?.startedOffsetMs)
    && Number.isFinite(row.schedule?.captureDurationMs)
    && Number.isFinite(row.schedule?.latenessMs)
    && row.schedule.latenessMs >= 0
  ))
  const hardLimitPassed = finiteLateness.length === rows.length
    && finiteLateness.every(value => value <= hardLimitMs)
  const p99Passed = latenessSummary.p99Ms !== null && latenessSummary.p99Ms <= warningToleranceMs
  const outlierBudgetPassed = outlierCount <= maxOutlierCount
  return {
    allPassed: shapePassed && hardLimitPassed && p99Passed && outlierBudgetPassed,
    expectedIntervalMs,
    firstScheduledOffsetMs,
    warningToleranceMs,
    hardLimitMs,
    outlierRatio,
    maxOutlierCount,
    outlierCount,
    lateness: latenessSummary,
    shapePassed,
    hardLimitPassed,
    p99Passed,
    outlierBudgetPassed,
  }
}

function summarizeFrames(timestamps) {
  const durations = timestamps.slice(1).map((value, index) => value - timestamps[index]).filter(value => value > 0)
  const refreshIntervalMs = percentile(durations, 0.5) ?? 1000 / 60
  const missedThresholdMs = refreshIntervalMs * 1.5
  const missedFrames = durations.filter(value => value > missedThresholdMs).length
  return {
    ...summarizeDurations(durations),
    rawFrameDurationsMs: durations.map(value => round(value)),
    refreshIntervalMs: round(refreshIntervalMs),
    missedFrameRatio: durations.length ? round(missedFrames / durations.length, 6) : 0,
    missedFrames,
    missedThresholdMs: round(missedThresholdMs),
  }
}

function tCritical95(degreesOfFreedom) {
  const values = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
    2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042,
  ]
  return values[degreesOfFreedom - 1] ?? 1.96
}

function summarizeRssSlope(timeline, valueKey = 'totalRssMiB') {
  if (!Array.isArray(timeline) || timeline.length < 3) return { slopeMiBPerMin: null, ci95UpperMiBPerMin: null }
  const startedAt = timeline[0].at
  const samples = timeline
    .map(row => ({ x: (row.at - startedAt) / 60_000, y: row[valueKey] }))
    .filter(row => Number.isFinite(row.x) && Number.isFinite(row.y))
  if (samples.length < 3) return { slopeMiBPerMin: null, ci95UpperMiBPerMin: null }
  const xMean = samples.reduce((sum, row) => sum + row.x, 0) / samples.length
  const yMean = samples.reduce((sum, row) => sum + row.y, 0) / samples.length
  const sxx = samples.reduce((sum, row) => sum + ((row.x - xMean) ** 2), 0)
  if (sxx === 0) return { slopeMiBPerMin: null, ci95UpperMiBPerMin: null }
  const slope = samples.reduce((sum, row) => sum + ((row.x - xMean) * (row.y - yMean)), 0) / sxx
  const intercept = yMean - slope * xMean
  const squaredError = samples.reduce((sum, row) => sum + ((row.y - (intercept + slope * row.x)) ** 2), 0)
  const standardError = Math.sqrt((squaredError / (samples.length - 2)) / sxx)
  const upper = slope + tCritical95(samples.length - 2) * standardError
  return { slopeMiBPerMin: round(slope, 6), ci95UpperMiBPerMin: round(upper, 6) }
}

function finiteMetric(value, label) {
  if (!Number.isFinite(value)) throw new Error(`Missing finite metric: ${label}`)
  return value
}

function discreteActionBudget(baseline, candidate) {
  return candidate <= baseline * 1.10 + 4
}

function systemMetricsHardLimitPassed(candidateRuns) {
  return candidateRuns.every(candidate => candidate <= SYSTEM_METRICS_MAX_P95_MS)
}

function systemMetricsRelativeBudget(baseline, candidate) {
  return candidate <= baseline * 1.10 + 4
}

function systemMetricsRelativeMedianBudget(baselineRuns, candidateRuns) {
  return systemMetricsRelativeBudget(percentile(baselineRuns, 0.5), percentile(candidateRuns, 0.5))
}

function phaseSampleLatenessIsFatal(phase, latenessMs) {
  return phase === 'changed' && latenessMs > SAMPLE_LATE_HARD_LIMIT_MS
}

function extractRunMetrics(report) {
  const rssValues = report.independent.rssTimeline.map(row => finiteMetric(row.totalRssMiB, `${report.runId}:rss`))
  const privateValues = report.independent.rssTimeline.map(row => finiteMetric(row.totalPrivateMiB, `${report.runId}:privateBytes`))
  const rssSlope = summarizeRssSlope(report.independent.rssTimeline)
  const privateSlope = summarizeRssSlope(report.independent.rssTimeline, 'totalPrivateMiB')
  const discrete = {
    'local.openMs': finiteMetric(report.local.actions.openMs, `${report.runId}:local.openMs`),
    'local.recallMs': finiteMetric(report.local.actions.recallMs, `${report.runId}:local.recallMs`),
    'local.closeMs': finiteMetric(report.local.actions.closeMs, `${report.runId}:local.closeMs`),
    'local.resizeToPaintP95Ms': finiteMetric(report.local.actions.resizeToPaint.p95Ms, `${report.runId}:local.resizeToPaint.p95Ms`),
    'independent.openP95Ms': finiteMetric(report.independent.actions.open.p95Ms, `${report.runId}:independent.open.p95Ms`),
    'independent.closeP95Ms': finiteMetric(report.independent.actions.close.p95Ms, `${report.runId}:independent.close.p95Ms`),
    'independent.minimizeMs': finiteMetric(report.independent.actions.minimizeMs, `${report.runId}:independent.minimizeMs`),
    'independent.restoreMs': finiteMetric(report.independent.actions.restoreMs, `${report.runId}:independent.restoreMs`),
    'independent.resizeMs': finiteMetric(report.independent.actions.resizeMs, `${report.runId}:independent.resizeMs`),
    'systemMetrics.sampleP95Ms': finiteMetric(report.systemMetrics.sampleDurations.p95Ms, `${report.runId}:systemMetrics.sampleP95Ms`),
  }
  const appBefore = report.topology.appBefore
  const appFinal = report.topology.appFinal
  const finalRendererPidDelta = appFinal.app.rendererPids.filter(pid => !appBefore.app.rendererPids.includes(pid))
  return {
    discrete,
    frameP95Ms: finiteMetric(report.local.actions.resizeFrames.p95Ms, `${report.runId}:frame.p95Ms`),
    refreshIntervalMs: finiteMetric(report.local.actions.resizeFrames.refreshIntervalMs, `${report.runId}:refreshIntervalMs`),
    missedFrameRatio: finiteMetric(report.local.actions.resizeFrames.missedFrameRatio, `${report.runId}:missedFrameRatio`),
    rssMedianMiB: finiteMetric(percentile(rssValues, 0.5), `${report.runId}:rssMedianMiB`),
    rssP95MiB: finiteMetric(percentile(rssValues, 0.95), `${report.runId}:rssP95MiB`),
    rssSlopeMiBPerMin: finiteMetric(rssSlope.slopeMiBPerMin, `${report.runId}:rssSlopeMiBPerMin`),
    rssSlopeUpperMiBPerMin: finiteMetric(rssSlope.ci95UpperMiBPerMin, `${report.runId}:rssSlopeUpperMiBPerMin`),
    privateMedianMiB: finiteMetric(percentile(privateValues, 0.5), `${report.runId}:privateMedianMiB`),
    privateP95MiB: finiteMetric(percentile(privateValues, 0.95), `${report.runId}:privateP95MiB`),
    privateSlopeMiBPerMin: finiteMetric(privateSlope.slopeMiBPerMin, `${report.runId}:privateSlopeMiBPerMin`),
    privateSlopeUpperMiBPerMin: finiteMetric(privateSlope.ci95UpperMiBPerMin, `${report.runId}:privateSlopeUpperMiBPerMin`),
    longTaskOver100MsCount: finiteMetric(
      report.local.actions.resizeLongTasks.over100MsCount + report.local.actions.closeLongTasks.over100MsCount,
      `${report.runId}:interactionLongTasks.over100MsCount`
    ),
    systemMetrics: {
      sampleP95Ms: finiteMetric(report.systemMetrics.sampleDurations.p95Ms, `${report.runId}:systemMetrics.sampleP95Ms`),
      contractsPassed: report.systemMetrics.contractsPassed === true,
      mainWindowStayedInteractive: report.systemMetrics.mainWindowStayedInteractive === true,
      topologyStable: report.systemMetrics.topologyStable === true,
      capabilities: report.systemMetrics.capabilities,
    },
    benchmarkWindowStayedInteractive: report.local.mainWindowStayedInteractive === true
      && report.systemMetrics.mainWindowStayedInteractive === true,
    runPassed: report.allPassed === true,
    transientResourcesPassed: Object.values(report.local.resourceReturnDelta).every(value => value === 0)
      && report.local.browserWindowDelta === 0
      && report.local.rendererPidDelta.length === 0
      && report.local.browserPopoutRecordDelta === 0
      && report.local.singleMountedOwnerAcrossTransition === true
      && report.local.domIdentityStableAcrossCycle === true
      && report.independent.memoryEvidence?.allPassed === true
      && report.independent.resourcesReturned === true
      && report.independent.mainInteractionPassed === true
      && report.local.mainWindowStayedInteractive === true
      && report.systemMetrics.mainWindowStayedInteractive === true
      && appFinal.windows.length === appBefore.windows.length
      && finalRendererPidDelta.length === 0,
  }
}

function metricWorkingSetKiB(metric) {
  const raw = metric?.memory?.workingSetSize
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null
}

function metricPrivateBytesKiB(metric) {
  const raw = metric?.memory?.privateBytes
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null
}

function metricMemoryMiB(metric) {
  const rawWorkingSetSizeKiB = metricWorkingSetKiB(metric)
  return rawWorkingSetSizeKiB === null ? null : round(rawWorkingSetSizeKiB / 1024, 6)
}

function metricPrivateMemoryMiB(metric) {
  const rawPrivateBytesKiB = metricPrivateBytesKiB(metric)
  return rawPrivateBytesKiB === null ? null : round(rawPrivateBytesKiB / 1024, 6)
}

function windowRole(windowRecord) {
  try {
    const url = new URL(windowRecord.url)
    const popoutId = url.searchParams.get('r8Popout')
    if (!popoutId) return 'main-window'
    const surface = url.searchParams.get('surface') ?? 'unknown'
    const target = url.searchParams.get('target') ?? 'unknown'
    if (surface === 'monitor' && INDEPENDENT_WINDOW_TOOLS.includes(target)) return `independent:${target}`
    return `popout:${surface}:${target}`
  } catch {
    return 'unresolved-window'
  }
}

function normalizeWindowRecord(windowRecord) {
  return {
    ...windowRecord,
    role: windowRole(windowRecord),
    rendererPid: windowRecord.osProcessId,
  }
}

function processRole(metric, windows, mainPid) {
  if (metric.pid === mainPid) return 'main'
  const type = String(metric.type ?? 'unknown').toLowerCase()
  if (type === 'tab') {
    const ownerRoles = windows
      .filter(windowRecord => windowRecord.rendererPid === metric.pid)
      .map(windowRecord => windowRecord.role)
      .sort()
    return ownerRoles.length > 0 ? `renderer:${ownerRoles.join('+')}` : 'renderer:unowned'
  }
  if (type === 'gpu') return 'gpu'
  const service = String(metric.serviceName ?? metric.name ?? '').trim().toLowerCase()
  if (type === 'utility' && /network/iu.test(service)) return 'network-utility'
  return service ? `${type}:${service}` : type
}

function summarizeAppMetrics(metrics, rawWindows = [], mainPid = null) {
  const windows = rawWindows.map(normalizeWindowRecord).sort((left, right) => left.id - right.id)
  const rows = metrics.map(metric => ({
    pid: metric.pid,
    type: metric.type,
    role: processRole(metric, windows, mainPid),
    creationTime: metric.creationTime ?? null,
    name: metric.name ?? null,
    serviceName: metric.serviceName ?? null,
    rawWorkingSetSizeKiB: metricWorkingSetKiB(metric),
    rssMiB: metricMemoryMiB(metric),
    rawPrivateBytesKiB: metricPrivateBytesKiB(metric),
    privateMiB: metricPrivateMemoryMiB(metric),
  })).sort((left, right) => left.pid - right.pid)
  const metricPids = new Set(rows.map(row => row.pid))
  const rendererRows = rows.filter(row => String(row.type).toLowerCase() === 'tab')
  const ownershipAmbiguities = [
    ...rendererRows
      .filter(row => !windows.some(windowRecord => windowRecord.rendererPid === row.pid))
      .map(row => ({ kind: 'renderer-without-window', pid: row.pid })),
    ...windows
      .filter(windowRecord => !metricPids.has(windowRecord.rendererPid))
      .map(windowRecord => ({ kind: 'window-without-process-metric', windowId: windowRecord.id, rendererPid: windowRecord.rendererPid })),
  ]
  const hasCompleteWorkingSet = rows.every(row => Number.isFinite(row.rawWorkingSetSizeKiB))
  const totalRawWorkingSetSizeKiB = hasCompleteWorkingSet
    ? rows.reduce((sum, row) => sum + row.rawWorkingSetSizeKiB, 0)
    : null
  const hasCompletePrivateBytes = rows.every(row => Number.isFinite(row.rawPrivateBytesKiB))
  const totalRawPrivateBytesKiB = hasCompletePrivateBytes
    ? rows.reduce((sum, row) => sum + row.rawPrivateBytesKiB, 0)
    : null
  return {
    processCount: rows.length,
    rendererPids: rendererRows.map(row => row.pid).sort((a, b) => a - b),
    rows,
    windows,
    ownershipAmbiguities,
    totalRawWorkingSetSizeKiB,
    totalRssMiB: totalRawWorkingSetSizeKiB === null ? null : round(totalRawWorkingSetSizeKiB / 1024, 6),
    totalRawPrivateBytesKiB,
    totalPrivateMiB: totalRawPrivateBytesKiB === null ? null : round(totalRawPrivateBytesKiB / 1024, 6),
  }
}

function processSetSignature(sample) {
  return JSON.stringify(sample.rows.map(row => ({
    pid: row.pid,
    creationTime: row.creationTime,
    type: row.type,
    role: row.role,
  })))
}

function rendererSetSignature(sample) {
  return JSON.stringify(sample.rows
    .filter(row => String(row.type).toLowerCase() === 'tab')
    .map(row => ({ pid: row.pid, creationTime: row.creationTime })))
}

function browserSetSignature(sample) {
  return JSON.stringify(sample.rows
    .filter(row => String(row.type).toLowerCase() === 'browser')
    .map(row => ({ pid: row.pid, creationTime: row.creationTime })))
}

function windowRoleSignature(sample) {
  return JSON.stringify(sample.windows.map(windowRecord => ({ role: windowRecord.role, rendererPid: windowRecord.rendererPid })).sort((left, right) => (
    left.role.localeCompare(right.role) || left.rendererPid - right.rendererPid
  )))
}

function windowIdentitySignature(sample) {
  return JSON.stringify(sample.windows.map(windowRecord => ({
    id: windowRecord.id,
    role: windowRecord.role,
    rendererPid: windowRecord.rendererPid,
    webContentsId: windowRecord.webContentsId,
  })))
}

function buildMemoryCurves(timeline) {
  const byPid = new Map()
  const byRole = new Map()
  for (const sample of timeline) {
    const roleTotals = new Map()
    for (const row of sample.rows) {
      const identity = `${row.pid}:${row.creationTime}`
      const pidCurve = byPid.get(identity) ?? {
        pid: row.pid,
        creationTime: row.creationTime,
        type: row.type,
        role: row.role,
        samples: [],
      }
      pidCurve.samples.push({
        at: sample.at,
        rawWorkingSetSizeKiB: row.rawWorkingSetSizeKiB,
        rssMiB: row.rssMiB,
        rawPrivateBytesKiB: row.rawPrivateBytesKiB,
        privateMiB: row.privateMiB,
        role: row.role,
        type: row.type,
      })
      byPid.set(identity, pidCurve)
      const roleTotal = roleTotals.get(row.role) ?? { workingSetKiB: 0, privateBytesKiB: 0 }
      roleTotal.workingSetKiB += row.rawWorkingSetSizeKiB
      roleTotal.privateBytesKiB += row.rawPrivateBytesKiB
      roleTotals.set(row.role, roleTotal)
    }
    for (const [role, totals] of roleTotals) {
      const roleCurve = byRole.get(role) ?? { role, samples: [] }
      roleCurve.samples.push({
        at: sample.at,
        rawWorkingSetSizeKiB: totals.workingSetKiB,
        rssMiB: round(totals.workingSetKiB / 1024, 6),
        rawPrivateBytesKiB: totals.privateBytesKiB,
        privateMiB: round(totals.privateBytesKiB / 1024, 6),
      })
      byRole.set(role, roleCurve)
    }
  }
  return {
    total: timeline.map(sample => ({
      at: sample.at,
      rawWorkingSetSizeKiB: sample.totalRawWorkingSetSizeKiB,
      rssMiB: sample.totalRssMiB,
      rawPrivateBytesKiB: sample.totalRawPrivateBytesKiB,
      privateMiB: sample.totalPrivateMiB,
    })),
    byPid: [...byPid.values()].sort((left, right) => left.pid - right.pid || left.creationTime - right.creationTime),
    byRole: [...byRole.values()].sort((left, right) => left.role.localeCompare(right.role)),
  }
}

function summarizeMemoryTimeline(timeline, options = {}) {
  const expectedSampleCount = options.expectedSampleCount ?? null
  const minimumSampleCount = options.minimumSampleCount ?? expectedSampleCount ?? 3
  const expectedSampleIntervalMs = options.expectedSampleIntervalMs ?? null
  const requireTopologyStable = options.requireTopologyStable ?? true
  const requireWindowIdentityStable = options.requireWindowIdentityStable ?? true
  const reference = timeline[0] ?? null
  const processSignatures = timeline.map(processSetSignature)
  const browserSignatures = timeline.map(browserSetSignature)
  const rendererSignatures = timeline.map(rendererSetSignature)
  const windowRoleSignatures = timeline.map(windowRoleSignature)
  const windowIdentitySignatures = timeline.map(windowIdentitySignature)
  const intervals = timeline.slice(1).map((sample, index) => sample.at - timeline[index].at)
  const completeSamples = timeline.every(sample => (
    Number.isFinite(sample.at)
    && Number.isFinite(sample.totalRawWorkingSetSizeKiB)
    && Number.isFinite(sample.totalRssMiB)
    && Number.isFinite(sample.totalRawPrivateBytesKiB)
    && Number.isFinite(sample.totalPrivateMiB)
    && Array.isArray(sample.rows)
    && sample.rows.length === sample.processCount
    && sample.rows.every(row => Number.isFinite(row.pid)
      && Number.isFinite(row.creationTime)
      && Number.isFinite(row.rawWorkingSetSizeKiB)
      && Number.isFinite(row.rssMiB)
      && Number.isFinite(row.rawPrivateBytesKiB)
      && Number.isFinite(row.privateMiB))
    && Array.isArray(sample.windows)
  ))
  const strictlyIncreasingTimestamps = intervals.every(interval => interval > 0)
  const browserSetStable = reference !== null
    && reference.rows.filter(row => String(row.type).toLowerCase() === 'browser').length === 1
    && browserSignatures.every(signature => signature === browserSignatures[0])
  const processSetReturned = reference !== null && processSignatures.at(-1) === processSignatures[0]
  const rendererSetStable = reference !== null && rendererSignatures.every(signature => signature === rendererSignatures[0])
  const windowCountStable = reference !== null && timeline.every(sample => sample.windowCount === reference.windowCount)
  const windowRoleSetStable = reference !== null && windowRoleSignatures.every(signature => signature === windowRoleSignatures[0])
  const windowIdentityStable = reference !== null && windowIdentitySignatures.every(signature => signature === windowIdentitySignatures[0])
  const ownershipUnambiguous = timeline.every(sample => sample.ownershipAmbiguities.length === 0)
  const sampleCountPassed = expectedSampleCount === null
    ? timeline.length >= minimumSampleCount
    : timeline.length === expectedSampleCount
  const cadence = expectedSampleIntervalMs === null
    ? null
    : summarizeFixedDeadlineSchedule(timeline, { expectedIntervalMs: expectedSampleIntervalMs })
  const checks = [
    { id: 'samples:count', candidate: timeline.length, expected: expectedSampleCount, minimum: minimumSampleCount, passed: sampleCountPassed },
    { id: 'samples:complete-working-set-and-private-bytes', passed: completeSamples },
    { id: 'samples:strictly-increasing-timestamps', passed: strictlyIncreasingTimestamps },
    {
      id: 'samples:monotonic-fixed-deadlines',
      expectedIntervalMs: expectedSampleIntervalMs,
      toleranceMs: SAMPLE_LATE_TOLERANCE_MS,
      hardLimitMs: SAMPLE_LATE_HARD_LIMIT_MS,
      passed: cadence?.allPassed ?? true,
    },
    { id: 'topology:renderer-ownership-unambiguous', passed: ownershipUnambiguous },
  ]
  if (requireTopologyStable) {
    checks.push(
      { id: 'topology:browser-set-stable', passed: browserSetStable },
      { id: 'topology:process-set-returned', passed: processSetReturned },
      { id: 'topology:renderer-set-stable', passed: rendererSetStable },
      { id: 'topology:window-count-stable', passed: windowCountStable },
      { id: 'topology:window-role-set-stable', passed: windowRoleSetStable }
    )
    if (requireWindowIdentityStable) checks.push({ id: 'topology:window-identity-stable', passed: windowIdentityStable })
  }
  return {
    sampleCount: timeline.length,
    expectedSampleCount,
    minimumSampleCount,
    durationMs: reference && timeline.length > 1 ? timeline.at(-1).at - reference.at : 0,
    intervalMs: summarizeDurations(intervals),
    cadence,
    reference: reference
      ? {
          processSet: JSON.parse(processSignatures[0]),
          rendererPids: reference.rendererPids,
          rendererSet: JSON.parse(rendererSignatures[0]),
          windows: reference.windows,
        }
      : null,
    observed: {
      processSetSignatureCount: new Set(processSignatures).size,
      rendererSetSignatureCount: new Set(rendererSignatures).size,
      windowCountValues: [...new Set(timeline.map(sample => sample.windowCount))],
      windowRoleSignatureCount: new Set(windowRoleSignatures).size,
      windowIdentitySignatureCount: new Set(windowIdentitySignatures).size,
      ownershipAmbiguities: timeline.flatMap((sample, sampleIndex) => sample.ownershipAmbiguities.map(value => ({ sampleIndex, ...value }))),
    },
    curves: buildMemoryCurves(timeline),
    checks,
    allPassed: checks.every(check => check.passed),
  }
}

function sortedWindowRoles(sample) {
  return sample.windows.map(windowRecord => windowRecord.role).sort()
}

function summarizeSoakTopology(appWarmTopology, warmupTimeline, mixedTimeline, independentRecycles) {
  const expectedRoles = sortedWindowRoles(appWarmTopology)
  const expectedSignature = JSON.stringify(expectedRoles)
  const recycleIntervals = independentRecycles.map((recycle, index) => {
    const missingRole = `independent:${recycle.tool}`
    const gapRoles = [...expectedRoles]
    const missingRoleIndex = gapRoles.indexOf(missingRole)
    if (missingRoleIndex >= 0) gapRoles.splice(missingRoleIndex, 1)
    const bootstrapRoles = [...gapRoles, 'unresolved-window'].sort()
    return {
      index,
      startedAt: recycle.startedAt,
      finishedAt: recycle.finishedAt,
      tool: recycle.tool,
      closedWindowId: recycle.closedWindowId,
      reopenedWindowId: recycle.reopenedWindowId,
      reopenedTitle: recycle.reopenedTitle,
      missingRole,
      gapSignature: missingRoleIndex >= 0 ? JSON.stringify(gapRoles) : null,
      bootstrapSignature: missingRoleIndex >= 0 ? JSON.stringify(bootstrapRoles) : null,
    }
  })
  const recycleIntervalsPassed = recycleIntervals.every((interval, index) => (
    Number.isFinite(interval.startedAt)
    && Number.isFinite(interval.finishedAt)
    && interval.finishedAt >= interval.startedAt
    && interval.closedWindowId !== interval.reopenedWindowId
    && typeof interval.reopenedTitle === 'string'
    && interval.reopenedTitle.length > 0
    && interval.gapSignature !== null
    && interval.bootstrapSignature !== null
    && (index === 0 || recycleIntervals[index - 1].finishedAt <= interval.startedAt)
  ))
  const warmupPassed = warmupTimeline.every(sample => JSON.stringify(sortedWindowRoles(sample)) === expectedSignature)
  const mixedObservations = mixedTimeline.map((sample, sampleIndex) => {
    const roles = sortedWindowRoles(sample)
    const signature = JSON.stringify(roles)
    if (signature === expectedSignature) return { sampleIndex, at: sample.at, state: 'steady', passed: true }
    const unresolvedWindows = sample.windows.filter(windowRecord => windowRecord.role === 'unresolved-window')
    const matchingIntervals = recycleIntervals.flatMap(interval => {
      if (sample.at < interval.startedAt || sample.at > interval.finishedAt) return []
      if (signature === interval.gapSignature) return [{ ...interval, state: 'controlled-recycle-gap' }]
      const unresolved = unresolvedWindows[0]
      const nativeBootstrapPassed = signature === interval.bootstrapSignature
        && sample.windowCount === expectedRoles.length
        && unresolvedWindows.length === 1
        && unresolved.url === ''
        && unresolved.visible === false
        && unresolved.destroyed === false
        && unresolved.minimized === false
        && unresolved.title === interval.reopenedTitle
      return nativeBootstrapPassed ? [{ ...interval, state: 'controlled-recycle-bootstrap' }] : []
    })
    const match = matchingIntervals.length === 1 ? matchingIntervals[0] : null
    return {
      sampleIndex,
      at: sample.at,
      state: match?.state ?? 'invalid',
      roles,
      recycleIndex: match?.index ?? null,
      missingRole: match?.missingRole ?? null,
      passed: match !== null,
    }
  })
  const checks = [
    {
      id: 'topology:warm-reference-complete',
      candidate: expectedRoles,
      passed: expectedRoles.length > 0 && appWarmTopology.app.ownershipAmbiguities.length === 0,
    },
    { id: 'topology:warmup-exact', passed: warmupPassed },
    { id: 'topology:recycle-intervals-auditable', candidate: recycleIntervals, passed: recycleIntervalsPassed },
    { id: 'topology:mixed-controlled-transitions', passed: mixedObservations.every(row => row.passed) },
  ]
  return {
    expectedWindowCount: expectedRoles.length,
    expectedRoles,
    observedWindowCounts: {
      warmup: [...new Set(warmupTimeline.map(sample => sample.windowCount))],
      mixed: [...new Set(mixedTimeline.map(sample => sample.windowCount))],
    },
    controlledGapSamples: mixedObservations.filter(row => row.state === 'controlled-recycle-gap'),
    controlledBootstrapSamples: mixedObservations.filter(row => row.state === 'controlled-recycle-bootstrap'),
    invalidSamples: mixedObservations.filter(row => !row.passed),
    recycleIntervals,
    checks,
    allPassed: checks.every(check => check.passed),
  }
}

async function waitForMainWindow(electronApp) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const page = electronApp.windows().find(candidate => candidate.url().includes('index.html'))
    if (page) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    await sleep(100)
  }
  throw new Error('Timed out waiting for the DevHub main renderer')
}

async function readMainWindowInteractiveState(mainWindow, page) {
  const readNative = () => mainWindow.evaluate(browserWindow => ({
      focused: browserWindow.isFocused(),
      id: browserWindow.id,
      minimizable: browserWindow.isMinimizable(),
      minimizeLocked: browserWindow.__devhubFloatingSurfaceBenchmarkMinimizeLocked === true,
      minimized: browserWindow.isMinimized(),
      rendererPid: browserWindow.webContents.getOSProcessId(),
      visible: browserWindow.isVisible(),
      webContentsId: browserWindow.webContents.id,
    }))
  const nativeBefore = await readNative()
  const renderer = await page.evaluate(() => ({
    documentFocused: window.document.hasFocus(),
    visibilityState: window.document.visibilityState,
  }))
  const native = await readNative()
  const identityStable = ['id', 'rendererPid', 'webContentsId'].every(key => nativeBefore[key] === native[key])
  return { nativeBefore, native, renderer, identityStable }
}

async function ensureMainWindowInteractive(electronApp, page, { setBenchmarkBounds = false } = {}) {
  const mainWindow = await electronApp.browserWindow(page)
  const deadline = Date.now() + 5_000
  let state = null
  await mainWindow.evaluate((browserWindow, shouldSetBenchmarkBounds) => {
    if (browserWindow.__devhubFloatingSurfaceBenchmarkMinimizeLocked !== true) {
      Object.defineProperty(browserWindow, 'minimize', {
        configurable: false,
        value: () => {},
        writable: false,
      })
      Object.defineProperty(browserWindow, '__devhubFloatingSurfaceBenchmarkMinimizeLocked', {
        configurable: false,
        value: true,
        writable: false,
      })
    }
    if (browserWindow.isMinimizable()) browserWindow.setMinimizable(false)
    if (browserWindow.isMinimized()) browserWindow.restore()
    if (!browserWindow.isVisible()) browserWindow.show()
    if (shouldSetBenchmarkBounds) {
      const bounds = browserWindow.getBounds()
      browserWindow.setBounds({ x: bounds.x, y: bounds.y, width: 1240, height: 900 })
    }
    browserWindow.focus()
  }, setBenchmarkBounds)
  await page.bringToFront()
  while (Date.now() < deadline) {
    state = await readMainWindowInteractiveState(mainWindow, page)
    if (state.native.minimizeLocked && !state.native.minimizable && !state.native.minimized
      && state.native.visible && state.renderer.visibilityState === 'visible') return state
    await sleep(50)
  }
  throw new Error(`E_BENCH_WINDOW_STATE:main window is not interactive: ${JSON.stringify(state)}`)
}

function isRetryableSnapshotError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /Execution context was destroyed|most likely because of a navigation/iu.test(message)
}

function mainContextRecoveryState({
  attempt,
  maxAttempts,
  sameLiveMainProcess,
  expectedMainProcessIdentity,
  error,
  recoveryCount,
  maxRecoveryCount,
}) {
  const retryableContextReset = attempt === 1
    && maxAttempts > 1
    && sameLiveMainProcess
    && expectedMainProcessIdentity !== null
    && isRetryableSnapshotError(error)
  const canRecover = retryableContextReset && recoveryCount < maxRecoveryCount
  return {
    retryableContextReset,
    canRecover,
    recoveryBudgetExhausted: retryableContextReset && !canRecover,
  }
}

async function evaluateElectronMainTransportWithRecovery(
  electronApp,
  pageFunction,
  arg,
  runContext,
  label,
  onAttempt = () => {},
  onRecovery = () => {}
) {
  const maxAttempts = runContext.allowMainContextRecovery === true ? 2 : 1
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = new Date().toISOString()
    onAttempt()
    try {
      const value = await electronApp.evaluate(pageFunction, arg)
      if (attempt > 1) {
        const currentMainProcessIdentity = exactLiveProcessIdentities([runContext.mainProcessIdentity])[0] ?? null
        if (!sameProcessIdentity(runContext.mainProcessIdentity, currentMainProcessIdentity)) {
          throw new Error(`E_PROCESS_BIRTH_IDENTITY:${label} main process identity changed during transport recovery`)
        }
        runContext.snapshotAttempts.push({
          label,
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          status: 'passed-after-context-reset',
          mainProcessIdentity: currentMainProcessIdentity,
        })
      }
      return value
    } catch (error) {
      const sameLiveMainProcess = runContext.mainProcessIdentity !== null
        && exactLiveProcessIdentities([runContext.mainProcessIdentity]).length === 1
      const recovery = mainContextRecoveryState({
        attempt,
        maxAttempts,
        sameLiveMainProcess,
        expectedMainProcessIdentity: runContext.mainProcessIdentity,
        error,
        recoveryCount: runContext.mainContextRecoveryCount,
        maxRecoveryCount: runContext.maxMainContextRecoveriesPerRun,
      })
      if (attempt > 1 || recovery.retryableContextReset) {
        runContext.snapshotAttempts.push({
          label,
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          status: recovery.canRecover
            ? 'retryable-context-reset'
            : recovery.recoveryBudgetExhausted
              ? 'recovery-budget-exhausted'
              : 'failed',
          sameLiveMainProcess,
          expectedMainProcessIdentity: runContext.mainProcessIdentity,
          error: errorRecord(error),
        })
      }
      if (recovery.canRecover) {
        runContext.mainContextRecoveryCount += 1
        onRecovery()
        await sleep(100)
        continue
      }
      throw error
    }
  }
  throw new Error(`Unreachable Electron-main transport state: ${label}`)
}

function mainProcessIdentity(appMetrics) {
  const browserMetrics = appMetrics.filter(row => String(row.type).toLowerCase() === 'browser')
  const metric = browserMetrics.length === 1 ? browserMetrics[0] : null
  if (!metric || !Number.isFinite(metric.pid) || !Number.isFinite(metric.creationTime)) {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:main process has no exact creation identity')
  }
  return { pid: metric.pid, creationTime: metric.creationTime }
}

function ownedProcessIdentities(appMetrics) {
  const rows = appMetrics.map(metric => ({
    pid: metric.pid,
    creationTime: metric.creationTime ?? null,
    type: metric.type,
  }))
  if (!rows.every(row => Number.isFinite(row.pid) && Number.isFinite(row.creationTime))) {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:cannot prove complete owned-process identity')
  }
  return rows
}

function rememberOwnedProcesses(runContext, appMetrics) {
  const current = ownedProcessIdentities(appMetrics)
  const byIdentity = new Map((runContext.ownedProcesses ?? []).map(row => [
    `${row.pid}:${row.creationTime}`,
    row,
  ]))
  for (const row of current) byIdentity.set(`${row.pid}:${row.creationTime}`, row)
  runContext.ownedProcesses = [...byIdentity.values()]
    .sort((left, right) => left.pid - right.pid || left.creationTime - right.creationTime)
  return current
}

function sameProcessIdentity(left, right) {
  return left?.pid === right?.pid && left?.creationTime === right?.creationTime
}

function summarizeRuntimeMainIdentity(launchMetrics, launcherPid, osIdentities) {
  const browser = mainProcessIdentity(launchMetrics)
  const browserOs = osIdentities.find(row => row.pid === browser.pid) ?? null
  const launcher = osIdentities.find(row => row.pid === launcherPid) ?? null
  const checks = {
    launcherPidFinite: Number.isInteger(launcherPid) && launcherPid > 0,
    launcherObservedByOs: launcher !== null,
    launcherDistinctFromBrowser: launcherPid !== browser.pid,
    launcherAbsentFromElectronMetrics: !launchMetrics.some(row => row.pid === launcherPid),
    browserBirthMatchesOs: processBirthMatches(browser, browserOs),
  }
  return {
    allPassed: Object.values(checks).every(Boolean),
    source: 'app.getAppMetrics:Browser + Get-Process:StartTime',
    browser,
    browserOs,
    launcher,
    checks,
  }
}

function summarizeSnapshotTransport(attempts, maxRecoveryCount, maxRendererResponseLossRecoveryCount = 0) {
  const recoveredLabels = []
  const rendererResponseLossRecoveredLabels = []
  const firstAttemptCount = Array.isArray(attempts) ? attempts.filter(row => row?.attempt === 1).length : 0
  const summary = (allPassed, reason) => ({
    allPassed,
    maxRecoveryCount,
    maxRendererResponseLossRecoveryCount,
    recoveryCount: recoveredLabels.length,
    mainContextRecoveryCount: recoveredLabels.length - rendererResponseLossRecoveredLabels.length,
    rendererResponseLossRecoveryCount: rendererResponseLossRecoveredLabels.length,
    recoveryRate: firstAttemptCount === 0 ? 0 : Number((recoveredLabels.length / firstAttemptCount).toFixed(6)),
    recoveredLabels,
    rendererResponseLossRecoveredLabels,
    reason,
  })
  const fail = reason => summary(false, reason)
  if (!Number.isInteger(maxRecoveryCount) || maxRecoveryCount < 0) return fail('invalid main context recovery budget')
  if (!Number.isInteger(maxRendererResponseLossRecoveryCount) || maxRendererResponseLossRecoveryCount < 0) {
    return fail('invalid renderer response-loss recovery budget')
  }
  if (!Array.isArray(attempts) || attempts.length === 0) return fail('no snapshot attempts')
  for (let index = 0; index < attempts.length; index += 1) {
    const row = attempts[index]
    if (row.attempt === 1 && row.status === 'passed') continue
    if (row.attempt === 1 && row.status === 'recovery-budget-exhausted') {
      return fail('main context recovery limit exceeded')
    }
    const recovered = attempts[index + 1]
    if (row?.status === 'response-lost-after-renderer-context-destroyed') {
      if (!rendererResponseLossRecoveryPairIsProven(
        row,
        recovered,
        recovered?.mainProcessIdentity,
        recovered?.responseLossFinalization,
        { responseLossHarness: recovered?.responseLossHarnessCleanup }
      )) {
        return fail(`invalid renderer response-loss sequence at ${row?.label ?? index}`)
      }
      rendererResponseLossRecoveredLabels.push(row.label)
      recoveredLabels.push(row.label)
      if (rendererResponseLossRecoveredLabels.length > maxRendererResponseLossRecoveryCount) {
        return fail('renderer response-loss recovery limit exceeded')
      }
      index += 1
      continue
    }
    if (row.attempt !== 1
      || row.status !== 'retryable-context-reset'
      || row.sameLiveMainProcess !== true
      || !isRetryableSnapshotError(new Error(row.error?.message ?? ''))
      || !recovered
      || recovered.label !== row.label
      || recovered.attempt !== 2
      || recovered.status !== 'passed-after-context-reset'
      || !sameProcessIdentity(row.expectedMainProcessIdentity, recovered.mainProcessIdentity)) {
      return fail(`invalid snapshot transport sequence at ${row?.label ?? index}`)
    }
    recoveredLabels.push(row.label)
    if (recoveredLabels.length - rendererResponseLossRecoveredLabels.length > maxRecoveryCount) {
      return fail('main context recovery limit exceeded')
    }
    index += 1
  }
  return summary(true, null)
}

function independentWindowLifecycleObservation(snapshot, lifecycles) {
  const rows = lifecycles.filter(row => row.expectedOpen).map(row => {
    const observed = typeof row.windowId === 'string'
      ? snapshot.windows.find(windowRecord => windowRecord.url.includes(row.windowId)) ?? null
      : null
    const process = observed
      ? snapshot.app.rows.find(processRow => processRow.pid === observed.rendererPid) ?? null
      : null
    const identityStable = Boolean(
      observed
      && process
      && observed.id === row.identity?.browserWindowId
      && observed.webContentsId === row.identity?.webContentsId
      && observed.rendererPid === row.identity?.rendererPid
      && process.creationTime === row.identity?.rendererCreationTime
    )
    return {
      windowId: row.windowId,
      tool: row.tool,
      available: Boolean(observed),
      identityStable,
      crashedAt: row.crashedAt,
      closedAt: row.closedAt,
      observed: observed ? {
        browserWindowId: observed.id,
        webContentsId: observed.webContentsId,
        rendererPid: observed.rendererPid,
        rendererCreationTime: process?.creationTime ?? null,
      } : null,
    }
  })
  return {
    allPassed: rows.every(row => row.available && row.identityStable && row.crashedAt === null && row.closedAt === null),
    expectedCount: rows.length,
    rows,
  }
}

function independentWindowSampleObservation(snapshot, lifecycles, allowControlledTopologyTransitions) {
  if (allowControlledTopologyTransitions) {
    return {
      allPassed: true,
      delegatedTo: 'timestamped-soak-topology-audit',
      expectedCount: null,
      rows: [],
    }
  }
  return independentWindowLifecycleObservation(snapshot, lifecycles)
}

async function appSnapshot(electronApp, label, runContext, { allowConcurrentWindowClose = false } = {}) {
  const maxAttempts = runContext.allowMainContextRecovery === true ? 2 : 1
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = new Date().toISOString()
    try {
      const raw = await electronApp.evaluate(({ app, BrowserWindow, screen }) => {
        const destroyedWindowIdsDuringRead = []
        const windows = []
        for (const browserWindow of BrowserWindow.getAllWindows()) {
          const id = browserWindow.id
          try {
            const webContents = browserWindow.webContents
            if (browserWindow.isDestroyed() || webContents.isDestroyed()) {
              destroyedWindowIdsDuringRead.push(id)
              continue
            }
            windows.push({
              bounds: browserWindow.getBounds(),
              destroyed: false,
              id,
              minimized: browserWindow.isMinimized(),
              osProcessId: webContents.getOSProcessId(),
              title: browserWindow.getTitle(),
              url: webContents.getURL(),
              visible: browserWindow.isVisible(),
              webContentsId: webContents.id,
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (browserWindow.isDestroyed() || /destroyed/iu.test(message)) {
              destroyedWindowIdsDuringRead.push(id)
              continue
            }
            throw error
          }
        }
        return {
          sampledAt: Date.now(),
          appMetrics: app.getAppMetrics(),
          destroyedWindowIdsDuringRead,
          displays: screen.getAllDisplays().map(display => ({
            id: display.id,
            bounds: display.bounds,
            workArea: display.workArea,
            scaleFactor: display.scaleFactor,
          })),
          electronVersion: process.versions.electron,
          windows,
        }
      })
      if (raw.destroyedWindowIdsDuringRead.length > 0 && !allowConcurrentWindowClose) {
        throw new Error(`E_BENCH_WINDOW_CHURN:${label} observed destroyed windows during snapshot: ${raw.destroyedWindowIdsDuringRead.join(',')}`)
      }
      const currentMainProcessIdentity = mainProcessIdentity(raw.appMetrics)
      rememberOwnedProcesses(runContext, raw.appMetrics)
      if (runContext.mainProcessIdentity === null) {
        runContext.mainProcessIdentity = currentMainProcessIdentity
      } else if (!sameProcessIdentity(runContext.mainProcessIdentity, currentMainProcessIdentity)) {
        throw new Error(`E_PROCESS_BIRTH_IDENTITY:${label} main process identity changed`)
      }
      const app = summarizeAppMetrics(raw.appMetrics, raw.windows, runContext.mainPid)
      if (!app.rows.every(row => Number.isFinite(row.creationTime))) {
        throw new Error(`E_PROCESS_BIRTH_IDENTITY:${label} contains a process without creationTime`)
      }
      const windows = raw.windows.map(normalizeWindowRecord).sort((left, right) => left.id - right.id)
      const independentWindowLifecycle = independentWindowLifecycleObservation(
        { app, windows },
        runContext.independentWindowLifecycles
      )
      if (!independentWindowLifecycle.allPassed) {
        throw new Error(`E_BENCH_INDEPENDENT_WINDOW_LOST:${label}:${JSON.stringify(independentWindowLifecycle)}`)
      }
      runContext.snapshotAttempts.push({
        label,
        attempt,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: attempt === 1 ? 'passed' : 'passed-after-context-reset',
        mainProcessIdentity: currentMainProcessIdentity,
        destroyedWindowIdsDuringRead: raw.destroyedWindowIdsDuringRead,
      })
      return {
        at: raw.sampledAt,
        label,
        app,
        displays: raw.displays,
        electronVersion: raw.electronVersion,
        destroyedWindowIdsDuringRead: raw.destroyedWindowIdsDuringRead,
        independentWindowLifecycle,
        windows,
      }
    } catch (error) {
      const sameLiveMainProcess = runContext.mainProcessIdentity !== null
        && exactLiveProcessIdentities([runContext.mainProcessIdentity]).length === 1
      const recovery = mainContextRecoveryState({
        attempt,
        maxAttempts,
        sameLiveMainProcess,
        expectedMainProcessIdentity: runContext.mainProcessIdentity,
        error,
        recoveryCount: runContext.mainContextRecoveryCount,
        maxRecoveryCount: runContext.maxMainContextRecoveriesPerRun,
      })
      runContext.snapshotAttempts.push({
        label,
        attempt,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: recovery.canRecover
          ? 'retryable-context-reset'
          : recovery.recoveryBudgetExhausted
            ? 'recovery-budget-exhausted'
            : 'failed',
        sameLiveMainProcess,
        expectedMainProcessIdentity: runContext.mainProcessIdentity,
        error: errorRecord(error),
      })
      if (recovery.canRecover) {
        runContext.mainContextRecoveryCount += 1
        await sleep(100)
        continue
      }
      throw error
    }
  }
  throw new Error(`Unreachable snapshot state: ${label}`)
}

function summarizeSystemMetricsValue(metrics) {
  const degraded = new Set(Array.isArray(metrics?.degraded) ? metrics.degraded : [])
  const finiteInRange = (value, minimum, maximum) => Number.isFinite(value) && value >= minimum && value <= maximum
  const availableRateContract = (family, keys, degradedTag) => {
    if (typeof family?.available !== 'boolean') return false
    if (!family.available) return degraded.has(degradedTag)
    return keys.some(key => Number.isFinite(family[key]) && family[key] >= 0)
  }
  const cpuContract = typeof metrics?.cpu?.available === 'boolean'
    && finiteInRange(metrics.cpu.totalPercent, 0, 100)
    && Number.isFinite(metrics.cpu.coreCount)
    && metrics.cpu.coreCount > 0
    && (metrics.cpu.available || typeof metrics.cpu.unavailableReason === 'string')
  const memoryContract = Number.isFinite(metrics?.mem?.totalBytes)
    && metrics.mem.totalBytes > 0
    && finiteInRange(metrics.mem.usedBytes, 0, metrics.mem.totalBytes)
    && finiteInRange(metrics.mem.availableBytes, 0, metrics.mem.totalBytes)
    && finiteInRange(metrics.mem.usedPercent, 0, 100)
  const diskContract = availableRateContract(metrics?.disk, ['readRate', 'writeRate'], 'disk')
  const networkContract = availableRateContract(metrics?.network, ['rxRate', 'txRate'], 'network')
  const gpuContract = typeof metrics?.gpu?.available === 'boolean'
    && (metrics.gpu.available
      ? Number.isFinite(metrics.gpu.enginePercent)
        || Number.isFinite(metrics.gpu.memUsedBytes)
        || Number.isFinite(metrics.gpu.memTotalBytes)
        || (typeof metrics.gpu.name === 'string' && metrics.gpu.name.length > 0)
      : degraded.has('gpu'))
  return {
    contractPassed: cpuContract && memoryContract && diskContract && networkContract && gpuContract,
    capabilities: {
      cpu: metrics?.cpu?.available === true,
      disk: metrics?.disk?.available === true,
      network: metrics?.network?.available === true,
      gpu: metrics?.gpu?.available === true,
      gpuMetadata: typeof metrics?.gpu?.name === 'string'
        && metrics.gpu.name.length > 0
        && Number.isFinite(metrics.gpu.memTotalBytes)
        && metrics.gpu.memTotalBytes > 0,
    },
  }
}

async function exerciseSystemMetrics(electronApp, page, runContext, benchmarkWindowState, phase) {
  const before = await appSnapshot(electronApp, 'system-metrics-before', runContext)
  const samples = []
  const scheduleStartedAt = monotonicNowMs()
  for (let index = 0; index < SYSTEM_METRICS_SAMPLE_COUNT; index += 1) {
    const scheduledOffsetMs = index * SYSTEM_METRICS_SAMPLE_INTERVAL_MS
    await waitForMonotonicDeadline(scheduleStartedAt + scheduledOffsetMs)
    const captureStartedAt = monotonicNowMs()
    const latenessMs = captureStartedAt - (scheduleStartedAt + scheduledOffsetMs)
    if (phaseSampleLatenessIsFatal(phase, latenessMs)) {
      throw new Error(`E_BENCH_SAMPLE_LATE:system-metrics-${index} was ${round(latenessMs)}ms late`)
    }
    const startedAt = Date.now()
    let metrics
    const maxAttempts = runContext.allowSnapshotRetry === true ? 2 : 1
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        metrics = await page.evaluate(() => window.devhub.systemProcess.getSystemMetrics())
        break
      } catch (error) {
        if (attempt === maxAttempts || !isRetryableSnapshotError(error)) throw error
        await sleep(100)
      }
    }
    samples.push({
      index,
      elapsedMs: Date.now() - startedAt,
      metrics,
      summary: summarizeSystemMetricsValue(metrics),
      schedule: {
        index,
        scheduledOffsetMs,
        startedOffsetMs: round(captureStartedAt - scheduleStartedAt, 6),
        latenessMs: round(Math.max(0, latenessMs), 6),
        captureDurationMs: round(monotonicNowMs() - captureStartedAt, 6),
      },
    })
  }
  const after = await appSnapshot(electronApp, 'system-metrics-after', runContext)
  const mainWindowStayedInteractive = benchmarkWindowStayedInteractive(before, benchmarkWindowState)
    && benchmarkWindowStayedInteractive(after, benchmarkWindowState)
  const warm = samples.slice(-4)
  const capabilities = Object.fromEntries(
    ['cpu', 'disk', 'network', 'gpu', 'gpuMetadata'].map(key => [
      key,
      warm.some(sample => sample.summary.capabilities[key] === true),
    ])
  )
  const topologyStable = before.windows.length === after.windows.length
    && JSON.stringify(before.app.rendererPids) === JSON.stringify(after.app.rendererPids)
  const sampleDurations = summarizeDurations(samples.map(sample => sample.elapsedMs))
  const schedule = summarizeFixedDeadlineSchedule(samples, {
    expectedIntervalMs: SYSTEM_METRICS_SAMPLE_INTERVAL_MS,
    firstScheduledOffsetMs: 0,
  })
  const contractsPassed = samples.every(sample => sample.summary.contractPassed)
  return {
    workload: {
      sampleCount: SYSTEM_METRICS_SAMPLE_COUNT,
      sampleIntervalMs: SYSTEM_METRICS_SAMPLE_INTERVAL_MS,
      maxP95Ms: SYSTEM_METRICS_MAX_P95_MS,
      scheduleWarningToleranceMs: SAMPLE_LATE_TOLERANCE_MS,
      scheduleHardLimitMs: SAMPLE_LATE_HARD_LIMIT_MS,
    },
    before,
    after,
    samples,
    sampleDurations,
    schedule,
    capabilities,
    contractsPassed,
    mainWindowStayedInteractive,
    topologyStable,
    allPassed: contractsPassed && topologyStable && mainWindowStayedInteractive && schedule.allPassed
      && sampleDurations.p95Ms <= SYSTEM_METRICS_MAX_P95_MS,
  }
}

function rendererInstrumentationInstaller() {
    if (window.__devhubFloatingSurfaceBench) return
    const counters = {
      listeners: 0,
      observers: 0,
      mutationObservers: 0,
      performanceObservers: 0,
      resizeObservers: 0,
      raf: 0,
      intervals: 0,
      timeouts: 0,
    }
    const listenerRegistry = new WeakMap()
    const originalAdd = EventTarget.prototype.addEventListener
    const originalRemove = EventTarget.prototype.removeEventListener
    const captureValue = options => typeof options === 'boolean' ? options : Boolean(options?.capture)
    const autoDisposed = options => typeof options === 'object' && options !== null && (options.once || options.signal)
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (listener && !autoDisposed(options)) {
        let byType = listenerRegistry.get(this)
        if (!byType) {
          byType = new Map()
          listenerRegistry.set(this, byType)
        }
        const key = `${type}:${captureValue(options) ? '1' : '0'}`
        let listeners = byType.get(key)
        if (!listeners) {
          listeners = new Set()
          byType.set(key, listeners)
        }
        if (!listeners.has(listener)) {
          listeners.add(listener)
          counters.listeners += 1
        }
      }
      return originalAdd.call(this, type, listener, options)
    }
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      const listeners = listenerRegistry.get(this)?.get(`${type}:${captureValue(options) ? '1' : '0'}`)
      if (listener && !autoDisposed(options) && listeners?.delete(listener)) counters.listeners -= 1
      return originalRemove.call(this, type, listener, options)
    }

    const timers = new Map()
    const intervalDetails = new Map()
    const nativeSetTimeout = window.setTimeout.bind(window)
    const nativeClearTimeout = window.clearTimeout.bind(window)
    const nativeSetInterval = window.setInterval.bind(window)
    const nativeClearInterval = window.clearInterval.bind(window)
    const nativeRequestAnimationFrame = window.requestAnimationFrame.bind(window)
    const nativeCancelAnimationFrame = window.cancelAnimationFrame.bind(window)
    window.setTimeout = (handler, timeout, ...args) => {
      let handle
      const wrapped = (...callbackArgs) => {
        if (timers.delete(handle)) counters.timeouts -= 1
        if (typeof handler === 'function') return handler(...callbackArgs)
        return Function(handler)()
      }
      handle = nativeSetTimeout(wrapped, timeout, ...args)
      timers.set(handle, 'timeout')
      counters.timeouts += 1
      return handle
    }
    window.clearTimeout = handle => {
      if (timers.get(handle) === 'timeout') {
        timers.delete(handle)
        counters.timeouts -= 1
      }
      nativeClearTimeout(handle)
    }
    window.setInterval = (handler, timeout, ...args) => {
      const handle = nativeSetInterval(handler, timeout, ...args)
      timers.set(handle, 'interval')
      intervalDetails.set(handle, {
        createdAt: Date.now(),
        delayMs: Number(timeout) || 0,
        handlerName: typeof handler === 'function' && handler.name ? handler.name : 'anonymous',
        stack: new Error().stack?.split(/\r?\n/u).slice(1, 7).join('\n') ?? null,
      })
      counters.intervals += 1
      return handle
    }
    window.clearInterval = handle => {
      if (timers.get(handle) === 'interval') {
        timers.delete(handle)
        intervalDetails.delete(handle)
        counters.intervals -= 1
      }
      nativeClearInterval(handle)
    }
    window.requestAnimationFrame = callback => {
      let handle
      handle = nativeRequestAnimationFrame(timestamp => {
        if (timers.delete(handle)) counters.raf -= 1
        callback(timestamp)
      })
      timers.set(handle, 'raf')
      counters.raf += 1
      return handle
    }
    window.cancelAnimationFrame = handle => {
      if (timers.get(handle) === 'raf') {
        timers.delete(handle)
        counters.raf -= 1
      }
      nativeCancelAnimationFrame(handle)
    }

    for (const name of ['ResizeObserver', 'MutationObserver', 'PerformanceObserver']) {
      const NativeObserver = window[name]
      if (typeof NativeObserver !== 'function') continue
      const counterKey = `${name[0].toLowerCase()}${name.slice(1)}s`
      window[name] = class extends NativeObserver {
        constructor(...args) {
          super(...args)
          this.__devhubBenchActive = true
          counters.observers += 1
          counters[counterKey] += 1
        }
        disconnect() {
          if (this.__devhubBenchActive) {
            this.__devhubBenchActive = false
            counters.observers -= 1
            counters[counterKey] -= 1
          }
          return super.disconnect()
        }
      }
    }

    let identitySequence = 0
    const identities = new WeakMap()
    let frameTimestamps = []
    let longTaskDurations = []
    let pointerPaintDurations = []
    let latestPointerAt = null
    let pointerPaintScheduled = false
    let frameLoopActive = false
    const frameLoop = timestamp => {
      if (!frameLoopActive) return
      frameTimestamps.push(timestamp)
      nativeRequestAnimationFrame(frameLoop)
    }
    window.document.addEventListener('pointermove', () => {
      if (!frameLoopActive) return
      latestPointerAt = performance.now()
      if (pointerPaintScheduled) return
      pointerPaintScheduled = true
      nativeRequestAnimationFrame(() => {
        pointerPaintScheduled = false
        if (!frameLoopActive || latestPointerAt === null) return
        pointerPaintDurations.push(Math.max(0, performance.now() - latestPointerAt))
      })
    }, { passive: true })
    if (window.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
      const observer = new window.PerformanceObserver(list => {
        if (!frameLoopActive) return
        for (const entry of list.getEntries()) longTaskDurations.push(entry.duration)
      })
      observer.observe({ type: 'longtask', buffered: false })
    }
    window.__devhubFloatingSurfaceBench = {
      domIdentity(element) {
        if (!element) return null
        if (!identities.has(element)) identities.set(element, ++identitySequence)
        return identities.get(element)
      },
      activeIntervals() {
        return Array.from(intervalDetails.values()).map(detail => ({ ...detail }))
      },
      snapshot() {
        return {
          ...counters,
          focusLayerCount: window.document.querySelectorAll('[data-testid="panel-floating-layer"]').length,
          detailFocusCount: window.document.querySelectorAll('[data-detail-presentation="focus"]').length,
          topologyOwnerCount: window.document.querySelectorAll('[data-testid="full-screen-topology-view"]').length,
          monitorPanelCount: window.document.querySelectorAll('[data-testid="monitor-panel"]').length,
          portFloatCount: window.document.querySelectorAll('[data-r8b-port-popout="floating"]').length,
          terminalDomCount: window.document.querySelectorAll('.xterm, [data-managed-terminal-session]').length,
        }
      },
      startFrames() {
        frameTimestamps = []
        longTaskDurations = []
        pointerPaintDurations = []
        latestPointerAt = null
        pointerPaintScheduled = false
        frameLoopActive = true
        nativeRequestAnimationFrame(frameLoop)
      },
      stopFrames() {
        frameLoopActive = false
        return {
          frameTimestamps: [...frameTimestamps],
          longTaskDurations: [...longTaskDurations],
          pointerPaintDurations: [...pointerPaintDurations],
        }
      },
    }
}

async function installRendererInstrumentationBeforeApp(page) {
  await page.addInitScript(rendererInstrumentationInstaller)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => Boolean(window.__devhubFloatingSurfaceBench), null, { timeout: 15_000 })
}

async function rendererSnapshot(page, label) {
  return page.evaluate((snapshotLabel) => ({
    at: Date.now(),
    label: snapshotLabel,
    activeIntervals: window.__devhubFloatingSurfaceBench.activeIntervals(),
    resources: window.__devhubFloatingSurfaceBench.snapshot(),
    viewport: {
      devicePixelRatio: window.devicePixelRatio,
      height: window.innerHeight,
      width: window.innerWidth,
      zoom: window.visualViewport?.scale ?? 1,
    },
  }), label)
}

async function waitForRendererResourceReturn(page, baselineResources, label, timeoutMs) {
  const startedAt = Date.now()
  const observations = []
  while (true) {
    const snapshot = await rendererSnapshot(page, `${label}-${observations.length + 1}`)
    const delta = resourceDelta(baselineResources, snapshot.resources)
    observations.push({ at: snapshot.at, delta })
    if (resourcesReturned(delta) || Date.now() - startedAt >= timeoutMs) {
      return {
        snapshot,
        delta,
        observations,
        returned: resourcesReturned(delta),
        waitMs: Date.now() - startedAt,
      }
    }
    await sleep(50)
  }
}

async function waitForRendererResourceStability(page, label, timeoutMs = 15_000, stableMs = 3_000) {
  const startedAt = Date.now()
  const observations = []
  let stableSince = startedAt
  let previousSignature = null
  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await rendererSnapshot(page, `${label}-${observations.length + 1}`)
    const signature = JSON.stringify(snapshot.resources)
    observations.push({ at: snapshot.at, resources: snapshot.resources })
    if (signature !== previousSignature) {
      previousSignature = signature
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= stableMs) {
      return { snapshot, observations, waitMs: Date.now() - startedAt }
    }
    await sleep(250)
  }
  throw new Error(`E_BENCH_RESOURCE_BASELINE:renderer resources did not stabilize within ${timeoutMs}ms`)
}

async function waitForSecondCommittedSurfaceFrame(
  electronApp,
  rendererPage,
  {
    expectedBounds = null,
    expectedPresentation = null,
    expectedSurface,
    expectedTarget = null,
    label,
    presentationSelector = null,
    requireFocused = false,
    rootSelector,
    sentinelSelector,
    timeoutMs = 15_000,
  }
) {
  const nativeWindow = await electronApp.browserWindow(rendererPage)
  const deadline = Date.now() + timeoutMs
  let last = null
  do {
    const renderer = await rendererPage.evaluate(input => new Promise(resolveFrame => {
      const startedAt = performance.now()
      const frames = []
      const capture = () => window.requestAnimationFrame(animationFrameTimestamp => {
        const roots = document.querySelectorAll(input.rootSelector)
        const root = roots.item(0)
        const rect = root?.getBoundingClientRect() ?? null
        const style = root ? window.getComputedStyle(root) : null
        const sentinelCandidates = root
          ? [
              ...(root.matches(input.sentinelSelector) ? [root] : []),
              ...root.querySelectorAll(input.sentinelSelector),
            ]
          : []
        const sentinels = sentinelCandidates.filter(element => (
          element.getAttribute('data-r8-content-surface') === input.expectedSurface
          && (input.expectedTarget === null
            || element.getAttribute('data-r8-content-target') === input.expectedTarget)
        ))
        const presentation = input.presentationSelector === null
          ? null
          : document.querySelector(input.presentationSelector)?.getAttribute('data-detail-presentation') ?? null
        frames.push({
          animationFrameTimestamp,
          committedAt: performance.now(),
          contentReady: root?.getAttribute('data-r8-content-ready') === 'true',
          documentFocused: document.hasFocus(),
          documentReadyState: document.readyState,
          documentVisibilityState: document.visibilityState,
          presentation,
          rootCount: roots.length,
          rootSurface: root?.getAttribute('data-r8-content-surface') ?? null,
          rootTarget: root?.getAttribute('data-r8-content-target') ?? null,
          rootVisible: Boolean(root
            && !root.hidden
            && rect
            && rect.width > 0
            && rect.height > 0
            && style?.display !== 'none'
            && style?.visibility !== 'hidden'
            && style?.contentVisibility !== 'hidden'
            && Number.parseFloat(style?.opacity ?? '1') > 0),
          sentinelCount: sentinels.length,
          viewport: {
            height: window.innerHeight,
            width: window.innerWidth,
            visualHeight: window.visualViewport?.height ?? window.innerHeight,
            visualWidth: window.visualViewport?.width ?? window.innerWidth,
          },
        })
        if (frames.length < 2) capture()
        else resolveFrame({
          startedAt,
          frames,
          firstFrame: frames[0],
          secondFrame: frames[1],
          paintWaitMs: frames[1].committedAt - startedAt,
        })
      })
      capture()
    }), {
      expectedSurface,
      expectedTarget,
      presentationSelector,
      rootSelector,
      sentinelSelector,
    })
    const native = await nativeWindow.evaluate(browserWindow => ({
      bounds: browserWindow.getBounds(),
      contentBounds: browserWindow.getContentBounds(),
      focused: browserWindow.isFocused(),
      minimized: browserWindow.isMinimized(),
      visible: browserWindow.isVisible(),
      zoomFactor: browserWindow.webContents.getZoomFactor(),
    }))
    const expectedViewportWidth = native.contentBounds.width / native.zoomFactor
    const expectedViewportHeight = native.contentBounds.height / native.zoomFactor
    const nativeBoundsMatch = expectedBounds === null || (
      native.bounds.x === expectedBounds.x
      && native.bounds.y === expectedBounds.y
      && native.bounds.width === expectedBounds.width
      && native.bounds.height === expectedBounds.height
    )
    const frameChecks = renderer.frames.map(frame => ({
      ...frame,
      focusMatches: !requireFocused || frame.documentFocused,
      presentationMatches: expectedPresentation === null || frame.presentation === expectedPresentation,
      surfaceMatches: frame.rootSurface === expectedSurface,
      targetMatches: expectedTarget === null || frame.rootTarget === expectedTarget,
      viewportMatches: Math.abs(frame.viewport.width - expectedViewportWidth) <= 1
        && Math.abs(frame.viewport.height - expectedViewportHeight) <= 1
        && Math.abs(frame.viewport.visualWidth - expectedViewportWidth) <= 1
        && Math.abs(frame.viewport.visualHeight - expectedViewportHeight) <= 1,
    }))
    const rendererStateMatches = frameChecks.length === 2 && frameChecks.every(frame => (
      frame.contentReady
      && frame.focusMatches
      && frame.documentReadyState === 'complete'
      && frame.documentVisibilityState === 'visible'
      && frame.presentationMatches
      && frame.rootCount === 1
      && frame.rootVisible
      && frame.sentinelCount === 1
      && frame.surfaceMatches
      && frame.targetMatches
      && frame.viewportMatches
    ))
    const secondCommittedFrameObserved = frameChecks.length === 2
      && frameChecks[1].animationFrameTimestamp > frameChecks[0].animationFrameTimestamp
      && frameChecks[1].committedAt >= frameChecks[0].committedAt
    const passed = native.visible
      && !native.minimized
      && native.contentBounds.width > 0
      && native.contentBounds.height > 0
      && nativeBoundsMatch
      && (!requireFocused || native.focused)
      && rendererStateMatches
      && secondCommittedFrameObserved
    last = {
      commitProtocol: 'second committed independent-renderer frame with surface content sentinel and current native/renderer state',
      commitOrdinal: 2,
      label,
      native,
      renderer: { ...renderer, frames: frameChecks },
      expectedBounds,
      expectedPresentation,
      expectedSurface,
      expectedTarget,
      expectedViewport: { height: expectedViewportHeight, width: expectedViewportWidth },
      nativeBoundsMatch,
      rendererStateMatches,
      secondCommittedFrameObserved,
      passed,
    }
    if (passed) return last
    await sleep(16)
  } while (Date.now() <= deadline)
  throw new Error(`E_BENCH_COMMITTED_FRAME:${label}:${JSON.stringify(last)}`)
}

async function waitForCommittedPopoutFrame(
  electronApp,
  popoutPage,
  { expectedBounds = null, expectedSurface, requireFocused = false, label, timeoutMs = 15_000 }
) {
  return waitForSecondCommittedSurfaceFrame(electronApp, popoutPage, {
    expectedBounds,
    expectedSurface,
    label,
    requireFocused,
    rootSelector: PANEL_POPOUT_ROOT_SELECTOR,
    sentinelSelector: PANEL_POPOUT_CONTENT_SENTINEL_SELECTOR,
    timeoutMs,
  })
}

async function waitForCommittedMonitorPopoutFrame(
  electronApp,
  popoutPage,
  { expectedBounds = null, expectedTarget, requireFocused = false, label, timeoutMs = 15_000 }
) {
  return waitForSecondCommittedSurfaceFrame(electronApp, popoutPage, {
    expectedBounds,
    expectedSurface: 'monitor',
    expectedTarget,
    label,
    requireFocused,
    rootSelector: MONITOR_POPOUT_ROOT_SELECTOR,
    sentinelSelector: MONITOR_POPOUT_CONTENT_SENTINEL_SELECTOR,
    timeoutMs,
  })
}

async function waitForCommittedMainTopologyFrame(
  electronApp,
  page,
  { label, requireFocused = false, timeoutMs = 15_000 }
) {
  return waitForSecondCommittedSurfaceFrame(electronApp, page, {
    expectedPresentation: 'docked',
    expectedSurface: 'topology',
    label,
    presentationSelector: TOPOLOGY_DETAIL_SURFACE_SELECTOR,
    requireFocused,
    rootSelector: TOPOLOGY_CONTENT_SELECTOR,
    sentinelSelector: TOPOLOGY_CONTENT_SELECTOR,
    timeoutMs,
  })
}

function stableDomIdentity(values) {
  return values.length > 0 && values[0] !== null && values.every(value => value === values[0])
}

function fullTopologyBrowserWindowCyclePassed(cycle) {
  return Boolean(cycle
    && cycle.resourcesReturned
    && cycle.domIdentityStable
    && cycle.singleMountedOwner
    && JSON.stringify(cycle.presentationSequence) === JSON.stringify(['docked', 'independent', 'recalled', 'docked']))
}

function changedRunZeroLossPassed(report) {
  return report.independent?.resourcesReturned === true
    && report.independent?.mainInteractionPassed === true
    && fullTopologyBrowserWindowCyclePassed(report.semanticPreflight)
    && report.allPassed === true
}

function benchmarkWindowObservation(snapshot, benchmarkWindowState) {
  const expectedIdentity = {
    id: benchmarkWindowState?.native?.id ?? null,
    rendererPid: benchmarkWindowState?.native?.rendererPid ?? null,
    webContentsId: benchmarkWindowState?.native?.webContentsId ?? null,
  }
  const hasExactExpectedIdentity = Object.values(expectedIdentity).every(value => Number.isSafeInteger(value) && value > 0)
  const row = Number.isSafeInteger(expectedIdentity.id)
    ? snapshot?.windows?.find(candidate => candidate.id === expectedIdentity.id)
    : null
  const available = Boolean(hasExactExpectedIdentity
    && row
    && row.destroyed !== true
    && row.role === 'main-window'
    && row.rendererPid === expectedIdentity.rendererPid
    && row.webContentsId === expectedIdentity.webContentsId)
  const interactive = Boolean(available && row.visible && !row.minimized)
  return {
    expectedWindowId: expectedIdentity.id,
    expectedIdentity,
    observed: row ?? null,
    available,
    interactive,
    passed: interactive,
  }
}

function benchmarkWindowStayedInteractive(snapshot, benchmarkWindowState) {
  return benchmarkWindowObservation(snapshot, benchmarkWindowState).passed
}

function benchmarkWindowStayedAvailable(snapshot, benchmarkWindowState) {
  return benchmarkWindowObservation(snapshot, benchmarkWindowState).available
}

function benchmarkWindowInteractiveStateObservation(state, benchmarkWindowState) {
  const observation = benchmarkWindowObservation({
    windows: [{
      ...state.native,
      destroyed: false,
      role: 'main-window',
    }],
  }, benchmarkWindowState)
  const available = observation.available && state.identityStable === true
  const interactive = available && observation.interactive && state.renderer.visibilityState === 'visible'
  return {
    ...observation,
    available,
    interactive,
    passed: interactive,
    native: state.native,
    renderer: state.renderer,
  }
}

function recordBenchmarkWindowObservation(runContext, label, at, observation) {
  const audit = runContext?.benchmarkWindowStateAudit
  if (!audit || !observation.available) return
  const observedAt = Number.isFinite(at) ? at : Date.now()
  if (!observation.interactive && audit.activeExcursionIndex === null) {
    audit.excursions.push({
      startedAt: observedAt,
      startedLabel: label,
      startedObservation: observation,
      endedAt: null,
      endedLabel: null,
      endedObservation: null,
      durationMs: null,
    })
    audit.activeExcursionIndex = audit.excursions.length - 1
    return
  }
  if (observation.interactive && Number.isSafeInteger(audit.activeExcursionIndex)) {
    const excursion = audit.excursions[audit.activeExcursionIndex]
    if (excursion && excursion.endedAt === null) {
      excursion.endedAt = observedAt
      excursion.endedLabel = label
      excursion.endedObservation = observation
      excursion.durationMs = Math.max(0, observedAt - excursion.startedAt)
    }
    audit.activeExcursionIndex = null
  }
}

function summarizeBenchmarkWindowStateAudit(state, maxCorrectionCount) {
  const corrections = Array.isArray(state?.corrections) ? state.corrections : []
  const excursions = Array.isArray(state?.excursions) ? state.excursions : []
  const activeExcursionIndex = state?.activeExcursionIndex ?? null
  const budgetExceeded = state?.budgetExceeded ?? null
  const shapePassed = Array.isArray(state?.corrections)
    && Array.isArray(state?.excursions)
    && (activeExcursionIndex === null || Number.isSafeInteger(activeExcursionIndex))
  const excursionsPassed = activeExcursionIndex === null && excursions.every(excursion => (
    Number.isFinite(excursion.startedAt)
    && typeof excursion.startedLabel === 'string'
    && excursion.startedLabel.length > 0
    && excursion.startedObservation?.available === true
    && excursion.startedObservation?.interactive === false
    && Number.isFinite(excursion.endedAt)
    && typeof excursion.endedLabel === 'string'
    && excursion.endedLabel.length > 0
    && excursion.endedObservation?.available === true
    && excursion.endedObservation?.interactive === true
    && JSON.stringify(excursion.startedObservation.expectedIdentity)
      === JSON.stringify(excursion.endedObservation.expectedIdentity)
    && excursion.endedAt >= excursion.startedAt
    && Number.isFinite(excursion.durationMs)
    && excursion.durationMs === excursion.endedAt - excursion.startedAt
  ))
  const correctionsPassed = corrections.every(correction => {
    const before = correction?.before
    const after = correction?.after
    const correspondingExcursion = excursions.some(excursion => (
      excursion.endedLabel === `${correction?.label}:after`
      && excursion.startedAt <= correction?.at
      && excursion.endedAt >= correction?.at
    ))
    return Number.isFinite(correction?.at)
      && typeof correction?.label === 'string'
      && correction.label.length > 0
      && correction?.failure === null
      && before?.available === true
      && before?.interactive === false
      && after?.available === true
      && after?.interactive === true
      && JSON.stringify(before.expectedIdentity) === JSON.stringify(after.expectedIdentity)
      && after.native?.visible === true
      && after.native?.minimized === false
      && after.renderer?.visibilityState === 'visible'
      && correspondingExcursion
  })
  const withinBudget = corrections.length <= maxCorrectionCount && budgetExceeded === null
  const allPassed = shapePassed && withinBudget && excursionsPassed && correctionsPassed
  let reason = null
  if (!shapePassed) reason = 'benchmark window audit shape is invalid'
  else if (!withinBudget) reason = 'benchmark window correction limit exceeded'
  else if (activeExcursionIndex !== null) reason = 'benchmark window excursion remained open'
  else if (!excursionsPassed) reason = 'benchmark window excursion audit is incomplete'
  else if (!correctionsPassed) reason = 'benchmark window correction identity or interactivity failed'
  return {
    allPassed,
    maxCorrectionCount,
    correctionCount: corrections.length,
    excursionCount: excursions.length,
    activeExcursionIndex,
    budgetExceeded,
    corrections,
    excursions,
    reason,
  }
}

async function readBenchmarkWindowObservation(
  electronApp,
  page,
  runContext,
  benchmarkWindowState,
  label
) {
  const maxAttempts = runContext.allowMainContextRecovery === true ? 2 : 1
  const transportLabel = `benchmark-window:${label}`
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const startedAt = new Date().toISOString()
    try {
      const mainWindow = await electronApp.browserWindow(page)
      const observation = benchmarkWindowInteractiveStateObservation(
        await readMainWindowInteractiveState(mainWindow, page),
        benchmarkWindowState
      )
      if (attempt > 1) {
        const appMetrics = await electronApp.evaluate(({ app }) => app.getAppMetrics())
        const currentMainProcessIdentity = mainProcessIdentity(appMetrics)
        rememberOwnedProcesses(runContext, appMetrics)
        if (!sameProcessIdentity(runContext.mainProcessIdentity, currentMainProcessIdentity)) {
          throw new Error(`E_PROCESS_BIRTH_IDENTITY:${transportLabel} main process identity changed`)
        }
        runContext.snapshotAttempts.push({
          label: transportLabel,
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          status: 'passed-after-context-reset',
          mainProcessIdentity: currentMainProcessIdentity,
        })
      }
      return observation
    } catch (error) {
      const sameLiveMainProcess = runContext.mainProcessIdentity !== null
        && exactLiveProcessIdentities([runContext.mainProcessIdentity]).length === 1
      const recovery = mainContextRecoveryState({
        attempt,
        maxAttempts,
        sameLiveMainProcess,
        expectedMainProcessIdentity: runContext.mainProcessIdentity,
        error,
        recoveryCount: runContext.mainContextRecoveryCount,
        maxRecoveryCount: runContext.maxMainContextRecoveriesPerRun,
      })
      if (attempt > 1 || recovery.retryableContextReset) {
        runContext.snapshotAttempts.push({
          label: transportLabel,
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          status: recovery.canRecover
            ? 'retryable-context-reset'
            : recovery.recoveryBudgetExhausted
              ? 'recovery-budget-exhausted'
              : 'failed',
          sameLiveMainProcess,
          expectedMainProcessIdentity: runContext.mainProcessIdentity,
          error: errorRecord(error),
        })
      }
      if (recovery.canRecover) {
        runContext.mainContextRecoveryCount += 1
        await page.waitForLoadState('domcontentloaded', { timeout: 5_000 })
        await sleep(100)
        continue
      }
      throw error
    }
  }
  throw new Error(`Unreachable benchmark-window observation state: ${label}`)
}

async function conditionBenchmarkWindowForInteraction(
  electronApp,
  page,
  runContext,
  benchmarkWindowState,
  label
) {
  const before = await readBenchmarkWindowObservation(
    electronApp,
    page,
    runContext,
    benchmarkWindowState,
    label
  )
  if (!before.available) {
    throw new Error(`E_BENCH_WINDOW_IDENTITY:main window identity changed before ${label}: ${JSON.stringify(before)}`)
  }
  recordBenchmarkWindowObservation(runContext, `${label}:before`, Date.now(), before)
  if (before.interactive) return { corrected: false, before, after: before }

  const audit = runContext.benchmarkWindowStateAudit
  if (audit.corrections.length >= runContext.maxBenchmarkWindowStateCorrectionsPerRun) {
    audit.budgetExceeded = { at: Date.now(), label, before }
    throw new Error(`E_BENCH_WINDOW_CORRECTION_BUDGET:correction limit reached before ${label}`)
  }
  const correction = { at: Date.now(), label, before, after: null, failure: null }
  audit.corrections.push(correction)
  try {
    const after = benchmarkWindowInteractiveStateObservation(
      await ensureMainWindowInteractive(electronApp, page),
      benchmarkWindowState
    )
    correction.after = after
    if (!after.available) {
      throw new Error(`E_BENCH_WINDOW_IDENTITY:main window identity changed while conditioning ${label}: ${JSON.stringify(after)}`)
    }
    if (!after.interactive) {
      throw new Error(`E_BENCH_WINDOW_STATE:main window remained noninteractive after conditioning ${label}: ${JSON.stringify(after)}`)
    }
    recordBenchmarkWindowObservation(runContext, `${label}:after`, Date.now(), after)
    return { corrected: true, before, after }
  } catch (error) {
    correction.failure = errorRecord(error)
    throw error
  }
}

function summarizeLocalCloseProbe(probe) {
  const keydownAt = finiteMetric(probe?.keydownAt, 'local close probe keydownAt')
  const stateReadyAt = finiteMetric(probe?.stateReadyAt, 'local close probe stateReadyAt')
  const paintedAt = finiteMetric(probe?.paintedAt, 'local close probe paintedAt')
  if (stateReadyAt < keydownAt || paintedAt < stateReadyAt) {
    throw new Error('Local close probe timestamps are out of order')
  }
  const longTaskDurations = Array.isArray(probe?.longTasks)
    ? probe.longTasks.map((entry, index) => finiteMetric(entry?.duration, `local close probe longTasks[${index}]`))
    : []
  return {
    closeMs: round(paintedAt - keydownAt),
    stateReadyMs: round(stateReadyAt - keydownAt),
    paintWaitMs: round(paintedAt - stateReadyAt),
    longTasks: {
      ...summarizeDurations(longTaskDurations),
      over100MsCount: longTaskDurations.filter(duration => duration > 100).length,
    },
    rendererClock: { keydownAt, stateReadyAt, paintedAt },
  }
}

function resourceDelta(before, after) {
  return Object.fromEntries(Object.keys(before).map(key => [key, after[key] - before[key]]))
}

function resourcesReturned(delta) {
  return Object.values(delta).every(value => value === 0)
}

async function showTopologySource(page) {
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('devhub:open-monitor', { detail: { tab: 'topology' } }))
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'topology' } }))
  })
  await page.waitForSelector('[data-testid="monitor-panel"]', { timeout: 15_000 })
  await page.waitForSelector(TOPOLOGY_CONTENT_SELECTOR, { timeout: 15_000 })
  await page.waitForSelector(TOPOLOGY_DETACH_BUTTON_SELECTOR, { timeout: 15_000 })
  const contract = await page.evaluate(surfaceSelector => ({
    presentation: window.document.querySelector(surfaceSelector)?.getAttribute('data-detail-presentation') ?? null,
    retiredControlCount: window.document.querySelectorAll(
      '[data-testid="topology-focus-button"], [data-testid="topology-local-float-button"]'
    ).length,
  }), TOPOLOGY_DETAIL_SURFACE_SELECTOR)
  if (contract.presentation !== 'docked' || contract.retiredControlCount !== 0) {
    throw new Error(`E_BENCH_SURFACE_CONTRACT:${JSON.stringify(contract)}`)
  }
}

async function readTopologyContentIdentity(page) {
  return page.evaluate(selector => window.__devhubFloatingSurfaceBench.domIdentity(
    window.document.querySelector(selector)
  ), TOPOLOGY_CONTENT_SELECTOR)
}

async function waitForTopologyPopout(page, windowId, expectedState = 'connected') {
  const deadline = Date.now() + 15_000
  let record = null
  while (Date.now() <= deadline) {
    record = await page.evaluate(async id => (
      (await window.devhub.r8.panel.listPopouts()).find(item => item.windowId === id) ?? null
    ), windowId)
    const ready = expectedState === 'closed'
      ? record === null || record.bridgeState === 'closed'
      : record?.bridgeState === expectedState
    if (ready) return record
    await sleep(32)
  }
  throw new Error(`E_BENCH_POPOUT_TIMEOUT:${windowId}:${expectedState}:${record?.bridgeState ?? 'missing'}`)
}

async function openTopologyPopout(electronApp, page) {
  const created = await page.evaluate(() => window.devhub.r8.panel.openPopout(
    'topology',
    undefined,
    { kind: 'singleton', surface: 'topology' }
  ))
  await waitForTopologyPopout(page, created.windowId)
  const popoutPage = electronApp.windows().find(candidate => (
    !candidate.isClosed() && candidate.url().includes(`r8Popout=${encodeURIComponent(created.windowId)}`)
  ))
  if (!popoutPage) throw new Error(`E_BENCH_POPOUT_PAGE_MISSING:${created.windowId}`)
  await popoutPage.waitForLoadState('domcontentloaded')
  await popoutPage.waitForFunction(expectedId => (
    new URL(window.location.href).searchParams.get('r8Popout') === expectedId
    && Boolean(window.__devhubFloatingSurfaceBench)
  ), created.windowId, { timeout: 15_000 })
  const commit = await waitForCommittedPopoutFrame(electronApp, popoutPage, {
    expectedSurface: 'topology',
    requireFocused: true,
    label: `topology-open-${created.windowId}-committed`,
  })
  return { ...created, commit, popoutPage }
}

async function measureTopologyRecall(electronApp, page, popoutPage, windowId) {
  const samples = []
  for (let index = 0; index < TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT; index += 1) {
    const before = await waitForCommittedPopoutFrame(electronApp, popoutPage, {
      expectedSurface: 'topology',
      label: `topology-focus-${index}-before`,
    })
    const startedAt = performance.now()
    const recalled = await page.evaluate(() => window.devhub.r8.panel.openPopout(
      'topology',
      undefined,
      { kind: 'singleton', surface: 'topology' }
    ))
    const callAt = performance.now()
    const commitStartedAt = performance.now()
    const commit = await waitForCommittedPopoutFrame(electronApp, popoutPage, {
      expectedBounds: before.native.bounds,
      expectedSurface: 'topology',
      requireFocused: true,
      label: `topology-focus-${index}-committed`,
    })
    const paintedAt = performance.now()
    const firstFrameAt = commitStartedAt
      + (commit.renderer.firstFrame.committedAt - commit.renderer.startedAt)
    if (recalled.windowId !== windowId) throw new Error('Topology recall created a second BrowserWindow')
    samples.push({
      index,
      callMs: callAt - startedAt,
      firstFrameMs: firstFrameAt - startedAt,
      paintedMs: paintedAt - startedAt,
      commit,
    })
  }
  return samples
}

async function measureTopologyResize(electronApp, page, popoutPage, windowId) {
  await popoutPage.evaluate(() => window.__devhubFloatingSurfaceBench.startFrames())
  const samples = []
  const commits = []
  for (let index = 0; index < TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT; index += 1) {
    const bounds = {
      x: 96,
      y: 96,
      width: 900 + (index % 2) * 80,
      height: 680 + (index % 2) * 60,
    }
    const startedAt = performance.now()
    const saved = await page.evaluate(({ id, bounds: nextBounds }) => window.devhub.r8.popout.saveBounds(id, nextBounds), {
      id: windowId,
      bounds,
    })
    const commit = await waitForCommittedPopoutFrame(electronApp, popoutPage, {
      expectedBounds: bounds,
      expectedSurface: 'topology',
      requireFocused: true,
      label: `topology-resize-${index}-committed`,
    })
    samples.push(performance.now() - startedAt)
    commits.push({ index, requestedBounds: bounds, savedBounds: saved.bounds, commit })
  }
  const observation = await popoutPage.evaluate(() => window.__devhubFloatingSurfaceBench.stopFrames())
  return { commits, observation, samples }
}

async function exerciseTopologyBrowserWindow(electronApp, page) {
  await showTopologySource(page)
  const resourceBaseline = await waitForRendererResourceStability(page, 'local-baseline')
  const before = resourceBaseline.snapshot
  const identityBeforeOpen = await readTopologyContentIdentity(page)
  const appWindowCountBefore = await page.evaluate(() => window.devhub.r8.popout.list().then(
    rows => rows.filter(row => row.bridgeState !== 'closed').length
  ))

  const startedAt = performance.now()
  const created = await openTopologyPopout(electronApp, page)
  const openCommit = created.commit
  const paintedAt = performance.now()
  const identityAfterOpen = await readTopologyContentIdentity(page)
  const opened = await rendererSnapshot(page, 'local-opened')

  const recallSamples = await measureTopologyRecall(electronApp, page, created.popoutPage, created.windowId)
  const identityAfterRecall = await readTopologyContentIdentity(page)
  const recalledSnapshot = await rendererSnapshot(page, 'local-recalled')

  const resize = await measureTopologyResize(electronApp, page, created.popoutPage, created.windowId)

  await page.evaluate(() => window.__devhubFloatingSurfaceBench.startFrames())
  const closeStartedAt = await page.evaluate(() => performance.now())
  await page.evaluate(windowId => window.devhub.r8.panel.closePopout(windowId), created.windowId)
  const closeStateReadyAt = await page.evaluate(() => performance.now())
  await waitForTopologyPopout(page, created.windowId, 'closed')
  const closeCommit = await waitForCommittedMainTopologyFrame(electronApp, page, {
    label: 'topology-close-main-committed',
  })
  const closePaintedAt = closeStateReadyAt + closeCommit.renderer.paintWaitMs
  const closeObservation = await page.evaluate(() => window.__devhubFloatingSurfaceBench.stopFrames())
  const resourceReturn = await waitForRendererResourceReturn(
    page,
    before.resources,
    'local-closed',
    5_000
  )
  const identityAfterClose = await readTopologyContentIdentity(page)
  const closed = resourceReturn.snapshot
  const appWindowCountAfter = await page.evaluate(() => window.devhub.r8.popout.list().then(
    rows => rows.filter(row => row.bridgeState !== 'closed').length
  ))
  const domIdentitySequence = [identityBeforeOpen, identityAfterOpen, identityAfterRecall, identityAfterClose]
  const ownerCountSequence = [
    before.resources.topologyOwnerCount,
    opened.resources.topologyOwnerCount,
    recalledSnapshot.resources.topologyOwnerCount,
    closed.resources.topologyOwnerCount,
  ]
  const closeLongTasks = summarizeDurations(closeObservation.longTaskDurations)

  return {
    actions: {
      openMs: round(paintedAt - startedAt),
      openCommit,
      recallMs: summarizeDurations(recallSamples.map(sample => sample.paintedMs)).p95Ms,
      recall: {
        sampleCount: recallSamples.length,
        call: summarizeDurations(recallSamples.map(sample => sample.callMs)),
        firstFrame: summarizeDurations(recallSamples.map(sample => sample.firstFrameMs)),
        painted: summarizeDurations(recallSamples.map(sample => sample.paintedMs)),
        samples: recallSamples.map(sample => ({
          ...sample,
          callMs: round(sample.callMs),
          firstFrameMs: round(sample.firstFrameMs),
          paintedMs: round(sample.paintedMs),
        })),
      },
      closeMs: round(closePaintedAt - closeStartedAt),
      closeHarnessRoundTripMs: round(closePaintedAt - closeStartedAt),
      closeInputDispatchMs: round(closeStateReadyAt - closeStartedAt),
      closeStateReadyMs: round(closeStateReadyAt - closeStartedAt),
      closePaintWaitMs: round(closePaintedAt - closeStateReadyAt),
      closeHarnessStateReadyMs: round(closeStateReadyAt - closeStartedAt),
      closeHarnessPaintWaitMs: round(closePaintedAt - closeStateReadyAt),
      closeLongTasks: {
        ...closeLongTasks,
        over100MsCount: closeObservation.longTaskDurations.filter(duration => duration > 100).length,
      },
      closeRendererClock: {
        keydownAt: closeStartedAt,
        stateReadyAt: closeStateReadyAt,
        paintedAt: closePaintedAt,
      },
      closeCommit,
      resizeFrames: summarizeFrames(resize.observation.frameTimestamps),
      resizeToPaint: summarizeDurations(resize.samples),
      resizeCommits: resize.commits,
      resizeLongTasks: {
        ...summarizeDurations(resize.observation.longTaskDurations),
        over100MsCount: resize.observation.longTaskDurations.filter(duration => duration > 100).length,
      },
    },
    workload: {
      surface: 'topology',
      processModel: 'browserwindow',
      ownerModel: 'main-owner-plus-independent-renderer',
      presentationSequence: ['docked', 'independent', 'recalled', 'resized', 'docked'],
      recallInputProtocol: 'five exact BrowserWindow recalls; p95 to focused native identity plus matching renderer viewport/content sentinel frame',
      resizeInputProtocol: 'native BrowserWindow bounds update; request to exact native bounds plus matching renderer viewport/content sentinel frame',
      closeInputProtocol: 'exact BrowserWindow close IPC to closed registry state and second committed main-renderer frame',
    },
    browserPopoutRecordDelta: appWindowCountAfter - appWindowCountBefore,
    domIdentitySequence,
    domIdentityStableAcrossFocus: stableDomIdentity(domIdentitySequence.slice(0, 3)),
    domIdentityStableAcrossCycle: stableDomIdentity(domIdentitySequence),
    ownerCountSequence,
    singleMountedOwnerAcrossTransition: ownerCountSequence.every(count => count === 1),
    resourceBaselineObservations: resourceBaseline.observations,
    resourceBaselineWaitMs: resourceBaseline.waitMs,
    resourceReturnObservations: resourceReturn.observations,
    resourceReturnWaitMs: resourceReturn.waitMs,
    snapshots: { before, opened, recalled: recalledSnapshot, closed },
  }
}

async function warmTopologyBrowserWindow(electronApp, page) {
  await showTopologySource(page)
  const created = await openTopologyPopout(electronApp, page)
  await page.evaluate(() => window.devhub.r8.panel.openPopout(
    'topology',
    undefined,
    { kind: 'singleton', surface: 'topology' }
  ))
  await waitForCommittedPopoutFrame(electronApp, created.popoutPage, {
    expectedSurface: 'topology',
    requireFocused: true,
    label: 'topology-warm-recall-committed',
  })
  await page.evaluate(windowId => window.devhub.r8.panel.closePopout(windowId), created.windowId)
  await waitForTopologyPopout(page, created.windowId, 'closed')
  await waitForCommittedMainTopologyFrame(electronApp, page, {
    label: 'topology-warm-close-main-committed',
  })
  await sleep(DEFAULT_SETTLE_MS)
}

async function createIndependentWindow(electronApp, page, index, titlePrefix, runContext) {
  const title = `${titlePrefix}${index + 1}`
  const tool = INDEPENDENT_WINDOW_TOOLS[index]
  if (!tool) throw new Error(`Independent monitor workload only supports ${INDEPENDENT_WINDOW_TOOLS.length} windows`)
  const windowPromise = electronApp.waitForEvent('window', { timeout: 20_000 })
  const startedAt = Date.now()
  const createPromise = page.evaluate(request => window.devhub.r8.popout.create(request), {
    surface: 'monitor',
    targetId: tool,
    target: { kind: 'monitor-tool', tool },
    mode: 'browserwindow',
    route: '/monitor',
    bounds: { x: 64 + index * 24, y: 64 + index * 24, width: 430, height: 360 },
    title,
  })
  const windowResultPromise = windowPromise.then(async (popoutPage) => {
    const lifecycle = {
      windowId: null,
      tool,
      title,
      openedAt: Date.now(),
      expectedOpen: false,
      identityCommittedAt: null,
      closeIntentAt: null,
      crashedAt: null,
      closedAt: null,
      identity: null,
      events: [],
    }
    popoutPage.on('crash', () => {
      lifecycle.crashedAt ??= Date.now()
      lifecycle.events.push({ type: 'crash', at: lifecycle.crashedAt })
    })
    popoutPage.on('close', () => {
      lifecycle.closedAt ??= Date.now()
      lifecycle.events.push({ type: 'close', at: lifecycle.closedAt })
    })
    runContext.independentWindowLifecycles.push(lifecycle)
    const windowEventMs = Date.now() - startedAt
    await popoutPage.waitForLoadState('domcontentloaded')
    return {
      popoutPage,
      lifecycle,
      windowEventMs,
      domContentLoadedMs: Date.now() - startedAt,
    }
  })
  const createResultPromise = createPromise.then(record => ({
    record,
    createResolvedMs: Date.now() - startedAt,
  }))
  const [
    { popoutPage, lifecycle, windowEventMs, domContentLoadedMs },
    { record, createResolvedMs },
  ] = await Promise.all([windowResultPromise, createResultPromise])
  lifecycle.windowId = record.windowId
  await popoutPage.waitForFunction(expected => window.location.search.includes(expected), record.windowId, { timeout: 15_000 })
  const queryReadyMs = Date.now() - startedAt
  await page.waitForFunction(async windowId => {
    const rows = await window.devhub.r8.popout.list()
    return rows.some(row => row.windowId === windowId && row.bridgeState === 'connected')
  }, record.windowId, { timeout: 20_000 })
  const connectedMs = Date.now() - startedAt
  await popoutPage.waitForFunction(() => Boolean(window.__devhubFloatingSurfaceBench), null, { timeout: 15_000 })
  const openCommit = await waitForCommittedMonitorPopoutFrame(electronApp, popoutPage, {
    expectedTarget: tool,
    requireFocused: true,
    label: `independent-monitor-${tool}-open-committed`,
  })
  const paintAt = openCommit.renderer.secondFrame.committedAt
  const paintedMs = Date.now() - startedAt
  const rendererBaseline = await waitForRendererResourceStability(
    popoutPage,
    `independent-${record.windowId}-baseline`,
    15_000,
    1_000
  )
  const identity = await electronApp.evaluate(({ app, BrowserWindow }, windowId) => {
    const browserWindow = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes(windowId))
    if (!browserWindow || browserWindow.isDestroyed() || browserWindow.webContents.isDestroyed()) return null
    const rendererPid = browserWindow.webContents.getOSProcessId()
    const rendererMetric = app.getAppMetrics().find(metric => metric.pid === rendererPid)
    if (!rendererMetric || !Number.isFinite(rendererMetric.creationTime)) return null
    return {
      browserWindowId: browserWindow.id,
      webContentsId: browserWindow.webContents.id,
      rendererPid,
      rendererCreationTime: rendererMetric.creationTime,
    }
  }, record.windowId)
  if (!identity) throw new Error(`E_PROCESS_BIRTH_IDENTITY:${record.windowId} has no exact renderer identity after open`)
  rememberOwnedProcesses(runContext, [{
    pid: identity.rendererPid,
    creationTime: identity.rendererCreationTime,
    type: 'Tab',
  }])
  lifecycle.identity = identity
  lifecycle.identityCommittedAt = Date.now()
  lifecycle.expectedOpen = true
  lifecycle.events.push({ type: 'identity-committed', at: lifecycle.identityCommittedAt })
  return {
    openMs: round(paintedMs),
    openCommit,
    stages: { windowEventMs, domContentLoadedMs, createResolvedMs, queryReadyMs, connectedMs, paintedMs },
    paintClock: paintAt,
    page: popoutPage,
    record,
    rendererBaseline: rendererBaseline.snapshot,
    rendererBaselineWaitMs: rendererBaseline.waitMs,
    lifecycle,
    title,
    tool,
  }
}

async function closeIndependentWindow(electronApp, page, item, runContext, label) {
  if (item.page.isClosed() || item.lifecycle.crashedAt !== null || item.lifecycle.closedAt !== null) {
    throw new Error(`E_BENCH_INDEPENDENT_WINDOW_LOST:${label}:${JSON.stringify(item.lifecycle)}`)
  }
  let rendererResourceReturn
  try {
    rendererResourceReturn = await waitForRendererResourceReturn(
      item.page,
      item.rendererBaseline.resources,
      `${label}-renderer-return`,
      5_000
    )
  } catch (error) {
    if (item.page.isClosed() || item.lifecycle.crashedAt !== null || item.lifecycle.closedAt !== null) {
      throw new Error(`E_BENCH_INDEPENDENT_WINDOW_LOST:${label}:${JSON.stringify(item.lifecycle)}; ${errorRecord(error).message}`)
    }
    throw error
  }
  if (!rendererResourceReturn.returned) {
    throw new Error(`E_BENCH_RESOURCE_RETURN:${item.record.windowId} renderer resources did not return before close: ${JSON.stringify({
      activeIntervals: rendererResourceReturn.snapshot.activeIntervals,
      delta: rendererResourceReturn.delta,
    })}`)
  }
  const appBefore = await appSnapshot(electronApp, `${label}-before-close`, runContext)
  const windowBefore = appBefore.windows.find(row => row.url.includes(item.record.windowId))
  const processBefore = appBefore.app.rows.find(row => row.pid === windowBefore?.rendererPid)
  if (!windowBefore || !processBefore || !Number.isFinite(processBefore.creationTime)) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:${item.record.windowId} has no exact renderer identity before close`)
  }
  const startedAt = Date.now()
  const closed = item.page.waitForEvent('close', { timeout: 15_000 })
  item.lifecycle.expectedOpen = false
  item.lifecycle.closeIntentAt = Date.now()
  item.lifecycle.events.push({ type: 'close-intent', at: item.lifecycle.closeIntentAt, label })
  await page.evaluate(windowId => window.devhub.r8.popout.close(windowId), item.record.windowId)
  await closed
  const observations = []
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const snapshot = await appSnapshot(
      electronApp,
      `${label}-return-${observations.length + 1}`,
      runContext,
      { allowConcurrentWindowClose: true }
    )
    const windowPresent = snapshot.windows.some(row => row.id === windowBefore.id)
    const processPresent = snapshot.app.rows.some(row => (
      row.pid === processBefore.pid && row.creationTime === processBefore.creationTime
    ))
    const survivingOwnerCount = snapshot.windows.filter(row => (
      row.id !== windowBefore.id && row.rendererPid === processBefore.pid
    )).length
    const identityState = processPresent
      ? {
          expected: { pid: processBefore.pid, creationTime: processBefore.creationTime },
          observed: { pid: processBefore.pid, creationTime: processBefore.creationTime },
          queryStatus: 'app-metrics',
          queryError: null,
          aliveAfterQuery: true,
          status: 'same-birth',
        }
      : inspectExpectedProcessIdentities([{
          pid: processBefore.pid,
          creationTime: processBefore.creationTime,
        }])[0]
    const exactProcessAlive = identityState.status === 'same-birth'
    const processDispositionPassed = processPresent
      ? survivingOwnerCount > 0
      : ['gone', 'different-birth'].includes(identityState.status)
    observations.push({
      at: snapshot.at,
      windowPresent,
      processPresent,
      identityState,
      exactProcessAlive,
      survivingOwnerCount,
    })
    if (!windowPresent && processDispositionPassed) {
      return {
        tool: item.tool,
        durationMs: Date.now() - startedAt,
        rendererResourceReturn,
        processReturn: {
          returned: true,
          identity: { pid: processBefore.pid, creationTime: processBefore.creationTime },
          disposition: processPresent
            ? 'retained-by-shared-owner'
            : identityState.status === 'different-birth'
              ? 'pid-reused-os-verified'
              : 'exited-os-verified',
          resourceBaselineBeforeReopen: compactAppSample(snapshot),
          observations,
        },
      }
    }
    await sleep(50)
  }
  throw new Error(`E_BENCH_PROCESS_RETURN:${item.record.windowId} renderer process did not exit before reuse`)
}

function startRunnerHeartbeat(input) {
  const monotonicNow = () => Number(process.hrtime.bigint()) / 1_000_000
  const state = {
    done: false,
    index: 0,
    samples: [],
    startedAt: monotonicNow(),
    stopReason: null,
    timer: null,
  }
  const finish = reason => {
    if (state.done) return
    if (state.timer !== null) clearTimeout(state.timer)
    state.timer = null
    state.stopReason = reason
    state.done = true
  }
  const schedule = () => {
    if (state.done) return
    const deadline = state.startedAt + (state.index + 1) * input.sampleIntervalMs
    state.timer = setTimeout(capture, Math.max(0, deadline - monotonicNow()))
    state.timer.unref?.()
  }
  const capture = () => {
    if (state.done) return
    state.timer = null
    const index = state.index
    const scheduledOffsetMs = (index + 1) * input.sampleIntervalMs
    const captureStartedAt = monotonicNow()
    state.samples.push({
      sampledAt: Date.now(),
      schedule: {
        index,
        scheduledOffsetMs,
        startedOffsetMs: captureStartedAt - state.startedAt,
        latenessMs: Math.max(0, captureStartedAt - (state.startedAt + scheduledOffsetMs)),
        captureDurationMs: monotonicNow() - captureStartedAt,
      },
    })
    state.index += 1
    if (state.index === input.sampleCount) finish('complete')
    else schedule()
  }
  const snapshot = () => ({
    mode: RUNNER_HEARTBEAT_MODE,
    label: input.label,
    complete: state.index === input.sampleCount,
    stopReason: state.stopReason,
    sampleCount: state.index,
    expectedSampleCount: input.sampleCount,
    sampleIntervalMs: input.sampleIntervalMs,
    samples: [...state.samples],
    cadence: state.samples.length > 0
      ? summarizeFixedDeadlineSchedule(state.samples, { expectedIntervalMs: input.sampleIntervalMs })
      : null,
  })
  schedule()
  return {
    snapshot,
    stop(reason) {
      if (!state.done) finish(reason)
      return snapshot()
    },
  }
}

function summarizeRunnerHeartbeat(snapshot) {
  return {
    mode: snapshot.mode,
    label: snapshot.label,
    complete: snapshot.complete,
    stopReason: snapshot.stopReason,
    sampleCount: snapshot.sampleCount,
    expectedSampleCount: snapshot.expectedSampleCount,
    sampleIntervalMs: snapshot.sampleIntervalMs,
    cadence: snapshot.cadence,
    recentSchedules: snapshot.samples.slice(-30),
  }
}

function summarizeMainProcessGcObservation({ supported, timeOrigin, entries, droppedEntryCount }) {
  return {
    supported,
    timeOrigin,
    entryCount: entries.length,
    droppedEntryCount,
    entries: [...entries].sort((left, right) => left.startedAt - right.startedAt),
  }
}

function summarizeSamplerStallAttribution(failureContext, gcObservation, runnerHeartbeat) {
  if (!failureContext || !Number.isFinite(failureContext.sampledAt) || !Number.isFinite(failureContext.latenessMs)) {
    return { classification: 'not-applicable' }
  }
  const failureWindow = {
    startedAt: failureContext.sampledAt - failureContext.latenessMs,
    finishedAt: failureContext.sampledAt,
    durationMs: failureContext.latenessMs,
  }
  const overlappingGcEntries = gcObservation.entries.filter(entry => (
    entry.startedAt <= failureWindow.finishedAt && entry.finishedAt >= failureWindow.startedAt
  ))
  const nearbyRunnerSamples = runnerHeartbeat.samples.filter(sample => (
    Math.abs(sample.sampledAt - failureContext.sampledAt) <= runnerHeartbeat.sampleIntervalMs * 2
  ))
  const nearestRunnerSample = nearbyRunnerSamples.reduce((nearest, sample) => (
    !nearest || Math.abs(sample.sampledAt - failureContext.sampledAt) < Math.abs(nearest.sampledAt - failureContext.sampledAt)
      ? sample
      : nearest
  ), null)
  const runnerHardLateNearby = nearbyRunnerSamples.some(sample => (
    sample.schedule.latenessMs > SAMPLE_LATE_HARD_LIMIT_MS
  ))
  const warningGcOverlap = overlappingGcEntries.some(entry => (
    entry.durationMs > SAMPLE_LATE_TOLERANCE_MS
  ))
  let classification = 'ambiguous'
  if (runnerHardLateNearby && warningGcOverlap) classification = 'cross-process-or-host-correlated-with-gc-overlap'
  else if (runnerHardLateNearby) classification = 'cross-process-or-host-correlated'
  else if (warningGcOverlap) classification = 'electron-main-gc-correlated'
  else if (nearestRunnerSample?.schedule.latenessMs <= SAMPLE_LATE_TOLERANCE_MS) {
    classification = 'electron-main-only-observed'
  }
  return {
    classification,
    failureWindow,
    runnerHardLateNearby,
    warningGcOverlap,
    nearestRunnerSample,
    nearbyRunnerSamples,
    overlappingGcEntries,
  }
}

function startBatchedMemorySampler({ app, BrowserWindow }, input) {
  const registryKey = '__devhubR9BatchedMemorySamplers'
  const finalizedRegistryKey = '__devhubR9FinalizedMemorySamplers'
  const usedTokenRegistryKey = '__devhubR9UsedMemorySamplerTokens'
  const registry = globalThis[registryKey] instanceof Map
    ? globalThis[registryKey]
    : (globalThis[registryKey] = new Map())
  const finalizedRegistry = globalThis[finalizedRegistryKey] instanceof Map
    ? globalThis[finalizedRegistryKey]
    : (globalThis[finalizedRegistryKey] = new Map())
  const usedTokens = globalThis[usedTokenRegistryKey] instanceof Set
    ? globalThis[usedTokenRegistryKey]
    : (globalThis[usedTokenRegistryKey] = new Set())
  const token = input?.token
  if (typeof token !== 'string' || token.length === 0 || token.length > 128 || token.trim() !== token) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_TOKEN:token must be a bounded non-empty string')
  }
  if (!Number.isSafeInteger(input.usedTokenLimit) || input.usedTokenLimit < 1) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_TOKEN_LIMIT:usedTokenLimit must be a positive integer')
  }
  if (usedTokens.has(token)) throw new Error('E_BENCH_MEMORY_SAMPLER_TOKEN_REUSE:sampler token must be unique')
  if (usedTokens.size >= input.usedTokenLimit) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_TOKEN_LIMIT:used sampler token tombstones reached their fixed bound')
  }
  if (registry.size > 0) throw new Error('E_BENCH_MEMORY_SAMPLER_CONCURRENCY:another sampler is already active')
  if (finalizedRegistry.size > 0) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STALE_FINALIZATION_RECEIPT:release the previous finalization receipt before starting another sampler')
  }
  if (!Number.isSafeInteger(input.gcEntryLimit) || input.gcEntryLimit < 1) {
    throw new Error('E_BENCH_GC_ENTRY_LIMIT:gcEntryLimit must be a positive integer')
  }
  const perfHooks = process.getBuiltinModule?.('node:perf_hooks')
  const PerformanceObserver = perfHooks?.PerformanceObserver
  const performance = perfHooks?.performance
  if (!PerformanceObserver?.supportedEntryTypes?.includes('gc') || !performance) {
    throw new Error('E_BENCH_GC_OBSERVER_UNSUPPORTED:node:perf_hooks gc entries are required')
  }
  const monotonicNow = () => Number(process.hrtime.bigint()) / 1_000_000
  const state = {
    cancelled: false,
    done: false,
    failure: null,
    failureContext: null,
    gcDroppedEntryCount: 0,
    gcEntries: [],
    gcObserver: null,
    gcTimeOrigin: performance.timeOrigin,
    index: 0,
    lastAcknowledgedBatchSequence: 0,
    nextBatchSequence: 1,
    pendingBatch: null,
    samples: [],
    startedAt: monotonicNow(),
    timer: null,
  }
  state.commitFinalization = metadata => {
    const acknowledgedSequence = metadata?.acknowledgedSequence
    if (!state.done) throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:cannot finalize an active sampler')
    if (!state.pendingBatch || acknowledgedSequence !== state.pendingBatch.sequence) {
      throw new Error(`E_BENCH_MEMORY_SAMPLER_FINALIZE:expected pending batch ${state.pendingBatch?.sequence ?? 'none'}, received ${acknowledgedSequence}`)
    }
    const responseLossInjected = metadata?.responseLossInjected === true
    const responseLossTransport = metadata?.responseLossTransport ?? null
    const responseLossHarnessToken = metadata?.responseLossHarnessToken ?? null
    if (responseLossInjected
      ? responseLossTransport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
        || typeof responseLossHarnessToken !== 'string'
        || responseLossHarnessToken.length === 0
        || responseLossHarnessToken.length > 128
        || responseLossHarnessToken.trim() !== responseLossHarnessToken
      : responseLossTransport !== null || responseLossHarnessToken !== null) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:invalid response-loss transport metadata')
    }
    const receipt = {
      token,
      acknowledgedSequence,
      responseLossInjected,
      responseLossTransport,
      responseLossHarnessToken,
    }
    finalizedRegistry.set(token, receipt)
    state.lastAcknowledgedBatchSequence = acknowledgedSequence
    state.pendingBatch = null
    if (!registry.delete(token)) {
      finalizedRegistry.delete(token)
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:active sampler disappeared before finalization commit')
    }
    return receipt
  }
  const recordGcEntries = entries => {
    for (const entry of entries) {
      if (state.gcEntries.length >= input.gcEntryLimit) {
        state.gcDroppedEntryCount += 1
        continue
      }
      const startedAt = state.gcTimeOrigin + entry.startTime
      state.gcEntries.push({
        observedAt: Date.now(),
        startedAt,
        finishedAt: startedAt + entry.duration,
        durationMs: entry.duration,
        kind: entry.detail?.kind ?? null,
        flags: entry.detail?.flags ?? null,
      })
    }
  }
  const finish = (failure, failureContext = null) => {
    if (state.done) return
    if (state.timer !== null) clearTimeout(state.timer)
    state.timer = null
    if (state.gcObserver) {
      recordGcEntries(state.gcObserver.takeRecords())
      state.gcObserver.disconnect()
      state.gcObserver = null
    }
    state.failure = failure
    state.failureContext = failureContext
    state.done = true
  }
  state.gcObserver = new PerformanceObserver(list => recordGcEntries(list.getEntries()))
  try {
    state.gcObserver.observe({ type: 'gc' })
  } catch (error) {
    state.gcObserver.disconnect()
    state.gcObserver = null
    throw error
  }
  const schedule = () => {
    if (state.cancelled || state.done) return
    const deadline = state.startedAt + (state.index + 1) * input.sampleIntervalMs
    state.timer = setTimeout(capture, Math.max(0, deadline - monotonicNow()))
    state.timer.unref?.()
  }
  const capture = () => {
    if (state.cancelled || state.done) return
    state.timer = null
    const index = state.index
    const scheduledOffsetMs = (index + 1) * input.sampleIntervalMs
    const captureStartedAt = monotonicNow()
    const latenessMs = captureStartedAt - (state.startedAt + scheduledOffsetMs)
    if (input.fatalLatenessMs !== null && latenessMs > input.fatalLatenessMs) {
      finish(
        `E_BENCH_SAMPLE_LATE:${input.label}-${index} was ${latenessMs}ms late`,
        {
          sampledAt: Date.now(),
          index,
          scheduledOffsetMs,
          startedOffsetMs: captureStartedAt - state.startedAt,
          latenessMs,
          capturedSampleCount: state.index,
          previousSchedule: state.samples.at(-1)?.schedule ?? null,
        }
      )
      return
    }
    try {
      const destroyedWindowIdsDuringRead = []
      const windows = []
      for (const browserWindow of BrowserWindow.getAllWindows()) {
        const id = browserWindow.id
        try {
          const webContents = browserWindow.webContents
          if (browserWindow.isDestroyed() || webContents.isDestroyed()) {
            destroyedWindowIdsDuringRead.push(id)
            continue
          }
          windows.push({
            destroyed: false,
            id,
            minimized: browserWindow.isMinimized(),
            osProcessId: webContents.getOSProcessId(),
            title: browserWindow.getTitle(),
            url: webContents.getURL(),
            visible: browserWindow.isVisible(),
            webContentsId: webContents.id,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (browserWindow.isDestroyed() || /destroyed/iu.test(message)) {
            destroyedWindowIdsDuringRead.push(id)
            continue
          }
          throw error
        }
      }
      const appMetrics = app.getAppMetrics().map(metric => ({
        pid: metric.pid,
        type: metric.type,
        creationTime: metric.creationTime ?? null,
        name: metric.name ?? null,
        serviceName: metric.serviceName ?? null,
        memory: {
          workingSetSize: metric.memory?.workingSetSize ?? null,
          privateBytes: metric.memory?.privateBytes ?? null,
        },
      }))
      state.samples.push({
        sampledAt: Date.now(),
        appMetrics,
        destroyedWindowIdsDuringRead,
        windows,
        schedule: {
          index,
          scheduledOffsetMs,
          startedOffsetMs: captureStartedAt - state.startedAt,
          latenessMs: Math.max(0, latenessMs),
          captureDurationMs: monotonicNow() - captureStartedAt,
        },
      })
      state.index += 1
      if (state.index === input.sampleCount) finish(null)
      else schedule()
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error))
    }
  }
  state.cancel = () => {
    state.cancelled = true
    finish('E_BENCH_SAMPLE_ABORTED:fixed sampler was aborted')
  }
  usedTokens.add(token)
  registry.set(token, state)
  schedule()
  return {
    mode: input.mode,
    transportMode: input.transportMode,
    sampleCount: input.sampleCount,
    sampleIntervalMs: input.sampleIntervalMs,
    gcObserver: 'node:perf_hooks',
    gcEntryLimit: input.gcEntryLimit,
  }
}

function drainBatchedMemorySampler(_, input) {
  const registry = globalThis.__devhubR9BatchedMemorySamplers
  const state = registry?.get(input?.token)
  if (!state) return null
  const acknowledgedSequence = input?.acknowledgedSequence
  if (!Number.isSafeInteger(acknowledgedSequence) || acknowledgedSequence < 0) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_ACK:acknowledgedSequence must be a non-negative integer')
  }
  if (state.pendingBatch) {
    if (acknowledgedSequence === state.pendingBatch.sequence) {
      state.lastAcknowledgedBatchSequence = acknowledgedSequence
      state.pendingBatch = null
    } else if (acknowledgedSequence !== state.lastAcknowledgedBatchSequence) {
      throw new Error(`E_BENCH_MEMORY_SAMPLER_ACK:expected ${state.lastAcknowledgedBatchSequence} or ${state.pendingBatch.sequence}, received ${acknowledgedSequence}`)
    }
  } else if (acknowledgedSequence !== state.lastAcknowledgedBatchSequence) {
    throw new Error(`E_BENCH_MEMORY_SAMPLER_ACK:expected ${state.lastAcknowledgedBatchSequence}, received ${acknowledgedSequence}`)
  }
  if (!state.pendingBatch) {
    state.pendingBatch = {
      sequence: state.nextBatchSequence,
      deliveryAttempt: 0,
      done: state.done,
      failure: state.failure,
      failureContext: state.failureContext,
      capturedSampleCount: state.index,
      samples: state.samples.splice(0),
      gcObservation: {
        supported: true,
        timeOrigin: state.gcTimeOrigin,
        droppedEntryCount: state.gcDroppedEntryCount,
        entries: state.gcEntries.splice(0),
      },
    }
    state.nextBatchSequence += 1
  }
  state.pendingBatch.deliveryAttempt += 1
  return state.pendingBatch
}

async function startFinalizationResponseLossHarness({ app, BrowserWindow, ipcMain }, input) {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  const harnessRegistryKey = '__devhubR9FinalizationResponseLossHarnesses'
  const samplerRegistry = globalThis.__devhubR9BatchedMemorySamplers
  const finalizedRegistry = globalThis.__devhubR9FinalizedMemorySamplers
  const harnessRegistry = globalThis[harnessRegistryKey] instanceof Map
    ? globalThis[harnessRegistryKey]
    : (globalThis[harnessRegistryKey] = new Map())
  const samplerToken = input?.samplerToken
  const harnessToken = input?.harnessToken
  const channel = input?.channel
  const acknowledgedSequence = input?.acknowledgedSequence
  if (!uuidV4Pattern.test(samplerToken) || !uuidV4Pattern.test(harnessToken)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:sampler and harness tokens must be canonical UUIDv4 values')
  }
  if (channel !== `devhub-r9-finalization-response-loss:${harnessToken}`) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:invalid IPC channel')
  }
  if (!Number.isSafeInteger(acknowledgedSequence) || acknowledgedSequence < 1) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:acknowledgedSequence must be a positive integer')
  }
  if (!(samplerRegistry instanceof Map) || !(finalizedRegistry instanceof Map)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:sampler registries are unavailable')
  }
  if (harnessRegistry.size > 0 || harnessRegistry.has(harnessToken)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:another response-loss harness is active')
  }
  const state = samplerRegistry.get(samplerToken)
  if (!state || !state.done || typeof state.commitFinalization !== 'function') {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:completed sampler state is unavailable')
  }
  if (!state.pendingBatch || state.pendingBatch.sequence !== acknowledgedSequence) {
    throw new Error(`E_BENCH_RESPONSE_LOSS_HARNESS:expected pending batch ${state.pendingBatch?.sequence ?? 'none'}, received ${acknowledgedSequence}`)
  }
  if (finalizedRegistry.has(samplerToken)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:finalization receipt already exists')
  }
  const browserWindow = new BrowserWindow({
    width: 320,
    height: 180,
    show: false,
    skipTaskbar: true,
    title: 'DEVHUB R9 RESPONSE LOSS HARNESS',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
    },
  })
  const record = {
    schemaVersion: 'devhub-r9-renderer-response-loss-harness-v4',
    transport: 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound',
    harnessToken,
    samplerToken,
    channel,
    acknowledgedSequence,
    browserWindowId: browserWindow.id,
    webContentsId: browserWindow.webContents.id,
    rendererPid: null,
    rendererCreationTime: null,
    invocationRendererIdentity: null,
    url: null,
    windowVisible: browserWindow.isVisible(),
    loadedAt: null,
    invocationCount: 0,
    payloadValidated: false,
    senderMatched: false,
    senderProcessMatched: false,
    activeStateAbsentAfterCommit: false,
    receiptObservedAfterCommit: false,
    windowClosedObserved: false,
    senderDestroyedObserved: false,
    windowDestroyDeferred: false,
    windowDestroyDispatched: false,
    rendererDestructionObservedBeforeHandlerReturn: false,
    handlerReturned: false,
    handlerSettled: false,
    handlerRegistered: false,
    events: [],
    failure: null,
  }
  let resolveHandlerSettlement
  const handlerSettlement = new Promise(resolve => { resolveHandlerSettlement = resolve })
  const entry = { browserWindow, record, handlerSettlement }
  harnessRegistry.set(harnessToken, entry)
  const addEvent = type => record.events.push({
    sequence: record.events.length + 1,
    type,
    at: new Date().toISOString(),
  })
  const handler = async (event, payload) => {
    record.invocationCount += 1
    addEvent('handler-invoked')
    try {
      const sender = event.sender
      const senderWindow = BrowserWindow.fromWebContents(sender)
      const invocationRendererPid = sender.getOSProcessId()
      const invocationRendererMetrics = app.getAppMetrics().filter(metric => metric.pid === invocationRendererPid)
      const invocationRendererMetric = invocationRendererMetrics.length === 1
        ? invocationRendererMetrics[0]
        : null
      record.invocationRendererIdentity = invocationRendererMetric
        ? { pid: invocationRendererPid, creationTime: invocationRendererMetric.creationTime }
        : null
      record.senderProcessMatched = invocationRendererPid === record.rendererPid
        && Number.isFinite(invocationRendererMetric?.creationTime)
        && invocationRendererMetric.creationTime === record.rendererCreationTime
      record.senderMatched = sender.id === record.webContentsId
        && senderWindow?.id === record.browserWindowId
        && event.senderFrame === sender.mainFrame
        && event.senderFrame?.url === record.url
        && record.senderProcessMatched
      const payloadKeys = payload && typeof payload === 'object' ? Object.keys(payload).sort() : []
      record.payloadValidated = record.invocationCount === 1
        && record.senderMatched
        && JSON.stringify(payloadKeys) === JSON.stringify([
          'acknowledgedSequence',
          'harnessToken',
          'samplerToken',
        ])
        && payload.harnessToken === harnessToken
        && payload.samplerToken === samplerToken
        && payload.acknowledgedSequence === acknowledgedSequence
      if (!record.payloadValidated) throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:IPC sender or payload mismatch')
      addEvent('payload-validated')
      const receipt = state.commitFinalization({
        acknowledgedSequence,
        responseLossInjected: true,
        responseLossTransport: 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound',
        responseLossHarnessToken: harnessToken,
      })
      addEvent('finalization-committed')
      record.activeStateAbsentAfterCommit = !samplerRegistry.has(samplerToken)
      record.receiptObservedAfterCommit = finalizedRegistry.get(samplerToken) === receipt
      if (!record.activeStateAbsentAfterCommit || !record.receiptObservedAfterCommit) {
        throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:finalization commit was not durable before renderer destruction')
      }
      addEvent('active-state-absent')
      let resolveWindowClosed
      let resolveSenderDestroyed
      const windowClosed = new Promise(resolve => { resolveWindowClosed = resolve })
      const senderDestroyed = new Promise(resolve => { resolveSenderDestroyed = resolve })
      const onWindowClosed = () => {
        record.windowClosedObserved = true
        resolveWindowClosed()
      }
      const onSenderDestroyed = () => {
        record.senderDestroyedObserved = true
        resolveSenderDestroyed()
      }
      if (browserWindow.isDestroyed()) onWindowClosed()
      else browserWindow.once('closed', onWindowClosed)
      if (sender.isDestroyed()) onSenderDestroyed()
      else sender.once('destroyed', onSenderDestroyed)
      record.windowDestroyDeferred = true
      addEvent('window-destroy-scheduled')
      let destructionTimer = null
      try {
        const destroyDispatched = new Promise((resolve, reject) => {
          setImmediate(() => {
            try {
              if (browserWindow.isDestroyed()) {
                throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:renderer was destroyed before deferred dispatch')
              }
              record.windowDestroyDispatched = true
              addEvent('window-destroy-dispatched')
              browserWindow.destroy()
              resolve()
            } catch (error) {
              reject(error)
            }
          })
        })
        await Promise.race([
          Promise.all([destroyDispatched, windowClosed, senderDestroyed]),
          new Promise((_, reject) => {
            destructionTimer = setTimeout(() => {
              reject(new Error('E_BENCH_RESPONSE_LOSS_HARNESS:native renderer destruction was not observed within 5000ms'))
            }, 5_000)
            destructionTimer.unref?.()
          }),
        ])
      } finally {
        if (destructionTimer !== null) clearTimeout(destructionTimer)
        if (!record.windowClosedObserved) browserWindow.removeListener('closed', onWindowClosed)
        if (!record.senderDestroyedObserved && !sender.isDestroyed()) sender.removeListener('destroyed', onSenderDestroyed)
      }
      record.rendererDestructionObservedBeforeHandlerReturn = record.windowClosedObserved
        && record.senderDestroyedObserved
        && browserWindow.isDestroyed()
        && sender.isDestroyed()
      if (!record.rendererDestructionObservedBeforeHandlerReturn) {
        throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:native renderer destruction was incomplete before handler return')
      }
      addEvent('renderer-destruction-observed')
      record.handlerReturned = true
      addEvent('handler-returned')
      return { responseShouldBeUndeliverable: true }
    } catch (error) {
      record.failure = {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      }
      throw error
    } finally {
      record.handlerSettled = true
      resolveHandlerSettlement()
    }
  }
  let handlerRegistered = false
  try {
    ipcMain.handle(channel, handler)
    handlerRegistered = true
    record.handlerRegistered = true
    const document = `<!doctype html><meta charset="utf-8"><title>DevHub response-loss harness</title><script>window.__devhubR9Invoke=(channel,payload)=>require('electron').ipcRenderer.invoke(channel,payload)</script>`
    await browserWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(document)}#${harnessToken}`)
    record.loadedAt = new Date().toISOString()
    record.rendererPid = browserWindow.webContents.getOSProcessId()
    const rendererMetrics = app.getAppMetrics().filter(metric => metric.pid === record.rendererPid)
    record.rendererCreationTime = rendererMetrics.length === 1 ? rendererMetrics[0].creationTime : null
    record.url = browserWindow.webContents.getURL()
    if (!Number.isInteger(record.rendererPid)
      || record.rendererPid <= 0
      || !Number.isFinite(record.rendererCreationTime)
      || !record.url.startsWith('data:text/html;charset=utf-8,')
      || !record.url.endsWith(`#${harnessToken}`)
      || browserWindow.isVisible()) {
      throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:hidden renderer identity is unavailable')
    }
    return structuredClone(record)
  } catch (error) {
    if (handlerRegistered) {
      ipcMain.removeHandler(channel)
      record.handlerRegistered = false
    }
    if (!browserWindow.isDestroyed()) browserWindow.destroy()
    harnessRegistry.delete(harnessToken)
    throw error
  }
}

async function observeFinalizationResponseLossHarnessSettlement(_, input) {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  const harnessRegistry = globalThis.__devhubR9FinalizationResponseLossHarnesses
  const harnessToken = input?.harnessToken
  const samplerToken = input?.samplerToken
  const channel = input?.channel
  if (!uuidV4Pattern.test(harnessToken)
    || !uuidV4Pattern.test(samplerToken)
    || channel !== `devhub-r9-finalization-response-loss:${harnessToken}`) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:invalid settlement observation identity')
  }
  const entry = harnessRegistry instanceof Map ? harnessRegistry.get(harnessToken) : null
  if (!entry?.record
    || !(entry.handlerSettlement instanceof Promise)
    || entry.record.harnessToken !== harnessToken
    || entry.record.samplerToken !== samplerToken
    || entry.record.channel !== channel) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:settlement observation is unavailable')
  }
  await entry.handlerSettlement
  if (entry.record.handlerSettled !== true) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:handler settlement promise resolved without a settled record')
  }
  return structuredClone(entry.record)
}

function finalizeBatchedMemorySampler(_, input) {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  const registry = globalThis.__devhubR9BatchedMemorySamplers
  const finalizedRegistryKey = '__devhubR9FinalizedMemorySamplers'
  const finalizedRegistry = globalThis[finalizedRegistryKey] instanceof Map
    ? globalThis[finalizedRegistryKey]
    : (globalThis[finalizedRegistryKey] = new Map())
  const harnessRegistry = globalThis.__devhubR9FinalizationResponseLossHarnesses
  const token = input?.token
  const forensicReplay = input?.forensicReplay === true
  const forensicHarnessToken = input?.forensicHarnessToken ?? null
  const forensicSnapshot = () => {
    const matchingHarnesses = harnessRegistry instanceof Map
      ? [...harnessRegistry.entries()].filter(([, entry]) => entry?.record?.samplerToken === token)
      : []
    const expectedHarness = harnessRegistry instanceof Map && typeof forensicHarnessToken === 'string'
      ? harnessRegistry.get(forensicHarnessToken)
      : null
    const harnessRecord = expectedHarness?.record
      ?? (matchingHarnesses.length === 1 ? matchingHarnesses[0][1]?.record : null)
    const receipt = finalizedRegistry.get(token)
    return {
      schemaVersion: 'devhub-r9-response-loss-replay-forensic-v1',
      expectedHarnessToken: forensicHarnessToken,
      activeStatePresent: registry instanceof Map && registry.has(token),
      receiptPresent: receipt !== undefined,
      receipt: receipt && typeof receipt === 'object' ? structuredClone(receipt) : null,
      matchingHarnessCount: matchingHarnesses.length,
      matchingHarnessTokens: matchingHarnesses.map(([harnessToken]) => harnessToken).sort(),
      responseLossHarness: harnessRecord ? structuredClone(harnessRecord) : null,
    }
  }
  const respond = value => forensicReplay
    ? {
        schemaVersion: 'devhub-r9-response-loss-replay-envelope-v1',
        ok: true,
        value,
        failure: null,
        forensic: forensicSnapshot(),
      }
    : value
  try {
    if (typeof token !== 'string' || token.length === 0 || token.length > 128 || token.trim() !== token) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:token must be a bounded non-empty string')
    }
    if (forensicReplay && !uuidV4Pattern.test(forensicHarnessToken)) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:forensic harness token must be a canonical UUIDv4 value')
    }
    const acknowledgedSequence = input?.acknowledgedSequence
    if (!Number.isSafeInteger(acknowledgedSequence) || acknowledgedSequence < 0) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:acknowledgedSequence must be a non-negative integer')
    }
    const state = registry?.get(token)
    if (!state) {
      const receipt = finalizedRegistry.get(token)
      if (!receipt) throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:unknown sampler token')
      if (receipt.token !== token
        || !Number.isSafeInteger(receipt.acknowledgedSequence)
        || receipt.acknowledgedSequence < 0
        || typeof receipt.responseLossInjected !== 'boolean'
        || (receipt.responseLossInjected
          ? receipt.responseLossTransport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
            || !uuidV4Pattern.test(token)
            || !uuidV4Pattern.test(receipt.responseLossHarnessToken)
          : receipt.responseLossTransport !== null || receipt.responseLossHarnessToken !== null)
        || receipt.acknowledgedSequence !== acknowledgedSequence) {
        throw new Error(`E_BENCH_MEMORY_SAMPLER_FINALIZE:expected finalized batch ${receipt.acknowledgedSequence}, received ${acknowledgedSequence}`)
      }
      const harnessEntry = receipt.responseLossInjected
        ? harnessRegistry?.get(receipt.responseLossHarnessToken)
        : null
      if (receipt.responseLossInjected && (!harnessEntry?.record
        || harnessEntry.record.harnessToken !== receipt.responseLossHarnessToken
        || harnessEntry.record.samplerToken !== token
        || harnessEntry.record.channel !== `devhub-r9-finalization-response-loss:${receipt.responseLossHarnessToken}`)) {
        throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:response-loss harness audit is unavailable')
      }
      return respond({
        finalized: true,
        alreadyAbsent: true,
        token,
        acknowledgedSequence,
        responseLossInjected: receipt.responseLossInjected,
        responseLossTransport: receipt.responseLossTransport,
        responseLossHarnessToken: receipt.responseLossHarnessToken,
        responseLossHarness: harnessEntry?.record ? structuredClone(harnessEntry.record) : null,
      })
    }
    if (typeof state.commitFinalization !== 'function') {
      throw new Error('E_BENCH_MEMORY_SAMPLER_FINALIZE:finalization transaction is unavailable')
    }
    const receipt = state.commitFinalization({
      acknowledgedSequence,
      responseLossInjected: false,
      responseLossTransport: null,
      responseLossHarnessToken: null,
    })
    return respond({
      finalized: true,
      alreadyAbsent: false,
      token,
      acknowledgedSequence,
      responseLossInjected: receipt.responseLossInjected,
      responseLossTransport: receipt.responseLossTransport,
      responseLossHarnessToken: receipt.responseLossHarnessToken,
      responseLossHarness: null,
    })
  } catch (error) {
    if (!forensicReplay) throw error
    return {
      schemaVersion: 'devhub-r9-response-loss-replay-envelope-v1',
      ok: false,
      value: null,
      failure: {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      },
      forensic: forensicSnapshot(),
    }
  }
}

function releaseBatchedMemorySamplerFinalization(electron, input) {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  const finalizedRegistry = globalThis.__devhubR9FinalizedMemorySamplers
  const harnessRegistry = globalThis.__devhubR9FinalizationResponseLossHarnesses
  const token = input?.token
  if (typeof token !== 'string' || token.length === 0 || token.length > 128 || token.trim() !== token) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:token must be a bounded non-empty string')
  }
  const acknowledgedSequence = input?.acknowledgedSequence
  if (!Number.isSafeInteger(acknowledgedSequence) || acknowledgedSequence < 0) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:acknowledgedSequence must be a non-negative integer')
  }
  const receipt = finalizedRegistry instanceof Map ? finalizedRegistry.get(token) : null
  if (!receipt) throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:unknown sampler token')
  if (receipt.token !== token
    || !Number.isSafeInteger(receipt.acknowledgedSequence)
    || receipt.acknowledgedSequence < 0
    || typeof receipt.responseLossInjected !== 'boolean'
    || (receipt.responseLossInjected
      ? receipt.responseLossTransport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
        || !uuidV4Pattern.test(token)
        || !uuidV4Pattern.test(receipt.responseLossHarnessToken)
      : receipt.responseLossTransport !== null || receipt.responseLossHarnessToken !== null)
    || receipt.acknowledgedSequence !== acknowledgedSequence) {
    throw new Error(`E_BENCH_MEMORY_SAMPLER_RELEASE:expected finalized batch ${receipt.acknowledgedSequence}, received ${acknowledgedSequence}`)
  }
  let responseLossHarness = null
  let responseLossEntry = null
  if (receipt.responseLossInjected) {
    const entry = harnessRegistry instanceof Map
      ? harnessRegistry.get(receipt.responseLossHarnessToken)
      : null
    const record = entry?.record
    if (!entry || !record
      || !uuidV4Pattern.test(receipt.responseLossHarnessToken)
      || !uuidV4Pattern.test(record.harnessToken)
      || record.harnessToken !== receipt.responseLossHarnessToken
      || record.samplerToken !== token
      || record.channel !== `devhub-r9-finalization-response-loss:${receipt.responseLossHarnessToken}`
      || record.acknowledgedSequence !== acknowledgedSequence
      || record.transport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
      || record.invocationCount !== 1
      || record.senderProcessMatched !== true
      || record.windowClosedObserved !== true
      || record.senderDestroyedObserved !== true
      || record.windowDestroyDeferred !== true
      || record.windowDestroyDispatched !== true
      || record.rendererDestructionObservedBeforeHandlerReturn !== true
      || record.handlerReturned !== true
      || record.handlerSettled !== true
      || record.handlerRegistered !== true
      || record.failure !== null
      || !(entry.handlerSettlement instanceof Promise)
      || typeof entry.browserWindow?.isDestroyed !== 'function'
      || typeof entry.browserWindow?.destroy !== 'function'
      || typeof electron?.ipcMain?.removeHandler !== 'function') {
      throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:response-loss harness is incomplete')
    }
    responseLossEntry = entry
  }
  if (!finalizedRegistry.delete(token) || finalizedRegistry.has(token)) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:could not release finalization receipt')
  }
  if (responseLossEntry) {
    electron.ipcMain.removeHandler(responseLossEntry.record.channel)
    responseLossEntry.record.handlerRegistered = false
    if (!responseLossEntry.browserWindow.isDestroyed()) responseLossEntry.browserWindow.destroy()
    const windowDestroyed = responseLossEntry.browserWindow.isDestroyed()
    const harnessReleased = harnessRegistry.delete(receipt.responseLossHarnessToken)
      && !harnessRegistry.has(receipt.responseLossHarnessToken)
    if (!windowDestroyed || !harnessReleased) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_RELEASE:could not release response-loss harness')
    }
    responseLossHarness = {
      harnessToken: receipt.responseLossHarnessToken,
      handlerRemoved: true,
      harnessReleased: true,
      windowDestroyed,
      remainingHarnessCount: harnessRegistry.size,
    }
  }
  return {
    released: true,
    token,
    acknowledgedSequence,
    responseLossInjected: receipt.responseLossInjected,
    responseLossTransport: receipt.responseLossTransport,
    responseLossHarnessToken: receipt.responseLossHarnessToken,
    responseLossHarness,
    remainingReceiptCount: finalizedRegistry.size,
  }
}

function stopBatchedMemorySampler(electron, token) {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
  const registry = globalThis.__devhubR9BatchedMemorySamplers
  const finalizedRegistry = globalThis.__devhubR9FinalizedMemorySamplers
  const harnessRegistry = globalThis.__devhubR9FinalizationResponseLossHarnesses
  if (typeof token !== 'string' || token.length === 0 || token.length > 128 || token.trim() !== token) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:token must be a bounded non-empty string')
  }
  if (!(registry instanceof Map) || !(finalizedRegistry instanceof Map)) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:sampler registries are unavailable')
  }
  const state = registry.get(token)
  const receipt = finalizedRegistry.get(token)
  if (receipt !== undefined && (receipt.token !== token
    || !Number.isSafeInteger(receipt.acknowledgedSequence)
    || receipt.acknowledgedSequence < 0
    || typeof receipt.responseLossInjected !== 'boolean'
    || (receipt.responseLossInjected
      ? receipt.responseLossTransport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
        || !uuidV4Pattern.test(token)
        || !uuidV4Pattern.test(receipt.responseLossHarnessToken)
      : receipt.responseLossTransport !== null || receipt.responseLossHarnessToken !== null))) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:finalization receipt does not match the sampler token')
  }
  if (state && receipt !== undefined) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:active state and finalization receipt coexist')
  }
  const receiptMatched = receipt !== undefined
  const matchingHarnessEntries = harnessRegistry instanceof Map
    ? [...harnessRegistry.entries()].filter(([, entry]) => entry?.record?.samplerToken === token)
    : []
  const matchingHarness = matchingHarnessEntries[0] ?? null
  const matchingHarnessRecord = matchingHarness?.[1]?.record
  if (matchingHarnessEntries.length > 1
    || (receipt !== undefined && receipt.responseLossInjected !== (matchingHarnessEntries.length === 1))
    || (receipt?.responseLossInjected
      && matchingHarnessEntries[0]?.[0] !== receipt.responseLossHarnessToken)) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:response-loss harness does not match the sampler')
  }
  if (matchingHarness && (!uuidV4Pattern.test(token)
    || !uuidV4Pattern.test(matchingHarness[0])
    || matchingHarnessRecord?.harnessToken !== matchingHarness[0]
    || matchingHarnessRecord.samplerToken !== token
    || matchingHarnessRecord.channel !== `devhub-r9-finalization-response-loss:${matchingHarness[0]}`
    || matchingHarnessRecord.transport !== 'renderer-ipc-invoke-deferred-destroy-await-v4-sender-birth-bound'
    || typeof matchingHarnessRecord.handlerRegistered !== 'boolean'
    || typeof matchingHarness[1].browserWindow?.isDestroyed !== 'function'
    || typeof matchingHarness[1].browserWindow?.destroy !== 'function'
    || (matchingHarnessRecord.handlerRegistered && typeof electron?.ipcMain?.removeHandler !== 'function'))) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:response-loss harness identity is invalid')
  }
  const harnessMatched = matchingHarnessEntries.length === 1
  let harnessReleased = false
  const receiptReleased = receiptMatched
    && finalizedRegistry.delete(token)
    && !finalizedRegistry.has(token)
  if (receiptMatched && !receiptReleased) {
    throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:could not release finalization receipt')
  }
  if (matchingHarnessEntries.length === 1) {
    const [harnessToken, entry] = matchingHarnessEntries[0]
    if (entry.record.handlerRegistered) {
      electron.ipcMain.removeHandler(entry.record.channel)
      entry.record.handlerRegistered = false
    }
    if (!entry.browserWindow.isDestroyed()) entry.browserWindow.destroy()
    harnessReleased = entry.browserWindow.isDestroyed()
      && harnessRegistry.delete(harnessToken)
      && !harnessRegistry.has(harnessToken)
    if (!harnessReleased) {
      throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:could not release response-loss harness')
    }
  }
  if (!state) {
    return {
      stopped: false,
      alreadyFinalized: receiptMatched,
      acknowledgedSequence: receipt?.acknowledgedSequence
        ?? matchingHarnessEntries[0]?.[1]?.record?.acknowledgedSequence
        ?? null,
      activeReleased: false,
      receiptMatched,
      receiptReleased,
      harnessMatched,
      harnessReleased,
      remainingActiveSamplerCount: registry.size,
      remainingReceiptCount: finalizedRegistry.size,
      remainingHarnessCount: harnessRegistry instanceof Map ? harnessRegistry.size : 0,
    }
  }
  state.cancel()
  const activeReleased = registry.delete(token) && !registry.has(token)
  if (!activeReleased) throw new Error('E_BENCH_MEMORY_SAMPLER_STOP:could not release active sampler state')
  return {
    stopped: true,
    alreadyFinalized: false,
    acknowledgedSequence: state.lastAcknowledgedBatchSequence,
    activeReleased,
    receiptMatched,
    receiptReleased,
    harnessMatched,
    harnessReleased,
    remainingActiveSamplerCount: registry.size,
    remainingReceiptCount: finalizedRegistry.size,
    remainingHarnessCount: harnessRegistry instanceof Map ? harnessRegistry.size : 0,
  }
}

async function finalizeBatchedMemorySamplerWithRendererResponseLoss(
  electronApp,
  input,
  runContext,
  label,
  onTransport,
  onRecovery
) {
  const harnessToken = randomUUID()
  const channel = `devhub-r9-finalization-response-loss:${harnessToken}`
  const setupWindow = electronApp.waitForEvent('window', { timeout: 20_000 })
  onTransport()
  const [page, setup] = await Promise.all([
    setupWindow,
    electronApp.evaluate(startFinalizationResponseLossHarness, {
      samplerToken: input.token,
      harnessToken,
      channel,
      acknowledgedSequence: input.acknowledgedSequence,
    }),
  ])
  if (setup?.schemaVersion !== 'devhub-r9-renderer-response-loss-harness-v4'
    || setup.transport !== FINALIZATION_RESPONSE_LOSS_TRANSPORT
    || setup.harnessToken !== harnessToken
    || setup.samplerToken !== input.token
    || setup.channel !== channel
    || setup.acknowledgedSequence !== input.acknowledgedSequence
    || setup.windowVisible !== false
    || setup.invocationCount !== 0
    || setup.invocationRendererIdentity !== null
    || setup.senderProcessMatched !== false
    || setup.windowClosedObserved !== false
    || setup.senderDestroyedObserved !== false
    || setup.windowDestroyDeferred !== false
    || setup.windowDestroyDispatched !== false
    || setup.rendererDestructionObservedBeforeHandlerReturn !== false
    || setup.handlerReturned !== false
    || setup.handlerSettled !== false
    || !Number.isInteger(setup.rendererPid)
    || setup.rendererPid <= 0
    || !Number.isFinite(setup.rendererCreationTime)
    || setup.handlerRegistered !== true
    || setup.events?.length !== 0
    || setup.failure !== null
    || page.isClosed()
    || page.url() !== setup.url
    || !setup.url.endsWith(`#${harnessToken}`)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:hidden renderer setup did not match its main-process record')
  }
  const rendererProcessIdentity = queryWindowsProcessIdentities([setup.rendererPid])[0] ?? null
  const rendererElectronProcessIdentity = {
    pid: setup.rendererPid,
    creationTime: setup.rendererCreationTime,
  }
  if (!rendererProcessIdentity
    || !processBirthMatches(rendererElectronProcessIdentity, rendererProcessIdentity)) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:renderer process birth identity is unavailable')
  }
  rememberOwnedProcesses(runContext, [{ ...rendererProcessIdentity, type: 'Tab' }])
  let pageCloseEventObserved = false
  let resolvePageClose
  const pageClosePromise = new Promise(resolvePromise => { resolvePageClose = resolvePromise })
  page.once('close', () => {
    pageCloseEventObserved = true
    resolvePageClose()
  })
  const firstStartedAt = new Date().toISOString()
  onTransport()
  let invocationError = null
  let responseDelivered = false
  try {
    await withTimeout(
      page.evaluate(({ ipcChannel, payload }) => {
        return window.__devhubR9Invoke(ipcChannel, payload)
      }, {
        ipcChannel: channel,
        payload: {
          harnessToken,
          samplerToken: input.token,
          acknowledgedSequence: input.acknowledgedSequence,
        },
      }).then(() => { responseDelivered = true }),
      5_000,
      'E_BENCH_RESPONSE_LOSS_HARNESS:IPC invoke did not settle after renderer destruction'
    )
  } catch (error) {
    invocationError = error
  }
  if (invocationError !== null && !pageCloseEventObserved) {
    await Promise.race([pageClosePromise, sleep(100)])
  }
  let handlerSettlementObservation = null
  let handlerSettlementFailure = null
  onTransport()
  try {
    handlerSettlementObservation = await withTimeout(
      electronApp.evaluate(observeFinalizationResponseLossHarnessSettlement, {
        harnessToken,
        samplerToken: input.token,
        channel,
      }),
      5_000,
      'E_BENCH_RESPONSE_LOSS_HARNESS:handler settlement was not observed within 5000ms'
    )
  } catch (error) {
    handlerSettlementFailure = errorRecord(error)
  }
  const firstFinishedAt = new Date().toISOString()
  const sameLiveMainProcess = runContext.mainProcessIdentity !== null
    && exactLiveProcessIdentities([runContext.mainProcessIdentity]).length === 1
  if (responseDelivered
    || invocationError === null
    || !page.isClosed()
    || !pageCloseEventObserved
    || !sameLiveMainProcess) {
    throw new Error(`E_BENCH_RESPONSE_LOSS_HARNESS:renderer response was not independently lost: ${JSON.stringify({
      responseDelivered,
      invocationError: invocationError ? errorRecord(invocationError) : null,
      pageClosed: page.isClosed(),
      pageCloseEventObserved,
      sameLiveMainProcess,
    })}`)
  }
  if (runContext.rendererResponseLossRecoveryCount >= runContext.maxRendererResponseLossRecoveriesPerRun) {
    throw new Error('E_BENCH_RESPONSE_LOSS_HARNESS:renderer response-loss recovery budget exhausted')
  }
  runContext.rendererResponseLossRecoveryCount += 1
  onRecovery()
  await sleep(2)
  const secondStartedAt = new Date().toISOString()
  const firstAttempt = {
    label,
    attempt: 1,
    startedAt: firstStartedAt,
    finishedAt: firstFinishedAt,
    status: 'response-lost-after-renderer-context-destroyed',
    source: 'playwright-page-evaluate',
    transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
    harnessToken,
    samplerToken: input.token,
    channel,
    acknowledgedSequence: input.acknowledgedSequence,
    responseDelivered: false,
    pageClosed: true,
    pageCloseEventObserved: true,
    sameLiveMainProcess,
    expectedMainProcessIdentity: runContext.mainProcessIdentity,
    rendererProcessIdentity,
    rendererElectronProcessIdentity,
    rendererUrl: setup.url,
    handlerSettlementObservation,
    handlerSettlementFailure,
    error: errorRecord(invocationError),
  }
  const secondAttempt = {
    label,
    attempt: 2,
    startedAt: secondStartedAt,
    finishedAt: null,
    status: 'replay-pending-after-renderer-response-loss',
    source: 'electron-main-idempotent-replay',
    transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
    harnessToken,
    samplerToken: input.token,
    channel,
    acknowledgedSequence: input.acknowledgedSequence,
    mainProcessIdentity: null,
  }
  runContext.snapshotAttempts.push(firstAttempt, secondAttempt)
  const replayEnvelope = await responseLossReplayEnvelopeWithForensicProbe(
    electronApp,
    input,
    harnessToken,
    onTransport
  )
  const mainProcessObservation = responseLossMainProcessObservation(runContext.mainProcessIdentity)
  const {
    finalization,
    harnessCommitAudit,
    replayPassed,
    replayProof,
  } = settleResponseLossReplayAttempt({
    firstAttempt,
    secondAttempt,
    replayEnvelope,
    runtimeMainIdentity: mainProcessObservation.identity,
    mainProcessIdentityFailure: mainProcessObservation.failure,
    finishedAt: new Date().toISOString(),
  })
  if (!replayPassed) {
    const failedReplayClauses = Object.entries(replayProof)
      .filter(([, passed]) => !passed)
      .map(([name]) => name)
    const failedHarnessClauses = Object.entries(harnessCommitAudit.clauses)
      .filter(([, passed]) => !passed)
      .map(([name]) => name)
    throw new Error(`E_BENCH_RESPONSE_LOSS_HARNESS:idempotent replay did not prove the committed renderer response loss: ${JSON.stringify({
      replayFailure: secondAttempt.replayFailure,
      forensicProbe: secondAttempt.forensicProbe,
      mainProcessIdentityFailure: secondAttempt.mainProcessIdentityFailure,
      failedReplayClauses,
      failedHarnessClauses,
    })}`)
  }
  return finalization
}

function failedMemorySamplerAudit({
  label,
  sampleCount,
  sampleIntervalMs,
  transportRoundTrips,
  maxTransportRoundTrips,
  transportRecoveryCount = 0,
  batchCount = 0,
  replayedBatchCount = 0,
  acknowledgedBatchSequence = 0,
  finalization = null,
  allowControlledTopologyTransitions,
  rawSamples,
  failure,
  failureContext,
  runnerHeartbeat = null,
  gcObservation = null,
  attribution = null,
}) {
  return {
    allPassed: false,
    label,
    mode: MEMORY_SAMPLER_MODE,
    transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
    sampleCount: rawSamples.length,
    expectedSampleCount: sampleCount,
    sampleIntervalMs,
    transportRoundTrips,
    maxTransportRoundTrips,
    transportRecoveryCount,
    batchCount,
    replayedBatchCount,
    acknowledgedBatchSequence,
    finalization,
    maxBufferedDurationMs: Math.min(MEMORY_SAMPLER_DRAIN_INTERVAL_MS, sampleCount * sampleIntervalMs),
    allowControlledTopologyTransitions,
    failure,
    failureContext,
    runnerHeartbeat,
    gcObservation,
    attribution,
    partialCadence: rawSamples.length > 0
      ? summarizeFixedDeadlineSchedule(rawSamples, { expectedIntervalMs: sampleIntervalMs })
      : null,
    recentSchedules: rawSamples.slice(-30).map(sample => ({
      sampledAt: sample.sampledAt,
      schedule: sample.schedule,
    })),
  }
}

async function captureRssTimeline(
  electronApp,
  label,
  sampleCount,
  sampleIntervalMs,
  runContext,
  benchmarkWindowState = null,
  signal = null,
  phase = 'changed',
  allowControlledTopologyTransitions = false
) {
  if (signal?.aborted) throw new Error('E_BENCH_SAMPLE_ABORTED:fixed sampler was aborted')
  const token = randomUUID()
  const expectedIndependentWindowLifecycles = runContext.independentWindowLifecycles
    .filter(row => row.expectedOpen)
    .map(row => ({
      windowId: row.windowId,
      tool: row.tool,
      expectedOpen: true,
      identity: row.identity ? { ...row.identity } : null,
      crashedAt: null,
      closedAt: null,
    }))
  const runnerHeartbeat = startRunnerHeartbeat({ label, sampleCount, sampleIntervalMs })
  let runnerHeartbeatSnapshot = null
  const stopRunnerHeartbeat = reason => {
    runnerHeartbeatSnapshot ??= runnerHeartbeat.stop(reason)
    return runnerHeartbeatSnapshot
  }
  let transportRoundTrips = 0
  let transportRecoveryCount = 0
  let acknowledgedBatchSequence = 0
  let batchCount = 0
  let replayedBatchCount = 0
  let finalization = null
  const rawSamples = []
  const gcEntries = []
  let gcDroppedEntryCount = 0
  let gcSupported = false
  let gcTimeOrigin = null
  const durationMs = sampleCount * sampleIntervalMs
  const responseLossRequested = runContext.finalizationResponseLossInjectionLabel === label
  let completed = false
  try {
    await electronApp.evaluate(startBatchedMemorySampler, {
      token,
      label,
      mode: MEMORY_SAMPLER_MODE,
      transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
      sampleCount,
      sampleIntervalMs,
      fatalLatenessMs: phase === 'changed' ? SAMPLE_LATE_HARD_LIMIT_MS : null,
      gcEntryLimit: MAIN_PROCESS_GC_ENTRY_LIMIT,
      usedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
    })
    transportRoundTrips += 1
    const drainStartedAt = monotonicNowMs()
    let nextDrainOffsetMs = Math.min(MEMORY_SAMPLER_DRAIN_INTERVAL_MS, durationMs)
    while (!completed) {
      await waitForMonotonicDeadline(drainStartedAt + nextDrainOffsetMs, signal)
      const batch = await evaluateElectronMainTransportWithRecovery(
        electronApp,
        drainBatchedMemorySampler,
        { token, acknowledgedSequence: acknowledgedBatchSequence },
        runContext,
        `memory-sampler:${label}:drain-${batchCount + 1}`,
        () => { transportRoundTrips += 1 },
        () => { transportRecoveryCount += 1 }
      )
      if (!batch) throw new Error(`E_BENCH_MEMORY_SAMPLER_MISSING:${label}`)
      if (batch.sequence !== acknowledgedBatchSequence + 1) {
        throw new Error(`E_BENCH_MEMORY_SAMPLER_SEQUENCE:${label} expected ${acknowledgedBatchSequence + 1}, received ${batch.sequence}`)
      }
      if (!Number.isSafeInteger(batch.deliveryAttempt) || batch.deliveryAttempt < 1) {
        throw new Error(`E_BENCH_MEMORY_SAMPLER_DELIVERY:${label} returned an invalid delivery attempt`)
      }
      if (!batch.gcObservation?.supported || !Number.isFinite(batch.gcObservation.timeOrigin)) {
        throw new Error(`E_BENCH_GC_OBSERVER_MISSING:${label}`)
      }
      if (gcTimeOrigin !== null && gcTimeOrigin !== batch.gcObservation.timeOrigin) {
        throw new Error(`E_BENCH_GC_TIME_ORIGIN_CHANGED:${label}`)
      }
      acknowledgedBatchSequence = batch.sequence
      batchCount += 1
      if (batch.deliveryAttempt > 1) replayedBatchCount += 1
      gcSupported = true
      gcTimeOrigin ??= batch.gcObservation.timeOrigin
      gcDroppedEntryCount = Math.max(gcDroppedEntryCount, batch.gcObservation.droppedEntryCount)
      gcEntries.push(...batch.gcObservation.entries)
      rawSamples.push(...batch.samples)
      for (const sample of batch.samples) rememberOwnedProcesses(runContext, sample.appMetrics)
      if (batch.failure) {
        const heartbeatSnapshot = stopRunnerHeartbeat('main-sampler-failed')
        const heartbeatAudit = summarizeRunnerHeartbeat(heartbeatSnapshot)
        const gcObservation = summarizeMainProcessGcObservation({
          supported: gcSupported,
          timeOrigin: gcTimeOrigin,
          entries: gcEntries,
          droppedEntryCount: gcDroppedEntryCount,
        })
        runContext.memorySamplerAudits.push(failedMemorySamplerAudit({
          label,
          sampleCount,
          sampleIntervalMs,
          transportRoundTrips,
          maxTransportRoundTrips: memorySamplerMaxTransportRoundTrips(
            sampleCount,
            sampleIntervalMs,
            transportRecoveryCount,
            responseLossRequested
          ),
          transportRecoveryCount,
          batchCount,
          replayedBatchCount,
          acknowledgedBatchSequence,
          finalization,
          allowControlledTopologyTransitions,
          rawSamples,
          failure: batch.failure,
          failureContext: batch.failureContext,
          runnerHeartbeat: heartbeatAudit,
          gcObservation,
          attribution: summarizeSamplerStallAttribution(batch.failureContext, gcObservation, heartbeatSnapshot),
        }))
        throw new Error(batch.failure)
      }
      completed = batch.done
      if (completed) break
      if (nextDrainOffsetMs < durationMs) {
        nextDrainOffsetMs = Math.min(durationMs, nextDrainOffsetMs + MEMORY_SAMPLER_DRAIN_INTERVAL_MS)
      } else if (nextDrainOffsetMs === durationMs) {
        nextDrainOffsetMs = durationMs + SAMPLE_LATE_HARD_LIMIT_MS + 25
      } else {
        throw new Error(`E_BENCH_SAMPLE_INCOMPLETE:${label} did not finish by its bounded deadline`)
      }
    }
    const finalizationInput = { token, acknowledgedSequence: acknowledgedBatchSequence }
    finalization = responseLossRequested
      ? await finalizeBatchedMemorySamplerWithRendererResponseLoss(
          electronApp,
          finalizationInput,
          runContext,
          `memory-sampler:${label}:finalize-${acknowledgedBatchSequence}`,
          () => { transportRoundTrips += 1 },
          () => { transportRecoveryCount += 1 }
        )
      : await evaluateElectronMainTransportWithRecovery(
          electronApp,
          finalizeBatchedMemorySampler,
          finalizationInput,
          runContext,
          `memory-sampler:${label}:finalize-${acknowledgedBatchSequence}`,
          () => { transportRoundTrips += 1 },
          () => { transportRecoveryCount += 1 }
        )
    if (finalization?.finalized !== true
      || finalization.acknowledgedSequence !== acknowledgedBatchSequence) {
      throw new Error(`E_BENCH_MEMORY_SAMPLER_FINALIZE:${label} did not acknowledge its final batch`)
    }
    const release = await evaluateElectronMainTransportWithRecovery(
      electronApp,
      releaseBatchedMemorySamplerFinalization,
      { token, acknowledgedSequence: acknowledgedBatchSequence },
      runContext,
      `memory-sampler:${label}:release-${acknowledgedBatchSequence}`,
      () => { transportRoundTrips += 1 },
      () => { transportRecoveryCount += 1 }
    )
    if (release?.released !== true
      || release.token !== token
      || release.acknowledgedSequence !== acknowledgedBatchSequence
      || release.remainingReceiptCount !== 0) {
      throw new Error(`E_BENCH_MEMORY_SAMPLER_RELEASE:${label} did not release its finalization receipt`)
    }
    finalization = { ...finalization, release }
    if (responseLossRequested) {
      const responseLossReplayAttempt = runContext.snapshotAttempts.findLast(row => (
        row?.label === `memory-sampler:${label}:finalize-${acknowledgedBatchSequence}`
        && row.attempt === 2
        && row.status === 'passed-after-renderer-response-loss'
      ))
      if (!responseLossReplayAttempt) {
        throw new Error(`E_BENCH_RESPONSE_LOSS_HARNESS:${label} replay attempt audit is unavailable`)
      }
      responseLossReplayAttempt.responseLossFinalization = structuredClone(finalization)
      responseLossReplayAttempt.responseLossHarness = structuredClone(finalization.responseLossHarness)
      responseLossReplayAttempt.responseLossHarnessCleanup = structuredClone(release.responseLossHarness)
    }
  } catch (error) {
    stopRunnerHeartbeat('capture-failed')
    let stopAttemptCount = 0
    let stopRecoveryCount = 0
    try {
      const outcome = await evaluateElectronMainTransportWithRecovery(
        electronApp,
        stopBatchedMemorySampler,
        token,
        runContext,
        `memory-sampler:${label}:stop-after-failure`,
        () => { stopAttemptCount += 1 },
        () => { stopRecoveryCount += 1 }
      )
      const allPassed = outcome?.remainingActiveSamplerCount === 0
        && outcome.remainingReceiptCount === 0
        && outcome.remainingHarnessCount === 0
        && Number.isSafeInteger(outcome.acknowledgedSequence)
        && outcome.acknowledgedSequence >= 0
        && ((outcome.stopped === true
          && outcome.alreadyFinalized === false
          && outcome.activeReleased === true
          && outcome.receiptMatched === false
          && outcome.receiptReleased === false)
          || (outcome.stopped === false
            && outcome.alreadyFinalized === true
            && outcome.activeReleased === false
            && outcome.receiptMatched === true
            && outcome.receiptReleased === true)
          || (outcome.stopped === false
            && outcome.alreadyFinalized === false
            && outcome.activeReleased === false
            && outcome.receiptMatched === false
            && outcome.receiptReleased === false
            && outcome.harnessMatched === true
            && outcome.harnessReleased === true))
      runContext.memorySamplerCleanupAudits.push({
        label,
        allPassed,
        attemptCount: stopAttemptCount,
        recoveryCount: stopRecoveryCount,
        outcome,
        failure: allPassed ? null : {
          name: 'Error',
          message: `E_BENCH_MEMORY_SAMPLER_CLEANUP:${label} sampler or finalization receipt remained active`,
          stack: null,
        },
      })
    } catch (cleanupError) {
      runContext.memorySamplerCleanupAudits.push({
        label,
        allPassed: false,
        attemptCount: stopAttemptCount,
        recoveryCount: stopRecoveryCount,
        outcome: null,
        failure: errorRecord(cleanupError),
      })
    }
    throw error
  }
  const heartbeatSnapshot = stopRunnerHeartbeat('main-sampler-completed')
  const heartbeatAudit = summarizeRunnerHeartbeat(heartbeatSnapshot)
  const gcObservation = summarizeMainProcessGcObservation({
    supported: gcSupported,
    timeOrigin: gcTimeOrigin,
    entries: gcEntries,
    droppedEntryCount: gcDroppedEntryCount,
  })
  if (rawSamples.length !== sampleCount) {
    throw new Error(`E_BENCH_SAMPLE_COUNT:${label} returned ${rawSamples.length}/${sampleCount} samples`)
  }
  const timeline = rawSamples.map((raw, index) => {
    if (raw.destroyedWindowIdsDuringRead.length > 0) {
      throw new Error(`E_BENCH_WINDOW_CHURN:${label}-${index} observed destroyed windows during sample: ${raw.destroyedWindowIdsDuringRead.join(',')}`)
    }
    const currentMainProcessIdentity = mainProcessIdentity(raw.appMetrics)
    if (!sameProcessIdentity(runContext.mainProcessIdentity, currentMainProcessIdentity)) {
      throw new Error(`E_PROCESS_BIRTH_IDENTITY:${label}-${index} main process identity changed`)
    }
    const app = summarizeAppMetrics(raw.appMetrics, raw.windows, runContext.mainPid)
    if (!app.rows.every(row => Number.isFinite(row.creationTime))) {
      throw new Error(`E_PROCESS_BIRTH_IDENTITY:${label}-${index} contains a process without creationTime`)
    }
    const windows = raw.windows.map(normalizeWindowRecord).sort((left, right) => left.id - right.id)
    const currentLifecycles = expectedIndependentWindowLifecycles.map(expected => {
      const current = runContext.independentWindowLifecycles.find(row => row.windowId === expected.windowId)
      return {
        ...expected,
        crashedAt: current?.crashedAt ?? null,
        closedAt: current?.closedAt ?? null,
      }
    })
    const independentWindowLifecycle = independentWindowSampleObservation(
      { app, windows },
      currentLifecycles,
      allowControlledTopologyTransitions
    )
    if (!independentWindowLifecycle.allPassed) {
      throw new Error(`E_BENCH_INDEPENDENT_WINDOW_LOST:${label}-${index}:${JSON.stringify(independentWindowLifecycle)}`)
    }
    const snapshot = { at: raw.sampledAt, app, windows }
    if (benchmarkWindowState) {
      const observation = benchmarkWindowObservation(snapshot, benchmarkWindowState)
      if (!observation.available) {
        throw new Error(`E_BENCH_WINDOW_IDENTITY:main window became unavailable during ${label}: ${JSON.stringify(observation)}`)
      }
      recordBenchmarkWindowObservation(runContext, `${label}-${index}`, snapshot.at, observation)
    }
    return {
      ...compactAppSample(snapshot),
      schedule: {
        ...raw.schedule,
        startedOffsetMs: round(raw.schedule.startedOffsetMs, 6),
        latenessMs: round(raw.schedule.latenessMs, 6),
        captureDurationMs: round(raw.schedule.captureDurationMs, 6),
      },
    }
  })
  const maxTransportRoundTrips = memorySamplerMaxTransportRoundTrips(
    sampleCount,
    sampleIntervalMs,
    transportRecoveryCount,
    responseLossRequested
  )
  const memorySamplerAudit = {
    allPassed: false,
    label,
    mode: MEMORY_SAMPLER_MODE,
    transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
    sampleCount: timeline.length,
    expectedSampleCount: sampleCount,
    sampleIntervalMs,
    transportRoundTrips,
    maxTransportRoundTrips,
    transportRecoveryCount,
    batchCount,
    replayedBatchCount,
    acknowledgedBatchSequence,
    finalization,
    maxBufferedDurationMs: Math.min(MEMORY_SAMPLER_DRAIN_INTERVAL_MS, durationMs),
    allowControlledTopologyTransitions,
    runnerHeartbeat: heartbeatAudit,
    gcObservation,
    attribution: { classification: 'not-applicable' },
  }
  memorySamplerAudit.allPassed = timeline.length === sampleCount
    && transportRoundTrips === batchCount + transportRecoveryCount + (responseLossRequested ? 5 : 3)
    && transportRoundTrips <= maxTransportRoundTrips
    && acknowledgedBatchSequence === batchCount
    && samplerFinalizationIsProven({
      snapshotAttempts: runContext.snapshotAttempts,
      runtimeMainIdentity: { allPassed: true, browser: runContext.mainProcessIdentity },
    }, memorySamplerAudit)
    && heartbeatAudit.complete
    && gcObservation.supported
    && gcObservation.droppedEntryCount === 0
  runContext.memorySamplerAudits.push(memorySamplerAudit)
  return timeline
}

async function exerciseFinalizationResponseLossSmoke(electronApp, runContext) {
  const timeline = await captureRssTimeline(
    electronApp,
    FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL,
    FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
    FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS,
    runContext,
    null,
    null,
    'transport-smoke'
  )
  const audit = runContext.memorySamplerAudits[0]
  const recoveryLabel = `memory-sampler:${FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL}:finalize-${audit?.acknowledgedBatchSequence}`
  const recoveryAttempts = runContext.snapshotAttempts.filter(row => row?.label === recoveryLabel)
  const allPassed = timeline.length === FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
    && runContext.memorySamplerAudits.length === 1
    && runContext.memorySamplerCleanupAudits.length === 0
    && runContext.captureFailureAudits.length === 0
    && runContext.mainContextRecoveryCount === 0
    && runContext.rendererResponseLossRecoveryCount === 1
    && runContext.snapshotAttempts.length === 2
    && recoveryAttempts.length === 2
    && audit?.allPassed === true
    && audit.transportRecoveryCount === 1
    && audit.finalization?.alreadyAbsent === true
    && audit.finalization?.responseLossInjected === true
    && audit.finalization?.responseLossTransport === FINALIZATION_RESPONSE_LOSS_TRANSPORT
    && typeof audit.finalization?.responseLossHarnessToken === 'string'
    && audit.finalization?.release?.responseLossInjected === true
    && samplerFinalizationIsProven({
      snapshotAttempts: runContext.snapshotAttempts,
      runtimeMainIdentity: { allPassed: true, browser: runContext.mainProcessIdentity },
    }, audit)
  return {
    allPassed,
    label: FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL,
    sampleCount: timeline.length,
    expectedSampleCount: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
    sampleIntervalMs: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS,
    recoveryLabel,
    recoveryAttemptCount: recoveryAttempts.length,
    transportRecoveryCount: audit?.transportRecoveryCount ?? null,
    acknowledgedBatchSequence: audit?.acknowledgedBatchSequence ?? null,
    finalizationToken: audit?.finalization?.token ?? null,
    responseLossInjected: audit?.finalization?.responseLossInjected ?? false,
    responseLossTransport: audit?.finalization?.responseLossTransport ?? null,
    responseLossHarnessToken: audit?.finalization?.responseLossHarnessToken ?? null,
    rendererResponseLossRecoveryCount: runContext.rendererResponseLossRecoveryCount,
    receiptReleased: audit?.finalization?.release?.released ?? false,
    remainingReceiptCount: audit?.finalization?.release?.remainingReceiptCount ?? null,
  }
}

async function captureRssTimelineForDuration(
  electronApp,
  label,
  durationMs,
  sampleIntervalMs,
  runContext,
  benchmarkWindowState,
  signal,
  allowControlledTopologyTransitions = false
) {
  if (durationMs % sampleIntervalMs !== 0) {
    throw new Error('E_BENCH_SAMPLE_PROTOCOL:duration must be an exact multiple of sample interval')
  }
  return captureRssTimeline(
    electronApp,
    label,
    durationMs / sampleIntervalMs,
    sampleIntervalMs,
    runContext,
    benchmarkWindowState,
    signal,
    'changed',
    allowControlledTopologyTransitions
  )
}

async function captureRssTimelineWithLocalCycles(
  electronApp,
  page,
  label,
  sampleCount,
  sampleIntervalMs,
  runContext,
  benchmarkWindowState,
  phase,
  firstCycleIndex = 1
) {
  const controller = new AbortController()
  const durationMs = sampleCount * sampleIntervalMs
  const startedAt = monotonicNowMs()
  const cycles = []
  const sampler = captureRssTimeline(
    electronApp,
    label,
    sampleCount,
    sampleIntervalMs,
    runContext,
    benchmarkWindowState,
    controller.signal,
    phase
  )
  const interactions = (async () => {
    let nextActionAt = startedAt + SOAK_ACTION_INTERVAL_MS
    const deadline = startedAt + durationMs
    while (nextActionAt < deadline) {
      await waitForMonotonicDeadline(nextActionAt, controller.signal)
      const actionStartedAt = monotonicNowMs()
      const cycle = await exerciseComparableTopologyBrowserWindowCycle(
        electronApp,
        page,
        firstCycleIndex + cycles.length,
        runContext,
        benchmarkWindowState
      )
      cycle.scheduledOffsetMs = round(nextActionAt - startedAt, 6)
      cycle.scheduleLatenessMs = round(Math.max(0, actionStartedAt - nextActionAt), 6)
      cycles.push(cycle)
      nextActionAt += SOAK_ACTION_INTERVAL_MS
    }
  })()
  try {
    const [timeline] = await Promise.all([sampler, interactions])
    return { timeline, cycles }
  } catch (error) {
    controller.abort()
    const outcomes = await Promise.allSettled([sampler, interactions])
    runContext.captureFailureAudits.push({
      label,
      failure: errorRecord(error),
      completedCycles: [...cycles],
      samplerOutcome: outcomes[0].status,
      interactionOutcome: outcomes[1].status,
      interactionFailure: outcomes[1].status === 'rejected' ? errorRecord(outcomes[1].reason) : null,
    })
    throw error
  } finally {
    controller.abort()
  }
}

function summarizeIndependentMemoryEvidence(
  rssWarmupTimeline,
  rssTimeline,
  rssWarmupSampleCount,
  sampleCount,
  sampleIntervalMs
) {
  const evidence = {
    warmup: summarizeMemoryTimeline(rssWarmupTimeline, {
      expectedSampleCount: rssWarmupSampleCount,
      expectedSampleIntervalMs: sampleIntervalMs,
    }),
    steady: summarizeMemoryTimeline(rssTimeline, {
      expectedSampleCount: sampleCount,
      expectedSampleIntervalMs: sampleIntervalMs,
    }),
    combined: summarizeMemoryTimeline([...rssWarmupTimeline, ...rssTimeline], {
      expectedSampleCount: rssWarmupSampleCount + sampleCount,
    }),
  }
  evidence.allPassed = evidence.warmup.allPassed
    && evidence.steady.allPassed
    && evidence.combined.allPassed
  return evidence
}

function memoryEvidenceIsAdmissible(phase, evidence) {
  return (phase === 'baseline' || phase === 'changed') && evidence.allPassed === true
}

async function exerciseIndependentWindows(
  electronApp,
  page,
  count,
  titlePrefix,
  rssWarmupSampleCount,
  sampleCount,
  sampleIntervalMs,
  runContext,
  benchmarkWindowState,
  phase
) {
  const opened = []
  for (let index = 0; index < count; index += 1) {
    opened.push(await createIndependentWindow(electronApp, page, index, titlePrefix, runContext))
  }

  const first = opened[0]
  const minimizeSamples = []
  const restoreSamples = []
  const resizeSamples = []
  if (first) {
    for (let index = 0; index < INDEPENDENT_ACTION_SAMPLE_COUNT; index += 1) {
      const startedHarness = Date.now()
      const product = await electronApp.evaluate(async ({ BrowserWindow }, windowId) => {
        const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes(windowId))
        if (!window) throw new Error('Independent window disappeared before minimize/restore sample')
        if (window.isMinimized()) throw new Error('Independent window was already minimized before sample')

        const startedMinimize = process.hrtime.bigint()
        await new Promise((resolveState, reject) => {
          const timeout = setTimeout(() => {
            window.removeListener('minimize', onMinimize)
            reject(new Error('Independent window minimize event timed out'))
          }, 15_000)
          timeout.unref?.()
          const onMinimize = () => {
            clearTimeout(timeout)
            resolveState(true)
          }
          window.once('minimize', onMinimize)
          window.minimize()
        })
        const nativeMinimizeMs = Number(process.hrtime.bigint() - startedMinimize) / 1_000_000
        await new Promise(resolveDelay => setTimeout(resolveDelay, 75))

        const startedRestore = process.hrtime.bigint()
        await new Promise((resolveState, reject) => {
          const timeout = setTimeout(() => {
            window.removeListener('restore', onRestore)
            reject(new Error('Independent window restore event timed out'))
          }, 15_000)
          timeout.unref?.()
          const onRestore = () => {
            clearTimeout(timeout)
            resolveState(true)
          }
          window.once('restore', onRestore)
          window.restore()
        })
        const nativeRestoreMs = Number(process.hrtime.bigint() - startedRestore) / 1_000_000
        window.focus()
        return { expectedBounds: window.getBounds(), nativeMinimizeMs, nativeRestoreMs }
      }, first.record.windowId)
      const restoreCommit = await waitForCommittedMonitorPopoutFrame(electronApp, first.page, {
        expectedBounds: product.expectedBounds,
        expectedTarget: first.tool,
        requireFocused: true,
        label: `independent-restore-${index}-committed`,
      })
      const nativeMinimizeMs = finiteMetric(product?.nativeMinimizeMs, `independent native minimize ${index}`)
      const nativeRestoreMs = finiteMetric(product?.nativeRestoreMs, `independent native restore ${index}`)
      const rendererStartedAt = finiteMetric(restoreCommit.renderer.startedAt, `independent restore renderer startedAt ${index}`)
      const paintedAt = finiteMetric(restoreCommit.renderer.secondFrame.committedAt, `independent restore paintedAt ${index}`)
      if (paintedAt < rendererStartedAt) throw new Error('Independent restore paint timestamps are out of order')
      const rendererPaintMs = paintedAt - rendererStartedAt
      minimizeSamples.push({ index, durationMs: nativeMinimizeMs })
      restoreSamples.push({
        index,
        durationMs: nativeRestoreMs + rendererPaintMs,
        harnessRoundTripMs: Date.now() - startedHarness,
        nativeMs: nativeRestoreMs,
        rendererClock: restoreCommit.renderer,
        rendererPaintMs,
        commit: restoreCommit,
      })
      await sleep(75)
    }

    for (let index = 0; index < INDEPENDENT_ACTION_SAMPLE_COUNT; index += 1) {
      const startedHarness = Date.now()
      const product = await electronApp.evaluate(async ({ BrowserWindow }, input) => {
        const browserWindow = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes(input.windowId))
        if (!browserWindow) throw new Error('Independent window disappeared before resize sample')
        const bounds = browserWindow.getBounds()
        const target = input.index % 2 === 0
          ? { ...bounds, width: 478, height: 392 }
          : { ...bounds, width: 430, height: 360 }
        const startedAt = process.hrtime.bigint()
        await new Promise((resolveState, reject) => {
          const timeout = setTimeout(() => {
            browserWindow.removeListener('resize', onResize)
            reject(new Error('Independent window resize event timed out'))
          }, 15_000)
          timeout.unref?.()
          const onResize = () => {
            clearTimeout(timeout)
            resolveState(true)
          }
          browserWindow.once('resize', onResize)
          browserWindow.setBounds(target)
        })
        const nativeResizeMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000
        browserWindow.focus()
        return { nativeResizeMs, target }
      }, { windowId: first.record.windowId, index })
      const commit = await waitForCommittedMonitorPopoutFrame(electronApp, first.page, {
        expectedBounds: product.target,
        expectedTarget: first.tool,
        requireFocused: true,
        label: `independent-resize-${index}-committed`,
      })
      const nativeResizeMs = finiteMetric(product?.nativeResizeMs, `independent native resize ${index}`)
      const rendererStartedAt = finiteMetric(commit.renderer.startedAt, `independent resize renderer startedAt ${index}`)
      const paintedAt = finiteMetric(commit.renderer.secondFrame.committedAt, `independent resize paintedAt ${index}`)
      if (paintedAt < rendererStartedAt) throw new Error('Independent resize paint timestamps are out of order')
      const rendererPaintMs = paintedAt - rendererStartedAt
      resizeSamples.push({
        index,
        durationMs: nativeResizeMs + rendererPaintMs,
        harnessRoundTripMs: Date.now() - startedHarness,
        nativeMs: nativeResizeMs,
        rendererClock: commit.renderer,
        rendererPaintMs,
        commit,
      })
      await sleep(50)
    }
  }

  const minimizeSummary = summarizeDurations(minimizeSamples.map(sample => sample.durationMs))
  const restoreSummary = {
    total: summarizeDurations(restoreSamples.map(sample => sample.durationMs)),
    harness: summarizeDurations(restoreSamples.map(sample => sample.harnessRoundTripMs)),
    native: summarizeDurations(restoreSamples.map(sample => sample.nativeMs)),
    rendererPaint: summarizeDurations(restoreSamples.map(sample => sample.rendererPaintMs)),
  }
  const resizeSummary = {
    total: summarizeDurations(resizeSamples.map(sample => sample.durationMs)),
    harness: summarizeDurations(resizeSamples.map(sample => sample.harnessRoundTripMs)),
    native: summarizeDurations(resizeSamples.map(sample => sample.nativeMs)),
    rendererPaint: summarizeDurations(resizeSamples.map(sample => sample.rendererPaintMs)),
  }

  const openSnapshot = await appSnapshot(electronApp, 'independent-open', runContext)
  const warmupCapture = await captureRssTimelineWithLocalCycles(
    electronApp,
    page,
    'independent-rss-warmup',
    rssWarmupSampleCount,
    sampleIntervalMs,
    runContext,
    benchmarkWindowState,
    phase
  )
  const steadyCapture = await captureRssTimelineWithLocalCycles(
    electronApp,
    page,
    'independent-rss-steady',
    sampleCount,
    sampleIntervalMs,
    runContext,
    benchmarkWindowState,
    phase,
    warmupCapture.cycles.length + 1
  )
  const rssWarmupTimeline = warmupCapture.timeline
  const rssTimeline = steadyCapture.timeline
  const memoryEvidence = summarizeIndependentMemoryEvidence(
    rssWarmupTimeline,
    rssTimeline,
    rssWarmupSampleCount,
    sampleCount,
    sampleIntervalMs
  )

  const closeDurations = []
  for (const [index, item] of [...opened].reverse().entries()) {
    closeDurations.push(await closeIndependentWindow(
      electronApp,
      page,
      item,
      runContext,
      `independent-final-${index + 1}`
    ))
  }
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (electronApp.windows().length === 1) break
    await sleep(100)
  }
  if (electronApp.windows().length !== 1) throw new Error('Independent BrowserWindow teardown did not return to one main page')
  await sleep(DEFAULT_SETTLE_MS)
  const closedSnapshot = await appSnapshot(electronApp, 'independent-closed', runContext)

  return {
    actions: {
      actionSampleCount: INDEPENDENT_ACTION_SAMPLE_COUNT,
      close: summarizeDurations(closeDurations.map(item => item.durationMs)),
      minimize: minimizeSummary,
      minimizeMs: minimizeSummary.p95Ms,
      open: summarizeDurations(opened.map(item => item.openMs)),
      resize: resizeSummary,
      resizeMs: resizeSummary.total.p95Ms,
      resizeHarnessRoundTripMs: resizeSummary.harness.p95Ms,
      resizeNativeMs: resizeSummary.native.p95Ms,
      resizeRendererPaintMs: resizeSummary.rendererPaint.p95Ms,
      resizeSamples,
      restore: restoreSummary,
      restoreMs: restoreSummary.total.p95Ms,
      restoreHarnessRoundTripMs: restoreSummary.harness.p95Ms,
      restoreNativeMs: restoreSummary.native.p95Ms,
      restoreRendererPaintMs: restoreSummary.rendererPaint.p95Ms,
      restoreSamples,
    },
    closedSnapshot,
    closeDetails: closeDurations,
    openSnapshot,
    openDetails: opened.map(({ tool, openMs, openCommit, stages, rendererBaseline, rendererBaselineWaitMs }) => ({
      tool,
      openMs,
      openCommit,
      stages,
      rendererBaseline,
      rendererBaselineWaitMs,
    })),
    memoryEvidence,
    mainInteractionCycles: [...warmupCapture.cycles, ...steadyCapture.cycles],
    mainInteractionCompleted: [...warmupCapture.cycles, ...steadyCapture.cycles].length > 0
      && [...warmupCapture.cycles, ...steadyCapture.cycles].every(cycle => (
        JSON.stringify(cycle.presentationSequence) === JSON.stringify(['docked', 'independent', 'recalled', 'docked'])
      )),
    mainInteractionPassed: [...warmupCapture.cycles, ...steadyCapture.cycles].length > 0
      && [...warmupCapture.cycles, ...steadyCapture.cycles].every(cycle => (
        cycle.resourcesReturned
        && cycle.domIdentityStable
        && cycle.singleMountedOwner
        && JSON.stringify(cycle.presentationSequence) === JSON.stringify(['docked', 'independent', 'recalled', 'docked'])
      )),
    resourcesReturned: closeDurations.every(item => (
      item.rendererResourceReturn.returned && item.processReturn.returned
    )),
    rssWarmupTimeline,
    rssTimeline,
    windowIds: opened.map(item => item.record.windowId),
  }
}

function compactAppSample(snapshot) {
  return {
    at: snapshot.at,
    processCount: snapshot.app.processCount,
    rendererPids: snapshot.app.rendererPids,
    rows: snapshot.app.rows,
    windows: snapshot.windows,
    ownershipAmbiguities: snapshot.app.ownershipAmbiguities,
    totalRawWorkingSetSizeKiB: snapshot.app.totalRawWorkingSetSizeKiB,
    totalRssMiB: snapshot.app.totalRssMiB,
    totalRawPrivateBytesKiB: snapshot.app.totalRawPrivateBytesKiB,
    totalPrivateMiB: snapshot.app.totalPrivateMiB,
    windowCount: snapshot.windows.length,
  }
}

async function captureTopologyDetachCycle(electronApp, page, cycleIndex, label) {
  await showTopologySource(page)
  const resourceBaseline = await waitForRendererResourceStability(
    page,
    `${label}-baseline`,
    TOPOLOGY_CYCLE_RESOURCE_BASELINE_TIMEOUT_MS,
    TOPOLOGY_CYCLE_RESOURCE_STABLE_MS
  )
  const before = resourceBaseline.snapshot
  const identityBefore = await readTopologyContentIdentity(page)
  const startedAt = Date.now()
  const created = await openTopologyPopout(electronApp, page)
  const openCommit = created.commit
  const identityOpened = await readTopologyContentIdentity(page)
  const opened = await rendererSnapshot(page, `${label}-opened`)
  const recalled = await page.evaluate(() => window.devhub.r8.panel.openPopout(
    'topology',
    undefined,
    { kind: 'singleton', surface: 'topology' }
  ))
  if (recalled.windowId !== created.windowId) throw new Error('Topology cycle recall duplicated the BrowserWindow')
  const recallCommit = await waitForCommittedPopoutFrame(electronApp, created.popoutPage, {
    expectedBounds: openCommit.native.bounds,
    expectedSurface: 'topology',
    requireFocused: true,
    label: `${label}-recall-committed`,
  })
  const identityRecalled = await readTopologyContentIdentity(page)
  const recalledSnapshot = await rendererSnapshot(page, `${label}-recalled`)
  await page.evaluate(windowId => window.devhub.r8.panel.closePopout(windowId), created.windowId)
  await waitForTopologyPopout(page, created.windowId, 'closed')
  const closeCommit = await waitForCommittedMainTopologyFrame(electronApp, page, {
    label: `${label}-close-main-committed`,
  })
  const resourceReturn = await waitForRendererResourceReturn(
    page,
    before.resources,
    `${label}-closed`,
    5_000
  )
  const identityClosed = await readTopologyContentIdentity(page)
  const closed = resourceReturn.snapshot
  const identities = [identityBefore, identityOpened, identityRecalled, identityClosed]
  const ownerCounts = [
    before.resources.topologyOwnerCount,
    opened.resources.topologyOwnerCount,
    recalledSnapshot.resources.topologyOwnerCount,
    closed.resources.topologyOwnerCount,
  ]
  return {
    cycleIndex,
    durationMs: Date.now() - startedAt,
    commits: { close: closeCommit, open: openCommit, recall: recallCommit },
    identities,
    ownerCounts,
    presentationSequence: ['docked', 'independent', 'recalled', 'docked'],
    domIdentityStable: stableDomIdentity(identities),
    singleMountedOwner: ownerCounts.every(count => count === 1),
    resourceBaselineObservations: resourceBaseline.observations,
    resourceBaselineWaitMs: resourceBaseline.waitMs,
    resourceReturnDelta: resourceReturn.delta,
    resourceReturnWaitMs: resourceReturn.waitMs,
    resourceReturnObservations: resourceReturn.observations,
    resourcesReturned: resourceReturn.returned,
  }
}

async function exerciseComparableTopologyBrowserWindowCycle(
  electronApp,
  page,
  cycleIndex,
  runContext,
  benchmarkWindowState
) {
  await conditionBenchmarkWindowForInteraction(
    electronApp,
    page,
    runContext,
    benchmarkWindowState,
    `comparison-topology-browserwindow-${cycleIndex}`
  )
  return captureTopologyDetachCycle(electronApp, page, cycleIndex, `comparison-topology-browserwindow-${cycleIndex}`)
}

async function exerciseTopologyBrowserWindowCycle(
  electronApp,
  page,
  cycleIndex,
  runContext,
  benchmarkWindowState
) {
  await conditionBenchmarkWindowForInteraction(
    electronApp,
    page,
    runContext,
    benchmarkWindowState,
    `topology-browserwindow-${cycleIndex}`
  )
  return captureTopologyDetachCycle(electronApp, page, cycleIndex, `soak-topology-browserwindow-${cycleIndex}`)
}

async function exerciseSoak(
  electronApp,
  page,
  count,
  titlePrefix,
  protocol,
  appBefore,
  benchmarkWindowState,
  runContext
) {
  const opened = []
  for (let index = 0; index < count; index += 1) {
    opened.push(await createIndependentWindow(electronApp, page, index, `${titlePrefix}INITIAL-`, runContext))
  }
  await showTopologySource(page)
  const rendererBaseline = await waitForRendererResourceStability(page, 'soak-renderer-baseline')
  const rendererBefore = rendererBaseline.snapshot
  const appWarmTopology = await appSnapshot(electronApp, 'soak-warm-topology', runContext)
  if (!benchmarkWindowStayedInteractive(appWarmTopology, benchmarkWindowState)) {
    throw new Error('E_BENCH_WINDOW_STATE:main window became minimized or hidden during soak setup')
  }

  const warmupStartedAt = Date.now()
  const warmupTimeline = await captureRssTimelineForDuration(
    electronApp,
    'soak-warmup',
    protocol.warmupMs,
    protocol.sampleIntervalMs,
    runContext,
    benchmarkWindowState
  )
  const warmupFinishedAt = Date.now()

  const localCycles = []
  const independentRecycles = []
  const mixedStartedAt = Date.now()
  const mixedScheduleStartedAt = monotonicNowMs()
  const expectedActionCount = Math.ceil(protocol.mixedMs / protocol.actionIntervalMs)
  const mixedController = new AbortController()
  const mixedSampler = captureRssTimelineForDuration(
    electronApp,
    'soak-mixed',
    protocol.mixedMs,
    protocol.sampleIntervalMs,
    runContext,
    benchmarkWindowState,
    mixedController.signal,
    true
  )
  const mixedActions = (async () => {
    for (let index = 0; index < expectedActionCount; index += 1) {
      const scheduledOffsetMs = index * protocol.actionIntervalMs
      await waitForMonotonicDeadline(
        mixedScheduleStartedAt + scheduledOffsetMs,
        mixedController.signal
      )
      const actionStartedAt = monotonicNowMs()
      const latenessMs = actionStartedAt - (mixedScheduleStartedAt + scheduledOffsetMs)
      if (latenessMs > SOAK_ACTION_LATE_TOLERANCE_MS) {
        throw new Error(`E_BENCH_ACTION_LATE:soak-topology-browserwindow-${index + 1} was ${round(latenessMs)}ms late`)
      }
      const cycle = await exerciseTopologyBrowserWindowCycle(
        electronApp,
        page,
        index + 1,
        runContext,
        benchmarkWindowState
      )
      localCycles.push(cycle)
      if (localCycles.length % protocol.recycleEvery === 0) {
        const slot = independentRecycles.length % opened.length
        const closedWindowId = opened[slot].record.windowId
        const startedAt = Date.now()
        const closed = await closeIndependentWindow(
          electronApp,
          page,
          opened[slot],
          runContext,
          `soak-recycle-${independentRecycles.length + 1}`
        )
        const reopened = await createIndependentWindow(
          electronApp,
          page,
          slot,
          `${titlePrefix}RECYCLE-${independentRecycles.length + 1}-`,
          runContext
        )
        opened[slot] = reopened
        const finishedAt = Date.now()
        independentRecycles.push({
          cycleIndex: localCycles.length,
          slot,
          tool: reopened.tool,
          startedAt,
          finishedAt,
          closedWindowId,
          reopenedWindowId: reopened.record.windowId,
          reopenedTitle: reopened.title,
          closeMs: closed.durationMs,
          openMs: reopened.openMs,
          stages: reopened.stages,
          rendererResourceReturn: closed.rendererResourceReturn,
          processReturn: closed.processReturn,
        })
      }
      cycle.schedule = {
        index,
        scheduledOffsetMs,
        startedOffsetMs: round(actionStartedAt - mixedScheduleStartedAt, 6),
        latenessMs: round(Math.max(0, latenessMs), 6),
        captureDurationMs: round(monotonicNowMs() - actionStartedAt, 6),
      }
    }
  })()
  let mixedTimeline
  try {
    ;[mixedTimeline] = await Promise.all([mixedSampler, mixedActions])
  } catch (error) {
    mixedController.abort()
    await Promise.allSettled([mixedSampler, mixedActions])
    throw error
  } finally {
    mixedController.abort()
  }
  const mixedFinishedAt = Date.now()
  const actionSchedule = summarizeFixedDeadlineSchedule(localCycles, {
    expectedIntervalMs: protocol.actionIntervalMs,
    firstScheduledOffsetMs: 0,
    warningToleranceMs: SOAK_ACTION_LATE_TOLERANCE_MS,
    hardLimitMs: SOAK_ACTION_LATE_TOLERANCE_MS,
    outlierRatio: 0,
  })

  const finalCloseDetails = []
  for (const [index, item] of [...opened].reverse().entries()) {
    finalCloseDetails.push(await closeIndependentWindow(
      electronApp,
      page,
      item,
      runContext,
      `soak-final-${index + 1}`
    ))
  }
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline && electronApp.windows().length !== 1) await sleep(100)
  if (electronApp.windows().length !== 1) throw new Error('Soak BrowserWindow teardown did not return to one main page')
  const finalResourceReturn = await waitForRendererResourceReturn(
    page,
    rendererBefore.resources,
    'soak-renderer-final',
    15_000
  )
  const rendererFinal = finalResourceReturn.snapshot
  await conditionBenchmarkWindowForInteraction(
    electronApp,
    page,
    runContext,
    benchmarkWindowState,
    'soak-final-state'
  )
  const appFinal = await appSnapshot(electronApp, 'soak-app-final', runContext)
  const mainWindowStayedInteractive = benchmarkWindowStayedInteractive(appFinal, benchmarkWindowState)
  if (!mainWindowStayedInteractive) {
    throw new Error('E_BENCH_WINDOW_STATE:main window became minimized or hidden before soak teardown completed')
  }
  const finalResourceDelta = finalResourceReturn.delta
  const finalRendererPidDelta = appFinal.app.rendererPids.filter(pid => !appBefore.app.rendererPids.includes(pid))
  const independentLifecycleTruthPassed = runContext.independentWindowLifecycles.every(row => (
    row.crashedAt === null && (row.closedAt === null || row.closeIntentAt !== null)
  ))
  const expectedWarmupSamples = protocol.warmupMs / protocol.sampleIntervalMs
  const expectedMixedSamples = protocol.mixedMs / protocol.sampleIntervalMs
  const topologyAudit = summarizeSoakTopology(
    appWarmTopology,
    warmupTimeline,
    mixedTimeline,
    independentRecycles
  )
  const memoryEvidence = {
    warmup: summarizeMemoryTimeline(warmupTimeline, {
      expectedSampleCount: expectedWarmupSamples,
      expectedSampleIntervalMs: protocol.sampleIntervalMs,
    }),
    mixed: summarizeMemoryTimeline(mixedTimeline, {
      expectedSampleCount: expectedMixedSamples,
      expectedSampleIntervalMs: protocol.sampleIntervalMs,
      requireTopologyStable: false,
      requireWindowIdentityStable: false,
    }),
    combined: summarizeMemoryTimeline([...warmupTimeline, ...mixedTimeline], {
      expectedSampleCount: expectedWarmupSamples + expectedMixedSamples,
      requireTopologyStable: false,
      requireWindowIdentityStable: false,
    }),
    topology: topologyAudit,
  }
  memoryEvidence.allPassed = memoryEvidence.warmup.allPassed
    && memoryEvidence.mixed.allPassed
    && memoryEvidence.combined.allPassed
    && topologyAudit.allPassed

  return {
    protocol,
    actualDurations: {
      warmupMs: warmupFinishedAt - warmupStartedAt,
      mixedMs: mixedFinishedAt - mixedStartedAt,
    },
    appWarmTopology,
    warmupTimeline,
    mixedTimeline,
    memoryEvidence,
    expectedActionCount,
    actionSchedule,
    localCycles,
    independentRecycles,
    finalCloseDetails,
    rendererBefore,
    rendererBaselineWaitMs: rendererBaseline.waitMs,
    rendererBaselineObservations: rendererBaseline.observations,
    rendererFinal,
    finalResourceDelta,
    finalResourceReturnWaitMs: finalResourceReturn.waitMs,
    finalResourceReturnObservations: finalResourceReturn.observations,
    appFinal,
    mainWindowStayedInteractive,
    processTruthPassed: appFinal.windows.length === appBefore.windows.length
      && finalRendererPidDelta.length === 0
      && independentLifecycleTruthPassed
      && memoryEvidence.allPassed
      && localCycles.length === expectedActionCount
      && actionSchedule.allPassed
      && topologyAudit.allPassed
      && independentRecycles.every(item => item.rendererResourceReturn.returned && item.processReturn.returned)
      && finalCloseDetails.every(item => item.rendererResourceReturn.returned && item.processReturn.returned)
      && mainWindowStayedInteractive,
    finalRendererPidDelta,
    independentLifecycleTruthPassed,
    topologyAudit,
    resourcesReturned: finalResourceReturn.returned,
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function processBirthMatches(expected, observed) {
  return expected?.pid === observed?.pid
    && Number.isFinite(expected?.creationTime)
    && Number.isFinite(observed?.creationTime)
    && Math.abs(expected.creationTime - observed.creationTime) <= PROCESS_BIRTH_TOLERANCE_MS
}

function normalizeWindowsProcessStateRows(uniquePids, output, stderr = '') {
  const errorOutput = String(stderr).trim()
  if (errorOutput) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:Windows process query wrote to stderr: ${errorOutput}`)
  }
  const text = String(output).replace(/^\uFEFF/u, '').trim()
  if (!text || text === 'null') {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:Windows process query returned incomplete coverage')
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:Windows process query returned invalid JSON: ${errorRecord(error).message}`)
  }
  const rawRows = Array.isArray(parsed) ? parsed : [parsed]
  const seen = new Set()
  const rows = rawRows.map((row) => {
    const pid = Number(row.pid)
    const status = String(row.status ?? '')
    const creationTime = row.creationTime === null || row.creationTime === undefined
      ? null
      : Number(row.creationTime)
    if (!Number.isInteger(pid) || pid <= 0
      || !['observed', 'gone', 'unproven'].includes(status)
      || (status === 'observed' && !Number.isFinite(creationTime))
      || seen.has(pid)) {
      throw new Error('E_PROCESS_BIRTH_IDENTITY:Windows process query returned an invalid or duplicate state')
    }
    seen.add(pid)
    return {
      pid,
      status,
      creationTime,
      error: typeof row.error === 'string' && row.error.length > 0 ? row.error : null,
    }
  })
  if (rows.length !== uniquePids.length || uniquePids.some(pid => !seen.has(pid))) {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:Windows process query returned incomplete coverage')
  }
  const byPid = new Map(rows.map(row => [row.pid, row]))
  return uniquePids.map(pid => byPid.get(pid))
}

function queryWindowsProcessStates(pids) {
  if (process.platform !== 'win32') {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:Windows process birth proof requires win32')
  }
  const uniquePids = [...new Set(pids.filter(pid => Number.isInteger(pid) && pid > 0))]
  if (uniquePids.length === 0) return []
  if (!existsSync(WINDOWS_POWERSHELL_EXE)) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:missing ${WINDOWS_POWERSHELL_EXE}`)
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$requested = @(${uniquePids.join(',')})`,
    '$rows = foreach ($requestedProcessId in $requested) {',
    '  try {',
    '    $item = Get-Process -Id $requestedProcessId -ErrorAction Stop',
    '    $creationTime = [double](([DateTimeOffset]$item.StartTime).ToUnixTimeMilliseconds())',
    "    [pscustomobject]@{ pid = [int]$requestedProcessId; status = 'observed'; creationTime = $creationTime; error = $null }",
    '  } catch [Microsoft.PowerShell.Commands.ProcessCommandException] {',
    "    [pscustomobject]@{ pid = [int]$requestedProcessId; status = 'gone'; creationTime = $null; error = $null }",
    '  } catch {',
    "    [pscustomobject]@{ pid = [int]$requestedProcessId; status = 'unproven'; creationTime = $null; error = $_.Exception.Message }",
    '  }',
    '}',
    'ConvertTo-Json -InputObject @($rows) -Compress',
  ].join('\n')
  const result = spawnSync(WINDOWS_POWERSHELL_EXE, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    script,
  ], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 5_000,
    windowsHide: true,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:Windows process query failed: ${result.error?.message ?? String(result.stderr ?? '').trim()}`)
  }
  return normalizeWindowsProcessStateRows(uniquePids, result.stdout, result.stderr)
}

function queryWindowsProcessIdentities(pids) {
  const states = queryWindowsProcessStates(pids)
  const unproven = states.filter(row => row.status === 'unproven'
    || (row.status === 'gone' && processIsAlive(row.pid)))
  if (unproven.length > 0) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:Windows process identity remained unproven: ${JSON.stringify(unproven)}`)
  }
  return states
    .filter(row => row.status === 'observed')
    .map(row => ({ pid: row.pid, creationTime: row.creationTime }))
}

function classifyExpectedProcessIdentity(expected, observedState, aliveAfterQuery) {
  if (!Number.isInteger(expected?.pid) || expected.pid <= 0 || !Number.isFinite(expected?.creationTime)) {
    throw new Error('E_PROCESS_BIRTH_IDENTITY:expected process identity is incomplete')
  }
  let status = 'unproven'
  if (observedState?.pid === expected.pid) {
    if (observedState.status === 'gone') status = aliveAfterQuery ? 'unproven' : 'gone'
    else if (observedState.status === 'observed') {
      status = processBirthMatches(expected, observedState) ? 'same-birth' : 'different-birth'
    }
  }
  return {
    expected: { ...expected },
    observed: observedState?.status === 'observed'
      ? { pid: observedState.pid, creationTime: observedState.creationTime }
      : null,
    queryStatus: observedState?.status ?? 'missing',
    queryError: observedState?.error ?? null,
    aliveAfterQuery,
    status,
  }
}

function inspectExpectedProcessIdentities(identities) {
  const initiallyLivePids = [...new Set(identities
    .map(row => row?.pid)
    .filter(pid => Number.isInteger(pid) && pid > 0 && processIsAlive(pid)))]
  const states = new Map(queryWindowsProcessStates(initiallyLivePids).map(row => [row.pid, row]))
  return identities.map((expected) => {
    const initiallyLive = initiallyLivePids.includes(expected?.pid)
    const observedState = initiallyLive
      ? states.get(expected.pid)
      : { pid: expected?.pid, status: 'gone', creationTime: null, error: null }
    return classifyExpectedProcessIdentity(expected, observedState, processIsAlive(expected?.pid))
  })
}

function exactLiveProcessIdentities(identities) {
  const inspections = inspectExpectedProcessIdentities(identities)
  const unproven = inspections.filter(row => row.status === 'unproven')
  if (unproven.length > 0) {
    throw new Error(`E_PROCESS_BIRTH_IDENTITY:process identity remained unproven: ${JSON.stringify(unproven)}`)
  }
  return inspections
    .filter(row => row.status === 'same-birth')
    .map(row => row.expected)
}

async function withTimeout(promise, timeoutMs, message) {
  let timer = null
  try {
    return await Promise.race([
      promise,
      new Promise((_resolvePromise, rejectPromise) => {
        timer = setTimeout(() => rejectPromise(new Error(message)), timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

async function closeElectronApp(electronApp, launcherProcess, runContext) {
  const launcherPid = Number.isInteger(launcherProcess?.pid) && launcherProcess.pid > 0
    ? launcherProcess.pid
    : null
  const startedAt = Date.now()
  const deadline = startedAt + PROCESS_EXIT_TIMEOUT_MS
  let snapshotFailure = null
  try {
    rememberOwnedProcesses(runContext, await electronApp.evaluate(({ app }) => app.getAppMetrics()))
  } catch (error) {
    snapshotFailure = errorRecord(error)
  }
  const ownedProcesses = runContext.ownedProcesses.map(row => ({ ...row }))
  const launcherIdentity = runContext.launcherProcessIdentity === null
    ? null
    : { ...runContext.launcherProcessIdentity }
  const inspectExitState = () => {
    const inspected = inspectExpectedProcessIdentities([
      ...ownedProcesses,
      ...(launcherIdentity === null ? [] : [launcherIdentity]),
    ])
    const owned = inspected.slice(0, ownedProcesses.length)
    const launcher = inspected.slice(ownedProcesses.length)
    const rows = [...owned, ...launcher]
    const rawLauncherUnproven = launcherIdentity === null
      && launcherPid !== null
      && launcherProcess?.exitCode === null
      && processIsAlive(launcherPid)
    return {
      owned,
      launcher,
      sameBirth: rows.filter(row => row.status === 'same-birth'),
      differentBirth: rows.filter(row => row.status === 'different-birth'),
      gone: rows.filter(row => row.status === 'gone'),
      unproven: rows.filter(row => row.status === 'unproven'),
      rawLauncherUnproven,
      allOriginalProcessesAbsent: rows.every(row => ['gone', 'different-birth'].includes(row.status))
        && !rawLauncherUnproven,
    }
  }
  const result = (allPassed, extra = {}) => ({
    allPassed,
    mainPid: runContext.mainPid,
    launcherPid,
    launcherExitCode: launcherProcess?.exitCode ?? null,
    launcherSignalCode: launcherProcess?.signalCode ?? null,
    ownedProcesses,
    launcherIdentity,
    snapshotFailure,
    waitMs: Date.now() - startedAt,
    forcedTerminations: [],
    terminationPolicy: 'graceful-close-only; fail closed instead of PID-only tree termination',
    ...extra,
  })

  let initialExitState = null
  let identityInspectionFailure = null
  try {
    initialExitState = inspectExitState()
  } catch (error) {
    identityInspectionFailure = errorRecord(error)
  }
  const priorExitProven = initialExitState?.allOriginalProcessesAbsent === true
    && (ownedProcesses.length > 0 || launcherIdentity !== null)
  if (priorExitProven) {
    return result(true, {
      alreadyExited: true,
      exitState: initialExitState,
      identityInspectionFailure,
      pidReuseObserved: initialExitState.differentBirth.length > 0,
    })
  }

  let quitFailure = null
  try {
    await withTimeout(
      electronApp.evaluate(({ app }) => app.quit()),
      Math.max(1, Math.min(5_000, deadline - Date.now())),
      'E_BENCH_PROCESS_EXIT:app.quit timed out'
    )
  } catch (error) {
    quitFailure = errorRecord(error)
  }

  if (runContext.electronClosePromise === null) {
    runContext.electronClosePromise = Promise.resolve().then(() => electronApp.close())
  }
  let closeFailure = null
  try {
    await withTimeout(
      runContext.electronClosePromise,
      Math.max(1, deadline - Date.now()),
      'E_BENCH_PROCESS_EXIT:ElectronApplication.close timed out'
    )
  } catch (error) {
    closeFailure = errorRecord(error)
  }

  let exitState = initialExitState
  while (Date.now() < deadline) {
    try {
      exitState = inspectExitState()
      identityInspectionFailure = null
    } catch (error) {
      identityInspectionFailure = errorRecord(error)
      exitState = null
    }
    const exitProofPassed = exitState?.allOriginalProcessesAbsent === true
      && exitState.unproven.length === 0
      && (closeFailure === null || launcherIdentity !== null)
    if (exitProofPassed) {
      return result(true, {
        quitFailure,
        closeFailure,
        exitState,
        identityInspectionFailure,
        pidReuseObserved: exitState.differentBirth.length > 0,
      })
    }
    await sleep(100)
  }

  if (exitState === null) {
    try {
      exitState = inspectExitState()
      identityInspectionFailure = null
    } catch (error) {
      identityInspectionFailure = errorRecord(error)
    }
  }
  return result(false, {
    quitFailure,
    closeFailure,
    exitState,
    identityInspectionFailure,
    pidReuseObserved: (exitState?.differentBirth.length ?? 0) > 0,
    remainingOwned: exitState?.owned.filter(row => ['same-birth', 'unproven'].includes(row.status)) ?? ownedProcesses,
    remainingLauncher: exitState?.launcher.filter(row => ['same-birth', 'unproven'].includes(row.status))
      ?? (launcherIdentity === null ? [] : [launcherIdentity]),
  })
}

async function assertCommittedFrameProductionPathsSelfTest() {
  const native = {
    bounds: { x: 10, y: 20, width: 820, height: 640 },
    contentBounds: { x: 10, y: 20, width: 800, height: 600 },
    focused: true,
    minimized: false,
    visible: true,
    zoomFactor: 1,
  }
  const nativeWindow = { evaluate: async () => native }
  const electronApp = { browserWindow: async () => nativeWindow }
  const rendererPage = {
    evaluate: async (_pageFunction, input) => {
      const frame = index => ({
        animationFrameTimestamp: index * 16,
        committedAt: 100 + index * 16,
        contentReady: true,
        documentFocused: true,
        documentReadyState: 'complete',
        documentVisibilityState: 'visible',
        presentation: input.presentationSelector === null ? null : 'docked',
        rootCount: 1,
        rootSurface: input.expectedSurface,
        rootTarget: input.expectedTarget,
        rootVisible: true,
        sentinelCount: 1,
        viewport: { height: 600, width: 800, visualHeight: 600, visualWidth: 800 },
      })
      const frames = [frame(1), frame(2)]
      return {
        startedAt: 100,
        frames,
        firstFrame: frames[0],
        secondFrame: frames[1],
        paintWaitMs: frames[1].committedAt - 100,
      }
    },
  }
  const expectedBounds = native.bounds
  const panelCommit = await waitForCommittedPopoutFrame(electronApp, rendererPage, {
    expectedBounds,
    expectedSurface: 'topology',
    requireFocused: true,
    label: 'self-test-topology-open-recall-resize',
  })
  const monitorCommit = await waitForCommittedMonitorPopoutFrame(electronApp, rendererPage, {
    expectedBounds,
    expectedTarget: 'codex',
    requireFocused: true,
    label: 'self-test-monitor-open-restore-resize',
  })
  const mainCommit = await waitForCommittedMainTopologyFrame(electronApp, rendererPage, {
    label: 'self-test-topology-comparison-soak-close',
  })
  if (![panelCommit, monitorCommit, mainCommit].every(commit => (
    commit.passed
    && commit.commitOrdinal === 2
    && commit.renderer.frames.length === 2
    && commit.secondCommittedFrameObserved
  ))) {
    throw new Error('production committed-frame path self-test failed')
  }

  const variantPage = mutateFrames => ({
    evaluate: async (_pageFunction, input) => {
      const result = await rendererPage.evaluate(_pageFunction, input)
      const frames = mutateFrames(result.frames.map(frame => ({ ...frame })))
      return { ...result, frames, firstFrame: frames[0], secondFrame: frames[1] }
    },
  })
  const expectPanelCommitRejected = async (label, app, page, overrides = {}) => {
    try {
      await waitForCommittedPopoutFrame(app, page, {
        expectedSurface: 'topology',
        label,
        timeoutMs: 0,
        ...overrides,
      })
      return false
    } catch (error) {
      return error instanceof Error && error.message.startsWith(`E_BENCH_COMMITTED_FRAME:${label}:`)
    }
  }
  const rejectionCases = [
    await expectPanelCommitRejected(
      'self-test-missing-second-frame-sentinel',
      electronApp,
      variantPage(frames => frames.map((frame, index) => (
        index === 1 ? { ...frame, sentinelCount: 0 } : frame
      )))
    ),
    await expectPanelCommitRejected(
      'self-test-second-frame-viewport-mismatch',
      electronApp,
      variantPage(frames => frames.map((frame, index) => (
        index === 1
          ? { ...frame, viewport: { ...frame.viewport, width: frame.viewport.width - 2 } }
          : frame
      )))
    ),
    await expectPanelCommitRejected(
      'self-test-second-frame-not-distinct',
      electronApp,
      variantPage(frames => frames.map((frame, index) => (
        index === 1 ? { ...frame, animationFrameTimestamp: frames[0].animationFrameTimestamp } : frame
      )))
    ),
    await expectPanelCommitRejected(
      'self-test-required-focus-missing',
      { browserWindow: async () => ({ evaluate: async () => ({ ...native, focused: false }) }) },
      rendererPage,
      { requireFocused: true }
    ),
    await expectPanelCommitRejected(
      'self-test-renderer-focus-missing',
      electronApp,
      variantPage(frames => frames.map(frame => ({ ...frame, documentFocused: false }))),
      { requireFocused: true }
    ),
    await expectPanelCommitRejected(
      'self-test-native-bounds-mismatch',
      electronApp,
      rendererPage,
      { expectedBounds: { ...expectedBounds, width: expectedBounds.width + 1 } }
    ),
  ]
  if (!rejectionCases.every(Boolean)) {
    throw new Error('committed surface sentinel/viewport/paint/focus/bounds fail-closed self-test failed')
  }
  return { allPassed: true, caseCount: 9 }
}

async function assertRunnerHeartbeatNaturalCompletionSelfTest() {
  const heartbeat = startRunnerHeartbeat({
    label: 'runner-heartbeat-natural-completion-self-test',
    sampleCount: 1,
    sampleIntervalMs: 5,
  })
  const deadline = monotonicNowMs() + 1_000
  while (!heartbeat.snapshot().complete && monotonicNowMs() < deadline) await sleep(1)
  const snapshot = heartbeat.stop('main-sampler-completed')
  if (!runnerHeartbeatStopReasonIsProven(snapshot)
    || snapshot.stopReason !== 'complete'
    || snapshot.sampleCount !== 1
    || snapshot.expectedSampleCount !== 1
    || snapshot.samples.length !== 1
    || snapshot.cadence?.allPassed !== true) {
    throw new Error('runner heartbeat natural completion self-test failed')
  }
  return { allPassed: true, caseCount: 1 }
}

async function assertResponseLossHarnessLifecycleSelfTest() {
  const samplerRegistryKey = '__devhubR9BatchedMemorySamplers'
  const finalizedRegistryKey = '__devhubR9FinalizedMemorySamplers'
  const harnessRegistryKey = '__devhubR9FinalizationResponseLossHarnesses'
  const keys = [samplerRegistryKey, finalizedRegistryKey, harnessRegistryKey]
  const previous = new Map(keys.map(key => [key, {
    present: Object.hasOwn(globalThis, key),
    value: globalThis[key],
  }]))
  const samplerToken = '00000000-0000-4000-8000-000000000081'
  const harnessToken = '00000000-0000-4000-8000-000000000082'
  const channel = `devhub-r9-finalization-response-loss:${harnessToken}`
  const rendererPid = 71
  const rendererCreationTime = 80
  const samplerRegistry = new Map()
  const finalizedRegistry = new Map()
  const harnessRegistry = new Map()
  let ipcHandler = null
  let registeredChannel = null

  class FakeWebContents extends EventEmitter {
    constructor() {
      super()
      this.destroyed = false
      this.id = 61
      this.mainFrame = { url: '' }
      this.url = ''
    }

    getOSProcessId() { return rendererPid }
    getURL() { return this.url }
    isDestroyed() { return this.destroyed }
  }

  class FakeBrowserWindow extends EventEmitter {
    static instance = null

    constructor() {
      super()
      this.destroyed = false
      this.id = 51
      this.webContents = new FakeWebContents()
      FakeBrowserWindow.instance = this
    }

    static fromWebContents(webContents) {
      return FakeBrowserWindow.instance?.webContents === webContents
        ? FakeBrowserWindow.instance
        : null
    }

    async loadURL(url) {
      this.webContents.url = url
      this.webContents.mainFrame.url = url
    }

    isVisible() { return false }
    isDestroyed() { return this.destroyed }

    destroy() {
      this.destroyed = true
      queueMicrotask(() => {
        this.emit('closed')
        this.webContents.destroyed = true
        this.webContents.emit('destroyed')
      })
    }
  }

  const ipcMain = {
    handle(handlerChannel, handler) {
      registeredChannel = handlerChannel
      ipcHandler = handler
    },
    removeHandler(handlerChannel) {
      if (handlerChannel === registeredChannel) ipcHandler = null
    },
  }
  const state = {
    done: true,
    pendingBatch: { sequence: 1 },
    commitFinalization(metadata) {
      const receipt = { token: samplerToken, ...metadata }
      finalizedRegistry.set(samplerToken, receipt)
      if (!samplerRegistry.delete(samplerToken)) {
        throw new Error('response-loss lifecycle self-test could not commit sampler state')
      }
      return receipt
    },
  }
  samplerRegistry.set(samplerToken, state)
  globalThis[samplerRegistryKey] = samplerRegistry
  globalThis[finalizedRegistryKey] = finalizedRegistry
  globalThis[harnessRegistryKey] = harnessRegistry

  try {
    const setup = await startFinalizationResponseLossHarness({
      app: { getAppMetrics: () => [{ pid: rendererPid, creationTime: rendererCreationTime }] },
      BrowserWindow: FakeBrowserWindow,
      ipcMain,
    }, {
      samplerToken,
      harnessToken,
      channel,
      acknowledgedSequence: 1,
    })
    const browserWindow = FakeBrowserWindow.instance
    if (registeredChannel !== channel || typeof ipcHandler !== 'function' || browserWindow === null) {
      throw new Error('response-loss lifecycle self-test did not register its native harness')
    }
    const invocation = ipcHandler({
      sender: browserWindow.webContents,
      senderFrame: browserWindow.webContents.mainFrame,
    }, {
      acknowledgedSequence: 1,
      harnessToken,
      samplerToken,
    })
    const windowDestroyedSynchronously = browserWindow.isDestroyed()
    const senderDestroyedSynchronously = browserWindow.webContents.isDestroyed()
    const response = await withTimeout(invocation, 1_000, 'response-loss lifecycle self-test handler timed out')
    const settled = await withTimeout(observeFinalizationResponseLossHarnessSettlement(null, {
      samplerToken,
      harnessToken,
      channel,
    }), 1_000, 'response-loss lifecycle self-test settlement timed out')
    const release = releaseBatchedMemorySamplerFinalization({ ipcMain }, {
      token: samplerToken,
      acknowledgedSequence: 1,
    })
    const expectedEvents = [
      'handler-invoked',
      'payload-validated',
      'finalization-committed',
      'active-state-absent',
      'window-destroy-scheduled',
      'window-destroy-dispatched',
      'renderer-destruction-observed',
      'handler-returned',
    ]
    if (setup.windowClosedObserved !== false
      || setup.senderDestroyedObserved !== false
      || setup.handlerSettled !== false
      || windowDestroyedSynchronously
      || senderDestroyedSynchronously
      || response?.responseShouldBeUndeliverable !== true
      || settled.windowClosedObserved !== true
      || settled.senderDestroyedObserved !== true
      || settled.windowDestroyDeferred !== true
      || settled.windowDestroyDispatched !== true
      || settled.rendererDestructionObservedBeforeHandlerReturn !== true
      || settled.handlerReturned !== true
      || settled.handlerSettled !== true
      || settled.failure !== null
      || JSON.stringify(settled.events.map(event => event.type)) !== JSON.stringify(expectedEvents)
      || release.released !== true
      || release.responseLossHarness?.windowDestroyed !== true
      || samplerRegistry.size !== 0
      || finalizedRegistry.size !== 0
      || harnessRegistry.size !== 0
      || ipcHandler !== null) {
      throw new Error('response-loss lifecycle asynchronous destruction self-test failed')
    }
    return { allPassed: true, caseCount: 1 }
  } finally {
    for (const [key, snapshot] of previous) {
      if (snapshot.present) globalThis[key] = snapshot.value
      else delete globalThis[key]
    }
  }
}

async function assertDisposedCleanupFallbackSelfTest() {
  let caseCount = 0
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  try {
    await new Promise((resolvePromise, rejectPromise) => {
      child.once('spawn', resolvePromise)
      child.once('error', rejectPromise)
    })
    const identity = queryWindowsProcessIdentities([child.pid]).find(row => row.pid === child.pid)
    if (!identity) throw new Error('disposed cleanup fallback self-test could not observe its child')
    let closeCalls = 0
    const electronApp = {
      evaluate: async () => {
        throw new Error('disposed self-test object')
      },
      close: async () => {
        closeCalls += 1
        if (child.exitCode === null) {
          const exited = new Promise(resolvePromise => child.once('exit', resolvePromise))
          child.kill()
          await withTimeout(exited, 5_000, 'disposed cleanup fallback child did not exit')
        }
      },
    }
    const cleanup = await closeElectronApp(electronApp, child, {
      mainPid: identity.pid,
      mainProcessIdentity: identity,
      launcherProcessIdentity: identity,
      ownedProcesses: [{ ...identity, type: 'Browser' }],
      electronClosePromise: null,
    })
    if (!cleanup.allPassed || closeCalls !== 1 || cleanup.ownedProcesses.length !== 1) {
      throw new Error('disposed cleanup fallback self-test failed')
    }
    caseCount += 1

    let emptyLedgerCloseCalls = 0
    const emptyLedgerCleanup = await closeElectronApp({
      evaluate: async () => {
        throw new Error('disposed before identity capture')
      },
      close: async () => {
        emptyLedgerCloseCalls += 1
      },
    }, null, {
      mainPid: null,
      mainProcessIdentity: null,
      launcherProcessIdentity: null,
      ownedProcesses: [],
      electronClosePromise: null,
    })
    if (!emptyLedgerCleanup.allPassed || emptyLedgerCleanup.alreadyExited === true
      || emptyLedgerCloseCalls !== 1) {
      throw new Error('empty-ledger disposed cleanup must require successful close self-test failed')
    }
    caseCount += 1
    return { allPassed: true, caseCount }
  } finally {
    if (child.exitCode === null && processIsAlive(child.pid)) {
      const exited = new Promise(resolvePromise => child.once('exit', resolvePromise))
      child.kill()
      await withTimeout(exited, 5_000, 'disposed cleanup fallback final child cleanup timed out')
    }
  }
}

async function assertFailureStopCleanupAuditSelfTest() {
  let caseCount = 0
  for (const expectedCleanupPassed of [true, false]) {
    const samplerRegistryKey = '__devhubR9BatchedMemorySamplers'
    const finalizedRegistryKey = '__devhubR9FinalizedMemorySamplers'
    const previousSamplerRegistry = globalThis[samplerRegistryKey]
    const previousFinalizedRegistry = globalThis[finalizedRegistryKey]
    const hadSamplerRegistry = Object.hasOwn(globalThis, samplerRegistryKey)
    const hadFinalizedRegistry = Object.hasOwn(globalThis, finalizedRegistryKey)
    const samplerRegistry = expectedCleanupPassed
      ? new Map()
      : new class extends Map { delete() { return false } }()
    const finalizedRegistry = new Map()
    globalThis[samplerRegistryKey] = samplerRegistry
    globalThis[finalizedRegistryKey] = finalizedRegistry
    const runContext = {
      allowMainContextRecovery: false,
      mainContextRecoveryCount: 0,
      mainProcessIdentity: null,
      maxMainContextRecoveriesPerRun: 0,
      memorySamplerAudits: [],
      memorySamplerCleanupAudits: [],
      snapshotAttempts: [],
      independentWindowLifecycles: [],
      ownedProcesses: [],
    }
    const electronApp = {
      evaluate: async (pageFunction, arg) => {
        if (pageFunction === startBatchedMemorySampler) {
          samplerRegistry.set(arg.token, {
            cancel() {},
            lastAcknowledgedBatchSequence: 0,
          })
          throw new Error('E_SELF_TEST_PRIMARY_SAMPLER_FAILURE')
        }
        if (pageFunction === stopBatchedMemorySampler) {
          return pageFunction(null, arg)
        }
        throw new Error('unexpected failure-stop cleanup self-test transport')
      },
    }
    try {
      let primaryFailure = null
      try {
        await captureRssTimeline(electronApp, 'failure-stop-self-test', 1, 1, runContext)
      } catch (error) {
        primaryFailure = errorRecord(error)
      }
      const audit = runContext.memorySamplerCleanupAudits[0]
      if (primaryFailure?.message !== 'E_SELF_TEST_PRIMARY_SAMPLER_FAILURE'
        || runContext.memorySamplerCleanupAudits.length !== 1
        || runContext.memorySamplerAudits.length !== 0
        || audit?.label !== 'failure-stop-self-test'
        || audit.allPassed !== expectedCleanupPassed
        || audit.attemptCount !== 1
        || audit.recoveryCount !== 0
        || samplerRegistry.size !== (expectedCleanupPassed ? 0 : 1)
        || finalizedRegistry.size !== 0
        || (expectedCleanupPassed
          ? audit.failure !== null
            || audit.outcome?.activeReleased !== true
            || audit.outcome?.remainingActiveSamplerCount !== 0
          : audit.failure?.message === undefined || audit.outcome !== null)) {
        throw new Error(`failure-stop cleanup audit self-test failed:${JSON.stringify({
          expectedCleanupPassed,
          primaryFailure,
          audit,
          samplerRegistrySize: samplerRegistry.size,
          finalizedRegistrySize: finalizedRegistry.size,
        })}`)
      }
      caseCount += 1
    } finally {
      if (hadSamplerRegistry) globalThis[samplerRegistryKey] = previousSamplerRegistry
      else delete globalThis[samplerRegistryKey]
      if (hadFinalizedRegistry) globalThis[finalizedRegistryKey] = previousFinalizedRegistry
      else delete globalThis[finalizedRegistryKey]
    }
  }
  return { allPassed: true, caseCount }
}

function reportHashMatches(report) {
  const copy = { ...report }
  const claimed = copy.reportSha256
  delete copy.reportSha256
  return typeof claimed === 'string' && claimed === sha256(JSON.stringify(copy))
}

function loadSoakBudget(rawPath, sourceIdentity) {
  const path = resolve(String(rawPath ?? ''))
  if (!rawPath || !existsSync(path)) throw new Error('--comparison-report must point to the passing immutable 5+5 comparison')
  const report = JSON.parse(readFileSync(path, 'utf8'))
  if (
    report.schemaVersion !== `${SCHEMA_VERSION}-comparison-v1`
    || report.complete !== true
    || report.allPassed !== true
    || !reportHashMatches(report)
  ) throw new Error('Soak comparison report is incomplete, failing, stale-schema, or hash-invalid')
  if (report.runnerSha256 !== sourceIdentity.runner.sha256) throw new Error('Soak runner differs from the 5+5 comparison runner')
  if (sourceIdentity.experimentManifest
    && report.experimentManifest?.reportSha256 !== sourceIdentity.experimentManifest.reportSha256) {
    throw new Error('Soak comparison differs from the frozen experiment manifest')
  }
  const currentSourceSignature = sha256(phaseSourceSignature(sourceIdentity))
  if (report.sourceSignatures?.changed !== currentSourceSignature) {
    throw new Error('Soak source/build identity differs from the passing changed comparison')
  }
  const checks = new Map(report.checks.map(check => [check.id, check]))
  const rssMedian = checks.get('rss:median')?.threshold
  const rssP95 = checks.get('rss:p95')?.threshold
  const rssSlope = checks.get('rss:slope-ci95-upper')?.threshold
  if (![rssMedian, rssP95, rssSlope].every(Number.isFinite)) throw new Error('Passing comparison lacks finite soak RSS budgets')
  return {
    path,
    reportSha256: report.reportSha256,
    comparisonId: report.comparisonId,
    thresholds: { rssMedianMiB: rssMedian, rssP95MiB: rssP95, rssSlopeCi95UpperMiBPerMin: rssSlope },
  }
}

function fiveMinutePlateauMedians(timeline, sampleIntervalMs = SOAK_SAMPLE_INTERVAL_MS, windowMs = 5 * 60_000) {
  if (!Array.isArray(timeline) || timeline.length === 0) return []
  if (windowMs % sampleIntervalMs !== 0) throw new Error('Five-minute plateau window must contain an exact sample count')
  const samplesPerWindow = windowMs / sampleIntervalMs
  return Array.from({ length: Math.ceil(timeline.length / samplesPerWindow) }, (_, index) => {
    const rows = timeline.slice(index * samplesPerWindow, (index + 1) * samplesPerWindow)
    const values = rows.map(sample => finiteMetric(sample.totalRssMiB, 'five-minute plateau RSS'))
    return {
      index,
      startedAt: rows[0]?.at ?? null,
      sampleCount: values.length,
      expectedSampleCount: samplesPerWindow,
      complete: values.length === samplesPerWindow,
      medianRssMiB: finiteMetric(percentile(values, 0.5), `five-minute plateau ${index}`),
    }
  })
}

function summarizeSoak(soak, budget, proofMode, appBefore) {
  const comparativeProof = proofMode === 'comparative'
  const withinRunProof = comparativeProof || proofMode === 'candidate-only'
  if (!withinRunProof && proofMode !== 'smoke') throw new Error(`Unknown soak proof mode: ${proofMode}`)
  if (comparativeProof && !budget?.thresholds) throw new Error('Comparative soak requires frozen comparison thresholds')
  const rssValues = soak.mixedTimeline.map(row => finiteMetric(row.totalRssMiB, 'soak RSS'))
  const privateValues = soak.mixedTimeline.map(row => finiteMetric(row.totalPrivateMiB, 'soak private bytes'))
  const slope = summarizeRssSlope(soak.mixedTimeline)
  const privateSlope = summarizeRssSlope(soak.mixedTimeline, 'totalPrivateMiB')
  const fiveMinutePlateaus = fiveMinutePlateauMedians(soak.mixedTimeline, soak.protocol.sampleIntervalMs)
  const strictlyIncreasingFiveMinutePlateaus = fiveMinutePlateaus.length > 1
    && fiveMinutePlateaus.slice(1).every((plateau, index) => plateau.medianRssMiB > fiveMinutePlateaus[index].medianRssMiB)
  const metrics = {
    rssMedianMiB: finiteMetric(percentile(rssValues, 0.5), 'soak RSS median'),
    rssP95MiB: finiteMetric(percentile(rssValues, 0.95), 'soak RSS P95'),
    rssSlopeMiBPerMin: finiteMetric(slope.slopeMiBPerMin, 'soak RSS slope'),
    rssSlopeCi95UpperMiBPerMin: finiteMetric(slope.ci95UpperMiBPerMin, 'soak RSS slope upper'),
    privateMedianMiB: finiteMetric(percentile(privateValues, 0.5), 'soak private-bytes median'),
    privateP95MiB: finiteMetric(percentile(privateValues, 0.95), 'soak private-bytes P95'),
    privateSlopeMiBPerMin: finiteMetric(privateSlope.slopeMiBPerMin, 'soak private-bytes slope'),
    privateSlopeCi95UpperMiBPerMin: finiteMetric(privateSlope.ci95UpperMiBPerMin, 'soak private-bytes slope upper'),
    fiveMinutePlateaus,
    firstFiveMinuteMedianRssMiB: fiveMinutePlateaus[0]?.medianRssMiB ?? null,
    finalFiveMinuteMedianRssMiB: fiveMinutePlateaus.at(-1)?.medianRssMiB ?? null,
    strictlyIncreasingFiveMinutePlateaus,
  }
  const checks = [
    { id: 'duration:warmup', candidate: soak.actualDurations.warmupMs, threshold: soak.protocol.warmupMs, passed: soak.actualDurations.warmupMs >= soak.protocol.warmupMs },
    { id: 'duration:mixed', candidate: soak.actualDurations.mixedMs, threshold: soak.protocol.mixedMs, passed: soak.actualDurations.mixedMs >= soak.protocol.mixedMs },
    {
      id: 'interaction:local-cycles',
      candidate: soak.localCycles.length,
      threshold: soak.expectedActionCount,
      passed: soak.localCycles.length === soak.expectedActionCount,
    },
    { id: 'interaction:fixed-action-schedule', candidate: soak.actionSchedule, passed: soak.actionSchedule.allPassed },
    {
      id: 'interaction:dock-independent-recall-dock',
      passed: soak.localCycles.every(cycle => (
        JSON.stringify(cycle.presentationSequence) === JSON.stringify(['docked', 'independent', 'recalled', 'docked'])
      )),
    },
    {
      id: 'interaction:independent-recycles',
      candidate: soak.independentRecycles.length,
      threshold: Math.floor(soak.expectedActionCount / soak.protocol.recycleEvery),
      passed: soak.independentRecycles.length === Math.floor(soak.expectedActionCount / soak.protocol.recycleEvery),
    },
    { id: 'interaction:single-owner', passed: soak.localCycles.every(cycle => cycle.singleMountedOwner) },
    { id: 'interaction:dom-identity', passed: soak.localCycles.every(cycle => cycle.domIdentityStable) },
    { id: 'resources:cycle-return', passed: soak.localCycles.every(cycle => cycle.resourcesReturned) },
    { id: 'resources:final-return', candidate: soak.finalResourceDelta, passed: soak.resourcesReturned },
    {
      id: 'resources:independent-renderer-return',
      passed: soak.independentRecycles.every(item => item.rendererResourceReturn.returned && item.processReturn.returned)
        && soak.finalCloseDetails.every(item => item.rendererResourceReturn.returned && item.processReturn.returned),
    },
    { id: 'process:final-truth', candidate: soak.finalRendererPidDelta, passed: soak.processTruthPassed },
    { id: 'process:memory-topology-evidence', passed: soak.memoryEvidence.allPassed },
    { id: 'process:main-window-interactive', passed: soak.mainWindowStayedInteractive },
    {
      id: 'topology:equivalent-window-count',
      candidate: soak.topologyAudit,
      passed: soak.topologyAudit.allPassed
        && soak.topologyAudit.expectedWindowCount === appBefore.windows.length + soak.protocol.independentWindowCount,
    },
  ]
  if (comparativeProof) {
    checks.push(
      { id: 'rss:median', candidate: metrics.rssMedianMiB, threshold: budget.thresholds.rssMedianMiB, passed: metrics.rssMedianMiB <= budget.thresholds.rssMedianMiB },
      { id: 'rss:p95', candidate: metrics.rssP95MiB, threshold: budget.thresholds.rssP95MiB, passed: metrics.rssP95MiB <= budget.thresholds.rssP95MiB },
      { id: 'rss:slope-ci95-upper', candidate: metrics.rssSlopeCi95UpperMiBPerMin, threshold: budget.thresholds.rssSlopeCi95UpperMiBPerMin, passed: metrics.rssSlopeCi95UpperMiBPerMin <= budget.thresholds.rssSlopeCi95UpperMiBPerMin },
    )
  }
  if (withinRunProof) {
    checks.push(
      {
        id: 'rss:four-complete-five-minute-plateaus',
        candidate: fiveMinutePlateaus,
        threshold: 4,
        passed: fiveMinutePlateaus.length === 4 && fiveMinutePlateaus.every(plateau => plateau.complete),
      },
      {
        id: 'rss:final-five-minute-median',
        candidate: metrics.finalFiveMinuteMedianRssMiB,
        threshold: metrics.firstFiveMinuteMedianRssMiB + 16,
        passed: metrics.finalFiveMinuteMedianRssMiB <= metrics.firstFiveMinuteMedianRssMiB + 16,
      },
      { id: 'rss:no-monotonically-increasing-five-minute-plateaus', candidate: fiveMinutePlateaus, passed: !strictlyIncreasingFiveMinutePlateaus },
    )
  }
  return { metrics, checks, allPassed: checks.every(check => check.passed) }
}

function loadComparisonReports(raw, expectedPhase) {
  const paths = String(raw ?? '').split(',').map(value => value.trim()).filter(Boolean).map(value => resolve(value))
  if (paths.length !== 5) throw new Error(`--${expectedPhase}-reports must contain exactly 5 immutable report paths`)
  const rows = paths.map(path => {
    if (!existsSync(path)) throw new Error(`Missing ${expectedPhase} report: ${path}`)
    const bytes = readFileSync(path)
    const report = JSON.parse(bytes.toString('utf8'))
    if (report.schemaVersion !== SCHEMA_VERSION) throw new Error(`${path} is not a ${SCHEMA_VERSION} report`)
    if (report.phase !== expectedPhase || report.complete !== true || report.allPassed !== true) {
      throw new Error(`${path} is not a complete passing ${expectedPhase} run`)
    }
    if (report.selfTest?.allPassed !== true || !reportHashMatches(report)) throw new Error(`${path} failed integrity validation`)
    if (report.sourceIntegrity?.allPassed !== true) throw new Error(`${path} detected source or build drift during the run`)
    if (report.cleanup?.allPassed !== true) throw new Error(`${path} was written before complete Electron cleanup`)
    if (report.launch?.maxMainContextRecoveriesPerRun !== REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET) {
      throw new Error(`${path} changed the fixed regular main-context recovery budget`)
    }
    if (report.launch?.maxBenchmarkWindowStateCorrectionsPerRun !== REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET) {
      throw new Error(`${path} changed the fixed regular benchmark-window correction budget`)
    }
    const snapshotTransport = summarizeSnapshotTransport(
      report.snapshotAttempts,
      REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET
    )
    if (!snapshotTransport.allPassed || JSON.stringify(report.snapshotTransport) !== JSON.stringify(snapshotTransport)) {
      throw new Error(`${path} contains an unverified or excessive main-context recovery`)
    }
    const benchmarkWindowStateAudit = summarizeBenchmarkWindowStateAudit(
      report.benchmarkWindowStateAudit,
      REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET
    )
    if (!benchmarkWindowStateAudit.allPassed
      || JSON.stringify(report.benchmarkWindowStateAudit) !== JSON.stringify(benchmarkWindowStateAudit)) {
      throw new Error(`${path} contains an unverified or excessive benchmark-window correction`)
    }
    const memoryEvidence = summarizeIndependentMemoryEvidence(
      report.independent?.rssWarmupTimeline ?? [],
      report.independent?.rssTimeline ?? [],
      report.launch.rssWarmupSampleCount,
      report.launch.sampleCount,
      report.launch.sampleIntervalMs
    )
    if (!memoryEvidenceIsAdmissible(expectedPhase, memoryEvidence)
      || JSON.stringify(report.independent?.memoryEvidence) !== JSON.stringify(memoryEvidence)) {
      throw new Error(`${path} contains incomplete, churned, or unverified memory/topology evidence`)
    }
    if (!regularMemorySamplerAuditsPass(report)) {
      throw new Error(`${path} did not use the fixed low-perturbation batched memory sampler`)
    }
    const systemMetricsSchedule = summarizeFixedDeadlineSchedule(report.systemMetrics?.samples ?? [], {
      expectedIntervalMs: SYSTEM_METRICS_SAMPLE_INTERVAL_MS,
      firstScheduledOffsetMs: 0,
    })
    if ((expectedPhase === 'changed' && !systemMetricsSchedule.allPassed)
      || JSON.stringify(report.systemMetrics?.schedule) !== JSON.stringify(systemMetricsSchedule)) {
      throw new Error(`${path} contains an unverified system-metrics schedule`)
    }
    if (report.independent?.mainInteractionCompleted !== true) throw new Error(`${path} did not continuously exercise the common main-renderer workload`)
    if (expectedPhase === 'changed' && !changedRunZeroLossPassed(report)) {
      throw new Error(`${path} is a candidate run that failed its individual zero-loss contract`)
    }
    if (basename(path) !== `${report.runId}.json`) throw new Error(`${path} is not stored in its fixed attempt slot`)
    if (report.attemptClaim?.event !== 'claimed'
      || report.attemptClaim.runId !== report.runId
      || report.attemptClaim.sequence !== (
        (report.attempt.index - 1) * 2 + (expectedPhase === 'baseline' ? 1 : 2)
      )
      || report.attemptClaim.manifestSha256 !== report.experimentManifest?.reportSha256) {
      throw new Error(`${path} is not bound to its frozen append-only slot claim`)
    }
    return { path, fileSha256: sha256(bytes), report, metrics: extractRunMetrics(report) }
  })
  if (new Set(rows.map(row => row.report.runId)).size !== rows.length) throw new Error(`Duplicate ${expectedPhase} runId detected`)
  const experimentIds = new Set(rows.map(row => row.report.attempt?.experimentId))
  if (experimentIds.size !== 1 || experimentIds.has(undefined)) throw new Error(`${expectedPhase} reports do not share one fixed experiment id`)
  const experimentId = rows[0].report.attempt.experimentId
  const sorted = [...rows].sort((left, right) => left.report.attempt.index - right.report.attempt.index)
  for (let index = 0; index < FIXED_ATTEMPT_COUNT; index += 1) {
    const attempt = sorted[index]?.report.attempt
    const expectedIndex = index + 1
    if (attempt?.count !== FIXED_ATTEMPT_COUNT || attempt?.index !== expectedIndex) {
      throw new Error(`${expectedPhase} reports do not contain fixed attempts 1..${FIXED_ATTEMPT_COUNT}`)
    }
    if (sorted[index].report.runId !== `${experimentId}-${expectedPhase}-${expectedIndex}`) {
      throw new Error(`${sorted[index].path} does not match its fixed attempt slot`)
    }
  }
  return sorted
}

function assertSerialAttemptOrder(baselineRows, changedRows) {
  const rows = [...baselineRows, ...changedRows].sort(
    (left, right) => left.report.attemptClaim?.sequence - right.report.attemptClaim?.sequence
  )
  let previousFinishedAt = null
  for (const [index, row] of rows.entries()) {
    if (row.report.attemptClaim?.sequence !== index + 1) {
      throw new Error(`${row.report.runId} is not in the frozen interleaved attempt sequence`)
    }
    const startedAt = Date.parse(row.report.startedAt)
    const finishedAt = Date.parse(row.report.finishedAt)
    if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt) {
      throw new Error(`${row.report.runId} has invalid attempt timestamps`)
    }
    if (previousFinishedAt !== null && startedAt < previousFinishedAt) {
      throw new Error(`${row.report.runId} overlaps or precedes the prior fixed attempt`)
    }
    previousFinishedAt = finishedAt
  }
}

function workloadSignature(report) {
  return JSON.stringify({
    seed: report.seed,
    independentWindowCount: report.launch.independentWindowCount,
    processReuse: report.launch.processReuse,
    rssWarmupSampleCount: report.launch.rssWarmupSampleCount,
    sampleCount: report.launch.sampleCount,
    sampleIntervalMs: report.launch.sampleIntervalMs,
    memorySamplerMode: report.launch.memorySamplerMode,
    memorySamplerTransportMode: report.launch.memorySamplerTransportMode,
    runnerHeartbeatMode: report.launch.runnerHeartbeatMode,
    mainProcessGcEntryLimit: report.launch.mainProcessGcEntryLimit,
    memorySamplerDrainIntervalMs: report.launch.memorySamplerDrainIntervalMs,
    sampleLateToleranceMs: report.launch.sampleLateToleranceMs,
    sampleLateHardLimitMs: report.launch.sampleLateHardLimitMs,
    sampleLateOutlierRatio: report.launch.sampleLateOutlierRatio,
    systemMetricsSampleCount: report.launch.systemMetricsSampleCount,
    systemMetricsSampleIntervalMs: report.launch.systemMetricsSampleIntervalMs,
    settleMs: report.launch.settleMs,
    preWorkloadMinAppAgeMs: report.launch.preWorkloadMinAppAgeMs,
    resizeDragSteps: report.launch.resizeDragSteps,
    topologyBrowserWindowActionSampleCount: report.launch.topologyBrowserWindowActionSampleCount,
    independentActionSampleCount: report.launch.independentActionSampleCount,
    soakActionLateToleranceMs: report.launch.soakActionLateToleranceMs,
    firstLaunchDoneSeeded: report.launch.firstLaunchDoneSeeded,
    independentSurface: report.launch.independentSurface,
    surface: report.local.workload.surface,
    processModel: report.local.workload.processModel,
    presentationSequence: report.local.workload.presentationSequence,
    recallInputProtocol: report.local.workload.recallInputProtocol,
    resizeInputProtocol: report.local.workload.resizeInputProtocol,
    closeInputProtocol: report.local.workload.closeInputProtocol,
  })
}

function phaseSourceSignature(report) {
  return JSON.stringify({
    repositoryRoot: report.git.root,
    branch: report.git.branch,
    head: report.git.head,
    scopedDirty: report.git.scopedDirty,
    sourceManifestSha256: report.source.manifestSha256,
    buildManifestSha256: report.build.manifestSha256,
    runnerSha256: report.runner.sha256,
  })
}

function environmentSignature(report) {
  return JSON.stringify({
    platform: report.runtime.platform,
    arch: report.runtime.arch,
    electronVersion: report.topology.appBefore.electronVersion,
    displays: report.topology.appBefore.displays,
    viewport: report.local.snapshots.before.viewport,
    launch: report.launch,
  })
}

function metricMedian(rows, readMetric) {
  return finiteMetric(percentile(rows.map(row => finiteMetric(readMetric(row.metrics), row.report.runId)), 0.5), 'run-level median')
}

function buildComparisonReport(baselineRows, changedRows, comparisonId) {
  const experimentIds = new Set([...baselineRows, ...changedRows].map(row => row.report.attempt.experimentId))
  if (experimentIds.size !== 1) throw new Error('Baseline and changed reports do not share one fixed experiment id')
  const experimentId = baselineRows[0].report.attempt.experimentId
  if (comparisonId !== `${experimentId}-comparison`) throw new Error(`--comparison-id must equal ${experimentId}-comparison`)
  if (new Set([...baselineRows, ...changedRows].map(row => dirname(row.path))).size !== 1) {
    throw new Error('All fixed attempts must come from one immutable artifact directory')
  }
  assertSerialAttemptOrder(baselineRows, changedRows)
  const manifestPaths = new Set([...baselineRows, ...changedRows].map(row => row.report.experimentManifest?.path))
  const manifestHashes = new Set([...baselineRows, ...changedRows].map(row => row.report.experimentManifest?.reportSha256))
  if (manifestPaths.size !== 1 || manifestPaths.has(undefined) || manifestHashes.size !== 1 || manifestHashes.has(undefined)) {
    throw new Error('Fixed attempts do not share one frozen experiment manifest')
  }
  const frozenExperiment = loadFrozenExperiment([...manifestPaths][0])
  if (existsSync(frozenExperiment.manifest.lockPath)) throw new Error('Frozen experiment is still locked by a live or unclean attempt')
  if (frozenExperiment.manifest.reportSha256 !== [...manifestHashes][0]) {
    throw new Error('Fixed attempt manifest hash differs from the frozen manifest on disk')
  }
  const ledgerRows = readAttemptLedger(frozenExperiment.manifest)
  const reportRowsByRunId = new Map([...baselineRows, ...changedRows].map(row => [row.report.runId, row]))
  for (const slot of frozenExperiment.manifest.slots) {
    const claims = ledgerRows.filter(row => row.event === 'claimed' && row.runId === slot.runId)
    const outcomes = ledgerRows.filter(row => (row.event === 'completed' || row.event === 'failed') && row.runId === slot.runId)
    const reportRow = reportRowsByRunId.get(slot.runId)
    if (claims.length !== 1 || outcomes.length !== 1 || outcomes[0].event !== 'completed'
      || claims[0].sequence !== slot.sequence || outcomes[0].sequence !== slot.sequence
      || outcomes[0].manifestSha256 !== frozenExperiment.manifest.reportSha256
      || outcomes[0].reportPath !== reportRow?.path
      || outcomes[0].reportSha256 !== reportRow?.report.reportSha256) {
      throw new Error(`Frozen ledger is incomplete or ambiguous for ${slot.runId}`)
    }
  }
  const baselineRoots = new Set(baselineRows.map(row => row.report.git.root))
  const changedRoots = new Set(changedRows.map(row => row.report.git.root))
  if (baselineRoots.size !== 1 || changedRoots.size !== 1 || baselineRows[0].report.git.root === changedRows[0].report.git.root) {
    throw new Error('Baseline and changed attempts must come from two distinct, phase-stable repository roots')
  }
  const runnerHashes = new Set([...baselineRows, ...changedRows].map(row => row.report.runner.sha256))
  if (runnerHashes.size !== 1) throw new Error('Baseline and changed reports were not produced by the exact same runner')
  for (const [phase, rows] of [['baseline', baselineRows], ['changed', changedRows]]) {
    if (!rows.every(row => phaseSourceSignature(row.report) === phaseSourceSignature(rows[0].report))) {
      throw new Error(`${phase} source or build identity drifted between fixed attempts`)
    }
  }
  const environments = [...baselineRows, ...changedRows].map(row => environmentSignature(row.report))
  if (!environments.every(signature => signature === environments[0])) {
    throw new Error('Baseline and changed reports do not share the same frozen runtime environment')
  }
  const signatures = [...baselineRows, ...changedRows].map(row => workloadSignature(row.report))
  if (!signatures.every(signature => signature === signatures[0])) {
    throw new Error('Baseline and changed reports do not use the same frozen workload')
  }

  const checks = []
  const aggregates = { baseline: { discrete: {} }, changed: { discrete: {} } }
  const discreteKeys = Object.keys(baselineRows[0].metrics.discrete)
  for (const key of discreteKeys) {
    const baseline = metricMedian(baselineRows, metrics => metrics.discrete[key])
    const candidate = metricMedian(changedRows, metrics => metrics.discrete[key])
    const threshold = round(baseline * 1.10 + 4)
    aggregates.baseline.discrete[key] = baseline
    aggregates.changed.discrete[key] = candidate
    checks.push({ id: `discrete:${key}`, baseline, candidate, threshold, passed: discreteActionBudget(baseline, candidate) })
  }

  const baselineMissedFrameRatio = metricMedian(baselineRows, metrics => metrics.missedFrameRatio)
  const changedMissedFrameRatio = metricMedian(changedRows, metrics => metrics.missedFrameRatio)
  const changedFrameP95Ms = metricMedian(changedRows, metrics => metrics.frameP95Ms)
  const changedRefreshIntervalMs = metricMedian(changedRows, metrics => metrics.refreshIntervalMs)
  const baselineRssMedianMiB = metricMedian(baselineRows, metrics => metrics.rssMedianMiB)
  const changedRssMedianMiB = metricMedian(changedRows, metrics => metrics.rssMedianMiB)
  const baselineRssP95MiB = metricMedian(baselineRows, metrics => metrics.rssP95MiB)
  const changedRssP95MiB = metricMedian(changedRows, metrics => metrics.rssP95MiB)
  const baselineSlopeUpper = metricMedian(baselineRows, metrics => metrics.rssSlopeUpperMiBPerMin)
  const changedSlopeUpper = metricMedian(changedRows, metrics => metrics.rssSlopeUpperMiBPerMin)
  const baselinePrivateMedianMiB = metricMedian(baselineRows, metrics => metrics.privateMedianMiB)
  const changedPrivateMedianMiB = metricMedian(changedRows, metrics => metrics.privateMedianMiB)
  const baselinePrivateP95MiB = metricMedian(baselineRows, metrics => metrics.privateP95MiB)
  const changedPrivateP95MiB = metricMedian(changedRows, metrics => metrics.privateP95MiB)
  const baselinePrivateSlopeUpper = metricMedian(baselineRows, metrics => metrics.privateSlopeUpperMiBPerMin)
  const changedPrivateSlopeUpper = metricMedian(changedRows, metrics => metrics.privateSlopeUpperMiBPerMin)

  Object.assign(aggregates.baseline, {
    missedFrameRatio: baselineMissedFrameRatio,
    rssMedianMiB: baselineRssMedianMiB,
    rssP95MiB: baselineRssP95MiB,
    rssSlopeCi95UpperMiBPerMin: baselineSlopeUpper,
    privateMedianMiB: baselinePrivateMedianMiB,
    privateP95MiB: baselinePrivateP95MiB,
    privateSlopeCi95UpperMiBPerMin: baselinePrivateSlopeUpper,
  })
  Object.assign(aggregates.changed, {
    frameP95Ms: changedFrameP95Ms,
    refreshIntervalMs: changedRefreshIntervalMs,
    missedFrameRatio: changedMissedFrameRatio,
    rssMedianMiB: changedRssMedianMiB,
    rssP95MiB: changedRssP95MiB,
    rssSlopeCi95UpperMiBPerMin: changedSlopeUpper,
    privateMedianMiB: changedPrivateMedianMiB,
    privateP95MiB: changedPrivateP95MiB,
    privateSlopeCi95UpperMiBPerMin: changedPrivateSlopeUpper,
  })

  const systemMetricCapabilityKeys = ['cpu', 'disk', 'network', 'gpu', 'gpuMetadata']
  const capabilityCounts = rows => Object.fromEntries(systemMetricCapabilityKeys.map(key => [
    key,
    rows.filter(row => row.metrics.systemMetrics.capabilities?.[key] === true).length,
  ]))
  const baselineCapabilities = capabilityCounts(baselineRows)
  const changedCapabilities = capabilityCounts(changedRows)
  const baselineSystemMetricsP95 = metricMedian(baselineRows, metrics => metrics.systemMetrics.sampleP95Ms)
  const changedSystemMetricsP95 = metricMedian(changedRows, metrics => metrics.systemMetrics.sampleP95Ms)
  const systemMetricsRelativeThreshold = round(baselineSystemMetricsP95 * 1.10 + 4)
  aggregates.baseline.systemMetricsCapabilities = baselineCapabilities
  aggregates.baseline.systemMetricsP95Ms = baselineSystemMetricsP95
  aggregates.changed.systemMetricsCapabilities = changedCapabilities
  aggregates.changed.systemMetricsP95Ms = changedSystemMetricsP95

  const changedSystemMetricsRunP95s = changedRows.map(row => row.metrics.systemMetrics.sampleP95Ms)
  checks.push({
    id: 'system-metrics:p95-hard-limit',
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, p95Ms: row.metrics.systemMetrics.sampleP95Ms })),
    threshold: SYSTEM_METRICS_MAX_P95_MS,
    passed: systemMetricsHardLimitPassed(changedSystemMetricsRunP95s),
  })
  checks.push({
    id: 'system-metrics:p95-relative',
    baseline: baselineSystemMetricsP95,
    candidate: changedSystemMetricsP95,
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, p95Ms: row.metrics.systemMetrics.sampleP95Ms })),
    threshold: systemMetricsRelativeThreshold,
    passed: systemMetricsRelativeMedianBudget(
      baselineRows.map(row => row.metrics.systemMetrics.sampleP95Ms),
      changedSystemMetricsRunP95s
    ),
  })
  checks.push({
    id: 'system-metrics:schema-and-honest-degradation',
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, passed: row.metrics.systemMetrics.contractsPassed })),
    passed: changedRows.every(row => row.metrics.systemMetrics.contractsPassed),
  })
  checks.push({
    id: 'system-metrics:no-window-or-renderer-topology-growth',
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, passed: row.metrics.systemMetrics.topologyStable })),
    passed: changedRows.every(row => row.metrics.systemMetrics.topologyStable),
  })
  checks.push({
    id: 'benchmark:main-window-stayed-interactive',
    candidateRuns: changedRows.map(row => ({
      runId: row.report.runId,
      passed: row.metrics.benchmarkWindowStayedInteractive,
    })),
    passed: changedRows.every(row => row.metrics.benchmarkWindowStayedInteractive),
  })
  for (const key of systemMetricCapabilityKeys) {
    checks.push({
      id: `system-metrics:capability-retained:${key}`,
      baselineRunsWithCapability: baselineCapabilities[key],
      candidateRunsWithCapability: changedCapabilities[key],
      passed: changedCapabilities[key] >= baselineCapabilities[key],
    })
  }

  checks.push({
    id: 'frame:p95',
    candidate: changedFrameP95Ms,
    threshold: round(changedRefreshIntervalMs * 1.5),
    passed: changedFrameP95Ms <= changedRefreshIntervalMs * 1.5,
  })
  checks.push({
    id: 'frame:missed-ratio',
    baseline: baselineMissedFrameRatio,
    candidate: changedMissedFrameRatio,
    threshold: round(baselineMissedFrameRatio + 0.01, 6),
    passed: changedMissedFrameRatio <= baselineMissedFrameRatio + 0.01,
  })
  checks.push({
    id: 'rss:median',
    baseline: baselineRssMedianMiB,
    candidate: changedRssMedianMiB,
    threshold: round(baselineRssMedianMiB * 1.05 + 16),
    passed: changedRssMedianMiB <= baselineRssMedianMiB * 1.05 + 16,
  })
  checks.push({
    id: 'rss:p95',
    baseline: baselineRssP95MiB,
    candidate: changedRssP95MiB,
    threshold: round(baselineRssP95MiB * 1.05 + 16),
    passed: changedRssP95MiB <= baselineRssP95MiB * 1.05 + 16,
  })
  checks.push({
    id: 'rss:slope-ci95-upper',
    baseline: baselineSlopeUpper,
    candidate: changedSlopeUpper,
    threshold: round(Math.max(0.5, baselineSlopeUpper + 0.25), 6),
    passed: changedSlopeUpper <= Math.max(0.5, baselineSlopeUpper + 0.25),
  })
  checks.push({
    id: 'resources:return-to-baseline',
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, passed: row.metrics.transientResourcesPassed })),
    passed: changedRows.every(row => row.metrics.transientResourcesPassed),
  })
  checks.push({
    id: 'interaction:no-new-over-100ms-long-task',
    baselineRuns: baselineRows.map(row => ({ runId: row.report.runId, count: row.metrics.longTaskOver100MsCount })),
    candidateRuns: changedRows.map(row => ({ runId: row.report.runId, count: row.metrics.longTaskOver100MsCount })),
    passed: changedRows.every(row => row.metrics.longTaskOver100MsCount === 0),
  })

  if (!hasExactPerformanceComparisonCheckIds(checks)) {
    throw new Error(`Performance comparison check contract drifted: ${JSON.stringify(checks.map(check => check.id))}`)
  }

  const report = {
    schemaVersion: `${SCHEMA_VERSION}-comparison-v1`,
    comparisonId,
    createdAt: new Date().toISOString(),
    complete: true,
    allPassed: checks.every(check => check.passed),
    experimentId: baselineRows[0].report.attempt.experimentId,
    fixedAttemptCountPerPhase: FIXED_ATTEMPT_COUNT,
    aggregation: 'median of all five run-level metrics; no outlier removal',
    outlierPolicy: 'none',
    experimentManifest: {
      path: frozenExperiment.path,
      reportSha256: frozenExperiment.manifest.reportSha256,
      ledgerPath: frozenExperiment.manifest.ledgerPath,
    },
    frozenCandidateFormulas: {
      discreteActionP95: 'candidate <= baselineP95 * 1.10 + 4ms',
      frameP95: 'candidate <= measuredRefreshInterval * 1.5',
      missedFrameRatio: 'candidate <= baseline + 0.01',
      rssMedianP95: 'candidate <= baseline * 1.05 + 16MiB',
      rssSlopeCiUpper: 'candidate <= max(0.5MiB/min, baselineUpper + 0.25MiB/min)',
      privateBytes: 'diagnostic only; retained beside the PRD working-set RSS gate',
      transientResources: 'candidate delta == 0',
      systemMetricsP95: `each candidate run p95 <= ${SYSTEM_METRICS_MAX_P95_MS}ms; median(candidate run p95) <= median(baseline run p95) * 1.10 + 4ms`,
      systemMetricsCapabilities: 'candidate successful-run count >= baseline successful-run count for each retained capability',
    },
    workloadSignature: signatures[0],
    runnerSha256: baselineRows[0].report.runner.sha256,
    environmentSignatureSha256: sha256(environments[0]),
    sourceSignatures: {
      baseline: sha256(phaseSourceSignature(baselineRows[0].report)),
      changed: sha256(phaseSourceSignature(changedRows[0].report)),
    },
    baselineRuns: baselineRows.map(row => ({ path: row.path, fileSha256: row.fileSha256, runId: row.report.runId })),
    changedRuns: changedRows.map(row => ({ path: row.path, fileSha256: row.fileSha256, runId: row.report.runId })),
    aggregates,
    checks,
  }
  return report
}

function runComparison(args) {
  const comparisonId = String(args['comparison-id'] ?? '').trim()
  if (!/^[a-z0-9][a-z0-9._-]{2,80}$/iu.test(comparisonId)) {
    throw new Error('--comparison-id is required and must be filename-safe')
  }
  const reportPath = resolve(String(args.report ?? `artifacts/r9-floating-surface-performance/${comparisonId}.json`))
  if (existsSync(reportPath)) throw new Error(`Refusing to overwrite immutable report: ${reportPath}`)
  if (basename(reportPath) !== `${comparisonId}.json`) throw new Error(`--report filename must equal ${comparisonId}.json`)
  try {
    const baselineRows = loadComparisonReports(args['baseline-reports'], 'baseline')
    const changedRows = loadComparisonReports(args['changed-reports'], 'changed')
    const report = writeImmutableJson(reportPath, buildComparisonReport(baselineRows, changedRows, comparisonId))
    console.log(JSON.stringify({ allPassed: report.allPassed, comparisonId, report: reportPath, reportSha256: report.reportSha256 }, null, 2))
    if (!report.allPassed) process.exitCode = 1
  } catch (error) {
    const report = writeImmutableJson(reportPath, {
      schemaVersion: `${SCHEMA_VERSION}-comparison-v1`,
      comparisonId,
      createdAt: new Date().toISOString(),
      complete: false,
      allPassed: false,
      requestedReports: {
        baseline: String(args['baseline-reports'] ?? '').split(',').map(value => value.trim()).filter(Boolean),
        changed: String(args['changed-reports'] ?? '').split(',').map(value => value.trim()).filter(Boolean),
      },
      failure: errorRecord(error),
    })
    console.error(JSON.stringify({ allPassed: false, comparisonId, report: reportPath, reportSha256: report.reportSha256, failure: report.failure }, null, 2))
    process.exitCode = 1
  }
}

function assertSelfTest() {
  let postV62CaseCount = 0
  const assertPostV62Case = (condition, message) => {
    postV62CaseCount += 1
    if (!condition) throw new Error(message)
  }
  const comparisonContract = buildRepresentativePerformanceComparisonReport()
  assertPostV62Case(
    comparisonContract.complete === true
      && comparisonContract.allPassed === true
      && hasExactPerformanceComparisonCheckIds(comparisonContract.checks),
    'performance comparison producer contract self-test failed'
  )
  const staleFocusContract = structuredClone(comparisonContract)
  staleFocusContract.checks.find(check => check.id === 'discrete:local.recallMs').id = 'discrete:local.focusMs'
  assertPostV62Case(
    !hasExactPerformanceComparisonCheckIds(staleFocusContract.checks),
    'retired local.focusMs comparison check was accepted'
  )
  const summary = summarizeDurations([4, 1, 3, 2, 100])
  if (summary.medianMs !== 3 || summary.p95Ms !== 100) throw new Error('duration percentile self-test failed')
  const frames = summarizeFrames([0, 16, 32, 80])
  if (frames.count !== 3 || frames.missedFrames !== 1) throw new Error('frame summary self-test failed')
  const rss = summarizeAppMetrics([{
    pid: 1,
    creationTime: 10,
    type: 'Tab',
    memory: { workingSetSize: 1024, privateBytes: 2048 },
  }])
  if (rss.totalRawWorkingSetSizeKiB !== 1024 || rss.totalRssMiB !== 1
    || rss.totalRawPrivateBytesKiB !== 2048 || rss.totalPrivateMiB !== 2
    || rss.rendererPids[0] !== 1) {
    throw new Error('working-set/private-bytes raw-unit normalization self-test failed')
  }
  const roleMetrics = summarizeAppMetrics([
    { pid: 1, creationTime: 10, type: 'Browser', memory: { workingSetSize: 2048, privateBytes: 3072 } },
    { pid: 2, creationTime: 20, type: 'Tab', memory: { workingSetSize: 1024, privateBytes: 2048 } },
    { pid: 3, creationTime: 30, type: 'Tab', memory: { workingSetSize: 3072, privateBytes: 4096 } },
  ], [
    { id: 1, webContentsId: 11, osProcessId: 2, url: 'file:///index.html' },
    { id: 2, webContentsId: 12, osProcessId: 3, url: 'file:///monitor-popout.html?r8Popout=x&surface=monitor&target=codex' },
  ], 1)
  if (roleMetrics.ownershipAmbiguities.length !== 0
    || roleMetrics.rows.find(row => row.pid === 1)?.role !== 'main'
    || roleMetrics.rows.find(row => row.pid === 2)?.role !== 'renderer:main-window'
    || roleMetrics.rows.find(row => row.pid === 3)?.role !== 'renderer:independent:codex') {
    throw new Error('stable process-role ownership self-test failed')
  }
  const exactOwnedProcesses = ownedProcessIdentities([
    { pid: 1, creationTime: 10, type: 'Browser' },
    { pid: 2, creationTime: 20, type: 'Tab' },
  ])
  if (exactOwnedProcesses.length !== 2 || mainProcessIdentity(exactOwnedProcesses).pid !== 1) {
    throw new Error('exact owned-process identity self-test failed')
  }
  let rejectedIncompleteOwnedProcess = false
  try {
    ownedProcessIdentities([{ pid: 1, creationTime: null, type: 'Browser' }])
  } catch (error) {
    rejectedIncompleteOwnedProcess = /E_PROCESS_BIRTH_IDENTITY/u.test(errorRecord(error).message)
  }
  if (!rejectedIncompleteOwnedProcess) throw new Error('incomplete owned-process identity fail-closed self-test failed')
  const ownershipContext = { ownedProcesses: [] }
  rememberOwnedProcesses(ownershipContext, [
    { pid: 1, creationTime: 10, type: 'Browser' },
    { pid: 2, creationTime: 20, type: 'Tab' },
  ])
  rememberOwnedProcesses(ownershipContext, [
    { pid: 1, creationTime: 10, type: 'Browser' },
    { pid: 3, creationTime: 30, type: 'Tab' },
  ])
  if (ownershipContext.ownedProcesses.length !== 3
    || !ownershipContext.ownedProcesses.some(row => row.pid === 2 && row.creationTime === 20)) {
    throw new Error('historical owned-process identity retention self-test failed')
  }
  const runtimeIdentity = summarizeRuntimeMainIdentity(
    [
      { pid: 21, creationTime: 31, type: 'Browser' },
      { pid: 22, creationTime: 32, type: 'Tab' },
    ],
    99,
    [
      { pid: 21, creationTime: 31 },
      { pid: 99, creationTime: 9 },
    ]
  )
  const conflatedRuntimeIdentity = summarizeRuntimeMainIdentity(
    [{ pid: 21, creationTime: 31, type: 'Browser' }],
    21,
    [{ pid: 21, creationTime: 31 }]
  )
  if (!runtimeIdentity.allPassed || conflatedRuntimeIdentity.allPassed) {
    throw new Error('independent launcher/Browser identity gate self-test failed')
  }
  const diagnosticOwnedProcesses = [
    { pid: 21, creationTime: 31, type: 'Browser' },
    { pid: 22, creationTime: 32, type: 'Tab' },
    { pid: 23, creationTime: 33, type: 'Tab' },
    { pid: 24, creationTime: 34, type: 'GPU' },
    { pid: 25, creationTime: 35, type: 'Utility' },
    { pid: 26, creationTime: 36, type: 'Utility' },
  ]
  const diagnosticLauncherIdentity = { pid: 99, creationTime: 9 }
  const goneIdentityRow = expected => ({
    expected: { ...expected },
    observed: null,
    queryStatus: 'gone',
    queryError: null,
    aliveAfterQuery: false,
    status: 'gone',
  })
  const diagnosticOwnedExitRows = diagnosticOwnedProcesses.map(goneIdentityRow)
  const diagnosticLauncherExitRows = [goneIdentityRow(diagnosticLauncherIdentity)]
  const diagnosticElectronCleanup = {
    allPassed: true,
    mainPid: 21,
    launcherPid: 99,
    launcherExitCode: 0,
    launcherSignalCode: null,
    ownedProcesses: diagnosticOwnedProcesses,
    launcherIdentity: diagnosticLauncherIdentity,
    snapshotFailure: null,
    waitMs: 1,
    forcedTerminations: [],
    terminationPolicy: 'graceful-close-only; fail closed instead of PID-only tree termination',
    quitFailure: null,
    closeFailure: null,
    exitState: {
      owned: diagnosticOwnedExitRows,
      launcher: diagnosticLauncherExitRows,
      sameBirth: [],
      differentBirth: [],
      gone: [...diagnosticOwnedExitRows, ...diagnosticLauncherExitRows],
      unproven: [],
      rawLauncherUnproven: false,
      allOriginalProcessesAbsent: true,
    },
    identityInspectionFailure: null,
    pidReuseObserved: false,
  }
  const diagnosticCleanupReport = {
    launch: { isolatedUserData: true },
    runtime: {
      launcherPid: 99,
      launcherCreationTime: 9,
      mainPid: 21,
      mainCreationTime: 31,
    },
    runtimeMainIdentity: {
      allPassed: true,
      browser: { pid: 21, creationTime: 31 },
      browserOs: { pid: 21, creationTime: 31 },
      launcher: diagnosticLauncherIdentity,
    },
    cleanup: {
      allPassed: true,
      electron: diagnosticElectronCleanup,
      electronAttempts: [structuredClone(diagnosticElectronCleanup)],
      userDataRemoved: true,
    },
  }
  assertPostV62Case(
    diagnosticCleanupIsProven(diagnosticCleanupReport),
    'deep diagnostic cleanup authorization self-test failed'
  )
  const variableProcessCountCleanup = structuredClone(diagnosticCleanupReport)
  variableProcessCountCleanup.cleanup.electron.ownedProcesses.pop()
  variableProcessCountCleanup.cleanup.electron.exitState.owned.pop()
  variableProcessCountCleanup.cleanup.electron.exitState.gone.splice(-2, 1)
  variableProcessCountCleanup.cleanup.electronAttempts = [
    structuredClone(variableProcessCountCleanup.cleanup.electron),
  ]
  assertPostV62Case(
    diagnosticCleanupIsProven(variableProcessCountCleanup),
    'variable Electron process-count cleanup authorization self-test failed'
  )
  const pidReuseCleanup = structuredClone(diagnosticCleanupReport)
  const reusedExpected = pidReuseCleanup.cleanup.electron.exitState.owned[1].expected
  const reusedRow = classifyExpectedProcessIdentity(reusedExpected, {
    pid: reusedExpected.pid,
    status: 'observed',
    creationTime: reusedExpected.creationTime + PROCESS_BIRTH_TOLERANCE_MS + 1,
    error: null,
  }, true)
  pidReuseCleanup.cleanup.electron.exitState.owned[1] = reusedRow
  pidReuseCleanup.cleanup.electron.exitState.gone.splice(1, 1)
  pidReuseCleanup.cleanup.electron.exitState.differentBirth = [reusedRow]
  pidReuseCleanup.cleanup.electron.pidReuseObserved = true
  pidReuseCleanup.cleanup.electronAttempts = [structuredClone(pidReuseCleanup.cleanup.electron)]
  assertPostV62Case(
    diagnosticCleanupIsProven(pidReuseCleanup),
    'PID-reuse cleanup authorization self-test failed'
  )
  const diagnosticRunnerFixture = { schemaVersion: SCHEMA_VERSION, size: 1, sha256: 'a'.repeat(64) }
  const diagnosticGitFixture = { root: 'D:/fixture', branch: '', head: 'fixture-head', scopedDirty: [] }
  const diagnosticSourceIntegrityReport = {
    runner: diagnosticRunnerFixture,
    git: diagnosticGitFixture,
    source: {
      fileCount: 1,
      manifestSha256: 'source-hash',
      verifiedAfterManifestSha256: 'source-hash',
      verifiedBeforeReportManifestSha256: 'source-hash',
    },
    build: {
      fileCount: 1,
      manifestSha256: 'build-hash',
      verifiedAfterManifestSha256: 'build-hash',
      verifiedBeforeReportManifestSha256: 'build-hash',
    },
    sourceIntegrity: {
      verified: true,
      observedAfterRunner: structuredClone(diagnosticRunnerFixture),
      observedAfterGit: structuredClone(diagnosticGitFixture),
      runnerStable: true,
      sourceStable: true,
      buildStable: true,
      gitStable: true,
      observedBeforeReportRunner: structuredClone(diagnosticRunnerFixture),
      observedBeforeReportGit: structuredClone(diagnosticGitFixture),
      beforeReportRunnerStable: true,
      beforeReportSourceStable: true,
      beforeReportBuildStable: true,
      beforeReportGitStable: true,
      allPassed: true,
    },
  }
  assertPostV62Case(
    diagnosticSourceIntegrityIsProven(diagnosticSourceIntegrityReport, diagnosticRunnerFixture),
    'deep diagnostic source-integrity authorization self-test failed'
  )
  const staleBeforeReportSource = structuredClone(diagnosticSourceIntegrityReport)
  staleBeforeReportSource.source.verifiedBeforeReportManifestSha256 = 'stale-source-hash'
  assertPostV62Case(
    !diagnosticSourceIntegrityIsProven(staleBeforeReportSource, diagnosticRunnerFixture),
    'stale before-report source-integrity fail-closed self-test failed'
  )
  const staleObservedRunner = structuredClone(diagnosticSourceIntegrityReport)
  staleObservedRunner.sourceIntegrity.observedAfterRunner.sha256 = 'stale-runner-hash'
  assertPostV62Case(
    !diagnosticSourceIntegrityIsProven(staleObservedRunner, diagnosticRunnerFixture),
    'observed runner-integrity mismatch fail-closed self-test failed'
  )
  const staleObservedGit = structuredClone(diagnosticSourceIntegrityReport)
  staleObservedGit.sourceIntegrity.observedBeforeReportGit.head = 'stale-git-head'
  assertPostV62Case(
    !diagnosticSourceIntegrityIsProven(staleObservedGit, diagnosticRunnerFixture),
    'observed git-integrity mismatch fail-closed self-test failed'
  )
  const diagnosticCleanupMutations = [
    report => { report.launch.isolatedUserData = false },
    report => { report.cleanup.electronAttempts.push(structuredClone(report.cleanup.electron)) },
    report => {
      report.cleanup.electron.forcedTerminations.push({ pid: 21 })
      report.cleanup.electronAttempts[0].forcedTerminations.push({ pid: 21 })
    },
    report => { report.cleanup.userDataRemoved = false },
    report => {
      const row = structuredClone(report.cleanup.electron.exitState.gone[0])
      report.cleanup.electron.exitState.sameBirth.push(row)
      report.cleanup.electronAttempts[0].exitState.sameBirth.push(structuredClone(row))
    },
    report => {
      report.cleanup.electron.ownedProcesses[0].creationTime += 1
      report.cleanup.electronAttempts[0].ownedProcesses[0].creationTime += 1
    },
    report => {
      report.cleanup.electron.ownedProcesses[1].type = null
      report.cleanup.electronAttempts[0].ownedProcesses[1].type = null
      report.cleanup.electron.exitState.owned[1].expected.type = null
      report.cleanup.electronAttempts[0].exitState.owned[1].expected.type = null
      report.cleanup.electron.exitState.gone[1].expected.type = null
      report.cleanup.electronAttempts[0].exitState.gone[1].expected.type = null
    },
  ]
  for (const mutate of diagnosticCleanupMutations) {
    const malformed = structuredClone(diagnosticCleanupReport)
    mutate(malformed)
    assertPostV62Case(
      !diagnosticCleanupIsProven(malformed),
      'malformed diagnostic cleanup fail-closed self-test failed'
    )
  }
  const currentProcessIdentity = queryWindowsProcessIdentities([process.pid])
    .find(row => row.pid === process.pid)
  if (!currentProcessIdentity
    || !processBirthMatches(currentProcessIdentity, currentProcessIdentity)
    || processBirthMatches(currentProcessIdentity, {
      ...currentProcessIdentity,
      creationTime: currentProcessIdentity.creationTime + PROCESS_BIRTH_TOLERANCE_MS + 1,
    })) {
    throw new Error('Windows process birth identity self-test failed')
  }
  const expectedProcessIdentity = { pid: 7, creationTime: 10 }
  const sameBirthState = classifyExpectedProcessIdentity(
    expectedProcessIdentity,
    { pid: 7, status: 'observed', creationTime: 10, error: null },
    true
  )
  const differentBirthState = classifyExpectedProcessIdentity(
    expectedProcessIdentity,
    { pid: 7, status: 'observed', creationTime: 20, error: null },
    true
  )
  const goneState = classifyExpectedProcessIdentity(
    expectedProcessIdentity,
    { pid: 7, status: 'gone', creationTime: null, error: null },
    false
  )
  const unprovenState = classifyExpectedProcessIdentity(
    expectedProcessIdentity,
    { pid: 7, status: 'gone', creationTime: null, error: null },
    true
  )
  if (sameBirthState.status !== 'same-birth'
    || differentBirthState.status !== 'different-birth'
    || goneState.status !== 'gone'
    || unprovenState.status !== 'unproven') {
    throw new Error('four-state process identity classification self-test failed')
  }
  const normalizedProcessStates = normalizeWindowsProcessStateRows([7, 8], JSON.stringify([
    { pid: 7, status: 'observed', creationTime: 10, error: null },
    { pid: 8, status: 'gone', creationTime: null, error: null },
  ]))
  let rejectedMissingProcessState = false
  let rejectedDuplicateProcessState = false
  let rejectedProcessStateStderr = false
  try {
    normalizeWindowsProcessStateRows([7, 8], JSON.stringify(normalizedProcessStates.slice(0, 1)))
  } catch {
    rejectedMissingProcessState = true
  }
  try {
    normalizeWindowsProcessStateRows([7, 8], JSON.stringify([normalizedProcessStates[0], normalizedProcessStates[0]]))
  } catch {
    rejectedDuplicateProcessState = true
  }
  try {
    normalizeWindowsProcessStateRows([7, 8], JSON.stringify(normalizedProcessStates), 'unexpected stderr')
  } catch {
    rejectedProcessStateStderr = true
  }
  if (normalizedProcessStates.length !== 2 || !rejectedMissingProcessState
    || !rejectedDuplicateProcessState || !rejectedProcessStateStderr) {
    throw new Error('strict Windows process state coverage self-test failed')
  }
  const timelineSample = at => ({
    at,
    processCount: roleMetrics.processCount,
    rendererPids: roleMetrics.rendererPids,
    rows: roleMetrics.rows,
    windows: roleMetrics.windows,
    ownershipAmbiguities: roleMetrics.ownershipAmbiguities,
    totalRawWorkingSetSizeKiB: roleMetrics.totalRawWorkingSetSizeKiB,
    totalRssMiB: roleMetrics.totalRssMiB,
    totalRawPrivateBytesKiB: roleMetrics.totalRawPrivateBytesKiB,
    totalPrivateMiB: roleMetrics.totalPrivateMiB,
    windowCount: roleMetrics.windows.length,
  })
  const stableTimeline = [timelineSample(0), timelineSample(1_000), timelineSample(2_000)]
  const stableTimelineEvidence = summarizeMemoryTimeline(stableTimeline, { expectedSampleCount: 3 })
  if (!stableTimelineEvidence.allPassed
    || stableTimelineEvidence.curves.byPid.length !== 3
    || stableTimelineEvidence.curves.byRole.length !== 3
    || stableTimelineEvidence.curves.total[0]?.privateMiB !== roleMetrics.totalPrivateMiB) {
    throw new Error('stable raw memory/topology timeline self-test failed')
  }
  const incompletePrivateTimeline = stableTimeline.map(sample => ({
    ...sample,
    rows: sample.rows.map(row => ({ ...row })),
  }))
  incompletePrivateTimeline[1].rows[0].rawPrivateBytesKiB = null
  incompletePrivateTimeline[1].rows[0].privateMiB = null
  if (summarizeMemoryTimeline(incompletePrivateTimeline, { expectedSampleCount: 3 }).allPassed) {
    throw new Error('missing private-bytes evidence fail-closed self-test failed')
  }
  const churnedTimeline = stableTimeline.map(sample => ({ ...sample }))
  churnedTimeline[1] = {
    ...churnedTimeline[1],
    rendererPids: [2, 4],
    rows: churnedTimeline[1].rows.map(row => row.pid === 3 ? { ...row, pid: 4 } : row),
  }
  if (summarizeMemoryTimeline(churnedTimeline, { expectedSampleCount: 3 }).allPassed) {
    throw new Error('process/renderer churn fail-closed self-test failed')
  }
  const reusedPidTimeline = stableTimeline.map(sample => ({ ...sample, rows: sample.rows.map(row => ({ ...row })) }))
  reusedPidTimeline[1].rows[1].creationTime = 21
  if (summarizeMemoryTimeline(reusedPidTimeline, { expectedSampleCount: 3 }).allPassed) {
    throw new Error('PID reuse birth-identity fail-closed self-test failed')
  }
  const transientGpuRow = {
    pid: 4,
    type: 'GPU',
    role: 'gpu',
    creationTime: 40,
    name: null,
    serviceName: null,
    rawWorkingSetSizeKiB: 512,
    rssMiB: 0.5,
    rawPrivateBytesKiB: 768,
    privateMiB: 0.75,
  }
  const transientAuxiliaryTimeline = stableTimeline.map(sample => ({
    ...sample,
    rows: sample.rows.map(row => ({ ...row })),
  }))
  transientAuxiliaryTimeline[1].rows.push(transientGpuRow)
  transientAuxiliaryTimeline[1].processCount += 1
  transientAuxiliaryTimeline[1].totalRawWorkingSetSizeKiB += transientGpuRow.rawWorkingSetSizeKiB
  transientAuxiliaryTimeline[1].totalRssMiB += transientGpuRow.rssMiB
  transientAuxiliaryTimeline[1].totalRawPrivateBytesKiB += transientGpuRow.rawPrivateBytesKiB
  transientAuxiliaryTimeline[1].totalPrivateMiB += transientGpuRow.privateMiB
  const transientAuxiliaryEvidence = summarizeMemoryTimeline(transientAuxiliaryTimeline, { expectedSampleCount: 3 })
  if (!transientAuxiliaryEvidence.allPassed || transientAuxiliaryEvidence.observed.processSetSignatureCount !== 2) {
    throw new Error('transient auxiliary process accounting self-test failed')
  }
  const persistentAuxiliaryTimeline = transientAuxiliaryTimeline.map(sample => ({
    ...sample,
    rows: sample.rows.map(row => ({ ...row })),
  }))
  persistentAuxiliaryTimeline[2].rows.push(transientGpuRow)
  persistentAuxiliaryTimeline[2].processCount += 1
  persistentAuxiliaryTimeline[2].totalRawWorkingSetSizeKiB += transientGpuRow.rawWorkingSetSizeKiB
  persistentAuxiliaryTimeline[2].totalRssMiB += transientGpuRow.rssMiB
  persistentAuxiliaryTimeline[2].totalRawPrivateBytesKiB += transientGpuRow.rawPrivateBytesKiB
  persistentAuxiliaryTimeline[2].totalPrivateMiB += transientGpuRow.privateMiB
  if (summarizeMemoryTimeline(persistentAuxiliaryTimeline, { expectedSampleCount: 3 }).allPassed) {
    throw new Error('persistent auxiliary process fail-closed self-test failed')
  }
  const controlledGapTimeline = [
    stableTimeline[0],
    {
      ...stableTimeline[1],
      windows: stableTimeline[1].windows.filter(windowRecord => windowRecord.role !== 'independent:codex'),
      windowCount: stableTimeline[1].windowCount - 1,
    },
    stableTimeline[2],
  ]
  if (!summarizeMemoryTimeline(controlledGapTimeline, {
    expectedSampleCount: 3,
    requireTopologyStable: false,
    requireWindowIdentityStable: false,
  }).allPassed) throw new Error('controlled topology transition memory self-test failed')
  const topologyRecycle = [{
    tool: 'codex',
    startedAt: 900,
    finishedAt: 1_100,
    closedWindowId: 'old-codex',
    reopenedWindowId: 'new-codex',
    reopenedTitle: 'recycle-codex',
  }]
  if (!summarizeSoakTopology(
    { app: roleMetrics, windows: roleMetrics.windows },
    [stableTimeline[0]],
    controlledGapTimeline,
    topologyRecycle
  ).allPassed) throw new Error('controlled independent-window recycle topology self-test failed')
  const unregisteredGap = summarizeSoakTopology(
    { app: roleMetrics, windows: roleMetrics.windows },
    [stableTimeline[0]],
    controlledGapTimeline,
    [{ ...topologyRecycle[0], startedAt: 1_100, finishedAt: 1_200 }]
  )
  if (unregisteredGap.allPassed || unregisteredGap.invalidSamples.length !== 1) {
    throw new Error('unregistered topology gap fail-closed self-test failed')
  }
  const codexWindow = stableTimeline[1].windows.find(windowRecord => windowRecord.role === 'independent:codex')
  const bootstrapTimeline = [
    stableTimeline[0],
    {
      ...stableTimeline[1],
      windows: stableTimeline[1].windows.map(windowRecord => windowRecord === codexWindow
        ? {
            ...windowRecord,
            id: 99,
            title: 'recycle-codex',
            url: '',
            visible: false,
            minimized: false,
            destroyed: false,
            role: 'unresolved-window',
          }
        : windowRecord),
    },
    stableTimeline[2],
  ]
  const nativeBootstrap = summarizeSoakTopology(
    { app: roleMetrics, windows: roleMetrics.windows },
    [stableTimeline[0]],
    bootstrapTimeline,
    topologyRecycle
  )
  if (!nativeBootstrap.allPassed || nativeBootstrap.controlledBootstrapSamples.length !== 1) {
    throw new Error('registered native BrowserWindow bootstrap topology self-test failed')
  }
  for (const invalidWindow of [
    { visible: true },
    { title: 'wrong-recycle-window' },
    { url: 'about:blank' },
  ]) {
    const invalidBootstrapTimeline = bootstrapTimeline.map((sample, sampleIndex) => sampleIndex !== 1
      ? sample
      : {
          ...sample,
          windows: sample.windows.map(windowRecord => windowRecord.role === 'unresolved-window'
            ? { ...windowRecord, ...invalidWindow }
            : windowRecord),
        })
    if (summarizeSoakTopology(
      { app: roleMetrics, windows: roleMetrics.windows },
      [stableTimeline[0]],
      invalidBootstrapTimeline,
      topologyRecycle
    ).allPassed) throw new Error('invalid native BrowserWindow bootstrap fail-closed self-test failed')
  }
  if (!stableDomIdentity([7, 7, 7]) || stableDomIdentity([7, 8]) || stableDomIdentity([null, null])) {
    throw new Error('DOM identity stability self-test failed')
  }
  const slope = summarizeRssSlope([
    { at: 0, totalRssMiB: 100 },
    { at: 60_000, totalRssMiB: 101 },
    { at: 120_000, totalRssMiB: 102 },
  ])
  if (slope.slopeMiBPerMin !== 1 || slope.ci95UpperMiBPerMin !== 1) throw new Error('RSS slope self-test failed')
  const privateSlope = summarizeRssSlope([
    { at: 0, totalPrivateMiB: 200 },
    { at: 60_000, totalPrivateMiB: 202 },
    { at: 120_000, totalPrivateMiB: 204 },
  ], 'totalPrivateMiB')
  if (privateSlope.slopeMiBPerMin !== 2 || privateSlope.ci95UpperMiBPerMin !== 2) {
    throw new Error('private-bytes slope self-test failed')
  }
  if (!discreteActionBudget(100, 114) || discreteActionBudget(100, 114.001)) throw new Error('discrete budget self-test failed')
  if (!systemMetricsRelativeBudget(100, 114) || systemMetricsRelativeBudget(100, 114.001)) {
    throw new Error('system metrics relative budget self-test failed')
  }
  const systemMetricsBaselineRuns = [15, 16, 17, 18, 19]
  const systemMetricsJitteredCandidateRuns = [14, 22, 12, 26, 16]
  if (!systemMetricsRelativeMedianBudget(systemMetricsBaselineRuns, systemMetricsJitteredCandidateRuns)
    || systemMetricsRelativeMedianBudget(systemMetricsBaselineRuns, [22, 23, 24, 25, 26])) {
    throw new Error('system metrics median-of-five relative budget self-test failed')
  }
  if (!systemMetricsHardLimitPassed([...systemMetricsJitteredCandidateRuns, SYSTEM_METRICS_MAX_P95_MS])
    || systemMetricsHardLimitPassed([...systemMetricsJitteredCandidateRuns, SYSTEM_METRICS_MAX_P95_MS + 1])) {
    throw new Error('system metrics per-run hard limit self-test failed')
  }
  if (phaseSampleLatenessIsFatal('baseline', 3_000)
    || !phaseSampleLatenessIsFatal('changed', SAMPLE_LATE_HARD_LIMIT_MS + 1)
    || phaseSampleLatenessIsFatal('changed', SAMPLE_LATE_HARD_LIMIT_MS)) {
    throw new Error('phase-scoped sampling lateness self-test failed')
  }
  const baselineCadenceEvidence = {
    warmup: {
      cadence: { shapePassed: true },
      checks: [
        { id: 'samples:monotonic-fixed-deadlines', passed: false },
        { id: 'samples:count', passed: true },
      ],
    },
    steady: {
      cadence: { shapePassed: true },
      checks: [
        { id: 'samples:monotonic-fixed-deadlines', passed: false },
        { id: 'samples:count', passed: true },
      ],
    },
    combined: { allPassed: true },
    allPassed: false,
  }
  if (memoryEvidenceIsAdmissible('baseline', baselineCadenceEvidence)
    || memoryEvidenceIsAdmissible('changed', baselineCadenceEvidence)) {
    throw new Error('phase-scoped memory evidence admission self-test failed')
  }
  if (DEFAULT_INDEPENDENT_WINDOWS > INDEPENDENT_WINDOW_TOOLS.length) throw new Error('independent monitor workload self-test failed')
  if (DEFAULT_RSS_WARMUP_SAMPLE_COUNT !== 600 || DEFAULT_SAMPLE_COUNT !== 300 || DEFAULT_SAMPLE_INTERVAL_MS !== 1_000) {
    throw new Error('fixed 600+300 RSS confirmation window self-test failed')
  }
  if (MEMORY_SAMPLER_MODE !== 'main-process-batched-compact-v9-renderer-birth-proof'
    || MEMORY_SAMPLER_TRANSPORT_MODE !== 'acknowledged-idempotent-drain-v6-renderer-birth-proof'
    || RUNNER_HEARTBEAT_MODE !== 'runner-fixed-deadline-v1'
    || MAIN_PROCESS_GC_ENTRY_LIMIT !== 4_096
    || MEMORY_SAMPLER_DRAIN_INTERVAL_MS !== 15_000
    || MEMORY_SAMPLER_USED_TOKEN_LIMIT !== 8
    || fixedWorkloadContract().memorySamplerMode !== MEMORY_SAMPLER_MODE
    || fixedWorkloadContract().memorySamplerTransportMode !== MEMORY_SAMPLER_TRANSPORT_MODE
    || fixedWorkloadContract().runnerHeartbeatMode !== RUNNER_HEARTBEAT_MODE
    || fixedWorkloadContract().mainProcessGcEntryLimit !== MAIN_PROCESS_GC_ENTRY_LIMIT
    || fixedWorkloadContract().memorySamplerDrainIntervalMs !== MEMORY_SAMPLER_DRAIN_INTERVAL_MS
    || fixedWorkloadContract().memorySamplerUsedTokenLimit !== MEMORY_SAMPLER_USED_TOKEN_LIMIT) {
    throw new Error('acknowledged low-perturbation memory sampler contract self-test failed')
  }
  const lateFailureAudit = failedMemorySamplerAudit({
    label: 'self-test',
    sampleCount: 2,
    sampleIntervalMs: 1_000,
    transportRoundTrips: 2,
    maxTransportRoundTrips: 4,
    allowControlledTopologyTransitions: false,
    rawSamples: [{
      sampledAt: 1,
      schedule: {
        index: 0,
        scheduledOffsetMs: 1_000,
        startedOffsetMs: 1_000,
        latenessMs: 0,
        captureDurationMs: 1,
      },
    }],
    failure: 'E_BENCH_SAMPLE_LATE:self-test-1 was 501ms late',
    failureContext: { index: 1, latenessMs: 501 },
    runnerHeartbeat: { mode: RUNNER_HEARTBEAT_MODE },
    gcObservation: { supported: true },
    attribution: { classification: 'electron-main-only-observed' },
  })
  if (lateFailureAudit.allPassed
    || lateFailureAudit.expectedSampleCount !== 2
    || lateFailureAudit.sampleCount !== 1
    || lateFailureAudit.transportMode !== MEMORY_SAMPLER_TRANSPORT_MODE
    || lateFailureAudit.failureContext.index !== 1
    || lateFailureAudit.recentSchedules.length !== 1
    || lateFailureAudit.partialCadence?.shapePassed !== true
    || lateFailureAudit.runnerHeartbeat?.mode !== RUNNER_HEARTBEAT_MODE
    || lateFailureAudit.gcObservation?.supported !== true
    || lateFailureAudit.attribution?.classification !== 'electron-main-only-observed') {
    throw new Error('failed memory sampler attribution retention self-test failed')
  }
  const attributionFailure = { sampledAt: 2_000, latenessMs: 600 }
  const punctualHeartbeat = {
    sampleIntervalMs: 1_000,
    samples: [{ sampledAt: 2_000, schedule: { latenessMs: 5 } }],
  }
  const emptyGc = { entries: [] }
  const mainOnlyAttribution = summarizeSamplerStallAttribution(attributionFailure, emptyGc, punctualHeartbeat)
  const gcAttribution = summarizeSamplerStallAttribution(attributionFailure, {
    entries: [{ startedAt: 1_400, finishedAt: 2_000, durationMs: 600 }],
  }, punctualHeartbeat)
  const hostAttribution = summarizeSamplerStallAttribution(attributionFailure, emptyGc, {
    sampleIntervalMs: 1_000,
    samples: [{ sampledAt: 2_000, schedule: { latenessMs: 700 } }],
  })
  if (mainOnlyAttribution.classification !== 'electron-main-only-observed'
    || gcAttribution.classification !== 'electron-main-gc-correlated'
    || hostAttribution.classification !== 'cross-process-or-host-correlated') {
    throw new Error('sampler stall attribution classification self-test failed')
  }
  const samplerSource = startBatchedMemorySampler.toString()
  if (!samplerSource.includes('title: browserWindow.getTitle()')
    || !samplerSource.includes("process.getBuiltinModule?.('node:perf_hooks')")
    || !samplerSource.includes('state.gcObserver.disconnect()')) {
    throw new Error('native window and bounded main-process GC observation self-test failed')
  }
  const finalizationSource = finalizeBatchedMemorySampler.toString()
  const responseLossHarnessSource = startFinalizationResponseLossHarness.toString()
  const responseLossSettlementSource = observeFinalizationResponseLossHarnessSettlement.toString()
  assertPostV62Case(
    samplerSource.includes('state.commitFinalization = metadata =>')
      && finalizationSource.includes('state.commitFinalization({')
      && responseLossHarnessSource.includes('state.commitFinalization({')
      && responseLossHarnessSource.includes('const handler = async (event, payload) =>')
      && responseLossHarnessSource.includes("browserWindow.once('closed', onWindowClosed)")
      && responseLossHarnessSource.includes("sender.once('destroyed', onSenderDestroyed)")
      && responseLossHarnessSource.includes('setImmediate(() => {')
      && responseLossHarnessSource.includes("addEvent('window-destroy-scheduled')")
      && responseLossHarnessSource.includes("addEvent('window-destroy-dispatched')")
      && responseLossHarnessSource.includes('await Promise.race([')
      && responseLossHarnessSource.includes('record.rendererDestructionObservedBeforeHandlerReturn =')
      && responseLossHarnessSource.includes('record.handlerSettled = true')
      && responseLossSettlementSource.includes('await entry.handlerSettlement')
      && !responseLossHarnessSource.includes('windowDestroyed' + 'Synchronously')
      && !responseLossHarnessSource.includes('renderer was not destroyed ' + 'synchronously')
      && !finalizationSource.includes('injectResponseLossAfterCommit')
      && !finalizationSource.includes('response intentionally lost'),
    'shared finalization transaction and native lifecycle response-loss source self-test failed'
  )
  const samplerRegistryKey = '__devhubR9BatchedMemorySamplers'
  const finalizedSamplerRegistryKey = '__devhubR9FinalizedMemorySamplers'
  const usedSamplerTokenRegistryKey = '__devhubR9UsedMemorySamplerTokens'
  const responseLossHarnessRegistryKey = '__devhubR9FinalizationResponseLossHarnesses'
  const hadSamplerRegistry = Object.prototype.hasOwnProperty.call(globalThis, samplerRegistryKey)
  const hadFinalizedSamplerRegistry = Object.prototype.hasOwnProperty.call(globalThis, finalizedSamplerRegistryKey)
  const hadUsedSamplerTokenRegistry = Object.prototype.hasOwnProperty.call(globalThis, usedSamplerTokenRegistryKey)
  const hadResponseLossHarnessRegistry = Object.prototype.hasOwnProperty.call(globalThis, responseLossHarnessRegistryKey)
  const previousSamplerRegistry = globalThis[samplerRegistryKey]
  const previousFinalizedSamplerRegistry = globalThis[finalizedSamplerRegistryKey]
  const previousUsedSamplerTokenRegistry = globalThis[usedSamplerTokenRegistryKey]
  const previousResponseLossHarnessRegistry = globalThis[responseLossHarnessRegistryKey]
  const finalizedSamplerRegistry = new Map()
  const usedSamplerTokens = new Set()
  const responseLossHarnessRegistry = new Map()
  let receiptObservedBeforeActiveDelete = false
  const samplerRegistry = new class extends Map {
    delete(token) {
      if (token === 'self-test') receiptObservedBeforeActiveDelete = finalizedSamplerRegistry.has(token)
      return super.delete(token)
    }
  }()
  globalThis[samplerRegistryKey] = samplerRegistry
  globalThis[finalizedSamplerRegistryKey] = finalizedSamplerRegistry
  globalThis[usedSamplerTokenRegistryKey] = usedSamplerTokens
  globalThis[responseLossHarnessRegistryKey] = responseLossHarnessRegistry
  try {
    const samplerRuntime = {
      app: { getAppMetrics: () => [] },
      BrowserWindow: { getAllWindows: () => [] },
    }
    const prepareSamplerState = (token, overrides) => {
      startBatchedMemorySampler(samplerRuntime, {
        token,
        label: token,
        mode: MEMORY_SAMPLER_MODE,
        transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
        sampleCount: 2,
        sampleIntervalMs: 10_000,
        fatalLatenessMs: null,
        gcEntryLimit: 4,
        usedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
      })
      const state = samplerRegistry.get(token)
      clearTimeout(state.timer)
      state.timer = null
      state.gcObserver?.disconnect()
      state.gcObserver = null
      Object.assign(state, overrides)
      return state
    }
    const samplerState = prepareSamplerState('self-test', {
      done: false,
      gcEntries: [{ durationMs: 1 }],
      gcTimeOrigin: 1,
      index: 1,
      samples: [{ sampledAt: 1, schedule: { index: 0 } }],
    })
    const firstBatch = structuredClone(drainBatchedMemorySampler(null, {
      token: 'self-test',
      acknowledgedSequence: 0,
    }))
    let rejectedFutureAcknowledgement = false
    try {
      drainBatchedMemorySampler(null, { token: 'self-test', acknowledgedSequence: 2 })
    } catch {
      rejectedFutureAcknowledgement = true
    }
    const replayedFirstBatch = structuredClone(drainBatchedMemorySampler(null, {
      token: 'self-test',
      acknowledgedSequence: 0,
    }))
    samplerState.samples.push({ sampledAt: 2, schedule: { index: 1 } })
    samplerState.gcEntries.push({ durationMs: 2 })
    samplerState.index = 2
    samplerState.done = true
    const finalBatch = structuredClone(drainBatchedMemorySampler(null, {
      token: 'self-test',
      acknowledgedSequence: 1,
    }))
    const replayedFinalBatch = structuredClone(drainBatchedMemorySampler(null, {
      token: 'self-test',
      acknowledgedSequence: 1,
    }))
    const finalized = finalizeBatchedMemorySampler(null, {
      token: 'self-test',
      acknowledgedSequence: 2,
    })
    let rejectedUnknownFinalization = false
    try {
      finalizeBatchedMemorySampler(null, { token: 'unknown', acknowledgedSequence: 2 })
    } catch {
      rejectedUnknownFinalization = true
    }
    let rejectedWrongFinalizedAcknowledgement = false
    try {
      finalizeBatchedMemorySampler(null, { token: 'self-test', acknowledgedSequence: 3 })
    } catch {
      rejectedWrongFinalizedAcknowledgement = true
    }
    let rejectedUnknownRelease = false
    try {
      releaseBatchedMemorySamplerFinalization(null, { token: 'unknown', acknowledgedSequence: 2 })
    } catch {
      rejectedUnknownRelease = true
    }
    let rejectedWrongReleaseAcknowledgement = false
    try {
      releaseBatchedMemorySamplerFinalization(null, { token: 'self-test', acknowledgedSequence: 3 })
    } catch {
      rejectedWrongReleaseAcknowledgement = true
    }
    let rejectedInvalidReleaseToken = false
    try {
      releaseBatchedMemorySamplerFinalization(null, { token: ' ', acknowledgedSequence: 2 })
    } catch {
      rejectedInvalidReleaseToken = true
    }
    const normalRelease = releaseBatchedMemorySamplerFinalization(null, {
      token: 'self-test',
      acknowledgedSequence: 2,
    })
    let rejectedConsumedRelease = false
    try {
      releaseBatchedMemorySamplerFinalization(null, { token: 'self-test', acknowledgedSequence: 2 })
    } catch {
      rejectedConsumedRelease = true
    }
    const replayToken = 'self-test-replay'
    const replayState = prepareSamplerState(replayToken, {
      done: true,
      lastAcknowledgedBatchSequence: 1,
      pendingBatch: { sequence: 2 },
    })
    replayState.commitFinalization({
      acknowledgedSequence: 2,
      responseLossInjected: false,
      responseLossTransport: null,
      responseLossHarnessToken: null,
    })
    const finalizedReplay = finalizeBatchedMemorySampler(null, {
      token: replayToken,
      acknowledgedSequence: 2,
    })
    const replayRelease = releaseBatchedMemorySamplerFinalization(null, {
      token: replayToken,
      acknowledgedSequence: 2,
    })
    finalizedSamplerRegistry.set('stale-self-test', {
      token: 'stale-self-test',
      acknowledgedSequence: 1,
      responseLossInjected: false,
      responseLossTransport: null,
      responseLossHarnessToken: null,
    })
    let rejectedStaleReceiptStart = false
    try {
      startBatchedMemorySampler({}, {
        token: 'new-self-test',
        gcEntryLimit: 1,
        usedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
      })
    } catch (error) {
      rejectedStaleReceiptStart = /E_BENCH_MEMORY_SAMPLER_STALE_FINALIZATION_RECEIPT/u.test(errorRecord(error).message)
    }
    const stoppedFinalizedReceipt = stopBatchedMemorySampler(null, 'stale-self-test')
    if (!rejectedFutureAcknowledgement
      || firstBatch.sequence !== 1
      || firstBatch.deliveryAttempt !== 1
      || replayedFirstBatch.sequence !== 1
      || replayedFirstBatch.deliveryAttempt !== 2
      || JSON.stringify(replayedFirstBatch.samples) !== JSON.stringify(firstBatch.samples)
      || JSON.stringify(replayedFirstBatch.gcObservation) !== JSON.stringify(firstBatch.gcObservation)
      || finalBatch.sequence !== 2
      || finalBatch.deliveryAttempt !== 1
      || finalBatch.done !== true
      || finalBatch.capturedSampleCount !== 2
      || replayedFinalBatch.sequence !== 2
      || replayedFinalBatch.deliveryAttempt !== 2
      || JSON.stringify(replayedFinalBatch.samples) !== JSON.stringify(finalBatch.samples)
      || JSON.stringify(replayedFinalBatch.gcObservation) !== JSON.stringify(finalBatch.gcObservation)
      || finalized.finalized !== true
      || finalized.alreadyAbsent !== false
      || finalized.acknowledgedSequence !== 2
      || !rejectedUnknownFinalization
      || !rejectedWrongFinalizedAcknowledgement
      || samplerRegistry.has('self-test')) {
      throw new Error('acknowledged sampler replay/finalization self-test failed')
    }
    assertPostV62Case(
      receiptObservedBeforeActiveDelete,
      'finalization receipt-before-active-delete self-test failed'
    )
    assertPostV62Case(
      rejectedUnknownRelease && rejectedWrongReleaseAcknowledgement && rejectedInvalidReleaseToken,
      'strict finalization release token/ack self-test failed'
    )
    assertPostV62Case(
      normalRelease.released === true
        && normalRelease.token === 'self-test'
        && normalRelease.acknowledgedSequence === 2
        && normalRelease.remainingReceiptCount === 0
        && rejectedConsumedRelease
        && !samplerRegistry.has('self-test')
        && !finalizedSamplerRegistry.has('self-test'),
      'first-delivery finalization release self-test failed'
    )
    assertPostV62Case(
      finalizedReplay.finalized === true
        && finalizedReplay.alreadyAbsent === true
        && finalizedReplay.responseLossInjected === false
        && finalizedReplay.responseLossTransport === null
        && finalizedReplay.responseLossHarnessToken === null
        && finalizedReplay.token === replayToken
        && finalizedReplay.acknowledgedSequence === 2
        && replayRelease.released === true
        && replayRelease.responseLossInjected === false
        && replayRelease.responseLossTransport === null
        && replayRelease.responseLossHarnessToken === null
        && replayRelease.remainingReceiptCount === 0
        && !samplerRegistry.has(replayToken)
        && !finalizedSamplerRegistry.has(replayToken),
      'idempotent replay finalization release self-test failed'
    )
    assertPostV62Case(
      rejectedStaleReceiptStart,
      'stale finalization registry fail-closed start self-test failed'
    )
    assertPostV62Case(
      stoppedFinalizedReceipt.stopped === false
        && stoppedFinalizedReceipt.alreadyFinalized === true
        && stoppedFinalizedReceipt.activeReleased === false
        && stoppedFinalizedReceipt.receiptMatched === true
        && stoppedFinalizedReceipt.receiptReleased === true
        && stoppedFinalizedReceipt.remainingActiveSamplerCount === 0
        && stoppedFinalizedReceipt.remainingReceiptCount === 0
        && finalizedSamplerRegistry.size === 0,
      'failure-stop finalization receipt release self-test failed'
    )
    const reusableToken = 'released-token-reuse-self-test'
    const samplerInput = {
      token: reusableToken,
      label: 'released-token-reuse-self-test',
      mode: MEMORY_SAMPLER_MODE,
      transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
      sampleCount: 1,
      sampleIntervalMs: 10_000,
      fatalLatenessMs: null,
      gcEntryLimit: 1,
      usedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
    }
    startBatchedMemorySampler(samplerRuntime, samplerInput)
    const stoppedReusableToken = stopBatchedMemorySampler(null, reusableToken)
    let rejectedReleasedTokenReuse = false
    try {
      startBatchedMemorySampler(samplerRuntime, samplerInput)
    } catch (error) {
      rejectedReleasedTokenReuse = /E_BENCH_MEMORY_SAMPLER_TOKEN_REUSE/u.test(errorRecord(error).message)
    }
    assertPostV62Case(
      stoppedReusableToken.stopped === true
        && stoppedReusableToken.activeReleased === true
        && stoppedReusableToken.remainingActiveSamplerCount === 0
        && usedSamplerTokens.has(reusableToken)
        && rejectedReleasedTokenReuse,
      'released sampler token tombstone self-test failed'
    )
    const retainedState = { cancel() {}, lastAcknowledgedBatchSequence: 0 }
    const deleteFalseRegistry = new class extends Map {
      delete() { return false }
    }([['delete-false-self-test', retainedState]])
    globalThis[samplerRegistryKey] = deleteFalseRegistry
    let rejectedActiveDeleteFailure = false
    try {
      stopBatchedMemorySampler(null, 'delete-false-self-test')
    } catch (error) {
      rejectedActiveDeleteFailure = /could not release active sampler state/u.test(errorRecord(error).message)
    }
    globalThis[samplerRegistryKey] = samplerRegistry
    assertPostV62Case(
      rejectedActiveDeleteFailure && deleteFalseRegistry.has('delete-false-self-test'),
      'active sampler delete-false residue self-test failed'
    )
    finalizedSamplerRegistry.set('mismatched-receipt-self-test', {
      token: 'different-token',
      acknowledgedSequence: 0,
      responseLossInjected: false,
      responseLossTransport: null,
      responseLossHarnessToken: null,
    })
    let rejectedMismatchedReceipt = false
    try {
      stopBatchedMemorySampler(null, 'mismatched-receipt-self-test')
    } catch (error) {
      rejectedMismatchedReceipt = /receipt does not match/u.test(errorRecord(error).message)
    }
    const mismatchedReceiptRetained = finalizedSamplerRegistry.has('mismatched-receipt-self-test')
    finalizedSamplerRegistry.delete('mismatched-receipt-self-test')
    assertPostV62Case(
      rejectedMismatchedReceipt && mismatchedReceiptRetained,
      'mismatched finalization receipt fail-closed self-test failed'
    )
    const runtimeMainIdentityFixture = {
      allPassed: true,
      browser: { pid: 7, creationTime: 11 },
    }
    const auditFixture = {
      label: 'self-test',
      acknowledgedBatchSequence: 2,
      finalization: { ...finalized, release: normalRelease },
    }
    assertPostV62Case(
      samplerFinalizationIsProven({
        runtimeMainIdentity: runtimeMainIdentityFixture,
        snapshotAttempts: [],
      }, auditFixture),
      'first-delivery sampler finalization proof self-test failed'
    )
    auditFixture.finalization = { ...finalizedReplay, release: replayRelease }
    const finalizationRecoveryAttempts = [
      {
        label: 'memory-sampler:self-test:finalize-2',
        attempt: 1,
        startedAt: '2026-08-13T00:00:00.000Z',
        finishedAt: '2026-08-13T00:00:00.001Z',
        status: 'retryable-context-reset',
        sameLiveMainProcess: true,
        expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
        error: { message: 'Execution context was destroyed, most likely because of a navigation' },
      },
      {
        label: 'memory-sampler:self-test:finalize-2',
        attempt: 2,
        startedAt: '2026-08-13T00:00:00.101Z',
        finishedAt: '2026-08-13T00:00:00.102Z',
        status: 'passed-after-context-reset',
        mainProcessIdentity: { pid: 7, creationTime: 11 },
      },
    ]
    const replayReportFixture = {
      runtimeMainIdentity: runtimeMainIdentityFixture,
      snapshotAttempts: finalizationRecoveryAttempts,
    }
    assertPostV62Case(
      !samplerFinalizationIsProven({
        runtimeMainIdentity: runtimeMainIdentityFixture,
        snapshotAttempts: [],
      }, auditFixture)
        && samplerFinalizationIsProven(replayReportFixture, auditFixture),
      'replayed sampler finalization provenance self-test failed'
    )
    assertPostV62Case(
      !samplerFinalizationIsProven({
        ...replayReportFixture,
        snapshotAttempts: [...finalizationRecoveryAttempts, finalizationRecoveryAttempts[1]],
      }, auditFixture),
      'duplicate replayed sampler finalization provenance self-test failed'
    )
    const nonSequentialFinalizationAttempts = structuredClone(finalizationRecoveryAttempts)
    nonSequentialFinalizationAttempts[1].startedAt = nonSequentialFinalizationAttempts[0].finishedAt
    assertPostV62Case(
      !samplerFinalizationIsProven({
        ...replayReportFixture,
        snapshotAttempts: nonSequentialFinalizationAttempts,
      }, auditFixture),
      'out-of-order replayed sampler finalization provenance self-test failed'
    )
    assertPostV62Case(
      !samplerFinalizationIsProven({
        ...replayReportFixture,
        runtimeMainIdentity: { allPassed: true, browser: { pid: 7, creationTime: 12 } },
      }, auditFixture),
      'wrong-main replayed sampler finalization provenance self-test failed'
    )
    const nonRetryableFinalizationAttempts = structuredClone(finalizationRecoveryAttempts)
    nonRetryableFinalizationAttempts[0].error.message = 'E_STALE:renderer changed'
    assertPostV62Case(
      !samplerFinalizationIsProven({
        ...replayReportFixture,
        snapshotAttempts: nonRetryableFinalizationAttempts,
      }, auditFixture),
      'non-retryable replayed sampler finalization provenance self-test failed'
    )
    const changedBirthFinalizationAttempts = structuredClone(finalizationRecoveryAttempts)
    changedBirthFinalizationAttempts[1].mainProcessIdentity.creationTime = 12
    assertPostV62Case(
      !samplerFinalizationIsProven({
        ...replayReportFixture,
        snapshotAttempts: changedBirthFinalizationAttempts,
      }, auditFixture),
      'changed-birth replayed sampler finalization provenance self-test failed'
    )
    const samplerAuditFixture = (
      label,
      sampleCount,
      sampleIntervalMs,
      allowControlledTopologyTransitions,
      transportRecoveryCount = 0,
      responseLossRequested = false
    ) => {
      const token = `${label}-token`
      const batchCount = 1
      return {
        allPassed: true,
        label,
        mode: MEMORY_SAMPLER_MODE,
        transportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
        sampleCount,
        expectedSampleCount: sampleCount,
        sampleIntervalMs,
        transportRoundTrips: batchCount + transportRecoveryCount + (responseLossRequested ? 5 : 3),
        maxTransportRoundTrips: memorySamplerMaxTransportRoundTrips(
          sampleCount,
          sampleIntervalMs,
          transportRecoveryCount,
          responseLossRequested
        ),
        transportRecoveryCount,
        batchCount,
        replayedBatchCount: 0,
        acknowledgedBatchSequence: batchCount,
        finalization: {
          finalized: true,
          alreadyAbsent: false,
          token,
          acknowledgedSequence: batchCount,
          responseLossInjected: false,
          responseLossTransport: null,
          responseLossHarnessToken: null,
          responseLossHarness: null,
          release: {
            released: true,
            token,
            acknowledgedSequence: batchCount,
            responseLossInjected: false,
            responseLossTransport: null,
            responseLossHarnessToken: null,
            responseLossHarness: null,
            remainingReceiptCount: 0,
          },
        },
        maxBufferedDurationMs: Math.min(
          MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
          sampleCount * sampleIntervalMs
        ),
        allowControlledTopologyTransitions,
        runnerHeartbeat: {
          mode: RUNNER_HEARTBEAT_MODE,
          label,
          complete: true,
          stopReason: 'main-sampler-completed',
          sampleCount,
          expectedSampleCount: sampleCount,
          sampleIntervalMs,
          cadence: { allPassed: true },
        },
        gcObservation: {
          supported: true,
          entryCount: 0,
          droppedEntryCount: 0,
          entries: [],
        },
        attribution: { classification: 'not-applicable' },
      }
    }
    const warmupRecoveryAttempts = structuredClone(finalizationRecoveryAttempts)
    for (const row of warmupRecoveryAttempts) {
      row.label = 'memory-sampler:independent-rss-warmup:drain-1'
    }
    const regularSamplerReport = {
      launch: {
        rssWarmupSampleCount: DEFAULT_RSS_WARMUP_SAMPLE_COUNT,
        sampleCount: DEFAULT_SAMPLE_COUNT,
        sampleIntervalMs: DEFAULT_SAMPLE_INTERVAL_MS,
        soakProtocol: null,
        memorySamplerMode: MEMORY_SAMPLER_MODE,
        memorySamplerTransportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
        runnerHeartbeatMode: RUNNER_HEARTBEAT_MODE,
        mainProcessGcEntryLimit: MAIN_PROCESS_GC_ENTRY_LIMIT,
        memorySamplerDrainIntervalMs: MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
        memorySamplerUsedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
      },
      runtimeMainIdentity: runtimeMainIdentityFixture,
      memorySamplerAuditsPassed: true,
      memorySamplerAudits: [
        samplerAuditFixture(
          'independent-rss-warmup',
          DEFAULT_RSS_WARMUP_SAMPLE_COUNT,
          DEFAULT_SAMPLE_INTERVAL_MS,
          false,
          1
        ),
        samplerAuditFixture(
          'independent-rss-steady',
          DEFAULT_SAMPLE_COUNT,
          DEFAULT_SAMPLE_INTERVAL_MS,
          false
        ),
      ],
      captureFailureAudits: [],
      memorySamplerCleanupAudits: [],
      snapshotAttempts: warmupRecoveryAttempts,
    }
    assertPostV62Case(
      regularMemorySamplerAuditsPass(regularSamplerReport),
      'regular memory sampler audit cross-binding self-test failed'
    )
    const oldAccountingReport = structuredClone(regularSamplerReport)
    oldAccountingReport.memorySamplerAudits[0].transportRoundTrips -= 1
    oldAccountingReport.memorySamplerAudits[0].maxTransportRoundTrips -= 1
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(oldAccountingReport),
      'finalization-release transport accounting self-test failed'
    )
    const swappedRecoveryReport = structuredClone(regularSamplerReport)
    swappedRecoveryReport.memorySamplerAudits[0].transportRecoveryCount = 0
    swappedRecoveryReport.memorySamplerAudits[0].transportRoundTrips -= 1
    swappedRecoveryReport.memorySamplerAudits[0].maxTransportRoundTrips -= 1
    swappedRecoveryReport.memorySamplerAudits[1].transportRecoveryCount = 1
    swappedRecoveryReport.memorySamplerAudits[1].transportRoundTrips += 1
    swappedRecoveryReport.memorySamplerAudits[1].maxTransportRoundTrips += 1
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(swappedRecoveryReport),
      'per-label transport recovery cross-binding self-test failed'
    )
    const inventedRecoveryOperationReport = structuredClone(regularSamplerReport)
    for (const row of inventedRecoveryOperationReport.snapshotAttempts) {
      row.label = 'memory-sampler:independent-rss-warmup:invented-1'
    }
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(inventedRecoveryOperationReport),
      'invented memory-transport recovery operation fail-closed self-test failed'
    )
    const outOfRangeDrainRecoveryReport = structuredClone(regularSamplerReport)
    for (const row of outOfRangeDrainRecoveryReport.snapshotAttempts) {
      row.label = 'memory-sampler:independent-rss-warmup:drain-999'
    }
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(outOfRangeDrainRecoveryReport),
      'out-of-range drain recovery sequence fail-closed self-test failed'
    )
    const wrongFinalizationRecoveryReport = structuredClone(regularSamplerReport)
    for (const row of wrongFinalizationRecoveryReport.snapshotAttempts) {
      row.label = 'memory-sampler:independent-rss-warmup:finalize-999'
    }
    const wrongReleaseRecoveryReport = structuredClone(regularSamplerReport)
    for (const row of wrongReleaseRecoveryReport.snapshotAttempts) {
      row.label = 'memory-sampler:independent-rss-warmup:release-999'
    }
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(wrongFinalizationRecoveryReport)
        && !regularMemorySamplerAuditsPass(wrongReleaseRecoveryReport),
      'finalization/release recovery sequence binding self-test failed'
    )
    const duplicateAuditTokenReport = structuredClone(regularSamplerReport)
    const duplicateToken = duplicateAuditTokenReport.memorySamplerAudits[0].finalization.token
    duplicateAuditTokenReport.memorySamplerAudits[1].finalization.token = duplicateToken
    duplicateAuditTokenReport.memorySamplerAudits[1].finalization.release.token = duplicateToken
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(duplicateAuditTokenReport),
      'cross-audit finalization token uniqueness self-test failed'
    )
    const missingRuntimeIdentityReport = structuredClone(regularSamplerReport)
    missingRuntimeIdentityReport.runtimeMainIdentity.allPassed = false
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(missingRuntimeIdentityReport),
      'memory sampler runtime-main identity fail-closed self-test failed'
    )
    const topologyPolicyReport = structuredClone(regularSamplerReport)
    topologyPolicyReport.memorySamplerAudits[0].allowControlledTopologyTransitions = true
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(topologyPolicyReport),
      'regular topology-policy memory sampler self-test failed'
    )
    const heartbeatContractReport = structuredClone(regularSamplerReport)
    heartbeatContractReport.memorySamplerAudits[0].runnerHeartbeat.label = 'wrong-label'
    heartbeatContractReport.memorySamplerAudits[1].runnerHeartbeat.sampleIntervalMs += 1
    assertPostV62Case(
      !regularMemorySamplerAuditsPass(heartbeatContractReport),
      'memory sampler heartbeat label/interval self-test failed'
    )
    const soakProtocolFixture = {
      warmupMs: 1_000,
      mixedMs: 7_000,
      sampleIntervalMs: 250,
    }
    const soakSamplerReport = {
      ...regularSamplerReport,
      launch: {
        ...regularSamplerReport.launch,
        rssWarmupSampleCount: null,
        sampleCount: null,
        sampleIntervalMs: null,
        soakProtocol: soakProtocolFixture,
      },
      memorySamplerAudits: [
        samplerAuditFixture('soak-warmup', 4, 250, false),
        samplerAuditFixture('soak-mixed', 28, 250, true),
      ],
      snapshotAttempts: [],
    }
    assertPostV62Case(
      soakMemorySamplerAuditsPass(soakSamplerReport),
      'soak-protocol memory sampler interval self-test failed'
    )
    assertPostV62Case(
      memorySamplerMaxTransportRoundTrips(3, 100, 1, false) === 6
        && memorySamplerMaxTransportRoundTrips(3, 100, 1, true) === 8,
      'response-loss producer/authorizer transport budget self-test failed'
    )
    const responseLossAudit = samplerAuditFixture(
      FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL,
      FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
      FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS,
      false,
      1,
      true
    )
    const responseLossSamplerToken = '00000000-0000-4000-8000-000000000065'
    const responseLossHarnessToken = '00000000-0000-4000-8000-000000000066'
    const responseLossChannel = `devhub-r9-finalization-response-loss:${responseLossHarnessToken}`
    responseLossAudit.finalization.token = responseLossSamplerToken
    responseLossAudit.finalization.release.token = responseLossSamplerToken
    const responseLossHarnessCleanup = {
      harnessToken: responseLossHarnessToken,
      handlerRemoved: true,
      harnessReleased: true,
      windowDestroyed: true,
      remainingHarnessCount: 0,
    }
    const responseLossHarness = {
      schemaVersion: 'devhub-r9-renderer-response-loss-harness-v4',
      transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
      harnessToken: responseLossHarnessToken,
      samplerToken: responseLossAudit.finalization.token,
      channel: responseLossChannel,
      acknowledgedSequence: 1,
      browserWindowId: 51,
      webContentsId: 61,
      rendererPid: 71,
      rendererCreationTime: 80,
      invocationRendererIdentity: { pid: 71, creationTime: 80 },
      url: `data:text/html,fixture#${responseLossHarnessToken}`,
      windowVisible: false,
      loadedAt: '2026-08-13T00:00:00.000Z',
      invocationCount: 1,
      payloadValidated: true,
      senderMatched: true,
      senderProcessMatched: true,
      activeStateAbsentAfterCommit: true,
      receiptObservedAfterCommit: true,
      windowClosedObserved: true,
      senderDestroyedObserved: true,
      windowDestroyDeferred: true,
      windowDestroyDispatched: true,
      rendererDestructionObservedBeforeHandlerReturn: true,
      handlerReturned: true,
      handlerSettled: true,
      handlerRegistered: true,
      events: [
        'handler-invoked',
        'payload-validated',
        'finalization-committed',
        'active-state-absent',
        'window-destroy-scheduled',
        'window-destroy-dispatched',
        'renderer-destruction-observed',
        'handler-returned',
      ].map((type, index) => ({
        sequence: index + 1,
        type,
        at: `2026-08-13T00:00:00.00${index}Z`,
      })),
      failure: null,
    }
    const rejectedReplaySamplerToken = '00000000-0000-4000-8000-000000000072'
    const rejectedReplayHarnessToken = '00000000-0000-4000-8000-000000000073'
    finalizedSamplerRegistry.set(rejectedReplaySamplerToken, {
      token: rejectedReplaySamplerToken,
      acknowledgedSequence: 1,
      responseLossInjected: true,
      responseLossTransport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
      responseLossHarnessToken: rejectedReplayHarnessToken,
    })
    responseLossHarnessRegistry.set(rejectedReplayHarnessToken, {
      record: {
        ...structuredClone(responseLossHarness),
        harnessToken: rejectedReplayHarnessToken,
        samplerToken: rejectedReplaySamplerToken,
        channel: 'devhub-r9-finalization-response-loss:wrong',
      },
    })
    const rejectedReplayEnvelope = finalizeBatchedMemorySampler(null, {
      token: rejectedReplaySamplerToken,
      acknowledgedSequence: 1,
      forensicReplay: true,
      forensicHarnessToken: rejectedReplayHarnessToken,
    })
    assertPostV62Case(
      rejectedReplayEnvelope.schemaVersion === 'devhub-r9-response-loss-replay-envelope-v1'
        && rejectedReplayEnvelope.ok === false
        && /response-loss harness audit is unavailable/u.test(rejectedReplayEnvelope.failure?.message ?? '')
        && rejectedReplayEnvelope.forensic?.receipt?.token === rejectedReplaySamplerToken
        && rejectedReplayEnvelope.forensic?.responseLossHarness?.harnessToken === rejectedReplayHarnessToken
        && rejectedReplayEnvelope.forensic?.matchingHarnessCount === 1,
      'rejected idempotent replay must return its receipt and full harness forensic envelope'
    )
    finalizedSamplerRegistry.delete(rejectedReplaySamplerToken)
    responseLossHarnessRegistry.delete(rejectedReplayHarnessToken)
    const releaseHarnessToken = '00000000-0000-4000-8000-000000000068'
    const releaseSamplerToken = '00000000-0000-4000-8000-000000000069'
    const releaseChannel = `devhub-r9-finalization-response-loss:${releaseHarnessToken}`
    let releaseWindowDestroyed = false
    let releaseHandlerRemoved = null
    finalizedSamplerRegistry.set(releaseSamplerToken, {
      token: releaseSamplerToken,
      acknowledgedSequence: 1,
      responseLossInjected: true,
      responseLossTransport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
      responseLossHarnessToken: releaseHarnessToken,
    })
    responseLossHarnessRegistry.set(releaseHarnessToken, {
      handlerSettlement: Promise.resolve(),
      browserWindow: {
        isDestroyed: () => releaseWindowDestroyed,
        destroy: () => { releaseWindowDestroyed = true },
      },
      record: {
        ...structuredClone(responseLossHarness),
        harnessToken: releaseHarnessToken,
        samplerToken: releaseSamplerToken,
        channel: responseLossChannel,
      },
    })
    let rejectedMismatchedReleaseChannel = false
    try {
      releaseBatchedMemorySamplerFinalization({
        ipcMain: { removeHandler: channel => { releaseHandlerRemoved = channel } },
      }, {
        token: releaseSamplerToken,
        acknowledgedSequence: 1,
      })
    } catch (error) {
      rejectedMismatchedReleaseChannel = /response-loss harness is incomplete/u.test(errorRecord(error).message)
    }
    const releaseEntry = responseLossHarnessRegistry.get(releaseHarnessToken)
    const mismatchedReleaseRetained = rejectedMismatchedReleaseChannel
      && releaseHandlerRemoved === null
      && !releaseWindowDestroyed
      && finalizedSamplerRegistry.has(releaseSamplerToken)
      && Boolean(releaseEntry)
    releaseEntry.record.channel = releaseChannel
    const actualHarnessRelease = releaseBatchedMemorySamplerFinalization({
      ipcMain: { removeHandler: channel => { releaseHandlerRemoved = channel } },
    }, {
      token: releaseSamplerToken,
      acknowledgedSequence: 1,
    })
    assertPostV62Case(
      actualHarnessRelease.released === true
        && actualHarnessRelease.responseLossHarness?.harnessReleased === true
        && actualHarnessRelease.responseLossHarness?.remainingHarnessCount === 0
        && releaseWindowDestroyed
        && mismatchedReleaseRetained
        && releaseHandlerRemoved === releaseChannel
        && !finalizedSamplerRegistry.has(releaseSamplerToken)
        && !responseLossHarnessRegistry.has(releaseHarnessToken),
      'renderer response-loss harness release self-test failed'
    )
    const stopHarnessToken = '00000000-0000-4000-8000-000000000072'
    const stopSamplerToken = '00000000-0000-4000-8000-000000000073'
    const stopChannel = `devhub-r9-finalization-response-loss:${stopHarnessToken}`
    let stopWindowDestroyed = false
    let stopHandlerRemoveCount = 0
    responseLossHarnessRegistry.set(stopHarnessToken, {
      handlerSettlement: Promise.resolve(),
      browserWindow: {
        isDestroyed: () => stopWindowDestroyed,
        destroy: () => { stopWindowDestroyed = true },
      },
      record: {
        ...structuredClone(responseLossHarness),
        harnessToken: stopHarnessToken,
        samplerToken: stopSamplerToken,
        channel: responseLossChannel,
      },
    })
    let rejectedMismatchedStopChannel = false
    try {
      stopBatchedMemorySampler({
        ipcMain: { removeHandler: () => { stopHandlerRemoveCount += 1 } },
      }, stopSamplerToken)
    } catch (error) {
      rejectedMismatchedStopChannel = /harness identity is invalid/u.test(errorRecord(error).message)
    }
    const stopEntry = responseLossHarnessRegistry.get(stopHarnessToken)
    const mismatchedStopRetained = rejectedMismatchedStopChannel
      && stopHandlerRemoveCount === 0
      && !stopWindowDestroyed
      && Boolean(stopEntry)
    stopEntry.record.channel = stopChannel
    const actualHarnessStop = stopBatchedMemorySampler({
      ipcMain: { removeHandler: () => { stopHandlerRemoveCount += 1 } },
    }, stopSamplerToken)
    assertPostV62Case(
      mismatchedStopRetained
        && actualHarnessStop.stopped === false
        && actualHarnessStop.harnessMatched === true
        && actualHarnessStop.harnessReleased === true
        && stopHandlerRemoveCount === 1
        && stopWindowDestroyed
        && !responseLossHarnessRegistry.has(stopHarnessToken),
      'failure-stop response-loss channel binding self-test failed'
    )
    const guardedHarnessToken = '00000000-0000-4000-8000-000000000070'
    const guardedSamplerToken = '00000000-0000-4000-8000-000000000071'
    const guardedChannel = `devhub-r9-finalization-response-loss:${guardedHarnessToken}`
    const guardedReceipt = {
      token: guardedSamplerToken,
      acknowledgedSequence: 1,
      responseLossInjected: true,
      responseLossTransport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
      responseLossHarnessToken: guardedHarnessToken,
    }
    const guardedFinalizedRegistry = new class extends Map { delete() { return false } }([
      [guardedSamplerToken, guardedReceipt],
    ])
    let guardedWindowDestroyed = false
    let guardedHandlerRemoveCount = 0
    responseLossHarnessRegistry.set(guardedHarnessToken, {
      handlerSettlement: Promise.resolve(),
      browserWindow: {
        isDestroyed: () => guardedWindowDestroyed,
        destroy: () => { guardedWindowDestroyed = true },
      },
      record: {
        ...structuredClone(responseLossHarness),
        harnessToken: guardedHarnessToken,
        samplerToken: guardedSamplerToken,
        channel: guardedChannel,
      },
    })
    globalThis[finalizedSamplerRegistryKey] = guardedFinalizedRegistry
    let rejectedReceiptDeleteBeforeHarnessCleanup = false
    try {
      releaseBatchedMemorySamplerFinalization({
        ipcMain: { removeHandler: () => { guardedHandlerRemoveCount += 1 } },
      }, {
        token: guardedSamplerToken,
        acknowledgedSequence: 1,
      })
    } catch (error) {
      rejectedReceiptDeleteBeforeHarnessCleanup = /could not release finalization receipt/u.test(errorRecord(error).message)
    }
    let rejectedStopReceiptDeleteBeforeHarnessCleanup = false
    try {
      stopBatchedMemorySampler({
        ipcMain: { removeHandler: () => { guardedHandlerRemoveCount += 1 } },
      }, guardedSamplerToken)
    } catch (error) {
      rejectedStopReceiptDeleteBeforeHarnessCleanup = /could not release finalization receipt/u.test(errorRecord(error).message)
    } finally {
      globalThis[finalizedSamplerRegistryKey] = finalizedSamplerRegistry
    }
    assertPostV62Case(
      rejectedReceiptDeleteBeforeHarnessCleanup
        && rejectedStopReceiptDeleteBeforeHarnessCleanup
        && guardedHandlerRemoveCount === 0
        && !guardedWindowDestroyed
        && guardedFinalizedRegistry.has(guardedSamplerToken)
        && responseLossHarnessRegistry.has(guardedHarnessToken),
      'receipt deletion must precede irreversible response-loss harness cleanup self-test failed'
    )
    responseLossHarnessRegistry.delete(guardedHarnessToken)
    responseLossAudit.finalization.alreadyAbsent = true
    responseLossAudit.finalization.responseLossInjected = true
    responseLossAudit.finalization.responseLossTransport = FINALIZATION_RESPONSE_LOSS_TRANSPORT
    responseLossAudit.finalization.responseLossHarnessToken = responseLossHarnessToken
    responseLossAudit.finalization.responseLossHarness = responseLossHarness
    responseLossAudit.finalization.release.responseLossInjected = true
    responseLossAudit.finalization.release.responseLossTransport = FINALIZATION_RESPONSE_LOSS_TRANSPORT
    responseLossAudit.finalization.release.responseLossHarnessToken = responseLossHarnessToken
    responseLossAudit.finalization.release.responseLossHarness = responseLossHarnessCleanup
    const responseLossForensic = {
      schemaVersion: 'devhub-r9-response-loss-replay-forensic-v1',
      expectedHarnessToken: responseLossHarnessToken,
      activeStatePresent: false,
      receiptPresent: true,
      receipt: {
        token: responseLossAudit.finalization.token,
        acknowledgedSequence: 1,
        responseLossInjected: true,
        responseLossTransport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        responseLossHarnessToken,
      },
      matchingHarnessCount: 1,
      matchingHarnessTokens: [responseLossHarnessToken],
      responseLossHarness: structuredClone(responseLossHarness),
    }
    const responseLossRecoveryLabel = `memory-sampler:${FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL}:finalize-1`
    const responseLossAttempts = [
      {
        label: responseLossRecoveryLabel,
        attempt: 1,
        startedAt: '2026-08-13T00:00:00.000Z',
        finishedAt: '2026-08-13T00:00:00.010Z',
        status: 'response-lost-after-renderer-context-destroyed',
        source: 'playwright-page-evaluate',
        transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        harnessToken: responseLossHarnessToken,
        samplerToken: responseLossAudit.finalization.token,
        channel: responseLossChannel,
        acknowledgedSequence: 1,
        responseDelivered: false,
        pageClosed: true,
        pageCloseEventObserved: true,
        sameLiveMainProcess: true,
        expectedMainProcessIdentity: { pid: 21, creationTime: 31 },
        rendererProcessIdentity: { pid: 71, creationTime: 81 },
        rendererElectronProcessIdentity: { pid: 71, creationTime: 80 },
        rendererUrl: responseLossHarness.url,
        handlerSettlementObservation: structuredClone(responseLossHarness),
        handlerSettlementFailure: null,
        error: { name: 'Error', message: 'Target page, context or browser has been closed' },
      },
      {
        label: responseLossRecoveryLabel,
        attempt: 2,
        startedAt: '2026-08-13T00:00:00.020Z',
        finishedAt: '2026-08-13T00:00:00.021Z',
        status: 'passed-after-renderer-response-loss',
        source: 'electron-main-idempotent-replay',
        transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        harnessToken: responseLossHarnessToken,
        samplerToken: responseLossAudit.finalization.token,
        channel: responseLossChannel,
        acknowledgedSequence: 1,
        mainProcessIdentity: { pid: 21, creationTime: 31 },
        replayEnvelopeSchemaVersion: 'devhub-r9-response-loss-replay-envelope-v1',
        replayEnvelopeAccepted: true,
        replayFailure: null,
        responseLossForensic,
        responseLossFinalization: structuredClone(responseLossAudit.finalization),
        responseLossHarness,
        responseLossHarnessCleanup,
      },
    ]
    responseLossAttempts[1].responseLossHarnessCommitAudit = responseLossHarnessCommitAudit(
      responseLossHarness,
      responseLossAttempts[0]
    )
    responseLossAttempts[1].replayProof = responseLossReplayProof(
      responseLossAudit.finalization,
      responseLossAttempts[0],
      responseLossAttempts[1],
      responseLossAttempts[1].mainProcessIdentity,
      responseLossAttempts[1].responseLossHarnessCommitAudit,
      responseLossAttempts[1].responseLossForensic
    )
    const rejectedReplayAttempts = [
      structuredClone(responseLossAttempts[0]),
      {
        label: responseLossRecoveryLabel,
        attempt: 2,
        startedAt: '2026-08-13T00:00:00.020Z',
        finishedAt: null,
        status: 'replay-pending-after-renderer-response-loss',
        source: 'electron-main-idempotent-replay',
        transport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        harnessToken: responseLossHarnessToken,
        samplerToken: responseLossAudit.finalization.token,
        channel: responseLossChannel,
        acknowledgedSequence: 1,
        mainProcessIdentity: null,
      },
    ]
    const rejectedReplaySettlement = settleResponseLossReplayAttempt({
      firstAttempt: rejectedReplayAttempts[0],
      secondAttempt: rejectedReplayAttempts[1],
      replayEnvelope: rejectedReplayEnvelope,
      runtimeMainIdentity: { pid: 21, creationTime: 31 },
      finishedAt: '2026-08-13T00:00:00.021Z',
    })
    assertPostV62Case(
      rejectedReplayAttempts.length === 2
        && rejectedReplaySettlement.replayPassed === false
        && rejectedReplayAttempts[1].status === 'proof-rejected-after-renderer-response-loss'
        && rejectedReplayAttempts[1].replayFailure?.message === rejectedReplayEnvelope.failure.message
        && rejectedReplayAttempts[1].responseLossForensic?.receipt?.token === rejectedReplaySamplerToken
        && rejectedReplayAttempts[1].responseLossHarness?.harnessToken === rejectedReplayHarnessToken
        && rejectedReplayAttempts[1].responseLossHarnessCommitAudit?.allPassed === false
        && Object.values(rejectedReplayAttempts[1].replayProof).some(value => value === false),
      'rejected idempotent replay must retain both attempts and its full failed proof before throw'
    )
    const replayProbeFinalization = structuredClone(responseLossAudit.finalization)
    delete replayProbeFinalization.release
    const acceptedProbeEnvelope = {
      schemaVersion: 'devhub-r9-response-loss-replay-envelope-v1',
      ok: true,
      value: replayProbeFinalization,
      failure: null,
      forensic: structuredClone(responseLossForensic),
    }
    const replayTransportFailure = {
      name: 'Error',
      message: 'E_SELF_TEST_REPLAY_TRANSPORT_REJECTED',
      stack: null,
    }
    const transportReplayEnvelope = responseLossTransportFailureEnvelope(
      replayTransportFailure,
      acceptedProbeEnvelope,
      null
    )
    const transportRejectedAttempts = [
      structuredClone(responseLossAttempts[0]),
      structuredClone(rejectedReplayAttempts[1]),
    ]
    const transportRejectedSettlement = settleResponseLossReplayAttempt({
      firstAttempt: transportRejectedAttempts[0],
      secondAttempt: transportRejectedAttempts[1],
      replayEnvelope: transportReplayEnvelope,
      runtimeMainIdentity: { pid: 21, creationTime: 31 },
      finishedAt: '2026-08-13T00:00:00.021Z',
    })
    const failedProbeEnvelope = responseLossTransportFailureEnvelope(
      replayTransportFailure,
      null,
      { name: 'Error', message: 'E_SELF_TEST_FORENSIC_PROBE_REJECTED', stack: null }
    )
    const forensicProbeSource = responseLossReplayEnvelopeWithForensicProbe.toString()
    assertPostV62Case(
      transportRejectedSettlement.replayPassed === false
        && transportRejectedAttempts[1].status === 'replay-transport-rejected-after-renderer-response-loss'
        && transportRejectedAttempts[1].replayFailure?.message === replayTransportFailure.message
        && transportRejectedAttempts[1].forensicProbe?.attempted === true
        && transportRejectedAttempts[1].forensicProbe.accepted === true
        && transportRejectedAttempts[1].responseLossForensic?.receipt?.token === responseLossSamplerToken
        && transportRejectedAttempts[1].responseLossFinalization?.token === responseLossSamplerToken
        && transportRejectedAttempts[1].responseLossHarness?.harnessToken === responseLossHarnessToken
        && transportRejectedAttempts[1].responseLossHarnessCommitAudit?.allPassed === true
        && Object.values(transportRejectedAttempts[1].replayProof).every(Boolean)
        && failedProbeEnvelope.forensicProbe.accepted === false
        && failedProbeEnvelope.forensicProbe.failure?.message === 'E_SELF_TEST_FORENSIC_PROBE_REJECTED'
        && [...forensicProbeSource.matchAll(/await withTimeout\(/gmu)].length === 2
        && [...forensicProbeSource.matchAll(/electronApp\.evaluate\(finalizeBatchedMemorySampler/gmu)].length === 2,
      'transport-rejected replay must run one bounded probe and settle complete available evidence before throw'
    )
    const failedMainProcessObservation = responseLossMainProcessObservation(null)
    const identityFailureAttempts = [
      structuredClone(responseLossAttempts[0]),
      structuredClone(rejectedReplayAttempts[1]),
    ]
    const identityFailureSettlement = settleResponseLossReplayAttempt({
      firstAttempt: identityFailureAttempts[0],
      secondAttempt: identityFailureAttempts[1],
      replayEnvelope: acceptedProbeEnvelope,
      runtimeMainIdentity: failedMainProcessObservation.identity,
      mainProcessIdentityFailure: failedMainProcessObservation.failure,
      finishedAt: '2026-08-13T00:00:00.021Z',
    })
    assertPostV62Case(
      failedMainProcessObservation.identity === null
        && /E_PROCESS_BIRTH_IDENTITY/u.test(failedMainProcessObservation.failure?.message ?? '')
        && identityFailureSettlement.replayPassed === false
        && identityFailureAttempts[1].status === 'proof-rejected-after-renderer-response-loss'
        && identityFailureAttempts[1].mainProcessIdentityFailure?.message === failedMainProcessObservation.failure.message
        && identityFailureAttempts[1].responseLossFinalization?.token === responseLossSamplerToken
        && identityFailureAttempts[1].responseLossHarnessCommitAudit?.allPassed === true
        && identityFailureAttempts[1].replayProof?.mainProcessStable === false,
      'main-process identity query failure must settle the attempt with full replay evidence before throw'
    )
    const responseLossRepositoryContract = V87_FRESH_ROOT_CONTRACTS.candidate
    const responseLossGit = {
      root: responseLossRepositoryContract.root,
      branch: '',
      head: responseLossRepositoryContract.head,
      scopedDirty: {
        stagedSha256: responseLossRepositoryContract.scopedDirty.stagedSha256,
        unstagedSha256: responseLossRepositoryContract.scopedDirty.unstagedSha256,
        untracked: Array.from({ length: responseLossRepositoryContract.scopedDirty.untrackedCount }, (_, index) => ({
          path: `fixture-${index}`,
        })),
        untrackedManifestSha256: responseLossRepositoryContract.scopedDirty.untrackedManifestSha256,
      },
    }
    const responseLossSource = {
      fileCount: responseLossRepositoryContract.source.fileCount,
      manifestSha256: responseLossRepositoryContract.source.manifestSha256,
      verifiedAfterManifestSha256: responseLossRepositoryContract.source.manifestSha256,
      verifiedBeforeReportManifestSha256: responseLossRepositoryContract.source.manifestSha256,
    }
    const responseLossBuild = {
      fileCount: responseLossRepositoryContract.build.fileCount,
      manifestSha256: responseLossRepositoryContract.build.manifestSha256,
      verifiedAfterManifestSha256: responseLossRepositoryContract.build.manifestSha256,
      verifiedBeforeReportManifestSha256: responseLossRepositoryContract.build.manifestSha256,
    }
    const responseLossSourceIntegrity = {
      ...structuredClone(diagnosticSourceIntegrityReport.sourceIntegrity),
      observedAfterGit: structuredClone(responseLossGit),
      observedBeforeReportGit: structuredClone(responseLossGit),
    }
    const responseLossRegisteredRecord = {
      schemaVersion: `${SCHEMA_VERSION}-registered-repository-evidence-v1`,
      allPassed: true,
      role: 'candidate',
      requestedRoot: responseLossRepositoryContract.root,
      expectedRunnerSha256: diagnosticRunnerFixture.sha256,
      contract: structuredClone(responseLossRepositoryContract),
      observed: {
        root: responseLossRepositoryContract.root,
        branch: '',
        head: responseLossRepositoryContract.head,
        source: structuredClone(responseLossRepositoryContract.source),
        build: structuredClone(responseLossRepositoryContract.build),
        scopedDirty: structuredClone(responseLossRepositoryContract.scopedDirty),
        runner: structuredClone(diagnosticRunnerFixture),
      },
    }
    const responseLossClaim = {
      schemaVersion: `${SCHEMA_VERSION}-finalization-response-loss-claim-v1`,
      runId: FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID,
      status: 'claimed',
      oneShot: true,
      proofEligible: false,
      claimedAt: '2026-08-13T00:00:00.000Z',
      command: [
        'node',
        'scripts/verify-r9-floating-surface-performance.mjs',
        '--finalization-response-loss-smoke',
      ],
      runner: structuredClone(diagnosticRunnerFixture),
      identity: frozenPhaseIdentity({
        git: responseLossGit,
        source: responseLossSource,
        build: responseLossBuild,
      }),
      registeredRepositoryEvidence: structuredClone(responseLossRegisteredRecord),
      reportSha256Basis: 'all fields except reportSha256',
    }
    responseLossClaim.reportSha256 = sha256(JSON.stringify(responseLossClaim))
    const responseLossSmokeReport = {
      schemaVersion: `${SCHEMA_VERSION}-finalization-response-loss-smoke-v1`,
      runId: FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID,
      phase: 'changed',
      mode: 'finalization-response-loss-integration-smoke',
      proofEligible: false,
      complete: true,
      allPassed: true,
      runner: structuredClone(diagnosticRunnerFixture),
      git: structuredClone(responseLossGit),
      source: structuredClone(responseLossSource),
      build: structuredClone(responseLossBuild),
      sourceIntegrity: responseLossSourceIntegrity,
      registeredRepositoryEvidence: {
        start: structuredClone(responseLossRegisteredRecord),
        beforeReport: structuredClone(responseLossRegisteredRecord),
        stableBeforeReport: true,
      },
      launch: {
        isolatedUserData: true,
        finalizationResponseLossInjection: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        memorySamplerMode: MEMORY_SAMPLER_MODE,
        memorySamplerTransportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
        runnerHeartbeatMode: RUNNER_HEARTBEAT_MODE,
        mainProcessGcEntryLimit: MAIN_PROCESS_GC_ENTRY_LIMIT,
        memorySamplerDrainIntervalMs: MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
        memorySamplerUsedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
        sampleCount: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
        sampleIntervalMs: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS,
        soakProtocol: null,
        maxMainContextRecoveriesPerRun: 0,
        maxRendererResponseLossRecoveriesPerRun: 1,
        maxBenchmarkWindowStateCorrectionsPerRun: 0,
      },
      runtime: structuredClone(diagnosticCleanupReport.runtime),
      runtimeMainIdentity: structuredClone(diagnosticCleanupReport.runtimeMainIdentity),
      cleanup: structuredClone(diagnosticCleanupReport.cleanup),
      smokeClaim: {
        path: relative(process.cwd(), finalizationResponseLossSmokePaths().claimPath).replaceAll('\\', '/'),
        record: responseLossClaim,
        stableBeforeReport: true,
        fileSha256: sha256(`${JSON.stringify(responseLossClaim, null, 2)}\n`),
      },
      finalizationResponseLoss: {
        allPassed: true,
        label: FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL,
        sampleCount: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
        expectedSampleCount: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT,
        sampleIntervalMs: FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS,
        recoveryLabel: responseLossRecoveryLabel,
        recoveryAttemptCount: 2,
        transportRecoveryCount: 1,
        acknowledgedBatchSequence: 1,
        finalizationToken: responseLossAudit.finalization.token,
        responseLossInjected: true,
        responseLossTransport: FINALIZATION_RESPONSE_LOSS_TRANSPORT,
        responseLossHarnessToken,
        rendererResponseLossRecoveryCount: 1,
        receiptReleased: true,
        remainingReceiptCount: 0,
      },
      memorySamplerAuditsPassed: true,
      memorySamplerAudits: [responseLossAudit],
      memorySamplerCleanupAudits: [],
      captureFailureAudits: [],
      snapshotAttempts: responseLossAttempts,
      snapshotTransport: summarizeSnapshotTransport(responseLossAttempts, 0, 1),
      benchmarkWindowStateAudit: summarizeBenchmarkWindowStateAudit({
        activeExcursionIndex: null,
        budgetExceeded: null,
        corrections: [],
        excursions: [],
      }, 0),
    }
    assertPostV62Case(
      finalizationResponseLossSmokeIsProven(responseLossSmokeReport, diagnosticRunnerFixture),
      'finalization response-loss integration authorizer self-test failed'
    )
    const postCloseCompletionHarness = structuredClone(responseLossHarness)
    postCloseCompletionHarness.events[5].at = '2026-08-13T00:00:00.011Z'
    postCloseCompletionHarness.events[6].at = '2026-08-13T00:00:00.012Z'
    const lateCommitHarness = structuredClone(responseLossHarness)
    for (let index = 2; index < lateCommitHarness.events.length; index += 1) {
      lateCommitHarness.events[index].at = `2026-08-13T00:00:00.0${index + 9}Z`
    }
    const validCommitAudit = responseLossHarnessCommitAudit(responseLossHarness, responseLossAttempts[0])
    const postCloseCompletionAudit = responseLossHarnessCommitAudit(
      postCloseCompletionHarness,
      responseLossAttempts[0]
    )
    const lateCommitAudit = responseLossHarnessCommitAudit(lateCommitHarness, responseLossAttempts[0])
    assertPostV62Case(
      validCommitAudit.allPassed
        && !postCloseCompletionAudit.allPassed
        && postCloseCompletionAudit.clauses.eventTimesWithinAttempt === false
        && !lateCommitAudit.allPassed
        && lateCommitAudit.clauses.eventTimesWithinAttempt === false,
      'strict response-loss audit must expose any main-handler event outside the observed attempt window'
    )
    const staleResponseLossClaim = structuredClone(responseLossSmokeReport)
    staleResponseLossClaim.smokeClaim.record.command.push('--unexpected')
    const staleResponseLossClaimFile = structuredClone(responseLossSmokeReport)
    staleResponseLossClaimFile.smokeClaim.fileSha256 = 'f'.repeat(64)
    const missingResponseLoss = structuredClone(responseLossSmokeReport)
    missingResponseLoss.memorySamplerAudits[0].finalization.responseLossInjected = false
    const forgedMessageWithoutRendererLoss = structuredClone(responseLossSmokeReport)
    forgedMessageWithoutRendererLoss.snapshotAttempts[0].error.message = 'Execution context was destroyed after injected finalization commit; response intentionally lost'
    forgedMessageWithoutRendererLoss.snapshotAttempts[0].pageClosed = false
    forgedMessageWithoutRendererLoss.snapshotAttempts[0].pageCloseEventObserved = false
    const legacyMessageOnlyPair = structuredClone(responseLossSmokeReport)
    legacyMessageOnlyPair.snapshotAttempts[0].status = 'retryable-context-reset'
    legacyMessageOnlyPair.snapshotAttempts[0].error.message = 'Execution context was destroyed, most likely because of a navigation'
    legacyMessageOnlyPair.snapshotAttempts[1].status = 'passed-after-context-reset'
    const forgedSelfConsistentChannel = structuredClone(responseLossSmokeReport)
    const wrongChannel = 'devhub-r9-finalization-response-loss:00000000-0000-4000-8000-000000000067'
    forgedSelfConsistentChannel.memorySamplerAudits[0].finalization.responseLossHarness.channel = wrongChannel
    forgedSelfConsistentChannel.snapshotAttempts[0].channel = wrongChannel
    forgedSelfConsistentChannel.snapshotAttempts[1].channel = wrongChannel
    forgedSelfConsistentChannel.snapshotAttempts[1].responseLossHarness.channel = wrongChannel
    const swappedInvocationBirth = structuredClone(responseLossSmokeReport)
    swappedInvocationBirth.memorySamplerAudits[0].finalization.responseLossHarness.invocationRendererIdentity.creationTime += 10
    swappedInvocationBirth.snapshotAttempts[1].responseLossHarness.invocationRendererIdentity.creationTime += 10
    const unboundInvocationSender = structuredClone(responseLossSmokeReport)
    unboundInvocationSender.memorySamplerAudits[0].finalization.responseLossHarness.senderProcessMatched = false
    unboundInvocationSender.snapshotAttempts[1].responseLossHarness.senderProcessMatched = false
    const forgedStoredCommitAudit = structuredClone(responseLossSmokeReport)
    forgedStoredCommitAudit.snapshotAttempts[1].responseLossHarnessCommitAudit.clauses.eventTimesWithinAttempt = false
    const forgedHandlerSettlementObservation = structuredClone(responseLossSmokeReport)
    forgedHandlerSettlementObservation.snapshotAttempts[0].handlerSettlementObservation.handlerSettled = false
    const forgedParentHarnessToken = structuredClone(responseLossSmokeReport)
    const wrongParentHarnessToken = '00000000-0000-4000-8000-000000000074'
    forgedParentHarnessToken.memorySamplerAudits[0].finalization.responseLossHarnessToken = wrongParentHarnessToken
    forgedParentHarnessToken.memorySamplerAudits[0].finalization.release.responseLossHarnessToken = wrongParentHarnessToken
    forgedParentHarnessToken.finalizationResponseLoss.responseLossHarnessToken = wrongParentHarnessToken
    const forgedParentSamplerToken = structuredClone(responseLossSmokeReport)
    const wrongParentSamplerToken = '00000000-0000-4000-8000-000000000075'
    forgedParentSamplerToken.memorySamplerAudits[0].finalization.token = wrongParentSamplerToken
    forgedParentSamplerToken.memorySamplerAudits[0].finalization.release.token = wrongParentSamplerToken
    forgedParentSamplerToken.finalizationResponseLoss.finalizationToken = wrongParentSamplerToken
    const selfConsistentWrongFreshRoot = structuredClone(responseLossSmokeReport)
    for (const record of [
      selfConsistentWrongFreshRoot.smokeClaim.record.registeredRepositoryEvidence,
      selfConsistentWrongFreshRoot.registeredRepositoryEvidence.start,
      selfConsistentWrongFreshRoot.registeredRepositoryEvidence.beforeReport,
    ]) {
      record.requestedRoot = `${V87_FRESH_ROOT}/wrong`
      record.observed.root = `${V87_FRESH_ROOT}/wrong`
    }
    delete selfConsistentWrongFreshRoot.smokeClaim.record.reportSha256
    selfConsistentWrongFreshRoot.smokeClaim.record.reportSha256 = sha256(JSON.stringify(
      selfConsistentWrongFreshRoot.smokeClaim.record
    ))
    selfConsistentWrongFreshRoot.smokeClaim.fileSha256 = sha256(`${JSON.stringify(
      selfConsistentWrongFreshRoot.smokeClaim.record,
      null,
      2
    )}\n`)
    const nonCanonicalHarness = structuredClone(responseLossHarness)
    const nonCanonicalAttempt = structuredClone(responseLossAttempts[0])
    nonCanonicalHarness.harnessToken = 'not-a-uuid'
    nonCanonicalHarness.channel = 'devhub-r9-finalization-response-loss:not-a-uuid'
    nonCanonicalHarness.url = 'data:text/html,fixture#not-a-uuid'
    nonCanonicalAttempt.harnessToken = 'not-a-uuid'
    nonCanonicalAttempt.channel = nonCanonicalHarness.channel
    nonCanonicalAttempt.rendererUrl = nonCanonicalHarness.url
    assertPostV62Case(
      !finalizationResponseLossSmokeIsProven(staleResponseLossClaim, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(staleResponseLossClaimFile, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(missingResponseLoss, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedMessageWithoutRendererLoss, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(legacyMessageOnlyPair, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedSelfConsistentChannel, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(swappedInvocationBirth, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(unboundInvocationSender, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedStoredCommitAudit, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedHandlerSettlementObservation, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedParentHarnessToken, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(forgedParentSamplerToken, diagnosticRunnerFixture)
        && !finalizationResponseLossSmokeIsProven(selfConsistentWrongFreshRoot, diagnosticRunnerFixture)
        && !responseLossHarnessCommitIsProven(nonCanonicalHarness, nonCanonicalAttempt),
      'finalization response-loss claim/lifecycle/message forgery fail-closed self-test failed'
    )
  } finally {
    if (hadSamplerRegistry) globalThis[samplerRegistryKey] = previousSamplerRegistry
    else delete globalThis[samplerRegistryKey]
    if (hadFinalizedSamplerRegistry) globalThis[finalizedSamplerRegistryKey] = previousFinalizedSamplerRegistry
    else delete globalThis[finalizedSamplerRegistryKey]
    if (hadUsedSamplerTokenRegistry) globalThis[usedSamplerTokenRegistryKey] = previousUsedSamplerTokenRegistry
    else delete globalThis[usedSamplerTokenRegistryKey]
    if (hadResponseLossHarnessRegistry) globalThis[responseLossHarnessRegistryKey] = previousResponseLossHarnessRegistry
    else delete globalThis[responseLossHarnessRegistryKey]
  }
  let rejectedProtocolOverride = false
  try {
    fixedPositiveInteger('299', DEFAULT_SAMPLE_COUNT, '--sample-count')
  } catch {
    rejectedProtocolOverride = true
  }
  if (!rejectedProtocolOverride || fixedPositiveInteger(undefined, DEFAULT_SAMPLE_COUNT, '--sample-count') !== 300) {
    throw new Error('fixed protocol override rejection self-test failed')
  }
  let rejectedResponseLossSmokeOverrides = 0
  for (const argv of [
    ['--finalization-response-loss-smoke', '--unexpected'],
    ['--finalization-response-loss-smoke', '--finalization-response-loss-smoke'],
    ['--finalization-response-loss-smoke', '--self-test'],
  ]) {
    try {
      finalizationResponseLossSmokeRequested(argv)
    } catch {
      rejectedResponseLossSmokeOverrides += 1
    }
  }
  assertPostV62Case(
    finalizationResponseLossSmokeRequested(['--finalization-response-loss-smoke'])
      && !finalizationResponseLossSmokeRequested([])
      && rejectedResponseLossSmokeOverrides === 3,
    'fixed one-shot response-loss smoke CLI contract self-test failed'
  )
  let rejectedRepositoryEvidenceContracts = 0
  for (const argv of [
    ['--repository-evidence'],
    ['--repository-evidence', '--root'],
    ['--repository-evidence', '--root', V87_FRESH_ROOT_CONTRACTS.baseline.root, '--role', 'baseline'],
    ['--repository-evidence', '--root', V87_FRESH_ROOT_CONTRACTS.baseline.root, '--role', 'wrong', '--expected-runner-sha', 'a'.repeat(64)],
    ['--repository-evidence', '--root', V87_FRESH_ROOT_CONTRACTS.baseline.root, '--role', 'baseline', '--expected-runner-sha', 'wrong'],
  ]) {
    try {
      repositoryEvidenceRequest(argv)
    } catch {
      rejectedRepositoryEvidenceContracts += 1
    }
  }
  const baselineRepositoryContract = V87_FRESH_ROOT_CONTRACTS.baseline
  const repositoryEvidenceRunnerFixture = { ...diagnosticRunnerFixture }
  const repositoryEvidenceFixture = {
    git: {
      root: baselineRepositoryContract.root,
      branch: '',
      head: baselineRepositoryContract.head,
      scopedDirty: {
        stagedSha256: baselineRepositoryContract.scopedDirty.stagedSha256,
        unstagedSha256: baselineRepositoryContract.scopedDirty.unstagedSha256,
        untracked: Array.from({ length: baselineRepositoryContract.scopedDirty.untrackedCount }, () => ({})),
        untrackedManifestSha256: baselineRepositoryContract.scopedDirty.untrackedManifestSha256,
      },
    },
    source: structuredClone(baselineRepositoryContract.source),
    build: structuredClone(baselineRepositoryContract.build),
  }
  const repositoryEvidenceRequestFixture = repositoryEvidenceRequest([
    '--repository-evidence',
    '--root',
    baselineRepositoryContract.root,
    '--role',
    'baseline',
    '--expected-runner-sha',
    repositoryEvidenceRunnerFixture.sha256,
  ])
  const registeredRepositoryFixture = registeredRepositoryEvidenceGate(
    repositoryEvidenceRequestFixture,
    repositoryEvidenceFixture,
    repositoryEvidenceRunnerFixture,
    repositoryEvidenceRunnerFixture
  )
  let rejectedDriftedRepositoryEvidence = false
  try {
    registeredRepositoryEvidenceGate(
      repositoryEvidenceRequestFixture,
      { ...repositoryEvidenceFixture, git: { ...repositoryEvidenceFixture.git, branch: 'drifted' } },
      repositoryEvidenceRunnerFixture,
      repositoryEvidenceRunnerFixture
    )
  } catch (error) {
    rejectedDriftedRepositoryEvidence = /E_BENCH_REGISTERED_REPOSITORY_EVIDENCE/u.test(errorRecord(error).message)
  }
  assertPostV62Case(
    repositoryEvidenceRequest([]) === null
      && repositoryEvidenceRequestFixture.role === 'baseline'
      && registeredRepositoryFixture.allPassed === true
      && registeredRepositoryEvidenceRecordIsProven(registeredRepositoryFixture, repositoryEvidenceRunnerFixture, 'baseline')
      && rejectedRepositoryEvidenceContracts === 5
      && rejectedDriftedRepositoryEvidence,
    'fail-closed registered repository evidence CLI contract self-test failed'
  )
  if (JSON.stringify(SOURCE_ROOTS) !== JSON.stringify(['src/main', 'src/preload', 'src/renderer', 'src/shared'])
    || !SOURCE_FILES.includes('pnpm-lock.yaml')) {
    throw new Error('complete source-tree manifest self-test failed')
  }
  const attempt = attemptContract({ 'experiment-id': CONFIRMATORY_EXPERIMENT_ID, 'attempt-index': '5' }, 'changed')
  if (attempt.runId !== `${CONFIRMATORY_EXPERIMENT_ID}-changed-5` || attempt.count !== 5 || attempt.phase !== 'changed') {
    throw new Error('fixed attempt contract self-test failed')
  }
  let rejectedWrongExperiment = false
  try {
    attemptContract({ 'experiment-id': 'replacement', 'attempt-index': '1' }, 'baseline')
  } catch {
    rejectedWrongExperiment = true
  }
  if (!rejectedWrongExperiment) throw new Error('pre-registered experiment identity self-test failed')
  const diagnosticArgs = parseArgs(['--diagnostic', '--phase', 'changed', '--run-id', CONFIRMATORY_DIAGNOSTIC_RUN_ID])
  if (diagnosticArgs.diagnostic !== true || diagnosticArgs.phase !== 'changed'
    || diagnosticArgs['run-id'] !== CONFIRMATORY_DIAGNOSTIC_RUN_ID) {
    throw new Error('strict candidate diagnostic CLI contract self-test failed')
  }
  const cleanupSmokeArgs = parseArgs([
    '--soak',
    '--soak-smoke',
    '--phase',
    'changed',
    '--run-id',
    CLEANUP_SMOKE_RUN_ID,
  ])
  if (cleanupSmokeArgs.soak !== true || cleanupSmokeArgs['soak-smoke'] !== true
    || cleanupSmokeArgs.phase !== 'changed' || cleanupSmokeArgs['run-id'] !== CLEANUP_SMOKE_RUN_ID) {
    throw new Error('unique cleanup smoke CLI contract self-test failed')
  }
  const candidateOnlySoakArgs = parseArgs([
    '--candidate-only-soak',
    '--phase',
    'changed',
    '--run-id',
    CANDIDATE_ONLY_SOAK_RUN_ID,
  ])
  if (candidateOnlySoakArgs['candidate-only-soak'] !== true
    || candidateOnlySoakArgs.phase !== 'changed'
    || candidateOnlySoakArgs['run-id'] !== CANDIDATE_ONLY_SOAK_RUN_ID) {
    throw new Error('candidate-only soak CLI contract self-test failed')
  }
  const maximalBenchmarkTitle = `${benchmarkTitlePrefix(
    'x'.repeat(10_000),
    '00000000-0000-4000-8000-000000000000'
  )}RECYCLE-999-5`
  if (maximalBenchmarkTitle.length > 120) throw new Error('bounded benchmark title self-test failed')
  const attemptRow = (runId, sequence, startedAt, finishedAt) => ({
    report: { runId, startedAt, finishedAt, attemptClaim: { sequence } },
  })
  assertSerialAttemptOrder(
    [
      attemptRow('baseline-1', 1, '2026-08-03T00:00:00.000Z', '2026-08-03T00:01:00.000Z'),
      attemptRow('baseline-2', 3, '2026-08-03T00:02:00.000Z', '2026-08-03T00:03:00.000Z'),
    ],
    [
      attemptRow('changed-1', 2, '2026-08-03T00:01:00.000Z', '2026-08-03T00:02:00.000Z'),
      attemptRow('changed-2', 4, '2026-08-03T00:03:00.000Z', '2026-08-03T00:04:00.000Z'),
    ]
  )
  let rejectedOverlappingAttempts = false
  try {
    assertSerialAttemptOrder(
      [attemptRow('baseline-1', 1, '2026-08-03T00:00:00.000Z', '2026-08-03T00:02:00.000Z')],
      [attemptRow('changed-1', 2, '2026-08-03T00:01:00.000Z', '2026-08-03T00:03:00.000Z')]
    )
  } catch {
    rejectedOverlappingAttempts = true
  }
  if (!rejectedOverlappingAttempts) throw new Error('serial fixed-attempt ordering self-test failed')
  if (!isRetryableSnapshotError(new Error('Execution context was destroyed, most likely because of a navigation.'))) {
    throw new Error('snapshot retry classification self-test failed')
  }
  if (isRetryableSnapshotError(new Error('E_STALE:renderer changed'))) throw new Error('snapshot retry fail-closed self-test failed')
  const recoverableContextReset = mainContextRecoveryState({
    attempt: 1,
    maxAttempts: 2,
    sameLiveMainProcess: true,
    expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
    error: new Error('Execution context was destroyed'),
    recoveryCount: 2,
    maxRecoveryCount: 3,
  })
  const exhaustedContextReset = mainContextRecoveryState({
    attempt: 1,
    maxAttempts: 2,
    sameLiveMainProcess: true,
    expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
    error: new Error('Execution context was destroyed'),
    recoveryCount: 3,
    maxRecoveryCount: 3,
  })
  if (!recoverableContextReset.canRecover
    || recoverableContextReset.recoveryBudgetExhausted
    || exhaustedContextReset.canRecover
    || !exhaustedContextReset.recoveryBudgetExhausted) {
    throw new Error('shared main-context recovery policy self-test failed')
  }
  const plainSnapshotTransport = summarizeSnapshotTransport([
    { label: 'plain', attempt: 1, status: 'passed' },
  ], REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET)
  const recoveredSnapshotTransport = summarizeSnapshotTransport([
    {
      label: 'recovered',
      attempt: 1,
      status: 'retryable-context-reset',
      sameLiveMainProcess: true,
      expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
      error: { message: 'Execution context was destroyed, most likely because of a navigation.' },
    },
    {
      label: 'recovered',
      attempt: 2,
      status: 'passed-after-context-reset',
      mainProcessIdentity: { pid: 7, creationTime: 11 },
    },
  ], REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET)
  const changedIdentityTransport = summarizeSnapshotTransport([
    {
      label: 'changed',
      attempt: 1,
      status: 'retryable-context-reset',
      sameLiveMainProcess: true,
      expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
      error: { message: 'Execution context was destroyed' },
    },
    {
      label: 'changed',
      attempt: 2,
      status: 'passed-after-context-reset',
      mainProcessIdentity: { pid: 7, creationTime: 12 },
    },
  ], REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET)
  const recoveredPair = label => ([
    {
      label,
      attempt: 1,
      status: 'retryable-context-reset',
      sameLiveMainProcess: true,
      expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
      error: { message: 'Execution context was destroyed' },
    },
    {
      label,
      attempt: 2,
      status: 'passed-after-context-reset',
      mainProcessIdentity: { pid: 7, creationTime: 11 },
    },
  ])
  const regularBudgetTransport = summarizeSnapshotTransport(
    ['one', 'two', 'three'].flatMap(recoveredPair),
    REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET
  )
  const exhaustedTransport = summarizeSnapshotTransport([
    ...['one', 'two', 'three'].flatMap(recoveredPair),
    {
      label: 'four',
      attempt: 1,
      status: 'recovery-budget-exhausted',
      sameLiveMainProcess: true,
      expectedMainProcessIdentity: { pid: 7, creationTime: 11 },
      error: { message: 'Execution context was destroyed' },
    },
  ], REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET)
  if (!plainSnapshotTransport.allPassed
    || !recoveredSnapshotTransport.allPassed
    || recoveredSnapshotTransport.recoveryCount !== 1
    || changedIdentityTransport.allPassed
    || !regularBudgetTransport.allPassed
    || regularBudgetTransport.recoveryCount !== REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET
    || exhaustedTransport.allPassed
    || exhaustedTransport.reason !== 'main context recovery limit exceeded') {
    throw new Error('bounded main-context transport recovery self-test failed')
  }
  const electronMainIdentity = mainProcessIdentity([
    { pid: 21, type: 'Browser', creationTime: 31 },
    { pid: 22, type: 'Tab', creationTime: 32 },
  ])
  if (electronMainIdentity.pid !== 21 || electronMainIdentity.creationTime !== 31) {
    throw new Error('Electron Browser main-process identity self-test failed')
  }
  const slots = fixedAttemptSlots(CONFIRMATORY_EXPERIMENT_ID, resolve('artifacts/test'))
  const expectedSlotOrder = Array.from(
    { length: FIXED_ATTEMPT_COUNT },
    (_, index) => [`baseline-${index + 1}`, `changed-${index + 1}`]
  ).flat()
  if (slots.length !== 10 || slots[0].sequence !== 1 || slots.at(-1).sequence !== 10
    || slots.at(-1).runId !== `${CONFIRMATORY_EXPERIMENT_ID}-changed-5`
    || JSON.stringify(slots.map(slot => `${slot.phase}-${slot.index}`)) !== JSON.stringify(expectedSlotOrder)) {
    throw new Error('pre-first-run frozen slot order self-test failed')
  }
  const scheduledTimeline = stableTimeline.map((sample, index) => ({
    ...sample,
    schedule: {
      index,
      scheduledOffsetMs: (index + 1) * 1_000,
      startedOffsetMs: (index + 1) * 1_000,
      latenessMs: 0,
      captureDurationMs: 1,
    },
  }))
  if (!summarizeMemoryTimeline(scheduledTimeline, {
    expectedSampleCount: 3,
    expectedSampleIntervalMs: 1_000,
  }).allPassed) throw new Error('monotonic fixed-deadline sampler self-test failed')
  scheduledTimeline[1] = {
    ...scheduledTimeline[1],
    schedule: { ...scheduledTimeline[1].schedule, latenessMs: SAMPLE_LATE_TOLERANCE_MS + 1 },
  }
  if (summarizeMemoryTimeline(scheduledTimeline, {
    expectedSampleCount: 3,
    expectedSampleIntervalMs: 1_000,
  }).allPassed) throw new Error('late fixed-deadline sampler fail-closed self-test failed')
  const jitteredTimeline = Array.from({ length: 900 }, (_, index) => ({
    ...timelineSample(index * 1_000),
    schedule: {
      index,
      scheduledOffsetMs: (index + 1) * 1_000,
      startedOffsetMs: (index + 1) * 1_000,
      latenessMs: index === 92 ? 222.661 : 0,
      captureDurationMs: 8,
    },
  }))
  const boundedJitterEvidence = summarizeMemoryTimeline(jitteredTimeline, {
    expectedSampleCount: 900,
    expectedSampleIntervalMs: 1_000,
  })
  if (!boundedJitterEvidence.allPassed || boundedJitterEvidence.cadence.outlierCount !== 1) {
    throw new Error('bounded fixed-deadline scheduler jitter self-test failed')
  }
  const excessiveJitterTimeline = jitteredTimeline.map((row, index) => ({
    ...row,
    schedule: { ...row.schedule, latenessMs: index < 5 ? 101 : 0 },
  }))
  if (summarizeMemoryTimeline(excessiveJitterTimeline, {
    expectedSampleCount: 900,
    expectedSampleIntervalMs: 1_000,
  }).allPassed) throw new Error('fixed-deadline scheduler outlier budget self-test failed')
  const hardLateTimeline = jitteredTimeline.map((row, index) => ({
    ...row,
    schedule: { ...row.schedule, latenessMs: index === 92 ? SAMPLE_LATE_HARD_LIMIT_MS + 1 : 0 },
  }))
  if (summarizeMemoryTimeline(hardLateTimeline, {
    expectedSampleCount: 900,
    expectedSampleIntervalMs: 1_000,
  }).allPassed) throw new Error('fixed-deadline scheduler hard limit self-test failed')
  const ledgerRoot = mkdtempSync(join(tmpdir(), 'devhub-floating-ledger-self-test-'))
  try {
    const manifest = {
      experimentId: CONFIRMATORY_EXPERIMENT_ID,
      reportSha256: 'a'.repeat(64),
      ledgerPath: join(ledgerRoot, 'attempts.jsonl'),
      lockPath: join(ledgerRoot, 'experiment.lock'),
      slots: fixedAttemptSlots(CONFIRMATORY_EXPERIMENT_ID, ledgerRoot),
    }
    closeSync(openSync(manifest.ledgerPath, 'wx'))
    const lock = acquireExperimentLock(manifest, manifest.slots[0].runId)
    let rejectedConcurrentLock = false
    try {
      acquireExperimentLock(manifest, manifest.slots[0].runId)
    } catch {
      rejectedConcurrentLock = true
    }
    const claim = claimAttemptSlot(manifest, {
      ...manifest.slots[0],
      count: FIXED_ATTEMPT_COUNT,
      experimentId: CONFIRMATORY_EXPERIMENT_ID,
    })
    let rejectedUnfinishedPriorSlot = false
    try {
      claimAttemptSlot(manifest, {
        ...manifest.slots[1],
        count: FIXED_ATTEMPT_COUNT,
        experimentId: CONFIRMATORY_EXPERIMENT_ID,
      })
    } catch {
      rejectedUnfinishedPriorSlot = true
    }
    recordAttemptOutcome(
      manifest,
      claim,
      'completed',
      manifest.slots[0].reportPath,
      'b'.repeat(64)
    )
    releaseExperimentLock(manifest, lock)
    const ledger = readAttemptLedger(manifest)
    if (!rejectedConcurrentLock || !rejectedUnfinishedPriorSlot
      || ledger.length !== 2 || ledger[0].event !== 'claimed'
      || ledger[1].event !== 'completed' || ledger[1].reportSha256 !== 'b'.repeat(64)) {
      throw new Error('exclusive lock and append-only slot ledger self-test failed')
    }
    const failedClaim = claimAttemptSlot(manifest, {
      ...manifest.slots[1],
      count: FIXED_ATTEMPT_COUNT,
      experimentId: CONFIRMATORY_EXPERIMENT_ID,
    })
    recordAttemptOutcome(
      manifest,
      failedClaim,
      'failed',
      manifest.slots[1].reportPath,
      'c'.repeat(64),
      { message: 'expected self-test failure' }
    )
    let rejectedAfterFailedSlot = false
    try {
      claimAttemptSlot(manifest, {
        ...manifest.slots[2],
        count: FIXED_ATTEMPT_COUNT,
        experimentId: CONFIRMATORY_EXPERIMENT_ID,
      })
    } catch (error) {
      rejectedAfterFailedSlot = error instanceof Error
        && error.message === `Frozen experiment stopped after failed slot ${failedClaim.runId}`
    }
    if (!rejectedAfterFailedSlot) {
      throw new Error('failed immutable slot must stop the frozen experiment self-test failed')
    }
  } finally {
    removeRunDirectory(ledgerRoot)
  }
  if (!/^[a-f0-9]{64}$/u.test(runnerEvidence().sha256)) throw new Error('runner identity self-test failed')
  if (!rendererInstrumentationInstaller.toString().includes('__devhubFloatingSurfaceBench')) {
    throw new Error('pre-app renderer instrumentation self-test failed')
  }
  if (SOAK_WARMUP_MS + SOAK_MIXED_MS !== 30 * 60_000 || SOAK_RECYCLE_EVERY < 1) {
    throw new Error('fixed 10+20 minute soak protocol self-test failed')
  }
  const plateauTimeline = [
    { at: 0, totalRssMiB: 100, totalPrivateMiB: 80 },
    { at: 5 * 60_000, totalRssMiB: 101, totalPrivateMiB: 81 },
    { at: 10 * 60_000, totalRssMiB: 100, totalPrivateMiB: 80 },
    { at: 15 * 60_000, totalRssMiB: 103, totalPrivateMiB: 82 },
  ]
  const plateaus = fiveMinutePlateauMedians(plateauTimeline, 5 * 60_000)
  if (plateaus.length !== 4 || !plateaus.every(row => row.complete)
    || plateaus[0].medianRssMiB !== 100 || plateaus.at(-1).medianRssMiB !== 103) {
    throw new Error('five-minute RSS plateau self-test failed')
  }
  const soakFixture = {
    protocol: {
      warmupMs: SOAK_WARMUP_MS,
      mixedMs: SOAK_MIXED_MS,
      sampleIntervalMs: 5 * 60_000,
      recycleEvery: SOAK_RECYCLE_EVERY,
      independentWindowCount: DEFAULT_INDEPENDENT_WINDOWS,
    },
    actualDurations: { warmupMs: SOAK_WARMUP_MS, mixedMs: SOAK_MIXED_MS },
    mixedTimeline: plateauTimeline,
    expectedActionCount: 0,
    localCycles: [],
    actionSchedule: { allPassed: true },
    independentRecycles: [],
    finalResourceDelta: {},
    resourcesReturned: true,
    finalCloseDetails: [],
    finalRendererPidDelta: [],
    processTruthPassed: true,
    memoryEvidence: { allPassed: true },
    mainWindowStayedInteractive: true,
    topologyAudit: { allPassed: true, expectedWindowCount: DEFAULT_INDEPENDENT_WINDOWS },
  }
  const candidateOnlySummary = summarizeSoak(soakFixture, null, 'candidate-only', { windows: [] })
  const smokeSummary = summarizeSoak(soakFixture, null, 'smoke', { windows: [] })
  assertPostV62Case(
    candidateOnlySummary.allPassed
      && candidateOnlySummary.checks.some(check => check.id === 'rss:four-complete-five-minute-plateaus')
      && !candidateOnlySummary.checks.some(check => check.id === 'rss:median')
      && !smokeSummary.checks.some(check => check.id === 'rss:four-complete-five-minute-plateaus'),
    'candidate-only soak within-run gate self-test failed'
  )
  if (
    PRE_WORKLOAD_MIN_APP_AGE_MS < 60_000
    || RESIZE_DRAG_STEPS < 60
    || INDEPENDENT_ACTION_SAMPLE_COUNT < 20
  ) {
    throw new Error('equivalent-age and resize-sample workload self-test failed')
  }
  const zeroResourceDelta = resourceDelta({ listeners: 3, intervals: 2 }, { listeners: 3, intervals: 2 })
  if (!resourcesReturned(zeroResourceDelta) || resourcesReturned({ listeners: 1 })) {
    throw new Error('resource return self-test failed')
  }
  const systemMetrics = summarizeSystemMetricsValue({
    cpu: { available: true, totalPercent: 25, coreCount: 8 },
    mem: { totalBytes: 100, usedBytes: 60, availableBytes: 40, usedPercent: 60 },
    disk: { available: true, readRate: 10 },
    network: { available: false },
    gpu: { available: true, enginePercent: 5, name: 'GPU', memTotalBytes: 64 },
    degraded: ['network'],
  })
  if (!systemMetrics.contractPassed || !systemMetrics.capabilities.gpuMetadata) {
    throw new Error('system metrics continuity self-test failed')
  }
  const localClose = summarizeLocalCloseProbe({
    keydownAt: 100,
    stateReadyAt: 102,
    paintedAt: 112,
    longTasks: [{ duration: 125, startTime: 101 }],
  })
  let rejectedOutOfOrder = false
  try {
    summarizeLocalCloseProbe({ keydownAt: 100, stateReadyAt: 99, paintedAt: 110, longTasks: [] })
  } catch {
    rejectedOutOfOrder = true
  }
  if (localClose.closeMs !== 12 || localClose.stateReadyMs !== 2
    || localClose.longTasks.over100MsCount !== 1 || !rejectedOutOfOrder) {
    throw new Error('renderer-local close timing self-test failed')
  }
  const benchmarkWindowState = { native: { id: 7, rendererPid: 70, webContentsId: 17 } }
  const interactiveBenchmarkWindow = {
    destroyed: false,
    id: 7,
    minimized: false,
    rendererPid: 70,
    role: 'main-window',
    visible: true,
    webContentsId: 17,
  }
  const minimizedBenchmarkWindow = { ...interactiveBenchmarkWindow, minimized: true, visible: false }
  if (!benchmarkWindowStayedInteractive({ windows: [interactiveBenchmarkWindow] }, benchmarkWindowState)
    || !benchmarkWindowStayedAvailable({ windows: [minimizedBenchmarkWindow] }, benchmarkWindowState)
    || benchmarkWindowStayedInteractive({ windows: [minimizedBenchmarkWindow] }, benchmarkWindowState)) {
    throw new Error('benchmark window availability/interactivity self-test failed')
  }
  if (benchmarkWindowStayedAvailable({
    windows: [{ ...interactiveBenchmarkWindow, webContentsId: 18 }],
  }, benchmarkWindowState) || benchmarkWindowStayedAvailable({
    windows: [{ ...interactiveBenchmarkWindow, rendererPid: 71 }],
  }, benchmarkWindowState)) throw new Error('benchmark window exact-identity self-test failed')
  const independentWindowLifecycle = {
    windowId: 'popout-codex',
    tool: 'codex',
    expectedOpen: true,
    crashedAt: null,
    closedAt: null,
    identity: {
      browserWindowId: 8,
      webContentsId: 18,
      rendererPid: 80,
      rendererCreationTime: 800,
    },
  }
  const independentWindowSnapshot = {
    windows: [{ id: 8, webContentsId: 18, rendererPid: 80, url: 'file:///monitor.html?r8Popout=popout-codex' }],
    app: { rows: [{ pid: 80, creationTime: 800 }] },
  }
  const stableIndependentWindow = independentWindowLifecycleObservation(
    independentWindowSnapshot,
    [independentWindowLifecycle]
  )
  if (!stableIndependentWindow.allPassed || stableIndependentWindow.expectedCount !== 1) {
    throw new Error('independent window lifecycle stable-identity self-test failed')
  }
  const openingIndependentWindow = independentWindowLifecycleObservation(
    independentWindowSnapshot,
    [{ ...independentWindowLifecycle, windowId: null, expectedOpen: false, identity: null }]
  )
  if (!openingIndependentWindow.allPassed || openingIndependentWindow.expectedCount !== 0) {
    throw new Error('independent window lifecycle atomic-open self-test failed')
  }
  const missingIndependentWindow = independentWindowLifecycleObservation(
    { ...independentWindowSnapshot, windows: [] },
    [independentWindowLifecycle]
  )
  if (missingIndependentWindow.allPassed || missingIndependentWindow.rows[0]?.available !== false) {
    throw new Error('independent window lifecycle missing-window self-test failed')
  }
  const controlledRecycleSample = independentWindowSampleObservation(
    { ...independentWindowSnapshot, windows: [] },
    [independentWindowLifecycle],
    true
  )
  if (!controlledRecycleSample.allPassed
    || controlledRecycleSample.delegatedTo !== 'timestamped-soak-topology-audit'
    || controlledRecycleSample.expectedCount !== null) {
    throw new Error('deferred batch recycle ownership self-test failed')
  }
  const crashedIndependentWindow = independentWindowLifecycleObservation(
    independentWindowSnapshot,
    [{ ...independentWindowLifecycle, crashedAt: 900 }]
  )
  if (crashedIndependentWindow.allPassed || crashedIndependentWindow.rows[0]?.identityStable !== true) {
    throw new Error('independent window lifecycle crash self-test failed')
  }
  const replacedIndependentRenderer = independentWindowLifecycleObservation(
    {
      windows: [{ ...independentWindowSnapshot.windows[0], rendererPid: 81 }],
      app: { rows: [{ pid: 81, creationTime: 801 }] },
    },
    [independentWindowLifecycle]
  )
  if (replacedIndependentRenderer.allPassed || replacedIndependentRenderer.rows[0]?.identityStable !== false) {
    throw new Error('independent window lifecycle renderer-identity self-test failed')
  }
  const missingBenchmarkWindow = benchmarkWindowObservation({ windows: [] }, benchmarkWindowState)
  if (missingBenchmarkWindow.available || missingBenchmarkWindow.passed
    || missingBenchmarkWindow.expectedWindowId !== 7 || missingBenchmarkWindow.observed !== null) {
    throw new Error('benchmark window diagnostic self-test failed')
  }
  const beforeCorrection = benchmarkWindowInteractiveStateObservation({
    identityStable: true,
    native: {
      id: 7,
      minimized: true,
      rendererPid: 70,
      visible: false,
      webContentsId: 17,
    },
    renderer: { documentFocused: false, visibilityState: 'hidden' },
  }, benchmarkWindowState)
  const afterCorrection = benchmarkWindowInteractiveStateObservation({
    identityStable: true,
    native: {
      id: 7,
      minimized: false,
      rendererPid: 70,
      visible: true,
      webContentsId: 17,
    },
    renderer: { documentFocused: true, visibilityState: 'visible' },
  }, benchmarkWindowState)
  const unstableCorrectionState = benchmarkWindowInteractiveStateObservation({
    identityStable: false,
    native: afterCorrection.native,
    renderer: afterCorrection.renderer,
  }, benchmarkWindowState)
  if (unstableCorrectionState.available) throw new Error('atomic benchmark window identity self-test failed')
  const correction = {
    at: 100,
    label: 'self-test',
    before: beforeCorrection,
    after: afterCorrection,
    failure: null,
  }
  const completedWindowAudit = summarizeBenchmarkWindowStateAudit({
    activeExcursionIndex: null,
    budgetExceeded: null,
    corrections: [correction],
    excursions: [{
      startedAt: 100,
      startedLabel: 'sample',
      startedObservation: beforeCorrection,
      endedAt: 110,
      endedLabel: 'self-test:after',
      endedObservation: afterCorrection,
      durationMs: 10,
    }],
  }, REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET)
  if (!completedWindowAudit.allPassed || completedWindowAudit.correctionCount !== 1
    || completedWindowAudit.excursionCount !== 1) {
    throw new Error('completed benchmark window correction audit self-test failed')
  }
  const overBudgetWindowAudit = summarizeBenchmarkWindowStateAudit({
    activeExcursionIndex: null,
    budgetExceeded: { at: 111, label: 'exhausted', before: beforeCorrection },
    corrections: [correction, correction, correction],
    excursions: [],
  }, REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET)
  if (overBudgetWindowAudit.allPassed
    || overBudgetWindowAudit.reason !== 'benchmark window correction limit exceeded') {
    throw new Error('benchmark window correction budget self-test failed')
  }
  const openWindowAudit = summarizeBenchmarkWindowStateAudit({
    activeExcursionIndex: 0,
    budgetExceeded: null,
    corrections: [],
    excursions: [{
      startedAt: 100,
      startedLabel: 'sample',
      startedObservation: beforeCorrection,
      endedAt: null,
      endedLabel: null,
      endedObservation: null,
      durationMs: null,
    }],
  }, REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET)
  if (openWindowAudit.allPassed || openWindowAudit.reason !== 'benchmark window excursion remained open') {
    throw new Error('open benchmark window excursion self-test failed')
  }
  const baselineDefectRun = {
    allPassed: false,
    independent: { resourcesReturned: false, mainInteractionCompleted: true, mainInteractionPassed: false },
    semanticPreflight: null,
  }
  const candidateRun = {
    allPassed: true,
    independent: { resourcesReturned: true, mainInteractionCompleted: true, mainInteractionPassed: true },
    semanticPreflight: {
      resourcesReturned: true,
      domIdentityStable: true,
      singleMountedOwner: true,
      presentationSequence: ['docked', 'independent', 'recalled', 'docked'],
    },
  }
  if (!baselineDefectRun.independent.mainInteractionCompleted
    || changedRunZeroLossPassed(baselineDefectRun)
    || !changedRunZeroLossPassed(candidateRun)
    || fullTopologyBrowserWindowCyclePassed(baselineDefectRun.semanticPreflight)) {
    throw new Error('phase-scoped baseline/candidate zero-loss gate self-test failed')
  }
  const mainSource = main.toString()
  const waitForMainWindowCall = 'const page = await waitForMainWindow(electronApp)'
  const launchMetricsCall = 'const launchMetrics = await electronApp.evaluate(({ app }) => app.getAppMetrics())'
  if (mainSource.split(waitForMainWindowCall).length !== 2
    || mainSource.split(launchMetricsCall).length !== 2
    || mainSource.indexOf(waitForMainWindowCall) > mainSource.indexOf(launchMetricsCall)) {
    throw new Error('main-window readiness must precede the first Electron main-process evaluation')
  }
  return { allPassed: true, caseCount: 96 + postV62CaseCount }
}

async function main() {
  const argv = process.argv.slice(2)
  const evidenceRequest = repositoryEvidenceRequest(argv)
  if (evidenceRequest !== null) {
    const repository = repositoryEvidence(evidenceRequest.root)
    const rootRunner = runnerEvidenceAtRoot(evidenceRequest.root)
    const gate = registeredRepositoryEvidenceGate(
      evidenceRequest,
      repository,
      rootRunner,
      runnerEvidence()
    )
    console.log(JSON.stringify({
      allPassed: true,
      gate,
      repository,
      runner: rootRunner,
    }, null, 2))
    return
  }
  const args = parseArgs(argv)
  const finalizationResponseLossSmoke = finalizationResponseLossSmokeRequested(argv)
  if (args['self-test']) {
    const synchronous = assertSelfTest()
    const committedFrameProductionPaths = await assertCommittedFrameProductionPathsSelfTest()
    const heartbeatNaturalCompletion = await assertRunnerHeartbeatNaturalCompletionSelfTest()
    const responseLossLifecycle = await assertResponseLossHarnessLifecycleSelfTest()
    const cleanupFallback = await assertDisposedCleanupFallbackSelfTest()
    const failureStopCleanup = await assertFailureStopCleanupAuditSelfTest()
    console.log(JSON.stringify({
      allPassed: synchronous.allPassed
        && committedFrameProductionPaths.allPassed
        && heartbeatNaturalCompletion.allPassed
        && responseLossLifecycle.allPassed
        && cleanupFallback.allPassed
        && failureStopCleanup.allPassed,
      caseCount: synchronous.caseCount
        + committedFrameProductionPaths.caseCount
        + heartbeatNaturalCompletion.caseCount
        + responseLossLifecycle.caseCount
        + cleanupFallback.caseCount
        + failureStopCleanup.caseCount,
    }, null, 2))
    return
  }
  if (args['freeze-manifest']) {
    freezeExperiment(args)
    return
  }
  if (args.compare) {
    runComparison(args)
    return
  }
  const comparativeSoak = args.soak === true
  const candidateOnlySoak = args['candidate-only-soak'] === true
  const soakMode = comparativeSoak || candidateOnlySoak
  const soakSmoke = args['soak-smoke'] === true
  const diagnosticMode = args.diagnostic === true
  if (comparativeSoak && candidateOnlySoak) throw new Error('--soak and --candidate-only-soak are mutually exclusive')
  if (soakSmoke && !comparativeSoak) throw new Error('--soak-smoke requires --soak')
  if (diagnosticMode && soakMode) throw new Error('--diagnostic cannot be combined with --soak')
  const soakProofMode = soakSmoke ? 'smoke' : candidateOnlySoak ? 'candidate-only' : 'comparative'
  const phase = finalizationResponseLossSmoke ? 'changed' : String(args.phase ?? '')
  if (phase !== 'baseline' && phase !== 'changed') throw new Error('--phase must be baseline or changed')
  if (soakMode && phase !== 'changed') throw new Error('--soak is a changed-build proof and requires --phase changed')
  if (diagnosticMode && phase !== 'changed') throw new Error('--diagnostic is a strict changed-build pre-freeze check')
  const attempt = soakMode || diagnosticMode || finalizationResponseLossSmoke ? null : attemptContract(args, phase)
  const runId = finalizationResponseLossSmoke
    ? FINALIZATION_RESPONSE_LOSS_SMOKE_RUN_ID
    : soakMode || diagnosticMode
      ? String(args['run-id'] ?? '').trim()
      : attempt.runId
  if ((soakMode || diagnosticMode || finalizationResponseLossSmoke)
    && !/^[a-z0-9][a-z0-9._-]{2,80}$/iu.test(runId)) {
    throw new Error('--run-id is required for soak/diagnostic mode and must be filename-safe')
  }
  if (diagnosticMode && runId !== CONFIRMATORY_DIAGNOSTIC_RUN_ID) {
    throw new Error(`--run-id must equal ${CONFIRMATORY_DIAGNOSTIC_RUN_ID} for the unique strict diagnostic`)
  }
  if (soakSmoke && (phase !== 'changed' || runId !== CLEANUP_SMOKE_RUN_ID)) {
    throw new Error(`--soak-smoke requires --phase changed and --run-id ${CLEANUP_SMOKE_RUN_ID}`)
  }
  if (candidateOnlySoak && runId !== CANDIDATE_ONLY_SOAK_RUN_ID) {
    throw new Error(`--run-id must equal ${CANDIDATE_ONLY_SOAK_RUN_ID} for the candidate-only soak`)
  }
  if (comparativeSoak && !soakSmoke && runId !== `${CONFIRMATORY_EXPERIMENT_ID}-soak`) {
    throw new Error(`--run-id must equal ${CONFIRMATORY_EXPERIMENT_ID}-soak for the confirmatory soak`)
  }
  const frozenExperiment = soakSmoke || candidateOnlySoak || diagnosticMode || finalizationResponseLossSmoke
    ? null
    : loadFrozenExperiment(args['experiment-manifest'])
  const reportSchemaVersion = finalizationResponseLossSmoke
    ? `${SCHEMA_VERSION}-finalization-response-loss-smoke-v1`
    : candidateOnlySoak
      ? `${SCHEMA_VERSION}-candidate-only-soak-v1`
      : soakMode
        ? `${SCHEMA_VERSION}-soak-v1`
    : diagnosticMode
      ? `${SCHEMA_VERSION}-diagnostic-v1`
      : SCHEMA_VERSION
  const frozenSlot = attempt
    ? frozenExperiment.manifest.slots.find(slot => slot.runId === attempt.runId)
    : null
  if (attempt && !frozenSlot) throw new Error(`Frozen experiment does not contain ${attempt.runId}`)
  const canonicalReportPath = finalizationResponseLossSmoke
    ? finalizationResponseLossSmokePaths().reportPath
    : frozenSlot?.reportPath
    ?? (frozenExperiment
      ? resolve(frozenExperiment.manifest.artifactDirectory, `${runId}.json`)
      : resolve(`artifacts/r9-floating-surface-performance/${runId}.json`))
  const reportPath = resolve(String(args.report ?? canonicalReportPath))
  if (existsSync(reportPath)) throw new Error(`Refusing to overwrite immutable report: ${reportPath}`)
  if (basename(reportPath) !== `${runId}.json`) throw new Error(`--report filename must equal ${runId}.json`)
  if (reportPath !== canonicalReportPath) throw new Error(`--report must use the frozen slot path ${canonicalReportPath}`)
  const responseLossSmokePaths = finalizationResponseLossSmoke ? finalizationResponseLossSmokePaths() : null
  if (responseLossSmokePaths && existsSync(responseLossSmokePaths.claimPath)) {
    throw new Error(`Refusing to reuse one-shot response-loss claim: ${responseLossSmokePaths.claimPath}`)
  }

  const seed = fixedPositiveInteger(args.seed, DEFAULT_SEED, '--seed')
  const independentWindowCount = fixedPositiveInteger(args['independent-windows'], DEFAULT_INDEPENDENT_WINDOWS, '--independent-windows')
  const rssWarmupSampleCount = fixedPositiveInteger(args['rss-warmup-sample-count'], DEFAULT_RSS_WARMUP_SAMPLE_COUNT, '--rss-warmup-sample-count')
  const sampleCount = fixedPositiveInteger(args['sample-count'], DEFAULT_SAMPLE_COUNT, '--sample-count')
  const sampleIntervalMs = fixedPositiveInteger(args['sample-interval-ms'], DEFAULT_SAMPLE_INTERVAL_MS, '--sample-interval-ms')
  const soakProtocol = soakMode
    ? {
        ...(soakSmoke
          ? SOAK_SMOKE_PROTOCOL
          : {
              warmupMs: SOAK_WARMUP_MS,
              mixedMs: SOAK_MIXED_MS,
              sampleIntervalMs: SOAK_SAMPLE_INTERVAL_MS,
              actionIntervalMs: SOAK_ACTION_INTERVAL_MS,
              recycleEvery: SOAK_RECYCLE_EVERY,
            }),
        independentWindowCount,
      }
    : null
  const maxMainContextRecoveriesPerRun = finalizationResponseLossSmoke
    ? 0
    : soakMode && !soakSmoke
      ? SOAK_MAIN_CONTEXT_RECOVERY_BUDGET
      : REGULAR_MAIN_CONTEXT_RECOVERY_BUDGET
  const maxRendererResponseLossRecoveriesPerRun = finalizationResponseLossSmoke ? 1 : 0
  const maxBenchmarkWindowStateCorrectionsPerRun = finalizationResponseLossSmoke
    ? 0
    : soakMode && !soakSmoke
      ? SOAK_BENCHMARK_WINDOW_CORRECTION_BUDGET
      : REGULAR_BENCHMARK_WINDOW_CORRECTION_BUDGET
  const launchStartedAtMs = Date.now()
  const startedAt = new Date(launchStartedAtMs).toISOString()
  const runner = runnerEvidence()
  const launch = {
    appMain: APP_MAIN,
    electronArgs: [APP_MAIN],
    environmentOverrides: {
      DEVHUB_R8_POPOUT_PROCESS_REUSE: '1',
      DEVHUB_R8_POPOUT_RSS_ASSERT: '1',
      DEVHUB_USER_DATA_DIR: '<isolated-per-run>',
    },
    isolatedUserData: true,
    independentWindowCount,
    independentSurface: 'monitor-tool',
    firstLaunchDoneSeeded: true,
    processReuse: true,
    rssReleaseAssertion: true,
    rssWarmupSampleCount: soakMode || finalizationResponseLossSmoke ? null : rssWarmupSampleCount,
    rssWarmupWindowMs: soakMode || finalizationResponseLossSmoke ? null : rssWarmupSampleCount * sampleIntervalMs,
    sampleCount: finalizationResponseLossSmoke
      ? FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT
      : soakMode ? null : sampleCount,
    sampleIntervalMs: finalizationResponseLossSmoke
      ? FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS
      : soakMode ? null : sampleIntervalMs,
    memorySamplerMode: MEMORY_SAMPLER_MODE,
    memorySamplerTransportMode: MEMORY_SAMPLER_TRANSPORT_MODE,
    runnerHeartbeatMode: RUNNER_HEARTBEAT_MODE,
    mainProcessGcEntryLimit: MAIN_PROCESS_GC_ENTRY_LIMIT,
    memorySamplerDrainIntervalMs: MEMORY_SAMPLER_DRAIN_INTERVAL_MS,
    memorySamplerUsedTokenLimit: MEMORY_SAMPLER_USED_TOKEN_LIMIT,
    sampleLateToleranceMs: SAMPLE_LATE_TOLERANCE_MS,
    sampleLateHardLimitMs: SAMPLE_LATE_HARD_LIMIT_MS,
    sampleLateOutlierRatio: SAMPLE_LATE_OUTLIER_RATIO,
    sampleWindowMs: finalizationResponseLossSmoke
      ? FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_COUNT * FINALIZATION_RESPONSE_LOSS_SMOKE_SAMPLE_INTERVAL_MS
      : soakMode ? null : sampleCount * sampleIntervalMs,
    finalizationResponseLossInjection: finalizationResponseLossSmoke
      ? FINALIZATION_RESPONSE_LOSS_TRANSPORT
      : null,
    systemMetricsSampleCount: SYSTEM_METRICS_SAMPLE_COUNT,
    systemMetricsSampleIntervalMs: SYSTEM_METRICS_SAMPLE_INTERVAL_MS,
    soakProtocol,
    settleMs: DEFAULT_SETTLE_MS,
    preWorkloadMinAppAgeMs: PRE_WORKLOAD_MIN_APP_AGE_MS,
    resizeDragSteps: RESIZE_DRAG_STEPS,
    topologyBrowserWindowActionSampleCount: TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT,
    independentActionSampleCount: INDEPENDENT_ACTION_SAMPLE_COUNT,
    soakActionLateToleranceMs: SOAK_ACTION_LATE_TOLERANCE_MS,
    maxMainContextRecoveriesPerRun,
    maxRendererResponseLossRecoveriesPerRun,
    maxBenchmarkWindowStateCorrectionsPerRun,
  }
  const runContext = {
    mainPid: null,
    mainProcessIdentity: null,
    launcherProcessIdentity: null,
    ownedProcesses: [],
    electronClosePromise: null,
    mainContextRecoveryCount: 0,
    maxMainContextRecoveriesPerRun,
    rendererResponseLossRecoveryCount: 0,
    maxRendererResponseLossRecoveriesPerRun,
    snapshotAttempts: [],
    memorySamplerAudits: [],
    memorySamplerCleanupAudits: [],
    captureFailureAudits: [],
    independentWindowLifecycles: [],
    finalizationResponseLossInjectionLabel: finalizationResponseLossSmoke
      ? FINALIZATION_RESPONSE_LOSS_SMOKE_LABEL
      : null,
    allowMainContextRecovery: true,
    allowSnapshotRetry: soakSmoke,
    maxBenchmarkWindowStateCorrectionsPerRun,
    benchmarkWindowStateAudit: {
      activeExcursionIndex: null,
      budgetExceeded: null,
      corrections: [],
      excursions: [],
    },
  }
  let userDataDir = null
  let electronApp = null
  let launcherProcess = null
  let git = null
  let source = null
  let build = null
  let runtime = {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    launcherPid: null,
    launcherCreationTime: null,
    mainPid: null,
    mainCreationTime: null,
  }
  let runtimeMainIdentity = {
    allPassed: false,
    source: 'app.getAppMetrics:Browser + Get-Process:StartTime',
    browser: null,
    browserOs: null,
    launcher: null,
    checks: null,
  }
  let sourceIntegrity = {
    verified: false,
    observedAfterRunner: null,
    observedAfterGit: null,
    runnerStable: null,
    sourceStable: null,
    buildStable: null,
    gitStable: null,
    observedBeforeReportRunner: null,
    observedBeforeReportGit: null,
    allPassed: null,
  }
  let soakBudget = null
  let result = null
  let experimentLockDescriptor = null
  let attemptClaim = null
  let responseLossSmokeClaim = null
  let registeredRepositoryEvidence = null
  let cleanup = { allPassed: false, electron: null, electronAttempts: [], userDataRemoved: false }
  const cleanupBeforeReport = async () => {
    if (electronApp) {
      while (cleanup.electronAttempts.length < 2 && cleanup.electron?.allPassed !== true) {
        if (cleanup.electronAttempts.length > 0) await sleep(250)
        let electronCleanup
        try {
          electronCleanup = await closeElectronApp(electronApp, launcherProcess, runContext)
        } catch (error) {
          electronCleanup = { allPassed: false, failure: errorRecord(error) }
        }
        cleanup.electronAttempts.push(electronCleanup)
        cleanup.electron = electronCleanup
      }
      if (cleanup.electron?.allPassed === true) {
        electronApp = null
        launcherProcess = null
      }
    } else if (cleanup.electron === null) {
      cleanup.electron = { allPassed: true, notLaunched: true }
    }
    if (userDataDir && cleanup.electron.allPassed === true) {
      removeRunDirectory(userDataDir)
      cleanup.userDataRemoved = !existsSync(userDataDir)
      if (cleanup.userDataRemoved) userDataDir = null
    } else if (!userDataDir) {
      cleanup.userDataRemoved = true
    }
    cleanup.allPassed = cleanup.electron.allPassed === true && cleanup.userDataRemoved
    if (!cleanup.allPassed) throw new Error('E_BENCH_CLEANUP:run resources did not fully return')
    return cleanup
  }
  try {
    if (!existsSync(APP_MAIN)) throw new Error(`Missing ${APP_MAIN}; run pnpm build first`)
    if (frozenExperiment) {
      experimentLockDescriptor = acquireExperimentLock(frozenExperiment.manifest, runId)
      if (attempt) attemptClaim = claimAttemptSlot(frozenExperiment.manifest, attempt)
    }
    const evidenceBefore = repositoryEvidence()
    git = evidenceBefore.git
    const sourceBefore = evidenceBefore.source
    source = sourceBefore
    const buildBefore = evidenceBefore.build
    build = buildBefore
    if (finalizationResponseLossSmoke) {
      const startRegisteredEvidence = registeredRepositoryEvidenceGate({
        root: process.cwd(),
        role: 'candidate',
        expectedRunnerSha256: runner.sha256,
      }, evidenceBefore, runnerEvidenceAtRoot(process.cwd()), runner)
      registeredRepositoryEvidence = {
        start: startRegisteredEvidence,
        beforeReport: null,
        stableBeforeReport: false,
      }
      responseLossSmokeClaim = writeImmutableJson(responseLossSmokePaths.claimPath, {
        schemaVersion: `${SCHEMA_VERSION}-finalization-response-loss-claim-v1`,
        runId,
        status: 'claimed',
        oneShot: true,
        proofEligible: false,
        claimedAt: new Date().toISOString(),
        command: [
          'node',
          'scripts/verify-r9-floating-surface-performance.mjs',
          '--finalization-response-loss-smoke',
        ],
        runner,
        identity: frozenPhaseIdentity(evidenceBefore),
        registeredRepositoryEvidence: startRegisteredEvidence,
      })
    }
    if (frozenExperiment) verifyFrozenPhase(frozenExperiment.manifest, phase, evidenceBefore, runner)
    if (comparativeSoak && !soakSmoke) {
      soakBudget = loadSoakBudget(args['comparison-report'], {
        git,
        source: sourceBefore,
        build: buildBefore,
        runner,
        experimentManifest: frozenExperiment.manifest,
      })
    }
    userDataDir = mkdtempSync(join(tmpdir(), `devhub-floating-surface-${phase}-`))
    writeFileSync(join(userDataDir, 'devhub-config.json'), `${JSON.stringify({ settings: { firstLaunchDone: true } })}\n`, 'utf8')
    const titlePrefix = benchmarkTitlePrefix(runId)
    electronApp = await electron.launch({
      args: [APP_MAIN],
      env: {
        ...process.env,
        DEVHUB_USER_DATA_DIR: userDataDir,
        DEVHUB_R8_POPOUT_PROCESS_REUSE: '1',
        DEVHUB_R8_POPOUT_RSS_ASSERT: '1',
      },
    })
    launcherProcess = electronApp.process()
    if (!finalizationResponseLossSmoke) {
      await electronApp.context().addInitScript(rendererInstrumentationInstaller)
    }
    const page = await waitForMainWindow(electronApp)
    const launchMetrics = await electronApp.evaluate(({ app }) => app.getAppMetrics())
    const actualMainIdentity = mainProcessIdentity(launchMetrics)
    const launcherPid = Number(launcherProcess?.pid)
    if (!Number.isInteger(launcherPid) || launcherPid <= 0
      || launcherProcess?.exitCode !== null || !processIsAlive(launcherPid)) {
      throw new Error('E_PROCESS_BIRTH_IDENTITY:launcher exited before OS identity capture')
    }
    const osIdentities = queryWindowsProcessIdentities([launcherPid, actualMainIdentity.pid])
    if (launcherProcess?.exitCode !== null || !processIsAlive(launcherPid)) {
      throw new Error('E_PROCESS_BIRTH_IDENTITY:launcher exited during OS identity capture')
    }
    runtimeMainIdentity = summarizeRuntimeMainIdentity(launchMetrics, launcherPid, osIdentities)
    runContext.mainPid = actualMainIdentity.pid
    runContext.mainProcessIdentity = actualMainIdentity
    runContext.launcherProcessIdentity = runtimeMainIdentity.launcher
    rememberOwnedProcesses(runContext, launchMetrics)
    runtime = {
      ...runtime,
      launcherPid,
      launcherCreationTime: runtimeMainIdentity.launcher?.creationTime ?? null,
      mainPid: actualMainIdentity.pid,
      mainCreationTime: actualMainIdentity.creationTime,
    }
    if (!runtimeMainIdentity.allPassed) {
      throw new Error('E_PROCESS_BIRTH_IDENTITY:launcher and Electron Browser identities were not independently proven')
    }
    if (finalizationResponseLossSmoke) {
      result = {
        finalizationResponseLoss: await exerciseFinalizationResponseLossSmoke(electronApp, runContext),
      }
    } else {
      await installRendererInstrumentationBeforeApp(page)
    await page.waitForSelector('#root', { timeout: 15_000 })
    await sleep(DEFAULT_SETTLE_MS)
    await ensureMainWindowInteractive(electronApp, page, { setBenchmarkBounds: true })
    const mainWindow = await electronApp.browserWindow(page)
    const benchmarkWindowState = await readMainWindowInteractiveState(mainWindow, page)
    const instrumentedReadyWindowState = await conditionBenchmarkWindowForInteraction(
      electronApp,
      page,
      runContext,
      benchmarkWindowState,
      'instrumented-ready'
    )
    const instrumentedReadyAtMs = Date.now()
    await warmTopologyBrowserWindow(electronApp, page)
    const beforeSystemMetricsWindowState = await conditionBenchmarkWindowForInteraction(
      electronApp,
      page,
      runContext,
      benchmarkWindowState,
      'system-metrics-start'
    )
    const systemMetrics = await exerciseSystemMetrics(
      electronApp,
      page,
      runContext,
      benchmarkWindowState,
      phase
    )
    const preWorkloadWaitMs = Math.max(0, PRE_WORKLOAD_MIN_APP_AGE_MS - (Date.now() - instrumentedReadyAtMs))
    if (preWorkloadWaitMs > 0) await sleep(preWorkloadWaitMs)
    const preWorkload = {
      minAppAgeMs: PRE_WORKLOAD_MIN_APP_AGE_MS,
      waitedMs: preWorkloadWaitMs,
      measuredAppAgeMs: Date.now() - instrumentedReadyAtMs,
      measuredFrom: 'instrumented-renderer-ready',
    }
    const beforeWorkloadWindowState = await conditionBenchmarkWindowForInteraction(
      electronApp,
      page,
      runContext,
      benchmarkWindowState,
      'workload-start'
    )
    const benchmarkWindowStates = {
      reference: benchmarkWindowState,
      instrumentedReady: instrumentedReadyWindowState,
      beforeSystemMetrics: beforeSystemMetricsWindowState,
      beforeWorkload: beforeWorkloadWindowState,
    }
    const appBefore = await appSnapshot(electronApp, 'app-before', runContext)
    if (!benchmarkWindowStayedInteractive(appBefore, benchmarkWindowState)) {
      throw new Error('E_BENCH_WINDOW_STATE:main window became minimized or hidden before the measured workload')
    }
    if (soakMode) {
      const soak = await exerciseSoak(
        electronApp,
        page,
        independentWindowCount,
        titlePrefix,
        soakProtocol,
        appBefore,
        benchmarkWindowState,
        runContext
      )
      result = { benchmarkWindowState: benchmarkWindowStates, preWorkload, topology: { appBefore, appFinal: soak.appFinal }, systemMetrics, soak }
    } else {
      await conditionBenchmarkWindowForInteraction(
        electronApp,
        page,
        runContext,
        benchmarkWindowState,
        'regular-topology-browserwindow'
      )
      const local = await exerciseTopologyBrowserWindow(electronApp, page)
      const semanticPreflight = phase === 'changed'
        ? await exerciseTopologyBrowserWindowCycle(
            electronApp,
            page,
            0,
            runContext,
            benchmarkWindowState
          )
        : null
      const appAfterLocal = await appSnapshot(electronApp, 'app-after-local', runContext)
      const mainWindowStayedInteractive = benchmarkWindowStayedInteractive(appAfterLocal, benchmarkWindowState)
      const independent = await exerciseIndependentWindows(
        electronApp,
        page,
        independentWindowCount,
        titlePrefix,
        rssWarmupSampleCount,
        sampleCount,
        sampleIntervalMs,
        runContext,
        benchmarkWindowState,
        phase
      )
      await conditionBenchmarkWindowForInteraction(
        electronApp,
        page,
        runContext,
        benchmarkWindowState,
        'regular-final-state'
      )
      const appFinal = await appSnapshot(electronApp, 'app-final', runContext)
      const localWindowDelta = appAfterLocal.windows.length - appBefore.windows.length
      const localRendererPidDelta = appAfterLocal.app.rendererPids.filter(pid => !appBefore.app.rendererPids.includes(pid))
      const returnDelta = resourceDelta(local.snapshots.before.resources, local.snapshots.closed.resources)
      result = {
        benchmarkWindowState: benchmarkWindowStates,
        preWorkload,
        topology: { appBefore, appAfterLocal, appFinal },
        systemMetrics,
        local: {
          ...local,
          browserWindowDelta: localWindowDelta,
          rendererPidDelta: localRendererPidDelta,
          resourceReturnDelta: returnDelta,
          mainWindowStayedInteractive,
          processTruthPassed: localWindowDelta === 0 && localRendererPidDelta.length === 0 && mainWindowStayedInteractive,
        },
        semanticPreflight,
        independent,
      }
      }
    }

    const gitAfter = {
      root: runGit(['rev-parse', '--show-toplevel']).trim().replaceAll('\\', '/'),
      branch: runGit(['branch', '--show-current']).trim(),
      head: runGit(['rev-parse', 'HEAD']).trim(),
      scopedDirty: scopedDirtyEvidence(),
    }
    const sourceAfter = sourceManifest()
    const buildAfter = runtimeBuildManifest()
    const runnerAfter = runnerEvidence()
    source = { ...sourceBefore, verifiedAfterManifestSha256: sourceAfter.manifestSha256 }
    build = { ...buildBefore, verifiedAfterManifestSha256: buildAfter.manifestSha256 }
    sourceIntegrity = {
      verified: true,
      observedAfterRunner: runnerAfter,
      observedAfterGit: gitAfter,
      runnerStable: JSON.stringify(runnerAfter) === JSON.stringify(runner),
      sourceStable: sourceAfter.manifestSha256 === sourceBefore.manifestSha256,
      buildStable: buildAfter.manifestSha256 === buildBefore.manifestSha256,
      gitStable: JSON.stringify(gitAfter) === JSON.stringify(git),
      allPassed: false,
    }
    sourceIntegrity.allPassed = sourceIntegrity.runnerStable
      && sourceIntegrity.sourceStable
      && sourceIntegrity.buildStable
      && sourceIntegrity.gitStable
    if (!sourceIntegrity.allPassed) throw new Error('E_SOURCE_DRIFT:runner, build, or scoped source changed during measurement')
    await cleanupBeforeReport()
    const finalEvidence = repositoryEvidence()
    const finalRunner = runnerEvidence()
    if (finalizationResponseLossSmoke) {
      const beforeReportRegisteredEvidence = registeredRepositoryEvidenceGate({
        root: process.cwd(),
        role: 'candidate',
        expectedRunnerSha256: runner.sha256,
      }, finalEvidence, runnerEvidenceAtRoot(process.cwd()), finalRunner)
      registeredRepositoryEvidence = {
        ...registeredRepositoryEvidence,
        beforeReport: beforeReportRegisteredEvidence,
        stableBeforeReport: JSON.stringify(registeredRepositoryEvidence.start)
          === JSON.stringify(beforeReportRegisteredEvidence),
      }
      if (!registeredRepositoryEvidence.stableBeforeReport) {
        throw new Error('E_BENCH_REGISTERED_REPOSITORY_EVIDENCE:fresh-root identity changed before report')
      }
    }
    const beforeReportIntegrity = {
      observedBeforeReportRunner: finalRunner,
      observedBeforeReportGit: finalEvidence.git,
      beforeReportRunnerStable: JSON.stringify(finalRunner) === JSON.stringify(runner),
      beforeReportSourceStable: finalEvidence.source.manifestSha256 === sourceBefore.manifestSha256,
      beforeReportBuildStable: finalEvidence.build.manifestSha256 === buildBefore.manifestSha256,
      beforeReportGitStable: JSON.stringify(finalEvidence.git) === JSON.stringify(git),
    }
    source = {
      ...source,
      verifiedBeforeReportManifestSha256: finalEvidence.source.manifestSha256,
    }
    build = {
      ...build,
      verifiedBeforeReportManifestSha256: finalEvidence.build.manifestSha256,
    }
    sourceIntegrity = { ...sourceIntegrity, ...beforeReportIntegrity }
    sourceIntegrity.allPassed = sourceIntegrity.allPassed
      && beforeReportIntegrity.beforeReportRunnerStable
      && beforeReportIntegrity.beforeReportSourceStable
      && beforeReportIntegrity.beforeReportBuildStable
      && beforeReportIntegrity.beforeReportGitStable
    if (!sourceIntegrity.allPassed) {
      throw new Error('E_SOURCE_DRIFT:runner, build, or scoped source changed before immutable report write')
    }
    const smokeClaim = finalizationResponseLossSmoke
      ? (() => {
          const bytes = readFileSync(responseLossSmokePaths.claimPath)
          const record = JSON.parse(bytes.toString('utf8'))
          return {
            path: relative(process.cwd(), responseLossSmokePaths.claimPath).replaceAll('\\', '/'),
            record,
            stableBeforeReport: JSON.stringify(record) === JSON.stringify(responseLossSmokeClaim),
            fileSha256: sha256(bytes),
          }
        })()
      : null
    const snapshotTransport = summarizeSnapshotTransport(
      runContext.snapshotAttempts,
      runContext.maxMainContextRecoveriesPerRun,
      runContext.maxRendererResponseLossRecoveriesPerRun
    )
    const benchmarkWindowStateAudit = summarizeBenchmarkWindowStateAudit(
      runContext.benchmarkWindowStateAudit,
      runContext.maxBenchmarkWindowStateCorrectionsPerRun
    )
    const expectedMemorySamplerAuditCount = finalizationResponseLossSmoke ? 1 : 2
    const memorySamplerAuditsPassed = runContext.memorySamplerAudits.length === expectedMemorySamplerAuditCount
      && runContext.memorySamplerAudits.every(audit => audit.allPassed)

    if (finalizationResponseLossSmoke) {
      const reportBody = {
        schemaVersion: reportSchemaVersion,
        runId,
        phase,
        mode: 'finalization-response-loss-integration-smoke',
        proofEligible: false,
        attempt: null,
        startedAt,
        finishedAt: new Date().toISOString(),
        complete: true,
        allPassed: true,
        seed,
        git,
        source,
        runner,
        build,
        runtime,
        runtimeMainIdentity,
        sourceIntegrity,
        registeredRepositoryEvidence,
        smokeClaim,
        cleanup,
        snapshotAttempts: runContext.snapshotAttempts,
        memorySamplerAudits: runContext.memorySamplerAudits,
        memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
        captureFailureAudits: runContext.captureFailureAudits,
        memorySamplerAuditsPassed,
        independentWindowLifecycles: runContext.independentWindowLifecycles,
        snapshotTransport,
        benchmarkWindowStateAudit,
        launch,
        ...result,
        selfTest: assertSelfTest(),
      }
      reportBody.allPassed = finalizationResponseLossSmokeIsProven(reportBody, runner)
      const report = writeImmutableJson(reportPath, reportBody)
      console.log(JSON.stringify({
        complete: report.complete,
        allPassed: report.allPassed,
        proofEligible: report.proofEligible,
        report: reportPath,
        reportSha256: report.reportSha256,
        claim: smokeClaim.path,
        claimSha256: smokeClaim.fileSha256,
        runId,
      }, null, 2))
      if (!report.allPassed) process.exitCode = 1
      return
    }

    if (soakMode) {
      const soakSummary = summarizeSoak(result.soak, soakBudget, soakProofMode, result.topology.appBefore)
      const report = writeImmutableJson(reportPath, {
        schemaVersion: reportSchemaVersion,
        runId,
        phase,
        mode: soakSmoke ? 'soak-smoke' : candidateOnlySoak ? 'candidate-only-soak' : 'soak-proof',
        proofEligible: comparativeSoak && !soakSmoke,
        startedAt,
        finishedAt: new Date().toISOString(),
        complete: true,
        allPassed: cleanup.allPassed
          && runtimeMainIdentity.allPassed
          && snapshotTransport.allPassed
          && benchmarkWindowStateAudit.allPassed
          && memorySamplerAuditsPassed
          && soakMemorySamplerAuditsPass({
            launch,
            runtimeMainIdentity,
            memorySamplerAudits: runContext.memorySamplerAudits,
            memorySamplerAuditsPassed,
            memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
            captureFailureAudits: runContext.captureFailureAudits,
            snapshotAttempts: runContext.snapshotAttempts,
          })
          && soakSummary.allPassed
          && result.systemMetrics.allPassed,
        seed,
        git,
        source,
        runner,
        build,
        runtime,
        runtimeMainIdentity,
        sourceIntegrity,
        experimentManifest: frozenExperiment
          ? { path: frozenExperiment.path, reportSha256: frozenExperiment.manifest.reportSha256 }
          : null,
        cleanup,
        snapshotAttempts: runContext.snapshotAttempts,
        memorySamplerAudits: runContext.memorySamplerAudits,
        memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
        captureFailureAudits: runContext.captureFailureAudits,
        memorySamplerAuditsPassed,
        independentWindowLifecycles: runContext.independentWindowLifecycles,
        snapshotTransport,
        benchmarkWindowStateAudit,
        launch,
        comparisonBudget: soakBudget,
        evidenceScope: {
          comparativeBaselineApplied: comparativeSoak && !soakSmoke,
          withinRunResourceGateApplied: !soakSmoke,
          limitation: candidateOnlySoak
            ? 'No comparable pre-change baseline is available; this report makes no comparative performance claim.'
            : null,
        },
        frozenCandidateFormulas: {
          rssMedianP95: comparativeSoak && !soakSmoke ? 'candidate <= baseline * 1.05 + 16MiB' : null,
          rssSlopeCiUpper: comparativeSoak && !soakSmoke
            ? 'candidate <= max(0.5MiB/min, baselineUpper + 0.25MiB/min)'
            : null,
          privateBytes: 'diagnostic only; retained beside the PRD working-set RSS gate',
          rssFinalFiveMinuteMedian: 'final five-minute median <= first five-minute median + 16MiB',
          rssFiveMinutePlateaus: 'four five-minute plateaus and not strictly increasing',
          transientResources: 'candidate delta == 0',
          systemMetricsP95: `candidate run p95 <= ${SYSTEM_METRICS_MAX_P95_MS}ms`,
        },
        ...result,
        soakSummary,
        selfTest: assertSelfTest(),
      })
      console.log(JSON.stringify({
        complete: report.complete,
        allPassed: report.allPassed,
        proofEligible: report.proofEligible,
        localCycleCount: report.soak.localCycles.length,
        independentRecycleCount: report.soak.independentRecycles.length,
        report: reportPath,
        reportSha256: report.reportSha256,
        runId,
      }, null, 2))
      if (!report.allPassed) process.exitCode = 1
      return
    }

    const transientResourcesReturned = resourcesReturned(result.local.resourceReturnDelta)
    const report = writeImmutableJson(reportPath, {
      schemaVersion: reportSchemaVersion,
      runId,
      phase,
      mode: diagnosticMode ? 'diagnostic' : 'fixed-attempt',
      proofEligible: !diagnosticMode,
      attempt,
      startedAt,
      finishedAt: new Date().toISOString(),
      complete: true,
      allPassed: cleanup.allPassed
        && runtimeMainIdentity.allPassed
        && snapshotTransport.allPassed
        && benchmarkWindowStateAudit.allPassed
        && memorySamplerAuditsPassed
        && regularMemorySamplerAuditsPass({
          launch,
          runtimeMainIdentity,
          memorySamplerAudits: runContext.memorySamplerAudits,
          memorySamplerAuditsPassed,
          memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
          captureFailureAudits: runContext.captureFailureAudits,
          snapshotAttempts: runContext.snapshotAttempts,
        })
        && result.local.processTruthPassed
        && transientResourcesReturned
        && result.local.browserPopoutRecordDelta === 0
        && result.local.singleMountedOwnerAcrossTransition
        && result.local.domIdentityStableAcrossCycle
        && memoryEvidenceIsAdmissible(phase, result.independent.memoryEvidence)
        && result.independent.resourcesReturned
        && result.independent.mainInteractionPassed
        && (phase !== 'changed' || fullTopologyBrowserWindowCyclePassed(result.semanticPreflight))
        && result.systemMetrics.allPassed,
      seed,
      git,
      source,
      runner,
      build,
      runtime,
      runtimeMainIdentity,
      sourceIntegrity,
      experimentManifest: frozenExperiment
        ? { path: frozenExperiment.path, reportSha256: frozenExperiment.manifest.reportSha256 }
        : null,
      attemptClaim,
      cleanup,
      snapshotAttempts: runContext.snapshotAttempts,
      memorySamplerAudits: runContext.memorySamplerAudits,
      memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
      captureFailureAudits: runContext.captureFailureAudits,
      memorySamplerAuditsPassed,
      independentWindowLifecycles: runContext.independentWindowLifecycles,
      snapshotTransport,
      benchmarkWindowStateAudit,
      launch,
      frozenCandidateFormulas: {
        discreteActionP95: 'candidate <= baselineP95 * 1.10 + 4ms',
        frameP95: 'candidate <= measuredRefreshInterval * 1.5',
        missedFrameRatio: 'candidate <= baseline + 0.01',
        rssMedianP95: 'candidate <= baseline * 1.05 + 16MiB',
        rssSlopeCiUpper: 'candidate <= max(0.5MiB/min, baselineUpper + 0.25MiB/min)',
        privateBytes: 'diagnostic only; retained beside the PRD working-set RSS gate',
        transientResources: 'candidate delta == 0',
        systemMetricsP95: `candidate run p95 <= ${SYSTEM_METRICS_MAX_P95_MS}ms`,
      },
      ...result,
      selfTest: assertSelfTest(),
    })
    let ledgerFailure = null
    if (attemptClaim) {
      try {
        const outcomeStatus = report.allPassed ? 'completed' : 'failed'
        recordAttemptOutcome(
          frozenExperiment.manifest,
          attemptClaim,
          outcomeStatus,
          reportPath,
          report.reportSha256,
          report.allPassed ? null : { message: 'Immutable attempt report failed its allPassed gate' }
        )
      } catch (error) {
        ledgerFailure = errorRecord(error)
      }
    }
    console.log(JSON.stringify({
      complete: report.complete,
      localBrowserWindowDelta: report.local.browserWindowDelta,
      localRendererPidDelta: report.local.rendererPidDelta,
      report: reportPath,
      reportSha256: report.reportSha256,
      runId,
      ledgerFailure,
    }, null, 2))
    if (!report.allPassed || ledgerFailure) process.exitCode = 1
  } catch (error) {
    if (frozenExperiment && (experimentLockDescriptor === null || (attempt && !attemptClaim))) {
      console.error(JSON.stringify({ complete: false, runId, failure: errorRecord(error), report: null }, null, 2))
      process.exitCode = 1
      return
    }
    const primaryFailure = errorRecord(error)
    let cleanupFailure = null
    try {
      await cleanupBeforeReport()
    } catch (cleanupError) {
      cleanupFailure = errorRecord(cleanupError)
      cleanup = { ...cleanup, allPassed: false, failure: cleanupFailure }
    }
    const report = writeImmutableJson(reportPath, {
      schemaVersion: reportSchemaVersion,
      runId,
      phase,
      mode: finalizationResponseLossSmoke
        ? 'finalization-response-loss-integration-smoke'
        : diagnosticMode
          ? 'diagnostic'
          : soakMode
            ? (soakSmoke ? 'soak-smoke' : candidateOnlySoak ? 'candidate-only-soak' : 'soak-proof')
            : 'fixed-attempt',
      proofEligible: !finalizationResponseLossSmoke
        && !diagnosticMode
        && !candidateOnlySoak
        && (!soakMode || !soakSmoke),
      attempt,
      startedAt,
      finishedAt: new Date().toISOString(),
      complete: false,
      allPassed: false,
      seed,
      git,
      source,
      runner,
      build,
      runtime,
      runtimeMainIdentity,
      sourceIntegrity,
      registeredRepositoryEvidence,
      smokeClaim: finalizationResponseLossSmoke
        ? {
            path: responseLossSmokePaths
              ? relative(process.cwd(), responseLossSmokePaths.claimPath).replaceAll('\\', '/')
              : null,
            record: responseLossSmokeClaim,
          }
        : null,
      experimentManifest: frozenExperiment
        ? { path: frozenExperiment.path, reportSha256: frozenExperiment.manifest.reportSha256 }
        : null,
      attemptClaim,
      cleanup,
      snapshotAttempts: runContext.snapshotAttempts,
      memorySamplerAudits: runContext.memorySamplerAudits,
      memorySamplerCleanupAudits: runContext.memorySamplerCleanupAudits,
      captureFailureAudits: runContext.captureFailureAudits,
      independentWindowLifecycles: runContext.independentWindowLifecycles,
      snapshotTransport: summarizeSnapshotTransport(
        runContext.snapshotAttempts,
        runContext.maxMainContextRecoveriesPerRun,
        runContext.maxRendererResponseLossRecoveriesPerRun
      ),
      benchmarkWindowStateAudit: summarizeBenchmarkWindowStateAudit(
        runContext.benchmarkWindowStateAudit,
        runContext.maxBenchmarkWindowStateCorrectionsPerRun
      ),
      launch,
      partialResult: result,
      failure: primaryFailure,
      cleanupFailure,
      selfTest: assertSelfTest(),
    })
    let ledgerFailure = null
    if (attemptClaim) {
      try {
        recordAttemptOutcome(
          frozenExperiment.manifest,
          attemptClaim,
          'failed',
          reportPath,
          report.reportSha256,
          report.failure
        )
      } catch (error) {
        ledgerFailure = errorRecord(error)
      }
    }
    console.error(JSON.stringify({
      complete: false,
      report: reportPath,
      reportSha256: report.reportSha256,
      runId,
      failure: report.failure,
      cleanupFailure: report.cleanupFailure,
      ledgerFailure,
    }, null, 2))
    process.exitCode = 1
  } finally {
    try {
      if (electronApp) {
        const finalElectronCleanup = await closeElectronApp(electronApp, launcherProcess, runContext)
        if (finalElectronCleanup.allPassed) {
          electronApp = null
          launcherProcess = null
        } else {
          process.exitCode = 1
          console.error(JSON.stringify({ finalElectronCleanup, runId }, null, 2))
        }
      }
      if (userDataDir && !electronApp) removeRunDirectory(userDataDir)
    } catch (error) {
      process.exitCode = 1
      console.error(JSON.stringify({ cleanupFailure: errorRecord(error), runId }, null, 2))
    } finally {
      if (frozenExperiment && experimentLockDescriptor !== null) {
        releaseExperimentLock(frozenExperiment.manifest, experimentLockDescriptor)
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(RUNNER_PATH)) await main()
