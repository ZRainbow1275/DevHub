import type { GraphKind } from '@shared/schemas/r8-runtime'
import { useT } from '../../hooks/useT'

interface GraphKindSwitcherProps {
  value: GraphKind
  onChange: (value: GraphKind) => void
}

const GRAPH_KIND_OPTIONS = [
  { value: 'network-topology', labelKey: 'topology.kind.network' },
  { value: 'neural-relationship', labelKey: 'topology.kind.neural' },
  { value: 'flow', labelKey: 'topology.kind.flow' }
] as const satisfies ReadonlyArray<{ value: GraphKind; labelKey: 'topology.kind.network' | 'topology.kind.neural' | 'topology.kind.flow' }>

export function GraphKindSwitcher({ value, onChange }: GraphKindSwitcherProps) {
  const { t } = useT()
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('topology.graphKind', 'Graph kind')}>
      {GRAPH_KIND_OPTIONS.map(option => (
        <button
          key={option.value}
          type="button"
          data-testid={`graph-kind-${option.value}`}
          aria-pressed={value === option.value}
          className={`px-3 py-1.5 text-xs font-semibold uppercase tracking-wider transition-all radius-sm ${value === option.value ? 'bg-accent text-surface-950' : 'border border-surface-700 bg-surface-900 text-text-secondary hover:border-accent hover:text-text-primary'}`}
          onClick={() => onChange(option.value)}
        >
          {t(option.labelKey)}
        </button>
      ))}
    </div>
  )
}
