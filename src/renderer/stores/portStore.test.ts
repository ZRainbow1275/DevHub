import { beforeEach, describe, expect, it } from 'vitest'
import type { PortFocusData, PortInfo } from '@shared/types-extended'
import { createPortDetailTargetKey, type PortDetailTarget } from '@shared/schemas/r8-runtime'
import { usePortStore } from './portStore'

function portFixture(port: number, pid = 4000 + port): PortInfo {
  return {
    port,
    pid,
    processName: `process-${port}`,
    state: 'LISTENING',
    protocol: 'TCP',
    localAddress: `127.0.0.1:${port}`,
    foreignAddress: '*:*'
  }
}

function resetPortStore() {
  usePortStore.setState({
    ports: [],
    conflicts: [],
    isScanning: false,
    lastScanTime: null,
    selectedPort: null,
    selectedPortTarget: null,
    selectedPortHint: null,
    selectionRevision: 0,
    portDetails: new Map()
  })
}

describe('portStore exact target state', () => {
  beforeEach(() => {
    resetPortStore()
  })

  it('keeps same-number port selections and detail revisions keyed by exact identity', () => {
    const first: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 7001, processStartedAt: 1_000 }
    }
    const second: PortDetailTarget = {
      ...first,
      localAddress: '0.0.0.0:3000',
      owner: { kind: 'process', pid: 7002, processStartedAt: 2_000 }
    }
    const detail = (port: PortInfo): PortFocusData => ({
      port,
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: [],
      availability: {
        process: { state: 'unavailable', provenance: 'process-scanner', observedAt: 1, retryable: true },
        siblingPorts: { state: 'empty', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        connections: { state: 'empty', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        processChildren: { state: 'unavailable', provenance: 'process-scanner', observedAt: 1, retryable: true }
      }
    })

    usePortStore.getState().selectPortTarget(first)
    const firstRevision = usePortStore.getState().selectionRevision
    usePortStore.getState().selectPortTarget(second)
    expect(usePortStore.getState()).toMatchObject({
      selectedPort: 3000,
      selectedPortTarget: second,
      selectionRevision: firstRevision + 1
    })
    expect(usePortStore.getState().applySelectionSnapshot(first, firstRevision)).toBe(false)
    expect(usePortStore.getState().selectedPortTarget).toEqual(second)
    expect(usePortStore.getState().applySelectionSnapshot(first, 7)).toBe(true)
    expect(usePortStore.getState()).toMatchObject({
      selectedPortTarget: first,
      selectionRevision: 7
    })
    expect(usePortStore.getState().applySelectionSnapshot(null, 8)).toBe(true)
    expect(usePortStore.getState()).toMatchObject({
      selectedPort: null,
      selectedPortTarget: null,
      selectionRevision: 8
    })

    usePortStore.getState().updatePortDetail(first, detail(portFixture(3000, 7001)), 2)
    usePortStore.getState().updatePortDetail(first, detail(portFixture(3000, 9999)), 1)
    usePortStore.getState().updatePortDetail(second, detail({
      ...portFixture(3000, 7002),
      localAddress: second.localAddress
    }), 1)

    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(first))).toMatchObject({
      revision: 2,
      data: { port: { pid: 7001 } }
    })
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(second))).toMatchObject({
      revision: 1,
      data: { port: { pid: 7002 } }
    })

    usePortStore.getState().setPorts([
      { ...portFixture(3000, 7001), localAddress: first.localAddress },
      { ...portFixture(3000, 7002), localAddress: second.localAddress }
    ])
    usePortStore.getState().removePort(first)
    expect(usePortStore.getState().ports).toEqual([
      expect.objectContaining({ pid: 7002, localAddress: second.localAddress })
    ])
    expect(usePortStore.getState().selectedPortTarget).toBeNull()
    expect(usePortStore.getState().portDetails.has(createPortDetailTargetKey(first))).toBe(false)
    expect(usePortStore.getState().portDetails.has(createPortDetailTargetKey(second))).toBe(true)
  })

  it('keeps a transient exact basic candidate hint without collapsing same-number tuples', () => {
    const first: PortInfo = { ...portFixture(3000, 7001), localAddress: '127.0.0.1:3000' }
    const second: PortInfo = {
      ...portFixture(3000, 7002),
      protocol: 'UDP',
      localAddress: '0.0.0.0:3000',
      processName: 'second-owner'
    }

    usePortStore.getState().setPorts([first, second])
    usePortStore.getState().selectPortHint(second)

    expect(usePortStore.getState()).toMatchObject({
      selectedPort: 3000,
      selectedPortTarget: null,
      selectedPortHint: second
    })
    expect(usePortStore.getState().selectedPortHint).not.toBe(first)

    usePortStore.getState().selectPortTarget({
      kind: 'port',
      protocol: second.protocol,
      localAddress: second.localAddress,
      port: second.port,
      owner: { kind: 'process', pid: second.pid, processStartedAt: 2_000 }
    })
    expect(usePortStore.getState().selectedPortHint).toBeNull()
  })

  it('keeps trusted bodies while committing higher-revision degraded availability', () => {
    const target: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 7001, processStartedAt: 1_000 }
    }
    const complete: PortFocusData = {
      port: portFixture(3000, 7001),
      process: { pid: 7001, name: 'node.exe', threadCount: 8, handleCount: 40 } as never,
      siblingPorts: [portFixture(3001, 7001)],
      connections: [{ localAddress: '127.0.0.1:3000', foreignAddress: '127.0.0.1:51000', state: 'ESTABLISHED', direction: 'inbound' }],
      processChildren: [{ pid: 7002, name: 'worker.exe', cpu: 1, memory: 2 }],
      availability: {
        process: { state: 'ready', provenance: 'process-scanner', observedAt: 20, retryable: false },
        siblingPorts: { state: 'ready', provenance: 'scanner-cache', observedAt: 20, retryable: false },
        connections: { state: 'ready', provenance: 'scanner-cache', observedAt: 20, retryable: false },
        processChildren: { state: 'ready', provenance: 'process-scanner', observedAt: 20, retryable: false }
      }
    }
    const partial: PortFocusData = {
      ...complete,
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: [],
      availability: {
        process: { state: 'unavailable', provenance: 'process-scanner', observedAt: 10, retryable: true },
        siblingPorts: { state: 'partial', provenance: 'scanner-cache', observedAt: 10, retryable: true },
        connections: { state: 'stale', provenance: 'scanner-cache', observedAt: 10, retryable: true },
        processChildren: { state: 'unavailable', provenance: 'process-scanner', observedAt: 10, retryable: true }
      }
    }

    usePortStore.getState().updatePortDetail(target, complete, 1)
    const effective = usePortStore.getState().updatePortDetail(target, partial, 2)

    expect(effective).toMatchObject({
      process: complete.process,
      siblingPorts: complete.siblingPorts,
      connections: complete.connections,
      processChildren: complete.processChildren,
      availability: partial.availability
    })
    expect(usePortStore.getState().portDetails.get(createPortDetailTargetKey(target))).toEqual({
      data: effective,
      revision: 2
    })
  })

  it('does not preserve a fake empty state when a newer provider result is unavailable', () => {
    const target: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 7001, processStartedAt: 1_000 }
    }
    const empty: PortFocusData = {
      port: portFixture(3000, 7001),
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: [],
      availability: {
        process: { state: 'empty', provenance: 'process-scanner', observedAt: 20, retryable: false },
        siblingPorts: { state: 'empty', provenance: 'scanner-cache', observedAt: 20, retryable: false },
        connections: { state: 'empty', provenance: 'scanner-cache', observedAt: 20, retryable: false },
        processChildren: { state: 'empty', provenance: 'process-scanner', observedAt: 20, retryable: false }
      }
    }
    const unavailable: PortFocusData = {
      ...empty,
      availability: {
        ...empty.availability,
        connections: {
          state: 'unavailable',
          provenance: 'scanner-cache',
          observedAt: 30,
          retryable: true,
          reason: 'E_CONNECTIONS_UNAVAILABLE'
        }
      }
    }

    usePortStore.getState().updatePortDetail(target, empty, 1)
    const effective = usePortStore.getState().updatePortDetail(target, unavailable, 2)

    expect(effective.connections).toEqual([])
    expect(effective.availability.connections).toEqual(unavailable.availability.connections)
  })

  it('clears trusted bodies when a newer result invalidates the exact target identity', () => {
    const target: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 7001, processStartedAt: 1_000 }
    }
    const complete: PortFocusData = {
      port: portFixture(3000, 7001),
      process: { pid: 7001, name: 'node.exe' } as never,
      siblingPorts: [portFixture(3001, 7001)],
      connections: [{ localAddress: '127.0.0.1:3000', foreignAddress: '127.0.0.1:51000', state: 'ESTABLISHED', direction: 'inbound' }],
      processChildren: [{ pid: 7002, name: 'worker.exe', cpu: 1, memory: 2 }],
      availability: {
        process: { state: 'ready', provenance: 'process-scanner', observedAt: 1, retryable: false },
        siblingPorts: { state: 'ready', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        connections: { state: 'ready', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        processChildren: { state: 'ready', provenance: 'process-scanner', observedAt: 1, retryable: false }
      }
    }
    const staleSection = {
      state: 'stale' as const,
      provenance: 'none' as const,
      observedAt: 2,
      unavailableReason: 'port-target-reused' as const,
      retryable: true
    }
    const invalidated: PortFocusData = {
      ...complete,
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: [],
      availability: {
        process: staleSection,
        siblingPorts: staleSection,
        connections: staleSection,
        processChildren: staleSection
      }
    }

    usePortStore.getState().updatePortDetail(target, complete, 1)
    const effective = usePortStore.getState().updatePortDetail(target, invalidated, 2)

    expect(effective).toMatchObject({
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: []
    })
  })

  it('bounds exact detail history while retaining the selected target and newest result', () => {
    const selectedTarget: PortDetailTarget = {
      kind: 'port',
      protocol: 'TCP',
      localAddress: '127.0.0.1:3000',
      port: 3000,
      owner: { kind: 'process', pid: 7001, processStartedAt: 1_000 }
    }
    const detail = (target: PortDetailTarget): PortFocusData => ({
      port: { ...portFixture(target.port, target.owner.kind === 'process' ? target.owner.pid : 0), localAddress: target.localAddress },
      process: null,
      siblingPorts: [],
      connections: [],
      processChildren: [],
      availability: {
        process: { state: 'unavailable', provenance: 'process-scanner', observedAt: 1, retryable: true },
        siblingPorts: { state: 'empty', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        connections: { state: 'empty', provenance: 'scanner-cache', observedAt: 1, retryable: false },
        processChildren: { state: 'unavailable', provenance: 'process-scanner', observedAt: 1, retryable: true }
      }
    })

    usePortStore.getState().selectPortTarget(selectedTarget)
    usePortStore.getState().updatePortDetail(selectedTarget, detail(selectedTarget), 1)
    let newestTarget = selectedTarget
    for (let index = 0; index < 100; index += 1) {
      newestTarget = {
        ...selectedTarget,
        port: 4000 + index,
        localAddress: `127.0.0.1:${4000 + index}`,
        owner: { kind: 'process', pid: 8000 + index, processStartedAt: 2_000 + index }
      }
      usePortStore.getState().updatePortDetail(newestTarget, detail(newestTarget), index + 2)
    }

    const cache = usePortStore.getState().portDetails
    expect(cache.size).toBeLessThanOrEqual(64)
    expect(cache.has(createPortDetailTargetKey(selectedTarget))).toBe(true)
    expect(cache.has(createPortDetailTargetKey(newestTarget))).toBe(true)
  })
})
