import Store from 'electron-store'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sanitizeLegacyPopoutPositionStore } from './PopoutPositionStore'

function makeStore(cwd: string) {
  return new Store<{ positions: Record<string, unknown> }>({
    name: 'popout-positions-test',
    cwd,
    defaults: { positions: {} },
  })
}

describe('sanitizeLegacyPopoutPositionStore', () => {
  it('clears every obsolete local-float geometry record, including the old default migration', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'devhub-popout-position-'))
    const raw = makeStore(cwd)
    raw.set('positions', {
      default: { x: 12, y: 24, w: 420, h: 340, updatedAt: 1 },
      'port:3000': { x: 'bad', y: 360 },
      'port:4000': { x: 44, y: 55, w: 320, h: 240, updatedAt: 1 }
    })

    sanitizeLegacyPopoutPositionStore(raw)

    expect(raw.get('positions')).toEqual({})
    expect(JSON.stringify(raw.get('positions'))).not.toMatch(/default|port:|3000|4000/)

    const reopened = makeStore(cwd)
    sanitizeLegacyPopoutPositionStore(reopened)
    expect(reopened.get('positions')).toEqual({})

    reopened.set('positions', [] as unknown as Record<string, unknown>)
    sanitizeLegacyPopoutPositionStore(reopened)
    expect(reopened.get('positions')).toEqual({})
  })
})
