import { readFileSync } from 'node:fs'
import { parse, type Rule } from 'postcss'
import { expect, it } from 'vitest'

it('animates only the three theme surfaces and only when reduced motion is off', () => {
  const css = parse(readFileSync('src/renderer/styles/tokens/animations.css', 'utf8'))
  const rules: Rule[] = []
  css.walkRules(/\[data-theme-transitioning\]/, (rule) => { rules.push(rule) })

  expect(rules).toHaveLength(1)
  const [rule] = rules
  expect(rule.parent).toMatchObject({ type: 'atrule', name: 'media', params: '(prefers-reduced-motion: no-preference)' })
  expect(rule.selector.replace(/\s+/g, ' ')).toBe(
    '[data-theme-transitioning]:not([data-motion-level="reduced"]):not([data-motion-reduced="true"]):not([data-a11y-reduced-motion="true"]) :is(body, .responsive-app-shell, [aria-labelledby="settings-dialog-title"])',
  )
  expect(rule.nodes).toHaveLength(1)
  expect(rule.nodes[0]).toMatchObject({ type: 'decl', prop: 'transition' })
  rule.walkDecls('transition', ({ important, value }) => {
    expect(important).toBeFalsy()
    expect(value.split(',').map((part) => part.trim())).toEqual(
      ['background-color', 'color', 'border-color'].map((property) => `${property} var(--duration-theme) var(--ease-in-out)`),
    )
  })
})
