import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import type { PanelPopoutSurface, PopoutTarget } from '@shared/schemas/r8-runtime'
import type { Project } from '@shared/types'

// ---------------------------------------------------------------------------
// Launch / teardown / axe harness uses the same production entrypoint as
// example.spec.ts, plus exact isolated-userData and task-owned process cleanup.
// ---------------------------------------------------------------------------

const nodeRequire = createRequire(import.meta.url)
const AXE_CORE_PATH = nodeRequire.resolve('axe-core/axe.min.js')
// Read the axe-core UMD source once at module load. We inject it through
// `page.evaluate(<source>)` (a CDP runtime eval) rather than `addScriptTag`,
// because popout windows ship the strict production CSP (`script-src 'self'`)
// which blocks the `<script>` element addScriptTag creates. CDP eval bypasses
// the page CSP and works for both the main window and popouts; no production
// CSP is weakened.
const AXE_CORE_SOURCE = readFileSync(AXE_CORE_PATH, 'utf8')
const AXE_WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] as const

interface LaunchAppOptions {
  enableDevObservability?: boolean
  userDataPath?: string
  verifyProcessTree?: boolean
}

interface CloseElectronAppOptions {
  rootProcessIdentity?: ElectronRootProcessIdentity | null
  verifyProcessTree?: boolean
}

interface ElectronRootProcessIdentity {
  creationDate: string | null
  executableName: string | null
  pid: number
}

interface ElectronCleanupSummary {
  processTreeSource: 'not-requested' | 'root-only' | 'windows-cim'
  recordedProcessCount: number
  remainingProcessCount: number
  rootGenerationVerified: boolean
  rootProcessRecorded: boolean
}

interface AxeViolationSummary {
  help: string
  id: string
  impact: string | null
  targets: string[]
}

interface AxeScanSummary {
  criticalViolations: AxeViolationSummary[]
  incompleteCount: number
  label: string
  passesCount: number
  violationCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createE2ESeedProject(): Project {
  const now = Date.now()
  return {
    id: 'devhub-e2e-project',
    name: 'devhub-e2e',
    path: process.cwd(),
    scripts: ['dev', 'build', 'test'],
    defaultScript: 'dev',
    projectType: 'pnpm',
    tags: [],
    status: 'stopped',
    createdAt: now,
    updatedAt: now
  }
}

function mergeSeededE2EConfig(existing: Record<string, unknown>): Record<string, unknown> {
  const currentSettings = isRecord(existing.settings) ? existing.settings : {}
  const currentNotification = isRecord(currentSettings.notification) ? currentSettings.notification : {}
  const seededSettings = {
    ...currentSettings,
    firstLaunchDone: true,
    notification: {
      ...currentNotification,
      enabled: false
    }
  }
  const currentProjects = Array.isArray(existing.projects) ? existing.projects : []
  const normalizedSeedPath = process.cwd().replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase()
  const hasSeedProject = currentProjects.some((project) => {
    if (!isRecord(project)) return false
    return String(project.path ?? '').replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase() === normalizedSeedPath
  })

  return {
    ...existing,
    projects: hasSeedProject ? currentProjects : [createE2ESeedProject(), ...currentProjects],
    settings: seededSettings
  }
}

async function launchApp(
  options: LaunchAppOptions = {}
): Promise<{
  electronApp: ElectronApplication
  rootProcessIdentity: ElectronRootProcessIdentity | null
  userDataPath: string
  window: Page
}> {
  const args = ['out/main/index.js']
  if (options.enableDevObservability) {
    args.push('--enable-dev-obs')
  }
  const userDataPath = options.userDataPath ?? join(test.info().outputDir, 'electron-user-data')
  mkdirSync(userDataPath, { recursive: true })
  const configPath = join(userDataPath, 'devhub-config.json')
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as unknown
      const existing = isRecord(parsed) ? parsed : {}
      writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig(existing), null, 2), 'utf8')
    } catch {
      writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig({}), null, 2), 'utf8')
    }
  } else {
    writeFileSync(configPath, JSON.stringify(mergeSeededE2EConfig({}), null, 2), 'utf8')
  }

  let electronApp: ElectronApplication
  try {
    electronApp = await electron.launch({
      args,
      env: {
        ...process.env,
        DEVHUB_USER_DATA_DIR: userDataPath,
        ...(options.enableDevObservability ? { ENABLE_DEV_OBS: '1' } : {})
      }
    })
  } catch (error) {
    await removeIsolatedUserData(userDataPath)
    throw error
  }

  let rootProcessIdentity: ElectronRootProcessIdentity | null = null
  if (options.verifyProcessTree) {
    try {
      rootProcessIdentity = captureElectronRootProcessIdentity(electronApp)
    } catch (error) {
      let closeError: unknown = null
      try {
        await electronApp.close()
      } catch (closeFailure) {
        closeError = closeFailure
      }
      if (!closeError) await removeIsolatedUserData(userDataPath)
      if (closeError) {
        throw new AggregateError(
          [error, closeError],
          'Electron root identity capture failed and Playwright cleanup did not complete'
        )
      }
      throw error
    }
  }

  const deadline = Date.now() + 15_000
  try {
    while (Date.now() < deadline) {
      const windows = electronApp.windows()
      const mainWindow = windows.find((page) =>
        page.url().includes('/out/renderer/index.html')
        || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
      )

      if (mainWindow) {
        await mainWindow.waitForLoadState('domcontentloaded')
        await expect(mainWindow.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })
        return { electronApp, rootProcessIdentity, userDataPath, window: mainWindow }
      }

      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  } catch (error) {
    let closeError: unknown = null
    try {
      await closeElectronApp(electronApp, {
        rootProcessIdentity,
        verifyProcessTree: options.verifyProcessTree
      })
    } catch (closeFailure) {
      closeError = closeFailure
    }
    if (!closeError) await removeIsolatedUserData(userDataPath)
    if (closeError) throw new AggregateError([error, closeError], 'DevHub launch failed and Electron cleanup did not complete')
    throw error
  }

  let closeError: unknown = null
  try {
    await closeElectronApp(electronApp, {
      rootProcessIdentity,
      verifyProcessTree: options.verifyProcessTree
    })
  } catch (error) {
    closeError = error
  }
  if (!closeError) await removeIsolatedUserData(userDataPath)
  if (closeError) {
    throw new AggregateError(
      [new Error('Timed out while waiting for DevHub main window'), closeError],
      'DevHub main window timed out and Electron cleanup did not complete'
    )
  }
  throw new Error('Timed out while waiting for DevHub main window')
}

function readWindowsProcessIdentity(pid: number): ElectronRootProcessIdentity | null {
  const output = execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$processId = [int]$env:DEVHUB_E2E_ROOT_PID
if ($processId -le 0) { throw 'Invalid Electron root PID' }
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" | Select-Object -First 1
if ($null -eq $process) { 'null'; exit 0 }
[PSCustomObject]@{
  pid = [int]$process.ProcessId
  creationDate = $process.CreationDate.ToUniversalTime().ToString('o')
  executableName = [string]$process.Name
} | ConvertTo-Json -Compress`
  ], {
    encoding: 'utf8',
    env: { ...process.env, DEVHUB_E2E_ROOT_PID: String(pid) },
    timeout: 5_000,
    windowsHide: true
  }).trim()
  const parsed = JSON.parse(output) as unknown
  if (parsed === null) return null
  if (!isRecord(parsed)) throw new Error('Electron root identity response is invalid')
  const processId = parsed.pid
  const creationDate = parsed.creationDate
  const executableName = parsed.executableName
  if (
    typeof processId !== 'number'
    || !Number.isSafeInteger(processId)
    || processId <= 0
    || typeof creationDate !== 'string'
    || creationDate.length === 0
    || typeof executableName !== 'string'
    || executableName.length === 0
  ) {
    throw new Error('Electron root identity response is incomplete')
  }
  return { creationDate, executableName, pid: processId }
}

function captureElectronRootProcessIdentity(electronApp: ElectronApplication): ElectronRootProcessIdentity {
  const pid = electronApp.process().pid
  if (!pid) throw new Error('Electron root PID is unavailable')
  if (process.platform !== 'win32') return { creationDate: null, executableName: null, pid }
  const identity = readWindowsProcessIdentity(pid)
  if (!identity) throw new Error('Electron root process exited before its identity could be captured')
  return identity
}

function sameRootProcessIdentity(
  expected: ElectronRootProcessIdentity,
  actual: ElectronRootProcessIdentity | null
): boolean {
  if (!actual || expected.pid !== actual.pid) return false
  if (process.platform !== 'win32') return true
  return expected.creationDate === actual.creationDate
    && expected.executableName?.toLowerCase() === actual.executableName?.toLowerCase()
}

function snapshotElectronProcessTree(rootPid: number | undefined): number[] {
  if (!rootPid) throw new Error('Electron root PID is unavailable')
  if (process.platform !== 'win32') return [rootPid]

  try {
    const output = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$rootProcessId = [int]$env:DEVHUB_E2E_ROOT_PID
if ($rootProcessId -le 0) { throw 'Invalid Electron root PID' }
$rows = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
$ids = @($rootProcessId)
do {
  $before = $ids.Count
  $children = @($rows | Where-Object { $ids -contains [int]$_.ParentProcessId } | ForEach-Object { [int]$_.ProcessId })
  $ids = @(@($ids + $children) | Sort-Object -Unique)
} while ($ids.Count -gt $before)
@($ids) | ConvertTo-Json -Compress`
    ], {
      encoding: 'utf8',
      env: { ...process.env, DEVHUB_E2E_ROOT_PID: String(rootPid) },
      timeout: 5_000,
      windowsHide: true
    }).trim()
    const parsed = JSON.parse(output) as number | number[]
    const processIds = Array.isArray(parsed) ? parsed : [parsed]
    return [...new Set(processIds.filter((pid) => Number.isSafeInteger(pid) && pid > 0))]
  } catch (error) {
    throw new Error('Unable to snapshot the task-owned Electron process tree', { cause: error })
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForRecordedProcessesToExit(processIds: number[], timeoutMs = 8_000): Promise<number[]> {
  const deadline = Date.now() + timeoutMs
  let remaining = processIds.filter(isProcessAlive)
  while (remaining.length > 0 && Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
    remaining = processIds.filter(isProcessAlive)
  }
  return remaining
}

async function removeIsolatedUserData(userDataPath: string): Promise<boolean> {
  const expectedPath = resolve(test.info().outputDir, 'electron-user-data')
  const resolvedPath = resolve(userDataPath)
  if (resolvedPath !== expectedPath) {
    throw new Error('Refusing to remove userData outside the current Playwright output directory')
  }
  let lastError: unknown = null
  // ponytail: bounded Windows lock retry; add handle tracing only if locks outlast 10s.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(resolvedPath, { force: true, recursive: true })
      if (!existsSync(resolvedPath)) return true
    } catch (error) {
      lastError = error
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
  }
  throw new Error('Isolated userData removal did not complete', { cause: lastError })
}

async function closeElectronApp(
  electronApp: ElectronApplication,
  options: CloseElectronAppOptions = {}
): Promise<ElectronCleanupSummary> {
  const electronProcess = electronApp.process()
  const verifyProcessTree = options.verifyProcessTree === true
  const rootPid = electronProcess.pid
  const expectedRootIdentity = options.rootProcessIdentity ?? null
  let processTreeError: unknown = null
  let recordedProcessIds: number[] = []
  let rootGenerationVerified = false

  if (verifyProcessTree) {
    if (!rootPid) {
      processTreeError = new Error('Electron root PID is unavailable')
    } else if (!expectedRootIdentity || expectedRootIdentity.pid !== rootPid) {
      processTreeError = new Error('Electron root launch identity is unavailable or does not match the child process')
    } else {
      try {
        const currentIdentity = process.platform === 'win32'
          ? readWindowsProcessIdentity(rootPid)
          : { creationDate: null, executableName: null, pid: rootPid }
        if (!sameRootProcessIdentity(expectedRootIdentity, currentIdentity)) {
          throw new Error('Electron root process generation changed before cleanup')
        }
        rootGenerationVerified = true
        recordedProcessIds = snapshotElectronProcessTree(rootPid)
        if (!recordedProcessIds.includes(rootPid)) {
          throw new Error('Electron root process is missing from the task-owned process tree')
        }
      } catch (error) {
        processTreeError = error
        rootGenerationVerified = false
      }
    }
  }

  const finalizeCleanup = async (): Promise<ElectronCleanupSummary> => {
    if (!verifyProcessTree) {
      return {
        processTreeSource: 'not-requested',
        recordedProcessCount: 0,
        remainingProcessCount: 0,
        rootGenerationVerified: false,
        rootProcessRecorded: false
      }
    }

    const remainingProcessIds = await waitForRecordedProcessesToExit(recordedProcessIds)
    if (remainingProcessIds.length > 0) {
      throw new Error(`Timed out while waiting for ${remainingProcessIds.length} task-owned Electron process(es) to exit`)
    }
    const summary: ElectronCleanupSummary = {
      processTreeSource: process.platform === 'win32' ? 'windows-cim' : 'root-only',
      recordedProcessCount: recordedProcessIds.length,
      remainingProcessCount: 0,
      rootGenerationVerified,
      rootProcessRecorded: rootPid !== undefined && recordedProcessIds.includes(rootPid)
    }
    if (processTreeError) throw processTreeError
    return summary
  }
  const closePromise = new Promise<void>((resolve) => {
    electronApp.once('close', () => {
      resolve()
    })
  })

  const waitForClose = async (timeoutMs: number): Promise<boolean> => {
    const timeoutPromise = new Promise<false>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref?.()
    })

    return Promise.race([
      closePromise.then(() => true),
      timeoutPromise
    ])
  }

  if (verifyProcessTree && process.platform === 'win32' && rootPid && rootGenerationVerified) {
    try {
      if (!expectedRootIdentity || !sameRootProcessIdentity(expectedRootIdentity, readWindowsProcessIdentity(rootPid))) {
        throw new Error('Electron root process generation changed immediately before termination')
      }
    } catch (error) {
      processTreeError = error
      rootGenerationVerified = false
    }
  }

  if (verifyProcessTree && process.platform === 'win32' && rootPid && rootGenerationVerified) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(rootPid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true
      })
    } catch {
      try {
        electronProcess.kill()
      } catch {
        // finalizeCleanup verifies that the exact recorded tree is gone.
      }
    }
    return finalizeCleanup()
  }

  try {
    await electronApp.evaluate(({ app }) => {
      app.quit()
    })
  } catch {
    // The main process may already be closing; fall back to Playwright cleanup below.
  }

  if (await waitForClose(8_000)) {
    return finalizeCleanup()
  }

  if (electronProcess.exitCode !== null || electronProcess.signalCode !== null) {
    return finalizeCleanup()
  }

  if (verifyProcessTree && processTreeError) {
    throw new AggregateError(
      [new Error('Electron did not exit after a generation-safe graceful shutdown'), processTreeError],
      'Strict Electron cleanup could not verify ownership and did not use PID-based termination'
    )
  }

  const processExitPromise = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 8_000)
    timer.unref?.()
    electronProcess.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })

  if (electronProcess.pid && process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(electronProcess.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true
      })
    } catch {
      try {
        electronProcess.kill()
      } catch {
        // The process may already be gone; fall through to the final wait.
      }
    }
  } else {
    try {
      electronProcess.kill()
    } catch {
      // The process may already be gone; fall through to the final wait.
    }
  }

  if (await Promise.race([waitForClose(8_000), processExitPromise])) {
    return finalizeCleanup()
  }

  throw new Error('Timed out while closing Electron app process')
}

async function resizeMainWindow(electronApp: ElectronApplication, width: number, height: number, page?: Page): Promise<void> {
  if (page) {
    await page.waitForLoadState('domcontentloaded').catch(() => undefined)
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await electronApp.evaluate(({ BrowserWindow }, size) => {
        const mainWindow = BrowserWindow.getAllWindows().find((candidate) => {
          const url = candidate.webContents.getURL()
          return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
        }) ?? BrowserWindow.getAllWindows()[0]
        if (!mainWindow) {
          throw new Error('DevHub main BrowserWindow is not available')
        }
        mainWindow.setSize(size.width, size.height)
      }, { width, height })
      return
    } catch (error) {
      if (attempt > 0 || !(error instanceof Error) || !error.message.includes('Execution context was destroyed')) {
        throw error
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  }
}

async function ensureAxeRuntime(page: Page): Promise<void> {
  const hasAxe = await page.evaluate(() => {
    return typeof (globalThis as unknown as { axe?: unknown }).axe === 'object'
  }).catch(() => false)
  if (!hasAxe) {
    // Pass the UMD source as a STRING expression to page.evaluate. Playwright
    // runs a string argument directly via CDP Runtime.evaluate, which is exempt
    // from the page CSP — so the axe UMD defines `window.axe` even on the strict
    // popout window (`script-src 'self'`, no 'unsafe-eval'). This deliberately
    // avoids addScriptTag (its injected <script> is CSP-blocked) and avoids a
    // nested eval() (that page-script eval would itself need 'unsafe-eval').
    await page.evaluate(AXE_CORE_SOURCE)
  }
}

async function scanCriticalAxeViolations(page: Page, label: string): Promise<AxeScanSummary> {
  await ensureAxeRuntime(page)
  return page.evaluate(async ({ scanLabel, tags }) => {
    type AxeNode = { target: string[] }
    type AxeViolation = {
      help: string
      id: string
      impact: string | null
      nodes: AxeNode[]
    }
    type AxeResults = {
      incomplete: unknown[]
      passes: unknown[]
      violations: AxeViolation[]
    }
    const axeRuntime = (globalThis as unknown as {
      axe?: {
        run: (
          context: Document,
          options: { runOnly: { type: 'tag'; values: string[] } }
        ) => Promise<AxeResults>
      }
    }).axe
    if (!axeRuntime) throw new Error('axe runtime was not injected into Electron renderer')
    const results = await axeRuntime.run(document, { runOnly: { type: 'tag', values: tags } })
    const criticalViolations = results.violations
      .filter(violation => violation.impact === 'critical')
      .map(violation => ({
        help: violation.help,
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.flatMap(node => node.target)
      }))
    return {
      criticalViolations,
      incompleteCount: results.incomplete.length,
      label: scanLabel,
      passesCount: results.passes.length,
      violationCount: results.violations.length
    }
  }, { scanLabel: label, tags: [...AXE_WCAG_TAGS] })
}

// ---------------------------------------------------------------------------
// Spec-local helpers (navigation / theme / popout)
// ---------------------------------------------------------------------------

type E2EMonitorTab = 'process' | 'port' | 'window' | 'ai-task' | 'topology' | 'r8-ops'

async function openMonitorTab(window: Page, tab: E2EMonitorTab, readyLocator: Locator): Promise<void> {
  await window.evaluate(() => {
    window.dispatchEvent(new Event('devhub:open-monitor'))
  })
  await expect(window.getByTestId('monitor-panel')).toBeVisible({ timeout: 15_000 })
  await window.evaluate((nextTab) => {
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: nextTab } }))
  }, tab)
  await expect(readyLocator).toBeVisible({ timeout: 15_000 })
}

/**
 * Runtime theme switch without reload. `settings.update` returns the merged
 * settings; we feed it straight to the `devhub:settings-change` listener that
 * `useTheme` subscribes to, which then writes `<html data-theme="...">`. NOTE
 * the legacy alias trap: theme 'dark' -> palette 'cyberpunk', 'light' -> 'swiss'.
 * Use 'swiss' (self-mapped) for the "non-constructivism" assertion.
 */
async function setTheme(window: Page, theme: 'constructivism' | 'swiss' | 'cyberpunk' | 'modern-light' | 'warm-light'): Promise<void> {
  await window.evaluate(async (nextTheme) => {
    const next = await window.devhub.settings.update({ appearance: { theme: nextTheme } })
    window.dispatchEvent(new CustomEvent('devhub:settings-change', { detail: next }))
  }, theme)
  await expect(window.locator('html')).toHaveAttribute('data-theme', theme, { timeout: 5_000 })
}

interface OpenedPanelPopout {
  popoutPage: Page
  windowId: string
}

/**
 * Opens a real panel popout BrowserWindow through the preload bridge and returns
 * its Page. Mirrors the example.spec.ts pattern: attach the `window` event
 * listener BEFORE triggering openPopout to avoid a race, then confirm the new
 * Page is the target surface via URL + the `[data-r8c-panel-popout]` root hook.
 */
async function openPanelPopout(
  electronApp: ElectronApplication,
  mainWindow: Page,
  surface: PanelPopoutSurface,
  target?: string,
  targetIdentity?: PopoutTarget
): Promise<OpenedPanelPopout> {
  const popoutPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
  const created = await mainWindow.evaluate(
    async ({ surface, target, targetIdentity }) => window.devhub.r8.panel.openPopout(surface, target, targetIdentity),
    { surface, target, targetIdentity }
  )
  const popoutPage = await popoutPagePromise
  await popoutPage.waitForLoadState('domcontentloaded')
  await expect.poll(() => popoutPage.url(), { timeout: 10_000 })
    .toContain(`r8PanelPopout=${encodeURIComponent(surface)}`)
  await expect(popoutPage.locator(`[data-r8c-panel-popout="${surface}"]`)).toBeVisible({ timeout: 15_000 })
  return { popoutPage, windowId: created.windowId }
}

async function closePanelPopoutFromTitlebar(
  popout: OpenedPanelPopout,
  surface: PanelPopoutSurface
): Promise<void> {
  const rendererDiagnostics: string[] = []
  popout.popoutPage.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') {
      rendererDiagnostics.push(`${message.type()}: ${message.text()}`)
    }
  })
  popout.popoutPage.on('pageerror', error => rendererDiagnostics.push(`pageerror: ${error.message}`))
  const closeButton = popout.popoutPage
    .getByTestId('panel-popout-window-controls')
    .locator('button')
    .last()
  const closeObserved = popout.popoutPage.waitForEvent('close', { timeout: 20_000 })
  try {
    await Promise.all([
      closeObserved,
      closeButton.click({ timeout: 5_000 })
    ])
  } catch (error) {
    const buttonState = await closeButton.evaluate(element => ({
      ariaLabel: element.getAttribute('aria-label'),
      disabled: (element as HTMLButtonElement).disabled,
      rect: element.getBoundingClientRect().toJSON()
    })).catch(reason => ({ unavailable: reason instanceof Error ? reason.message : String(reason) }))
    throw new Error(
      `${surface} titlebar close failed for ${popout.windowId}; button=${JSON.stringify(buttonState)}; renderer diagnostics: ${rendererDiagnostics.join(' | ') || 'none'}`,
      { cause: error }
    )
  }
}

async function closePanelPopout(mainWindow: Page, popout: OpenedPanelPopout | null): Promise<void> {
  if (!popout) return
  await mainWindow.evaluate(
    (windowId) => window.devhub.r8.panel.closePopout(windowId),
    popout.windowId
  ).catch(() => undefined)
  if (!popout.popoutPage.isClosed()) {
    await popout.popoutPage.close().catch(() => undefined)
  }
}

// A rotate(0deg) transform serializes either as 'none' or the identity matrix.
function isIdentityTransform(transform: string | null): boolean {
  if (!transform) return true
  const normalized = transform.trim()
  return normalized === 'none' || normalized === 'matrix(1, 0, 0, 1, 0, 0)'
}

test.describe('本轮视觉打磨 E2E', () => {
  test.describe('主窗视觉打磨', () => {
    test('状态栏拓扑按钮计算高度为 22px', async () => {
      const { electronApp, window } = await launchApp()
      try {
        // Topology badge is `sm:flex` (hidden below 640px). Widen first.
        await resizeMainWindow(electronApp, 1440, 900, window)
        const badge = window.getByTestId('topology-status-badge')
        await expect(badge).toBeVisible({ timeout: 15_000 })
        const height = await badge.evaluate((el) => getComputedStyle(el).height)
        expect(height).toBe('22px')
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('hero-stats-grid 计算 display 为 grid', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        const grid = window.locator('.hero-stats-grid').first()
        await expect(grid).toBeVisible({ timeout: 15_000 })
        const display = await grid.evaluate((el) => getComputedStyle(el).display)
        expect(display).toBe('grid')
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('明亮构成主义主题保持阳光画布、结构墨色与 AA 强调色', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        await setTheme(window, 'constructivism')

        const snapshot = await window.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement)
          const tokens = {
            canvas: rootStyle.getPropertyValue('--surface-950').trim(),
            ink: rootStyle.getPropertyValue('--text-primary').trim(),
            red: rootStyle.getPropertyValue('--red-500').trim(),
            gold: rootStyle.getPropertyValue('--gold-500').trim()
          }

          const channelToLinear = (channel: number): number => {
            const normalized = channel / 255
            return normalized <= 0.04045
              ? normalized / 12.92
              : ((normalized + 0.055) / 1.055) ** 2.4
          }
          const luminance = (hex: string): number => {
            const value = hex.replace('#', '')
            const [red, green, blue] = [0, 2, 4].map(offset =>
              Number.parseInt(value.slice(offset, offset + 2), 16)
            )
            return (
              0.2126 * channelToLinear(red)
              + 0.7152 * channelToLinear(green)
              + 0.0722 * channelToLinear(blue)
            )
          }
          const contrast = (foreground: string, background: string): number => {
            const lighter = Math.max(luminance(foreground), luminance(background))
            const darker = Math.min(luminance(foreground), luminance(background))
            return (lighter + 0.05) / (darker + 0.05)
          }

          return {
            tokens,
            canvasLuminance: luminance(tokens.canvas),
            inkContrast: contrast(tokens.ink, tokens.canvas),
            redContrast: contrast(tokens.red, tokens.canvas),
            goldContrast: contrast(tokens.gold, tokens.canvas)
          }
        })

        expect(snapshot.tokens).toEqual({
          canvas: '#fff9ef',
          ink: '#211914',
          red: '#bd2d2a',
          gold: '#875500'
        })
        expect(snapshot.canvasLuminance).toBeGreaterThan(0.9)
        expect(snapshot.inkContrast).toBeGreaterThanOrEqual(7)
        expect(snapshot.redContrast).toBeGreaterThanOrEqual(4.5)
        expect(snapshot.goldContrast).toBeGreaterThanOrEqual(4.5)
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('仪表板网格按右栏真实宽度布局且不会横向裁切', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1200, 800, window)
        await window.evaluate(async () => {
          await window.devhub.r8.integrations.setFlag('R8.B.dashboard.grid', true, 'e2e-visual-grid-width')
          await window.devhub.r8.dashboard.reset('default', 'e2e-visual-grid-width')
        })
        await window.getByTestId('nav-dashboard').click()
        await expect(window.getByTestId('dashboard-page')).toBeVisible({ timeout: 15_000 })
        await expect(window.getByTestId('dashboard-grid-container')).toBeVisible({ timeout: 15_000 })

        const readGridMetrics = () => window.evaluate(() => {
          const page = document.querySelector<HTMLElement>('[data-testid="dashboard-page"]')
          const container = document.querySelector<HTMLElement>('[data-testid="dashboard-grid-container"]')
          const grid = document.querySelector<HTMLElement>('.dashboard-grid')
          const items = [...document.querySelectorAll<HTMLElement>('[data-testid^="dashboard-grid-item-"]')]
          if (!page || !container || !grid || items.length < 2) {
            return null
          }
          const pageRect = page.getBoundingClientRect()
          const containerRect = container.getBoundingClientRect()
          const gridRect = grid.getBoundingClientRect()
          const itemRects = items.map(item => item.getBoundingClientRect())
          return {
            containerWidth: containerRect.width,
            gridWidth: gridRect.width,
            fitsContainer: grid.scrollWidth <= grid.clientWidth + 1,
            fitsPage: itemRects.every(item => item.right <= pageRect.right + 1),
            pageWidth: pageRect.width
          }
        })

        await expect.poll(readGridMetrics, {
          message: 'dashboard grid should settle to the actual 1200px split-pane width',
          timeout: 15_000
        }).toMatchObject({
          fitsContainer: true,
          fitsPage: true
        })
        const regularMetrics = await readGridMetrics()
        expect(regularMetrics).not.toBeNull()
        expect(regularMetrics!.gridWidth).toBeCloseTo(regularMetrics!.containerWidth, 0)
        expect(regularMetrics!.containerWidth).toBeLessThan(regularMetrics!.pageWidth)

        await resizeMainWindow(electronApp, 1600, 900, window)
        await expect.poll(async () => {
          const metrics = await readGridMetrics()
          return metrics
            ? {
                grew: metrics.containerWidth > regularMetrics!.containerWidth + 100,
                fitsContainer: metrics.fitsContainer,
                fitsPage: metrics.fitsPage
              }
            : null
        }, {
          message: 'dashboard ResizeObserver should track the widened split pane',
          timeout: 15_000
        }).toEqual({
          grew: true,
          fitsContainer: true,
          fitsPage: true
        })
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('Toast 关闭控件使用关闭图标且点击后消失', async () => {
      test.setTimeout(60_000)
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        const unique = Date.now()
        const toastTitle = `E2E visual polish toast ${unique}`
        const aggregationKey = `e2e-visual-polish-toast-${unique}`
        const toast = window.getByTestId('r8-toast-host').locator('article').filter({ hasText: toastTitle }).first()
        const emitResponse = await window.evaluate(async ({ title, key }) => {
          return window.devhub.r8.notify.emit({
            level: 'FATAL',
            source: 'system',
            title,
            body: 'visual polish dismiss control check',
            channels: ['toast'],
            aggregationKey: key
          })
        }, { title: toastTitle, key: aggregationKey })
        expect(emitResponse.deliveries).toContainEqual(expect.objectContaining({
          channel: 'toast',
          delivered: true,
          suppressed: false
        }))
        // Emit one real toast through the R8 notify bridge (toast channel ->
        // notify:stream -> ToastHost). Independent of the legacy
        // notification.enabled flag. ToastHost also backfills from notification
        // history to cover the render-to-subscription gap without an emit retry.

        // Runtime localization rewrites the section aria-label (for example,
        // "R8 notifications" -> "R8 通知"), so anchor on the stable host test id.
        await expect(toast).toBeVisible({ timeout: 5_000 })

        // The dismiss button is the toast's button carrying the CloseIcon
        // (lucide:X) — select it by that stable icon token rather than aria-label.
        // Inspect and click in one renderer turn so the product's auto-dismiss
        // timer cannot expire between separate CDP round trips.
        const dismissResult = await toast.evaluate((article) => {
          const button = [...article.querySelectorAll('button')].find(candidate =>
            candidate.querySelector('[data-icon-token="lucide:X"]') !== null
          )
          if (!button) return { clicked: false, iconTokens: [] as Array<string | null> }
          const iconTokens = [...button.querySelectorAll('[data-icon-token]')]
            .map(element => element.getAttribute('data-icon-token'))
          button.click()
          return { clicked: true, iconTokens }
        })
        expect(dismissResult.clicked).toBe(true)
        expect(dismissResult.iconTokens).toContain('lucide:X')
        expect(dismissResult.iconTokens).not.toContain('lucide:Check')
        await expect(toast).toBeHidden({ timeout: 5_000 })
        await expect.poll(async () => window.evaluate(async (notificationId) => {
          const notifications = await window.devhub.r8.notify.list({ includeDismissed: true })
          return notifications.find(notification => notification.id === notificationId)?.dismissedAt ?? null
        }, emitResponse.id), {
          message: 'dismiss 必须写回真实通知历史',
          timeout: 5_000
        }).not.toBeNull()
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('ConfirmDialog 真实标题旋转随主题切换 (constructivism=-1deg / swiss=0deg)', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        // Drive the REAL ConfirmDialog: right-click the seeded project card and
        // pick「删除项目」(danger variant). The title element is the documented
        // stable anchor `#confirm-dialog-title`, whose inline transform reads
        // `rotate(var(--deco-title-rotation, 0deg))` — a theme-token-driven value.
        const card = window.getByTestId('project-card').first()
        await expect(card).toBeVisible({ timeout: 15_000 })
        await card.click({ button: 'right' })
        const menu = window.getByTestId('context-menu-portal')
        await expect(menu).toBeVisible({ timeout: 10_000 })
        await menu.locator('button').filter({ hasText: '删除项目' }).first().click()

        const dialog = window.locator('[role="dialog"][aria-labelledby="confirm-dialog-title"]')
        await expect(dialog).toBeVisible({ timeout: 10_000 })
        const title = window.locator('#confirm-dialog-title')
        await expect(title).toBeVisible({ timeout: 10_000 })

        // constructivism defines --deco-title-rotation: -1deg -> non-identity transform.
        await setTheme(window, 'constructivism')
        const constructivismTransform = await title.evaluate((el) => getComputedStyle(el).transform)
        expect(isIdentityTransform(constructivismTransform)).toBe(false)

        // swiss leaves the var undefined -> fallback rotate(0deg) -> identity.
        await setTheme(window, 'swiss')
        const swissTransform = await title.evaluate((el) => getComputedStyle(el).transform)
        expect(isIdentityTransform(swissTransform)).toBe(true)

        // Cancel out of the dialog without deleting the seed project.
        await window.keyboard.press('Escape')
        await expect(dialog).toBeHidden({ timeout: 10_000 })
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('CloseConfirmDialog 标题旋转随主题切换 (constructivism=-1deg / dark=0deg)', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        // The real CloseConfirmDialog only mounts on a main-process close request
        // (window.devhub.window.onCloseConfirm), which has no public renderer
        // trigger. Confirm the bridge contract exists, then assert the same
        // theme-token-driven rotation the dialog title binds to
        // (`rotate(var(--deco-title-rotation, 0deg))`, CloseConfirmDialog :61) via
        // a probe carrying the identical inline transform.
        const bridgeReady = await window.evaluate(() => typeof window.devhub?.window?.onCloseConfirm === 'function')
        expect(bridgeReady).toBe(true)

        const probeHandle = await window.evaluateHandle(() => {
          const probe = document.createElement('h2')
          probe.id = 'e2e-close-confirm-title-probe'
          probe.style.transform = 'rotate(var(--deco-title-rotation, 0deg))'
          probe.style.transformOrigin = 'left center'
          probe.textContent = '关闭应用'
          document.body.appendChild(probe)
          return probe
        })

        await setTheme(window, 'constructivism')
        const constructivismTransform = await probeHandle.evaluate((el) => getComputedStyle(el).transform)
        expect(isIdentityTransform(constructivismTransform)).toBe(false)

        // theme 'dark' maps to palette 'cyberpunk' (LEGACY_THEME_MAP), so we drive
        // the update inline and assert the resulting palette rather than via
        // setTheme (which asserts data-theme === input). --deco-title-rotation is
        // undefined outside constructivism -> fallback rotate(0deg) -> identity.
        await window.evaluate(async () => {
          const next = await window.devhub.settings.update({ appearance: { theme: 'dark' } })
          window.dispatchEvent(new CustomEvent('devhub:settings-change', { detail: next }))
        })
        await expect(window.locator('html')).toHaveAttribute('data-theme', 'cyberpunk', { timeout: 5_000 })
        const darkTransform = await probeHandle.evaluate((el) => getComputedStyle(el).transform)
        expect(isIdentityTransform(darkTransform)).toBe(true)

        await probeHandle.evaluate((el) => el.remove())
        await probeHandle.dispose()
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('btn-secondary 与 btn-primary 计算高度一致', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        // Both variants now share `padding: var(--component-btn-padding)` after the
        // polish round. Mount one of each with identical text into the live DOM so
        // the real globals.css applies, then compare measured heights. btn-secondary
        // carries a 1px all-side border vs btn-primary's border-left-only, so under
        // border-box the totals may differ by at most the 2px top+bottom border.
        const heights = await window.evaluate(() => {
          const host = document.createElement('div')
          host.id = 'e2e-btn-height-probe'
          host.style.position = 'fixed'
          host.style.left = '-9999px'
          host.style.top = '0'
          const secondary = document.createElement('button')
          secondary.className = 'btn-secondary'
          secondary.textContent = '按钮文本 Button'
          const primary = document.createElement('button')
          primary.className = 'btn-primary'
          primary.textContent = '按钮文本 Button'
          host.appendChild(secondary)
          host.appendChild(primary)
          document.body.appendChild(host)
          const result = {
            secondary: secondary.getBoundingClientRect().height,
            primary: primary.getBoundingClientRect().height
          }
          host.remove()
          return result
        })
        expect(heights.secondary).toBeGreaterThan(0)
        expect(heights.primary).toBeGreaterThan(0)
        // Equal up to the 2px border-box delta (top+bottom border of btn-secondary).
        expect(Math.abs(heights.secondary - heights.primary)).toBeLessThanOrEqual(2)
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('content section motion keeps resident state, reduced motion, and frame pacing', async () => {
      test.setTimeout(180_000)
      const { electronApp, rootProcessIdentity, userDataPath, window } = await launchApp({
        enableDevObservability: true,
        verifyProcessTree: true
      })
      const navLogs = window.getByTestId('nav-logs')
      const logsLayer = window.getByTestId('main-view-logs-layer')

      const currentContentMotion = async () => {
        await expect(navLogs).toHaveAttribute('aria-pressed', 'true')
        await expect(logsLayer).toHaveAttribute('data-active', 'true')
        await expect(logsLayer).toBeVisible({ timeout: 15_000 })
        return logsLayer.evaluate(element => {
          const style = getComputedStyle(element)
          return {
            animationName: style.animationName,
            opacity: style.opacity,
            timing: style.animationTimingFunction,
            transform: style.transform
          }
        })
      }

      let testError: unknown = null
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        await window.bringToFront()

        for (const testId of ['nav-dashboard', 'nav-monitor', 'nav-logs'] as const) {
          await expect(window.getByTestId(testId)).toHaveClass(/content-tab-transition/)
        }

        await navLogs.click()
        const constructivismMotion = await currentContentMotion()
        expect(constructivismMotion.animationName).toContain('content-switch-enter')

        await setTheme(window, 'swiss')
        await window.getByTestId('nav-dashboard').click()
        await expect(window.getByTestId('nav-dashboard')).toHaveAttribute('aria-pressed', 'true')
        await expect(logsLayer).toHaveCount(0)
        await navLogs.click()
        const swissMotion = await currentContentMotion()
        expect(swissMotion.timing).toBe(constructivismMotion.timing)

        await window.getByTestId('nav-monitor').click()
        const monitorLayer = window.getByTestId('main-view-monitor-layer')
        await expect(monitorLayer).toHaveAttribute('data-active', 'true')
        await monitorLayer.evaluate(element => element.setAttribute('data-motion-e2e-owner', 'stable'))

        for (const tab of ['process', 'port', 'window', 'ai', 'topology'] as const) {
          const button = window.getByTestId(`monitor-tab-${tab}`)
          await expect(button).toHaveClass(/content-tab-transition/)
          await button.click()
          await expect(button).toHaveAttribute('data-active', 'true')
        }
        await window.getByTestId('monitor-tab-process').click()
        await expect(monitorLayer).toHaveAttribute('data-motion-e2e-owner', 'stable')

        await window.getByTestId('monitor-tab-window').click()
        const windowTabs = window.getByTestId('window-monitor-root').locator('button.content-tab-transition')
        await expect(windowTabs).toHaveCount(3)
        for (let index = 0; index < 3; index += 1) {
          const tab = windowTabs.nth(index)
          await tab.click()
          await expect(tab).toHaveClass(/bg-accent\/15/)
        }

        await window.getByTestId('monitor-tab-ai').click()
        const aiWorkspace = window.getByTestId('ai-workspace-view')
        await expect(aiWorkspace).toBeVisible({ timeout: 15_000 })
        for (const section of ['sessions', 'worksets', 'profiles', 'advanced'] as const) {
          const tab = window.getByTestId(`ai-workspace-section-${section}`)
          await expect(tab).toHaveClass(/content-tab-transition/)
          await tab.click()
          await expect(tab).toHaveAttribute('aria-selected', 'true')
          await expect(aiWorkspace).toHaveAttribute('data-section', section)
          if (section === 'worksets') await expect(aiWorkspace.locator('.content-switch-enter')).toHaveCount(0)
        }
        await window.getByTestId('ai-workspace-section-sessions').click()
        const aiTaskTabs = window.getByTestId('ai-task-view').locator('button.content-tab-transition')
        await expect(aiTaskTabs).toHaveCount(3)
        for (let index = 0; index < 3; index += 1) {
          const tab = aiTaskTabs.nth(index)
          await tab.click()
          await expect(tab).toHaveClass(/bg-surface-700/)
        }

        await window.getByTestId('sidebar-settings-button').click()
        const settingsNav = window.locator('nav[aria-label]').filter({ has: window.locator('button.content-tab-transition') }).last()
        await expect(settingsNav).toBeVisible({ timeout: 15_000 })
        const settingsTabs = settingsNav.locator('button.content-tab-transition')
        await expect(settingsTabs).toHaveCount(8)
        for (let index = 0; index < 8; index += 1) {
          const tab = settingsTabs.nth(index)
          await tab.click()
          await expect(tab).toHaveAttribute('aria-current', 'page')
          await expect(window.locator('.content-switch-enter:visible').last()).toBeVisible()
        }
        await window.getByTestId('settings-close-button').click()

        await window.getByTestId('drawer-launcher-toggle').click()
        await window.getByTestId('open-drawer-bottom').click()
        await expect(window.getByTestId('drawer-terminal-tab')).toBeVisible({ timeout: 15_000 })
        await window.getByTestId('drawer-task-output-tab').click()
        await expect(window.getByTestId('drawer-task-output')).toHaveClass(/content-switch-enter/)
        await window.getByTestId('drawer-terminal-tab').click()
        await expect(
          window.getByTestId('drawer-terminal-toolbar').locator('..').locator('.content-switch-enter')
        ).toBeVisible()

        await window.keyboard.press('Control+Shift+D')
        const devObs = window.getByTestId('dev-obs-panel')
        await expect(devObs).toBeVisible({ timeout: 15_000 })
        await devObs.evaluate(element => element.setAttribute('data-motion-e2e-owner', 'stable'))
        const devObsTabs = devObs.locator('button.content-tab-transition')
        await expect(devObsTabs).toHaveCount(6)
        const devObsSections = ['observability', 'core', 'ipc', 'scanners', 'errors', 'cache'] as const
        for (let index = 0; index < devObsSections.length; index += 1) {
          await devObsTabs.nth(index).click()
          const content = devObs.getByTestId('dev-obs-content')
          await expect(content).toHaveAttribute('data-section', devObsSections[index])
          await expect(content).toHaveClass(/content-switch-enter/)
        }
        await expect(devObs).toHaveAttribute('data-motion-e2e-owner', 'stable')
        await devObs.getByRole('button', { name: '关闭' }).click()

        await navLogs.click()
        await window.locator('html').evaluate(element => element.setAttribute('data-motion-level', 'reduced'))
        await window.getByTestId('nav-dashboard').click()
        await navLogs.click()
        const reducedMotion = await currentContentMotion()
        expect(reducedMotion).toMatchObject({ animationName: 'none', opacity: '1', transform: 'none' })

        await window.locator('html').evaluate(element => {
          element.removeAttribute('data-motion-level')
          element.setAttribute('data-a11y-reduced-motion', 'true')
        })
        await window.getByTestId('nav-dashboard').click()
        await navLogs.click()
        expect(await currentContentMotion()).toMatchObject({ animationName: 'none', opacity: '1', transform: 'none' })

        await window.locator('html').evaluate(element => element.removeAttribute('data-a11y-reduced-motion'))
        await window.emulateMedia({ reducedMotion: 'reduce' })
        await window.getByTestId('nav-dashboard').click()
        await navLogs.click()
        expect(await currentContentMotion()).toMatchObject({ animationName: 'none', opacity: '1', transform: 'none' })
        await window.emulateMedia({ reducedMotion: 'no-preference' })
        await window.getByTestId('nav-dashboard').click()
        await navLogs.click()
        await currentContentMotion()

        await window.bringToFront()
        const frameSample = await window.evaluate(async () => {
          const wait = (duration: number) => new Promise(resolve => setTimeout(resolve, duration))
          const selectionState = (buttonTestId: string, layerTestId: string) => {
            const button = document.querySelector<HTMLElement>(`[data-testid="${buttonTestId}"]`)
            return {
              ariaPressed: button?.getAttribute('aria-pressed') ?? null,
              layerPresent: document.querySelector(`[data-testid="${layerTestId}"][data-active="true"]`) !== null
            }
          }
          const switchTo = async (buttonTestId: string, layerTestId: string) => {
            const button = document.querySelector<HTMLElement>(`[data-testid="${buttonTestId}"]`)
            if (!button) throw new Error(`main content tab unavailable: ${buttonTestId}`)
            button.click()
            await wait(120)
            const state = selectionState(buttonTestId, layerTestId)
            return { ...state, active: state.ariaPressed === 'true' && state.layerPresent }
          }
          const selectionFailures: Array<{
            ariaPressed: string | null
            index: number
            layerPresent: boolean
            layerTestId: string
            phase: 'measure' | 'warmup'
          }> = []
          let selectionValid = true
          for (let index = 0; index < 3; index += 1) {
            const toDashboard = index % 2 === 0
            const layerTestId = toDashboard ? 'main-view-dashboard-layer' : 'main-view-logs-layer'
            const state = await switchTo(toDashboard ? 'nav-dashboard' : 'nav-logs', layerTestId)
            if (!state.active) {
              selectionValid = false
              selectionFailures.push({
                ariaPressed: state.ariaPressed,
                index,
                layerPresent: state.layerPresent,
                layerTestId,
                phase: 'warmup'
              })
            }
          }

          const intervals: number[] = []
          const longTasks: number[] = []
          let sampleValid = document.visibilityState === 'visible' && document.hasFocus()
          const recordValidity = () => {
            if (document.visibilityState !== 'visible' || !document.hasFocus()) sampleValid = false
          }
          window.addEventListener('blur', recordValidity, true)
          document.addEventListener('visibilitychange', recordValidity)
          const supportedEntryTypes = PerformanceObserver.supportedEntryTypes ?? []
          const observer = supportedEntryTypes.includes('longtask')
            ? new PerformanceObserver(list => {
                for (const entry of list.getEntries()) longTasks.push(entry.duration)
              })
            : null
          observer?.observe({ entryTypes: ['longtask'] })
          let previous: number | null = null
          let collecting = true
          let raf = 0
          const collect = (timestamp: number) => {
            if (previous !== null) intervals.push(timestamp - previous)
            previous = timestamp
            if (collecting) raf = requestAnimationFrame(collect)
          }
          raf = requestAnimationFrame(collect)
          await wait(100)
          for (let index = 0; index < 10; index += 1) {
            const toLogs = index % 2 === 0
            const layerTestId = toLogs ? 'main-view-logs-layer' : 'main-view-dashboard-layer'
            const state = await switchTo(toLogs ? 'nav-logs' : 'nav-dashboard', layerTestId)
            if (!state.active) {
              selectionValid = false
              selectionFailures.push({
                ariaPressed: state.ariaPressed,
                index,
                layerPresent: state.layerPresent,
                layerTestId,
                phase: 'measure'
              })
            }
          }
          await wait(1000)
          collecting = false
          cancelAnimationFrame(raf)
          for (const entry of observer?.takeRecords() ?? []) longTasks.push(entry.duration)
          observer?.disconnect()
          window.removeEventListener('blur', recordValidity, true)
          document.removeEventListener('visibilitychange', recordValidity)
          return {
            focused: document.hasFocus(),
            intervals,
            longTaskSupported: observer !== null,
            longTasks,
            sampleValid: sampleValid && selectionValid,
            selectionFailures,
            selectionValid,
            visible: document.visibilityState === 'visible'
          }
        })
        const orderedIntervals = [...frameSample.intervals].sort((a, b) => a - b)
        const p95 = orderedIntervals[Math.ceil(orderedIntervals.length * 0.95) - 1]
        writeFileSync(test.info().outputPath('motion-frame-sample.json'), JSON.stringify({
          focused: frameSample.focused,
          intervals: frameSample.intervals,
          longTaskSupported: frameSample.longTaskSupported,
          longTasks: frameSample.longTasks,
          motionLevel: 'full',
          p95,
          sampleValid: frameSample.sampleValid,
          selectionFailures: frameSample.selectionFailures,
          selectionValid: frameSample.selectionValid,
          switcherId: 'app-main',
          themeId: 'swiss',
          viewport: { height: 900, width: 1440 },
          visible: frameSample.visible,
          zoom: 1
        }, null, 2), 'utf8')
        expect(frameSample.sampleValid).toBe(true)
        expect(frameSample.selectionValid).toBe(true)
        expect(frameSample.visible).toBe(true)
        expect(frameSample.focused).toBe(true)
        expect(frameSample.longTaskSupported).toBe(true)
        expect(frameSample.intervals.length).toBeGreaterThanOrEqual(120)
        expect(p95).toBeLessThanOrEqual(50)
        expect(Math.max(0, ...frameSample.longTasks)).toBeLessThanOrEqual(100)
      } catch (error) {
        testError = error
      }

      let cleanup: ElectronCleanupSummary | null = null
      let cleanupError: unknown = null
      try {
        cleanup = await closeElectronApp(electronApp, {
          rootProcessIdentity,
          verifyProcessTree: true
        })
      } catch (error) {
        cleanupError = error
      }

      let isolatedUserDataRemoved = false
      let userDataError: unknown = null
      if (cleanupError === null) {
        try {
          isolatedUserDataRemoved = await removeIsolatedUserData(userDataPath)
        } catch (error) {
          userDataError = error
        }
      }
      writeFileSync(test.info().outputPath('motion-cleanup.json'), JSON.stringify({
        isolatedUserDataRemoved,
        processTreeSource: cleanup?.processTreeSource ?? null,
        recordedProcessCount: cleanup?.recordedProcessCount ?? 0,
        remainingProcessCount: cleanup?.remainingProcessCount ?? null,
        rootGenerationVerified: cleanup?.rootGenerationVerified ?? false,
        rootProcessRecorded: cleanup?.rootProcessRecorded ?? false,
        taskCreatedPtyCount: 0,
        taskOwnedPortCount: 0
      }, null, 2), 'utf8')

      const failures: unknown[] = []
      if (testError !== null) failures.push(testError)
      if (cleanupError !== null) failures.push(cleanupError)
      if (userDataError !== null) failures.push(userDataError)
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) throw new AggregateError(failures, 'Motion E2E or its isolated cleanup failed')
    })
  })

  test.describe('监控 — AI 任务视图主题化', () => {
    test('AITaskView 渲染当前会话 stat-grid 且无 rounded-xl 残留', async () => {
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        const aiTaskView = window.getByTestId('ai-task-view')
        await openMonitorTab(window, 'ai-task', aiTaskView)

        // Overview row is one stable `.stat-grid` of five compact StatCards.
        const statGrid = aiTaskView.getByTestId('ai-task-current-overview')
        await expect(statGrid).toBeVisible({ timeout: 15_000 })
        const display = await statGrid.evaluate((el) => getComputedStyle(el).display)
        expect(display).toBe('grid')

        // The current-inventory overview renders the five release metrics:
        // all sessions, working, idle/waiting, process-tree CPU and memory.
        await expect.poll(async () => statGrid.locator(':scope > *').count(), {
          message: '等待 AITaskView stat-grid 概览渲染五张 StatCard',
          timeout: 10_000
        }).toBe(5)

        // The process-tree memory metric has a stable semantic icon token.
        await expect(statGrid.locator('[data-icon-token="lucide:MemoryStick"]').first()).toBeVisible({ timeout: 10_000 })

        await statGrid.evaluate(element => {
          element.setAttribute('data-e2e-responsive-identity', 'ai-overview-stable-node')
        })
        const readResponsiveMetrics = () => statGrid.evaluate(element => {
          let container: Element | null = element.parentElement
          while (container) {
            const names = getComputedStyle(container).getPropertyValue('container-name').split(/\s+/)
            if (names.includes('monitor')) break
            container = container.parentElement
          }
          if (!(container instanceof HTMLElement)) return null
          const containerWidth = container.getBoundingClientRect().width
          const viewportWidth = window.innerWidth
          const containerRect = container.getBoundingClientRect()
          const gridRect = element.getBoundingClientRect()
          const cardRects = [...element.children].map(child => child.getBoundingClientRect())
          const columnCount = getComputedStyle(element).gridTemplateColumns.split(/\s+/).filter(Boolean).length
          const expectedColumns = containerWidth < 500 ? 1 : containerWidth < 640 ? 2 : containerWidth < 960 ? 3 : 5
          return {
            cardCount: cardRects.length,
            childrenWithinGrid: cardRects.every(rect => (
              rect.left >= gridRect.left - 1
              && rect.right <= gridRect.right + 1
              && rect.top >= gridRect.top - 1
              && rect.bottom <= gridRect.bottom + 1
            )),
            columnCount,
            columnCountMatches: columnCount === expectedColumns,
            containerWidth,
            expectedColumns,
            fitsGrid: element.scrollWidth <= element.clientWidth + 1,
            gridWithinContainer: gridRect.left >= containerRect.left - 1 && gridRect.right <= containerRect.right + 1,
            viewportWidth,
            identity: element.getAttribute('data-e2e-responsive-identity')
          }
        })

        const widthMatrix: Array<NonNullable<Awaited<ReturnType<typeof readResponsiveMetrics>>>> = []
        for (const width of [1800, 1240, 960, 720]) {
          await resizeMainWindow(electronApp, width, 900, window)
          await expect.poll(readResponsiveMetrics, {
            message: `AI overview should settle without overflow at BrowserWindow width ${width}`,
            timeout: 15_000
          }).toEqual(expect.objectContaining({
            cardCount: 5,
            childrenWithinGrid: true,
            columnCountMatches: true,
            fitsGrid: true,
            gridWithinContainer: true,
            viewportWidth: width,
            identity: 'ai-overview-stable-node'
          }))
          const metrics = await readResponsiveMetrics()
          expect(metrics).not.toBeNull()
          widthMatrix.push(metrics!)
        }
        expect(widthMatrix.map(item => item.viewportWidth)).toEqual([1800, 1240, 960, 720])
        for (let index = 1; index < widthMatrix.length; index += 1) {
          expect(widthMatrix[index - 1].containerWidth).toBeGreaterThan(widthMatrix[index].containerWidth)
        }
        // The 104px application rail leaves real monitor widths of 1696/1136/856/616px,
        // so the mandatory BrowserWindow matrix must cross the 960px and 640px container breakpoints.
        expect(widthMatrix.map(item => item.columnCount)).toEqual([5, 5, 3, 2])

        // No legacy rounded-xl utility残留 anywhere inside the themed view.
        await expect(aiTaskView.locator('[class*="rounded-xl"]')).toHaveCount(0)
      } finally {
        await closeElectronApp(electronApp)
      }
    })
  })

  test.describe('独立窗 / 悬浮窗', () => {
    test('drawer 独立窗渲染真实内容 (header 副标题 / footer / max-w-3xl / inset surface)', async () => {
      test.setTimeout(90_000)
      const { electronApp, window } = await launchApp()
      let popout: OpenedPanelPopout | null = null
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        popout = await openPanelPopout(electronApp, window, 'drawer', 'contentId:notifications.top')
        const { popoutPage } = popout
        const root = popoutPage.locator('[data-r8c-panel-popout="drawer"]')
        await expect(root).toBeVisible({ timeout: 15_000 })

        // Drawer popout view root (rendered inside the panel popout shell).
        const drawerRoot = popoutPage.locator('[data-r8c-drawer-popout="notifications.top"]')
        await expect(drawerRoot).toBeVisible({ timeout: 15_000 })

        // Header carries the localized「独立窗口」eyebrow subtitle.
        const header = drawerRoot.locator('header').first()
        await expect(header).toBeVisible({ timeout: 10_000 })
        await expect(header.getByText('独立窗口', { exact: true }).first()).toBeVisible({ timeout: 10_000 })

        // A footer status bar exists.
        await expect(drawerRoot.locator('footer').first()).toBeVisible({ timeout: 10_000 })

        // Body centering container uses max-w-3xl (48rem) with auto side margins.
        const body = drawerRoot.locator('.max-w-3xl').first()
        await expect(body).toBeVisible({ timeout: 10_000 })
        const bodyBox = await body.evaluate((el) => {
          const style = getComputedStyle(el)
          return { maxWidth: style.maxWidth, marginLeft: style.marginLeft, marginRight: style.marginRight }
        })
        // getComputedStyle resolves rem to px: max-w-3xl (48rem) === 768px.
        expect(bodyBox.maxWidth).toBe('768px')

        // The outer inset remains transparent so the branded rounded shell can
        // cast a clean shadow; its direct child owns the real surface-900 panel.
        const shellSurface = await popoutPage.evaluate(() => {
          const probe = document.createElement('div')
          probe.className = 'bg-surface-900'
          document.body.appendChild(probe)
          const expected = getComputedStyle(probe).backgroundColor
          probe.remove()
          const shell = document.querySelector('[data-r8c-panel-popout="drawer"]')
          const panel = shell?.firstElementChild
          return {
            expected,
            outer: shell ? getComputedStyle(shell).backgroundColor : null,
            inner: panel ? getComputedStyle(panel).backgroundColor : null
          }
        })
        expect(shellSurface.outer).toBe('rgba(0, 0, 0, 0)')
        expect(shellSurface.inner).toBe(shellSurface.expected)
      } finally {
        await closePanelPopout(window, popout)
        await closeElectronApp(electronApp)
      }
    })

    test('port 本地主窗口悬浮请求已退役且不会创建卡片', async () => {
      test.setTimeout(90_000)
      const { electronApp, window } = await launchApp()
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        const synthetic = { port: 50515, pid: 999001 }
        const rejection = await window.evaluate(async ({ port, pid }) => {
          try {
            await window.devhub.r8.port.openPopout({
              port,
              pid,
              trigger: 'api',
              mode: 'floating',
              hintPosition: { x: 120, y: 120 }
            })
            return null
          } catch (error) {
            return error instanceof Error ? error.message : String(error)
          }
        }, synthetic)

        expect(rejection).toContain('E_FEATURE_RETIRED:local floating popouts')
        await expect(window.locator('[data-testid^="port-popout-card-"]')).toHaveCount(0)
      } finally {
        await closeElectronApp(electronApp)
      }
    })

    test('15 类独立窗口逐项真实打开关闭且 dock / focus 不丢失内容', async () => {
      test.setTimeout(300_000)
      const expectedSurfaces = [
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
        'port',
        'monitor'
      ] as const
      const { electronApp, window } = await launchApp()
      const livePopoutPageCount = () => electronApp.windows().filter(page => (
        !page.isClosed() && page.url().includes('r8Popout=')
      )).length
      const visited: string[] = []
      let panelPopout: OpenedPanelPopout | null = null
      let legacyPopout: { page: Page; windowId: string } | null = null
      let managedSessionId: string | null = null

      try {
        await resizeMainWindow(electronApp, 1440, 900, window)

        // Dock/focus remains an in-place detail presentation and must retain the
        // exact DOM node without reintroducing a local floating layer.
        const topologyView = window.getByTestId('full-screen-topology-view')
        await openMonitorTab(window, 'topology', topologyView)
        const topologySurface = window.getByTestId('topology-focus-layer')
        await expect(topologySurface).toHaveAttribute('data-detail-presentation', 'docked')
        await topologyView.evaluate(element => {
          element.dataset.e2eZeroLossIdentity = 'topology-stable-node'
        })

        await window.getByTestId('topology-focus-button').click()
        await expect(topologySurface).toHaveAttribute('data-detail-presentation', 'focus')
        await expect(topologyView).toHaveAttribute('data-e2e-zero-loss-identity', 'topology-stable-node')

        await window.keyboard.press('Escape')
        await expect(topologySurface).toHaveAttribute('data-detail-presentation', 'docked')
        await expect(topologyView).toHaveAttribute('data-e2e-zero-loss-identity', 'topology-stable-node')
        expect(livePopoutPageCount()).toBe(0)

        type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>
        type WindowTarget = Extract<PopoutTarget, { kind: 'window' }>
        type PortTarget = Extract<PopoutTarget, { kind: 'port' }>
        let liveTargets: {
          process: ProcessTarget
          window: WindowTarget
          port: PortTarget
        } | null = null

        await expect.poll(async () => {
          liveTargets = await window.evaluate(async () => {
            await window.devhub.systemProcess.setMode('all')
            const [processResult, windowResult, ports] = await Promise.all([
              window.devhub.systemProcess.scan(),
              window.devhub.windowManager.scan(true),
              window.devhub.port.scan()
            ])
            if (!processResult.success || !windowResult.success) return null

            const exactProcesses = (processResult.data ?? []).flatMap(processInfo => (
              Number.isSafeInteger(processInfo.startTimeReal) && (processInfo.startTimeReal ?? 0) > 0
                ? [{ pid: processInfo.pid, processStartedAt: processInfo.startTimeReal as number }]
                : []
            ))
            const processStartedAtByPid = new Map(exactProcesses.map(processInfo => [
              processInfo.pid,
              processInfo.processStartedAt
            ]))
            const processInfo = exactProcesses[0]
            const windowInfo = (windowResult.data ?? []).find(candidate => (
              candidate.hwnd > 0 && processStartedAtByPid.has(candidate.pid)
            ))
            const portInfo = ports.find(candidate => (
              candidate.port > 0
              && candidate.localAddress.length > 0
              && (candidate.pid <= 0 || processStartedAtByPid.has(candidate.pid))
            ))
            if (!processInfo || !windowInfo || !portInfo) return null

            const windowOwnerStartedAt = processStartedAtByPid.get(windowInfo.pid)
            if (!windowOwnerStartedAt) return null
            const portOwnerStartedAt = processStartedAtByPid.get(portInfo.pid)
            return {
              process: {
                kind: 'process' as const,
                pid: processInfo.pid,
                processStartedAt: processInfo.processStartedAt
              },
              window: {
                kind: 'window' as const,
                hwnd: windowInfo.hwnd,
                ownerPid: windowInfo.pid,
                ownerProcessStartedAt: windowOwnerStartedAt
              },
              port: {
                kind: 'port' as const,
                protocol: portInfo.protocol,
                localAddress: portInfo.localAddress,
                port: portInfo.port,
                owner: portInfo.pid > 0 && portOwnerStartedAt
                  ? {
                      kind: 'process' as const,
                      pid: portInfo.pid,
                      processStartedAt: portOwnerStartedAt
                    }
                  : { kind: 'ownerless' as const }
              }
            }
          })
          return liveTargets
        }, {
          message: '等待进程、窗口和端口扫描器提供同一轮真实强身份',
          timeout: 45_000,
          intervals: [1_000, 2_000, 3_000]
        }).not.toBeNull()
        if (!liveTargets) throw new Error('real process/window/port identities unavailable')

        const managed = await window.evaluate(async cwd => {
          const capabilities = await window.devhub.r8.terminal.managed.capabilities()
          if (!capabilities.available) return { ok: false, error: capabilities.reason ?? 'node-pty unavailable' }
          return window.devhub.r8.terminal.managed.create({
            cwd,
            title: 'DevHub E2E managed Codex',
            toolType: 'codex',
            shell: 'default',
            cols: 100,
            rows: 30,
            confirmedBy: 'e2e-zero-loss-matrix'
          })
        }, process.cwd())
        expect(managed.ok, managed.error).toBe(true)
        expect(managed.session).toBeDefined()
        managedSessionId = managed.session?.id ?? null
        if (!managedSessionId) throw new Error('managed terminal session id unavailable')

        type AiTaskTarget = Extract<PopoutTarget, { kind: 'ai-task' }>
        let aiTaskTarget: AiTaskTarget | null = null
        await expect.poll(async () => {
          aiTaskTarget = await window.evaluate(async sessionId => {
            const tasks = await window.devhub.aiTask.scan()
            const task = tasks.find(candidate => (
              candidate.identitySource === 'managed-terminal'
              && candidate.managedSessionId === sessionId
            ))
            if (!task || !Number.isSafeInteger(task.startTime) || task.startTime <= 0) return null
            return {
              kind: 'ai-task' as const,
              taskId: task.id,
              taskStartedAt: task.startTime,
              managedSessionId: sessionId
            }
          }, managedSessionId)
          return aiTaskTarget
        }, {
          message: '等待真实 managed terminal 与 AI 任务强身份完成联动',
          timeout: 45_000,
          intervals: [1_000, 2_000, 3_000]
        }).not.toBeNull()
        if (!aiTaskTarget) throw new Error('managed AI task identity unavailable')

        const panelCases: Array<{
          surface: PanelPopoutSurface
          target?: string
          targetIdentity: PopoutTarget
        }> = [
          { surface: 'process', targetIdentity: { kind: 'singleton', surface: 'process' } },
          { surface: 'window', targetIdentity: { kind: 'singleton', surface: 'window' } },
          { surface: 'port-full', targetIdentity: { kind: 'singleton', surface: 'port-full' } },
          { surface: 'dashboard', targetIdentity: { kind: 'singleton', surface: 'dashboard' } },
          { surface: 'topology', targetIdentity: { kind: 'singleton', surface: 'topology' } },
          { surface: 'r8-ops', targetIdentity: { kind: 'singleton', surface: 'r8-ops' } },
          {
            surface: 'process-detail',
            target: `pid:${liveTargets.process.pid}`,
            targetIdentity: liveTargets.process
          },
          {
            surface: 'window-detail',
            target: `hwnd:${liveTargets.window.hwnd}`,
            targetIdentity: liveTargets.window
          },
          {
            surface: 'port-detail',
            target: `port:${liveTargets.port.port}`,
            targetIdentity: liveTargets.port
          },
          {
            surface: 'ai-task-detail',
            target: `taskId:${aiTaskTarget.taskId}#startedAt=${aiTaskTarget.taskStartedAt}`,
            targetIdentity: aiTaskTarget
          },
          {
            surface: 'dashboard-widget',
            target: 'widgetId:widget-process-summary',
            targetIdentity: {
              kind: 'dashboard-widget',
              instanceId: 'widget-process-summary',
              widgetId: 'process-summary'
            }
          },
          { surface: 'monitor-full', targetIdentity: { kind: 'singleton', surface: 'monitor-full' } },
          {
            surface: 'drawer',
            target: 'contentId:notifications.top',
            targetIdentity: { kind: 'drawer', contentId: 'notifications.top' }
          }
        ]
        expect(new Set(panelCases.map(item => item.surface)).size).toBe(13)

        for (const matrixCase of panelCases) {
          panelPopout = await openPanelPopout(
            electronApp,
            window,
            matrixCase.surface,
            matrixCase.target,
            matrixCase.targetIdentity
          )
          const root = panelPopout.popoutPage.locator(`[data-r8c-panel-popout="${matrixCase.surface}"]`)
          await expect(root).toBeVisible({ timeout: 15_000 })
          await expect(panelPopout.popoutPage.getByTestId('panel-popout-titlebar')).toBeVisible({ timeout: 15_000 })
          await expect.poll(async () => root.evaluate(element => element.childElementCount), {
            message: `${matrixCase.surface} must render real React content`,
            timeout: 15_000
          }).toBeGreaterThan(0)
          const nativeWindow = await electronApp.browserWindow(panelPopout.popoutPage)
          await expect.poll(() => nativeWindow.evaluate(browserWindow => browserWindow.isVisible()), {
            message: `${matrixCase.surface} BrowserWindow must be visible`,
            timeout: 10_000
          }).toBe(true)
          expect(livePopoutPageCount()).toBe(1)
          visited.push(matrixCase.surface)

          const closedWindowId = panelPopout.windowId
          await closePanelPopoutFromTitlebar(panelPopout, matrixCase.surface)
          panelPopout = null
          await expect.poll(livePopoutPageCount, {
            message: `${matrixCase.surface} must release its renderer after titlebar close`,
            timeout: 20_000
          }).toBe(0)
          await expect.poll(() => window.evaluate(async windowId => {
            const record = (await window.devhub.r8.panel.listPopouts())
              .find(popout => popout.windowId === windowId)
            return record === undefined || record.bridgeState === 'closed'
          }, closedWindowId), {
            message: `${matrixCase.surface} popout registry record must no longer be live`,
            timeout: 20_000
          }).toBe(true)
          await expect(window.locator('.responsive-app-shell')).toBeVisible()
        }

        const openLegacyPopout = async (request: Record<string, unknown>, surface: 'port' | 'monitor') => {
          const pagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
          const created = await window.evaluate(async popoutRequest => (
            window.devhub.r8.popout.create(popoutRequest)
          ), request)
          const page = await pagePromise
          await page.waitForLoadState('domcontentloaded')
          expect(created.surface).toBe(surface)
          legacyPopout = { page, windowId: created.windowId }
          return legacyPopout
        }

        const legacyPortTargetId = liveTargets.port.owner.kind === 'process'
          ? `port:${liveTargets.port.port}:pid:${liveTargets.port.owner.pid}`
          : `port:${liveTargets.port.port}`
        let openedLegacy = await openLegacyPopout({
          surface: 'port',
          targetId: legacyPortTargetId,
          target: liveTargets.port,
          mode: 'browserwindow',
          route: '/monitor',
          title: 'DevHub zero-loss port matrix'
        }, 'port')
        await expect(openedLegacy.page.getByTestId('port-popout-shell')).toBeVisible({ timeout: 15_000 })
        await expect(openedLegacy.page.getByTestId('port-popout-port')).toContainText(String(liveTargets.port.port))
        visited.push('port')
        let closeObserved = openedLegacy.page.waitForEvent('close', { timeout: 20_000 })
        await window.evaluate(async windowId => window.devhub.r8.popout.close(windowId), openedLegacy.windowId)
        await closeObserved
        legacyPopout = null

        openedLegacy = await openLegacyPopout({
          surface: 'monitor',
          targetId: 'codex',
          target: { kind: 'monitor-tool', tool: 'codex' },
          mode: 'browserwindow',
          route: '/monitor',
          title: 'DevHub zero-loss monitor matrix'
        }, 'monitor')
        await expect(openedLegacy.page.locator('[data-r8c-monitor-popout="true"][data-target="codex"]')).toBeVisible({ timeout: 15_000 })
        visited.push('monitor')
        closeObserved = openedLegacy.page.waitForEvent('close', { timeout: 20_000 })
        await window.evaluate(async windowId => window.devhub.r8.popout.close(windowId), openedLegacy.windowId)
        await closeObserved
        legacyPopout = null

        await expect.poll(livePopoutPageCount, {
          message: 'legacy port and monitor popouts must release their renderers',
          timeout: 20_000
        }).toBe(0)
        expect([...visited].sort()).toEqual([...expectedSurfaces].sort())
      } finally {
        if (panelPopout) await closePanelPopout(window, panelPopout)
        if (legacyPopout) {
          await window.evaluate(async windowId => window.devhub.r8.popout.close(windowId), legacyPopout.windowId)
            .catch(() => undefined)
          if (!legacyPopout.page.isClosed()) await legacyPopout.page.close().catch(() => undefined)
        }
        if (managedSessionId) {
          await window.evaluate(async sessionId => window.devhub.r8.terminal.managed.close({
            sessionId,
            confirmedBy: 'e2e-zero-loss-cleanup'
          }), managedSessionId).catch(() => undefined)
        }
        await closeElectronApp(electronApp)
      }
    })
  })

  test.describe('无障碍', () => {
    test('主窗与 popout 窗的 axe critical 违规为零', async () => {
      test.setTimeout(120_000)
      const { electronApp, window } = await launchApp()
      let popout: OpenedPanelPopout | null = null
      try {
        await resizeMainWindow(electronApp, 1440, 900, window)
        await expect(window.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })

        const mainSummary = await scanCriticalAxeViolations(window, 'visual-polish-main-shell')
        expect(mainSummary.criticalViolations, JSON.stringify(mainSummary.criticalViolations, null, 2)).toEqual([])

        popout = await openPanelPopout(electronApp, window, 'drawer', 'contentId:notifications.top')
        const popoutSummary = await scanCriticalAxeViolations(popout.popoutPage, 'visual-polish-drawer-popout')
        expect(popoutSummary.criticalViolations, JSON.stringify(popoutSummary.criticalViolations, null, 2)).toEqual([])
      } finally {
        await closePanelPopout(window, popout)
        await closeElectronApp(electronApp)
      }
    })
  })
})
