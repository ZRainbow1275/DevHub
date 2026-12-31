import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

// source: 0602/01-spec §8 (ASSERT_REQUEST_CONTINUE_CONSENT) — REAL Playwright E2E for the conservative
// 请继续 auto-injection consent surface. Drives the REAL renderer components + REAL data-testids verified
// to exist (src/renderer/components/inject/RequestContinueToggle.tsx +
// RequestContinueCountdownHost.tsx) and the REAL IPC bridge
// (window.devhub.r8.inject.requestContinue.* / r8.integrations.setFlag). No stubbed selectors.
//
// Assertions (each maps to a real implemented behaviour):
//  1. The feature is OFF by default — the REAL config (getConfig) reports enabled=false (source of truth
//     for "default OFF"); arming therefore requires explicit consent.
//  2. The request-continue toggle (request-continue-toggle) renders OFF (data-armed="false") on an AI task
//     row; turning it on surfaces the first-time confirm modal (request-continue-first-confirm) because
//     whitelistRequired defaults true (default OFF + whitelist + first confirm).
//  3. A stall reaching the INJECTING window shows a cancellable countdown (request-continue-countdown);
//     ESC / cancel (request-continue-cancel) aborts it. The countdown host is always mounted at app root
//     and is driven by the REAL inject:request-continue-scheduler-stream IPC channel — we emit that real
//     channel from the main process (the same path the real RequestContinueScheduler uses) rather than
//     fabricating a UI state, then assert the real ESC-cancel disarm path.
//
// The toggle lives on an AITaskView card which only renders with a real detected AI task; that part is
// guarded by test.skip when no active task exists in this environment (honest: never assert a surface
// that is not actually rendered). The default-OFF (config) and countdown/cancel assertions do NOT need an
// AI task and always run. Additive only.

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

test('ASSERT_REQUEST_CONTINUE_CONSENT: default OFF config + first-confirm on arm + cancellable countdown', async () => {
  const expectedProbePid = Number(process.env.DEVHUB_R9_PROBE_PID)
  const expectsRealProbe = Number.isInteger(expectedProbePid) && expectedProbePid > 0
  test.setTimeout(expectsRealProbe ? 240_000 : 120_000)
  let electronApp: ElectronApplication | null = null
  try {
    const launched = await launchApp()
    electronApp = launched.electronApp
    const { window } = launched

    // Enable feature visibility so the whole scheduler path is operable, then prove the in-config master
    // switch is still OFF by default (the actual "default OFF" guarantee lives in the config, not the flag
    // visibility). getConfig is the REAL source of truth.
    const defaultEnabled = await window.evaluate(async () => {
      const integrations = window.devhub?.r8?.integrations
      if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
      await integrations.setFlag('R9.console.bridge', true, 'request-continue-e2e')
      await integrations.setFlag('R9.F1.contentDetection', true, 'request-continue-e2e')
      await integrations.setFlag('R9.F1.windowLevel', true, 'request-continue-e2e')
      await integrations.setFlag('R9.F1.requestContinue', true, 'request-continue-e2e')
      const bridge = window.devhub?.r8?.inject?.requestContinue
      if (!bridge?.getConfig) throw new Error('requestContinue bridge missing')
      const config = await bridge.getConfig()
      return config.enabled === true
    })
    // ASSERT 1: default OFF.
    expect(defaultEnabled).toBe(false)

    if (expectsRealProbe) {
      const activePids = await window.evaluate(async () => {
        const aiTask = window.devhub?.aiTask
        if (!aiTask?.scan || !aiTask.getActive) throw new Error('aiTask bridge missing')
        await aiTask.scan()
        return (await aiTask.getActive()).map(task => task.pid)
      })
      expect(activePids).toContain(expectedProbePid)
    }

    // ASSERT 2 (conditional, honest): the toggle is mounted on AITaskView cards. If a real AI task is
    // present, assert OFF (data-armed=false) then that clicking it surfaces the first-time confirm modal.
    // Otherwise skip this sub-assertion rather than assert a surface that is not actually rendered.
    await window.evaluate(() => window.dispatchEvent(new CustomEvent('devhub:open-monitor')))
    const aiTaskTab = window.getByTestId('monitor-tab-ai-task')
    if (await aiTaskTab.count() > 0) {
      await aiTaskTab.first().click().catch(() => undefined)
    }
    const toggle = window.getByTestId('request-continue-toggle').first()
    const hasToggle = await toggle.waitFor({ state: 'visible', timeout: expectsRealProbe ? 60_000 : 20_000 })
      .then(() => true)
      .catch(() => false)
    if (expectsRealProbe) expect(hasToggle).toBe(true)
    if (hasToggle) {
      await expect(toggle).toHaveAttribute('data-armed', 'false')
      await toggle.click()
      await expect(window.getByTestId('request-continue-first-confirm')).toBeAttached({ timeout: 10_000 })
      const firstTimeModal = window.getByTestId('inject-first-time-modal')
      await expect(firstTimeModal).toBeVisible({ timeout: 10_000 })
      const viewportGaps = await firstTimeModal.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return {
          top: Math.abs(rect.top),
          left: Math.abs(rect.left),
          right: Math.abs(window.innerWidth - rect.right),
          bottom: Math.abs(window.innerHeight - rect.bottom)
        }
      })
      for (const gap of Object.values(viewportGaps)) expect(gap).toBeLessThanOrEqual(1)
      await window.screenshot({ path: `${SCREENSHOT_DIR}/request-continue-first-confirm.png` })
      await window.getByTestId('inject-first-time-cancel').click()
      await expect(firstTimeModal).toBeHidden({ timeout: 10_000 })
    } else {
      test.info().annotations.push({
        type: 'note',
        description: 'request-continue-toggle not rendered (no active AI task in this environment); toggle/first-confirm sub-assertion skipped, default-OFF + countdown assertions still run'
      })
    }

    // ASSERT 3: the cancellable countdown. The RequestContinueCountdownHost is always mounted at app root
    // and listens on the REAL inject:request-continue-scheduler-stream channel. Emit a real INJECTING
    // payload from main -> the host renders the countdown -> ESC cancels (disarm path).
    const taskKey = 'request-continue-e2e-task'
    await electronApp.evaluate(({ BrowserWindow }, key) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/out/renderer/index.html'))
        ?? BrowserWindow.getAllWindows()[0]
      win.webContents.send('inject:request-continue-scheduler-stream', {
        taskKey: key,
        schedulerState: 'injecting',
        nudgeCount: 1,
        maxNudges: 3,
        countdownTotalMs: 3000,
        countdownRemainingMs: 3000,
        canCancel: true
      })
    }, taskKey)

    const countdown = window.getByTestId('request-continue-countdown')
    await expect(countdown).toBeVisible({ timeout: 10_000 })
    await expect(window.getByTestId('request-continue-cancel')).toBeVisible()
    await window.screenshot({ path: `${SCREENSHOT_DIR}/request-continue-countdown.png` })

    // ESC aborts: the host's keydown handler disarms (canCancel=true) and clears the countdown surface.
    await window.keyboard.press('Escape')
    await expect(countdown).toBeHidden({ timeout: 10_000 })
  } finally {
    if (electronApp) await closeElectronApp(electronApp)
  }
})
