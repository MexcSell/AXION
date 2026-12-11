# Task 3 review (8a33ac61..02b8b22b): runner rules, pins, step scrubber, `step` command

Read from the diff and the repo; suites not re-run. Spot checks (read-only, scratch scripts): the real bench files resolve to 26 pool tasks (matches S15-R10); `checkPins({}, root)` returns all 5 PINNED paths; `codePins(root)` throws today because `steps/select.ts` does not exist yet.

## Spec Compliance
- ✅ rules.ts exports: resolvePool, checkPool, PINNED (the 5 paths of the brief), codePins, checkPins, rulesSha256; signatures as specified. resolvePool subtracts the named splits of the excluded set, ids sorted and in memory, hash = sha256 of ids joined by "\n".
- ✅ checkPool: changed hash, count, base or an unreadable file gives `pool-changed`.
- ✅ (risk 1) codePins is the git blob sha (`sha1("blob <n>\0"+bytes)`), tested against real `git hash-object`; it is computed from `installedRoot()` (`new URL('../../..')` from `<root>/evolve/runner/steps/command.ts`), i.e. the tree the runner runs from (install layout `$ROOT/guard/evolve/...` gives `$ROOT/guard`). checkPins reports every PINNED path the pins lack, so `{}` is refused (all 5 differ); paths with `..`, absolute, `.` or empty segments are never read and count as differing. Minor: the empty-object case is not a named test.
- ✅ (R6) freeze computes pool sha/count itself, refuses on a difference or a changed base before any CLI call (test: exit 1, `calls == []`), then sends `codePins(root)`; the CLI call carries non-empty pins by construction.
- ✅ (R7) create scrubs title, goal and design with stepScrubber before `stepCreate`; test uses an uncommitted candidate in the steps dir.
- ✅ (R8) runner modules take only types from `shared/`; values come from the host copies in stepcli.ts.
- ✅ Stubs f2..f6: exact `run` signature, print `not built` to err, return 2; command.ts is the only importer.
- ✅ cli.ts: one `case 'step'` (parse + dispatch), usage lines; `step run F9` exits 2 before any effects call (test through `main`).
- ✅ (risk 2, partial) union = committed `tasks*.json` / `reserve*.json` plus every `*.json` in `<stepsDir>/<n>/` and its immediate subdirectories; fail closed with a fixed text (`SCRUB_UNREADABLE`) on an unreadable or unparsable file; the scrubber and scrubSummary never output matched text; scrubSummary drops objects, mixed lists, changed keys, returns null on a wrong shape, and re-checks with `checkStepSummary`. See I1, M3 for gaps.
- ⚠️ (risk 3) `golive` argv: absolute, at most 500 chars, no control character, no `..` segment, must be an existing directory; `flags()` takes each key once and only known keys; subcommand and F-name are tested with `Object.hasOwn`. Missing: not checked to be a git dir, and the shell-safe charset is only enforced by the server (see I2).
- ✅ (risk 4) Output texts: counts, hash of the pool, fixed strings, CLI refusal code. No id or file content found in any message. Generic catch prints `e.message.slice(0,200)` (see M1).
- ✅ (risk 5, mostly) the parity test compares the host copies with the contract on ~35 rule samples, ~24 request samples, canonicalJson samples and all exported constants, by outcome and field (behaviour, not names). Copies are verbatim. Gaps: no samples for `reserveVersion` / `excludeSet.version` ranges (OTHER_RANGES is not exported by the contract, so it is not compared as a constant either); no non-string `benchBase`, no `n` non-integer, no `trainSize` > 24.

## Strengths
- Tight, fail-closed design: fixed error texts in rules.ts and scrub.ts, tested not to contain ids.
- blobSha implementation is correct and verified against git; safeRel guards the pins' path set.
- freeze order is right: parse, pool, base, pins, image capability, then one write; a no-steps image gets only a `config` call (tested).
- Tests are synthetic (9xx), assert no CLI call on every refusal path, and exercise main end to end.
- Parity test checks refusals and fields, not just success.

## Issues

### Critical
None.

### Important
- **I1 (scrub.ts:1092-1113, command.ts:588-589).** `stepScrubber` returns the raw `scrubber(...)`, which does not normalize. Verified: with ids t901 / M-x in the union, `t9<ZWSP>01`, fullwidth `t901` and `M<ZWSP>-9001` pass through unchanged. Every other runner text path uses `cleanText` (normalize, redact, scrub) for exactly this reason (selfimprove.ts:180). The step design/title/goal are stored "as published" (and F1's pending-scrub publish will reuse this function), so a zero-width or fullwidth id survives into a published design and the site. Fix: have the closure apply `normalizeLines` (before and after, as `cleanText` does) before `scrubber`, or make create/F1 call `cleanText(s, secrets, scrub, true)`; add a test with a ZWSP and a fullwidth id. Same for scrubSummary strings (they go through the same closure).
- **I2 (command.ts:626-627).** `golive --git-dir` is only checked as an absolute existing directory. The brief and risk 3 say an existing git dir, and this value is later pasted into the tmux golive line (`evolve/golive.sh <git-dir> ...` inside single quotes). The local check allows space, quote, `$`, backtick, `;`, up to 500 chars; only the server (GOLIVE_DIR regex, max 200) stops it, and that comes back as a thrown `failed (...)` exit 1 rather than a usage exit 2. Fix: mirror `/^\/[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$/` and 200 chars locally (exit 2), and check the directory looks like a git dir (e.g. `HEAD` file and `objects` dir exist). Add tests for a path with a quote or space and for a plain directory that is not a git dir.

### Minor
- **M1 (command.ts:657-659).** The catch-all prints `e.message.slice(0,200)` of any error. Safe today (stepCall messages carry only key names), but F2..F6 will throw from deeper code (file errors with paths, parse errors that can quote content). Prefer a fixed text (as bench does with `redactSecrets`) or a message allow-list.
- **M2 (command.ts:618).** The server-vs-runner hash mismatch is detected after the rules version is written (immutable) and after the success line is printed. It cannot be pre-checked, but print the `frozen` line only after the check, so a drift does not show a success line then exit 1.
- **M3 (scrub.ts:1067-1111).** Union reads only `.json`, and only one subdirectory level; a JSON of an unexpected shape (no `tasks`/`qualified` list) adds nothing silently (fail-open on shape, fail-closed on parse). F2's output format is fixed in a later task: add a test with the real file names then, and consider walking all depths and reading `.jsonl`.
- **M4 (command.ts:585-586).** `--title` / `--goal` are not checked for control characters (only the server's storable check); a NUL in an argv cannot occur, but newlines and other controls can.
- **M5 (rules.ts PINNED, command.ts freeze).** `evolve/runner/steps/select.ts` does not exist yet, so `step freeze` fails with "a pinned module cannot be read" until the select task lands (expected per the brief; just note the ordering: select.ts must land before step 15's freeze).
- **M6 (command.ts:562).** `refusal()` prints the CLI's error word unbounded; slice it (the CLI's words are fixed today).
- **M7 (parity test).** Add range samples for reserveVersion 0/1001, exclude version, benchBase non-string, F3 `n` 16.5, trainSize 25, and export or compare OTHER_RANGES.
- **M8 (rules.test.ts).** Add an explicit `checkPins({}, root)` case (covered by logic, not named).

## Assessment
- Spec compliance: ✅ with two ⚠️ gaps (I2 git-dir check; I1 normalization is beyond the literal brief but breaks the anti-gaming intent).
- Task quality: **Needs fixes** (2 Important, 0 Critical, 8 Minor).
