import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { popoutBridgeMessageSchema, type PopoutBridgeMessage } from '@shared/schemas/r8-runtime'
import { DrawerProvider } from './DrawerProvider'
import { DrawerSlot } from './DrawerSlot'
import { createDefaultDrawerStateMap } from './drawer-model'
import { useDrawerStore } from '../../stores/drawerStore'
import { useProcessStore } from '../../stores/processStore'

const harness = vi.hoisted(() => ({ onReady: undefined as (() => void) | undefined }))
vi.mock('./DrawerHeader', () => ({ DrawerHeader: () => null }))
vi.mock('./DrawerResizeHandle', () => ({ DrawerResizeHandle: () => null }))
vi.mock('./DrawerContentRegistry', () => ({ DrawerContentRegistry: (props: { onReady?: () => void; contentId: string | null }) => {
  harness.onReady = props.onReady
  return <button type="button" data-testid="canonical-ready" onClick={props.onReady}>{props.contentId}</button>
} }))

function prepare(): Extract<PopoutBridgeMessage, { type: 'handoff-prepare' }> {
  return popoutBridgeMessageSchema.parse({
    windowId: 'popout-process', type: 'handoff-prepare',
    transactionId: '11111111-1111-4111-8111-111111111111', nonce: '22222222-2222-4222-8222-222222222222',
    handoffRevision: 100, handoffHash: 'a'.repeat(64), target: { kind: 'drawer', contentId: 'monitor.process-detail' },
    handoffState: { schemaVersion: 1, kind: 'drawer',
      state: { ...createDefaultDrawerStateMap(200).right, open: true, contentId: 'monitor.process-detail' },
      detailSelection: { target: { kind: 'process', pid: 4242, processStartedAt: 1_000 }, selectionRevision: 10 }
    }, bounds: null, pinned: false
  }) as Extract<PopoutBridgeMessage, { type: 'handoff-prepare' }>
}

function prepareTerminal(): ReturnType<typeof prepare> {
  return popoutBridgeMessageSchema.parse({
    ...prepare(), windowId: 'popout-terminal', target: { kind: 'drawer', contentId: 'terminal' },
    handoffState: { schemaVersion: 1, kind: 'drawer',
      state: { ...createDefaultDrawerStateMap(200).bottom, open: true, contentId: 'terminal' },
      terminalSelection: { kind: 'managed-shell', view: 'terminal', managedSessionId: null,
        cwd: 'C:/incoming', cwdSource: 'explicit', shell: 'default' }
    }
  }) as ReturnType<typeof prepare>
}

function lifecycle(message: ReturnType<typeof prepare>, type: 'handoff-rollback' | 'handoff-commit'): PopoutBridgeMessage {
  return { windowId: message.windowId, type, transactionId: message.transactionId, nonce: message.nonce,
    handoffRevision: message.handoffRevision, handoffHash: message.handoffHash }
}

describe('drawer main renderer exact handoff', () => {
  let receive: ((message: PopoutBridgeMessage) => void) | undefined
  let frames: Array<FrameRequestCallback>
  const bridgeMessage = vi.fn(async () => undefined)
  const setState = vi.fn(async state => state)
  beforeEach(() => {
    receive = undefined; frames = []; harness.onReady = undefined
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.push(callback); return frames.length }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    useDrawerStore.setState({ states: { ...createDefaultDrawerStateMap(100), right: { ...createDefaultDrawerStateMap(100).right, open: true, contentId: 'popout.manager' } }, hydrated: true, foregroundSlot: 'right', handoff: null, handoffReady: false,
      terminalView: 'terminal', terminalSessionId: null, terminalCwd: 'C:/previous', terminalCwdSource: 'explicit', terminalShell: 'default', terminalMorphPending: false })
    useProcessStore.setState({ processes: [], selectedPid: 4242, selectedProcessTarget: { kind: 'process', pid: 4242, processStartedAt: 1_000 }, selectedProcessSnapshot: null, selectionRevision: 10 })
    Object.defineProperty(window, 'devhub', { configurable: true, value: { r8: { drawer: { setState }, popout: {
      onBridgeMessage: (callback: (message: PopoutBridgeMessage) => void) => { receive = callback; return () => { receive = undefined } }, bridgeMessage
    } } } })
    bridgeMessage.mockClear(); setState.mockClear()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('applies main-authoritative prepare before canonical readiness and sends matching ACK only after two paints', async () => {
    const message = prepare()
    render(<DrawerProvider><DrawerSlot slot="right" /></DrawerProvider>)
    expect(receive).toBeTypeOf('function')
    act(() => receive?.(message))
    expect(screen.getByTestId('canonical-ready')).toHaveTextContent('monitor.process-detail')
    expect(bridgeMessage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('canonical-ready'))
    act(() => frames.shift()?.(0)); expect(bridgeMessage).not.toHaveBeenCalled()
    await act(async () => frames.shift()?.(16))
    expect(bridgeMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'content-ready', windowId: message.windowId, transactionId: message.transactionId, nonce: message.nonce,
      handoffRevision: message.handoffRevision, handoffHash: message.handoffHash
    }))
  })

  it('keeps a newer selection and drawer edit through late readiness and a matching rollback', async () => {
    const message = prepare()
    render(<DrawerProvider><DrawerSlot slot="right" /></DrawerProvider>)
    act(() => receive?.(message))
    const lateReady = harness.onReady
    act(() => useProcessStore.getState().selectProcess(null))
    await act(async () => useDrawerStore.getState().setContent('right', 'settings'))
    act(() => lateReady?.())
    act(() => { frames.splice(0).forEach(callback => callback(0)) })
    act(() => receive?.(lifecycle(message, 'handoff-rollback')))
    expect(bridgeMessage).not.toHaveBeenCalled()
    expect(useProcessStore.getState().selectedProcessTarget).toBeNull()
    expect(useDrawerStore.getState().states.right.contentId).toBe('settings')
  })

  it('rejects an old incoming selection before apply and does not acknowledge an unrelated transaction', () => {
    const message = prepare()
    useProcessStore.setState({ selectionRevision: 11, selectedPid: null, selectedProcessTarget: null })
    render(<DrawerProvider><DrawerSlot slot="right" /></DrawerProvider>)
    act(() => receive?.(message))
    expect(useDrawerStore.getState().handoff).toBeNull()
    expect(useDrawerStore.getState().states.right.contentId).toBe('popout.manager')
    expect(useProcessStore.getState().selectedProcessTarget).toBeNull()
    expect(bridgeMessage).not.toHaveBeenCalled()
  })

  it.each(['handoff-rollback', 'handoff-commit'] as const)('only %s the matching temporary apply', type => {
    const message = prepare()
    useProcessStore.setState({ selectionRevision: 0, selectedPid: null, selectedProcessTarget: null })
    render(<DrawerProvider><DrawerSlot slot="right" /></DrawerProvider>)
    act(() => receive?.(message))
    expect(useProcessStore.getState().selectedProcessTarget).toEqual(message.handoffState.kind === 'drawer' ? message.handoffState.detailSelection?.target : null)
    act(() => receive?.({ ...lifecycle(message, type), nonce: '33333333-3333-4333-8333-333333333333' } as PopoutBridgeMessage))
    expect(useDrawerStore.getState().handoff).not.toBeNull()
    act(() => receive?.(lifecycle(message, type)))
    expect(useDrawerStore.getState().handoff).toBeNull()
    expect(useDrawerStore.getState().states.right.contentId).toBe(type === 'handoff-rollback' ? 'popout.manager' : 'monitor.process-detail')
    expect(useProcessStore.getState().selectedProcessTarget === null).toBe(type === 'handoff-rollback')
  })

  it.each(['matching rollback', 'provider cleanup'] as const)('preserves terminal A -> B -> A intent through %s and ignores late readiness', finish => {
    const message = prepareTerminal()
    const rendered = render(<DrawerProvider><DrawerSlot slot="bottom" /></DrawerProvider>)
    act(() => receive?.(message))
    expect(useDrawerStore.getState().terminalCwd).toBe('C:/incoming')
    const lateReady = harness.onReady
    act(() => useDrawerStore.getState().setTerminalCwd('C:/new-user-choice'))
    act(() => useDrawerStore.getState().setTerminalCwd('C:/incoming'))
    expect(setState).toHaveBeenCalledTimes(1)
    expect(useDrawerStore.getState().handoff).toBeNull()
    act(() => lateReady?.())
    act(() => { frames.splice(0).forEach(callback => callback(0)) })
    if (finish === 'matching rollback') act(() => receive?.(lifecycle(message, 'handoff-rollback')))
    else rendered.unmount()
    expect(useDrawerStore.getState().terminalCwd).toBe('C:/incoming')
    expect(useDrawerStore.getState().terminalCwdSource).toBe('explicit')
    expect(bridgeMessage).not.toHaveBeenCalled()
    expect(setState).toHaveBeenCalledTimes(1)
  })

  it.each(['handoff-rollback', 'handoff-commit'] as const)('only %s the matching owned terminal apply after canonical paint', async type => {
    const message = prepareTerminal()
    const previous = useDrawerStore.getState().states.bottom
    render(<DrawerProvider><DrawerSlot slot="bottom" /></DrawerProvider>)
    act(() => receive?.(message))
    fireEvent.click(screen.getByTestId('canonical-ready'))
    act(() => frames.shift()?.(0))
    await act(async () => frames.shift()?.(16))
    expect(bridgeMessage).toHaveBeenCalledTimes(1)
    act(() => receive?.({ ...lifecycle(message, type), nonce: '33333333-3333-4333-8333-333333333333' } as PopoutBridgeMessage))
    expect(useDrawerStore.getState().terminalCwd).toBe('C:/incoming')
    expect(useDrawerStore.getState().handoff).not.toBeNull()
    act(() => receive?.(lifecycle(message, type)))
    expect(useDrawerStore.getState().terminalCwd).toBe(type === 'handoff-rollback' ? 'C:/previous' : 'C:/incoming')
    expect(useDrawerStore.getState().states.bottom === previous).toBe(type === 'handoff-rollback')
    expect(useDrawerStore.getState().handoff).toBeNull()
    expect(setState).not.toHaveBeenCalled()
  })

  it('cleans up an owned terminal apply and cancels a queued paint ACK on unmount', () => {
    const message = prepareTerminal()
    const previous = useDrawerStore.getState().states.bottom
    const rendered = render(<DrawerProvider><DrawerSlot slot="bottom" /></DrawerProvider>)
    act(() => receive?.(message))
    fireEvent.click(screen.getByTestId('canonical-ready'))
    act(() => frames.shift()?.(0))
    rendered.unmount()
    act(() => { frames.splice(0).forEach(callback => callback(16)) })
    expect(receive).toBeUndefined()
    expect(useDrawerStore.getState().terminalCwd).toBe('C:/previous')
    expect(useDrawerStore.getState().states.bottom).toBe(previous)
    expect(bridgeMessage).not.toHaveBeenCalled()
    expect(setState).not.toHaveBeenCalled()
  })
})
