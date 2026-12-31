import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DrawerContentRegistry } from './DrawerContentRegistry'

const loadAggregate = vi.hoisted(() => vi.fn())

vi.mock('./DrawerContentModules', () => {
  loadAggregate()
  return { WindowDetailDrawerContent: () => <div data-testid="empty-window">no exact target</div> }
})
vi.mock('./ProcessDetailDrawerContent', () => ({
  ProcessDetailDrawerContent: ({ onReady }: { onReady?: () => void }) => <button type="button" data-testid="hydrated-process" onClick={onReady}>canonical process readiness</button>
}))

describe('drawer exact detail canonical readiness', () => {
  it('loads the process body without other drawers, and acknowledges only canonical readiness', async () => {
    const ready = vi.fn()
    const { unmount } = render(<DrawerContentRegistry slot="right" contentId="monitor.process-detail" onReady={ready} />)
    await waitFor(() => expect(screen.getByTestId('hydrated-process')).toBeInTheDocument())
    expect(ready).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('hydrated-process'))
    expect(ready).toHaveBeenCalledOnce()
    expect(loadAggregate).not.toHaveBeenCalled()

    unmount()
    const windowReady = vi.fn()
    render(<DrawerContentRegistry slot="right" contentId="monitor.window-detail" onReady={windowReady} />)
    await waitFor(() => expect(screen.getByTestId('empty-window')).toBeInTheDocument())
    expect(loadAggregate).toHaveBeenCalledOnce()
    expect(windowReady).not.toHaveBeenCalled()
  })
})
