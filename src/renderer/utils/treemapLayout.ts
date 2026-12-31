import type { ProcessInfo } from '@shared/types-extended'
import { hierarchy, treemap, treemapBinary, type HierarchyRectangularNode } from 'd3-hierarchy'
import {
  processTreeNodeSchema,
  treemapLayoutSchema,
  type ProcessTreeNode,
  type TreemapLayout,
  type TreemapNode
} from '@shared/schemas/r8-runtime'

export const PROCESS_TREE_LIMITS = {
  DEFAULT_DEPTH: 3,
  MAX_DEPTH: 16,
  TREEMAP_MAX_NODES: 500,
  TREE_VIRTUAL_THRESHOLD: 100,
  RSS_AREA_TOLERANCE: 0.05
} as const

type ProcessRecord = ProcessInfo & {
  ppid?: number
  parentPid?: number
  exe?: string
  commandLine?: string
  rss?: number
  memoryRSS?: number
  isAiTool?: boolean
}

interface TreemapDatum {
  id: string
  row?: ProcessRecord
  value: number
  children?: TreemapDatum[]
}

function treemapGroupId(row: ProcessRecord, groupBy: TreemapLayout['groupBy']): string | undefined {
  if (groupBy === 'none') return undefined
  if (groupBy === 'parent') return `parent:${parentPidOf(row)}`
  if (groupBy === 'exe') return `exe:${exeOf(row)}`
  return `ai-tool:${row.type === 'ai-tool' || row.isAiTool ? 'true' : 'false'}`
}

function treemapRoot(rows: ProcessRecord[], groupBy: TreemapLayout['groupBy']): TreemapDatum {
  const leaves = rows.map(row => ({
    id: String(row.pid),
    row,
    value: rssOf(row)
  }))
  if (groupBy === 'none') return { children: leaves, id: 'root', value: 0 }

  const groups = new Map<string, TreemapDatum[]>()
  for (const leaf of leaves) {
    const groupId = treemapGroupId(leaf.row!, groupBy)
    if (!groupId) continue
    const children = groups.get(groupId)
    if (children) children.push(leaf)
    else groups.set(groupId, [leaf])
  }

  return {
    children: [...groups.entries()].map(([id, children]) => ({ id, children, value: 0 })),
    id: 'root',
    value: 0
  }
}

function parentPidOf(processInfo: ProcessRecord): number {
  return Number(processInfo.ppid ?? processInfo.parentPid ?? 0)
}

function rssOf(processInfo: ProcessRecord): number {
  return Math.max(0, Math.round(Number(processInfo.rss ?? processInfo.memoryRSS ?? processInfo.memory ?? 0)))
}

function exeOf(processInfo: ProcessRecord): string {
  return processInfo.exe ?? processInfo.name ?? `pid-${processInfo.pid}`
}

export function buildProcessTree(processes: ProcessInfo[], rootPid?: number, maxDepth: number = PROCESS_TREE_LIMITS.DEFAULT_DEPTH): ProcessTreeNode {
  const rows = Array.from(new Map((processes as ProcessRecord[]).map(row => [row.pid, row])).values())
  const byPid = new Map(rows.map(row => [row.pid, row]))
  const childMap = new Map<number, ProcessRecord[]>()
  for (const row of rows) {
    const parentPid = parentPidOf(row)
    if (!childMap.has(parentPid)) childMap.set(parentPid, [])
    childMap.get(parentPid)?.push(row)
  }
  const hasExplicitRoot = rootPid !== undefined && rootPid !== 0
  const explicitRoot = hasExplicitRoot ? byPid.get(rootPid) : undefined
  if (hasExplicitRoot && !explicitRoot) throw new Error('E_NOT_FOUND:process-root')
  const boundedDepth = Math.max(1, Math.min(PROCESS_TREE_LIMITS.MAX_DEPTH, maxDepth))
  const emitted = new Set<number>()
  const build = (row: ProcessRecord, depth: number, ancestors: Set<number>): ProcessTreeNode | null => {
    const pid = row.pid
    if (emitted.has(pid) || ancestors.has(pid) || depth > boundedDepth) return null
    emitted.add(pid)
    const nextAncestors = new Set(ancestors).add(pid)
    const children = depth >= boundedDepth
      ? []
      : (childMap.get(pid) ?? []).flatMap(child => {
          const node = build(child, depth + 1, nextAncestors)
          return node ? [node] : []
        })
    return processTreeNodeSchema.parse({
      pid,
      ppid: parentPidOf(row),
      exe: exeOf(row),
      cmdline: row.commandLine ?? row.command,
      rss: rssOf(row),
      cpu: row.cpu,
      children,
      expanded: depth < PROCESS_TREE_LIMITS.DEFAULT_DEPTH,
      depth,
      isAiTool: row.type === 'ai-tool' || Boolean(row.isAiTool)
    })
  }

  if (explicitRoot) {
    const tree = build(explicitRoot, 0, new Set())
    if (!tree) throw new Error('E_INVALID_STATE:process-root-cycle')
    return tree
  }

  const rootRows: ProcessRecord[] = []
  const rootPids = new Set<number>()
  const addRoot = (row: ProcessRecord) => {
    if (rootPids.has(row.pid)) return
    rootPids.add(row.pid)
    rootRows.push(row)
  }
  for (const row of rows) {
    const parentPid = parentPidOf(row)
    if (!Number.isFinite(parentPid) || parentPid <= 0 || parentPid === row.pid || !byPid.has(parentPid)) addRoot(row)
  }

  // A closed parent cycle has no natural root. Promote one member so the component remains reachable.
  const resolved = new Set(rootPids)
  for (const row of rows) {
    if (resolved.has(row.pid)) continue
    const chain: ProcessRecord[] = []
    const chainIndex = new Map<number, number>()
    let cursor: ProcessRecord | undefined = row
    while (cursor && !resolved.has(cursor.pid) && !rootPids.has(cursor.pid)) {
      const repeatedAt = chainIndex.get(cursor.pid)
      if (repeatedAt !== undefined) {
        addRoot(chain[repeatedAt] ?? cursor)
        break
      }
      chainIndex.set(cursor.pid, chain.length)
      chain.push(cursor)
      cursor = byPid.get(parentPidOf(cursor))
    }
    for (const item of chain) resolved.add(item.pid)
  }

  const children = rootRows.flatMap(row => {
    const node = build(row, 1, new Set())
    return node ? [node] : []
  })
  return processTreeNodeSchema.parse({
    pid: 0,
    ppid: -1,
    exe: 'root',
    cmdline: '',
    rss: rows.reduce((sum, row) => sum + rssOf(row), 0),
    cpu: rows.reduce((sum, row) => sum + row.cpu, 0),
    children,
    expanded: true,
    depth: 0,
    isAiTool: false
  })
}

function colorFor(row: ProcessRecord, colorBy: TreemapLayout['colorBy']): string {
  if (colorBy === 'ai-tool' && (row.type === 'ai-tool' || row.isAiTool)) return 'warning'
  if (colorBy === 'ai-tool') return 'info'
  if (colorBy === 'cpu') {
    const intensity = Math.max(0, Math.min(100, row.cpu))
    return `hsl(${42 - intensity * 0.34} 78% ${44 + intensity * 0.08}%)`
  }
  return `hsl(${Math.abs(exeOf(row).split('').reduce((sum, char) => sum + char.charCodeAt(0), 0)) % 360} 62% 45%)`
}

export function computeTreemapLayout(
  processes: ProcessInfo[],
  width: number,
  height: number,
  groupBy: TreemapLayout['groupBy'] = 'parent',
  colorBy: TreemapLayout['colorBy'] = 'exe'
): TreemapLayout {
  const rows = (processes as ProcessRecord[])
    .filter(row => rssOf(row) > 0)
    .sort((left, right) => rssOf(right) - rssOf(left))
  const visibleRows = rows.slice(0, PROCESS_TREE_LIMITS.TREEMAP_MAX_NODES)
  const totalRss = visibleRows.reduce((sum, row) => sum + rssOf(row), 0)
  const maxRss = visibleRows[0] ? rssOf(visibleRows[0]) : 0
  const root = hierarchy<TreemapDatum>(treemapRoot(visibleRows, groupBy)).sum(datum => datum.row ? datum.value : 0)
    .sort((left, right) => (right.value ?? 0) - (left.value ?? 0))

  const layout = treemap<TreemapDatum>()
    .tile(treemapBinary)
    .size([width, height])
    .round(false)
  if (groupBy !== 'none') {
    layout
      .paddingOuter(2)
      .paddingInner(3)
      .paddingTop(node => node.depth === 1 ? 18 : 0)
  }
  const laidOutRoot = layout(root) as HierarchyRectangularNode<TreemapDatum>

  // source: 0602 P7B-2 e2e — a treemap leaf can reference a PID whose process row is gone (e.g. a persisted
  // 'treemap' view-mode pointing at a since-exited process). Degrade gracefully: SKIP the rowless leaf
  // instead of throwing E_INVALID_STATE (which tripped ProcessView's ErrorBoundary). Present rows still
  // lay out unchanged. flatMap drops the empty array for missing-row leaves.
  const nodes: TreemapNode[] = laidOutRoot.leaves().flatMap((leaf): TreemapNode[] => {
    const row = leaf.data.row
    if (!row) return []
    return [{
      id: String(row.pid),
      pid: row.pid,
      exe: exeOf(row),
      value: rssOf(row),
      x0: leaf.x0,
      y0: leaf.y0,
      x1: leaf.x1,
      y1: leaf.y1,
      depth: leaf.depth,
      parent: treemapGroupId(row, groupBy),
      color: colorBy === 'rss'
        ? `hsl(${205 - (maxRss > 0 ? rssOf(row) / maxRss : 0) * 155} 72% 46%)`
        : colorFor(row, colorBy)
    }]
  })
  return treemapLayoutSchema.parse({ nodes, totalRss, width, height, groupBy, colorBy, truncated: rows.length > visibleRows.length })
}
