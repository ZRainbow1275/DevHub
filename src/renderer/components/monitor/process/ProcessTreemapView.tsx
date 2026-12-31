import { type KeyboardEvent, type MouseEvent, useMemo, useRef, useState } from 'react'
import type { ProcessInfo } from '@shared/types-extended'
import type { ProcessTag, TreemapLayout, TreemapNode } from '@shared/schemas/r8-runtime'
import { useContainerSize } from '../../../hooks/useContainerSize'
import { useProcessTreemap } from '../../../hooks/useProcessTreemap'
import { formatBytes } from '../../../utils/formatNumber'
import { processTagColorValue } from './ProcessTagBadge'
import { useT } from '../../../hooks/useT'
import i18n from '../../../i18n'

const SVG_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}
const TREEMAP_LABEL_LIMIT = 80

type Translate = ReturnType<typeof useT>['t']

interface TreemapGroupBounds {
  id: string
  x0: number
  y0: number
  x1: number
  y1: number
}

function escapeSvg(value: string): string {
  return value.replace(/[&<>"']/g, character => SVG_ESCAPE_MAP[character] ?? character)
}

function processFallbackForNode(node: TreemapNode): ProcessInfo {
  return {
    command: '',
    cpu: 0,
    memory: node.value,
    name: node.exe,
    pid: node.pid,
    startTime: 0,
    status: 'running',
    type: 'other'
  }
}

function formatTreemapMemory(valueMb: number): string {
  return formatBytes(valueMb)
}

function treemapGroupLabel(groupId: string, t: Translate): string {
  if (groupId.startsWith('parent:')) {
    return `${t('monitor.labels.parent', 'Parent')} · PID ${groupId.slice('parent:'.length)}`
  }
  if (groupId.startsWith('exe:')) return groupId.slice('exe:'.length)
  return groupId === 'ai-tool:true'
    ? t('monitor.labels.aiTool', 'AI tool')
    : t('monitor.process.groups.type.other', 'Other')
}

function treemapGroupMarkup(nodes: TreemapNode[], groupBy: TreemapLayout['groupBy'], t: Translate): string {
  if (groupBy === 'none') return ''
  const groups = new Map<string, TreemapGroupBounds>()
  for (const node of nodes) {
    if (!node.parent) continue
    const current = groups.get(node.parent)
    if (current) {
      current.x0 = Math.min(current.x0, node.x0)
      current.y0 = Math.min(current.y0, node.y0)
      current.x1 = Math.max(current.x1, node.x1)
      current.y1 = Math.max(current.y1, node.y1)
    } else {
      groups.set(node.parent, { id: node.parent, x0: node.x0, y0: node.y0, x1: node.x1, y1: node.y1 })
    }
  }

  return [...groups.values()].map(group => {
    const x = Math.max(1, group.x0 - 1)
    const y = Math.max(1, group.y0 - 17)
    const width = Math.max(0, group.x1 - x + 1)
    const height = Math.max(0, group.y1 - y + 1)
    if (width < 2 || height < 2) return ''
    const id = escapeSvg(group.id)
    const label = escapeSvg(treemapGroupLabel(group.id, t).slice(0, 48))
    const text = width >= 54
      ? `<text class="fill-text-muted text-[10px] font-semibold tracking-wide" x="${x + 5}" y="${y + 12}">${label}</text>`
      : ''
    return `<g aria-hidden="true" data-treemap-group="${id}" pointer-events="none"><rect fill="rgba(255,255,255,0.018)" height="${height}" rx="2" stroke="rgba(255,255,255,0.18)" stroke-dasharray="3 2" width="${width}" x="${x}" y="${y}"></rect>${text}</g>`
  }).join('')
}

function tileFill(node: TreemapNode, tag: ProcessTag | undefined, colorBy: TreemapLayout['colorBy']): string {
  const tagColor = tag ? processTagColorValue(tag.color) : undefined
  if (colorBy === 'tag' && tagColor) return `color-mix(in srgb, ${tagColor} 48%, transparent)`
  if (node.color?.startsWith('hsl(')) return node.color
  if (node.color === 'warning') return 'rgba(245, 158, 11, 0.45)'
  return 'rgba(56, 189, 248, 0.35)'
}

function treemapTileMarkup({
  colorBy,
  node,
  selected,
  showLabel,
  tag
}: {
  colorBy: TreemapLayout['colorBy']
  node: TreemapNode
  selected: boolean
  showLabel: boolean
  tag?: ProcessTag
}): string {
  const width = Math.max(0, node.x1 - node.x0)
  const height = Math.max(0, node.y1 - node.y0)
  if (width < 1 || height < 1) return ''

  const fill = escapeSvg(tileFill(node, tag, colorBy))
  const stroke = selected ? 'var(--color-accent)' : 'rgba(255,255,255,0.16)'
  const strokeWidth = selected ? 3 : 1
  const label = escapeSvg(node.exe)
  const subtitle = showLabel ? escapeSvg(tag ? `${tag.tag} · ${formatTreemapMemory(node.value)}` : formatTreemapMemory(node.value)) : ''
  const textMarkup = showLabel
    ? `<text class="fill-text-primary text-[11px] font-semibold" x="${node.x0 + 6}" y="${node.y0 + 16}">${label}</text><text class="fill-text-muted text-[10px]" x="${node.x0 + 6}" y="${node.y0 + 30}">${subtitle}</text>`
    : ''

  const pidLabel = escapeSvg(String(i18n.t('monitor.labels.pid', { defaultValue: 'PID {{pid}}', pid: node.pid })))
  return `<g aria-label="${label} ${pidLabel}" data-testid="treemap-tile-${node.pid}" data-treemap-pid="${node.pid}" role="button" tabindex="0"><rect fill="${fill}" height="${height}" stroke="${stroke}" stroke-width="${strokeWidth}" width="${width}" x="${node.x0}" y="${node.y0}"></rect>${textMarkup}</g>`
}

function canRenderTreemapLabel(node: TreemapNode): boolean {
  return node.x1 - node.x0 > 72 && node.y1 - node.y0 > 34
}

function pidFromTarget(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null
  const tileElement = target.closest('[data-treemap-pid]')
  if (!tileElement) return null
  const pid = Number(tileElement.getAttribute('data-treemap-pid'))
  return Number.isSafeInteger(pid) ? pid : null
}

export function ProcessTreemapView({
  processes,
  selectedPid,
  onSelectProcess,
  onShowDetail,
  getProcessTag
}: {
  processes: ProcessInfo[]
  selectedPid: number | null
  onSelectProcess: (pid: number | null) => void
  onShowDetail: (pid: number) => void
  getProcessTag?: (process: ProcessInfo) => ProcessTag | undefined
}) {
  const { t } = useT()
  const [groupBy, setGroupBy] = useState<TreemapLayout['groupBy']>('parent')
  const [colorBy, setColorBy] = useState<TreemapLayout['colorBy']>('exe')
  const containerRef = useRef<HTMLDivElement>(null)
  const size = useContainerSize(containerRef)
  const width = Math.max(320, size.width || 960)
  const height = Math.max(240, size.height || 540)
  const layout = useProcessTreemap(processes, width, height, groupBy, colorBy)
  const processByPid = useMemo(() => new Map(processes.map(process => [process.pid, process])), [processes])
  const tileMarkup = useMemo(() => {
    let renderedLabels = 0

    return layout.nodes.map(node => {
      const showLabel = renderedLabels < TREEMAP_LABEL_LIMIT && canRenderTreemapLabel(node)
      if (showLabel) renderedLabels += 1

      return treemapTileMarkup({
        colorBy,
        node,
        selected: selectedPid === node.pid,
        showLabel,
        tag: getProcessTag?.(processByPid.get(node.pid) ?? processFallbackForNode(node))
      })
    }).join('')
  }, [colorBy, getProcessTag, layout.nodes, processByPid, selectedPid])
  const groupMarkup = useMemo(() => treemapGroupMarkup(layout.nodes, groupBy, t), [groupBy, layout.nodes, t])
  const activateTile = (pid: number) => {
    onSelectProcess(pid)
    onShowDetail(pid)
  }
  const onTreemapClick = (event: MouseEvent<SVGSVGElement>) => {
    const pid = pidFromTarget(event.target)
    if (pid !== null) activateTile(pid)
  }
  const onTreemapKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const pid = pidFromTarget(event.target)
    if (pid === null) return
    event.preventDefault()
    activateTile(pid)
  }

  return (
    <div className="flex h-full flex-col overflow-hidden" ref={containerRef} data-testid="process-treemap">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-surface-700 bg-surface-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-3 text-xs text-text-muted">
          <strong className="border-l-2 border-accent pl-2 text-text-primary">
            {t('settings.process.views.treemap', 'Treemap')}
          </strong>
          <span className="font-mono">RSS {formatTreemapMemory(layout.totalRss)}</span>
          <span className="whitespace-nowrap">
            {layout.nodes.length}/{processes.length} {t('monitor.tab.process', 'Process')}{layout.truncated ? ` · ${t('monitor.process.treemap.topLimit', 'Top 500')}` : ''}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-text-muted">
            <span>{t('settings.process.layout.groupBy', 'Group by')}</span>
            <select
              aria-label={t('settings.process.layout.groupBy', 'Group by')}
              className="border border-surface-700 bg-surface-800 px-2 py-1 text-text-secondary"
              data-testid="treemap-group-by"
              value={groupBy}
              onChange={event => setGroupBy(event.target.value as TreemapLayout['groupBy'])}
            >
              <option value="parent">{t('monitor.labels.parent', 'Parent')}</option>
              <option value="exe">{t('monitor.labels.executable', 'EXE')}</option>
              <option value="ai-tool">{t('monitor.labels.aiTool', 'AI tool')}</option>
              <option value="none">{t('settings.process.groups.none', 'No grouping')}</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-text-muted">
            <span>{t('monitor.process.treemap.colorBy', 'Color by')}</span>
            <select
              aria-label={t('monitor.process.treemap.colorBy', 'Color by')}
              className="border border-surface-700 bg-surface-800 px-2 py-1 text-text-secondary"
              data-testid="treemap-color-by"
              value={colorBy}
              onChange={event => setColorBy(event.target.value as TreemapLayout['colorBy'])}
            >
              <option value="exe">{t('monitor.labels.executable', 'EXE')}</option>
              <option value="rss">RSS</option>
              <option value="cpu">{t('settings.process.sort.cpu', 'CPU')}</option>
              <option value="ai-tool">{t('monitor.labels.aiTool', 'AI tool')}</option>
              <option value="tag">{t('settings.process.columns.tag', 'Tag')}</option>
            </select>
          </label>
        </div>
      </div>
      <svg
        className="min-h-0 w-full flex-1 bg-surface-950"
        height={height}
        onClick={onTreemapClick}
        onKeyDown={onTreemapKeyDown}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
      >
        <g dangerouslySetInnerHTML={{ __html: groupMarkup }} />
        <g dangerouslySetInnerHTML={{ __html: tileMarkup }} />
      </svg>
    </div>
  )
}
