import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import type { GraphSavedSnapshot, GraphSnapshot } from '@shared/schemas/r8-runtime'
import { FullScreenTopologyView } from './FullScreenTopologyView'
import { GLOBAL_TOPOLOGY_GRAPH_KIND_KEY, openGlobalTopologyKind, openPortInGlobalTopology } from '../../utils/globalTopologyNavigation'
import i18n from '../../i18n'
import { applyThemeStateToDocument } from '../../theme/theme-language'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'


function installGraphComputedColorTokens(): void {
  const readStyle = globalThis.getComputedStyle
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = readStyle(element, pseudo)
    // Happy DOM resolves var() colors but omits custom properties from computed styles.
    return new Proxy(style, {
      get(target, property) {
        if (property === 'getPropertyValue') return (name: string) => {
          if (!name.startsWith('--topology-') && name !== '--text-primary' && name !== '--surface-950') {
            return target.getPropertyValue(name)
          }
          const probe = document.createElement('span')
          probe.style.color = `var(${name})`
          element.append(probe)
          try { return readStyle(probe).color } finally { probe.remove() }
        }
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
  })
}

const colorsCss = readFileSync(resolve(process.cwd(), 'src/renderer/styles/tokens/colors.css'), 'utf8')
const themeTokensCss = readFileSync(resolve(process.cwd(), 'src/renderer/styles/tokens/theme-tokens.css'), 'utf8')

const snapshotId = '11111111-1111-4111-8111-111111111111'

function graph(kind: GraphSnapshot['slice']['graphKind'], overrides: Partial<GraphSnapshot> = {}): GraphSnapshot {
  return {
    snapshotId,
    generatedAt: 1_900_000,
    slice: { scope: 'global', targetIds: [], graphKind: kind, depth: 3, asOfTs: null, expandAll: false, layout: 'dagre' },
    nodes: [
      { id: 'process-1234', kind: 'process', label: 'node.exe', meta: { pid: 1234, cpu: 2, memory: 128 } },
      { id: 'port-5173-1234-TCP', kind: 'port', label: ':5173', meta: { pid: 1234, port: 5173, state: 'LISTENING' } }
    ],
    edges: [{ id: 'edge-process-1234-port-5173-1234-TCP-listens', kind, source: 'process-1234', target: 'port-5173-1234-TCP', type: kind === 'flow' ? 'happens-before' : 'listens' }],
    warnings: [],
    degraded: false,
    source: 'scanner-cache',
    ...overrides
  }
}

function renderTopology() {
  return render(
    <I18nextProvider i18n={i18n}>
      <FullScreenTopologyView />
    </I18nextProvider>
  )
}

describe('FullScreenTopologyView', () => {
  const savedRows: GraphSavedSnapshot[] = []
  const api = {
    buildGlobalGraph: vi.fn(async () => graph('flow')),
    network: vi.fn(async () => graph('network-topology')),
    neural: vi.fn(async () => graph('neural-relationship', { edges: [{ id: 'edge-process-1234-tag-dev-server-has-tag', kind: 'neural-relationship', source: 'process-1234', target: 'tag-dev-server', type: 'has-tag' }] })),
    saveSnapshot: vi.fn(async (_snapshotId: string, label: string) => {
      savedRows.unshift({ id: snapshotId, label, savedAt: 1_900_010, path: 'D:/userData/topology-snapshots/a.json' })
      return { saved: true, path: 'D:/userData/topology-snapshots/a.json' }
    }),
    listSnapshots: vi.fn(async () => [...savedRows]),
    export: vi.fn(async (_snapshotId: string, format: string) => {
      return { content: format === 'mermaid' ? 'graph TD\nprocess-->port' : '<svg/>', mimeType: format === 'svg' ? 'image/svg+xml' : 'text/plain', encoding: 'utf8' as const }
    }),
    warmGlobalScopes: vi.fn(async () => ({ warmed: 1 }))
  }

  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    vi.clearAllMocks()
    savedRows.length = 0
    window.sessionStorage.clear()
    Object.defineProperty(window, 'devhub', {
      configurable: true,
      value: { r8: { topology: api } }
    })
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:topology-export') })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0)
      }
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      scale: vi.fn(),
      fillStyle: ''
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,UE5HREFUQQ==')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('loads network topology, switches graph kinds, saves snapshots, and exports PNG from the renderer canvas', async () => {
    renderTopology()

    expect(await screen.findByRole('heading', { name: '全局拓扑' })).toBeInTheDocument()
    await waitFor(() => expect(api.network).toHaveBeenCalledWith(expect.objectContaining({ graphKind: 'network-topology', scope: 'global' })))
    expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-kind', 'network-topology')
    expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-renderer-engine', 'cytoscape')
    expect(screen.getByTestId('graph-cytoscape-canvas')).toHaveAttribute('data-cytoscape-engine', 'cytoscape')
    expect(document.querySelector('svg[data-testid="graph-export-svg"]')).not.toBeInTheDocument()
    expect(screen.getByTestId('graph-node-labels')).toHaveTextContent('node.exe')
    expect(screen.getByTestId('full-screen-topology-view')).toHaveClass('overflow-y-auto', 'overscroll-contain')
    expect(screen.getByTestId('topology-content-grid')).toHaveClass('grid-cols-1', 'lg:grid-cols-[minmax(0,1fr)_320px]')
    expect(screen.getByTestId('graph-canvas')).toHaveClass('min-h-[520px]')
    expect(screen.getByTestId('topology-detail-sidebar')).toHaveClass('min-w-0', 'lg:overflow-y-auto')

    fireEvent.click(screen.getByTestId('graph-kind-neural-relationship'))
    await waitFor(() => expect(api.neural).toHaveBeenCalledWith(expect.objectContaining({ graphKind: 'neural-relationship' })))
    await waitFor(() => expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-kind', 'neural-relationship'))

    fireEvent.click(screen.getByTestId('graph-kind-flow'))
    await waitFor(() => expect(api.buildGlobalGraph).toHaveBeenCalledWith(expect.objectContaining({ graphKind: 'flow' })))
    await waitFor(() => expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-kind', 'flow'))

    fireEvent.change(screen.getByTestId('graph-scope-menu'), { target: { value: 'process' } })
    fireEvent.change(screen.getByTestId('graph-target-ids'), { target: { value: '1234' } })
    await waitFor(() => expect(api.buildGlobalGraph).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'process', targetIds: [1234] })))

    fireEvent.change(screen.getByTestId('graph-save-label'), { target: { value: 'claude-debug-2026-05-03' } })
    fireEvent.click(screen.getByText('保存当前快照'))
    await waitFor(() => expect(api.saveSnapshot).toHaveBeenCalledWith(snapshotId, 'claude-debug-2026-05-03', 'operator'))
    expect(await screen.findByText('claude-debug-2026-05-03')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('graph-export-mermaid'))
    await waitFor(() => expect((screen.getByTestId('graph-export-output') as HTMLTextAreaElement).value).toMatch(/^graph TD/))

    fireEvent.click(screen.getByTestId('graph-export-png'))
    await waitFor(() => expect((screen.getByTestId('graph-export-output') as HTMLTextAreaElement).value).toBe('UE5HREFUQQ=='))
    expect(api.export.mock.calls.some(([, format]) => format === 'png')).toBe(false)
  })

  it('shows node-limit degradation and expands explicitly', async () => {
    api.network.mockResolvedValueOnce(graph('network-topology', { degraded: true, warnings: [{ code: 'E_GRAPH_NODE_LIMIT', message: 'too many nodes' }] }))
    renderTopology()

    expect(await screen.findByText(/节点数超限/)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('topology-expand-all'))
    await waitFor(() => expect(api.network).toHaveBeenLastCalledWith(expect.objectContaining({ expandAll: true, layout: 'cose-bilkent' })))
  })

  it('opens directly in flow mode from pending and live global navigation intents', async () => {
    window.sessionStorage.setItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY, 'flow')
    renderTopology()

    await waitFor(() => expect(api.buildGlobalGraph).toHaveBeenCalledWith(expect.objectContaining({ graphKind: 'flow', scope: 'global' })))
    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)).toBeNull()
    expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-kind', 'flow')

    fireEvent.click(screen.getByTestId('graph-kind-network-topology'))
    await waitFor(() => expect(api.network).toHaveBeenCalledWith(expect.objectContaining({ graphKind: 'network-topology' })))

    act(() => {
      openGlobalTopologyKind('flow')
    })
    await waitFor(() => expect(api.buildGlobalGraph).toHaveBeenLastCalledWith(expect.objectContaining({ graphKind: 'flow' })))
    expect(window.sessionStorage.getItem(GLOBAL_TOPOLOGY_GRAPH_KIND_KEY)).toBeNull()
  })

  it('loads an exact port slice from a live global navigation intent', async () => {
    renderTopology()
    await waitFor(() => expect(api.network).toHaveBeenCalled())
    const target = {
      kind: 'port' as const,
      protocol: 'UDP' as const,
      localAddress: '127.0.0.1:5173',
      port: 5173,
      owner: { kind: 'process' as const, pid: 1234, processStartedAt: 1_713_830_400_000 }
    }

    act(() => {
      openPortInGlobalTopology({ port: 5173, pid: 1234, protocol: 'UDP', localAddress: '127.0.0.1:5173' }, target)
    })

    await waitFor(() => expect(api.network).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: 'port',
      targetIds: [JSON.stringify(target)]
    })))
  })

  it('restores a process node selected from process detail and opens it back in monitor detail', async () => {
    const events: Array<CustomEvent<unknown>> = []
    window.sessionStorage.setItem('devhub:topology:global:selected-node', 'process-1234')
    window.addEventListener('devhub:monitor-navigate', event => events.push(event as CustomEvent<unknown>))

    renderTopology()

    expect(await screen.findByTestId('topology-node-detail')).toHaveTextContent('process-1234')
    await waitFor(() => expect(api.network).toHaveBeenCalledWith(expect.objectContaining({ selectedNodeId: 'process-1234' })))
    expect(window.sessionStorage.getItem('devhub:topology:global:selected-node')).toBeNull()

    fireEvent.click(screen.getByText('在进程详情中打开'))

    expect(events.at(-1)?.detail).toEqual({ tab: 'process', scope: { kind: 'process', targetId: 1234, depth: 2 } })
  })

  it('exposes exactly one strict independent-window action', async () => {
    const openPopout = vi.fn(() => new Promise(() => undefined))
    Object.defineProperty(window.devhub.r8, 'panel', {
      configurable: true,
      value: { openPopout }
    })
    renderTopology()
    await screen.findByTestId('graph-save-label')

    const independentButton = screen.getByTestId('topology-independent-window-button')
    expect(screen.getByTestId('full-screen-topology-view')).toHaveAttribute('data-r8-content-ready', 'true')
    expect(screen.getByTestId('full-screen-topology-view')).toHaveAttribute('data-r8-content-surface', 'topology')
    expect(independentButton).toHaveAttribute('data-local-presentation', 'independent')
    expect(screen.queryByTestId('topology-local-float-button')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '独立窗口' }))

    expect(openPopout).toHaveBeenCalledWith(
      'topology',
      'r8-panel-topology',
      { kind: 'singleton', surface: 'topology' }
    )
    expect(screen.getByRole('button', { name: '独立窗口' })).toHaveAttribute('data-float-process-model', 'browserwindow')
  })

  it.each(['constructivism', 'dark'] as const)('keeps topology label contrast in %s SVG fallback export', async palette => {
    const root = document.documentElement
    const previousAttributes = Array.from(root.attributes, attribute => [attribute.name, attribute.value] as const)
    expect(colorsCss).toContain('--text-primary:')
    expect(themeTokensCss).toContain('--topology-node-label:')
    const styles = document.createElement('style')
    styles.textContent = `${colorsCss}\n${themeTokensCss}`
    document.head.append(styles)
    applyThemeStateToDocument({ palette, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
    installGraphComputedColorTokens()
    const blobs: Blob[] = []
    vi.mocked(URL.createObjectURL).mockImplementation(blob => {
      if (!(blob instanceof Blob)) throw new Error('SVG export did not create a Blob')
      blobs.push(blob)
      return 'blob:topology-theme-export'
    })
    const view = renderTopology()
    try {
      await waitFor(() => expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-node-count', '2'))
      const tokens = getComputedStyle(screen.getByTestId('graph-canvas'))
      const foreground = tokens.getPropertyValue('--text-primary').trim()
      const background = tokens.getPropertyValue('--surface-950').trim()
      expect(root).toHaveAttribute('data-theme', palette)
      expect(root).toHaveAttribute('data-palette', palette)
      expect(foreground).not.toBe('')
      expect(background).not.toBe('')
      fireEvent.click(screen.getByTestId('graph-export-png'))
      await waitFor(() => expect((screen.getByTestId('graph-export-output') as HTMLTextAreaElement).value).toBe('UE5HREFUQQ=='))
      const blob = blobs[0]
      if (!blob) throw new Error('Actual SVG fallback was not serialized')
      const svg = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml')
      expect.soft(svg.querySelector('rect')?.getAttribute('fill')).toBe(background)
      const labels = Array.from(svg.querySelectorAll('text'))
      expect(labels.map(label => label.textContent)).toEqual(['node.exe', ':5173'])
      for (const label of labels) expect.soft(label.getAttribute('fill')).toBe(foreground)
      expect(api.export.mock.calls.some(([, format]) => format === 'png')).toBe(false)
    } finally {
      view.unmount()
      styles.remove()
      for (const attribute of Array.from(root.attributes)) root.removeAttribute(attribute.name)
      for (const [name, value] of previousAttributes) root.setAttribute(name, value)
    }
  })


  it.each(['constructivism', 'dark'] as const)('keeps the same SVG fallback owner while switching from %s', async palette => {
    const root = document.documentElement
    const previousAttributes = Array.from(root.attributes, attribute => [attribute.name, attribute.value] as const)
    const styles = document.createElement('style')
    styles.textContent = `${colorsCss}\n${themeTokensCss}`
    document.head.append(styles)
    installGraphComputedColorTokens()
    const blobs: Blob[] = []
    vi.mocked(URL.createObjectURL).mockImplementation(blob => {
      if (!(blob instanceof Blob)) throw new Error('SVG export did not create a Blob')
      blobs.push(blob)
      return 'blob:same-owner-theme-export'
    })
    applyThemeStateToDocument({ palette, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
    const view = renderTopology()
    try {
      await waitFor(() => expect(screen.getByTestId('graph-canvas')).toHaveAttribute('data-node-count', '2'))
      const canvas = screen.getByTestId('graph-canvas')
      const other = palette === 'constructivism' ? 'dark' : 'constructivism'
      for (const [index, current] of ([palette, other] as const).entries()) {
        applyThemeStateToDocument({ palette: current, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
        fireEvent.click(screen.getByTestId('graph-export-png'))
        await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledTimes(index + 1))
        const blob = blobs[index]
        if (!blob) throw new Error('Actual SVG fallback was not serialized')
        const svg = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml')
        const tokens = getComputedStyle(canvas)
        expect(svg.querySelector('rect')?.getAttribute('fill')).toBe(tokens.getPropertyValue('--surface-950').trim())
        const labels = Array.from(svg.querySelectorAll('text'))
        expect(labels.map(label => label.textContent)).toEqual(['node.exe', ':5173'])
        for (const label of labels) expect(label.getAttribute('fill')).toBe(tokens.getPropertyValue('--text-primary').trim())
        expect(screen.getByTestId('graph-canvas')).toBe(canvas)
        expect(canvas).toHaveClass('min-h-[520px]')
      }
      expect(api.network).toHaveBeenCalledTimes(1)
    } finally {
      view.unmount()
      styles.remove()
      for (const attribute of Array.from(root.attributes)) root.removeAttribute(attribute.name)
      for (const [name, value] of previousAttributes) root.setAttribute(name, value)
    }
  })

})
