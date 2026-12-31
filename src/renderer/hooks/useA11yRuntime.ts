import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type PropsWithChildren } from 'react'
import { a11yPrefsSchema, type A11yOsPrefs, type A11yPrefs } from '@shared/schemas/r8-runtime'
import { applyA11yDocumentState, DEFAULT_A11Y_OS_PREFS, DEFAULT_A11Y_PREFS } from '../utils/a11y-checks'
import { usePrefersContrast } from './usePrefersContrast'
import { usePrefersReducedMotion } from './usePrefersReducedMotion'

export interface A11yRuntimeState {
  prefs: A11yPrefs
  osPrefs: A11yOsPrefs
  savePrefs: (prefs: A11yPrefs) => Promise<A11yPrefs>
}

const A11yRuntimeContext = createContext<A11yRuntimeState | null>(null)

export function useA11yRuntime(): A11yRuntimeState {
  const state = useContext(A11yRuntimeContext)
  if (!state) throw new Error('useA11yRuntime requires A11yRuntimeProvider')
  return state
}

export function A11yRuntimeProvider({ children }: PropsWithChildren) {
  const contrast = usePrefersContrast()
  const [prefs, setPrefs] = useState<A11yPrefs>(DEFAULT_A11Y_PREFS)
  const [mainOsPrefs, setMainOsPrefs] = useState<A11yOsPrefs>(DEFAULT_A11Y_OS_PREFS)
  const reducedMotion = usePrefersReducedMotion(mainOsPrefs.reducedMotion)

  const osPrefs = useMemo<A11yOsPrefs>(() => ({
    reducedMotion,
    highContrast: mainOsPrefs.highContrast || contrast,
    forcedColors: mainOsPrefs.forcedColors || contrast,
  }), [contrast, mainOsPrefs, reducedMotion])

  useEffect(() => {
    let disposed = false
    const load = async () => {
      const api = window.devhub?.r8?.a11y
      if (!api) {
        return
      }
      const storedPrefs = await api.getPrefs()
      if (disposed) {
        return
      }
      setPrefs(a11yPrefsSchema.parse(storedPrefs))
      const storedOsPrefs = await api.osPrefs().catch(() => DEFAULT_A11Y_OS_PREFS)
      if (disposed) {
        return
      }
      setMainOsPrefs(storedOsPrefs)
    }

    load().catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    applyA11yDocumentState(document.documentElement, prefs, osPrefs)
  }, [osPrefs, prefs])

  const savePrefs = useCallback(async (nextPrefs: A11yPrefs): Promise<A11yPrefs> => {
    const parsed = a11yPrefsSchema.parse(nextPrefs)
    const api = window.devhub?.r8?.a11y
    if (!api) {
      setPrefs(parsed)
      return parsed
    }
    const saved = await api.setPrefs(parsed)
    setPrefs(saved)
    return saved
  }, [])

  return createElement(A11yRuntimeContext.Provider, { value: { prefs, osPrefs, savePrefs } }, children)
}
