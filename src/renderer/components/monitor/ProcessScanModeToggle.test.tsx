import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useScanModeStore } from '../../stores/scanModeStore'
import { ProcessScanModeToggle } from './ProcessScanModeToggle'

afterEach(() => {
  cleanup()
  useScanModeStore.getState().resetForTests()
})

describe('ProcessScanModeToggle', () => {
  it('exposes requested state, pending target, and typed stale status accessibly', () => {
    useScanModeStore.setState({
      requestedMode: 'all',
      effectiveMode: 'all',
      inventoryMode: 'dev',
      revision: 4,
      scanRevision: 3,
      pending: false,
      pendingMode: null,
      stale: true,
      retryable: true,
      failureCode: 'E_SCAN_FAILED',
      failureReason: '扫描失败'
    })
    render(<ProcessScanModeToggle />)

    const toggle = screen.getByTestId('toggle-all-processes')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAttribute('data-effective-mode', 'all')
    expect(toggle).toHaveAttribute('data-inventory-mode', 'dev')
    expect(screen.getByRole('status')).toHaveTextContent('E_SCAN_FAILED')
  })

  it('uses the one shared toggle action', () => {
    const toggle = vi.fn().mockResolvedValue('all')
    useScanModeStore.setState({ toggle })
    render(<ProcessScanModeToggle />)
    fireEvent.click(screen.getByTestId('toggle-all-processes'))
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('uses a distinct status id for each mounted toggle instance', () => {
    useScanModeStore.setState({
      stale: true,
      retryable: true,
      failureCode: 'E_SCAN_FAILED',
      failureReason: 'provider unavailable'
    })
    render(
      <>
        <ProcessScanModeToggle />
        <ProcessScanModeToggle />
      </>
    )

    const statuses = screen.getAllByRole('status')
    const statusIds = statuses.map(status => status.id)
    expect(new Set(statusIds).size).toBe(2)
    for (const button of screen.getAllByTestId('toggle-all-processes')) {
      expect(statusIds).toContain(button.getAttribute('aria-describedby'))
    }
  })
})
