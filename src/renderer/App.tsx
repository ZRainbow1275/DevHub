import { Profiler, Suspense, forwardRef, lazy, useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { TitleBar } from './components/layout/TitleBar'
import { Sidebar } from './components/layout/Sidebar'
import { StatusBar } from './components/layout/StatusBar'
import { ProjectList } from './components/project/ProjectList'
import { ProjectDetailPanel } from './components/project/ProjectDetailPanel'
import { AddProjectDialog } from './components/project/AddProjectDialog'
import { AutoDiscoveryDialog } from './components/project/AutoDiscoveryDialog'
import { LogPanel } from './components/log/LogPanel'
import { MonitorPanel } from './components/monitor/MonitorPanel'
import { CloseConfirmDialog } from './components/ui/CloseConfirmDialog'
import { PANEL_SPLITTER_SIZE_PX, PanelSplitter } from './components/ui/PanelSplitter'
import { useToast } from './components/ui/Toast'
import { ToastHost } from './components/notify/ToastHost'
import { InjectCountdownHost } from './components/inject/InjectCountdownModal'
import { InjectFirstTimeHost } from './components/inject/InjectFirstTimeModal'
import { RequestContinueCountdownHost } from './components/inject/RequestContinueCountdownHost'
import { dispatchRequestContinueArm, dispatchRequestContinueDisarm } from './components/inject/request-continue-events'
import { HeroStats } from './components/ui/HeroStats'
import { InitializationScreen } from './components/ui/InitializationScreen'
import { ThemeDecoration } from './components/ui/ThemeDecoration'
import { ErrorBoundary } from './components/ErrorBoundary'
import { KeyboardNavGroup } from './components/a11y/KeyboardNavGroup'
import { SkipLink } from './components/a11y/SkipLink'
import { useProjectRuntime, useProjects } from './hooks/useProjects'
import { useT } from './hooks/useT'
import { useTheme } from './hooks/useTheme'
import { useBreakpoint } from './hooks/useBreakpoint'
import { useDensity } from './hooks/useDensity'
import { useContainerSize } from './hooks/useContainerSize'
import { useWindowSize } from './hooks/useWindowSize'
import { useReactCommitProfiler } from './hooks/useReactCommitProfiler'
import { useRuntimeMetrics } from './hooks/useRuntimeMetrics'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import { useThemeSound } from './hooks/useThemeSound'
import { useDecoration } from './hooks/useDecoration'
import { useScannerRuntime } from './hooks/useScannerRuntime'
import { useStartupProcessActivation } from './hooks/useStartupProcessActivation'
import { useWorkspaceFocus } from './hooks/useWorkspaceFocus'
import i18n from './i18n'
import { ChevronLeftIcon, ChevronRightIcon, FolderIcon, GridIcon, LogIcon, MonitorIcon } from './components/icons'
import { R8CommandPalette } from './components/command/R8CommandPalette'
import { DrawerProvider } from './components/drawer/DrawerProvider'
import { DrawerSystemHost } from './components/drawer/DrawerSystemHost'
import { openGlobalTopologyKind, openGlobalTopologyNode } from './utils/globalTopologyNavigation'
import { resolveMainViewRoute, type MainView } from './utils/mainViewRoute'
import { canReleaseWorkbench } from './utils/workbenchRetention'
import { paletteNameSchema } from './theme/theme-language'
import type { WindowCloseRequest } from '@shared/schemas/window-close'
import {
  LAYOUT_MODE_CHANGE_EVENT,
  LAYOUT_MODE_STORAGE_KEY,
  LAYOUT_MODE_VALUES,
  type LayoutMode
} from '@shared/types'

const Dashboard = lazy(() => import('./components/dashboard/Dashboard').then(module => ({ default: module.Dashboard })))
const SettingsDialog = lazy(() => import('./components/settings/SettingsDialog').then(module => ({ default: module.SettingsDialog })))
const DevObservabilityPanel = lazy(() => import('./components/dev/DevObservabilityPanel').then(module => ({ default: module.DevObservabilityPanel })))

/** Default split percentages: left panel (project list) / right panel (content) */
const SPLIT_STORAGE_KEY = 'devhub:split-sizes'
const DEFAULT_SPLIT = [25, 75]
// Pane minimums expressed in rem so accessibility text scaling (root font-size)
// keeps the panes wide enough for CJK content instead of clipping at fixed px.
const LEFT_PANE_MIN_REM = 17.5 // ~280px @ 16px root
const RIGHT_PANE_MIN_REM = 25 // ~400px @ 16px root

function rootFontSizePx(): number {
  if (typeof window === 'undefined') return 16
  const parsed = parseFloat(getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16
}

function normalizeLayoutMode(value: unknown): LayoutMode {
  return LAYOUT_MODE_VALUES.includes(value as LayoutMode) ? value as LayoutMode : 'auto'
}

function CommitTelemetryProbe({
  id,
  recordCommit
}: {
  id: string
  recordCommit: (id: string, phase?: 'mount' | 'update') => void
}) {
  const hasMountedRef = useRef(false)

  useLayoutEffect(() => {
    const phase = hasMountedRef.current ? 'update' : 'mount'
    hasMountedRef.current = true
    recordCommit(id, phase)
  })

  return null
}

function AppContent() {
  useProjectRuntime()
  const initialRoute = useMemo(() => resolveMainViewRoute(window.location), [])
  const [showAddDialog, setShowAddDialog] = useState(false)
  // Keep the owner after first open so closing does not discard in-flight settings work.
  const [showSettings, setShowSettings] = useState<boolean | null>(null)
  const [showCloseConfirm, setShowCloseConfirm] = useState(false)
  const [closeRequest, setCloseRequest] = useState<WindowCloseRequest | null>(null)
  const [showAutoDiscovery, setShowAutoDiscovery] = useState(false)
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const [discoveredProjects, setDiscoveredProjects] = useState<Array<{ path: string; name: string; scripts: string[] }>>([])
  const [mainView, setMainView] = useState<MainView>(initialRoute.mainView)
  const workspaceFocus = useWorkspaceFocus(mainView === 'monitor')
  const [pendingMonitorTab, setPendingMonitorTab] = useState<string | null>(initialRoute.monitorTab)
  const [pendingMonitorDetail, setPendingMonitorDetail] = useState<Record<string, unknown> | null>(null)
  const [pendingProcessBatchTagOpen, setPendingProcessBatchTagOpen] = useState(false)
  const [pendingWindowBatchFocusFiltered, setPendingWindowBatchFocusFiltered] = useState(false)
  const [projectDetailId, setProjectDetailId] = useState<string | null>(null)
  const [layoutModePreference, setLayoutModePreference] = useState<LayoutMode>(() => normalizeLayoutMode(localStorage.getItem(LAYOUT_MODE_STORAGE_KEY)))
  const [initDismissed, setInitDismissed] = useState(false)
  const commandPaletteReturnFocusRef = useRef<HTMLElement | null>(null)
  const { projects, selectedProject, selectedProjectId, addProject, startProject, stopProject } = useProjects()
  const detailProject = useMemo(
    () => projects.find(project => project.id === projectDetailId) ?? null,
    [projectDetailId, projects],
  )
  const { showToast } = useToast()
  const { t, locale } = useT()
  useEffect(() => {
    let active = true
    let unsubscribe: (() => void) | undefined

    void import('./utils/aiTaskNotificationNavigation')
      .then(({ subscribeAITaskNotificationNavigation }) => {
        if (active) unsubscribe = subscribeAITaskNotificationNavigation({ showToast, t })
      })
      .catch((error) => {
        if (active) console.error('Failed to subscribe to AI task notification navigation:', error)
      })

    return () => {
      active = false
      unsubscribe?.()
    }
  }, [showToast, t])
  const { theme, setTheme } = useTheme()
  const themeDecoration = useDecoration()
  useThemeSound(theme)
  useBreakpoint() // Set data-breakpoint on <html> based on window width
  useDensity() // Set data-density on <html> from settings
  const shellRef = useRef<HTMLDivElement>(null)
  const shellSize = useContainerSize(shellRef)
  const windowSize = useWindowSize()
  const responsiveWidth = shellSize.width > 0 ? shellSize.width : windowSize.width

  // Track the document root font-size so pane minimums (defined in rem) respect
  // accessibility text scaling. Recompute whenever the window size changes.
  const [remPx, setRemPx] = useState(() => rootFontSizePx())
  useEffect(() => {
    setRemPx(rootFontSizePx())
  }, [windowSize.width, windowSize.height])
  const splitMinSizes = useMemo(
    () => [Math.round(LEFT_PANE_MIN_REM * remPx), Math.round(RIGHT_PANE_MIN_REM * remPx)],
    [remPx]
  )
  const splitStackBelow = splitMinSizes.reduce((total, size) => total + size, PANEL_SPLITTER_SIZE_PX)
  const automaticShellMode = responsiveWidth < 900 ? 'stacked' : 'split'
  const shellMode = layoutModePreference === 'auto' ? automaticShellMode : layoutModePreference
  const mainViewTabRefs = useRef<Record<MainView, HTMLButtonElement | null>>({
    logs: null,
    monitor: null,
    dashboard: null
  })
  const viewToggleHeaderRef = useRef<HTMLDivElement>(null)
  const [mainViewUnderlineStyle, setMainViewUnderlineStyle] = useState<{ left: number; width: number }>({ left: 16, width: 64 })

  const recomputeUnderline = useCallback(() => {
    const target = mainViewTabRefs.current[mainView]
    const header = viewToggleHeaderRef.current
    if (!target || !header) return
    // Measure the active tab relative to the (position: relative) header so the
    // indicator stays aligned regardless of the nav group's horizontal scroll
    // offset (the tab strip is overflow-x-auto). offsetLeft would ignore that
    // scroll and drift; bounding-rect deltas account for it and are sub-pixel
    // accurate for CJK label widths.
    const headerRect = header.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    setMainViewUnderlineStyle({
      left: targetRect.left - headerRect.left,
      width: targetRect.width
    })
  }, [mainView])

  useLayoutEffect(() => {
    recomputeUnderline()
  }, [recomputeUnderline, responsiveWidth])

  // Web fonts (and CJK fallbacks) can swap in after first paint, changing tab
  // label widths without resizing the header box — recompute once fonts settle
  // so the indicator matches the final laid-out tab.
  useEffect(() => {
    if (!document.fonts?.ready) return
    let active = true
    void document.fonts.ready.then(() => { if (active) recomputeUnderline() })
    return () => { active = false }
  }, [recomputeUnderline])

  // The shell width (responsiveWidth) does not change when the user drags the
  // PanelSplitter or resizes the sidebar, so observe the tab-strip header itself
  // and recompute the active underline whenever its box changes. Also observe
  // the active tab button so a label-width change (font swap, i18n) realigns the
  // indicator even when the header box is unchanged.
  useEffect(() => {
    const node = viewToggleHeaderRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => recomputeUnderline())
    observer.observe(node)
    const activeTab = mainViewTabRefs.current[mainView]
    if (activeTab) observer.observe(activeTab)
    return () => observer.disconnect()
  }, [recomputeUnderline, mainView])
  const openTopologyGlobal = useCallback(() => {
    setPendingMonitorTab('topology')
    setMainView('monitor')
    if (window.location.hash !== '#/monitor/topology') {
      window.history.replaceState(null, '', '#/monitor/topology')
    }
  }, [])

  const openDashboard = useCallback(() => {
    setMainView('dashboard')
    if (window.location.hash !== '#/dashboard') {
      window.history.replaceState(null, '', '#/dashboard')
    }
  }, [])

  const rememberCommandPaletteFocus = useCallback(() => {
    commandPaletteReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }, [])

  const restoreCommandPaletteFocus = useCallback(() => {
    const target = commandPaletteReturnFocusRef.current
    if (target?.isConnected) {
      window.setTimeout(() => target.focus({ preventScroll: true }), 0)
    }
  }, [])

  const openCommandPalette = useCallback(() => {
    rememberCommandPaletteFocus()
    setShowCommandPalette(true)
  }, [rememberCommandPaletteFocus])

  const hideCommandPalette = useCallback(() => {
    setShowCommandPalette(false)
  }, [])

  const toggleCommandPalette = useCallback(() => {
    if (showCommandPalette) {
      hideCommandPalette()
      restoreCommandPaletteFocus()
      return
    }
    openCommandPalette()
  }, [hideCommandPalette, openCommandPalette, restoreCommandPaletteFocus, showCommandPalette])

  const globalShortcuts = useMemo(() => [
    {
      id: 'command.palette.toggle',
      keys: ['Ctrl+K', 'Meta+K'],
      handler: toggleCommandPalette
    },
    {
      id: 'topology.global.open',
      keys: ['Ctrl+T', 'Meta+T'],
      handler: openTopologyGlobal
    }
  ], [openTopologyGlobal, toggleCommandPalette])
  useGlobalShortcuts(globalShortcuts)

  useEffect(() => {
    const applyLayoutMode = (mode: LayoutMode) => {
      setLayoutModePreference(mode)
      localStorage.setItem(LAYOUT_MODE_STORAGE_KEY, mode)
    }

    let disposed = false
    const storedMode = normalizeLayoutMode(localStorage.getItem(LAYOUT_MODE_STORAGE_KEY))
    applyLayoutMode(storedMode)

    void window.devhub?.settings?.get?.()
      .then((settings) => {
        if (!disposed) {
          applyLayoutMode(normalizeLayoutMode(settings?.appearance.layoutMode))
        }
      })
      .catch(() => undefined)

    const handleLayoutModeChange = (event: Event) => {
      applyLayoutMode(normalizeLayoutMode((event as CustomEvent<unknown>).detail))
    }
    window.addEventListener(LAYOUT_MODE_CHANGE_EVENT, handleLayoutModeChange)

    return () => {
      disposed = true
      window.removeEventListener(LAYOUT_MODE_CHANGE_EVENT, handleLayoutModeChange)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.responsiveDensity = shellSize.density
  }, [shellSize.density])

  useEffect(() => {
    const openMonitor = (event: Event) => {
      const detail = (event as CustomEvent<Record<string, unknown>>).detail
      const tab = detail?.tab
      if (typeof tab === 'string') {
        setPendingMonitorTab(tab)
        const { tab: _tab, ...selection } = detail
        setPendingMonitorDetail(Object.keys(selection).length > 0 ? selection : null)
      }
      setMainView('monitor')
    }
    const openLogs = () => setMainView('logs')
    const openDashboardEvent = () => openDashboard()
    const openTopology = () => openTopologyGlobal()
    const applyHashRoute = () => {
      const params = new URLSearchParams(window.location.search)
      if (params.get('surface') === 'monitor' || window.location.pathname.endsWith('/monitor')) setMainView('monitor')
      if (window.location.hash === '#/dashboard' || window.location.pathname.endsWith('/dashboard')) openDashboard()
      if (
        window.location.hash === '#/topology/global'
        || window.location.hash === '#/monitor/topology'
        || window.location.pathname.endsWith('/topology/global')
      ) openTopologyGlobal()
    }
    const unsubscribeCommandEvents = window.devhub?.r8?.command?.onEvent?.((event) => {
      if (event.type === 'monitor-navigate') {
        setPendingMonitorTab(event.tab ?? null)
        setPendingMonitorDetail(event.detail ?? null)
        setMainView('monitor')
      }
      if (event.type === 'topology-navigate') {
        if (event.selectedNodeId) openGlobalTopologyNode(event.selectedNodeId, event.scope && event.targetIds
          ? { scope: event.scope, targetIds: event.targetIds }
          : undefined)
        if (event.graphKind) openGlobalTopologyKind(event.graphKind)
        openTopologyGlobal()
      }
      if (event.type === 'dashboard-open') openDashboard()
      if (event.type === 'settings-open') setShowSettings(true)
      if (event.type === 'theme-apply') {
        const parsedTheme = paletteNameSchema.safeParse(event.theme)
        if (parsedTheme.success) {
          void setTheme(parsedTheme.data).catch(() => undefined)
        }
      }
      if (event.type === 'dashboard-apply-layout') {
        openDashboard()
        window.dispatchEvent(new CustomEvent('devhub:dashboard-apply-layout', { detail: { layoutName: event.layoutName } }))
      }
      if (event.type === 'protocol-open' && event.uri) {
        void window.devhub.r8.command.resolveUri(event.uri)
          .then((resolved) => {
            if (resolved.monitor === 'monitor') {
              setPendingMonitorTab(resolved.panel ?? null)
              setMainView('monitor')
            }
          })
          .catch(() => undefined)
      }
      if (event.type === 'process-view-mode') {
        setMainView('monitor')
        window.dispatchEvent(new CustomEvent('devhub:process-view-mode', { detail: { mode: event.mode } }))
      }
      if (event.type === 'process-batch-tag-open') {
        setPendingMonitorTab('process')
        setPendingProcessBatchTagOpen(true)
        setMainView('monitor')
      }
      // source: 02-spec §6 — scan-mode toggle entry point #2 (command palette). Forward to the
      // scan-mode store via a DOM event so the toolbar toggle + context menu stay in sync.
      if (event.type === 'process-scan-mode-toggle') {
        setPendingMonitorTab('process')
        setMainView('monitor')
        window.dispatchEvent(new CustomEvent('devhub:process-scan-mode-toggle'))
      }
      if (event.type === 'window-batch-focus-filtered') {
        setPendingMonitorTab('window')
        setPendingWindowBatchFocusFiltered(true)
        setMainView('monitor')
      }
      // source: 0602/05-spec §6 — F4 Tabs command-palette entry points. Navigate to the Tabs sub-tab,
      // then forward a DOM event the TabsView listens for (create / capture-current / batch-relaunch).
      if (event.type === 'tabs-create-workset') {
        setPendingMonitorTab('tabs')
        setMainView('monitor')
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('devhub:tabs-create-workset')), 0)
      }
      if (event.type === 'tabs-capture-current') {
        setPendingMonitorTab('tabs')
        setMainView('monitor')
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('devhub:tabs-capture-current')), 0)
      }
      if (event.type === 'tabs-batch-relaunch') {
        setPendingMonitorTab('tabs')
        setMainView('monitor')
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('devhub:tabs-batch-relaunch')), 0)
      }
      // source: 0602/04-spec §6 entry #2 — F3 Profile command-palette entry points (profile.open/new/launch).
      // Mirror the tabs-*/request-continue-* routing: navigate to the monitor 'profile' sub-tab, then for
      // new/launch fire the DOM event ProfileManager listens for (open editor on new; focus launcher on launch).
      if (event.type === 'profile-open') {
        setPendingMonitorTab('profile')
        setMainView('monitor')
      }
      if (event.type === 'profile-new') {
        setPendingMonitorTab('profile')
        setMainView('monitor')
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('devhub:profile-new')), 0)
      }
      if (event.type === 'profile-launch') {
        setPendingMonitorTab('profile')
        setMainView('monitor')
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('devhub:profile-launch')), 0)
      }
      // source: 0602/01-spec §3.8/§5 — entry point #3: command-palette 请继续 arm/disarm. Navigate to the
      // AI-task tab (where the per-task toggle + first-time consent live) and fire the DOM event the view
      // listens for. User config/consent is still enforced by the in-tab toggle / backend.
      if (event.type === 'request-continue-arm') {
        setPendingMonitorTab('ai-task')
        setMainView('monitor')
        window.setTimeout(() => dispatchRequestContinueArm('command-palette', event.taskKey), 0)
      }
      if (event.type === 'request-continue-disarm') {
        setPendingMonitorTab('ai-task')
        setMainView('monitor')
        window.setTimeout(() => dispatchRequestContinueDisarm('command-palette', event.taskKey), 0)
      }
    })

    window.addEventListener('hashchange', applyHashRoute)
    window.addEventListener('devhub:open-monitor', openMonitor)
    window.addEventListener('devhub:open-logs', openLogs)
    window.addEventListener('devhub:open-dashboard', openDashboardEvent)
    window.addEventListener('devhub:open-topology-global', openTopology)
    window.addEventListener('devhub:open-command-palette', openCommandPalette)
    return () => {
      unsubscribeCommandEvents?.()
      window.removeEventListener('hashchange', applyHashRoute)
      window.removeEventListener('devhub:open-monitor', openMonitor)
      window.removeEventListener('devhub:open-logs', openLogs)
      window.removeEventListener('devhub:open-dashboard', openDashboardEvent)
      window.removeEventListener('devhub:open-topology-global', openTopology)
      window.removeEventListener('devhub:open-command-palette', openCommandPalette)
    }
  }, [openCommandPalette, openDashboard, openTopologyGlobal, setTheme])

  useEffect(() => {
    if (mainView !== 'monitor' || !pendingMonitorTab) return
    window.dispatchEvent(new CustomEvent('devhub:monitor-navigate', {
      detail: { tab: pendingMonitorTab, ...(pendingMonitorDetail ?? {}) }
    }))
    setPendingMonitorTab(null)
    setPendingMonitorDetail(null)
  }, [mainView, pendingMonitorDetail, pendingMonitorTab])

  useEffect(() => {
    if (mainView !== 'monitor' || !pendingProcessBatchTagOpen) return
    window.dispatchEvent(new CustomEvent('devhub:process-batch-tag-open'))
    setPendingProcessBatchTagOpen(false)
  }, [mainView, pendingProcessBatchTagOpen])

  useEffect(() => {
    if (mainView !== 'monitor' || !pendingWindowBatchFocusFiltered) return
    window.dispatchEvent(new CustomEvent('devhub:window-batch-focus-filtered'))
    setPendingWindowBatchFocusFiltered(false)
  }, [mainView, pendingWindowBatchFocusFiltered])

  const scannerInitStatus = useScannerRuntime()

  // Auto-dismiss init screen after a timeout (max 5 seconds)
  useEffect(() => {
    if (scannerInitStatus === 'ready' || initDismissed) return
    const timer = setTimeout(() => {
      setInitDismissed(true)
    }, 5000)
    return () => clearTimeout(timer)
  }, [scannerInitStatus, initDismissed])

  // Show init screen only during initial loading (not after first ready)
  const showInitScreen = scannerInitStatus === 'loading' && !initDismissed
  const restoredProcessStartup = useStartupProcessActivation(!showInitScreen)

  const handleAddProject = useCallback(async (path: string) => {
    try {
      await addProject(path)
      showToast('success', t('app.projectAdded'))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('app.projectAddFailed'))
      throw error
    }
  }, [addProject, showToast, t])

  // 监听首次启动项目自动发现
  useEffect(() => {
    if (!window.devhub?.projects?.onAutoDiscovered) return

    const unsubscribe = window.devhub.projects.onAutoDiscovered((projects) => {
      if (projects.length > 0) {
        setDiscoveredProjects(projects)
        setShowAutoDiscovery(true)
      }
    })
    return unsubscribe
  }, [])

  const handleAutoDiscoveryImport = useCallback(async (projects: Array<{ path: string; name: string; scripts: string[] }>) => {
    let successCount = 0
    for (const project of projects) {
      try {
        await addProject(project.path)
        successCount++
      } catch {
        // Skip projects that fail to add
      }
    }
    if (successCount > 0) {
      const failedCount = projects.length - successCount
      showToast('success', String(i18n.t(
        failedCount > 0 ? 'app.importedWithFailures' : 'app.imported',
        { lng: locale, success: successCount, failed: failedCount },
      )))
    } else {
      showToast('error', t('app.importFailed'))
    }
    setShowAutoDiscovery(false)
    setDiscoveredProjects([])
  }, [addProject, locale, showToast, t])

  // 监听窗口关闭确认事件 - window.devhub 在非 Electron 环境下不存在
  useEffect(() => {
    if (!window.devhub?.window?.onCloseConfirm) return

    const unsubscribe = window.devhub.window.onCloseConfirm(request => {
      setCloseRequest(request)
      setShowCloseConfirm(true)
    })
    const unsubscribeResult = window.devhub.window.onCloseResult?.(result => {
      if (result.status === 'failed') showToast('error', result.error ?? t('common.failed'))
    })
    return () => {
      unsubscribe()
      unsubscribeResult?.()
    }
  }, [showToast, t])

  useLayoutEffect(() => window.devhub?.window?.onWorkbenchCheckout?.(() => (
    !showInitScreen && !showAddDialog && !showSettings && !showAutoDiscovery &&
    !showCommandPalette && projectDetailId === null &&
    !document.querySelector('[role="dialog"][aria-modal="true"]:not([aria-labelledby="close-confirm-dialog-title"])') &&
    canReleaseWorkbench()
  )), [showInitScreen, showAddDialog, showSettings, showAutoDiscovery, showCommandPalette, projectDetailId])

  const closeConfirmDialog = (
    <CloseConfirmDialog
      key="window-close-confirm"
      isOpen={showCloseConfirm}
      request={closeRequest}
      onClose={() => { setShowCloseConfirm(false); setCloseRequest(null) }}
    />
  )

  // Fixed chrome must not scroll when focus/scrollIntoView encounters decorative overflow.
  if (showInitScreen) {
    return (
      <div className="h-screen flex flex-col bg-surface-950 text-text-primary overflow-clip">
        <SkipLink />
        <ThemeDecoration config={themeDecoration.config} position="global-background" />
        <TitleBar decorationConfig={themeDecoration.config} />
        <div className="flex-1 overflow-hidden">
          <InitializationScreen onReady={() => setInitDismissed(true)} />
        </div>
        {closeConfirmDialog}
      </div>
    )
  }

  return (
    <div className="h-screen flex flex-col bg-surface-950 text-text-primary overflow-clip">
      <SkipLink />
      <ThemeDecoration config={themeDecoration.config} position="global-background" />
      <DrawerProvider>
        {/* Title Bar */}
        <TitleBar decorationConfig={themeDecoration.config} />

        {/* Main Content */}
          <div
            ref={shellRef}
            className="flex-1 min-h-0 w-full flex overflow-hidden responsive-app-shell responsive-container"
            data-layout-mode={shellMode}
            data-layout-preference={layoutModePreference}
            data-layout-breakpoint={shellSize.breakpoint}
            data-layout-density={shellSize.density}
          >
            {/* Sidebar */}
            <Sidebar
              onSettingsClick={() => setShowSettings(true)}
              focusMode={workspaceFocus.active}
              focusExpanded={!workspaceFocus.navigationCollapsed}
              onFocusExpandedChange={workspaceFocus.setNavigationExpanded}
            />

            {/* Main Area */}
            <div id="main-content" role="main" tabIndex={-1} className="flex-1 min-h-0 flex flex-col overflow-hidden main-content">
              {/* Split View -- PanelSplitter handles the resize bar */}
              <div className="flex-1 min-h-0 flex overflow-hidden">
                <PanelSplitter
                  direction="horizontal"
                  defaultSizes={DEFAULT_SPLIT}
                  minSizes={splitMinSizes}
                  storageKey={SPLIT_STORAGE_KEY}
                  stackBelow={splitStackBelow}
                  collapsedPane={workspaceFocus.projectsCollapsed ? 0 : undefined}
                  collapsedSize={48}
                >
                  {/* Left Pane: Project List */}
                  <div
                    className="h-full min-h-0 border-r-2 border-surface-700 overflow-hidden bg-surface-900/50 relative flex flex-col panel-container"
                    data-testid="project-pane"
                    data-focus-collapsed={String(workspaceFocus.projectsCollapsed)}
                    data-focus-origin={workspaceFocus.origin ?? 'regular'}
                  >
                    {/* Diagonal decoration */}
                    <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />
                    <div
                      className="relative z-[1] flex h-full min-h-0 flex-col"
                      aria-hidden={workspaceFocus.projectsCollapsed}
                      style={{
                        visibility: workspaceFocus.projectsCollapsed ? 'hidden' : 'visible',
                        pointerEvents: workspaceFocus.projectsCollapsed ? 'none' : undefined
                      }}
                    >
                      {/* Hero Stats */}
                      <HeroStats />
                      {/* Project List */}
                      <div className="flex-1 min-h-0 overflow-hidden">
                        <ProjectList
                          onAddProject={() => setShowAddDialog(true)}
                          onShowProjectDetail={project => setProjectDetailId(project.id)}
                          decorationConfig={themeDecoration.config}
                        />
                      </div>
                    </div>

                    {workspaceFocus.active && !workspaceFocus.projectsCollapsed && (
                      <button
                        type="button"
                        className="absolute right-2 top-2 z-20 flex h-8 w-8 items-center justify-center border border-surface-600 bg-surface-900/95 text-text-muted shadow-sm hover:border-accent hover:text-accent radius-sm"
                        aria-label={t('nav.collapseProjects')}
                        title={t('nav.collapseProjects')}
                        onClick={() => workspaceFocus.setProjectsExpanded(false)}
                        data-testid="project-pane-collapse"
                      >
                        <ChevronLeftIcon size={15} />
                      </button>
                    )}

                    {workspaceFocus.projectsCollapsed && (
                      <button
                        type="button"
                        className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 border-l-2 border-accent/70 bg-surface-900/95 text-text-muted hover:bg-surface-800 hover:text-accent"
                        aria-label={t('nav.expandProjects')}
                        title={t('nav.expandProjects')}
                        onClick={() => workspaceFocus.setProjectsExpanded(true)}
                        data-testid="project-pane-expand"
                      >
                        <FolderIcon size={17} />
                        <span
                          className="text-[10px] font-bold uppercase tracking-[0.18em]"
                          style={{ writingMode: 'vertical-rl' }}
                        >
                          {t('nav.projects')}
                        </span>
                        <ChevronRightIcon size={14} />
                      </button>
                    )}
                  </div>

                  {/* Right Pane: Log / Monitor */}
                  <div className="h-full min-h-0 overflow-hidden flex flex-col relative panel-container">
                    {/* View Toggle Header */}
                    <div ref={viewToggleHeaderRef} className="flex-shrink-0 px-4 py-2 border-b-2 border-surface-700 bg-surface-900 flex items-center gap-1 relative z-10 min-w-0">
                      {/* Diagonal decoration */}
                      <div className="absolute inset-0 deco-diagonal opacity-5 pointer-events-none" />
                      <ThemeDecoration config={themeDecoration.config} position="header" />

                      <KeyboardNavGroup ariaLabel={t('nav.main', 'Main view navigation')} className="flex flex-nowrap items-center gap-1 relative z-10 min-w-0 overflow-x-auto">
                        <ViewToggleButton
                          ref={el => { mainViewTabRefs.current['dashboard'] = el }}
                          active={mainView === 'dashboard'}
                          onClick={openDashboard}
                          icon={<GridIcon size={16} />}
                          label={t('nav.dashboard')}
                          testId="nav-dashboard"
                        />
                        <ViewToggleButton
                          ref={el => { mainViewTabRefs.current['monitor'] = el }}
                          active={mainView === 'monitor'}
                          onClick={() => setMainView('monitor')}
                          icon={<MonitorIcon size={16} />}
                          label={t('nav.monitor')}
                          testId="nav-monitor"
                        />
                        <ViewToggleButton
                          ref={el => { mainViewTabRefs.current['logs'] = el }}
                          active={mainView === 'logs'}
                          onClick={() => setMainView('logs')}
                          icon={<LogIcon size={16} />}
                          label={t('nav.logs')}
                          testId="nav-logs"
                        />
                      </KeyboardNavGroup>

                      {/* Active indicator line */}
                      <div
                        className="absolute bottom-0 h-0.5 bg-accent content-tab-indicator-transition"
                        style={mainViewUnderlineStyle}
                      />
                    </div>

                    <DrawerSystemHost>
                    {/* View Content */}
                    <div className="flex-1 min-h-0 overflow-hidden relative">
                      {/* Diagonal decoration */}
                      <div className="absolute inset-0 deco-diagonal opacity-3 pointer-events-none" />
                      <ThemeDecoration config={themeDecoration.config} position="detail-panel-background" />
                      <div
                        key={mainView}
                        className="resident-switch-cue pointer-events-none"
                        data-testid="main-view-switch-cue"
                        data-active-view={mainView}
                        aria-hidden="true"
                      />

                      {mainView === 'logs' && (
                        <div
                          className="h-full min-h-0 content-switch-enter"
                          data-testid="main-view-logs-layer"
                          data-active="true"
                        >
                          <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-text-muted">{t('app.logsError')}</div>}>
                            <LogPanel
                              projectId={selectedProjectId}
                              projectName={selectedProject?.name || ''}
                            />
                          </ErrorBoundary>
                        </div>
                      )}
                      {mainView === 'dashboard' && (
                        <div
                          className="h-full min-h-0 content-switch-enter"
                          data-testid="main-view-dashboard-layer"
                          data-active="true"
                        >
                          <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-text-muted">{t('app.dashboardError')}</div>}>
                            <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-text-muted" role="status">{t('common.loading')}</div>}>
                              <Dashboard />
                            </Suspense>
                          </ErrorBoundary>
                        </div>
                      )}
                      <div
                        className={mainView === 'monitor' ? 'h-full min-h-0' : 'invisible pointer-events-none absolute inset-0'}
                        style={mainView === 'monitor' ? undefined : { contentVisibility: 'hidden' }}
                        data-testid="main-view-monitor-layer"
                        data-active={mainView === 'monitor'}
                        data-presentation-resident={mainView !== 'monitor'}
                      >
                        <ErrorBoundary fallback={<div className="flex items-center justify-center h-full text-text-muted">{t('app.monitorError')}</div>}>
                          <MonitorPanel initialTab={pendingMonitorTab} active={mainView === 'monitor' && !detailProject} skipAutomaticProcessTour={restoredProcessStartup} />
                        </ErrorBoundary>
                      </div>
                    </div>
                    {detailProject ? (
                      <div
                        key={detailProject.id}
                        data-testid="project-detail-layer"
                        className="absolute inset-0 z-20 min-h-0 overflow-hidden bg-surface-900 content-switch-enter"
                      >
                        <ProjectDetailPanel
                          project={detailProject}
                          onClose={() => setProjectDetailId(null)}
                          onStart={(script) => {
                            void startProject(detailProject.id, script).catch(error => {
                              showToast('error', error instanceof Error ? error.message : t('project.list.startFailed'))
                            })
                          }}
                          onStop={() => {
                            void stopProject(detailProject.id).catch(error => {
                              showToast('error', error instanceof Error ? error.message : t('project.list.stopFailed'))
                            })
                          }}
                        />
                      </div>
                    ) : null}
                    </DrawerSystemHost>
                  </div>
                </PanelSplitter>
              </div>
            </div>
          </div>

          {/* Status Bar */}
          <StatusBar onTopologyClick={openTopologyGlobal} decorationConfig={themeDecoration.config} />
      </DrawerProvider>
      <ToastHost />
      <InjectCountdownHost />
      <InjectFirstTimeHost />
      <RequestContinueCountdownHost />

      <R8CommandPalette
        open={showCommandPalette}
        onClose={hideCommandPalette}
        returnFocusTo={commandPaletteReturnFocusRef.current}
      />

      {/* Add Project Dialog */}
      <AddProjectDialog
        isOpen={showAddDialog}
        onClose={() => setShowAddDialog(false)}
        onAdd={handleAddProject}
      />

      {/* Settings Panel */}
      {showSettings !== null && (
        <Suspense fallback={<span role="status" className="sr-only">{t('common.loading')}</span>}>
          <SettingsDialog isOpen={showSettings} onClose={() => setShowSettings(false)} />
        </Suspense>
      )}

      {/* Auto Discovery Dialog */}
      <AutoDiscoveryDialog
        isOpen={showAutoDiscovery}
        projects={discoveredProjects}
        onImport={handleAutoDiscoveryImport}
        onClose={() => {
          setShowAutoDiscovery(false)
          setDiscoveredProjects([])
        }}
      />

      {/* Close Confirm Dialog */}
      {closeConfirmDialog}
    </div>
  )
}

// View Toggle Button Component with Soviet styling
const ViewToggleButton = forwardRef<HTMLButtonElement, {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  testId?: string
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick' | 'type'>>(function ViewToggleButton(
  { active, onClick, icon, label, testId, ...buttonProps },
  ref
) {
  return (
    <button
      ref={ref}
      {...buttonProps}
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-pressed={active}
      title={label}
      aria-label={label}
      className={`
        flex items-center gap-2 px-3 py-1.5 text-sm font-medium content-tab-transition relative z-10
        border-l-2 whitespace-nowrap min-w-max flex-shrink-0
        ${active
          ? 'bg-accent/15 text-accent border-accent'
          : 'text-text-secondary hover:bg-surface-800 hover:text-text-primary border-transparent hover:border-surface-500'
        }
       radius-sm`}
    >
      <span className={`inline-flex min-[960px]:hidden ${active ? 'text-accent' : 'text-text-muted'}`}>{icon}</span>
      <span
        className="uppercase tracking-wide whitespace-nowrap text-xs hidden min-[960px]:inline min-[1280px]:hidden"
        style={{ fontFamily: 'var(--font-display)' }}
      >
        {label}
      </span>
      <span className="hidden min-[1280px]:inline-flex min-[1280px]:items-center min-[1280px]:gap-2">
        <span className={active ? 'text-accent' : 'text-text-muted'}>{icon}</span>
        <span
          className="uppercase tracking-wide whitespace-nowrap text-xs"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          {label}
        </span>
      </span>
    </button>
  )
})

function AppWithDevObservability() {
  const { showToast } = useToast()
  const { t, locale } = useT()
  // Preserve the selected tab on close without loading the panel on a cold launch.
  const [showDevObservability, setShowDevObservability] = useState<boolean | null>(null)
  const closeDevObservability = useCallback(() => {
    setShowDevObservability(current => current === null ? null : false)
  }, [])
  const observabilityEnabled = Boolean(window.devhub?.devObs || window.devhub?.r8?.obs)
  const observabilityActive = observabilityEnabled && showDevObservability === true
  const devMetricsEnabled = Boolean(window.devhub?.devObs)
  const devMetricsActive = devMetricsEnabled && observabilityActive
  const reactCommitProfiler = useReactCommitProfiler()
  const runtimeMetrics = useRuntimeMetrics({
    enabled: observabilityActive,
    getReactCommitReport: reactCommitProfiler.getReport,
    resetReactCommitReport: reactCommitProfiler.reset
  })

  useEffect(() => {
    if (!observabilityEnabled) {
      closeDevObservability()
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const lowerKey = event.key.toLowerCase()
      const pressedPrimary = event.ctrlKey && event.shiftKey && lowerKey === 'd'
      const pressedFallback = event.ctrlKey && event.altKey && lowerKey === 'd'

      if (!pressedPrimary && !pressedFallback) {
        if (event.key === 'Escape') {
          closeDevObservability()
        }
        return
      }

      const target = event.target as HTMLElement | null
      const tagName = target?.tagName?.toLowerCase()
      if (tagName && ['input', 'textarea', 'select'].includes(tagName)) {
        return
      }

      event.preventDefault()
      setShowDevObservability((current) => !current)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [closeDevObservability, observabilityEnabled])

  useEffect(() => {
    if (!observabilityEnabled) {
      return
    }

    const applyHashRoute = () => {
      if (window.location.hash === '#/observability' || window.location.pathname.endsWith('/observability')) {
        setShowDevObservability(true)
      }
    }

    applyHashRoute()
    window.addEventListener('hashchange', applyHashRoute)
    return () => window.removeEventListener('hashchange', applyHashRoute)
  }, [observabilityEnabled])

  const handleExport = useCallback(async () => {
    try {
      const result = await runtimeMetrics.exportBundle()
      showToast('success', String(i18n.t('observability.bundleExported', { lng: locale, path: result.path })))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('observability.bundleExportFailed'))
    }
  }, [locale, runtimeMetrics, showToast, t])

  const handleReset = useCallback(async () => {
    try {
      await runtimeMetrics.resetMetrics()
      showToast('success', t('observability.resetSuccess'))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('observability.resetFailed'))
    }
  }, [runtimeMetrics, showToast, t])

  const handleObservationExport = useCallback(async (format: 'json' | 'csv') => {
    try {
      const result = await runtimeMetrics.exportSnapshot(format)
      showToast('success', t('observability.exported', 'Observability {{format}} exported to {{path}}')
        .replace('{{format}}', format.toUpperCase())
        .replace('{{path}}', result.filePath))
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : t('observability.exportFailed', 'Observability export failed'))
    }
  }, [runtimeMetrics, showToast, t])

  const profiledContent = (
    <Profiler id="app-root" onRender={(...args) => {
      if (devMetricsActive) reactCommitProfiler.onRender(...args)
    }}>
      <AppContent />
      {devMetricsActive ? (
        <CommitTelemetryProbe id="app-root" recordCommit={reactCommitProfiler.recordCommit} />
      ) : null}
    </Profiler>
  )

  return (
    <>
      {profiledContent}
      {showDevObservability !== null && (
        <ErrorBoundary fallbackRender={({ error }) => observabilityActive ? (
          <div className="fixed right-4 top-4 z-[70] max-w-sm break-words border border-error bg-surface-950 p-4 text-sm text-error" role="alert">
            <p>{t('dev.observability.header.title')}: {error.message}</p>
            <button type="button" className="btn-secondary mt-3" onClick={closeDevObservability}>{t('common.close')}</button>
          </div>
        ) : null}>
          <Suspense fallback={observabilityActive ? (
            <div className="fixed right-4 top-4 z-[70] bg-surface-950 p-4 text-sm text-text-muted" role="status">{t('common.loading')}</div>
          ) : null}>
            <DevObservabilityPanel
              devMetricsEnabled={devMetricsEnabled}
              error={runtimeMetrics.error}
              hotkeyLabel="Ctrl+Shift+D / Ctrl+Alt+D"
              isRefreshing={runtimeMetrics.isRefreshing}
              onClose={closeDevObservability}
              onExport={() => { void handleExport() }}
              onExportObservationCsv={() => { void handleObservationExport('csv') }}
              onExportObservationJson={() => { void handleObservationExport('json') }}
              onRefresh={() => { void runtimeMetrics.refresh() }}
              onReset={() => { void handleReset() }}
              observabilitySnapshot={runtimeMetrics.observabilitySnapshot}
              open={observabilityActive}
              snapshot={runtimeMetrics.snapshot}
              subscribeObservability={runtimeMetrics.subscribeObservability}
              throttleReport={runtimeMetrics.throttleReport}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  )
}

export default AppWithDevObservability
