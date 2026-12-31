import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PaletteGrid } from '../../src/renderer/components/settings/PaletteGrid'
import '../../src/renderer/i18n'
import '../../src/renderer/styles/globals.css'
import { applyThemeStateToDocument, themeStateSchema, type ThemeState } from '../../src/renderer/theme/theme-language'
import './contrast.css'

type AppearanceCommand = { id: number; kind: 'get' } | { id: number; kind: 'save'; state: ThemeState }
type Reply = { id: number; ok: true; state: unknown } | { id: number; ok: false }
type WebViewPort = {
  postMessage: (message: AppearanceCommand) => void
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void
}

const host = window as Window & {
  contrastAppearance?: { request: (message: AppearanceCommand) => Promise<unknown> }
  chrome?: { webview?: WebViewPort }
}
let sequence = 0

async function readReply(input: Omit<AppearanceCommand, 'id'> & { state?: ThemeState }): Promise<ThemeState> {
  const id = ++sequence
  const command = { ...input, id } as AppearanceCommand
  let raw: unknown
  if (host.contrastAppearance) {
    raw = await host.contrastAppearance.request(command)
  } else {
    const port = host.chrome?.webview
    if (!port) throw new Error('E_APPEARANCE_BRIDGE')
    raw = await new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        port.removeEventListener('message', receive)
      }
      const receive = ({ data }: MessageEvent) => {
        if (typeof data !== 'object' || data === null || data.id !== id) return
        cleanup()
        resolve(data)
      }
      const timer = window.setTimeout(() => {
        cleanup()
        reject(new Error('E_APPEARANCE_TIMEOUT'))
      }, 4000)
      port.addEventListener('message', receive)
      try {
        port.postMessage(command)
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
  }
  const row = raw as Reply | null
  if (!row || row.id !== id || row.ok !== true) throw new Error('E_APPEARANCE_REQUEST')
  return themeStateSchema.parse(row.state)
}

function Appearance() {
  const [state, setState] = useState<ThemeState | null>(null)
  const [progress, setProgress] = useState<'loading' | 'ready' | 'saving' | 'saved' | 'error'>('loading')
  useEffect(() => {
    void readReply({ kind: 'get' }).then(value => {
      applyThemeStateToDocument(value)
      setState(value)
      setProgress('ready')
    }, () => setProgress('error'))
  }, [])

  function save(next: ThemeState) {
    setProgress('saving')
    void readReply({ kind: 'save', state: next }).then(value => {
      applyThemeStateToDocument(value)
      setState(value)
      setProgress('saved')
    }, () => setProgress('error'))
  }

  return (
    <main className="contrast" data-appearance-status={progress}>
      <header>
        <p className="contrast-brand">DevHub</p>
        <h1>外观</h1>
        <p>选择一套配色，同时应用推荐的密度、圆角和动效。</p>
      </header>
      {state && <PaletteGrid
        theme={state.palette}
        themeState={state}
        activeDensity={state.density}
        activeRadiusFamily={state.radiusFamily}
        activeMotionLevel={state.motionLevel}
        disabled={progress === 'saving'}
        onSelect={save}
      />}
      <p className="contrast-status" role={progress === 'error' ? 'alert' : 'status'}>
        {{ loading: '正在读取配置…', ready: '已载入', saving: '正在保存…', saved: '已保存',
          error: state ? '未能保存，保留上次外观。请重试。' : '未能读取外观配置。' }[progress]}
      </p>
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('E_APPEARANCE_ROOT')
createRoot(root).render(<Appearance />)
