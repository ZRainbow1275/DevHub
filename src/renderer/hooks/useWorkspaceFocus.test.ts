import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useWorkspaceFocus } from './useWorkspaceFocus'

describe('useWorkspaceFocus', () => {
  it('auto-collapses non-workspace columns while manual expansion wins for the current context', () => {
    const { result, rerender } = renderHook(
      ({ active }) => useWorkspaceFocus(active),
      { initialProps: { active: true } }
    )

    expect(result.current.origin).toBe('automatic')
    expect(result.current.navigationCollapsed).toBe(true)
    expect(result.current.projectsCollapsed).toBe(true)

    act(() => result.current.setProjectsExpanded(true))
    expect(result.current.origin).toBe('manual')
    expect(result.current.projectsCollapsed).toBe(false)
    expect(result.current.navigationCollapsed).toBe(true)

    act(() => result.current.restoreRegularLayout())
    expect(result.current.navigationCollapsed).toBe(false)
    expect(result.current.projectsCollapsed).toBe(false)

    rerender({ active: false })
    expect(result.current.active).toBe(false)
    expect(result.current.navigationCollapsed).toBe(false)
    expect(result.current.projectsCollapsed).toBe(false)

    rerender({ active: true })
    expect(result.current.origin).toBe('automatic')
    expect(result.current.navigationCollapsed).toBe(true)
    expect(result.current.projectsCollapsed).toBe(true)
  })
})
