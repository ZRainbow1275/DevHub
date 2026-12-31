import { useCallback, useEffect, useMemo, useState } from 'react'

export type WorkspaceFocusOrigin = 'automatic' | 'manual' | null

interface FocusExpansionState {
  navigation: boolean
  projects: boolean
}

const COLLAPSED_FOCUS_STATE: FocusExpansionState = {
  navigation: false,
  projects: false
}

/**
 * Keeps temporary workspace-focus layout separate from the user's persisted
 * sidebar and splitter preferences. Manual expansion wins until the active
 * workspace context is exited; re-entering starts from automatic focus again.
 */
export function useWorkspaceFocus(active: boolean) {
  const [expanded, setExpanded] = useState<FocusExpansionState>(COLLAPSED_FOCUS_STATE)

  useEffect(() => {
    setExpanded(COLLAPSED_FOCUS_STATE)
  }, [active])

  const setNavigationExpanded = useCallback((next: boolean) => {
    setExpanded(current => current.navigation === next ? current : { ...current, navigation: next })
  }, [])

  const setProjectsExpanded = useCallback((next: boolean) => {
    setExpanded(current => current.projects === next ? current : { ...current, projects: next })
  }, [])

  const restoreRegularLayout = useCallback(() => {
    setExpanded({ navigation: true, projects: true })
  }, [])

  useEffect(() => {
    if (!active) return

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // A focused modal/card owns the first Escape press. Once it has closed,
      // Escape restores the regular three-column layout.
      if (document.querySelector('[aria-modal="true"]')) return
      restoreRegularLayout()
    }

    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [active, restoreRegularLayout])

  return useMemo(() => {
    const hasManualOverride = expanded.navigation || expanded.projects
    return {
      active,
      origin: active ? (hasManualOverride ? 'manual' : 'automatic') : null as WorkspaceFocusOrigin,
      navigationCollapsed: active && !expanded.navigation,
      projectsCollapsed: active && !expanded.projects,
      setNavigationExpanded,
      setProjectsExpanded,
      restoreRegularLayout
    }
  }, [
    active,
    expanded.navigation,
    expanded.projects,
    restoreRegularLayout,
    setNavigationExpanded,
    setProjectsExpanded
  ])
}
