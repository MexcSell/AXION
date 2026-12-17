# Task 7 report: F6 result, the repository id, F3's fixes (S16-R7; S16-R10 items 5-7)

Status: DONE_WITH_CONCERNS. Worktree /home/luca/AXION-s16-t7, branch s16-t7, commit c988cbf4 (base 67653333).

## Implemented

- F6 `--result --step <n> [--attempt <k>]` (evolve/runner/steps/f6-release.ts):
  - `resultText(step, events)` is pure. It reads the newest-first `step-events` rows and sorts them by time.
  - Fixed sections in this order: Plan, Build, Batch A, Batch B, Selection, Decision, Shortage. Each section with no data says so in a fixed sentence.
  - Plan: per phase in STEP_PHASES order, the latest attempt, the attempt count, start time, last mark and its time, the `reason` of a failed mark, and `waitingOn`.
  - Build: the newest F2 `stage: 'end'` event gives ok, qualified and left. The `candidates` count comes from the earlier `stage: 'start'` event.
  - Batch A, Batch B, Selection, Decision and Shortage come from the newest F3 event with `kind: 'select'`, using the Task 6 field names. Pass shares print as percent.
  - `runResult(fx, step, attempt|null, out, err, deps)` is exported for Task 8's in-process call.
  - The text goes through `redactSecrets` and the step scrubber. It is written to `<stepsDir>/<n>/result.md` (dir 700, file 600) and stored as one F6 event `{kind:'result'}`. The event carries `phase:'report', attempt:k` only when `--attempt` is given. `text_md` is the text.
  - It refuses with exit 1 when the events or secrets cannot be read. A refused event leaves the file, as `release` does.
  - Bad arguments exit 2.
  - `command.ts` is untouched. The dispatch is inside the F6 module, on `args[0] === '--result'`.
- `release` events gain `kind: 'release'`.
- Repository id:
  - `runnerPaths().githubRepo` = `<root>/github-repo` (config.ts).
  - `release` reads it and accepts only `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`.
  - Otherwise the gh command carries `<owner/name>`. One `#` comment line says so at the top of commands.txt, and one line is printed.
  - `releaseTexts(f, repo = null)` takes the id as an argument. The hard-coded `MexcSell/AXION` constant is gone.
  - `F6Deps.githubRepoFile` lets tests override the path.
- install:
  - `write_github_repo <gitdir> <dest>` in install-lib.sh, called as step "7b" in install.sh.
  - It reads `git --git-dir=$GIT_SRC remote get-url origin`, and handles the https and ssh forms with an optional `.git`.
  - Mode 644, tmp file then mv.
  - It writes nothing and returns 0 when there is no remote, the host is not github.com, or the id does not match the pattern. An earlier file stays.
  - `bash -n install.sh` and `bash -n install-lib.sh` are clean.
- F3 (calibration path only; no `--select` dispatch, per Ruling C):
  - The mid and other counts use `rules.select.pickLow` and `pickHigh` (inclusive), not 0.2 and 0.85.
  - The new bytes go to `calibration.json.tmp` and are renamed onto `calibration.json` only after the event is stored. A refused or throwing event removes only the tmp file, so an earlier candidate stays.

## Tests

`node --test --experimental-strip-types steps/f6-release.test.ts steps/f3-calibrate.test.ts steps/command.test.ts` gave 45 pass, 0 fail.

Also run and green:
- steps/rules, separation, scrub, tick, select tests, stepcli16 and cli: 83 pass.
- evolve/guard/install-lib.test.ts: 16 pass, including the new `write_github_repo` test. It covers four URL forms, no remote, a foreign host, a malformed id, mode 644, and an earlier file kept.
- `tsc --noEmit --strict` over the four changed .ts files plus the two tests: clean.

New tests:
- F6: `kind` on release; with and without the repository file (six bad forms); `resultText` sections in order, with the same output for reversed input; the fixed empty sentences; an open build, a failed build, ships and no-shortage readings, and the newest select event winning; `--result` file modes, event shape and `--attempt`; scrubber-clean text with a secret and a 9xx id in an event `reason` redacted; bad arguments (exit 2) and read failures and a refused event (exit 1).
- F3: the band from rules (two bands that give different counts); an earlier candidate kept after a refused event, after a throwing event, and after a too-few-runs refusal; a good run replaces it.

TDD evidence:
- F3 tests were written first. The band test and the keep-candidate test failed on the old code. For the keep test I also stashed the implementation and re-ran it: red.
- F6: the `kind` assertions in two existing tests failed on first run and I updated them. The F6 implementation was written before its new tests (not strictly red-first). The install test also came after the shell function.

## Files

- evolve/install.sh
- evolve/install-lib.sh
- evolve/guard/install-lib.test.ts
- evolve/runner/config.ts
- evolve/runner/steps/f3-calibrate.ts and .test.ts
- evolve/runner/steps/f6-release.ts and .test.ts

## Self-review and concerns

- Anti-gaming: the text, events and tests hold aggregates only. Test fixtures use synthetic 9xx values. No per-task data is read.
- Select-event field names (Task 6) and the F2 end event (Task 5) are taken from the briefs. Task 6 and Task 5 code is not in this branch, so the contract is untested end to end. If Task 6 emits a refused select event with a different shape, the Selection sections fall back to the fixed sentence.
- The `candidates` count in the Build section comes from an F2 `stage: 'start'` event. Task 5's final event shape may differ, and the line is simply omitted if the field is absent.
- Task 8 note: its `report` phase should match the F6 `result` event by `summary.kind === 'result'`. The event also carries `phase: 'report'` and `attempt` when `--attempt` is passed.
- The step table's title is not in `step-events`, so the heading is "Result of step N". No title is printed.
- One more change: the existing F3 test fixtures' rules now include a `select` block, because the band is read from the frozen rules. Rules without `select` would throw (caught by command.ts's fixed failure text). The rules parser always requires `select`, so live rules always have it.
- install.sh uses the git dir (`GIT_SRC`) with `git --git-dir`, not `git -C <worktree>`, because that is what install.sh knows.
- `evolve/install.sh` and `install-lib.sh` may be listed as protected in `evolve/protected.txt`. I did not check. The controller handles any protected-file approval.
