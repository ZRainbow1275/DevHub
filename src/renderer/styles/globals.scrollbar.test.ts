import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('global scroll ownership', () => {
  it('keeps scrollbars visible for monitor, drawer, settings, and popout content', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')

    expect(css).toMatch(/::-webkit-scrollbar\s*\{[^}]*width:\s*10px;[^}]*height:\s*10px;/s)
    expect(css).toMatch(/\*\s*\{[^}]*scrollbar-width:\s*thin;/s)
    expect(css).not.toMatch(/scrollbar-width:\s*none/)
    expect(css).not.toMatch(/::-webkit-scrollbar\s*\{[^}]*width:\s*0;/s)
  })

  it('moves monitor actions onto their own reachable row at high zoom widths', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')

    expect(css).toMatch(/@container monitor-header \(width < 560px\)[\s\S]*?\.monitor-panel-header-actions\s*\{[^}]*grid-row:\s*2;[^}]*overflow-x:\s*auto;/)
    expect(css).toMatch(/@container monitor-header \(width < 560px\)[\s\S]*?\.monitor-panel-header-tabs\s*\{[^}]*grid-row:\s*3;/)
  })

  it('keeps terminal actions reachable without horizontal overflow in a narrow drawer', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')

    expect(css).toMatch(/\.terminal-drawer-container\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*terminal-drawer;/s)
    expect(css).toMatch(/@container terminal-drawer \(width < 420px\)[\s\S]*?\.terminal-drawer-primary-action\s*\{[^}]*display:\s*none;/)
  })

  it('compacts decorative port detail chrome before the primary risk badge clips', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')

    expect(css).toMatch(/\.port-detail-responsive\s*\{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*port-detail;/s)
    expect(css).toMatch(/@container port-detail \(width < 400px\)[\s\S]*?\.port-detail-header-decorative-icon,[\s\S]*?\.port-detail-header-back-label\s*\{[^}]*display:\s*none;/)
  })
})
