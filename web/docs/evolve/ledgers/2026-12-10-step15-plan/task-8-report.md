# Task 8 report: F6, the release writing (S15-R8)

Branch s15-t8, commit 735d24a3 "evolve(15): F6, the release writing, with step 14's fixture (S15-R8)".
Files: evolve/runner/steps/f6-release.ts, f6-release.test.ts, fixtures/step14-events.json.

## Built
- `releaseTexts(f)`, `ReleaseFacts`, `parseReleaseFacts` (field-by-field check, null on a bad shape), `run` (4 params, the signature kept), and `runWith(fx, args, out, err, {root, stepsDir})`
  (what `run` calls with the defaults, as `stepCommand` takes deps; tests use it with temp dirs).
- Outputs in `<stepsDir>/<n>/release/`: versionSection.md, unreleased.md, readme-line.txt, notes.md, commands.txt; dir 0700 (and `<n>` 0700), files 0600 (chmod after write).
  Every text passes `stepScrubber(root, stepsDir)` before it is written or stored.
- README line is exactly `**Version:** 1.11.0 (2026-12-10); 1.12.0 in progress.` for the fixture; the section heading is `## 1.11.0 (2026-12-10)`;
  the lead is "Seven of the eight exit checks pass." plus the failed check in words; the last bullet is "45 changes, all measured as kept after they went live".
- Commands in the brief's order; `<sha>` stays a placeholder; commands.txt has `<notes>` replaced by the absolute notes.md path. The title in the two commands
  is stripped of `" $ \` \\ !` and control characters (it is free text from the step table).
- Live event: fn F6, actor runner, summary {version, checksPassed, checksTotal, changesTotal, changesKept} (via `scrubSummary`), textMd = scrubbed notes.
- Real-tree check: with the installed tree's scrubber, the fixture's text comes out unchanged (nothing in it is forbidden).

## Decisions and concerns for the controller
1. **No events reader in the runner.** `stepState` has no events, and no step CLI lists them. So live mode takes the facts from flags:
   `--version --next --checks <p>/<t> --since <ISO> [--date] [--failed <text>]... [--item <text>]...`; step number and title come from `stepState`,
   the date defaults to today (UTC, `fx.now()`), and changes are counted from `fx.readOutcomes()`: kind `change`, no `demo`/`injected`/`uncounted`, `at >= --since`;
   kept = verdict `kept`. If you want the first-event time automatically, a step-events CLI command is needed (not in the brief).
2. **`--fixture` records no event**: step 14 is not in the live tables (no backfill), so a stepEvent would be refused `no_such_step`. It writes the files and says so.
   `--fixture` stands alone (other flags give exit 2).
3. **steps/command.test.ts line 63 will fail once any wave-3 stub is replaced**: it asserts F2..F6 with `['run', f, 'x']` answer `not built`. With my F6 it
   gets exit 2 but the usage text, so that one test fails on this branch (full suite: 886 of 887 pass; that is the only failure). I did not edit command.test.ts
   (not named in my brief); the controller should relax that assertion at merge (the stubs are all replaced by then).
4. Fixture items are in my own words with the same facts as 1.11.0's bullets (38 in reserve v2, screening 114 of 114, v5 16 train and 8 holdout, weekly minimum 120, cycle reserve 110, migration 0074);
   the failed-check text has no numbers. The changes bullet is derived from `changes`, not an item. "Design:" link omitted (the design file name is not in the facts).

## Verification
- `node --test --experimental-strip-types steps/f6-release.test.ts`: 12 of 12 pass (fixture facts, README line, heading, commands, shell-char title, facts validation,
  all-pass/1/0/partial wording, file modes and no event with --fixture, 9xx id scrub, bad fixture texts hold no content, live counts + one event, refused event).
- Full runner suite: 887 tests, 886 pass, 1 fail (concern 3). `cd server && npx tsc --noEmit -p .`: clean.

## Polish round (review Minor 1-4; Minor 5 left)
- M1: `<` and `>` are stripped from the title in the two commands; the notes placeholder is replaced only at the end of the gh line (function replacement, so `$` in a path is inert). Test: title "a <notes> b <sha>" (unit and through --fixture).
- M2: the date must round-trip as a real UTC date; `--next` must be numerically greater than `--version`; every check passing with any failed text is refused. Live flag errors exit 2 (also p>t, bad version/date format); the same rules in `parseReleaseFacts` make a bad fixture exit 1. Tests incl. 2026-99-99, 2026-02-30, 2024-02-29 (accepted), 1.9.0 -> 1.10.0 (accepted).
- M3: test builds `stepScrubber(repo root, empty temp dir)` and asserts the fixture's five texts (commands joined) are unchanged.
- M4: title, failed and items pass `redactSecrets(x, await fx.secrets())` (gates.ts, as loop.ts does; a failing `secrets()` means no extra redaction) before the step scrubber. Test with a fake secret in an item (event text and all files clean).
- Result: f6-release.test.ts 16/16 pass, server tsc clean. command.test.ts untouched.
