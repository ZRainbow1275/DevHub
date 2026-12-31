import { describe, expect, it } from 'vitest'
import type { DrawerState } from '@shared/schemas/r8-runtime'
import {
  BUILTIN_DRAWER_CONTENTS,
  DRAWER_SLOTS,
  clampDrawerSize,
  computeDrawerLayout,
  createDefaultDrawerStateMap,
  drawerStatesToMap,
  getDrawerContentDefinition,
  getDrawerDefaultState,
  migrateLegacyDetailDrawerStates,
  updateDrawerOpen,
  updateDrawerSize
} from './drawer-model'

describe('R8.B drawer model', () => {
  it('jointly budgets all combinations without mutating requested size/pin or overlapping docked corners', () => {
    for (const width of [400, 640, 850, 1000, 1600]) for (const height of [300, 360, 650, 1000]) {
      const states = createDefaultDrawerStateMap(1)
      for (const slot of DRAWER_SLOTS) states[slot] = { ...states[slot], open: true, pinned: slot === 'top' }
      const before = JSON.stringify(states)
      const layout = computeDrawerLayout(states, { width, height }, 'bottom')
      expect(width - layout.docked.right).toBeGreaterThanOrEqual(Math.min(640, width))
      expect(height - layout.docked.top - layout.docked.bottom).toBeGreaterThanOrEqual(Math.min(360, height))
      if (layout.slots.right.mode === 'docked') {
        expect(layout.slots.right.top).toBe(layout.docked.top)
        expect(layout.slots.right.bottom).toBe(layout.docked.bottom)
      }
      expect(JSON.stringify(states)).toBe(before)
    }
  })

  it('brings a normally docked item forward temporarily when an overlay covers its controls', () => {
    const states = createDefaultDrawerStateMap(1)
    states.top = { ...states.top, open: true, pinned: true }
    states.bottom = { ...states.bottom, open: true }
    const layout = computeDrawerLayout(states, { width: 1000, height: 550 }, 'top')
    expect(layout.foregroundOverlay).toBe('top')
    expect(layout.slots.top).toMatchObject({ mode: 'overlay', interactive: true })
    expect(layout.slots.bottom.interactive).toBe(false)
    expect(states.top.pinned).toBe(true)
  })
  it('creates only the four docked drawer slots', () => {
    const states = createDefaultDrawerStateMap(1700000000000)

    expect(DRAWER_SLOTS).toEqual(['top', 'right', 'bottom', 'statusbar'])
    expect(Object.keys(states)).toEqual(DRAWER_SLOTS)
    expect(DRAWER_SLOTS.every(slot => states[slot].open === false)).toBe(true)
    expect(states.top.contentId).toBe(BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS)
    expect(states.right.width).toBe(360)
    expect(states.bottom.height).toBe(360)
    expect(states.statusbar.zIndex).toBe(1500)
  })

  it('registers the bottom terminal as a neutral project shell tool', () => {
    const terminal = getDrawerContentDefinition(BUILTIN_DRAWER_CONTENTS.BOTTOM_TERMINAL)
    expect(terminal).toMatchObject({ title: 'Terminal', defaultSlot: 'bottom', scope: 'project', initialSize: 360, minSize: 120 })
    expect(`${terminal?.title} ${terminal?.description}`).not.toMatch(/AI|Codex/i)
  })

  it('lets the compact Terminal resize to the ordinary bottom-drawer minimum', () => {
    const terminal = getDrawerDefaultState('bottom', 1)

    expect(updateDrawerSize(terminal, 120).height).toBe(120)
  })

  it('clamps slot sizes to the spec-03 boundaries', () => {
    expect(clampDrawerSize('top', 12)).toBe(120)
    expect(clampDrawerSize('right', 2000)).toBe(800)
    expect(clampDrawerSize('bottom', 90)).toBe(120)
    expect(clampDrawerSize('statusbar', 200)).toBe(96)
  })

  it('normalizes partial persisted states while preserving all four active slots', () => {
    const right = updateDrawerSize(updateDrawerOpen(getDrawerDefaultState('right', 1), true), 1600)
    const stateMap = drawerStatesToMap([right as DrawerState], 2)

    expect(stateMap.right.open).toBe(true)
    expect(stateMap.right.width).toBe(800)
    expect(stateMap.top.open).toBe(false)
    expect(stateMap.statusbar.contentId).toBe(BUILTIN_DRAWER_CONTENTS.STATUSBAR_AGGREGATE)
  })

  it('preserves open full-page detail drawers during hydration', () => {
    const portDetail = updateDrawerOpen(getDrawerDefaultState('right', 1), true, BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT)
    const notifications = updateDrawerOpen(getDrawerDefaultState('top', 1), true, BUILTIN_DRAWER_CONTENTS.TOP_NOTIFICATIONS)
    const migrated = migrateLegacyDetailDrawerStates([portDetail, notifications])

    expect(migrated[0].open).toBe(true)
    expect(migrated[0].contentId).toBe(BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT)
    expect(migrated[1].open).toBe(true)
  })

  it('drops a legacy floating drawer record without changing unrelated docked drawers', () => {
    const right = updateDrawerOpen(getDrawerDefaultState('right', 1), true, BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT)
    const floating = {
      ...getDrawerDefaultState('floating', 1),
      open: true,
      pinned: true,
      contentId: BUILTIN_DRAWER_CONTENTS.POPOUT_MANAGER
    }

    const migrated = migrateLegacyDetailDrawerStates([right, floating])
    expect(migrated.find(state => state.slot === 'right')).toMatchObject({ open: true, contentId: BUILTIN_DRAWER_CONTENTS.RIGHT_DETAIL_PORT })
    expect(migrated.some(state => state.slot === 'floating')).toBe(false)
    expect(drawerStatesToMap([right, floating])).not.toHaveProperty('floating')
    expect(getDrawerContentDefinition(BUILTIN_DRAWER_CONTENTS.POPOUT_MANAGER)).toMatchObject({
      defaultSlot: 'right',
      allowedSlots: ['right']
    })
  })
})
