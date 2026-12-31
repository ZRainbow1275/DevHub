import { useEffect, type ReactNode } from 'react'
import { popoutBridgeMessageSchema, type PopoutBridgeMessage } from '@shared/schemas/r8-runtime'
import { isActiveDrawerSlot } from './drawer-model'
import { useDrawerStore, type DrawerHandoffPrepare } from '../../stores/drawerStore'
import { useProcessStore } from '../../stores/processStore'
import { useWindowStore } from '../../stores/windowStore'
import { usePortStore } from '../../stores/portStore'
import { schedulePopoutContentReadyAfterPaint } from '../../utils/popoutContentReady'

interface DrawerProviderProps {
  children: ReactNode
}

export function DrawerProvider({ children }: DrawerProviderProps) {
  const hydrate = useDrawerStore(store => store.hydrate)
  const setContent = useDrawerStore(store => store.setContent)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  useEffect(() => {
    const unsubscribe = window.devhub?.r8?.command?.onEvent?.((event) => {
      if (event.type !== 'drawer-open' || !isActiveDrawerSlot(event.slot) || !event.contentId) return
      void setContent(event.slot, event.contentId)
    })
    return () => {
      unsubscribe?.()
    }
  }, [setContent])

  useEffect(() => {
    const bridge = window.devhub?.r8?.popout
    if (!bridge?.onBridgeMessage) return
    let lastRevision = 0
    let active: { message: DrawerHandoffPrepare; dispose: (rollback: boolean) => void } | null = null
    const matches = (message: PopoutBridgeMessage) => active && 'transactionId' in message
      && active.message.windowId === message.windowId && active.message.transactionId === message.transactionId
      && active.message.nonce === message.nonce && active.message.handoffRevision === message.handoffRevision
      && active.message.handoffHash === message.handoffHash
    const unsubscribe = bridge.onBridgeMessage(raw => {
      const parsed = popoutBridgeMessageSchema.safeParse(raw)
      if (!parsed.success) return
      const message = parsed.data
      if (message.type === 'handoff-commit' || message.type === 'handoff-rollback') {
        if (!matches(message)) return
        active?.dispose(message.type === 'handoff-rollback')
        active = null
        return
      }
      if (message.type !== 'handoff-prepare' || message.handoffRevision < lastRevision || active
        || message.target.kind !== 'drawer' || message.handoffState.kind !== 'drawer'
        || message.target.contentId !== message.handoffState.state.contentId) return
      const handoff = message.handoffState
      const slot = handoff.state.slot
      if (!isActiveDrawerSlot(slot)) return
      const before = useDrawerStore.getState()
      const previous = before.states[slot]
      if (previous.updatedAt > handoff.state.updatedAt || (previous.open && previous.contentId !== handoff.state.contentId && previous.contentId !== 'popout.manager')) return
      const previousProcess = useProcessStore.getState()
      const previousWindow = useWindowStore.getState()
      const previousPort = usePortStore.getState()
      const detail = handoff.detailSelection
      const accepted = detail?.target.kind === 'process'
        ? previousProcess.applySelectionSnapshot(detail.target, detail.selectionRevision)
        : detail?.target.kind === 'window'
          ? previousWindow.applySelectionSnapshot(detail.target, detail.selectionRevision)
          : handoff.portDetailTarget && handoff.portSelectionRevision !== undefined
            ? previousPort.applySelectionSnapshot(handoff.portDetailTarget, handoff.portSelectionRevision) : true
      if (!accepted) return
      const prepared = handoff.state
      const terminal = handoff.terminalSelection && 'kind' in handoff.terminalSelection ? handoff.terminalSelection : undefined
      const terminalFields = terminal ? {
        terminalView: terminal.view, terminalSessionId: terminal.managedSessionId,
        terminalCwd: terminal.cwd, terminalCwdSource: terminal.cwdSource, terminalShell: terminal.shell
      } : {}
      useDrawerStore.setState({ states: { ...before.states, [slot]: prepared }, foregroundSlot: slot, handoff: message, handoffReady: false, ...terminalFields })
      lastRevision = message.handoffRevision
      let valid = true
      let scheduled = false
      let cancelPaint: () => void = () => undefined
      const invalidate = () => {
        if (!valid) return
        valid = false
        cancelPaint()
        const current = useDrawerStore.getState()
        const changed = { ...current.states[slot], updatedAt: Math.max(Date.now(), prepared.updatedAt + 1) }
        useDrawerStore.setState({ states: { ...current.states, [slot]: changed }, handoff: null, handoffReady: false })
        void window.devhub.r8.drawer.setState(changed).catch(error => useDrawerStore.setState({ error: String(error) }))
      }
      const selectionUnsubscribe = detail?.target.kind === 'process'
        ? useProcessStore.subscribe(state => { if (state.selectionRevision !== detail.selectionRevision) invalidate() })
        : detail?.target.kind === 'window'
          ? useWindowStore.subscribe(state => { if (state.selectionRevision !== detail.selectionRevision) invalidate() })
          : handoff.portDetailTarget
            ? usePortStore.subscribe(state => { if (state.selectionRevision !== handoff.portSelectionRevision) invalidate() }) : () => undefined
      const drawerUnsubscribe = useDrawerStore.subscribe(state => {
        if (!valid) return
        if (terminal && Object.entries(terminalFields).some(([key, value]) => state[key as keyof typeof terminalFields] !== value)) { invalidate(); return }
        if (state.states[slot] !== prepared) { invalidate(); return }
        if (!state.handoffReady || state.handoff !== message || scheduled) return
        scheduled = true
        cancelPaint = schedulePopoutContentReadyAfterPaint(ack => {
          if (!valid || useDrawerStore.getState().states[slot] !== prepared) return Promise.resolve()
          return bridge.bridgeMessage(ack)
        }, { windowId: message.windowId, type: 'content-ready', transactionId: message.transactionId,
          nonce: message.nonce, handoffRevision: message.handoffRevision, handoffHash: message.handoffHash })
      })
      active = { message, dispose: rollback => {
        valid = false
        cancelPaint(); selectionUnsubscribe(); drawerUnsubscribe()
        const current = useDrawerStore.getState()
        if (rollback) {
          // Only undo this transaction's temporary apply; never erase a newer user intent.
          if (current.states[slot] === prepared) useDrawerStore.setState({ states: { ...current.states, [slot]: previous }, foregroundSlot: current.foregroundSlot === slot ? before.foregroundSlot : current.foregroundSlot })
          if (detail?.target.kind === 'process' && previousProcess.selectionRevision !== detail.selectionRevision
            && useProcessStore.getState().selectionRevision === detail.selectionRevision) useProcessStore.setState({
            selectedPid: previousProcess.selectedPid, selectedProcessTarget: previousProcess.selectedProcessTarget,
            selectedProcessSnapshot: previousProcess.selectedProcessSnapshot, selectionRevision: previousProcess.selectionRevision
          })
          if (detail?.target.kind === 'window' && previousWindow.selectionRevision !== detail.selectionRevision
            && useWindowStore.getState().selectionRevision === detail.selectionRevision) useWindowStore.setState({
            selectedHwnd: previousWindow.selectedHwnd, selectedWindowTarget: previousWindow.selectedWindowTarget,
            selectedWindowSnapshot: previousWindow.selectedWindowSnapshot, selectionRevision: previousWindow.selectionRevision
          })
          if (handoff.portDetailTarget && previousPort.selectionRevision !== handoff.portSelectionRevision
            && usePortStore.getState().selectionRevision === handoff.portSelectionRevision) usePortStore.setState({
            selectedPort: previousPort.selectedPort, selectedPortTarget: previousPort.selectedPortTarget,
            selectedPortHint: previousPort.selectedPortHint, selectionRevision: previousPort.selectionRevision
          })
          if (terminal && current.states[slot] === prepared && Object.entries(terminalFields).every(([key, value]) => current[key as keyof typeof terminalFields] === value)) useDrawerStore.setState({
            terminalView: before.terminalView, terminalSessionId: before.terminalSessionId,
            terminalCwd: before.terminalCwd, terminalCwdSource: before.terminalCwdSource, terminalShell: before.terminalShell
          })
        }
        useDrawerStore.setState({ handoff: null, handoffReady: false })
      } }
    })
    return () => { unsubscribe(); active?.dispose(true) }
  }, [])

  return <>{children}</>
}
