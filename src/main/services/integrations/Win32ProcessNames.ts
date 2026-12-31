import { importOptionalNativeModule } from './nativeImport'

type ProcessNameReader = (pids: ReadonlySet<number>) => Map<number, string>

let reader: Promise<ProcessNameReader | null> | undefined

async function bindToolhelp(): Promise<ProcessNameReader | null> {
  const koffi = await importOptionalNativeModule('koffi') as typeof import('koffi') | null
  if (!koffi) return null

  const kernel = koffi.load('kernel32.dll')
  // tlhelp32.h PROCESSENTRY32W: Unicode names and native pointer alignment.
  const entry = koffi.struct({
    dwSize: 'uint32_t', cntUsage: 'uint32_t', th32ProcessID: 'uint32_t', th32DefaultHeapID: 'uintptr_t',
    th32ModuleID: 'uint32_t', cntThreads: 'uint32_t', th32ParentProcessID: 'uint32_t',
    pcPriClassBase: 'int32_t', dwFlags: 'uint32_t', szExeFile: koffi.array('char16_t', 260, 'String')
  })
  const create = kernel.func('__stdcall', 'CreateToolhelp32Snapshot', 'intptr_t', ['uint32_t', 'uint32_t'])
  const first = kernel.func('__stdcall', 'Process32FirstW', 'int32_t', ['intptr_t', 'void *'])
  const next = kernel.func('__stdcall', 'Process32NextW', 'int32_t', ['intptr_t', 'void *'])
  const lastError = kernel.func('__stdcall', 'GetLastError', 'uint32_t', [])
  const close = kernel.func('__stdcall', 'CloseHandle', 'int32_t', ['intptr_t'])
  const size = koffi.sizeof(entry)
  const pidOffset = koffi.offsetof(entry, 'th32ProcessID')

  return pids => {
    const names = new Map<number, string>()
    const bytes = Buffer.alloc(size)
    bytes.writeUInt32LE(size)
    const snapshot = create(0x00000002, 0) // TH32CS_SNAPPROCESS
    if (!snapshot || snapshot === -1 || snapshot === -1n) return names

    let closed: number
    try {
      for (let ok = first(snapshot, bytes); ok; ok = next(snapshot, bytes)) {
        const pid = bytes.readUInt32LE(pidOffset)
        if (!pids.has(pid)) continue
        const name = (koffi.decode(bytes, entry) as { szExeFile: string }).szExeFile.trim()
        if (name) names.set(pid, name)
        if (names.size === pids.size) break
      }
      if (names.size !== pids.size && lastError() !== 18) { // ERROR_NO_MORE_FILES
        throw new Error('Toolhelp process snapshot did not complete')
      }
    } finally {
      closed = close(snapshot)
    }
    if (!closed) throw new Error('Could not close Toolhelp process snapshot')
    return names
  }
}

/** Display names only: this snapshot does not prove the generation or ownership of a socket. */
export async function readWin32ProcessNames(pids: ReadonlySet<number>): Promise<Map<number, string>> {
  if (process.platform !== 'win32' || pids.size === 0) return new Map()
  try {
    reader ??= bindToolhelp().catch(() => null)
    return (await reader)?.(pids) ?? new Map()
  } catch {
    return new Map() // The caller retains finite CIM as its compatibility path.
  }
}
