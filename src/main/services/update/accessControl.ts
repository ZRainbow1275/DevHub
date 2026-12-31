import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { z } from 'zod'
import { getPowerShellGateway, PowerShellGatewayTimeoutError } from '../runtime/PowerShellGateway'
import { UpdateError, exists, within, snapshotTree, hash, type TreeSnapshot } from './common'

// ACL.AclSize is a 16-bit WORD. Our snapshot includes one DACL, a 20-byte relative
// descriptor header and up to two 68-byte SIDs; SDDL text is not the binary length.
const MAX_DESCRIPTOR_BYTES = 0xffff + 20 + 2 * 68
const MAX_SDDL_CHARS = MAX_DESCRIPTOR_BYTES * 16 // Bounded representation guard; native validity is checked below.
const MAX_ACL_JSON_BYTES = 8 * 1024 * 1024
const aclSchema = z.object({ entries: z.array(z.object({ relative: z.string().max(2048), directory: z.boolean(), sddl: z.string().min(1).max(MAX_SDDL_CHARS) }).strict()).max(10000) }).strict()
  .refine(snapshot => Buffer.byteLength(JSON.stringify(snapshot), 'utf8') <= MAX_ACL_JSON_BYTES, 'Complete ACL snapshot exceeds the bounded JSON budget')
export type AccessControlSnapshot = z.infer<typeof aclSchema>
const SCRIPT = `$ErrorActionPreference='Stop'
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$q=[Console]::In.ReadToEnd() | ConvertFrom-Json
$sections=[System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Group -bor [System.Security.AccessControl.AccessControlSections]::Access
function Assert-Descriptor([string]$sddl) {
  if($sddl.Length -gt ${MAX_SDDL_CHARS}){throw 'ACL text exceeds representation limit'}
  $descriptor=[System.Security.AccessControl.RawSecurityDescriptor]::new($sddl)
  if(-not $descriptor.Owner -or -not $descriptor.Group -or $null -ne $descriptor.SystemAcl -or -not ($descriptor.ControlFlags -band [System.Security.AccessControl.ControlFlags]::DiscretionaryAclPresent)){throw 'Snapshot must contain complete owner/group/DACL only'}
  if($descriptor.BinaryLength -gt ${MAX_DESCRIPTOR_BYTES} -or ($null -ne $descriptor.DiscretionaryAcl -and $descriptor.DiscretionaryAcl.BinaryLength -gt 65535)){throw 'ACL exceeds native binary capacity'}
}
if($q.action -eq 'replace') {
  $backup=if($q.backup){[string]$q.backup}else{[NullString]::Value}
  if($q.backup -and (Test-Path -LiteralPath ([string]$q.backup))){throw 'Owned replacement backup already exists'}
  $stream=[System.IO.FileStream]::new([string]$q.target,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,([System.IO.FileShare]::Read -bor [System.IO.FileShare]::Delete))
  try {
    $sha=[System.Security.Cryptography.SHA256]::Create()
    try {$actual=([System.BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant()} finally {$sha.Dispose()}
    if($q.expectedHash -and $actual -ne [string]$q.expectedHash){[Console]::Write('revision-conflict')}
    else {[System.IO.File]::Replace([string]$q.source,[string]$q.target,$backup,$false)}
  } finally {$stream.Dispose()}
} elseif($q.action -eq 'private') {
  $acl=[System.Security.AccessControl.DirectorySecurity]::new()
  $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl.SetOwner($user); $acl.SetAccessRuleProtection($true,$false)
  foreach($sid in @($user.Value,'S-1-5-18','S-1-5-32-544')) {
    $rule=[System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new($sid),[System.Security.AccessControl.FileSystemRights]::FullControl,([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit),[System.Security.AccessControl.PropagationFlags]::None,[System.Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
  }
  [System.IO.Directory]::SetAccessControl([string]$q.target,$acl)
} elseif($q.action -eq 'apply') {
  # Validate ALL descriptors before the first ACL mutation; never truncate a valid descriptor.
  foreach($entry in @($q.entries)){Assert-Descriptor ([string]$entry.sddl)}
  foreach($entry in @($q.entries)) {
    $acl=Get-Acl -LiteralPath ([string]$entry.path)
    $acl.SetSecurityDescriptorSddlForm([string]$entry.sddl,$sections)
    if($entry.directory) {[System.IO.Directory]::SetAccessControl([string]$entry.path,$acl)} else {[System.IO.File]::SetAccessControl([string]$entry.path,$acl)}
  }
} elseif($q.action -eq 'capture') {
  $out=@(foreach($entry in @($q.entries)) {
    $acl=Get-Acl -LiteralPath ([string]$entry.path)
    $sddl=$acl.GetSecurityDescriptorSddlForm($sections); Assert-Descriptor $sddl
    @{relative=[string]$entry.relative;directory=[bool]$entry.directory;sddl=$sddl}
  })
  [Console]::Write((ConvertTo-Json -InputObject @{entries=$out} -Compress -Depth 4))
} else {throw 'Unknown update access-control action'}`

async function native(input: unknown, signal?: AbortSignal): Promise<string> {
  try {
    return await getPowerShellGateway().execute(SCRIPT, { input: JSON.stringify(input), encoding: 'utf8', executionPolicyBypass: false, nonInteractive: true,
      windowsHide: true, timeoutMs: 20000, signal, maxBuffer: MAX_ACL_JSON_BYTES, label: 'environment-update-access-control', priority: 'interactive' })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new UpdateError('cancelled')
    if (error instanceof PowerShellGatewayTimeoutError) throw new UpdateError('timeout')
    throw new UpdateError('file-locked', { cause: error })
  }
}
export async function privateDirectory(directory: string, signal?: AbortSignal): Promise<void> {
  if (process.platform === 'win32') await native({ action: 'private', target: path.resolve(directory) }, signal)
}
export async function replaceFile(source: string, target: string, signal?: AbortSignal, backup?: string, expectedHash?: string): Promise<void> {
  if (backup && await exists(backup)) throw new UpdateError('revision-conflict')
  if (process.platform === 'win32' && await exists(target)) {
    const result = await native({ action: 'replace', source: path.resolve(source), target: path.resolve(target), backup: backup ? path.resolve(backup) : null, expectedHash }, signal)
    if (result.trim() === 'revision-conflict') throw new UpdateError('revision-conflict')
  } else {
    if (expectedHash && (!await exists(target) || hash(await fs.readFile(target)) !== expectedHash)) throw new UpdateError('revision-conflict')
    if (backup && await exists(target)) await fs.rename(target, backup)
    await fs.rename(source, target)
  }
}
export async function captureAccessControl(root: string, kind: 'file' | 'directory', signal?: AbortSignal, tree?: TreeSnapshot): Promise<AccessControlSnapshot | null> {
  if (process.platform !== 'win32') return null
  const entries = kind === 'file' ? [{ relative: '', kind: 'file' }] : (tree ?? await snapshotTree(root)).entries
  if (entries.some(entry => entry.kind === 'link')) throw new UpdateError('linked-asset')
  const request = entries.map(entry => { const file = path.resolve(root, entry.relative); if (!within(root, file)) throw new UpdateError('path-rejected'); return { path: file, relative: entry.relative, directory: entry.kind === 'directory' } })
  return aclSchema.parse(JSON.parse((await native({ action: 'capture', entries: request }, signal)).replace(/^\uFEFF/, '')))
}
export async function applyAccessControl(root: string, snapshot: AccessControlSnapshot | null, signal?: AbortSignal): Promise<void> {
  if (!snapshot || process.platform !== 'win32') return
  const entries: { path: string; sddl: string; directory: boolean }[] = []
  for (const entry of aclSchema.parse(snapshot).entries) {
    const file = path.resolve(root, entry.relative)
    if (!within(root, file)) throw new UpdateError('path-rejected')
    if (!(await exists(file))) continue
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink() || stat.isDirectory() !== entry.directory) throw new UpdateError('linked-asset')
    entries.push({ path: file, sddl: entry.sddl, directory: entry.directory })
  }
  await native({ action: 'apply', entries }, signal)
}
export async function verifyAccessControl(root: string, kind: 'file' | 'directory', expected: AccessControlSnapshot | null, signal?: AbortSignal): Promise<boolean> {
  if (process.platform !== 'win32') return expected === null
  if (!expected) return false
  const actual = await captureAccessControl(root, kind, signal)
  return JSON.stringify(actual) === JSON.stringify(expected)
}
export function parseAccessControl(value: unknown): AccessControlSnapshot { return aclSchema.parse(value) }

// Empty placeholders are secured BEFORE any candidate bytes are written under a target's parent.
export async function stageDirectory(source: string, destination: string, tree: TreeSnapshot, original: AccessControlSnapshot | null, signal?: AbortSignal): Promise<void> {
  if (tree.entries.some(entry => entry.kind === 'link')) throw new UpdateError('linked-asset')
  await fs.mkdir(destination, { mode: 0o700 }); await privateDirectory(destination, signal)
  for (const entry of tree.entries) {
    if (!entry.relative) continue
    const file = path.resolve(destination, entry.relative)
    if (!within(destination, file)) throw new UpdateError('path-rejected')
    if (entry.kind === 'directory') await fs.mkdir(file, { mode: entry.mode })
    else await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 })
  }
  await applyAccessControl(destination, original, signal)
  for (const entry of tree.entries) {
    if (signal?.aborted) throw new UpdateError('cancelled')
    const file = path.resolve(destination, entry.relative)
    if (entry.kind === 'file') {
      const bytes = await fs.readFile(path.join(source, entry.relative))
      if (hash(bytes) !== entry.sha256) throw new UpdateError('revision-conflict')
      const stat = await fs.lstat(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0) throw new UpdateError('revision-conflict')
      const handle = await fs.open(file, 'r+'); try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    }
    await fs.chmod(file, entry.mode)
  }
  if ((await snapshotTree(destination)).hash !== tree.hash) throw new UpdateError('revision-conflict')
}
