import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

describe('independent window entry simplification', () => {
  it('keeps BrowserWindow as the only detachable presentation API', () => {
    const detachButton = source('src/renderer/components/popout/PanelDetachButton.tsx')
    const surface = source('src/renderer/components/monitor/ResizableDetailSurface.tsx')
    const app = source('src/renderer/App.tsx')

    expect(detachButton).not.toMatch(/presentation:\s*['"]|props\.presentation|openPanelLocalFloat|usePanelFloatStore|localFloat/)
    expect(detachButton).toContain('data-float-process-model="browserwindow"')
    expect(surface).not.toMatch(/localFloat|PresentationOwner|moveLocalFloat|resizeLocalFloat/)
    expect(app).not.toMatch(/GlobalPortPopoutHost|LocalPopoutHandoffCoordinator/)

    for (const path of [
      'src/renderer/components/popout/PopoutTriggerLayer.tsx',
      'src/renderer/components/popout/PortPopoutHost.tsx',
      'src/renderer/components/popout/usePortPopoutManager.ts',
      'src/renderer/hooks/usePopoutManager.ts',
      'src/renderer/hooks/usePopoutTriggers.ts',
      'src/renderer/stores/panelFloatStore.ts',
      'src/renderer/stores/portPopoutStore.ts',
      'src/preload/port-popout.ts',
      'src/renderer/port-popout.tsx',
      'src/renderer/port-popout.html'
    ]) {
      expect(existsSync(resolve(process.cwd(), path)), path).toBe(false)
    }
  })

  it('has no user-facing in-main floating entry points in monitor and dashboard surfaces', () => {
    const entryPoints = [
      'src/renderer/components/dashboard/Dashboard.tsx',
      'src/renderer/components/dashboard/WidgetRegistry.tsx',
      'src/renderer/components/monitor/AITaskView.tsx',
      'src/renderer/components/monitor/MonitorPanel.tsx',
      'src/renderer/components/monitor/PortFocusPanel.tsx',
      'src/renderer/components/monitor/ProcessDetailDrawer.tsx',
      'src/renderer/components/monitor/ProcessView.tsx',
      'src/renderer/components/monitor/R8OpsPanel.tsx',
      'src/renderer/components/monitor/WindowView.tsx',
      'src/renderer/components/monitor/tabs/TabsView.tsx',
      'src/renderer/components/topology/FullScreenTopologyView.tsx',
      'src/renderer/components/command/R8CommandPalette.tsx',
      'src/renderer/components/drawer/DrawerContentModules.tsx',
      'src/renderer/components/settings/SettingsDialog.tsx'
    ]

    for (const path of entryPoints) {
      expect(source(path), path).not.toMatch(/presentation=["']float["']|openPanelLocalFloat|localFloat/)
    }
  })

  it('retires the monitor toolbar surface and keeps tours automatic-only', () => {
    const shared = source('src/shared/schemas/r8-runtime.ts')
    const registry = source('src/renderer/components/popout/detachable-registry.ts')
    const shell = source('src/renderer/components/popout/PanelPopoutShell.tsx')
    const mainPreload = source('src/preload/index.ts')
    const handlers = source('src/main/ipc/r8RuntimeHandlers.ts')
    const runtime = source('src/main/services/R8RuntimeService.ts')
    const attachedGraph = source('src/renderer/components/monitor/attached/AttachedGraphView.tsx')
    const drawerHost = source('src/renderer/components/drawer/DrawerSystemHost.tsx')
    const drawerModel = source('src/renderer/components/drawer/drawer-model.ts')
    const drawerProvider = source('src/renderer/components/drawer/DrawerProvider.tsx')
    const sidebar = source('src/renderer/components/layout/Sidebar.tsx')
    const statusBar = source('src/renderer/components/statusbar/StatusBar.tsx')
    const process = source('src/renderer/components/monitor/ProcessView.tsx')
    const port = source('src/renderer/components/monitor/PortView.tsx')
    const portTour = source('src/renderer/components/monitor/port/PortModuleTour.tsx')
    const drawerContent = source('src/renderer/components/drawer/DrawerContentModules.tsx')
    const windows = source('src/renderer/components/monitor/WindowView.tsx')
    const exampleE2e = source('e2e/example.spec.ts')
    const visualPolishE2e = source('e2e/visual-polish.spec.ts')

    expect(shared).not.toContain('monitor-toolbar')
    expect(registry).not.toContain('monitor-toolbar')
    expect(shell).not.toContain('monitor-toolbar')
    expect(shell).not.toMatch(/returnPortToMain|\.popout\?\.demote|port-popout-demote-action/)
    expect(attachedGraph).not.toMatch(/miniFloatingOpen|attached-mini-(?:popout-button|floating-card|thumbnail|expanded-card)|sticky\s+bottom-/)
    expect(drawerHost).not.toMatch(/DrawerFloating|drawer-floating/)
    expect(drawerModel).not.toMatch(/allowedSlots:\s*\[[^\]]*['"]floating['"]/)
    expect(drawerModel).toMatch(/DRAWER_SLOTS[^=]*=\s*\[['"]top['"],\s*['"]right['"],\s*['"]bottom['"],\s*['"]statusbar['"]\]/)
    expect(drawerModel).toMatch(/POPOUT_MANAGER[\s\S]*defaultSlot:\s*['"]right['"]/)
    expect(drawerProvider).not.toContain("'floating'")
    expect(sidebar).not.toContain("slot !== 'floating'")
    expect(statusBar).not.toMatch(/\[['"]top['"],\s*['"]right['"],\s*['"]bottom['"],\s*['"]floating['"]/)
    expect(runtime).not.toContain('monitor-toolbar')
    expect(runtime.match(/E_FEATURE_RETIRED:local floating popouts/g)).toHaveLength(5)
    expect(shared.match(/mode: z\.literal\('browserwindow'\)\.default\('browserwindow'\)/g)).toHaveLength(2)
    expect(mainPreload).not.toMatch(/promoteFromFloating|demotePopout|\bdemote:\s*\(/)
    expect(handlers).not.toMatch(/port:popout-demote|popout:promote-from-floating|popout:demote/)
    expect(handlers.match(/Reflect\.get\(input, 'mode'\) === 'floating'/g)).toHaveLength(2)
    expect(process).not.toMatch(/process-module-tour-open-button|process-module-help-menu-button/)
    expect(process.match(/data-testid="process-module-help-open-button"/g) ?? []).toHaveLength(0)
    expect(port).not.toContain('port-module-tour-open-button')
    expect(portTour).not.toMatch(/右键、拖拽|长按菜单|打开当前端口浮窗/)
    expect(drawerContent).not.toMatch(/morph-record|mode === ['"]floating['"]/)
    expect(windows).not.toContain('window-module-tour-open-button')
    expect(exampleE2e).not.toMatch(/monitor-toolbar|topology-local-float-button|port-popout-(?:card|click|resize|promote)|demotes back to a floating record/)
    expect(exampleE2e.match(/getByTestId\('port-popout-demote-action'\)\)\.toHaveCount\(0\)/g)).toHaveLength(2)
    expect(visualPolishE2e).not.toMatch(/monitor-toolbar|topology-local-float-button|port-popout-(?:titlebar|body|resize|promote|demote-action)/)
  })

  it('keeps release verification and documentation on the 13-surface BrowserWindow contract', () => {
    const electronMatrix = source('scripts/verify-release-electron-matrix.mjs')
    const sourceCandidate = source('scripts/verify-release-source-candidate.mjs')
    const performance = source('scripts/verify-r9-floating-surface-performance.mjs')
    const rssBench = source('scripts/bench-popout-bw-rss.mjs')
    const featureDeletion = source('scripts/check-no-feature-deletion.mjs')
    const exampleE2e = source('e2e/example.spec.ts')
    const featureFlags = source('src/shared/feature-flags.ts')
    const zh = source('src/renderer/i18n/zh-CN.json')
    const en = source('src/renderer/i18n/en-US.json')
    const documentation = source('docs/r8/popout-browserwindow.md')
    const drawerDocumentation = source('docs/r8/drawer-system.md')
    const portDocumentation = source('docs/r8/port-popout.md')
    const statusbarDocumentation = source('docs/r8/statusbar.md')
    const zIndexDocumentation = source('docs/r8/popout-zindex-tokens.md')

    for (const verifier of [electronMatrix, sourceCandidate]) {
      expect(verifier).toContain('thirteen-surface-registry')
      expect(verifier).toContain('retired-presentation-rejection')
      expect(verifier).not.toMatch(/fifteen-surface-registry|focus-float-no-browserwindow|responsive-presentation-matrix|transition-failure-rollback/)
    }
    expect(performance).not.toMatch(/LOCAL_FLOAT_BUTTON_SELECTOR|LOCAL_FOCUS|localFocus|regular-local-focus|waitForLocalPresentation|dock-focus-float-dock|resizePointerToPaint/)
    expect(performance).not.toMatch(/async function nextCommittedPaint|webContents\.executeJavaScript\([\s\S]{0,500}requestAnimationFrame/)
    expect(performance.match(/topology-local-float-button/g)).toHaveLength(1)
    expect(performance).toContain('TOPOLOGY_BROWSERWINDOW_ACTION_SAMPLE_COUNT')
    expect(performance).toContain('waitForSecondCommittedSurfaceFrame')
    expect(performance).toContain('assertCommittedFrameProductionPathsSelfTest')
    expect(performance).toContain('second committed independent-renderer frame')
    expect(rssBench).not.toContain('port-popout.html')
    expect(rssBench).toContain('r8PanelPopout=port-detail')
    expect(rssBench).toContain('waitForCommittedPortDetailFrame')
    expect(rssBench).toContain('refreshPopoutReadiness')
    expect(rssBench).toContain('contentBounds')
    expect(rssBench).toContain('viewportMatches')
    expect(rssBench).toContain('panel-popout-content-ready')
    expect(rssBench).toMatch(/refreshPopoutReadiness\(electronApp, popouts\.slice\(0, 3\)\)[\s\S]{0,300}firstThreeMetrics = await collectMetrics/)
    expect(rssBench).toMatch(/refreshPopoutReadiness\(electronApp, popouts\)[\s\S]{0,300}finalMetrics = await collectMetrics/)
    expect(featureDeletion).toContain("extractZodStringEnum(ipcSource, 'panelPopoutSurfaceSchema')")
    expect(featureDeletion).toContain('exactSetFailures')
    expect(featureDeletion).toContain('forbiddenLocalFloatPatterns')
    expect(featureDeletion).toContain("'restored-local-float'")
    expect(exampleE2e).not.toMatch(/slot: 'floating'|open-drawer-floating|drawer-floating|port-popout\.html/)
    expect(featureFlags).not.toMatch(/Five-slot drawer|bottom, floating/)
    for (const locale of [zh, en]) {
      expect(locale).not.toMatch(/"combinedOpen"|"combinedLabel"|"tourMenu"/)
    }
    expect(documentation).not.toMatch(/src\/preload\/port-popout\.ts|src\/renderer\/port-popout\.tsx|cap of eight|dedicated `port-popout` renderer/)
    expect(documentation).toContain('13 detachable')
    expect(documentation).toContain('`index.html`')
    expect(drawerDocumentation).not.toMatch(/## Five Slots|Five simultaneous renderer slots|floating `popout\.manager`|opens the floating manager drawer/)
    expect(drawerDocumentation).toContain('## Four Active Slots')
    expect(drawerDocumentation).toContain('RIGHT `popout.manager`')
    expect(portDocumentation).toContain('clears the obsolete geometry map')
    expect(portDocumentation).not.toContain('Current startup migration retains at most one')
    expect(statusbarDocumentation).toContain('supported active BrowserWindow records')
    expect(statusbarDocumentation).not.toMatch(/renderer-side floating port popout store|BrowserWindow promotion removes the renderer floating card/)
    expect(zIndexDocumentation).toContain('There is no renderer-local port-card allocator')
    expect(zIndexDocumentation).not.toMatch(/renderer model allocates|keeping floating cards above drawers/)
  })
})
