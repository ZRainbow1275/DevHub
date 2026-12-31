import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it('renders one keyed typed close dialog in both initialization and workspace branches', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8')
  const initialization = source.split('if (showInitScreen) {')[1]?.split('\n  return (')[0] ?? ''
  expect(initialization).toContain('{closeConfirmDialog}')
  expect(source.match(/<CloseConfirmDialog/g)).toHaveLength(1)
  expect(source).toMatch(/<CloseConfirmDialog\s+key="window-close-confirm"\s+isOpen=\{showCloseConfirm\}\s+request=\{closeRequest\}/)
  expect(source.match(/\{closeConfirmDialog\}/g)).toHaveLength(2)
})
