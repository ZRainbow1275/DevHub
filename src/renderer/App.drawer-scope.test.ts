import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

it('scopes the one resident drawer host to business content, excluding fixed and persistent navigation', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8')
  expect(source.match(/<DrawerSystemHost>/g)).toHaveLength(1)
  const host = source.split('<DrawerSystemHost>')[1]?.split('</DrawerSystemHost>')[0] ?? ''
  expect(host).toContain('<MonitorPanel')
  expect(host).toContain('<ProjectDetailPanel')
  expect(host).not.toMatch(/<Sidebar|<PanelSplitter|<ProjectList|<StatusBar|viewToggleHeaderRef/)
  expect(host).toMatch(/data-presentation-resident=\{mainView !== 'monitor'\}/)
  expect(host).toMatch(/<MonitorPanel[^>]+active=\{mainView === 'monitor' && !detailProject\}/)
})

it('clips both fixed app shells without making chrome programmatically scrollable', async () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8')
  const shells = [...source.matchAll(/<div className="(h-screen [^"]+)"/g)].map(match => match[1])
  expect(shells).toHaveLength(2) // Initialization and ready branches share the same boundary.
  for (const classes of shells) {
    expect(classes.split(/\s+/).filter(token => token.startsWith('overflow-'))).toEqual(['overflow-clip'])
  }

  // happy-dom has no layout engine: assert the real utility, not fake scrollLeft geometry.
  const { css } = await postcss([tailwindcss({
    content: [{ raw: shells.join(' '), extension: 'html' }],
    corePlugins: ['overflow'],
  })]).process('@tailwind utilities;', { from: undefined })
  expect(css).toMatch(/\.overflow-clip\s*\{\s*overflow:\s*clip\s*;?\s*\}/)
  expect(source).toMatch(/<KeyboardNavGroup[^>]*className="[^"]*overflow-x-auto/)
})
