import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getBasicInfo, killProcess, killProcessTree, loadInitialProcesses, processRows } = vi.hoisted(() => ({
  getBasicInfo: vi.fn(),
  killProcess: vi.fn(),
  killProcessTree: vi.fn(),
  loadInitialProcesses: vi.fn().mockResolvedValue([]),
  processRows: { current: [{ pid: 4242, name: 'codex.exe', startTimeReal: 1_000 }] },
}))

vi.mock('../../hooks/useSystemProcesses', () => ({
  useSystemProcesses: () => ({
    processes: processRows.current,
    loadInitialProcesses,
    getBasicInfo,
    getDeepDetail: vi.fn(),
    probeAccess: vi.fn(),
    getConnections: vi.fn(),
    getEnvironment: vi.fn(),
    getFullRelationship: vi.fn(),
    getProcessHistory: vi.fn(),
    getModules: vi.fn(),
    relaunchAsAdmin: vi.fn(),
    killProcess,
    killProcessTree,
    setProcessPriority: vi.fn(),
    openFileLocation: vi.fn(),
  }),
}))

vi.mock('../../hooks/useProcessHistory', () => ({
  useProcessHistory24h: () => ({ loadHistory: vi.fn() }),
}))

vi.mock('./ProcessDetailDrawer', () => ({
  ProcessDetailDrawer: ({ embedded, onClose, pid }: { embedded?: boolean; onClose: () => void; pid: number }) => (
    <div
      data-testid="process-detail-drawer-stub"
      data-embedded={String(Boolean(embedded))}
      data-pid={pid}
    >
      <button type="button" data-testid="process-detail-close-stub" onClick={onClose} />
    </div>
  ),
}))

import { ProcessDetailPopoutView } from './ProcessDetailPopoutView'

describe('process detail popout registry view', () => {
  beforeEach(() => {
    killProcess.mockClear()
    killProcessTree.mockClear()
    getBasicInfo.mockReset().mockResolvedValue(null)
    loadInitialProcesses.mockClear()
    processRows.current = [{ pid: 4242, name: 'codex.exe', startTimeReal: 1_000 }]
  })

  it('reuses the ready shared process snapshot without triggering another direct hydration', async () => {
    render(
      <ProcessDetailPopoutView initialTarget={{ kind: 'pid', value: '4242' }} />
    )

    const detail = await screen.findByTestId('process-detail-drawer-stub')
    expect(detail).toHaveAttribute('data-embedded', 'true')
    expect(detail).toHaveAttribute('data-pid', '4242')
    expect(screen.queryByTestId('process-view')).not.toBeInTheDocument()
    await waitFor(() => expect(loadInitialProcesses).not.toHaveBeenCalled())
  })

  it('hydrates through the cached loader only when the shared snapshot lacks the target', async () => {
    processRows.current = []

    render(
      <ProcessDetailPopoutView initialTarget={{ kind: 'pid', value: '4242' }} />
    )

    await waitFor(() => expect(loadInitialProcesses).toHaveBeenCalledTimes(1))
  })

  it('requests presentation close without closing the global window or destroying the process', async () => {
    const onRequestClose = vi.fn()
    const globalWindowClose = vi.spyOn(window, 'close').mockImplementation(() => undefined)

    render(
      <ProcessDetailPopoutView
        initialTarget={{ kind: 'pid', value: '4242' }}
        onRequestClose={onRequestClose}
      />
    )

    fireEvent.click(await screen.findByTestId('process-detail-close-stub'))

    expect(onRequestClose).toHaveBeenCalledTimes(1)
    expect(globalWindowClose).not.toHaveBeenCalled()
    expect(killProcess).not.toHaveBeenCalled()
    expect(killProcessTree).not.toHaveBeenCalled()
  })

  it('binds a canonical process target only to the exact PID generation', async () => {
    render(
      <ProcessDetailPopoutView
        initialTarget={{
          kind: 'pid',
          value: '4242',
          targetIdentity: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
        }}
      />
    )

    expect(await screen.findByTestId('process-detail-drawer-stub')).toHaveAttribute('data-pid', '4242')
    expect(screen.queryByTestId('process-detail-identity-pending')).not.toBeInTheDocument()
  })

  it.each([1_000, 2_000])('queries one cached row without a full snapshot and checks its exact generation: %s', async processStartedAt => {
    processRows.current = processStartedAt === 1_000 ? [] : [{ pid: 4242, name: 'replacement.exe', startTimeReal: 2_000 }]
    getBasicInfo.mockResolvedValue({ pid: 4242, name: 'worker.exe', startTimeReal: processStartedAt })

    render(
      <ProcessDetailPopoutView
        initialTarget={{
          kind: 'pid',
          value: '4242',
          targetIdentity: { kind: 'process', pid: 4242, processStartedAt: 1_000 }
        }}
      />
    )

    await act(async () => { expect(getBasicInfo).toHaveBeenCalledWith(4242) })
    expect(loadInitialProcesses).not.toHaveBeenCalled()
    if (processStartedAt === 1_000) {
      expect(await screen.findByTestId('process-detail-drawer-stub')).toHaveAttribute('data-pid', '4242')
    } else {
      expect(await screen.findByTestId('process-detail-identity-pending')).toBeInTheDocument()
      expect(screen.queryByTestId('process-detail-drawer-stub')).not.toBeInTheDocument()
    }
    expect(killProcess).not.toHaveBeenCalled()
    expect(killProcessTree).not.toHaveBeenCalled()
  })
})
