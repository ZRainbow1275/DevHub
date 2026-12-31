import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')
const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== '--self-test')) {
  throw new Error('check-no-feature-deletion accepts only --self-test')
}

function extractZodStringEnum(source, name) {
  const match = source.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*z\\.enum\\(\\s*\\[([\\s\\S]*?)\\]\\s*\\)`, 'u'))
  if (!match) throw new Error(`unable to extract ${name}`)
  const body = match[1].replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '')
  const values = [...body.matchAll(/['"]([^'"]+)['"]/gu)].map(item => item[1])
  const residue = body.replace(/['"][^'"]+['"]/gu, '').replace(/[\s,]/gu, '')
  if (values.length === 0 || residue.length > 0) throw new Error(`unable to parse exact ${name} members`)
  return values
}

function exactSetFailures(actual, expected) {
  const actualSet = new Set(actual)
  const expectedSet = new Set(expected)
  const duplicates = actual.filter((value, index) => actual.indexOf(value) !== index)
  const missing = expected.filter(value => !actualSet.has(value))
  const unexpected = actual.filter(value => !expectedSet.has(value))
  return [
    ...(actual.length !== expected.length ? [`count ${actual.length}, expected ${expected.length}`] : []),
    ...(duplicates.length > 0 ? [`duplicates ${[...new Set(duplicates)].join(', ')}`] : []),
    ...(missing.length > 0 ? [`missing ${missing.join(', ')}`] : []),
    ...(unexpected.length > 0 ? [`unexpected ${unexpected.join(', ')}`] : [])
  ]
}

function productionSourceFiles(directory, output = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) productionSourceFiles(path, output)
    else if (entry.isFile()
      && /\.(?:css|html|ts|tsx)$/u.test(entry.name)
      && !/\.(?:test|spec)\./u.test(entry.name)) output.push(path)
  }
  return output
}

const retiredLocalWindowPaths = [
  'src/preload/port-popout.ts',
  'src/renderer/components/drawer/DrawerFloating.tsx',
  'src/renderer/components/monitor/MonitorToolbarView.test.tsx',
  'src/renderer/components/monitor/MonitorToolbarView.tsx',
  'src/renderer/components/popout/PopoutTriggerLayer.tsx',
  'src/renderer/components/popout/PortPopoutCard.tsx',
  'src/renderer/components/popout/PortPopoutHost.tsx',
  'src/renderer/components/popout/PortPopoutResizeHandles.tsx',
  'src/renderer/components/popout/PortPopoutTitleBar.tsx',
  'src/renderer/components/popout/port-popout-events.ts',
  'src/renderer/components/popout/port-popout-model.test.ts',
  'src/renderer/components/popout/port-popout-model.ts',
  'src/renderer/components/popout/usePortPopoutManager.ts',
  'src/renderer/hooks/usePopoutManager.ts',
  'src/renderer/hooks/usePopoutTriggers.ts',
  'src/renderer/port-popout.html',
  'src/renderer/port-popout.tsx',
  'src/renderer/stores/portPopoutStore.ts',
  'src/renderer/utils/popoutPositionMemory.test.ts',
  'src/renderer/utils/popoutPositionMemory.ts',
  'src/renderer/utils/popoutZIndexAllocator.test.ts',
  'src/renderer/utils/popoutZIndexAllocator.ts'
]
const restoredRetiredPaths = retiredLocalWindowPaths.filter(path => existsSync(resolve(root, path)))

const requiredBrowserWindowPaths = [
  'src/renderer/components/popout/PanelDetachButton.tsx',
  'src/renderer/components/popout/PanelPopoutShell.tsx',
  'src/renderer/components/popout/PanelPopoutTitleBar.tsx',
  'src/renderer/components/popout/detachable-registry.ts'
]
const missingBrowserWindowPaths = requiredBrowserWindowPaths.filter(path => !existsSync(resolve(root, path)))

const ipcSource = read('src/shared/schemas/r8-runtime.ts')
const channelSource = read('src/shared/types-extended.ts')
const preloadSource = read('src/preload/extended.ts')
const runtimeServiceSource = read('src/main/services/R8RuntimeService.ts')
const detachButtonSource = read('src/renderer/components/popout/PanelDetachButton.tsx')
const e2eSource = read('e2e/example.spec.ts')
const windowViewSource = read('src/renderer/components/monitor/WindowView.tsx')
const requiredSurfaces = [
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
  'drawer'
]
let actualSurfaces = []
let surfaceSchemaFailures = []
try {
  actualSurfaces = extractZodStringEnum(ipcSource, 'panelPopoutSurfaceSchema')
  surfaceSchemaFailures = exactSetFailures(actualSurfaces, requiredSurfaces)
} catch (error) {
  surfaceSchemaFailures = [error instanceof Error ? error.message : String(error)]
}
const exactSurfaceFixture = `export const panelPopoutSurfaceSchema = z.enum([${requiredSurfaces.map(value => `'${value}'`).join(',')}])`
const removedSurfaceFixture = `export const panelPopoutSurfaceSchema = z.enum([${requiredSurfaces.slice(1).map(value => `'${value}'`).join(',')}])`
const addedSurfaceFixture = `export const panelPopoutSurfaceSchema = z.enum([${[...requiredSurfaces, 'restored-local-float'].map(value => `'${value}'`).join(',')}])`
const surfaceSchemaSelfTestCaseCount = 3
if (exactSetFailures(extractZodStringEnum(exactSurfaceFixture, 'panelPopoutSurfaceSchema'), requiredSurfaces).length !== 0
  || exactSetFailures(extractZodStringEnum(removedSurfaceFixture, 'panelPopoutSurfaceSchema'), requiredSurfaces).length === 0
  || exactSetFailures(extractZodStringEnum(addedSurfaceFixture, 'panelPopoutSurfaceSchema'), requiredSurfaces).length === 0) {
  throw new Error('panelPopoutSurfaceSchema exact-set self-test failed')
}

const forbiddenLocalFloatPatterns = [
  ['float presentation branch', /<PanelDetachButton\b[^>]*\bpresentation\s*=\s*["']float["']/gu],
  ['local float opener', /\bopenPanelLocalFloat\b/gu],
  ['local float store', /\busePanelFloatStore\b|\blocalFloat\b/gu],
  ['local float selector', /panel-floating-layer|topology-local-float-button|data-detail-presentation\s*=\s*["']focus["']/gu],
  ['legacy port float selector', /data-r8b-port-popout\s*=\s*["']floating["']|port-popout-(?:card|click|resize|promote|titlebar|demote-action)/gu],
  ['floating drawer host selector', /\bDrawerFloating\b|drawer-floating/gu],
  ['monitor toolbar surface', /monitor-toolbar/gu]
]
const presentLocalFloatBranches = []
for (const path of productionSourceFiles(resolve(root, 'src'))) {
  const source = readFileSync(path, 'utf8')
  for (const [name, pattern] of forbiddenLocalFloatPatterns) {
    for (const match of source.matchAll(pattern)) {
      presentLocalFloatBranches.push({
        name,
        path: relative(root, path).replaceAll('\\', '/'),
        line: source.slice(0, match.index).split('\n').length,
        token: match[0]
      })
    }
  }
}
const requiredExactContracts = [
  ['window exact operation schema', 'windowExactOperationRequestSchema'],
  ['window exact operation IPC', "'window:execute-exact'"],
  ['structured process termination schema', 'processTerminationRequestSchema'],
  ['process sender authorization', 'isProcessOperationSender'],
  ['BrowserWindow-only detach marker', 'data-float-process-model="browserwindow"']
]
const exactContractSources = new Map([
  ['window exact operation schema', ipcSource],
  ['window exact operation IPC', channelSource],
  ['structured process termination schema', ipcSource],
  ['process sender authorization', runtimeServiceSource],
  ['BrowserWindow-only detach marker', detachButtonSource]
])
const missingExactContracts = requiredExactContracts
  .filter(([name, token]) => !exactContractSources.get(name)?.includes(token))
  .map(([name]) => name)
const retiredPublicContracts = [
  ['window:batch-op', `${ipcSource}\n${channelSource}\n${preloadSource}`],
  ['window:batch-cancel', `${ipcSource}\n${channelSource}\n${preloadSource}`],
  ['window:batch-undo', `${ipcSource}\n${channelSource}\n${preloadSource}`],
  ['window:batch-progress', `${ipcSource}\n${channelSource}\n${preloadSource}`]
]
const presentRetiredPublicContracts = retiredPublicContracts
  .filter(([token, source]) => source.includes(token))
  .map(([token]) => token)
const requiredExactWindowE2E = [
  'R8.B spec-10 retires Window batch preload and exposes exact-target operations',
  'ASSERT_WINDOW_EXACT_OPS resolves generations and executes minimize restore close',
  'window.devhub.windowManager.executeExact'
]
const missingExactWindowE2E = requiredExactWindowE2E.filter(token => !e2eSource.includes(token))
const retiredWindowBatchE2E = [
  'runSpec10Batch',
  'ASSERT_WINDOW_BATCH_7_OPS',
  'window.devhub.windowManager.batchOp',
  'window.devhub.windowManager.batchUndo'
]
const presentRetiredWindowBatchE2E = retiredWindowBatchE2E.filter(token => e2eSource.includes(token))
const rawWindowUiCallPattern = /\b(?:focusWindow|minimizeWindow|maximizeWindow|restoreWindow|moveWindow|setWindowTopmost|setWindowOpacity|screenshotWindow|openWorkingDir|toggleFavoriteWindow|setWindowTitle|sendKeysToWindow|closeWindow)\s*\(/gu
const presentRawWindowUiCalls = [...windowViewSource.matchAll(rawWindowUiCallPattern)].map(match => match[0])

const requiredProcessChannels = [
  'process:tree',
  'process:tree-children',
  'process:treemap-data',
  'process:view-mode-set',
  'process:batch-op',
  'process:tags-list',
  'process:history-24h'
]
const missingProcessChannels = requiredProcessChannels.filter(channel => !ipcSource.includes(`channel('${channel}'`))

const monitorSource = read('src/renderer/components/monitor/MonitorPanel.tsx')
const aiWorkspaceSource = read('src/renderer/components/monitor/AIWorkspaceView.tsx')
const drawerSource = read('src/renderer/components/drawer/DrawerContentModules.tsx')
const requiredMonitorTabs = ['process', 'port', 'window', 'ai', 'topology']
const missingMonitorTabs = requiredMonitorTabs.filter(tab => !monitorSource.includes(`id: '${tab}'`))
const requiredLegacyAIMappings = [
  ['ai-task', 'sessions'],
  ['tabs', 'worksets'],
  ['profile', 'profiles'],
  ['r8-ops', 'advanced']
]
const missingLegacyAIMappings = requiredLegacyAIMappings
  .filter(([target, section]) => !monitorSource.includes(`'${target}': '${section}'`))
  .map(([target, section]) => `${target}->${section}`)
const requiredAIWorkspaceViews = [
  ['sessions', '<AITaskView'],
  ['worksets', '<TabsView'],
  ['profiles', '<ProfileManager'],
  ['advanced', '<R8OpsPanel']
]
const missingAIWorkspaceViews = requiredAIWorkspaceViews
  .filter(([section, component]) => !aiWorkspaceSource.includes(`id: '${section}'`) || !aiWorkspaceSource.includes(component))
  .map(([section]) => section)
const requiredViews = [
  'monitor/ProcessView.tsx',
  'monitor/PortView.tsx',
  'monitor/WindowView.tsx',
  'monitor/AITaskView.tsx',
  'monitor/AIWorkspaceView.tsx',
  'monitor/R8OpsPanel.tsx',
  'monitor/tabs/TabsView.tsx',
  'profile/ProfileManager.tsx',
  'topology/FullScreenTopologyView.tsx'
]
const missingViews = requiredViews.filter(file => !existsSync(resolve(root, 'src/renderer/components', file)))
const drawerRegistrySource = read('src/renderer/components/drawer/DrawerContentRegistry.tsx')
const processDrawerSource = read('src/renderer/components/drawer/ProcessDetailDrawerContent.tsx')
// The process drawer uses the exact-target detail body, not the full Monitor list.
const hasProcessDetailDrawer = drawerRegistrySource.includes('[BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS]: LazyProcessDetail')
  && drawerRegistrySource.includes("LazyProcessDetail = lazy(() => import('./ProcessDetailDrawerContent')")
  && drawerRegistrySource.includes('default: module.ProcessDetailDrawerContent')
  && processDrawerSource.includes("ProcessViewDetailBody = lazy(() => import('../monitor/ProcessDetailPopoutView')")
  && processDrawerSource.includes('default: module.ProcessDetailPopoutView')
  && /<ProcessViewDetailBody\b/u.test(processDrawerSource)
const requiredDetailDrawerViews = [
  ['port', drawerSource.includes('<PortView')],
  ['process', hasProcessDetailDrawer],
  ['window', drawerSource.includes('<WindowView')],
  ['ai-task', drawerSource.includes('<AITaskView')]
]
const missingDetailDrawerViews = requiredDetailDrawerViews
  .filter(([, present]) => !present)
  .map(([view]) => view)
const requiredTerminalBehaviors = [
  ['ownerless shell filtering', "session.launchMode === 'shell' && session.toolType === null && session.ownerTaskId === null"],
  ['generic managed shell panel', 'presentation="managed-shell"'],
  ['task output history', 'api.getProgress({ limit: 200 })'],
  ['task output live stream', 'api.onEvent(']
]
const missingTerminalBehaviors = requiredTerminalBehaviors
  .filter(([, behavior]) => !drawerSource.includes(behavior))
  .map(([behavior]) => behavior)
const forbiddenTerminalBehaviors = [
  ['AI task hook in generic Terminal drawer', 'useAITasks(']
]
const presentForbiddenTerminalBehaviors = forbiddenTerminalBehaviors
  .filter(([, behavior]) => drawerSource.includes(behavior))
  .map(([behavior]) => behavior)

const failures = [
  ...(restoredRetiredPaths.length > 0 ? [`retired local-window paths restored: ${restoredRetiredPaths.join(', ')}`] : []),
  ...(missingBrowserWindowPaths.length > 0 ? [`missing BrowserWindow entry paths: ${missingBrowserWindowPaths.join(', ')}`] : []),
  ...(surfaceSchemaFailures.length > 0 ? [`panelPopoutSurfaceSchema mismatch: ${surfaceSchemaFailures.join('; ')}`] : []),
  ...(presentLocalFloatBranches.length > 0 ? [`retired local-float branches/selectors restored: ${presentLocalFloatBranches.map(item => `${item.path}:${item.line}:${item.name}:${item.token}`).join(', ')}`] : []),
  ...(missingExactContracts.length > 0 ? [`missing exact-operation contracts: ${missingExactContracts.join(', ')}`] : []),
  ...(presentRetiredPublicContracts.length > 0 ? [`retired destructive Window contracts exposed: ${presentRetiredPublicContracts.join(', ')}`] : []),
  ...(missingExactWindowE2E.length > 0 ? [`missing exact Window E2E contracts: ${missingExactWindowE2E.join(', ')}`] : []),
  ...(presentRetiredWindowBatchE2E.length > 0 ? [`retired Window batch E2E paths restored: ${presentRetiredWindowBatchE2E.join(', ')}`] : []),
  ...(presentRawWindowUiCalls.length > 0 ? [`raw per-HWND Window UI bypasses restored: ${presentRawWindowUiCalls.join(', ')}`] : []),
  ...(missingProcessChannels.length > 0 ? [`missing supported process IPC: ${missingProcessChannels.join(', ')}`] : []),
  ...(missingMonitorTabs.length > 0 ? [`missing Monitor tabs: ${missingMonitorTabs.join(', ')}`] : []),
  ...(missingLegacyAIMappings.length > 0 ? [`missing legacy AI navigation mappings: ${missingLegacyAIMappings.join(', ')}`] : []),
  ...(missingAIWorkspaceViews.length > 0 ? [`missing AI workspace views: ${missingAIWorkspaceViews.join(', ')}`] : []),
  ...(missingViews.length > 0 ? [`missing Monitor views: ${missingViews.join(', ')}`] : []),
  ...(missingDetailDrawerViews.length > 0 ? [`missing embedded detail drawer views: ${missingDetailDrawerViews.join(', ')}`] : []),
  ...(missingTerminalBehaviors.length > 0 ? [`missing generic Terminal behaviors: ${missingTerminalBehaviors.join(', ')}`] : []),
  ...(presentForbiddenTerminalBehaviors.length > 0 ? [`forbidden generic Terminal behaviors: ${presentForbiddenTerminalBehaviors.join(', ')}`] : [])
]

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log(JSON.stringify({
  allPassed: true,
  retiredLocalWindowPathCount: retiredLocalWindowPaths.length,
  checkedBrowserWindowPathCount: requiredBrowserWindowPaths.length,
  checkedSurfaceCount: actualSurfaces.length,
  checkedSurfaceExactSet: true,
  surfaceSchemaSelfTestCaseCount,
  checkedLocalFloatPatternCount: forbiddenLocalFloatPatterns.length,
  checkedExactContractCount: requiredExactContracts.length + retiredPublicContracts.length + requiredExactWindowE2E.length + retiredWindowBatchE2E.length + 1,
  checkedProcessChannelCount: requiredProcessChannels.length,
  checkedMonitorTabCount: requiredMonitorTabs.length,
  checkedLegacyAINavigationCount: requiredLegacyAIMappings.length,
  checkedAIWorkspaceViewCount: requiredAIWorkspaceViews.length,
  checkedMonitorViewCount: requiredViews.length,
  checkedDetailDrawerViewCount: requiredDetailDrawerViews.length,
  checkedGenericTerminalBehaviorCount: requiredTerminalBehaviors.length + forbiddenTerminalBehaviors.length
}, null, 2))
