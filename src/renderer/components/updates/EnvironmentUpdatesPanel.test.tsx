import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EnvironmentUpdateApi, EnvironmentUpdateOperation, EnvironmentUpdatePlan, EnvironmentUpdateSnapshot, EnvironmentUpdateTarget, UpdateCheck } from '@shared/schemas/environment-update'
import i18n from '../../i18n'
import { EnvironmentUpdatesPanel } from './EnvironmentUpdatesPanel'

const PLAN_ID = '00000000-0000-4000-8000-000000000001'
const OP_ID = '00000000-0000-4000-8000-000000000002'
const check = (status: UpdateCheck['status'] = 'pending', details: string[] = []): UpdateCheck => ({ status, reason: status === 'pending' ? 'host-check-pending' : null, checkedAt: null, details })
const target = (overrides: Partial<EnvironmentUpdateTarget> = {}): EnvironmentUpdateTarget => ({
  id: 'mcp-1', revision: 'target-r1', name: 'Local test MCP', kind: 'mcp', host: 'codex', scope: 'user',
  configPath: 'C:/fixture/config.toml', entryLocator: 'mcp_servers.fixture', assetPath: 'C:/fixture/original/server.js', canonicalAssetId: 'asset-1', linked: false,
  enabled: 'enabled', effective: 'possible', availability: 'available', reason: null, transport: 'stdio', ecosystem: 'npm',
  source: { kind: 'npm', identity: '@fixture/mcp', origin: 'https://registry.npmjs.org', private: false, updateMode: 'managed', reason: null },
  versions: { declared: '^1.0.0', locked: '1.0.0', installed: '1.0.0', upstream: '1.1.0', wanted: '1.1.0', checkedAt: 1700000000000, status: 'update-available', reason: null },
  discovery: check('passed'), hostCheck: check(), activeSession: { ...check(), reason: 'active-session-reconnect-pending' }, ...overrides
})
const makePlan = (overrides: Partial<EnvironmentUpdatePlan> = {}): EnvironmentUpdatePlan => ({
  id: PLAN_ID, targetId: 'mcp-1', revision: 'target-r1', version: '1.1.0', source: target().source, mode: 'npm-mcp', candidatePath: 'C:/fixture/candidate',
  download: ['GET https://registry.npmjs.org/@fixture/mcp -> C:/fixture/candidate'],
  execution: ['original command: node; argv: C:/fixture/original/server.js; cwd: C:/fixture/original'],
  activation: ['C:/fixture/config.toml: only mcp_servers.fixture'], checks: [{ id: 'protocol', title: 'MCP initialize/list' }], reason: null, createdAt: 1700000000001, ...overrides
})
const makeOperation = (phase: EnvironmentUpdateOperation['phase'], overrides: Partial<EnvironmentUpdateOperation> = {}): EnvironmentUpdateOperation => ({
  id: OP_ID, planId: PLAN_ID, targetId: 'mcp-1', title: 'Fixture candidate', phase, reason: null, startedAt: 1700000000002, finishedAt: null,
  download: check('passed'), candidate: check(phase === 'checked' || phase === 'activated' ? 'passed' : 'pending', ['candidate command: node; argv: C:/fixture/candidate/server.js; cwd: C:/fixture/candidate']),
  activation: check(phase === 'activated' ? 'passed' : 'pending'), hostCheck: check(), activeSession: { ...check(), reason: 'active-session-reconnect-pending' },
  changes: [{ path: 'C:/fixture/config.toml#mcp_servers.fixture', beforeHash: 'before-sha256', afterHash: 'after-sha256' }], ...overrides
})
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

function install(overrides: Partial<EnvironmentUpdateApi> = {}, targets: EnvironmentUpdateTarget[] = [target()], operations: EnvironmentUpdateOperation[] = []) {
  let state: EnvironmentUpdateSnapshot = { revision: 1, scannedAt: 1700000000000, preferences: { automatic: false, consentedAt: null, lastCheckedAt: null }, metadataRunning: false, targets, operations, warnings: [] }
  const set = (patch: Partial<EnvironmentUpdateSnapshot>) => { state = { ...state, ...patch, revision: state.revision + 1 }; return structuredClone(state) }
  const api = {
    inventory: vi.fn<EnvironmentUpdateApi['inventory']>(async () => structuredClone(state)),
    check: vi.fn<EnvironmentUpdateApi['check']>(async () => set({ preferences: { ...state.preferences, consentedAt: 1700000000010, lastCheckedAt: 1700000000010 } })),
    setAutomatic: vi.fn<EnvironmentUpdateApi['setAutomatic']>(async ({ enabled }) => set({ metadataRunning: enabled, preferences: { ...state.preferences, automatic: enabled, consentedAt: 1700000000010 } })),
    plan: vi.fn<EnvironmentUpdateApi['plan']>(async () => makePlan()),
    prepare: vi.fn<EnvironmentUpdateApi['prepare']>(async () => { const op = makeOperation('candidate-ready'); set({ operations: [op] }); return op }),
    verify: vi.fn<EnvironmentUpdateApi['verify']>(async () => { const op = makeOperation('checked'); set({ operations: [op] }); return op }),
    activate: vi.fn<EnvironmentUpdateApi['activate']>(async () => { const op = makeOperation('activated'); set({ operations: [op], targets: [target({ revision: 'target-r2' })] }); return op }),
    recheck: vi.fn<EnvironmentUpdateApi['recheck']>(async () => set({})),
    cancel: vi.fn<EnvironmentUpdateApi['cancel']>(async ({ operationId }) => set(operationId === 'metadata' ? { metadataRunning: false } : { operations: [makeOperation('cancelled')] })),
    recover: vi.fn<EnvironmentUpdateApi['recover']>(async () => set({ operations: [makeOperation('restored')] }))
  } satisfies EnvironmentUpdateApi
  Object.assign(api, overrides)
  window.devhub = { environmentUpdates: api } as unknown as typeof window.devhub
  return { api, set }
}
function mount() { return render(<I18nextProvider i18n={i18n}><EnvironmentUpdatesPanel /></I18nextProvider>) }
async function selectAndPlan() {
  fireEvent.click(await screen.findByTestId('updates-target-mcp-1'))
  fireEvent.click(screen.getByTestId('updates-plan'))
  await screen.findByTestId('updates-plan-review')
}

beforeEach(() => { vi.clearAllMocks() })

it('keeps the unversioned managed plan read-only until checking versions', async () => {
  const unversioned = target({ versions: { ...target().versions, upstream: null, wanted: null, checkedAt: null, status: 'unchecked' } })
  const { api, set } = install({}, [unversioned]); mount()
  api.plan.mockResolvedValueOnce(makePlan({ version: null, candidatePath: null, download: [] }))
  api.check.mockImplementationOnce(async () => set({ targets: [target()] }))
  await selectAndPlan()
  const noVersion = screen.getByTestId('updates-plan-review')
  expect(within(noVersion).getByTestId('updates-plan-version')).toHaveTextContent(i18n.t('common.unknown'))
  expect(within(noVersion).getByTestId('updates-plan-path')).toHaveTextContent(i18n.t('common.none'))
  expect(noVersion).not.toHaveTextContent(/\bnull\b/)
  expect(within(noVersion).getByTestId('updates-plan-record')).not.toHaveAttribute('open')
  expect(within(noVersion).getByTestId('updates-plan-record')).toHaveTextContent(PLAN_ID)
  expect(within(noVersion).getByTestId('updates-plan-record')).toHaveTextContent('target-r1')
  expect(screen.getByTestId('updates-plan-metadata-required')).toHaveTextContent(i18n.t('updates.metadata.requiredForPlan'))
  expect(screen.getByTestId('updates-download-consent')).toBeDisabled()
  expect(screen.getByTestId('updates-prepare')).toBeDisabled()
  expect(api.check).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId('updates-metadata-consent'))
  fireEvent.click(screen.getByTestId('updates-metadata-check'))
  await waitFor(() => expect(screen.queryByTestId('updates-plan-review')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByTestId('updates-plan')).toBeEnabled())
  fireEvent.click(screen.getByTestId('updates-plan'))
  const review = await screen.findByTestId('updates-plan-review')
  expect(within(review).queryByTestId('updates-plan-metadata-required')).not.toBeInTheDocument()
  expect(within(review).getByTestId('updates-plan-version')).toHaveTextContent('1.1.0')
  expect(within(review).getByTestId('updates-plan-path')).toHaveTextContent('C:/fixture/candidate')
  expect(screen.getByTestId('updates-download-consent')).toBeEnabled()
  expect(screen.getByTestId('updates-prepare')).toBeDisabled()
  expect(api.prepare).not.toHaveBeenCalled()
})

it.each(['http', 'sse'] as const)('reviews a private %s MCP as a diagnostic, then requires explicit recheck consent', async transport => {
  const origin = 'http://[::1]:5455/mcp'
  const remote = target({
    transport, assetPath: null, canonicalAssetId: null, ecosystem: null,
    source: { kind: 'remote', identity: null, origin, private: true, updateMode: 'diagnostic', reason: 'external-update-required' },
    versions: { declared: null, locked: null, installed: null, upstream: null, wanted: null, checkedAt: null, status: 'unchecked', reason: null }
  })
  const { api, set } = install({}, [remote]); mount()
  api.plan.mockResolvedValueOnce(makePlan({
    mode: 'remote-probe', source: remote.source, version: null, candidatePath: null,
    download: [], execution: [`transport:${transport}`], activation: [], checks: [], reason: 'external-update-required'
  }))
  api.recheck.mockImplementationOnce(async () => set({
    targets: [{ ...remote, discovery: { ...check('failed', ['connect:EACCES']), reason: 'offline' } }]
  }))
  await selectAndPlan()
  const review = screen.getByTestId('updates-plan-review')
  expect(within(review).getByTestId('updates-plan-version')).toHaveTextContent(i18n.t('common.none'))
  expect(within(review).getByTestId('updates-plan-path')).toHaveTextContent(i18n.t('common.none'))
  expect(screen.getByTestId('updates-diagnostic-endpoint')).toHaveTextContent(origin)
  expect(screen.queryByTestId('updates-versions')).not.toBeInTheDocument()
  expect(screen.queryByTestId('updates-plan-metadata-required')).not.toBeInTheDocument()
  expect(screen.queryByTestId('updates-download-consent')).not.toBeInTheDocument()
  expect(screen.queryByTestId('updates-activate')).not.toBeInTheDocument()
  expect(screen.getByTestId('updates-recheck')).toBeDisabled()
  expect(api.recheck).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId('updates-recheck-consent'))
  fireEvent.click(screen.getByTestId('updates-recheck'))
  await waitFor(() => expect(api.recheck).toHaveBeenCalledExactlyOnceWith({ targetId: 'mcp-1', revision: 'target-r1', allowExecute: true, checkIds: [] }))
  expect(within(screen.getByTestId('updates-target-detail')).getByText('connect:EACCES')).toBeInTheDocument()
  expect(api.check).not.toHaveBeenCalled()
  expect(api.prepare).not.toHaveBeenCalled()
  expect(api.verify).not.toHaveBeenCalled()
})

it('inventories offline by default and never infers unknown versions/source as current', async () => {
  const unknown = target({ source: { kind: 'unknown', identity: null, origin: null, private: false, updateMode: 'diagnostic', reason: 'unknown-source' }, versions: { declared: null, locked: null, installed: null, upstream: null, wanted: null, checkedAt: null, status: 'unknown', reason: 'unknown-source' } })
  const { api } = install({}, [unknown]); mount()
  fireEvent.click(await screen.findByTestId('updates-target-mcp-1'))
  expect(api.inventory).toHaveBeenCalledTimes(1)
  expect(api.check).not.toHaveBeenCalled()
  expect(api.setAutomatic).not.toHaveBeenCalled()
  expect(screen.getByTestId('updates-automatic')).not.toBeChecked()
  expect(screen.getByTestId('updates-metadata-check')).toBeDisabled()
  expect(screen.getByTestId('updates-plan')).toBeDisabled()
  expect(screen.getByTestId('updates-target-detail')).toHaveTextContent('unknown-source')
  expect(screen.getByTestId('updates-versions').textContent).not.toContain('1.0.0')
  fireEvent.click(screen.getByTestId('updates-readonly'))
  await waitFor(() => expect(api.recheck).toHaveBeenCalledWith({ targetId: 'mcp-1', revision: 'target-r1', allowExecute: false, checkIds: [] }))
  expect(api.prepare).not.toHaveBeenCalled()
})

it('requires first metadata-only consent, allows off/cancel during a pending query, and ignores its stale result', async () => {
  const query = deferred<EnvironmentUpdateSnapshot>()
  const { api, set } = install({ check: vi.fn(() => query.promise) }); mount()
  await screen.findByTestId('updates-target-mcp-1')
  fireEvent.click(screen.getByTestId('updates-metadata-consent'))
  fireEvent.click(screen.getByTestId('updates-automatic'))
  await waitFor(() => expect(screen.getByTestId('updates-automatic')).toBeChecked())
  expect(api.setAutomatic).toHaveBeenCalledWith({ enabled: true, confirmMetadataOnly: true })
  fireEvent.click(screen.getByTestId('updates-metadata-check'))
  await waitFor(() => expect(api.check).toHaveBeenCalledWith({ consentMetadataOnly: true }))
  fireEvent.click(screen.getByTestId('updates-automatic'))
  await waitFor(() => expect(screen.getByTestId('updates-automatic')).not.toBeChecked())
  expect(api.setAutomatic).toHaveBeenLastCalledWith({ enabled: false, confirmMetadataOnly: false })
  fireEvent.click(screen.getByTestId('updates-metadata-cancel'))
  await waitFor(() => expect(api.cancel).toHaveBeenCalledWith({ operationId: 'metadata' }))
  const older = set({ preferences: { automatic: true, consentedAt: 1, lastCheckedAt: 1 } }); older.revision = 1
  await act(async () => query.resolve(older))
  expect(screen.getByTestId('updates-automatic')).not.toBeChecked()
  expect(api.prepare).not.toHaveBeenCalled()
})

it('reviews actual scopes and main-selected checks with separate download, execute and activate grants', async () => {
  const { api } = install(); mount(); await selectAndPlan()
  const review = screen.getByTestId('updates-plan-review')
  expect(review).toHaveTextContent('https://registry.npmjs.org/@fixture/mcp')
  expect(review).toHaveTextContent('original command: node')
  expect(screen.getByTestId('updates-prepare')).toBeDisabled()
  fireEvent.click(screen.getByTestId('updates-download-consent'))
  fireEvent.click(screen.getByTestId('updates-prepare'))
  await waitFor(() => expect(review).toHaveTextContent('candidate command: node'))
  expect(api.prepare).toHaveBeenCalledWith({ planId: PLAN_ID, allowDownload: true })
  expect(screen.getByTestId(`updates-cancel-${OP_ID}`)).toBeEnabled()
  expect(api.verify).not.toHaveBeenCalled()
  expect(screen.getByTestId('updates-verify')).toBeDisabled()
  fireEvent.click(screen.getByTestId('updates-check-protocol'))
  fireEvent.click(screen.getByTestId('updates-execution-consent'))
  fireEvent.click(screen.getByTestId('updates-verify'))
  await waitFor(() => expect(screen.getByTestId('updates-activation-consent')).toBeEnabled())
  expect(api.verify).toHaveBeenCalledWith({ planId: PLAN_ID, allowExecute: true, checkIds: ['protocol'] })
  expect(screen.getByTestId('updates-change-review')).toHaveTextContent('before-sha256 → after-sha256')
  expect(api.activate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTestId('updates-activation-consent'))
  fireEvent.click(screen.getByTestId('updates-activate'))
  await waitFor(() => expect(screen.queryByTestId('updates-plan-review')).not.toBeInTheDocument())
  expect(api.activate).toHaveBeenCalledWith({ planId: PLAN_ID, confirm: true })
  const operations = screen.getByTestId('updates-operations')
  expect(operations).toHaveTextContent('activated')
  expect(operations).toHaveTextContent('host-check-pending')
  expect(operations).toHaveTextContent('active-session-reconnect-pending')
  expect(operations.textContent).not.toContain('host-verified')
  expect(screen.getByTestId('updates-boundary')).toBeVisible()
  expect(api.recheck).not.toHaveBeenCalled()
  expect(Object.keys(api.prepare.mock.calls[0][0])).toEqual(['planId', 'allowDownload'])
})

it('requires a fresh main plan and separate original-target execution consent after activation', async () => {
  const { api } = install({ plan: vi.fn(async () => makePlan({ revision: 'target-r2', execution: ['original command: node; argv: C:/fixture/new-active/server.js; cwd: C:/fixture/new-active'] })) }, [target({ revision: 'target-r2', assetPath: 'C:/fixture/new-active/server.js' })], [makeOperation('activated')])
  mount(); fireEvent.click(await screen.findByTestId('updates-target-mcp-1'))
  expect(screen.queryByTestId('updates-recheck')).not.toBeInTheDocument()
  fireEvent.click(screen.getByTestId('updates-plan')); await screen.findByTestId('updates-plan-review')
  expect(api.plan).toHaveBeenCalledWith({ targetId: 'mcp-1', revision: 'target-r2' })
  expect(screen.getByTestId('updates-plan-review')).toHaveTextContent('C:/fixture/new-active/server.js')
  expect(screen.getByTestId('updates-recheck')).toBeDisabled()
  fireEvent.click(screen.getByTestId('updates-check-protocol'))
  fireEvent.click(screen.getByTestId('updates-recheck-consent'))
  fireEvent.click(screen.getByTestId('updates-recheck'))
  await waitFor(() => expect(api.recheck).toHaveBeenCalledWith({ targetId: 'mcp-1', revision: 'target-r2', allowExecute: true, checkIds: ['protocol'] }))
  expect(screen.getByTestId('updates-target-detail')).toHaveTextContent('active-session-reconnect-pending')
})

it('renders a fresh-host-only pass without promoting file activation or the original active session', async () => {
  const session = { ...check(), reason: 'active-session-reconnect-pending' as const }
  const hostCheck = check('passed', ['Codex isolated fresh host: 0.160.0', 'Original active session: not reconnected; no model turn/tool/script execution'])
  const op = makeOperation('host-verified', { planId: '00000000-0000-4000-8000-000000000003', title: 'Current target fresh-host check', download: check('not-applicable'), candidate: check('not-applicable'), activation: check('not-applicable'), hostCheck, activeSession: session, changes: [] })
  const { api } = install({}, [target({ hostCheck, activeSession: session })], [op])
  mount(); await selectAndPlan()
  const operations = screen.getByTestId('updates-operations')
  expect(operations).toHaveTextContent('host-verified')
  expect(operations).toHaveTextContent('Original active session: not reconnected')
  expect(operations).toHaveTextContent('active-session-reconnect-pending')
  expect(operations.querySelectorAll('[data-status="not-applicable"]')).toHaveLength(3)
  expect(operations.querySelectorAll('[data-status="passed"]')).toHaveLength(1)
  expect(operations.querySelector('[data-status="pending"] code')).not.toHaveClass('text-success')
  expect(operations.querySelector('[data-status="not-applicable"] code')).not.toHaveClass('text-success')
  expect(screen.getByTestId('updates-activate')).toBeDisabled()
  expect(screen.queryByTestId(`updates-recover-${OP_ID}`)).not.toBeInTheDocument()
  expect(screen.getByTestId('updates-boundary')).toBeVisible()
  expect(api.activate).not.toHaveBeenCalled()
  expect(api.recover).not.toHaveBeenCalled()
})

it('keeps external/wrapper targets read-only instead of inventing an executable updater', async () => {
  const { api } = install({ plan: vi.fn(async () => makePlan({ mode: 'external', reason: 'wrapper-unsupported', candidatePath: null, download: [], activation: [] })) })
  mount(); await selectAndPlan()
  expect(screen.getByTestId('updates-plan-review')).toHaveTextContent('wrapper-unsupported')
  expect(screen.getByTestId('updates-prepare')).toBeDisabled()
  expect(screen.getByTestId('updates-execution-consent')).toBeDisabled()
  expect(screen.getByTestId('updates-recheck-consent')).toBeDisabled()
  expect(api.prepare).not.toHaveBeenCalled()
  expect(api.verify).not.toHaveBeenCalled()
})

it('can cancel owned work while its request is pending and recover only after hash review and consent', async () => {
  const pending = deferred<EnvironmentUpdateOperation>()
  const { api, set } = install({ prepare: vi.fn(() => { set({ operations: [makeOperation('preparing')] }); return pending.promise }) })
  mount(); await selectAndPlan(); fireEvent.click(screen.getByTestId('updates-download-consent')); fireEvent.click(screen.getByTestId('updates-prepare'))
  fireEvent.click(screen.getByTestId('updates-inventory')) // Busy refresh cannot dispatch another action.
  expect(api.inventory).toHaveBeenCalledTimes(1)
  // Read-only inventory polling exposes cancellable main-owned work without replacing its owner.
  fireEvent.click(await screen.findByTestId(`updates-cancel-${OP_ID}`, {}, { timeout: 3500 }))
  await waitFor(() => expect(api.cancel).toHaveBeenCalledWith({ operationId: OP_ID }))
  await act(async () => { pending.resolve(makeOperation('cancelled')) })
  set({ operations: [makeOperation('recovery-pending', { reason: 'recovery-pending' })] })
  fireEvent.click(screen.getByTestId('updates-inventory'))
  const recover = await screen.findByTestId(`updates-recover-${OP_ID}`)
  expect(recover).toBeDisabled()
  expect(screen.getByTestId('updates-operations')).toHaveTextContent('before-sha256 → after-sha256')
  fireEvent.click(screen.getByTestId(`updates-recover-consent-${OP_ID}`)); fireEvent.click(recover)
  await waitFor(() => expect(api.recover).toHaveBeenCalledWith({ operationId: OP_ID, confirm: true }))
  expect(screen.getByTestId('updates-operations')).toHaveTextContent('restored')
})

it('bounds a large inventory and filters locally without transmitting user text, paths, argv or URLs', async () => {
  const rows = Array.from({ length: 80 }, (_, index) => target({ id: `mcp-${index}`, name: `MCP ${index}` }))
  const { api } = install({}, rows); mount()
  await screen.findByTestId('updates-target-mcp-0')
  expect(within(screen.getByTestId('updates-inventory-list')).getAllByRole('button')).toHaveLength(25)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'MCP 79' } })
  expect(within(screen.getByTestId('updates-inventory-list')).getAllByRole('button')).toHaveLength(1)
  expect(screen.getByTestId('updates-target-mcp-79')).toBeInTheDocument()
  expect(api.inventory).toHaveBeenCalledTimes(1)
  expect(api.plan).not.toHaveBeenCalled()
  expect(api.check).not.toHaveBeenCalled()
  expect(document.querySelectorAll('input:not([type=checkbox]):not([type=search])')).toHaveLength(0)
})

it('revokes an old recovery consent before retrying a candidate with the same main operation id', async () => {
  const { api, set } = install({}, [target()], [makeOperation('failed')])
  mount(); await selectAndPlan()
  fireEvent.click(screen.getByTestId(`updates-recover-consent-${OP_ID}`))
  expect(screen.getByTestId(`updates-recover-${OP_ID}`)).toBeEnabled()
  fireEvent.click(screen.getByTestId('updates-download-consent'))
  fireEvent.click(screen.getByTestId('updates-prepare'))
  await waitFor(() => expect(api.prepare).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.getByTestId('updates-inventory')).toBeEnabled())
  set({ operations: [makeOperation('failed', { changes: [{ path: 'C:/fixture/new-entry', beforeHash: 'new-before', afterHash: 'new-after' }] })] })
  fireEvent.click(screen.getByTestId('updates-inventory'))
  await waitFor(() => expect(screen.getByTestId('updates-operations')).toHaveTextContent('new-before → new-after'))
  const consent = await screen.findByTestId(`updates-recover-consent-${OP_ID}`)
  expect(consent).not.toBeChecked()
  expect(screen.getByTestId(`updates-recover-${OP_ID}`)).toBeDisabled()
})

it('exposes owned candidate cleanup for recovery-pending with an empty original change journal', async () => {
  const { api } = install({}, [target()], [makeOperation('recovery-pending', { reason: 'recovery-pending', changes: [], activation: check('empty') })])
  mount(); await screen.findByTestId('updates-target-mcp-1')
  const recover = screen.getByTestId(`updates-recover-${OP_ID}`)
  expect(recover).toBeDisabled()
  expect(screen.getByTestId('updates-operations')).toHaveTextContent('C:/fixture/candidate/server.js')
  expect(screen.getByTestId(`updates-recover-scope-${OP_ID}`)).toHaveTextContent('changes: []')
  fireEvent.click(screen.getByTestId(`updates-recover-consent-${OP_ID}`))
  fireEvent.click(recover)
  await waitFor(() => expect(api.recover).toHaveBeenCalledWith({ operationId: OP_ID, confirm: true }))
  expect(api.activate).not.toHaveBeenCalled()
  expect(api.prepare).not.toHaveBeenCalled()
})

it.each(['checked', 'failed'] as const)('keeps the terminal %s read-only receipt free of package controls', async phase => {
  const absent = check('not-applicable')
  install({}, [target()], [makeOperation(phase, {
    download: absent, candidate: absent, activation: absent, changes: []
  })])
  mount()
  await screen.findByTestId('updates-target-mcp-1')
  const operations = screen.getByTestId('updates-operations')
  const history = within(operations)
  expect(history.getByText(i18n.t('updates.stage.host'))).toBeInTheDocument()
  expect(operations.querySelectorAll('[data-status="not-applicable"]')).toHaveLength(3)
  expect(history.queryByTestId(`updates-cancel-${OP_ID}`)).not.toBeInTheDocument()
  expect(history.queryByTestId(`updates-recover-${OP_ID}`)).not.toBeInTheDocument()
})
