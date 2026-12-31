import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

// source: 0602/04-spec §8 (ASSERT_PROFILE_LAUNCH + ASSERT_DANGER_DOUBLE_GATE) — REAL Playwright E2E for
// F3 Profile launch-time injection + danger double-gate. Drives the REAL IPC bridge
// (window.devhub.r8.profile.* / r8.integrations.setFlag) AND the now-reachable ProfileManager UI, plus a
// screenshot for the visual record.
//
// UI REACHABILITY (updated): the ProfileManager React component (profile-manager / profile-new /
// terminal-picker / safety-summary testids) is now MOUNTED in the live renderer as the monitor 'profile'
// sub-tab (04-spec §6 entry #1; MonitorPanel renders <ProfileManager/> under activeTab==='profile'), and
// the profile.* command-palette commands route to it (App.tsx profile-open/new/launch handlers). So the
// second half of this spec navigates the REAL UI (monitor view -> monitor-tab-profile) and asserts the
// panel renders + the SafetySummary "全局配置未改动" badge is visible. The first half drives the SAME
// feature through the panel's REAL safetySummary IPC, which builds the launch plan without spawning an
// external terminal. Real terminal execution is covered by the explicitly consented Tab relaunch E2E.
//
// Assertions (all against real IPC results + the real mounted UI):
//  1. A profile can be created + listed (profile:create / profile:list).
//  2. Safety summary is a real dry-run: globalConfigUntouched === true and envKeys carries the injected
//     CLAUDE_CONFIG_DIR / CLAUDE_CODE_USE_BEDROCK keys (launch-time injection, no global mutation).
//  3. Danger double-gate: with profile.danger.skipPermissions=true and L1 LOCKED, the launch plan is
//     downgraded (dangerApplied has no skipPermissions, downgraded=true). After L1 unlock + confirmedBy,
//     the plan applies the danger flag (dangerApplied.skipPermissions=true, args include
//     --dangerously-skip-permissions). This is the danger gate being "wired".
//  4. UI reachability: navigating to the monitor 'profile' sub-tab mounts the ProfileManager panel
//     (profile-manager testid) and the created profile's launcher shows the safety-global-untouched badge.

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
  const electronApp = await electron.launch({
    args: [APP_MAIN],
    env: {
      ...process.env,
      DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH: '0'
    }
  })
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const mainWindow = electronApp.windows().find((page) =>
      page.url().includes('/out/renderer/index.html')
      || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
    )
    if (mainWindow) {
      await mainWindow.waitForLoadState('domcontentloaded')
      await expect(mainWindow.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })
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

test('ASSERT_PROFILE_LAUNCH + danger gate: create profile, dry-run safety, danger double-gate via real IPC', async () => {
  test.setTimeout(120_000)
  let electronApp: ElectronApplication | null = null
  // A real, existing config directory (CLAUDE_CONFIG_DIR target) so the launch plan does not fail the
  // existsSync(configDir) guard. We create a temp dir with a minimal settings file (never a fabricated
  // path; this is a real directory on disk for the duration of the test).
  const configDir = mkdtempSync(join(tmpdir(), 'devhub-profile-e2e-'))
  writeFileSync(join(configDir, 'settings.json'), '{}', 'utf8')
  // A real workdir for per-launch-prompt resolution.
  const workdir = mkdtempSync(join(tmpdir(), 'devhub-profile-cwd-'))

  try {
    const launched = await launchApp()
    electronApp = launched.electronApp
    const { window } = launched

    // Enable Profile + danger flags through the real flag IPC (profiles default ON; danger default OFF).
    await window.evaluate(async () => {
      const integrations = window.devhub?.r8?.integrations
      if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
      await integrations.setFlag('R9.F3.profiles', true, 'profile-launch-e2e')
      await integrations.setFlag('R9.F3.danger', true, 'profile-launch-e2e')
    })

    // ASSERT 1 + 2: create a real "AWS Bedrock" claude profile with danger requested, then read the real
    // dry-run safety summary.
    const created = await window.evaluate(async ({ realConfigDir }) => {
      const profile = window.devhub?.r8?.profile
      if (!profile) throw new Error('profile bridge missing')
      const made = await profile.create({
        targetCli: 'claude-code',
        name: 'AWS Bedrock (e2e)',
        configDir: realConfigDir,
        envOverrides: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' },
        workdirPolicy: 'per-launch-prompt',
        danger: { skipPermissions: true, yolo: false, fullAccess: false }
      })
      const list = await profile.list('claude-code')
      return { id: made.id as string, listed: list.some((p: { id?: string }) => p.id === made.id) }
    }, { realConfigDir: configDir })
    expect(created.id).toBeTruthy()
    expect(created.listed).toBe(true)

    const summary = await window.evaluate(async ({ id, cwd }) => {
      const profile = window.devhub?.r8?.profile
      if (!profile) throw new Error('profile bridge missing')
      // confirmedBy='preview' so the dry-run can compute the danger preview without spawning.
      return profile.safetySummary({ id, chosenWorkdir: cwd, confirmedBy: 'preview' })
    }, { id: created.id, cwd: workdir })

    // Launch-time injection, no global mutation: machine-assertable constant + injected env keys.
    expect(summary.globalConfigUntouched).toBe(true)
    expect(summary.envKeys).toEqual(expect.arrayContaining(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_USE_BEDROCK']))
    expect(summary.configDir).toBe(configDir)

    await window.screenshot({ path: `${SCREENSHOT_DIR}/profile-launch-safety.png` })

    // ASSERT 3a: danger double-gate, L1 LOCKED. The public safetySummary IPC builds the same launch
    // plan without spawning an external terminal; with L1 locked, danger is downgraded out of argv.
    const lockedPreview = await window.evaluate(async ({ id, cwd }) => {
      const profile = window.devhub?.r8?.profile
      if (!profile) throw new Error('profile bridge missing')
      const status = await profile.l1Status()
      const preview = await profile.safetySummary({ id, chosenWorkdir: cwd, confirmedBy: 'user-explicit-preview-e2e' })
      return { l1Unlocked: status.unlocked, preview }
    }, { id: created.id, cwd: workdir })

    expect(lockedPreview.l1Unlocked).toBe(false)
    expect(lockedPreview.preview.danger.requested.skipPermissions).toBe(true)
    expect(lockedPreview.preview.danger.downgraded).toBe(true)
    expect(lockedPreview.preview.danger.willApply.skipPermissions ?? false).toBe(false)
    expect(lockedPreview.preview.flags).not.toContain('--dangerously-skip-permissions')

    // ASSERT 3b: danger double-gate, L1 UNLOCKED + confirmedBy. The dry-run plan now applies the danger
    // flag, still without launching any terminal or CLI process.
    const unlockedPreview = await window.evaluate(async ({ id, cwd }) => {
      const profile = window.devhub?.r8?.profile
      if (!profile) throw new Error('profile bridge missing')
      await profile.l1Unlock('user-explicit-unlock-e2e')
      const status = await profile.l1Status()
      const preview = await profile.safetySummary({ id, chosenWorkdir: cwd, confirmedBy: 'user-explicit-preview-e2e' })
      return { l1Unlocked: status.unlocked, preview }
    }, { id: created.id, cwd: workdir })

    expect(unlockedPreview.l1Unlocked).toBe(true)
    expect(unlockedPreview.preview.danger.downgraded).toBe(false)
    expect(unlockedPreview.preview.danger.willApply.skipPermissions).toBe(true)
    expect(unlockedPreview.preview.flags).toContain('--dangerously-skip-permissions')
    expect(unlockedPreview.preview.configDir).toBe(configDir)
    expect(unlockedPreview.preview.envKeys).toEqual(expect.arrayContaining(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_USE_BEDROCK']))

    // ASSERT 4: the ProfileManager UI is now reachable. Navigate via the command-palette route
    // (profile.open -> monitor 'profile' sub-tab), which is the REAL entry point #2 the main process now
    // forwards. Fall back to direct DOM navigation if the command bridge is unavailable headless.
    await window.evaluate(async () => {
      const invoke = window.devhub?.r8?.command?.invoke
      if (invoke) {
        await invoke('profile.open').catch(() => {
          window.dispatchEvent(new CustomEvent('devhub:open-monitor'))
          window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'profile' } }))
        })
      } else {
        window.dispatchEvent(new CustomEvent('devhub:open-monitor'))
        window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', { detail: { tab: 'profile' } }))
      }
    })

    // The 'profile' sub-tab button exists and the ProfileManager panel mounts (04-spec §6 entry #1).
    await expect(window.getByTestId('monitor-tab-profile')).toBeVisible()
    await expect(window.getByTestId('profile-manager')).toBeVisible()

    // Open the launcher for the created profile and assert the SafetySummary "全局配置未改动" badge — the
    // visible, machine-assertable proof that launch-time injection never mutates global config. The profile
    // is per-launch-prompt, so the dry-run summary only computes once a workdir is chosen; fill the real
    // temp workdir to trigger the safety-summary IPC the panel calls.
    await window.getByTestId(`profile-launch-${created.id}`).click()
    await expect(window.getByTestId('profile-launcher')).toBeVisible()
    await window.getByTestId('launcher-workdir').fill(workdir)
    await expect(window.getByTestId('safety-summary')).toBeVisible()
    await expect(window.getByTestId('safety-global-untouched')).toBeVisible()
    await expect(window.getByTestId('safety-global-untouched')).toContainText('全局配置未改动')

    await window.screenshot({ path: `${SCREENSHOT_DIR}/profile-manager-ui.png` })

    test.info().annotations.push({
      type: 'note',
      description: `profile danger gating was verified through the real no-spawn safetySummary IPC in both locked and unlocked states. No external terminal or CLI process was launched. The ProfileManager UI is mounted as the monitor 'profile' sub-tab and reached via the profile.open command route; the panel + safety-global-untouched badge are asserted in the live renderer.`
    })
  } finally {
    if (electronApp) await closeElectronApp(electronApp)
  }
})
