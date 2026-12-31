# Real CLI ConsoleBridge Read-Tail Fixtures

These files are captured from real local CLI binaries through DevHub's production external-terminal launcher and native ConsoleBridge read-tail path.

Capture command:

```bash
DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1 DEVHUB_REAL_CLI_READ_TAIL_BENCH=1 DEVHUB_UPDATE_REAL_CLI_FIXTURES=1 pnpm exec vitest run src/main/services/launcher/ExternalTerminalLauncher.real-cli-read-tail-bench.test.ts --pool=forks --maxWorkers=1
```

Scope:

- The bench launches a real Windows Terminal tab through `ExternalTerminalLauncher` (`terminalKind: 'wt'`) and the marked `cmd.exe /K` tab-shell resolver.
- It runs the local CLI's `--version` command.
- It reads the console buffer through native `ConsoleBridge.readTail(pid)`.
- It writes these fixtures only when `DEVHUB_UPDATE_REAL_CLI_FIXTURES=1`.
- It requires `DEVHUB_ALLOW_VISIBLE_TERMINAL_BENCH=1` because it opens visible Windows Terminal tabs. Without that common consent variable, the direct Vitest bench remains skipped.

Boundary:

- These are real ConsoleBridge read-tail captures, not hand-authored synthetic samples.
- They prove that DevHub can read real `claude`, `gemini`, `codex`, and current Antigravity CLI output from an external terminal.
- ConsoleBridge reads raw screen-buffer cells; very short commands can occasionally include adjacent stale row text in live reads, so tests assert the real version token rather than exact full-line equality.
- `pnpm verify:startup-no-false-complete` replays these fixtures through production startup-safety detection code and writes a no-visible-terminal artifact under `artifacts/startup-no-false-complete/`.
- They do not prove auth-backed agent execution, 120s no-false-complete behavior, request-continue policy, or the 30min oracle bench. Those still require dedicated live runs.
- `agy` is the historical/internal Antigravity alias. On this Windows host the executable on `PATH` is `antigravity`, not `agy`.
