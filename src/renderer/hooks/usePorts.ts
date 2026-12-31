import { useEffect, useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { usePortStore } from '../stores/portStore'
import { useScannerStore } from '../stores/scannerStore'
import { PortInfo, PortTopologyData, PortFocusData, PortDetailIncrementalResult } from '@shared/types-extended'
import {
  createPortDetailTargetKey,
  type PortDetailRequest,
  type PortDetailTarget,
  type PortReleaseRequest,
  type PortTargetResolutionResult
} from '@shared/schemas/r8-runtime'

const isElectron = typeof window !== 'undefined' && window.devhub !== undefined
let portScanRevision = 0

export function usePorts() {
  const scannerPorts = useScannerStore(state => state.ports)
  const scannerPortsReady = useScannerStore(state => state.scannerStatus.ports.ready)
  const {
    ports,
    conflicts,
    isScanning,
    lastScanTime,
    selectedPort,
    selectedPortTarget,
    selectionRevision,
    setPorts,
    setScanning,
    selectPort,
    selectPortTarget,
    addConflict,
    resolveConflict,
    removePort,
    getPortByNumber,
    getCommonPorts,
    getActiveConflicts,
    isPortInUse
  } = usePortStore(
    useShallow(s => ({
      ports: s.ports,
      conflicts: s.conflicts,
      isScanning: s.isScanning,
      lastScanTime: s.lastScanTime,
      selectedPort: s.selectedPort,
      selectedPortTarget: s.selectedPortTarget,
      selectionRevision: s.selectionRevision,
      setPorts: s.setPorts,
      setScanning: s.setScanning,
      selectPort: s.selectPort,
      selectPortTarget: s.selectPortTarget,
      addConflict: s.addConflict,
      resolveConflict: s.resolveConflict,
      removePort: s.removePort,
      getPortByNumber: s.getPortByNumber,
      getCommonPorts: s.getCommonPorts,
      getActiveConflicts: s.getActiveConflicts,
      isPortInUse: s.isPortInUse
    }))
  )

  const updatePortDetail = usePortStore((s) => s.updatePortDetail)

  useEffect(() => {
    if (scannerPortsReady) setPorts(scannerPorts)
  }, [scannerPorts, scannerPortsReady, setPorts])

  const scan = useCallback(async (): Promise<PortInfo[]> => {
    if (!isElectron) return []
    const revision = ++portScanRevision
    setScanning(true)
    try {
      const scanner = window.devhub.scanner
      if (!scanner?.retryScanner) {
        console.error('Port scan failed: E_NOT_READY')
        return usePortStore.getState().ports
      }
      const result = await scanner.retryScanner('ports')
      if (!result.success) {
        console.error('Port scan failed:', result.error ?? 'E_SCAN_FAILED')
        return usePortStore.getState().ports
      }
      if (revision !== portScanRevision) return usePortStore.getState().ports
      return usePortStore.getState().ports
    } catch (error) {
      console.error('Port scan failed:', error instanceof Error ? error.message : 'E_SCAN_FAILED')
      return usePortStore.getState().ports
    } finally {
      if (revision === portScanRevision) setScanning(false)
    }
  }, [setScanning])

  const scanCommon = useCallback(async (): Promise<PortInfo[]> => {
    if (!isElectron) return []
    return window.devhub.port?.scanCommon?.() ?? []
  }, [])

  const checkPort = useCallback(async (port: number): Promise<PortInfo | null> => {
    if (!isElectron) return null
    return window.devhub.port?.check?.(port) ?? null
  }, [])

  const resolvePortTarget = useCallback(async (
    port: PortInfo,
    expectedTarget?: PortDetailTarget
  ): Promise<PortTargetResolutionResult> => {
    const requestId = crypto.randomUUID()
    const unavailable = (): PortTargetResolutionResult => ({
      requestId,
      observedAt: Date.now(),
      status: 'scanner-not-ready',
      target: null,
      retryable: true
    })
    if (!isElectron || !window.devhub.port?.resolveTarget) return unavailable()
    const result = await window.devhub.port.resolveTarget({ port, requestId, expectedTarget })
    if (result.requestId !== requestId) {
      throw Object.assign(new Error('E_PROTOCOL:port target resolution request mismatch'), { code: 'E_PROTOCOL' })
    }
    return result
  }, [])

  const releasePort = useCallback(async (request: PortReleaseRequest): Promise<boolean> => {
    if (!isElectron) return false
    const success = await window.devhub.port?.release?.(request) ?? false
    if (success) {
      removePort(request.target)
      resolveConflict(request.target.port)
    }
    return success
  }, [removePort, resolveConflict])

  const findAvailable = useCallback(async (startPort: number): Promise<number> => {
    if (!isElectron) return startPort
    return window.devhub.port?.findAvailable?.(startPort) ?? startPort
  }, [])

  const detectConflicts = useCallback(async (projectPorts: number[]): Promise<PortInfo[]> => {
    if (!isElectron) return []
    const result = await window.devhub.port?.detectConflicts?.(projectPorts) ?? []
    result.forEach((p: PortInfo) => addConflict(p.port))
    return result
  }, [addConflict])

  const getTopology = useCallback(async (): Promise<PortTopologyData> => {
    if (!isElectron) return { nodes: [], edges: [] }
    return window.devhub.port?.getTopology?.() ?? { nodes: [], edges: [] }
  }, [])

  const getPortFocusData = useCallback(async (port: number): Promise<PortFocusData | null> => {
    if (!isElectron) return null
    return window.devhub.port?.getPortFocusData?.(port) ?? null
  }, [])

  const getPortDetailIncremental = useCallback(async (request: PortDetailRequest): Promise<PortDetailIncrementalResult> => {
    const fallback = (): PortDetailIncrementalResult => ({
      target: request.target,
      requestId: request.requestId,
      revision: 0,
      data: null,
      source: 'cache',
      isStale: true
    })
    if (!isElectron) return fallback()
    const result = await window.devhub.port?.getPortDetailIncremental?.(request) ?? fallback()
    if (
      result.requestId !== request.requestId
      || createPortDetailTargetKey(result.target) !== createPortDetailTargetKey(request.target)
    ) {
      throw Object.assign(new Error('E_PROTOCOL:port detail response identity mismatch'), { code: 'E_PROTOCOL' })
    }
    return result.data
      ? { ...result, data: updatePortDetail(request.target, result.data, result.revision) }
      : result
  }, [updatePortDetail])

  const cancelPortQuery = useCallback(async (request: PortDetailRequest): Promise<boolean> => {
    if (!isElectron) return false
    return window.devhub.port?.cancelPortQuery?.(request) ?? false
  }, [])

  useEffect(() => {
    if (!isElectron) return

    const unsubConflict = window.devhub.port?.onConflict?.((data: { port: number; resolved: boolean }) => {
      if (data.resolved) {
        resolveConflict(data.port)
      } else {
        addConflict(data.port)
      }
    })

    return () => {
      unsubConflict?.()
    }
  }, [addConflict, resolveConflict])

  return {
    ports,
    conflicts,
    isScanning,
    lastScanTime,
    selectedPort,
    selectedPortTarget,
    selectionRevision,
    scan,
    scanCommon,
    checkPort,
    resolvePortTarget,
    releasePort,
    findAvailable,
    detectConflicts,
    selectPort,
    selectPortTarget,
    getPortByNumber,
    getCommonPorts,
    getActiveConflicts,
    isPortInUse,
    getTopology,
    getPortFocusData,
    getPortDetailIncremental,
    cancelPortQuery
  }
}
