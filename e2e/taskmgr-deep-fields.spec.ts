import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

// source: 0602/02-spec §8 (ASSERT_TASKMGR_DEEP_FIELDS + ASSERT_TASKMGR_ALL_PROCESS) — REAL Playwright
// E2E for F2 "system monitor as Task Manager replacement". Drives the REAL renderer + REAL data-testids
// verified to exist (src/renderer/components/monitor/ProcessView.tsx col-header-* +
// ProcessScanModeToggle.tsx toggle-all-processes + process-list-scroll) and the REAL IPC bridge
// (window.devhub.systemProcess.setMode / r8.integrations.setFlag). No stubbed selectors, no fabricated
// process data (R7-NO-MOCK): the list is the REAL system scan.
//
// Assertions:
//  1. The all-processes toggle (toggle-all-processes) switches scan mode dev<->all via the real
//     process:set-mode IPC; data-mode flips to "all" and the real process count grows (>= the dev count).
//  2. The deep-field column headers (col-header-threads .. col-header-gpu) exist and are clickable to
//     sort: clicking sets the real data-sort attribute (asc|desc).
//  3. An unavailable disk/net/gpu cell renders "不可用" and NEVER a fabricated "0" (best-effort honesty).
//     This is asserted via the system-metrics header cards (sys-metric-disk/net/gpu) which use the same
//     UNAVAILABLE convention as the row cells; an unavailable card is data-unavailable="true" and shows
//     "不可用" rather than "0".
//
// The list view is the default process view, so the deep-field columns render without extra navigation.
// Additive only; no existing spec/doc is weakened.

const APP_MAIN = 'out/main/index.js'
const SCREENSHOT_DIR = 'e2e/screenshots'

interface LaunchResult {
  electronApp: ElectronApplication
  window: Page
}

async function launchApp(): Promise<LaunchResult> {
  if (!existsSync(APP_MAIN)) {
    throw new Error(`Missing ${APP_MAIN}. Run pnpm -C devhub build before Electron E2E.`)
  }
  const electronApp = await electron.launch({ args: [APP_MAIN] })
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const mainWindow = electronApp.windows().find((page) =>
      page.url().includes('/out/renderer/index.html')
      || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
    )
    if (mainWindow) {
      await mainWindow.waitForLoadState('domcontentloaded')
      return { electronApp, window: mainWindow }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await closeElectronApp(electronApp)
  throw new Error('Timed out while waiting for DevHub main window')
}

async function closeElectronApp(electronApp: ElectronApplication): Promise<void> {
  const closePromise = new Promise<void>((resolve) => {
    electronApp.once('close', () => resolve())
  })
  const waitForClose = async (timeoutMs: number): Promise<boolean> => {
    const timeoutPromise = new Promise<false>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs)
      timer.unref?.()
    })
    return Promise.race([closePromise.then(() => true), timeoutPromise])
  }
  try {
    await electronApp.evaluate(({ app }) => { app.quit() })
  } catch {
    // Already closing.
  }
  if (await waitForClose(8_000)) return
  const electronProcess = electronApp.process()
  if (electronProcess.exitCode !== null || electronProcess.signalCode !== null) return
  const processExitPromise = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 8_000)
    timer.unref?.()
    electronProcess.once('exit', () => { clearTimeout(timer); resolve(true) })
  })
  if (electronProcess.pid && process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(electronProcess.pid), '/T', '/F'], {
        stdio: 'ignore', timeout: 5_000, windowsHide: true
      })
    } catch {
      try { electronProcess.kill() } catch { /* already gone */ }
    }
  } else {
    try { electronProcess.kill() } catch { /* already gone */ }
  }
  if (await Promise.race([waitForClose(8_000), processExitPromise])) return
  throw new Error('Timed out while closing Electron app process')
}

test('ASSERT_TASKMGR_DEEP_FIELDS + ALL_PROCESS: toggle all-processes, sortable deep-field columns, honest 不可用', async () => {
  test.setTimeout(120_000)
  let electronApp: ElectronApplication | null = null
  try {
    const launched = await launchApp()
    electronApp = launched.electronApp
    const { window } = launched

    // Force the REAL list view BEFORE the Monitor (and ProcessView) mounts. ProcessView seeds its viewMode
    // from localStorage('devhub:process-view-mode') in a useState initializer (default 'list'), but a prior
    // session may have persisted 'treemap'/'card'/etc.; some of those modes can throw on first render with a
    // stale scan and trip the view's ErrorBoundary before any post-mount event could switch modes. Setting
    // the persisted key up front (before navigation) guarantees the list view renders from the first paint,
    // which keeps the spec idempotent regardless of any leftover view-mode state.
    await window.evaluate(() => {
      try { window.localStorage.setItem('devhub:process-view-mode', 'list') } catch { /* storage unavailable */ }
    })

    // Enable the F2 flags through the real flag IPC (allProcessMode + perProcDiskNetGpu are OFF by
    // default; trueSystemMetrics + deepRowFields are ON but we set them explicitly for idempotence).
    await window.evaluate(async () => {
      const integrations = window.devhub?.r8?.integrations
      if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
      await integrations.setFlag('R9.F2.allProcessMode', true, 'taskmgr-e2e')
      await integrations.setFlag('R9.F2.trueSystemMetrics', true, 'taskmgr-e2e')
      await integrations.setFlag('R9.F2.deepRowFields', true, 'taskmgr-e2e')
    })

    // Navigate to the Monitor process view (default sub-tab) and select the process tab explicitly. Also
    // (re)dispatch the view-mode event as a belt-and-braces switch in case the panel was already mounted.
    await window.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:open-monitor')))
    const processTab = window.getByTestId('monitor-tab-process')
    await processTab.waitFor({ state: 'visible', timeout: 20_000 })
    await processTab.click()
    await window.evaluate(() => {
      window.dispatchEvent(new CustomEvent('devhub:process-view-mode', { detail: { mode: 'list' } }))
    })
    await window.getByTestId('process-list-scroll').waitFor({ state: 'visible', timeout: 20_000 })

    // ASSERT 2: deep-field column headers exist and are sortable. col-header-threads..col-header-gpu
    // (verified testids). Clicking sets the real data-sort attribute.
    const deepHeaders = [
      'col-header-threads',
      'col-header-handles',
      'col-header-priority',
      'col-header-user',
      'col-header-starttimereal',
      'col-header-disk',
      'col-header-network',
      'col-header-gpu'
    ]
    for (const id of deepHeaders) {
      await expect(window.getByTestId(id), `deep-field header ${id} must exist`).toBeVisible()
    }
    const threadsHeader = window.getByTestId('col-header-threads')
    await threadsHeader.click()
    await expect(threadsHeader).toHaveAttribute('data-sort', /asc|desc/)
    await threadsHeader.click()
    await expect(threadsHeader).toHaveAttribute('data-sort', /asc|desc/)

    await window.screenshot({ path: `${SCREENSHOT_DIR}/taskmgr-deep-fields.png` })

    // ASSERT 1: all-process mode. Read the dev-mode row count, flip the toggle, assert data-mode="all"
    // and the real count grows (>= dev count; system-wide scans dwarf the dev set).
    const toggle = window.getByTestId('toggle-all-processes')
    await expect(toggle).toBeVisible()
    await expect(toggle).toHaveAttribute('data-mode', 'dev')

    // Count the real process rows currently rendered in dev mode (parameterized testid process-row-<pid>).
    const devCount = await window.locator('[data-testid^="process-row-"]').count()

    await toggle.click()
    // The toggle is rejected if the flag is OFF; we enabled it above, so it must switch to 'all'.
    await expect(toggle).toHaveAttribute('data-mode', 'all', { timeout: 15_000 })
    // A real scan-mode rejection would surface scan-mode-rejection; assert it did NOT (flag is ON).
    await expect(window.getByTestId('scan-mode-rejection')).toHaveCount(0)

    // The all-process scan should list at least as many rows as dev mode once the next scan lands.
    await expect.poll(async () => window.locator('[data-testid^="process-row-"]').count(), {
      message: 'wait for all-process scan to list >= the dev-filtered count',
      timeout: 30_000,
      intervals: [500, 1000, 2000]
    }).toBeGreaterThanOrEqual(devCount)

    await window.screenshot({ path: `${SCREENSHOT_DIR}/taskmgr-all-process.png` })

    // ASSERT 3: honest "不可用" (never a fabricated 0) for best-effort disk/net/gpu. The system-metrics
    // header uses the same UNAVAILABLE convention as the row cells. For each best-effort card, if it is
    // marked data-unavailable="true" its value text must be "不可用" and must NOT be "0" / "0%".
    const bestEffortCards = ['sys-metric-disk', 'sys-metric-net', 'sys-metric-gpu']
    let assertedUnavailable = false
    for (const id of bestEffortCards) {
      const card = window.getByTestId(id)
      if (await card.count() === 0) continue
      const unavailable = await card.getAttribute('data-unavailable')
      if (unavailable === 'true') {
        await expect(card).toContainText('不可用')
        const text = (await card.innerText()).trim()
        expect(text).not.toMatch(/^0%?$/m)
        assertedUnavailable = true
      }
    }
    if (!assertedUnavailable) {
      test.info().annotations.push({
        type: 'note',
        description: 'all best-effort metrics (disk/net/gpu) were available in this environment; the "不可用" honesty path was not triggered but the convention is exercised by unit tests + the row-cell UNAVAILABLE constant'
      })
    }
  } finally {
    if (electronApp) await closeElectronApp(electronApp)
  }
})
