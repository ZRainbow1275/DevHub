import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyAccessControl, captureAccessControl, parseAccessControl, privateDirectory, verifyAccessControl, type AccessControlSnapshot } from './accessControl'

let root: string
let base: AccessControlSnapshot
let large: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-acl-capacity-'))
  await privateDirectory(root)
  await fs.writeFile(path.join(root, 'first.txt'), 'owned fixture only')
  await fs.writeFile(path.join(root, 'second.txt'), 'owned fixture only')
  const captured = await captureAccessControl(path.join(root, 'first.txt'), 'file')
  if (!captured) throw new Error('Native Windows ACL fixture required')
  base = captured
  const sddl = base.entries[0].sddl
  const owner = /^O:(.*?)G:/.exec(sddl)?.[1]
  if (!owner || !sddl.includes('D:')) throw new Error('Complete owner/group/DACL fixture required')
  large = `${sddl.slice(0, sddl.indexOf('D:'))}D:P(A;;FA;;;${owner})${Array.from({ length: 500 }, (_, i) => `(A;;FR;;;S-1-5-21-1111111111-2222222222-3333333333-${1000 + i})`).join('')}`
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

describe('bounded complete native owner/group/DACL snapshots', () => {
  it('accepts a valid Windows descriptor beyond the old 16KiB text cap without truncation', () => {
    expect(large.length).toBeGreaterThan(16384)
    const snapshot = parseAccessControl({ entries: [{ relative: '', directory: false, sddl: large }] })
    expect(snapshot.entries[0].sddl).toBe(large)
  })
  it('captures and reapplies a full large valid native ACL on owned files', async () => {
    await applyAccessControl(path.join(root, 'first.txt'), { entries: [{ relative: '', directory: false, sddl: large }] })
    const captured = await captureAccessControl(path.join(root, 'first.txt'), 'file')
    if (!captured) throw new Error('Missing native capture')
    expect(captured.entries[0].sddl.length).toBeGreaterThan(16384)
    await applyAccessControl(path.join(root, 'second.txt'), captured)
    expect(await verifyAccessControl(path.join(root, 'second.txt'), 'file', captured)).toBe(true)
    expect(await fs.readFile(path.join(root, 'first.txt'), 'utf8')).toBe('owned fixture only')
  })
  it('validates every descriptor before the first ACL write', async () => {
    await expect(applyAccessControl(root, { entries: [
      { relative: 'first.txt', directory: false, sddl: large },
      { relative: 'second.txt', directory: false, sddl: 'O:SYG:SYD:invalid' }
    ] })).rejects.toMatchObject({ reason: 'file-locked' })
    expect(await verifyAccessControl(path.join(root, 'first.txt'), 'file', base)).toBe(true)
  })
  it('rejects ACLs beyond the native 16-bit binary capacity before changing a file', async () => {
    const tooLarge = `${large.slice(0, large.indexOf('D:'))}D:P${Array.from({ length: 3000 }, (_, i) => `(A;;FR;;;S-1-5-21-1111111111-2222222222-3333333333-${1000 + i})`).join('')}`
    await expect(applyAccessControl(path.join(root, 'first.txt'), { entries: [{ relative: '', directory: false, sddl: tooLarge }] })).rejects.toMatchObject({ reason: 'file-locked' })
    expect(await verifyAccessControl(path.join(root, 'first.txt'), 'file', base)).toBe(true)
  })
  it('retains bounded text and total JSON resource limits', () => {
    expect(() => parseAccessControl({ entries: [{ relative: '', directory: false, sddl: 'x'.repeat(2 * 1024 * 1024) }] })).toThrow()
    expect(() => parseAccessControl({ entries: Array.from({ length: 10 }, (_, i) => ({ relative: String(i), directory: false, sddl: 'x'.repeat(900000) })) })).toThrow()
  })
})
