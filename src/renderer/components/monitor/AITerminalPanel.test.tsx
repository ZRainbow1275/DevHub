import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { AITask } from '@shared/types-extended'
import type {
  ConsoleTargetCapabilityResult,
  ManagedTerminalOperationResult,
  ManagedTerminalResizeRequest,
  ManagedTerminalSession
} from '@shared/schemas/external-terminal'
import i18n from '../../i18n'
import { AITerminalPanel } from './AITerminalPanel'

const xtermHarness = vi.hoisted(() => ({
  created: 0,
  write: vi.fn(),
  reset: vi.fn(),
  resize: vi.fn(),
  focus: vi.fn(),
  loadAddon: vi.fn(),
  dispose: vi.fn(),
  dataListener: null as ((data: string) => void) | null,
  autoCompleteWrites: true,
  pendingWriteCallbacks: [] as Array<() => void>,
}))

const fitHarness = vi.hoisted(() => ({
  proposed: { cols: 112, rows: 36 },
  proposeDimensions: vi.fn(() => fitHarness.proposed),
  dispose: vi.fn(),
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor() {
      xtermHarness.created += 1
    }
    options = { disableStdin: true, cursorBlink: false }
    cols = 80
    rows = 24
    open = vi.fn()
    reset = xtermHarness.reset
    resize = vi.fn((cols: number, rows: number) => {
      this.cols = cols
      this.rows = rows
      xtermHarness.resize(cols, rows)
    })
    write = xtermHarness.write
    focus = xtermHarness.focus
    loadAddon = xtermHarness.loadAddon
    getSelection = vi.fn(() => '')
    buffer = {
      active: {
        length: 0,
        getLine: vi.fn(),
      },
    }
    onData = vi.fn((listener: (data: string) => void) => {
      xtermHarness.dataListener = listener
      return { dispose: () => { xtermHarness.dataListener = null } }
    })
    dispose = xtermHarness.dispose
  }
}))

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    proposeDimensions = fitHarness.proposeDimensions
    dispose = fitHarness.dispose
  }
}))

const task: AITask = {
  id: 'task-console-42',
  toolType: 'codex',
  pid: 4242,
  windowHwnd: 9001,
  alias: 'Codex writing session',
  profileId: 'profile-codex',
  codexSessionId: '019fa56b-4a24-7932-a83b-111111111111',
  identitySource: 'launch-record',
  startTime: Date.now() - 60_000,
  status: {
    state: 'waiting',
    phase: 'thinking',
    lastActivity: Date.now() - 1000,
  },
  monitorState: 'waiting-input',
  metrics: {
    cpuHistory: [0.1],
    outputLineCount: 8,
    lastOutputTime: Date.now() - 1000,
    idleDuration: 1000,
    outputRate: 0,
  },
  detectionSignals: {
    completionScore: 0,
    phaseConfidence: 0.8,
    activeIndicators: [],
    inConfirmationWindow: false,
  },
}

describe('AITerminalPanel', () => {
  const readTail = vi.fn(async () => ({
    ok: true,
    pid: 4242,
    text: 'C:\\work> codex\nWaiting for input',
    lineCount: 2,
    attached: true,
  }))
  const targetCapability = vi.fn(async (): Promise<ConsoleTargetCapabilityResult> => ({
    pid: 4242,
    mode: 'console-bridge-ro',
    readable: true,
    writable: false,
    checkedAt: 1,
  }))
  const injectExecute = vi.fn(async () => ({
    success: true,
    error: null,
  }))
  const scan = vi.fn(async () => ({
    success: true,
    data: [{ hwnd: task.windowHwnd, isMinimized: false }],
  }))
  const focus = vi.fn(async () => ({
    success: true,
    hwnd: task.windowHwnd ?? null,
  }))
  const restore = vi.fn(async () => ({ success: true }))
  const minimize = vi.fn(async () => ({ success: true }))
  const relaunch = vi.fn(async (input: { id: string }) => ({
    total: 1,
    launched: 0,
    reattached: 1,
    failed: 0,
    items: [{ tabId: input.id, outcome: 'reattached' as const, pid: task.pid, degradedDanger: false }]
  }))
  const managedSession: ManagedTerminalSession = {
    id: '11111111-1111-4111-8111-111111111111',
    pid: 5252,
    title: 'Codex writing session',
    cwd: 'D:/work',
    ownerTaskId: task.id,
    ownerTaskStartedAt: task.startTime,
    shell: 'default' as const,
    launchMode: 'profile',
    toolType: 'codex',
    profileId: task.profileId ?? null,
    tabId: null,
    stableKey: null,
    cols: 100,
    rows: 30,
    status: 'running' as const,
    createdAt: 1,
    exitedAt: null,
    exitCode: null,
    signal: null,
  }
  const managedList = vi.fn(async (): Promise<{ sessions: Array<typeof managedSession>; listedAt: number }> => ({
    sessions: [],
    listedAt: 1,
  }))
  const managedSubscribe = vi.fn(async (input: { sessionId: string }) => ({ ok: true, sessionId: input.sessionId }))
  const managedUnsubscribe = vi.fn(async (input: { sessionId: string }) => ({ ok: true, sessionId: input.sessionId }))
  const managedCreate = vi.fn(async () => ({ ok: true, available: true, session: managedSession }))
  const managedResumeCodex = vi.fn(async () => ({ ok: true, available: true, session: managedSession }))
  const managedRead = vi.fn(async () => ({ ok: true, sessionId: managedSession.id, text: 'D:/work>', sequence: 0, session: managedSession }))
  const managedWrite = vi.fn(async () => ({ ok: true, sessionId: managedSession.id, session: managedSession }))
  const managedResize = vi.fn(async (
    _input: ManagedTerminalResizeRequest
  ): Promise<ManagedTerminalOperationResult> => ({ ok: true, sessionId: managedSession.id, session: managedSession }))
  const managedClose = vi.fn(async () => ({ ok: true, sessionId: managedSession.id, session: managedSession }))
  let managedOutputListener: ((event: { sessionId: string; data: string; sequence: number; emittedAt: number }) => void) | null = null
  let _managedExitListener: ((event: { sessionId: string; exitCode: number; signal: number | null; exitedAt: number }) => void) | null = null

  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    xtermHarness.write.mockReset()
    xtermHarness.write.mockImplementation((_data: string, callback?: () => void) => {
      if (!callback) return
      if (xtermHarness.autoCompleteWrites) callback()
      else xtermHarness.pendingWriteCallbacks.push(callback)
    })
    xtermHarness.created = 0
    xtermHarness.reset.mockReset()
    xtermHarness.resize.mockClear()
    xtermHarness.focus.mockClear()
    xtermHarness.loadAddon.mockClear()
    xtermHarness.dispose.mockClear()
    xtermHarness.dataListener = null
    xtermHarness.autoCompleteWrites = true
    xtermHarness.pendingWriteCallbacks = []
    fitHarness.proposed = { cols: 112, rows: 36 }
    fitHarness.proposeDimensions.mockClear()
    fitHarness.dispose.mockClear()
    readTail.mockReset()
    readTail.mockResolvedValue({
      ok: true,
      pid: 4242,
      text: 'C:\\work> codex\nWaiting for input',
      lineCount: 2,
      attached: true,
    })
    targetCapability.mockReset()
    targetCapability.mockResolvedValue({
      pid: 4242,
      mode: 'console-bridge-ro',
      readable: true,
      writable: false,
      checkedAt: 1,
    })
    injectExecute.mockReset()
    injectExecute.mockResolvedValue({ success: true, error: null })
    scan.mockReset()
    scan.mockResolvedValue({
      success: true,
      data: [{ hwnd: task.windowHwnd, isMinimized: false }],
    })
    focus.mockClear()
    restore.mockClear()
    minimize.mockClear()
    relaunch.mockClear()
    managedList.mockClear()
    managedSubscribe.mockClear()
    managedUnsubscribe.mockClear()
    managedCreate.mockClear()
    managedResumeCodex.mockClear()
    managedRead.mockClear()
    managedWrite.mockClear()
    managedResize.mockReset()
    managedResize.mockResolvedValue({ ok: true, sessionId: managedSession.id, session: managedSession })
    managedClose.mockClear()
    managedOutputListener = null
    _managedExitListener = null
    ;(window as unknown as { devhub: unknown }).devhub = {
      aiTask: {
        focus,
      },
      windowManager: {
        scan,
        focus,
        restore,
        minimize,
        onUpdated: () => () => {},
      },
      r8: {
        popout: {
          onBridgeMessage: () => () => {},
        },
        console: { readTail, targetCapability, probe: vi.fn() },
        inject: { execute: injectExecute },
        tab: { relaunch },
        terminal: {
          managed: {
            capabilities: vi.fn(async () => ({ available: true, backend: 'node-pty', checkedAt: 1 })),
            list: managedList,
            subscribe: managedSubscribe,
            unsubscribe: managedUnsubscribe,
            create: managedCreate,
            resumeCodex: managedResumeCodex,
            read: managedRead,
            write: managedWrite,
            resize: managedResize,
            close: managedClose,
            onOutput: (listener: typeof managedOutputListener) => {
              managedOutputListener = listener
              return () => { managedOutputListener = null }
            },
            onExit: (listener: typeof _managedExitListener) => {
              _managedExitListener = listener
              return () => { _managedExitListener = null }
            },
          },
        },
      },
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps an external session as a zero-capture native-window handoff', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    const handoff = await screen.findByTestId('ai-terminal-external-handoff')
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-preview-mode', 'external-recall')
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-mode', 'external')
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-connection', 'read-only')
    expect(screen.getByTestId('ai-terminal-panel')).not.toHaveAttribute('data-terminal-session-id')
    expect(screen.getByTestId('ai-terminal-output').parentElement).toHaveClass('min-h-0')
    expect(screen.getByTestId('ai-terminal-output').parentElement).not.toHaveClass('min-h-[260px]')
    expect(screen.queryByTestId('ai-terminal-external-preview')).not.toBeInTheDocument()
    expect(screen.getByText(/DevHub 不采集或重绘此外部窗口/)).toBeInTheDocument()
    expect(screen.queryByLabelText('终端输入')).not.toBeInTheDocument()
    expect(targetCapability).not.toHaveBeenCalled()
    expect(readTail).not.toHaveBeenCalled()
    expect(injectExecute).not.toHaveBeenCalled()
    expect(xtermHarness.created).toBe(0)

    fireEvent.doubleClick(handoff)
    await waitFor(() => expect(focus).toHaveBeenCalledWith({
      taskId: task.id,
      taskStartedAt: task.startTime,
    }))
  })

  it('keeps recall available without a managed-terminal bridge and never starts renderer capture', async () => {
    const r8 = window.devhub.r8
    if (!r8) throw new Error('expected R8 bridge')
    const originalTerminal = r8.terminal
    const mutableR8 = r8 as unknown as { terminal?: typeof originalTerminal }
    mutableR8.terminal = undefined

    try {
      render(
        <I18nextProvider i18n={i18n}>
          <AITerminalPanel task={{ ...task, windowHwnd: undefined }} cwd="D:/work" onClose={vi.fn()} />
        </I18nextProvider>
      )

      expect(await screen.findByTestId('ai-terminal-external-handoff')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: '召回原窗口' })).toHaveLength(2)
      expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-preview-mode', 'external-recall')
      expect(screen.queryByTestId('ai-terminal-external-preview')).not.toBeInTheDocument()
      expect(xtermHarness.created).toBe(0)
    } finally {
      mutableR8.terminal = originalTerminal
    }
  })

  it('continues the exact Codex session in a DevHub-owned PTY with streamed output and direct input', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))

    await waitFor(() => expect(managedResumeCodex).toHaveBeenCalledWith(expect.objectContaining({
      ownerTaskId: task.id,
      confirmedBy: 'ai-workspace-terminal',
    })))
    expect(managedCreate).not.toHaveBeenCalled()
    expect(await screen.findByText(/ConPTY \/ node-pty/)).toBeInTheDocument()
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('D:/work>', expect.any(Function)))

    await act(async () => {
      managedOutputListener?.({ sessionId: managedSession.id, data: 'ready\r\n', sequence: 1, emittedAt: 2 })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('ready\r\n', expect.any(Function)))

    expect(screen.queryByLabelText('终端输入')).not.toBeInTheDocument()

    xtermHarness.dataListener?.('x')
    await waitFor(() => expect(managedWrite).toHaveBeenCalledWith({ sessionId: managedSession.id, data: 'x' }))
  })

  it('unsubscribes while inactive, then appends a replay larger than the live renderer backlog without resetting xterm', async () => {
    managedList
      .mockResolvedValueOnce({
        sessions: [{ ...managedSession, pid: task.pid }],
        listedAt: 2,
      })
      .mockResolvedValueOnce({
        sessions: [{ ...managedSession, pid: task.pid }],
        listedAt: 3,
      })
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" active onClose={vi.fn()} />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedSubscribe).toHaveBeenCalledWith({ sessionId: managedSession.id }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledOnce())
    xtermHarness.reset.mockClear()
    managedUnsubscribe
      .mockRejectedValueOnce(new Error('transient unsubscribe failure'))
      .mockResolvedValueOnce({ ok: true, sessionId: managedSession.id })
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" active={false} onClose={vi.fn()} />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedUnsubscribe).toHaveBeenCalledTimes(2))
    expect(managedUnsubscribe).toHaveBeenLastCalledWith({ sessionId: managedSession.id })
    expect(xtermHarness.dispose).not.toHaveBeenCalled()
    xtermHarness.write.mockClear()
    await act(async () => {
      xtermHarness.dataListener?.('must-not-write-while-hidden')
      await new Promise(resolve => window.setTimeout(resolve, 20))
    })
    expect(managedWrite).not.toHaveBeenCalled()
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'must-not-render-while-hidden',
        sequence: 1,
        emittedAt: 3
      })
    })
    expect(xtermHarness.write).not.toHaveBeenCalled()

    const hiddenDelta = 'H'.repeat(96 * 1024)
    managedRead.mockResolvedValueOnce({
      ok: true,
      sessionId: managedSession.id,
      text: hiddenDelta,
      sequence: 1,
      session: managedSession
    })
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" active onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedSubscribe).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))
    expect(managedRead).toHaveBeenLastCalledWith({
      sessionId: managedSession.id,
      maxChars: 200_000,
      afterSequence: 0
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(hiddenDelta, expect.any(Function)))
    expect(xtermHarness.reset).not.toHaveBeenCalled()
    expect(xtermHarness.created).toBe(1)
    expect(xtermHarness.dispose).not.toHaveBeenCalled()
  })

  it('bounds live xterm backlog and resynchronizes from the managed tail after overflow', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('D:/work>', expect.any(Function)))

    xtermHarness.write.mockClear()
    xtermHarness.autoCompleteWrites = false
    managedRead
      .mockRejectedValueOnce(new Error('first resync failed'))
      .mockResolvedValueOnce({
        ok: true,
        sessionId: managedSession.id,
        text: 'resynced-tail',
        sequence: 20,
        session: managedSession
      })
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'first-live-write',
        sequence: 1,
        emittedAt: 2
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledOnce())

    act(() => {
      for (let sequence = 2; sequence <= 20; sequence += 1) {
        managedOutputListener?.({
          sessionId: managedSession.id,
          data: 'x'.repeat(8 * 1024),
          sequence,
          emittedAt: sequence + 1
        })
      }
    })
    expect(xtermHarness.write).toHaveBeenCalledOnce()

    act(() => {
      xtermHarness.pendingWriteCallbacks.shift()?.()
    })
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('resynced-tail', expect.any(Function)))
  })

  it('resynchronizes instead of committing a truncated pending tail when hydration overflows', async () => {
    const staleTail = 'A'.repeat(64 * 1024)
    const firstPending = 'B'.repeat(40 * 1024)
    const secondPending = 'C'.repeat(40 * 1024)
    const expectedTail = `${firstPending.slice(-(24 * 1024))}${secondPending}`
    let resolveFirstRead = (_value: Awaited<ReturnType<typeof managedRead>>): void => {
      throw new Error('first managed read was not started')
    }
    managedRead
      .mockImplementationOnce(() => new Promise(resolve => { resolveFirstRead = resolve }))
      .mockResolvedValueOnce({
        ok: true,
        sessionId: managedSession.id,
        text: expectedTail,
        sequence: 2,
        session: managedSession
      })

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledOnce())
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-connection', 'connecting')

    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: firstPending,
        sequence: 1,
        emittedAt: 2
      })
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: secondPending,
        sequence: 2,
        emittedAt: 3
      })
    })
    await act(async () => {
      resolveFirstRead({
        ok: true,
        sessionId: managedSession.id,
        text: staleTail,
        sequence: 0,
        session: managedSession
      })
      await Promise.resolve()
    })

    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(expectedTail, expect.any(Function)))
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-connection', 'connected')
    expect(xtermHarness.write).not.toHaveBeenCalledWith(
      `${staleTail.slice(-(24 * 1024))}${secondPending}`,
      expect.any(Function)
    )
  })

  it('single-flights concurrent same-session hydration without leaking a subscription refcount', async () => {
    type SubscriptionResult = Awaited<ReturnType<typeof managedSubscribe>>
    let resolveSubscription = (_value: SubscriptionResult): void => {
      throw new Error('managed subscription was not started')
    }
    managedSubscribe.mockImplementationOnce(() => new Promise(resolve => { resolveSubscription = resolve }))

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedSubscribe).toHaveBeenCalledOnce())
    fireEvent.click(await screen.findByRole('button', { name: '刷新输出' }))
    expect(managedSubscribe).toHaveBeenCalledOnce()

    await act(async () => {
      resolveSubscription({ ok: true, sessionId: managedSession.id })
      await Promise.resolve()
    })

    await waitFor(() => expect(managedRead).toHaveBeenCalledOnce())
    expect(managedUnsubscribe).not.toHaveBeenCalledWith({ sessionId: managedSession.id })
    xtermHarness.write.mockClear()
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'still-live-after-stale-subscribe',
        sequence: 1,
        emittedAt: 2
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'still-live-after-stale-subscribe',
      expect.any(Function)
    ))
  })

  it('replays output that arrived while the initial managed-tail read failed', async () => {
    let rejectRead = (_error: Error): void => { throw new Error('managed read was not started') }
    managedRead.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      rejectRead = reject
    }))
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalled())
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'arrived-during-hydration\r\n',
        sequence: 1,
        emittedAt: 2
      })
    })
    await act(async () => {
      rejectRead(new Error('tail read failed'))
      await Promise.resolve()
    })

    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'arrived-during-hydration\r\n',
      expect.any(Function)
    ))
    expect(await screen.findByText('tail read failed')).toBeInTheDocument()
  })

  it('keeps final output ahead of the exit marker when exit arrives during hydration', async () => {
    let resolveRead = (_value: Awaited<ReturnType<typeof managedRead>>): void => {
      throw new Error('managed read was not started')
    }
    managedRead.mockImplementationOnce(() => new Promise(resolve => {
      resolveRead = resolve
    }))
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalled())
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'final-output\r\n',
        sequence: 1,
        emittedAt: 2
      })
      _managedExitListener?.({
        sessionId: managedSession.id,
        exitCode: 0,
        signal: null,
        exitedAt: 3
      })
    })
    await act(async () => {
      resolveRead({
        ok: true,
        sessionId: managedSession.id,
        text: 'base\r\n',
        sequence: 0,
        session: managedSession
      })
      await Promise.resolve()
    })

    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'base\r\nfinal-output\r\n\r\n[DevHub managed PTY exited: 0]\r\n',
      expect.any(Function)
    ))
  })

  it('waits for an in-flight xterm write before appending a same-session replay delta', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('D:/work>', expect.any(Function)))

    xtermHarness.write.mockClear()
    xtermHarness.reset.mockClear()
    xtermHarness.autoCompleteWrites = false
    managedRead.mockResolvedValueOnce({
      ok: true,
      sessionId: managedSession.id,
      text: 'after-refresh',
      sequence: 2,
      session: managedSession
    })
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'live-before-refresh',
        sequence: 1,
        emittedAt: 2
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'live-before-refresh',
      expect.any(Function)
    ))

    fireEvent.click(screen.getByRole('button', { name: '刷新输出' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))
    expect(managedRead).toHaveBeenLastCalledWith({
      sessionId: managedSession.id,
      maxChars: 200_000,
      afterSequence: 1
    })
    expect(xtermHarness.reset).not.toHaveBeenCalled()
    expect(xtermHarness.write).not.toHaveBeenCalledWith('after-refresh', expect.any(Function))

    act(() => {
      xtermHarness.pendingWriteCallbacks.shift()?.()
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'after-refresh',
      expect.any(Function)
    ))
    expect(xtermHarness.reset).not.toHaveBeenCalled()
    act(() => {
      xtermHarness.pendingWriteCallbacks.shift()?.()
    })
  })

  it('serializes an exit marker with a slow live write and refreshes it exactly once', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('D:/work>', expect.any(Function)))

    const exitedSession = {
      ...managedSession,
      status: 'exited' as const,
      exitedAt: 3,
      exitCode: 0
    }
    xtermHarness.write.mockClear()
    xtermHarness.autoCompleteWrites = false
    managedRead
      .mockResolvedValueOnce({
        ok: true,
        sessionId: managedSession.id,
        text: 'final-output\r\n',
        sequence: 1,
        session: exitedSession
      })
      .mockResolvedValueOnce({
        ok: true,
        sessionId: managedSession.id,
        text: '',
        sequence: 1,
        session: exitedSession
      })
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'live-before-exit',
        sequence: 1,
        emittedAt: 2
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'live-before-exit',
      expect.any(Function)
    ))
    act(() => {
      _managedExitListener?.({
        sessionId: managedSession.id,
        exitCode: 0,
        signal: null,
        exitedAt: 3
      })
    })

    fireEvent.click(screen.getByRole('button', { name: '刷新输出' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))
    act(() => {
      xtermHarness.pendingWriteCallbacks.shift()?.()
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'final-output\r\n\r\n[DevHub managed PTY exited: 0]\r\n',
      expect.any(Function)
    ))
    expect(xtermHarness.write.mock.calls.filter(([output]) => (
      String(output).includes('[DevHub managed PTY exited: 0]')
    ))).toHaveLength(1)
    act(() => {
      xtermHarness.pendingWriteCallbacks.shift()?.()
    })

    fireEvent.click(screen.getByRole('button', { name: '刷新输出' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(3))
    await act(async () => { await Promise.resolve() })
    expect(xtermHarness.write.mock.calls.filter(([output]) => (
      String(output).includes('[DevHub managed PTY exited: 0]')
    ))).toHaveLength(1)
  })

  it('preserves the sequence watermark when a same-session refresh fails', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('D:/work>', expect.any(Function)))
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'once-only',
        sequence: 1,
        emittedAt: 2
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('once-only', expect.any(Function)))

    xtermHarness.write.mockClear()
    managedRead.mockRejectedValueOnce(new Error('refresh failed'))
    fireEvent.click(screen.getByRole('button', { name: '刷新输出' }))
    await screen.findByText('refresh failed')
    act(() => {
      managedOutputListener?.({
        sessionId: managedSession.id,
        data: 'duplicate-sequence',
        sequence: 1,
        emittedAt: 3
      })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(xtermHarness.write).not.toHaveBeenCalled()
  })

  it('ignores a stale hydration result that completes after a newer refresh', async () => {
    type ReadResult = Awaited<ReturnType<typeof managedRead>>
    let resolveOlder = (_value: ReadResult): void => {
      throw new Error('older managed read was not started')
    }
    let resolveNewer = (_value: ReadResult): void => {
      throw new Error('newer managed read was not started')
    }
    managedRead
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveNewer = resolve }))
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledOnce())
    fireEvent.click(await screen.findByRole('button', { name: '刷新输出' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))

    await act(async () => {
      resolveNewer({
        ok: true,
        sessionId: managedSession.id,
        text: 'new-tail',
        sequence: 2,
        session: managedSession
      })
      await Promise.resolve()
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith('new-tail', expect.any(Function)))
    const resetCountAfterNewer = xtermHarness.reset.mock.calls.length

    await act(async () => {
      resolveOlder({
        ok: true,
        sessionId: managedSession.id,
        text: 'old-tail',
        sequence: 1,
        session: managedSession
      })
      await Promise.resolve()
    })

    expect(xtermHarness.write).not.toHaveBeenCalledWith('old-tail', expect.any(Function))
    expect(xtermHarness.reset).toHaveBeenCalledTimes(resetCountAfterNewer)
  })

  it('flushes coalesced input before switching back to external recall', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.dataListener).not.toBeNull())

    act(() => {
      xtermHarness.dataListener?.('final-before-switch')
    })
    fireEvent.click(screen.getByRole('button', { name: '外部会话' }))

    await waitFor(() => expect(managedWrite).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      data: 'final-before-switch'
    }))
    await waitFor(() => expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-preview-mode', 'external-recall'))
    expect(xtermHarness.dispose).toHaveBeenCalledOnce()
    expect(xtermHarness.dataListener).toBeNull()
  })

  it('flushes the final coalesced input before the terminal component unmounts', async () => {
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.dataListener).not.toBeNull())

    act(() => {
      xtermHarness.dataListener?.('final-input')
      rendered.unmount()
    })

    await waitFor(() => expect(managedWrite).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      data: 'final-input'
    }))
  })

  it('retries a transient managed unsubscribe failure after the terminal component unmounts', async () => {
    managedList.mockResolvedValueOnce({
      sessions: [{ ...managedSession, pid: task.pid }],
      listedAt: 2,
    })
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedSubscribe).toHaveBeenCalledWith({ sessionId: managedSession.id }))
    managedUnsubscribe
      .mockRejectedValueOnce(new Error('transient unsubscribe failure'))
      .mockResolvedValueOnce({ ok: true, sessionId: managedSession.id })

    rendered.unmount()

    await waitFor(() => expect(managedUnsubscribe).toHaveBeenCalledTimes(2))
  })

  it('retries cleanup when a managed subscription resolves after unmount', async () => {
    type SubscriptionResult = Awaited<ReturnType<typeof managedSubscribe>>
    let resolveSubscribe = (_value: SubscriptionResult): void => {
      throw new Error('managed subscription was not started')
    }
    managedList.mockResolvedValueOnce({
      sessions: [{ ...managedSession, pid: task.pid }],
      listedAt: 2,
    })
    managedSubscribe.mockImplementationOnce(() => new Promise(resolve => {
      resolveSubscribe = resolve
    }))
    managedUnsubscribe
      .mockRejectedValueOnce(new Error('transient unsubscribe failure'))
      .mockResolvedValueOnce({ ok: true, sessionId: managedSession.id })
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedSubscribe).toHaveBeenCalledOnce())

    rendered.unmount()
    await act(async () => {
      resolveSubscribe({ ok: true, sessionId: managedSession.id })
      await Promise.resolve()
    })

    await waitFor(() => expect(managedUnsubscribe).toHaveBeenCalledTimes(2))
  })

  it('automatically reconnects a task that already belongs to a running managed PTY', async () => {
    managedList.mockResolvedValueOnce({
      sessions: [{ ...managedSession, pid: task.pid, ownerTaskId: task.id }],
      listedAt: 2,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByText(/ConPTY \/ node-pty/)).toBeInTheDocument()
    await waitFor(() => expect(managedRead).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      maxChars: 200_000,
    }))
    await waitFor(() => expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-connection', 'connected'))
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-session-id', managedSession.id)
    expect(managedCreate).not.toHaveBeenCalled()
    expect(readTail).not.toHaveBeenCalled()
  })

  it('hides the external handoff for a DevHub-owned task without a Windows HWND', async () => {
    const managedTask = {
      ...task,
      windowHwnd: undefined,
      identitySource: 'managed-terminal' as const,
      managedSessionId: managedSession.id
    }
    managedList.mockResolvedValueOnce({
      sessions: [{ ...managedSession, pid: managedTask.pid }],
      listedAt: 2,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={managedTask} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByText(/ConPTY \/ node-pty/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '外部会话' })).not.toBeInTheDocument()
  })

  it('hydrates an exact newly launched managed session without an external task or polling bridge', async () => {
    managedList.mockResolvedValueOnce({
      sessions: [managedSession],
      listedAt: 2,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel managedSessionId={managedSession.id} onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByText(/ConPTY \/ node-pty/)).toBeInTheDocument()
    await waitFor(() => expect(managedRead).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      maxChars: 200_000,
    }))
    expect(screen.queryByTestId('ai-terminal-external-handoff')).not.toBeInTheDocument()
    expect(readTail).not.toHaveBeenCalled()
    expect(targetCapability).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()

    xtermHarness.dataListener?.('native-input')
    await waitFor(() => expect(managedWrite).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      data: 'native-input',
    }))
  })

  it('presents a direct generic shell as a pure terminal body with host-owned controls', async () => {
    const shellSession: ManagedTerminalSession = {
      ...managedSession,
      title: 'Project shell',
      ownerTaskId: null,
      ownerTaskStartedAt: undefined,
      launchMode: 'shell',
      toolType: null,
      profileId: null
    }
    managedList.mockResolvedValueOnce({ sessions: [shellSession], listedAt: 2 })
    managedRead.mockResolvedValueOnce({
      ok: true,
      sessionId: shellSession.id,
      text: 'D:/work>',
      sequence: 0,
      session: shellSession
    })

    const controlsRef: {
      current: null | { copyOutput: () => Promise<void>; resync: () => Promise<void> }
    } = { current: null }
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel
          controlsRef={controlsRef}
          managedSessionId={shellSession.id}
          cwd={shellSession.cwd}
          presentation="managed-shell"
        />
      </I18nextProvider>
    )

    const panel = await screen.findByTestId('managed-shell-terminal-panel')
    await waitFor(() => expect(panel).toHaveAttribute('data-terminal-connection', 'connected'))
    expect(panel.textContent).not.toMatch(/Project shell|AI|Codex|外部会话|恢复会话|ConPTY|PID/)
    expect(screen.queryByTestId('ai-terminal-relaunch-saved')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '关闭终端' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '刷新终端' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '复制输出' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '停止终端进程' })).not.toBeInTheDocument()
    expect(controlsRef.current).toEqual({
      copyOutput: expect.any(Function),
      resync: expect.any(Function)
    })

    managedRead.mockClear()
    await act(async () => { await controlsRef.current?.resync() })
    expect(managedRead).toHaveBeenCalledWith({
      sessionId: shellSession.id,
      maxChars: 200_000,
      afterSequence: 0
    })
    rendered.unmount()
    expect(controlsRef.current).toBeNull()
    expect(managedClose).not.toHaveBeenCalled()
  })

  it('switches managed sessions in place without recreating xterm or crossing input and sequence state', async () => {
    const nextSession: ManagedTerminalSession = {
      ...managedSession,
      id: '11111111-1111-4111-8111-111111111112',
      pid: 5353,
      title: 'Next Codex session',
      ownerTaskId: 'task-console-43'
    }
    managedList
      .mockResolvedValueOnce({ sessions: [managedSession], listedAt: 2 })
      .mockResolvedValueOnce({ sessions: [nextSession], listedAt: 3 })
    managedRead
      .mockResolvedValueOnce({
        ok: true,
        sessionId: managedSession.id,
        text: 'first-tail',
        sequence: 50,
        session: managedSession
      })
      .mockResolvedValueOnce({
        ok: true,
        sessionId: nextSession.id,
        text: 'next-tail',
        sequence: 1,
        session: nextSession
      })

    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel managedSessionId={managedSession.id} onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedRead).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      maxChars: 200_000,
    }))
    expect(xtermHarness.created).toBe(1)

    act(() => {
      xtermHarness.dataListener?.('old-session-input')
    })
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel managedSessionId={nextSession.id} onClose={vi.fn()} />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedWrite).toHaveBeenCalledWith({
      sessionId: managedSession.id,
      data: 'old-session-input'
    }))
    await waitFor(() => expect(managedUnsubscribe).toHaveBeenCalledWith({
      sessionId: managedSession.id
    }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledWith({
      sessionId: nextSession.id,
      maxChars: 200_000,
    }))
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'next-tail',
      expect.any(Function)
    ))
    expect(xtermHarness.created).toBe(1)
    expect(xtermHarness.dispose).not.toHaveBeenCalled()

    xtermHarness.write.mockClear()
    await act(async () => {
      managedOutputListener?.({
        sessionId: nextSession.id,
        data: 'next-live',
        sequence: 2,
        emittedAt: 4
      })
    })
    await waitFor(() => expect(xtermHarness.write).toHaveBeenCalledWith(
      'next-live',
      expect.any(Function)
    ))
  })

  it('hydrates final output for an exact managed session that already exited', async () => {
    const exitedSession = {
      ...managedSession,
      status: 'exited' as const,
      exitedAt: Date.now(),
      exitCode: 0
    }
    managedList.mockResolvedValueOnce({
      sessions: [exitedSession],
      listedAt: 2,
    })
    managedRead.mockResolvedValueOnce({
      ok: true,
      sessionId: exitedSession.id,
      text: 'final-output',
      sequence: 1,
      session: exitedSession
    }).mockResolvedValueOnce({
      ok: true,
      sessionId: exitedSession.id,
      text: '',
      sequence: 1,
      session: exitedSession
    })

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel managedSessionId={exitedSession.id} onClose={vi.fn()} />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedRead).toHaveBeenCalledWith({
      sessionId: exitedSession.id,
      maxChars: 200_000,
    }))
    expect(screen.getByTestId('ai-terminal-panel')).toHaveTextContent('已退出')
    expect(xtermHarness.write).toHaveBeenCalledWith(
      expect.stringContaining('[DevHub managed PTY exited: 0]'),
      expect.any(Function)
    )

    xtermHarness.write.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '刷新输出' }))
    await waitFor(() => expect(managedRead).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(xtermHarness.write).not.toHaveBeenCalledWith(
      expect.stringContaining('[DevHub managed PTY exited: 0]'),
      expect.any(Function)
    )
  })

  it('disables exact migration when the external Codex launch has no bound session UUID', async () => {
    const unprovenTask = {
      ...task,
      codexSessionId: undefined
    }
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={unprovenTask} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' })).toHaveAttribute(
      'title',
      expect.stringContaining('精确 Codex 会话 UUID')
    )
    expect(managedResumeCodex).not.toHaveBeenCalled()
  })

  it('does not offer a native managed launch for an unsupported AI tool', async () => {
    const unsupportedTask = {
      ...task,
      toolType: 'cursor' as const,
      profileId: undefined,
      codexSessionId: undefined,
      identitySource: 'process' as const
    }
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={unsupportedTask} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    const button = await screen.findByRole('button', { name: '在 DevHub 启动原生会话' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', '该 AI 工具暂不支持由 DevHub 启动原生会话')
    fireEvent.click(button)
    expect(managedCreate).not.toHaveBeenCalled()
  })

  it('does not reconnect a managed PTY from an older process generation of the same task id', async () => {
    managedList.mockResolvedValueOnce({
      sessions: [{
        ...managedSession,
        pid: task.pid,
        ownerTaskId: task.id,
        ownerTaskStartedAt: task.startTime - 1
      }],
      listedAt: 2,
    })
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' })).toBeInTheDocument()
    expect(managedRead).not.toHaveBeenCalled()
  })

  it('does not let an external task claim an ownerless PTY by pid, stable key, or tab id', async () => {
    const externalTask = {
      ...task,
      stableKey: 'shared-stable-key',
      tabId: 'shared-tab-id',
      managedSessionId: undefined
    }
    managedList.mockResolvedValueOnce({
      sessions: [{
        ...managedSession,
        pid: task.pid,
        ownerTaskId: null,
        ownerTaskStartedAt: undefined,
        stableKey: externalTask.stableKey,
        tabId: externalTask.tabId
      }],
      listedAt: 2
    })

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={externalTask} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    expect(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' })).toBeInTheDocument()
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-mode', 'external')
    expect(managedRead).not.toHaveBeenCalled()
    expect(xtermHarness.created).toBe(0)
  })

  it('rejects a stale managed resume response from an older process generation', async () => {
    managedResumeCodex.mockResolvedValueOnce({
      ok: true,
      available: true,
      session: { ...managedSession, ownerTaskStartedAt: task.startTime - 1 }
    })
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    expect(await screen.findByText(/当前进程代际不一致/)).toBeInTheDocument()
    expect(managedRead).not.toHaveBeenCalled()
    expect(xtermHarness.created).toBe(0)
  })

  it('rechecks managed ownership when the same task id and pid acquire a new start time', async () => {
    const firstGeneration = {
      ...task,
      startTime: task.startTime - 100
    }
    managedList
      .mockResolvedValueOnce({ sessions: [], listedAt: 1 })
      .mockResolvedValueOnce({
        sessions: [{
          ...managedSession,
          pid: task.pid,
          ownerTaskId: task.id,
          ownerTaskStartedAt: firstGeneration.startTime
        }],
        listedAt: 2
      })
    const view = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={firstGeneration} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedList).toHaveBeenCalledTimes(1))

    view.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={{ ...firstGeneration, startTime: task.startTime }} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedList).toHaveBeenCalledTimes(2))
    expect(managedRead).not.toHaveBeenCalled()
  })

  it('does not hydrate a previous task after an in-place terminal switch', async () => {
    let resolveFirstList: ((value: { sessions: Array<typeof managedSession>; listedAt: number }) => void) | null = null
    managedList
      .mockImplementationOnce(() => new Promise(resolve => { resolveFirstList = resolve }))
      .mockResolvedValueOnce({ sessions: [], listedAt: 2 })
    const nextTask = { ...task, id: 'task-console-43', pid: 4343, windowHwnd: 9002 }
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedList).toHaveBeenCalledTimes(1))

    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={nextTask} cwd="D:/next" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedList).toHaveBeenCalledTimes(2))
    await act(async () => {
      resolveFirstList?.({
        sessions: [{ ...managedSession, pid: task.pid, ownerTaskId: task.id }],
        listedAt: 1
      })
      await Promise.resolve()
    })

    expect(managedRead).not.toHaveBeenCalled()
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-mode', 'external')
  })

  it('discards a late managed resume after the panel switches task generation', async () => {
    let resolveResume: ((value: {
      ok: true
      available: true
      session: ManagedTerminalSession
    }) => void) | null = null
    managedResumeCodex.mockImplementationOnce(() => new Promise(resolve => {
      resolveResume = resolve
    }))
    const nextTask = {
      ...task,
      id: 'task-console-43',
      pid: 4343,
      startTime: task.startTime + 1,
      windowHwnd: 9002
    }
    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(managedResumeCodex).toHaveBeenCalledOnce())
    rendered.rerender(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={nextTask} cwd="D:/next" onClose={vi.fn()} />
      </I18nextProvider>
    )
    await waitFor(() => expect(managedList).toHaveBeenCalledTimes(3))
    await act(async () => {
      resolveResume?.({ ok: true, available: true, session: managedSession })
      await Promise.resolve()
    })

    expect(managedRead).not.toHaveBeenCalled()
    expect(screen.getByTestId('ai-terminal-panel')).toHaveAttribute('data-terminal-mode', 'external')
    expect(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' })).toBeEnabled()
  })

  it('uses measured xterm dimensions and coalesces resize observer bursts', async () => {
    let resizeCallback: (() => void) | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        resizeCallback = callback
      }
      observe() {}
      disconnect() {}
    })

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={task} cwd="D:/work" onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '在 DevHub 恢复此 Codex 会话' }))
    await waitFor(() => expect(xtermHarness.loadAddon).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(xtermHarness.resize).toHaveBeenCalledWith(112, 36))
    xtermHarness.resize.mockClear()
    fitHarness.proposeDimensions.mockClear()
    fitHarness.proposed = { cols: 120, rows: 40 }

    act(() => {
      for (let index = 0; index < 20; index += 1) resizeCallback?.()
    })

    await waitFor(() => expect(xtermHarness.resize).toHaveBeenCalledWith(120, 40))
    expect(fitHarness.proposeDimensions).toHaveBeenCalledTimes(1)
    expect(xtermHarness.resize).toHaveBeenCalledTimes(1)
  })

  it('retries the same managed dimensions after a resolved resize failure', async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
    const shellSession: ManagedTerminalSession = {
      ...managedSession,
      title: 'Project shell',
      ownerTaskId: null,
      ownerTaskStartedAt: undefined,
      launchMode: 'shell',
      toolType: null,
      profileId: null,
    }
    fitHarness.proposed = { cols: 80, rows: 24 }
    managedList.mockResolvedValueOnce({ sessions: [shellSession], listedAt: 2 })
    managedRead.mockResolvedValueOnce({
      ok: true,
      sessionId: shellSession.id,
      text: 'D:/work>',
      sequence: 0,
      session: shellSession,
    })
    managedResize
      .mockResolvedValueOnce({ ok: false, sessionId: shellSession.id, error: 'E_RESIZE_FAILED' })
      .mockResolvedValue({ ok: true, sessionId: shellSession.id, session: shellSession })

    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel
          active
          cwd={shellSession.cwd}
          managedSessionId={shellSession.id}
          presentation="managed-shell"
        />
      </I18nextProvider>
    )

    await waitFor(() => expect(managedResize).toHaveBeenCalledTimes(2))
    expect(managedResize.mock.calls[0]?.[0]).toEqual({
      sessionId: shellSession.id,
      cols: 80,
      rows: 24
    })
    expect(managedResize.mock.calls[1]?.[0]).toEqual(managedResize.mock.calls[0]?.[0])
    expect(screen.getByText('E_RESIZE_FAILED')).toBeInTheDocument()
  })

  it('relaunches a linked saved session through the reattach-first Tab pipeline', async () => {
    const linkedTask = {
      ...task,
      tabId: '22222222-2222-4222-8222-222222222222',
      profileId: '33333333-3333-4333-8333-333333333333',
      workingDir: 'D:/work'
    }
    render(
      <I18nextProvider i18n={i18n}>
        <AITerminalPanel task={linkedTask} cwd={linkedTask.workingDir} onClose={vi.fn()} />
      </I18nextProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: '启动/重连会话' }))

    await waitFor(() => expect(relaunch).toHaveBeenCalledWith({
      id: linkedTask.tabId,
      reattachIfRunning: true,
      confirmedBy: 'ai-workspace-terminal'
    }))
    expect(await screen.findByText('已重新连接到现有保存会话')).toBeInTheDocument()
    expect(managedCreate).not.toHaveBeenCalled()
  })
})
