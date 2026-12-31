import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react'
import type { GraphSnapshot } from '@shared/schemas/r8-runtime'
import { DagCanvas, type DagCanvasGraph, type DagCanvasHandle } from '../dag-editor/DagCanvas'

export interface GraphCanvasPngExport {
  content: string
  encoding: 'base64'
  height: number
  mimeType: 'image/png'
  width: number
}

export interface GraphCanvasHandle {
  exportPng: () => Promise<GraphCanvasPngExport>
}

interface GraphCanvasProps {
  className?: string
  snapshot: GraphSnapshot | null
  focusNodeId?: string | null
  onNodeClick?: (node: GraphSnapshot['nodes'][number]) => void
}

function exportNodePosition(index: number, total: number): { x: number; y: number } {
  const radius = Math.max(90, Math.min(210, 70 + total * 8))
  const angle = total <= 1 ? 0 : (Math.PI * 2 * index) / total
  return {
    x: 480 + Math.cos(angle) * radius,
    y: 270 + Math.sin(angle) * radius
  }
}

function loadSvgImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('E_RUNTIME:png svg image decode failed'))
    image.src = url
  })
}

function readExportSize(root: HTMLDivElement): { width: number; height: number } {
  const rootRect = root.getBoundingClientRect()
  const width = Math.round(rootRect.width || 960)
  const height = Math.round(rootRect.height || 540)
  return {
    height: Math.max(1, height),
    width: Math.max(1, width)
  }
}

function svgElement<K extends keyof SVGElementTagNameMap>(
  name: K,
  attributes: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value))
  return element
}

async function exportSvgAsPng(root: HTMLDivElement | null, snapshot: GraphSnapshot | null): Promise<GraphCanvasPngExport> {
  if (!root || !snapshot) throw new Error('E_RUNTIME:png svg source unavailable')
  const { width, height } = readExportSize(root)
  const styles = getComputedStyle(root)
  const background = styles.getPropertyValue('--surface-950').trim() || '#050505'
  const positions = new Map(snapshot.nodes.map((node, index, list) => [node.id, exportNodePosition(index, list.length)]))
  const svg = svgElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' })
  svg.append(svgElement('rect', { width, height, fill: background }))
  for (const edge of snapshot.edges) {
    const source = positions.get(edge.source)
    const target = positions.get(edge.target)
    if (!source || !target) continue
    const colorToken = edge.kind === 'neural-relationship'
      ? '--topology-edge-neural'
      : edge.kind === 'flow'
        ? '--topology-edge-flow'
        : '--topology-edge-network'
    svg.append(svgElement('line', {
      stroke: styles.getPropertyValue(colorToken).trim() || '#64748b',
      'stroke-opacity': 0.7,
      'stroke-width': 2,
      x1: source.x,
      x2: target.x,
      y1: source.y,
      y2: target.y
    }))
  }
  for (const node of snapshot.nodes) {
    const position = positions.get(node.id) ?? { x: 480, y: 270 }
    const group = svgElement('g', {})
    group.append(svgElement('circle', {
      cx: position.x,
      cy: position.y,
      fill: styles.getPropertyValue('--topology-node-bg').trim() || '#111827',
      r: 18,
      stroke: styles.getPropertyValue('--topology-node-process').trim() || '#c9a227',
      'stroke-width': 2
    }))
    const text = svgElement('text', {
      fill: styles.getPropertyValue('--text-primary').trim() || '#f8fafc',
      'font-family': 'monospace',
      'font-size': 12,
      'text-anchor': 'middle',
      x: position.x,
      y: position.y + 34
    })
    text.textContent = node.label
    group.append(text)
    svg.append(group)
  }
  const serializedSvg = new XMLSerializer().serializeToString(svg)
  const blob = new Blob([serializedSvg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadSvgImage(url)
    const canvas = document.createElement('canvas')
    const pixelRatio = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
    canvas.width = Math.round(width * pixelRatio)
    canvas.height = Math.round(height * pixelRatio)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('E_RUNTIME:png canvas context unavailable')
    context.scale(pixelRatio, pixelRatio)
    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/png')
    const content = dataUrl.replace(/^data:image\/png;base64,/, '')
    if (!content || content === dataUrl) throw new Error('E_RUNTIME:png canvas encode failed')
    return { content, encoding: 'base64', height, mimeType: 'image/png', width }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function toDagCanvasGraph(snapshot: GraphSnapshot | null): DagCanvasGraph {
  return {
    nodes: snapshot?.nodes.map(node => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      meta: { ...node.meta, signalState: node.signals?.state ?? null },
      status: node.signals?.state
    })) ?? [],
    edges: snapshot?.edges.map(edge => ({
      id: edge.id,
      label: edge.type,
      source: edge.source,
      target: edge.target
    })) ?? []
  }
}

export const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas({ snapshot, focusNodeId, onNodeClick, className = 'min-h-[520px]' }, ref) {
  const rootRef = useRef<HTMLDivElement>(null)
  const dagCanvasRef = useRef<DagCanvasHandle | null>(null)
  const nodeLookup = useMemo(() => new Map(snapshot?.nodes.map(node => [node.id, node]) ?? []), [snapshot])
  const dagCanvasGraph = useMemo(() => toDagCanvasGraph(snapshot), [snapshot])

  useImperativeHandle(ref, () => ({
    exportPng: () => dagCanvasRef.current?.exportPng() ?? exportSvgAsPng(rootRef.current, snapshot)
  }), [snapshot])

  return (
    <div
      ref={rootRef}
      data-testid="graph-canvas"
      data-renderer-engine="cytoscape"
      data-renderer-export="cytoscape-png"
      data-as-of-ts={snapshot?.slice.asOfTs ?? 'current'}
      data-kind={snapshot?.slice.graphKind ?? 'pending'}
      data-node-count={snapshot?.nodes.length ?? 0}
      data-edge-count={snapshot?.edges.length ?? 0}
      data-expand-all={snapshot?.slice.expandAll ? 'true' : 'false'}
      data-theme-sync="topology-palette"
      className={`relative h-full overflow-hidden border border-surface-700 bg-surface-950 radius-md ${className}`}
    >
      <DagCanvas
        ref={dagCanvasRef}
        className="h-full min-h-0 w-full"
        fallbackExportPng={() => exportSvgAsPng(rootRef.current, snapshot)}
        focusNodeId={focusNodeId}
        graph={dagCanvasGraph}
        layout={snapshot?.slice.layout === 'circle' || snapshot?.slice.layout === 'preset' ? 'circle' : 'dagre'}
        onNodeClick={nodeId => {
          const sourceNode = nodeLookup.get(nodeId)
          if (sourceNode) onNodeClick?.(sourceNode)
        }}
        testId="graph-cytoscape-canvas"
      />
      <div className="sr-only" data-testid="graph-node-labels">
        {snapshot?.nodes.map(node => node.label).join(' ')}
      </div>
    </div>
  )
})
