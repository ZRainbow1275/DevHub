import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ProcessInfo, SortColumn, SortConfig } from '@shared/types-extended'
import type { SystemMetricsDegraded } from '@shared/schemas/system-monitor'
import { processBatchRequestSchema } from '@shared/schemas/r8-runtime'
import { ToastProvider } from '../ui/Toast'
import {
  executeExactProcessWindowAction,
  ProcessCard,
  ProcessItem,
  VirtualListView,
  runProcessBatchViaIpc
} from './ProcessView'

const baseProcess: ProcessInfo = {
  pid: 4242,
  ppid: 100,
  parentName: 'node.exe',
  name: 'vite.exe',
  command: 'pnpm dev',
  port: 5173,
  cpu: 12.5,
  memory: 256,
  status: 'running',
  startTime: Date.now() - 120_000,
  startTimeReal: 1_000,
  type: 'dev-server',
  workingDir: 'D:/Desktop/CREATOR ONE/devhub'
}

describe('basic measurement availability', () => {
  for (const surface of ['card', 'list'] as const) {
    it(`${surface} keeps legacy numeric zero unavailable`, () => {
      if (surface === 'card') renderProcessCard({ cpu: 0, memory: 0 })
      else renderProcessItem({ cpu: 0, memory: 0 })
      const root = screen.getByTestId(surface === 'card' ? 'process-card-4242' : 'process-row-4242')
      for (const field of ['cpu', 'memory']) {
        expect(root.querySelector(`[data-vm-field="${field}"]`)).toHaveAttribute('data-vm-status', 'data_missing')
        expect(root.querySelector(`[data-vm-field="${field}"]`)?.textContent).not.toMatch(/^0/)
      }
    })
    it(`${surface} displays proven warm CPU and readable RSS zeros`, () => {
      const values = { cpu: 0, memory: 0, measurementAvailability: { cpu: true, memory: true } }
      if (surface === 'card') renderProcessCard(values)
      else renderProcessItem(values)
      const root = screen.getByTestId(surface === 'card' ? 'process-card-4242' : 'process-row-4242')
      expect(root.querySelector('[data-vm-field="cpu"]')).toHaveAttribute('data-vm-status', 'ok')
      expect(root.querySelector('[data-vm-field="cpu"]')).toHaveTextContent('0.0%')
      expect(root.querySelector('[data-vm-field="memory"]')).toHaveAttribute('data-vm-status', 'ok')
      expect(root.querySelector('[data-vm-field="memory"]')).toHaveTextContent('0MB')
    })
    it(`${surface} does not promote cold CPU when RSS is readable`, () => {
      const values = { cpu: 0, memory: 0, measurementAvailability: { cpu: false, memory: true } }
      if (surface === 'card') renderProcessCard(values)
      else renderProcessItem(values)
      const root = screen.getByTestId(surface === 'card' ? 'process-card-4242' : 'process-row-4242')
      expect(root.querySelector('[data-vm-field="cpu"]')).toHaveAttribute('data-vm-status', 'data_missing')
      expect(root.querySelector('[data-vm-field="memory"]')).toHaveAttribute('data-vm-status', 'ok')
    })
  }
})

interface MonitorNavigateDetail {
  tab: string
  scope: {
    kind: string
    targetId: number
    depth: number
  }
}

function isMonitorNavigateEvent(event: Event): event is CustomEvent<MonitorNavigateDetail> {
  return event instanceof CustomEvent
}

function renderProcessCard(processOverrides: Partial<ProcessInfo> = {}) {
  const process = { ...baseProcess, ...processOverrides }
  const onKill = vi.fn()
  const onShowDetail = vi.fn()
  const onShowTree = vi.fn()
  const onEditTag = vi.fn()

  render(
    <ToastProvider>
      <ProcessCard
        process={process}
        index={0}
        maxMemory={1024}
        onKill={onKill}
        onShowDetail={onShowDetail}
        onShowTree={onShowTree}
        onEditTag={onEditTag}
      />
    </ToastProvider>
  )

  return {
    onKill,
    onShowDetail,
    onShowTree,
    onEditTag
  }
}

function renderProcessItem(processOverrides: Partial<ProcessInfo> = {}) {
  const process = { ...baseProcess, ...processOverrides }
  const onSelect = vi.fn()
  const onKill = vi.fn()
  const onShowDetail = vi.fn()
  const onShowTree = vi.fn()
  const onEditTag = vi.fn()

  render(
    <ToastProvider>
      <ProcessItem
        process={process}
        maxMemory={1024}
        isSelected={false}
        onSelect={onSelect}
        onKill={onKill}
        onShowDetail={onShowDetail}
        onShowTree={onShowTree}
        onEditTag={onEditTag}
      />
    </ToastProvider>
  )

  return {
    onSelect,
    onKill,
    onShowDetail,
    onShowTree,
    onEditTag
  }
}

function stubClipboardWrite() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  })
  return writeText
}

function stubProcessPopoutCreate() {
  const create = vi.fn().mockResolvedValue({
    windowId: 'popout-process-4242',
    surface: 'process-detail',
    targetId: 'pid:4242',
    mode: 'browserwindow',
    route: '/panel/process-detail',
    title: 'Process vite.exe (4242)',
    pinned: false,
    bounds: null,
    createdAt: Date.now(),
    bridgeState: 'connected'
  })
  Object.defineProperty(window, 'devhub', {
    configurable: true,
    value: {
      shell: { openPath: vi.fn() },
      r8: {
        popout: {
          create
        }
      }
    }
  })
  return create
}

describe('ProcessCard detail entrypoints', () => {
  it.each([
    ['short', 'shortHistoryStatus'],
    ['batch', 'history24hStatus'],
  ] as const)('shows typed %s history degradation, preserves the card, and retries to recovery', (_provider, statusProp) => {
    const onRetryHistory = vi.fn()
    const props = {
      process: baseProcess,
      index: 0,
      maxMemory: 1024,
      onKill: vi.fn(),
      onShowDetail: vi.fn(),
      onShowTree: vi.fn(),
      onEditTag: vi.fn(),
      onRetryHistory,
    }
    const degraded = { state: 'degraded' as const, reason: 'history-not-sampled' }
    const available = { state: 'available' as const }
    const view = render(
      <ToastProvider>
        <ProcessCard {...props} {...{ [statusProp]: degraded }} />
      </ToastProvider>
    )

    const status = screen.getByTestId('process-card-history-status-4242')
    expect(status).toHaveAttribute('data-state', 'degraded')
    expect(status).toHaveAttribute('data-reason', 'history-not-sampled')
    expect(within(status).getByText('history-not-sampled')).toBeInTheDocument()
    fireEvent.click(within(status).getByRole('button', { name: '重试' }))
    expect(onRetryHistory).toHaveBeenCalledTimes(1)

    view.rerender(
      <ToastProvider>
        <ProcessCard {...props} {...{ [statusProp]: available }} />
      </ToastProvider>
    )
    expect(screen.queryByTestId('process-card-history-status-4242')).not.toBeInTheDocument()
    expect(screen.getByTestId('process-card-4242')).toBeInTheDocument()
  })

  it('refuses a card kill confirmation after the PID is rebound to a replacement generation', () => {
    const onKill = vi.fn()
    const renderCard = (process: ProcessInfo) => (
      <ToastProvider>
        <ProcessCard
          process={process}
          index={0}
          maxMemory={1024}
          onKill={onKill}
          onShowDetail={vi.fn()}
          onShowTree={vi.fn()}
          onEditTag={vi.fn()}
        />
      </ToastProvider>
    )
    const view = render(renderCard(baseProcess))

    fireEvent.click(screen.getByTitle('终止进程'))
    view.rerender(renderCard({ ...baseProcess, startTimeReal: 2_000 }))
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    expect(onKill).not.toHaveBeenCalled()
  })

  it('opens the process detail drawer when the card surface is double clicked', () => {
    const { onShowDetail } = renderProcessCard()

    const card = screen.getByTestId('process-card-4242')
    expect(card).toHaveAttribute('data-detail-entry', 'process-card-double-click')
    expect(card).toHaveAttribute('data-vm-fields', expect.stringContaining('ppid'))
    expect(within(card).getByText('父: node.exe (100)')).toBeInTheDocument()

    fireEvent.doubleClick(card)

    expect(onShowDetail).toHaveBeenCalledTimes(1)
    expect(onShowDetail).toHaveBeenCalledWith(4242)
  })

  it('keeps the card graph badge isolated from the double click detail shortcut', () => {
    const events: CustomEvent<MonitorNavigateDetail>[] = []
    const onNavigate = (event: Event) => {
      if (isMonitorNavigateEvent(event)) events.push(event)
    }
    window.addEventListener('devhub:monitor-navigate', onNavigate)

    const { onShowDetail } = renderProcessCard()
    const graphBadge = screen.getByTestId('process-card-graph-badge-4242')

    expect(graphBadge).toHaveAttribute('data-graph-entry', 'process-card-attached-topology')
    expect(graphBadge).toHaveAttribute('data-graph-kind', 'attached')
    expect(graphBadge).toHaveAttribute('data-graph-scope', 'process')
    expect(graphBadge).toHaveAttribute('data-graph-target-id', '4242')

    fireEvent.doubleClick(graphBadge)
    expect(onShowDetail).not.toHaveBeenCalled()

    fireEvent.click(graphBadge)

    expect(events).toHaveLength(1)
    expect(events[0].detail).toEqual({
      tab: 'process',
      pid: 4242,
      processStartedAt: 1000,
      scope: { kind: 'process', targetId: 4242, depth: 2 }
    })
    expect(onShowDetail).not.toHaveBeenCalled()

    window.removeEventListener('devhub:monitor-navigate', onNavigate)
  })

  it('exposes a real copy PID action from the process card context menu', async () => {
    const writeText = stubClipboardWrite()
    renderProcessCard()

    fireEvent.contextMenu(screen.getByTestId('process-card-4242'), { clientX: 40, clientY: 50 })
    fireEvent.click(screen.getByRole('button', { name: '复制 PID' }))

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('4242')
    await waitFor(() => expect(screen.getByText('PID 已复制到剪贴板')).toBeInTheDocument())
  })

  it('opens a real process BrowserWindow popout from the process card context menu', async () => {
    const createPopout = stubProcessPopoutCreate()
    renderProcessCard()

    fireEvent.contextMenu(screen.getByTestId('process-card-4242'), { clientX: 40, clientY: 50 })
    fireEvent.click(screen.getByRole('button', { name: '在独立窗口打开进程' }))

    await waitFor(() => expect(createPopout).toHaveBeenCalledTimes(1))
    expect(createPopout).toHaveBeenCalledWith({
      surface: 'process-detail',
      targetId: 'pid:4242',
      target: {
        kind: 'process',
        pid: 4242,
        processStartedAt: 1_000
      },
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'Process vite.exe (4242)'
    })
    await waitFor(() => expect(screen.getByText('进程已在新窗口打开')).toBeInTheDocument())
  })
})

describe('ProcessItem detail entrypoints', () => {
  it('confirms the exact list/group process target rather than a raw PID', () => {
    const { onKill } = renderProcessItem()

    fireEvent.click(screen.getByTitle('终止'))
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    expect(onKill).toHaveBeenCalledWith({ kind: 'process', pid: 4242, processStartedAt: 1_000 })
  })

  it('refuses a list/group kill confirmation after the PID is rebound to a replacement generation', () => {
    const onKill = vi.fn()
    const renderItem = (process: ProcessInfo) => (
      <ToastProvider>
        <ProcessItem
          process={process}
          maxMemory={1024}
          isSelected={false}
          onSelect={vi.fn()}
          onKill={onKill}
          onShowDetail={vi.fn()}
          onShowTree={vi.fn()}
          onEditTag={vi.fn()}
        />
      </ToastProvider>
    )
    const view = render(renderItem(baseProcess))

    fireEvent.click(screen.getByTitle('终止'))
    view.rerender(renderItem({ ...baseProcess, startTimeReal: 2_000 }))
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button')
    fireEvent.click(buttons[buttons.length - 1])

    expect(onKill).not.toHaveBeenCalled()
  })

  it('opens the process detail drawer when the list row is clicked', () => {
    const { onSelect, onShowDetail } = renderProcessItem()

    const row = screen.getByTestId('process-row-4242')
    expect(row).toHaveAttribute('data-detail-entry', 'process-row-click-drawer')
    expect(row).toHaveAttribute('data-vm-fields', expect.stringContaining('ppid'))
    expect(within(row).getByText('父: node.exe (100)')).toBeInTheDocument()

    fireEvent.click(row)

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onShowDetail).toHaveBeenCalledTimes(1)
    expect(onShowDetail).toHaveBeenCalledWith(4242)
  })

  it('keeps multi-select list clicks from opening the detail drawer', () => {
    const { onSelect, onShowDetail } = renderProcessItem()

    fireEvent.click(screen.getByTestId('process-row-4242'), { ctrlKey: true })

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onShowDetail).not.toHaveBeenCalled()
  })

  it('keeps the explicit detail button isolated from row selection', () => {
    const { onSelect, onShowDetail } = renderProcessItem()

    fireEvent.click(screen.getByTestId('process-detail-button-4242'))

    expect(onSelect).not.toHaveBeenCalled()
    expect(onShowDetail).toHaveBeenCalledTimes(1)
    expect(onShowDetail).toHaveBeenCalledWith(4242)
  })

  it('opens a real process BrowserWindow popout from the process row context menu', async () => {
    const createPopout = stubProcessPopoutCreate()
    renderProcessItem()

    fireEvent.contextMenu(screen.getByTestId('process-row-4242'), { clientX: 40, clientY: 50 })
    fireEvent.click(screen.getByRole('button', { name: '在独立窗口打开进程' }))

    await waitFor(() => expect(createPopout).toHaveBeenCalledTimes(1))
    expect(createPopout).toHaveBeenCalledWith({
      surface: 'process-detail',
      targetId: 'pid:4242',
      target: {
        kind: 'process',
        pid: 4242,
        processStartedAt: 1_000
      },
      mode: 'browserwindow',
      route: '/panel/process-detail',
      title: 'Process vite.exe (4242)'
    })
    await waitFor(() => expect(screen.getByText('进程已在新窗口打开')).toBeInTheDocument())
  })
})

// source: 02-spec §3.4/§6/§7 — F2 deep-field / per-proc-rate list columns. NEVER fabricate a 0 for an
// absent value; a genuinely missing field renders "不可用". The existing 8 columns + 4 views stay.

const UNAVAILABLE = '不可用'

function renderVirtualListView(
  processOverrides: Partial<ProcessInfo> = {},
  extra: {
    sortConfigs?: SortConfig[]
    degradedRateFamilies?: ReadonlySet<SystemMetricsDegraded>
    onSort?: (column: SortColumn, append: boolean) => void
  } = {}
) {
  const process = { ...baseProcess, ...processOverrides }
  const onSort = extra.onSort ?? vi.fn()
  render(
    <ToastProvider>
      <VirtualListView
        processes={[process]}
        maxMemory={1024}
        selectedPid={null}
        selectedPids={new Set()}
        sortConfigs={extra.sortConfigs ?? []}
        getProcessTag={() => undefined}
        getProcessHistory={() => undefined}
        onSelectProcess={vi.fn()}
        onKillProcess={vi.fn()}
        onShowDetail={vi.fn()}
        onShowTree={vi.fn()}
        onSort={onSort}
        onEditTag={vi.fn()}
        degradedRateFamilies={extra.degradedRateFamilies}
      />
    </ToastProvider>
  )
  return { onSort }
}

describe('ProcessView list deep-field columns (F2)', () => {
  const NEW_HEADER_TESTIDS = [
    'col-header-threads',
    'col-header-handles',
    'col-header-priority',
    'col-header-user',
    'col-header-starttimereal',
    'col-header-disk',
    'col-header-network',
    'col-header-gpu'
  ] as const

  it('renders the 8 new sortable column headers without removing the existing ones', () => {
    renderVirtualListView()
    for (const testId of NEW_HEADER_TESTIDS) {
      expect(screen.getByTestId(testId)).toBeInTheDocument()
    }
    // existing headers (R7-NO-DELETE) still present
    expect(screen.getByText('名称')).toBeInTheDocument()
    expect(screen.getByText('PID')).toBeInTheDocument()
    expect(screen.getByText('CPU')).toBeInTheDocument()
    expect(screen.getByText('内存')).toBeInTheDocument()
  })

  it('keeps headers and virtual rows aligned in one horizontal scroll plane', () => {
    renderVirtualListView()
    const horizontalScroll = screen.getByTestId('process-list-horizontal-scroll')
    const verticalScroll = screen.getByTestId('process-list-scroll')
    expect(horizontalScroll).toHaveClass('overflow-x-auto', 'overflow-y-hidden')
    expect(horizontalScroll).toContainElement(screen.getByTestId('col-header-threads'))
    expect(horizontalScroll).toContainElement(verticalScroll)
    expect(verticalScroll).toHaveClass('overflow-y-auto', 'overflow-x-hidden')

    const header = screen.getByTestId('process-list-header')
    // Render the row directly rather than relying on jsdom to calculate the
    // virtualizer viewport for this horizontal-layout contract.
    renderProcessItem()
    const row = screen.getByTestId('process-row-4242')
    expect(header.style.gridTemplateColumns).not.toBe('')
    expect(row.style.gridTemplateColumns).toBe(header.style.gridTemplateColumns)
    expect(row).toHaveAttribute('data-process-columns', header.getAttribute('data-process-columns'))
    expect(within(header).getByText('24h')).not.toHaveClass('hidden')
    expect(row.querySelector('[data-process-column="history"]')).not.toHaveClass('hidden')
  })

  it('sorts when a new column header is clicked (wires onSort with the column key)', () => {
    const { onSort } = renderVirtualListView()
    fireEvent.click(screen.getByTestId('col-header-gpu'))
    expect(onSort).toHaveBeenCalledWith('gpu', false)
    fireEvent.click(screen.getByTestId('col-header-disk'), { shiftKey: true })
    expect(onSort).toHaveBeenCalledWith('disk', true)
  })

  it('reflects the active sort direction on the header (data-sort)', () => {
    renderVirtualListView({}, { sortConfigs: [{ column: 'gpu', direction: 'desc' }] })
    expect(screen.getByTestId('col-header-gpu')).toHaveAttribute('data-sort', 'desc')
    // a non-active header has no data-sort
    expect(screen.getByTestId('col-header-disk')).not.toHaveAttribute('data-sort')
  })

  it('marks degraded rate families on the disk/network/gpu headers (honest "不可用", not 0)', () => {
    renderVirtualListView({}, { degradedRateFamilies: new Set<SystemMetricsDegraded>(['gpu', 'network']) })
    expect(screen.getByTestId('col-header-gpu')).toHaveAttribute('data-degraded', 'true')
    expect(screen.getByTestId('col-header-network')).toHaveAttribute('data-degraded', 'true')
    // disk is not degraded here
    expect(screen.getByTestId('col-header-disk')).not.toHaveAttribute('data-degraded')
  })
})

describe('ProcessItem deep-field cells (no fabrication)', () => {
  it('renders the real deep field/rate values when present (a genuine 0 still renders)', () => {
    renderProcessItem({
      threadCount: 24,
      handleCount: 512,
      priority: 8,
      userName: 'alice',
      diskReadRate: 1024,
      diskWriteRate: 0,
      netRate: 2048,
      gpuPercent: 0
    })
    const row = screen.getByTestId('process-row-4242')
    expect(within(row).getByText('24')).toBeInTheDocument()
    expect(within(row).getByText('512')).toBeInTheDocument()
    expect(within(row).getByText('8')).toBeInTheDocument()
    expect(within(row).getByText('alice')).toBeInTheDocument()
    // combined disk rate (1024 + 0) = 1024 B/s -> 1.0 KB/s, NOT "不可用"
    expect(within(row).getByText('1.0 KB/s')).toBeInTheDocument()
    // a genuine GPU 0% renders (counter present, value 0) — not "不可用"
    expect(within(row).getByText('0%')).toBeInTheDocument()
  })

  it('renders "不可用" (never "0") for genuinely absent deep/rate fields', () => {
    renderProcessItem({
      threadCount: undefined,
      handleCount: undefined,
      priority: undefined,
      userName: undefined,
      startTimeReal: undefined,
      diskReadRate: undefined,
      diskWriteRate: undefined,
      netRate: undefined,
      gpuPercent: undefined
    })
    const row = screen.getByTestId('process-row-4242')
    const threadsCell = within(row).getByText((_, el) => el?.getAttribute('data-vm-field') === 'threads')
    const gpuCell = within(row).getByText((_, el) => el?.getAttribute('data-vm-field') === 'gpu')
    const diskCell = within(row).getByText((_, el) => el?.getAttribute('data-vm-field') === 'disk')
    expect(threadsCell).toHaveTextContent(UNAVAILABLE)
    expect(gpuCell).toHaveTextContent(UNAVAILABLE)
    expect(diskCell).toHaveTextContent(UNAVAILABLE)
    // critical: an absent value is NEVER rendered as a fabricated 0
    expect(threadsCell).not.toHaveTextContent('0')
    expect(gpuCell).not.toHaveTextContent('0')
    expect(diskCell.textContent).not.toContain('0')
  })
})

describe('Process batch IPC handshake', () => {
  it('recovers terminal progress when the event arrives before the start response', async () => {
    const originalApi = window.devhub.systemProcess
    const api = {} as NonNullable<typeof window.devhub.systemProcess>
    const jobId = '11111111-1111-4111-8111-111111111111'
    const terminalProgress = {
      jobId,
      total: 1,
      completed: 1,
      failed: 0,
      results: [{ pid: 4242, status: 'ok' as const }],
      state: 'completed' as const,
    }
    let resolveStart!: (value: { jobId: string }) => void
    let progressListener!: (progress: typeof terminalProgress) => void
    const batchStatus = vi.fn().mockResolvedValue(terminalProgress)
    Object.assign(window.devhub, { systemProcess: api })
    Object.assign(api, {
      batchOp: vi.fn(() => new Promise<{ jobId: string }>(resolve => { resolveStart = resolve })),
      batchStatus,
      onBatchProgress: vi.fn((listener: typeof progressListener) => {
        progressListener = listener
        return vi.fn()
      }),
    })

    try {
      const onProgress = vi.fn()
      const pending = runProcessBatchViaIpc(processBatchRequestSchema.parse({
        action: 'tag',
        pids: [4242],
        args: { tag: 'handshake' },
        confirmed: false,
        dryRun: true,
      }), onProgress)

      progressListener(terminalProgress)
      expect(onProgress).not.toHaveBeenCalled()
      resolveStart({ jobId })

      await expect(pending).resolves.toEqual(terminalProgress)
      expect(batchStatus).toHaveBeenCalledWith(jobId)
      expect(onProgress).toHaveBeenCalledWith(terminalProgress)
    } finally {
      Object.assign(window.devhub, { systemProcess: originalApi })
    }
  })
})

describe('Process batch exact text injection', () => {
  it('fails closed when one process owns multiple visible exact Window siblings', async () => {
    const originalWindowManager = window.devhub.windowManager
    const windowRow = (hwnd: number, windowLeaseId: number) => ({
      hwnd,
      title: `Window ${hwnd}`,
      processName: 'vite.exe',
      pid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: `window-fingerprint-${hwnd}`,
      windowLeaseId,
      className: 'Chrome_WidgetWin_1',
      rect: { x: 10, y: 20, width: 1280, height: 720 },
      isVisible: true,
      isMinimized: false,
      isSystemWindow: false
    })
    const resolveTarget = vi.fn()
    const executeExact = vi.fn()
    Object.assign(window.devhub, {
      windowManager: {
        scan: vi.fn().mockResolvedValue({ success: true, data: [windowRow(9002, 8), windowRow(9001, 7)] }),
        resolveTarget,
        executeExact
      }
    })

    try {
      const request = processBatchRequestSchema.parse({
        action: 'inject-text',
        pids: [4242],
        targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
        args: { text: 'exact text' },
        confirmed: true,
        confirmedBy: 'process-batch-confirm-dialog'
      })

      await expect(executeExactProcessWindowAction(4242, request)).resolves.toEqual({
        success: false,
        error: 'E_AMBIGUOUS:multiple visible windows match the selected process'
      })
      expect(resolveTarget).not.toHaveBeenCalled()
      expect(executeExact).not.toHaveBeenCalled()
    } finally {
      Object.assign(window.devhub, { windowManager: originalWindowManager })
    }
  })

  it('resolves each selected process to one exact Window generation before sending text', async () => {
    const originalWindowManager = window.devhub.windowManager
    const resolvedTarget = {
      kind: 'window' as const,
      hwnd: 9001,
      ownerPid: 4242,
      ownerProcessStartedAt: 1_000,
      fingerprintHash: 'window-fingerprint-9001',
      windowLeaseId: 7
    }
    const scan = vi.fn().mockResolvedValue({
      success: true,
      data: [{
        hwnd: 9001,
        title: 'DevHub',
        processName: 'vite.exe',
        pid: 4242,
        ownerProcessStartedAt: resolvedTarget.ownerProcessStartedAt,
        fingerprintHash: resolvedTarget.fingerprintHash,
        windowLeaseId: resolvedTarget.windowLeaseId,
        className: 'Chrome_WidgetWin_1',
        rect: { x: 10, y: 20, width: 1280, height: 720 },
        isVisible: true,
        isMinimized: false,
        isSystemWindow: false
      }]
    })
    const resolveTarget = vi.fn(async (request: { requestId: string; window: Record<string, unknown> }) => ({
      requestId: request.requestId,
      observedAt: 1_234,
      status: 'resolved' as const,
      target: resolvedTarget,
      retryable: false as const
    }))
    const executeExact = vi.fn().mockResolvedValue({
      success: true,
      data: { characters: 10, mode: 'sendinput' }
    })
    Object.assign(window.devhub, {
      windowManager: { scan, resolveTarget, executeExact }
    })

    try {
      const request = processBatchRequestSchema.parse({
        action: 'inject-text',
        pids: [4242],
        targets: [{ kind: 'process', pid: 4242, processStartedAt: 1_000 }],
        args: { text: 'exact text' },
        confirmed: true,
        confirmedBy: 'process-batch-confirm-dialog'
      })

      await expect(executeExactProcessWindowAction(4242, request)).resolves.toEqual({
        success: true,
        data: { characters: 10, mode: 'sendinput' }
      })
      expect(scan).toHaveBeenCalledExactlyOnceWith(false)
      expect(resolveTarget).toHaveBeenCalledWith(expect.objectContaining({
        expectedTarget: resolvedTarget,
        window: expect.objectContaining({ hwnd: 9001, pid: 4242 }),
        requestId: expect.any(String)
      }))
      expect(resolveTarget.mock.calls[0]?.[0].window).not.toHaveProperty('ownerProcessStartedAt')
      expect(resolveTarget.mock.calls[0]?.[0].window).not.toHaveProperty('fingerprintHash')
      expect(executeExact).toHaveBeenCalledExactlyOnceWith({
        target: resolvedTarget,
        operation: 'send-text',
        text: 'exact text',
        confirmedBy: 'process-batch-confirm-dialog'
      })
    } finally {
      Object.assign(window.devhub, { windowManager: originalWindowManager })
    }
  })
})
