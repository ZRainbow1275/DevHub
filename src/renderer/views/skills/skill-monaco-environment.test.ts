import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const constructors = vi.hoisted(() => ({
  editor: vi.fn(function EditorWorker() { return { kind: 'editor' } }),
  json: vi.fn(function JsonWorker() { return { kind: 'json' } }),
  legacyTs: vi.fn(function LegacyTsWorker() { return { kind: 'legacy-ts' } }),
  yaml: vi.fn(function YamlWorker() { return { kind: 'yaml' } }),
  native: vi.fn(function PreparedTsWorker() { return { kind: 'prepared-ts' } })
}))

vi.mock('monaco-editor/esm/vs/editor/editor.worker?worker', () => ({ default: constructors.editor }))
vi.mock('monaco-editor/esm/vs/language/json/json.worker?worker', () => ({ default: constructors.json }))
vi.mock('monaco-editor/esm/vs/language/typescript/ts.worker?worker', () => ({ default: constructors.legacyTs }))
vi.mock('./skill-yaml.worker?worker', () => ({ default: constructors.yaml }))

const scope = globalThis as typeof globalThis & {
  MonacoEnvironment?: { getWorker: (_workerId: string, label: string) => Worker }
}

describe('Monaco worker routing', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.stubGlobal('MonacoEnvironment', undefined)
    vi.stubGlobal('Worker', constructors.native)
    await import('./skill-monaco-environment')
  })

  afterEach(() => vi.unstubAllGlobals())

  it('registers the environment without starting any worker', () => {
    expect(scope.MonacoEnvironment).toBeDefined()
    for (const constructor of Object.values(constructors)) expect(constructor).not.toHaveBeenCalled()
  })

  it.each(['typescript', 'javascript'])('uses the prepared classic worker for %s', label => {
    const worker = scope.MonacoEnvironment?.getWorker('owned-editor', label)
    expect(constructors.native).toHaveBeenCalledTimes(1)
    expect(constructors.native).toHaveBeenCalledWith(new URL('/.devhub-monaco-worker/ts.worker.js', import.meta.url).href)
    expect(worker).toBe(constructors.native.mock.results[0].value)
    expect(constructors.legacyTs).not.toHaveBeenCalled()
    expect(constructors.editor).not.toHaveBeenCalled()
    expect(constructors.json).not.toHaveBeenCalled()
    expect(constructors.yaml).not.toHaveBeenCalled()
  })

  it.each([
    ['json', 'json'],
    ['yaml', 'yaml'],
    ['editorWorkerService', 'editor'],
    ['unknown-language', 'editor']
  ] as const)('keeps the original %s route', (label, expected) => {
    const worker = scope.MonacoEnvironment?.getWorker('owned-editor', label)
    expect(constructors[expected]).toHaveBeenCalledTimes(1)
    expect(worker).toBe(constructors[expected].mock.results[0].value)
    expect(constructors.native).not.toHaveBeenCalled()
    expect(constructors.legacyTs).not.toHaveBeenCalled()
    for (const other of ['editor', 'json', 'yaml'] as const) {
      if (other !== expected) expect(constructors[other]).not.toHaveBeenCalled()
    }
  })
})
