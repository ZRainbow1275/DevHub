import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

// source: 0602/05-spec §8 (ASSERT_TAB_PERSIST_RELAUNCH / ASSERT_DANGER_DOUBLE_GATE) — REAL Playwright
// E2E for F4 Tab persistence. Drives the REAL DevHub renderer + REAL data-testids (verified to exist in
// src/renderer/components/monitor/tabs/TabsView.tsx + MonitorPanel.tsx) and the REAL IPC bridge
// (window.devhub.r8.tab.* / r8.integrations.setFlag) — no stubbed selectors, no fabricated data
// (R7-NO-MOCK). Flow: enable feature flags -> upsert real TabSessions through the real store -> open the
// unified AI workspace 'worksets' section -> batch relaunch -> confirm-modal estimate -> confirm ->
// progress reaches N/N. Also asserts the danger badge announces "已锁定·将降级为普通模式" when L1 is
// locked. Additive only; no existing spec/doc is weakened.

const APP_MAIN = 'out/main/index.js'
const SCREENSHOT_DIR = 'e2e/screenshots'
const VISIBLE_TERMINAL_CONSENT_ENV = 'DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH'
const DEVHUB_LAUNCH_MARKER = 'DEVHUB_LAUNCH_ID='

type TabLaunchProbeHost = Window & {
  __DEVHUB_E2E_TAB_LAUNCH_PIDS__?: number[]
  __DEVHUB_E2E_TAB_LAUNCH_UNSUBSCRIBE__?: () => void
}

interface LaunchResult {
  electronApp: ElectronApplication
  window: Page
}

// Matches the launch pattern in e2e/process-batch.spec.ts / e2e/watchdog-subprocess.spec.ts.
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
    // The main process may already be closing; fall back to process cleanup below.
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
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true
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

function stopOwnedTerminalProcessTrees(pids: readonly number[]): void {
  for (const pid of [...new Set(pids)]) {
    if (!Number.isInteger(pid) || pid <= 0) continue
    if (process.platform !== 'win32') {
      try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
      continue
    }

    const probeScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue`,
      'if ($null -eq $p) { exit 3 }',
      '[Console]::Write($p.CommandLine)'
    ].join('; ')
    let commandLine = ''
    try {
      commandLine = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probeScript], {
        encoding: 'utf8',
        timeout: 5_000,
        windowsHide: true
      })
    } catch (error) {
      if ((error as { status?: number }).status === 3) continue
      throw error
    }
    if (!commandLine.includes(DEVHUB_LAUNCH_MARKER)) {
      // The launched shell may have exited and Windows may already have reused the PID. Never touch a
      // process whose current command line no longer proves ownership by this DevHub launch.
      continue
    }
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5_000,
        windowsHide: true
      })
    } catch {
      // It may have exited after the ownership probe; an exact-PID cleanup is idempotent.
    }
  }
}

// Enable the feature flags this spec exercises through the REAL flag IPC. tabPersistence is ON by default
// but we set it explicitly for idempotence; danger must be turned ON so a tab CAN carry a danger flag and
// the locked-downgrade badge is exercised (R9.F3.danger default OFF).
async function enableFlags(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const integrations = window.devhub?.r8?.integrations
    if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
    await integrations.setFlag('R9.F4.tabPersistence', true, 'tab-persistence-e2e')
    await integrations.setFlag('R9.F3.profiles', true, 'tab-persistence-e2e')
    await integrations.setFlag('R9.F3.danger', true, 'tab-persistence-e2e')
  })
}

// Remove any TabSessions left from a previous run so the spec is idempotent (it asserts an exact N).
async function clearSessions(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const tab = window.devhub?.r8?.tab
    if (!tab) throw new Error('tab bridge missing')
    const existing = await tab.list()
    for (const session of existing) await tab.delete(session.id)
  })
}

// Persist two real TabSessions through the real store. One carries a danger flag (claude
// skipPermissions) so the danger badge + estimate dangerCount are exercised. cwd uses the test
// runner's actual project directory (never a fabricated path — R7-NO-MOCK).
async function seedTwoSessions(page: Page): Promise<void> {
  const cwd = process.cwd()
  await page.evaluate(async (realCwd) => {
    const tab = window.devhub?.r8?.tab
    if (!tab) throw new Error('tab bridge missing')
    const now = Date.now()
    // tab:upsert parses the full tabSessionSchema, so a valid record needs id/stableKey/createdAt/
    // updatedAt. These are real (uuid + epoch) values, not fabricated detection data.
    const base = (overrides: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      label: 'e2e-tab',
      toolType: 'claude-code',
      cwd: realCwd,
      terminalKind: 'conhost',
      dangerFlags: { skipPermissions: false, yolo: false, fullAccess: false },
      envSnapshot: {},
      extraArgs: [],
      status: 'saved',
      sortIndex: 0,
      stableKey: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
      ...overrides
    })
    await tab.upsert(base({ label: 'e2e-claude-danger', toolType: 'claude-code', dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false }, sortIndex: 0 }))
    await tab.upsert(base({ label: 'e2e-codex-plain', toolType: 'codex', sortIndex: 1 }))
  }, cwd)
}

async function openWorksets(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('devhub:open-monitor'))
  })
  await expect(page.getByTestId('monitor-panel')).toBeVisible({ timeout: 20_000 })
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'tabs' } }))
  })
  await expect(page.getByTestId('monitor-tab-ai')).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('ai-workspace-view')).toHaveAttribute('data-section', 'worksets')
  await expect(page.getByTestId('tabs-view')).toBeVisible({ timeout: 20_000 })
}

test('ASSERT_TAB_PERSIST_RELAUNCH: save tabs -> batch relaunch launches N/N without failures', async () => {
  test.skip(
    process.env[VISIBLE_TERMINAL_CONSENT_ENV] !== '1',
    `requires explicit visible-terminal consent via ${VISIBLE_TERMINAL_CONSENT_ENV}=1`
  )
  test.setTimeout(120_000)
  let electronApp: ElectronApplication | null = null
  let testWindow: Page | null = null
  let launchedTerminalPids: number[] = []
  try {
    const launched = await launchApp()
    electronApp = launched.electronApp
    const { window } = launched
    testWindow = window

    await enableFlags(window)
    await clearSessions(window)
    await seedTwoSessions(window)

    // The legacy `tabs` navigation intent now maps into the unified AI workspace's worksets section.
    await openWorksets(window)

    // The Tabs panel hydrates from the real store; both seeded rows must appear.
    await expect.poll(async () => window.getByTestId('tab-session-row').count(), {
      message: 'wait for the two seeded TabSessions to hydrate into the Tabs panel',
      timeout: 15_000,
      intervals: [250, 500, 1000]
    }).toBe(2)

    // The danger session's badge: R9.F3.danger is ON but L1 is locked -> the badge announces the
    // downgrade text. data-l1-unlocked must be false (locked).
    const dangerBadge = window.getByTestId('tab-danger-badge').first()
    await expect(dangerBadge).toBeVisible()
    await expect(dangerBadge).toHaveAttribute('data-l1-unlocked', 'false')
    await expect(dangerBadge).toContainText('已锁定·将降级为普通模式')

    // Kick off the batch relaunch -> the confirm modal appears with the real estimate text.
    await window.getByTestId('tab-batch-relaunch').click()
    const estimate = window.getByTestId('relaunch-estimate')
    await expect(estimate).toBeVisible({ timeout: 10_000 })
    await expect(estimate).toContainText(/将处理\s*2\s*个终端/)
    await expect(estimate).toContainText(/1\s*个请求 danger 权限/)

    await window.screenshot({ path: `${SCREENSHOT_DIR}/tab-persistence-confirm.png` })

    // Observe the real main->renderer progress stream so teardown can stop only the exact terminal PIDs
    // launched by this test. Detached terminals intentionally outlive DevHub in production, but an E2E
    // worker must not leave them behind or keep Playwright teardown open.
    await window.evaluate(() => {
      const tab = window.devhub?.r8?.tab
      if (!tab?.onBatchProgress) throw new Error('tab batch progress bridge missing')
      const host = window as TabLaunchProbeHost
      host.__DEVHUB_E2E_TAB_LAUNCH_UNSUBSCRIBE__?.()
      host.__DEVHUB_E2E_TAB_LAUNCH_PIDS__ = []
      host.__DEVHUB_E2E_TAB_LAUNCH_UNSUBSCRIBE__ = tab.onBatchProgress((event) => {
        if (event.terminalPid && !host.__DEVHUB_E2E_TAB_LAUNCH_PIDS__?.includes(event.terminalPid)) {
          host.__DEVHUB_E2E_TAB_LAUNCH_PIDS__?.push(event.terminalPid)
        }
      })
    })

    // Confirm -> the real TabBatchExecutor runs (terminal:launch per tab) and the progress stream advances.
    // N/N progress alone is insufficient: a completed batch may contain N failures. These unique stableKeys
    // have no running matches, so both items must be newly launched and persisted as running.
    await window.getByTestId('relaunch-confirm').click()
    const progress = window.getByTestId('relaunch-progress')
    await expect(progress).toBeVisible({ timeout: 15_000 })
    await expect(progress).toContainText(/2\s*\/\s*2/, { timeout: 30_000 })
    await expect(progress).toContainText(/启动\s*2\s*·\s*重连\s*0\s*·\s*跳过\s*0\s*·\s*失败\s*0/, { timeout: 30_000 })

    const statuses = await window.evaluate(async () => {
      const tab = window.devhub?.r8?.tab
      if (!tab) throw new Error('tab bridge missing')
      return (await tab.list()).map(session => session.status).sort()
    })
    expect(statuses).toEqual(['running', 'running'])

    launchedTerminalPids = await window.evaluate(() => [
      ...((window as TabLaunchProbeHost).__DEVHUB_E2E_TAB_LAUNCH_PIDS__ ?? [])
    ])
    expect(launchedTerminalPids).toHaveLength(2)

    await window.screenshot({ path: `${SCREENSHOT_DIR}/tab-persistence-progress.png` })
  } finally {
    if (testWindow) {
      launchedTerminalPids = await testWindow.evaluate(() => {
        const host = window as TabLaunchProbeHost
        host.__DEVHUB_E2E_TAB_LAUNCH_UNSUBSCRIBE__?.()
        host.__DEVHUB_E2E_TAB_LAUNCH_UNSUBSCRIBE__ = undefined
        return [...(host.__DEVHUB_E2E_TAB_LAUNCH_PIDS__ ?? [])]
      }).catch(() => launchedTerminalPids)
    }
    stopOwnedTerminalProcessTrees(launchedTerminalPids)
    if (testWindow) await clearSessions(testWindow).catch(() => undefined)
    if (electronApp) await closeElectronApp(electronApp)
  }
})
