import { describe, expect, it } from 'vitest'
import { projectScanCancelRequestSchema, projectScanStartRequestSchema } from './project-scan'

describe('project scan IPC schemas', () => {
  it('requires a root only for directory scans', () => {
    expect(projectScanStartRequestSchema.parse({ mode: 'directory', rootPath: 'D:\\Projects' }))
      .toEqual({ mode: 'directory', rootPath: 'D:\\Projects' })
    expect(() => projectScanStartRequestSchema.parse({ mode: 'directory' })).toThrow()
    expect(() => projectScanStartRequestSchema.parse({ mode: 'smart', rootPath: 'D:\\Projects' })).toThrow()
  })

  it('rejects unknown fields at the renderer trust boundary', () => {
    expect(() => projectScanStartRequestSchema.parse({ mode: 'smart', unrestricted: true })).toThrow()
  })

  it('accepts only UUID scan job identifiers for cancellation', () => {
    expect(projectScanCancelRequestSchema.parse({ jobId: '4c25191d-9c0e-4d91-b6f3-332748e72d48' }))
      .toEqual({ jobId: '4c25191d-9c0e-4d91-b6f3-332748e72d48' })
    expect(() => projectScanCancelRequestSchema.parse({ jobId: 'current-job' })).toThrow()
  })
})
