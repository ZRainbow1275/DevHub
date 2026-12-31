import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'

const APP_MAIN = 'out/main/index.js'

interface LaunchResult {
  electronApp: ElectronApplication
  window: Page
}

interface LaunchOptions {
  scaleFactor?: number
}

function seedUserData(userDataPath: string): void {
  mkdirSync(userDataPath, { recursive: true })
  const configPath = join(userDataPath, 'devhub-config.json')
  if (existsSync(configPath)) return
  writeFileSync(configPath, JSON.stringify({
    projects: [],
    settings: {
      firstLaunchDone: true,
      notification: { enabled: false }
    }
  }, null, 2), 'utf8')
}

async function launchApp(userDataPath: string, options: LaunchOptions = {}): Promise<LaunchResult> {
  if (!existsSync(APP_MAIN)) {
    throw new Error(`Missing ${APP_MAIN}. Run pnpm build before Electron E2E.`)
  }
  seedUserData(userDataPath)

  const args = [APP_MAIN]
  if (options.scaleFactor) args.push(`--force-device-scale-factor=${options.scaleFactor}`)
  const electronApp = await electron.launch({
    args,
    env: {
      ...process.env,
      DEVHUB_USER_DATA_DIR: userDataPath
    }
  })
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const mainWindow = electronApp.windows().find(page =>
      page.url().includes('/out/renderer/index.html')
      || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
    )
    if (mainWindow) {
      await mainWindow.waitForLoadState('domcontentloaded')
      await expect(mainWindow.locator('.responsive-app-shell')).toBeVisible({ timeout: 15_000 })
      return { electronApp, window: mainWindow }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }

  await electronApp.close()
  throw new Error('Timed out while waiting for DevHub main window')
}

async function closeApp(electronApp: ElectronApplication): Promise<void> {
  const closed = electronApp.waitForEvent('close', { timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  await electronApp.evaluate(({ app }) => app.quit()).catch(() => undefined)
  if (await closed) return
  await electronApp.close().catch(() => undefined)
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

async function enableTabPersistence(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const integrations = window.devhub?.r8?.integrations
    if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
    await integrations.setFlag('R9.F4.tabPersistence', true, 'workset-restart-e2e')
  })
}

async function resizeMainWindow(electronApp: ElectronApplication, width: number, height: number): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }, size) => {
    const mainWindow = BrowserWindow.getAllWindows().find(candidate => {
      const url = candidate.webContents.getURL()
      return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
    }) ?? BrowserWindow.getAllWindows()[0]
    if (!mainWindow) throw new Error('DevHub main BrowserWindow is not available')
    mainWindow.setSize(size.width, size.height)
  }, { width, height })
}

async function setMainWindowZoomFactor(electronApp: ElectronApplication, zoomFactor: number): Promise<number> {
  return electronApp.evaluate(({ BrowserWindow }, factor) => {
    const mainWindow = BrowserWindow.getAllWindows().find(candidate => {
      const url = candidate.webContents.getURL()
      return url.includes('/out/renderer/index.html') || url.includes('\\out\\renderer\\index.html')
    }) ?? BrowserWindow.getAllWindows()[0]
    if (!mainWindow) throw new Error('DevHub main BrowserWindow is not available')
    mainWindow.webContents.setZoomFactor(factor)
    return mainWindow.webContents.getZoomFactor()
  }, zoomFactor)
}

async function expectWithinViewport(page: Page, testId: string): Promise<void> {
  await expectLocatorWithinViewport(page, page.getByTestId(testId))
}

async function expectLocatorWithinViewport(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeVisible()
  const box = await locator.boundingBox()
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
  expect(box).not.toBeNull()
  if (!box) return
  expect(box.x).toBeGreaterThanOrEqual(-1)
  expect(box.y).toBeGreaterThanOrEqual(-1)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1)
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1)
}

async function resetWorksets(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const tab = window.devhub?.r8?.tab
    if (!tab) throw new Error('tab bridge missing')
    for (const group of await tab.groupList()) await tab.groupDelete(group.id)
    for (const session of await tab.list()) await tab.delete(session.id)
  })
}

async function seedSessions(page: Page): Promise<string[]> {
  const cwd = process.cwd()
  return page.evaluate(async (realCwd) => {
    const tab = window.devhub?.r8?.tab
    if (!tab) throw new Error('tab bridge missing')
    const now = Date.now()
    const createSession = (label: string, toolType: 'codex' | 'claude-code', sortIndex: number) => ({
      id: crypto.randomUUID(),
      label,
      toolType,
      cwd: realCwd,
      terminalKind: 'conhost' as const,
      dangerFlags: { skipPermissions: false, yolo: false, fullAccess: false },
      envSnapshot: {},
      extraArgs: [],
      status: 'saved' as const,
      sortIndex,
      stableKey: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now
    })
    const first = await tab.upsert(createSession('restart-e2e-codex', 'codex', 0))
    const second = await tab.upsert(createSession('restart-e2e-claude', 'claude-code', 1))
    return [first.id, second.id]
  }, cwd)
}

test('未进入监控页时四类 scanner 已在启动阶段预热', async () => {
  test.setTimeout(60_000)
  const userDataPath = join(test.info().outputDir, 'startup-scanner-user-data')
  const launchStartedAt = Date.now()
  let electronApp: ElectronApplication | null = null

  try {
    const launched = await launchApp(userDataPath)
    electronApp = launched.electronApp
    await expect(launched.window.getByTestId('main-view-monitor-layer')).toHaveAttribute('data-active', 'false')
    await expect(launched.window.getByTestId('main-view-monitor-layer')).toHaveAttribute('data-presentation-resident', 'true')

    await expect.poll(async () => launched.window.evaluate(async (startedAt) => {
      const [snapshot, status] = await Promise.all([
        window.devhub.scanner.getSnapshot(),
        window.devhub.scanner.getStatus()
      ])
      const scannerTypes = ['processes', 'ports', 'windows', 'aiTasks'] as const
      return {
        active: status?.isActive ?? false,
        fresh: snapshot !== null && status !== null && scannerTypes.every(type => (
          snapshot[type].lastUpdated >= startedAt
          && status.scanStatus[type].lastUpdated >= startedAt
        )),
        healthy: snapshot !== null && status !== null && scannerTypes.every(type => (
          snapshot[type].error === null
          && status.scanStatus[type].error === null
        ))
      }
    }, launchStartedAt), {
      message: '等待启动常驻 scanner 在未进入监控页时完成首轮真实预热',
      timeout: 30_000,
      intervals: [250, 500, 1_000]
    }).toEqual({ active: true, fresh: true, healthy: true })

    await launched.window.evaluate(() => {
      window.dispatchEvent(new CustomEvent('devhub:open-monitor'))
    })
    await expect(launched.window.getByTestId('main-view-monitor-layer')).toHaveAttribute('data-active', 'true')
    await expect(launched.window.getByTestId('monitor-panel')).toBeVisible()
  } finally {
    if (electronApp) await closeApp(electronApp)
  }
})

test('任务组通过真实 IPC 创建，并在应用重启后从同一数据目录恢复', async () => {
  test.setTimeout(90_000)
  const userDataPath = join(test.info().outputDir, 'workset-restart-user-data')
  const worksetName = `发布前联检-${Date.now()}`
  let firstApp: ElectronApplication | null = null
  let secondApp: ElectronApplication | null = null

  try {
    const firstLaunch = await launchApp(userDataPath)
    firstApp = firstLaunch.electronApp
    await enableTabPersistence(firstLaunch.window)
    await resetWorksets(firstLaunch.window)
    const sessionIds = await seedSessions(firstLaunch.window)
    await openWorksets(firstLaunch.window)

    await expect.poll(() => firstLaunch.window.getByTestId('tab-session-row').count(), {
      message: 'wait for seeded sessions to hydrate',
      timeout: 15_000
    }).toBe(2)
    await firstLaunch.window.getByTestId('workset-create').click()
    await expect(firstLaunch.window.getByTestId('workset-editor')).toBeVisible()
    await firstLaunch.window.getByTestId('workset-name-input').fill(worksetName)
    await firstLaunch.window.getByTestId('workset-save').click()

    await expect.poll(async () => firstLaunch.window.evaluate(async () => {
      const tab = window.devhub?.r8?.tab
      if (!tab) throw new Error('tab bridge missing')
      return { groups: await tab.groupList(), sessions: await tab.list() }
    }), { timeout: 15_000 }).toMatchObject({
      groups: [{ name: worksetName, tabIds: sessionIds }],
      sessions: [
        { id: sessionIds[0], groupId: expect.any(String), envSnapshot: {} },
        { id: sessionIds[1], groupId: expect.any(String), envSnapshot: {} }
      ]
    })

    const groupId = await firstLaunch.window.evaluate(async (name) => {
      const tab = window.devhub?.r8?.tab
      if (!tab) throw new Error('tab bridge missing')
      return (await tab.groupList()).find(group => group.name === name)?.id ?? null
    }, worksetName)
    if (!groupId) throw new Error('created workset was not persisted')
    await expect(firstLaunch.window.getByTestId(`workset-card-${groupId}`)).toContainText(worksetName)

    await closeApp(firstApp)
    firstApp = null

    const secondLaunch = await launchApp(userDataPath)
    secondApp = secondLaunch.electronApp
    await openWorksets(secondLaunch.window)

    await expect(secondLaunch.window.getByTestId(`workset-card-${groupId}`)).toContainText(worksetName, { timeout: 15_000 })
    await expect.poll(() => secondLaunch.window.getByTestId('tab-session-row').count(), {
      message: 'wait for sessions to restore after app restart',
      timeout: 15_000
    }).toBe(2)

    const restored = await secondLaunch.window.evaluate(async () => {
      const tab = window.devhub?.r8?.tab
      if (!tab) throw new Error('tab bridge missing')
      return { groups: await tab.groupList(), sessions: await tab.list() }
    })
    expect(restored.groups).toHaveLength(1)
    expect(restored.groups[0]).toMatchObject({ id: groupId, name: worksetName, tabIds: sessionIds })
    expect(restored.sessions.map(session => session.id)).toEqual(sessionIds)
    expect(restored.sessions.every(session => session.groupId === groupId)).toBe(true)
    expect(restored.sessions.every(session => Object.keys(session.envSnapshot).length === 0)).toBe(true)
    await expect(secondLaunch.window.getByTestId(`workset-launch-${groupId}`)).toBeEnabled()
  } finally {
    if (firstApp) await closeApp(firstApp)
    if (secondApp) await closeApp(secondApp)
  }
})

test('DevHub 托管 PTY 通过真实 ConPTY 完成输入、回显、缩放和关闭', async () => {
  test.setTimeout(60_000)
  const userDataPath = join(test.info().outputDir, 'managed-pty-user-data')
  const sentinel = `__DEVHUB_MANAGED_PTY_${Date.now()}__`
  let electronApp: ElectronApplication | null = null
  let page: Page | null = null
  let sessionId: string | null = null

  try {
    const launched = await launchApp(userDataPath)
    electronApp = launched.electronApp
    page = launched.window

    const created = await page.evaluate(async ({ cwd, title }) => {
      const integrations = window.devhub?.r8?.integrations
      const managed = window.devhub?.r8?.terminal?.managed
      if (!integrations?.setFlag) throw new Error('integrations.setFlag bridge missing')
      if (!managed) throw new Error('managed terminal bridge missing')
      await integrations.setFlag('R9.F3.profiles', true, 'managed-pty-e2e')
      const capabilities = await managed.capabilities()
      if (!capabilities.available) {
        return { capabilities, created: null }
      }
      return {
        capabilities,
        created: await managed.create({
          cwd,
          title,
          shell: 'cmd',
          cols: 80,
          rows: 24,
          confirmedBy: 'managed-pty-e2e'
        })
      }
    }, { cwd: process.cwd(), title: 'DevHub managed PTY E2E' })

    expect(created.capabilities).toMatchObject({ available: true, backend: 'node-pty' })
    expect(created.created).toMatchObject({
      ok: true,
      available: true,
      session: {
        shell: 'cmd',
        cols: 80,
        rows: 24,
        status: 'running'
      }
    })
    sessionId = created.created?.session?.id ?? null
    if (!sessionId) throw new Error('managed terminal session was not created')

    const operations = await page.evaluate(async ({ id, command }) => {
      const managed = window.devhub?.r8?.terminal?.managed
      if (!managed) throw new Error('managed terminal bridge missing')
      const resized = await managed.resize({ sessionId: id, cols: 132, rows: 41 })
      const written = await managed.write({ sessionId: id, data: `echo ${command}\r` })
      return { resized, written }
    }, { id: sessionId, command: sentinel })
    expect(operations.resized).toMatchObject({
      ok: true,
      session: { cols: 132, rows: 41 }
    })
    expect(operations.written).toMatchObject({ ok: true, sessionId })

    await expect.poll(async () => {
      if (!page || !sessionId) return ''
      return page.evaluate(async (id) => {
        const managed = window.devhub?.r8?.terminal?.managed
        if (!managed) throw new Error('managed terminal bridge missing')
        return (await managed.read({ sessionId: id, maxChars: 20_000 })).text
      }, sessionId)
    }, {
      message: 'wait for the real ConPTY command echo',
      timeout: 15_000
    }).toContain(sentinel)

    const closed = await page.evaluate(async (id) => {
      const managed = window.devhub?.r8?.terminal?.managed
      if (!managed) throw new Error('managed terminal bridge missing')
      return managed.close({ sessionId: id, confirmedBy: 'managed-pty-e2e' })
    }, sessionId)
    expect(closed).toMatchObject({ ok: true, sessionId })
    sessionId = null
  } finally {
    if (page && sessionId) {
      await page.evaluate(async (id) => {
        await window.devhub?.r8?.terminal?.managed?.close({
          sessionId: id,
          confirmedBy: 'managed-pty-e2e-cleanup'
        })
      }, sessionId).catch(() => undefined)
    }
    if (electronApp) await closeApp(electronApp)
  }
})

test('统一 AI 工作区在窄、常规和宽窗口中保持主操作、抽屉与确认框可达', async () => {
  test.setTimeout(90_000)
  const userDataPath = join(test.info().outputDir, 'responsive-workset-user-data')
  let electronApp: ElectronApplication | null = null

  try {
    const launched = await launchApp(userDataPath)
    electronApp = launched.electronApp
    await enableTabPersistence(launched.window)
    await resetWorksets(launched.window)
    await seedSessions(launched.window)
    await openWorksets(launched.window)

    for (const size of [
      { name: 'narrow', width: 720, height: 600 },
      { name: 'regular', width: 1200, height: 800 },
      { name: 'wide', width: 1600, height: 960 }
    ]) {
      await resizeMainWindow(electronApp, size.width, size.height)
      await expect.poll(async () => {
        const actual = await launched.window.evaluate(() => ({
          height: window.innerHeight,
          width: window.innerWidth
        }))
        return Math.max(Math.abs(actual.height - size.height), Math.abs(actual.width - size.width))
      }).toBeLessThanOrEqual(3)

      const pageMetrics = await launched.window.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth
      }))
      expect(pageMetrics.scrollWidth, `${size.name} root horizontal overflow`).toBeLessThanOrEqual(pageMetrics.clientWidth + 1)
      await expectWithinViewport(launched.window, 'workset-create')
      await expectWithinViewport(launched.window, 'tab-batch-relaunch')
      await expectWithinViewport(launched.window, 'workset-layout')
      await launched.window.getByTestId('tab-session-list').scrollIntoViewIfNeeded()
      await expectLocatorWithinViewport(launched.window, launched.window.getByTestId('tab-session-row').first())

      await launched.window.getByTestId('drawer-launcher-toggle').click()
      await launched.window.getByTestId('open-drawer-bottom').click()
      await expectWithinViewport(launched.window, 'drawer-bottom')
      await expectWithinViewport(launched.window, 'drawer-bottom-content')
      await launched.window.getByTestId('drawer-bottom-close').click()
      await expect(launched.window.getByTestId('drawer-bottom')).toHaveCount(0)

      await launched.window.getByTestId('tab-batch-relaunch').click()
      const dialog = launched.window.getByRole('dialog')
      await expect(dialog).toBeVisible({ timeout: 10_000 })
      const dialogBox = await dialog.boundingBox()
      const viewport = await launched.window.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
      expect(dialogBox).not.toBeNull()
      if (dialogBox) {
        expect(dialogBox.x).toBeGreaterThanOrEqual(0)
        expect(dialogBox.y).toBeGreaterThanOrEqual(0)
        expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width)
        expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height)
      }
      await dialog.locator('button').first().click()
      await expect(dialog).toHaveCount(0)
    }
  } finally {
    if (electronApp) await closeApp(electronApp)
  }
})

test('统一 AI 工作区在 100%、125%、150% 和 200% 设备缩放下保持可读布局', async () => {
  test.setTimeout(150_000)

  for (const scaleFactor of [1, 1.25, 1.5, 2]) {
    const userDataPath = join(test.info().outputDir, `dpi-${String(scaleFactor).replace('.', '-')}-user-data`)
    let electronApp: ElectronApplication | null = null
    try {
      const launched = await launchApp(userDataPath, { scaleFactor })
      electronApp = launched.electronApp
      await enableTabPersistence(launched.window)
      await resizeMainWindow(electronApp, 1200, 800)
      await openWorksets(launched.window)
      const metrics = await launched.window.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        devicePixelRatio: window.devicePixelRatio,
        scrollWidth: document.documentElement.scrollWidth
      }))
      expect(metrics.devicePixelRatio).toBeCloseTo(scaleFactor, 1)
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
      await expectWithinViewport(launched.window, 'ai-workspace-view')
      await expectWithinViewport(launched.window, 'workset-create')
    } finally {
      if (electronApp) await closeApp(electronApp)
    }
  }
})

test('统一 AI 工作区动态切换 100%、125%、150% 和 200% Electron zoom 后仍可操作', async () => {
  test.setTimeout(90_000)
  const userDataPath = join(test.info().outputDir, 'electron-zoom-user-data')
  let electronApp: ElectronApplication | null = null

  try {
    const launched = await launchApp(userDataPath)
    electronApp = launched.electronApp
    await enableTabPersistence(launched.window)
    await resizeMainWindow(electronApp, 1200, 800)
    await openWorksets(launched.window)

    const displays = await electronApp.evaluate(({ screen }) => screen.getAllDisplays().map(display => ({
      bounds: display.bounds,
      id: display.id,
      scaleFactor: display.scaleFactor,
      workArea: display.workArea
    })))
    expect(displays.length).toBeGreaterThan(0)
    expect(displays.every(display => Number.isFinite(display.scaleFactor) && display.scaleFactor > 0)).toBe(true)
    await test.info().attach('real-display-topology.json', {
      body: Buffer.from(JSON.stringify(displays, null, 2)),
      contentType: 'application/json'
    })

    for (const zoomFactor of [1, 1.25, 1.5, 2]) {
      expect(await setMainWindowZoomFactor(electronApp, zoomFactor)).toBeCloseTo(zoomFactor, 2)
      await launched.window.evaluate(() => new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
      const metrics = await launched.window.evaluate(() => ({
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth
      }))
      expect(metrics.scrollWidth, `${zoomFactor * 100}% root horizontal overflow`).toBeLessThanOrEqual(metrics.clientWidth + 1)
      await launched.window.getByTestId('workset-create').scrollIntoViewIfNeeded()
      await expectWithinViewport(launched.window, 'workset-create')
      await expect(launched.window.getByTestId('ai-workspace-view')).toBeVisible()
    }
  } finally {
    if (electronApp) await closeApp(electronApp)
  }
})
