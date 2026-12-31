import { useCallback, type CSSProperties } from 'react'
import { useDrawer } from '../../hooks/useDrawer'
import { BUILTIN_DRAWER_CONTENTS, DRAWER_LIMITS, type ActiveDrawerSlot, type DrawerPresentation } from './drawer-model'
import { DrawerContentRegistry } from './DrawerContentRegistry'
import { DrawerHeader } from './DrawerHeader'
import { DrawerResizeHandle } from './DrawerResizeHandle'
import { useDrawerStore } from '../../stores/drawerStore'

interface DrawerSlotProps {
  slot: ActiveDrawerSlot
  presentation?: DrawerPresentation
}

function getSlotStyle(slot: ActiveDrawerSlot, size: number, zIndex: number): CSSProperties {
  if (slot === 'top') return { height: size, zIndex }
  if (slot === 'right') return { width: size, zIndex }
  if (slot === 'bottom') return { height: size, zIndex }
  return { height: size, zIndex }
}

function getSlotClassName(slot: ActiveDrawerSlot): string {
  if (slot === 'top') return 'absolute left-0 right-0 top-0 border-b border-surface-700'
  if (slot === 'right') return 'absolute right-0 top-0 bottom-0 border-l border-surface-700'
  if (slot === 'bottom') return 'absolute left-0 right-0 bottom-0 border-t border-surface-700'
  return 'absolute left-0 right-0 bottom-0 border-t border-surface-700'
}

// Direction-aware padding leaves room for the DrawerResizeHandle so the last line
// of content is not clipped behind the handle's hover background.
function getContentClassName(slot: ActiveDrawerSlot, contentId: string | null): string {
  if (contentId === BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL) {
    if (slot === 'bottom') return 'min-h-0 flex-1 overflow-hidden pt-2'
  }
  if (slot === 'right') return 'min-h-0 flex-1 overflow-y-auto p-3 pl-5'
  if (slot === 'bottom') return 'min-h-0 flex-1 overflow-y-auto p-3 pt-5'
  if (slot === 'statusbar') return 'min-h-0 flex-1 overflow-hidden px-2'
  return 'min-h-0 flex-1 overflow-y-auto p-3 pb-5'
}

export function DrawerSlot({ slot, presentation }: DrawerSlotProps) {
  const { state } = useDrawer(slot)
  const pending = useDrawerStore(store => store.handoff)
  const handoff = pending?.handoffState.kind === 'drawer' && pending.handoffState.state.slot === slot
    && pending.handoffState.state.contentId === state.contentId ? pending : null
  const onReady = useCallback(() => {
    if (handoff && useDrawerStore.getState().handoff === handoff) useDrawerStore.setState({ handoffReady: true })
  }, [handoff])
  if (!state.open) return null

  // Floor against the per-slot minimum (drawer-model DRAWER_LIMITS) so a bad
  // persisted value or a drag-to-zero can never collapse a slot to an invisible,
  // unrecoverable state, while thin slots (statusbar/top) keep their design size.
  const limits = DRAWER_LIMITS[slot]
  const rawSize = state.size ?? state.width ?? state.height ?? limits.defaultSize
  const size = presentation?.size ?? Math.max(limits.min, rawSize)
  const zIndex = state.zIndex ?? limits.zIndex

  return (
    <aside
      data-testid={`drawer-${slot}`}
      data-r8b-drawer-slot={slot}
      data-r8b-drawer-z-index={zIndex}
      data-r8b-drawer-chrome={slot === 'statusbar' ? 'compact' : 'standard'}
      data-drawer-presentation={presentation?.mode ?? 'docked'}
      aria-hidden={presentation?.interactive === false ? true : undefined}
      {...(presentation?.interactive === false ? { inert: '' } : {})}
      className={`${getSlotClassName(slot)} flex flex-col overflow-hidden bg-surface-900 text-text-primary radius-sm`}
      style={{
        ...getSlotStyle(slot, size, presentation?.zIndex ?? zIndex),
        top: presentation?.top,
        bottom: presentation?.bottom,
        visibility: presentation?.interactive === false && presentation.mode === 'overlay' ? 'hidden' : undefined
      }}
    >
      {slot !== 'statusbar' && <DrawerHeader slot={slot} />}
      <div className={getContentClassName(slot, state.contentId)} data-testid={`drawer-${slot}-content`}>
        <DrawerContentRegistry slot={slot} contentId={state.contentId} handoffState={handoff?.handoffState} onReady={handoff ? onReady : undefined} />
      </div>
      <DrawerResizeHandle slot={slot} displayedSize={size} />
    </aside>
  )
}
