import * as path from 'path'
import { z } from 'zod'
import type { Project } from '@shared/types'

export const MAX_PROJECT_DETAIL_BATCH = 64

export async function allSettledBounded<T, R>(
  values: readonly T[],
  concurrency: number,
  run: (value: T) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(values.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(values.length, Math.max(1, Math.floor(concurrency))) }, async () => {
    while (cursor < values.length) {
      const index = cursor++
      try {
        results[index] = { status: 'fulfilled', value: await run(values[index]) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

function inputError(code: 'E_PROJECT_PATH_UNAUTHORIZED' | 'E_PROJECT_DETAIL_BATCH_INVALID' | 'E_PROJECT_UPDATE_INVALID'): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

const safeText = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'))
const projectUpdateSchema = z.object({
  name: safeText(200).optional(),
  tags: z.array(safeText(64)).max(64).transform(tags => [...new Set(tags)]).optional(),
  group: safeText(64).optional(),
  defaultScript: safeText(128).optional(),
}).strict().refine(value => Object.keys(value).length > 0)

function projectPathKey(value: string): string {
  const windowsPath = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value)
  const resolved = windowsPath ? path.win32.resolve(value) : path.resolve(value)
  return windowsPath || process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function requireRegisteredProjectPath(
  projects: readonly Pick<Project, 'path'>[],
  value: unknown
): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 || value.includes('\0')) {
    throw inputError('E_PROJECT_PATH_UNAUTHORIZED')
  }
  const key = projectPathKey(value)
  const project = projects.find((candidate) => projectPathKey(candidate.path) === key)
  if (!project) throw inputError('E_PROJECT_PATH_UNAUTHORIZED')
  return project.path
}

export function parseRegisteredProjectPathBatch(
  projects: readonly Pick<Project, 'path'>[],
  value: unknown
): string[] {
  if (!Array.isArray(value) || value.length > MAX_PROJECT_DETAIL_BATCH || value.some((entry) => typeof entry !== 'string')) {
    throw inputError('E_PROJECT_DETAIL_BATCH_INVALID')
  }
  return Array.from(new Set(value.map((entry) => requireRegisteredProjectPath(projects, entry))))
}

export function parseProjectUpdate(value: unknown): Pick<Partial<Project>, 'name' | 'tags' | 'group' | 'defaultScript'> {
  const parsed = projectUpdateSchema.safeParse(value)
  if (!parsed.success) throw inputError('E_PROJECT_UPDATE_INVALID')
  return parsed.data
}
