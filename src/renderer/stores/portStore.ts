import { create } from 'zustand'
import { PortInfo, PortFocusData, COMMON_DEV_PORTS } from '@shared/types-extended'
import { createPortDetailTargetKey, type PortDetailTarget } from '@shared/schemas/r8-runtime'

const MAX_PORT_DETAIL_ENTRIES = 64

interface PortConflict {
  port: number
  resolved: boolean
  timestamp: Date
}

interface PortState {
  ports: PortInfo[]
  conflicts: PortConflict[]
  isScanning: boolean
  lastScanTime: Date | null
  selectedPort: number | null
  selectedPortTarget: PortDetailTarget | null
  selectedPortHint: PortInfo | null
  selectionRevision: number
  // Actions
  setPorts: (ports: PortInfo[]) => void
  setScanning: (scanning: boolean) => void
  selectPort: (port: number | null) => void
  selectPortHint: (port: PortInfo | null) => void
  selectPortTarget: (target: PortDetailTarget | null) => void
  applySelectionSnapshot: (target: PortDetailTarget | null, revision: number) => boolean
  addConflict: (port: number) => void
  resolveConflict: (port: number) => void
  removePort: (target: PortDetailTarget) => void

  // Port detail cache (exact target tuple -> newest revision/data)
  portDetails: Map<string, { data: PortFocusData; revision: number }>
  updatePortDetail: (target: PortDetailTarget, detail: PortFocusData, revision: number) => PortFocusData

  // Computed
  getPortByNumber: (port: number) => PortInfo | undefined
  getCommonPorts: () => PortInfo[]
  getActiveConflicts: () => PortConflict[]
  isPortInUse: (port: number) => boolean
}

function isCompleteAvailability(state: PortFocusData['availability']['process']['state']): boolean {
  return state === 'ready' || state === 'empty'
}

function isCurrentSectionNewer(
  current: PortFocusData['availability']['process'],
  next: PortFocusData['availability']['process']
): boolean {
  return current.observedAt > next.observedAt
}

function invalidatesExactPortIdentity(data: PortFocusData): boolean {
  const reasons = Object.values(data.availability).map(section => section.unavailableReason)
  return reasons.some(reason => reason === 'port-target-missing'
    || reason === 'port-target-reused'
    || reason === 'process-generation-changed')
}

export function mergePortFocusData(
  current: PortFocusData,
  next: PortFocusData,
  preferNextAvailability = false
): PortFocusData {
  const clearInvalidIdentity = preferNextAvailability && invalidatesExactPortIdentity(next)
  const keepProcessAvailability = !preferNextAvailability
    && isCurrentSectionNewer(current.availability.process, next.availability.process)
  const keepSiblingAvailability = !preferNextAvailability
    && isCurrentSectionNewer(current.availability.siblingPorts, next.availability.siblingPorts)
  const keepConnectionAvailability = !preferNextAvailability
    && isCurrentSectionNewer(current.availability.connections, next.availability.connections)
  const keepChildrenAvailability = !preferNextAvailability
    && isCurrentSectionNewer(current.availability.processChildren, next.availability.processChildren)
  const keepProcessBody = !clearInvalidIdentity && (keepProcessAvailability
    || (!isCompleteAvailability(next.availability.process.state) && next.process === null && current.process !== null)
  )
  const keepSiblingBody = !clearInvalidIdentity && (keepSiblingAvailability
    || (!isCompleteAvailability(next.availability.siblingPorts.state) && next.siblingPorts.length === 0 && current.siblingPorts.length > 0)
  )
  const keepConnectionBody = !clearInvalidIdentity && (keepConnectionAvailability
    || (!isCompleteAvailability(next.availability.connections.state) && next.connections.length === 0 && current.connections.length > 0)
  )
  const keepChildrenBody = !clearInvalidIdentity && (keepChildrenAvailability
    || (!isCompleteAvailability(next.availability.processChildren.state) && next.processChildren.length === 0 && current.processChildren.length > 0)
  )
  return {
    port: {
      ...current.port,
      ...next.port,
      processName: next.port.processName || current.port.processName,
      foreignAddress: next.port.foreignAddress || current.port.foreignAddress,
      projectId: next.port.projectId || current.port.projectId,
      source: next.port.source || current.port.source
    },
    process: keepProcessBody ? current.process : next.process,
    siblingPorts: keepSiblingBody ? current.siblingPorts : next.siblingPorts,
    connections: keepConnectionBody ? current.connections : next.connections,
    processChildren: keepChildrenBody ? current.processChildren : next.processChildren,
    availability: {
      process: keepProcessAvailability ? current.availability.process : next.availability.process,
      siblingPorts: keepSiblingAvailability ? current.availability.siblingPorts : next.availability.siblingPorts,
      connections: keepConnectionAvailability ? current.availability.connections : next.availability.connections,
      processChildren: keepChildrenAvailability ? current.availability.processChildren : next.availability.processChildren
    }
  }
}

export const usePortStore = create<PortState>((set, get) => ({
  ports: [],
  conflicts: [],
  isScanning: false,
  lastScanTime: null,
  selectedPort: null,
  selectedPortTarget: null,
  selectedPortHint: null,
  selectionRevision: 0,
  portDetails: new Map(),

  setPorts: (ports) =>
    set((state) => state.ports === ports
      ? state
      : {
          ports,
          lastScanTime: new Date()
        }),

  setScanning: (isScanning) => set({ isScanning }),

  selectPort: (selectedPort) => set((state) => {
    if (
      state.selectedPort === selectedPort
      && state.selectedPortTarget === null
      && state.selectedPortHint === null
    ) return state
    return {
      selectedPort,
      selectedPortTarget: null,
      selectedPortHint: null,
      selectionRevision: state.selectionRevision + 1
    }
  }),

  selectPortHint: (selectedPortHint) => set((state) => {
    if (selectedPortHint === null && state.selectedPortHint === null) return state
    return {
      selectedPort: selectedPortHint?.port ?? null,
      selectedPortTarget: null,
      selectedPortHint: selectedPortHint ? { ...selectedPortHint } : null,
      selectionRevision: state.selectionRevision + 1
    }
  }),

  selectPortTarget: (selectedPortTarget) => set((state) => {
    const currentKey = state.selectedPortTarget ? createPortDetailTargetKey(state.selectedPortTarget) : null
    const nextKey = selectedPortTarget ? createPortDetailTargetKey(selectedPortTarget) : null
    if (currentKey === nextKey && state.selectedPortHint === null) return state
    return {
      selectedPort: selectedPortTarget?.port ?? null,
      selectedPortTarget,
      selectedPortHint: null,
      selectionRevision: state.selectionRevision + 1
    }
  }),

  applySelectionSnapshot: (selectedPortTarget, selectionRevision) => {
    const current = get()
    if (current.selectionRevision > selectionRevision) return false
    const currentKey = current.selectedPortTarget ? createPortDetailTargetKey(current.selectedPortTarget) : null
    const nextKey = selectedPortTarget ? createPortDetailTargetKey(selectedPortTarget) : null
    if (current.selectionRevision === selectionRevision && currentKey !== nextKey) return false
    if (currentKey === nextKey && current.selectionRevision === selectionRevision) return true
    set({
      selectedPort: selectedPortTarget?.port ?? null,
      selectedPortTarget,
      selectedPortHint: null,
      selectionRevision
    })
    return true
  },

  addConflict: (port) =>
    set((state) => ({
      conflicts: [
        ...state.conflicts.filter((c) => c.port !== port),
        { port, resolved: false, timestamp: new Date() }
      ]
    })),

  resolveConflict: (port) =>
    set((state) => ({
      conflicts: state.conflicts.map((c) =>
        c.port === port ? { ...c, resolved: true } : c
      )
    })),

  removePort: (target) =>
    set((state) => {
      const targetKey = createPortDetailTargetKey(target)
      const selectedMatches = state.selectedPortTarget !== null
        && createPortDetailTargetKey(state.selectedPortTarget) === targetKey
      const hintMatches = state.selectedPortHint !== null
        && state.selectedPortHint.port === target.port
        && state.selectedPortHint.protocol === target.protocol
        && state.selectedPortHint.localAddress === target.localAddress
        && (target.owner.kind === 'ownerless'
          ? state.selectedPortHint.pid <= 0
          : state.selectedPortHint.pid === target.owner.pid)
      const selectionMatches = selectedMatches || hintMatches
      const portDetails = new Map(state.portDetails)
      portDetails.delete(targetKey)
      return {
        ports: state.ports.filter((port) => !(
          port.port === target.port
          && port.protocol === target.protocol
          && port.localAddress === target.localAddress
          && (target.owner.kind === 'ownerless' ? port.pid <= 0 : port.pid === target.owner.pid)
        )),
        selectedPort: selectionMatches ? null : state.selectedPort,
        selectedPortTarget: selectedMatches ? null : state.selectedPortTarget,
        selectedPortHint: hintMatches ? null : state.selectedPortHint,
        selectionRevision: selectionMatches ? state.selectionRevision + 1 : state.selectionRevision,
        portDetails
      }
    }),

  updatePortDetail: (target, detail, revision) => {
    let effective = detail
    set((state) => {
      const key = createPortDetailTargetKey(target)
      const current = state.portDetails.get(key)
      if (current && current.revision > revision) {
        effective = current.data
        return state
      }
      if (current) effective = mergePortFocusData(current.data, detail, revision > current.revision)
      const next = new Map(state.portDetails)
      next.delete(key)
      next.set(key, { data: effective, revision })
      const selectedKey = state.selectedPortTarget
        ? createPortDetailTargetKey(state.selectedPortTarget)
        : null
      for (const candidate of next.keys()) {
        if (next.size <= MAX_PORT_DETAIL_ENTRIES) break
        if (candidate !== key && candidate !== selectedKey) next.delete(candidate)
      }
      return { portDetails: next }
    })
    return effective
  },

  getPortByNumber: (port) => {
    return get().ports.find((p) => p.port === port)
  },

  getCommonPorts: () => {
    return get().ports.filter((p) =>
      COMMON_DEV_PORTS.includes(p.port as typeof COMMON_DEV_PORTS[number])
    )
  },

  getActiveConflicts: () => {
    return get().conflicts.filter((c) => !c.resolved)
  },

  isPortInUse: (port) => get().ports.some((p) => p.port === port)
}))
