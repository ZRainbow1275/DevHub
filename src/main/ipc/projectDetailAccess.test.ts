import { describe, expect, it } from 'vitest'
import {
  MAX_PROJECT_DETAIL_BATCH,
  allSettledBounded,
  parseProjectUpdate,
  parseRegisteredProjectPathBatch,
  requireRegisteredProjectPath,
} from './projectDetailAccess'

const projects = [
  { path: 'D:\\Desktop\\CREATOR ONE\\devhub' },
  { path: 'D:\\Work\\example' }
]

describe('project detail path access', () => {
  it('accepts only normalized paths of registered projects', () => {
    expect(requireRegisteredProjectPath(projects, 'd:/desktop/creator one/devhub')).toBe(projects[0].path)
    expect(() => requireRegisteredProjectPath(projects, 'D:/Users/private')).toThrow('E_PROJECT_PATH_UNAUTHORIZED')
  })

  it('rejects mixed or oversized batches and deduplicates registered paths', () => {
    expect(parseRegisteredProjectPathBatch(projects, [projects[0].path, 'd:/desktop/creator one/devhub']))
      .toEqual([projects[0].path])
    expect(() => parseRegisteredProjectPathBatch(projects, [projects[0].path, 1]))
      .toThrow('E_PROJECT_DETAIL_BATCH_INVALID')
    expect(() => parseRegisteredProjectPathBatch(projects, Array(MAX_PROJECT_DETAIL_BATCH + 1).fill(projects[0].path)))
      .toThrow('E_PROJECT_DETAIL_BATCH_INVALID')
  })

  it('strictly validates and bounds mutable project fields', () => {
    expect(parseProjectUpdate({ name: ' DevHub ', tags: ['desktop', 'desktop'], group: undefined }))
      .toEqual({ name: 'DevHub', tags: ['desktop'], group: undefined })
    expect(() => parseProjectUpdate({ name: {} })).toThrow('E_PROJECT_UPDATE_INVALID')
    expect(() => parseProjectUpdate({ status: 'running' })).toThrow('E_PROJECT_UPDATE_INVALID')
    expect(() => parseProjectUpdate({ tags: Array(65).fill('tag') })).toThrow('E_PROJECT_UPDATE_INVALID')
  })

  it('keeps project detail fan-out within its concurrency ceiling', async () => {
    let active = 0
    let peak = 0
    const settled = await allSettledBounded(Array.from({ length: 20 }, (_, index) => index), 4, async (index) => {
      active += 1
      peak = Math.max(peak, active)
      await Promise.resolve()
      active -= 1
      if (index === 7) throw new Error('failed row')
      return index * 2
    })

    expect(peak).toBe(4)
    expect(settled[7]).toMatchObject({ status: 'rejected' })
    expect(settled[19]).toEqual({ status: 'fulfilled', value: 38 })
  })
})
