import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCHEMA_VERSION = 'devhub-release-source-candidate-v1'
const DEFAULT_COMMAND_TIMEOUT_MS = 20 * 60_000
const SHORT_COMMAND_TIMEOUT_MS = 2 * 60_000
const COMMAND_CLEANUP_TIMEOUT_MS = 10_000
const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024 * 1024
const SOURCE_ROOTS = [
  'src/main',
  'src/preload',
  'src/renderer',
  'src/shared',
  'src/watchdog-process',
  'src/console-bridge-process',
]
const SOURCE_FILES = [
  'package.json',
  'pnpm-lock.yaml',
  'electron.vite.config.ts',
  'tsconfig.json',
  'tsconfig.node.json',
]
const RELEASE_INPUT_ROOTS = ['patches', 'resources', 'shim', 'src/test']
const RELEASE_INPUT_FILES = [
  'pnpm-workspace.yaml',
  'postcss.config.js',
  'tailwind.config.js',
  'playwright.config.ts',
  'eslint.config.js',
  'vitest.config.ts',
  'LICENSE',
  'NOTICE',
  'sbom.cyclonedx.json',
  'scripts/run-vitest.mjs',
  'scripts/check-no-emoji.mjs',
  'scripts/verify-zod-sot.ts',
  'scripts/i18n-check-coverage.mjs',
  'scripts/i18n-extract-english.mjs',
  'scripts/check-no-feature-deletion.mjs',
  'scripts/check-license.mjs',
  'scripts/verify-file-type-asf-patch.mjs',
  'scripts/generate-sbom.mjs',
  'scripts/verify-no-cloud-deps.mjs',
  'scripts/verify-no-ocr-deps.mjs',
  'scripts/verify-release-electron-matrix.mjs',
]
const BUILD_ROOTS = ['out/main', 'out/preload', 'out/renderer']
const PERFORMANCE_RUNNER = 'scripts/verify-r9-floating-surface-performance.mjs'
const SELECTOR_PATH = fileURLToPath(import.meta.url)
const BASELINE_POINTER_RELATIVE_PATH = '.trellis/tasks/08-14-devhub-release-rc-hardening/research/baseline-pointer.json'
const RUNTIME_METADATA = [
  'package.json',
  'pnpm-lock.yaml',
  'node_modules/.modules.yaml',
  'node_modules/.pnpm/lock.yaml',
  'node_modules/.pnpm-workspace-state-v1.json',
]
const OUTER_TASK_ROOTS = [
  '06-02-ai-detect-monitor-profile-tabs',
  '07-23-devhub-release-polish-ai-workspace',
  '07-27-ai-detection-performance-focus-ux',
  '07-28-ai-terminal-fluency-critical-review',
  '07-28-monitor-ai-ux-performance-final-polish',
  '08-02-floating-surface-semantic-equivalence-hardening',
  '08-14-devhub-release-rc-hardening',
]
const INNER_REPO_PATHS = [
  ...SOURCE_ROOTS,
  ...SOURCE_FILES,
  ...RELEASE_INPUT_ROOTS,
  ...RELEASE_INPUT_FILES,
  PERFORMANCE_RUNNER,
  'scripts/verify-release-source-candidate.mjs',
]
const OUTER_REPO_PATHS = [
  ...OUTER_TASK_ROOTS.map(name => `.trellis/tasks/${name}`),
  'prompts/0602',
]
const REQUIRED_COMPARISON_CHECK_IDS = [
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
const QUALITY_COMMANDS = [
  { id: 'vitest-full', command: ['node', 'scripts/run-vitest.mjs', 'run', '--maxWorkers=1'] },
  { id: 'check-no-emoji', command: ['pnpm', 'check:no-emoji'] },
  { id: 'check-zod-sot', command: ['pnpm', 'check:zod-sot'] },
  { id: 'i18n-check', command: ['pnpm', 'i18n:check'] },
  { id: 'i18n-check-english', command: ['pnpm', 'i18n:check-english'] },
  { id: 'typecheck', command: ['pnpm', 'typecheck'] },
  { id: 'lint', command: ['pnpm', 'lint'] },
  { id: 'build', command: ['pnpm', 'build'] },
  { id: 'no-feature-deletion', command: ['pnpm', 'check-no-feature-deletion'] },
  { id: 'license', command: ['pnpm', 'check:license'] },
  { id: 'prod-audit', command: ['pnpm', 'check:prod-audit'] },
  { id: 'sbom', command: ['pnpm', 'check:sbom'] },
  { id: 'no-cloud-deps', command: ['pnpm', 'check:no-cloud-deps'] },
  { id: 'no-ocr-deps', command: ['pnpm', 'check:no-ocr-deps'] },
  { id: 'performance-runner-self-test', command: ['pnpm', 'verify:r9-floating-surface-performance', '--', '--self-test'] },
  { id: 'electron-matrix-self-test', command: ['pnpm', 'verify:release-electron-matrix', '--', '--self-test'] },
  { id: 'selector-self-test', command: ['node', 'scripts/verify-release-source-candidate.mjs', '--self-test'] },
]
const REQUIRED_QUALITY_CHECK_IDS = [
  ...QUALITY_COMMANDS.map(row => row.id),
  'workspace-diff-check',
  'candidate-diff-check',
  'outer-diff-check',
]
const REQUIRED_ELECTRON_MATRIX_CHECK_IDS = [
  'single-app-instance',
  'startup-scanners-ready-before-monitor',
  'canonical-ai-inventory',
  'managed-terminal-ownership',
  'browserwindow-only-detach-contract',
  'responsive-main-surface-matrix',
  'surface-transition-continuity',
  'retired-presentation-rejection',
  'independent-window-lifecycle',
  'thirteen-surface-registry',
  'presentation-close-safety',
  'teardown-clean',
]
const REQUIRED_ELECTRON_SURFACES = [
  'process',
  'window',
  'port-full',
  'dashboard',
  'topology',
  'r8-ops',
  'process-detail',
  'window-detail',
  'port-detail',
  'ai-task-detail',
  'dashboard-widget',
  'monitor-full',
  'drawer',
]

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`Unexpected argument: ${token}`)
    const [key, inline] = token.slice(2).split('=', 2)
    if (inline !== undefined) {
      args[key] = inline
      continue
    }
    const next = argv[index + 1]
    if (next && !next.startsWith('--')) {
      args[key] = next
      index += 1
    } else {
      args[key] = true
    }
  }
  return args
}

function requiredPath(args, key, kind = 'path') {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`--${key} is required`)
  const path = resolve(value)
  if (kind === 'existing' && !existsSync(path)) throw new Error(`--${key} does not exist: ${path}`)
  return path
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.size === right.size
    && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs
}

function readCanonicalFile(path) {
  const requestedPath = resolve(path)
  const canonicalPath = realpathSync(requestedPath)
  const descriptor = openSync(canonicalPath, 'r')
  try {
    const before = fstatSync(descriptor, { bigint: true })
    const bytes = readFileSync(descriptor)
    const after = fstatSync(descriptor, { bigint: true })
    const currentPath = realpathSync(requestedPath)
    const current = statSync(canonicalPath, { bigint: true })
    if (currentPath !== canonicalPath
      || !sameFileIdentity(before, after)
      || !sameFileIdentity(after, current)) {
      throw new Error(`Evidence changed while reading: ${path}`)
    }
    return { path: canonicalPath.replaceAll('\\', '/'), bytes }
  } finally {
    closeSync(descriptor)
  }
}

function canonicalFileRecord(path, displayPath) {
  const loaded = readCanonicalFile(path)
  return {
    path: displayPath.replaceAll('\\', '/'),
    size: loaded.bytes.length,
    sha256: sha256(loaded.bytes),
  }
}

function fileRecord(path, displayPath) {
  const bytes = readFileSync(path)
  return { path: displayPath.replaceAll('\\', '/'), size: bytes.length, sha256: sha256(bytes) }
}

function selectorIdentity() {
  return fileRecord(SELECTOR_PATH, 'scripts/verify-release-source-candidate.mjs')
}

function sameRealPath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const normalize = (value) => {
    const path = realpathSync(value).replaceAll('\\', '/')
    return process.platform === 'win32' ? path.toLowerCase() : path
  }
  return normalize(left) === normalize(right)
}

function canonicalPath(path) {
  const absolute = resolve(path)
  let existing = absolute
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) throw new Error(`Cannot resolve path: ${path}`)
    existing = parent
  }
  const canonical = resolve(realpathSync(existing), relative(existing, absolute)).replaceAll('\\', '/')
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function pathIsInside(root, path) {
  const normalizedRoot = canonicalPath(root)
  const normalizedPath = canonicalPath(path)
  const child = relative(normalizedRoot, normalizedPath)
  return child === '' || (!child.startsWith('..') && !isAbsolute(child))
}

function assertEvidencePath(path, evidenceRoot, forbiddenRoots, label) {
  if (!pathIsInside(evidenceRoot, path)) throw new Error(`${label} must be inside --evidence-root`)
  for (const root of forbiddenRoots) {
    if (pathIsInside(root, path)) throw new Error(`${label} must be outside source/build root: ${root}`)
  }
}

function canonicalEvidencePath(path, evidenceRoot, forbiddenRoots, label) {
  const canonical = realpathSync(path)
  assertEvidencePath(canonical, evidenceRoot, forbiddenRoots, label)
  return canonical
}

function exactPassingCheckSet(checks, requiredIds) {
  if (!Array.isArray(checks) || checks.length !== requiredIds.length) return false
  const ids = checks.map(row => row?.id)
  return ids.every(id => typeof id === 'string')
    && new Set(ids).size === ids.length
    && checks.every(row => row.passed === true)
    && requiredIds.every(id => ids.includes(id))
}

function electronMatrixEvidenceComplete(checks) {
  if (!exactPassingCheckSet(checks, REQUIRED_ELECTRON_MATRIX_CHECK_IDS)) return false
  const evidence = Object.fromEntries(checks.map(row => [row.id, row.evidence]))
  const single = evidence['single-app-instance']
  const startup = evidence['startup-scanners-ready-before-monitor']
  const inventory = evidence['canonical-ai-inventory']
  const managed = evidence['managed-terminal-ownership']
  const detach = evidence['browserwindow-only-detach-contract']
  const responsive = evidence['responsive-main-surface-matrix']
  const continuity = evidence['surface-transition-continuity']
  const retired = evidence['retired-presentation-rejection']
  const independent = evidence['independent-window-lifecycle']
  const registry = evidence['thirteen-surface-registry']
  const closeSafety = evidence['presentation-close-safety']
  const teardown = evidence['teardown-clean']
  const lifecycleRows = independent?.rows
  const visited = registry?.visited
  const responsiveRows = responsive?.rows
  const responsiveStateComplete = state => state?.presentation === 'docked'
    && Number.isFinite(state.viewportWidth)
    && Number.isFinite(state.viewportHeight)
    && state.contentWidth > 0
    && state.contentHeight > 0
    && state.documentOverflowPx <= 1
    && state.shellOverflowPx <= 1
    && state.controlCount > 0
    && state.offscreenControlCount === 0
    && state.clippedLabelCount === 0
    && state.overlapCount === 0
    && state.dialogCount === 0
    && state.ariaModal === null
    && state.contentInsideViewport === true
    && state.modalSemanticsCorrect === true
    && state.safe === true
  const rejectionRows = Object.values(retired?.rejections ?? {})
  return single?.baselineWindowCount === 1
    && single.afterSecondWindowCount === 1
    && single.secondExitCode === 0
    && single.mainAlive === true
    && startup?.monitorInactiveBefore === true
    && startup.residentBefore === true
    && startup.scannerStatusActive === true
    && startup.fresh === true
    && startup.healthy === true
    && inventory?.initial?.exactMatch === true
    && inventory.initial.unique === true
    && inventory.afterManaged?.exactMatch === true
    && inventory.afterManaged.unique === true
    && managed?.available === true
    && managed.backend === 'node-pty'
    && managed.created === true
    && managed.listedExactlyOnce === true
    && managed.resized === true
    && managed.closed === true
    && detach?.independentEntryCount === 1
    && detach.retiredEntryCount === 0
    && detach.presentation === 'docked'
    && detach.contentOwnerCount === 1
    && detach.browserWindowDelta === 0
    && detach.rendererProcessDelta === 0
    && JSON.stringify(responsive?.widths) === JSON.stringify([720, 960, 1240, 1800])
    && JSON.stringify(responsive?.zoomPercents) === JSON.stringify([100, 125, 150, 200])
    && responsive.rowCount === 16
    && Array.isArray(responsiveRows)
    && responsiveRows.length === 16
    && new Set(responsiveRows.map(row => `${row?.width}@${row?.zoomPercent}`)).size === 16
    && responsiveRows.every(row => (
      [720, 960, 1240, 1800].includes(row?.width)
      && [100, 125, 150, 200].includes(row?.zoomPercent)
      && row.native?.width === row.width
      && row.native?.requestedHeight === 900
      && Math.abs(row.native?.height - 900) <= 1
      && Number.isFinite(row.native?.contentWidth)
      && Number.isFinite(row.native?.contentHeight)
      && Math.abs(row.native?.zoomFactor - (row.zoomPercent / 100)) < 0.001
      && Math.abs(row.docked?.viewportWidth - (row.native.contentWidth / row.native.zoomFactor)) <= 1
      && Math.abs(row.docked?.viewportHeight - (row.native.contentHeight / row.native.zoomFactor)) <= 1
      && responsiveStateComplete(row.docked)
    ))
    && responsive.reducedMotion?.mediaMatched === true
    && Number.isFinite(responsive.reducedMotion.maxCssDurationMs)
    && responsive.reducedMotion.maxCssDurationMs >= 0
    && responsive.reducedMotion.maxCssDurationMs <= 1
    && JSON.stringify(responsive.reducedMotion.sequence) === JSON.stringify(['docked'])
    && JSON.stringify(continuity?.sequence) === JSON.stringify(['docked', 'independent', 'recalled', 'docked'])
    && continuity.sharedRendererEntry === 'index.html'
    && continuity.exactWindowReused === true
    && continuity.browserWindowDeltaWhileOpen === 1
    && continuity.browserWindowDeltaAfter === 0
    && continuity.rendererProcessDeltaAfter === 0
    && continuity.topology?.contentIdentityPreserved === true
    && continuity.topology.inputIdentityPreserved === true
    && continuity.topology.inputValuePreserved === true
    && continuity.topology.scrollPreserved === true
    && rejectionRows.length === 3
    && rejectionRows.every(row => row?.rejected === true && /retired|E_FEATURE_RETIRED/u.test(row.message ?? ''))
    && retired.browserWindowDelta === 0
    && retired.rendererProcessDelta === 0
    && retired.liveRegistryDelta === 0
    && independent?.surfaceCount === REQUIRED_ELECTRON_SURFACES.length
    && independent.openedExactlyOneWindow === true
    && independent.closedToBaseline === true
    && independent.registryClosed === true
    && Array.isArray(lifecycleRows)
    && lifecycleRows.length === REQUIRED_ELECTRON_SURFACES.length
    && lifecycleRows.every(row => (
      row?.browserWindowDelta === 1
      && row.pageDelta === 1
      && row.contentReady === true
      && row.contentSurface === row.surface
      && row.contentSentinelCount === 1
      && row.returnedToBaseline === true
      && row.registryClosed === true
    ))
    && registry?.expectedCount === REQUIRED_ELECTRON_SURFACES.length
    && registry.visitedCount === REQUIRED_ELECTRON_SURFACES.length
    && registry.exactSet === true
    && Array.isArray(visited)
    && visited.length === REQUIRED_ELECTRON_SURFACES.length
    && new Set(visited).size === visited.length
    && REQUIRED_ELECTRON_SURFACES.every(surface => visited.includes(surface))
    && closeSafety?.mainAlive === true
    && closeSafety.scannerActive === true
    && closeSafety.managedSessionPreserved === true
    && closeSafety.managedTaskPreserved === true
    && teardown?.disposalFailedCount === 0
    && teardown.disposalTimedOutCount === 0
    && teardown.remainingAfterCount === 0
    && teardown.registryRemainingCount === 0
    && teardown.livePopoutCount === 0
    && teardown.ownedManagedSessionCount === 0
    && teardown.launcherExited === true
    && teardown.launcherForced === false
    && teardown.secondInstanceExited === true
}

function receiptLogsMatch(receipts, evidenceRoot, forbiddenRoots) {
  if (!Array.isArray(receipts)) return false
  for (const receipt of receipts) {
    if (typeof receipt?.log?.path !== 'string') return false
    const path = resolve(evidenceRoot, receipt.log.path)
    if (!existsSync(path)) return false
    const canonical = canonicalEvidencePath(path, evidenceRoot, forbiddenRoots, `quality log ${receipt.id ?? 'unknown'}`)
    const observed = canonicalFileRecord(canonical, receipt.log.path)
    if (observed.size !== receipt.log.size || observed.sha256 !== receipt.log.sha256) return false
  }
  return true
}

function runGit(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: null,
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
    timeout: SHORT_COMMAND_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.error?.message ?? result.stderr?.toString('utf8') ?? 'unknown failure'}`)
  }
  return result.stdout
}

function repositoryIdentity(root, pathspecs) {
  const head = runGit(root, ['rev-parse', 'HEAD']).toString('utf8').trim()
  const branch = runGit(root, ['branch', '--show-current']).toString('utf8').trim() || '(detached)'
  const status = runGit(root, ['status', '--porcelain=v1', '-z', '--', ...pathspecs])
  return {
    root: realpathSync(root).replaceAll('\\', '/'),
    head,
    branch,
    scopedStatusEntryCount: status.length === 0 ? 0 : status.toString('utf8').split('\0').filter(Boolean).length,
    scopedStatusSha256: sha256(status),
  }
}

function taskDocsManifest(outerRoot) {
  const taskRoot = resolve(outerRoot, '.trellis/tasks')
  const roots = OUTER_TASK_ROOTS.map(name => directoryManifest(name, taskRoot))
  roots.push(directoryManifest('prompts/0602', outerRoot))
  return {
    roots,
    fileCount: roots.reduce((sum, row) => sum + row.fileCount, 0),
    manifestSha256: sha256(JSON.stringify(roots)),
  }
}

function directoryManifest(rootName, baseRoot) {
  const absoluteRoot = resolve(baseRoot, rootName)
  if (!existsSync(absoluteRoot)) throw new Error(`Missing manifest root: ${absoluteRoot}`)
  const files = []
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const absolutePath = join(directory, name)
      const stats = statSync(absolutePath)
      if (stats.isDirectory()) {
        visit(absolutePath)
      } else if (stats.isFile()) {
        files.push(fileRecord(absolutePath, relative(absoluteRoot, absolutePath)))
      }
    }
  }
  visit(absoluteRoot)
  return {
    root: rootName,
    fileCount: files.length,
    manifestSha256: sha256(JSON.stringify(files)),
  }
}

function sourceManifest(root) {
  const roots = SOURCE_ROOTS.map(name => directoryManifest(name, root))
  const files = SOURCE_FILES.map(path => fileRecord(resolve(root, path), path))
  return {
    roots,
    files,
    fileCount: files.length + roots.reduce((sum, row) => sum + row.fileCount, 0),
    manifestSha256: sha256(JSON.stringify({ roots, files })),
  }
}

function releaseInputManifest(root) {
  const source = sourceManifest(root)
  const roots = RELEASE_INPUT_ROOTS.map(name => directoryManifest(name, root))
  const files = RELEASE_INPUT_FILES.map(path => fileRecord(resolve(root, path), path))
  return {
    source,
    roots,
    files,
    fileCount: source.fileCount + files.length + roots.reduce((sum, row) => sum + row.fileCount, 0),
    manifestSha256: sha256(JSON.stringify({ source, roots, files })),
  }
}

function buildManifest(root) {
  const roots = BUILD_ROOTS.map(name => directoryManifest(name, root))
  return {
    roots,
    fileCount: roots.reduce((sum, row) => sum + row.fileCount, 0),
    manifestSha256: sha256(JSON.stringify(roots)),
  }
}

function treeIdentity(root) {
  const rows = []
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name)
      const displayPath = relative(root, path).replaceAll('\\', '/')
      const stats = lstatSync(path)
      if (stats.isSymbolicLink()) {
        rows.push({ path: displayPath, type: 'link', target: readlinkSync(path).replaceAll('\\', '/') })
      } else if (stats.isDirectory()) {
        visit(path)
      } else if (stats.isFile()) {
        rows.push(fileRecord(path, displayPath))
      }
    }
  }
  visit(root)
  return {
    fileCount: rows.filter(row => row.size !== undefined).length,
    totalBytes: rows.reduce((sum, row) => sum + (row.size ?? 0), 0),
    treeSha256: sha256(JSON.stringify(rows)),
  }
}

function runPnpmList(root) {
  const options = {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
  }
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'pnpm list --prod --json --depth Infinity'], options)
    : spawnSync('pnpm', ['list', '--prod', '--json', '--depth', 'Infinity'], options)
  if (result.status !== 0) {
    throw new Error(`pnpm list failed: ${result.error?.message ?? result.stderr ?? result.stdout ?? 'unknown failure'}`)
  }
  const rows = JSON.parse(result.stdout)
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('pnpm list returned an unexpected workspace shape')
  return rows[0]
}

function commandEnvironment(command) {
  if (command[0] === 'pnpm') {
    return { ...process.env, pnpm_config_verify_deps_before_run: 'warn' }
  }
  if (command[0] === 'gitnexus') {
    return {
      ...process.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.autocrlf',
      GIT_CONFIG_VALUE_0: 'false',
    }
  }
  return process.env
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function killProcessTree(child) {
  const pid = child.pid
  if (!Number.isInteger(pid) || pid <= 0) {
    return { attempted: false, verified: true, exitCode: null, stdout: '', stderr: '' }
  }

  let exitCode = null
  let stdout = ''
  let stderr = ''
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: COMMAND_CLEANUP_TIMEOUT_MS,
    })
    exitCode = result.status
    stdout = result.stdout ?? ''
    stderr = result.stderr ?? result.error?.message ?? ''
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
      exitCode = 0
    } catch (error) {
      if (error?.code !== 'ESRCH') stderr = error instanceof Error ? error.message : String(error)
    }
  }

  const deadline = Date.now() + COMMAND_CLEANUP_TIMEOUT_MS
  while (processIsAlive(pid) && Date.now() < deadline) await delay(50)
  return { attempted: true, verified: !processIsAlive(pid), exitCode, stdout, stderr }
}

async function spawnCommand(root, command, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {
  const options = {
    cwd: root,
    env: commandEnvironment(command),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  }
  const executable = command[0] === 'pnpm' && process.platform === 'win32'
    ? (process.env.ComSpec ?? 'cmd.exe')
    : (command[0] === 'node' ? process.execPath : command[0])
  const commandArgs = command[0] === 'pnpm' && process.platform === 'win32'
    ? ['/d', '/s', '/c', command.join(' ')]
    : command.slice(1)

  let child
  try {
    child = spawn(executable, commandArgs, options)
  } catch (error) {
    return { status: null, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), error, timedOut: false, cleanup: null }
  }

  const stdout = []
  const stderr = []
  let outputBytes = 0
  let stopRequested = false
  let requestStop
  const stopPromise = new Promise(resolve => {
    requestStop = kind => {
      if (stopRequested) return
      stopRequested = true
      resolve({ kind })
    }
  })
  const append = (target, chunk) => {
    if (stopRequested) return
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    outputBytes += bytes.length
    if (outputBytes > MAX_COMMAND_OUTPUT_BYTES) {
      requestStop('output-limit')
      return
    }
    target.push(bytes)
  }
  child.stdout?.on('data', chunk => append(stdout, chunk))
  child.stderr?.on('data', chunk => append(stderr, chunk))

  const exitPromise = new Promise(resolve => {
    let spawnError
    child.once('error', error => {
      spawnError = error
      resolve({ status: null, signal: null, error })
    })
    child.once('close', (status, signal) => resolve({ status, signal, error: spawnError }))
  })
  let timer
  const timeoutPromise = new Promise(resolve => {
    timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
  })
  const first = await Promise.race([
    exitPromise.then(exit => ({ kind: 'exit', exit })),
    timeoutPromise,
    stopPromise,
  ])
  clearTimeout(timer)

  if (first.kind === 'exit') {
    return {
      ...first.exit,
      stdout: Buffer.concat(stdout),
      stderr: Buffer.concat(stderr),
      timedOut: false,
      cleanup: null,
    }
  }

  const cleanup = await killProcessTree(child)
  const exit = await Promise.race([
    exitPromise,
    delay(COMMAND_CLEANUP_TIMEOUT_MS + 1_000).then(() => ({
      status: null,
      signal: null,
      error: new Error('Process close was not observed after cleanup'),
    })),
  ])
  const reason = first.kind === 'timeout'
    ? `Command timed out after ${timeoutMs}ms`
    : `Command output exceeded ${MAX_COMMAND_OUTPUT_BYTES} bytes`
  const cleanupFailure = cleanup.verified ? '' : '; process tree cleanup was not verified'
  return {
    ...exit,
    stdout: Buffer.concat(stdout),
    stderr: Buffer.concat(stderr),
    error: new Error(`${reason}${cleanupFailure}`),
    timedOut: first.kind === 'timeout',
    cleanup,
  }
}

async function runCommandReceipt(root, evidenceRoot, logRoot, id, command, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const cwd = realpathSync(root).replaceAll('\\', '/')
  const result = await spawnCommand(root, command, timeoutMs)
  const finishedAt = new Date().toISOString()
  const logPath = resolve(logRoot, `${id}.log`)
  const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout ?? '')
  const stderr = Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.from(result.stderr ?? '')
  const log = Buffer.concat([
    Buffer.from(`command=${command.join(' ')}\ncwd=${cwd}\nstartedAt=${startedAt}\nfinishedAt=${finishedAt}\nexitCode=${result.status ?? 'null'}\nsignal=${result.signal ?? ''}\ntimeoutMs=${timeoutMs}\ntimedOut=${result.timedOut === true}\ncleanupVerified=${result.cleanup?.verified ?? ''}\n\n[stdout]\n`),
    stdout,
    Buffer.from('\n[stderr]\n'),
    stderr,
    result.error ? Buffer.from(`\n[spawn-error]\n${result.error.message}\n`) : Buffer.alloc(0),
    result.cleanup ? Buffer.from(`\n[cleanup]\n${JSON.stringify(result.cleanup)}\n`) : Buffer.alloc(0),
  ])
  writeImmutableFile(logPath, log)
  return {
    id,
    command,
    cwd,
    startedAt,
    finishedAt,
    durationMs: Date.now() - started,
    timeoutMs,
    timedOut: result.timedOut === true,
    cleanup: result.cleanup,
    exitCode: result.status,
    signal: result.signal,
    passed: result.status === 0 && !result.error,
    log: fileRecord(logPath, relative(evidenceRoot, logPath)),
  }
}

function collectDependencyPaths(dependencies, rows = []) {
  for (const [name, node] of Object.entries(dependencies ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
    if (typeof node?.path !== 'string' || typeof node?.version !== 'string') {
      throw new Error(`Dependency ${name} has no concrete path/version`)
    }
    rows.push({ name, version: node.version, path: node.path })
    collectDependencyPaths(node.dependencies, rows)
    collectDependencyPaths(node.optionalDependencies, rows)
  }
  return rows
}

function runtimeIdentity(root) {
  const packageTree = runPnpmList(root)
  const dependencies = collectDependencyPaths(packageTree.dependencies)
  collectDependencyPaths(packageTree.optionalDependencies, dependencies)
  const requireFromRoot = createRequire(resolve(root, 'package.json'))
  const electronPackageJson = requireFromRoot.resolve('electron/package.json')
  const playwrightPackageJson = requireFromRoot.resolve('playwright/package.json')
  const playwrightCorePackageJson = createRequire(playwrightPackageJson).resolve('playwright-core/package.json')
  for (const [name, packageJson] of [
    ['electron', electronPackageJson],
    ['playwright', playwrightPackageJson],
    ['playwright-core', playwrightCorePackageJson],
  ]) {
    const pkg = JSON.parse(readFileSync(packageJson, 'utf8'))
    dependencies.push({ name, version: pkg.version, path: dirname(packageJson) })
  }

  const byRealPath = new Map()
  const absentPackages = []
  for (const dependency of dependencies) {
    if (!existsSync(dependency.path)) {
      absentPackages.push({ name: dependency.name, version: dependency.version, present: false })
      continue
    }
    const realPath = realpathSync(dependency.path)
    const current = byRealPath.get(realPath) ?? { names: new Set(), versions: new Set(), realPath }
    current.names.add(dependency.name)
    current.versions.add(dependency.version)
    byRealPath.set(realPath, current)
  }
  const packages = [...byRealPath.values()].map((row) => ({
    names: [...row.names].sort(),
    versions: [...row.versions].sort(),
    resolvedPath: row.realPath.replaceAll('\\', '/'),
    ...treeIdentity(row.realPath),
  })).sort((left, right) => JSON.stringify(left.names).localeCompare(JSON.stringify(right.names)))
  const absentRows = [...new Map(absentPackages
    .map(row => [`${row.name}@${row.version}`, row])).values()]
    .sort((left, right) => `${left.name}@${left.version}`.localeCompare(`${right.name}@${right.version}`))

  const metadata = RUNTIME_METADATA.filter(path => existsSync(resolve(root, path)))
    .map(path => fileRecord(resolve(root, path), path))
  const electronPackageRoot = dirname(electronPackageJson)
  const electronRelativePath = readFileSync(resolve(electronPackageRoot, 'path.txt'), 'utf8').trim()
  const electronExecutablePath = realpathSync(resolve(electronPackageRoot, 'dist', electronRelativePath))
  const launchers = [
    { name: 'node', resolvedPath: realpathSync(process.execPath).replaceAll('\\', '/'), ...fileRecord(process.execPath, 'node') },
    { name: 'electron', resolvedPath: electronExecutablePath.replaceAll('\\', '/'), ...fileRecord(electronExecutablePath, 'electron') },
  ]
  const identity = {
    schemaVersion: `${SCHEMA_VERSION}-runtime-v1`,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    moduleAbi: process.versions.modules,
    metadata,
    launchers: launchers.map(row => ({ name: row.name, path: row.path, size: row.size, sha256: row.sha256 })),
    packages: packages.map(row => ({
      names: row.names,
      versions: row.versions,
      fileCount: row.fileCount,
      totalBytes: row.totalBytes,
      treeSha256: row.treeSha256,
    })),
    absentPackages: absentRows,
  }
  return {
    ...identity,
    packageCount: packages.length,
    absentPackageCount: absentRows.length,
    packageFileCount: packages.reduce((sum, row) => sum + row.fileCount, 0),
    packageBytes: packages.reduce((sum, row) => sum + row.totalBytes, 0),
    resolvedLaunchers: launchers.map(({ name, resolvedPath }) => ({ name, resolvedPath })),
    resolvedPackages: packages.map(({ names, versions, resolvedPath }) => ({ names, versions, resolvedPath })),
    identitySha256: sha256(JSON.stringify(identity)),
  }
}

function reportHashMatches(report) {
  const copy = { ...report }
  const claimed = copy.reportSha256
  delete copy.reportSha256
  return typeof claimed === 'string' && claimed === sha256(JSON.stringify(copy))
}

function writeImmutableFile(path, bytes) {
  if (existsSync(path)) throw new Error(`Refusing to overwrite immutable file: ${path}`)
  mkdirSync(dirname(path), { recursive: true })
  const temporaryPath = `${path}.tmp-${process.pid}-${randomUUID()}`
  const descriptor = openSync(temporaryPath, 'wx')
  try {
    writeFileSync(descriptor, bytes)
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  try {
    linkSync(temporaryPath, path)
  } finally {
    unlinkSync(temporaryPath)
  }
}

function writeReport(path, report) {
  const output = { ...report, reportSha256Basis: 'all fields except reportSha256' }
  output.reportSha256 = sha256(JSON.stringify(output))
  writeImmutableFile(path, `${JSON.stringify(output, null, 2)}\n`)
  return output
}

function withSealLock(reportPath, action) {
  const lockPath = `${reportPath}.lock`
  mkdirSync(dirname(lockPath), { recursive: true })
  const descriptor = openSync(lockPath, 'wx')
  try {
    writeFileSync(descriptor, `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`, 'utf8')
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }

  const release = () => rmSync(lockPath, { force: true })
  let result
  try {
    result = action()
  } catch (error) {
    release()
    throw error
  }
  if (result && typeof result.then === 'function') return result.finally(release)
  release()
  return result
}

function loadJsonFile(path) {
  const loaded = readCanonicalFile(path)
  return {
    path: loaded.path,
    fileSha256: sha256(loaded.bytes),
    value: JSON.parse(loaded.bytes.toString('utf8')),
  }
}

function loadReport(path) {
  const loaded = readCanonicalFile(path)
  const report = JSON.parse(loaded.bytes.toString('utf8'))
  if (!reportHashMatches(report)) throw new Error(`Report hash mismatch: ${loaded.path}`)
  return { path: loaded.path, fileSha256: sha256(loaded.bytes), report }
}

function samePhaseIdentity(left, right) {
  return left?.fileCount === right?.fileCount && left?.manifestSha256 === right?.manifestSha256
}

function runnerIdentity(root) {
  const path = resolve(root, PERFORMANCE_RUNNER)
  const bytes = readFileSync(path)
  const first = bytes.toString('utf8').match(/const SCHEMA_VERSION = '([^']+)'/u)?.[1]
  if (!first) throw new Error(`Performance runner schema is missing: ${path}`)
  return { schemaVersion: first, size: bytes.length, sha256: sha256(bytes) }
}

function captureSelectionState(workspaceRoot, candidateRoot, outerRoot) {
  const captureRoot = (root) => {
    const releaseInputs = releaseInputManifest(root)
    return {
      source: releaseInputs.source,
      releaseInputs,
      build: buildManifest(root),
      runner: runnerIdentity(root),
      runtime: runtimeIdentity(root),
      repository: repositoryIdentity(root, INNER_REPO_PATHS),
    }
  }
  return {
    workspace: captureRoot(workspaceRoot),
    candidate: captureRoot(candidateRoot),
    outer: {
      taskDocs: taskDocsManifest(outerRoot),
      repository: repositoryIdentity(outerRoot, OUTER_REPO_PATHS),
    },
    verifier: selectorIdentity(),
  }
}

function selectionStateSha256(state) {
  return sha256(JSON.stringify(state))
}

function nonBuildSelectionStateSha256(state) {
  const withoutBuild = (rootState) => ({
    source: rootState.source,
    releaseInputs: rootState.releaseInputs,
    runner: rootState.runner,
    runtimeIdentitySha256: rootState.runtime.identitySha256,
    repository: rootState.repository,
  })
  return sha256(JSON.stringify({
    workspace: withoutBuild(state.workspace),
    candidate: withoutBuild(state.candidate),
    outer: state.outer,
    verifier: state.verifier,
  }))
}

function validateRunRow(row, phase, index, experimentEvidence, frozen, runner, loadEvidence = loadReport) {
  const experiment = experimentEvidence.report
  const expectedRunId = `${experiment.experimentId}-${phase}-${index}`
  const expectedSequence = (index - 1) * 2 + (phase === 'baseline' ? 1 : 2)
  const slot = experiment.slots?.find(candidate => candidate.runId === expectedRunId)
  const loaded = loadEvidence(resolve(row.path))
  const report = loaded.report
  const startedAt = Date.parse(report.startedAt)
  const finishedAt = Date.parse(report.finishedAt)
  const claimedAt = Date.parse(report.attemptClaim?.at)
  if (report.schemaVersion !== runner.schemaVersion
    || report.mode !== 'fixed-attempt'
    || report.proofEligible !== true
    || loaded.fileSha256 !== row.fileSha256
    || row.runId !== expectedRunId
    || report.runId !== expectedRunId
    || report.phase !== phase
    || report.complete !== true
    || report.allPassed !== true
    || report.attempt?.index !== index
    || report.attempt?.phase !== phase
    || report.attempt?.experimentId !== experiment.experimentId
    || !slot
    || slot.sequence !== expectedSequence
    || slot.phase !== phase
    || slot.index !== index
    || !sameRealPath(slot.reportPath, loaded.path)
    || !sameRealPath(report.experimentManifest?.path, experimentEvidence.path)
    || report.experimentManifest?.reportSha256 !== experiment.reportSha256
    || report.attemptClaim?.event !== 'claimed'
    || report.attemptClaim?.sequence !== expectedSequence
    || report.attemptClaim?.runId !== expectedRunId
    || report.attemptClaim?.phase !== phase
    || report.attemptClaim?.index !== index
    || report.attemptClaim?.manifestSha256 !== experiment.reportSha256
    || !samePhaseIdentity(report.source, frozen.source)
    || !samePhaseIdentity(report.build, frozen.build)
    || JSON.stringify(report.runner) !== JSON.stringify(runner)
    || report.sourceIntegrity?.allPassed !== true
    || report.cleanup?.allPassed !== true
    || report.selfTest?.allPassed !== true
    || !Number.isFinite(startedAt)
    || !Number.isFinite(finishedAt)
    || !Number.isFinite(claimedAt)
    || startedAt > claimedAt
    || claimedAt > finishedAt) {
    throw new Error(`Invalid fixed ${phase} attempt ${index}`)
  }
  return {
    sequence: expectedSequence,
    runId: report.runId,
    fileSha256: loaded.fileSha256,
    reportSha256: report.reportSha256,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
  }
}

function captureRuntime(args) {
  const root = requiredPath(args, 'root', 'existing')
  const evidenceRoot = requiredPath(args, 'evidence-root', 'existing')
  const reportPath = requiredPath(args, 'report')
  assertEvidencePath(reportPath, evidenceRoot, [root], '--report')
  const report = withSealLock(reportPath, () => {
    const capture = () => ({
      verifier: selectorIdentity(),
      releaseInputs: releaseInputManifest(root),
      runtime: runtimeIdentity(root),
    })
    const initial = capture()
    const final = capture()
    if (selectionStateSha256(initial) !== selectionStateSha256(final)) {
      throw new Error('Runtime or release inputs drifted during capture')
    }
    return writeReport(reportPath, {
      schemaVersion: `${SCHEMA_VERSION}-runtime-report-v1`,
      capturedAt: new Date().toISOString(),
      root: realpathSync(root).replaceAll('\\', '/'),
      ...final,
      allPassed: true,
    })
  })
  console.log(JSON.stringify({ allPassed: true, report: reportPath, identitySha256: report.runtime.identitySha256 }, null, 2))
}

function verifyRuntime(args) {
  const root = requiredPath(args, 'root', 'existing')
  const evidenceRoot = requiredPath(args, 'evidence-root', 'existing')
  const manifestPath = requiredPath(args, 'manifest', 'existing')
  assertEvidencePath(manifestPath, evidenceRoot, [root], '--manifest')
  const expected = loadReport(manifestPath).report
  const observedRuntime = runtimeIdentity(root)
  const observedReleaseInputs = releaseInputManifest(root)
  if (expected.schemaVersion !== `${SCHEMA_VERSION}-runtime-report-v1`
    || expected.allPassed !== true
    || !sameRealPath(expected.root, root)
    || JSON.stringify(expected.verifier) !== JSON.stringify(selectorIdentity())
    || !samePhaseIdentity(expected.releaseInputs, observedReleaseInputs)
    || expected.runtime?.identitySha256 !== observedRuntime.identitySha256) {
    throw new Error('Runtime dependency or release input identity drifted')
  }
  console.log(JSON.stringify({ allPassed: true, identitySha256: observedRuntime.identitySha256 }, null, 2))
}

async function runQuality(args) {
  const workspaceRoot = requiredPath(args, 'workspace-root', 'existing')
  const candidateRoot = requiredPath(args, 'candidate-root', 'existing')
  const outerRoot = requiredPath(args, 'outer-root', 'existing')
  const evidenceRoot = requiredPath(args, 'evidence-root', 'existing')
  const reportPath = requiredPath(args, 'report')
  const forbiddenRoots = [workspaceRoot, candidateRoot, outerRoot]
  assertEvidencePath(reportPath, evidenceRoot, forbiddenRoots, '--report')

  const report = await withSealLock(reportPath, async () => {
    const initialState = captureSelectionState(workspaceRoot, candidateRoot, outerRoot)
    const receipts = []
    const logRoot = resolve(dirname(reportPath), `${basename(reportPath).replace(/\.json$/u, '')}-logs`)
    for (const row of QUALITY_COMMANDS) {
      const receipt = await runCommandReceipt(workspaceRoot, evidenceRoot, logRoot, row.id, row.command)
      receipts.push(receipt)
      if (!receipt.passed) break
    }
    if (receipts.every(row => row.passed) && receipts.length === QUALITY_COMMANDS.length) {
      receipts.push(await runCommandReceipt(candidateRoot, evidenceRoot, logRoot, 'workspace-diff-check', [
        'git', '-C', workspaceRoot, 'diff', '--check', '--', ...INNER_REPO_PATHS,
      ]))
      receipts.push(await runCommandReceipt(candidateRoot, evidenceRoot, logRoot, 'candidate-diff-check', [
        'git', '-C', candidateRoot, 'diff', '--check', '--', ...INNER_REPO_PATHS,
      ]))
      receipts.push(await runCommandReceipt(outerRoot, evidenceRoot, logRoot, 'outer-diff-check', [
        'git', '-C', outerRoot, 'diff', '--check', '--', ...OUTER_REPO_PATHS,
      ]))
    }
    const finalState = captureSelectionState(workspaceRoot, candidateRoot, outerRoot)
    const checks = receipts.map(({ id, passed }) => ({ id, passed }))
    const stateStable = nonBuildSelectionStateSha256(initialState) === nonBuildSelectionStateSha256(finalState)
    const workspaceMatchesCandidate = samePhaseIdentity(finalState.workspace.source, finalState.candidate.source)
      && samePhaseIdentity(finalState.workspace.releaseInputs, finalState.candidate.releaseInputs)
      && samePhaseIdentity(finalState.workspace.build, finalState.candidate.build)
      && JSON.stringify(finalState.workspace.runner) === JSON.stringify(finalState.candidate.runner)
      && finalState.workspace.runtime.identitySha256 === finalState.candidate.runtime.identitySha256
    const allPassed = exactPassingCheckSet(checks, REQUIRED_QUALITY_CHECK_IDS)
      && stateStable
      && workspaceMatchesCandidate
    return writeReport(reportPath, {
      schemaVersion: `${SCHEMA_VERSION}-quality-v1`,
      capturedAt: new Date().toISOString(),
      allPassed,
      workspaceRoot: realpathSync(workspaceRoot).replaceAll('\\', '/'),
      candidateRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      outerRoot: realpathSync(outerRoot).replaceAll('\\', '/'),
      launchRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      state: finalState,
      selectionStateSha256: selectionStateSha256(finalState),
      stateStable,
      workspaceMatchesCandidate,
      checks,
      receipts,
    })
  })
  console.log(JSON.stringify({ allPassed: report.allPassed, report: reportPath, reportSha256: report.reportSha256 }, null, 2))
  if (!report.allPassed) process.exitCode = 1
}

function loadBaselineBinding(pointerPath, workspaceRoot, candidateRoot, outerRoot, evidenceRoot) {
  const expectedPointerPath = resolve(outerRoot, BASELINE_POINTER_RELATIVE_PATH)
  if (!sameRealPath(pointerPath, expectedPointerPath)) {
    throw new Error(`--baseline-pointer must equal ${expectedPointerPath}`)
  }
  const pointerEvidence = loadJsonFile(pointerPath)
  const pointer = pointerEvidence.value
  if (pointer.schemaVersion !== 1
    || pointer.kind !== 'devhub-release-hardening-baseline-pointer'
    || typeof pointer.stateRoot !== 'string'
    || pointer.stateRoot.trim() === ''
    || typeof pointer.manifestPath !== 'string'
    || pointer.manifestPath.trim() === ''
    || !/^[a-f0-9]{64}$/u.test(pointer.manifestSha256)
    || !/^[a-f0-9]{64}$/u.test(pointer.sourceManifestSha256)
    || !/^[a-f0-9]{64}$/u.test(pointer.buildManifestSha256)
    || !Number.isInteger(pointer.sourceFileCount)
    || pointer.sourceFileCount <= 0
    || !Number.isInteger(pointer.buildFileCount)
    || pointer.buildFileCount <= 0
    || pointer.preEditSourceDriftCount !== 0
    || pointer.preEditBuildDriftCount !== 0) {
    throw new Error('Baseline pointer schema or pre-edit drift contract is invalid')
  }

  const stateRoot = realpathSync(String(pointer.stateRoot ?? ''))
  const manifestPath = realpathSync(String(pointer.manifestPath ?? ''))
  if (!sameRealPath(dirname(manifestPath), stateRoot)) {
    throw new Error('Baseline manifest must be a direct child of the pointed state root')
  }
  for (const root of [workspaceRoot, candidateRoot, outerRoot, evidenceRoot]) {
    if (pathIsInside(root, stateRoot) || pathIsInside(root, manifestPath)) {
      throw new Error(`Baseline state must be outside mutable source/evidence root: ${root}`)
    }
  }

  const manifestEvidence = loadJsonFile(manifestPath)
  const manifest = manifestEvidence.value
  if (manifestEvidence.fileSha256 !== pointer.manifestSha256) {
    throw new Error('Baseline manifest file hash does not match the pointer')
  }
  if (manifest.schemaVersion !== 1
    || manifest.kind !== 'devhub-release-hardening-pre-change-baseline'
    || !reportHashMatches(manifest)
    || !sameRealPath(manifest.stateRoot, stateRoot)
    || manifest.source?.manifestSha256 !== pointer.sourceManifestSha256
    || manifest.source?.fileCount !== pointer.sourceFileCount
    || manifest.build?.manifestSha256 !== pointer.buildManifestSha256
    || manifest.build?.fileCount !== pointer.buildFileCount) {
    throw new Error('Baseline manifest does not match the pointer contract')
  }

  return {
    pointer,
    manifest,
    stateRoot: stateRoot.replaceAll('\\', '/'),
    pointerEvidence: {
      path: pointerEvidence.path,
      fileSha256: pointerEvidence.fileSha256,
    },
    manifestEvidence: {
      path: manifestEvidence.path,
      fileSha256: manifestEvidence.fileSha256,
      reportSha256: manifest.reportSha256,
    },
  }
}

function selectCandidate(args, hooks = {}) {
  const loadEvidence = hooks.loadReport ?? loadReport
  const captureState = hooks.captureSelectionState ?? captureSelectionState
  const writeSelectionReport = hooks.writeReport ?? writeReport
  const seal = hooks.withSealLock ?? withSealLock
  const validateAttempt = hooks.validateRunRow ?? validateRunRow
  const log = hooks.log ?? console.log
  const workspaceRoot = requiredPath(args, 'workspace-root', 'existing')
  const candidateRoot = requiredPath(args, 'candidate-root', 'existing')
  const outerRoot = requiredPath(args, 'outer-root', 'existing')
  const evidenceRoot = requiredPath(args, 'evidence-root', 'existing')
  const baselinePointerPath = requiredPath(args, 'baseline-pointer', 'existing')
  const reportPath = requiredPath(args, 'report')
  const forbiddenRoots = [workspaceRoot, candidateRoot, outerRoot]
  assertEvidencePath(reportPath, evidenceRoot, forbiddenRoots, '--report')
  const evidencePaths = Object.fromEntries([
    'experiment-report',
    'comparison-report',
    'soak-report',
    'runtime-before',
    'runtime-after',
    'quality-report',
    'electron-matrix-report',
  ].map(key => {
    const path = requiredPath(args, key, 'existing')
    return [key, canonicalEvidencePath(path, evidenceRoot, forbiddenRoots, `--${key}`)]
  }))

  return seal(reportPath, () => {
  const experimentEvidence = loadEvidence(evidencePaths['experiment-report'])
  const comparisonEvidence = loadEvidence(evidencePaths['comparison-report'])
  const soakEvidence = loadEvidence(evidencePaths['soak-report'])
  const runtimeBeforeEvidence = loadEvidence(evidencePaths['runtime-before'])
  const runtimeAfterEvidence = loadEvidence(evidencePaths['runtime-after'])
  const qualityEvidence = loadEvidence(evidencePaths['quality-report'])
  const electronMatrixEvidence = loadEvidence(evidencePaths['electron-matrix-report'])
  const baselineBinding = loadBaselineBinding(
    baselinePointerPath,
    workspaceRoot,
    candidateRoot,
    outerRoot,
    evidenceRoot
  )
  const experiment = experimentEvidence.report
  const comparison = comparisonEvidence.report
  const soak = soakEvidence.report
  const runtimeBefore = runtimeBeforeEvidence.report
  const runtimeAfter = runtimeAfterEvidence.report
  const quality = qualityEvidence.report
  const electronMatrix = electronMatrixEvidence.report
  if (typeof experiment.ledgerPath !== 'string' || !existsSync(resolve(experiment.ledgerPath))) {
    throw new Error('Experiment ledger is missing')
  }
  const ledgerPath = canonicalEvidencePath(
    resolve(experiment.ledgerPath),
    evidenceRoot,
    forbiddenRoots,
    'experiment ledger'
  )
  const experimentLedger = canonicalFileRecord(ledgerPath, relative(evidenceRoot, ledgerPath))
  const diagnosticPath = canonicalEvidencePath(
    resolve(experiment.authorizingDiagnostic?.path),
    evidenceRoot,
    forbiddenRoots,
    'authorizing diagnostic'
  )
  const diagnosticEvidence = loadEvidence(diagnosticPath)
  const diagnostic = diagnosticEvidence.report
  const initialState = captureState(workspaceRoot, candidateRoot, outerRoot)
  const workspaceSource = initialState.workspace.source
  const workspaceReleaseInputs = initialState.workspace.releaseInputs
  const workspaceBuild = initialState.workspace.build
  const workspaceRunner = initialState.workspace.runner
  const candidateSource = initialState.candidate.source
  const candidateReleaseInputs = initialState.candidate.releaseInputs
  const candidateBuild = initialState.candidate.build
  const candidateRunner = initialState.candidate.runner
  const currentRuntime = initialState.candidate.runtime
  const currentSelector = initialState.verifier
  const performanceSchema = candidateRunner.schemaVersion

  const checks = []
  const check = (name, passed) => checks.push({ name, passed: passed === true })
  check('workspace source/build/runner equals exact candidate',
    samePhaseIdentity(workspaceSource, candidateSource)
      && samePhaseIdentity(workspaceReleaseInputs, candidateReleaseInputs)
      && samePhaseIdentity(workspaceBuild, candidateBuild)
      && JSON.stringify(workspaceRunner) === JSON.stringify(candidateRunner)
      && initialState.workspace.runtime.identitySha256 === currentRuntime.identitySha256
      && initialState.workspace.repository.head === initialState.candidate.repository.head)
  check('quality gate is complete, immutable, and bound to current source/build/runtime/task docs',
    quality.schemaVersion === `${SCHEMA_VERSION}-quality-v1`
      && quality.allPassed === true
      && sameRealPath(quality.workspaceRoot, workspaceRoot)
      && sameRealPath(quality.candidateRoot, candidateRoot)
      && sameRealPath(quality.outerRoot, outerRoot)
      && sameRealPath(quality.launchRoot, candidateRoot)
      && quality.selectionStateSha256 === selectionStateSha256(initialState)
      && exactPassingCheckSet(quality.checks, REQUIRED_QUALITY_CHECK_IDS)
      && receiptLogsMatch(quality.receipts, evidenceRoot, forbiddenRoots))
  check('single-instance Electron matrix is complete and bound to the quality candidate',
    electronMatrix.schemaVersion === `${SCHEMA_VERSION}-electron-matrix-v1`
      && electronMatrix.allPassed === true
      && sameRealPath(electronMatrix.workspaceRoot, workspaceRoot)
      && sameRealPath(electronMatrix.candidateRoot, candidateRoot)
      && sameRealPath(electronMatrix.outerRoot, outerRoot)
      && sameRealPath(electronMatrix.launchRoot, candidateRoot)
      && electronMatrix.selectionStateSha256 === selectionStateSha256(initialState)
      && sameRealPath(electronMatrix.qualityReport?.path, qualityEvidence.path)
      && electronMatrix.qualityReport?.fileSha256 === qualityEvidence.fileSha256
      && electronMatrix.qualityReport?.reportSha256 === quality.reportSha256
      && electronMatrixEvidenceComplete(electronMatrix.checks))
  check('authorizing diagnostic is passing and identity-bound',
    diagnostic.schemaVersion === `${performanceSchema}-diagnostic-v1`
      && diagnostic.runId === experiment.authorizingDiagnostic?.runId
      && diagnostic.phase === 'changed'
      && diagnostic.mode === 'diagnostic'
      && diagnostic.proofEligible === false
      && diagnostic.complete === true
      && diagnostic.allPassed === true
      && diagnosticEvidence.fileSha256 === experiment.authorizingDiagnostic?.fileSha256
      && diagnostic.reportSha256 === experiment.authorizingDiagnostic?.reportSha256
      && diagnostic.finishedAt === experiment.authorizingDiagnostic?.finishedAt
      && sameRealPath(diagnostic.git?.root, candidateRoot)
      && samePhaseIdentity(diagnostic.source, candidateSource)
      && samePhaseIdentity(diagnostic.build, candidateBuild)
      && JSON.stringify(diagnostic.runner) === JSON.stringify(candidateRunner)
      && diagnostic.sourceIntegrity?.allPassed === true
      && diagnostic.cleanup?.allPassed === true
      && diagnostic.selfTest?.allPassed === true)
  check('experiment is complete and binds candidate source/build/runner',
    experiment.schemaVersion === `${performanceSchema}-experiment-v1`
      && experiment.complete === true
      && sameRealPath(experiment.phases?.changed?.git?.root, candidateRoot)
      && samePhaseIdentity(experiment.phases?.changed?.source, candidateSource)
      && samePhaseIdentity(experiment.phases?.changed?.build, candidateBuild)
      && JSON.stringify(experiment.runner) === JSON.stringify(candidateRunner)
      && JSON.stringify(experiment.rootRunners?.baseline) === JSON.stringify(candidateRunner)
      && JSON.stringify(experiment.rootRunners?.changed) === JSON.stringify(candidateRunner)
      && experiment.slots?.length === 10)
  check('frozen experiment baseline is bound to the immutable pre-change pointer',
    samePhaseIdentity(experiment.phases?.baseline?.source, baselineBinding.manifest.source)
      && samePhaseIdentity(experiment.phases?.baseline?.build, baselineBinding.manifest.build)
      && pathIsInside(baselineBinding.stateRoot, experiment.phases?.baseline?.git?.root)
      && Number.isFinite(Date.parse(baselineBinding.manifest.capturedAt))
      && Date.parse(baselineBinding.manifest.capturedAt) <= Date.parse(experiment.createdAt))
  check('comparison is a passing immutable 5+5 result',
    comparison.schemaVersion === `${performanceSchema}-comparison-v1`
      && comparison.complete === true
      && comparison.allPassed === true
      && comparison.experimentId === experiment.experimentId
      && comparison.fixedAttemptCountPerPhase === 5
      && comparison.aggregation === 'median of all five run-level metrics; no outlier removal'
      && comparison.outlierPolicy === 'none'
      && sameRealPath(comparison.experimentManifest?.path, experimentEvidence.path)
      && sameRealPath(comparison.experimentManifest?.ledgerPath, experiment.ledgerPath)
      && comparison.experimentManifest?.reportSha256 === experiment.reportSha256
      && comparison.runnerSha256 === candidateRunner.sha256
      && exactPassingCheckSet(comparison.checks, REQUIRED_COMPARISON_CHECK_IDS)
      && comparison.baselineRuns?.length === 5
      && comparison.changedRuns?.length === 5)

  const attempts = []
  for (const phase of ['baseline', 'changed']) {
    const rows = comparison[`${phase}Runs`] ?? []
    for (let index = 1; index <= 5; index += 1) {
      if (typeof rows[index - 1]?.path !== 'string') throw new Error(`Missing fixed ${phase} attempt ${index}`)
      const attemptPath = canonicalEvidencePath(
        resolve(rows[index - 1].path),
        evidenceRoot,
        forbiddenRoots,
        `fixed ${phase} attempt ${index}`
      )
      attempts.push(validateAttempt(
        { ...rows[index - 1], path: attemptPath },
        phase,
        index,
        experimentEvidence,
        experiment.phases[phase],
        candidateRunner,
        loadEvidence
      ))
    }
  }
  const orderedAttempts = attempts.toSorted((left, right) => left.sequence - right.sequence)
  check('all ten fixed attempts are hash-valid, identity-bound, and serial',
    orderedAttempts.length === 10
      && orderedAttempts.every((row, index) => row.sequence === index + 1
        && (index === 0 || Date.parse(row.startedAt) >= Date.parse(orderedAttempts[index - 1].finishedAt))))
  check('soak is passing and binds the exact candidate/comparison',
    soak.schemaVersion === `${performanceSchema}-soak-v1`
      && soak.complete === true
      && soak.allPassed === true
      && soak.phase === 'changed'
      && soak.mode === 'soak-proof'
      && soak.proofEligible === true
      && soak.runId === `${experiment.experimentId}-soak`
      && samePhaseIdentity(soak.source, candidateSource)
      && samePhaseIdentity(soak.build, candidateBuild)
      && JSON.stringify(soak.runner) === JSON.stringify(candidateRunner)
      && sameRealPath(soak.experimentManifest?.path, experimentEvidence.path)
      && soak.experimentManifest?.reportSha256 === experiment.reportSha256
      && sameRealPath(soak.comparisonBudget?.path, comparisonEvidence.path)
      && soak.comparisonBudget?.reportSha256 === comparison.reportSha256
      && soak.soakSummary?.allPassed === true
      && soak.cleanup?.allPassed === true
      && soak.sourceIntegrity?.allPassed === true
      && soak.selfTest?.allPassed === true)

  const chronology = {
    runtimeBefore: Date.parse(runtimeBefore.capturedAt),
    diagnosticStart: Date.parse(diagnostic.startedAt),
    diagnosticFinish: Date.parse(diagnostic.finishedAt),
    experiment: Date.parse(experiment.createdAt),
    firstAttempt: Math.min(...orderedAttempts.map(row => Date.parse(row.startedAt))),
    lastAttempt: Math.max(...orderedAttempts.map(row => Date.parse(row.finishedAt))),
    comparison: Date.parse(comparison.createdAt),
    soakStart: Date.parse(soak.startedAt),
    soakFinish: Date.parse(soak.finishedAt),
    runtimeAfter: Date.parse(runtimeAfter.capturedAt),
  }
  check('runtime stayed stable from pre-diagnostic capture through final selection',
    runtimeBefore.schemaVersion === `${SCHEMA_VERSION}-runtime-report-v1`
      && runtimeAfter.schemaVersion === `${SCHEMA_VERSION}-runtime-report-v1`
      && runtimeBefore.allPassed === true
      && runtimeAfter.allPassed === true
      && sameRealPath(runtimeBefore.root, candidateRoot)
      && sameRealPath(runtimeAfter.root, candidateRoot)
      && JSON.stringify(runtimeBefore.verifier) === JSON.stringify(currentSelector)
      && JSON.stringify(runtimeAfter.verifier) === JSON.stringify(currentSelector)
      && samePhaseIdentity(runtimeBefore.releaseInputs, candidateReleaseInputs)
      && samePhaseIdentity(runtimeAfter.releaseInputs, candidateReleaseInputs)
      && runtimeBefore.runtime?.identitySha256 === currentRuntime.identitySha256
      && runtimeAfter.runtime?.identitySha256 === currentRuntime.identitySha256
      && Object.values(chronology).every(Number.isFinite)
      && chronology.runtimeBefore <= chronology.diagnosticStart
      && chronology.diagnosticStart <= chronology.diagnosticFinish
      && chronology.diagnosticFinish <= chronology.experiment
      && chronology.experiment <= chronology.firstAttempt
      && chronology.lastAttempt <= chronology.comparison
      && chronology.comparison <= chronology.soakStart
      && chronology.soakStart <= chronology.soakFinish
      && chronology.soakFinish <= chronology.runtimeAfter)

  const finalState = captureState(workspaceRoot, candidateRoot, outerRoot)
  check('source/build/runtime/repository/task docs stayed stable during selection',
    selectionStateSha256(initialState) === selectionStateSha256(finalState))

  if (!checks.every(row => row.passed)) {
    throw new Error(`Candidate selection failed: ${checks.filter(row => !row.passed).map(row => row.name).join(', ')}`)
  }
  const report = writeSelectionReport(reportPath, {
    schemaVersion: `${SCHEMA_VERSION}-selection-v1`,
    selectedAt: new Date().toISOString(),
    status: 'source-candidate-selected',
    allPassed: true,
    workspaceRoot: realpathSync(workspaceRoot).replaceAll('\\', '/'),
    candidateRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
    outerRoot: realpathSync(outerRoot).replaceAll('\\', '/'),
    evidenceRoot: realpathSync(evidenceRoot).replaceAll('\\', '/'),
    launchRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
    source: finalState.candidate.source,
    releaseInputs: finalState.candidate.releaseInputs,
    build: finalState.candidate.build,
    runner: finalState.candidate.runner,
    verifier: finalState.verifier,
    runtimeIdentitySha256: finalState.candidate.runtime.identitySha256,
    workspace: finalState.workspace,
    outer: finalState.outer,
    selectionStateSha256: selectionStateSha256(finalState),
    baselineEvidence: {
      stateRoot: baselineBinding.stateRoot,
      pointer: baselineBinding.pointerEvidence,
      manifest: baselineBinding.manifestEvidence,
      source: {
        fileCount: baselineBinding.manifest.source.fileCount,
        manifestSha256: baselineBinding.manifest.source.manifestSha256,
      },
      build: {
        fileCount: baselineBinding.manifest.build.fileCount,
        manifestSha256: baselineBinding.manifest.build.manifestSha256,
      },
    },
    qualityEvidence: {
      quality: { path: qualityEvidence.path, fileSha256: qualityEvidence.fileSha256, reportSha256: quality.reportSha256 },
      electronMatrix: {
        path: electronMatrixEvidence.path,
        fileSha256: electronMatrixEvidence.fileSha256,
        reportSha256: electronMatrix.reportSha256,
      },
    },
    dynamicEvidence: {
      diagnostic: {
        path: diagnosticEvidence.path,
        fileSha256: diagnosticEvidence.fileSha256,
        reportSha256: diagnostic.reportSha256,
      },
      experiment: { path: experimentEvidence.path, fileSha256: experimentEvidence.fileSha256, reportSha256: experiment.reportSha256 },
      experimentLedger,
      comparison: { path: comparisonEvidence.path, fileSha256: comparisonEvidence.fileSha256, reportSha256: comparison.reportSha256 },
      soak: { path: soakEvidence.path, fileSha256: soakEvidence.fileSha256, reportSha256: soak.reportSha256 },
      runtimeBefore: { path: runtimeBeforeEvidence.path, fileSha256: runtimeBeforeEvidence.fileSha256, reportSha256: runtimeBefore.reportSha256 },
      runtimeAfter: { path: runtimeAfterEvidence.path, fileSha256: runtimeAfterEvidence.fileSha256, reportSha256: runtimeAfter.reportSha256 },
      attempts: orderedAttempts,
    },
    checks,
  })
  log(JSON.stringify({ allPassed: true, status: report.status, report: reportPath, reportSha256: report.reportSha256 }, null, 2))
  })
}

async function selfTest() {
  const root = mkdtempSync(join(tmpdir(), 'devhub-release-candidate-self-test-'))
  let caseCount = 0
  const assertCase = (passed, message) => {
    if (!passed) throw new Error(message)
    caseCount += 1
  }
  const assertThrows = (action, pattern, message) => {
    let failure
    try {
      action()
    } catch (error) {
      failure = error
    }
    assertCase(failure instanceof Error && pattern.test(failure.message), `${message}: ${failure?.message ?? 'no error thrown'}`)
  }
  try {
    const nodeEnvironment = commandEnvironment(['node'])
    const pnpmEnvironment = commandEnvironment(['pnpm'])
    const gitnexusEnvironment = commandEnvironment(['gitnexus'])
    assertCase(
      nodeEnvironment === process.env
        && pnpmEnvironment !== process.env
        && pnpmEnvironment.pnpm_config_verify_deps_before_run === 'warn'
        && pnpmEnvironment.PATH === process.env.PATH
        && gitnexusEnvironment !== process.env
        && gitnexusEnvironment.GIT_CONFIG_KEY_0 === 'core.autocrlf'
        && gitnexusEnvironment.GIT_CONFIG_VALUE_0 === 'false',
      'quality command environment must bound pnpm and GitNexus without changing unrelated commands'
    )
    const timedChildPidPath = join(root, 'timed-grandchild.pid')
    const hangScript = "const { spawn } = require('node:child_process'); const { writeFileSync } = require('node:fs'); const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); writeFileSync(process.argv[1], String(child.pid)); setInterval(() => {}, 1000)"
    const timedResult = await spawnCommand(root, ['node', '-e', hangScript, timedChildPidPath], 1_000)
    const timedChildPid = existsSync(timedChildPidPath)
      ? Number.parseInt(readFileSync(timedChildPidPath, 'utf8'), 10)
      : Number.NaN
    assertCase(
      timedResult.timedOut === true
        && timedResult.cleanup?.verified === true
        && Number.isInteger(timedChildPid)
        && !processIsAlive(timedChildPid),
      'timed command process tree was not reaped'
    )

    const asyncLockTarget = join(root, 'async-lock-target.json')
    let asyncLockEntered = false
    const pendingLock = withSealLock(asyncLockTarget, async () => {
      asyncLockEntered = true
      await delay(25)
    })
    assertCase(asyncLockEntered && existsSync(`${asyncLockTarget}.lock`), 'async seal lock was released before work completed')
    await pendingLock
    assertCase(!existsSync(`${asyncLockTarget}.lock`), 'async seal lock was not released after work completed')

    mkdirSync(join(root, 'tree'), { recursive: true })
    writeFileSync(join(root, 'tree', 'a.txt'), 'a', 'utf8')
    const before = treeIdentity(join(root, 'tree'))
    writeFileSync(join(root, 'tree', 'a.txt'), 'b', 'utf8')
    const after = treeIdentity(join(root, 'tree'))

    const releaseFixtureRoot = join(root, 'candidate')
    for (const path of [...SOURCE_ROOTS, ...RELEASE_INPUT_ROOTS]) {
      mkdirSync(join(releaseFixtureRoot, path), { recursive: true })
    }
    for (const path of [...SOURCE_FILES, ...RELEASE_INPUT_FILES]) {
      mkdirSync(dirname(join(releaseFixtureRoot, path)), { recursive: true })
      writeFileSync(join(releaseFixtureRoot, path), path, 'utf8')
    }
    const releaseBefore = releaseInputManifest(releaseFixtureRoot)
    writeFileSync(join(releaseFixtureRoot, 'resources', 'runtime.txt'), 'changed', 'utf8')
    const releaseAfter = releaseInputManifest(releaseFixtureRoot)
    writeFileSync(join(releaseFixtureRoot, 'src', 'test', 'setup.ts'), 'test setup changed', 'utf8')
    const testInputAfter = releaseInputManifest(releaseFixtureRoot)
    writeFileSync(join(releaseFixtureRoot, 'playwright.config.ts'), 'playwright config changed', 'utf8')
    const configInputAfter = releaseInputManifest(releaseFixtureRoot)

    const report = { value: 1, reportSha256Basis: 'all fields except reportSha256' }
    report.reportSha256 = sha256(JSON.stringify(report))
    assertCase(before.treeSha256 !== after.treeSha256, 'tree drift was not detected')
    assertCase(releaseBefore.manifestSha256 !== releaseAfter.manifestSha256, 'release input drift was not detected')
    assertCase(releaseAfter.manifestSha256 !== testInputAfter.manifestSha256, 'test setup drift was not detected')
    assertCase(testInputAfter.manifestSha256 !== configInputAfter.manifestSha256, 'typecheck config drift was not detected')
    assertCase(reportHashMatches(report), 'valid report hash was rejected')
    report.value = 2
    assertCase(!reportHashMatches(report), 'tampered report was accepted')

    const { buildRepresentativePerformanceComparisonReport } = await import('./verify-r9-floating-surface-performance.mjs')
    const producerComparison = buildRepresentativePerformanceComparisonReport()
    const exactChecks = producerComparison.checks
    assertCase(
      producerComparison.complete === true
        && producerComparison.allPassed === true
        && exactPassingCheckSet(exactChecks, REQUIRED_COMPARISON_CHECK_IDS),
      'performance producer comparison report was rejected by the release selector'
    )
    assertCase(!exactPassingCheckSet([], REQUIRED_COMPARISON_CHECK_IDS), 'empty comparison checks were accepted')
    assertCase(!exactPassingCheckSet([...exactChecks.slice(0, -1), exactChecks[0]], REQUIRED_COMPARISON_CHECK_IDS), 'duplicate comparison checks were accepted')

    const evidenceRoot = join(root, 'evidence')
    const workspaceRoot = join(root, 'workspace')
    const candidateRoot = join(root, 'candidate-root')
    const outerRoot = join(root, 'outer')
    for (const path of [evidenceRoot, workspaceRoot, candidateRoot, outerRoot]) mkdirSync(path, { recursive: true })
    const outsideReport = join(evidenceRoot, 'outside.json')
    assertEvidencePath(outsideReport, evidenceRoot, [workspaceRoot, candidateRoot, outerRoot], 'outside report')
    caseCount += 1
    assertThrows(
      () => assertEvidencePath(join(candidateRoot, 'inside.json'), evidenceRoot, [workspaceRoot, candidateRoot, outerRoot], 'inside report'),
      /inside --evidence-root|outside source\/build root/u,
      'candidate-contained report was accepted'
    )

    const immutablePath = join(evidenceRoot, 'immutable.json')
    const immutable = writeReport(immutablePath, { value: 'sealed' })
    const immutableLoaded = loadReport(join(evidenceRoot, '.', 'immutable.json'))
    assertCase(
      immutableLoaded.report.reportSha256 === immutable.reportSha256
        && sameRealPath(immutableLoaded.path, realpathSync(immutablePath)),
      'atomic report was not reloaded from its canonical identity'
    )
    assertThrows(() => writeReport(immutablePath, { value: 'overwrite' }), /Refusing to overwrite immutable file/u, 'immutable report was overwritten')

    const lockTarget = join(evidenceRoot, 'lock-target.json')
    let lockRan = false
    withSealLock(lockTarget, () => { lockRan = true })
    assertCase(lockRan && !existsSync(`${lockTarget}.lock`), 'seal lock was not released')
    writeFileSync(`${lockTarget}.lock`, 'occupied', 'utf8')
    assertThrows(() => withSealLock(lockTarget, () => undefined), /EEXIST/u, 'concurrent seal lock was accepted')
    rmSync(`${lockTarget}.lock`, { force: true })

    const manifest = { fileCount: 1, manifestSha256: 'a'.repeat(64) }
    const releaseInputs = { ...manifest, source: manifest }
    const build = { fileCount: 1, manifestSha256: 'b'.repeat(64) }
    const baselineStateRoot = join(root, 'baseline-state')
    const baselineRoot = join(baselineStateRoot, 'frozen-root')
    mkdirSync(baselineRoot, { recursive: true })
    const baselineManifestPath = join(baselineStateRoot, 'baseline-manifest.json')
    const baselineManifest = {
      schemaVersion: 1,
      kind: 'devhub-release-hardening-pre-change-baseline',
      capturedAt: new Date(Date.UTC(2025, 11, 31, 23, 59, 59)).toISOString(),
      stateRoot: realpathSync(baselineStateRoot).replaceAll('\\', '/'),
      source: manifest,
      build,
      reportSha256Basis: 'all fields except reportSha256',
    }
    baselineManifest.reportSha256 = sha256(JSON.stringify(baselineManifest))
    writeFileSync(baselineManifestPath, `${JSON.stringify(baselineManifest, null, 2)}\n`, 'utf8')
    const baselinePointerPath = join(outerRoot, BASELINE_POINTER_RELATIVE_PATH)
    mkdirSync(dirname(baselinePointerPath), { recursive: true })
    const baselinePointer = {
      schemaVersion: 1,
      kind: 'devhub-release-hardening-baseline-pointer',
      stateRoot: realpathSync(baselineStateRoot).replaceAll('\\', '/'),
      manifestPath: realpathSync(baselineManifestPath).replaceAll('\\', '/'),
      manifestSha256: sha256(readFileSync(baselineManifestPath)),
      sourceManifestSha256: manifest.manifestSha256,
      buildManifestSha256: build.manifestSha256,
      sourceFileCount: manifest.fileCount,
      buildFileCount: build.fileCount,
      preEditSourceDriftCount: 0,
      preEditBuildDriftCount: 0,
    }
    writeFileSync(baselinePointerPath, `${JSON.stringify(baselinePointer, null, 2)}\n`, 'utf8')
    const runner = { schemaVersion: 'performance-fixture-v1', size: 1, sha256: 'runner-sha' }
    const runtime = { identitySha256: 'runtime-sha' }
    const repository = rootPath => ({ root: realpathSync(rootPath).replaceAll('\\', '/'), head: 'head-sha', branch: '(detached)', scopedStatusEntryCount: 0, scopedStatusSha256: sha256('') })
    const state = {
      workspace: { source: manifest, releaseInputs, build, runner, runtime, repository: repository(workspaceRoot) },
      candidate: { source: manifest, releaseInputs, build, runner, runtime, repository: repository(candidateRoot) },
      outer: { taskDocs: manifest, repository: repository(outerRoot) },
      verifier: { path: 'scripts/verify-release-source-candidate.mjs', size: 1, sha256: 'selector-sha' },
    }
    const stateSha = selectionStateSha256(state)
    const loaded = new Map()
    const register = (path, reportBody, fileSha256 = `${basename(path)}-file-sha`) => {
      mkdirSync(dirname(path), { recursive: true })
      if (!existsSync(path)) writeFileSync(path, '{}', 'utf8')
      const row = { path: resolve(path), fileSha256, report: reportBody }
      loaded.set(resolve(path), row)
      return row
    }
    const iso = offset => new Date(Date.UTC(2026, 0, 1) + offset).toISOString()
    const experimentPath = join(evidenceRoot, 'experiment.json')
    const comparisonPath = join(evidenceRoot, 'comparison.json')
    const soakPath = join(evidenceRoot, 'soak.json')
    const runtimeBeforePath = join(evidenceRoot, 'runtime-before.json')
    const runtimeAfterPath = join(evidenceRoot, 'runtime-after.json')
    const qualityPath = join(evidenceRoot, 'quality.json')
    const matrixPath = join(evidenceRoot, 'matrix.json')
    const diagnosticPath = join(evidenceRoot, 'diagnostic.json')
    const ledgerPath = join(evidenceRoot, 'attempts.jsonl')
    writeFileSync(ledgerPath, '{"event":"fixture"}\n', 'utf8')
    const experimentSha = 'experiment-report-sha'
    const diagnosticSha = 'diagnostic-report-sha'
    const comparisonSha = 'comparison-report-sha'
    const baselinePhaseState = { source: manifest, build, git: { root: realpathSync(baselineRoot).replaceAll('\\', '/') } }
    const changedPhaseState = { source: manifest, build, git: { root: realpathSync(candidateRoot).replaceAll('\\', '/') } }
    const slots = []
    const baselineRuns = []
    const changedRuns = []
    for (let index = 1; index <= 5; index += 1) {
      for (const [phase, sequence, rows] of [
        ['baseline', index * 2 - 1, baselineRuns],
        ['changed', index * 2, changedRuns],
      ]) {
        const runId = `fixture-${phase}-${index}`
        const path = join(evidenceRoot, `${runId}.json`)
        const fileSha256 = `${runId}-file-sha`
        const startedAt = iso(4_000 + sequence * 100)
        const finishedAt = iso(4_050 + sequence * 100)
        slots.push({ sequence, phase, index, runId, reportPath: resolve(path) })
        rows.push({ runId, path: resolve(path), fileSha256 })
        register(path, {
          schemaVersion: runner.schemaVersion,
          reportSha256: `${runId}-report-sha`,
          runId,
          phase,
          mode: 'fixed-attempt',
          proofEligible: true,
          complete: true,
          allPassed: true,
          startedAt,
          finishedAt,
          attempt: { index, phase, experimentId: 'fixture' },
          attemptClaim: {
            event: 'claimed',
            at: iso(4_025 + sequence * 100),
            sequence,
            runId,
            phase,
            index,
            manifestSha256: experimentSha,
          },
          experimentManifest: { path: resolve(experimentPath), reportSha256: experimentSha },
          source: manifest,
          build,
          runner,
          sourceIntegrity: { allPassed: true },
          cleanup: { allPassed: true },
          selfTest: { allPassed: true },
        }, fileSha256)
      }
    }
    slots.sort((left, right) => left.sequence - right.sequence)
    const diagnostic = {
      schemaVersion: `${runner.schemaVersion}-diagnostic-v1`,
      reportSha256: diagnosticSha,
      runId: 'fixture-diagnostic',
      phase: 'changed',
      mode: 'diagnostic',
      proofEligible: false,
      complete: true,
      allPassed: true,
      startedAt: iso(1_000),
      finishedAt: iso(2_000),
      git: { root: realpathSync(candidateRoot).replaceAll('\\', '/') },
      source: manifest,
      build,
      runner,
      sourceIntegrity: { allPassed: true },
      cleanup: { allPassed: true },
      selfTest: { allPassed: true },
    }
    const diagnosticEvidence = register(diagnosticPath, diagnostic, 'diagnostic-file-sha')
    const experiment = {
      schemaVersion: `${runner.schemaVersion}-experiment-v1`,
      reportSha256: experimentSha,
      experimentId: 'fixture',
      createdAt: iso(3_000),
      complete: true,
      ledgerPath: resolve(ledgerPath),
      authorizingDiagnostic: {
        path: resolve(diagnosticPath),
        runId: diagnostic.runId,
        fileSha256: diagnosticEvidence.fileSha256,
        reportSha256: diagnosticSha,
        finishedAt: diagnostic.finishedAt,
      },
      phases: { baseline: baselinePhaseState, changed: changedPhaseState },
      runner,
      rootRunners: { baseline: runner, changed: runner },
      slots,
    }
    register(experimentPath, experiment, 'experiment-file-sha')
    const comparison = {
      schemaVersion: `${runner.schemaVersion}-comparison-v1`,
      reportSha256: comparisonSha,
      createdAt: iso(6_000),
      complete: true,
      allPassed: true,
      experimentId: 'fixture',
      fixedAttemptCountPerPhase: 5,
      aggregation: 'median of all five run-level metrics; no outlier removal',
      outlierPolicy: 'none',
      experimentManifest: { path: resolve(experimentPath), ledgerPath: resolve(ledgerPath), reportSha256: experimentSha },
      runnerSha256: runner.sha256,
      checks: exactChecks,
      baselineRuns,
      changedRuns,
    }
    register(comparisonPath, comparison, 'comparison-file-sha')
    register(soakPath, {
      schemaVersion: `${runner.schemaVersion}-soak-v1`,
      reportSha256: 'soak-report-sha',
      runId: 'fixture-soak',
      phase: 'changed',
      mode: 'soak-proof',
      proofEligible: true,
      complete: true,
      allPassed: true,
      startedAt: iso(7_000),
      finishedAt: iso(8_000),
      source: manifest,
      build,
      runner,
      experimentManifest: { path: resolve(experimentPath), reportSha256: experimentSha },
      comparisonBudget: { path: resolve(comparisonPath), reportSha256: comparisonSha },
      soakSummary: { allPassed: true },
      cleanup: { allPassed: true },
      sourceIntegrity: { allPassed: true },
      selfTest: { allPassed: true },
    }, 'soak-file-sha')
    const runtimeReport = capturedAt => ({
      schemaVersion: `${SCHEMA_VERSION}-runtime-report-v1`,
      reportSha256: `${capturedAt}-runtime-report-sha`,
      capturedAt,
      allPassed: true,
      root: realpathSync(candidateRoot).replaceAll('\\', '/'),
      verifier: state.verifier,
      releaseInputs,
      runtime,
    })
    register(runtimeBeforePath, runtimeReport(iso(0)), 'runtime-before-file-sha')
    register(runtimeAfterPath, runtimeReport(iso(9_000)), 'runtime-after-file-sha')
    const receipts = REQUIRED_QUALITY_CHECK_IDS.map(id => {
      const path = join(evidenceRoot, 'logs', `${id}.log`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'passed\n', 'utf8')
      return { id, passed: true, log: fileRecord(path, relative(evidenceRoot, path)) }
    })
    const quality = {
      schemaVersion: `${SCHEMA_VERSION}-quality-v1`,
      reportSha256: 'quality-report-sha',
      allPassed: true,
      workspaceRoot: realpathSync(workspaceRoot).replaceAll('\\', '/'),
      candidateRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      outerRoot: realpathSync(outerRoot).replaceAll('\\', '/'),
      launchRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      selectionStateSha256: stateSha,
      checks: REQUIRED_QUALITY_CHECK_IDS.map(id => ({ id, passed: true })),
      receipts,
    }
    register(qualityPath, quality, 'quality-file-sha')
    const responsiveFixtureState = (viewportWidth, viewportHeight) => ({
      presentation: 'docked',
      viewportWidth,
      viewportHeight,
      contentWidth: 640,
      contentHeight: 800,
      documentOverflowPx: 0,
      shellOverflowPx: 0,
      controlCount: 4,
      offscreenControlCount: 0,
      clippedLabelCount: 0,
      overlapCount: 0,
      dialogCount: 0,
      ariaModal: null,
      contentInsideViewport: true,
      modalSemanticsCorrect: true,
      safe: true,
    })
    const responsiveFixtureRows = [720, 960, 1240, 1800].flatMap(width => (
      [100, 125, 150, 200].map(zoomPercent => {
        const zoomFactor = zoomPercent / 100
        const native = {
          width,
          height: 901,
          requestedHeight: 900,
          contentWidth: width,
          contentHeight: 901,
          zoomFactor,
        }
        const viewportWidth = Math.round(native.contentWidth / zoomFactor)
        const viewportHeight = Math.round(native.contentHeight / zoomFactor)
        return {
          width,
          zoomPercent,
          native,
          docked: responsiveFixtureState(viewportWidth, viewportHeight),
        }
      })
    ))
    const matrixChecks = [
      {
        id: 'single-app-instance',
        passed: true,
        evidence: {
          baselineWindowCount: 1,
          afterSecondWindowCount: 1,
          secondExitCode: 0,
          mainAlive: true,
        },
      },
      {
        id: 'startup-scanners-ready-before-monitor',
        passed: true,
        evidence: {
          monitorInactiveBefore: true,
          residentBefore: true,
          scannerStatusActive: true,
          fresh: true,
          healthy: true,
        },
      },
      {
        id: 'canonical-ai-inventory',
        passed: true,
        evidence: {
          initial: { exactMatch: true, unique: true },
          afterManaged: { exactMatch: true, unique: true },
        },
      },
      {
        id: 'managed-terminal-ownership',
        passed: true,
        evidence: {
          available: true,
          backend: 'node-pty',
          created: true,
          listedExactlyOnce: true,
          resized: true,
          closed: true,
        },
      },
      {
        id: 'browserwindow-only-detach-contract',
        passed: true,
        evidence: {
          independentEntryCount: 1,
          retiredEntryCount: 0,
          presentation: 'docked',
          contentOwnerCount: 1,
          browserWindowDelta: 0,
          rendererProcessDelta: 0,
        },
      },
      {
        id: 'responsive-main-surface-matrix',
        passed: true,
        evidence: {
          widths: [720, 960, 1240, 1800],
          zoomPercents: [100, 125, 150, 200],
          rowCount: 16,
          rows: responsiveFixtureRows,
          reducedMotion: {
            mediaMatched: true,
            maxCssDurationMs: 1,
            sequence: ['docked'],
          },
        },
      },
      {
        id: 'surface-transition-continuity',
        passed: true,
        evidence: {
          sequence: ['docked', 'independent', 'recalled', 'docked'],
          sharedRendererEntry: 'index.html',
          exactWindowReused: true,
          browserWindowDeltaWhileOpen: 1,
          browserWindowDeltaAfter: 0,
          rendererProcessDeltaAfter: 0,
          topology: {
            contentIdentityPreserved: true,
            inputIdentityPreserved: true,
            inputValuePreserved: true,
            scrollPreserved: true,
          },
        },
      },
      {
        id: 'retired-presentation-rejection',
        passed: true,
        evidence: {
          rejections: {
            floatingMode: { rejected: true, message: 'E_FEATURE_RETIRED:floating' },
            portFloatingHandoff: { rejected: true, message: 'E_FEATURE_RETIRED:port-floating' },
            drawerFloatingHandoff: { rejected: true, message: 'E_FEATURE_RETIRED:drawer-floating' },
          },
          browserWindowDelta: 0,
          rendererProcessDelta: 0,
          liveRegistryDelta: 0,
        },
      },
      {
        id: 'independent-window-lifecycle',
        passed: true,
        evidence: {
          surfaceCount: REQUIRED_ELECTRON_SURFACES.length,
          openedExactlyOneWindow: true,
          closedToBaseline: true,
          registryClosed: true,
          rows: REQUIRED_ELECTRON_SURFACES.map(surface => ({
            surface,
            browserWindowDelta: 1,
            pageDelta: 1,
            contentReady: true,
            contentSurface: surface,
            contentSentinelCount: 1,
            returnedToBaseline: true,
            registryClosed: true,
          })),
        },
      },
      {
        id: 'thirteen-surface-registry',
        passed: true,
        evidence: {
          expectedCount: REQUIRED_ELECTRON_SURFACES.length,
          visitedCount: REQUIRED_ELECTRON_SURFACES.length,
          exactSet: true,
          visited: [...REQUIRED_ELECTRON_SURFACES],
        },
      },
      {
        id: 'presentation-close-safety',
        passed: true,
        evidence: {
          mainAlive: true,
          scannerActive: true,
          managedSessionPreserved: true,
          managedTaskPreserved: true,
        },
      },
      {
        id: 'teardown-clean',
        passed: true,
        evidence: {
          disposalFailedCount: 0,
          disposalTimedOutCount: 0,
          remainingAfterCount: 0,
          registryRemainingCount: 0,
          livePopoutCount: 0,
          ownedManagedSessionCount: 0,
          launcherExited: true,
          launcherForced: false,
          secondInstanceExited: true,
        },
      },
    ]
    const matrix = {
      schemaVersion: `${SCHEMA_VERSION}-electron-matrix-v1`,
      reportSha256: 'matrix-report-sha',
      allPassed: true,
      workspaceRoot: quality.workspaceRoot,
      candidateRoot: quality.candidateRoot,
      outerRoot: quality.outerRoot,
      launchRoot: quality.launchRoot,
      selectionStateSha256: stateSha,
      qualityReport: {
        path: resolve(qualityPath),
        fileSha256: 'quality-file-sha',
        reportSha256: quality.reportSha256,
      },
      checks: matrixChecks,
    }
    register(matrixPath, matrix, 'matrix-file-sha')
    const selectionArgs = {
      'workspace-root': workspaceRoot,
      'candidate-root': candidateRoot,
      'outer-root': outerRoot,
      'evidence-root': evidenceRoot,
      'baseline-pointer': baselinePointerPath,
      report: join(evidenceRoot, 'selection.json'),
      'experiment-report': experimentPath,
      'comparison-report': comparisonPath,
      'soak-report': soakPath,
      'runtime-before': runtimeBeforePath,
      'runtime-after': runtimeAfterPath,
      'quality-report': qualityPath,
      'electron-matrix-report': matrixPath,
      select: true,
    }
    let selectedReport
    const hooks = {
      loadReport: path => loaded.get(resolve(path)) ?? (() => { throw new Error(`missing fixture evidence: ${path}`) })(),
      captureSelectionState: () => structuredClone(state),
      writeReport: (_path, body) => {
        selectedReport = { ...body, reportSha256: 'selection-report-sha' }
        return selectedReport
      },
      log: () => undefined,
    }
    selectCandidate(selectionArgs, hooks)
    assertCase(selectedReport?.status === 'source-candidate-selected' && selectedReport?.allPassed === true, 'full positive selector fixture failed')

    const originalBaselineManifestHash = baselinePointer.manifestSha256
    baselinePointer.manifestSha256 = 'c'.repeat(64)
    writeFileSync(baselinePointerPath, `${JSON.stringify(baselinePointer, null, 2)}\n`, 'utf8')
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /Baseline manifest file hash does not match/u,
      'full selector accepted a pointer with the wrong baseline manifest hash'
    )
    baselinePointer.manifestSha256 = originalBaselineManifestHash
    writeFileSync(baselinePointerPath, `${JSON.stringify(baselinePointer, null, 2)}\n`, 'utf8')

    const originalBaselineSource = experiment.phases.baseline.source
    const wrongBaselineSource = { ...originalBaselineSource, manifestSha256: 'd'.repeat(64) }
    experiment.phases.baseline.source = wrongBaselineSource
    for (const row of baselineRuns) loaded.get(resolve(row.path)).report.source = wrongBaselineSource
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /immutable pre-change pointer/u,
      'full selector accepted an experiment bound to the wrong baseline source'
    )
    experiment.phases.baseline.source = originalBaselineSource
    for (const row of baselineRuns) loaded.get(resolve(row.path)).report.source = originalBaselineSource

    const originalMatrixChecks = matrix.checks
    matrix.checks = REQUIRED_ELECTRON_MATRIX_CHECK_IDS.map(id => ({ id, passed: true }))
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a matrix with no behavior evidence'
    )
    matrix.checks = originalMatrixChecks

    const lifecycleEvidence = matrix.checks
      .find(row => row.id === 'independent-window-lifecycle')
      ?.evidence
    const lifecycleContentRow = lifecycleEvidence.rows[0]
    const originalContentSentinelCount = lifecycleContentRow.contentSentinelCount
    lifecycleContentRow.contentSentinelCount = 0
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a surface without committed content evidence'
    )
    lifecycleContentRow.contentSentinelCount = originalContentSentinelCount

    const responsiveMatrixRow = matrix.checks
      .find(row => row.id === 'responsive-main-surface-matrix')
      ?.evidence.rows[0]
    const originalOverlapCount = responsiveMatrixRow.docked.overlapCount
    responsiveMatrixRow.docked.overlapCount = 1
    responsiveMatrixRow.docked.safe = false
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a responsive matrix with overlapping controls'
    )
    responsiveMatrixRow.docked.overlapCount = originalOverlapCount
    responsiveMatrixRow.docked.safe = true

    const originalViewportWidth = responsiveMatrixRow.docked.viewportWidth
    responsiveMatrixRow.docked.viewportWidth = Math.round(originalViewportWidth / 2)
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a responsive row before zoom convergence'
    )
    responsiveMatrixRow.docked.viewportWidth = originalViewportWidth

    const retiredEvidence = matrix.checks
      .find(row => row.id === 'retired-presentation-rejection')
      ?.evidence
    retiredEvidence.rejections.floatingMode.rejected = false
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a retired local presentation request'
    )
    retiredEvidence.rejections.floatingMode.rejected = true

    const originalMatrixQualityHash = matrix.qualityReport.fileSha256
    matrix.qualityReport.fileSha256 = 'wrong-quality-file-sha'
    assertThrows(
      () => selectCandidate(selectionArgs, hooks),
      /single-instance Electron matrix is complete/u,
      'full selector accepted a matrix bound to the wrong quality file'
    )
    matrix.qualityReport.fileSha256 = originalMatrixQualityHash

    const originalChecks = comparison.checks
    comparison.checks = []
    assertThrows(() => selectCandidate(selectionArgs, hooks), /comparison is a passing immutable 5\+5 result/u, 'full selector accepted empty comparison checks')
    comparison.checks = originalChecks

    let captureCount = 0
    const driftHooks = {
      ...hooks,
      captureSelectionState: () => {
        captureCount += 1
        const captured = structuredClone(state)
        if (captureCount > 1) captured.candidate.source.manifestSha256 = 'drifted'
        return captured
      },
    }
    assertThrows(() => selectCandidate(selectionArgs, driftHooks), /stayed stable during selection/u, 'full selector accepted a TOCTOU source drift')
    assertThrows(
      () => selectCandidate({ ...selectionArgs, report: join(candidateRoot, 'selection.json') }, hooks),
      /must be inside --evidence-root|must be outside source\/build root/u,
      'full selector accepted an output inside the candidate'
    )

    console.log(JSON.stringify({ allPassed: true, caseCount }, null, 2))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const args = parseArgs(process.argv.slice(2))
if (args['self-test'] === true) await selfTest()
else if (args['capture-runtime'] === true) captureRuntime(args)
else if (args['verify-runtime'] === true) verifyRuntime(args)
else if (args['run-quality'] === true) await runQuality(args)
else if (args.select === true) selectCandidate(args)
else throw new Error('Use exactly one of --self-test, --capture-runtime, --verify-runtime, --run-quality, or --select')
