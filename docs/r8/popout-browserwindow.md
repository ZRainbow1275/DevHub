# R8.B BrowserWindow Popout

## Current contract

Detachable panels use one implementation path:

`PanelDetachButton` -> `window.devhub.r8.panel.openPopout()` -> typed IPC ->
`R8RuntimeService` -> real Electron `BrowserWindow` -> shared renderer
`index.html` -> `PanelPopoutShell`.

The executable contract is defined by:

- `src/shared/schemas/r8-runtime.ts`
- `src/main/services/R8RuntimeService.ts`
- `src/main/ipc/r8RuntimeHandlers.ts`
- `src/preload/index.ts`
- `src/renderer/components/popout/PanelDetachButton.tsx`
- `src/renderer/components/popout/PanelPopoutShell.tsx`
- `src/renderer/components/popout/detachable-registry.ts`

There is no active local-float, focus overlay, monitor-toolbar, or port-specific
renderer/preload entry. Historical
`mode: floating`, `port-floating` handoffs, and drawer `slot: floating` values
remain parse-compatible only so persisted data can be sanitized one record at a
time; they are rejected for creation and dropped before runtime restoration.

## Canonical surfaces

`panelPopoutSurfaceSchema` is the source of truth for the 13 detachable
BrowserWindow surfaces:

1. `process`
2. `window`
3. `port-full`
4. `dashboard`
5. `topology`
6. `r8-ops`
7. `process-detail`
8. `window-detail`
9. `port-detail`
10. `ai-task-detail`
11. `dashboard-widget`
12. `monitor-full`
13. `drawer`

`BROWSER_POPOUT_LIMIT` is derived from
`panelPopoutSurfaceSchema.options.length`; it is not a separately maintained
constant. Opening the same strong surface/target identity recalls the existing
window instead of creating another BrowserWindow.

## Runtime and trust boundaries

- Every canonical surface loads the shared `index.html` entry with
  `r8PanelPopout=<surface>` and `r8Popout=<windowId>` query bindings.
- `PanelPopoutShell` validates the current window record, canonical surface,
  strong target identity, sender ownership, and handoff state before rendering.
- URL target bodies are ignored. Exact identity and handoff state come only from
  sender-bound `r8.popout.getSelfContext()`.
- New whole `process`, `window`, and `port-full` create requests use their canonical singleton
  targets; entity targets are accepted only by the corresponding detail surface.
- Entity detail windows bind process/window/port/AI task generations; weak or
  stale identities are not rebound to a different live entity.
- BrowserWindows use `sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`, and `webSecurity: true`. External window creation
  and non-app navigation are denied.
- The lifecycle IPC surface is `popout:create`, `popout:close`, `popout:list`,
  `popout:bridge-message`, `popout:pin`, `popout:save-bounds`,
  `popout:move-to-monitor`, and `popout:screen-event`.
- Records persist through `electron-store`. Startup sanitization drops only an
  invalid or retired record, deduplicates presentation keys, enforces the same
  13-window cap, and preserves unrelated valid BrowserWindow rows.
- Old local-float geometry in `popout-positions` is cleared. It has no active
  renderer or runtime consumer.
- Heartbeats, stale-bridge reaping, bounds/display migration, pinning,
  main-window close policy, and RSS monitoring operate on supported
  BrowserWindow records only.
- Release evidence waits for each surface's committed
  `panel-popout-content-ready` sentinel. A shell node or heartbeat alone is not
  accepted as proof that the real surface content rendered. Performance evidence
  accepts the second consecutive committed renderer frame only when the sentinel,
  native/content bounds, renderer viewport, visibility and required focus state
  agree. Recalling an already-open BrowserWindow is reported as
  `local.recallMs` / `discrete:local.recallMs`; the retired `local.focusMs` name
  does not describe this BrowserWindow-only lifecycle.

## Verification

Use current source tests rather than retired local-entry tests:

```bash
pnpm exec vitest run src/shared/schemas/r8-runtime.test.ts \
  src/main/services/PopoutPositionStore.test.ts \
  src/main/services/R8RuntimeService.test.ts \
  src/main/ipc/r8RuntimeHandlers.test.ts \
  src/preload/preloadContract.test.ts \
  src/renderer/components/popout/PanelDetachButton.test.tsx \
  src/renderer/components/popout/PanelPopoutShell.test.tsx \
  src/renderer/components/popout/detachable-registry.test.ts \
  --pool=forks --maxWorkers=1
pnpm typecheck
pnpm lint
pnpm check:zod-sot
pnpm build
node --check scripts/verify-release-electron-matrix.mjs
node scripts/verify-release-electron-matrix.mjs --self-test
```

Packaged Electron lifecycle, multi-display hardware behavior, and release
candidate selection remain separate runtime/release gates.
