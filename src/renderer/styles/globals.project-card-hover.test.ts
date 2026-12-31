import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it('lifts project cards without changing virtual row geometry', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/renderer/styles/globals.css'), 'utf8')

  expect(css).toMatch(/\.project-list-virtual-row:hover\s*\{[^}]*z-index:\s*2;/s)
  expect(css).toMatch(/\.project-list-row:hover\s*\{[^}]*overflow:\s*visible;/s)
  expect(css).toMatch(/\.project-list-row \.project-card\.monitor-card:hover\s*\{[^}]*transform:\s*translateY\(-4px\) scale\(1\.015\);/s)
})
