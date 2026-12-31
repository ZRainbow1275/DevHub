# R9 F1 detection fixtures (synthetic representative read-tail samples)

source: 0602/01-spec §8 / §9. These `.txt` files are **synthetic, hand-authored representative
samples** of the visible viewport each AI CLI is expected to print, in three states. They are NOT
recorded captures of a live CLI: they were written by hand to mirror the literal on-screen text the
CLIs print (banners, prompt glyphs, spinner frames, stall phrases). They contain no ANSI/control
sequences or terminal noise (a real ConsoleBridge `read-tail` would). They exist so the parser and
classifier logic can be exercised against deterministic, readable inputs.

> R7-NO-MOCK note: these are representative INPUT samples, not mocked code paths — the parser /
> classifier / scheduler under test run their real production logic against them. They are, however,
> idealized rather than captured; a genuine recorded-tail integration test (against live agy / gemini /
> claude output, control sequences intact) is still required before any §6.2 F1 gate
> (NO_STARTUP_FALSE_COMPLETE / CONTENT_PROGRESS / TERMINATION_REASON) is marked PASS under R7-NO-MOCK.
> Until then these fixtures back the unit-level logic only, not the gate's real-world condition.

- `*-startup.txt` — the CLI sitting at its idle prompt right after launch (banner + prompt, no work
  done yet). This is the state that historically caused the startup-false-complete bug: idle CPU +
  zero output + a prompt glyph in the title/body looked identical to "finished".
- `*-running.txt` — the CLI actively working (braille spinner frame + in-progress text). The spinner
  is a BUSY veto; this state must never score completion.
- `*-stalled.txt` — the CLI sitting idle AFTER having worked, with no spinner, an explicit stall /
  awaiting-input phrase on screen, and a bare input prompt. This is the only state the conservative
  request-continue scheduler (0602/01-spec §3.8) may arm on: spinner-absent + a stall-pattern hit.
  These tails are inputs to the RequestContinueScheduler gate tests — the scheduler must arm on the
  stalled tails and must NOT arm on the running (spinner) tails. Honesty note: the stall phrases are
  deliberately authored to CONTAIN the stall-pattern keywords (e.g. "stalled", "stuck", "no progress",
  "Press Enter to continue"), so the positive `matchesStallPattern` assertion is a regex sanity check
  — text written to match the pattern does match it; that half IS tautological. The genuinely
  non-circular discrimination is the running-vs-stalled separation: the running fixtures carry a
  braille spinner and no stall phrase, so they hit the spinner-present BUSY veto, while the stalled
  fixtures have no spinner. That spinner veto — not the stall-keyword match — is what makes the
  running-vs-stalled discrimination non-trivial.

The braille spinner frames (U+2800 block, e.g. the dotted glyph) are part of the sample output and
are intentionally preserved verbatim. They sit outside the emoji ranges enforced by check:no-emoji.
