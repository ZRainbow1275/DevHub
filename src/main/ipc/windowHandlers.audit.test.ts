import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const source = readFileSync(resolve(process.cwd(), 'src/main/ipc/windowHandlers.ts'), 'utf8')

const REQUIRED_WINDOW_AUDIT_ACTIONS = [
  'window:execute-exact',
  'window:create-group',
  'window:remove-group',
  'window:rename-group',
  'window:save-layout',
  'window:remove-layout',
  'window:save-snapshot',
  'window:update-snapshot',
  'window:delete-snapshot',
  'window:layout-save',
  'window:add-to-group',
  'window:thumbnails-batch',
  'window:thumbnail-refresh',
  'window:set-alias'
]

describe('window handler audit coverage', () => {
  it('imports the main security audit logger', () => {
    expect(source).toContain("import { auditLogger } from '../services/AuditLogger'")
  })

  it.each(REQUIRED_WINDOW_AUDIT_ACTIONS)('keeps %s wired to AuditLogger', action => {
    const auditCallPattern = new RegExp(`audit(?:Logger\\.log|ServiceResult|ApplyLayoutResult|BooleanResult|NullableResult)\\('${escapeRegExp(action)}'`)
    expect(source).toMatch(auditCallPattern)
  })

  it('keeps exact dispatch audit action-bound without persisting text payloads', () => {
    expect(source).toContain('operation: request.operation')
    expect(source).toContain('confirmedBy: request.confirmedBy')
    expect(source).toContain('target: request.target')
    expect(source).toContain('result: { success: result.success, data: result.data ?? null }')
    expect(source).not.toContain('text: request.text')
  })
})

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
