# R9 Console Bridge

## Scope

This document records the current implementation truth for the ConsoleBridge half of `prompts/0602/03-spec-external-terminal-launcher.md §5.2`.

ConsoleBridge reads and injects into external terminal windows DevHub does not own. Because `AttachConsole(pid)` replaces the caller's console, the attach work runs inside a dedicated Electron utility process, isolated from the main process and globally serialized so concurrent `FreeConsole`/`AttachConsole` calls never cross-talk. The native work uses `koffi` Win32 FFI against `kernel32.dll` and `user32.dll`. Every failure path degrades (koffi missing, attach failed, target dead, utility process crash) and never throws.

Feature flag: `R9.console.bridge` (default ON; degrades to title-only when unavailable).

## Current R9 Evidence Pointer

This document is included in the R9 doc-pointer sync guard. Current doc-pointer artifact `artifacts/r9-doc-pointer-sync/2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json` must report `checkedDocuments=14`, `checkedArtifacts=11`, and `docPointerSelfTestCaseCount=69`. The linked current owner evidence pointer is `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`, operator-readiness proof is `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json`, no-window suite is `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`, open-gate contract sync is `artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json`, and final readiness is `artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json` with `readyToClaimR9Complete=false` and `openGateCount=1`. This is pointer/readiness evidence only and does not close the one remaining product gate.

## Architecture

- Main-process client: `src/main/services/console-bridge/ConsoleBridgeClient.ts`. Spawns and supervises the utility process, exposes `probe()` / `readTail()` / `inject()` with per-op timeouts, and restarts with backoff.
- Utility-process entry: `src/console-bridge-process/main.ts`. Receives RPC over the `utilityProcess` parentPort, serializes ops behind a mutex, and calls the native bridge.
- Native bindings: `src/main/services/console-bridge/consoleNative.ts`. Lazy koffi load + Win32 calls.
- Key records: `src/main/services/console-bridge/consoleKeyRecords.ts`. Builds `INPUT_RECORD` key down/up pairs (ASCII / CJK / Enter).
- RPC protocol schema: `src/shared/schemas/console-bridge-rpc.ts` (`consoleBridgeRpcRequestSchema` / `consoleBridgeRpcResponseSchema`).

## Data Model

Source of truth: `src/shared/schemas/external-terminal.ts`.

- `consoleReadRequestSchema`: `{ pid, lines (1..500, default 80), maxChars (default 20000) }`.
- `consoleReadResultSchema`: `{ ok, pid, text?, lineCount?, attached, degradedTo? ('title-only' | 'unavailable'), error? }`.
- `consoleInjectRequestSchema`: `{ pid, text, appendEnter (default true), charDelayMs (default 5) }`.
- `consoleInjectResultSchema`: `{ ok, pid, charsWritten?, error?, errorKind? }`; `consoleInjectErrorKindSchema` = `attach_failed | write_failed | invalid_input | target_dead | bridge_unavailable`.
- `consoleProbeResultSchema`: `{ available, koffiLoaded, bridgeMode ('resident' | 'per-op-spawn'), degradedTo?, reason?, checkedAt }`.

## Read Tail Flow

`consoleNative.readTail(pid, lines, maxChars)`:

1. `isTargetAlive(pid)` via `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` + `GetExitCodeProcess == STILL_ACTIVE`; a dead target returns `E_TARGET_DEAD`.
2. `FreeConsole()` then `AttachConsole(pid)`; a failed attach returns `E_ATTACH_FAILED`.
3. `CreateFileW("CONOUT$", GENERIC_READ|GENERIC_WRITE, ...)` — NOT `GetStdHandle`, because after attach the std handles may lack write access or be unrefreshed. An invalid handle returns `E_CONOUT_OPEN`.
4. `GetConsoleScreenBufferInfo` yields the screen buffer size (`dwSize.X/Y`). `computeBufferRowRange(dwSize.Y, lines)` selects the bottom-most rows of the screen buffer, not just `srWindow.Top..Bottom`.
5. Each selected row is read with `ReadConsoleOutputCharacterW`; the text is trimmed, tail-limited to `lines`, and capped at `maxChars`. `FreeConsole()` runs in `finally`.

The reader captures the bottom of the console screen buffer, including rows that have scrolled above the visible viewport but remain inside `dwSize.Y`. Content that has rolled out of the screen buffer is still unavailable.

## Inject Flow (background, no focus steal)

`consoleNative.inject(pid, text, appendEnter, charDelayMs)`:

1. Validate input / target-alive (`invalid_input` / `target_dead`).
2. `FreeConsole()` then `AttachConsole(pid)` (`attach_failed`).
3. `CreateFileW("CONIN$", GENERIC_READ|GENERIC_WRITE, ...)` (NOT `GetStdHandle`; `E_CONIN_OPEN` -> `write_failed`).
4. `buildTextKeyRecords()` builds per-char down/up `INPUT_RECORD` pairs. ASCII chars resolve vk via `VkKeyScanW` + scan via `MapVirtualKeyW`; the Enter path uses `VK_RETURN`; CJK chars (where `VkKeyScanW` returns -1, surfaced as `0xffff`) take the Unicode path with `vk=0, scan=0, UnicodeChar=ch` — this is how the default request-continue text `请继续` is injected.
5. `WriteConsoleInputW` writes each pair, sleeping `charDelayMs` between chars so the target's `ReadConsoleInputW` can drain. `appendEnter` writes a trailing Enter. `FreeConsole()` runs in `finally`.

The injection writes into the target console's input queue and does not change `GetForegroundWindow`, so it does not steal focus.

## Client Supervision

`ConsoleBridgeClient` (`ConsoleBridgeClient.ts`):

- Registering the IPC handlers leaves the bridge idle. The first supported console request starts the utility process if the flag is ON, and resident mode reuses it for later requests.
- Per-op timeouts: read 5s (`DEFAULT_READ_TIMEOUT_MS`), inject 8s (`DEFAULT_INJECT_TIMEOUT_MS`), probe 4s.
- On utility-process exit, pending RPCs resolve with `E_BRIDGE_EXIT`, and the client restarts with backoff `[500, 1000, 2000, 5000, 10000]` ms up to `MAX_RESTARTS` (20), auditing each `console-bridge:restart`.
- The default spawner lazy-requires `electron.utilityProcess.fork(entryFile, [], { serviceName: 'devhub-console-bridge', stdio: 'ignore' })`. The entry is resolved from `out/main/console-bridge-process/main.js` (or the packaged `app.asar`/`app` equivalents); when not built, `available: false` with `E_BRIDGE_ENTRY`.

The utility entry (`src/console-bridge-process/main.ts`) chains every op through `serialize()` (a single promise chain mutex). On `probe`, it reports `native.available` / `native.koffiLoaded`; when the native bridge is unavailable, read returns `degradedTo: 'unavailable'` and inject returns `errorKind: 'bridge_unavailable'`.

## koffi Bindings

`consoleNative.loadConsoleNative()` lazy-requires koffi and binds, all `__stdcall`: `AttachConsole`, `FreeConsole`, `CreateFileW`, `CloseHandle`, `GetConsoleScreenBufferInfo`, `ReadConsoleOutputCharacterW`, `WriteConsoleInputW`, `OpenProcess`, `GetExitCodeProcess` (kernel32) and `MapVirtualKeyW`, `VkKeyScanW` (user32). It defines `COORD`, `SMALL_RECT`, `CONSOLE_SCREEN_BUFFER_INFO`, `KEY_EVENT_RECORD`, and `INPUT_RECORD` structs. `INVALID_HANDLE_VALUE` detection covers null, the 32-bit all-ones, and the 64-bit all-ones handle addresses. Non-Windows platforms and any load/bind failure return `UnavailableNative` with a reason (`E_PLATFORM` / `E_KOFFI_LOAD` / `E_BIND`).

## Compatibility and Degradation

| Failure | Behaviour |
|---|---|
| Flag `R9.console.bridge` OFF | `available: false`, `E_FLAG_OFF`; read `degradedTo: 'unavailable'`, inject `bridge_unavailable`. |
| koffi load/bind fails | `UnavailableNative`; read degrades to title-only, inject `bridge_unavailable`. |
| `AttachConsole` fails (no console / permission / Alt-Screen) | read `degradedTo: 'title-only'`, `E_ATTACH_FAILED`. |
| Target dead | `E_TARGET_DEAD` / `target_dead`. |
| Utility process crash | pending RPCs resolve `E_BRIDGE_EXIT`; backoff restart. |
| Op timeout | read `degradedTo: 'title-only'` (`E_BRIDGE_TIMEOUT`), inject `bridge_unavailable`. |

## IPC Channels

- `console:read-tail` (medium_query, flag `R9.console.bridge`) — renderer-readable diagnostic read.
- `console:probe` (low_freq_op, flag `R9.console.bridge`) — availability + degrade state.

Text injection uses the existing `inject:*` channels with the new `console-input` mode (see `request-continue.md` and `inject-engine.md`); ConsoleBridge does not open a renderer-facing inject channel.

## WT / ConPTY Host Evidence

The opt-in `ExternalTerminalLauncher.console-bridge-bench.test.ts` flow uses the production launcher and native ConsoleBridge to write one `devhub-r9-wt-console-bridge-host-v1` JSON per authorized real host. A passing row records the Windows build, the installed `Microsoft.WindowsTerminal` AppX package version, resolved `CreatePseudoConsole` export, raw terminal pid, distinct attachable tab-shell pid, ready-token read, injected-token readback, and cleanup result. `pnpm build:r9-wt-conpty-matrix` is a no-window combiner: it accepts at least two passing host reports and writes `devhub-r9-wt-conpty-cross-version-matrix-v1`. Owner intake parses the matrix instead of trusting generic booleans or an arbitrary text attachment. This evidence path remains default-forbidden at collection time and does not itself close `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION`.

## Spec Pointer

`prompts/0602/03-spec-external-terminal-launcher.md §5.2` (ConsoleBridge), §7 (degradation), §9 (key-record construction tests). The read-screen content signal consumer is documented in `ai-detection-r9.md`; the console-input inject mode in `request-continue.md`.
