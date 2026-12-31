# Manual current-source Windows compile

## Scope and current status

This path is **locally prepared, not a completed cloud build**. It moves dependency installation, TypeScript checking and Electron Vite compilation to one standard GitHub-hosted `windows-2022` x64 job. It does not install, download or build anything automatically on the user's PC. The existing `ci.yml` is unchanged.

The only target is **compile**: `out/main`, `out/preload` and `out/renderer` are compiled trees, **not a standalone runnable Windows application**. There is no native rebuild/test, shim generation, unpacked package, installer, signing or release step. Existing product gates are not rerun locally for this addition.

Repository choice, upload scope and any billable use require explicit user approval. The known origin `ZRainbow1275/DevHub` is public; do not infer permission to publish a dirty workspace from its existence. A new private snapshot repository is an alternative, not a preselected target. Nothing here creates repositories, pushes commits or dispatches runs.

## 1. Export the actual build inputs locally

Work from the nested **`devhub`** product directory, not the outer `CREATOR ONE` repository. First arrange that other sessions do not write the selected inputs during export. They may keep working elsewhere; this tool is not a machine-wide scheduler or a resource-release acknowledgement.

The destination's parent must already exist. The destination itself **must be new and outside the product source**. Example PowerShell commands below only export local files; choose a new authorized scratch path:

```powershell
$savedNodeOptions = $env:NODE_OPTIONS
$env:NODE_OPTIONS = '--max-old-space-size=128'
try {
  node scripts/ci-source-snapshot.mjs capture . 'D:/approved-scratch/devhub-snapshot-NEW'
  if ($LASTEXITCODE -ne 0) { throw 'Snapshot export failed' }
} finally {
  $env:NODE_OPTIONS = $savedNodeOptions
}
```

The example restores the previous process-local `NODE_OPTIONS` value. The heap value limits V8 old-space per process, **not** total Node/native/child-tree RSS. Do not raise the limit and retry an OOM as an automatic fallback.

The command prints a **full 64-hex `manifestSha256`**. Save it independently for review and later dispatch; do not substitute an old HEAD, abbreviated SHA or a hash recomputed from a changed snapshot. `ci-source-manifest.json` contains sorted relative paths, file type, raw byte length and full SHA-256. Hashing uses a 64 KiB buffer, with fixed file-count, per-file, total-byte and JSON budgets. An exceeded budget fails rather than expanding silently.

One source policy is shared by export and runner verification:

- Current regular files under `src/`, `scripts/`, `patches/`, `shim/`, `resources/`, `e2e/`, including necessary **untracked** source and assets. Git's index is not the input authority.
- Root package/lock/workspace, Electron Vite/Vitest/Playwright/Tailwind/PostCSS/ESLint and `tsconfig*.json` inputs; `LICENSE`, `NOTICE`, SBOM and `PRIVACY.md`.
- Only `.github/workflows/windows-manual-build.yml` and this build instruction document from their respective trees. The old push/PR `ci.yml` does **not** travel to a fresh snapshot repository.
- Hidden inputs (except resource `.gitkeep`), known cache/output/test-result/screenshot directories, environment/log/database/HAR/temp files, temporary `scripts/tmp-*` probes, generated `resources/shims/codex/codex-shim-*`, outer `.trellis`/history, HOME, auth/profile data, dependencies and old output are excluded. This is **not the entire dirty tree** and is **not a secret/content audit**. Test fixtures and source strings can still contain private data; review every selected file before uploading. Excluded private `.env` or host overrides are not reproduced in the runner.

Deleted source stays absent because the export starts empty; it is not an overlay on HEAD. Detected symbolic links, Windows junctions, redirected real paths, hardlinked regular files, special files, unsafe/traversal/Windows-reserved paths and case conflicts fail closed. Node's `lstat`/`isSymbolicLink`/`realpath` checks are **not an exhaustive audit of arbitrary Windows reparse tags**. File identity/size/timestamps are checked around streaming reads, and source pre/post manifests plus destination bytes must match. This detects observed concurrent drift; it is not an atomic filesystem snapshot, a native no-reparse lease or protection from all modify-and-restore races. Use trusted, quiescent ordinary source directories.

A failed export can leave an **incomplete, unusable** new destination; it must not be published or reused. There is no automatic delete/retry/overlay. Reconcile the failure before authorizing a different new destination.

## 2. Review and explicitly approve publication

Before any Git/gh write, choose and approve the target repository, exact snapshot file list, visibility and cost boundary. Export does not stage, commit, change Git config or send network requests.

Use a **fresh independent repository/snapshot tree**, not the original dirty worktree. Preserve the manifest and its raw bytes. Do not copy `.git`, old workflows, a stale checkout, `.npmrc`, `.gitattributes`, hooks, node_modules, host config or build output into it. Runner validation rejects unexpected snapshot files, including the old `ci.yml`. Before install, only runner `.git` is ignored; after build, installed `node_modules`, generated `out` and the job's own `ci-artifacts` directory are also permitted.

Publication is a separate authorized operation, not supplied as a one-click script. When using Git to publish the approved snapshot, disable CRLF conversion **for the relevant Git invocation** (`git -c core.autocrlf=false ...`); do not change global Git settings. Review staged paths and raw-byte manifest again, then push only after approval. The workflow also disables checkout CRLF conversion process-locally and checks actual bytes. Any line-ending/filter change stops before install.

**Dispatch prerequisite:** GitHub requires a `workflow_dispatch` workflow to be present on the repository's **default branch** before manual runs are available. Publish the approved workflow there deliberately, then dispatch the reviewed snapshot ref/commit. A local YAML file or a workflow on an unregistered side branch is not a deployed entrypoint. If choosing the existing public repository, its old `ci.yml` may auto-trigger on main/master push/PR; resolve that separately before publishing. Do not upload that old CI to a fresh private snapshot repository or pretend this new workflow disables it in origin.

## 3. Dispatch the reviewed snapshot (only after the preceding approval)

In GitHub Actions, choose **Windows manual current-source compile**, select the reviewed snapshot ref, and paste the original full `expected_manifest_sha256`. There is no arbitrary command, URL or artifact-path input.

The single job executes serially:

1. Credential-nonpersistent checkout of the selected event SHA; Node 24 x64 setup without dependency caching.
2. Full manifest SHA, complete raw-byte/length/file-set and snapshot-layout verification **before install**.
3. Node/Corepack version reporting; exact `corepack.cmd pnpm@11.13.1 --version` check.
4. `corepack.cmd pnpm@11.13.1 install --frozen-lockfile`, then `run typecheck`, then `run build`. Every native exit is recorded and checked immediately; an earlier failure cannot be hidden by a later successful command.
5. Source verification again, including after a failed build; only all-success runs create a success receipt and upload the precise compiled trees/receipt allowlist.

The whole job has a 60-minute timeout. Dependency lifecycle/native scripts allowed by the existing `pnpm-workspace.yaml` run on the independent runner, not in shared local `node_modules`. Node/Electron/header/prebuild downloads and source/artifact transfer are real remote network activity. No host auth secrets, signing/release credentials, business MCP tools or paid model requests are configured. A native toolchain/Corepack/integrity/lock failure remains a real failure; do not bypass it with `--ignore-scripts`, disabled integrity or a changed lock to report green.

The constant concurrency group only affects this **repository and workflows using the same group**. `cancel-in-progress: false` keeps the running job, but GitHub can replace an older pending job; this is **not FIFO**, cross-repository locking or coordination of the other local Codex CLIs. Internal compiler/package-manager work is not a process-tree memory cap. Standard public/private Windows runner capacity and billing differ; check the chosen repository's current quotas/plan before dispatch. No larger runner or cache is enabled.

## 4. Inspect and retain the result

The artifact expires after **1 day**. It contains only `out/main/**`, `out/preload/**`, `out/renderer/**` and the exact named files in `ci-artifacts/` listed by the workflow; no checkout, dependency tree, cache or HOME upload.

`build-receipt.json` binds the source manifest SHA and pre/post checks, actual checkout commit, workflow revision/ref, run ID/attempt/URL, runner label/architecture/image, actual Node/pnpm/Electron versions, Node ABI, command exits and output-manifest SHA. Electron ABI/load is explicitly **not probed**. `output-manifest.json` provides every compiled output's raw length and SHA-256. Missing/empty output trees or hidden outputs that `include-hidden-files: false` would omit cause refusal before upload. The upload action's archive digest is emitted **after upload** in the run summary; it cannot truthfully be embedded in an artifact receipt made before upload.

After a separately chosen download, verify the service's archive SHA-256 against that summary and then every internal output against `output-manifest.json`, as well as its binding to the approved source-manifest SHA and run/commit. Artifact extraction can produce an `out/` + `ci-artifacts/` layout. This document does not auto-download, extract, install or launch it. Retain the manifest, run URL and required evidence before expiry; a missing/failed run is not a build pass.

Compiled output may embed source, assets and source maps; review confidentiality before publication or sharing even if only the artifact trees are allowlisted.

For a future runnable candidate, separately authorize a packaging slice using the existing `shim:build:codex`, `rebuild:native`, `scripts/run-vitest.mjs` and `scripts/run-electron-builder.mjs --win --x64 --dir --publish never` contracts. The builder's host-Node ABI restoration and package-internal Electron native-load checks remain necessary. This compile workflow neither implements nor proves that path.

## Local small checks

With an authorized existing fixture parent (for example the current task's implementation evidence directory), run in PowerShell, preserving/restoring any existing process-local heap setting:

```powershell
$savedNodeOptions = $env:NODE_OPTIONS
$savedFixtureParent = $env:DEVHUB_CI_TEST_TMPDIR
try {
  $env:NODE_OPTIONS = '--max-old-space-size=128'
  $env:DEVHUB_CI_TEST_TMPDIR = 'D:/approved-scratch/ci-checks'
  node scripts/ci-source-snapshot.test.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Snapshot/workflow self-check failed' }
} finally {
  $env:NODE_OPTIONS = $savedNodeOptions
  $env:DEVHUB_CI_TEST_TMPDIR = $savedFixtureParent
}
```

The one-process fixture check uses the already-installed `js-yaml` parser; it does not install a dependency or launch Vitest/Electron. It covers current/untracked/deleted inputs, manifest/raw-byte/length/file-set/CRLF tamper, traversal/case/link refusal, source drift during export and post-precheck mutation, plus workflow YAML and static command/permission/artifact/exit contracts. It is **not** GitHub's server-side workflow validator or runner execution.

## Verified upstream revisions and contracts

Official immutable action revisions were resolved from GitHub's primary tag API on 2026-10-15 and their `action.yml` read at the pinned commit:

- [`actions/checkout` v4.3.1 / `34e114876b0b11c390a56381ad16ebd13914f8d5`](https://api.github.com/repos/actions/checkout/git/ref/tags/v4.3.1) ([metadata](https://github.com/actions/checkout/blob/34e114876b0b11c390a56381ad16ebd13914f8d5/action.yml)).
- [`actions/setup-node` v6.0.0 / `2028fbc5c25fe9cf00d9f06a71cc4710d4507903`](https://api.github.com/repos/actions/setup-node/git/ref/tags/v6.0.0) ([metadata](https://github.com/actions/setup-node/blob/2028fbc5c25fe9cf00d9f06a71cc4710d4507903/action.yml)).
- [`actions/upload-artifact` v4.6.2 / `ea165f8d65b6e75b540449e92b4886f43607fa02`](https://api.github.com/repos/actions/upload-artifact/git/ref/tags/v4.6.2) ([metadata](https://github.com/actions/upload-artifact/blob/ea165f8d65b6e75b540449e92b4886f43607fa02/action.yml)).

See the official [manual dispatch/default-branch prerequisite](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow), [concurrency semantics](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency), [runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) and [billing boundaries](https://docs.github.com/en/billing/concepts/product-billing/github-actions). A source snapshot, fixture pass, remote compile, native test, package, local Electron/Windows behavior, G5 and user acceptance are separate gates; none closes another gate automatically.
