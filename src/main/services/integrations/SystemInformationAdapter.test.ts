import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SystemInformationAdapter } from './SystemInformationAdapter'

describe('SystemInformationAdapter', () => {
  it('maps real systeminformation connection and process shapes into DevHub contracts', async () => {
    const adapter = new SystemInformationAdapter(async () => ({
      networkConnections: async () => [
        { protocol: 'tcp4', localAddress: '127.0.0.1', localPort: 5173, peerAddress: '0.0.0.0', peerPort: 0, state: 'LISTEN', pid: 1234, process: 'node.exe' },
        { protocol: 'udp4', localAddress: '0.0.0.0', localPort: 5353, pid: 4321, process: 'mdns.exe' },
        { protocol: 'tcp4', localAddress: '127.0.0.1', localPort: 0, state: 'ESTABLISHED', pid: 0, process: 'invalid.exe' }
      ],
      processes: async () => ({
        list: [
          { pid: 1234, parentPid: 100, name: 'node.exe', command: 'pnpm dev', cpu: 2.5, memRss: 134217728, started: 1_900_000 }
        ]
      })
    }))

    const ports = await adapter.listNetworkPorts()
    const processes = await adapter.listProcesses()

    expect(ports.success).toBe(true)
    expect(ports.data).toEqual([
      expect.objectContaining({ foreignAddress: '*:*', localAddress: '127.0.0.1:5173', pid: 1234, port: 5173, processName: 'node.exe', protocol: 'TCP', source: 'systeminformation', state: 'LISTENING' }),
      expect.objectContaining({ foreignAddress: '*:*', localAddress: '0.0.0.0:5353', pid: 4321, port: 5353, processName: 'mdns.exe', protocol: 'UDP', source: 'systeminformation', state: 'LISTENING' })
    ])
    expect(processes.success).toBe(true)
    expect(processes.data?.[0]).toEqual(expect.objectContaining({ command: 'pnpm dev', memory: 128, name: 'node.exe', pid: 1234, ppid: 100 }))
  })

  it('returns a typed failure when systeminformation is unavailable', async () => {
    const adapter = new SystemInformationAdapter(async () => null)

    await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: false, error: 'SYSTEMINFORMATION_UNAVAILABLE' })
  })

  describe('network deadline and underlying-operation ownership', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => {
      vi.clearAllTimers()
      vi.useRealTimers()
    })

    it('times out one shared pending query and releases it after late success without caching stale rows', async () => {
      let finish: (rows: unknown) => void = () => { throw new Error('Query missing') }
      const networkConnections = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
        .mockResolvedValueOnce([{ protocol: 'udp4', localPort: 5353, pid: 5678, process: 'fresh.exe' }])
      const loader = vi.fn(async () => ({ networkConnections, processes: async () => ({ list: [] }) }))
      const adapter = new SystemInformationAdapter(loader)
      const first = adapter.listNetworkPorts()
      const joined = adapter.listNetworkPorts()
      let result: unknown
      void first.then(value => { result = value })
      await vi.advanceTimersByTimeAsync(2499)
      expect(result).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toEqual({ success: false, error: 'SYSTEMINFORMATION_NETWORK_TIMEOUT' })
      await expect(Promise.all([first, joined, adapter.listNetworkPorts()])).resolves.toEqual([result, result, result])
      expect(loader).toHaveBeenCalledTimes(1)
      expect(networkConnections).toHaveBeenCalledTimes(1)
      finish([{ protocol: 'tcp4', localPort: 1, pid: 1, state: 'LISTEN', process: 'late-old.exe' }])
      await vi.advanceTimersByTimeAsync(0)
      await expect(adapter.listNetworkPorts()).resolves.toMatchObject({ success: true, data: [{ pid: 5678, processName: 'fresh.exe', protocol: 'UDP' }] })
      expect(networkConnections).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('releases the retained query after a late rejection and permits real recovery', async () => {
      let fail: (error: Error) => void = () => { throw new Error('Query missing') }
      const networkConnections = vi.fn()
        .mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
        .mockResolvedValueOnce([])
      const adapter = new SystemInformationAdapter(async () => ({ networkConnections, processes: async () => ({ list: [] }) }))
      const first = adapter.listNetworkPorts()
      let result: unknown
      void first.then(value => { result = value })
      await vi.advanceTimersByTimeAsync(2500)
      expect(result).toEqual({ success: false, error: 'SYSTEMINFORMATION_NETWORK_TIMEOUT' })
      await expect(adapter.listNetworkPorts()).resolves.toEqual(result)
      expect(networkConnections).toHaveBeenCalledTimes(1)
      fail(new Error('late provider failure'))
      await vi.advanceTimersByTimeAsync(0)
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: true, data: [] })
      expect(networkConnections).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('includes optional-module loading in the deadline and never starts a query after an expired load', async () => {
      let finishLoad: (module: unknown) => void = () => { throw new Error('Loader missing') }
      const networkConnections = vi.fn(async () => [])
      const runtime = { networkConnections, processes: async () => ({ list: [] }) }
      const loader = vi.fn()
        .mockImplementationOnce(() => new Promise(resolve => { finishLoad = resolve }))
        .mockResolvedValueOnce(runtime)
      const adapter = new SystemInformationAdapter(loader)
      let result: unknown
      void adapter.listNetworkPorts().then(value => { result = value })
      await vi.advanceTimersByTimeAsync(2500)
      expect(result).toEqual({ success: false, error: 'SYSTEMINFORMATION_NETWORK_TIMEOUT' })
      await expect(adapter.listNetworkPorts()).resolves.toEqual(result)
      expect(loader).toHaveBeenCalledTimes(1)
      finishLoad(runtime)
      await vi.advanceTimersByTimeAsync(0)
      expect(networkConnections).not.toHaveBeenCalled()
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: true, data: [] })
      expect(networkConnections).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('reports prompt loader/provider errors and malformed rows honestly, clearing each timer for a fresh retry', async () => {
      const networkConnections = vi.fn().mockRejectedValueOnce(new Error('provider failed')).mockResolvedValueOnce({ wrong: [] }).mockResolvedValueOnce([])
      const loader = vi.fn().mockRejectedValueOnce(new Error('loader failed')).mockResolvedValue({ networkConnections, processes: async () => ({ list: [] }) })
      const adapter = new SystemInformationAdapter(loader)
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: false, error: 'loader failed' })
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: false, error: 'provider failed' })
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: false, error: 'SYSTEMINFORMATION_NETWORK_SHAPE' })
      await expect(adapter.listNetworkPorts()).resolves.toEqual({ success: true, data: [] })
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
