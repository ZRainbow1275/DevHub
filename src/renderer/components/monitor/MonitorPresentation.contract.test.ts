import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(name: string): string {
  return readFileSync(resolve(process.cwd(), 'src/renderer/components/monitor', name), 'utf8')
}

describe('monitor shared presentation contracts', () => {
  it.each(['ProcessView.tsx', 'PortView.tsx', 'WindowView.tsx'])(
    '%s renders the shared page header once',
    (name) => {
      expect(source(name).match(/<MonitorPageHeader\b/g)).toHaveLength(1)
    }
  )

  it('routes all selected details through the shared host without reviving inline surfaces', () => {
    const process = source('ProcessDetailDrawer.tsx')
    const port = source('PortView.tsx')
    const window = source('WindowView.tsx')

    expect(process).toContain('<RightSlideDetailHost')
    expect(port).toContain('<RightSlideDetailHost')
    expect(port).not.toContain('<PanelSplitter')
    expect(window).toContain('<RightSlideDetailHost')
    expect(window).not.toContain('<ResizableDetailSurface')
    expect(window).toContain('<SideDetailScaffold')
  })

  it('keeps module data and exact-operation owners in their existing views', () => {
    expect(source('ProcessDetailDrawer.tsx')).toContain('fetchDeepDetail(pid')
    expect(source('PortView.tsx')).toContain('resolveSelectedPort')
    expect(source('WindowView.tsx')).toContain('executeExactWindowOperation')
  })
})
