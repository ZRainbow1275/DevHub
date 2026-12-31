import './views/skills/skill-monaco-environment'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { AnnouncementProvider } from './components/a11y/AnnouncementProvider'
import { LocaleProvider } from './components/i18n/LocaleProvider'
import { PanelPopoutShell, readPanelPopoutSurface } from './components/popout/PanelPopoutShell'
import { ToastProvider } from './components/ui/Toast'
import { A11yRuntimeProvider } from './hooks/useA11yRuntime'
import './styles/globals.css'

// A detached panel must not load the workbench just to choose its root.
const Workbench = React.lazy(() => import('./App'))
const panelSurface = readPanelPopoutSurface()

function PreReactSplashDisposer(): null {
  React.useEffect(() => {
    document.getElementById('pre-react-splash')?.remove()
  }, [])
  return null
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider>
      <AnnouncementProvider>
        <ErrorBoundary>
          <A11yRuntimeProvider>
            <ToastProvider>
              <React.Suspense fallback={null}>
                <PreReactSplashDisposer />
                {panelSurface ? <PanelPopoutShell surface={panelSurface} /> : <Workbench />}
              </React.Suspense>
            </ToastProvider>
          </A11yRuntimeProvider>
        </ErrorBoundary>
      </AnnouncementProvider>
    </LocaleProvider>
  </React.StrictMode>
)
