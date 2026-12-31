import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(file: string): string {
  return readFileSync(resolve(process.cwd(), file), 'utf8')
}

const globals = source('src/renderer/styles/globals.css')

const TOUCHED_TAB_CONTROLS = [
  ['src/renderer/App.tsx', 'app-main'],
  ['src/renderer/components/monitor/MonitorPanel.tsx', 'monitor-five'],
  ['src/renderer/components/monitor/AIWorkspaceView.tsx', 'ai-workspace'],
  ['src/renderer/components/monitor/AITaskView.tsx', 'ai-task'],
  ['src/renderer/components/monitor/WindowView.tsx', 'window-sections'],
  ['src/renderer/components/settings/SettingsDialog.tsx', 'settings'],
  ['src/renderer/components/project/ProjectDetailPanel.tsx', 'project-detail'],
  ['src/renderer/components/monitor/ProcessDetailDrawer.tsx', 'process-drawer'],
  ['src/renderer/components/monitor/ProcessDetailPanel.tsx', 'process-panel'],
  ['src/renderer/components/dev/DevObservabilityPanel.tsx', 'dev-observability'],
  ['src/renderer/components/profile/ProfileManager.tsx', 'profile-cli'],
  ['src/renderer/views/skills/SkillEditorPanel.tsx', 'skill-editor'],
  ['src/renderer/components/drawer/DrawerContentModules.tsx', 'terminal-mode'],
] as const

describe('content switch motion contract', () => {
  it('uses a short opacity and vertical-settle animation and disables it on all reduced-motion paths', () => {
    expect(globals).toMatch(
      /@keyframes content-switch-enter\s*\{\s*from\s*\{\s*opacity:\s*0\.72;\s*transform:\s*translateY\(6px\);\s*\}\s*to\s*\{\s*opacity:\s*1;\s*transform:\s*translateY\(0\);\s*\}\s*\}/s,
    )

    const animationRule = globals.match(/\.content-switch-enter\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(animationRule).toContain(
      'animation: content-switch-enter var(--motion-duration-normal) cubic-bezier(0.16, 1, 0.3, 1);',
    )
    expect(animationRule).not.toMatch(/filter|blur|scale|shadow|width|height|forwards|backwards|both/)
    expect(globals).toContain('.resident-switch-cue')

    expect(globals).toMatch(
      /html\[data-motion-level="reduced"\] \.content-switch-enter\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1;[^}]*transform:\s*none;/s,
    )
    expect(globals).toMatch(
      /html\[data-a11y-reduced-motion="true"\] \.content-switch-enter\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1;[^}]*transform:\s*none;/s,
    )
    expect(globals).toMatch(
      /html\[data-motion-reduced="true"\] \.content-switch-enter\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1;[^}]*transform:\s*none;/s,
    )
    expect(globals).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.content-switch-enter\s*\{[^}]*animation:\s*none\s*!important;[^}]*opacity:\s*1;[^}]*transform:\s*none;/,
    )
    expect(globals).toMatch(/html\[data-motion-level="reduced"\] \.resident-switch-cue\s*\{[^}]*animation:\s*none\s*!important;/s)
    expect(globals).toMatch(/html\[data-a11y-reduced-motion="true"\] \.resident-switch-cue\s*\{[^}]*animation:\s*none\s*!important;/s)
    expect(globals).toMatch(/html\[data-motion-reduced="true"\] \.resident-switch-cue\s*\{[^}]*animation:\s*none\s*!important;/s)
    expect(globals).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.resident-switch-cue\s*\{[^}]*animation:\s*none\s*!important;/)
  })

  it('keeps the same content-switch easing across every registered theme', () => {
    const animationRule = globals.match(/\.content-switch-enter\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(animationRule).toContain('cubic-bezier(0.16, 1, 0.3, 1)')
    expect(animationRule).not.toContain('var(--motion-easing')
    expect(globals.match(/\[data-theme[^\]]*\][^{]*\.content-switch-enter/g) ?? []).toEqual([])
  })

  it('forbids all-property glow shadow and filter transitions on every touched semantic tab control', () => {
    for (const [file, controlId] of TOUCHED_TAB_CONTROLS) {
      const text = source(file)
      const occurrences = [...text.matchAll(/content-tab-transition/g)]
      expect(occurrences.length, `${controlId} must use content-tab-transition`).toBeGreaterThan(0)

      for (const occurrence of occurrences) {
        const index = occurrence.index ?? 0
        const buttonStart = text.lastIndexOf('<button', index)
        const buttonEnd = text.indexOf('>', index)
        const tag = text.slice(buttonStart, buttonEnd + 1)
        expect(tag, controlId).not.toMatch(/transition-all|shadow|glow|filter|panel-enter-themed|card-enter/)
      }
    }
  })

  it('replaces overlay-free Process detail leaf animations without stacking or animating the graph owner', () => {
    const targets = [
      {
        file: 'src/renderer/components/monitor/ProcessDetailDrawer.tsx',
        state: 'activeTab',
        keys: ['overview', 'resource', 'network', 'env', 'modules', 'relations'],
      },
      {
        file: 'src/renderer/components/monitor/ProcessDetailPanel.tsx',
        state: 'expandedSection',
        keys: ['info', 'resources', 'network', 'env', 'modules', 'relations'],
      },
    ] as const

    for (const target of targets) {
      const text = source(target.file)
      expect(text.match(/content-switch-enter/g) ?? []).toHaveLength(target.keys.length)
      for (const key of target.keys) {
        const branch = new RegExp(`${target.state} === '${key}'[\\s\\S]{0,320}?className="([^"]*)"`).exec(text)?.[1] ?? ''
        expect(branch, `${target.file}:${key}`).toContain('content-switch-enter')
        expect(branch, `${target.file}:${key}`).not.toContain('animate-fade-in')
      }
      const graphBranch = new RegExp(`${target.state} === 'relation-view'[\\s\\S]{0,180}?className="([^"]*)"`).exec(text)
      expect(graphBranch, target.file).not.toBeNull()
      expect(graphBranch?.[1], target.file).not.toContain('content-switch-enter')
    }
  })
})
