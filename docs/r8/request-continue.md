# R9 Request-Continue Scheduler (F1)

## Scope

This document records the current implementation truth for `prompts/0602/01-spec-ai-window-detection.md §3.8` (conservative request-continue auto-injection).

`RequestContinueScheduler` is the self-driving loop that conservatively injects a continue nudge into a stalled AI instance. It runs a `NORMAL -> ARMED -> RECOVERING -> INJECTING -> COOLING -> NORMAL` state machine on a MONOTONIC clock, evaluates six inject gates per cycle, and never reaches INJECTING unless all six gates pass. Injection goes through the `console-input` mode (ConsoleBridge), so the CJK default text `请继续` is delivered without stealing focus. It also integrates with the watchdog one-shot path, where with the flag OFF the continue text stays byte-identical (`'continue'`).

Feature flag: `R9.F1.requestContinue` (master flag default ON so the product path is reachable; automatic injection still requires `requestContinueConfig.enabled=false -> true`, consent, whitelist, and the gates below. Depends on `R9.F1.contentDetection` and `R9.console.bridge`).

## Current R9 Evidence Pointer

This document is included in the R9 doc-pointer sync guard. Current doc-pointer artifact `artifacts/r9-doc-pointer-sync/2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json` must report `checkedDocuments=14`, `checkedArtifacts=11`, and `docPointerSelfTestCaseCount=69`. The linked current owner evidence pointer is `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`, operator-readiness proof is `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json`, no-window suite is `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`, open-gate contract sync is `artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json`, and final readiness is `artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json` with `readyToClaimR9Complete=false` and `openGateCount=1`. This is pointer/readiness evidence only and does not close the one remaining product gate.

## Data Model and Config

Source of truth: `src/shared/schemas/inject.ts`.

- `injectModeSchema` now includes `'console-input'` (existing modes preserved).
- `requestContinueConfigSchema`: `{ enabled (default false), text (default '请继续'), debounceMs (6000), injectDelayMs (3000), cooldownMs (90000), idleCpuThresholdPct (5), idleSampleCount (3), maxNudgesPerTask (3), armOn (['suspect','stalled','awaiting-human']), whitelistRequired (true), maxRecoveryMs (1800000), maxNoTargetStreak (5), readTailLines (80), updatedAt? }`.
- `requestContinueArmStateSchema`: `suspect | stalled | awaiting-human`.
- `requestContinueSchedulerStateSchema`: `normal | armed | recovering | injecting | cooling`.
- `requestContinueGateSchema`: `read-unavailable | spinner-present | cpu-or-content-busy | no-stall-pattern | operator-action-required | idle-resample-busy | whitelist-or-consent | countdown-cancelled`.
- `requestContinueArmEntrySchema`, `requestContinueSchedulerStreamPayloadSchema`: per-task arm-state snapshot for the diagnostics UI / stream.

## State Machine

`RequestContinueScheduler` in `src/main/services/detection/RequestContinueScheduler.ts` ports the codex-watchdog state machine. All timing uses an injected MONOTONIC clock (`performance.now()` by default, never `Date.now()`), so a wall-clock jump can never trigger spurious injection.

- `arm(taskKey, armState)`: no-op when the flag is OFF or config disabled, or when `armState` is not in `config.armOn`; a task that already gave up is rejected. Re-arming a cooling/armed task is idempotent and preserves the cooldown window.
- `tick(taskKey, gateInputs)`: the periodic step. `armed -> recovering` after `debounceMs` (monotonic). In `recovering`, it gives up to `normal` once `maxRecoveryMs` elapses, otherwise evaluates the six gates. A `no-stall-pattern` veto increments `noTargetStreak`; reaching `maxNoTargetStreak` hands control back to `normal` (give-up '连续 0 目标'). All gates passing is the only legal path to `injecting`.
- `reportInjectResult(taskKey, { success, stillBusy })`: only advances a task that is in `injecting`; any other state rolls back to `recovering` and records `request-continue:invariant-rollback` (the hard invariant). `success` -> COOLING(`cooldownMs`) and increments the nudge counter; reaching `maxNudgesPerTask` gives up. `stillBusy` -> back to `recovering`.
- `evaluateForInject(taskKey, gateInputs)`: the watchdog one-shot path. Promotes ARMED/NORMAL straight to RECOVERING (debounce bypassed because the watchdog already established a stall) but still runs all six gates via `tick`; it respects the cooldown window. The caller must then call `reportInjectResult` so cooldown / nudge math runs from the legal INJECTING state.

Hard invariants: never reach INJECTING without all six gates passing; never re-inject during COOLING (`cooldownUntilMonotonic` guard); give up after `maxNudgesPerTask`.

## The Six Inject Gates

`evaluateInjectGates(config, inputs)` evaluates in order; the first failing gate short-circuits and is reported as the veto:

1. `spinner-present` — a braille spinner in the read tail or title is a BUSY veto (via `hasSpinner` from `ContentSignal`); it beats CPU-idle.
2. `cpu-or-content-busy` — CPU at/above `idleCpuThresholdPct`, or content shows active output.
3. `no-stall-pattern` — when read-screen is available but the tail matches no `STALL_PATTERNS` entry, the target is NOT eligible (no blind idle injection). `matchesStallPattern` covers stall/stuck/no-progress phrases, watchdog RECOVERING text, auth/quota retry prompts, and a CLI input prompt waiting for the user.
4. `idle-resample-busy` — requires `idleSampleCount` consecutive idle CPU samples; any busy sample short-circuits.
5. `whitelist-or-consent` — whitelist membership + first-time confirmation (reuses the existing inject consent surface) when `whitelistRequired`.
6. `countdown-cancelled` — the user-cancellable countdown must have completed (not cancelled).

A stall-pattern hit sets `targeted: true` (targeted injection); only a targeted, fully-gated cycle injects.

## Watchdog Integration (flag-OFF byte-identical)

`src/main/services/watchdog/ActionExecutor.ts` accepts an optional `WatchdogRequestContinuePolicy` snapshot. With `R9.F1.requestContinue` OFF (or no policy), only the R8 restart-resume path injects, with continue text `'continue'` — byte-identical to R8. With the flag ON, the inject trigger extends from restart-only to the configured `armOn` states (suspect/stalled/awaiting-human), the configured text (`请继续`) is used, and cooldown + `maxNudgesPerTask` are enforced via the policy snapshot (the watchdog computes cooldown / nudge counters on the monotonic clock; `ActionExecutor` enforces the decision). `RequestContinueWatchdog.integration.test.ts` exercises this path.

## console-input Injection and CJK

Injection runs through the `console-input` mode (`src/main/services/inject/modes/ConsoleInputMode.ts`), which resolves the target pid and calls `ConsoleBridge.inject({ pid, text, appendEnter: true })` after the full inject consent pipeline (whitelist / countdown / audit) has passed in `InjectService`. The CJK default text `请继续` is delivered through the Unicode `INPUT_RECORD` path in ConsoleBridge (`consoleNative` / `consoleKeyRecords`) with a trailing Enter to submit, without stealing foreground focus (see `console-bridge.md`).

## IPC Channels

Registered in `src/shared/schemas/r8-runtime.ts` under the existing `inject` namespace, all gated by `R9.F1.requestContinue`:

- `inject:request-continue-config-get` (medium_query), `inject:request-continue-config-set` (low_freq_op, `confirmedByRequired: true`).
- `inject:request-continue-arm`, `inject:request-continue-disarm` (low_freq_op, `confirmedByRequired: true`).
- `inject:request-continue-list` (medium_query).
- `inject:request-continue-scheduler-stream` (high_freq_scan, main-to-renderer stream).

The renderer surface is `src/renderer/components/inject/` (`RequestContinueToggle.tsx`, `RequestContinueConfigPanel.tsx`, `RequestContinueCountdownHost.tsx`, `useRequestContinue.ts`); the config default remains OFF, and enabling/arming opens a first-time confirmation before injection can occur.

## Error-Kind Recovery Policy

The scheduler consumes the same AI CLI error-kind vocabulary produced by `TerminationClassifier`:

- `network` and `runtime` errors are treated as recoverable request-continue targets when every other gate is idle, whitelisted/consented, and countdown-complete.
- `auth`, `quota`, and `permission` errors are treated as `operator-action-required` and veto automatic injection. This prevents loops when the user must log in, set an API key, wait for quota, or fix filesystem/permission state.
- Plain idle output without a stall pattern or recoverable error remains `no-stall-pattern`.

This keeps the user's "任务错误停止 -> 请继续" path available for recoverable failures without blindly spamming unrecoverable credential/quota/permission blockers.

## Machine Policy Proof

`pnpm verify:request-continue-policy` runs the production `RequestContinueScheduler` and `WatchdogActionExecutor` policy path through an opt-in Vitest proof and writes a JSON artifact under `artifacts/request-continue-policy/`.

Latest local proof: `artifacts/request-continue-policy/2026-06-18-request-continue-error-kind-policy-proof.json` reports `allPassed: true` with 14 cases:

- default config OFF rejects arming;
- master flag OFF rejects arming;
- `read-unavailable`, `spinner-present`, `no-stall-pattern`, and `whitelist-or-consent` each veto injection;
- recoverable `network` and `runtime` error tails become targeted auto-continue candidates when all other gates pass;
- `auth`, `quota`, and `permission` error tails veto with `operator-action-required`;
- all six gates passing reaches `injecting`, then success enters cooldown and blocks reinject before 90s;
- the R8 restart path remains byte-compatible with text `continue`, `sendinput`, and `clipboard-paste/uia` fallback;
- policy-enabled watchdog auto-continue fails safe when no live gate evaluator is wired;
- a live gate veto skips injection and records no nudge;
- a live gate pass requests `console-input`, text `请继续`, and `pty` as the only fallback, excluding foreground `sendinput`, `clipboard-paste`, and `uia`.

This is a machine policy proof. It proves the request-continue decision path and inject request shape; it does not open a real Windows terminal or replace the native ConsoleBridge physical read/inject bench documented in `external-terminal-launcher.md`.

## Fresh-launch Physical Proof

`pnpm verify:request-continue-fresh-launch -- --open-terminal-ok` runs an opt-in live Windows proof that launches a real `wt` tab through the production `ExternalTerminalLauncher`, resolves the marked `cmd.exe /K` tab-shell pid, writes real stalled output into that console through native ConsoleBridge, evaluates the production `RequestContinueScheduler` gates from live read-tail samples, injects the configured CJK text through native ConsoleBridge, and reads the injected text back from the console buffer.

The runner refuses to open a visible Windows Terminal unless `--open-terminal-ok` is present (or `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1` is set). Plain `pnpm verify:request-continue-fresh-launch` is a fail-safe preflight and does not launch a terminal.

Latest local proof: `artifacts/request-continue-fresh-launch/2026-06-07T19-03-24-556Z-request-continue-fresh-launch.json` reports `allPassed: true` on `win32`:

- `terminalPid: 20664`, `attachablePid: 40728`, proving the raw Windows Terminal wrapper pid and ConsoleBridge-attachable tab-shell pid remain distinct.
- `readAvailable: true`, `spinnerPresent: false`, `contentBusy: false`, `idleSampleCount: 3`, and `targetedTailMatched: true`.
- injection text `请继续`, `ok: true`, `charsWritten: 3`, and `readbackContainsText: true`.

This is a physical fresh-launch proof on this host. It uses a controlled `cmd.exe` tab-shell with real console output; it does not claim auth-backed AI model execution, the 120s no-false-complete timing matrix, or the 30-minute Claude oracle.

## Compatibility and Degradation

- `R9.F1.requestContinue` OFF: rollback mode; nothing auto-injects and the watchdog restart path stays byte-identical with text `'continue'`.
- ConsoleBridge unavailable: the `no-stall-pattern` gate is skipped only when read-screen is unavailable, so injection stays conservative; the `console-input` mode reports unavailable rather than fabricating success.
- Give-up budgets (`maxRecoveryMs`, `maxNoTargetStreak`, `maxNudgesPerTask`) hand control back to NORMAL instead of spinning.

## Spec Pointer

`prompts/0602/01-spec-ai-window-detection.md §3.8` (request-continue scheduler, six gates, give-up thresholds, watchdog wiring) and §7 `ASSERT_REQUEST_CONTINUE_CONSENT`. The injection transport is in `console-bridge.md`; the detection signals feeding the gates are in `ai-detection-r9.md`.
