import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import cytoscape, { type Core, type ElementDefinition, type EventObject } from 'cytoscape'
import dagre from 'cytoscape-dagre'
import { useT } from '../../hooks/useT'
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion'
import { ChevronLeftIcon, ChevronRightIcon, ListIcon } from '../icons'

export interface DagCanvasPngExport {
  content: string
  encoding: 'base64'
  height: number
  mimeType: 'image/png'
  width: number
}

export interface DagCanvasHandle {
  exportPng: () => Promise<DagCanvasPngExport>
}

export interface DagCanvasNode {
  id: string
  kind: string
  label: string
  meta?: Record<string, unknown>
  status?: string
}

export interface DagCanvasEdge {
  id: string
  inCycle?: boolean
  label?: string
  source: string
  target: string
}

export interface DagCanvasGraph {
  edges: DagCanvasEdge[]
  nodes: DagCanvasNode[]
}

interface DagCanvasProps {
  className?: string
  fallbackExportPng?: () => Promise<DagCanvasPngExport>
  focusNodeId?: string | null
  graph: DagCanvasGraph
  layout?: 'circle' | 'dagre' | 'grid'
  onNodeClick?: (nodeId: string) => void
  testId?: string
}

interface CytoscapeDomRenderer {
  data?: { canvases?: HTMLCanvasElement[]; bufferCanvases?: HTMLCanvasElement[] }
  resizeObserver?: ResizeObserver
}

let dagreRegistered = false

function ensureDagreRegistered(): void {
  if (dagreRegistered) return
  cytoscape.use(dagre)
  dagreRegistered = true
}

function nodeClass(node: DagCanvasNode): string {
  return [
    `kind-${node.kind}`,
    node.status ? `status-${node.status}` : ''
  ].filter(Boolean).join(' ')
}

function toElements(graph: DagCanvasGraph): ElementDefinition[] {
  const nodes = graph.nodes.map(node => ({
    classes: nodeClass(node),
    data: {
      id: node.id,
      kind: node.kind,
      label: node.label,
      status: node.status ?? '',
      ...node.meta
    },
    group: 'nodes' as const
  }))
  const edges = graph.edges.map(edge => ({
    classes: edge.inCycle ? 'in-cycle' : '',
    data: {
      id: edge.id,
      label: edge.label ?? '',
      source: edge.source,
      target: edge.target
    },
    group: 'edges' as const
  }))
  return [...nodes, ...edges]
}

function cytoscapeLayoutName(layout: DagCanvasProps['layout']): string {
  return layout === 'circle' || layout === 'grid' ? layout : 'dagre'
}

function cssToken(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const value = styles.getPropertyValue(name).trim()
  return value.length > 0 ? value : fallback
}

function readExportSize(container: HTMLDivElement | null): { height: number; width: number } {
  const rect = container?.getBoundingClientRect()
  return {
    height: Math.max(1, Math.round(rect?.height || 540)),
    width: Math.max(1, Math.round(rect?.width || 960))
  }
}

function nextNodeId(nodes: readonly DagCanvasNode[], currentNodeId: string | null, delta: number): string | null {
  if (nodes.length === 0) return null
  const currentIndex = Math.max(0, nodes.findIndex(node => node.id === currentNodeId))
  const nextIndex = (currentIndex + delta + nodes.length) % nodes.length
  return nodes[nextIndex]?.id ?? nodes[0]?.id ?? null
}

function nodeAnnouncement(node: DagCanvasNode | undefined, currentNodeTemplate: string, emptyCanvas: string): string {
  return node
    ? currentNodeTemplate.replace('{{label}}', node.label).replace('{{id}}', node.id)
    : emptyCanvas
}

function isUsableCanvas2dContext(value: unknown): value is CanvasRenderingContext2D {
  return typeof value === 'object' && value !== null
    && typeof (value as { measureText?: unknown }).measureText === 'function'
    && typeof (value as { setTransform?: unknown }).setTransform === 'function'
}

function canUseCytoscapeRenderer(): boolean {
  if (typeof document === 'undefined') return false
  const canvas = document.createElement('canvas')
  return isUsableCanvas2dContext(canvas.getContext('2d'))
}

const CYTOSCAPE_RESIZE_SETTLE_MS = 250

function ownCytoscapeContainerResize(cy: Core, container: HTMLDivElement): () => void {
  let appliedWidth = Math.round(container.clientWidth)
  let appliedHeight = Math.round(container.clientHeight)
  let pendingWidth = appliedWidth
  let pendingHeight = appliedHeight
  let fittedVisibleViewport = false
  let resizeTimeout: number | null = null

  const observer = new ResizeObserver(([entry]) => {
    const nextWidth = Math.round(entry?.contentRect.width ?? container.clientWidth)
    const nextHeight = Math.round(entry?.contentRect.height ?? container.clientHeight)
    if (nextWidth <= 0 || nextHeight <= 0) return
    if (fittedVisibleViewport && nextWidth === pendingWidth && nextHeight === pendingHeight) return
    pendingWidth = nextWidth
    pendingHeight = nextHeight
    if (resizeTimeout !== null) window.clearTimeout(resizeTimeout)
    resizeTimeout = window.setTimeout(() => {
      resizeTimeout = null
      const sizeChanged = pendingWidth !== appliedWidth || pendingHeight !== appliedHeight
      if (!sizeChanged && fittedVisibleViewport) return
      appliedWidth = pendingWidth
      appliedHeight = pendingHeight
      if (cy.destroyed()) return
      cy.resize()
      if (!fittedVisibleViewport) {
        cy.fit(undefined, 32)
        fittedVisibleViewport = true
      }
    }, CYTOSCAPE_RESIZE_SETTLE_MS)
  })
  observer.observe(container)

  return () => {
    observer.disconnect()
    if (resizeTimeout !== null) window.clearTimeout(resizeTimeout)
  }
}

function syncCytoscapeLabelColor(cy: Core, container: HTMLDivElement): string {
  const tokens = getComputedStyle(container)
  cy.nodes().style('color', cssToken(tokens, '--text-primary', '#f8fafc'))
  return cssToken(tokens, '--surface-950', '#050505')
}

async function exportCytoscapePng(
  cy: Core | null,
  container: HTMLDivElement | null,
  fallbackExportPng?: () => Promise<DagCanvasPngExport>
): Promise<DagCanvasPngExport> {
  if (cy) {
    try {
      const background = container ? syncCytoscapeLabelColor(cy, container) : '#050505'
      const content = cy.png({ bg: background, full: true, output: 'base64', scale: 2 })
      const { height, width } = readExportSize(container)
      if (content) return { content, encoding: 'base64', height, mimeType: 'image/png', width }
    } catch {
      // Some non-browser test DOMs do not expose a canvas backend; fall back to the caller's renderer export.
    }
  }
  if (fallbackExportPng) return fallbackExportPng()
  throw new Error('E_RUNTIME:cytoscape png export unavailable')
}

export const DagCanvas = forwardRef<DagCanvasHandle, DagCanvasProps>(function DagCanvas({
  className,
  fallbackExportPng,
  focusNodeId,
  graph,
  layout = 'dagre',
  onNodeClick,
  testId = 'dag-cytoscape-canvas'
}, ref) {
  const { t } = useT()
  const reducedMotion = usePrefersReducedMotion()
  const containerRef = useRef<HTMLDivElement>(null)
  const cyRef = useRef<Core | null>(null)
  const chooserButtonRef = useRef<HTMLButtonElement>(null)
  const onNodeClickRef = useRef(onNodeClick)
  const previousFocusNodeIdRef = useRef(focusNodeId)
  const [activeNodeId, setActiveNodeId] = useState<string | null>(() => focusNodeId ?? graph.nodes[0]?.id ?? null)
  const [chooserOpen, setChooserOpen] = useState(false)
  const elements = useMemo(() => toElements(graph), [graph])
  const activeNode = graph.nodes.find(node => node.id === activeNodeId)
  const activeNodeIndex = Math.max(0, graph.nodes.findIndex(node => node.id === activeNodeId))

  useEffect(() => {
    onNodeClickRef.current = onNodeClick
  }, [onNodeClick])

  useEffect(() => {
    if (focusNodeId !== previousFocusNodeIdRef.current) {
      previousFocusNodeIdRef.current = focusNodeId
      if (focusNodeId && graph.nodes.some(node => node.id === focusNodeId)) {
        setActiveNodeId(focusNodeId)
      }
      return
    }
    if (!activeNodeId || !graph.nodes.some(node => node.id === activeNodeId)) {
      setActiveNodeId(graph.nodes[0]?.id ?? null)
    }
  }, [activeNodeId, focusNodeId, graph.nodes])

  useEffect(() => {
    ensureDagreRegistered()
    const container = containerRef.current
    if (!container) return undefined
    if (!canUseCytoscapeRenderer()) return undefined
    const graphTokens = getComputedStyle(container)
    const cy = cytoscape({
      container,
      elements,
      layout: {
        name: cytoscapeLayoutName(layout)
      },
      maxZoom: 2.5,
      minZoom: 0.2,
      style: [
        { selector: 'node', style: { 'background-color': cssToken(graphTokens, '--topology-node-process', '#c9a227'), 'border-color': cssToken(graphTokens, '--topology-node-bg', '#111827'), 'border-width': 2, color: cssToken(graphTokens, '--text-primary', '#f8fafc'), 'font-family': 'monospace', 'font-size': '10px', height: '34px', label: 'data(label)', 'overlay-opacity': 0, 'text-max-width': '96px', 'text-valign': 'bottom', 'text-wrap': 'ellipsis', width: '34px' } },
        { selector: 'node.focused', style: { 'background-color': cssToken(graphTokens, '--topology-node-focus-bg', '#c9a227'), height: '44px', width: '44px' } },
        { selector: 'node.kind-port', style: { 'background-color': cssToken(graphTokens, '--topology-node-port', '#22c55e'), 'border-color': cssToken(graphTokens, '--topology-node-bg', '#111827') } },
        { selector: 'node.kind-window', style: { 'background-color': cssToken(graphTokens, '--topology-node-window', '#38bdf8'), 'border-color': cssToken(graphTokens, '--topology-node-bg', '#111827') } },
        { selector: 'node.kind-project', style: { 'background-color': cssToken(graphTokens, '--topology-node-project', '#f59e0b'), 'border-color': cssToken(graphTokens, '--topology-node-bg', '#111827') } },
        { selector: 'node.kind-tag, node.kind-ai-task, node.kind-event', style: { 'background-color': cssToken(graphTokens, '--topology-node-ai', '#a78bfa'), 'border-color': cssToken(graphTokens, '--topology-node-bg', '#111827') } },
        { selector: 'edge', style: { 'curve-style': 'bezier', 'font-size': '8px', label: 'data(label)', 'line-color': cssToken(graphTokens, '--topology-edge-default', '#64748b'), 'target-arrow-color': cssToken(graphTokens, '--topology-edge-default', '#64748b'), 'target-arrow-shape': 'triangle', width: 1.4 } },
        { selector: 'edge.in-cycle', style: { 'line-color': cssToken(graphTokens, '--topology-edge-danger', '#ef4444'), 'target-arrow-color': cssToken(graphTokens, '--topology-edge-danger', '#ef4444'), width: 3 } }
      ]
    })
    cyRef.current = cy
    const renderer = (cy as Core & { renderer?: () => CytoscapeDomRenderer }).renderer?.()
    renderer?.resizeObserver?.disconnect()
    const releaseContainerResize = ownCytoscapeContainerResize(cy, container)
    const paletteObserver = new MutationObserver(() => {
      if (!cy.destroyed()) syncCytoscapeLabelColor(cy, container)
    })
    paletteObserver.observe(container.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette']
    })
    cy.on('tap', 'node', (event: EventObject) => {
      onNodeClickRef.current?.(event.target.id())
    })
    return () => {
      paletteObserver.disconnect()
      releaseContainerResize()
      const { canvases = [], bufferCanvases = [] } = renderer?.data ?? {}
      const ownedCanvases = [...canvases, ...bufferCanvases]
      cy.destroy()
      // Cytoscape detaches its canvas layers without resetting their backing sizes.
      for (const canvas of ownedCanvases) {
        canvas.width = 0
        canvas.height = 0
      }
      if (cyRef.current === cy) cyRef.current = null
    }
  }, [elements, layout])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.nodes().removeClass('focused')
    if (!focusNodeId) return
    const selected = cy.getElementById(focusNodeId)
    if (selected.length === 0) return
    selected.addClass('focused')
    if (reducedMotion) cy.fit(selected, 120)
    else cy.animate({ fit: { eles: selected, padding: 120 } }, { duration: 160 })
  }, [elements, focusNodeId, layout, reducedMotion])

  useImperativeHandle(ref, () => ({
    exportPng: () => exportCytoscapePng(cyRef.current, containerRef.current, fallbackExportPng)
  }), [fallbackExportPng])

  const selectNode = (nodeId: string | null): void => {
    if (!nodeId) return
    setActiveNodeId(nodeId)
    onNodeClickRef.current?.(nodeId)
  }

  const closeChooser = (): void => {
    setChooserOpen(false)
    queueMicrotask(() => chooserButtonRef.current?.focus({ preventScroll: true }))
  }

  const handleNavigatorKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      selectNode(nextNodeId(graph.nodes, activeNodeId, 1))
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      selectNode(nextNodeId(graph.nodes, activeNodeId, -1))
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      selectNode(graph.nodes[0]?.id ?? null)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      selectNode(graph.nodes.at(-1)?.id ?? null)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      selectNode(activeNodeId)
    }
  }

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={containerRef}
        aria-hidden="true"
        className={className ?? 'h-full min-h-[320px] w-full'}
        data-cytoscape-engine="cytoscape"
        data-edge-count={graph.edges.length}
        data-node-count={graph.nodes.length}
        data-testid={testId}
      />
      <div
        aria-label={t('dag.canvas.nodes', 'DAG canvas nodes')}
        className="absolute bottom-2 left-2 right-2 z-10 flex h-10 items-center gap-1 overflow-hidden border border-surface-800 bg-surface-950/90 p-1 radius-sm"
        role="group"
      >
        <button
          aria-label={t('dag.canvas.previousNode', 'Previous node')}
          className="btn-icon-sm flex-shrink-0"
          disabled={graph.nodes.length === 0}
          onClick={() => selectNode(nextNodeId(graph.nodes, activeNodeId, -1))}
          type="button"
        >
          <ChevronLeftIcon size={13} />
        </button>
        <button
          aria-label={activeNode
            ? t('dag.canvas.currentNode').replace('{{label}}', activeNode.label).replace('{{id}}', activeNode.id)
            : t('dag.canvas.empty')}
          className="status-badge min-w-0 flex-1 justify-between border-accent text-text-primary"
          disabled={!activeNode}
          onClick={() => selectNode(activeNodeId)}
          onKeyDown={handleNavigatorKeyDown}
          type="button"
        >
          <span className="truncate">{activeNode?.label ?? t('dag.canvas.empty')}</span>
          <span className="ml-2 flex-shrink-0 font-mono text-[9px] text-text-muted">
            {graph.nodes.length === 0 ? '0 / 0' : `${activeNodeIndex + 1} / ${graph.nodes.length}`}
          </span>
        </button>
        <button
          aria-label={t('dag.canvas.nextNode', 'Next node')}
          className="btn-icon-sm flex-shrink-0"
          disabled={graph.nodes.length === 0}
          onClick={() => selectNode(nextNodeId(graph.nodes, activeNodeId, 1))}
          type="button"
        >
          <ChevronRightIcon size={13} />
        </button>
        {chooserOpen ? (
          <select
            aria-label={t('dag.canvas.chooseNode', 'Choose node')}
            autoFocus
            className="input-sm max-w-[40%] flex-shrink-0 bg-surface-900"
            onBlur={() => setChooserOpen(false)}
            onChange={event => {
              selectNode(event.target.value)
              closeChooser()
            }}
            onKeyDown={event => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              event.stopPropagation()
              closeChooser()
            }}
            value={activeNodeId ?? ''}
          >
            {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.label} ({node.id})</option>)}
          </select>
        ) : (
          <button
            ref={chooserButtonRef}
            aria-label={t('dag.canvas.chooseNode', 'Choose node')}
            className="btn-icon-sm flex-shrink-0"
            disabled={graph.nodes.length === 0}
            onClick={() => setChooserOpen(true)}
            type="button"
          >
            <ListIcon size={13} />
          </button>
        )}
      </div>
      <div aria-live="polite" className="sr-only" data-testid={`${testId}-a11y-status`}>
        {nodeAnnouncement(activeNode, t('dag.canvas.currentNode'), t('dag.canvas.empty'))}
      </div>
    </div>
  )
})
