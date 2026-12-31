import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useProjectStore } from '../../stores/projectStore'
import { useDrawerStore } from '../../stores/drawerStore'
import { useProcessStore } from '../../stores/processStore'
import { usePortStore } from '../../stores/portStore'
import { useWindowStore } from '../../stores/windowStore'
import { useAITaskStore } from '../../stores/aiTaskStore'
import { commitProjectMutation, useProjects } from '../../hooks/useProjects'
import { useWindowSize } from '../../hooks/useWindowSize'
import { useT } from '../../hooks/useT'
import { useWorkbenchRetention } from '../../utils/workbenchRetention'
import { useToast } from '../ui/Toast'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ContextMenu } from '../ui/ContextMenu'
import { BUILTIN_DRAWER_CONTENTS, DRAWER_SLOTS, type ActiveDrawerSlot } from '../drawer/drawer-model'
import { FolderIcon, TagIcon, GroupIcon, GearIcon, ChevronLeftIcon, ChevronRightIcon, PlayIcon, StopIcon, PlusIcon, InfoIcon, TrashIcon, MenuIcon, BellIcon, TerminalIcon } from '../icons'

const PROJECT_DRAG_MIME = 'application/x-devhub-project'

const SIDEBAR_STORAGE_KEY = 'devhub:sidebar-collapsed'
const SIDEBAR_WIDTH_KEY = 'devhub:sidebar-width'
// Sidebar widths in rem so the rail scales with browser/OS zoom.
// Matches the CSS custom property values (--sidebar-w) maintained in globals.css.
const MIN_SIDEBAR_WIDTH = 12.5 // rem (200px @ 16px root)
const MAX_SIDEBAR_WIDTH = 25 // rem (400px @ 16px root)
const DEFAULT_SIDEBAR_WIDTH = 14 // rem (224px @ 16px root)
const COLLAPSED_WIDTH = 3.5 // rem (56px @ 16px root)

const DRAWER_LAUNCHERS = [
  {
    slot: 'top',
    contentId: BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS,
    labelKey: 'dashboard.metrics.notifications',
    fallback: 'Notifications'
  },
  {
    slot: 'right',
    contentId: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_SELECTION,
    labelKey: 'monitor.aiTask.view.detail',
    fallback: 'Details'
  },
  {
    slot: 'bottom',
    contentId: BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL,
    labelKey: 'settings.profile.launcher.terminal',
    fallback: 'Terminal'
  }
] as const

/** Read the root font size so we can translate pointer-pixel deltas into rem. */
function rootFontSizePx(): number {
  if (typeof window === 'undefined') return 16
  const parsed = parseFloat(getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16
}

/**
 * Parse a persisted sidebar width into rem.
 * Legacy builds stored raw pixels (e.g. "224"); newer builds store rem (e.g. "14").
 * Heuristic: any stored value above the rem MAX is treated as a legacy px value.
 */
function parseStoredSidebarWidth(stored: string | null): number | null {
  if (!stored) return null
  const value = parseFloat(stored)
  if (!Number.isFinite(value)) return null
  const remValue = value > MAX_SIDEBAR_WIDTH ? value / rootFontSizePx() : value
  if (remValue >= MIN_SIDEBAR_WIDTH && remValue <= MAX_SIDEBAR_WIDTH) return remValue
  return null
}

interface SidebarProps {
  onSettingsClick: () => void
  focusMode?: boolean
  focusExpanded?: boolean
  onFocusExpandedChange?: (expanded: boolean) => void
}

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined

export function Sidebar({
  onSettingsClick,
  focusMode = false,
  focusExpanded = false,
  onFocusExpandedChange
}: SidebarProps) {
  const [tags, setTags] = useState<string[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true'
  })
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    return parseStoredSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY)) ?? DEFAULT_SIDEBAR_WIDTH
  })
  const [isDragging, setIsDragging] = useState(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const isCollapsed = focusMode ? !focusExpanded : collapsed

  const filter = useProjectStore(s => s.filter)
  const setTagFilter = useProjectStore(s => s.setTagFilter)
  const setGroupFilter = useProjectStore(s => s.setGroupFilter)
  const projects = useProjectStore(s => s.projects)
  const updateProjectInStore = useProjectStore(s => s.updateProject)
  const { startGroup, stopGroup, startByTag, stopByTag, getGroupStats, getTagStats } = useProjects()
  const { width } = useWindowSize()
  const { showToast } = useToast()
  const { t } = useT()

  // Group management state
  const [groupCreatorOpen, setGroupCreatorOpen] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [editingGroup, setEditingGroup] = useState<string | null>(null)
  const [editingGroupDraft, setEditingGroupDraft] = useState('')
  useWorkbenchRetention(groupCreatorOpen || editingGroup !== null)
  const [groupContextMenu, setGroupContextMenu] = useState<{ x: number; y: number; group: string } | null>(null)
  const [groupDeleteConfirm, setGroupDeleteConfirm] = useState<string | null>(null)
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null)
  const newGroupInputRef = useRef<HTMLInputElement>(null)
  const editingInputRef = useRef<HTMLInputElement>(null)

  // Auto-collapse on narrow windows and auto-expand again when there is room.
  // The auto state is kept separate from user-driven toggles (handleToggleCollapse)
  // and is NOT persisted, so a brief narrow window never permanently sticks the
  // sidebar collapsed once the window grows back.
  const autoCollapsedRef = useRef(false)
  useEffect(() => {
    if (focusMode) return
    if (width < 1000) {
      if (!collapsed) {
        autoCollapsedRef.current = true
        setCollapsed(true)
      }
    } else if (width >= 1000 && autoCollapsedRef.current) {
      autoCollapsedRef.current = false
      setCollapsed(false)
    }
  }, [focusMode, width]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isElectron || !window.devhub.tags || !window.devhub.groups) return

    const refresh = () => {
      window.devhub.tags.list().then(setTags).catch(() => setTags([]))
      window.devhub.groups.list().then(setGroups).catch(() => setGroups([]))
    }

    refresh()
    const interval = setInterval(refresh, 10000)
    return () => clearInterval(interval)
  }, [])

  // Drag handle for width adjustment
  const handleDragStart = useCallback((e: React.PointerEvent) => {
    if (isCollapsed) return
    e.preventDefault()
    setIsDragging(true)

    const startX = e.clientX
    const startWidth = sidebarWidth // rem
    const remPx = rootFontSizePx()

    const onPointerMove = (moveEvent: PointerEvent) => {
      // Pointer deltas are CSS pixels; convert to rem so the model stays zoom-stable.
      const deltaRem = (moveEvent.clientX - startX) / remPx
      const newWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, startWidth + deltaRem))
      setSidebarWidth(newWidth)
    }

    const onPointerUp = () => {
      setIsDragging(false)
      // Persist width (rem) once the drag settles.
      setSidebarWidth(current => {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(current))
        return current
      })
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
    }

    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
  }, [isCollapsed, sidebarWidth])

  // Persist width when it changes during drag
  useEffect(() => {
    if (!isDragging) {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth))
    }
  }, [sidebarWidth, isDragging])

  const handleToggleCollapse = useCallback(() => {
    if (focusMode) {
      onFocusExpandedChange?.(isCollapsed)
      return
    }
    const next = !collapsed
    // A manual toggle is user intent: clear the auto-collapse flag so the
    // responsive effect does not later override the user's choice.
    autoCollapsedRef.current = false
    setCollapsed(next)
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next))
  }, [collapsed, focusMode, isCollapsed, onFocusExpandedChange])

  const isAllActive = !filter.tag && !filter.group

  const handleStartTag = (e: React.MouseEvent, tag: string) => {
    e.stopPropagation()
    startByTag(tag)
  }

  const handleStopTag = (e: React.MouseEvent, tag: string) => {
    e.stopPropagation()
    stopByTag(tag)
  }

  const handleStartGroup = (e: React.MouseEvent, group: string) => {
    e.stopPropagation()
    startGroup(group)
  }

  const handleStopGroup = (e: React.MouseEvent, group: string) => {
    e.stopPropagation()
    stopGroup(group)
  }

  // ---------------- Group create / rename / delete ----------------

  const refreshGroups = useCallback(async () => {
    if (!isElectron || !window.devhub.groups) return
    try {
      const list = await window.devhub.groups.list()
      setGroups(list)
    } catch {
      // ignore
    }
  }, [])

  const handleOpenGroupCreator = useCallback(() => {
    setGroupCreatorOpen(true)
    setNewGroupName('')
    setTimeout(() => newGroupInputRef.current?.focus(), 0)
  }, [])

  const handleCancelCreateGroup = useCallback(() => {
    setGroupCreatorOpen(false)
    setNewGroupName('')
  }, [])

  const handleConfirmCreateGroup = useCallback(async () => {
    const name = newGroupName.trim()
    if (!name) {
      setGroupCreatorOpen(false)
      return
    }
    if (!isElectron || !window.devhub.groups) {
      setGroupCreatorOpen(false)
      return
    }
    if (groups.includes(name)) {
      showToast('warning', t('sidebar.groupExists').replace('{{name}}', name))
      return
    }
    try {
      await window.devhub.groups.add(name)
      await refreshGroups()
      showToast('success', t('sidebar.groupCreated').replace('{{name}}', name))
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : t('sidebar.createGroupFailed'))
    } finally {
      setGroupCreatorOpen(false)
      setNewGroupName('')
    }
  }, [newGroupName, groups, refreshGroups, showToast, t])

  const handleStartRenameGroup = useCallback((group: string) => {
    setEditingGroup(group)
    setEditingGroupDraft(group)
    setTimeout(() => editingInputRef.current?.focus(), 0)
  }, [])

  const handleCancelRename = useCallback(() => {
    setEditingGroup(null)
    setEditingGroupDraft('')
  }, [])

  const handleCommitRename = useCallback(async (originalGroup: string) => {
    const next = editingGroupDraft.trim()
    if (!next || next === originalGroup) {
      handleCancelRename()
      return
    }
    if (groups.includes(next)) {
      showToast('warning', t('sidebar.groupExists').replace('{{name}}', next))
      return
    }
    if (!isElectron || !window.devhub.groups) {
      handleCancelRename()
      return
    }
    // No native rename IPC -> emulate via add + remove + bulk update projects
    try {
      await window.devhub.groups.add(next)
      const affected = projects.filter(p => p.group === originalGroup)
      await Promise.all(
        affected.map(p =>
          window.devhub.projects.update(p.id, { group: next }).then((updated) => {
            if (updated) commitProjectMutation(() => updateProjectInStore(p.id, updated))
          })
        )
      )
      await window.devhub.groups.remove(originalGroup)
      await refreshGroups()
      // Keep filter consistent if it pointed to the renamed group
      if (filter.group === originalGroup) {
        setGroupFilter(next)
      }
      showToast('success', t('sidebar.groupRenamed').replace('{{name}}', next))
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : t('sidebar.renameGroupFailed'))
    } finally {
      handleCancelRename()
    }
  }, [editingGroupDraft, groups, projects, updateProjectInStore, refreshGroups, filter.group, setGroupFilter, showToast, handleCancelRename, t])

  const handleRequestDeleteGroup = useCallback((group: string) => {
    setGroupDeleteConfirm(group)
    setGroupContextMenu(null)
  }, [])

  const handleConfirmDeleteGroup = useCallback(async () => {
    const target = groupDeleteConfirm
    if (!target) return
    if (!isElectron || !window.devhub.groups) {
      setGroupDeleteConfirm(null)
      return
    }
    try {
      const affected = projects.filter(p => p.group === target)
      // Clear group on affected projects first so list view stays consistent
      await Promise.all(
        affected.map(p =>
          window.devhub.projects.update(p.id, { group: undefined }).then((updated) => {
            if (updated) commitProjectMutation(() => updateProjectInStore(p.id, updated))
          })
        )
      )
      await window.devhub.groups.remove(target)
      await refreshGroups()
      if (filter.group === target) {
        setGroupFilter(null)
      }
      showToast('success', t('sidebar.groupDeleted').replace('{{name}}', target))
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : t('sidebar.deleteGroupFailed'))
    } finally {
      setGroupDeleteConfirm(null)
    }
  }, [groupDeleteConfirm, projects, updateProjectInStore, refreshGroups, filter.group, setGroupFilter, showToast, t])

  const handleGroupContextMenu = useCallback((e: React.MouseEvent, group: string) => {
    e.preventDefault()
    e.stopPropagation()
    setGroupContextMenu({ x: e.clientX, y: e.clientY, group })
  }, [])

  // ---------------- Drag and drop (project card -> group) ----------------

  const handleGroupDragOver = useCallback((e: React.DragEvent, group: string) => {
    if (!e.dataTransfer.types.includes(PROJECT_DRAG_MIME)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDragOverGroup(group)
  }, [])

  const handleGroupDragLeave = useCallback((e: React.DragEvent, group: string) => {
    // Only clear if the relatedTarget is outside this group container
    const currentTarget = e.currentTarget as HTMLElement
    const next = e.relatedTarget as Node | null
    if (next && currentTarget.contains(next)) return
    setDragOverGroup(current => (current === group ? null : current))
  }, [])

  const handleGroupDrop = useCallback(async (e: React.DragEvent, group: string) => {
    if (!e.dataTransfer.types.includes(PROJECT_DRAG_MIME)) return
    e.preventDefault()
    const projectId = e.dataTransfer.getData(PROJECT_DRAG_MIME)
    setDragOverGroup(null)
    if (!projectId || !isElectron) return
    const project = projects.find(p => p.id === projectId)
    if (!project) return
    if (project.group === group) return
    try {
      const updated = await window.devhub.projects.update(projectId, { group })
      if (updated) commitProjectMutation(() => updateProjectInStore(projectId, updated))
      showToast(
        'success',
        t('sidebar.projectAssigned')
          .replace('{{project}}', project.name)
          .replace('{{group}}', group)
      )
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : t('sidebar.assignGroupFailed'))
    }
  }, [projects, updateProjectInStore, showToast, t])

  const handleGroupKeyDown = useCallback((e: React.KeyboardEvent, group: string) => {
    if (e.key === 'F2') {
      e.preventDefault()
      handleStartRenameGroup(group)
    }
  }, [handleStartRenameGroup])

  // The rail stays outside the business-pane drawer host.
  const drawerSetContent = useDrawerStore(store => store.setContent)
  const drawerSetOpen = useDrawerStore(store => store.setOpen)
  const drawerFocusSlot = useDrawerStore(store => store.focusSlot)
  const drawerStates = useDrawerStore(store => store.states)
  const [drawerMenuOpen, setDrawerMenuOpen] = useState(false)
  const drawerMenuRef = useRef<HTMLElement | null>(null)
  const drawerToggleRef = useRef<HTMLButtonElement | null>(null)
  const menuInitialLast = useRef(false)
  const recentDetailContent = useRef<string | null>(null)
  const [flyoutPos, setFlyoutPos] = useState({ left: 0, top: 0 })
  const closeDrawerMenu = useCallback((returnFocus = true) => {
    setDrawerMenuOpen(false)
    if (returnFocus) drawerToggleRef.current?.focus()
  }, [])
  const openDrawerMenu = useCallback((last = false) => {
    menuInitialLast.current = last
    setDrawerMenuOpen(true)
  }, [])

  useEffect(() => {
    // Only transient selection changes establish recency; scanner publications do not.
    const subscriptions = [
      useProcessStore.subscribe((state, previous) => {
        if (state.selectedProcessTarget && state.selectedProcessTarget !== previous.selectedProcessTarget) recentDetailContent.current = BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS
      }),
      usePortStore.subscribe((state, previous) => {
        if (state.selectedPortTarget && state.selectionRevision !== previous.selectionRevision) recentDetailContent.current = BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT
      }),
      useWindowStore.subscribe((state, previous) => {
        if (state.selectedWindowSnapshot && state.selectionRevision !== previous.selectionRevision) recentDetailContent.current = BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW
      }),
      useAITaskStore.subscribe((state, previous) => {
        if (state.selectedTaskId && (state.selectedTaskId !== previous.selectedTaskId || state.selectedTaskStartedAt !== previous.selectedTaskStartedAt)) recentDetailContent.current = BUILTIN_DRAWER_CONTENTS.RIGHT_AI_TASK_DETAIL
      })
    ]
    return () => subscriptions.forEach(unsubscribe => unsubscribe())
  }, [])

  useLayoutEffect(() => {
    if (!drawerMenuOpen) return
    const menu = drawerMenuRef.current
    const button = drawerToggleRef.current
    if (!menu || !button) return
    const rect = button.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    setFlyoutPos({
      left: Math.max(8, Math.min(rect.right + 8, window.innerWidth - menuRect.width - 8)),
      top: Math.max(8, Math.min(rect.bottom - menuRect.height, window.innerHeight - menuRect.height - 8))
    })
    const items = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    items[menuInitialLast.current ? items.length - 1 : 0]?.focus()
  }, [drawerMenuOpen])

  useEffect(() => {
    if (!drawerMenuOpen) return
    const handlePointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (drawerMenuRef.current?.contains(event.target) || drawerToggleRef.current?.contains(event.target)) return
      closeDrawerMenu(false)
    }
    const handleResize = () => closeDrawerMenu()
    window.addEventListener('pointerdown', handlePointer)
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('pointerdown', handlePointer)
      window.removeEventListener('resize', handleResize)
    }
  }, [closeDrawerMenu, drawerMenuOpen])

  const handleSelectDrawer = useCallback((slot: ActiveDrawerSlot, contentId: string) => {
    if (slot === 'right') {
      const process = useProcessStore.getState()
      const port = usePortStore.getState()
      const windowSelection = useWindowStore.getState()
      const ai = useAITaskStore.getState()
      const candidates = [
        process.selectedProcessTarget && process.selectedProcessSnapshot ? BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PROCESS : null,
        port.selectedPortTarget ? BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT : null,
        windowSelection.selectedWindowSnapshot ? BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_WINDOW : null,
        ai.selectedTaskId && ai.activeTasks.some(task => task.id === ai.selectedTaskId && task.startTime === ai.selectedTaskStartedAt) ? BUILTIN_DRAWER_CONTENTS.RIGHT_AI_TASK_DETAIL : null
      ]
      contentId = candidates.find(candidate => candidate && candidate === recentDetailContent.current)
        ?? candidates.find(candidate => candidate !== null)
        ?? contentId
    }
    closeDrawerMenu()
    if (drawerStates[slot].open && drawerStates[slot].contentId === contentId) drawerFocusSlot(slot)
    else void drawerSetContent(slot, contentId)
  }, [closeDrawerMenu, drawerFocusSlot, drawerSetContent, drawerStates])

  const handleCloseAllDrawers = useCallback(() => {
    closeDrawerMenu()
    for (const slot of DRAWER_SLOTS) void drawerSetOpen(slot, false)
  }, [closeDrawerMenu, drawerSetOpen])

  const actualWidth = isCollapsed ? COLLAPSED_WIDTH : sidebarWidth

  return (
    <aside
      ref={sidebarRef}
      data-testid="project-sidebar"
      data-collapse-origin={focusMode ? 'workspace-focus' : 'regular'}
      className={`
        bg-surface-900 border-r-2 border-surface-700 flex flex-col h-full relative
        sidebar-transition animate-sidebar-enter
      `}
      style={{
        width: `${actualWidth}rem`,
        minWidth: `${actualWidth}rem`,
        userSelect: isDragging ? 'none' : undefined
      }}
    >
      {/* Collapse Toggle Button */}
      <button
        type="button"
        aria-expanded={!isCollapsed}
        aria-label={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
        title={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
        onClick={handleToggleCollapse}
        data-testid="sidebar-collapse-toggle"
        className="absolute -right-3 top-1/2 -translate-y-1/2 z-20 w-6 h-6 bg-surface-800 border border-surface-600 flex items-center justify-center text-text-muted hover:text-accent hover:border-accent transition-all duration-200 radius-sm"
      >
        {isCollapsed ? <ChevronRightIcon size={14} /> : <ChevronLeftIcon size={14} />}
      </button>

      {/* Drag Handle on right edge */}
      {!isCollapsed && (
        <div
          className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize z-10 hover:bg-accent/30 transition-colors"
          style={{
            background: isDragging ? 'var(--accent)' : undefined,
            opacity: isDragging ? 0.5 : undefined
          }}
          onPointerDown={handleDragStart}
        />
      )}

      {/* Header Decoration */}
      {!isCollapsed && (
        <div className="px-4 py-4 relative overflow-visible">
          <div
            className="text-accent-300 font-bold uppercase tracking-wider text-sm whitespace-nowrap overflow-visible"
            style={{
              fontFamily: 'var(--font-display)',
              transform: 'rotate(-8deg)',
              transformOrigin: 'left center'
            }}
          >
            {t('sidebar.console')}
          </div>
          <div className="mt-3 divider-diagonal" />
        </div>
      )}

      {/* Navigation */}
      <nav className="flex-1 py-2 overflow-y-auto">
        <div className="px-2 mb-2">
        </div>

        {/* All Projects */}
        <div className="px-2 mb-2">
          <button
            onClick={() => {
              setTagFilter(null)
              setGroupFilter(null)
            }}
            className={`nav-item nav-item-animate ${isAllActive ? 'nav-item-active' : ''}`}
            style={{ animationDelay: '50ms' }}
            title={isCollapsed ? t('sidebar.allProjects') : undefined}
          >
            <FolderIcon size={18} className={`flex-shrink-0 ${isAllActive ? 'text-accent' : ''}`} />
            {!isCollapsed && <span className="font-medium truncate whitespace-nowrap min-w-0 flex-1 text-left">{t('sidebar.allProjects')}</span>}
          </button>
        </div>

        {/* Tags Section */}
        {tags.length > 0 && (
          <div className="mt-4 px-2">
            {!isCollapsed && (
              <h3 className="section-header section-header-bar mb-3 nav-item-animate flex items-center gap-1.5" style={{ animationDelay: '100ms' }}>
                <TagIcon size={14} />
                <span>{t('sidebar.tags')}</span>
                <span
                  className="text-text-muted hover:text-accent cursor-help inline-flex"
                  title={t('sidebar.tagsHelp')}
                  aria-label={t('sidebar.tagsHelpAria')}
                >
                  <InfoIcon size={11} />
                </span>
              </h3>
            )}
            <div className="space-y-0.5">
              {tags.map((tag, index) => {
                const isActive = filter.tag === tag
                const stats = getTagStats(tag)
                return (
                  <div
                    key={tag}
                    className={`nav-item nav-item-animate group ${isActive ? 'nav-item-active' : ''}`}
                    style={{ animationDelay: `${150 + index * 50}ms` }}
                  >
                    <button
                      onClick={() => setTagFilter(isActive ? null : tag)}
                      className="flex items-center gap-2 flex-1 min-w-0"
                      title={isCollapsed ? tag : undefined}
                    >
                      <span className={`w-2 h-2 ${isActive ? 'bg-accent' : 'bg-surface-500'} radius-sm`} />
                      {!isCollapsed && (
                        <>
                          <span className="truncate flex-1 text-left">{tag}</span>
                          <span className="text-xs text-text-muted">{stats.running}/{stats.total}</span>
                        </>
                      )}
                    </button>
                    {!isCollapsed && (
                      <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={(e) => handleStartTag(e, tag)}
                          className="p-1 hover:text-green-400 transition-colors"
                          title={t('sidebar.startAll')}
                        >
                          <PlayIcon size={12} />
                        </button>
                        <button
                          onClick={(e) => handleStopTag(e, tag)}
                          className="p-1 hover:text-red-400 transition-colors"
                          title={t('sidebar.stopAll')}
                        >
                          <StopIcon size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Groups Section */}
        <div className="mt-4 px-2">
          {!isCollapsed && (
            <div
              className="section-header section-header-bar mb-3 nav-item-animate flex items-center gap-1.5"
              style={{ animationDelay: `${150 + tags.length * 50}ms` }}
            >
              <GroupIcon size={14} />
              <span>{t('sidebar.groups')}</span>
              <span
                className="text-text-muted hover:text-accent cursor-help inline-flex"
                title={t('sidebar.groupsHelp')}
                aria-label={t('sidebar.groupsHelpAria')}
              >
                <InfoIcon size={11} />
              </span>
              <button
                type="button"
                onClick={handleOpenGroupCreator}
                className="ml-auto p-1 text-text-muted hover:text-accent transition-colors"
                title={t('sidebar.createGroup')}
                aria-label={t('sidebar.createGroup')}
                data-testid="sidebar-group-add-button"
              >
                <PlusIcon size={12} />
              </button>
            </div>
          )}

          {/* Inline creator */}
          {!isCollapsed && groupCreatorOpen && (
            <div className="mb-2 px-1">
              <input
                ref={newGroupInputRef}
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleConfirmCreateGroup()
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    handleCancelCreateGroup()
                  }
                }}
                onBlur={handleConfirmCreateGroup}
                placeholder={t('sidebar.groupName')}
                maxLength={64}
                className="input-sm w-full text-xs"
                data-testid="sidebar-group-add-input"
              />
            </div>
          )}

          {groups.length === 0 && !isCollapsed && !groupCreatorOpen && (
            <div className="text-xs text-text-muted px-2 py-1 whitespace-nowrap">
              {t('sidebar.noGroups')}
            </div>
          )}

          <div className="space-y-0.5">
            {groups.map((group, index) => {
              const isActive = filter.group === group
              const stats = getGroupStats(group)
              const isEditing = editingGroup === group
              const isDragOver = dragOverGroup === group
              return (
                <div
                  key={group}
                  className={`nav-item nav-item-animate group ${isActive ? 'nav-item-active' : ''} ${isDragOver ? 'bg-accent/15 border-l-2 border-accent' : ''}`}
                  style={{ animationDelay: `${200 + (tags.length + index) * 50}ms` }}
                  onContextMenu={(e) => handleGroupContextMenu(e, group)}
                  onDragOver={(e) => handleGroupDragOver(e, group)}
                  onDragLeave={(e) => handleGroupDragLeave(e, group)}
                  onDrop={(e) => handleGroupDrop(e, group)}
                  onKeyDown={(e) => handleGroupKeyDown(e, group)}
                  onDoubleClick={(e) => {
                    if (isCollapsed) return
                    e.stopPropagation()
                    handleStartRenameGroup(group)
                  }}
                  tabIndex={0}
                  data-testid="sidebar-group-item"
                  data-group={group}
                >
                  {isEditing && !isCollapsed ? (
                    <input
                      ref={editingInputRef}
                      type="text"
                      value={editingGroupDraft}
                      onChange={(e) => setEditingGroupDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleCommitRename(group)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          handleCancelRename()
                        }
                      }}
                      onBlur={() => handleCommitRename(group)}
                      maxLength={64}
                      className="input-sm flex-1 text-xs"
                      data-testid="sidebar-group-rename-input"
                    />
                  ) : (
                    <>
                      <button
                        onClick={() => setGroupFilter(isActive ? null : group)}
                        className="flex items-center gap-2 flex-1 min-w-0"
                        title={isCollapsed ? group : t('sidebar.groupHint').replace('{{group}}', group)}
                      >
                        <span className={`w-2 h-2 ${isActive ? 'bg-accent' : 'bg-surface-500'}`} />
                        {!isCollapsed && (
                          <>
                            <span className="truncate flex-1 text-left">{group}</span>
                            <span className="text-xs text-text-muted">{stats.running}/{stats.total}</span>
                          </>
                        )}
                      </button>
                      {!isCollapsed && (
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            onClick={(e) => handleStartGroup(e, group)}
                            className="p-1 hover:text-green-400 transition-colors"
                            title={t('sidebar.startAll')}
                          >
                            <PlayIcon size={12} />
                          </button>
                          <button
                            onClick={(e) => handleStopGroup(e, group)}
                            className="p-1 hover:text-red-400 transition-colors"
                            title={t('sidebar.stopAll')}
                          >
                            <StopIcon size={12} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </nav>

      {/* Bottom Section */}
      <div className="border-t-2 border-surface-700 p-2">
        {/* Diagonal decoration */}
        <div className="divider-diagonal mb-2" />

        {/* Drawer launcher button */}
        <div
          data-testid="drawer-launcher-rail"
        >
          <button
            ref={drawerToggleRef}
            type="button"
            title={t('drawer.launchers.toggle', 'Drawer launchers')}
            aria-label={t('drawer.launchers.toggle', 'Drawer launchers')}
            aria-expanded={drawerMenuOpen}
            aria-haspopup="menu"
            className="btn-icon flex-shrink-0 w-9 h-9 border border-surface-700 bg-surface-800 hover:border-surface-600 hover:bg-surface-700 hover:text-text-primary group"
            onClick={() => drawerMenuOpen ? closeDrawerMenu() : openDrawerMenu()}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              openDrawerMenu(event.key === 'ArrowUp')
            }}
            data-testid="drawer-launcher-toggle"
          >
            <MenuIcon size={18} />
          </button>
          {drawerMenuOpen && createPortal(
            <nav
              ref={drawerMenuRef}
              aria-label={t('drawer.launchers.aria', 'R8 drawer launchers')}
              role="menu"
              className="fixed flex w-44 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto flex-col gap-1 border border-surface-600 bg-surface-950 p-2 shadow-elevated radius-sm z-[2500]"
              style={flyoutPos}
              onKeyDown={event => {
                if (event.key === 'Escape' || event.key === 'Tab') {
                  if (event.key === 'Escape') event.preventDefault()
                  event.stopPropagation()
                  // Restore the trigger before native Tab moves out of the portalled menu.
                  closeDrawerMenu()
                  return
                }
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
                const index = items.findIndex(item => item === document.activeElement)
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
                items[next]?.focus()
              }}
              data-testid="drawer-launcher-panel"
              data-open="true"
            >
              {DRAWER_LAUNCHERS.map(launcher => {
                const label = t(launcher.labelKey, launcher.fallback)
                return (
                  <button
                    key={launcher.slot}
                    type="button"
                    aria-current={drawerStates[launcher.slot].open ? 'true' : undefined}
                    role="menuitem"
                    data-testid={`open-drawer-${launcher.slot}`}
                    title={label}
                    aria-label={label}
                    className="flex items-center gap-2 border border-surface-600 bg-surface-900 px-2 py-1 text-xs font-bold uppercase tracking-wider whitespace-nowrap text-text-secondary hover:border-accent hover:text-accent radius-sm"
                    onClick={() => handleSelectDrawer(launcher.slot, launcher.contentId)}
                  >
                    {launcher.slot === 'top'
                      ? <BellIcon size={12} />
                      : launcher.slot === 'right'
                        ? <InfoIcon size={12} />
                        : <TerminalIcon size={12} />}
                    {label}
                  </button>
                )
              })}
              {DRAWER_LAUNCHERS.filter(launcher => drawerStates[launcher.slot].open).map(launcher => {
                const label = `${t('common.close')} ${t(launcher.labelKey, launcher.fallback)}`
                return <button
                  key={`close-${launcher.slot}`}
                  type="button"
                  role="menuitem"
                  data-testid={`close-drawer-${launcher.slot}`}
                  className="border border-surface-600 bg-surface-900 px-2 py-1 text-xs whitespace-nowrap text-text-muted hover:text-error radius-sm"
                  onClick={() => { closeDrawerMenu(); void drawerSetOpen(launcher.slot, false) }}
                >{label}</button>
              })}
              <button
                type="button"
                role="menuitem"
                data-testid="drawer-launcher-close-all"
                className="mt-1 border border-surface-600 bg-surface-900 px-2 py-1 text-xs font-bold uppercase tracking-wider whitespace-nowrap text-text-secondary hover:border-accent hover:text-accent radius-sm"
                onClick={handleCloseAllDrawers}
              >
                {t('drawer.launchers.closeAll', 'Close all')}
              </button>
            </nav>, document.body
          )}
        </div>

        <button
          onClick={onSettingsClick}
          className="nav-item hover:text-text-primary group"
          title={isCollapsed ? t('common.settings') : undefined}
          aria-label={t('common.settings')}
          data-testid="sidebar-settings-button"
        >
          <GearIcon size={18} className="group-hover:animate-gear-spin flex-shrink-0" style={{ animationDuration: '2s' }} />
          {!isCollapsed && <span className="font-medium truncate whitespace-nowrap min-w-0 flex-1 text-left">{t('common.settings')}</span>}
        </button>
      </div>

      {/* Group context menu */}
      <ContextMenu
        items={groupContextMenu ? [
          {
            label: t('sidebar.renameGroup'),
            icon: <GroupIcon size={16} />,
            onClick: () => {
              const g = groupContextMenu.group
              setGroupContextMenu(null)
              handleStartRenameGroup(g)
            }
          },
          { label: '', onClick: () => {}, divider: true },
          {
            label: t('sidebar.deleteGroup'),
            icon: <TrashIcon size={16} />,
            danger: true,
            onClick: () => handleRequestDeleteGroup(groupContextMenu.group)
          }
        ] : []}
        position={groupContextMenu ? { x: groupContextMenu.x, y: groupContextMenu.y } : null}
        onClose={() => setGroupContextMenu(null)}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        isOpen={groupDeleteConfirm !== null}
        title={t('sidebar.deleteGroup')}
        message={(() => {
          if (!groupDeleteConfirm) return ''
          const count = projects.filter(p => p.group === groupDeleteConfirm).length
          return count > 0
            ? t('sidebar.deleteGroupWithProjects')
                .replace('{{group}}', groupDeleteConfirm)
                .replace('{{count}}', String(count))
            : t('sidebar.deleteGroupConfirm').replace('{{group}}', groupDeleteConfirm)
        })()}
        confirmText={t('common.delete')}
        variant="danger"
        onConfirm={handleConfirmDeleteGroup}
        onCancel={() => setGroupDeleteConfirm(null)}
      />
    </aside>
  )
}
