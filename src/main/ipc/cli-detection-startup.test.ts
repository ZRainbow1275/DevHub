import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

function startupCliCallback(service: unknown, warn: unknown): () => void {
  const source = readFileSync(resolve(process.cwd(), 'src/main/ipc/index.ts'), 'utf8')
  const callback = source.match(/setTimeout\(\(\) => \{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}, 1_500\)/)?.[1]
  if (!callback?.includes('Startup CLI detection failed:')) throw new Error('startup CLI callback not found')
  return new Function('r8RuntimeService', 'console', `return () => {${callback}}`)(service, { warn })
}

describe('startup CLI detection feature gate', () => {
  it.each([false, true])('checks the existing flag at delayed startup with enabled=%s', async enabled => {
    const service = { getFeatureFlag: vi.fn(() => enabled), detectTools: vi.fn(async () => undefined) }
    const warn = vi.fn()
    startupCliCallback(service, warn)()
    await Promise.resolve()

    expect(service.getFeatureFlag).toHaveBeenCalledWith('R8.C.cli.detect')
    expect(service.detectTools).toHaveBeenCalledTimes(enabled ? 1 : 0)
    if (enabled) expect(service.detectTools).toHaveBeenCalledWith({ force: false })
    expect(warn).not.toHaveBeenCalled()
  })
})
