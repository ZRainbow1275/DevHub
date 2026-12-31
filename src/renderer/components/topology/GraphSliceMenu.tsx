import type { GraphSlice } from '@shared/schemas/r8-runtime'
import { useT } from '../../hooks/useT'

type ScopeValue = GraphSlice['scope']

interface GraphSliceMenuProps {
  scope: ScopeValue
  targetIdsText: string
  depth: number
  onScopeChange: (scope: ScopeValue) => void
  onTargetIdsTextChange: (value: string) => void
  onDepthChange: (depth: number) => void
}

const SCOPES = [
  { value: 'global', labelKey: 'topology.scope.all' },
  { value: 'process', labelKey: 'topology.scope.process' },
  { value: 'port', labelKey: 'topology.scope.port' },
  { value: 'window', labelKey: 'topology.scope.window' },
  { value: 'project', labelKey: 'topology.scope.project' }
] as const satisfies ReadonlyArray<{
  value: ScopeValue
  labelKey: 'topology.scope.all' | 'topology.scope.process' | 'topology.scope.port' | 'topology.scope.window' | 'topology.scope.project'
}>

export function GraphSliceMenu({ scope, targetIdsText, depth, onScopeChange, onTargetIdsTextChange, onDepthChange }: GraphSliceMenuProps) {
  const { t } = useT()
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
      <label className="flex items-center gap-2">
        {t('topology.slice')}
        <select
          data-testid="graph-scope-menu"
          className="input-sm min-w-24 bg-surface-900 text-text-primary"
          value={scope}
          onChange={event => onScopeChange(event.target.value as ScopeValue)}
        >
          {SCOPES.map(item => <option key={item.value} value={item.value}>{t(item.labelKey)}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2">
        {t('topology.target')}
        <input
          data-testid="graph-target-ids"
          className="input-sm w-44 bg-surface-900 text-text-primary"
          placeholder="PID/port/hwnd/projectId"
          value={targetIdsText}
          onChange={event => onTargetIdsTextChange(event.target.value)}
        />
      </label>
      <label className="flex items-center gap-2">
        {t('topology.depth')}
        <input
          data-testid="graph-depth-input"
          className="input-sm w-16 bg-surface-900 text-text-primary"
          min={1}
          max={10}
          type="number"
          value={depth}
          onChange={event => onDepthChange(Math.max(1, Math.min(10, Number(event.target.value) || 1)))}
        />
      </label>
    </div>
  )
}
