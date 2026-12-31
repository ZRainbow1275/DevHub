import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { tabSessionSchema, type TabSession } from '@shared/schemas/tab-session'
import { TabSessionRow } from './TabsView'

// source: 0602/05-spec §9 — danger badge locked/unlocked rendering. REAL TabSession fixtures via the
// authoritative tabSessionSchema; the row is rendered in isolation (no providers needed — Icon reads
// theme defaults from document).

function dangerSession(): TabSession {
  return tabSessionSchema.parse({
    id: '00000000-0000-4000-8000-000000000001',
    label: 'Claude · danger-proj',
    toolType: 'claude-code',
    cwd: 'C:/work/danger-proj',
    terminalKind: 'wt',
    dangerFlags: { skipPermissions: true, yolo: false, fullAccess: false },
    status: 'saved',
    sortIndex: 0,
    stableKey: 'stable-danger',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function plainSession(): TabSession {
  return tabSessionSchema.parse({
    id: '00000000-0000-4000-8000-000000000002',
    label: 'Codex · plain-proj',
    toolType: 'codex',
    cwd: 'C:/work/plain-proj',
    terminalKind: 'wt',
    status: 'running',
    sortIndex: 1,
    stableKey: 'stable-plain',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function noop() {}

describe('TabSessionRow danger badge (05-spec §6)', () => {
  it('shows the locked downgrade label when L1 is locked', () => {
    render(
      <TabSessionRow
        session={dangerSession()}
        l1Unlocked={false}
        isDragging={false}
        onDragStart={noop}
        onDragOver={noop}
        onDrop={noop}
        onRelaunch={noop}
        onDelete={noop}
      />
    )
    const badge = screen.getByTestId('tab-danger-badge')
    expect(badge).toHaveAttribute('data-l1-unlocked', 'false')
    expect(badge).toHaveTextContent('已锁定·将降级为普通模式')
  })

  it('shows a plain danger label when L1 is unlocked', () => {
    render(
      <TabSessionRow
        session={dangerSession()}
        l1Unlocked
        isDragging={false}
        onDragStart={noop}
        onDragOver={noop}
        onDrop={noop}
        onRelaunch={noop}
        onDelete={noop}
      />
    )
    const badge = screen.getByTestId('tab-danger-badge')
    expect(badge).toHaveAttribute('data-l1-unlocked', 'true')
    expect(badge).toHaveTextContent('danger')
    expect(badge).not.toHaveTextContent('已锁定')
  })

  it('renders no danger badge for a session without danger flags', () => {
    render(
      <TabSessionRow
        session={plainSession()}
        l1Unlocked={false}
        isDragging={false}
        onDragStart={noop}
        onDragOver={noop}
        onDrop={noop}
        onRelaunch={noop}
        onDelete={noop}
      />
    )
    expect(screen.queryByTestId('tab-danger-badge')).not.toBeInTheDocument()
    expect(screen.getByTestId('tab-session-row')).toHaveTextContent('Codex · plain-proj')
  })
})
