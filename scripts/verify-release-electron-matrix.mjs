/* global document, window, HTMLElement, HTMLButtonElement, HTMLInputElement */
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { _electron as electron } from 'playwright'

const SCHEMA_VERSION = 'devhub-release-source-candidate-v1-electron-matrix-v1'
const QUALITY_SCHEMA_VERSION = 'devhub-release-source-candidate-v1-quality-v1'
const REQUIRED_QUALITY_CHECK_IDS = [
  'vitest-full',
  'check-no-emoji',
  'check-zod-sot',
  'i18n-check',
  'i18n-check-english',
  'typecheck',
  'lint',
  'build',
  'no-feature-deletion',
  'license',
  'prod-audit',
  'sbom',
  'no-cloud-deps',
  'no-ocr-deps',
  'performance-runner-self-test',
  'electron-matrix-self-test',
  'selector-self-test',
  'workspace-diff-check',
  'candidate-diff-check',
  'outer-diff-check',
]
const REQUIRED_CHECK_IDS = [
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
const RESPONSIVE_WIDTHS = [720, 960, 1240, 1800]
const RESPONSIVE_ZOOM_FACTORS = [1, 1.25, 1.5, 2]
const RESPONSIVE_HEIGHT = 900
const EXPECTED_SURFACES = [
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
    if (!token.startsWith('--')) throw new Error('Unexpected argument: ' + token)
    const separator = token.indexOf('=')
    if (separator >= 0) {
      args[token.slice(2, separator)] = token.slice(separator + 1)
      continue
    }
    const key = token.slice(2)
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

function requiredPath(args, key, mustExist = true) {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error('--' + key + ' is required')
  const path = resolve(value)
  if (mustExist && !existsSync(path)) throw new Error('--' + key + ' does not exist: ' + path)
  return path
}

function canonicalPath(path) {
  const absolute = resolve(path)
  let existing = absolute
  while (!existsSync(existing)) {
    const parent = dirname(existing)
    if (parent === existing) throw new Error('Cannot resolve path: ' + path)
    existing = parent
  }
  const canonical = resolve(realpathSync(existing), relative(existing, absolute)).replaceAll('\\', '/')
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function pathIsInside(root, path) {
  const child = relative(canonicalPath(root), canonicalPath(path))
  return child === '' || (!child.startsWith('..') && !isAbsolute(child))
}

function assertEvidencePath(path, evidenceRoot, forbiddenRoots, label) {
  if (!pathIsInside(evidenceRoot, path)) throw new Error(label + ' must be inside --evidence-root')
  for (const root of forbiddenRoots) {
    if (pathIsInside(root, path)) throw new Error(label + ' must be outside source/build root: ' + root)
  }
}

function sameRealPath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return canonicalPath(left) === canonicalPath(right)
}

function reportHashMatches(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return false
  const copy = { ...report }
  const claimed = copy.reportSha256
  delete copy.reportSha256
  return typeof claimed === 'string' && claimed === sha256(JSON.stringify(copy))
}

function writeImmutableFile(path, bytes) {
  if (existsSync(path)) throw new Error('Refusing to overwrite immutable file: ' + path)
  mkdirSync(dirname(path), { recursive: true })
  const temporaryPath = path + '.tmp-' + process.pid + '-' + randomUUID()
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
  writeImmutableFile(path, JSON.stringify(output, null, 2) + '\n')
  return output
}

function loadReport(path) {
  const bytes = readFileSync(path)
  const report = JSON.parse(bytes.toString('utf8'))
  if (!reportHashMatches(report)) throw new Error('Report hash mismatch: ' + path)
  return { path: resolve(path), fileSha256: sha256(bytes), report }
}

function exactPassingChecks(checks, requiredIds) {
  if (!Array.isArray(checks) || checks.length !== requiredIds.length) return false
  const ids = checks.map(row => row?.id)
  return new Set(ids).size === ids.length
    && requiredIds.every(id => ids.includes(id))
    && checks.every(row => row?.passed === true)
}

function validateQualityReport(qualityEvidence, roots) {
  const quality = qualityEvidence.report
  if (
    quality.schemaVersion !== QUALITY_SCHEMA_VERSION
    || quality.allPassed !== true
    || !sameRealPath(quality.workspaceRoot, roots.workspaceRoot)
    || !sameRealPath(quality.candidateRoot, roots.candidateRoot)
    || !sameRealPath(quality.outerRoot, roots.outerRoot)
    || !sameRealPath(quality.launchRoot, roots.candidateRoot)
    || typeof quality.selectionStateSha256 !== 'string'
    || quality.selectionStateSha256.length !== 64
    || !exactPassingChecks(quality.checks, REQUIRED_QUALITY_CHECK_IDS)
  ) {
    throw new Error('Quality report is not a complete passing candidate gate')
  }
  return quality
}

function assertCondition(value, message) {
  if (!value) throw new Error(message)
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function poll(label, producer, predicate, timeoutMs = 30_000, intervals = [250, 500, 1_000]) {
  const deadline = Date.now() + timeoutMs
  let attempt = 0
  let lastValue
  let lastError
  while (Date.now() < deadline) {
    try {
      lastValue = await producer()
      if (predicate(lastValue)) return lastValue
      lastError = null
    } catch (error) {
      lastError = error
    }
    await delay(intervals[Math.min(attempt, intervals.length - 1)])
    attempt += 1
  }
  const detail = lastError instanceof Error ? lastError.message : JSON.stringify(lastValue)
  throw new Error(label + ' timed out: ' + detail)
}

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { exited: true, exitCode: child.exitCode, signal: child.signalCode }
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      cleanup()
      resolve({ exited: false, exitCode: child.exitCode, signal: child.signalCode })
    }, timeoutMs)
    timer.unref?.()
    const onExit = (exitCode, signal) => {
      cleanup()
      resolve({ exited: true, exitCode, signal })
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.off('exit', onExit)
    }
    child.once('exit', onExit)
  })
}

function killOwnedProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true,
      })
      return
    } catch {
      // Fall through to the exact child handle only.
    }
  }
  try {
    child.kill()
  } catch {
    // The exact test-owned process already exited.
  }
}

function seedUserData(userDataPath, candidateRoot) {
  mkdirSync(userDataPath, { recursive: true })
  const now = Date.now()
  const config = {
    projects: [{
      id: 'release-electron-matrix',
      name: 'release-electron-matrix',
      path: candidateRoot,
      scripts: [],
      projectType: 'pnpm',
      tags: [],
      status: 'stopped',
      createdAt: now,
      updatedAt: now,
    }],
    settings: {
      firstLaunchDone: true,
      notification: { enabled: false },
    },
  }
  writeFileSync(join(userDataPath, 'devhub-config.json'), JSON.stringify(config, null, 2), 'utf8')
}

async function waitForMainPage(electronApp) {
  return poll('DevHub main window', async () => {
    const page = electronApp.windows().find(candidate => {
      const url = candidate.url()
      return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
    })
    if (!page) return null
    await page.waitForLoadState('domcontentloaded')
    const shell = page.locator('.responsive-app-shell')
    if (!(await shell.isVisible().catch(() => false))) return null
    return page
  }, value => value !== null, 30_000)
}

async function browserState(electronApp) {
  return electronApp.evaluate(({ BrowserWindow, webContents }) => {
    const windows = BrowserWindow.getAllWindows().filter(candidate => !candidate.isDestroyed())
    const rendererProcessIds = [...new Set(
      webContents.getAllWebContents()
        .filter(contents => !contents.isDestroyed() && contents.getType() === 'window')
        .map(contents => contents.getProcessId())
        .filter(pid => pid > 0)
    )].sort((left, right) => left - right)
    return {
      browserWindowCount: windows.length,
      rendererProcessIds,
      webContentsIds: windows.map(candidate => candidate.webContents.id).sort((left, right) => left - right),
    }
  })
}

async function setMainWindowViewport(electronApp, page, width, zoomFactor) {
  await electronApp.evaluate(({ BrowserWindow }, input) => {
    const mainWindow = BrowserWindow.getAllWindows().find(candidate => {
      const url = candidate.webContents.getURL()
      return url.includes('/out/renderer/index.html') || url.includes('\\\\out\\\\renderer\\\\index.html')
    })
    if (!mainWindow) throw new Error('DevHub main BrowserWindow is unavailable')
    mainWindow.setSize(input.width, input.height, false)
    mainWindow.webContents.setZoomFactor(input.zoomFactor)
  }, { width, height: RESPONSIVE_HEIGHT, zoomFactor })

  return poll(
    `responsive viewport ${width}@${Math.round(zoomFactor * 100)}%`,
    async () => {
      const native = await electronApp.evaluate(({ BrowserWindow }) => {
        const mainWindow = BrowserWindow.getAllWindows().find(candidate => {
          const url = candidate.webContents.getURL()
          return url.includes('/out/renderer/index.html') || url.includes('\\\\out\\\\renderer\\\\index.html')
        })
        if (!mainWindow) throw new Error('DevHub main BrowserWindow is unavailable')
        const bounds = mainWindow.getBounds()
        const contentBounds = mainWindow.getContentBounds()
        return {
          width: bounds.width,
          height: bounds.height,
          contentWidth: contentBounds.width,
          contentHeight: contentBounds.height,
          zoomFactor: mainWindow.webContents.getZoomFactor(),
        }
      })
      const viewport = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      }))
      return {
        ...native,
        requestedHeight: RESPONSIVE_HEIGHT,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
      }
    },
    state => state.width === width
      && Math.abs(state.height - RESPONSIVE_HEIGHT) <= 1
      && Math.abs(state.zoomFactor - zoomFactor) < 0.001
      && Math.abs(state.viewportWidth - (state.contentWidth / zoomFactor)) <= 1
      && Math.abs(state.viewportHeight - (state.contentHeight / zoomFactor)) <= 1,
    5_000,
    [16, 32, 64]
  )
}

async function responsivePresentationState(page, expectedPresentation) {
  return page.evaluate(presentation => {
    const shell = document.querySelector('.responsive-app-shell')
    const view = document.querySelector('[data-testid="full-screen-topology-view"]')
    const layer = document.querySelector('[data-testid="topology-detail-surface"]')
    if (!(shell instanceof HTMLElement) || !(view instanceof HTMLElement) || !(layer instanceof HTMLElement)) {
      throw new Error('responsive topology surface is unavailable')
    }
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    const viewRect = view.getBoundingClientRect()
    const controls = Array.from(view.querySelectorAll('button, input, select, textarea'))
      .filter(element => {
        if (!(element instanceof HTMLElement)) return false
        const style = window.getComputedStyle(element)
        const rect = element.getBoundingClientRect()
        return style.display !== 'none'
          && style.visibility !== 'hidden'
          && rect.width > 0
          && rect.height > 0
          && rect.bottom > 0
          && rect.top < viewportHeight
      })
    const controlRects = controls.map(element => ({
      element,
      rect: element.getBoundingClientRect(),
    }))
    let overlapCount = 0
    for (let left = 0; left < controlRects.length; left += 1) {
      for (let right = left + 1; right < controlRects.length; right += 1) {
        const a = controlRects[left].rect
        const b = controlRects[right].rect
        if (
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
          && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
        ) overlapCount += 1
      }
    }
    const offscreenControlCount = controlRects.filter(({ rect }) => (
      rect.left < -1 || rect.right > viewportWidth + 1
    )).length
    const clippedLabelCount = controlRects.filter(({ element }) => (
      element instanceof HTMLButtonElement
      && element.scrollWidth > element.clientWidth + 1
    )).length
    const dialogCount = layer.querySelectorAll('[role="dialog"]').length
    const actualPresentation = layer.dataset.detailPresentation ?? null
    const documentOverflowPx = Math.max(0, document.documentElement.scrollWidth - viewportWidth)
    const shellOverflowPx = Math.max(0, shell.scrollWidth - shell.clientWidth)
    const contentInsideViewport = viewRect.width > 0
      && viewRect.height > 0
      && viewRect.left >= -1
      && viewRect.right <= viewportWidth + 1
    const modalSemanticsCorrect = presentation === 'docked' && dialogCount === 0
    return {
      presentation: actualPresentation,
      viewportWidth,
      viewportHeight,
      contentWidth: Math.round(viewRect.width),
      contentHeight: Math.round(viewRect.height),
      documentOverflowPx,
      shellOverflowPx,
      controlCount: controls.length,
      offscreenControlCount,
      clippedLabelCount,
      overlapCount,
      dialogCount,
      ariaModal: null,
      contentInsideViewport,
      modalSemanticsCorrect,
      safe: actualPresentation === presentation
        && documentOverflowPx <= 1
        && shellOverflowPx <= 1
        && offscreenControlCount === 0
        && clippedLabelCount === 0
        && overlapCount === 0
        && contentInsideViewport
        && modalSemanticsCorrect,
    }
  }, expectedPresentation)
}

function sameProcessSet(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

async function inventorySnapshot(page) {
  return page.evaluate(async () => {
    const [direct, snapshot] = await Promise.all([
      window.devhub.aiTask.getAll(),
      window.devhub.scanner.getSnapshot(),
    ])
    const directIds = direct.map(task => task.id).sort()
    const snapshotIds = snapshot.aiTasks.data.map(task => task.id).sort()
    return {
      directCount: directIds.length,
      snapshotCount: snapshotIds.length,
      directIds,
      snapshotIds,
      exactMatch: JSON.stringify(directIds) === JSON.stringify(snapshotIds),
      unique: new Set(directIds).size === directIds.length
        && new Set(snapshotIds).size === snapshotIds.length,
    }
  })
}

function compactInventory(inventory) {
  return {
    directCount: inventory.directCount,
    snapshotCount: inventory.snapshotCount,
    directIdsSha256: sha256(JSON.stringify(inventory.directIds)),
    snapshotIdsSha256: sha256(JSON.stringify(inventory.snapshotIds)),
    exactMatch: inventory.exactMatch,
    unique: inventory.unique,
  }
}

async function openPanelPopout(electronApp, mainPage, surface, target, targetIdentity) {
  const pagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
  const created = await mainPage.evaluate(async input => (
    window.devhub.r8.panel.openPopout(input.surface, input.target, input.targetIdentity)
  ), { surface, target, targetIdentity })
  const page = await pagePromise
  await page.waitForLoadState('domcontentloaded')
  await page.locator('[data-r8c-panel-popout="' + surface + '"]').waitFor({ state: 'visible', timeout: 20_000 })
  await page.getByTestId('panel-popout-titlebar').waitFor({ state: 'visible', timeout: 20_000 })
  return { page, windowId: created.windowId }
}

async function closePanelFromTitlebar(popout) {
  const closeObserved = popout.page.waitForEvent('close', { timeout: 20_000 })
  const button = popout.page.getByTestId('panel-popout-window-controls').locator('button').last()
  await Promise.all([closeObserved, button.click({ timeout: 8_000 })])
}

async function closePanelByIpc(mainPage, popout) {
  if (!popout) return
  await mainPage.evaluate(windowId => window.devhub.r8.panel.closePopout(windowId), popout.windowId)
    .catch(() => undefined)
  if (!popout.page.isClosed()) await popout.page.close().catch(() => undefined)
}

async function closeElectronApp(electronApp) {
  if (!electronApp) return { exited: true, exitCode: null, forced: false }
  const child = electronApp.process()
  try {
    await electronApp.evaluate(({ app }) => app.quit())
  } catch {
    // The test-owned application may already be closing.
  }
  let result = await waitForChildExit(child, 20_000)
  if (result.exited) return { ...result, forced: false }
  killOwnedProcessTree(child)
  result = await waitForChildExit(child, 10_000)
  return { ...result, forced: true }
}

async function collectStrongTargets(page) {
  return poll('strong process/window/port identities', async () => page.evaluate(
    async () => {
      await window.devhub.systemProcess.setMode('all')
      const [processResult, windowResult, snapshot] = await Promise.all([
        window.devhub.systemProcess.scan(),
        window.devhub.windowManager.scan(true),
        window.devhub.scanner.getSnapshot(),
      ])
      if (!processResult.success || !windowResult.success || !snapshot) return null

      const exactProcesses = (processResult.data ?? []).flatMap(processInfo => (
        Number.isSafeInteger(processInfo.startTimeReal) && (processInfo.startTimeReal ?? 0) > 0
          ? [{ pid: processInfo.pid, processStartedAt: processInfo.startTimeReal }]
          : []
      ))
      const processStartedAtByPid = new Map(exactProcesses.map(row => [row.pid, row.processStartedAt]))
      const rendererProcessStartedAtByPid = new Map(snapshot.processes.data.flatMap(processInfo => (
        Number.isSafeInteger(processInfo.startTimeReal) && (processInfo.startTimeReal ?? 0) > 0
          ? [[processInfo.pid, processInfo.startTimeReal]]
          : []
      )))
      const ports = snapshot.ports.data
      const processInfo = exactProcesses[0]
      const windowInfo = (windowResult.data ?? []).find(candidate => (
        candidate.hwnd > 0 && processStartedAtByPid.has(candidate.pid)
      ))
      const portInfo = ports.find(candidate => {
        if (candidate.port <= 0 || candidate.pid <= 0 || candidate.localAddress.length === 0) return false
        const rendererStartedAt = rendererProcessStartedAtByPid.get(candidate.pid)
        if (!rendererStartedAt || rendererStartedAt !== processStartedAtByPid.get(candidate.pid)) return false
        const identities = new Set(ports
          .filter(row => row.port === candidate.port)
          .map(row => `${row.protocol}\u0000${row.localAddress}\u0000${row.pid}`))
        return identities.size === 1
      })
      if (!processInfo || !windowInfo || !portInfo) return null

      const windowOwnerStartedAt = processStartedAtByPid.get(windowInfo.pid)
      if (!windowOwnerStartedAt) return null
      const portOwnerStartedAt = rendererProcessStartedAtByPid.get(portInfo.pid)
      if (!portOwnerStartedAt) return null
      return {
        process: {
          kind: 'process',
          pid: processInfo.pid,
          processStartedAt: processInfo.processStartedAt,
        },
        window: {
          kind: 'window',
          hwnd: windowInfo.hwnd,
          ownerPid: windowInfo.pid,
          ownerProcessStartedAt: windowOwnerStartedAt,
        },
        port: {
          kind: 'port',
          protocol: portInfo.protocol,
          localAddress: portInfo.localAddress,
          port: portInfo.port,
          owner: { kind: 'process', pid: portInfo.pid, processStartedAt: portOwnerStartedAt },
        },
      }
    }
  ), value => value !== null, 45_000, [500, 1_000, 2_000])
}

async function runMatrix(args) {
  const workspaceRoot = requiredPath(args, 'workspace-root')
  const candidateRoot = requiredPath(args, 'candidate-root')
  const outerRoot = requiredPath(args, 'outer-root')
  const evidenceRoot = requiredPath(args, 'evidence-root')
  const qualityPath = requiredPath(args, 'quality-report')
  const reportPath = requiredPath(args, 'report', false)
  const forbiddenRoots = [workspaceRoot, candidateRoot, outerRoot]
  assertEvidencePath(qualityPath, evidenceRoot, forbiddenRoots, '--quality-report')
  assertEvidencePath(reportPath, evidenceRoot, forbiddenRoots, '--report')

  const qualityEvidence = loadReport(qualityPath)
  const quality = validateQualityReport(qualityEvidence, { workspaceRoot, candidateRoot, outerRoot })
  const mainEntry = join(candidateRoot, 'out', 'main', 'index.js')
  if (!existsSync(mainEntry)) throw new Error('Candidate Electron entry is missing: ' + mainEntry)
  const candidateRequire = createRequire(join(candidateRoot, 'package.json'))
  const electronExecutable = realpathSync(candidateRequire('electron'))
  const runRoot = mkdtempSync(join(tmpdir(), 'devhub-release-electron-matrix-'))
  const userDataPath = join(runRoot, 'user-data')
  seedUserData(userDataPath, candidateRoot)

  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  const checks = REQUIRED_CHECK_IDS.map(id => ({ id, passed: false, evidence: {} }))
  const pass = (id, evidence) => {
    const row = checks.find(candidate => candidate.id === id)
    if (!row) throw new Error('Unknown matrix check: ' + id)
    row.passed = true
    row.evidence = evidence
  }
  const errors = []
  let electronApp = null
  let mainPage = null
  let secondInstance = null
  let secondInstanceResult = { exited: false, exitCode: null, signal: null }
  let panelPopout = null
  let managedSessionId = null
  let managedEvidence = null
  let hiddenWindowGuard = null
  let appExit = { exited: false, exitCode: null, forced: false }

  try {
    const launchStartedAt = Date.now()
    const env = {
      ...process.env,
      DEVHUB_USER_DATA_DIR: userDataPath,
      DEVHUB_R8_POPOUT_PROCESS_REUSE: '1',
      DEVHUB_R8_POPOUT_RSS_ASSERT: '1',
      ENABLE_DEV_OBS: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    }
    electronApp = await electron.launch({
      executablePath: electronExecutable,
      args: [mainEntry, '--enable-dev-obs'],
      cwd: candidateRoot,
      env,
      timeout: 30_000,
    })
    hiddenWindowGuard = await electronApp.evaluate(({ BrowserWindow }) => {
      const hide = function () {
        if (!this.isDestroyed()) this.hide()
      }
      BrowserWindow.prototype.show = hide
      BrowserWindow.prototype.showInactive = hide
      const windows = BrowserWindow.getAllWindows().filter(candidate => !candidate.isDestroyed())
      for (const window of windows) window.hide()
      return { installed: true, hiddenWindowCount: windows.length }
    })
    mainPage = await waitForMainPage(electronApp)
    await electronApp.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows().find(candidate => {
        const url = candidate.webContents.getURL()
        return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
      })
      mainWindow?.setSize(1440, 900)
    })

    const baseline = await poll(
      'single settled BrowserWindow',
      () => browserState(electronApp),
      state => state.browserWindowCount === 1,
      20_000
    )
    secondInstance = spawn(electronExecutable, [mainEntry, '--enable-dev-obs'], {
      cwd: candidateRoot,
      env,
      stdio: 'ignore',
      windowsHide: true,
    })
    secondInstanceResult = await waitForChildExit(secondInstance, 20_000)
    if (!secondInstanceResult.exited) {
      killOwnedProcessTree(secondInstance)
      secondInstanceResult = await waitForChildExit(secondInstance, 10_000)
    }
    const afterSecond = await browserState(electronApp)
    const mainAliveAfterSecond = await mainPage.locator('.responsive-app-shell').isVisible().catch(() => false)
    assertCondition(secondInstanceResult.exited && secondInstanceResult.exitCode === 0, 'second instance did not exit cleanly')
    assertCondition(afterSecond.browserWindowCount === baseline.browserWindowCount, 'second instance created a BrowserWindow')
    assertCondition(
      sameProcessSet(afterSecond.rendererProcessIds, baseline.rendererProcessIds),
      'second instance changed renderer processes'
    )
    assertCondition(mainAliveAfterSecond, 'main window did not survive second-instance handoff')
    pass('single-app-instance', {
      baselineWindowCount: baseline.browserWindowCount,
      afterSecondWindowCount: afterSecond.browserWindowCount,
      baselineRendererProcessCount: baseline.rendererProcessIds.length,
      afterSecondRendererProcessCount: afterSecond.rendererProcessIds.length,
      secondExitCode: secondInstanceResult.exitCode,
      mainAlive: mainAliveAfterSecond,
    })

    const monitorLayer = mainPage.getByTestId('main-view-monitor-layer')
    await monitorLayer.waitFor({ state: 'attached', timeout: 15_000 })
    const monitorInactiveBefore = (await monitorLayer.getAttribute('data-active')) === 'false'
    const residentBefore = (await monitorLayer.getAttribute('data-presentation-resident')) === 'true'
    const startupScanner = await poll(
      'startup scanners before monitor',
      () => mainPage.evaluate(async startedAtMs => {
        const [snapshot, status] = await Promise.all([
          window.devhub.scanner.getSnapshot(),
          window.devhub.scanner.getStatus(),
        ])
        const scannerTypes = ['processes', 'ports', 'windows', 'aiTasks']
        return {
          active: status?.isActive ?? false,
          fresh: scannerTypes.every(type => (
            snapshot[type].lastUpdated >= startedAtMs
            && status.scanStatus[type].lastUpdated >= startedAtMs
          )),
          healthy: scannerTypes.every(type => (
            snapshot[type].error === null
            && status.scanStatus[type].error === null
          )),
        }
      }, launchStartedAt),
      value => value.active && value.fresh && value.healthy,
      45_000,
      [250, 500, 1_000]
    )
    assertCondition(monitorInactiveBefore && residentBefore, 'monitor was not resident and inactive before startup proof')
    pass('startup-scanners-ready-before-monitor', {
      monitorInactiveBefore,
      residentBefore,
      scannerStatusActive: startupScanner.active,
      fresh: startupScanner.fresh,
      healthy: startupScanner.healthy,
    })

    const initialInventory = await poll(
      'canonical AI inventory before managed terminal',
      () => inventorySnapshot(mainPage),
      value => value.exactMatch && value.unique,
      30_000
    )

    await mainPage.evaluate(() => {
      window.dispatchEvent(new Event('devhub:open-monitor'))
      window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'topology' } }))
    })
    const topologyView = mainPage.getByTestId('full-screen-topology-view')
    const topologySurface = mainPage.getByTestId('topology-detail-surface')
    await topologyView.waitFor({ state: 'visible', timeout: 20_000 })
    await topologySurface.waitFor({ state: 'attached', timeout: 20_000 })
    await topologyView.evaluate(element => {
      element.dataset.releaseMatrixIdentity = 'stable-topology-node'
    })
    const topologyInput = mainPage.getByTestId('graph-save-label')
    await topologyInput.fill('release-matrix-continuity')
    await topologyInput.evaluate(element => {
      element.dataset.releaseMatrixInputIdentity = 'stable-topology-input'
    })
    const initialScrollTop = await topologyView.evaluate(element => {
      const next = Math.min(48, Math.max(0, element.scrollHeight - element.clientHeight))
      element.scrollTop = next
      return element.scrollTop
    })
    const localBaseline = await browserState(electronApp)
    const independentEntryCount = await mainPage.getByTestId('topology-independent-window-button').count()
    const retiredEntryCount = await mainPage.locator(
      '[data-testid="topology-focus-button"], [data-testid="topology-local-float-button"]'
    ).count()
    const dockedPresentation = await topologySurface.getAttribute('data-detail-presentation')
    const topologyOwnerCount = await topologyView.count()
    const localAfter = await browserState(electronApp)
    assertCondition(
      independentEntryCount === 1
      && retiredEntryCount === 0
      && dockedPresentation === 'docked'
      && topologyOwnerCount === 1
      && localAfter.browserWindowCount === localBaseline.browserWindowCount
      && sameProcessSet(localAfter.rendererProcessIds, localBaseline.rendererProcessIds),
      'topology did not expose exactly one BrowserWindow detach entry'
    )
    pass('browserwindow-only-detach-contract', {
      independentEntryCount,
      retiredEntryCount,
      presentation: dockedPresentation,
      contentOwnerCount: topologyOwnerCount,
      browserWindowDelta: localAfter.browserWindowCount - localBaseline.browserWindowCount,
      rendererProcessDelta: localAfter.rendererProcessIds.length - localBaseline.rendererProcessIds.length,
    })

    const responsiveRows = []
    for (const width of RESPONSIVE_WIDTHS) {
      for (const zoomFactor of RESPONSIVE_ZOOM_FACTORS) {
        const native = await setMainWindowViewport(electronApp, mainPage, width, zoomFactor)
        const docked = await responsivePresentationState(mainPage, 'docked')
        assertCondition(
          native.width === width
          && native.requestedHeight === RESPONSIVE_HEIGHT
          && Math.abs(native.height - RESPONSIVE_HEIGHT) <= 1
          && Math.abs(native.zoomFactor - zoomFactor) < 0.001
          && native.viewportWidth === docked.viewportWidth
          && native.viewportHeight === docked.viewportHeight
          && docked.safe,
          `responsive surface failed at ${width}px/${Math.round(zoomFactor * 100)}%`
        )
        responsiveRows.push({
          width,
          zoomPercent: Math.round(zoomFactor * 100),
          native,
          docked,
        })
      }
    }
    await setMainWindowViewport(electronApp, mainPage, 1440, 1)
    await mainPage.emulateMedia({ reducedMotion: 'reduce' })
    const reducedMotionMatched = await poll(
      'reduced-motion media',
      () => mainPage.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches),
      value => value === true,
      5_000,
      [16, 32, 64]
    )
    const maxCssDurationMs = await topologySurface.evaluate(layer => {
      const parseDuration = value => value.split(',').reduce((maximum, token) => {
        const trimmed = token.trim()
        const milliseconds = trimmed.endsWith('ms')
          ? Number.parseFloat(trimmed)
          : trimmed.endsWith('s')
            ? Number.parseFloat(trimmed) * 1_000
            : 0
        return Number.isFinite(milliseconds) ? Math.max(maximum, milliseconds) : maximum
      }, 0)
      return Array.from(layer.querySelectorAll('*')).reduce((maximum, element) => {
        const style = window.getComputedStyle(element)
        return Math.max(maximum, parseDuration(style.transitionDuration), parseDuration(style.animationDuration))
      }, 0)
    })
    await mainPage.emulateMedia({ reducedMotion: 'no-preference' })
    assertCondition(reducedMotionMatched && maxCssDurationMs <= 1, 'reduced-motion docked surface contract failed')
    pass('responsive-main-surface-matrix', {
      widths: [...RESPONSIVE_WIDTHS],
      zoomPercents: RESPONSIVE_ZOOM_FACTORS.map(value => Math.round(value * 100)),
      rowCount: responsiveRows.length,
      rows: responsiveRows,
      reducedMotion: {
        mediaMatched: reducedMotionMatched,
        maxCssDurationMs,
        sequence: ['docked'],
      },
    })

    const liveTargets = await collectStrongTargets(mainPage)
    const retiredBaseline = await browserState(electronApp)
    const retiredLiveBefore = await mainPage.evaluate(async () => (
      (await window.devhub.r8.popout.list()).filter(record => record.bridgeState !== 'closed').length
    ))
    const retiredRejections = await mainPage.evaluate(async portTarget => {
      const attempt = async request => {
        try {
          await window.devhub.r8.popout.create(request)
          return { rejected: false, message: null }
        } catch (error) {
          return {
            rejected: true,
            message: error instanceof Error ? error.message : String(error),
          }
        }
      }
      return {
        floatingMode: await attempt({
          surface: 'topology',
          targetId: 'r8-panel-topology',
          target: { kind: 'singleton', surface: 'topology' },
          mode: 'floating',
          route: '/panel/topology',
        }),
        portFloatingHandoff: await attempt({
          surface: 'port-detail',
          targetId: `port:${portTarget.port}`,
          target: portTarget,
          mode: 'browserwindow',
          route: '/panel/port-detail',
          handoffState: {
            schemaVersion: 1,
            kind: 'port-floating',
            trigger: 'api',
            minimized: false,
            themeIsolated: true,
            syncPolicy: {
              theme: 'isolated',
              content: 'snapshot',
              position: 'persisted',
              size: 'persisted',
              lifetime: 'manual',
            },
          },
        }),
        drawerFloatingHandoff: await attempt({
          surface: 'drawer',
          targetId: 'contentId:terminal',
          target: { kind: 'drawer', contentId: 'terminal' },
          mode: 'browserwindow',
          route: '/panel/drawer',
          handoffState: {
            schemaVersion: 1,
            kind: 'drawer',
            state: {
              slot: 'floating',
              open: true,
              pinned: false,
              contentId: 'terminal',
              scope: 'global',
              updatedAt: 1,
            },
          },
        }),
      }
    }, liveTargets.port)
    const retiredAfter = await browserState(electronApp)
    const retiredLiveAfter = await mainPage.evaluate(async () => (
      (await window.devhub.r8.popout.list()).filter(record => record.bridgeState !== 'closed').length
    ))
    const retiredResults = Object.values(retiredRejections)
    assertCondition(
      retiredResults.every(result => result.rejected && /retired|E_FEATURE_RETIRED/u.test(result.message ?? ''))
      && retiredAfter.browserWindowCount === retiredBaseline.browserWindowCount
      && sameProcessSet(retiredAfter.rendererProcessIds, retiredBaseline.rendererProcessIds)
      && retiredLiveAfter === retiredLiveBefore,
      'retired local presentation request was accepted or changed runtime state'
    )
    pass('retired-presentation-rejection', {
      rejections: retiredRejections,
      browserWindowDelta: retiredAfter.browserWindowCount - retiredBaseline.browserWindowCount,
      rendererProcessDelta: retiredAfter.rendererProcessIds.length - retiredBaseline.rendererProcessIds.length,
      liveRegistryDelta: retiredLiveAfter - retiredLiveBefore,
    })

    const continuityBaseline = await browserState(electronApp)
    panelPopout = await openPanelPopout(
      electronApp,
      mainPage,
      'port-detail',
      'port:' + liveTargets.port.port,
      liveTargets.port
    )
    const firstWindowId = panelPopout.windowId
    const firstUrl = panelPopout.page.url()
    assertCondition(
      firstUrl.includes('index.html') && firstUrl.includes('r8PanelPopout=port-detail'),
      'port-detail did not load the shared index.html renderer'
    )
    const openedContinuity = await browserState(electronApp)
    const recalled = await mainPage.evaluate(async ({ target, targetIdentity }) => (
      window.devhub.r8.panel.openPopout('port-detail', target, targetIdentity)
    ), {
      target: 'port:' + liveTargets.port.port,
      targetIdentity: liveTargets.port,
    })
    const recalledContinuity = await browserState(electronApp)
    const recalledRecord = await mainPage.evaluate(async windowId => (
      (await window.devhub.r8.panel.listPopouts()).find(record => record.windowId === windowId) ?? null
    ), firstWindowId)
    assertCondition(
      recalled.windowId === firstWindowId
      && recalledContinuity.browserWindowCount === openedContinuity.browserWindowCount
      && recalledRecord?.target?.kind === 'port'
      && recalledRecord.target.port === liveTargets.port.port,
      'exact port-detail recall duplicated or rebound the BrowserWindow'
    )
    await closePanelFromTitlebar(panelPopout)
    panelPopout = null
    const continuityAfter = await poll(
      'port-detail continuity close',
      () => browserState(electronApp),
      state => state.browserWindowCount === continuityBaseline.browserWindowCount
        && sameProcessSet(state.rendererProcessIds, continuityBaseline.rendererProcessIds),
      20_000
    )
    const topologyContinuity = await mainPage.evaluate(expectedScrollTop => {
      const content = document.querySelector('[data-testid="full-screen-topology-view"]')
      const input = document.querySelector('[data-testid="graph-save-label"]')
      return {
        contentIdentityPreserved: content instanceof HTMLElement
          && content.dataset.releaseMatrixIdentity === 'stable-topology-node',
        inputIdentityPreserved: input instanceof HTMLElement
          && input.dataset.releaseMatrixInputIdentity === 'stable-topology-input',
        inputValuePreserved: input instanceof HTMLInputElement
          && input.value === 'release-matrix-continuity',
        scrollPreserved: content instanceof HTMLElement
          && (expectedScrollTop === 0 ? content.scrollTop === 0 : content.scrollTop > 0),
      }
    }, initialScrollTop)
    assertCondition(
      topologyContinuity.contentIdentityPreserved
      && topologyContinuity.inputIdentityPreserved
      && topologyContinuity.inputValuePreserved
      && topologyContinuity.scrollPreserved,
      'main topology state did not survive independent-window recall'
    )
    pass('surface-transition-continuity', {
      sequence: ['docked', 'independent', 'recalled', 'docked'],
      sharedRendererEntry: 'index.html',
      exactWindowReused: recalled.windowId === firstWindowId,
      browserWindowDeltaWhileOpen: openedContinuity.browserWindowCount - continuityBaseline.browserWindowCount,
      browserWindowDeltaAfter: continuityAfter.browserWindowCount - continuityBaseline.browserWindowCount,
      rendererProcessDeltaAfter: continuityAfter.rendererProcessIds.length - continuityBaseline.rendererProcessIds.length,
      topology: topologyContinuity,
    })

    const managed = await mainPage.evaluate(async cwd => {
      await window.devhub.r8.integrations.setFlag('R9.F3.profiles', true, 'release-electron-matrix')
      const api = window.devhub.r8.terminal.managed
      const capabilities = await api.capabilities()
      const before = await api.list()
      if (!capabilities.available) return { capabilities, before, created: null }
      const created = await api.create({
        cwd,
        title: 'DevHub release matrix managed Codex',
        toolType: 'codex',
        shell: 'cmd',
        cols: 100,
        rows: 30,
        confirmedBy: 'release-electron-matrix',
      })
      return { capabilities, before, created }
    }, candidateRoot)
    assertCondition(managed.capabilities?.available === true && managed.capabilities?.backend === 'node-pty', 'node-pty managed terminal unavailable')
    assertCondition(managed.created?.ok === true && managed.created?.session?.id, 'managed terminal creation failed')
    managedSessionId = managed.created.session.id
    const managedListed = await mainPage.evaluate(async sessionId => {
      const listed = await window.devhub.r8.terminal.managed.list()
      return {
        count: listed.sessions.filter(session => session.id === sessionId).length,
        session: listed.sessions.find(session => session.id === sessionId) ?? null,
      }
    }, managedSessionId)
    assertCondition(managedListed.count === 1, 'managed terminal was not listed exactly once')
    const resized = await mainPage.evaluate(
      async sessionId => window.devhub.r8.terminal.managed.resize({ sessionId, cols: 132, rows: 41 }),
      managedSessionId
    )
    assertCondition(
      resized?.ok === true && resized.session?.cols === 132 && resized.session?.rows === 41,
      'managed terminal resize failed'
    )
    managedEvidence = {
      available: true,
      backend: managed.capabilities.backend,
      created: true,
      listedExactlyOnce: true,
      resized: true,
      closed: false,
    }

    const aiTaskTarget = await poll(
      'managed terminal AI task identity',
      () => mainPage.evaluate(async sessionId => {
        await window.devhub.aiTask.scan()
        const tasks = await window.devhub.aiTask.getAll()
        const task = tasks.find(candidate => (
          candidate.identitySource === 'managed-terminal'
          && candidate.managedSessionId === sessionId
        ))
        if (!task || !Number.isSafeInteger(task.startTime) || task.startTime <= 0) return null
        return {
          kind: 'ai-task',
          taskId: task.id,
          taskStartedAt: task.startTime,
          managedSessionId: sessionId,
        }
      }, managedSessionId),
      value => value !== null,
      45_000,
      [500, 1_000, 2_000]
    )
    const managedInventory = await poll(
      'canonical AI inventory after managed terminal',
      () => inventorySnapshot(mainPage),
      value => value.exactMatch && value.unique && value.directIds.includes(aiTaskTarget.taskId),
      45_000,
      [500, 1_000, 2_000]
    )
    pass('canonical-ai-inventory', {
      initial: compactInventory(initialInventory),
      afterManaged: compactInventory(managedInventory),
    })

    const panelCases = [
      { surface: 'process', targetIdentity: { kind: 'singleton', surface: 'process' } },
      { surface: 'window', targetIdentity: { kind: 'singleton', surface: 'window' } },
      { surface: 'port-full', targetIdentity: { kind: 'singleton', surface: 'port-full' } },
      { surface: 'dashboard', targetIdentity: { kind: 'singleton', surface: 'dashboard' } },
      { surface: 'topology', targetIdentity: { kind: 'singleton', surface: 'topology' } },
      { surface: 'r8-ops', targetIdentity: { kind: 'singleton', surface: 'r8-ops' } },
      {
        surface: 'process-detail',
        target: 'pid:' + liveTargets.process.pid,
        targetIdentity: liveTargets.process,
      },
      {
        surface: 'window-detail',
        target: 'hwnd:' + liveTargets.window.hwnd,
        targetIdentity: liveTargets.window,
      },
      {
        surface: 'port-detail',
        target: 'port:' + liveTargets.port.port,
        targetIdentity: liveTargets.port,
      },
      {
        surface: 'ai-task-detail',
        target: 'taskId:' + aiTaskTarget.taskId + '#startedAt=' + aiTaskTarget.taskStartedAt,
        targetIdentity: aiTaskTarget,
      },
      {
        surface: 'dashboard-widget',
        target: 'widgetId:widget-process-summary',
        targetIdentity: { kind: 'dashboard-widget', instanceId: 'widget-process-summary', widgetId: 'process-summary' },
      },
      { surface: 'monitor-full', targetIdentity: { kind: 'singleton', surface: 'monitor-full' } },
      {
        surface: 'drawer',
        target: 'contentId:notifications.top',
        targetIdentity: { kind: 'drawer', contentId: 'notifications.top' },
      },
    ]
    assertCondition(panelCases.length === 13, 'panel registry fixture is not exhaustive')
    const visited = []
    const lifecycleRows = []
    let closeSafety = null

    for (const matrixCase of panelCases) {
      const before = await browserState(electronApp)
      const beforePageCount = electronApp.windows().filter(page => !page.isClosed()).length
      panelPopout = await openPanelPopout(
        electronApp,
        mainPage,
        matrixCase.surface,
        matrixCase.target,
        matrixCase.targetIdentity
      )
      const root = panelPopout.page.locator('[data-r8c-panel-popout="' + matrixCase.surface + '"]')
      const contentSentinel = panelPopout.page.locator(
        '[data-testid="panel-popout-content-ready"][data-r8-content-surface="' + matrixCase.surface + '"]'
      )
      await contentSentinel.waitFor({ state: 'attached', timeout: 20_000 })
      const contentEvidence = await root.evaluate((element, expectedSurface) => ({
        ready: element.getAttribute('data-r8-content-ready') === 'true',
        surface: element.getAttribute('data-r8-content-surface'),
        sentinelCount: element.querySelectorAll(
          '[data-testid="panel-popout-content-ready"][data-r8-content-surface="' + expectedSurface + '"]'
        ).length,
      }), matrixCase.surface)
      assertCondition(
        contentEvidence.ready
        && contentEvidence.surface === matrixCase.surface
        && contentEvidence.sentinelCount === 1,
        matrixCase.surface + ' did not commit its surface-specific content sentinel'
      )
      const opened = await browserState(electronApp)
      const openedPageCount = electronApp.windows().filter(page => !page.isClosed()).length
      assertCondition(opened.browserWindowCount === before.browserWindowCount + 1, matrixCase.surface + ' did not open one BrowserWindow')
      assertCondition(openedPageCount === beforePageCount + 1, matrixCase.surface + ' did not open one Page')
      const windowId = panelPopout.windowId
      await closePanelFromTitlebar(panelPopout)
      panelPopout = null
      const after = await poll(
        matrixCase.surface + ' close lifecycle',
        () => browserState(electronApp),
        state => state.browserWindowCount === before.browserWindowCount,
        20_000
      )
      const registryClosed = await poll(
        matrixCase.surface + ' registry close',
        () => mainPage.evaluate(async id => {
          const record = (await window.devhub.r8.panel.listPopouts()).find(row => row.windowId === id)
          return record === undefined || record.bridgeState === 'closed'
        }, windowId),
        value => value === true,
        20_000
      )
      assertCondition(
        sameProcessSet(after.rendererProcessIds, before.rendererProcessIds),
        matrixCase.surface + ' renderer processes did not return to baseline'
      )
      const afterPageCount = electronApp.windows().filter(page => !page.isClosed()).length
      const returnedToBaseline = after.browserWindowCount === before.browserWindowCount
        && afterPageCount === beforePageCount
        && sameProcessSet(after.rendererProcessIds, before.rendererProcessIds)
      lifecycleRows.push({
        surface: matrixCase.surface,
        browserWindowDelta: opened.browserWindowCount - before.browserWindowCount,
        pageDelta: openedPageCount - beforePageCount,
        rendererProcessDelta: opened.rendererProcessIds.length - before.rendererProcessIds.length,
        contentReady: contentEvidence.ready,
        contentSurface: contentEvidence.surface,
        contentSentinelCount: contentEvidence.sentinelCount,
        returnedToBaseline,
        registryClosed,
      })
      visited.push(matrixCase.surface)

      if (matrixCase.surface === 'ai-task-detail') {
        closeSafety = await mainPage.evaluate(async ({ sessionId, taskId }) => {
          const [listed, tasks, status] = await Promise.all([
            window.devhub.r8.terminal.managed.list(),
            window.devhub.aiTask.getAll(),
            window.devhub.scanner.getStatus(),
          ])
          return {
            managedSessionPreserved: listed.sessions.some(session => session.id === sessionId),
            managedTaskPreserved: tasks.some(task => task.id === taskId && task.managedSessionId === sessionId),
            scannerActive: status.isActive,
            mainAlive: document.querySelector('.responsive-app-shell') !== null,
          }
        }, { sessionId: managedSessionId, taskId: aiTaskTarget.taskId })
      }
    }

    const exactSurfaceSet = visited.length === EXPECTED_SURFACES.length
      && new Set(visited).size === visited.length
      && EXPECTED_SURFACES.every(surface => visited.includes(surface))
    assertCondition(exactSurfaceSet, '13-surface registry did not match the exact contract')
    assertCondition(
      lifecycleRows.every(row => (
        row.browserWindowDelta === 1
        && row.pageDelta === 1
        && row.contentReady
        && row.contentSurface === row.surface
        && row.contentSentinelCount === 1
        && row.returnedToBaseline
        && row.registryClosed
      )),
      'independent window lifecycle did not return to baseline'
    )
    pass('independent-window-lifecycle', {
      surfaceCount: lifecycleRows.length,
      openedExactlyOneWindow: true,
      closedToBaseline: true,
      registryClosed: true,
      rows: lifecycleRows,
    })
    pass('thirteen-surface-registry', {
      expectedCount: EXPECTED_SURFACES.length,
      visitedCount: visited.length,
      exactSet: exactSurfaceSet,
      visited: [...visited].sort(),
    })
    assertCondition(
      closeSafety?.mainAlive
      && closeSafety?.scannerActive
      && closeSafety?.managedSessionPreserved
      && closeSafety?.managedTaskPreserved,
      'presentation close disposed application, scanner, terminal, or task ownership'
    )
    pass('presentation-close-safety', closeSafety)

    const closedManaged = await mainPage.evaluate(
      async sessionId => window.devhub.r8.terminal.managed.close({
        sessionId,
        confirmedBy: 'release-electron-matrix-cleanup',
      }),
      managedSessionId
    )
    const managedAfterClose = await poll(
      'managed terminal close',
      () => mainPage.evaluate(async sessionId => {
        const listed = await window.devhub.r8.terminal.managed.list()
        return listed.sessions.find(session => session.id === sessionId) ?? null
      }, managedSessionId),
      session => session?.status === 'exited',
      20_000
    )
    assertCondition(
      closedManaged?.ok === true
      && closedManaged.session?.status === 'exited'
      && managedAfterClose.status === 'exited',
      'managed terminal did not release its PTY ownership'
    )
    managedEvidence.closed = true
    pass('managed-terminal-ownership', managedEvidence)
    managedSessionId = null

    const livePanelCount = await mainPage.evaluate(async () => (
      (await window.devhub.r8.panel.listPopouts()).filter(row => row.bridgeState !== 'closed').length
    ))
    const beforeDisposal = await browserState(electronApp)
    assertCondition(livePanelCount === 0 && beforeDisposal.browserWindowCount === 1, 'test-owned popout remained before teardown')
    const disposal = await electronApp.evaluate(async () => {
      const hooks = globalThis.__DEVHUB_TEST_HOOKS__
      if (!hooks) throw new Error('runtime test hooks unavailable')
      const result = await hooks.disposeRuntimeForTests()
      const registry = hooks.getDisposalRegistryState()
      return { result, registry }
    })
    assertCondition(disposal.result.report.failed.length === 0, 'runtime disposal reported failures')
    assertCondition(disposal.result.report.timedOut.length === 0, 'runtime disposal timed out')
    assertCondition(disposal.result.report.remainingAfter.length === 0, 'runtime disposal left entries')
    assertCondition(disposal.registry.remaining.length === 0, 'disposal registry remained populated')
    appExit = await closeElectronApp(electronApp)
    electronApp = null
    assertCondition(appExit.exited && !appExit.forced, 'Electron launcher did not exit gracefully')
    pass('teardown-clean', {
      disposalFailedCount: disposal.result.report.failed.length,
      disposalTimedOutCount: disposal.result.report.timedOut.length,
      remainingAfterCount: disposal.result.report.remainingAfter.length,
      registryRemainingCount: disposal.registry.remaining.length,
      livePopoutCount: livePanelCount,
      ownedManagedSessionCount: managedAfterClose.status === 'running' ? 1 : 0,
      launcherExited: appExit.exited,
      launcherForced: appExit.forced,
      secondInstanceExited: secondInstanceResult.exited,
    })
  } catch (error) {
    errors.push({
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
  } finally {
    if (mainPage) {
      if (panelPopout) await closePanelByIpc(mainPage, panelPopout)
      if (managedSessionId) {
        await mainPage.evaluate(async sessionId => {
          await window.devhub.r8.terminal.managed.close({
            sessionId,
            confirmedBy: 'release-electron-matrix-finally',
          })
        }, managedSessionId).catch(() => undefined)
      }
    }
    if (secondInstance && !secondInstanceResult.exited) {
      killOwnedProcessTree(secondInstance)
      secondInstanceResult = await waitForChildExit(secondInstance, 10_000)
    }
    if (electronApp) appExit = await closeElectronApp(electronApp)
    rmSync(runRoot, { recursive: true, force: true })
  }

  const finishedAt = new Date().toISOString()
  const allPassed = errors.length === 0 && exactPassingChecks(checks, REQUIRED_CHECK_IDS)
  const report = writeReport(reportPath, {
    schemaVersion: SCHEMA_VERSION,
    capturedAt: finishedAt,
    startedAt,
    finishedAt,
    durationMs: Date.now() - startedMs,
    allPassed,
    workspaceRoot: realpathSync(workspaceRoot).replaceAll('\\', '/'),
    candidateRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
    outerRoot: realpathSync(outerRoot).replaceAll('\\', '/'),
    launchRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
    selectionStateSha256: quality.selectionStateSha256,
    qualityReport: {
      path: qualityEvidence.path.replaceAll('\\', '/'),
      fileSha256: qualityEvidence.fileSha256,
      reportSha256: quality.reportSha256,
    },
    launch: {
      mainEntry: mainEntry.replaceAll('\\', '/'),
      electronExecutable: electronExecutable.replaceAll('\\', '/'),
      hiddenWindowGuard,
    },
    checks,
    errors,
  })
  console.log(JSON.stringify({
    allPassed: report.allPassed,
    report: reportPath,
    reportSha256: report.reportSha256,
    failedChecks: checks.filter(row => !row.passed).map(row => row.id),
  }, null, 2))
  if (!allPassed) process.exitCode = 1
}

function assertCase(value, message) {
  if (!value) throw new Error('self-test failed: ' + message)
  return 1
}

function selfTest() {
  const root = mkdtempSync(join(tmpdir(), 'devhub-release-electron-matrix-self-test-'))
  let caseCount = 0
  try {
    const workspaceRoot = join(root, 'workspace')
    const candidateRoot = join(root, 'candidate')
    const outerRoot = join(root, 'outer')
    const evidenceRoot = join(root, 'evidence')
    for (const path of [workspaceRoot, candidateRoot, outerRoot, evidenceRoot]) mkdirSync(path, { recursive: true })
    const qualityPath = join(evidenceRoot, 'quality.json')
    const reportPath = join(evidenceRoot, 'matrix.json')
    const quality = writeReport(qualityPath, {
      schemaVersion: QUALITY_SCHEMA_VERSION,
      allPassed: true,
      workspaceRoot: realpathSync(workspaceRoot).replaceAll('\\', '/'),
      candidateRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      outerRoot: realpathSync(outerRoot).replaceAll('\\', '/'),
      launchRoot: realpathSync(candidateRoot).replaceAll('\\', '/'),
      selectionStateSha256: 'a'.repeat(64),
      checks: REQUIRED_QUALITY_CHECK_IDS.map(id => ({ id, passed: true })),
    })
    const loaded = loadReport(qualityPath)
    caseCount += assertCase(reportHashMatches(quality), 'written report hash must validate')
    caseCount += assertCase(
      validateQualityReport(loaded, { workspaceRoot, candidateRoot, outerRoot }) === loaded.report,
      'passing quality report must validate'
    )
    let incompleteQualityRejected = false
    try {
      validateQualityReport({
        ...loaded,
        report: { ...loaded.report, checks: loaded.report.checks.slice(1) },
      }, { workspaceRoot, candidateRoot, outerRoot })
    } catch (error) {
      incompleteQualityRejected = /complete passing candidate gate/u.test(String(error))
    }
    caseCount += assertCase(incompleteQualityRejected, 'incomplete quality check set must fail')
    caseCount += assertCase(
      exactPassingChecks(REQUIRED_CHECK_IDS.map(id => ({ id, passed: true })), REQUIRED_CHECK_IDS),
      'exact matrix check set must validate'
    )
    caseCount += assertCase(
      !exactPassingChecks([...REQUIRED_CHECK_IDS, REQUIRED_CHECK_IDS[0]].map(id => ({ id, passed: true })), REQUIRED_CHECK_IDS),
      'duplicate matrix check must fail'
    )
    const tampered = { ...quality, allPassed: false }
    caseCount += assertCase(!reportHashMatches(tampered), 'tampered report hash must fail')
    let pathRejected = false
    try {
      assertEvidencePath(join(candidateRoot, 'matrix.json'), evidenceRoot, [workspaceRoot, candidateRoot, outerRoot], 'fixture')
    } catch (error) {
      pathRejected = /inside --evidence-root|outside source\/build root/u.test(String(error))
    }
    caseCount += assertCase(pathRejected, 'report inside candidate must be rejected')
    writeReport(reportPath, { schemaVersion: SCHEMA_VERSION, allPassed: false })
    let overwriteRejected = false
    try {
      writeReport(reportPath, { schemaVersion: SCHEMA_VERSION, allPassed: true })
    } catch (error) {
      overwriteRejected = /Refusing to overwrite immutable file/u.test(String(error))
    }
    caseCount += assertCase(overwriteRejected, 'immutable report overwrite must fail')
    caseCount += assertCase(
      EXPECTED_SURFACES.length === 13 && new Set(EXPECTED_SURFACES).size === 13,
      'surface registry must contain 13 unique surfaces'
    )
    caseCount += assertCase(
      REQUIRED_CHECK_IDS.length === 12
      && ['responsive-main-surface-matrix', 'surface-transition-continuity', 'retired-presentation-rejection']
        .every(id => REQUIRED_CHECK_IDS.includes(id)),
      'matrix must retain all responsive and transition checks'
    )
    caseCount += assertCase(
      RESPONSIVE_WIDTHS.length * RESPONSIVE_ZOOM_FACTORS.length === 16
      && JSON.stringify(RESPONSIVE_WIDTHS) === JSON.stringify([720, 960, 1240, 1800])
      && JSON.stringify(RESPONSIVE_ZOOM_FACTORS) === JSON.stringify([1, 1.25, 1.5, 2]),
      'responsive matrix must retain the exact 16 width and zoom combinations'
    )
    console.log(JSON.stringify({ allPassed: true, caseCount }, null, 2))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const args = parseArgs(process.argv.slice(2))
if (args['self-test'] === true) selfTest()
else runMatrix(args).catch(error => {
  console.error(error instanceof Error ? error.stack : String(error))
  process.exitCode = 1
})
