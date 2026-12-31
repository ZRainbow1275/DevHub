/* global document, window */

import process from 'node:process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _electron as electron } from 'playwright'

const APP_MAIN = 'out/main/index.js'
const CANDIDATE_RENDERER_INDEX_PATH = resolve('out/renderer/index.html')
const REPORT_SCHEMA_VERSION = 'devhub-r8-popout-bw-rss-benchmark-v2'
const TARGET_WINDOW_COUNT = positiveInteger(process.env.POPOUT_BW_RSS_WINDOWS, 8)
const PER_WINDOW_BUDGET_MB = positiveNumber(process.env.POPOUT_BW_RSS_PER_WINDOW_BUDGET_MB, 80)
const THREE_WINDOW_BUDGET_MB = positiveNumber(process.env.POPOUT_BW_RSS_THREE_WINDOW_BUDGET_MB, 200)
const TOTAL_BUDGET_MB = positiveNumber(process.env.POPOUT_BW_RSS_TOTAL_BUDGET_MB, 500)
const SETTLE_MS = positiveInteger(process.env.POPOUT_BW_RSS_SETTLE_MS, 1000)
const REPORT_PATH = process.env.POPOUT_BW_RSS_REPORT_PATH

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function positiveNumber(value, fallback) {
  const parsed = Number.parseFloat(String(value ?? ''))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function roundMetric(value) {
  return Math.round(value * 100) / 100
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

async function waitForMainWindow(electronApp) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const mainWindow = electronApp.windows().find((page) =>
      page.url().includes('/out/renderer/index.html')
      || page.url().includes('/out/renderer/index.html'.replace(/\//g, '\\'))
    )
    if (mainWindow) {
      await mainWindow.waitForLoadState('domcontentloaded')
      return mainWindow
    }
    await sleep(250)
  }
  throw new Error('Timed out while waiting for DevHub main window')
}

async function closeElectronApp(electronApp) {
  try {
    await electronApp.evaluate(({ app }) => {
      app.quit()
    })
  } catch {
    // The process may already be closing.
  }

  await Promise.race([
    electronApp.close(),
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 8000)
      timer.unref?.()
    })
  ]).catch(() => undefined)
}

async function collectMetrics(electronApp) {
  let lastError = null
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await electronApp.evaluate(({ app }) => {
        return app.getAppMetrics()
      })
    } catch (error) {
      lastError = error
      await sleep(250)
    }
  }
  throw lastError ?? new Error('Unable to collect Electron app metrics')
}

function metricMemoryMb(metric) {
  const memory = metric?.memory
  const value = typeof memory?.workingSetSize === 'number'
    ? memory.workingSetSize
    : typeof memory?.privateBytes === 'number'
      ? memory.privateBytes
      : null
  if (value == null || !Number.isFinite(value)) return null
  return Math.max(0, value > 10_000_000 ? value / 1024 / 1024 : value / 1024)
}

function totalRssMb(metrics) {
  return roundMetric(metrics.reduce((sum, metric) => sum + (metricMemoryMb(metric) ?? 0), 0))
}

function metricsByPid(metrics) {
  const rows = new Map()
  for (const metric of metrics) {
    if (typeof metric.pid !== 'number') continue
    const rssMb = metricMemoryMb(metric)
    if (rssMb == null) continue
    rows.set(metric.pid, roundMetric(rssMb))
  }
  return rows
}

async function collectBenchPortTargets(page) {
  return page.evaluate(async count => {
    const [ports, active] = await Promise.all([
      window.devhub.port.scan(),
      window.devhub.r8.port.listPopouts()
    ])
    const activePorts = new Set(active.popouts.map(popout => popout.port))
    const selected = []
    const seen = new Set()
    for (const port of ports) {
      if (port.pid <= 0 || activePorts.has(port.port) || seen.has(port.port)) continue
      seen.add(port.port)
      selected.push({ port: port.port, pid: port.pid })
      if (selected.length === count) break
    }
    return selected
  }, TARGET_WINDOW_COUNT)
}

async function createPopout(electronApp, page, target, index) {
  const popoutPagePromise = electronApp.waitForEvent('window', { timeout: 20_000 })
  const created = await page.evaluate(async request => window.devhub.r8.port.openPopout(request), {
    port: target.port,
    pid: target.pid,
    trigger: 'api',
    hintPosition: {
      x: 64 + (index % 4) * 24,
      y: 64 + Math.floor(index / 4) * 24
    },
    size: { width: 430, height: 360 }
  })

  const popoutPage = await popoutPagePromise
  await popoutPage.waitForLoadState('domcontentloaded')
  await waitForPopoutUrl(popoutPage, created.popoutId)
  const readyEvidence = await waitForCommittedPortDetailFrame(electronApp, popoutPage, created.popoutId)
  return {
    page: popoutPage,
    windowId: created.popoutId,
    pid: readyEvidence.native.pid,
    title: created.browserPopout.title,
    port: target.port,
    ownerPid: target.pid,
    bounds: readyEvidence.native.bounds,
    contentBounds: readyEvidence.native.contentBounds,
    readyEvidence
  }
}

async function readNativeWindowInfo(nativeWindow) {
  return nativeWindow.evaluate((browserWindow) => {
    const webContents = browserWindow.webContents
    const pid = typeof webContents.getOSProcessId === 'function'
      ? webContents.getOSProcessId()
      : typeof webContents.getProcessId === 'function'
        ? webContents.getProcessId()
        : null
    return {
      bounds: browserWindow.getBounds(),
      contentBounds: browserWindow.getContentBounds(),
      focused: browserWindow.isFocused(),
      isDestroyed: browserWindow.isDestroyed(),
      isMinimized: browserWindow.isMinimized(),
      isVisible: browserWindow.isVisible(),
      pid,
      zoomFactor: webContents.getZoomFactor()
    }
  })
}

function evaluatePortDetailCommit(nativeInfo, renderer) {
  const validZoomFactor = Number.isFinite(nativeInfo.zoomFactor) && nativeInfo.zoomFactor > 0
  const expectedViewport = {
    height: validZoomFactor ? nativeInfo.contentBounds.height / nativeInfo.zoomFactor : Number.NaN,
    width: validZoomFactor ? nativeInfo.contentBounds.width / nativeInfo.zoomFactor : Number.NaN
  }
  const frameChecks = renderer.frames.map(frame => ({
    ...frame,
    viewportMatches: Math.abs(frame.viewport.width - expectedViewport.width) <= 1
      && Math.abs(frame.viewport.height - expectedViewport.height) <= 1
      && Math.abs(frame.viewport.visualWidth - expectedViewport.width) <= 1
      && Math.abs(frame.viewport.visualHeight - expectedViewport.height) <= 1
  }))
  const rendererReady = frameChecks.length === 2 && frameChecks.every(frame => (
    frame.contentReady
    && frame.documentReadyState === 'complete'
    && frame.documentVisibilityState === 'visible'
    && frame.rootCount === 1
    && frame.rootVisible
    && frame.sentinelCount === 1
    && frame.surface === 'port-detail'
    && frame.viewportMatches
  ))
  const secondCommittedFrameObserved = frameChecks.length === 2
    && frameChecks[1].animationFrameTimestamp > frameChecks[0].animationFrameTimestamp
    && frameChecks[1].committedAt >= frameChecks[0].committedAt
  const passed = Number.isSafeInteger(nativeInfo.pid)
    && nativeInfo.pid > 0
    && validZoomFactor
    && nativeInfo.isVisible
    && !nativeInfo.isDestroyed
    && !nativeInfo.isMinimized
    && nativeInfo.contentBounds.width > 0
    && nativeInfo.contentBounds.height > 0
    && rendererReady
    && secondCommittedFrameObserved
  return {
    commitProtocol: 'second committed port-detail renderer frame before RSS sampling',
    expectedViewport,
    native: nativeInfo,
    passed,
    renderer: {
      ...renderer,
      frames: frameChecks,
      firstFrame: frameChecks[0] ?? null,
      secondFrame: frameChecks[1] ?? null
    },
    rendererReady,
    secondCommittedFrameObserved
  }
}

async function waitForCommittedPortDetailFrame(electronApp, popoutPage, windowId) {
  const deadline = Date.now() + 15_000
  let lastError = null
  let last = null
  while (Date.now() < deadline) {
    try {
      const nativeWindow = await electronApp.browserWindow(popoutPage)
      const renderer = await popoutPage.evaluate(() => new Promise(resolveFrame => {
        const frames = []
        const capture = () => window.requestAnimationFrame(animationFrameTimestamp => {
          const roots = document.querySelectorAll('[data-r8c-panel-popout="port-detail"]')
          const root = roots.item(0)
          const rect = root?.getBoundingClientRect() ?? null
          const style = root ? window.getComputedStyle(root) : null
          frames.push({
            animationFrameTimestamp,
            committedAt: performance.now(),
            contentReady: root?.getAttribute('data-r8-content-ready') === 'true',
            documentReadyState: document.readyState,
            documentVisibilityState: document.visibilityState,
            rootCount: roots.length,
            rootVisible: Boolean(root
              && !root.hidden
              && rect
              && rect.width > 0
              && rect.height > 0
              && style?.display !== 'none'
              && style?.visibility !== 'hidden'
              && style?.contentVisibility !== 'hidden'
              && Number.parseFloat(style?.opacity ?? '1') > 0),
            sentinelCount: root?.querySelectorAll(
              '[data-testid="panel-popout-content-ready"][data-r8-content-surface="port-detail"]'
            ).length ?? 0,
            surface: root?.getAttribute('data-r8-content-surface') ?? null,
            viewport: {
              height: window.innerHeight,
              width: window.innerWidth,
              visualHeight: window.visualViewport?.height ?? window.innerHeight,
              visualWidth: window.visualViewport?.width ?? window.innerWidth
            }
          })
          if (frames.length < 2) capture()
          else resolveFrame({ frames, firstFrame: frames[0], secondFrame: frames[1] })
        })
        capture()
      }))
      last = evaluatePortDetailCommit(await readNativeWindowInfo(nativeWindow), renderer)
      if (last.passed) return last
    } catch (error) {
      lastError = error
    }
    await sleep(32)
  }
  if (lastError && last === null) throw lastError
  throw new Error(`Popout ${windowId} did not commit the port-detail sentinel/bounds/viewport contract: ${JSON.stringify(last)}`)
}

async function refreshPopoutReadiness(electronApp, popouts) {
  for (const popout of popouts) {
    await waitForPopoutUrl(popout.page, popout.windowId)
    const readyEvidence = await waitForCommittedPortDetailFrame(
      electronApp,
      popout.page,
      popout.windowId
    )
    Object.assign(popout, {
      bounds: readyEvidence.native.bounds,
      contentBounds: readyEvidence.native.contentBounds,
      pid: readyEvidence.native.pid,
      readyEvidence
    })
  }
}

async function waitForPopoutUrl(page, windowId, expectedRendererIndexPath = CANDIDATE_RENDERER_INDEX_PATH) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (isExpectedPortDetailPopoutUrl(page.url(), windowId, expectedRendererIndexPath)) return
    await sleep(100)
  }
  throw new Error(`Timed out waiting for exact index.html port-detail popout URL carrying r8Popout=${windowId}`)
}

function normalizedFilePath(path) {
  const normalizedPath = normalize(resolve(path))
  return process.platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath
}

function isExpectedPortDetailPopoutUrl(rawUrl, windowId, expectedRendererIndexPath) {
  if (typeof windowId !== 'string' || windowId.length === 0
    || typeof expectedRendererIndexPath !== 'string' || expectedRendererIndexPath.length === 0) return false
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'file:' || url.host !== '') return false
    const rendererIndexPath = fileURLToPath(url)
    const surfaces = url.searchParams.getAll('r8PanelPopout')
    const windowIds = url.searchParams.getAll('r8Popout')
    return normalizedFilePath(rendererIndexPath) === normalizedFilePath(expectedRendererIndexPath)
      && surfaces.length === 1
      && surfaces[0] === 'port-detail'
      && windowIds.length === 1
      && windowIds[0] === windowId
  } catch {
    return false
  }
}

function summarizePopoutRss(popouts, metrics) {
  const pidToRss = metricsByPid(metrics)
  const pidShareCount = new Map()
  for (const popout of popouts) {
    pidShareCount.set(popout.pid, (pidShareCount.get(popout.pid) ?? 0) + 1)
  }
  const rows = popouts.map((popout) => {
    const rssMb = pidToRss.get(popout.pid) ?? null
    const shareCount = pidShareCount.get(popout.pid) ?? 1
    return {
      bounds: popout.bounds,
      contentBounds: popout.contentBounds,
      contentSurface: popout.readyEvidence.renderer.secondFrame.surface,
      contentSentinelCount: popout.readyEvidence.renderer.secondFrame.sentinelCount,
      effectiveRssMb: rssMb == null ? null : roundMetric(rssMb / shareCount),
      pid: popout.pid,
      rssMb,
      shareCount,
      surfaceReady: popout.readyEvidence.passed,
      title: popout.title,
      windowId: popout.windowId
    }
  })
  const uniquePidToRss = new Map()
  for (const row of rows) {
    if (row.rssMb == null) continue
    uniquePidToRss.set(row.pid, row.rssMb)
  }
  const rssValues = rows.map((row) => row.rssMb).filter((value) => typeof value === 'number')
  const effectiveRssValues = rows.map((row) => row.effectiveRssMb).filter((value) => typeof value === 'number')
  return {
    maxEffectivePerWindowRssMb: effectiveRssValues.length > 0 ? roundMetric(Math.max(...effectiveRssValues)) : null,
    maxPerWindowRssMb: rssValues.length > 0 ? roundMetric(Math.max(...rssValues)) : null,
    missingMetricWindowIds: rows.filter((row) => row.rssMb == null).map((row) => row.windowId),
    unreadyWindowIds: rows.filter((row) => !row.surfaceReady).map((row) => row.windowId),
    rows,
    totalUniquePopoutRssMb: roundMetric([...uniquePidToRss.values()].reduce((sum, rssMb) => sum + rssMb, 0)),
    uniqueProcessCount: uniquePidToRss.size
  }
}

function buildReport(input) {
  const finalPopouts = input.finalPopouts ?? input.popouts
  const firstThreePopouts = input.firstThreePopouts
    ?? finalPopouts.slice(0, Math.min(3, finalPopouts.length))
  const finalSummary = summarizePopoutRss(finalPopouts, input.finalMetrics)
  const firstThreeSummary = input.firstThreeMetrics
    ? summarizePopoutRss(firstThreePopouts, input.firstThreeMetrics)
    : null
  const baselineTotalAppRssMb = totalRssMb(input.baselineMetrics)
  const finalTotalAppRssMb = totalRssMb(input.finalMetrics)
  const firstThreeTotalAppRssMb = input.firstThreeMetrics ? totalRssMb(input.firstThreeMetrics) : null
  const appRssIncrementMb = roundMetric(finalTotalAppRssMb - baselineTotalAppRssMb)
  const firstThreeAppRssIncrementMb = firstThreeTotalAppRssMb == null
    ? null
    : roundMetric(firstThreeTotalAppRssMb - baselineTotalAppRssMb)
  const firstThreePassed = TARGET_WINDOW_COUNT < 3 || (
    firstThreeSummary !== null
    && firstThreeSummary.missingMetricWindowIds.length === 0
    && firstThreeSummary.unreadyWindowIds.length === 0
    && firstThreeSummary.totalUniquePopoutRssMb < THREE_WINDOW_BUDGET_MB
    && firstThreeAppRssIncrementMb !== null
    && firstThreeAppRssIncrementMb < THREE_WINDOW_BUDGET_MB
  )
  const finalPassed = finalPopouts.length === TARGET_WINDOW_COUNT
    && finalSummary.missingMetricWindowIds.length === 0
    && finalSummary.unreadyWindowIds.length === 0
    && finalSummary.maxEffectivePerWindowRssMb !== null
    && finalSummary.maxEffectivePerWindowRssMb < PER_WINDOW_BUDGET_MB
    && finalSummary.totalUniquePopoutRssMb < TOTAL_BUDGET_MB
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    appRssIncrementMb,
    baselineTotalAppRssMb,
    budgets: {
      perWindowMb: PER_WINDOW_BUDGET_MB,
      threeWindowIncrementMb: THREE_WINDOW_BUDGET_MB,
      totalUniquePopoutMb: TOTAL_BUDGET_MB
    },
    final: finalSummary,
    finalTotalAppRssMb,
    firstThree: firstThreeSummary,
    firstThreeAppRssIncrementMb,
    firstThreeTotalAppRssMb,
    label: 'BENCH-POPOUT-BW-RSS',
    passed: firstThreePassed && finalPassed,
    processReuse: 'process-per-site',
    sampleSource: 'surface-committed BrowserWindow content bounds/renderer viewport + Electron app.getAppMetrics() + webContents OS process ids',
    settleMs: SETTLE_MS,
    targetWindowCount: TARGET_WINDOW_COUNT
  }
}

function selfTest() {
  const native = {
    bounds: { x: 0, y: 0, width: 820, height: 640 },
    contentBounds: { x: 0, y: 0, width: 800, height: 600 },
    focused: true,
    isDestroyed: false,
    isMinimized: false,
    isVisible: true,
    pid: 41,
    zoomFactor: 1
  }
  const frame = index => ({
    animationFrameTimestamp: index * 16,
    committedAt: 100 + index * 16,
    contentReady: true,
    documentReadyState: 'complete',
    documentVisibilityState: 'visible',
    rootCount: 1,
    rootVisible: true,
    sentinelCount: 1,
    surface: 'port-detail',
    viewport: { height: 600, width: 800, visualHeight: 600, visualWidth: 800 }
  })
  const renderer = { frames: [frame(1), frame(2)] }
  const passing = evaluatePortDetailCommit(native, renderer)
  const expectedRendererIndexPath = resolve('fixture-candidate/out/renderer/index.html')
  const buildPopoutUrl = rendererIndexPath => {
    const url = pathToFileURL(rendererIndexPath)
    url.search = 'r8PanelPopout=port-detail&r8Popout=popout-1&surface=port'
    return url.href
  }
  const canonicalUrl = buildPopoutUrl(expectedRendererIndexPath)
  const staleRootUrl = buildPopoutUrl(resolve('fixture-stale/out/renderer/index.html'))
  const remoteHostUrl = new URL(canonicalUrl)
  remoteHostUrl.host = 'backup-host'
  const cases = [
    passing.passed,
    !evaluatePortDetailCommit({ ...native, contentBounds: { ...native.contentBounds, width: 0 } }, renderer).passed,
    !evaluatePortDetailCommit(native, { frames: [frame(1), { ...frame(2), sentinelCount: 0 }] }).passed,
    !evaluatePortDetailCommit(native, { frames: [frame(1), { ...frame(2), surface: 'process-detail' }] }).passed,
    !evaluatePortDetailCommit({ ...native, pid: 0 }, renderer).passed,
    !evaluatePortDetailCommit({ ...native, zoomFactor: 0 }, renderer).passed,
    !evaluatePortDetailCommit(native, {
      frames: [frame(1), { ...frame(2), viewport: { ...frame(2).viewport, width: 798 } }]
    }).passed,
    isExpectedPortDetailPopoutUrl(canonicalUrl, 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(canonicalUrl.replace('index.html', 'index.html.backup'), 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(buildPopoutUrl(resolve('fixture-candidate/backup/index.html')), 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(canonicalUrl.replace('index.html', ['port', 'popout.html'].join('-')), 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(canonicalUrl.replace('port-detail', 'port'), 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(`${canonicalUrl}&r8Popout=popout-2`, 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(`${canonicalUrl}&r8PanelPopout=process-detail`, 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(canonicalUrl, 'popout-2', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(staleRootUrl, 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl(remoteHostUrl.href, 'popout-1', expectedRendererIndexPath),
    !isExpectedPortDetailPopoutUrl('not a URL', 'popout-1', expectedRendererIndexPath)
  ]
  if (!cases.every(Boolean)) throw new Error('RSS surface readiness self-test failed')
  console.log(JSON.stringify({ allPassed: true, caseCount: cases.length }, null, 2))
}

async function main() {
  if (!existsSync(APP_MAIN)) {
    throw new Error(`Missing ${APP_MAIN}. Run pnpm -C devhub build first.`)
  }

  const electronApp = await electron.launch({
    args: [APP_MAIN],
    env: {
      ...process.env,
      DEVHUB_R8_POPOUT_PROCESS_REUSE: '1',
      DEVHUB_R8_POPOUT_RSS_ASSERT: '1'
    }
  })
  const popouts = []
  let page = null

  try {
    page = await waitForMainWindow(electronApp)
    const portTargets = await collectBenchPortTargets(page)
    if (portTargets.length !== TARGET_WINDOW_COUNT) {
      throw new Error(`RSS benchmark requires ${TARGET_WINDOW_COUNT} distinct live unclaimed ports; found ${portTargets.length}`)
    }
    await sleep(SETTLE_MS)
    const baselineMetrics = await collectMetrics(electronApp)
    let firstThreeMetrics = null
    let firstThreePopouts = null

    for (let index = 0; index < TARGET_WINDOW_COUNT; index += 1) {
      popouts.push(await createPopout(electronApp, page, portTargets[index], index))
      await sleep(250)
      if (index === 2) {
        await sleep(SETTLE_MS)
        await refreshPopoutReadiness(electronApp, popouts.slice(0, 3))
        firstThreePopouts = popouts.slice(0, 3).map(popout => ({ ...popout }))
        firstThreeMetrics = await collectMetrics(electronApp)
      }
    }

    await sleep(SETTLE_MS)
    await refreshPopoutReadiness(electronApp, popouts)
    const finalPopouts = popouts.map(popout => ({ ...popout }))
    const finalMetrics = await collectMetrics(electronApp)
    const report = buildReport({
      baselineMetrics,
      finalMetrics,
      finalPopouts,
      firstThreeMetrics,
      firstThreePopouts,
      popouts
    })
    const serialized = JSON.stringify(report, null, 2)
    console.log(serialized)
    if (REPORT_PATH) {
      mkdirSync(dirname(REPORT_PATH), { recursive: true })
      writeFileSync(REPORT_PATH, `${serialized}\n`, 'utf8')
    }
    if (!report.passed) process.exitCode = 1
  } finally {
    if (page && !page.isClosed()) {
      await page.evaluate(async (windowIds) => {
        for (const popoutId of windowIds) {
          await window.devhub.r8.port.closePopout({ popoutId, reason: 'force' }).catch(() => undefined)
        }
      }, popouts.map((popout) => popout.windowId)).catch(() => undefined)
    }
    for (const popout of popouts) {
      if (!popout.page.isClosed()) await popout.page.close().catch(() => undefined)
    }
    await closeElectronApp(electronApp)
  }
}

const argv = process.argv.slice(2)
if (argv.length === 1 && argv[0] === '--self-test') selfTest()
else if (argv.length === 0) await main()
else throw new Error('bench-popout-bw-rss accepts only --self-test')
