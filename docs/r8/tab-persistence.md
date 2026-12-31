# R9 Tab Persistence (F4)

## Scope

This document records the current implementation truth for `prompts/0602/05-spec-tab-persistence.md`.

A `TabSession` persists a terminal AI task (tool + profile reference + cwd + danger flags + env snapshot) so DevHub can one-click batch relaunch N sessions after a restart, and recover sessions after a crash. Sessions are keyed by a stable key derived from `toolType + cwd + commandHash`, never a pid. Relaunch spawns ONLY through the P1 `terminal:launch` path. Danger flags are double-gated identically to Profile.

Feature flag: `R9.F4.tabPersistence` (default ON).

## Current R9 Evidence Pointer

This document is included in the R9 doc-pointer sync guard. Current doc-pointer artifact `artifacts/r9-doc-pointer-sync/2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json` must report `checkedDocuments=14`, `checkedArtifacts=11`, and `docPointerSelfTestCaseCount=69`. The linked current owner evidence pointer is `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`, operator-readiness proof is `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json`, no-window suite is `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`, open-gate contract sync is `artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json`, and final readiness is `artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json` with `readyToClaimR9Complete=false` and `openGateCount=1`. This is pointer/readiness evidence only and does not close the one remaining product gate.

## Data Model

Source of truth: `src/shared/schemas/tab-session.ts`.

- `tabSessionSchema`: `{ id (uuid), label, toolType, profileId?, cwd, terminalKind, dangerFlags, envSnapshot, extraArgs, lastLaunchedAt?, status, groupId?, sortIndex, stableKey, createdAt, updatedAt }`. `profileId` uses the F3 `profileIdSchema`, not UUID-only validation, because real ProfileService ids are prefixed business ids such as `claude-1a2b3c4d`. All new fields optional/defaulted; `tabSessionVersion` drives migration.
- `tabDangerFlagsSchema`: `{ skipPermissions, yolo, fullAccess }` (per-tab first gate, all default false).
- `tabSessionStatusSchema`: `saved | launching | running | exited | failed | unknown`.
- `tabGroupSchema`: `{ id, name, tabIds, sortIndex, createdAt, updatedAt }`.
- `tabBatchRelaunchRequestSchema`: `{ tabIds, groupId?, concurrency (1..8, default 4), reattachIfRunning (default true), confirmedBy }`.
- `tabBatchRelaunchResultSchema` + `tabBatchRelaunchResultItemSchema`: `outcome` = `launched | reattached | failed | skipped-locked`, with `degradedDanger`.
- `tabBatchEstimateSchema`: `{ launchCount, dangerCount }` for the confirm dialog.
- `tabBatchProgressEventSchema`: per-item stream payload (`tab:batch-progress`).
- `tabRecoverableResponseSchema`: `{ dirty, sessions }` for crash recovery.

## Helpers (stable key, danger, env)

`src/main/services/tab-session/TabSessionService.ts` is a pure, testable helper module (no class):

- `computeStableKey({ toolType, cwd, commandHash })` = `sha256(toolType + normalizedCwd + commandHash).slice(0, 32)`, where cwd is path-normalized (backslash -> forward slash, trailing-slash stripped, lowercased) so the same logical session does not split into two keys. It is NOT derived from pid/hwnd (the PID-recycling false-match lesson).
- `hashCommand(command)` = `sha256(command).slice(0, 16)`.
- `resolveDangerArgs(flags, toolType, l1Unlocked)` is the double-gate: returns the per-tool danger argv (`DANGER_FLAG`: claude `--dangerously-skip-permissions`, codex `--dangerously-bypass-approvals-and-sandbox`, gemini-cli/antigravity `--yolo`) only when the per-tab flag is requested AND L1 is unlocked; a locked tab returns `{ args: [], degradedDanger: true, requested: true }` and never silently injects danger argv.
- `filterEnvSnapshot(rawEnv, bridge)` keeps `SAFE_ENV_KEYS` values and wraps any sensitive-key value (`/(api[-_]?key|token|secret|password|credential|authorization)/i`) in the `__devhubEncrypted` safeStorage envelope; when encryption is unavailable the value is redacted (empty), never stored as plaintext. `decryptEnvSnapshot` reverses it and drops undecryptable / redacted leaves.
- `parseDangerFlagsFromArgs(args)` reverse-parses recorded launch argv back into `dangerFlags` (capture-current).

## Capture-Current

`TabCaptureService` (`src/main/services/tab-session/TabCaptureService.ts`) snapshots a running AI instance into a `TabSession`: `toolType` from the detected tool (incl antigravity), `cwd` from the instance working dir, `stableKey` from `computeStableKey`, `profileId` backfilled when Profile-launched (else bare), `dangerFlags` reverse-parsed from the recorded argv, and `envSnapshot` filtered + enveloped. `buildSession` is pure (also used by the crash snapshot path); `captureCurrent` persists with `status: 'saved'`.

## Persistence (sqlite + electron-store)

`TabSessionStore` (`src/main/services/tab-session/TabSessionStore.ts`) mirrors `SQLiteTaskQueueStore` / `ProfileStore`:

- better-sqlite3 primary (`tab_sessions` / `tab_groups` tables, WAL, per-operation open/close so no native handle locks the file on Windows), with an electron-store fallback under the shared `devhub-r8-runtime` store keys `tabSessions` / `tabGroups`. Successful SQLite state is mirrored into fallback; any later runtime SQLite read/write failure switches the active backend to electron-store while preserving the mirrored sessions/groups.
- task-state is NON-DEGRADABLE: a write persists if EITHER backend works; it only errors when both are unavailable.
- Bootstrap/recovery authority: an existing healthy SQLite database is authoritative. A new or confirmed-corrupt replacement first receives a durable `<db>.fallback-restore-pending` marker, then restores sessions/groups from fallback in one transaction. The marker clears only after commit; a failed restore keeps electron-store active and retries after restart, so an empty replacement cannot erase the last valid snapshot.
- Corruption recovery: only a non-`ok` `integrity_check` result or `SQLITE_CORRUPT*` / `SQLITE_NOTADB*` renames the db to `.bak.<ts>` (plus `-wal`/`-shm`) and reports `status: 'recovered'`. `SQLITE_BUSY`, `SQLITE_IOERR`, `SQLITE_CANTOPEN`, `SQLITE_READONLY`, permission, and native-binding failures leave the primary file untouched and degrade temporarily.
- `tabSessionVersion` migration (mirrors `drawerLayoutVersion`) re-normalizes stored rows through the Zod schema so old snapshots missing new optional fields are backfilled.

The renderer side follows the drawerStore pattern (hydrate-on-start via `tab:list`, write-through on mutation); stores never use browser localStorage.

## Batch Relaunch and Reattach Idempotency

`TabBatchExecutor` (`src/main/services/tab-session/TabBatchExecutor.ts`) fills the deferred-spawn gap and is the core F4 action:

- `resolveTabs(request)` resolves explicit `tabIds` plus `groupId` expansion, de-duplicated and sorted by `sortIndex`.
- `estimate(request)` returns `{ launchCount, dangerCount }` for the confirm dialog (`hasDangerRequested` per tab).
- `batchRelaunch(request)` validates `confirmedBy` (>= 3 chars), then runs a `PQueue({ concurrency: request.concurrency ?? PROCESS_BATCH_LIMITS.PARALLEL })` (default 4). Partial failure never aborts the batch; pre-launch/profile/decryption exceptions are converted into explicit failed items, and a defensive `E_BATCH_RESULT_MISSING` item prevents silent undercount. The result conserves the request: `items.length === total` and `launched + reattached + failed === total`. Per-item progress is emitted via `emitProgress`. Elapsed timing uses the MONOTONIC clock; `lastLaunchedAt` is the display-only epoch stamp.
- `relaunchOne`: reattach-first — when `reattachIfRunning` and a running instance safely matches the tab, it returns `outcome: 'reattached'` and skips spawn, so a double-click or a still-running session is idempotent. `stableKey` remains the coarse pid-independent key, but reattach and intra-batch dedup also respect a relaunch identity made from profile id, terminal kind, danger flags, env snapshot, and extra args. Followers share the leader's full launch outcome: they become `reattached` only after a real leader `launched` result; a failed leader propagates failure instead of fabricating a running/reattached state. If multiple saved sessions share one stableKey but differ by profile/env/danger/terminal shape, stableKey-only running hints are treated as ambiguous and do not swallow the other profile-backed tab. Otherwise it resolves a launch plan (profile via `resolveProfilePlan` when `profileId` is present and resolvable, else bare `bareArgs`: claude `--add-dir`, codex `--cd`), strips danger flags from plan args, drops shell-metacharacter/danger tokens from `extraArgs`, decrypts the env snapshot, and builds the `launchSpec` with double-gated danger argv carried in `trustedDangerArgs`. It calls `launchTerminal(spec)` (the only spawn path) and updates the session status (`launching` -> `running`/`failed`).

## Danger Double-Gate

The danger second gate combines `isDangerFlagEnabled()` (the `R9.F3.danger` flag) AND `isL1Unlocked()`. Danger argv has one source of truth: the tab's `resolveDangerArgs` result, carried in `spec.trustedDangerArgs`. Plan args and `extraArgs` are stripped of any danger flag, so a locked tab can never emit a danger flag even if a profile plan or extraArgs smuggled one in; the launcher allowlist (`external-terminal-launcher.md`) is the final backstop.

## Crash Recovery (dirty-tab-sessions + recover)

`DirtyStateScanner` (`src/main/services/recovery/DirtyStateScanner.ts`) gains a `scanTabSessions` scanner wired via the optional `listTabSessions` option. After an unclean previous exit (`isUncleanPreviousExit` — a non-clean-shutdown lifecycle marker not owned by the current pid), any session whose status is in `ACTIVE_TAB_SESSION_STATES` (`launching` / `running`) produces a `dirty-tab-sessions` finding (severity `high`, `recommendedAction: 'restore'`) listing up to 50 session ids. A clean shutdown (or F4 disabled) produces nothing, so DevHub never nags on a normal restart. `listRecoverableTabs().dirty` is true only for that finding kind, not for unrelated recovery findings. Recovery requires the pre-recovery checkpoint to succeed before any launch; failure raises `E_PRE_RECOVERY_CHECKPOINT_FAILED` and produces no relaunch side effect. Successful recovery then routes to a confirmed batch relaunch (`tab:batch-relaunch`), which is reattach-first so still-alive sessions are not duplicated.

## IPC Channels

Registered in `src/shared/schemas/r8-runtime.ts` under the `tab` namespace, all gated by `R9.F4.tabPersistence`:

- `tab:list`, `tab:get`, `tab:batch-estimate`, `tab:list-recoverable` (medium_query).
- `tab:upsert`, `tab:delete`, `tab:reorder`, `tab:group-upsert`, `tab:capture-current` (low_freq_op).
- `tab:relaunch`, `tab:batch-relaunch` (low_freq_op, `confirmedByRequired: true`).
- `tab:batch-progress` (high_freq_scan, main-to-renderer stream).

All launching is delegated to `terminal:launch`; F4 opens no separate spawn channel.

## Compatibility and Degradation

- better-sqlite3 unavailable: electron-store fallback; task-state still non-degradable.
- confirmed sqlite corruption: `.bak.<ts>` + `recovered`, followed by transactional fallback restore into the replacement schema.
- transient sqlite/native failure: preserve the primary file and use fallback until a later healthy startup.
- `profileId` missing / profile deleted: bare launch from the tab's own env/danger/cwd/extraArgs.
- `terminal:launch` failure: that item is `failed` with error; the batch continues.
- Old snapshots: optional fields + `tabSessionVersion` migration.
- danger locked: degrade to normal launch (`degradedDanger: true`).
- `R9.F4.tabPersistence` OFF restores R8 behaviour.

The persistence, dedup, result-conservation, checkpoint, and launch-spec contracts are deterministic machine proof. The integration path includes native Windows backslash cwd values so launcher validation cannot silently reject `--add-dir` / `--cd` path operands. The Playwright acceptance must assert `launched + reattached === total`, `failed === 0`, and persisted `running` status rather than treating completed progress `N/N` as success. Because that acceptance visibly spawns external terminals, it skips before Electron startup unless `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1` supplies explicit operator consent. Deterministic checks do not by themselves prove a real external terminal visibly spawned; live terminal evidence remains behind the same explicit visible-terminal/operator boundary.

## Spec Pointer

`prompts/0602/05-spec-tab-persistence.md` (§3 data model + persistence, §4 IPC, §5.1 capture-current, §5.3 batch relaunch, §5.4 danger double-gate, §5.5 crash recovery, §5.7 stable-key reattach, §8 `ASSERT_TAB_PERSIST_RELAUNCH` / `ASSERT_TAB_CRASH_RECOVERY` / `ASSERT_DANGER_DOUBLE_GATE`). The spawn path is in `external-terminal-launcher.md`; profile plans in `profile.md`.
