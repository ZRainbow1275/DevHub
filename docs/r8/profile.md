# R9 Profile (F3)

## Scope

This document records the current implementation truth for `prompts/0602/04-spec-profile.md`.

A Profile is a per-CLI reusable launch configuration. It takes effect ONLY through launch-time injection of the spawned terminal child process: env (including `CLAUDE_CONFIG_DIR`), CLI flags, and cwd. It NEVER rewrites the user's global `~/.claude/settings.json` (the opposite of cc-switch's atomic live-file rewrite). `activate` only records last-used. Danger flags are double-gated (per-profile opt-in AND L1 unlock AND `confirmedBy`). There is no API-key input UI; auth mode is inferred from config-dir shape only.

Feature flags: `R9.F3.profiles` (default ON) gates the capability; `R9.F3.danger` (default OFF) gates the danger flags.

## Current R9 Evidence Pointer

This document is included in the R9 doc-pointer sync guard. Current doc-pointer artifact `artifacts/r9-doc-pointer-sync/2026-06-09-r9-doc-pointer-sync-operator-readiness-final.json` must report `checkedDocuments=14`, `checkedArtifacts=11`, and `docPointerSelfTestCaseCount=69`. The linked current owner evidence pointer is `artifacts/r9-owner-evidence-submissions/2026-06-09-r9-owner-evidence-submissions-template-pack-current-incoming-refresh.json`, operator-readiness proof is `artifacts/r9-owner-evidence-operator-readiness/2026-06-09-r9-owner-evidence-operator-readiness-final.json`, no-window suite is `artifacts/r9-no-window-proof-suite/2026-06-09-r9-no-window-proof-suite-open-gate-contract-sync-10x.json`, open-gate contract sync is `artifacts/r9-open-gate-contract-sync/2026-06-09-r9-open-gate-contract-sync-final.json`, and final readiness is `artifacts/r9-open-gates-readiness/2026-06-09-r9-open-gates-readiness-open-gate-contract-sync-final.json` with `readyToClaimR9Complete=false` and `openGateCount=1`. This is pointer/readiness evidence only and does not close the one remaining product gate.

## Data Model

Source of truth: `src/shared/schemas/profile.ts`.

- `profileSchema`: `{ id?, targetCli?, name?, description?, icon (default 'Sparkles', a lucide name not emoji), iconColor (default '#3b82f6'), providerRef?, configDir?, envOverrides, cliFlags, workdirPolicy ('per-launch-prompt' | 'fixed' | 'sandbox'), fixedWorkdir?, danger, mcpIds, skillIds, sortIndex, isBuiltin, createdAt?, updatedAt? }`. All fields optional/defaulted for backward compatibility.
- `profileIdSchema`: non-empty string reference used by Profile joins, launch plans, and Tab sessions. `ProfileService.create()` generates prefixed business ids such as `claude-1a2b3c4d`, so consumers must not require UUID shape for `profileId`.
- `profileDangerSchema`: `{ skipPermissions?, yolo?, fullAccess? }` (per-profile first gate).
- `providerRefSchema`: `{ id, providerType?, baseUrl? }` — no key fields.
- `profileMcpRefSchema` / `profileSkillRefSchema`: declarative M:N join references; `profileSkillRefSchema` adds `resolvedLayer? ('user' | 'project' | 'builtin')`.
- `cliStateSchema`: `{ targetCli, lastUsedProfileId?, lastUsedAt? }` — last-used memory only, no global active rewrite.
- `profileLaunchPlanSchema`: `{ profileId, targetCli, bin, args, cwd, env, configDir?, terminalKind, dangerApplied, dangerRequested, downgraded }`.
- `profileSafetySummarySchema`: dry-run preview including `envKeys` (keys only, never values) and `globalConfigUntouched: z.literal(true)` (a machine-assertable constant for `ASSERT_PROFILE_NO_GLOBAL_MUTATION`).
- `profileL1UnlockRequestSchema` / `profileL1StatusSchema`: time-boxed L1 unlock (ttl 60s..24h).
- Profile env no-secret helpers: `isProfileForbiddenEnvKey`, `getProfileForbiddenEnvKeys`, and `PROFILE_FORBIDDEN_ENV_ERROR_CODE = 'E_PROFILE_ENV_SECRET_FORBIDDEN'`. `envOverrides` is a non-secret launch-switch table. API-key-like, token-like, password-like, credential-like, authorization-like names, and explicit cloud credential names such as `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `GOOGLE_APPLICATION_CREDENTIALS`, and `AZURE_CLIENT_SECRET` are rejected.

## Launch-Time Injection (the backbone)

`ProfileService.buildLaunchPlan()` in `src/main/services/profile/ProfileService.ts`:

1. cwd resolution by `workdirPolicy`: `per-launch-prompt` uses the UI-supplied `chosenWorkdir`; `fixed` uses `fixedWorkdir`; `sandbox` creates `~/devhub-profiles/<id>/` idempotently.
2. env assembly: before building the env, `getProfileForbiddenEnvKeys(profile.envOverrides)` must return empty or the service throws `E_PROFILE_ENV_SECRET_FORBIDDEN`. The allowed env is then assembled as `SAFE_ENV_KEYS`-filtered `process.env` + `FORCE_COLOR=1` + the per-CLI config-dir env key + non-secret `envOverrides`. `CONFIG_DIR_ENV_KEY` maps `claude-code -> CLAUDE_CONFIG_DIR` and `codex -> CODEX_HOME`. Each plan is assembled independently so multiple coexisting profiles never cross-pollute env — this is the AWS-Bedrock vs normal Anthropic distinction (e.g. `CLAUDE_CODE_USE_BEDROCK`, `AWS_REGION`, and `AWS_PROFILE` live in `envOverrides`, and `CLAUDE_CONFIG_DIR` points to a separate config dir such as `~/.claude-profiles/aws`).
3. argv assembly: per-CLI base args (`baseArgs`: claude `--add-dir <cwd>`, codex `--cd <cwd>`) + non-danger `cliFlags` (any danger flag in `cliFlags` is stripped via `isDangerFlag`) + double-gated danger flags.

`toLaunchSpec(plan, terminalKind, confirmedBy, title?)` maps the plan onto the external-terminal `launchSpec`: danger flags are filtered out of `args` and carried in `trustedDangerArgs` — the only channel `ExternalTerminalLauncher` honours for danger flags — and `audit` carries `{ profileId, confirmedBy }`.

The global `~/.claude/settings.json` is never read or written; `activate(id)` only writes `cli_state.lastUsedProfileId` / `lastUsedAt`.

## Danger Double-Gate and L1 Unlock

`buildLaunchPlan` computes the danger decision per CLI (`dangerKindsFor`): a danger flag enters argv only when the first gate (`profile.danger.*` true) AND the second gate (`l1State.unlocked === true` AND a non-empty `confirmedBy`) are both open. The per-CLI mapping (`DANGER_FLAG`) is claude `--dangerously-skip-permissions`, codex `--dangerously-bypass-approvals-and-sandbox`, gemini/antigravity `--yolo`. When the first gate is on but L1 is locked / `confirmedBy` is missing, the plan is downgraded: no flag in argv, `downgraded = true`, `dangerApplied` cleared (`dangerRequested` still records the request).

`ProfileL1UnlockStore` (in `ProfileService.ts`) is the L1 gate: default LOCKED, `unlock(ttlMs = 30min)` clamped to 60s..24h, `isUnlocked()` compared against a MONOTONIC clock (`performance.now()` by default, never `Date.now()` for timing).

## Auth Mode Inference and Safety Summary

`inferAuthMode(providerRef, configDir, targetCli)` reads config-dir SHAPE only (existence of marker files such as `.credentials.json`, `oauth_creds.json`, `settings.json`, `config.toml`) and provider type / base-url signals; it never reads or stores key values. Results are `'api-key' | 'account-oauth' | 'unknown'` and are used for display only.

`getSafetySummary(input)` returns a no-spawn dry-run: workdir, flags, `envKeys` (sorted keys only), configDir, inferred authMode, mcp/skill counts, the danger three-state (`requested` / `willApply` / `l1Unlocked` / `downgraded`), and `globalConfigUntouched: true`.

## MCP / Skills (declarative) and Skill Layering

`mcpIds` / `skillIds` are declarative id references hydrated from the join tables (`ProfileStore.replaceMcpRefs` / `replaceSkillRefs` use whole-set replace semantics). DevHub does not materialize MCP/skill config bytes — the selected `configDir` already contains them; the ids are metadata for display and the safety summary. `resolveSkillLayer(skillId)` resolves a three-level override (user > project > builtin) for display only, by existence check against the configured roots.

## Persistence

`ProfileStore` (`src/main/services/profile/ProfileStore.ts`) uses better-sqlite3 primary with an electron-store fallback (the `devhub-r8-runtime` store), mirroring the task-queue store. Successful SQLite state is mirrored into the fallback; if a later runtime SQLite read or write fails, the store switches observably to electron-store and continues from the mirrored state instead of losing earlier profiles or crashing the IPC path. New writes reject forbidden secret-like `envOverrides` keys before persistence on both backends. `ProfileService.create`, `ProfileService.update`, and `ProfileService.buildLaunchPlan` repeat the same gate, so an old forbidden row cannot be silently injected into a spawned CLI.

An existing healthy SQLite database is authoritative. Before a new or confirmed-corrupt replacement database is created, the store writes `<db>.fallback-restore-pending`; Profile rows, MCP refs, skill refs, and CLI state are then restored from fallback in one transaction. The marker is cleared only after commit, so a failed restore remains on electron-store and is retried on the next startup instead of allowing an empty replacement database to erase fallback. Only a non-`ok` integrity verdict or `SQLITE_CORRUPT*` / `SQLITE_NOTADB*` may move the primary to `.bak.<ts>`; busy, I/O, open, readonly, permission, and native-binding failures preserve the primary and degrade temporarily.

Legacy encrypted env leaves may still be parsed for recovery when the key itself is allowed; this avoids showing a raw `__devhubEncrypted` JSON envelope in the Profile editor and prevents an envelope string from reaching the child process. The compatibility path does not re-enable API key storage. Credentials belong in the CLI's own account login/config directory, the operating-system/user secret manager, or the user's cloud credential chain, not in DevHub Profile rows.

The renderer mirrors the policy in `ProfileEditor`: secret-like env key rows are marked as invalid, the value input is masked, an error is shown, and Save is disabled until the row is removed or renamed to a non-secret launch variable.

## IPC Channels

Registered in `src/shared/schemas/r8-runtime.ts` under the `profile` namespace, all gated by `R9.F3.profiles` (danger by `R9.F3.danger`):

- `profile:list`, `profile:get`, `profile:get-active`, `profile:list-mcp`, `profile:list-skills`, `profile:safety-summary` (medium_query).
- `profile:create`, `profile:update`, `profile:activate` (low_freq_op).
- `profile:delete`, `profile:launch` (low_freq_op, `confirmedByRequired: true`).
- `profile:l1-unlock` (low_freq_op, `confirmedByRequired: true`, flag `R9.F3.danger`), `profile:l1-status` (meta).
- `profile:changed` (main-to-renderer stream) — `{ targetCli?, profileId?, kind: 'created' | 'updated' | 'deleted' | 'activated' }`.

`profile:launch` builds the plan then delegates to `terminal:launch`; the danger second gate is enforced in the service via the L1 store. Builtin and last-deletable profiles are protected on delete (`profileDeleteResultSchema.reason` = `not-found | builtin | last-deletable`).

## Compatibility and Degradation

- better-sqlite3 unavailable at startup or failing at runtime: `ProfileStore` falls back to electron-store; mirrored CRUD state is preserved.
- failed fallback-to-SQLite bootstrap/recovery: the durable pending marker survives the process and retries transactionally on the next startup.
- transient SQLite access/native errors: the existing primary file is not renamed; when access recovers, healthy SQLite remains authoritative and refreshes fallback.
- `terminal:launch` unavailable: CRUD + safety-summary still work; launch is blocked.
- L1 locked: danger downgrades; non-danger launch is normal.
- authMode inference failure: `'unknown'`, non-blocking.
- Old snapshots missing new fields: all fields optional/defaulted.
- `R9.F3.profiles` OFF restores R8 behaviour (no profiles); `R9.F3.danger` OFF strips all danger flags from argv.

The Profile launch plan, safety summary, IPC delegation, and failure/fallback behavior are deterministic machine-proof contracts. They do not by themselves prove that a real external terminal was visibly spawned; that evidence remains subject to the explicit visible-terminal/operator boundary.

## Spec Pointer

`prompts/0602/04-spec-profile.md` (§3 data model, §4 IPC, §5.1 launch-time injection, §5.3 auth inference, §5.4 danger double-gate, §5.5 safety summary, §5.7 skill layering, §8 `ASSERT_PROFILE_NO_GLOBAL_MUTATION` / `ASSERT_PROFILE_LAUNCH` / `ASSERT_DANGER_DOUBLE_GATE`). The spawn path is in `external-terminal-launcher.md`; tab relaunch reuses these plans in `tab-persistence.md`.
