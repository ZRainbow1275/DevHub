import { describe, expect, it } from 'vitest'
import { parseCLI } from 'vitest/node'
import { mergeConfig } from 'vite'
import config from '../../vitest.config'

describe('bounded ordinary Vitest defaults', () => {
  it('uses one worker and no file parallelism without CLI overrides', () => {
    expect(config.test?.maxWorkers).toBe(1)
    expect(config.test?.fileParallelism).toBe(false)
  })

  it('keeps explicit worker and file-parallelism overrides meaningful', () => {
    const { options } = parseCLI(['vitest', 'run', '--fileParallelism', '--maxWorkers=4'])
    const overridden = mergeConfig(config.test ?? {}, options)
    expect(overridden.maxWorkers).toBe(4)
    expect(overridden.fileParallelism).toBe(true)
  })

  it('runs under the existing Electron-in-Node ABI wrapper', () => {
    expect(process.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(process.versions.electron).toBeTruthy()
  })
})
