import { useCallback, useLayoutEffect, useState } from 'react'
import { isInsidePanelPopout } from '../../utils/navigateMonitorTab'

export function useModuleTour(storageKey: string, wholeView: boolean, active = true) {
  const [pending, setPending] = useState(() =>
    wholeView && !isInsidePanelPopout() && window.localStorage.getItem(storageKey) === null
  )
  const isOpen = pending && wholeView && active

  // A sibling can suspend and discard the render. Mark only the committed dialog, before paint.
  useLayoutEffect(() => {
    if (isOpen && window.localStorage.getItem(storageKey) === null) {
      window.localStorage.setItem(storageKey, 'auto-shown')
    }
  }, [isOpen, storageKey])

  const dismiss = useCallback(() => {
    window.localStorage.setItem(storageKey, 'dismissed')
    setPending(false)
  }, [storageKey])

  return [isOpen, dismiss] as const
}
