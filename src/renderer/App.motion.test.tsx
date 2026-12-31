import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { ErrorBoundary } from './components/ErrorBoundary'

const appSource = readFileSync(resolve(process.cwd(), 'src/renderer/App.tsx'), 'utf8')
const appContentSource = appSource.slice(appSource.indexOf('function AppContent() {'), appSource.indexOf('// View Toggle Button Component'))

function legacyProfilerSource(source: string): string {
  const file = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const shell = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'AppWithDevObservability')
  if (!shell || !ts.isFunctionDeclaration(shell) || !shell.body) throw new Error('Missing App observability shell')
  const initializer = shell.body.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [])
    .find(node => node.name.getText(file) === 'profiledContent')?.initializer
  if (!initializer) throw new Error('Missing App profiler topology')
  return source.slice(0, initializer.getStart(file)) + `observabilityActive ? (
    <Profiler id="app-root" onRender={reactCommitProfiler.onRender}>
      <CommitTelemetryProbe id="app-root" recordCommit={reactCommitProfiler.recordCommit} />
      <AppContent />
    </Profiler>
  ) : <AppContent />` + source.slice(initializer.end)
}

type ObservabilityProbe = React.ComponentType<{ open: boolean; onClose: () => void }>

function createObservabilityFixture(source: string, developer = true,
  loadPanel?: (panel: ObservabilityProbe) => Promise<{ default: ObservabilityProbe }>) {
  const file = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const definitions = ['CommitTelemetryProbe', 'AppWithDevObservability'].map(name => {
    const node = file.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name)
    if (!node) throw new Error(`Missing App shell ${name}`)
    return node.getText(file)
  }).join('\n')
  const counters = { mounts: 0, unmounts: 0, observabilityMounts: 0, profilerCallbacks: 0, fallbackCommits: 0, enabled: false }
  function AppContentFixture() {
    const [route, setRoute] = React.useState('dashboard')
    const [tab, setTab] = React.useState('process')
    const [edits, setEdits] = React.useState(0)
    React.useEffect(() => {
      counters.mounts += 1
      return () => { counters.unmounts += 1 }
    }, [])
    return <main>
      <button data-testid="nav-monitor" onClick={() => { setRoute('monitor'); setTab('window') }}>Monitor</button>
      <button data-testid="fixture-edit" onClick={() => setEdits(value => value + 1)}>Edit</button>
      <input data-testid="fixture-input" />
      <div data-testid="resident-owner" data-route={route} data-tab={tab} data-edits={edits} />
    </main>
  }
  function ObservabilityFixture({ open, onClose }: { open: boolean; onClose: () => void }) {
    React.useEffect(() => { counters.observabilityMounts += 1 }, [])
    return open ? <aside data-testid="dev-obs-panel"><button onClick={onClose}>Close observability</button></aside> : null
  }
  const Panel = loadPanel ? React.lazy(() => loadPanel(ObservabilityFixture)) : ObservabilityFixture
  const profiler = {
    onRender: () => { counters.profilerCallbacks += 1 },
    recordCommit: () => { counters.fallbackCommits += 1 },
    getReport: () => undefined,
    reset: () => undefined
  }
  const fixtureWindow = {
    devhub: { devObs: developer ? {} : undefined, r8: { obs: {} } },
    location: { hash: '', pathname: '/index.html' },
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window)
  }
  const javascript = ts.transpileModule(definitions + '\nreturn AppWithDevObservability;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS }
  }).outputText
  const Shell = new Function('React', 'Profiler', 'useState', 'useEffect', 'useCallback', 'useRef', 'useLayoutEffect',
    'window', 'useToast', 'useT', 'useReactCommitProfiler', 'useRuntimeMetrics', 'AppContent', 'DevObservabilityPanel', 'i18n',
    'Suspense', 'ErrorBoundary', javascript)(
    React, React.Profiler, React.useState, React.useEffect, React.useCallback, React.useRef, React.useLayoutEffect,
    fixtureWindow, () => ({ showToast: () => undefined }), () => ({ t: (key: string) => key, locale: 'en' }), () => profiler,
    ({ enabled }: { enabled: boolean }) => { counters.enabled = enabled; return {} }, AppContentFixture,
    Panel, { t: (key: string) => key }, React.Suspense, ErrorBoundary
  ) as React.ComponentType
  const view = render(<Shell />)
  const key = (key: string, modifiers: { ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}) => {
    fireEvent.keyDown(view.getByTestId('nav-monitor'), { key, ...modifiers })
  }
  return { view, counters, key }
}

describe('App content motion contract', () => {
  it('does not statically load the developer observability panel into the workbench entry', () => {
    const file = ts.createSourceFile('App.tsx', appSource, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
    const panel = './components/dev/DevObservabilityPanel'
    expect(file.statements.some(node => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text === panel)).toBe(false)
    expect(appSource).toContain(`lazy(() => import('${panel}')`)
  })

  it('keeps the workbench usable when observability closes before its first chunk arrives', async () => {
    let finishLoad: (() => void) | undefined
    const fixture = createObservabilityFixture(appSource, true, panel => new Promise(resolve => {
      finishLoad = () => resolve({ default: panel })
    }))
    const owner = fixture.view.getByTestId('resident-owner')
    fixture.key('D', { ctrlKey: true, shiftKey: true })
    expect(fixture.view.getByRole('status')).toHaveTextContent('common.loading')
    fixture.key('Escape')
    expect(fixture.view.queryByRole('status')).toBeNull()
    expect(fixture.counters.enabled).toBe(false)
    expect(finishLoad).toBeDefined()
    await act(async () => { finishLoad?.() })
    expect(fixture.view.queryByTestId('dev-obs-panel')).toBeNull()
    fixture.key('D', { ctrlKey: true, shiftKey: true })
    expect(fixture.view.getByTestId('dev-obs-panel')).toBeInTheDocument()
    expect(fixture.view.getByTestId('resident-owner')).toBe(owner)
    expect(fixture.counters.observabilityMounts).toBe(1)
  })

  it.each([false, true])('keeps public R8 available with developer=%s and only collects enabled developer commits', (developer) => {
    const fixture = createObservabilityFixture(appSource, developer)
    const owner = fixture.view.getByTestId('resident-owner')
    fixture.key('D', { ctrlKey: true, shiftKey: true })
    expect(fixture.view.getByTestId('dev-obs-panel')).toBeInTheDocument()
    expect(fixture.counters.enabled).toBe(true)
    expect(fixture.counters.profilerCallbacks > 0).toBe(developer)
    expect(fixture.counters.fallbackCommits > 0).toBe(developer)
    expect(fixture.view.getByTestId('resident-owner')).toBe(owner)
    expect(fixture.counters.mounts).toBe(1)
    expect(fixture.counters.unmounts).toBe(0)
  })

  it('stacks only when the rem-scaled pane minimums and the actual separator no longer fit', () => {
    expect(appSource).not.toContain('STACK_BELOW_REM')
    expect(appSource).toContain('const splitStackBelow = splitMinSizes.reduce((total, size) => total + size, PANEL_SPLITTER_SIZE_PX)')
    expect(appSource).toMatch(/<PanelSplitter[\s\S]{0,240}?stackBelow=\{splitStackBelow\}/)
  })

  it('mounts settings only on first open and keeps the owner across closing and reopening', () => {
    const state = appContentSource.match(/const \[showSettings, setShowSettings\] = .+/)?.[0]
    const panel = appContentSource.split('{/* Settings Panel */}')[1]?.split('{/* Auto Discovery Dialog */}')[0]
    if (!state || !panel) throw new Error('Missing App settings owner')
    let mounts = 0
    function SettingsProbe({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
      React.useEffect(() => { mounts += 1 }, [])
      return isOpen ? <button onClick={onClose}>Close settings</button> : null
    }
    const { outputText } = ts.transpileModule(`function Fixture() {
      ${state}
      return <><button onClick={() => setShowSettings(true)}>Open settings</button>${panel}</>
    }\nreturn Fixture;`, { compilerOptions: { jsx: ts.JsxEmit.React } })
    const Fixture = new Function('React', 'useState', 'Suspense', 'SettingsDialog', 't', outputText)(
      React, React.useState, React.Suspense, SettingsProbe, (key: string) => key
    ) as React.ComponentType
    const view = render(<Fixture />)
    expect(mounts).toBe(0)
    fireEvent.click(view.getByRole('button', { name: 'Open settings' }))
    fireEvent.click(view.getByRole('button', { name: 'Close settings' }))
    expect(view.queryByRole('button', { name: 'Close settings' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'Open settings' }))
    expect(view.getByRole('button', { name: 'Close settings' })).toBeInTheDocument()
    expect(mounts).toBe(1)
    expect(appSource).toContain("const SettingsDialog = lazy(() => import('./components/settings/SettingsDialog')")
  })

  it('switches dashboard monitor and logs without animating or remounting the resident monitor owner', () => {
    expect(appSource).toContain('content-tab-transition')
    expect(appSource).toContain('content-tab-indicator-transition')
    expect(appSource.match(/content-switch-enter/g) ?? []).toHaveLength(3)
    expect(appSource).toMatch(/mainView === 'logs'[\s\S]{0,120}?content-switch-enter/)
    expect(appSource).toMatch(/mainView === 'dashboard'[\s\S]{0,120}?content-switch-enter/)
    expect(appSource).toMatch(/key=\{mainView\}[\s\S]{0,120}?resident-switch-cue/)

    const monitorOwner = appSource.match(
      /<div\s+className=\{mainView === 'monitor'[\s\S]{0,420}?data-testid="main-view-monitor-layer"[\s\S]{0,180}?>/,
    )?.[0] ?? ''
    expect(monitorOwner).toContain('data-presentation-resident')
    expect(monitorOwner).toContain("style={mainView === 'monitor' ? undefined : { contentVisibility: 'hidden' }}")
    expect(monitorOwner).not.toContain('content-switch-enter')
    expect(monitorOwner).not.toMatch(/\bkey=/)
  })

  it('does not replay the bootstrap hash route when theme or motion callbacks change identity', () => {
    expect(appContentSource).toContain('const applyHashRoute = () => {')
    expect(appContentSource).not.toContain('\n    applyHashRoute()\n')
    expect(appContentSource).toContain("window.addEventListener('hashchange', applyHashRoute)")
  })

  it('wires the existing seven-tab project detail into the right pane without replacing the resident monitor owner', () => {
    expect(appSource).toContain("import { ProjectDetailPanel } from './components/project/ProjectDetailPanel'")
    expect(appSource).toMatch(/<ProjectList[\s\S]{0,220}?onShowProjectDetail=/)
    expect(appSource).toMatch(/data-testid="project-detail-layer"[\s\S]{0,260}?<ProjectDetailPanel/)
  })

  it('reproduces the legacy profiler-parent route reset through the real public key handler', () => {
    const fixture = createObservabilityFixture(legacyProfilerSource(appSource))
    fireEvent.click(fixture.view.getByTestId('nav-monitor'))
    const owner = fixture.view.getByTestId('resident-owner')
    fixture.key('D', { ctrlKey: true, shiftKey: true })
    expect(fixture.view.getByTestId('dev-obs-panel')).toBeInTheDocument()
    expect(fixture.view.getByTestId('resident-owner')).not.toBe(owner)
    expect(fixture.view.getByTestId('resident-owner')).toHaveAttribute('data-route', 'dashboard')
    expect(fixture.counters.mounts).toBe(2)
    expect(fixture.counters.unmounts).toBe(1)
  })

  it('keeps AppContent and resident owners through normal open close and reopen without closed sampling', () => {
    const fixture = createObservabilityFixture(appSource)
    fireEvent.click(fixture.view.getByTestId('nav-monitor'))
    fireEvent.click(fixture.view.getByTestId('fixture-edit'))
    const owner = fixture.view.getByTestId('resident-owner')
    expect(fixture.counters.profilerCallbacks).toBe(0)
    expect(fixture.counters.fallbackCommits).toBe(0)
    expect(fixture.counters.enabled).toBe(false)

    fixture.key('Escape')
    fireEvent.keyDown(fixture.view.getByTestId('fixture-input'), { key: 'D', ctrlKey: true, shiftKey: true })
    expect(fixture.view.queryByTestId('dev-obs-panel')).toBeNull()
    expect(fixture.counters.observabilityMounts).toBe(0)
    for (const modifiers of [{ ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }]) {
      fixture.key('D', modifiers)
      expect(fixture.view.getByTestId('dev-obs-panel')).toBeInTheDocument()
      expect(fixture.counters.observabilityMounts).toBe(1)
      expect(fixture.counters.enabled).toBe(true)
      expect(fixture.view.getByTestId('resident-owner')).toBe(owner)
      fireEvent.click(fixture.view.getByRole('button', { name: 'Close observability' }))
      expect(fixture.view.queryByTestId('dev-obs-panel')).toBeNull()
      expect(fixture.view.getByTestId('resident-owner')).toBe(owner)
      expect(owner).toHaveAttribute('data-route', 'monitor')
      expect(owner).toHaveAttribute('data-tab', 'window')
      expect(owner).toHaveAttribute('data-edits', '1')
      expect(fixture.counters.enabled).toBe(false)
    }
    fixture.key('D', { ctrlKey: true, shiftKey: true })
    fixture.key('Escape')
    const inactiveCounts = [fixture.counters.profilerCallbacks, fixture.counters.fallbackCommits]
    fireEvent.click(fixture.view.getByTestId('fixture-edit'))
    expect([fixture.counters.profilerCallbacks, fixture.counters.fallbackCommits]).toEqual(inactiveCounts)
    expect(fixture.counters.mounts).toBe(1)
    expect(fixture.counters.unmounts).toBe(0)
    expect(fixture.view.getByTestId('resident-owner')).toBe(owner)
    expect(owner).toHaveAttribute('data-edits', '2')
  })
})
