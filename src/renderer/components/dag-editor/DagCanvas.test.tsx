import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createRef } from 'react'
import type { Core, CytoscapeOptions, ExportStringOptions, Style, StylesheetJson } from 'cytoscape'
import type { GraphSnapshot } from '@shared/schemas/r8-runtime'
import { GraphCanvas, type GraphCanvasHandle } from '../topology/GraphCanvas'
import { applyThemeStateToDocument } from '../../theme/theme-language'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DagCanvas, type DagCanvasGraph, type DagCanvasHandle } from './DagCanvas'
import i18n from '../../i18n'

type StringPngExporter = { png(options?: ExportStringOptions): string }
type SerializableStyle = Style & { json(): StylesheetJson }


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

const cytoscapeMock = vi.hoisted(() => {
  const internalResizeDisconnect = vi.fn()
  const resize = vi.fn()
  const destroy = vi.fn()
  const core = {
    animate: vi.fn(),
    destroy,
    destroyed: vi.fn(() => false),
    fit: vi.fn(),
    getElementById: vi.fn(() => ({ addClass: vi.fn(), length: 0 })),
    nodes: vi.fn(() => ({ removeClass: vi.fn() })),
    on: vi.fn(),
    renderer: vi.fn(() => ({ resizeObserver: { disconnect: internalResizeDisconnect } })),
    resize
  }
  return {
    core,
    create: vi.fn((_options?: CytoscapeOptions): Core | typeof core => core),
    destroy,
    internalResizeDisconnect,
    resize,
    use: vi.fn()
  }
})

vi.mock('cytoscape', () => ({
  default: Object.assign(cytoscapeMock.create, { use: cytoscapeMock.use })
}))
vi.mock('cytoscape-dagre', () => ({ default: {} }))

const graph: DagCanvasGraph = {
  nodes: [
    { id: 'A', kind: 'task', label: 'Alpha', status: 'pending' },
    { id: 'B', kind: 'task', label: 'Beta', status: 'running' },
    { id: 'C', kind: 'task', label: 'Gamma', status: 'done' }
  ],
  edges: [
    { id: 'A-B', source: 'A', target: 'B' },
    { id: 'B-C', source: 'B', target: 'C' }
  ]
}


function labelColorChannels(value: string): number[] {
  const channels = value.startsWith('#')
    ? value.slice(1).match(/../g)?.map(channel => Number.parseInt(channel, 16))
    : value.match(/[\d.]+/g)?.map(Number)
  if (!channels || channels.length !== 3 || channels.some(channel => !Number.isFinite(channel))) {
    throw new Error(`Unexpected graph color: ${value}`)
  }
  return channels
}

function labelContrast(foreground: string, background: string): number {
  const luminance = (color: string) => {
    const [red, green, blue] = labelColorChannels(color).map(channel => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return red * 0.2126 + green * 0.7152 + blue * 0.0722
  }
  const a = luminance(foreground)
  const b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

describe('DagCanvas a11y roving navigation', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en-US')
    vi.clearAllMocks()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: vi.fn(),
      setTransform: vi.fn()
    } as unknown as CanvasRenderingContext2D)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('exposes node names to screen readers and moves focus with roving tabindex', async () => {
    const onNodeClick = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <DagCanvas graph={graph} focusNodeId="A" onNodeClick={onNodeClick} testId="test-dag-canvas" />
      </I18nextProvider>
    )

    expect(screen.getByRole('group', { name: 'DAG canvas nodes' })).toBeInTheDocument()
    const navigator = screen.getByRole('button', { name: 'Current node Alpha (A)' })
    navigator.focus()
    expect(screen.getByTestId('test-dag-canvas-a11y-status')).toHaveTextContent('Current node Alpha (A)')

    fireEvent.keyDown(navigator, { key: 'ArrowRight' })
    expect(onNodeClick).toHaveBeenLastCalledWith('B')
    expect(navigator).toHaveFocus()
    expect(screen.getByTestId('test-dag-canvas-a11y-status')).toHaveTextContent('Current node Beta (B)')

    fireEvent.keyDown(navigator, { key: 'End' })
    expect(onNodeClick).toHaveBeenLastCalledWith('C')

    fireEvent.keyDown(navigator, { key: 'Home' })
    expect(onNodeClick).toHaveBeenLastCalledWith('A')

    fireEvent.keyDown(navigator, { key: 'Enter' })
    expect(onNodeClick).toHaveBeenLastCalledWith('A')

    const chooserButton = screen.getByRole('button', { name: 'Choose node' })
    fireEvent.click(chooserButton)
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose node' }), { target: { value: 'C' } })
    expect(onNodeClick).toHaveBeenLastCalledWith('C')
    expect(screen.queryByRole('combobox', { name: 'Choose node' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose node' })).toHaveFocus())
  })

  it('keeps the Cytoscape core mounted when only the focused node changes', () => {
    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <DagCanvas graph={graph} focusNodeId="A" testId="stable-dag-canvas" />
      </I18nextProvider>
    )
    expect(cytoscapeMock.create).toHaveBeenCalledTimes(1)

    rerender(
      <I18nextProvider i18n={i18n}>
        <DagCanvas graph={graph} focusNodeId="B" testId="stable-dag-canvas" />
      </I18nextProvider>
    )

    expect(cytoscapeMock.create).toHaveBeenCalledTimes(1)
    expect(cytoscapeMock.destroy).not.toHaveBeenCalled()
  })

  it('closes only the node chooser when Escape is pressed', async () => {
    const onParentEscape = vi.fn()
    render(
      <I18nextProvider i18n={i18n}>
        <div onKeyDown={event => {
          if (event.key === 'Escape') onParentEscape()
        }}>
          <DagCanvas graph={graph} focusNodeId="A" testId="escape-dag-canvas" />
        </div>
      </I18nextProvider>
    )

    const chooserButton = screen.getByRole('button', { name: 'Choose node' })
    fireEvent.click(chooserButton)
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Choose node' }), { key: 'Escape' })

    expect(onParentEscape).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox', { name: 'Choose node' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose node' })).toHaveFocus())
  })

  it('coalesces transient container sizes and cancels pending resize work', () => {
    vi.useFakeTimers()
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(860)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(540)
    let resizeCallback: ResizeObserverCallback | null = null
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback
      }
      observe = observe
      unobserve() {}
      disconnect = disconnect
    })
    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <DagCanvas graph={graph} testId="resizing-dag-canvas" />
      </I18nextProvider>
    )
    const canvas = screen.getByTestId('resizing-dag-canvas')
    expect(canvas.parentElement).toHaveClass('h-full', 'min-h-0')
    const emitResize = (width: number, height: number) => {
      if (!resizeCallback) throw new Error('ResizeObserver callback missing')
      resizeCallback([{
        contentRect: { width, height }
      } as ResizeObserverEntry], {} as ResizeObserver)
    }

    expect(cytoscapeMock.internalResizeDisconnect).toHaveBeenCalledTimes(1)
    expect(observe).toHaveBeenCalledWith(canvas)

    emitResize(760, 650)
    emitResize(1180, 720)
    emitResize(860, 540)
    vi.advanceTimersByTime(250)
    expect(cytoscapeMock.resize).toHaveBeenCalledTimes(1)
    expect(cytoscapeMock.core.fit).toHaveBeenCalledTimes(1)
    expect(cytoscapeMock.core.fit).toHaveBeenCalledWith(undefined, 32)

    emitResize(900, 600)
    vi.advanceTimersByTime(249)
    expect(cytoscapeMock.resize).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(cytoscapeMock.resize).toHaveBeenCalledTimes(2)
    expect(cytoscapeMock.core.fit).toHaveBeenCalledTimes(1)

    emitResize(920, 620)
    unmount()
    vi.runAllTimers()

    expect(cytoscapeMock.resize).toHaveBeenCalledTimes(2)
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(cytoscapeMock.destroy).toHaveBeenCalledTimes(1)
  })

  it('releases real Cytoscape canvas buffers when replacing or unmounting the renderer', async () => {
    const { default: createCytoscape } = await vi.importActual<{ default: typeof import('cytoscape') }>('cytoscape')
    vi.useFakeTimers()
    vi.stubGlobal('devicePixelRatio', 1.5)
    // Happy DOM cannot draw to OffscreenCanvas; use Cytoscape's HTML canvas path.
    vi.stubGlobal('OffscreenCanvas', undefined)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(480)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 480))

    const noop = () => {}
    const drawLabel = vi.fn()
    const drawing = {
      arc: noop, arcTo: noop, beginPath: noop, clearRect: noop, clip: noop, closePath: noop,
      drawImage: noop, ellipse: noop, fill: noop, fillRect: noop, fillText: drawLabel,
      lineTo: noop, moveTo: noop, quadraticCurveTo: noop, rect: noop, restore: noop, rotate: noop,
      save: noop, scale: noop, setLineDash: noop, setTransform: noop, stroke: noop, strokeRect: noop,
      strokeText: noop, translate: noop, measureText: () => ({ width: 40 })
    }
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return { ...drawing, canvas: this } as unknown as CanvasRenderingContext2D
    })

    interface CanvasRenderer {
      data: { bufferCanvases: HTMLCanvasElement[] }
      renderTo(context: CanvasRenderingContext2D, zoom: number, pan: { x: number; y: number }, pixelRatio: number): void
    }
    const instances: Array<{ engine: Core; renderer: CanvasRenderer; canvases: HTMLCanvasElement[] }> = []
    const createReal = (options?: CytoscapeOptions): Core => {
      const container = options?.container
      if (!container) throw new Error('Real canvas container missing')
      container.style.padding = '0px'
      container.style.borderWidth = '0px'
      const engine = createCytoscape(options)
      const renderer = (engine as Core & { renderer(): CanvasRenderer }).renderer()
      const layers = Array.from(container.querySelectorAll('canvas'))
      expect(layers).toHaveLength(3)
      expect(renderer.data.bufferCanvases).toHaveLength(3)
      instances.push({ engine, renderer, canvases: [...layers, ...renderer.data.bufferCanvases] })
      return engine
    }
    cytoscapeMock.create.mockImplementationOnce(createReal).mockImplementationOnce(createReal)

    const sizes = (canvases: HTMLCanvasElement[]) => canvases.map(({ width, height }) => [width, height])
    const view = render(<DagCanvas graph={graph} layout="grid" />)
    try {
      const first = instances[0]
      if (!first) throw new Error('Initial canvas renderer missing')
      expect(sizes(first.canvases)).toEqual(Array.from({ length: 6 }, () => [1200, 720]))
      const detachedLayer = first.canvases[0]
      if (!detachedLayer) throw new Error('Initial front canvas missing')
      detachedLayer.remove()
      const unrelatedCanvas = document.createElement('canvas')
      unrelatedCanvas.width = 47
      unrelatedCanvas.height = 53
      view.getByTestId('dag-cytoscape-canvas').append(unrelatedCanvas)

      view.rerender(<DagCanvas graph={graph} layout="circle" />)
      const next = instances[1]
      if (!next) throw new Error('Replacement canvas renderer missing')
      expect(first.engine.destroyed()).toBe(true)
      expect(first.canvases.every(canvas => !canvas.isConnected)).toBe(true)
      expect(sizes(next.canvases)).toEqual(Array.from({ length: 6 }, () => [1200, 720]))
      const context = next.canvases[0]?.getContext('2d')
      if (!context) throw new Error('Replacement drawing context missing')
      next.renderer.renderTo(context, 1, { x: 0, y: 0 }, 1.5)
      expect(drawLabel).toHaveBeenCalledWith('Alpha', expect.any(Number), expect.any(Number))
      expect.soft(sizes(first.canvases)).toEqual(Array.from({ length: 6 }, () => [0, 0]))
      expect.soft(sizes([unrelatedCanvas])).toEqual([[47, 53]])
    } finally {
      view.unmount()
    }
    expect(instances[1]?.canvases.map(({ width, height }) => [width, height])).toEqual(Array.from({ length: 6 }, () => [0, 0]))
  })

  it.each(['graph', 'layout'] as const)('reapplies focused style after a real core %s replacement with unchanged focus', async replacement => {
    const root = document.documentElement
    const previousAttributes = Array.from(root.attributes, attribute => [attribute.name, attribute.value] as const)
    const styles = document.createElement('style')
    styles.textContent = `${colorsCss}\n${themeTokensCss}`
    document.head.append(styles)
    applyThemeStateToDocument({ palette: 'constructivism', density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
    installGraphComputedColorTokens()
    const realCytoscape = await vi.importActual<{ default: typeof import('cytoscape') }>('cytoscape')
    const realDagre = await vi.importActual<typeof import('cytoscape-dagre')>('cytoscape-dagre')
    realCytoscape.default.use(realDagre.default)
    const engines: Core[] = []
    const createReal = (options?: CytoscapeOptions): Core => {
      const engine = realCytoscape.default({ ...options, container: undefined, headless: true, styleEnabled: true })
      engines.push(engine)
      return engine
    }
    cytoscapeMock.create.mockImplementationOnce(createReal).mockImplementationOnce(createReal)
    const view = render(<DagCanvas graph={graph} focusNodeId="A" layout="dagre" testId="focus-replacement-canvas" />)
    try {
      const original = engines[0]
      if (!original) throw new Error('Real initial Cytoscape core missing')
      expect(original.nodes('.focused').map(node => node.id())).toEqual(['A'])
      const nextGraph = replacement === 'graph' ? { nodes: graph.nodes.map(node => ({ ...node })), edges: graph.edges.map(edge => ({ ...edge })) } : graph
      const nextLayout = replacement === 'layout' ? 'grid' : 'dagre'
      view.rerender(<DagCanvas graph={nextGraph} focusNodeId="A" layout={nextLayout} testId="focus-replacement-canvas" />)
      const current = engines[1]
      if (!current) throw new Error('Real replacement Cytoscape core missing')
      expect(original.destroyed()).toBe(true)
      expect(current.nodes('.focused').map(node => node.id())).toEqual(['A'])
      expect(current.getElementById('A').style('height')).toBe('44px')
      const tokens = getComputedStyle(screen.getByTestId('focus-replacement-canvas'))
      for (const node of current.nodes()) {
        expect(labelColorChannels(node.style('color'))).toEqual(labelColorChannels(tokens.getPropertyValue('--text-primary').trim()))
        expect(labelContrast(node.style('color'), tokens.getPropertyValue('--surface-950').trim())).toBeGreaterThanOrEqual(4.5)
      }
      view.rerender(<DagCanvas graph={nextGraph} focusNodeId="B" layout={nextLayout} testId="focus-replacement-canvas" />)
      expect(engines).toHaveLength(2)
      expect(current.nodes('.focused').map(node => node.id())).toEqual(['B'])
      view.rerender(<DagCanvas graph={nextGraph} layout={nextLayout} testId="focus-replacement-canvas" />)
      expect(engines).toHaveLength(2)
      expect(current.nodes('.focused')).toHaveLength(0)
    } finally {
      view.unmount()
      styles.remove()
      for (const attribute of Array.from(root.attributes)) root.removeAttribute(attribute.name)
      for (const [name, value] of previousAttributes) root.setAttribute(name, value)
    }
  })


  it.each(['constructivism', 'dark'] as const)('keeps topology label contrast in %s live nodes and PNG export', async palette => {
    const root = document.documentElement
    const previousAttributes = Array.from(root.attributes, attribute => [attribute.name, attribute.value] as const)
    expect(colorsCss).toContain('--text-primary:')
    expect(themeTokensCss).toContain('--topology-node-label:')
    const styles = document.createElement('style')
    styles.textContent = `${colorsCss}\n${themeTokensCss}`
    document.head.append(styles)
    applyThemeStateToDocument({ palette, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
    installGraphComputedColorTokens()
    const realCytoscape = await vi.importActual<{ default: typeof import('cytoscape') }>('cytoscape')
    const realDagre = await vi.importActual<typeof import('cytoscape-dagre')>('cytoscape-dagre')
    realCytoscape.default.use(realDagre.default)
    const engines: Core[] = []
    cytoscapeMock.create.mockImplementationOnce(options => {
      const engine = realCytoscape.default({ ...options, container: undefined, headless: true, styleEnabled: true })
      engines.push(engine)
      return engine
    })
    const snapshot: GraphSnapshot = {
      snapshotId: '11111111-1111-4111-8111-111111111111', generatedAt: 1,
      slice: { scope: 'process', targetIds: [1234], graphKind: 'network-topology', depth: 3, asOfTs: null, expandAll: false, layout: 'dagre' },
      nodes: [{ id: 'process-1234', kind: 'process', label: 'node.exe', meta: { pid: 1234 } }],
      edges: [], warnings: [], degraded: false, source: 'scanner-cache'
    }
    const handle = createRef<GraphCanvasHandle>()
    const view = render(<GraphCanvas ref={handle} className="min-h-0" snapshot={snapshot} />)
    try {
      const engine = engines[0]
      if (!engine) throw new Error('Real Cytoscape style engine was not created')
      const container = screen.getByTestId('graph-cytoscape-canvas')
      const tokens = getComputedStyle(container)
      const foreground = tokens.getPropertyValue('--text-primary').trim()
      const background = tokens.getPropertyValue('--surface-950').trim()
      expect(root).toHaveAttribute('data-theme', palette)
      expect(root).toHaveAttribute('data-palette', palette)
      expect(foreground).not.toBe('')
      expect(background).not.toBe('')
      expect(screen.getByTestId('graph-canvas')).toHaveClass('bg-surface-950', 'min-h-0')
      const node = engine.getElementById('process-1234')
      expect(node.style('label')).toBe('node.exe')
      expect(node.style('text-valign')).toBe('bottom')
      expect.soft(labelColorChannels(node.style('color'))).toEqual(labelColorChannels(foreground))
      expect.soft(labelContrast(node.style('color'), background)).toBeGreaterThanOrEqual(4.5)
      view.rerender(<GraphCanvas ref={handle} className="min-h-0" snapshot={snapshot} focusNodeId="process-1234" />)
      expect(node.hasClass('focused')).toBe(true)
      expect(cytoscapeMock.create).toHaveBeenCalledTimes(1)
      expect.soft(labelColorChannels(node.style('color'))).toEqual(labelColorChannels(foreground))
      expect.soft(labelContrast(node.style('color'), background)).toBeGreaterThanOrEqual(4.5)
      const png = vi.spyOn<StringPngExporter, 'png'>(engine, 'png').mockReturnValue('UE5HREFUQQ==')
      if (!handle.current) throw new Error('Graph export handle missing')
      expect(await handle.current.exportPng()).toMatchObject({ content: 'UE5HREFUQQ==', encoding: 'base64', mimeType: 'image/png' })
      expect.soft(png).toHaveBeenCalledWith({ bg: background, full: true, output: 'base64', scale: 2 })
    } finally {
      view.unmount()
      styles.remove()
      for (const attribute of Array.from(root.attributes)) root.removeAttribute(attribute.name)
      for (const [name, value] of previousAttributes) root.setAttribute(name, value)
    }
  })


  it.each(['constructivism', 'dark'] as const)('keeps same-core graph palette from %s through live and immediate PNG changes', async palette => {
    const root = document.documentElement
    const previousAttributes = Array.from(root.attributes, attribute => [attribute.name, attribute.value] as const)
    const styles = document.createElement('style')
    styles.textContent = `${colorsCss}\n${themeTokensCss}`
    document.head.append(styles)
    applyThemeStateToDocument({ palette, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
    installGraphComputedColorTokens()
    const realCytoscape = await vi.importActual<{ default: typeof import('cytoscape') }>('cytoscape')
    const realDagre = await vi.importActual<typeof import('cytoscape-dagre')>('cytoscape-dagre')
    realCytoscape.default.use(realDagre.default)
    const engines: Core[] = []
    cytoscapeMock.create.mockImplementationOnce(options => {
      const engine = realCytoscape.default({ ...options, container: undefined, headless: true, styleEnabled: true })
      engines.push(engine)
      return engine
    })
    const observes = vi.spyOn(MutationObserver.prototype, 'observe')
    const disconnects = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const handle = createRef<DagCanvasHandle>()
    const view = render(<DagCanvas ref={handle} graph={graph} focusNodeId="A" testId="same-core-theme-canvas" />)
    let ownedObserver: MutationObserver | null = null
    try {
      const engine = engines[0]
      if (!engine) throw new Error('Real Cytoscape core missing')
      engine.stop()
      engine.getElementById('A').select()
      engine.zoom(1.25)
      engine.pan({ x: 27, y: 41 })
      const states = engine.nodes().map(node => ({ node, position: { ...node.position() }, selected: node.selected(), classes: node.classes() }))
      const pan = { ...engine.pan() }
      const zoom = engine.zoom()
      const contexts = (engine.style() as SerializableStyle).json().length
      const layout = vi.spyOn(engine, 'layout')
      const fit = vi.spyOn(engine, 'fit')
      const resize = vi.spyOn(engine, 'resize')
      const animate = vi.spyOn(engine, 'animate')
      const container = screen.getByTestId('same-core-theme-canvas')
      const assertPaletteAndState = () => {
        const tokens = getComputedStyle(container)
        const foreground = tokens.getPropertyValue('--text-primary').trim()
        const background = tokens.getPropertyValue('--surface-950').trim()
        for (const { node, position, selected, classes } of states) {
          expect(labelColorChannels(node.style('color'))).toEqual(labelColorChannels(foreground))
          expect(labelContrast(node.style('color'), background)).toBeGreaterThanOrEqual(4.5)
          expect(engine.getElementById(node.id())[0]).toBe(node[0])
          expect(node.position()).toEqual(position)
          expect(node.selected()).toBe(selected)
          expect(node.classes()).toEqual(classes)
        }
        expect(engine.pan()).toEqual(pan)
        expect(engine.zoom()).toBe(zoom)
        expect((engine.style() as SerializableStyle).json()).toHaveLength(contexts)
        expect(cytoscapeMock.create).toHaveBeenCalledTimes(1)
        expect(screen.getByTestId('same-core-theme-canvas')).toBe(container)
        expect(engine.getElementById('A').hasClass('focused')).toBe(true)
        expect(layout).not.toHaveBeenCalled()
        expect(fit).not.toHaveBeenCalled()
        expect(resize).not.toHaveBeenCalled()
        expect(animate).not.toHaveBeenCalled()
      }
      assertPaletteAndState()
      const paletteWaitOptions = { container: root, mutationObserverOptions: { attributes: true, attributeFilter: ['data-theme', 'data-palette'] } }
      const other = palette === 'constructivism' ? 'dark' : 'constructivism'
      applyThemeStateToDocument({ palette: other, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
      await waitFor(assertPaletteAndState, paletteWaitOptions)
      const observerIndex = observes.mock.calls.findIndex(([target, options]) => target === root && options?.attributeFilter?.join(',') === 'data-theme,data-palette')
      const observer = observes.mock.contexts[observerIndex]
      if (!(observer instanceof MutationObserver)) throw new Error('Core-owned palette observer missing')
      ownedObserver = observer
      const pngReads: Array<{ background: string | undefined; colors: string[] }> = []
      vi.spyOn<StringPngExporter, 'png'>(engine, 'png').mockImplementation(options => {
        pngReads.push({ background: options?.bg, colors: engine.nodes().map(node => node.style('color')) })
        return 'UE5HREFUQQ=='
      })
      applyThemeStateToDocument({ palette, density: 'standard', radiusFamily: 'sharp', motionLevel: 'reduced' })
      if (!handle.current) throw new Error('Graph export handle missing')
      const exported = handle.current.exportPng()
      const immediate = pngReads[0]
      if (!immediate) throw new Error('PNG was not sampled synchronously')
      const tokens = getComputedStyle(container)
      const foreground = tokens.getPropertyValue('--text-primary').trim()
      const background = tokens.getPropertyValue('--surface-950').trim()
      expect(immediate.background).toBe(background)
      for (const color of immediate.colors) expect(labelColorChannels(color)).toEqual(labelColorChannels(foreground))
      expect(await exported).toMatchObject({ content: 'UE5HREFUQQ==', encoding: 'base64', mimeType: 'image/png' })
      assertPaletteAndState()
      await waitFor(assertPaletteAndState, paletteWaitOptions)
    } finally {
      view.unmount()
      styles.remove()
      for (const attribute of Array.from(root.attributes)) root.removeAttribute(attribute.name)
      for (const [name, value] of previousAttributes) root.setAttribute(name, value)
    }
    expect(engines[0]?.destroyed()).toBe(true)
    expect(ownedObserver).not.toBeNull()
    expect(disconnects.mock.contexts.filter(observer => observer === ownedObserver)).toHaveLength(1)
  })

})
