import { describe, expect, it, vi } from 'vitest'
import type { PowerShellGateway } from './runtime/PowerShellGateway'
import { VirtualDesktopService, virtualDesktopServiceInternals } from './VirtualDesktopService'

function createGateway(stdout: string): PowerShellGateway {
  return {
    execute: vi.fn(async (_script: string, options?: { parser?: (output: string) => unknown }) => {
      const parsed = options?.parser ? options.parser(stdout) : stdout
      return parsed
    })
  } as unknown as PowerShellGateway
}

function createSequencedGateway(stdoutValues: readonly string[]) {
  let nextIndex = 0
  const execute = vi.fn(async (_script: string, options?: { parser?: (output: string) => unknown }) => {
    const stdout = stdoutValues[Math.min(nextIndex, stdoutValues.length - 1)] ?? ''
    nextIndex += 1
    const parsed = options?.parser ? options.parser(stdout) : stdout
    return parsed
  })
  return {
    execute,
    gateway: { execute } as unknown as PowerShellGateway
  }
}

function exactTarget(windowLeaseId: number, hwnd = 501) {
  return {
    kind: 'window' as const,
    hwnd,
    ownerPid: 25_560,
    ownerProcessStartedAt: 1_700_000_000_000,
    fingerprintHash: '0123456789abcdef',
    windowLeaseId
  }
}

describe('VirtualDesktopService', () => {
  it('normalizes GUIDs without fabricating invalid ids', () => {
    expect(virtualDesktopServiceInternals.normalizeGuid('{2439FD36-4943-43B0-AA9A-61DBF165ADD0}')).toBe('2439fd36-4943-43b0-aa9a-61dbf165add0')
    expect(virtualDesktopServiceInternals.normalizeGuid('not-a-guid')).toBeNull()
  })

  it('returns real desktop info rows from the PowerShell COM bridge output', async () => {
    const gateway = createGateway(JSON.stringify({
      ok: true,
      items: [{
        hwnd: 501,
        desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
        isOnCurrentDesktop: true,
        hrCurrent: 0,
        hrDesktop: 0,
        error: null
      }],
      desktops: ['2439fd36-4943-43b0-aa9a-61dbf165add0'],
      foregroundDesktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0'
    }))
    const service = new VirtualDesktopService(gateway)

    const response = await service.getWindowInfo([501], new Map([[501, 7]]))

    expect(response.info).toEqual([{
      hwnd: 501,
      desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
      monitorId: 7,
      isOnCurrentDesktop: true
    }])
  })

  it('keeps concurrent virtual desktop availability scoped to its own request', async () => {
    let rejectFirst!: (reason?: unknown) => void
    let resolveSecond!: (value: unknown) => void
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<never>((_, reject) => { rejectFirst = reject }))
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveSecond = resolve }))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)

    const firstPending = service.getWindowInfo([501])
    const secondPending = service.getWindowInfo([502])
    rejectFirst(new Error('E_INTERNAL:A'))
    const first = await firstPending
    resolveSecond({
      ok: true,
      items: [{
        hwnd: 502,
        desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
        isOnCurrentDesktop: true,
        hrCurrent: 0,
        hrDesktop: 0,
        error: null
      }],
      desktops: ['2439fd36-4943-43b0-aa9a-61dbf165add0'],
      foregroundDesktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0'
    })
    const second = await secondPending

    expect(first.unavailableReason).toContain('E_INTERNAL:A')
    expect(second.unavailableReason).toBeUndefined()
  })

  it('reuses recent real COM desktop rows within the short cache window', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [{
          hwnd: 501,
          desktopId: firstDesktopId,
          isOnCurrentDesktop: true,
          hrCurrent: 0,
          hrDesktop: 0,
          error: null
        }],
        desktops: [firstDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        ok: true,
        items: [{
          hwnd: 501,
          desktopId: secondDesktopId,
          isOnCurrentDesktop: false,
          hrCurrent: 0,
          hrDesktop: 0,
          error: null
        }],
        desktops: [secondDesktopId],
        foregroundDesktopId: secondDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)

    const targets = new Map([[501, exactTarget(7)]])
    const first = await service.getWindowInfo([501], new Map([[501, 7]]), targets)
    const second = await service.getWindowInfo([501], new Map([[501, 7]]), targets)

    expect(execute).toHaveBeenCalledTimes(1)
    expect(first.info).toEqual([{
      hwnd: 501,
      desktopId: firstDesktopId,
      monitorId: 7,
      isOnCurrentDesktop: true
    }])
    expect(second.info).toEqual(first.info)
  })

  it('does not reuse virtual desktop metadata across an HWND incarnation change', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [firstDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId: secondDesktopId, isOnCurrentDesktop: false, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [secondDesktopId],
        foregroundDesktopId: secondDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)

    const first = await service.getWindowInfo([501], new Map(), new Map([[501, exactTarget(7)]]))
    const replacement = await service.getWindowInfo([501], new Map(), new Map([[501, exactTarget(8)]]))

    expect(execute).toHaveBeenCalledTimes(2)
    expect(first.info[0]?.desktopId).toBe(firstDesktopId)
    expect(replacement.info[0]?.desktopId).toBe(secondDesktopId)
  })

  it('does not let an invalidated in-flight query refill the exact desktop cache', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    let resolveFirst!: (value: unknown) => void
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({
        ok: true,
        items: [{ hwnd: 501, desktopId: secondDesktopId, isOnCurrentDesktop: false, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [secondDesktopId],
        foregroundDesktopId: secondDesktopId
      })
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)
    const targets = new Map([[501, exactTarget(7)]])

    const pending = service.getWindowInfo([501], new Map(), targets)
    expect(execute).toHaveBeenCalledTimes(1)
    service.invalidateCaches()
    resolveFirst({
      ok: true,
      items: [{ hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [firstDesktopId],
      foregroundDesktopId: firstDesktopId
    })
    await expect(pending).resolves.toMatchObject({
      info: [{ desktopId: null }],
      unavailableReason: expect.stringContaining('E_STALE')
    })

    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toMatchObject({
      info: [{ desktopId: secondDesktopId }]
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('does not publish an older exact desktop query after a newer query completes', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveSecond = resolve }))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)
    const targets = new Map([[501, exactTarget(7)]])

    const older = service.getWindowInfo([501], new Map(), targets)
    const newer = service.getWindowInfo([501], new Map(), targets)
    resolveSecond({
      ok: true,
      items: [{ hwnd: 501, desktopId: secondDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [secondDesktopId],
      foregroundDesktopId: secondDesktopId
    })
    await expect(newer).resolves.toMatchObject({ info: [{ desktopId: secondDesktopId }] })
    resolveFirst({
      ok: true,
      items: [{ hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [firstDesktopId],
      foregroundDesktopId: firstDesktopId
    })

    await expect(older).resolves.toMatchObject({
      info: [{ desktopId: secondDesktopId }],
      unavailableReason: expect.stringContaining('E_STALE')
    })
    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toMatchObject({
      info: [{ desktopId: secondDesktopId }]
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('does not reuse a cleared request epoch while an older exact query is still pending', async () => {
    const desktopA = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const desktopB = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const desktopC = '401158cd-4531-4acb-9e3e-4ca849e9e6df'
    let resolveA!: (value: unknown) => void
    let resolveB!: (value: unknown) => void
    let resolveC!: (value: unknown) => void
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveA = resolve }))
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveB = resolve }))
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveC = resolve }))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)
    const targets = new Map([[501, exactTarget(7)]])
    const row = (desktopId: string) => ({
      ok: true,
      items: [{ hwnd: 501, desktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [desktopId],
      foregroundDesktopId: desktopId
    })

    const oldest = service.getWindowInfo([501], new Map(), targets)
    const middle = service.getWindowInfo([501], new Map(), targets)
    resolveB(row(desktopB))
    await expect(middle).resolves.toMatchObject({ info: [{ desktopId: desktopB }] })
    const cache = (service as unknown as { desktopStateCache: Map<string, { expiresAt: number }> }).desktopStateCache
    for (const entry of cache.values()) entry.expiresAt = 0
    const newest = service.getWindowInfo([501], new Map(), targets)

    resolveA(row(desktopA))
    await expect(oldest).resolves.toMatchObject({
      info: [{ desktopId: desktopB }],
      unavailableReason: expect.stringContaining('E_STALE')
    })
    resolveC(row(desktopC))
    await expect(newest).resolves.toMatchObject({ info: [{ desktopId: desktopC }] })
    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toMatchObject({
      info: [{ desktopId: desktopC }]
    })
    expect(execute).toHaveBeenCalledTimes(3)
  })

  it('keeps trusted exact desktop metadata when a refresh is unavailable', async () => {
    const desktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const execute = vi.fn()
      .mockImplementationOnce((_script: string, options?: { parser?: (output: string) => unknown }) => {
        const output = JSON.stringify({
          ok: true,
          items: [{ hwnd: 501, desktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
          desktops: [desktopId],
          foregroundDesktopId: desktopId
        })
        return options?.parser ? options.parser(output) : output
      })
      .mockRejectedValueOnce(new Error('COM unavailable'))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)
    const targets = new Map([[501, exactTarget(7)]])

    await service.getWindowInfo([501], new Map(), targets)
    const cache = (service as unknown as {
      desktopStateCache: Map<string, { expiresAt: number }>
    }).desktopStateCache
    for (const entry of cache.values()) entry.expiresAt = 0

    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toMatchObject({
      info: [{ desktopId }],
      unavailableReason: 'E_INTERNAL: COM unavailable'
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('keeps trusted exact desktop metadata when one COM row fails', async () => {
    const desktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [desktopId],
        foregroundDesktopId: desktopId
      }),
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId: null, isOnCurrentDesktop: true, hrCurrent: -1, hrDesktop: -1, error: 'COM unavailable' }],
        desktops: [desktopId],
        foregroundDesktopId: desktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)
    const targets = new Map([[501, exactTarget(7)]])
    await service.getWindowInfo([501], new Map(), targets)
    const cache = (service as unknown as {
      desktopStateCache: Map<string, { expiresAt: number }>
    }).desktopStateCache
    for (const entry of cache.values()) entry.expiresAt = 0

    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toMatchObject({
      info: [{ desktopId, isOnCurrentDesktop: true }],
      unavailableReason: expect.stringContaining('E_VIRTUAL_DESKTOP_ROW_FAILED')
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('reports a missing requested COM row instead of fabricating current-desktop state', async () => {
    const desktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const service = new VirtualDesktopService(createGateway(JSON.stringify({
      ok: true,
      items: [{ hwnd: 501, desktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [desktopId],
      foregroundDesktopId: desktopId
    })))
    const targets = new Map([
      [501, exactTarget(7, 501)],
      [502, exactTarget(8, 502)]
    ])

    await expect(service.getWindowInfo([501, 502], new Map(), targets)).resolves.toMatchObject({
      info: [
        { hwnd: 501, desktopId },
        { hwnd: 502, desktopId: null, isOnCurrentDesktop: false }
      ],
      unavailableReason: 'E_VIRTUAL_DESKTOP_ROW_FAILED:1'
    })
  })

  it('keeps trusted metadata but reports degradation when a refresh omits one requested row', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [
          { hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null },
          { hwnd: 502, desktopId: secondDesktopId, isOnCurrentDesktop: false, hrCurrent: 0, hrDesktop: 0, error: null }
        ],
        desktops: [firstDesktopId, secondDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [firstDesktopId, secondDesktopId],
        foregroundDesktopId: firstDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)
    const targets = new Map([
      [501, exactTarget(7, 501)],
      [502, exactTarget(8, 502)]
    ])
    await service.getWindowInfo([501, 502], new Map(), targets)
    const cache = (service as unknown as {
      desktopStateCache: Map<string, { expiresAt: number }>
    }).desktopStateCache
    for (const entry of cache.values()) entry.expiresAt = 0

    await expect(service.getWindowInfo([501, 502], new Map(), targets)).resolves.toMatchObject({
      info: [
        { hwnd: 501, desktopId: firstDesktopId },
        { hwnd: 502, desktopId: secondDesktopId }
      ],
      unavailableReason: 'E_VIRTUAL_DESKTOP_ROW_FAILED:1'
    })
  })

  it('bounds exact desktop state cache entries across window lease churn', async () => {
    const gateway = createGateway(JSON.stringify({
      ok: true,
      items: [{
        hwnd: 501,
        desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
        isOnCurrentDesktop: true,
        hrCurrent: 0,
        hrDesktop: 0,
        error: null
      }],
      desktops: ['2439fd36-4943-43b0-aa9a-61dbf165add0'],
      foregroundDesktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0'
    }))
    const service = new VirtualDesktopService(gateway)

    for (let windowLeaseId = 1; windowLeaseId <= 205; windowLeaseId += 1) {
      await service.getWindowInfo(
        [501],
        new Map(),
        new Map([[501, exactTarget(windowLeaseId)]])
      )
    }

    const cache = (service as unknown as { desktopStateCache: Map<string, unknown> }).desktopStateCache
    expect(cache.size).toBeLessThanOrEqual(200)
  })

  it('does not return an older failed window-state query after a newer success', async () => {
    const originalDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const latestDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    let resolveOlder!: (value: unknown) => void
    let resolveLatest!: (value: unknown) => void
    const execute = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        items: [{ hwnd: 501, desktopId: originalDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [originalDesktopId],
        foregroundDesktopId: originalDesktopId
      })
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveOlder = resolve }))
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveLatest = resolve }))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)
    const targets = new Map([[501, exactTarget(7)]])
    await service.queryWindows([501], targets)
    const cache = (service as unknown as {
      desktopStateCache: Map<string, { expiresAt: number }>
    }).desktopStateCache
    for (const entry of cache.values()) entry.expiresAt = 0

    const older = service.queryWindows([501], targets)
    const latest = service.queryWindows([501], targets)
    resolveLatest({
      ok: true,
      items: [{ hwnd: 501, desktopId: latestDesktopId, isOnCurrentDesktop: false, hrCurrent: 0, hrDesktop: 0, error: null }],
      desktops: [originalDesktopId, latestDesktopId],
      foregroundDesktopId: originalDesktopId
    })
    await expect(latest).resolves.toMatchObject({
      states: expect.any(Map)
    })
    resolveOlder({ ok: false, items: [], error: 'E_TIMEOUT:older query' })

    const late = await older
    expect(late.states.get(501)?.desktopId).toBe(latestDesktopId)
    expect(late.unavailableReason).toContain('E_STALE')
  })

  it('reuses recent real desktop list rows without rerunning the COM bridge', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [firstDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [secondDesktopId],
        foregroundDesktopId: secondDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)

    const first = await service.listDesktops()
    const second = await service.listDesktops()

    expect(execute).toHaveBeenCalledTimes(1)
    expect(first.desktops).toEqual([{ id: firstDesktopId, index: 0, name: null, current: true }])
    expect(second).toEqual(first)
  })

  it('does not publish or cache a desktop list query invalidated while in flight', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    let resolveFirst!: (value: unknown) => void
    const execute = vi.fn()
      .mockImplementationOnce(() => new Promise<unknown>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({
        ok: true,
        items: [],
        desktops: [secondDesktopId],
        foregroundDesktopId: secondDesktopId
      })
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)

    const pending = service.listDesktops()
    service.invalidateCaches()
    resolveFirst({ ok: true, items: [], desktops: [firstDesktopId], foregroundDesktopId: firstDesktopId })
    await expect(pending).resolves.toMatchObject({
      desktops: [],
      unavailableReason: expect.stringContaining('E_STALE')
    })
    await expect(service.listDesktops()).resolves.toMatchObject({
      desktops: [{ id: secondDesktopId, current: true }]
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it.each([
    [
      'foreground lookup fails',
      {
        ok: true,
        items: [],
        desktops: [
          '2439fd36-4943-43b0-aa9a-61dbf165add0',
          'c396b8bd-90bb-468f-979d-65f367f1a03f'
        ],
        foregroundDesktopId: null,
        foregroundError: 'E_NO_FOREGROUND_WINDOW'
      },
      'E_NO_FOREGROUND_WINDOW'
    ],
    [
      'desktop registry enumeration fails',
      {
        ok: true,
        items: [],
        desktops: [],
        foregroundDesktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
        desktopRegistryError: 'UnauthorizedAccessException: denied'
      },
      'UnauthorizedAccessException'
    ],
    [
      'provider reports a global failure',
      {
        ok: false,
        items: [],
        desktops: ['2439fd36-4943-43b0-aa9a-61dbf165add0'],
        foregroundDesktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
        error: 'COM unavailable'
      },
      'COM unavailable'
    ]
  ])('keeps the trusted desktop list when %s', async (_label, degradedResponse, expectedReason) => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [firstDesktopId, secondDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify(degradedResponse)
    ])
    const service = new VirtualDesktopService(gateway)
    const trusted = await service.listDesktops()
    ;(service as unknown as { desktopListCache: { expiresAt: number } | null }).desktopListCache!.expiresAt = 0

    await expect(service.listDesktops()).resolves.toEqual({
      desktops: trusted.desktops,
      unavailableReason: expect.stringContaining(expectedReason)
    })
    expect(execute.mock.calls[1]?.[0]).toContain('foregroundError = $foreground.error')
    expect(execute.mock.calls[1]?.[0]).toContain('desktopRegistryError = $desktopRegistry.error')
  })

  it('shares one in-flight desktop-list provider query and caches only that result', async () => {
    const desktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    let resolveQuery!: (value: unknown) => void
    const execute = vi.fn(() => new Promise<unknown>((resolve) => { resolveQuery = resolve }))
    const service = new VirtualDesktopService({ execute } as unknown as PowerShellGateway)

    const first = service.listDesktops()
    const second = service.listDesktops()
    expect(execute).toHaveBeenCalledTimes(1)
    resolveQuery({ ok: true, items: [], desktops: [desktopId], foregroundDesktopId: desktopId })

    await expect(Promise.all([first, second])).resolves.toEqual([
      { desktops: [{ id: desktopId, index: 0, name: null, current: true }] },
      { desktops: [{ id: desktopId, index: 0, name: null, current: true }] }
    ])
    await expect(service.listDesktops()).resolves.toEqual({
      desktops: [{ id: desktopId, index: 0, name: null, current: true }]
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('reports unavailable state instead of fake desktop ids when COM bridge fails', async () => {
    const gateway = {
      execute: vi.fn(async () => {
        throw new Error('COM unavailable')
      })
    } as unknown as PowerShellGateway
    const service = new VirtualDesktopService(gateway)

    const response = await service.getWindowInfo([501], new Map([[501, 1]]))

    expect(response).toMatchObject({
      info: [{ hwnd: 501, desktopId: null, monitorId: 1, isOnCurrentDesktop: false }],
      unavailableReason: 'E_INTERNAL: COM unavailable'
    })
  })

  it('moves a real HWND only when the COM bridge reports HRESULT 0', async () => {
    const { execute, gateway } = createSequencedGateway([JSON.stringify({
      hwnd: 501,
      desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
      success: true,
      hr: 0,
      error: null
    })])
    const service = new VirtualDesktopService(gateway)

    const response = await service.moveWindowToDesktop({
      hwnd: 501,
      desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0',
      confirmedBy: 'vitest'
    }, {
      hwnd: 501,
      ownerPid: 25_560,
      ownerProcessStartedAt: 1_700_000_000_000,
      fingerprintHash: '0123456789abcdef',
      windowLeaseId: 7,
      windowLeasePropertyName: 'DevHub.WindowLease.test',
      expectedTitle: 'Exact target',
      expectedClassName: 'ConsoleWindowClass'
    })

    expect(response).toMatchObject({
      success: true,
      data: { hwnd: 501, desktopId: '2439fd36-4943-43b0-aa9a-61dbf165add0' }
    })
    const [script] = execute.mock.calls[0]
    const verifyStart = script.indexOf('private static void VerifyWindowIdentity')
    const verifyEnd = script.indexOf('public static DevHubVirtualDesktopMoveResultR8B11 MoveWindow')
    const verifyWindowIdentity = script.slice(verifyStart, verifyEnd)
    expect(verifyWindowIdentity).toContain('StringBuilder title = new StringBuilder(1024)')
    expect(verifyWindowIdentity).toContain('StringBuilder className = new StringBuilder(256)')
    expect(verifyWindowIdentity).toContain('CanonicalizeWindowIdentityText(title.ToString())')
    expect(verifyWindowIdentity).toContain('CanonicalizeWindowIdentityText(className.ToString())')
    expect(verifyWindowIdentity.lastIndexOf('GetProp(hwnd, leasePropertyName)'))
      .toBeGreaterThan(verifyWindowIdentity.indexOf('actualStartedAt != expectedStartedAt'))
    expect(verifyWindowIdentity.lastIndexOf('GetWindowThreadProcessId(hwnd'))
      .toBeGreaterThan(verifyWindowIdentity.indexOf('actualStartedAt != expectedStartedAt'))
    expect(script.lastIndexOf('VerifyWindowIdentity(hwnd'))
      .toBeLessThan(script.indexOf('manager.MoveWindowToDesktop(hwnd, desktopId)'))
  })

  it('invalidates cached desktop rows after a move attempt', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const movedDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [{
          hwnd: 501,
          desktopId: firstDesktopId,
          isOnCurrentDesktop: true,
          hrCurrent: 0,
          hrDesktop: 0,
          error: null
        }],
        desktops: [firstDesktopId, movedDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        hwnd: 501,
        desktopId: movedDesktopId,
        success: true,
        hr: 0,
        error: null
      }),
      JSON.stringify({
        ok: true,
        items: [{
          hwnd: 501,
          desktopId: movedDesktopId,
          isOnCurrentDesktop: false,
          hrCurrent: 0,
          hrDesktop: 0,
          error: null
        }],
        desktops: [firstDesktopId, movedDesktopId],
        foregroundDesktopId: firstDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)

    await service.getWindowInfo([501])
    const moveResponse = await service.moveWindowToDesktop({
      hwnd: 501,
      desktopId: movedDesktopId,
      confirmedBy: 'vitest'
    })
    const refreshed = await service.getWindowInfo([501])

    expect(moveResponse.success).toBe(true)
    expect(execute).toHaveBeenCalledTimes(3)
    expect(refreshed.info).toEqual([{
      hwnd: 501,
      desktopId: movedDesktopId,
      monitorId: 0,
      isOnCurrentDesktop: false
    }])
  })

  it('keeps trusted desktop caches when an exact move is rejected before mutation', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const secondDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [{ hwnd: 501, desktopId: firstDesktopId, isOnCurrentDesktop: true, hrCurrent: 0, hrDesktop: 0, error: null }],
        desktops: [firstDesktopId, secondDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [firstDesktopId, secondDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        hwnd: 501,
        desktopId: secondDesktopId,
        success: false,
        hr: -1,
        error: 'WINDOW_INCARNATION_MISMATCH'
      })
    ])
    const service = new VirtualDesktopService(gateway)
    const targets = new Map([[501, exactTarget(7)]])
    const trustedInfo = await service.getWindowInfo([501], new Map(), targets)
    const trustedList = await service.listDesktops()

    await expect(service.moveWindowToDesktop({
      hwnd: 501,
      desktopId: secondDesktopId,
      confirmedBy: 'vitest'
    }, {
      ...exactTarget(7),
      windowLeasePropertyName: 'DevHub.WindowLease.test',
      expectedTitle: 'Exact target',
      expectedClassName: 'ConsoleWindowClass'
    })).resolves.toEqual({ success: false, error: 'WINDOW_INCARNATION_MISMATCH' })
    await expect(service.getWindowInfo([501], new Map(), targets)).resolves.toEqual(trustedInfo)
    await expect(service.listDesktops()).resolves.toEqual(trustedList)
    expect(execute).toHaveBeenCalledTimes(3)
  })

  it('invalidates cached desktop lists after a move attempt', async () => {
    const firstDesktopId = '2439fd36-4943-43b0-aa9a-61dbf165add0'
    const movedDesktopId = 'c396b8bd-90bb-468f-979d-65f367f1a03f'
    const { execute, gateway } = createSequencedGateway([
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [firstDesktopId, movedDesktopId],
        foregroundDesktopId: firstDesktopId
      }),
      JSON.stringify({
        hwnd: 501,
        desktopId: movedDesktopId,
        success: true,
        hr: 0,
        error: null
      }),
      JSON.stringify({
        ok: true,
        items: [],
        desktops: [firstDesktopId, movedDesktopId],
        foregroundDesktopId: movedDesktopId
      })
    ])
    const service = new VirtualDesktopService(gateway)

    const beforeMove = await service.listDesktops()
    await service.moveWindowToDesktop({
      hwnd: 501,
      desktopId: movedDesktopId,
      confirmedBy: 'vitest'
    })
    const afterMove = await service.listDesktops()

    expect(execute).toHaveBeenCalledTimes(3)
    expect(beforeMove.desktops.map(desktop => desktop.current)).toEqual([true, false])
    expect(afterMove.desktops.map(desktop => desktop.current)).toEqual([false, true])
  })
})
