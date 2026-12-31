import { useState } from 'react'
import { CopyIcon, EyeIcon } from '../../icons'
import { useT } from '../../../hooks/useT'
import { useToast } from '../../ui/Toast'
import { isSensitiveProcessEnvironmentName } from './processProbePresentation'

export function ProcessEnvironmentVariableRow({ name, value }: { name: string; value: string }) {
  const { showToast } = useToast()
  const { t } = useT()
  const sensitive = isSensitiveProcessEnvironmentName(name)
  const [revealed, setRevealed] = useState(false)
  const displayValue = sensitive && !revealed ? '********' : value

  const handleCopy = async () => {
    await navigator.clipboard.writeText(`${name}=${value}`)
    showToast('success', t('monitor.process.detail.drawer.copied'))
  }

  return (
    <div className="flex items-start gap-2 bg-surface-900 px-3 py-1.5 border-l-2 border-surface-600 hover:bg-surface-800 radius-sm">
      <span className="text-xs font-mono font-bold text-accent flex-shrink-0 min-w-[120px] max-w-[200px] truncate" title={name}>
        {name}
      </span>
      <span className="text-xs font-mono text-text-secondary break-all flex-1">{displayValue}</span>
      <div className="flex items-center gap-1 flex-shrink-0">
        {sensitive && (
          <button
            type="button"
            onClick={() => setRevealed(value => !value)}
            className="text-text-muted hover:text-text-primary transition-colors"
            title={revealed ? t('monitor.process.detail.drawer.hideValue') : t('monitor.process.detail.drawer.showValue')}
          >
            <EyeIcon size={12} />
          </button>
        )}
        <button
          type="button"
          onClick={() => { void handleCopy() }}
          className="text-text-muted hover:text-text-primary transition-colors"
          title={t('monitor.process.detail.drawer.copy')}
        >
          <CopyIcon size={12} />
        </button>
      </div>
    </div>
  )
}
