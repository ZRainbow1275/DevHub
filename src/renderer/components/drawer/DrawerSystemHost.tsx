import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useDrawerStore } from '../../stores/drawerStore'
import { useT } from '../../hooks/useT'
import { computeDrawerLayout, DRAWER_SLOTS } from './drawer-model'
import { DrawerSlot } from './DrawerSlot'
import { isHiddenDetailHost } from '../monitor/RightSlideDetailHost'

interface DrawerSystemHostProps {
  children: ReactNode
}

export function DrawerSystemHost({ children }: DrawerSystemHostProps) {
  const { t } = useT()
  const frameRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const foregroundElementRef = useRef<HTMLElement | null>(null)
  const [frame, setFrame] = useState({ width: 0, height: 0 })
  const states = useDrawerStore(store => store.states)
  const foregroundSlot = useDrawerStore(store => store.foregroundSlot)
  const setOpen = useDrawerStore(store => store.setOpen)
  const layout = computeDrawerLayout(states, frame, foregroundSlot)
  const foreground = layout.foregroundOverlay
  const shellStyle = {
    '--drawer-top': `${layout.docked.top}px`,
    '--drawer-right': `${layout.docked.right}px`,
    '--drawer-bottom': `${layout.docked.bottom}px`
  } as CSSProperties

  useLayoutEffect(() => {
    const element = frameRef.current
    if (!element) return
    // This outer business frame never receives drawer padding: no resize feedback.
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      setFrame(current => current.width === width && current.height === height ? current : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!foreground) {
      const active = document.activeElement
      const target = returnFocusRef.current
      // A newer usable focus (for example Settings returning to Sidebar) owns its handoff.
      const needsReturn = active === document.body || active === document.documentElement
        || active instanceof HTMLElement && (foregroundElementRef.current?.contains(active)
          || isHiddenDetailHost(active) || active.matches(':disabled'))
      if (needsReturn && target?.isConnected && !isHiddenDetailHost(target) && !target.matches(':disabled')) {
        target.focus()
      }
      returnFocusRef.current = null
      foregroundElementRef.current = null
      return
    }
    if (!returnFocusRef.current && document.activeElement instanceof HTMLElement) {
      returnFocusRef.current = document.activeElement
    }
    const foregroundElement = frameRef.current?.querySelector<HTMLElement>(`[data-testid="drawer-${foreground}"]`)
    foregroundElementRef.current = foregroundElement ?? null
    let focusRetryFrame: number | undefined
    if (foregroundElement && !foregroundElement.contains(document.activeElement)) {
      const close = foregroundElement.querySelector<HTMLButtonElement>(`[data-testid="drawer-${foreground}-close"]`)
      close?.focus({ preventScroll: true })
      const focusAfterAttempt = document.activeElement
      if (close && focusAfterAttempt !== close) {
        const retryFocus = (allowExtraFrame: boolean) => {
          if (document.activeElement !== focusAfterAttempt || !close.isConnected || close.disabled) return
          if (!isHiddenDetailHost(close)) {
            close.focus({ preventScroll: true })
          } else if (allowExtraFrame) {
            // A pre-paint frame can still see the old visibility after inert is removed.
            focusRetryFrame = window.requestAnimationFrame(() => retryFocus(false))
          }
        }
        focusRetryFrame = window.requestAnimationFrame(() => retryFocus(true))
      }
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Only a visible, interactive modal owns Escape, not hidden resident dialogs.
      const visibleModal = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      ).some(modal => !isHiddenDetailHost(modal))
      if (visibleModal) return
      event.preventDefault()
      void setOpen(foreground, false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      if (focusRetryFrame !== undefined) window.cancelAnimationFrame(focusRetryFrame)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [foreground, setOpen])

  return (
    <div ref={frameRef} className="r8-drawer-shell relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden" style={shellStyle} data-testid="drawer-system-host">
      <div className="r8-drawer-main relative flex h-full min-h-0 flex-col overflow-hidden" {...(foreground ? { inert: '' } : {})}>
        {children}
      </div>
      {foreground && (
        <button
          type="button"
          tabIndex={-1}
          disabled={states[foreground].pinned}
          aria-label={t('drawer.close')}
          className="absolute inset-0 bg-black/20"
          style={{ zIndex: 'calc(var(--z-tier-drawer) + 40)' }}
          data-testid="drawer-overlay-backdrop"
          onClick={() => { if (!states[foreground].pinned) void setOpen(foreground, false) }}
        />
      )}
      {DRAWER_SLOTS.map(slot => <DrawerSlot key={slot} slot={slot} presentation={layout.slots[slot]} />)}
    </div>
  )
}
