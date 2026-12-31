import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortInfo } from '@shared/types-extended'
import { usePortStore } from '../stores/portStore'
import { useScannerStore } from '../stores/scannerStore'
import { usePorts } from './usePorts'

const portFixture: PortInfo = {
  port: 3000,
  pid: 4242,
  processName: 'vite',
  state: 'LISTENING',
  protocol: 'TCP',
  localAddress: '127.0.0.1:3000',
  foreignAddress: '*:*',
}

describe('usePorts scanner snapshot bridge', () => {
  afterEach(() => {
    act(() => {
      useScannerStore.setState(state => ({
        ports: [],
        scannerStatus: {
          ...state.scannerStatus,
          ports: { ready: false, count: 0, error: null }
        }
      }))
      usePortStore.setState({
        ports: [],
        conflicts: [],
        isScanning: false,
        lastScanTime: null,
        selectedPort: null,
      })
    })
  })

  it('consumes the application-level scanner stream without starting a renderer polling loop', async () => {
    act(() => {
      useScannerStore.setState(state => ({
        ports: [portFixture],
        scannerStatus: {
          ...state.scannerStatus,
          ports: { ready: true, count: 1, error: null }
        }
      }))
    })

    const { result } = renderHook(() => usePorts())

    await waitFor(() => expect(result.current.ports).toEqual([portFixture]))
    expect(result.current.lastScanTime).toBeInstanceOf(Date)

    const updatedPort = { ...portFixture, state: 'ESTABLISHED' as const }
    act(() => {
      useScannerStore.setState({ ports: [updatedPort] })
    })

    await waitFor(() => expect(result.current.ports).toEqual([updatedPort]))
  })

  it('routes explicit refresh through the global scanner and preserves trusted rows on failure', async () => {
    const trusted = portFixture
    const directScan = vi.fn().mockResolvedValue([])
    const retryScanner = vi.fn().mockResolvedValue({ success: false, error: 'E_TIMEOUT' })
    const originalPort = window.devhub.port
    const originalRetryScanner = window.devhub.scanner.retryScanner
    window.devhub.port = { ...originalPort, scan: directScan }
    Object.assign(window.devhub.scanner, { retryScanner })
    act(() => {
      useScannerStore.setState({ ports: [trusted] })
      usePortStore.setState({ ports: [trusted], selectedPort: trusted.port })
    })
    try {
      const { result } = renderHook(() => usePorts())

      await act(async () => {
        await expect(result.current.scan()).resolves.toEqual([trusted])
      })

      expect(result.current.ports).toEqual([trusted])
      expect(result.current.selectedPort).toBe(trusted.port)
      expect(retryScanner).toHaveBeenCalledWith('ports')
      expect(directScan).not.toHaveBeenCalled()
    } finally {
      window.devhub.port = originalPort
      Object.assign(window.devhub.scanner, { retryScanner: originalRetryScanner })
    }
  })

  it('does not replace trusted rows with an unready empty scanner snapshot', async () => {
    act(() => {
      usePortStore.setState({ ports: [portFixture], selectedPort: portFixture.port })
      useScannerStore.setState(state => ({
        ports: [],
        scannerStatus: {
          ...state.scannerStatus,
          ports: { ready: false, count: 0, error: null }
        }
      }))
    })

    const { result } = renderHook(() => usePorts())

    await waitFor(() => expect(result.current.ports).toEqual([portFixture]))
    expect(result.current.selectedPort).toBe(portFixture.port)
  })
})
