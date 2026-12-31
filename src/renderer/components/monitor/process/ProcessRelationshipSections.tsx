import type { ProcessInfo, ProcessRelationship } from '@shared/types-extended'
import type { PopoutTarget } from '@shared/schemas/r8-runtime'
import { useT } from '../../../hooks/useT'
import i18n from '../../../i18n'
import { PortIcon, ProcessIcon, TreeIcon, WindowIcon } from '../../icons'

type ProcessTarget = Extract<PopoutTarget, { kind: 'process' }>

export function ProcessRelationshipSections({ relationship, canNavigate, onOpenProcess }: {
  relationship: ProcessRelationship
  canNavigate: boolean
  onOpenProcess: (target: ProcessTarget) => void
}) {
  const { t, locale } = useT()
  const processGroups = [
    { key: 'children', rows: relationship.children, label: 'monitor.process.detail.children' },
    { key: 'ancestors', rows: relationship.ancestors, label: 'monitor.process.detail.ancestors' },
    { key: 'siblings', rows: relationship.siblings, label: 'monitor.process.detail.siblings' },
  ] as const
  const ownPorts = relationship.relatedPorts.filter(port => port.pid === relationship.self.pid)
  const metric = (process: ProcessInfo, kind: 'cpu' | 'memory') => {
    const value = process[kind]
    return Number.isFinite(value) && (value > 0 || process.measurementAvailability?.[kind] === true)
      ? kind === 'cpu' ? `${value.toFixed(1)}%` : `${value} MB`
      : t('monitor.process.common.unavailable')
  }
  return (
    <div className="space-y-3" data-testid="process-relationships">
      <section data-testid="process-relationship-ports">
        <h5 className="mb-1 flex items-center gap-1 text-xs text-text-muted">
          <PortIcon size={12} className="text-gold" />
          {String(i18n.t('monitor.process.detail.boundPorts', { lng: locale, count: ownPorts.length }))}
        </h5>
        {ownPorts.map(port => (
          <div key={`${port.protocol}:${port.localAddress}:${port.port}:${port.pid}`} className="mb-1 flex items-center justify-between gap-2 border-l-2 border-gold bg-surface-900 px-3 py-2 text-xs radius-sm">
            <span className="font-mono text-gold">:{port.port} {port.protocol}</span>
            <span className="text-text-secondary">{port.state}</span>
          </div>
        ))}
        {ownPorts.length === 0 && <p className="text-xs text-text-muted">{t('common.noData')}</p>}
      </section>
      {processGroups.map(group => (
        <section key={group.key} data-testid={`process-relationship-${group.key}`}>
          <h5 className="mb-1 flex items-center gap-1 text-xs text-text-muted">
            {group.key === 'siblings' ? <ProcessIcon size={12} /> : <TreeIcon size={12} />}
            {String(i18n.t(group.label, { lng: locale, count: group.rows.length }))}
          </h5>
          <div className="space-y-1">
            {group.rows.map(process => {
              const generation = process.startTimeReal
              const available = canNavigate && Number.isSafeInteger(generation) && Number(generation) > 0
              return (
                <button
                  key={`${process.pid}:${generation}`}
                  type="button"
                  disabled={!available}
                  onClick={() => {
                    if (available) onOpenProcess({ kind: 'process', pid: process.pid, processStartedAt: Number(generation) })
                  }}
                  className="flex w-full min-w-0 items-center justify-between gap-2 border-l-2 border-surface-600 bg-surface-900 px-3 py-2 text-left text-xs hover:bg-surface-800 disabled:cursor-default disabled:opacity-60 radius-sm"
                  title={available ? process.name : t('popout.identityRequired')}
                >
                  <span className="flex min-w-0 items-center gap-2"><span className="font-mono text-text-muted">{process.pid}</span><span className="truncate text-text-primary">{process.name}</span></span>
                  <span className="flex flex-shrink-0 gap-2 font-mono text-text-secondary"><span>{metric(process, 'cpu')}</span><span>{metric(process, 'memory')}</span></span>
                </button>
              )
            })}
            {group.rows.length === 0 && <p className="text-xs text-text-muted">{t('common.noData')}</p>}
          </div>
        </section>
      ))}
      <section data-testid="process-relationship-windows">
        <h5 className="mb-1 flex items-center gap-1 text-xs text-text-muted">
          <WindowIcon size={12} className="text-success" />
          {String(i18n.t('monitor.process.detail.relatedWindows', { lng: locale, count: relationship.relatedWindows.length }))}
        </h5>
        {relationship.relatedWindows.map(window => (
          <div key={window.hwnd} className="mb-1 flex min-w-0 items-center justify-between gap-2 border-l-2 border-success bg-surface-900 px-3 py-2 text-xs radius-sm">
            <span className="truncate text-text-primary">{window.title || window.className}</span>
            <span className="flex-shrink-0 font-mono text-text-muted">{window.processName}</span>
          </div>
        ))}
        {relationship.relatedWindows.length === 0 && <p className="text-xs text-text-muted">{t('common.noData')}</p>}
      </section>
    </div>
  )
}
