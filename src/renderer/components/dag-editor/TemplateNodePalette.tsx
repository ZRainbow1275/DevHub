import type { NodeTemplate } from '@shared/schemas/r8-runtime'
import { useT } from '../../hooks/useT'

interface TemplateNodePaletteProps {
  canInsert: boolean
  canSaveSelected: boolean
  onInsert: () => void
  onSaveSelected: () => void
  onSelectTemplate: (templateId: string) => void
  selectedTemplateId: string
  templates: NodeTemplate[]
}

function templatesBySource(templates: readonly NodeTemplate[], source: NodeTemplate['source']): NodeTemplate[] {
  return templates.filter(template => template.source === source)
}

function templateDisplayName(template: NodeTemplate, t: ReturnType<typeof useT>['t']): string {
  switch (template.id) {
    case 'builtin-code-review': return t('dag.templatePalette.builtin.codeReview', 'Code review')
    case 'builtin-write-tests': return t('dag.templatePalette.builtin.writeTests', 'Write tests')
    case 'builtin-fix-bug': return t('dag.templatePalette.builtin.fixBug', 'Fix bug')
    case 'builtin-commit': return t('dag.templatePalette.builtin.commit', 'Commit')
    case 'builtin-pr-description': return t('dag.templatePalette.builtin.prDescription', 'PR description')
    default: return template.name
  }
}

export function TemplateNodePalette({
  canInsert,
  canSaveSelected,
  onInsert,
  onSaveSelected,
  onSelectTemplate,
  selectedTemplateId,
  templates
}: TemplateNodePaletteProps) {
  const { t } = useT()
  const builtinTemplates = templatesBySource(templates, 'builtin')
  const userTemplates = templatesBySource(templates, 'user')
  const counts = t('dag.templatePalette.counts', '{{builtin}} builtin / {{user}} user')
    .replace('{{builtin}}', String(builtinTemplates.length))
    .replace('{{user}}', String(userTemplates.length))

  return (
    <section aria-label={t('dag.templatePalette.aria', 'Template node palette')} className="space-y-2 border border-surface-800 bg-surface-950 p-3 radius-md" data-testid="template-node-palette">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-bold uppercase text-text-muted">{t('dag.templatePalette.eyebrow', 'Template Nodes')}</div>
          <div className="text-xs text-text-muted">{counts}</div>
        </div>
        <button type="button" className="btn-secondary" disabled={!canSaveSelected} onClick={onSaveSelected}>{t('dag.templatePalette.saveSelected', 'Save selected as template')}</button>
      </div>

      <div className="grid gap-2 lg:grid-cols-[1fr_auto]">
        <select aria-label={t('dag.templatePalette.node', 'Node template')} className="border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-text-primary radius-sm" value={selectedTemplateId} onChange={event => onSelectTemplate(event.currentTarget.value)}>
          <option value="">{t('dag.templatePalette.select', 'Select a template')}</option>
          {builtinTemplates.length > 0 && (
            <optgroup label={t('dag.templatePalette.builtinGroup', 'Built-in templates')}>
              {builtinTemplates.map(template => <option key={template.id} value={template.id}>{templateDisplayName(template, t)}</option>)}
            </optgroup>
          )}
          {userTemplates.length > 0 && (
            <optgroup label={t('dag.templatePalette.userGroup', 'User templates')}>
              {userTemplates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
            </optgroup>
          )}
        </select>
        <button type="button" className="btn-secondary" disabled={!canInsert} onClick={onInsert}>{t('dag.templatePalette.insert', 'Insert template')}</button>
      </div>

      <div className="flex flex-wrap gap-2" aria-label={t('dag.templatePalette.builtinQuickPicks', 'Builtin template quick picks')}>
        {builtinTemplates.map(template => (
          <button
            key={template.id}
            type="button"
            className={selectedTemplateId === template.id ? 'btn-primary' : 'btn-secondary'}
            onClick={() => onSelectTemplate(template.id)}
          >
            {templateDisplayName(template, t)}
          </button>
        ))}
      </div>
    </section>
  )
}
