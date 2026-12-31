import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import yamlWorker from './skill-yaml.worker?worker'

const tsWorkerUrl = new URL('/.devhub-monaco-worker/ts.worker.js', import.meta.url).href

const globalScope = globalThis as typeof globalThis & {
  MonacoEnvironment?: {
    getWorker: (_workerId: string, label: string) => Worker
  }
}

globalScope.MonacoEnvironment = {
  getWorker: (_workerId, label) => {
    if (label === 'json') return new jsonWorker()
    if (label === 'typescript' || label === 'javascript') return new Worker(tsWorkerUrl)
    if (label === 'yaml') return new yamlWorker()
    return new editorWorker()
  }
}
