import { describe, expect, it } from 'vitest'
import type { ProcessInfo } from '@shared/types-extended'
import { buildProcessTree, computeTreemapLayout, PROCESS_TREE_LIMITS } from './treemapLayout'

function processRow(overrides: Partial<ProcessInfo> & { ppid?: number; rss?: number } = {}): ProcessInfo & { ppid?: number; rss?: number } {
  return {
    pid: overrides.pid ?? 1,
    name: overrides.name ?? 'node.exe',
    command: overrides.command ?? 'node server.js',
    cpu: overrides.cpu ?? 1,
    memory: overrides.memory ?? 100,
    status: overrides.status ?? 'running',
    startTime: overrides.startTime ?? 1,
    type: overrides.type ?? 'other',
    ...overrides
  }
}

describe('R8.B process treemap layout', () => {
  it('builds a parent-child tree without synthetic process rows', () => {
    const tree = buildProcessTree([
      processRow({ pid: 10, ppid: 0, name: 'root.exe' }),
      processRow({ pid: 11, ppid: 10, name: 'child.exe' })
    ])

    expect(tree.children[0]).toMatchObject({ pid: 10, exe: 'root.exe' })
    expect(tree.children[0].children[0]).toMatchObject({ pid: 11, exe: 'child.exe', depth: 2 })
  })

  it('keeps orphaned, self-parented and cyclic process components reachable exactly once', () => {
    const tree = buildProcessTree([
      processRow({ pid: 10, ppid: 999, name: 'orphan.exe' }),
      processRow({ pid: 20, ppid: 20, name: 'self.exe' }),
      processRow({ pid: 30, ppid: 31, name: 'cycle-a.exe' }),
      processRow({ pid: 31, ppid: 30, name: 'cycle-b.exe' })
    ], undefined, PROCESS_TREE_LIMITS.MAX_DEPTH)
    const pids: number[] = []
    const visit = (node: typeof tree) => {
      if (node.pid !== 0) pids.push(node.pid)
      node.children.forEach(visit)
    }

    visit(tree)

    expect(pids.sort((left, right) => left - right)).toEqual([10, 20, 30, 31])
    expect(new Set(pids).size).toBe(pids.length)
  })

  it('keeps treemap tile area proportional to RSS within five percent', () => {
    const layout = computeTreemapLayout([
      processRow({ pid: 1, name: 'a.exe', memory: 1000 }),
      processRow({ pid: 2, name: 'b.exe', memory: 500 })
    ], 1500, 100, 'none', 'rss')
    const area = (pid: number) => {
      const node = layout.nodes.find(item => item.pid === pid)
      if (!node) throw new Error(`missing node ${pid}`)
      return (node.x1 - node.x0) * (node.y1 - node.y0)
    }
    const ratio = area(1) / area(2)

    expect(Math.abs(ratio - 2)).toBeLessThanOrEqual(0.05 * 2)
  })

  it('builds real group hierarchy instead of only annotating a flat layout', () => {
    const rows = [
      processRow({ pid: 11, ppid: 10, name: 'alpha.exe', memory: 900 }),
      processRow({ pid: 12, ppid: 10, name: 'beta.exe', memory: 700 }),
      processRow({ pid: 21, ppid: 20, name: 'gamma.exe', memory: 500 }),
      processRow({ pid: 22, ppid: 20, name: 'delta.exe', memory: 300 })
    ]
    const flat = computeTreemapLayout(rows, 900, 500, 'none', 'rss')
    const grouped = computeTreemapLayout(rows, 900, 500, 'parent', 'rss')

    expect(flat.nodes.every(node => node.depth === 1 && node.parent === undefined)).toBe(true)
    expect(grouped.nodes.every(node => node.depth === 2)).toBe(true)
    expect(new Set(grouped.nodes.map(node => node.parent))).toEqual(new Set(['parent:10', 'parent:20']))
    expect(grouped.nodes.some(node => {
      const flatNode = flat.nodes.find(candidate => candidate.pid === node.pid)
      return flatNode && (flatNode.x0 !== node.x0 || flatNode.y0 !== node.y0)
    })).toBe(true)
  })

  it('degrades gracefully when a treemap leaf has no backing process row (skips it, no throw)', () => {
    // source: 0602 P7B-2 — a persisted 'treemap' view-mode can reference a PID whose process row is gone
    // (process since exited / empty or partial scan). The rowless leaf must be SKIPPED, never throw
    // E_INVALID_STATE into ProcessView's ErrorBoundary. With zero rows the synthetic root is itself the only
    // leaf and carries no row, exercising the exact missing-row branch.
    expect(() => computeTreemapLayout([], 800, 600, 'parent', 'rss')).not.toThrow()
    const empty = computeTreemapLayout([], 800, 600, 'parent', 'rss')
    expect(empty.nodes).toHaveLength(0)
    expect(empty.totalRss).toBe(0)

    // A partial set (one valid row alongside a zero-RSS row that is filtered out) must still produce the
    // valid leaf without throwing, proving present rows lay out correctly when others are absent.
    expect(() => computeTreemapLayout([
      processRow({ pid: 5, name: 'present.exe', memory: 400 }),
      processRow({ pid: 6, name: 'gone.exe', memory: 0 })
    ], 800, 600, 'parent', 'rss')).not.toThrow()
    const partial = computeTreemapLayout([
      processRow({ pid: 5, name: 'present.exe', memory: 400 }),
      processRow({ pid: 6, name: 'gone.exe', memory: 0 })
    ], 800, 600, 'parent', 'rss')
    expect(partial.nodes).toHaveLength(1)
    expect(partial.nodes[0]).toMatchObject({ pid: 5, exe: 'present.exe' })
  })

  it('uses d3 treemap for top-500 truncation within the render budget', () => {
    const rows = Array.from({ length: 620 }, (_, index) => processRow({
      memory: 10_000 - index,
      name: `process-${index}.exe`,
      pid: 10_000 + index
    }))
    const samples: number[] = []
    let layout = computeTreemapLayout(rows, 1280, 720, 'parent', 'rss')

    for (let sampleIndex = 0; sampleIndex < 12; sampleIndex += 1) {
      const startedAt = performance.now()
      layout = computeTreemapLayout(rows, 1280, 720, 'parent', 'rss')
      samples.push(performance.now() - startedAt)
    }

    const sortedSamples = [...samples].sort((left, right) => left - right)
    const p95 = sortedSamples[Math.floor(sortedSamples.length * 0.95)] ?? sortedSamples[sortedSamples.length - 1]

    expect(layout.truncated).toBe(true)
    expect(layout.nodes).toHaveLength(500)
    expect(layout.nodes.every(node => node.x0 >= 0 && node.y0 >= 0 && node.x1 <= 1280 && node.y1 <= 720)).toBe(true)
    expect(p95).toBeLessThan(200)
  })
})
