# R8.B Port Independent Window

## Current contract

Port detail has one detachable presentation: a real Electron `BrowserWindow`
rendered through the shared `index.html` and `PanelPopoutShell` path.

- The port card/detail UI uses `PanelDetachButton -> r8.panel.openPopout`.
- Port-specific commands and runtime probes use
  `r8.port.openPopout({ port, pid, trigger })`.
- Both paths resolve the current scanner row to a canonical port target containing
  protocol, local address, port, and the owner process generation. A numeric port
  or URL query value is never sufficient authority.
- The renderer receives only opaque `r8Popout` and surface routing parameters.
  It hydrates the exact target from sender-bound `r8.popout.getSelfContext()`.
- Opening the same presentation key focuses the existing window. The shared
  BrowserWindow registry enforces the 13-surface cap and presentation-key
  uniqueness.
- A release-ready window commits
  `panel-popout-content-ready[data-r8-content-surface="port-detail"]` only after
  the real port detail reports content readiness.

## Retired paths

Renderer-local floating cards, hover/drag/context-menu float triggers, local
z-index allocation, local geometry memory, and the former port-specific
renderer/preload entries are retired. The authoritative retired path list is
executable in `scripts/check-no-feature-deletion.mjs`; that gate fails if any
path is restored.

`mode: 'floating'`, `port-floating` handoffs, and old local geometry remain
parseable only at persistence migration boundaries. Sanitization drops each
unsupported record independently and preserves unrelated valid BrowserWindow
records. Startup clears the obsolete geometry map in `popout-positions`,
including the former `default` migration row and malformed non-map data; no
current renderer or runtime consumer remains. No retired record is promoted into
another in-main floating surface.

## Trust and lifecycle boundaries

- `popout:create` and `port:popout-open` reject floating mode.
- New generic create requests require a structured target compatible with the
  requested surface. Port callers should prefer `r8.port.openPopout` so the main
  process performs live scanner resolution.
- A live sender-bound `port-full` singleton may resolve its first selected
  scanner row without a pre-owned exact target. Foreign or closed popouts are
  rejected; subsequent detail and release calls remain bound to the resolved
  protocol/address/port/owner-generation tuple.
- Pin, bounds, display migration, heartbeat/content-ready handoff, close, stale
  bridge cleanup, and RSS accounting operate on the canonical BrowserWindow
  record.
- The RSS benchmark revalidates the exact popout URL, surface sentinel, native
  content bounds, renderer viewport, and renderer PID immediately before both
  the three-window and final samples; open-time readiness is not reused as
  sampling proof.
- Closing the independent window does not terminate the owning process or port.

## Verification

```bash
pnpm exec vitest run src/shared/schemas/r8-runtime.test.ts \
  src/main/services/R8RuntimeService.test.ts \
  src/main/ipc/r8RuntimeHandlers.test.ts \
  src/preload/preloadContract.test.ts \
  src/renderer/components/popout/PanelPopoutShell.test.tsx \
  src/renderer/components/monitor/PortView.port-popout.test.tsx \
  --pool=forks --maxWorkers=1
pnpm check-no-feature-deletion
pnpm typecheck
pnpm lint
pnpm check:zod-sot
node --check scripts/bench-popout-bw-rss.mjs
node scripts/bench-popout-bw-rss.mjs --self-test
node --check scripts/verify-release-electron-matrix.mjs
node scripts/verify-release-electron-matrix.mjs --self-test
```

Packaged Electron lifecycle, hardware display migration, and RSS measurements
remain runtime/release gates and are not proven by source checks alone.
