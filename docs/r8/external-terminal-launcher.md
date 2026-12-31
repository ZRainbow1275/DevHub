# R9 External Terminal Launcher

## Scope

This document records the current implementation truth for `prompts/0602/03-spec-external-terminal-launcher.md` (the shared P1 base layer for F1 read/inject, F3 Profile launch, and F4 Tab relaunch).

`ExternalTerminalLauncher` is DevHub's only AI-CLI spawn path. It detects an available Windows terminal, assembles the spawn command per terminal kind, validates untrusted argv against an allowlist, appends double-gated trusted danger flags after validation, spawns the terminal detached with a fresh console, and writes one NDJSON audit line per launch. It does not own a PTY and does not mutate `src/main/utils/projectLauncher.ts`; it reuses that file's detached-spawn pattern.

Feature flag: `R9.F3.profiles` gates the `terminal:*` channels (the launcher has no dedicated flag of its own; it is reached through Profile/Tab launch paths).

## Current R9 Evidence Pointer

This document is included in the R9 doc-pointer sync guard. Current doc-pointer artifact `artifacts/r9-doc-pointer-sync/2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json` must report `checkedDocuments=14`, `checkedArtifacts=11`, and `docPointerSelfTestCaseCount=69`. The linked current owner evidence pointer is `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`, operator-readiness proof is `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json`, no-window suite is `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`, open-gate contract sync is `artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json`, and final readiness is `artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json` with `readyToClaimR9Complete=false` and `openGateCount=1`. This is pointer/readiness evidence only and does not close the one remaining product gate.

## Data Model

Source of truth: `src/shared/schemas/external-terminal.ts`.

- `terminalKindSchema` = `'wt' | 'pwsh' | 'powershell' | 'cmd' | 'conhost'`.
- `terminalInfoSchema`: `{ kind, path, available, isDefault, version? }`.
- `terminalDetectResultSchema`: `{ terminals[], defaultKind?, detectedAt }`.
- `launchSpecSchema`: `{ id (uuid), toolType, bin, args, cwd, env, terminalKind, title?, trustedDangerArgs, audit }`. The `args` array is treated as UNTRUSTED. `trustedDangerArgs` is the only channel that carries danger flags; it is server-only (the renderer-facing IPC handler strips it).
- `launchResultSchema`: `{ ok, pid?, terminalPid?, hwndHint?, error?, errorKind? }`; `launchErrorKindSchema` = `bin-not-found | terminal-not-found | invalid-cwd | spawn-failed | arg-rejected | unknown`.
- `pid` means the ConsoleBridge attach target. For direct console terminals (`cmd`, `powershell`, `pwsh`, `conhost`) it is the raw spawned process id. For `wt`, it is present only when the marked tab-shell resolver proves the real `cmd.exe` tab-shell pid.
- `terminalPid` means the raw process id returned by `spawn()`. For `wt`, this can be only the thin `wt.exe` launcher/wrapper pid and must not be used for ConsoleBridge read/inject.

## Terminal Detection

`ExternalTerminalLauncher.detectTerminals()` (`src/main/services/launcher/ExternalTerminalLauncher.ts`) probes in fixed order `wt -> pwsh -> powershell -> cmd -> conhost` (`TERMINAL_PROBE_ORDER`). The first available terminal is marked `isDefault`. Resolution checks the `PATH` entries first, then well-known locations (`%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe`, `%ProgramFiles%\PowerShell\7\pwsh.exe`, `System32\WindowsPowerShell\v1.0\powershell.exe`, `System32\cmd.exe`/`conhost.exe`).

Path presence uses `isTerminalPathPresent()`, not bare `existsSync()`. This matters for WindowsApps app execution aliases such as `wt.exe`: on this host, Node `stat`/`existsSync` followed the alias target under `Program Files\WindowsApps` and returned `EACCES`/`false`, while `lstat` saw a symlink-like alias and `child_process.execFile()` could still launch the path. The resolver therefore accepts `existsSync(candidate) === true` or `lstat(candidate).isFile()/isSymbolicLink()`; spawn failure is still reported truthfully as `spawn-failed`.

## Command Assembly

`buildTerminalCommand()` in `src/main/services/launcher/terminalCommand.ts` is a pure, testable builder. The cwd is fixed at startup and the CLI runs inside the terminal:

- `wt`: without a launch marker, `wt.exe new-tab [--title <title>] --startingDirectory <cwd> -- <bin> <args...>`.
- `wt` resolver path: with a launch marker, `wt.exe new-tab [--title <title>] --startingDirectory <cwd> -- <cmd.exe> /K "set "DEVHUB_LAUNCH_ID=<uuid>" && cd /D "<cwd>" && "<bin>" <args...>"`. This keeps the tab open and gives DevHub a unique marker in `Win32_Process.CommandLine` so the resolver can find the tab shell pid.
- `pwsh` / `powershell`: `<ps> -NoLogo -NoExit -Command "Set-Location -LiteralPath '<cwd>'; & '<bin>' <args>"` with single-quote PowerShell escaping.
- `cmd`: `cmd.exe /K "cd /D "<cwd>" && "<bin>" <args>"` with double-quote escaping.
- `conhost`: hosts the resolved shell binary (`conhost.exe <ps> -NoLogo -NoExit -Command ...`).

`buildLaunchEnv()` builds the launch env as `{ ...SAFE_ENV_KEYS-filtered process.env, FORCE_COLOR: '1', ...spec.env }`; `spec.env` (the Profile-injected env, e.g. `CLAUDE_CONFIG_DIR`) overrides the filtered base. `SAFE_ENV_KEYS` is defined and exported from `terminalCommand.ts` (originally from `ProcessManager`).

## argv Allowlist and Danger Provenance

`launch()` performs a defence-in-depth allowlist check before spawning:

1. `validateUntrustedArgs(spec.args)` rejects shell control characters (`SHELL_METACHARACTERS` = `;&|<>\`$(){}[]!\n\r^"`) and any danger flag (`DANGER_FLAG_PATTERNS` = `--dangerously*`, `--yolo`, `--full-auto`, `--bypass-*`, `--dangerously-bypass-*`). Backslash remains valid because it is a Windows path separator and every accepted token is quoted by `buildTerminalCommand`; separators, newlines, and bare double quotes still fail closed. A failure returns `{ ok: false, errorKind: 'arg-rejected', error: 'E_ARG_REJECTED:<reason>:<token>' }` and audits the rejection.
2. Each entry of `spec.trustedDangerArgs` must itself be a recognised danger flag and must not contain a shell metacharacter, otherwise it is rejected as `trusted-danger-not-a-danger-flag`. This keeps the trusted channel danger-flags-only.
3. The final argv is `[...spec.args, ...spec.trustedDangerArgs]` — validated untrusted args plus the pre-vetted trusted danger flags appended after validation.

Danger flags therefore have a single provenance: the double-gated trusted path (`ProfileService.toLaunchSpec` / `TabBatchExecutor.resolveDangerArgs`), never untrusted free text or a raw renderer `terminal:launch` call.

## Detached Spawn

`defaultSpawner()` calls `child_process.spawn` with `{ detached: true, stdio: 'ignore', windowsHide: false }` and `.unref()` after the `spawn` event, mirroring `launchDetachedProcess`. The constant `CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP` documents the intent; on Windows, Node's `detached` already creates a new console group that `AttachConsole` can later attach to. The returned `terminalPid` is the spawned terminal's pid.

For `wt`, the launcher also calls the bounded `wtPidResolver` after spawn. The default resolver is Windows-only and uses `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ...` with a timeout. It queries `Get-CimInstance Win32_Process`, filters to `cmd.exe` processes whose command line contains `DEVHUB_LAUNCH_ID=<launchSpec.id>`, excludes the raw wrapper pid, enforces a creation-time lower bound from `launchedAt - 2000ms`, and only accepts a unique candidate. Resolver errors, timeout, no match, or duplicate candidates leave `pid` absent and keep the launch usable through `terminalPid`.

`openWorkdir(cwd)` reuses `electron.shell.openPath` for `terminal:open-workdir`.

## NDJSON Audit

Every launch (success or rejection) appends one line to `<auditDir>/terminal-launch.ndjson` via `appendAudit()`: `{ event: 'terminal_launch', toolType, profileId, tabId, terminalKind, cwd, flags, pid, terminalPid, attachablePid, ok, rejected, reason, confirmedBy, ts }`. `pid` remains the backward-compatible raw spawn pid in the audit line; `attachablePid` is the ConsoleBridge target and matches `LaunchResult.pid` when present. The `flags` field reflects what actually ran (validated untrusted args plus appended trusted danger flags). An audit write failure never breaks a launch.

## Runtime Active-Record Bridge

`R8RuntimeService` keeps a bounded in-memory launch-record bridge for successful launches whose `LaunchResult.pid` is present. The record is additive and does not mutate `AITaskTracker`: the tracker still owns real process/task detection after scanner discovery.

The bridge records raw terminal launches, Profile launches, and Tab batch relaunches. Only the attachable `LaunchResult.pid` becomes a runtime record pid. `terminalPid` is retained on the record for diagnostics and audit correlation, but it is never promoted into `InjectTargetRecord.pid`, `ResolvedInjectTarget.resolvedPid`, `ConsoleInputMode`, or tab reattach hints.

Before exposing launch records, DevHub prunes them with an 8 hour TTL, a 128 record cap, and a liveness probe. Live records are merged into `InjectTargetResolver` so manual alias/pid resolution can reach the attachable target before `AITaskTracker` rediscovers it. Tab relaunch records that carry a saved `stableKey` are stored with a tab/profile discriminator and are also used by `listRunningTabInstances()` so a second `batchRelaunchTabs({ reattachIfRunning: true })` reattaches instead of spawning a duplicate terminal during the scanner discovery gap, without collapsing two different profile-backed tabs that share one coarse stableKey.

## IPC Channels

Registered in `src/shared/schemas/r8-runtime.ts` under the `terminal` and `console` namespaces:

- `terminal:detect` (low_freq_op, flag `R9.F3.profiles`) — returns `terminalDetectResult`.
- `terminal:launch` (low_freq_op, `confirmedByRequired: true`, flag `R9.F3.profiles`) — spawns the terminal from a `launchSpec`.
- `terminal:open-workdir` (low_freq_op, flag `R9.F3.profiles`).
- `console:read-tail`, `console:probe` (flag `R9.console.bridge`) — see `console-bridge.md`.

The injection path does not open a renderer-facing terminal-inject channel; injection runs through the existing `inject:*` channels plus the new `console-input` mode.

## Compatibility and Degradation

- No `wt.exe`: detection falls through `pwsh -> powershell -> cmd -> conhost`.
- Terminal not found at launch: `errorKind: 'terminal-not-found'`, no spawn.
- WindowsApps alias `stat` denied but `lstat` proves a file/symlink candidate: terminal is treated as available and normal spawn/resolver error handling decides the launch result.
- Invalid launch spec: `errorKind: 'unknown'`, audited.
- `wt` resolver unavailable or inconclusive: launch still succeeds with `terminalPid` only; DevHub must not treat the raw wrapper pid as attachable.
- `LaunchResult.pid` absent but `terminalPid` present: no active-record bridge entry, no inject resolved pid, and no tab reattach hint.
- Audit write failure: swallowed (compatibility-first).

## No-Window Consent Proof

`pnpm verify:visible-terminal-consent` deliberately enables the four feature-specific bench envs while deleting the shared `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH` consent variable. The fourth env, `DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH`, guards the 120-second/auth-backed collector in the existing real-CLI bench file. The current fixed artifact and every one of the 10 canonical suite child summaries require the exact three known bench files to remain skipped: 3 files / 7 tests skipped, zero passed tests, zero failed files/tests, `vitest.timedOut=false`, `vitest.timeoutMs=60000`, and `proofDidNotTimeOut=true`. The canonical suite aggregate must report `visibleTerminalConsentChildContract.passed=true`, and doc-pointer, contract-sync, and readiness must expose `visibleTerminalConsentChildCurrent=true`.

This proof exercises only the skip path and must not open a terminal. The opt-in live proof below remains separately consented and does not run during ordinary no-window validation.

## Live Proof

2026-06-08 local Windows opt-in proof passed:

```bash
DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_WT_CONSOLE_BRIDGE_BENCH=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.console-bridge-bench.test.ts --pool=forks --maxWorkers=1
```

The bench opens a real Windows Terminal tab through `ExternalTerminalLauncher`, resolves the marked `cmd.exe` tab-shell pid, reads the ready token through native `ConsoleBridge.readTail(pid)`, injects `echo <token>` through native `ConsoleBridge.inject(pid, ...)`, reads the injected token back from the console buffer, and cleans up the marked shell. It also resolves `CreatePseudoConsole` from `kernel32.dll`, records the installed `Microsoft.WindowsTerminal` AppX package version (the 1.23 alias returns empty stdout for `wt.exe --version` on the current host), and writes a non-closing `devhub-r9-wt-console-bridge-host-v1` report under `artifacts/r9-wt-console-bridge-host/`; `DEVHUB_WT_CONSOLE_BRIDGE_REPORT` may select a JSON path only within that directory. The common `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1` consent variable is required; without it, the bench remains skipped even if its feature-specific env var is set and no host report is written.

This closes the local live proof that `LaunchResult.pid` from the `wt` resolver can be used for ConsoleBridge read/inject. It does not claim every Windows Terminal/ConPTY version behaves identically; resolver failure or attach failure must still degrade without substituting `terminalPid`.

The same exact command is now the canonical `WINDOWS_TERMINAL_CONPTY_CROSS_VERSION` per-host next-evidence command in the action dossier and generated owner-evidence template. It remains default-forbidden until explicit visible-terminal authorization. After collecting at least two passing reports from distinct stable hosts, Windows builds, and Windows Terminal versions, `pnpm build:r9-wt-conpty-matrix -- --host <host-report-1.json> --host <host-report-2.json> --report artifacts/r9-wt-conpty-cross-version-matrix/<matrix-report.json>` combines them without opening a terminal. The builder writes `devhub-r9-wt-conpty-cross-version-matrix-v1`; owner intake parses the bound `conptyMatrixArtifact`, cross-checks its summaries against raw observations, and rejects failed rows, duplicate host/build/version coverage, pid aliasing, missing token round trips, or failed cleanup. Strict intake and independent closure review are still required, so producing a host report or matrix does not close the gate.

The R9 AI startup/content collector has its own exact command: `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_R9_AI_LIVE_EVIDENCE_BENCH=1 pnpm bench:r9-ai-live-evidence`. It reuses `ExternalTerminalLauncher`, native ConsoleBridge, the production CLI parser/content signal, strict completion patterns, and the shared log redactor. A tool-specific attached baseline precedes every full monotonic 120-second row; read/parser errors fail closed. Claude progress uses the later newly observed production content-signal and non-echo-token time after a clean baseline. The collector writes only a redacted `.log` evidence input and recursively deletes its temporary raw launcher audit directory. Strict intake recomputes exact row identity, timestamp/duration, completion/suppression counters, and progress summary/detail consistency. The command remains default-forbidden without explicit owner authorization, was not run by the no-window proof, and cannot close either AI product gate without strict submission intake plus independent closure review.

## Spec Pointer

`prompts/0602/03-spec-external-terminal-launcher.md` (§3 data model, §4 IPC, §5.1 detection + launch + argv safety + audit). See also `console-bridge.md` for the read/inject sibling and `profile.md` / `tab-persistence.md` for the launch callers.
